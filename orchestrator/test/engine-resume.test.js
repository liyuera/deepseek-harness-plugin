import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createHostEngine } from '../src/host/engine/host-engine.js'

// ---------------------------------------------------------------------------
// P5-01 重载自动恢复：running+已批准项目 ensureDriver → heartbeat → reconcile →
// controller.start；paused/未批准跳过；重复恢复幂等。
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

const driverAgent = { id: 'driver-1' }

async function projectWith(store, id, { status, approved = true } = {}) {
  await store.openProject({
    id, name: id, cwd: `/tmp/${id}`, status, planVersion: 1,
    ...(approved ? { approvedPlanVersion: 1 } : {}), settings: {},
  })
  await store.putNode({ id: `${id}-root`, projectId: id, parentId: null, kind: 'project', name: id, status: 'ready' })
  await store.putNode({
    id: `${id}-t1`, projectId: id, parentId: `${id}-root`, kind: 'task', cat: 'api', name: '任务',
    status: 'ready', scope: ['src/**'], acceptance: ['ok'],
  })
}

test('resumeAll：只恢复 running+已批准项目，跑通节点；幂等；paused/未批准不动', async () => {
  const store = createStore(fakeDomain())
  await projectWith(store, 'p1', { status: 'running' })
  await projectWith(store, 'p2', { status: 'paused' })
  await projectWith(store, 'p3', { status: 'running', approved: false })

  const ensureCalls = []
  let engine
  const subagents = {
    async sendMessage(sender, target, content) {
      const attempt = store.getActiveAttemptBySession(target)
      if (attempt !== undefined) {
        await store.setAttemptClaim(attempt.projectId, attempt.nodeId, attempt.attemptNo, { status: 'done', summary: '完成' })
      }
    },
  }
  engine = createHostEngine({
    store,
    agents: { get: (sessionId) => (sessionId === 'driver-1' ? driverAgent : undefined) },
    subagents,
    openSession: async () => ({ ok: true, data: { childSessionId: 's-1', created: true } }),
    ensureDriver: async (cwd) => { ensureCalls.push(cwd); return { ok: true, sessionId: 'driver-1' } },
    now: () => 1000,
    tickMs: 5,
    turnPortOptions: { pollIntervalMs: 1, timeoutMs: 500 },
  })
  try {
    const first = await engine.resumeAll()
    assert.equal(first.ok, true)
    assert.deepEqual(first.results.map((item) => item.projectId), ['p1'])
    assert.equal(first.results[0].ok, true)
    assert.equal(first.results[0].already, false)
    assert.deepEqual(ensureCalls, ['/tmp/p1'])

    // p1 节点自动跑完
    let done = false
    for (let index = 0; index < 200; index += 1) {
      if (store.getNode('p1', 'p1-t1').status === 'done') { done = true; break }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(done, true, `p1 未完成：${store.getNode('p1', 'p1-t1').status}`)
    assert.equal(store.listAttempts('p1', 'p1-t1').length, 1)
    assert.equal(store.getNode('p1', 'p1-t1').activeSessionId, 's-1')

    // paused / 未批准项目保持原状
    assert.equal(store.getNode('p2', 'p2-t1').status, 'ready')
    assert.equal(store.getNode('p3', 'p3-t1').status, 'ready')
    assert.equal(store.listAttempts('p2', 'p2-t1').length, 0)
    assert.equal(store.listAttempts('p3', 'p3-t1').length, 0)

    // 重复恢复：p1 已启动（already），不重复 attempt
    const second = await engine.resumeAll()
    assert.deepEqual(second.results.map((item) => item.projectId), ['p1'])
    assert.equal(second.results[0].already, true)
    assert.equal(store.listAttempts('p1', 'p1-t1').length, 1)
  } finally {
    engine.dispose()
  }
})

test('resumeAll：驱动不可用 → 记 driver-unavailable，不影响其它项目', async () => {
  const store = createStore(fakeDomain())
  await projectWith(store, 'p1', { status: 'running' })
  const engine = createHostEngine({
    store,
    agents: { get: () => undefined },
    subagents: { async sendMessage() {} },
    openSession: async () => ({ ok: true, data: { childSessionId: 's-1', created: true } }),
    ensureDriver: async () => ({ ok: false, code: 'driver-unavailable' }),
    now: () => 1000,
    tickMs: 5,
    turnPortOptions: { pollIntervalMs: 1, timeoutMs: 100 },
  })
  try {
    const result = await engine.resumeAll()
    assert.deepEqual(result.results, [{ projectId: 'p1', ok: false, code: 'driver-unavailable' }])
    assert.equal(store.getNode('p1', 'p1-t1').status, 'ready')
  } finally {
    engine.dispose()
  }
})

test('P6-14：节点受阻 → 写一条 node-blocked 通知（按节点去重，带失败码）', async () => {
  const store = createStore(fakeDomain())
  await projectWith(store, 'pn', { status: 'running' })
  let engine
  engine = createHostEngine({
    store,
    agents: { get: (sessionId) => (sessionId === 'driver-1' ? driverAgent : undefined) },
    subagents: { async sendMessage() { /* 永不 claim：turn 超时 → blocked */ } },
    openSession: async () => ({ ok: true, data: { childSessionId: 's-n', created: true } }),
    ensureDriver: async () => ({ ok: true, sessionId: 'driver-1' }),
    // 真实时钟：turn 端口按墙钟判超时（注入常量 now 会让超时判定永不触发）。
    tickMs: 5,
    turnPortOptions: { pollIntervalMs: 1, timeoutMs: 30 },
  })
  try {
    const started = await engine.engineService.start({ projectId: 'pn', sessionId: 'driver-1' })
    assert.equal(started.ok, true)
    // 等失败收口 + 通知落库（turn 超时 → 4 次自动重试 → failed + node-blocked 通知）。
    const deadline = Date.now() + 5000
    while (Date.now() < deadline && store.listNotifications('pn').length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const finalNode = store.getNode('pn', 'pn-t1')
    assert.equal(['blocked', 'failed'].includes(finalNode.status), true, `节点应受阻/失败，实际 ${finalNode.status}`)
    const notices = store.listNotifications('pn')
    assert.equal(notices.length >= 1, true)
    const blocked = notices.find((notice) => notice.kind === 'node-blocked')
    assert.ok(blocked !== undefined, '必须有 node-blocked 通知')
    assert.equal(blocked.dedupeKey, 'blocked:pn-t1')
    assert.match(blocked.message, /任务/)
    assert.match(blocked.message, /timeout/, '消息应带真实失败码（timeout），而不是聚合码 crash')
    assert.match(blocked.message, /已尝试/)
  } finally {
    engine?.dispose()
  }
})
