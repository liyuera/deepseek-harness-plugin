/**
 * 编排台 host 半边（P1）。
 *
 * 装配顺序：
 *
 *   1. `inject` 宿主服务（tools/connection/agents/subagents）；
 *   2. `storageDomain` + `agents` 可用时打开 `orchestrator` 存储域
 *      （`src/host/domain-open.js`：单飞 + `already-open` 重试 + 卸载关闭）；
 *   3. 建唯一 writer `createStore(domain)`（`src/host/store.js`）；
 *   4. 注册 agent 工具 `orch_project` / `orch_node` / `orch_status` / `orch_scan` / `orch_plan` / `orch_submit_result` / `orch_impact` / `orch_propose`
 *      （`src/host/tools.js`；工作区从 `exec.agent.session.header.cwd` 现取，
 *      不信任工具参数）；
 *   5. 装配每项目主控 Session 服务（`src/host/project-agent.js`）：
 *      project 持久化 `plannerSessionId`，cwd=项目目录，创建/恢复后 pin
 *      `workspace-write`；规划按钮和后续 P3 调度都以它为主控 agent；
 *   6. 注册官方 `connection.fetch` 十条 exact 路由
 *      （`src/host/routes.js`：GET projects / GET state / POST project /
 *      POST node / POST action / POST session/open / POST session/ensure /
 *      POST plan/draft）。
 *      编排台是全局面：项目读写不按 on-screen 会话的工作区过滤；只有
 *      `session/open` 需要 live driver，`session/ensure` 负责为没有会话的
 *      工作区准备一个普通会话；
 *   7. `agents` + `subagents` 可用时装配节点会话服务
 *      （`src/host/sessions.js`：`startActivation` + `workspace-write` pin +
 *      `chatSessionId` 落库），交给 `session/open`。
 *
 * P0 的探针工具、自建 webServer dev 路由与通道对照探针已在 P1 收尾删除
 * （结论见 `docs/superpowers/spikes/`）；本文件只剩正式装配。任一可选服务
 * 缺席只降级对应能力并记一条 warn，不拖挂 apply。
 */
import { randomUUID } from 'node:crypto'
import { closeDomain, openDomain } from './src/host/domain-open.js'
import { createPlanService } from './src/host/plan.js'
import { makeRouteHandlers, registerChannelRoutes } from './src/host/routes.js'
import { createNodeSessionService } from './src/host/sessions.js'
import { createWorkerToolGuard } from './src/host/worker-tool-guard.js'
import { createPlannerNoticeGuard } from './src/host/planner-notice-guard.js'
import { createSessionUsageTracker } from './src/host/session-usage-tracker.js'
import { createStore } from './src/host/store.js'
import { createHub, withPubSub } from './src/host/pubsub.js'
import { createAuditLog, withAuditStore } from './src/host/audit.js'
import { createFileAudit } from './src/host/audit-files.js'
import { createDriverEnsurer } from './src/host/driver.js'
import { createProjectAgentService } from './src/host/project-agent.js'
import { createHostEngine } from './src/host/engine/host-engine.js'
import { createProposalService } from './src/host/engine/proposals.js'
import { createPropagationService } from './src/host/engine/propagation.js'
import { createPlanApprover } from './src/host/plan-approver.js'
import { createChangesetService } from './src/host/engine/changeset-service.js'
import { createBlindReviewer } from './src/host/blind-reviewer.js'
import { createAuditReviewService } from './src/host/engine/audit-review.js'
import { makeToolDefinitions } from './src/host/tools.js'

export const name = 'orchestrator'
export const inject = ['tools', 'connection', 'agents', 'subagents']

export function apply(ctx) {
  ctx.logger?.info?.('[orchestrator] host loaded')

  // P7 计量：全局累计会话 provider 用量。continuable 子会话冷恢复后是新的 Session
  // 对象，创建期引用读不到工作轮 usage；按 session id 监听 session/event 才跨 resume
  // 连续（attempt.cost / 预算结算吃这里的数据）。
  const usageTracker = createSessionUsageTracker()
  ctx.on('session/event', (session, event) => usageTracker.record(session?.id, event))

  // ── 正式 host 面：storage domain + agent 工具 + 官方写/读通道 ──
  //
  // storageDomain 不可用时只记一条 warn（不影响 apply）；打开 domain →
  // createStore → 注册工具 → 注册 connection.fetch 十条 exact 路由；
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
        // P6-01：写操作统一经 pub-sub 发布，客户端通过 SSE 订阅读取状态。
        const hub = createHub({ log: (message) => ctx.logger?.warn?.(message) })
        const rawStore = createStore(handle.domain)
        const store = withPubSub(rawStore, hub)
        // 启动修复（幂等）：旧版本的容器聚合把系统门禁（计划审批/影响门禁）也算进去，
        // 审批一进 awaiting-human 就把项目根写成 awaiting-human。这里按新规则重算一次，
        // 避免升级后画布继续显示「项目名 待人工」。规划中的项目不聚合（store 内部跳过）。
        void (async () => {
          try {
            for (const project of store.listProjects()) {
              if (typeof project?.id !== 'string' || project.id === '') continue
              await store.recomputeContainers(project.id)
              // 终审门禁是进程内的：重启后没人会再收尾，running 一律落成 blocked 并写明原因，
              // 否则画布上会永远挂着一个「终审中」。
              for (const node of store.listNodes(project.id)) {
                if (node?.system !== true || typeof node.id !== 'string' || node.status !== 'running') continue
                // 计划审批分片：进程内子会话，重启后没人收尾。
                if (node.id.startsWith('sys:plan-approval-v') && node.id.includes('-sub-')) {
                  await store.putNode({ ...node, status: 'blocked', lastFail: '审批中断：服务重启', updatedAt: Date.now() })
                  continue
                }
                // 终审门禁是进程内的：重启后没人会再收尾，running 一律落成 blocked 并写明原因。
                if (node.id === 'sys:plan-final-review' || node.id.startsWith('sys:plan-final-review-v')) {
                  await store.putNode({ ...node, status: 'blocked', lastFail: '终审未完成：服务重启', updatedAt: Date.now() })
                }
              }
            }
          } catch (error) {
            warn(ctx, '容器状态重算失败', error)
          }
        })()
        // P6-04：操作日志（存储表 + 文件 `项目/日期/类型.log`）。
        const fileAudit = createFileAudit({
          ...(typeof process.env.DSH_ORCHESTRATOR_LOG_DIR === 'string' && process.env.DSH_ORCHESTRATOR_LOG_DIR !== ''
            ? { root: process.env.DSH_ORCHESTRATOR_LOG_DIR }
            : {}),
          projectNameOf: (projectId) => rawStore.getProject(projectId)?.name,
        })
        const audit = createAuditLog({ fileLog: fileAudit })
        // engine 的自动写库统一记为 engine 类型；tools 的写库记为 agent。
        const engineStore = withAuditStore(store, audit, { actor: { kind: 'engine' }, source: 'engine' })
        const toolStore = withAuditStore(store, audit, { actor: { kind: 'agent' }, source: 'tool' })
        const agents = readService(storageCtx, 'agents')
        // P2 token 压缩：节点 worker 的 preset 管不到 profile 全局工具（cua/chrome_*/
        // wx_mp_*/orch_* 管理面等，实测约 18k tokens/请求），用 agent 作用域的
        // tools.restrict 白名单收窄。restrict 是运行时层（不落库），所以监听
        // agent/created 覆盖「新建 + 冷恢复」两条路径；插件晚装载/热重载时再补扫
        // 已 live 的 agent。详见 src/host/worker-tool-guard.js。
        try {
          const workerToolGuard = createWorkerToolGuard({
            store,
            tools: readService(ctx, 'tools') ?? ctx.tools,
            onError: (error) => warn(ctx, 'worker 工具白名单下发失败', error),
          })
          ctx.on('agent/created', (payload) => workerToolGuard.handleAgentCreated(payload))
          const applied = workerToolGuard.applyLiveAgents(agents)
          if (applied > 0) ctx.logger?.info?.(`[orchestrator] worker tool guard applied to ${applied} live agent(s)`)
        } catch (error) {
          warn(ctx, 'worker 工具白名单装配失败', error)
        }
        // P3 token 压缩：worker settle 时宿主会给项目主控 planner 投 `subagent-settled`
        // 通知，planner 收到就会开一轮「看状态/重试」的管理回合。真机项目 4 实测：
        // 主控会话 28.6M tokens 里 28.0M（97.9%）都是这种通知回合，约占项目总消耗
        // 9–10%。引擎只靠 claim 轮询 + watchdog，不依赖这条通知，所以在回合开始前
        // 撤掉（`settings.workerNotices='keep'` 可退回旧行为）。见 planner-notice-guard.js。
        try {
          const plannerNoticeGuard = createPlannerNoticeGuard({
            store,
            onDropped: (info) => ctx.logger?.debug?.(
              `[orchestrator] dropped worker settlement notice project=${info.projectId ?? '?'} session=${info.sessionId ?? '?'}`,
            ),
          })
          ctx.on('agent/inbox/inserted', (payload) => plannerNoticeGuard.handleInboxInserted(payload))
        } catch (error) {
          warn(ctx, 'planner 通知守卫装配失败', error)
        }
        // Do not cache optional services at cold-start: sessionController and
        // workspaceRegistry may become active after this plugin's fiber. Resolve
        // them per call instead.
        const sessionController = {
          create (request) {
            const controller = readService(ctx, 'sessionController')
            if (typeof controller?.create !== 'function') throw new Error('session-controller-unavailable')
            return controller.create(request)
          },
          async resolveAgent (sessionId) {
            const controller = readService(ctx, 'sessionController')
            if (typeof controller?.resolveAgent !== 'function') return undefined
            return controller.resolveAgent(sessionId)
          },
          async rename (request) {
            const controller = readService(ctx, 'sessionController')
            if (typeof controller?.rename !== 'function') return undefined
            return controller.rename(request)
          },
        }
        const workspaceRegistry = {
          list () {
            try {
              const registry = readService(ctx, 'workspaceRegistry')
              return typeof registry?.list === 'function' ? registry.list() : []
            } catch {
              return []
            }
          },
          async resolveByPath (path) {
            try {
              const registry = readService(ctx, 'workspaceRegistry')
              return typeof registry?.resolveByPath === 'function' ? await registry.resolveByPath(path) : undefined
            } catch {
              return undefined
            }
          },
        }
        const listWorkspaces = () => {
          try {
            return workspaceRegistry.list().map(entry => ({
              id: typeof entry?.id === 'string' ? entry.id : '',
              path: typeof entry?.path === 'string' ? entry.path : '',
              title: typeof entry?.title === 'string' ? entry.title : '',
              sessionCount: Array.isArray(entry?.sessionIds) ? entry.sessionIds.length : 0,
            }))
          } catch {
            return []
          }
        }
        const ensureDriver = createDriverEnsurer({ agents, sessionController, log: (message) => ctx.logger?.warn?.(message) })
        // P4：角色窄预设不可用（旧宿主/未装 preset 服务）时回退继承父预设，只记 warn。
        const onPresetFallback = (preset, code) => ctx.logger?.warn?.(
          `[orchestrator] 角色 preset "${preset}" 不可用（${code}），该会话回退继承父 preset`,
        )
        const projectAgent = createProjectAgentService({ store, agents, sessionController, workspaceRegistry, onPresetFallback })
        // Upgrade path: older builds attached planners to workspaces. Repair in
        // the background without prompting them; failures are best-effort.
        void projectAgent.reconcilePlanners().catch(() => {})
        const ensurePlanner = (projectId) => projectAgent.ensureProjectAgent(projectId)
        /**
         * Queue one planning prompt on the live project planner. The planner is
         * always pinned by project-agent; this only delivers the message and
         * avoids the Remote prompt-admission path (which is client-scoped in
         * some profiles). A click maps to exactly one followup.
         */
        const promptSession = async ({ sessionId, text, content } = {}) => {
          let agent
          try {
            agent = agents?.get?.(sessionId)
          } catch {
            agent = undefined
          }
          if (agent?.session === undefined || typeof agent.followup !== 'function') {
            return { ok: false, code: 'prompt-unavailable' }
          }
          // 文本规划仍是一条 text block；带附件时 route 会传入 admitPromptContent 的
          // 已准入块（text + ImageBlock/FileBlock 引用），图片直接进模型请求，文件由
          // 请求组装投影成只读路径文本。
          const blocks = Array.isArray(content) && content.length > 0
            ? content
            : [{ type: 'text', text: typeof text === 'string' ? text : '' }]
          try {
            agent.followup({
              id: randomUUID(),
              role: 'user',
              content: blocks,
              source: { kind: 'user', rpcId: randomUUID() },
            })
            return { ok: true }
          } catch (error) {
            const detail = typeof error?.code === 'string' && error.code !== ''
              ? error.code
              : (typeof error?.name === 'string' ? error.name : 'unknown')
            return { ok: false, code: 'prompt-failed', detail }
          }
        }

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
        // P7：tokenMeter 用来给 attempt 计量 provider 用量（缺失时降级为不计数，
        // 不阻断执行；它在宿主是可选服务，不能进入顶层 inject 拖挂整个插件）。
        // 传懒解析函数：可选服务可能在编排台 fiber 之后才激活（与 sessionController 同理）。
        const tokenMeter = () => readService(ctx, 'tokenMeter')
        let openSession
        if (agents !== undefined && subagents !== undefined && typeof subagents.startActivation === 'function') {
          try {
            // P1：节点 worker 用独立 preset（presets/orchestrator-worker.patch.yml，
            // 只留 bash/fs/fs-search + 短人格，压掉固定前缀里的工具 schema 与 skills
            // 目录）。preset 未注册/宿主无 agent-presets 服务时服务层自动回退继承
            // 父 preset，这里只记一条 warn，不影响建会话。
            const onPresetFallback = (preset, code) => ctx.logger?.warn?.(
              `[orchestrator] worker preset "${preset}" 不可用（${code}），节点会话回退继承父 preset`,
            )
            openSession = createNodeSessionService({ store, subagents, agents, tokenMeter, usageTracker, onPresetFallback }).openForNode
          } catch (error) {
            warn(ctx, '节点会话服务装配失败', error)
          }
        }
        if (openSession === undefined) {
          ctx.logger?.warn?.('[orchestrator] session/open 未装配：agents/subagents 服务不可用')
        }

        // 执行引擎（P3-13）：需要 live 驱动判定（agents）、turn 投递（subagents）
        // 与节点会话创建（openSession）。任一缺失时引擎路由降级为
        // `engine-unavailable` 静态 503，其余面照常。
        let engineService
        let disposeEngine
        if (agents !== undefined && subagents !== undefined
          && typeof openSession === 'function'
          && typeof subagents.sendMessage === 'function') {
          try {
            // 宿主并发容量：maxActiveSubagents 是 volatile 配置，按 tick 读取；
            // 读不到时退回 DSH 默认值 8（避免默认 maxWorkers=10 直接越过宿主上限）。
            const capacityOf = () => {
              try {
                const value = subagents?.config?.maxActiveSubagents
                if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
                  const limit = value.get()
                  if (Number.isInteger(limit) && limit > 0) return limit
                }
              } catch {
                // fall through
              }
              return 8
            }
            const hostEngine = createHostEngine({ store: engineStore, agents, subagents, openSession, ensureDriver, audit, capacity: capacityOf })
            engineService = hostEngine.engineService
            disposeEngine = hostEngine.dispose
            // P5-01：插件重载/应用重启后自动恢复 running 项目（失败只 warn，不拖挂 apply）。
            void hostEngine.resumeAll()
              .then((resumed) => {
                const started = Array.isArray(resumed?.results) ? resumed.results.filter((item) => item.ok === true).length : 0
                if (started > 0) ctx.logger?.info?.(`[orchestrator] engine resumed ${started} running project(s)`)
              })
              .catch((error) => warn(ctx, '引擎自动恢复失败', error))
          } catch (error) {
            warn(ctx, '执行引擎装配失败', error)
          }
        }
        if (engineService === undefined) {
          ctx.logger?.warn?.('[orchestrator] engine 路由降级：agents/subagents/节点会话服务不可用')
        }

        const planService = createPlanService({ store: toolStore })
        // v2/S1：变更集/需求服务（写经 toolStore 审计；策略判定/失效传播见 changeset-service）。
        const startEngine = async ({ projectId, sessionId }) => {
          if (engineService === undefined || typeof engineService.start !== 'function') {
            return { ok: false, code: 'engine-unavailable' }
          }
          return engineService.start({ projectId, sessionId })
        }
        const changesetService = createChangesetService({
          store: toolStore,
          audit: (input) => audit.record(input),
          startEngine,
        })
        // P6-17：计划审批员（子代理审计划，通过/驳回+理由）；不可用时保留人工审批。
        const planApprover = agents !== undefined && subagents !== undefined
          && typeof subagents.startActivation === 'function'
          ? createPlanApprover({ planService, store: engineStore, agents, subagents, ensureDriver, audit, onPresetFallback })
          : undefined
        // S3/S5：抽样复核服务（工具与 /audit 路由共用）。
        const auditReviewService = createAuditReviewService({ store: toolStore, audit })
        // S2/S3：盲评审查者（独立子代理，只看契约/改动/证据）。
        const blindReviewer = agents !== undefined && subagents !== undefined
          && typeof subagents.startActivation === 'function'
          ? createBlindReviewer({ store: toolStore, agents, subagents, ensureDriver, audit, onPresetFallback })
          : undefined
        // P4-03：提议服务同时供工具（orch_propose）与路由（影响卡决策）使用。
        const proposalService = createProposalService({ store })
        const propagationService = createPropagationService({ store })
        const definitions = makeToolDefinitions({
          store: toolStore,
          workspaceOf,
          planService,
          proposalService,
          forgetProject: (projectId) => engineService?.forgetProject?.({ projectId }),
          changesetService,
          auditReviewService,
          ...(blindReviewer !== undefined ? { blindReviewer } : {}),
          startEngine,
          ...(planApprover !== undefined ? { planApprover } : {}),
          // 工具层吞异常是为了不把存储错误泄露给模型；宿主日志必须留一份，否则无从定位。
          onError: ({ tool, error }) => {
            const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
            warn(ctx, `工具 ${String(tool)} 执行失败 → ${detail}`, error)
            if (error instanceof Error && typeof error.stack === 'string') ctx.logger?.debug?.(error.stack)
          },
        })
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
          // 官方附件服务：规划 composer 粘贴的图片/文件经它规范化、持久化并准入。
          // 用惰性 getter，避免附件服务晚于本插件装载时永久降级；旧宿主/精简
          // profile 没有该服务时 text-only 仍可用，带附件会得到明确错误。
          attachments: () => readService(ctx, 'attachments'),
          lookupWorkspace,
          openSession,
          planService,
          listWorkspaces,
          ensureDriver,
          ensurePlanner,
          promptSession,
          engineService,
          proposalService,
          propagationService,
          gateService: propagationService,
          changesetService,
          auditReviewService,
          ...(planApprover !== undefined ? { planApprover } : {}),
          pubsub: hub,
          audit,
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

        // 引擎计时器/在途 abort 随 fiber 卸载一起收尾（先摘路由，再停引擎）。
        storageCtx.effect(
          () => () => { try { disposeEngine?.() } catch { /* fiber 卸载不因停引擎失败而中断 */ } },
          'orchestrator: engine runtime',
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

/** 日志只带错误级别信息，不打印存储/请求内容。 */
function warn(ctx, message, error) {
  const reason = typeof error?.code === 'string' && error.code !== ''
    ? error.code
    : (typeof error?.stage === 'string' && error.stage !== '' ? error.stage : (error?.name ?? 'unknown'))
  ctx.logger?.warn?.(`[orchestrator] ${message}（${reason}）`)
}
