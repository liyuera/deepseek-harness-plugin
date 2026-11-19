import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'

// 与 store.test.js 相同的 FakeDomain 契约：entries() 单次迭代器、put 在 await 后可见。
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

const project = { id: 'p1', name: '演示', cwd: '/tmp/demo' }
const root = { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' }
const task = { id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', name: '登录', cat: 'api' }

async function seeded(options) {
  const store = createStore(fakeDomain(), options)
  await store.openProject(project)
  await store.putNode(root)
  await store.putNode(task)
  return store
}

const attemptOf = (attemptNo, extra = {}) => ({
  attemptId: `a${attemptNo}`,
  projectId: 'p1',
  nodeId: 't1',
  attemptNo,
  trigger: 'initial',
  startedAt: 1000 + attemptNo,
  result: { status: 'done', summary: `第 ${attemptNo} 次`, changedFiles: ['src/a.js'] },
  evidence: { baselineId: `b${attemptNo}`, files: ['src/a.js'], checks: [{ name: 'build', exitCode: 0 }] },
  ...extra,
})

test('putAttempt 落库、按节点列出并按 attemptNo 排序', async () => {
  const store = await seeded()
  assert.equal((await store.putAttempt(attemptOf(2))).ok, true)
  assert.equal((await store.putAttempt(attemptOf(1))).ok, true)
  const rows = store.listAttempts('p1', 't1')
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map(row => row.attemptNo), [1, 2])
  assert.equal(rows[0].attemptId, 'a1')
  assert.equal(rows[1].result.summary, '第 2 次')
  assert.equal(rows[0].projectId, 'p1')
  assert.equal(rows[0].nodeId, 't1')
  // project 级列表可按项目过滤全部节点的 attempt
  assert.equal(store.listAttempts('p1').length, 2)
  assert.equal(store.getAttempt('p1', 't1', 2).attemptId, 'a2')
  assert.equal(store.getAttempt('p1', 't1', 99), undefined)
})

test('putAttempt 要求项目/节点存在', async () => {
  const store = await seeded()
  // 未打开的项目
  const noProject = await store.putAttempt({ ...attemptOf(1), projectId: 'nope' })
  assert.equal(noProject.ok, false)
  assert.equal(noProject.code, 'unknown-project')
  // 节点不存在
  const noNode = await store.putAttempt({ ...attemptOf(1), nodeId: 'nope' })
  assert.equal(noNode.ok, false)
  assert.equal(noNode.code, 'unknown-node')
})

test('同一 attemptNo 可用同一 attemptId 更新，换 attemptId 视为冲突', async () => {
  const store = await seeded()
  assert.equal((await store.putAttempt(attemptOf(1))).ok, true)
  const finished = await store.putAttempt(attemptOf(1, {
    endedAt: 1500,
    stopReason: 'completed',
    result: { status: 'done', summary: '收尾', changedFiles: ['src/a.js'] },
  }))
  assert.equal(finished.ok, true)
  assert.equal(store.getAttempt('p1', 't1', 1).stopReason, 'completed')
  assert.equal(store.getAttempt('p1', 't1', 1).result.summary, '收尾')

  const conflict = await store.putAttempt({ ...attemptOf(1), attemptId: 'other' })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, 'attempt-conflict')
})

test('每节点只保留最近 N 次完整 attempt，更早的降级为摘要', async () => {
  const store = await seeded({ attemptFullKeep: 2 })
  const longSummary = 'x'.repeat(5000)
  const manyFiles = Array.from({ length: 250 }, (_, index) => `src/f${index}.js`)
  await store.putAttempt(attemptOf(1, {
    result: { status: 'done', summary: longSummary, changedFiles: manyFiles },
    evidence: { baselineId: 'b1', files: manyFiles, checks: [{ name: 'build', exitCode: 0, outputTail: 'ok' }] },
  }))
  await store.putAttempt(attemptOf(2))
  await store.putAttempt(attemptOf(3))
  await store.putAttempt(attemptOf(4))

  const rows = store.listAttempts('p1', 't1')
  const byNo = new Map(rows.map(row => [row.attemptNo, row]))
  assert.equal(rows.length, 4)
  // 最近 2 次保留完整证据
  assert.equal(byNo.get(3).retention, 'full')
  assert.equal(byNo.get(4).retention, 'full')
  assert.equal(byNo.get(4).evidence.files[0], 'src/a.js')
  // 更早的降级为摘要：大字段被裁掉，结果摘要 ≤4000 字、文件清单 ≤200 条
  assert.equal(byNo.get(1).retention, 'summary')
  assert.equal(byNo.get(2).retention, 'summary')
  assert.deepEqual(byNo.get(1).evidence, { baselineId: 'b1', summary: true })
  assert.equal(byNo.get(1).result.summary.length, 4000)
  assert.equal(byNo.get(1).result.changedFiles.length, 200)
  // 摘要化幂等：再次写入不会重复升级/破坏摘要
  const again = await store.putAttempt(attemptOf(4, { endedAt: 2000, stopReason: 'completed' }))
  assert.equal(again.ok, true)
  assert.equal(store.listAttempts('p1', 't1').length, 4)
  assert.equal(store.getAttempt('p1', 't1', 1).retention, 'summary')
})

test('putNotification 按 dedupeKey upsert，保留 createdAt 并更新投递状态', async () => {
  const store = await seeded()
  const first = await store.putNotification({
    dedupeKey: 'awaiting:t1:gate',
    projectId: 'p1',
    nodeId: 't1',
    kind: 'awaiting-human',
    message: '需要人工处理',
    createdAt: 1000,
  })
  assert.equal(first.ok, true)
  assert.equal(first.notification.createdAt, 1000)

  const second = await store.putNotification({
    dedupeKey: 'awaiting:t1:gate',
    projectId: 'p1',
    nodeId: 't1',
    kind: 'awaiting-human',
    message: '再次提醒',
    deliveredAt: 2000,
    createdAt: 9999,
  })
  assert.equal(second.ok, true)
  assert.equal(store.listNotifications('p1').length, 1)
  const row = store.getNotification('p1', 'awaiting:t1:gate')
  assert.equal(row.createdAt, 1000) // 去重键的首次创建时间不被覆盖
  assert.equal(row.deliveredAt, 2000)
  assert.equal(row.message, '再次提醒')

  const unknown = await store.putNotification({ dedupeKey: 'k', projectId: 'nope', kind: 'x', message: 'm' })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.code, 'unknown-project')
})

test('ackNotification 标记已读并补投递时间', async () => {
  const store = await seeded()
  await store.putNotification({ dedupeKey: 'n1', projectId: 'p1', kind: 'blocked', message: '受阻' })
  const acked = await store.ackNotification('p1', 'n1', 5000)
  assert.equal(acked.ok, true)
  const row = store.getNotification('p1', 'n1')
  assert.equal(row.ackedAt, 5000)
  assert.equal(row.deliveredAt, 5000)
  const repeat = await store.ackNotification('p1', 'n1', 6000)
  assert.equal(repeat.ok, true)
  assert.equal(store.getNotification('p1', 'n1').ackedAt, 5000) // 幂等：首次 ack 时间保留
  assert.equal((await store.ackNotification('p1', 'nope')).code, 'unknown-notification')
})

test('notification 超过上限先淘汰已 ack 的旧通知，再淘汰已投递，最后才动 pending', async () => {
  const store = await seeded({ notificationLimit: 3 })
  await store.putNotification({
    dedupeKey: 'n1', projectId: 'p1', kind: 'awaiting-human', message: '1', createdAt: 100, ackedAt: 110,
  })
  await store.putNotification({
    dedupeKey: 'n2', projectId: 'p1', kind: 'blocked', message: '2', createdAt: 200, deliveredAt: 210,
  })
  await store.putNotification({ dedupeKey: 'n3', projectId: 'p1', kind: 'blocked', message: '3', createdAt: 300 })
  const fourth = await store.putNotification({ dedupeKey: 'n4', projectId: 'p1', kind: 'done', message: '4', createdAt: 400 })
  assert.equal(fourth.evicted, 1)
  assert.deepEqual(store.listNotifications('p1').map(row => row.dedupeKey), ['n2', 'n3', 'n4'])

  // 第二轮：已 ack 的没了，淘汰已投递的 n2
  const fifth = await store.putNotification({ dedupeKey: 'n5', projectId: 'p1', kind: 'done', message: '5', createdAt: 500 })
  assert.equal(fifth.evicted, 1)
  assert.deepEqual(store.listNotifications('p1').map(row => row.dedupeKey), ['n3', 'n4', 'n5'])

  // 第三轮：只剩 pending，淘汰最旧的 pending（n3）
  const sixth = await store.putNotification({ dedupeKey: 'n6', projectId: 'p1', kind: 'done', message: '6', createdAt: 600 })
  assert.equal(sixth.evicted, 1)
  assert.deepEqual(store.listNotifications('p1').map(row => row.dedupeKey), ['n4', 'n5', 'n6'])
})

test('health 暴露 attempts/notifications 计数', async () => {
  const store = await seeded()
  await store.putAttempt(attemptOf(1))
  await store.putNotification({ dedupeKey: 'n1', projectId: 'p1', kind: 'done', message: '完成' })
  const health = store.health()
  assert.equal(health.attempts, 1)
  assert.equal(health.notifications, 1)
})
