/**
 * 引擎控制器（P3-13，spec §8.2 / §8.7 / §8.9）。
 *
 * 把离线引擎接到「人可控制」的入口：start / pause / resume / stop / step /
 * continue + snapshot。控制器自己不做派发细节，而是组合：
 *
 *   - `scheduler.tick()`：出 queued 计划（P3-05）；
 *   - `runNode(...)`：对每个 queued 节点跑 attempt（P3-06/09 的 runWithRetry）；
 *   - `abortNode(...)`：stop 时中止运行中的 turn（**不销毁会话**）；
 *   - `reconcile(...)`：start 时先做重载/重启对账（P3-12）；
 *   - `authorize(...)`：人工动作必须来自驱动租约持有者（P3-11 → not-driver）。
 *
 * tick 单飞 + 每节点 dispatch 单飞；`pause` 后计时器停跑（运行中的 attempt 继续
 * 到 turn 结束），`stop` 中止 turn 并在节点上落 `blocked(stopped)`，项目
 * `paused(stopped)`。所有依赖注入，plain Node 可测。
 */

/** 默认 tick 间隔（spec §8.2：2s 或状态变更）。 */
export const ENGINE_TICK_MS = 2000

/** 控制面动作。 */
export const ENGINE_ACTIONS = Object.freeze(['start', 'pause', 'resume', 'stop', 'step', 'continue'])

const fail = (code, message) => ({ ok: false, code, message })
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store
 * @param {{tick: Function}} [deps.scheduler] 单项目 scheduler（测试用）
 * @param {(projectId: string) => ({tick: Function})} [deps.schedulerOf] 按项目取 scheduler（多项目运行时用）
 * @param {(input: {projectId: string, nodeId: string, driverSessionId: string, signal: AbortSignal}) => Promise<object>} deps.runNode attempt 执行入口
 * @param {(input: {projectId: string, nodeId: string, signal: AbortSignal}) => Promise<void>} [deps.abortNode]
 * @param {(input: {projectId: string}) => Promise<object>} [deps.reconcile]
 * @param {(input: {projectId: string, sessionId: string}) => ({ok: boolean, code?: string})} [deps.authorize]
 * @param {(input: {projectId: string, runtime: object}) => (void|Promise<void>)} [deps.onTick] 每次 tick 后的旁路（看门狗/通知 flush）
 * @param {(project: object) => string|null} [deps.driverSessionIdOf]
 * @param {() => number} [deps.now]
 * @param {number} [deps.tickMs]
 * @param {Function} [deps.setIntervalFn]
 * @param {Function} [deps.clearIntervalFn]
 * @returns {object} controller
 */
export function createEngineController({
  store,
  scheduler,
  schedulerOf,
  runNode,
  abortNode,
  reconcile,
  authorize,
  onTick,
  driverSessionIdOf,
  now = Date.now,
  tickMs = ENGINE_TICK_MS,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  if (store === null || typeof store !== 'object' || typeof store.getProject !== 'function') {
    throw new TypeError('createEngineController({ store }) requires the opened store')
  }
  const schedulerFor = typeof schedulerOf === 'function'
    ? schedulerOf
    : () => scheduler
  if (typeof schedulerFor !== 'function' || (!isRecord(scheduler) && typeof schedulerOf !== 'function')) {
    throw new TypeError('createEngineController({ scheduler | schedulerOf }) requires scheduler.tick')
  }
  if (typeof schedulerOf !== 'function' && (!isRecord(scheduler) || typeof scheduler.tick !== 'function')) {
    throw new TypeError('createEngineController({ scheduler }) requires scheduler.tick')
  }
  if (typeof runNode !== 'function') throw new TypeError('createEngineController({ runNode }) requires a function')
  const authorizeFn = typeof authorize === 'function' ? authorize : () => ({ ok: false, code: 'not-driver' })
  const reconcileFn = typeof reconcile === 'function' ? reconcile : async () => ({ ok: true })
  const abortFn = typeof abortNode === 'function' ? abortNode : async () => {}
  const driverOf = typeof driverSessionIdOf === 'function'
    ? driverSessionIdOf
    : (project) => (isRecord(project?.driverLease) && typeof project.driverLease.sessionId === 'string' ? project.driverLease.sessionId : null)
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())
  const interval = Number.isInteger(tickMs) && tickMs > 0 ? tickMs : ENGINE_TICK_MS

  /** projectId → 运行时状态 */
  const engines = new Map()

  function runtimeOf(projectId, create = false) {
    let runtime = engines.get(projectId)
    if (runtime === undefined && create === true) {
      runtime = { running: false, timer: null, ticking: false, dispatching: new Map(), lastTick: null, driverSessionId: null }
      engines.set(projectId, runtime)
    }
    return runtime
  }

  function stopTimer(projectId) {
    const runtime = runtimeOf(projectId)
    if (runtime === undefined || runtime.timer === null) return
    clearIntervalFn(runtime.timer)
    runtime.timer = null
  }

  function startTimer(projectId) {
    const runtime = runtimeOf(projectId, true)
    if (runtime.timer !== null) return
    runtime.timer = setIntervalFn(() => {
      tickNow(projectId).catch(() => undefined)
    }, interval)
  }

  function authorizeCall({ projectId, sessionId } = {}) {
    if (typeof projectId !== 'string' || projectId === '') return fail('invalid-arguments', 'projectId 必填')
    if (typeof sessionId !== 'string' || sessionId === '') return fail('not-driver', '缺少驱动会话身份')
    const verdict = authorizeFn({ projectId, sessionId })
    if (verdict === null || verdict === undefined) return fail('not-driver', '驱动会话未授权')
    return verdict.ok === true ? { ok: true } : { ok: false, code: verdict.code ?? 'not-driver', message: '人工动作只能由驱动会话发起' }
  }

  function projectOf(projectId) {
    const project = store.getProject(projectId)
    return project === undefined || project === null ? undefined : project
  }

  /** 派发一个 queued 节点（同一节点不重复派发；stop 用 signal 中止）。 */
  function dispatch(projectId, nodeId) {
    const runtime = runtimeOf(projectId, true)
    if (runtime.dispatching.has(nodeId)) return false
    const controller = new AbortController()
    const project = projectOf(projectId)
    const driverSessionId = driverOf(project) ?? runtime.driverSessionId ?? ''
    runtime.dispatching.set(nodeId, { controller, startedAt: timestamp() })
    Promise.resolve()
      .then(() => runNode({ projectId, nodeId, driverSessionId, signal: controller.signal }))
      .catch(() => undefined)
      .finally(() => {
        const current = engines.get(projectId)
        if (current !== undefined) current.dispatching.delete(nodeId)
      })
    return true
  }

  /** 单飞 tick：scheduler 出计划 → 派发 queued。 */
  async function tickNow(projectId) {
    const runtime = runtimeOf(projectId, true)
    if (runtime.ticking) return { skipped: true, reason: 'tick-in-flight', dispatched: [] }
    runtime.ticking = true
    try {
      const activeScheduler = schedulerFor(projectId)
      if (!isRecord(activeScheduler) || typeof activeScheduler.tick !== 'function') {
        throw new TypeError(`no scheduler for project ${String(projectId)}`)
      }
      const plan = await activeScheduler.tick()
      const dispatched = []
      for (const applied of Array.isArray(plan?.applied) ? plan.applied : []) {
        if (applied?.ok !== true || typeof applied.nodeId !== 'string') continue
        if (dispatch(projectId, applied.nodeId)) dispatched.push(applied.nodeId)
      }
      runtime.lastTick = {
        at: timestamp(),
        plan: plan?.plan ?? null,
        applied: dispatched.length,
        dispatched,
      }
      if (typeof onTick === 'function') {
        try {
          await onTick({ projectId, runtime })
        } catch {
          // 旁路（看门狗/通知）失败不影响派发
        }
      }
      return { ok: plan?.ok !== false, dispatched, plan: plan?.plan ?? null, reason: plan?.reason ?? null }
    } finally {
      runtime.ticking = false
    }
  }

  /**
   * 删除项目前的运行时清理：停计时器、abort 在途、丢弃该项目的内存引擎状态。
   * 存储行由 store.deleteProject 删除（本函数只动内存）。
   */
  function forget({ projectId } = {}) {
    if (typeof projectId !== 'string' || projectId === '') return fail('invalid-arguments', 'projectId 必填')
    const runtime = engines.get(projectId)
    if (runtime !== undefined) {
      runtime.running = false
      stopTimer(projectId)
      for (const [, entry] of [...runtime.dispatching.entries()]) {
        try { entry.controller.abort() } catch { /* best effort */ }
      }
      engines.delete(projectId)
    }
    return { ok: true, forgotten: runtime !== undefined }
  }

  /** 项目状态（GET /snapshot 用）：项目 + 节点/边 + 执行态 + 统计。 */
  function snapshot({ projectId } = {}) {
    const project = projectOf(projectId)
    if (project === undefined) return fail('unknown-project', `项目不存在：${String(projectId)}`)
    const nodes = store.listNodes(projectId)
    const edges = store.listEdges(projectId)
    const attempts = store.listAttempts(projectId)
    const runtime = runtimeOf(projectId)
    return {
      ok: true,
      data: {
        project,
        nodes,
        edges,
        engine: {
          tickMs: interval,
          running: runtime?.running === true,
          ticking: runtime?.ticking === true,
          dispatching: runtime === undefined ? [] : [...runtime.dispatching.keys()],
          lastTick: runtime?.lastTick ?? null,
        },
        stats: {
          nodes: nodes.length,
          done: nodes.filter((node) => node.status === 'done').length,
          running: nodes.filter((node) => node.status === 'running' || node.status === 'verifying').length,
          queued: nodes.filter((node) => node.status === 'queued').length,
          attempts: attempts.length,
        },
      },
    }
  }

  /** start：授权 → 重启对账 → 打开计时器 → 立即 tick。 */
  async function start({ projectId, sessionId } = {}) {
    const auth = authorizeCall({ projectId, sessionId })
    if (!auth.ok) return auth
    const project = projectOf(projectId)
    if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
    if (project.status !== 'running') return fail('project-not-running', '项目不在运行态，无法启动引擎')
    const runtime = runtimeOf(projectId, true)
    if (runtime.running) return { ok: true, already: true, engine: snapshot({ projectId }).data.engine }
    const reconciled = await reconcileFn({ projectId })
    runtime.driverSessionId = sessionId
    runtime.running = true
    startTimer(projectId)
    const tick = await tickNow(projectId)
    return { ok: true, already: false, reconciled, tick, engine: snapshot({ projectId }).data.engine }
  }

  /** pause：停止派发（运行中的 attempt 继续到 turn 结束），项目 paused。 */
  async function pause({ projectId, sessionId } = {}) {
    const auth = authorizeCall({ projectId, sessionId })
    if (!auth.ok) return auth
    const project = projectOf(projectId)
    if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
    const runtime = runtimeOf(projectId, true)
    runtime.running = false
    stopTimer(projectId)
    const updated = await store.updateProject(projectId, {
      status: 'paused',
      statusReason: { code: 'paused', message: '用户暂停', at: timestamp(), by: 'human' },
    })
    return updated.ok ? { ok: true, paused: true } : updated
  }

  /** resume / continue：恢复运行（awaiting-continue 也走这里）。 */
  async function resume({ projectId, sessionId } = {}) {
    const auth = authorizeCall({ projectId, sessionId })
    if (!auth.ok) return auth
    const project = projectOf(projectId)
    if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
    if (project.status !== 'paused' && project.status !== 'awaiting-continue' && project.status !== 'running') {
      return fail('project-not-running', `项目状态 ${String(project.status)} 不能继续`)
    }
    const updated = await store.updateProject(projectId, { status: 'running', statusReason: null })
    if (updated.ok !== true) return updated
    // P5-06：恢复也要先对账（暂停期间的孤儿 running 节点/在途 attempt 在这里收口）。
    const reconciled = typeof reconcileFn === 'function' ? await reconcileFn({ projectId }) : null
    const runtime = runtimeOf(projectId, true)
    runtime.driverSessionId = sessionId
    runtime.running = true
    startTimer(projectId)
    const tick = await tickNow(projectId)
    return { ok: true, resumed: true, reconciled, tick, engine: snapshot({ projectId }).data.engine }
  }

  /** stop：中止运行中的 turn（不销毁会话），节点 blocked(stopped)，项目 paused。 */
  async function stop({ projectId, sessionId } = {}) {
    const auth = authorizeCall({ projectId, sessionId })
    if (!auth.ok) return auth
    const project = projectOf(projectId)
    if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
    const runtime = runtimeOf(projectId, true)
    runtime.running = false
    stopTimer(projectId)
    const stopped = []
    for (const [nodeId, entry] of [...runtime.dispatching.entries()]) {
      entry.controller.abort()
      try {
        await abortFn({ projectId, nodeId, signal: entry.controller.signal })
      } catch {
        // 中止是 best-effort；节点状态仍按 stopped 落
      }
      const node = store.getNode(projectId, nodeId)
      if (node !== undefined && (node.status === 'running' || node.status === 'verifying')) {
        const event = node.status === 'running' ? 'block' : 'fail'
        await store.transition(projectId, nodeId, {
          to: 'blocked',
          event,
          reason: { code: 'stopped', message: '用户停止' },
        })
      }
      stopped.push(nodeId)
    }
    // P5-06：防御性收口 —— dispatching 里没有、但持久化仍是 running/verifying 的孤儿节点
    // （另一个进程的残留 / attempt 丢失）也按 stopped 置 blocked，避免永远“运行中”。
    for (const node of store.listNodes(projectId)) {
      if (node.kind !== 'task' && node.kind !== 'review') continue
      if (node.status !== 'running' && node.status !== 'verifying') continue
      if (stopped.includes(node.id)) continue
      const event = node.status === 'running' ? 'block' : 'fail'
      const blocked = await store.transition(projectId, node.id, {
        to: 'blocked',
        event,
        reason: { code: 'stopped', message: '用户停止（孤儿节点收口）' },
      })
      if (blocked.ok === true) stopped.push(node.id)
    }
    await store.updateProject(projectId, {
      status: 'paused',
      statusReason: { code: 'stopped', message: '用户停止', at: timestamp(), by: 'human' },
    })
    return { ok: true, stopped, engine: snapshot({ projectId }).data.engine }
  }

  /** step：只跑一次 tick（不启动计时器）。 */
  async function step({ projectId, sessionId } = {}) {
    const auth = authorizeCall({ projectId, sessionId })
    if (!auth.ok) return auth
    const project = projectOf(projectId)
    if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
    if (project.status !== 'running') return fail('project-not-running', '项目不在运行态')
    runtimeOf(projectId, true).driverSessionId = sessionId
    const tick = await tickNow(projectId)
    return { ok: true, tick }
  }

  /** 关停引擎：清计时器 + 中止全部在途（插件卸载用）。 */
  function dispose() {
    for (const [projectId, runtime] of engines.entries()) {
      stopTimer(projectId)
      runtime.running = false
      for (const entry of runtime.dispatching.values()) {
        try { entry.controller.abort() } catch { /* 忽略 */ }
      }
      runtime.dispatching.clear()
    }
    engines.clear()
  }

  return { snapshot, start, pause, resume, stop, step, continue: resume, forget, dispose, tickNow }
}
