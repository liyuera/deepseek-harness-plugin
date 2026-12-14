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
import { createMergeService } from './merge.js'
import { createQualityGate } from './quality.js'
import { createAcceptanceService } from '../acceptance-service.js'
import { createEffectLog } from './effects.js'
import { createExceptionQueue } from './exceptions.js'
import { createWorkspaceIsolation } from './isolation.js'
import { createEngineController } from './controller.js'
import { createGovernor } from './governance.js'
import { createNotificationService } from './notifications.js'
import { LEASE_HEARTBEAT_MS } from './lease.js'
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
 * @param {number|(() => number)} [deps.capacity] 运行时 maxActiveSubagents（数字或每次 tick 求值的函数；传给 scheduler 做容量上限）
 * @param {object} [deps.isolation] 隔离工作区服务（默认 `createWorkspaceIsolation()`；测试可注入）
 * @param {{record: Function}} [deps.audit] 审计日志（审批结论等，可选）
 * @param {object} [deps.turnPortOptions] 传给 createSessionTurnPort（pollIntervalMs/timeoutMs，测试用）
 * @returns {{engineService: object, controller: object, resumeAll: Function, dispose: () => void}}
 */
export function createHostEngine({
  store,
  agents,
  subagents,
  openSession,
  ensureDriver,
  now = Date.now,
  tickMs,
  capacity,
  isolation = createWorkspaceIsolation(),
  audit,
  turnPortOptions,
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

  /**
   * A driver is only usable for a project when its session cwd matches the
   * project workspace. Sessions without a cwd header keep the legacy behavior
   * (unknown, not provably wrong); a *known* mismatch must never be reused —
   * that is how web-project nodes were once executed in the sibling repo.
   */
  const driverFitsProject = (agent, project) => {
    const cwd = typeof agent?.session?.header?.cwd === 'string' ? agent.session.header.cwd : ''
    if (cwd === '') return true
    return typeof project?.cwd === 'string' && project.cwd !== '' && cwd === project.cwd
  }

  const turnPort = createSessionTurnPort({ store, agents, subagents, now, ...(turnPortOptions ?? {}) })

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

  const effectLog = createEffectLog({ store, now })
  const exceptionQueue = createExceptionQueue({ store, notifications, now })
  const acceptanceService = createAcceptanceService({ store, audit, notifications, now })
  const mergeService = createMergeService({ store, audit, notifications, effectLog, exceptions: exceptionQueue, acceptanceService, now })
  const qualityGate = createQualityGate({ store, audit, notifications, now })
  /** 漂移 sweep 节流（tick 2s，每 5s 扫一次即可）。 */
  const mergeSweepAt = new Map()
  const executor = createAttemptExecutor({
    store,
    isolation,
    mergeService,
    acceptanceService,
    audit,
    ensureSession: async ({ projectId, nodeId, driverSessionId, forceNewSession, cwd }) => {
      if (forceNewSession === true && typeof store.setNodeChat === 'function') {
        await store.setNodeChat(projectId, nodeId, {
          chatSessionId: null,
          chatParentSessionId: null,
          chatSandboxPinned: null,
        })
      }
      const result = await openSession({ driverSessionId, projectId, nodeId, ...(typeof cwd === 'string' && cwd !== '' ? { cwd } : {}) })
      if (result === null || result === undefined || result.ok !== true) return result ?? { ok: false, code: 'session-unavailable' }
      return {
        ok: true,
        sessionId: result.data.childSessionId,
        created: result.data.created === true,
        // 节点对话绑定要用：会话的父（driver）与 sandbox pin 状态。
        parentSessionId: typeof result.data.parentSessionId === 'string' ? result.data.parentSessionId : driverSessionId,
        sandboxPinned: typeof result.data.sandboxPinned === 'boolean' ? result.data.sandboxPinned : null,
        // P7：会话服务捕获的 tokenMeter 读数器（attempt 收尾时按增量写 attempt.cost）。
        ...(typeof result.data.measure === 'function' ? { measure: result.data.measure } : {}),
      }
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
          text: '[Lattice 自检] 请报告当前进度/阻塞；无响应会升级人工处理。',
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
  /** 宿主并发上限：支持数字或 volatile 配置读取函数；读不到时按「无容量信息」处理。 */
  const capacityOf = () => {
    try {
      const value = typeof capacity === 'function' ? capacity() : capacity
      return Number.isInteger(value) && value > 0 ? value : undefined
    } catch {
      return undefined
    }
  }
  const schedulerOf = (projectId) => createScheduler({
    loadState: () => {
      const state = tickStateOf(projectId)
      const limits = capacityOf()
      return Number.isInteger(limits) ? { ...state, capacity: limits } : state
    },
    transition: (nodeId, change) => store.transition(projectId, nodeId, change),
  })

  /** 一次节点执行：预算预留 → runWithRetry → 结算 → 熔断计数。 */
  const runNode = async ({ projectId, nodeId, driverSessionId, signal }) => {
    const project = store.getProject(projectId)
    if (project === undefined) return { ok: false, status: 'error', code: 'unknown-project' }
    const reserved = await governor.reserveAttempt({ projectId, estimateTokens: 0 })
    if (reserved.ok !== true) return { ok: false, status: 'paused', code: reserved.code ?? 'budget-exhausted' }
    const startedAt = timestamp()
    const attemptsBefore = store.listAttempts(projectId, nodeId)
    const before = attemptsBefore.length
    const beforeIds = new Set(attemptsBefore.map((attempt) => attempt.attemptId))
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
      const attemptsAfter = store.listAttempts(projectId, nodeId)
      const after = attemptsAfter.length
      // P7：本次 runNode 内（含自动重试）新产生的 attempt 成本 = attempt.cost 求和；
      // 之前一直是写死的 0，导致 token/dayTokens 预算从未真正计数。
      const cost = attemptsAfter
        .filter((attempt) => !beforeIds.has(attempt.attemptId))
        .reduce((total, attempt) => ({
          tokensIn: total.tokensIn + (Number.isFinite(attempt?.cost?.tokensIn) ? attempt.cost.tokensIn : 0),
          tokensOut: total.tokensOut + (Number.isFinite(attempt?.cost?.tokensOut) ? attempt.cost.tokensOut : 0),
        }), { tokensIn: 0, tokensOut: 0 })
      await governor.settleAttempt({
        projectId,
        cost,
        activeMs: Math.max(0, timestamp() - startedAt),
        reservedTokens: 0,
        recorded: after > before,
        retry: (result?.retries ?? 0) > 0,
      }).catch(() => undefined)
      if (result !== undefined) {
        await governor.recordResult({ projectId, ok: result.ok === true, failureCode: result.code }).catch(() => undefined)
      }
    }
    // P6-14：节点受阻时写一条通知（去重按节点），避免「画布红点没人看见」；消息带失败码与
    // 可选动作提示，flush 后由驱动会话唤醒规划代理跟进。
    if (result !== undefined && result.ok !== true && (result.status === 'blocked' || result.status === 'failed')) {
      const node = store.getNode(projectId, nodeId)
      if (node !== undefined && (node.status === 'blocked' || node.status === 'failed')) {
        // 重试耗尽时 result.code 是 `crash`（聚合码），真实失败码在最后一次 attempt.failure 里。
        const attempts = store.listAttempts(projectId, nodeId)
        const lastFailure = [...attempts].reverse()
          .map((attempt) => (isRecord(attempt?.failure) && typeof attempt.failure.code === 'string' ? attempt.failure.code : null))
          .find((code) => code !== null)
        const code = lastFailure !== null && lastFailure !== undefined
          ? lastFailure
          : (typeof result.code === 'string' && result.code !== '' ? result.code : 'blocked')
        const reason = isRecord(node.blockedReason) && typeof node.blockedReason.message === 'string'
          ? node.blockedReason.message
          : ''
        const name = typeof node.name === 'string' && node.name !== '' ? node.name : nodeId
        const tries = attempts.length > 0 ? `，已尝试 ${String(attempts.length)} 次` : ''
        await notifications.notify({
          projectId,
          nodeId,
          kind: 'node-blocked',
          dedupeKey: `blocked:${nodeId}`,
          message: `节点「${name}」受阻（${code}${tries}）${reason === '' ? '' : `：${reason}`}。修复后可重试（画布「重试」或 orch_retry），或停止项目收口。`,
        }).catch(() => undefined)
        // S4-③：同步进异常队列（同 node+code 只保留一条 open）。
        try {
          await exceptionQueue.recordBlocked({
            projectId, nodeId, attemptId: result.attemptId ?? null, code, message: reason,
            attempts: attempts.length,
          })
        } catch { /* ignore */ }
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
      // P5-02：tick 时按 30s 窗口心跳续租（90s 过期前）；失败不阻塞 tick。
      const project = store.getProject(projectId)
      const lease = isRecord(project?.driverLease) ? project.driverLease : null
      if (lease !== null && liveSession(lease.sessionId)) {
        const lastBeat = Number.isFinite(lease.heartbeatAt) ? lease.heartbeatAt : 0
        if (timestamp() - lastBeat >= LEASE_HEARTBEAT_MS) {
          try {
            await governor.heartbeat({ projectId, sessionId: lease.sessionId })
          } catch {
            // 续租失败：下一次 tick 或人工动作时重试
          }
        }
      }
      // S4：延迟合并队列（queued → 合并 → 节点 checks + 项目集成 checks → done/blocked）。
      try {
        await mergeService.processQueued({ projectId, isolationService: isolation })
      } catch {
        // 合并失败不阻塞调度；记录留在 merges 表
      }
      // 第三层验收补偿：done+pending 但验收子节点缺失/失败时补开一轮（幂等）。
      try {
        await acceptanceService.sweepProject({ projectId })
      } catch {
        // 补偿失败不阻塞调度；下一 tick 再试
      }
      // S4：验收后漂移 sweep（外部改动/他人合并 → done 节点 stale 重验）。
      const lastSweep = mergeSweepAt.get(projectId) ?? 0
      if (timestamp() - lastSweep >= 5_000) {
        mergeSweepAt.set(projectId, timestamp())
        try {
          await mergeService.sweepProject({ projectId })
        } catch {
          // sweep 失败不影响调度
        }
      }
      // S5：项目终态时跑质量门禁（opt-in settings.qualityGate；通过 done / 失败 paused）。
      try {
        await qualityGate.maybeComplete({ projectId })
      } catch {
        // 门禁失败不阻塞调度
      }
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
    // The UI passes its on-screen conversation; only accept it when it belongs
    // to this project's workspace. Otherwise resolve/create a driver in the
    // project cwd — never let one project run inside another project's repo.
    let driver = ''
    const caller = liveSession(sessionId) ? agentOf(sessionId) : undefined
    if (caller !== undefined && driverFitsProject(caller, project)) driver = sessionId
    if (driver === '') {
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
    forgetProject: (input) => controller.forget(input),
  }

  /**
   * 重载/重启自动恢复（P5-01）：只处理 `running` 且已批准计划的项目；
   * ensureDriver（拿回活驱动）→ heartbeat（租约）→ recovery 对账 → controller.start。
   * paused/awaiting-approval 不自动启动；重复调用幂等（controller.start 已启动即 already）。
   */
  async function resumeAll() {
    const results = []
    for (const project of store.listProjects()) {
      if (project.status !== 'running' || !(Number.isInteger(project.approvedPlanVersion) && project.approvedPlanVersion > 0)) {
        continue
      }
      let driver = ''
      const leased = isRecord(project.driverLease) ? agentOf(project.driverLease.sessionId) : undefined
      if (leased !== undefined && driverFitsProject(leased, project)) {
        driver = project.driverLease.sessionId
      }
      if (driver === '') {
        const ensured = await ensureDriver(project.cwd)
        if (ensured === null || ensured === undefined || ensured.ok !== true) {
          results.push({ projectId: project.id, ok: false, code: 'driver-unavailable' })
          continue
        }
        driver = ensured.sessionId
      }
      await governor.heartbeat({ projectId: project.id, sessionId: driver })
      const reconciled = await recovery.reconcile({ projectId: project.id })
      const started = await controller.start({ projectId: project.id, sessionId: driver })
      results.push({
        projectId: project.id,
        ok: started.ok === true,
        code: started.code,
        already: started.already === true,
        reconciled: reconciled.ok === true,
      })
    }
    return { ok: true, results }
  }

  return {
    engineService,
    controller,
    resumeAll,
    dispose: () => controller.dispose(),
  }
}
