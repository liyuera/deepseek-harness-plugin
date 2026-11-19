/**
 * 宿主装配（P3-13）：把离线引擎接到真实 DSH 服务。
 *
 *   openSession   → `sessions.js#openForNode`（节点会话创建/复用 + sandbox pin）
 *   subagents     → `sendMessage` 投递 turn、`interrupt` 中止、通知 followup
 *   agents        → 驱动/节点会话 live 判定
 *   ensureDriver  → 项目工作区没有 live 驱动时创建普通会话
 *
 * 返回 `{engineService, controller, dispose}`；`engineService` 是 engine 路由的
 * 控制面（start/pause/resume/stop/step/continue/snapshot）。任何端口缺失都不抛到
 * 路由层：由 index.js 决定是否装配（未装配时路由返回 503 engine-unavailable）。
 */
import { createAttemptExecutor } from './attempt.js'
import { createEngineController } from './controller.js'
import { createGovernor } from './governance.js'
import { createNotificationService } from './notifications.js'
import { createRecovery } from './recovery.js'
import { createScheduler } from './scheduler.js'
import { createSessionTurnPort } from './turn-port.js'
import { createWatchdog } from './watchdog.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const inertSignal = () => new AbortController().signal

/**
 * @param {object} deps
 * @param {object} deps.store
 * @param {{get: Function}} deps.agents
 * @param {{sendMessage: Function, interrupt?: Function}} deps.subagents
 * @param {(input: {driverSessionId: string, projectId: string, nodeId: string}) => Promise<object>} deps.openSession
 * @param {(cwd: string) => Promise<{ok: boolean, sessionId?: string, code?: string}>} deps.ensureDriver
 * @param {() => number} [deps.now]
 * @param {number} [deps.tickMs]
 * @returns {{engineService: object, controller: object, dispose: () => void}}
 */
export function createHostEngine({
  store,
  agents,
  subagents,
  openSession,
  ensureDriver,
  now = Date.now,
  tickMs,
} = {}) {
  if (store === null || typeof store !== 'object' || typeof store.getProject !== 'function') {
    throw new TypeError('createHostEngine({ store }) requires the opened store')
  }
  if (typeof agents?.get !== 'function') throw new TypeError('createHostEngine({ agents }) requires agents.get')
  if (typeof subagents?.sendMessage !== 'function') throw new TypeError('createHostEngine({ subagents }) requires subagents.sendMessage')
  if (typeof openSession !== 'function') throw new TypeError('createHostEngine({ openSession }) requires a function')
  if (typeof ensureDriver !== 'function') throw new TypeError('createHostEngine({ ensureDriver }) requires a function')

  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())
  const agentOf = (sessionId) => {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    try {
      return agents.get(sessionId)
    } catch {
      return undefined
    }
  }
  const liveSession = (sessionId) => agentOf(sessionId) !== undefined

  const turnPort = createSessionTurnPort({ store, agents, subagents, now })

  const notifications = createNotificationService({
    store,
    now,
    followup: async ({ projectId, message }) => {
      const project = store.getProject(projectId)
      const plannerId = isRecord(project) && typeof project.plannerSessionId === 'string' ? project.plannerSessionId : ''
      const driverId = isRecord(project?.driverLease) ? project.driverLease.sessionId : ''
      const sender = liveSession(driverId) ? agentOf(driverId) : undefined
      if (plannerId === '' || sender === undefined) return
      try {
        await subagents.sendMessage(sender, plannerId, [{ type: 'text', text: message }], { signal: inertSignal() })
      } catch {
        // 唤醒失败不阻塞引擎；下个窗口重试
      }
    },
  })

  const governor = createGovernor({
    store,
    now,
    notify: (input) => notifications.notify(input),
  })

  const executor = createAttemptExecutor({
    store,
    ensureSession: async ({ projectId, nodeId, driverSessionId, forceNewSession }) => {
      if (forceNewSession === true && typeof store.setNodeChat === 'function') {
        await store.setNodeChat(projectId, nodeId, {
          chatSessionId: null,
          chatParentSessionId: null,
          chatSandboxPinned: null,
        })
      }
      const result = await openSession({ driverSessionId, projectId, nodeId })
      if (result === null || result === undefined || result.ok !== true) return result ?? { ok: false, code: 'session-unavailable' }
      return { ok: true, sessionId: result.data.childSessionId, created: result.data.created === true }
    },
    sendTurn: turnPort.sendTurn,
  })

  const recovery = createRecovery({
    store,
    now,
    sessionAlive: ({ sessionId }) => liveSession(sessionId),
    notify: (input) => notifications.notify(input),
  })

  const watchdog = createWatchdog({
    loadState: () => {
      const items = []
      for (const project of store.listProjects()) {
        if (project.status !== 'running') continue
        for (const node of store.listNodes(project.id)) {
          if (node.status !== 'running') continue
          const attempt = store.listAttempts(project.id, node.id)
            .filter((row) => row.endedAt === null || row.endedAt === undefined)
            .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0]
          items.push({ projectId: project.id, node, attempt })
        }
      }
      return { items }
    },
    ping: async ({ projectId, sessionId }) => {
      const project = store.getProject(projectId)
      const driverId = isRecord(project?.driverLease) ? project.driverLease.sessionId : ''
      const sender = liveSession(driverId) ? agentOf(driverId) : undefined
      if (sender === undefined || typeof sessionId !== 'string' || sessionId === '') return
      try {
        await subagents.sendMessage(sender, sessionId, [{
          type: 'text',
          text: '[编排台自检] 请报告当前进度/阻塞；无响应会升级人工处理。',
        }], { signal: inertSignal() })
      } catch {
        // 自检 ping 失败不改变 stalled 判定
      }
    },
    notify: (input) => notifications.notify(input),
    markStalled: ({ projectId, nodeId, stalled }) => store.setNodeStalled(projectId, nodeId, stalled),
    now,
  })

  const tickStateOf = (projectId) => {
    const project = store.getProject(projectId)
    const lease = isRecord(project?.driverLease) ? project.driverLease : null
    return {
      project,
      nodes: store.listNodes(projectId),
      edges: store.listEdges(projectId),
      driver: lease === null
        ? null
        : { sessionId: lease.sessionId, live: liveSession(lease.sessionId), expiresAt: lease.expiresAt },
      now: timestamp(),
    }
  }
  const schedulerOf = (projectId) => createScheduler({
    loadState: () => tickStateOf(projectId),
    transition: (nodeId, change) => store.transition(projectId, nodeId, change),
  })

  /** 一次节点执行：预算预留 → runWithRetry → 结算 → 熔断计数。 */
  const runNode = async ({ projectId, nodeId, driverSessionId, signal }) => {
    const project = store.getProject(projectId)
    if (project === undefined) return { ok: false, status: 'error', code: 'unknown-project' }
    const reserved = await governor.reserveAttempt({ projectId, estimateTokens: 0 })
    if (reserved.ok !== true) return { ok: false, status: 'paused', code: reserved.code ?? 'budget-exhausted' }
    const startedAt = timestamp()
    const before = store.listAttempts(projectId, nodeId).length
    let result
    try {
      result = await executor.runWithRetry({
        project,
        nodeId,
        driverSessionId,
        signal,
        sessionReuse: isRecord(project.settings) ? project.settings.sessionReuse : undefined,
      })
    } finally {
      const after = store.listAttempts(projectId, nodeId).length
      await governor.settleAttempt({
        projectId,
        activeMs: Math.max(0, timestamp() - startedAt),
        reservedTokens: 0,
        recorded: after > before,
        retry: (result?.retries ?? 0) > 0,
      }).catch(() => undefined)
      if (result !== undefined) {
        await governor.recordResult({ projectId, ok: result.ok === true, failureCode: result.code }).catch(() => undefined)
      }
    }
    return result
  }

  const controller = createEngineController({
    store,
    schedulerOf,
    runNode,
    abortNode: async ({ projectId, nodeId }) => {
      const project = store.getProject(projectId)
      const attempt = store.listAttempts(projectId, nodeId)
        .filter((row) => row.endedAt === null || row.endedAt === undefined)
        .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0]
      if (attempt === undefined) return
      await turnPort.abort({
        sessionId: attempt.sessionId,
        driverSessionId: isRecord(project?.driverLease) ? project.driverLease.sessionId : undefined,
      })
    },
    reconcile: ({ projectId }) => recovery.reconcile({ projectId }),
    authorize: ({ projectId, sessionId }) => governor.authorize({ projectId, sessionId }),
    onTick: async ({ projectId }) => {
      await watchdog.tick()
      await notifications.flush({ projectId })
    },
    now,
    ...(tickMs === undefined ? {} : { tickMs }),
  })

  /** 动作前置：确保驱动会话 live + 刷新租约（人工动作必须来自 driver）。 */
  async function withDriver({ projectId, sessionId }, action) {
    const project = store.getProject(projectId)
    if (project === undefined) return { ok: false, code: 'unknown-project' }
    let driver = sessionId
    if (!liveSession(driver)) {
      const ensured = await ensureDriver(project.cwd)
      if (ensured === null || ensured === undefined || ensured.ok !== true) {
        return { ok: false, code: 'driver-unavailable' }
      }
      driver = ensured.sessionId
    }
    await governor.heartbeat({ projectId, sessionId: driver })
    return action({ projectId, sessionId: driver })
  }

  const engineService = {
    snapshot: (input) => controller.snapshot(input),
    start: (input) => withDriver(input, (args) => controller.start(args)),
    pause: (input) => withDriver(input, (args) => controller.pause(args)),
    resume: (input) => withDriver(input, (args) => controller.resume(args)),
    stop: (input) => withDriver(input, (args) => controller.stop(args)),
    step: (input) => withDriver(input, (args) => controller.step(args)),
    continue: (input) => withDriver(input, (args) => controller.resume(args)),
  }

  return {
    engineService,
    controller,
    dispose: () => controller.dispose(),
  }
}
