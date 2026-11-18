/**
 * Official `connection.fetch` read/write channel for the orchestrator canvas.
 *
 * Two layers, both injectable and Node-testable:
 *
 *   makeRouteHandlers({ store, lookupWorkspace })
 *     pure JSON-body handlers. They own payload-level ownership checks
 *     (sessionId -> live agent -> workspace cwd == project cwd) and return
 *     WHATWG `Response` objects with STATIC error text: host/storage exception
 *     text never reaches a browser. Tests call them directly.
 *
 *   registerChannelRoutes(connection, handlers)
 *     registers the four exact routes on the official `/api` channel and owns
 *     the request-level body contract: JSON object only, <= 64 KiB, static
 *     `invalid-body` / `body-too-large` / `internal-error` responses. The host
 *     carrier has already applied its Host/Origin/cookie/peer-admission fence
 *     before the handler runs (P0-3: only authenticated owner peers reach an
 *     exact route), so the payload check is the second, per-workspace gate.
 *
 * Routes:
 *
 *   GET  /api/orchestrator/state?projectId=<id>   -> { ok, data:{project,nodes,edges} }
 *   POST /api/orchestrator/project                body { sessionId, action, name?, projectId?, cwd? }
 *   POST /api/orchestrator/node                   body { sessionId, action, projectId, node?, nodeId?, cascade? }
 *                                                 (node 里的会话绑定三字段会被剥离，只允许 sessions 服务写)
 *   POST /api/orchestrator/session/open           body { sessionId, projectId, nodeId }
 *                                                 -> { ok, data:{parentSessionId,childSessionId,mode,created,sandboxPinned} }
 *                                                    `sandboxPinned` 是 boolean，或 null（历史记录未知且本次补 pin 失败）
 *
 * `session/open` delegates creation to the injected `openSession` (Task 4
 * `createNodeSessionService(...).openForNode`); this module only owns payload
 * authentication, project ownership, and static error rendering.
 */

import { stripChatSessionFields } from './domain.js'

const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
})

/** Maximum accepted request body (the host's buffered JSON cap is larger). */
export const MAX_BODY_BYTES = 64 * 1024

/** Suffix so two writes in the same millisecond cannot collide on one project id. */
const uniqueSuffix = () => Math.random().toString(36).slice(2, 8)

/** Bounded, static store-error text; unknown codes collapse to a generic message. */
const STORE_MESSAGES = Object.freeze({
  'unknown-project': '项目不存在',
  'unknown-node': '节点不存在',
  'has-children': '节点还有子节点，需要级联删除',
  'invalid-node': '节点数据不合法',
  'invalid-project': '项目数据不合法',
  'invalid-graph': '项目图不合法',
  'duplicate-id': '节点 id 重复',
  'duplicate-edge-id': '边 id 重复',
  'root-count': '项目必须有且只有一个根节点',
  'root-not-project': '根节点类型必须是 project',
  'missing-parent': '父节点不存在',
  'parent-not-container': '父节点不是容器类型',
  'parent-cycle': '父子关系存在环',
  'cross-project': '节点/边跨越了项目',
  'dependency-cycle': '依赖关系存在环',
  'storage-failed': '存储写入失败',
})

/**
 * Service error code -> [status, static message]. Exception text from the
 * session/agent/storage layers never reaches the browser.
 */
const SESSION_ERRORS = Object.freeze({
  'not-authorized': [403, '调用方会话未授权'],
  'invalid-arguments': [400, '无效的会话打开参数'],
  'unknown-node': [404, '节点不存在'],
  'invalid-node': [400, '节点数据不合法'],
  // 容量类是可重试的「当前状态冲突」；P1 用 409 让客户端区分 retry-later 与 fatal。
  'retry-later': [409, '编排台容量不足，请稍后重试'],
  fatal: [500, '节点会话不可用'],
  'activation-failed': [500, '节点会话创建失败'],
  'storage-failed': [500, '存储写入失败'],
})

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
const ok = (data) => json(200, { ok: true, data })
const staticError = (status, code, message) => json(status, { ok: false, code, message })

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''
const storeError = (status, result) => staticError(status, result.code, STORE_MESSAGES[result.code] ?? '写入失败')

/**
 * Build the payload handlers.
 *
 * @param {object} deps
 * @param {object} deps.store the opened project store (`getNode`/`setNodeChat` …)
 * @param {(sessionId: string) => ({cwd: string}|undefined)} deps.lookupWorkspace
 *   resolves a LIVE session id to its workspace; `index.js` backs it with
 *   `agents.get(sessionId)` and the session header cwd.
 * @param {(input: {driverSessionId: string, projectId: string, nodeId: string}) => Promise<object>} [deps.openSession]
 *   Task 4 `createNodeSessionService(...).openForNode`. Optional so read/write
 *   routes keep working (and stay testable) without session support; the route
 *   then answers a static 500.
 * @returns {{state: Function, project: Function, node: Function, sessionOpen: Function}}
 */
export function makeRouteHandlers({ store, lookupWorkspace, openSession, planService } = {}) {
  if (store === null || store === undefined || typeof store.getProject !== 'function') {
    throw new TypeError('makeRouteHandlers({ store }) requires the opened project store')
  }
  if (typeof lookupWorkspace !== 'function') {
    throw new TypeError('makeRouteHandlers({ lookupWorkspace }) requires a live-session workspace resolver')
  }
  if (openSession !== undefined && typeof openSession !== 'function') {
    throw new TypeError('makeRouteHandlers({ openSession }) must be a function when provided')
  }

  /**
   * Payload authentication: a caller that cannot name a live session gets 401;
   * a live session without a resolvable workspace gets 403. Both texts are
   * static, so nothing about the host's agent registry leaks out.
   */
  const authorize = (sessionId) => {
    if (!nonEmptyString(sessionId)) {
      return { error: staticError(401, 'not-authenticated', '调用方会话未认证') }
    }
    let workspace
    try {
      workspace = lookupWorkspace(sessionId)
    } catch {
      workspace = undefined
    }
    if (workspace === null || workspace === undefined || !nonEmptyString(workspace.cwd)) {
      return { error: staticError(403, 'not-authorized', '调用方会话未授权') }
    }
    return { workspace }
  }

  /** Project lookup plus ownership; a cross-workspace id is indistinguishable from a missing one. */
  const ownedProject = (projectId, workspace) => {
    if (!nonEmptyString(projectId)) return { error: staticError(400, 'invalid-project-id', 'projectId 必填') }
    const project = store.getProject(projectId)
    if (project === undefined || project.cwd !== workspace.cwd) {
      return { error: staticError(404, 'unknown-project', '项目不存在') }
    }
    return { project }
  }

  return {
    /** @param {{sessionId?: string, url: URL}} input */
    async state({ sessionId, url } = {}) {
      const auth = authorize(sessionId)
      if (auth.error !== undefined) return auth.error
      const projectId = url?.searchParams?.get('projectId') ?? null
      const owned = ownedProject(projectId, auth.workspace)
      if (owned.error !== undefined) return owned.error
      const summary = planService !== undefined && typeof planService.planSummary === 'function'
        ? await planService.planSummary(owned.project.id)
        : null
      return ok({
        project: owned.project,
        nodes: store.listNodes(owned.project.id),
        edges: store.listEdges(owned.project.id),
        plan: summary !== null && summary.ok === true ? summary.summary : null,
      })
    },

    /** @param {{sessionId?: string, body?: object}} input */
    async project({ sessionId, body } = {}) {
      const auth = authorize(sessionId)
      if (auth.error !== undefined) return auth.error
      const payload = isPlainObject(body) ? body : {}

      if (payload.action === 'list') {
        const projects = store.listProjects().filter((project) => project.cwd === auth.workspace.cwd)
        return ok({ projects })
      }
      if (payload.action === 'open') {
        const owned = ownedProject(payload.projectId, auth.workspace)
        if (owned.error !== undefined) return owned.error
        return ok({
          project: owned.project,
          nodes: store.listNodes(owned.project.id),
          edges: store.listEdges(owned.project.id),
        })
      }
      if (payload.action !== 'create') return staticError(400, 'invalid-action', '未知 action')

      // The project cwd is the authenticated workspace, never the body: a
      // browser cannot create a project owned by another workspace.
      const created = await store.openProject({
        id: `proj-${Date.now().toString(36)}-${uniqueSuffix()}`,
        name: nonEmptyString(payload.name) ? payload.name : '未命名项目',
        cwd: auth.workspace.cwd,
      })
      if (!created.ok) return storeError(400, created)
      return ok({ project: created.project })
    },

    /**
     * Human-only plan actions (approve/reject). Agent tools cannot call this:
     * it is reachable only through the authenticated client channel.
     *
     * @param {{sessionId?: string, body?: object}} input
     */
    async action({ sessionId, body } = {}) {
      const auth = authorize(sessionId)
      if (auth.error !== undefined) return auth.error
      const payload = isPlainObject(body) ? body : {}
      const owned = ownedProject(payload.projectId, auth.workspace)
      if (owned.error !== undefined) return owned.error
      if (planService === undefined || typeof planService.approvePlan !== 'function') {
        return staticError(500, 'plan-service-unavailable', '计划服务不可用')
      }
      const expectedVersion = Number.isInteger(payload.expectedVersion) ? payload.expectedVersion : undefined
      let result
      if (payload.action === 'approve-plan') {
        result = await planService.approvePlan({ projectId: owned.project.id, expectedVersion, note: typeof payload.note === 'string' ? payload.note : undefined })
      } else if (payload.action === 'reject-plan') {
        result = await planService.rejectPlan({ projectId: owned.project.id, expectedVersion, reason: typeof payload.reason === 'string' ? payload.reason : undefined })
      } else {
        return staticError(400, 'invalid-action', '未知 action')
      }
      if (result === null || result === undefined || result.ok !== true) {
        const code = typeof result?.code === 'string' ? result.code : 'plan-action-failed'
        if (code === 'invalid-plan') return json(400, { ok: false, code, message: '计划校验未通过', errors: result.errors, warnings: result.warnings })
        if (code === 'not-awaiting-approval') return staticError(409, code, '项目不在等待审批状态')
        if (code === 'stale-plan') return staticError(409, code, '计划版本已变化，请刷新')
        if (code === 'unknown-gate') return staticError(409, code, '审批门禁不存在，请刷新')
        return staticError(500, code, '计划动作失败')
      }
      const summary = typeof planService.planSummary === 'function' ? await planService.planSummary(owned.project.id) : null
      return ok({
        project: result.project,
        nodes: result.nodes ?? store.listNodes(owned.project.id),
        edges: result.edges ?? store.listEdges(owned.project.id),
        plan: summary !== null && summary.ok === true ? summary.summary : null,
      })
    },

    /** @param {{sessionId?: string, body?: object}} input */
    async node({ sessionId, body } = {}) {
      const auth = authorize(sessionId)
      if (auth.error !== undefined) return auth.error
      const payload = isPlainObject(body) ? body : {}
      const owned = ownedProject(payload.projectId, auth.workspace)
      if (owned.error !== undefined) return owned.error
      const projectId = owned.project.id

      if (payload.action === 'delete') {
        if (!nonEmptyString(payload.nodeId)) {
          return staticError(400, 'invalid-arguments', 'delete 需要 nodeId')
        }
        const result = await store.deleteNode(projectId, payload.nodeId, { cascade: payload.cascade === true })
        return result.ok ? ok({ removed: result.removed }) : storeError(400, result)
      }
      if (payload.action !== 'create' && payload.action !== 'update') {
        return staticError(400, 'invalid-action', '未知 action')
      }
      if (!isPlainObject(payload.node)) return staticError(400, 'invalid-arguments', 'node 必须是对象')
      // 会话绑定字段只能由节点会话服务写：普通节点写入口一律剥离（create 落 null，
      // update 保留原记录值），避免伪造 chat ids 绕过 startActivation/sandbox pin。
      const nodeInput = stripChatSessionFields(payload.node)

      let input
      if (payload.action === 'update') {
        if (!nonEmptyString(nodeInput.id)) {
          return staticError(400, 'invalid-arguments', 'update 需要 node.id')
        }
        const existing = store.getNode(projectId, nodeInput.id)
        if (existing === undefined) return staticError(404, 'unknown-node', '节点不存在')
        input = { ...existing, ...nodeInput, projectId }
      } else {
        const id = nonEmptyString(nodeInput.id)
          ? nodeInput.id
          : `node-${Date.now().toString(36)}-${uniqueSuffix()}`
        // create never upserts: a client-supplied id that already exists is a
        // conflict, not a silent overwrite of another node's record.
        if (store.getNode(projectId, id) !== undefined) {
          return staticError(409, 'duplicate-id', '节点 id 已存在')
        }
        input = { ...nodeInput, projectId, id }
      }
      const result = await store.putNode(input)
      return result.ok ? ok({ node: result.node }) : storeError(400, result)
    },

    /**
     * Open (creating when needed) the continuable node session.
     *
     * `sessionId` in the body is the authenticated driver; the project must be
     * owned by that live session's workspace. The service is the only creator:
     * this handler maps its error codes to static HTTP responses.
     *
     * @param {{sessionId?: string, body?: object}} input
     */
    async sessionOpen({ sessionId, body } = {}) {
      const auth = authorize(sessionId)
      if (auth.error !== undefined) return auth.error
      const payload = isPlainObject(body) ? body : {}
      const owned = ownedProject(payload.projectId, auth.workspace)
      if (owned.error !== undefined) return owned.error
      if (!nonEmptyString(payload.nodeId)) {
        return staticError(400, 'invalid-arguments', 'nodeId 必填')
      }
      if (typeof openSession !== 'function') {
        return staticError(500, 'session-service-unavailable', '节点会话服务不可用')
      }

      let result
      try {
        result = await openSession({
          driverSessionId: sessionId,
          projectId: owned.project.id,
          nodeId: payload.nodeId,
        })
      } catch {
        return staticError(500, 'internal-error', '编排台服务内部错误')
      }
      if (result === null || result === undefined || result.ok !== true) {
        const code = typeof result?.code === 'string' && result.code !== '' ? result.code : 'activation-failed'
        const mapped = SESSION_ERRORS[code] ?? [500, '节点会话创建失败']
        return staticError(mapped[0], code, mapped[1])
      }
      return ok(result.data)
    },
  }
}

/**
 * Read one JSON object body with our own 64 KiB gate. Returns `{ body }` or
 * `{ error }` (already a static Response).
 */
async function readJsonBody(request) {
  let text
  try {
    text = await request.text()
  } catch {
    return { error: staticError(400, 'invalid-body', '请求体不可读') }
  }
  const bytes = new TextEncoder().encode(text).length
  if (bytes > MAX_BODY_BYTES) return { error: staticError(413, 'body-too-large', '请求体过大') }
  if (text.trim() === '') return { error: staticError(400, 'invalid-body', '请求体必须是 JSON 对象') }
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return { error: staticError(400, 'invalid-body', '请求体必须是 JSON 对象') }
  }
  if (!isPlainObject(body)) return { error: staticError(400, 'invalid-body', '请求体必须是 JSON 对象') }
  return { body }
}

async function dispatch(handler, request, { withBody }) {
  try {
    const url = new URL(request.url)
    if (!withBody) return await handler({ sessionId: url.searchParams.get('sessionId') ?? undefined, url })
    const parsed = await readJsonBody(request)
    if (parsed.error !== undefined) return parsed.error
    return await handler({ sessionId: parsed.body.sessionId, body: parsed.body, url })
  } catch {
    // Carrier/handler failure: answer with a static body, never the exception.
    return staticError(500, 'internal-error', '编排台服务内部错误')
  }
}

/**
 * Register the exact routes on the official `connection.fetch` channel.
 *
 * @param {{fetch?: {register?: Function}}} connection the host connection service
 * @param {object} handlers result of {@link makeRouteHandlers}
 * @param {{log?: (message: string) => void}} [options] optional warn sink
 * @returns {() => void} idempotent disposer (each registration also binds to
 *   the reading fiber through the host's own `owner.effect`)
 */
export function registerChannelRoutes(connection, handlers, options = {}) {
  const register = connection?.fetch?.register
  if (typeof register !== 'function') {
    throw new TypeError('registerChannelRoutes requires ctx.connection.fetch.register')
  }
  const disposers = []
  const registerRoute = (path, methods, handlerName) => {
    const handler = handlers[handlerName]
    if (typeof handler !== 'function') {
      options.log?.(`[orchestrator] connection.fetch 路由 ${path} 缺少 handler ${handlerName}`)
      return false
    }
    const route = {
      path,
      methods,
      requestBody: 'buffered',
      fetch: (request) => dispatch(handler, request, { withBody: handlerName !== 'state' }),
    }
    try {
      disposers.push(register(route))
      return true
    } catch (error) {
      options.log?.(`[orchestrator] connection.fetch 路由 ${path} 注册失败（${error instanceof Error ? error.name : 'unknown'}）`)
      return false
    }
  }

  const routeSpecs = [
    ['/api/orchestrator/state', ['GET'], 'state'],
    ['/api/orchestrator/project', ['POST'], 'project'],
    ['/api/orchestrator/node', ['POST'], 'node'],
    ['/api/orchestrator/session/open', ['POST'], 'sessionOpen'],
    ['/api/orchestrator/action', ['POST'], 'action'],
  ]
  const registered = routeSpecs
    .filter(([path, methods, handlerName]) => registerRoute(path, methods, handlerName))
    .length

  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    for (const disposable of disposers.splice(0)) {
      try {
        const result = disposable?.()
        if (result !== null && result !== undefined && typeof result.then === 'function') result.catch(() => {})
      } catch {
        // Teardown must never block the fiber unload.
      }
    }
  }
  if (registered !== routeSpecs.length) {
    options.log?.(`[orchestrator] connection.fetch 只注册成功 ${registered}/${routeSpecs.length} 条路由`)
  }
  return dispose
}
