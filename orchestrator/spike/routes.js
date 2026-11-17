/**
 * 编排台 P0 **临时** dev 路由 —— 只在本机 spike 用，P1 必须换成
 * `connection.fetch` + 鉴权（Task 4 范围，本文件不做）。
 *
 * 为什么存在：D2 要验证「编排台面板内嵌一个子会话的宿主聊天，并用自绘 composer
 * 经宿主 followup 发消息」。client 半边（浏览器）不能直接调 `agent.followup`
 * （`UserMessage` 需要 `@deepseek-ai/dsh-llm` 的 `createUserMessage()`，插件 client
 * 模块表里没有；且 rc.2 的 continuable 子会话首轮结束后 live agent 会被自然释放，
 * 二次投递要走 `subagents.sendMessage` 的冷恢复）。所以浏览器只能经本机 HTTP 把
 * 动作交给 host 半边的 Task 2 探针（`orchestrator/spike/probes.js`）执行。
 *
 * 安全边界（P0 临时，但边界仍是真实的）：
 *   - 只在回环连接的请求上生效（127/8、::1、::ffff:127.x）；非回环一律 403。
 *   - 只接受 POST；`/chat`、`/abort` 要求 `content-type: application/json`。
 *   - 请求体上限 64 KiB（声明长度与实际流式累计都检查），超限 413。
 *   - Origin 头若存在，必须与 Host 同源（挡住浏览器跨站请求；curl 无 Origin 放行）。
 *   - 所有错误静态化：客户端只看到固定的 `{ok:false, code, message}`，不回显异常
 *     message/堆栈；日志只记固定短语，不写会话 id / 文本。
 *
 * 与 brief 的差异（rc.2 事实，见 findings）：
 *   - 探针 `sessionChat(caller, args)` 需要 **caller Agent** 作为发送方（`subagents.
 *     sendMessage(sender, ...)` 的 sender），所以 `/chat` 也从 `x-orch-session`
 *     头解析 caller，而不是 brief 里只传 body。
 *   - brief 的 `/abort` 用 `agent.interrupt?.(...)`：rc.2 的 Agent 没有 `interrupt`，
 *     真实 API 是 `agent.cancel({ kind: 'user' })`（`dsh-session/src/types.ts:193-198`）。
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

/** 把任意异常压成固定短语，供日志使用（不写错误 message，可能带会话数据）。 */
function staticReason(error) {
  const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'unknown'
  return code.slice(0, 60)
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
 * 校验 public 入口条件并（可选）读 JSON 体。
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
  const body = await readJson(req)
  return body
}

/** 从 `x-orch-session` 头解析「编排台所在会话」的 live agent（caller / sender）。 */
function callerAgent(ctx, req) {
  const raw = req.headers['x-orch-session']
  if (typeof raw !== 'string' || !SESSION_ID.test(raw.trim())) return undefined
  const agents = ctx.get('agents')
  if (agents === undefined || typeof agents.get !== 'function') return undefined
  return agents.get(raw.trim())
}

/** body.sessionId 解析（静态拒绝格式不对的值）。 */
function parseSessionId(value) {
  if (typeof value !== 'string') return undefined
  const id = value.trim()
  return SESSION_ID.test(id) ? id : undefined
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

  const handlers = {
    create: wrapped(ctx, async (req, res) => {
      const admitted = await admit(req, res)
      if (admitted.ok === false) return fail(res, admitted.status, admitted.code, admitted.message)
      const caller = callerAgent(ctx, req)
      if (caller === undefined) return fail(res, 409, 'agent-offline', '编排台所在会话没有 live agent')
      const result = await probes.sessionCreate(caller)
      return sendJson(res, result?.ok === true ? 200 : 502, result)
    }),

    chat: wrapped(ctx, async (req, res) => {
      const admitted = await admit(req, res, { json: true })
      if (admitted.ok === false) return fail(res, admitted.status, admitted.code, admitted.message)
      const caller = callerAgent(ctx, req)
      if (caller === undefined) return fail(res, 409, 'agent-offline', '编排台所在会话没有 live agent')
      const body = admitted.value !== null && typeof admitted.value === 'object' ? admitted.value : {}
      const sessionId = parseSessionId(body.sessionId)
      if (sessionId === undefined) return fail(res, 400, 'invalid-arguments', 'sessionId 缺失或格式不合法')
      const text = typeof body.text === 'string' ? body.text.trim() : ''
      if (text === '') return fail(res, 400, 'invalid-arguments', 'text 不能为空')
      if (text.length > MAX_TEXT_CHARS) return fail(res, 400, 'invalid-arguments', `text 超过 ${MAX_TEXT_CHARS} 字符`)
      const result = await probes.sessionChat(caller, { sessionId, text })
      return sendJson(res, result?.ok === true ? 200 : 502, result)
    }),

    abort: wrapped(ctx, async (req, res) => {
      const admitted = await admit(req, res, { json: true })
      if (admitted.ok === false) return fail(res, admitted.status, admitted.code, admitted.message)
      if (callerAgent(ctx, req) === undefined) return fail(res, 409, 'agent-offline', '编排台所在会话没有 live agent')
      const body = admitted.value !== null && typeof admitted.value === 'object' ? admitted.value : {}
      const sessionId = parseSessionId(body.sessionId)
      if (sessionId === undefined) return fail(res, 400, 'invalid-arguments', 'sessionId 缺失或格式不合法')
      const agents = ctx.get('agents')
      const agent = agents !== undefined && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
      if (agent === undefined || agent === null) {
        // 节点会话轮次结束后会被自然结算释放；没有 live agent 时没有可中止的 turn。
        return fail(res, 409, 'agent-offline', '当前没有运行中的节点会话')
      }
      // rc.2 真实 API：Agent.cancel(cause, options?)；没有 agent.interrupt/abort。
      if (typeof agent.cancel !== 'function') return fail(res, 500, 'abort-unavailable', 'Agent 不支持 cancel')
      try {
        agent.cancel({ kind: 'user' }, { keepInbox: false })
      } catch {
        return fail(res, 500, 'abort-failed', '中止失败')
      }
      return sendJson(res, 200, { ok: true, data: { sessionId } })
    }),
  }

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
