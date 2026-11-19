import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createHostEngine } from '../src/host/engine/host-engine.js'

// ---------------------------------------------------------------------------
// P5-03 多项目并行：每个项目独立推进；一个暂停/预算耗尽不影响另一个；
// 容量传入 scheduler；attempt/session 按项目隔离。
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

async function addProject(store, id, { settings = {}, tasks = 1 } = {}) {
  await store.openProject({
    id, name: id, cwd: `/tmp/${id}`, status: 'running', planVersion: 1, approvedPlanVersion: 1, settings,
  })
  await store.putNode({ id: `${id}-root`, projectId: id, parentId: null, kind: 'project', name: id, status: 'ready' })
  for (let index = 1; index <= tasks; index += 1) {
    await store.putNode({
      id: `${id}-t${index}`, projectId: id, parentId: `${id}-root`, kind: 'task', cat: 'api',
      name: `${id}-任务${index}`, status: 'ready', scope: [`src/t${index}/**`], acceptance: ['ok'],
    })
  }
}

function buildEngine(store, { capacity } = {}) {
  return createHostEngine({
    store,
    agents: { get: (sessionId) => (sessionId === 'driver-1' ? { id: 'driver-1' } : undefined) },
    subagents: {
      async sendMessage(_sender, target) {
        const attempt = store.getActiveAttemptBySession(target)
        if (attempt !== undefined) {
          await store.setAttemptClaim(attempt.projectId, attempt.nodeId, attempt.attemptNo, { status: 'done', summary: '完成' })
        }
      },
    },
    openSession: async ({ nodeId }) => ({ ok: true, data: { childSessionId: `s-${nodeId}`, created: true } }),
    ensureDriver: async () => ({ ok: true, sessionId: 'driver-1' }),
    now: () => 1000,
    tickMs: 1_000_000,
    turnPortOptions: { pollIntervalMs: 1, timeoutMs: 300 },
    ...(capacity === undefined ? {} : { capacity }),
  })
}

async function waitFor(store, projectId, nodeId, status = 'done', maxMs = 3000) {
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    const node = store.getNode(projectId, nodeId)
    if (node !== undefined && node.status === status) return true
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return store.getNode(projectId, nodeId)?.status === status
}

test('两个项目并行跑完，attempt/session 隔离；一个暂停不影响另一个', async () => {
  const store = createStore(fakeDomain())
  await addProject(store, 'p1')
  await addProject(store, 'p2')
  const engine = buildEngine(store, { capacity: 6 })
  try {
    const resumed = await engine.resumeAll()
    assert.equal(resumed.results.length, 2)
    assert.equal(await waitFor(store, 'p1', 'p1-t1'), true)
    assert.equal(await waitFor(store, 'p2', 'p2-t1'), true)
    assert.equal(store.listAttempts('p1', 'p1-t1').length, 1)
    assert.equal(store.listAttempts('p2', 'p2-t1').length, 1)
    assert.equal(store.getNode('p1', 'p1-t1').activeSessionId, 's-p1-t1')
    assert.equal(store.getNode('p2', 'p2-t1').activeSessionId, 's-p2-t1')

    // 暂停 p1：p2 的引擎运行态不受影响
    await engine.engineService.pause({ projectId: 'p1', sessionId: 'driver-1' })
    assert.equal(store.getProject('p1').status, 'paused')
    assert.equal(store.getProject('p2').status, 'running')
    assert.equal(engine.engineService.snapshot({ projectId: 'p2' }).data.engine.running, true)
  } finally {
    engine.dispose()
  }
})

test('预算隔离：p1 预算耗尽暂停，p2 正常推进', async () => {
  const store = createStore(fakeDomain())
  await addProject(store, 'p1', {
    settings: { budget: { attempts: 1, tokens: 5_000_000, activeHours: 24, dayTokens: 8_000_000 } },
    tasks: 2,
  })
  await addProject(store, 'p2', { tasks: 1 })
  const engine = buildEngine(store)
  try {
    await engine.resumeAll()
    // p1 的 t1 用掉唯一预算名额，t2 被 reserve 拒绝 → p1 paused(budget-exhausted)
    await waitFor(store, 'p1', 'p1-t1', 'done')
    await waitFor(store, 'p2', 'p2-t1', 'done')
    // 等待 p1 第二个 attempt 触发 budget pause
    const deadline = Date.now() + 3000
    while (Date.now() < deadline && store.getProject('p1').status !== 'paused') {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(store.getProject('p1').status, 'paused')
    assert.equal(store.getProject('p1').statusReason.code, 'budget-exhausted')
    assert.equal(store.getProject('p2').status, 'running')
    assert.equal(store.getNode('p1', 'p1-t2').status === 'failed', false)
  } finally {
    engine.dispose()
  }
})
