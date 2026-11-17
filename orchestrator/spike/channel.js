/**
 * 编排台 P0 **临时**通道探针 —— P1 与 `routes.js` 一并删除。
 *
 * 目的（P0-3）：用同一条 ping 请求对比两种 host 注册面的**鉴权边界**：
 *
 *   A. 官方客户端通道 `ctx.connection.fetch.register({ path:'/api/...' })`
 *      —— rc.2 事实（`/tmp/dsh-src/@deepseek-ai/dsh-client-connection/src/`）：
 *        · `rpc-host.ts:234-251`：`path` 必须在 `/api` 之下（`assertFetchRoute` →
 *          `endpointFromPath('/api', path)`），`methods` 是 GET/HEAD/POST 子集，
 *          `requestBody` 是 `'buffered' | 'streaming'`，`fetch(request: Request)` 返回
 *          `Promise<Response>`；注册返回**异步** disposer，并通过 `owner.effect` 绑在
 *          读取服务的 fiber 上（所以外层 `ctx.effect` 卸载时一并摘掉）。
 *        · `index.ts:146-160`：所有 exact Fetch 路由挂在共享 `/api` 前缀后面，请求**先**
 *          过 `connection.admit(req)`（`rpc-host.ts:124-137`）。
 *        · `admit` = Host/Origin 信任围栏（`api-request-trust.ts`）→ 浏览器 cookie
 *          （v1）或 API cookie（v2）验签 → 必须是 live peer；失败 403（围栏）/ 401（未认证）。
 *        · `createSharedFetchHandler`（`rpc-host.ts:208-230`）只在 peer 认证后才按 pathname
 *          命中 exact route，且 `peer.principal.kind !== 'owner'` 一律 403。
 *        → 结论：**本机 curl / worker bash 没有浏览器 cookie，打不进 exact route**。
 *
 *   B. 自建 `webServer.register({ kind:'exact', path:'/orchestrator-p0/ping' })`
 *      —— `dsh-host-webserver/src/index.ts:445-458`：只是路由表条目，**不经过任何
 *      Host/Origin/cookie 鉴权**（webserver 本身没有这层概念），handler 自己负责。
 *        → 对照：本机任意进程（curl）直接 200。
 *
 * 本文件只做这两条**只读** ping；不带任何业务写面、不读 ctx 里的会话数据、不打印
 * 敏感信息（响应只有静态 `{ok, via}`）。
 */

/** 两条探针路径（client 侧按钮与此保持一致，避免两边漂移）。 */
export const CHANNEL_PROBE_PATHS = Object.freeze({
  connection: '/api/orchestrator/ping',
  webServer: '/orchestrator-p0/ping',
})

/** 静态 JSON 响应（不带任何请求上下文，避免把 cookie/Host 等回显出去）。 */
const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
})

/** 官方通道的 fetch handler 返回 WHATWG Response（由 http-bridge 写回 node:http）。 */
function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
}

/** 自建 webServer 路由的 handler 直接持有 node:http 的 response。 */
function sendJson(res, status, body) {
  if (res.headersSent === true) return
  res.statusCode = status
  for (const [name, value] of Object.entries(JSON_HEADERS)) res.setHeader(name, value)
  res.end(JSON.stringify(body))
}

/** 只记录 code/类型级别的失败原因，不写 message（可能带绝对路径/内部细节）。 */
function staticReason(error) {
  if (typeof error?.code === 'string' && error.code !== '') return error.code.slice(0, 60)
  return typeof error === 'function' ? 'unknown' : (error === null ? 'null' : typeof error)
}

/**
 * 尽力释放（`connection.fetch.register` 返回的是异步 disposer；webServer 的是同步的）。
 * dispose 本身不应抛，但卸载路径绝不能因为个别 disposer 失败而中断。
 */
function disposeAll(disposers) {
  for (const dispose of disposers.splice(0)) {
    try {
      const result = dispose?.()
      if (result !== undefined && result !== null && typeof result.then === 'function') {
        result.catch(() => {})
      }
    } catch {
      /* 卸载失败不阻塞其它路由 */
    }
  }
}

/** 按名字可选读宿主服务（不能用属性代理：未注入的服务会抛 "cannot get property"）。 */
function service(ctx, name) {
  return typeof ctx?.get === 'function' ? ctx.get(name) : undefined
}

/**
 * 注册两条 ping 路由；返回幂等 disposer（插件卸载/fiber 重载时摘掉）。
 *
 * 设计约束：
 *   - 任何一条注册失败都只 **warn + 继续**，不能让插件 apply 失败（否则整块编排台不可用）。
 *   - 官方通道失败（例如 `connection` 服务不在本组合里）时，client 按钮会显示 network/http 错误，
 *     这正是 P0-3 要记录的「真实调用方式与错误」。
 *
 * @param {object} ctx 插件 ctx
 * @returns {() => void} 幂等 disposer
 */
export function registerChannelProbe(ctx) {
  const disposers = []
  const failed = []

  // ── A. 官方客户端通道（只有认证过的 owner peer 能到） ──────────────────────
  const connection = service(ctx, 'connection')
  if (connection === undefined || connection === null
    || typeof connection.fetch?.register !== 'function') {
    failed.push('connection.fetch')
    ctx.logger?.warn?.('[orchestrator] P0-3 connection.fetch probe skipped: service unavailable')
  } else {
    try {
      disposers.push(connection.fetch.register({
        path: CHANNEL_PROBE_PATHS.connection,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async () => jsonResponse({ ok: true, via: 'connection.fetch' }),
      }))
    } catch (error) {
      failed.push('connection.fetch')
      ctx.logger?.warn?.(`[orchestrator] P0-3 connection.fetch route registration failed (${staticReason(error)})`)
    }
  }

  // ── B. 自建 webServer 路由（对照：无 carrier 鉴权，本机 curl 直接可达） ──────
  const webServer = service(ctx, 'webServer')
  if (webServer === undefined || webServer === null || typeof webServer.register !== 'function') {
    failed.push('webServer')
    ctx.logger?.warn?.('[orchestrator] P0-3 webServer probe skipped: service unavailable')
  } else {
    try {
      disposers.push(webServer.register({
        kind: 'exact',
        path: CHANNEL_PROBE_PATHS.webServer,
        // 只读对照路由：GET 返回静态 JSON，其它方法 405。**故意不加鉴权**——
        // 它存在的意义就是证明 webServer 注册面本身没有 Host/Origin/cookie 围栏。
        handler: async (req, res) => {
          if (req.method !== 'GET') {
            res.setHeader('allow', 'GET')
            sendJson(res, 405, { ok: false, code: 'method', message: '只接受 GET' })
            return
          }
          sendJson(res, 200, { ok: true, via: 'webServer' })
        },
      }))
    } catch (error) {
      failed.push('webServer')
      ctx.logger?.warn?.(`[orchestrator] P0-3 webServer route registration failed (${staticReason(error)})`)
    }
  }

  if (failed.length === 0) {
    ctx.logger?.info?.(`[orchestrator] P0-3 channel probe registered (${CHANNEL_PROBE_PATHS.connection}, ${CHANNEL_PROBE_PATHS.webServer})`)
  }

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    disposeAll(disposers)
  }
}

/**
 * 进程内自证（只供 P0 取证，不经 HTTP）：用官方共享 fetch handler 以 owner peer
 * 派发一次本路由，证明 exact route **真的注册成功**、handler 真的返回 200。
 *
 * 为什么需要它：curl 打 `/api/orchestrator/ping` 拿到 401 只能证明「carrier 鉴权在
 * 路由派发之前」，不能证明路由存在（未注册的 `/api/*` 同样是 401）。而浏览器端验证
 * 需要页面刷新后由 client 按钮触发；这个探针让 host 侧先给出「路由存在且 handler 正确」
 * 的证据，两者拼起来才是完整的链路。
 *
 * 边界：它调用的是 `HostConnectionHandle` 的公开成员（`createSharedFetchHandler` +
 * `browserPeer`），只在工具调用里执行，**不注册任何 HTTP 入口**，所以不扩大攻击面。
 * 返回只含 status/via，不含 peer/token/请求头。
 *
 * @param {object} ctx 插件 ctx
 * @returns {Promise<{ok: boolean, status?: number, via?: string, code?: string}>}
 */
export async function probeConnectionDispatch(ctx) {
  const connection = service(ctx, 'connection')
  if (connection === undefined || connection === null
    || typeof connection.createSharedFetchHandler !== 'function'
    || connection.browserPeer === undefined) {
    return { ok: false, code: 'no-connection' }
  }
  try {
    const handler = connection.createSharedFetchHandler('/api')
    // 伪造 URL 只为取 pathname：共享 handler 只按 pathname 命中 exact route。
    const request = new Request('http://127.0.0.1/api/orchestrator/ping', { method: 'GET' })
    const response = await handler.fetch(request, connection.browserPeer)
    let via
    try {
      const body = await response.json()
      if (body !== null && typeof body === 'object' && typeof body.via === 'string') via = body.via
    } catch {
      /* body 不是 JSON：只回报 status */
    }
    return via === undefined
      ? { ok: true, status: response.status }
      : { ok: true, status: response.status, via }
  } catch (error) {
    ctx.logger?.warn?.(`[orchestrator] P0-3 in-process dispatch probe failed (${staticReason(error)})`)
    return { ok: false, code: 'dispatch-failed' }
  }
}
