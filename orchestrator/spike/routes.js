/**
 * 编排台 P0 **临时** dev 路由 —— 只在本机 spike 用，P1 必须换成
 * `connection.fetch` + 鉴权（Task 4 范围，本文件不做）。
 *
 * 为什么存在：**只有 create 还留在 dev 路由**——浏览器不能建 continuable 子会话
 * （`subagents.startActivation` 只在 host 半边）。发送/中止已改走 client 官方通道
 * `reference.binding.session.prompt(.cancel)`（addressed 子会话内部路由到
 * `subagents.prompt/interruptByUser`），client 不再调用本文件的 `/chat`、`/abort`。
 * `/chat`、`/abort` 保留仅为 P0-3 通道探针/回归取证（以及 Task 2 探针复用），
 * P1 换正式方案时与 `orch_p0_probe` 一并删除。
 *
 * 历史：D2 最初还想经 dev 路由让 host 探针代为 followup；该方案在 client 侧改成
 * 直连 SessionFace 后不再是主路径。
 *
 * 安全边界（P0 临时，但边界仍是真实的）：
 *   - 只在回环连接的请求上生效（127/8、::1、::ffff:127.x）；非回环一律 403。
 *   - 只接受 POST；`/chat`、`/abort` 要求 `content-type: application/json`。
 *   - 请求体上限 64 KiB（声明长度与实际流式累计都检查），超限 413。
 *   - Origin 头若存在，必须与 Host 同源（挡住浏览器跨站请求；curl 无 Origin 放行）。
 *     自定义头 `x-orch-session` + application/json 都是非简单请求，浏览器会先发
 *     CORS preflight（OPTIONS）——本路由只接受 POST 并拒绝/不回应 CORS，preflight
 *     直接失败，所以「DNS rebinding 把页面指到 127.0.0.1」也拿不到可用的写入口；
 *     详见 findings（M7）。
 *   - **授权**：`x-orch-session` 必须是 `agents.get(id) === agent` 的精确 live agent；
 *     `/abort` 走 rc.2 内建的 `subagents.interrupt(target, { kind:'ancestor', agent:caller })`
 *     （manager 会拒绝非后代、自中止，并保留 inbox），本文件不直接 `agent.cancel`；
 *     `/chat` 额外校验 target 的持久化 `header.parentSession === caller.id`（直接父子）。
 *   - **错误静态化**：守卫层 4xx 固定短语；探针失败统一转成固定的
 *     `{ok:false, code:'probe-failed', message:'探针执行失败，详见宿主日志'}`，
 *     细节（只到 code 级、不带会话 id/文本）只写宿主 logger；成功响应也只白名单
 *     少量字段（`sessionId`/`messageId`/`newTurn`），不透传探针 data。
 *
 * 与 brief 的差异（rc.2 事实，见 findings）：
 *   - 探针 `sessionChat(caller, args)` 需要 **caller Agent** 作为发送方（`subagents.
 *     sendMessage(sender, ...)` 的 sender），所以 `/chat` 也从 `x-orch-session`
 *     头解析 caller，而不是 brief 里只传 body。
 *   - brief 的 `/abort` 用 `agent.interrupt?.(...)`：rc.2 的 Agent 没有 `interrupt`。
 *     正确做法不是 `agent.cancel`（那会绕过所有权校验，可中止任意 live 会话），而是
 *     `subagents.interrupt(targetSessionId, { kind: 'ancestor', agent: caller })`
 *     （`dsh-subagent/src/manager.ts:191-236`）。
 *   - 路由处理器全部包一层 catch：任何异常都不能漏进 HTTP server。
 */

/** 请求体上限：64 KiB（与 bug-workflow src/host/routes.js 同值）。 */
const MAX_BODY_BYTES = 64 * 1024
/** 单条 followup 文本上限（UTF-16 码元）；超限静态拒绝，避免把宿主状态撑坏。 */
const MAX_TEXT_CHARS = 4000
/** sessionId / 会话 id 的字符白名单与长度上限（uuid 类 id 足够）。 */
const SESSION_ID = /^[A-Za-z0-9._:-]{1,200}$/
/** 回环地址：IPv4 127/8、IPv6 ::1、IPv4-mapped 127/8。 */
const LOOPBACK = /^(?:::1|::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}|127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/

/** 探针层失败的固定响应（细节只进宿主日志，绝不透给浏览器）。 */
const PROBE_FAILED = Object.freeze({
  status: 502,
  code: 'probe-failed',
  message: '探针执行失败，详见宿主日志',
})
/** 探针依赖的宿主服务不可用（不是用户错误，也不是授权失败）。 */
const PROBE_UNAVAILABLE = Object.freeze({
  status: 503,
  code: 'probe-unavailable',
  message: '探针依赖的宿主服务不可用',
})

/** P0 路由表（固定 path，kind=exact）。 */
export const P0_ROUTES = Object.freeze({
  create: '/orchestrator-p0/create',
  chat: '/orchestrator-p0/chat',
  abort: '/orchestrator-p0/abort',
})

const JSON_TYPE = /^application\/json\b/i

/** 写一个 JSON 响应；handlers 自己持有 response 生命周期，写完即 end。 */
function sendJson(res, status, body) {
  if (res.headersSent === true) return
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-orch-p0', 'dev')
  res.end(JSON.stringify(body))
}

/** 静态化失败响应：code 稳定、message 固定，绝不回显异常细节。 */
const fail = (res, status, code, message) => sendJson(res, status, { ok: false, code, message })
const probeFail = (res) => fail(res, PROBE_FAILED.status, PROBE_FAILED.code, PROBE_FAILED.message)
const probeUnavailable = (res) => fail(res, PROBE_UNAVAILABLE.status, PROBE_UNAVAILABLE.code, PROBE_UNAVAILABLE.message)
const notOk = (spec) => ({ ok: false, status: spec.status, code: spec.code, message: spec.message })

/** 把任意异常压成固定短语，供日志使用（不写错误 message，可能带会话数据）。 */
function staticReason(error) {
  const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'unknown'
  return code.slice(0, 60)
}

/**
 * 把探针失败只记到宿主 logger：只记 code 级（外层 + 内层），不记 message/data，
 * 避免把会话 id、子会话输出等细节写进日志或回显给浏览器。
 * @param {object} ctx 插件 ctx
 * @param {string} label 'create' | 'chat'
 * @param {object} result 探针返回值 `{ok:false, code?, message?, data?}`
 */
function logProbeFailure(ctx, label, result) {
  const outer = typeof result?.code === 'string' && result.code !== '' ? result.code.slice(0, 60) : 'unknown'
  const inner = typeof result?.data?.code === 'string' && result.data.code !== ''
    ? result.data.code.slice(0, 60)
    : ''
  ctx.logger?.warn?.(`[orchestrator] P0 probe ${label} failed (${outer}${inner === '' ? '' : `/${inner}`})`)
}

/**
 * 包一层：任何异常都变成静态 500，且不向 HTTP server 漏出 rejection。
 * @param {object} ctx 插件 ctx（只用 logger）
 * @param {(req: object, res: object) => Promise<void>} handler
 */
function wrapped(ctx, handler) {
  return async function safeHandler(req, res) {
    try {
      await handler(req, res)
    } catch (error) {
      ctx.logger?.warn?.(`[orchestrator] P0 dev route failed (${staticReason(error)})`)
      fail(res, 500, 'internal', '内部错误')
    }
  }
}

/**
 * 读 JSON 体：声明长度 + 流式累计双重限制；超限时继续消费完流再回 413，
 * 避免提前 break 导致 Node 销毁连接、响应写不出去。
 * @returns {Promise<{ok:true, value:unknown}|{ok:false, status:number, code:string, message:string}>}
 */
async function readJson(req) {
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    req.resume()
    return { ok: false, status: 413, code: 'body-too-large', message: '请求体超过 64 KiB' }
  }

  const chunks = []
  let total = 0
  let oversized = false
  try {
    for await (const chunk of req) {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        oversized = true
        continue
      }
      chunks.push(chunk)
    }
  } catch {
    return { ok: false, status: 400, code: 'body-read-failed', message: '读取请求体失败' }
  }
  if (oversized) return { ok: false, status: 413, code: 'body-too-large', message: '请求体超过 64 KiB' }

  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (raw === '') return { ok: true, value: {} }
  try {
    return { ok: true, value: JSON.parse(raw) }
  } catch {
    return { ok: false, status: 400, code: 'invalid-json', message: '请求体不是合法 JSON' }
  }
}

/** Origin 与 Host 同源检查（没有 Origin 的请求，例如 curl，放行）。 */
function crossOrigin(req) {
  const raw = req.headers.origin
  if (raw === undefined) return false
  if (typeof raw !== 'string' || raw.trim() === '') return true
  const host = typeof req.headers.host === 'string' ? req.headers.host.trim().toLowerCase() : ''
  if (host === '') return true
  try {
    const origin = new URL(raw)
    if (origin.protocol !== 'http:' && origin.protocol !== 'https:') return true
    return origin.host.toLowerCase() !== host
  } catch {
    return true
  }
}

/**
 * 校验 public 入口条件并读 JSON 体。
 * @returns {Promise<{ok:true, value:unknown}|{ok:false, status:number, code:string, message:string}>}
 */
async function admit(req, res, { json = false } = {}) {
  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST')
    return { ok: false, status: 405, code: 'method', message: '只接受 POST' }
  }
  const remote = typeof req.socket?.remoteAddress === 'string' ? req.socket.remoteAddress : ''
  if (!LOOPBACK.test(remote)) {
    return { ok: false, status: 403, code: 'forbidden-remote', message: 'P0 dev 路由只接受回环请求' }
  }
  if (crossOrigin(req)) {
    return { ok: false, status: 403, code: 'forbidden-origin', message: '拒绝跨站请求' }
  }
  if (json) {
    const type = req.headers['content-type']
    if (typeof type !== 'string' || !JSON_TYPE.test(type.trim())) {
      return { ok: false, status: 415, code: 'unsupported-media-type', message: 'content-type 必须是 application/json' }
    }
  }
  return readJson(req)
}

/** 从 `x-orch-session` 头解析「编排台所在会话」的 live agent（caller / sender）。 */
function callerAgent(ctx, req) {
  const raw = req.headers['x-orch-session']
  if (typeof raw !== 'string' || !SESSION_ID.test(raw.trim())) return undefined
  const agents = ctx.get('agents')
  if (agents === undefined || typeof agents.get !== 'function') return undefined
  return agents.get(raw.trim())
}

/** 校验 caller 就是 `agents.get(caller.id)` 本体（防 registry 竞态/伪造）。 */
function isExactLiveAgent(ctx, caller) {
  const agents = ctx.get('agents')
  return agents !== undefined && typeof agents.get === 'function' && agents.get(caller.id) === caller
}

/** body.sessionId 解析（静态拒绝格式不对的值）。 */
function parseSessionId(value) {
  if (typeof value !== 'string') return undefined
  const id = value.trim()
  return SESSION_ID.test(id) ? id : undefined
}

/**
 * 校验 target 是 caller 的**直接子会话**（读持久化 header.parentSession；不加载/恢复 Agent）。
 * 只用一条只读观测，比 `listDescendants` 的全树遍历便宜，且足够覆盖本 P0 的
 * 「create 只会建 caller 的直接子会话」。
 * @returns {Promise<{ok:true}|{ok:false, status:number, code:string, message:string}>}
 */
async function assertDirectChild(ctx, caller, targetSessionId) {
  const query = ctx.get('sessionQuery')
  if (query === undefined || typeof query.observeSession !== 'function') return notOk(PROBE_UNAVAILABLE)
  let observation
  try {
    observation = await query.observeSession(targetSessionId, { signal: AbortSignal.timeout(10_000) })
    const parent = observation?.header?.parentSession
    if (typeof parent !== 'string' || parent !== caller.id) {
      return { ok: false, status: 403, code: 'not-descendant', message: '调用方不是目标会话的创建者' }
    }
    return { ok: true }
  } catch {
    // 会话不存在 / 日志不可读：静态 409，不把 SessionQueryError 细节透出去。
    return { ok: false, status: 409, code: 'session-unavailable', message: '节点会话不可读或不存在' }
  } finally {
    try {
      observation?.[Symbol.dispose]?.()
    } catch {
      /* 释放失败不影响响应 */
    }
  }
}

/** 共享的 create/chat/abort 处理器工厂（只依赖 ctx + probes）。 */
function createHandlers(ctx, probes) {
  return {
    create: wrapped(ctx, async (req, res) => {
      const admitted = await admit(req, res)
      if (admitted.ok === false) return fail(res, admitted.status, admitted.code, admitted.message)
      const caller = callerAgent(ctx, req)
      if (caller === undefined) return fail(res, 409, 'agent-offline', '编排台所在会话没有 live agent')
      if (!isExactLiveAgent(ctx, caller)) return fail(res, 403, 'not-authorized', '调用方不是精确的 live agent')
      const result = await probes.sessionCreate(caller)
      if (result?.ok === true && typeof result?.data?.sessionId === 'string' && result.data.sessionId !== '') {
        // 只白名单下发给浏览器需要的字段，不透传探针 data（session facts 等）。
        return sendJson(res, 200, { ok: true, data: { sessionId: result.data.sessionId } })
      }
      logProbeFailure(ctx, 'create', result)
      if (result?.code === 'no-subagents' || result?.code === 'no-agents') return probeUnavailable(res)
      return probeFail(res)
    }),

    chat: wrapped(ctx, async (req, res) => {
      const admitted = await admit(req, res, { json: true })
      if (admitted.ok === false) return fail(res, admitted.status, admitted.code, admitted.message)
      const caller = callerAgent(ctx, req)
      if (caller === undefined) return fail(res, 409, 'agent-offline', '编排台所在会话没有 live agent')
      if (!isExactLiveAgent(ctx, caller)) return fail(res, 403, 'not-authorized', '调用方不是精确的 live agent')
      const body = admitted.value !== null && typeof admitted.value === 'object' ? admitted.value : {}
      const sessionId = parseSessionId(body.sessionId)
      if (sessionId === undefined) return fail(res, 400, 'invalid-arguments', 'sessionId 缺失或格式不合法')
      const text = typeof body.text === 'string' ? body.text.trim() : ''
      if (text === '') return fail(res, 400, 'invalid-arguments', 'text 不能为空')
      if (text.length > MAX_TEXT_CHARS) return fail(res, 400, 'invalid-arguments', `text 超过 ${MAX_TEXT_CHARS} 字符`)
      // M6：先做直接父子校验（sendMessage 只保证「同一 subagent tree」，不保证祖先关系）。
      const relation = await assertDirectChild(ctx, caller, sessionId)
      if (relation.ok === false) return fail(res, relation.status, relation.code, relation.message)
      const result = await probes.sessionChat(caller, { sessionId, text })
      if (result?.ok === true) {
        return sendJson(res, 200, {
          ok: true,
          data: {
            sessionId,
            messageId: typeof result.data?.messageId === 'string' ? result.data.messageId : null,
            newTurn: result.data?.newTurn === true,
          },
        })
      }
      logProbeFailure(ctx, 'chat', result)
      if (result?.code === 'no-subagents' || result?.code === 'no-agents') return probeUnavailable(res)
      if (result?.code === 'invalid-arguments') return fail(res, 400, 'invalid-arguments', '参数不合法')
      if (result?.code === 'session-unavailable') return fail(res, 409, 'session-unavailable', '节点会话不可读')
      if (result?.data?.code === 'UNAUTHORIZED') return fail(res, 403, 'not-descendant', '调用方不是目标会话的祖先')
      return probeFail(res)
    }),

    abort: wrapped(ctx, async (req, res) => {
      const admitted = await admit(req, res, { json: true })
      if (admitted.ok === false) return fail(res, admitted.status, admitted.code, admitted.message)
      const caller = callerAgent(ctx, req)
      if (caller === undefined) return fail(res, 409, 'agent-offline', '编排台所在会话没有 live agent')
      if (!isExactLiveAgent(ctx, caller)) return fail(res, 403, 'not-authorized', '调用方不是精确的 live agent')
      const body = admitted.value !== null && typeof admitted.value === 'object' ? admitted.value : {}
      const sessionId = parseSessionId(body.sessionId)
      if (sessionId === undefined) return fail(res, 400, 'invalid-arguments', 'sessionId 缺失或格式不合法')
      // 自中止：manager 也会拒绝，这里先给出稳定的静态码（不必先看 target 是否 live）。
      if (caller.id === sessionId) return fail(res, 403, 'cannot-cancel-self', '不能中止调用方自身')
      const agents = ctx.get('agents')
      const target = agents !== undefined && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
      if (target === undefined || target === null) {
        // 节点会话轮次结束后会被自然结算释放；没有 live agent 时没有可中止的 turn。
        return fail(res, 409, 'agent-offline', '当前没有运行中的节点会话')
      }
      // N4：目标必须是调用方的直接子会话（持久化 header.parentSession === caller.id）。
      // 顶层会话没有 parentSession，manager.interrupt 对非 resident 目标是 200 no-op，
      // 所以必须在这里静态拒绝，不能对根会话「假成功」。
      const relation = await assertDirectChild(ctx, caller, sessionId)
      if (relation.ok === false) return fail(res, relation.status, relation.code, relation.message)
      const subagents = ctx.get('subagents')
      if (subagents === undefined || typeof subagents.interrupt !== 'function') return probeUnavailable(res)
      try {
        // rc.2 内建授权：非后代 → UNAUTHORIZED；自中止 → UNAUTHORIZED；调用方必须精确 live；
        // with ancestor authority 时 manager 用 `keepInbox: true` 取消，保留未认领的 inbox。
        subagents.interrupt(sessionId, { kind: 'ancestor', agent: caller })
      } catch (error) {
        if (error?.code === 'UNAUTHORIZED') {
          // 自中止已被上面的检查排除；剩余 UNAUTHORIZED 只可能是「调用方不是目标的后代祖先」。
          ctx.logger?.warn?.('[orchestrator] P0 abort rejected (UNAUTHORIZED)')
          return fail(res, 403, 'not-descendant', '调用方不是目标会话的祖先')
        }
        ctx.logger?.warn?.(`[orchestrator] P0 abort failed (${staticReason(error)})`)
        return probeFail(res)
      }
      return sendJson(res, 200, { ok: true })
    }),
  }
}

/**
 * 在 host 上注册 P0 dev 路由。
 * @param {object} ctx 插件 ctx
 * @param {{ sessionCreate: Function, sessionChat: Function }} probes Task 2 探针
 * @returns {() => void} 幂等 disposer；webServer 不可用时是 no-op
 */
export function registerDevRoutes(ctx, probes) {
  // 只能用 ctx.get(name) 可选读服务：Context 的属性代理对未在 apply 的 `inject`
  // 里声明的服务会抛 "cannot get property ... without inject"（本插件没有把
  // webServer 写进 inject，因为非 web 组合下宿主没有它也要能加载插件）。
  const webServer = typeof ctx?.get === 'function' ? ctx.get('webServer') : undefined
  if (webServer === undefined || typeof webServer.register !== 'function') {
    ctx.logger?.warn?.('[orchestrator] P0 dev routes skipped: webServer service unavailable')
    return () => {}
  }

  const handlers = createHandlers(ctx, probes)
  const disposers = []
  try {
    for (const [key, path] of Object.entries(P0_ROUTES)) {
      disposers.push(webServer.register({ kind: 'exact', path, handler: handlers[key] }))
    }
  } catch (error) {
    for (const dispose of disposers) {
      try {
        dispose?.()
      } catch {
        /* 部分注册失败时尽力回滚；错误不外抛，避免整个插件 apply 失败 */
      }
    }
    ctx.logger?.warn?.(`[orchestrator] P0 dev routes registration failed (${staticReason(error)})`)
    return () => {}
  }

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    for (const dispose of disposers) {
      try {
        dispose?.()
      } catch {
        /* dispose 不应抛；忽略以完成卸载 */
      }
    }
  }
}
