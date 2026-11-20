import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createEngineController } from '../src/host/engine/controller.js'

// ---------------------------------------------------------------------------
// P3-13 引擎控制器（spec §8.2 / §8.7 / §8.9）
//
// - 人工动作必须来自驱动会话（authorize → not-driver）；
// - start：重启对账 → tick 计时器 → scheduler.tick → 派发 runNode；
// - pause：停止派发（运行中的 attempt 继续），项目 paused；
// - stop：abort turn（不销毁会话）+ 节点 blocked(stopped)，项目 paused(stopped)；
// - step：单次 tick；snapshot：项目/节点/执行态；tick 与节点派发都单飞。
// ---------------------------------------------------------------------------

function fakeDomain() {
  const tables = new Map()
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    const mutate = (apply) => new Promise((resolve) => {
      setTimeout(() => {
        apply()
        resolve()
      }, 0)
    })
    return {
      get: key => data.get(key),
      put: (key, value) => mutate(() => data.set(key, value)),
      delete: key => mutate(() => data.delete(key)),
      entries: () => data.entries(),
      keys: () => data.keys(),
    }
  }
  return { table, _tables: tables }
}

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0))

async function seeded({ nodeStatus = 'ready' } = {}) {
  const store = createStore(fakeDomain())
  await store.openProject({
    id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running', planVersion: 1, approvedPlanVersion: 1,
    settings: {},
  })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'api', name: '登录', status: nodeStatus,
  })
  return store
}

function fakeTimers() {
  let active = null
  return {
    setIntervalFn: (fn, ms) => { active = { fn, ms }; return active },
    clearIntervalFn: (handle) => { if (active === handle) active = null },
    fire: () => { if (active !== null) active.fn() },
    get active() { return active },
  }
}

function harness(store, { scheduler, runNode, nodeStatus } = {}) {
  const timers = fakeTimers()
  const calls = { authorize: [], reconcile: [], abort: [], run: [] }
  const tickResults = []
  const fakeScheduler = scheduler ?? {
    async tick() {
      tickResults.push(1)
      return {
        ok: true,
        plan: { queued: [{ nodeId: 't1', from: 'ready' }], summary: { slots: 3, active: 0, free: 3, candidates: 1, criticalPath: 1 } },
        applied: [{ nodeId: 't1', ok: true }],
      }
    },
  }
  const controller = createEngineController({
    store,
    scheduler: fakeScheduler,
    runNode: runNode ?? (async (input) => { calls.run.push(input); return { ok: true, status: 'done' } }),
    abortNode: async (input) => { calls.abort.push(input) },
    reconcile: async (input) => { calls.reconcile.push(input); return { ok: true } },
    authorize: (input) => {
      calls.authorize.push(input)
      return input.sessionId === 'driver-1' ? { ok: true } : { ok: false, code: 'not-driver' }
    },
    now: () => 1000,
    tickMs: 2000,
    ...timers,
  })
  return { controller, timers, calls, tickResults }
}

const driver = (extra = {}) => ({ projectId: 'p1', sessionId: 'driver-1', ...extra })

test('start：未授权 → not-driver，不启动 tick', async () => {
  const store = await seeded()
  const { controller, calls } = harness(store)
  const result = await controller.start({ projectId: 'p1', sessionId: 'other' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'not-driver')
  assert.equal(calls.reconcile.length, 0)
})

test('start：重启对账 + 启动计时器 + 立即 tick 派发 runNode', async () => {
  const store = await seeded()
  const { controller, timers, calls, tickResults } = harness(store)
  const result = await controller.start(driver())
  assert.equal(result.ok, true)
  assert.equal(result.already, false)
  assert.equal(calls.reconcile.length, 1)
  assert.equal(tickResults.length, 1)
  assert.equal(timers.active !== null, true)
  assert.equal(calls.run.length, 1)
  assert.equal(calls.run[0].nodeId, 't1')
  assert.equal(calls.run[0].driverSessionId, 'driver-1')
  assert.equal(calls.run[0].signal instanceof AbortSignal, true)

  const snapshot = controller.snapshot({ projectId: 'p1' })
  assert.equal(snapshot.data.engine.running, true)
  assert.equal(snapshot.data.stats.nodes, 2)
  assert.equal(snapshot.data.engine.lastTick.at, 1000)

  const again = await controller.start(driver())
  assert.equal(again.already, true)
  assert.equal(calls.reconcile.length, 1)
})

test('pause：停止派发、项目 paused；计时器不再 tick', async () => {
  const store = await seeded()
  const { controller, timers, tickResults } = harness(store)
  await controller.start(driver())
  const result = await controller.pause(driver())
  assert.equal(result.ok, true)
  assert.equal(store.getProject('p1').status, 'paused')
  assert.equal(store.getProject('p1').statusReason.code, 'paused')
  assert.equal(timers.active, null)

  const before = tickResults.length
  timers.fire()
  await flushMicrotasks()
  assert.equal(tickResults.length, before)
  assert.equal(controller.snapshot({ projectId: 'p1' }).data.engine.running, false)
})

test('stop：abort 在途 turn + 节点 blocked(stopped) + 项目 paused(stopped)', async () => {
  const store = await seeded({ nodeStatus: 'running' })
  const signals = []
  const { controller, calls } = harness(store, {
    runNode: async (input) => { signals.push(input.signal); return new Promise(() => {}) },
  })
  await controller.start(driver())
  const result = await controller.stop(driver())
  assert.equal(result.ok, true)
  assert.equal(signals.length, 1)
  assert.equal(signals[0].aborted, true)
  assert.equal(calls.abort.length, 1)
  assert.equal(store.getNode('p1', 't1').status, 'blocked')
  assert.equal(store.getNode('p1', 't1').blockedReason.code, 'stopped')
  const project = store.getProject('p1')
  assert.equal(project.status, 'paused')
  assert.equal(project.statusReason.code, 'stopped')
})

test('resume：项目回到 running 并恢复计时器', async () => {
  const store = await seeded()
  const { controller, timers } = harness(store)
  await controller.start(driver())
  await controller.pause(driver())
  assert.equal(timers.active, null)
  const result = await controller.resume(driver())
  assert.equal(result.ok, true)
  assert.equal(store.getProject('p1').status, 'running')
  assert.equal(timers.active !== null, true)
})

test('step：不启动计时器，只跑一次 tick', async () => {
  const store = await seeded()
  const { controller, timers, tickResults } = harness(store)
  const result = await controller.step(driver())
  assert.equal(result.ok, true)
  assert.equal(tickResults.length, 1)
  assert.equal(timers.active, null)
  assert.equal(controller.snapshot({ projectId: 'p1' }).data.engine.running, false)
})

test('派发单飞：同一节点在途时不重复 runNode', async () => {
  const store = await seeded()
  const runs = []
  const scheduler = {
    async tick() {
      return { ok: true, plan: {}, applied: [{ nodeId: 't1', ok: true }, { nodeId: 't1', ok: true }] }
    },
  }
  const controller = createEngineController({
    store,
    scheduler,
    runNode: async (input) => { runs.push(input); return new Promise(() => {}) },
    authorize: () => ({ ok: true }),
    now: () => 1000,
  })
  await controller.step({ projectId: 'p1', sessionId: 'driver-1' })
  await controller.step({ projectId: 'p1', sessionId: 'driver-1' })
  assert.equal(runs.length, 1)
})

test('dispose：清计时器并 abort 全部在途', async () => {
  const store = await seeded()
  const signals = []
  const { controller, timers } = harness(store, {
    runNode: async (input) => { signals.push(input.signal); return new Promise(() => {}) },
  })
  await controller.start(driver())
  controller.dispose()
  assert.equal(timers.active, null)
  assert.equal(signals[0].aborted, true)
  assert.equal(controller.snapshot({ projectId: 'p1' }).data.engine.running, false)
})

test('snapshot：未知项目返回静态错误', async () => {
  const store = await seeded()
  const { controller } = harness(store)
  assert.equal(controller.snapshot({ projectId: 'nope' }).code, 'unknown-project')
})

test('stop 防御性收口：无 dispatching 记录的 running 孤儿节点也置 blocked(stopped)', async () => {
  const store = await seeded('p1')
  // 模拟另一个进程残留：节点 running 但引擎内存里没有 dispatching 条目
  await store.transition('p1', 't1', { to: 'queued', event: 'dispatch' })
  await store.transition('p1', 't1', { to: 'running', event: 'start' })
  const controller = createEngineController({
    store,
    schedulerOf: () => createScheduler({ loadState: () => ({}), transition: () => ({ ok: true }) }),
    runNode: async () => ({ ok: true }),
    authorize: () => ({ ok: true }),
    now: () => 1000,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {},
  })
  const result = await controller.stop({ projectId: 'p1', sessionId: 'd' })
  assert.equal(result.ok, true)
  const node = store.getNode('p1', 't1')
  assert.equal(node.status, 'blocked')
  assert.equal(node.blockedReason.code, 'stopped')
  assert.equal(store.getProject('p1').status, 'paused')
  controller.dispose()
})

test('resume 也会先对账（暂停期间的孤儿节点/在途 attempt 收口）', async () => {
  const store = await seeded('p1')
  let reconciles = 0
  const controller = createEngineController({
    store,
    schedulerOf: () => ({ tick: async () => ({ ok: true, applied: [], plan: { ok: true, queued: [], skipped: [], summary: { active: 0, candidates: 0 } }, reason: null }) }),
    runNode: async () => ({ ok: true }),
    reconcile: async () => { reconciles += 1; return { ok: true, interrupted: [], reconnected: [], orphans: [] } },
    authorize: () => ({ ok: true }),
    now: () => 1000,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {},
  })
  await controller.pause({ projectId: 'p1', sessionId: 'd' })
  assert.equal(reconciles, 0)
  const resumed = await controller.resume({ projectId: 'p1', sessionId: 'd' })
  assert.equal(resumed.ok, true)
  assert.equal(reconciles, 1)
  assert.equal(store.getProject('p1').status, 'running')
  controller.dispose()
})
