/**
 * 编排台 host 半边。
 *
 * P0 Task 1 做 bundle 装配；Task 2 加**临时**探针工具 `orch_p0_probe`（D1：建会话 /
 * 二次 followup / 冷恢复）；Task 3 加**临时** dev 路由（D2：编排台面板内嵌子会话，
 * 浏览器经本机 HTTP 把「发消息 / 中止」交给 Task 2 探针执行——client 半边不能直接
 * 调 agent.followup，理由见 `spike/routes.js` 头注释与 findings）。
 * 探针与路由都不做调度/存储，P1 换正式画布 + `connection.fetch` 时整体删除。
 *
 * P0-3 另加 `spike/channel.js`：注册官方 `connection.fetch` ping 与自建 webServer
 * ping 各一条（只读对照），用来实测两条通道的鉴权边界；同样在 P1 删除。
 *
 * P0-4 在 `spike/probes.js` 增加 `probe:'sandbox'`：验证子会话的沙箱模式继承与
 * 环境变量白名单（写靶只有临时隔离仓库 + 两个专用探针文件，P1 删除）。
 *
 * P0-5 在 `spike/probes.js` 增加 `probe:'capacity'`：并发建 count 个子会话测
 * `maxActiveSubagents`，读 `tokenMeter.measure`（字段/样例，不含会话 id），并观测
 * code-review 是否会自动审查节点会话（P1 删除）。
 *
 * P1 Task 4：装配 `src/host/sessions.js`（`startActivation` + sandbox pin +
 * `chatSessionId` 落库），并把它作为 `openSession` 交给路由层注册
 * `POST /api/orchestrator/session/open`。
 */
import { createProbes } from './spike/probes.js'
import { registerDevRoutes } from './spike/routes.js'
import { probeConnectionDispatch, registerChannelProbe } from './spike/channel.js'
import { closeDomain, openDomain } from './src/host/domain-open.js'
import { makeRouteHandlers, registerChannelRoutes } from './src/host/routes.js'
import { createNodeSessionService } from './src/host/sessions.js'
import { createStore } from './src/host/store.js'
import { makeToolDefinitions } from './src/host/tools.js'

export const name = 'orchestrator'
export const inject = ['tools', 'connection', 'agents', 'subagents']

/** 普通注册定义不走宿主的参数预校验（同 mr-loop/src/host/tools.js），所以 unknown 参数要在这里真实拒绝。 */
const objectSchema = (properties, required = []) => ({
  type: 'object',
  properties,
  ...(required.length === 0 ? {} : { required }),
  additionalProperties: false,
})

const unknownArgument = (parameters, args) => {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return null
  const allowed = new Set(Object.keys(parameters?.properties ?? {}))
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) return key
  }
  return null
}

const text = (value) => [{
  type: 'text',
  text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
}]

export function apply(ctx) {
  ctx.logger?.info?.('[orchestrator] P0 spike host loaded')

  const probes = createProbes(ctx)

  const probe = {
    name: 'orch_p0_probe',
    description: '编排台 P0 探针（临时工具）：验证节点会话创建 / 二次 followup / 冷恢复 / 沙箱继承与环境白名单 / 容量与成本。参数 probe=session-create|session-chat|session-resume|channel-dispatch|sandbox|capacity。',
    parameters: objectSchema({
      probe: {
        type: 'string',
        enum: ['session-create', 'session-chat', 'session-resume', 'channel-dispatch', 'sandbox', 'capacity'],
        description: '探针类型：session-create 建 continuable 子会话；session-chat 二次 followup；session-resume 冷恢复取证；channel-dispatch P0-3 进程内自证 /api/orchestrator/ping 已注册（不经 HTTP）；sandbox P0-4 子会话沙箱继承 + 环境变量白名单（隔离仓库取证，含一次显式 workspace-write override）；capacity P0-5 并发容量 / TokenMeter / code-review 干扰观测（只建子会话，不写文件）',
      },
      sessionId: { type: 'string', description: 'session-chat / session-resume 必填：session-create 返回的 sessionId' },
      text: { type: 'string', description: '可选：followup 文本（默认「第二轮：请回复 STILL-ALIVE」）' },
      count: { type: 'integer', minimum: 1, maximum: 32, description: 'capacity 可选：并发创建的子会话数（默认 4，上限 32）' },
    }, ['probe']),
    output: { schema: {}, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const unknown = unknownArgument(probe.parameters, args)
      if (unknown !== null) return { ok: false, code: 'invalid-arguments', message: `未知参数：${unknown}` }
      const caller = exec?.agent
      if (caller === undefined || caller === null) {
        return { ok: false, code: 'no-agent', message: '探针必须在会话内调用' }
      }
      if (args?.probe === 'session-create') return probes.sessionCreate(caller)
      if (args?.probe === 'session-chat') return probes.sessionChat(caller, args)
      if (args?.probe === 'session-resume') return probes.sessionResume(caller, args)
      // P0-3：进程内用官方共享 fetch handler 以 owner peer 派发一次 exact route，
      // 证明路由真的注册成功（curl 401 只证明鉴权在派发之前，不证明路由存在）。
      if (args?.probe === 'channel-dispatch') return probeConnectionDispatch(ctx)
      // P0-4：子会话沙箱继承 + env 白名单（写靶只有临时仓库/两个专用探针文件）。
      if (args?.probe === 'sandbox') return probes.sandbox(caller)
      // P0-5：并发容量 / TokenMeter / code-review 干扰（只建子会话，不写文件）。
      if (args?.probe === 'capacity') return probes.capacity(caller, args)
      return { ok: false, code: 'invalid-arguments', message: `未知 probe：${String(args?.probe)}` }
    },
  }

  ctx.tools.register(probe)

  // P0 临时 dev 路由（D2）：只在本机 spike 用；P1 换成 connection.fetch + 鉴权。
  // registerDevRoutes 自己处理「webServer 不可用」与「部分注册失败」，不会把 apply
  // 拖挂；ctx.effect 负责在插件卸载时把路由摘掉（fiber 重载不残留）。
  ctx.effect(() => registerDevRoutes(ctx, probes), 'orchestrator: p0 dev routes')

  // P0-3 通道鉴权对照探针：A=官方 connection.fetch（/api/orchestrator/ping，只有认证
  // owner peer 能到）；B=自建 webServer（/orchestrator-p0/ping，无 carrier 鉴权）。
  // registerChannelProbe 内部已 catch 单条注册失败（只 warn），不拖挂 apply；
  // ctx.effect 负责 fiber 重载时把两条路由都摘掉。
  ctx.effect(() => registerChannelProbe(ctx), 'orchestrator: p0-3 channel probe')

  // ── P1 正式 host 面（Task 3）：storage domain + agent 工具 + 官方写/读通道 ──
  //
  // 与 P0 spike 并存但互不依赖：storageDomain 不可用时 P0 工具照旧可用，P1 面
  // 只记一条 warn（不影响 apply）。打开 domain → createStore → 注册
  // orch_project/orch_node/orch_status 工具 → 注册 connection.fetch 四条 exact
  // 路由（GET state / POST project / POST node / POST session/open）；卸载时先摘
  // 路由、再关 domain。
  // domain 的 `already-open` 重试在 domain-open.js（10×100ms），覆盖 reload 时
  // 旧 fiber 尚未关闭的窗口。
  let disposed = false
  ctx.effect(() => () => { disposed = true }, 'orchestrator: p1 disposed flag')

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

        // Task 4：节点会话服务需要 agents（driver/child 身份）+ subagents
        // （startActivation）。`subagents` 由插件级 `export const inject` 保证，
        // 这里从外层 ctx 读取（不加入子 inject，避免它缺失时把 storageDomain/
        // agents 整组拖挂）；拿不到时只降级 session/open，P1 其余面照常装配。
        const subagents = readService(ctx, 'subagents')
        let openSession
        if (agents !== undefined && subagents !== undefined && typeof subagents.startActivation === 'function') {
          try {
            openSession = createNodeSessionService({ store, subagents, agents }).openForNode
          } catch (error) {
            warn(ctx, 'P1 节点会话服务装配失败', error)
          }
        }
        if (openSession === undefined) {
          ctx.logger?.warn?.('[orchestrator] P1 session/open 未装配：agents/subagents 服务不可用')
        }

        const definitions = makeToolDefinitions({ store, workspaceOf })
        for (const definition of definitions) {
          try {
            storageCtx.tools.register(definition)
          } catch (error) {
            // 工具重名/无效 schema 只失效这一个工具，不中断其余接线。
            warn(ctx, `P1 工具 ${definition?.name} 注册失败`, error)
          }
        }

        const handlers = makeRouteHandlers({ store, lookupWorkspace, openSession })
        const connection = readService(storageCtx, 'connection')
        let disposeRoutes
        if (connection !== undefined && connection !== null && typeof connection.fetch?.register === 'function') {
          try {
            disposeRoutes = registerChannelRoutes(connection, handlers, { log: (message) => ctx.logger?.warn?.(message) })
          } catch (error) {
            warn(ctx, 'P1 connection.fetch 通道注册失败', error)
          }
        } else {
          ctx.logger?.warn?.('[orchestrator] P1 通道未注册：ctx.connection 服务不可用')
        }
        // 通道注册器自己也绑定在读取 fiber 上；外层 effect 再兜一层，保证 reload
        // 时先摘路由再关 domain（否则迟到的请求会打到已关闭的 domain）。
        storageCtx.effect(
          () => () => { try { disposeRoutes?.() } catch { /* fiber 卸载不因摘路由失败而中断 */ } },
          'orchestrator: p1 connection.fetch routes',
        )

        ctx.logger?.info?.(`[orchestrator] P1 host ready: domain 'orchestrator' opened at ${handle.openedAt}, tools=${definitions.length}`)
        return handle
      } catch (error) {
        // Opening succeeded but wiring failed: release the domain so the next
        // reload does not see `already-open` forever.
        await closeDomain(handle).catch(() => {})
        throw error
      }
    })()

    // No caller observes the rejection: the plugin keeps its P0 surface instead
    // of failing apply, and the reload path retries with a fresh child context.
    openPending.catch((error) => {
      warn(ctx, 'P1 host 初始化失败，P1 工具/通道不可用', error)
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

/** 日志只带错误级别信息，不打印存储/请求内容。 */
function warn(ctx, message, error) {
  const reason = typeof error?.code === 'string' && error.code !== ''
    ? error.code
    : (typeof error?.stage === 'string' && error.stage !== '' ? error.stage : (error?.name ?? 'unknown'))
  ctx.logger?.warn?.(`[orchestrator] ${message}（${reason}）`)
}
