/**
 * 编排台 host 半边（P1）。
 *
 * 装配顺序：
 *
 *   1. `inject` 宿主服务（tools/connection/agents/subagents）；
 *   2. `storageDomain` + `agents` 可用时打开 `orchestrator` 存储域
 *      （`src/host/domain-open.js`：单飞 + `already-open` 重试 + 卸载关闭）；
 *   3. 建唯一 writer `createStore(domain)`（`src/host/store.js`）；
 *   4. 注册 agent 工具 `orch_project` / `orch_node` / `orch_status`
 *      （`src/host/tools.js`；工作区从 `exec.agent.session.header.cwd` 现取，
 *      不信任工具参数）；
 *   5. 注册官方 `connection.fetch` 七条 exact 路由
 *      （`src/host/routes.js`：GET projects / GET state / POST project /
 *      POST node / POST action / POST session/open / POST session/ensure）。
 *      编排台是全局面：项目读写不按 on-screen 会话的工作区过滤；只有
 *      `session/open` 需要 live driver，`session/ensure` 负责为没有会话的
 *      工作区准备一个普通会话；
 *   6. `agents` + `subagents` 可用时装配节点会话服务
 *      （`src/host/sessions.js`：`startActivation` + `workspace-write` pin +
 *      `chatSessionId` 落库），交给 `session/open`。
 *
 * P0 的探针工具、自建 webServer dev 路由与通道对照探针已在 P1 收尾删除
 * （结论见 `docs/superpowers/spikes/`）；本文件只剩正式装配。任一可选服务
 * 缺席只降级对应能力并记一条 warn，不拖挂 apply。
 */
import { closeDomain, openDomain } from './src/host/domain-open.js'
import { createPlanService } from './src/host/plan.js'
import { makeRouteHandlers, registerChannelRoutes } from './src/host/routes.js'
import { createNodeSessionService } from './src/host/sessions.js'
import { createStore } from './src/host/store.js'
import { makeToolDefinitions } from './src/host/tools.js'

export const name = 'orchestrator'
export const inject = ['tools', 'connection', 'agents', 'subagents']

export function apply(ctx) {
  ctx.logger?.info?.('[orchestrator] host loaded')

  // ── 正式 host 面：storage domain + agent 工具 + 官方写/读通道 ──
  //
  // storageDomain 不可用时只记一条 warn（不影响 apply）；打开 domain →
  // createStore → 注册三个工具 → 注册 connection.fetch 四条 exact 路由；
  // 卸载时先摘路由、再关 domain。
  let disposed = false
  ctx.effect(() => () => { disposed = true }, 'orchestrator: disposed flag')

  ctx.inject(['storageDomain', 'agents'], (storageCtx) => {
    const openPending = (async () => {
      const handle = await openDomain(storageCtx)
      try {
        if (disposed) {
          await closeDomain(handle)
          return undefined
        }
        const store = createStore(handle.domain)
        const agents = readService(storageCtx, 'agents')
        const workspaceRegistry = readService(ctx, 'workspaceRegistry')
        const sessionController = readService(ctx, 'sessionController')
        const listWorkspaces = () => {
          try {
            const entries = workspaceRegistry?.list?.() ?? []
            return entries.map(entry => ({
              id: typeof entry?.id === 'string' ? entry.id : '',
              path: typeof entry?.path === 'string' ? entry.path : '',
              title: typeof entry?.title === 'string' ? entry.title : '',
              sessionCount: Array.isArray(entry?.sessionIds) ? entry.sessionIds.length : 0,
            }))
          } catch {
            return []
          }
        }
        const ensureDriver = createDriverEnsurer({ agents, sessionController, workspaceRegistry, log: (message) => ctx.logger?.warn?.(message) })

        // Tool calls carry their caller through `exec.agent`: the session header
        // cwd is the workspace and the agent id is the sessionId. Nothing is
        // trusted from tool arguments for ownership.
        const workspaceOf = (exec) => {
          const agent = exec?.agent
          const cwd = agent?.session?.header?.cwd
          if (typeof cwd !== 'string' || cwd === '') return undefined
          return { cwd, sessionId: typeof agent?.id === 'string' ? agent.id : undefined }
        }

        // Channel requests name their session in the payload; only a LIVE
        // agent resolves, and its header cwd is the only workspace accepted.
        const lookupWorkspace = (sessionId) => {
          if (typeof sessionId !== 'string' || sessionId === '') return undefined
          let agent
          try {
            agent = agents?.get(sessionId)
          } catch {
            return undefined
          }
          const cwd = agent?.session?.header?.cwd
          return typeof cwd === 'string' && cwd !== '' ? { cwd } : undefined
        }

        // 节点会话服务需要 agents（driver/child 身份）+ subagents
        // （startActivation）。`subagents` 由插件级 `export const inject` 保证，
        // 这里从外层 ctx 读取（不加入子 inject，避免它缺失时把 storageDomain/
        // agents 整组拖挂）；拿不到时只降级 session/open，其余面照常装配。
        const subagents = readService(ctx, 'subagents')
        let openSession
        if (agents !== undefined && subagents !== undefined && typeof subagents.startActivation === 'function') {
          try {
            openSession = createNodeSessionService({ store, subagents, agents }).openForNode
          } catch (error) {
            warn(ctx, '节点会话服务装配失败', error)
          }
        }
        if (openSession === undefined) {
          ctx.logger?.warn?.('[orchestrator] session/open 未装配：agents/subagents 服务不可用')
        }

        const planService = createPlanService({ store })
        const definitions = makeToolDefinitions({ store, workspaceOf, planService })
        for (const definition of definitions) {
          try {
            storageCtx.tools.register(definition)
          } catch (error) {
            // 工具重名/无效 schema 只失效这一个工具，不中断其余接线。
            warn(ctx, `工具 ${definition?.name} 注册失败`, error)
          }
        }

        const handlers = makeRouteHandlers({
          store,
          lookupWorkspace,
          openSession,
          planService,
          listWorkspaces,
          ensureDriver,
        })
        const connection = readService(storageCtx, 'connection')
        let disposeRoutes
        if (connection !== undefined && connection !== null && typeof connection.fetch?.register === 'function') {
          try {
            disposeRoutes = registerChannelRoutes(connection, handlers, { log: (message) => ctx.logger?.warn?.(message) })
          } catch (error) {
            warn(ctx, 'connection.fetch 通道注册失败', error)
          }
        } else {
          ctx.logger?.warn?.('[orchestrator] 通道未注册：ctx.connection 服务不可用')
        }
        // 通道注册器自己也绑定在读取 fiber 上；外层 effect 再兜一层，保证 reload
        // 时先摘路由再关 domain（否则迟到的请求会打到已关闭的 domain）。
        storageCtx.effect(
          () => () => { try { disposeRoutes?.() } catch { /* fiber 卸载不因摘路由失败而中断 */ } },
          'orchestrator: connection.fetch routes',
        )

        ctx.logger?.info?.(`[orchestrator] host ready: domain 'orchestrator' opened at ${handle.openedAt}, tools=${definitions.length}`)
        return handle
      } catch (error) {
        // Opening succeeded but wiring failed: release the domain so the next
        // reload does not see `already-open` forever.
        await closeDomain(handle).catch(() => {})
        throw error
      }
    })()

    // No caller observes the rejection: the plugin keeps its apply() alive
    // (client panel still loads) instead of failing the whole host half, and
    // the reload path retries with a fresh child context.
    openPending.catch((error) => {
      warn(ctx, 'host 初始化失败，工具/通道不可用', error)
    })

    // The caller owns the handle: close it when this fiber is disposed. Awaiting
    // the open also covers a close racing a late successful open.
    storageCtx.effect(
      () => async () => {
        const handle = await openPending.catch(() => undefined)
        if (handle !== undefined) await closeDomain(handle).catch(() => {})
      },
      'orchestrator: storage domain lifetime',
    )
  })
}

/** 按名字读可选服务（不能用属性代理：未注入的服务属性会抛）。 */
function readService(context, name) {
  try {
    if (typeof context?.get === 'function') return context.get(name)
    return context?.[name]
  } catch {
    return undefined
  }
}

/**
 * Resolve a live conversation in `cwd` or create one through the ordinary
 * session controller. The orchestrator is global: node conversations must work
 * even when the user has never opened a session in that workspace.
 *
 * The created session is an ordinary workspace conversation (visible in the
 * sidebar once attached); it is only used as the activation parent for the
 * node's child session, not shown by the orchestrator itself.
 */
function createDriverEnsurer({ agents, sessionController, workspaceRegistry, log } = {}) {
  const inflight = new Map()
  const liveIn = (cwd) => {
    let list
    try {
      list = typeof agents?.list === 'function' ? agents.list() : []
    } catch {
      list = []
    }
    return (Array.isArray(list) ? list : []).find(agent => agent?.session?.header?.cwd === cwd)
  }
  const waitForLive = async (sessionId) => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      let agent
      try {
        agent = typeof agents?.get === 'function' ? agents.get(sessionId) : undefined
      } catch {
        agent = undefined
      }
      if (agent?.session !== undefined) return agent
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return undefined
  }
  return async function ensureDriver(cwd) {
    if (typeof cwd !== 'string' || cwd === '') return { ok: false, code: 'driver-unavailable' }
    const live = liveIn(cwd)
    if (live !== undefined) return { ok: true, sessionId: live.id }
    if (typeof sessionController?.create !== 'function') return { ok: false, code: 'driver-unavailable' }
    const running = inflight.get(cwd)
    if (running !== undefined) return running
    const promise = (async () => {
      try {
        let workspace
        try {
          workspace = typeof workspaceRegistry?.resolveByPath === 'function'
            ? await workspaceRegistry.resolveByPath(cwd)
            : undefined
        } catch {
          workspace = undefined
        }
        const created = await sessionController.create(
          workspace === undefined ? { cwd } : { workspaceId: workspace.id },
        )
        const sessionId = typeof created?.sessionId === 'string' ? created.sessionId : ''
        if (sessionId === '') return { ok: false, code: 'driver-unavailable' }
        const agent = await waitForLive(sessionId)
        if (agent === undefined) return { ok: false, code: 'driver-unavailable' }
        return { ok: true, sessionId }
      } catch (error) {
        log?.('[orchestrator] 无法为项目工作区准备驱动会话')
        return { ok: false, code: 'driver-unavailable' }
      }
    })().finally(() => { inflight.delete(cwd) })
    inflight.set(cwd, promise)
    return promise
  }
}

/** 日志只带错误级别信息，不打印存储/请求内容。 */
function warn(ctx, message, error) {
  const reason = typeof error?.code === 'string' && error.code !== ''
    ? error.code
    : (typeof error?.stage === 'string' && error.stage !== '' ? error.stage : (error?.name ?? 'unknown'))
  ctx.logger?.warn?.(`[orchestrator] ${message}（${reason}）`)
}
