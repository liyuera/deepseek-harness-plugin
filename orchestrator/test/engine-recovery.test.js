import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { FOLLOWUP_RATE_PER_MINUTE, createNotificationService } from '../src/host/engine/notifications.js'
import { createRecovery } from '../src/host/engine/recovery.js'

// ---------------------------------------------------------------------------
// P3-12 通知 / 唤醒 / 恢复（spec §8.8 / §8.10.4）
//
// - notifications outbox：dedupeKey 去重；每项目每分钟最多 2 次 followup，超出留 pending；
// - 插件重载/重启对账：in-flight attempt 标 interrupted、节点 blocked(interrupted)
//   （默认不自动重试；autoRetryOnLoad 可开）；**不判 failed**；
// - 幂等：重复对账不重复写、不重复扣预算；孤儿 attempt → 门禁通知。
// ---------------------------------------------------------------------------

const MINUTE = 60 * 1000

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

async function seededProject({ budgetUsed } = {}) {
  const store = createStore(fakeDomain())
  await store.openProject({
    id: 'p1',
    name: '演示',
    cwd: '/tmp/demo',
    status: 'running',
    planVersion: 1,
    approvedPlanVersion: 1,
    settings: {},
    ...(budgetUsed === undefined ? {} : { budgetUsed }),
  })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  return store
}

async function runningTask(store, { nodeId = 't1', status = 'running' } = {}) {
  await store.putNode({
    id: nodeId, projectId: 'p1', parentId: 'root', kind: 'task', cat: 'api', name: nodeId, status,
  })
  await store.putAttempt({
    attemptId: `attempt-${nodeId}`,
    projectId: 'p1',
    nodeId,
    attemptNo: 1,
    trigger: 'initial',
    sessionId: `session-${nodeId}`,
    startedAt: 1000,
  })
  return store
}

// ---------------------------------------------------------------------------
// notifications
// ---------------------------------------------------------------------------

test('通知 dedupeKey 去重，flush 只投递一次', async () => {
  const store = await seededProject()
  let nowValue = 10 * MINUTE
  const delivered = []
  const service = createNotificationService({
    store,
    now: () => nowValue,
    followup: async (input) => { delivered.push(input) },
  })

  await service.notify({ projectId: 'p1', kind: 'blocked', dedupeKey: 'blocked:t1', message: '节点受阻' })
  await service.notify({ projectId: 'p1', kind: 'blocked', dedupeKey: 'blocked:t1', message: '节点受阻（重复）' })
  assert.equal(store.listNotifications('p1').length, 1)

  const first = await service.flush({ projectId: 'p1' })
  assert.equal(first.delivered, 1)
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].dedupeKey, 'blocked:t1')
  assert.ok(Number.isFinite(store.listNotifications('p1')[0].deliveredAt))

  nowValue += MINUTE
  const second = await service.flush({ projectId: 'p1' })
  assert.equal(second.delivered, 0)
  assert.equal(delivered.length, 1)
})

test('followup 每分钟最多 2 次，超出留 pending 到下个窗口', async () => {
  assert.equal(FOLLOWUP_RATE_PER_MINUTE, 2)
  const store = await seededProject()
  let nowValue = 10 * MINUTE
  const delivered = []
  const service = createNotificationService({
    store,
    now: () => nowValue,
    followup: async (input) => { delivered.push(input.dedupeKey) },
  })
  for (const key of ['n1', 'n2', 'n3']) {
    await service.notify({ projectId: 'p1', kind: 'blocked', dedupeKey: key, message: key })
  }

  const first = await service.flush({ projectId: 'p1' })
  assert.equal(first.delivered, 2)
  assert.equal(first.pending, 1)
  assert.deepEqual(delivered, ['n1', 'n2'])

  // 同一分钟窗口内不再投递
  const same = await service.flush({ projectId: 'p1' })
  assert.equal(same.delivered, 0)
  assert.equal(same.pending, 1)

  nowValue += MINUTE
  const next = await service.flush({ projectId: 'p1' })
  assert.equal(next.delivered, 1)
  assert.deepEqual(delivered, ['n1', 'n2', 'n3'])
})

// ---------------------------------------------------------------------------
// recovery
// ---------------------------------------------------------------------------

test('reconcile：in-flight attempt 标 interrupted，节点 blocked（不 failed）', async () => {
  const store = await runningTask(await seededProject())
  const notices = []
  const recovery = createRecovery({
    store,
    now: () => 5000,
    sessionAlive: () => false,
    notify: async (input) => { notices.push(input) },
  })

  const result = await recovery.reconcile({ projectId: 'p1' })
  assert.equal(result.ok, true)
  assert.equal(result.interrupted.length, 1)
  assert.equal(result.reconnected.length, 0)

  const attempt = store.getAttempt('p1', 't1', 1)
  assert.equal(attempt.stopReason, 'interrupted')
  assert.equal(attempt.failure.code, 'interrupted')
  assert.ok(Number.isFinite(attempt.endedAt))

  const node = store.getNode('p1', 't1')
  assert.equal(node.status, 'blocked')
  assert.equal(node.status === 'failed', false)
  assert.equal(node.blockedReason.code, 'interrupted')

  assert.equal(notices.length, 1)
  assert.equal(notices[0].dedupeKey, 'blocked:t1:interrupted')
})

test('reconcile：会话仍活着 → 重连监控，不改节点/attempt', async () => {
  const store = await runningTask(await seededProject())
  const recovery = createRecovery({
    store,
    now: () => 5000,
    sessionAlive: () => true,
    notify: async () => {},
  })
  const result = await recovery.reconcile({ projectId: 'p1' })
  assert.equal(result.reconnected.length, 1)
  assert.equal(store.getAttempt('p1', 't1', 1).endedAt, null)
  assert.equal(store.getNode('p1', 't1').status, 'running')
})

test('reconcile 幂等：重复对账不重复写、不重复扣预算', async () => {
  const store = await runningTask(await seededProject({
    budgetUsed: {
      attemptsRecorded: 1, attemptsRetryCounted: 0, attemptsBudgetCounted: 1,
      tokensIn: 100, tokensOut: 50, activeMs: 1000, reservedTokens: 0, dayTokensUsed: 150,
    },
  }))
  const notices = []
  const recovery = createRecovery({
    store,
    now: () => 5000,
    sessionAlive: () => false,
    notify: async (input) => { notices.push(input) },
  })

  await recovery.reconcile({ projectId: 'p1' })
  const firstAttempt = store.getAttempt('p1', 't1', 1)
  const firstBudget = store.getProject('p1').budgetUsed
  const firstNoticeCount = store.listNotifications('p1').length

  const second = await recovery.reconcile({ projectId: 'p1' })
  assert.equal(second.interrupted.length, 0)
  assert.equal(second.reconnected.length, 0)
  assert.deepEqual(store.getAttempt('p1', 't1', 1), firstAttempt)
  assert.deepEqual(store.getProject('p1').budgetUsed, firstBudget)
  assert.equal(store.listNotifications('p1').length, firstNoticeCount)
})

test('reconcile：孤儿 attempt（节点不在执行态）→ 门禁通知，不动节点', async () => {
  const store = await runningTask(await seededProject(), { nodeId: 't2', status: 'ready' })
  const notices = []
  const recovery = createRecovery({
    store,
    now: () => 5000,
    sessionAlive: () => false,
    notify: async (input) => { notices.push(input) },
  })
  const result = await recovery.reconcile({ projectId: 'p1' })
  assert.equal(result.orphans.length, 1)
  assert.equal(result.interrupted.length, 0)
  assert.equal(store.getNode('p1', 't2').status, 'ready')
  assert.equal(store.getAttempt('p1', 't2', 1).failure.code, 'interrupted')
  assert.equal(notices.length, 1)
  assert.match(notices[0].dedupeKey, /recovery/)
})

test('autoRetryOnLoad=true：interrupted 后自动回到 queued', async () => {
  const store = await runningTask(await seededProject())
  const recovery = createRecovery({
    store,
    now: () => 5000,
    sessionAlive: () => false,
    notify: async () => {},
    autoRetryOnLoad: true,
  })
  const result = await recovery.reconcile({ projectId: 'p1' })
  assert.equal(result.interrupted.length, 1)
  assert.equal(store.getNode('p1', 't1').status, 'queued')
})

test('P5-06 孤儿节点：running 但无 attempt 记录 → blocked(interrupted)，不判 failed；幂等', async () => {
  const store = await seededProject()
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'api', name: 't1', status: 'running',
    activeSessionId: 'session-x', lastAttemptId: 'attempt-lost',
  })
  const notices = []
  const recovery = createRecovery({
    store,
    now: () => 5000,
    sessionAlive: () => false,
    notify: async (input) => { notices.push(input) },
  })

  const result = await recovery.reconcile({ projectId: 'p1' })
  assert.equal(result.ok, true)
  assert.equal(result.interrupted.length, 1)
  assert.equal(result.interrupted[0].orphanNode, true)
  const node = store.getNode('p1', 't1')
  assert.equal(node.status, 'blocked')
  assert.equal(node.blockedReason.code, 'interrupted')
  assert.equal(node.status === 'failed', false)
  assert.equal(notices[0].dedupeKey, 'blocked:t1:interrupted-orphan')

  // 幂等：第二次对账不再处理（节点已 blocked）
  const second = await recovery.reconcile({ projectId: 'p1' })
  assert.equal(second.interrupted.length, 0)
})
