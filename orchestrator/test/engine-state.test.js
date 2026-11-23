import test from 'node:test'
import assert from 'node:assert/strict'
import {
  NODE_STATES,
  TERMINAL_STATES,
  TRANSITION_EVENTS,
  canTransition,
  evaluateTransition,
  transitionNode,
  transitionTarget,
} from '../src/host/engine/state.js'
import { NODE_SCHEMA, NODE_STATUSES } from '../src/host/domain.js'
import { createStore } from '../src/host/store.js'

// ---------------------------------------------------------------------------
// P3-02 确定性状态机（spec §5.4 / §8.10.1）
//
// - 状态由引擎写、模型只能 claim；迁移走 `expectedStatus + expectedVersion + attemptId` 三键 CAS；
// - 迟到事件（attemptId 与当前绑定不符）只回 late，不写节点；
// - 重复对账同目标状态幂等（applied:false，不改 updatedAt）；
// - 非法迁移返回 invalid-transition，绝不写库。
// ---------------------------------------------------------------------------

const nodeOf = (patch = {}) => ({
  id: 't1',
  projectId: 'p1',
  parentId: 'root',
  kind: 'task',
  cat: 'api',
  name: '登录',
  status: 'queued',
  version: 1,
  lastAttemptId: null,
  blockedReason: null,
  ...patch,
})

test('NODE_STATES 与 domain 状态集一致（含 queued/verifying）', () => {
  assert.deepEqual([...NODE_STATES].sort(), [...NODE_STATUSES].sort())
  assert.ok(NODE_STATES.includes('queued'))
  assert.ok(NODE_STATES.includes('verifying'))
  assert.deepEqual([...TERMINAL_STATES].sort(), ['cancelled', 'done', 'failed'])
  // 写路径接受新状态
  for (const status of ['queued', 'verifying']) {
    const parsed = NODE_SCHEMA.parse({ id: 'n1', projectId: 'p1', kind: 'task', name: 'x', status })
    assert.equal(parsed.ok, true, `NODE_SCHEMA 应接受 status=${status}`)
  }
})

test('迁移表覆盖派发主链路与关键旁路', () => {
  // 派发主链路
  assert.equal(transitionTarget('ready', 'dispatch'), 'queued')
  assert.equal(transitionTarget('queued', 'start'), 'running')
  assert.equal(transitionTarget('running', 'verify'), 'verifying')
  assert.equal(transitionTarget('verifying', 'pass'), 'done')
  // 退回/重试/受阻
  assert.equal(transitionTarget('queued', 'release'), 'ready')
  assert.equal(transitionTarget('verifying', 'fail'), 'blocked')
  assert.equal(transitionTarget('verifying', 'retry'), 'running')
  assert.equal(transitionTarget('running', 'block'), 'blocked')
  assert.equal(transitionTarget('blocked', 'unblock'), 'ready')
  // 人工门禁
  assert.equal(transitionTarget('ready', 'await-human'), 'awaiting-human')
  assert.equal(transitionTarget('verifying', 'exhaust'), 'awaiting-human')
  assert.equal(transitionTarget('awaiting-human', 'human-approve'), 'done')
  assert.equal(transitionTarget('awaiting-human', 'human-reject'), 'blocked')
  assert.equal(transitionTarget('awaiting-human', 'plan-reject'), 'cancelled')
  // 影响传播 / 重排 / 手工重试
  assert.equal(transitionTarget('done', 'stale'), 'stale')
  assert.equal(transitionTarget('done', 'overturn'), 'blocked')
  assert.equal(transitionTarget('stale', 'requeue'), 'queued')
  assert.equal(transitionTarget('failed', 'manual-retry'), 'ready')
  // 计划批准 / orchestrator 叶子直通
  assert.equal(transitionTarget('draft', 'plan-approve'), 'ready')
  assert.equal(transitionTarget('ready', 'direct-done'), 'done')
  // 非法 / 终态
  assert.equal(transitionTarget('draft', 'start'), null)
  assert.equal(transitionTarget('cancelled', 'cancel'), null)
  assert.equal(canTransition('running', 'pass'), false)
  assert.ok(TRANSITION_EVENTS.includes('dispatch'))
  assert.ok(TRANSITION_EVENTS.includes('plan-reject'))
})

test('evaluateTransition 接受合法迁移并给出目标状态', () => {
  let current = nodeOf({ status: 'ready' })
  const path = [['dispatch', 'queued'], ['start', 'running'], ['verify', 'verifying'], ['pass', 'done']]
  for (const [event, to] of path) {
    const verdict = evaluateTransition({ node: current, to, event })
    assert.equal(verdict.ok, true, `${event} 应合法：${verdict.message ?? ''}`)
    current = transitionNode(current, { to })
    assert.equal(current.status, to)
  }
  assert.equal(current.status, 'done')
})

test('evaluateTransition 拒绝非法迁移/未知事件/未知目标', () => {
  assert.equal(evaluateTransition({ node: nodeOf({ status: 'draft' }), to: 'running', event: 'start' }).code, 'invalid-transition')
  assert.equal(evaluateTransition({ node: nodeOf({ status: 'running' }), to: 'done', event: 'wat' }).code, 'invalid-transition')
  assert.equal(evaluateTransition({ node: nodeOf({ status: 'running' }), to: 'zombie', event: 'verify' }).code, 'invalid-transition')
  // 事件对但目标与迁移表不符
  assert.equal(evaluateTransition({ node: nodeOf({ status: 'running' }), to: 'blocked', event: 'verify' }).code, 'invalid-transition')
})

test('三键 CAS：expectedStatus/expectedVersion 不符返回 stale-transition，人工动作返回 stale-view', () => {
  const current = nodeOf({ status: 'running', version: 3 })
  const staleStatus = evaluateTransition({
    node: current, to: 'verifying', event: 'verify', expectedStatus: 'queued', expectedVersion: 3,
  })
  assert.equal(staleStatus.ok, false)
  assert.equal(staleStatus.code, 'stale-transition')
  const staleVersion = evaluateTransition({
    node: current, to: 'verifying', event: 'verify', expectedStatus: 'running', expectedVersion: 2,
  })
  assert.equal(staleVersion.ok, false)
  assert.equal(staleVersion.code, 'stale-transition')
  // 人工动作（带 expectedVersion）版本不符 → stale-view
  const humanStale = evaluateTransition({
    node: current, to: 'verifying', event: 'verify', expectedVersion: 2, human: true,
  })
  assert.equal(humanStale.ok, false)
  assert.equal(humanStale.code, 'stale-view')
  // 命中三键则通过
  const ok = evaluateTransition({
    node: current, to: 'verifying', event: 'verify', expectedStatus: 'running', expectedVersion: 3, attemptId: 'a1',
  })
  assert.equal(ok.ok, true)
})

test('重复对账同目标状态幂等（noop）', () => {
  const done = nodeOf({ status: 'done', lastAttemptId: 'a1' })
  const verdict = evaluateTransition({ node: done, to: 'done', event: 'pass', attemptId: 'a1' })
  assert.equal(verdict.ok, true)
  assert.equal(verdict.noop, true)
})

test('queued→running：新 attempt 可以接管旧 lastAttemptId（不是迟到）', () => {
  const verdict = evaluateTransition({
    node: nodeOf({ status: 'queued', lastAttemptId: 'attempt-1' }),
    to: 'running',
    event: 'start',
    attemptId: 'attempt-2',
  })
  assert.equal(verdict.ok, true)
  assert.equal(verdict.late, undefined)
  const next = transitionNode(nodeOf({ status: 'queued', lastAttemptId: 'attempt-1' }), { to: 'running', attemptId: 'attempt-2' })
  assert.equal(next.lastAttemptId, 'attempt-2')
})

test('迟到事件：attemptId 与当前绑定不符时只回 late，不参与迁移', () => {
  const current = nodeOf({ status: 'running', lastAttemptId: 'attempt-2' })
  const late = evaluateTransition({
    node: current, to: 'verifying', event: 'verify', attemptId: 'attempt-1', expectedStatus: 'running',
  })
  assert.equal(late.ok, true)
  assert.equal(late.late, true)
  // 当前 attempt 的同一事件正常通过
  const current2 = evaluateTransition({
    node: current, to: 'verifying', event: 'verify', attemptId: 'attempt-2', expectedStatus: 'running',
  })
  assert.equal(current2.ok, true)
  assert.equal(current2.late, undefined)
  // 首次绑定（lastAttemptId 为空）不算迟到
  const first = evaluateTransition({
    node: nodeOf({ status: 'queued' }), to: 'running', event: 'start', attemptId: 'attempt-1',
  })
  assert.equal(first.ok, true)
  assert.equal(first.late, undefined)
})

test('transitionNode 写状态/lastAttemptId/blockedReason 并清空旧原因', () => {
  const next = transitionNode(nodeOf({ status: 'running' }), {
    to: 'blocked',
    attemptId: 'a1',
    reason: { code: 'checks-failed', message: 'tests 未过' },
    at: 123,
  })
  assert.equal(next.status, 'blocked')
  assert.equal(next.lastAttemptId, 'a1')
  assert.deepEqual(next.blockedReason, { code: 'checks-failed', message: 'tests 未过' })
  assert.equal(next.updatedAt, 123)

  const recovered = transitionNode(next, { to: 'ready', at: 124 })
  assert.equal(recovered.status, 'ready')
  assert.equal(recovered.blockedReason, null)
  assert.equal(recovered.lastAttemptId, 'a1') // 绑定保留，直到下一次 attempt 覆盖

  // v2/S1：stale 迁移写 staleReason，离开 stale 清空
  const stale = transitionNode(nodeOf({ status: 'done' }), {
    to: 'stale',
    reason: { code: 'spec-changed', message: '验收项变了' },
    at: 125,
  })
  assert.deepEqual(stale.staleReason, { code: 'spec-changed', message: '验收项变了' })
  assert.equal(stale.blockedReason, null)
  const requeued = transitionNode(stale, { to: 'queued', at: 126 })
  assert.equal(requeued.staleReason, null)
})

// ---------------------------------------------------------------------------
// store.transition 集成：CAS 与幂等必须发生在写队列内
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

const project = { id: 'p1', name: '演示', cwd: '/tmp/demo' }
const root = { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' }
const task = { id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', name: '登录', cat: 'api', status: 'ready' }

async function seeded() {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  await store.putNode(root)
  await store.putNode(task)
  return store
}

test('store.transition：ready→queued→running→verifying→done 落库', async () => {
  const store = await seeded()
  let result = await store.transition('p1', 't1', { to: 'queued', event: 'dispatch', expectedStatus: 'ready' })
  assert.equal(result.ok, true)
  assert.equal(result.applied, true)
  assert.equal(store.getNode('p1', 't1').status, 'queued')

  result = await store.transition('p1', 't1', { to: 'running', event: 'start', attemptId: 'a1' })
  assert.equal(result.applied, true)
  result = await store.transition('p1', 't1', { to: 'verifying', event: 'verify', attemptId: 'a1' })
  assert.equal(result.applied, true)
  result = await store.transition('p1', 't1', { to: 'done', event: 'pass', attemptId: 'a1' })
  assert.equal(result.applied, true)
  const persisted = store.getNode('p1', 't1')
  assert.equal(persisted.status, 'done')
  assert.equal(persisted.lastAttemptId, 'a1')
})

test('store.transition：重复对账幂等，不改 updatedAt', async () => {
  const store = await seeded()
  await store.transition('p1', 't1', { to: 'queued', event: 'dispatch' })
  const before = store.getNode('p1', 't1')
  const repeat = await store.transition('p1', 't1', { to: 'queued', event: 'dispatch' })
  assert.equal(repeat.ok, true)
  assert.equal(repeat.applied, false)
  assert.equal(repeat.noop, true)
  assert.equal(store.getNode('p1', 't1').updatedAt, before.updatedAt)
})

test('store.transition：CAS 失败返回 stale-transition 且不写库', async () => {
  const store = await seeded()
  const result = await store.transition('p1', 't1', {
    to: 'queued', event: 'dispatch', expectedStatus: 'blocked', expectedVersion: 1,
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'stale-transition')
  assert.equal(store.getNode('p1', 't1').status, 'ready')
})

test('store.transition：迟到事件只回 late，不写节点', async () => {
  const store = await seeded()
  await store.transition('p1', 't1', { to: 'queued', event: 'dispatch' })
  await store.transition('p1', 't1', { to: 'running', event: 'start', attemptId: 'attempt-2' })
  const before = store.getNode('p1', 't1')
  const late = await store.transition('p1', 't1', {
    to: 'verifying', event: 'verify', attemptId: 'attempt-1',
  })
  assert.equal(late.ok, true)
  assert.equal(late.late, true)
  assert.equal(late.applied, false)
  const after = store.getNode('p1', 't1')
  assert.equal(after.status, 'running')
  assert.equal(after.updatedAt, before.updatedAt)
})

test('store.transition：非法迁移不写库', async () => {
  const store = await seeded()
  const result = await store.transition('p1', 't1', { to: 'done', event: 'pass' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'invalid-transition')
  assert.equal(store.getNode('p1', 't1').status, 'ready')
  const unknown = await store.transition('p1', 'nope', { to: 'done', event: 'pass' })
  assert.equal(unknown.code, 'unknown-node')
})

test('store.transition：blocked 写原因，解除后清空原因', async () => {
  const store = await seeded()
  await store.transition('p1', 't1', { to: 'queued', event: 'dispatch' })
  await store.transition('p1', 't1', { to: 'running', event: 'start', attemptId: 'a1' })
  const blocked = await store.transition('p1', 't1', {
    to: 'blocked', event: 'block', reason: { code: 'stopped', message: '用户停止' },
  })
  assert.equal(blocked.ok, true)
  assert.deepEqual(store.getNode('p1', 't1').blockedReason, { code: 'stopped', message: '用户停止' })
  const unblocked = await store.transition('p1', 't1', { to: 'ready', event: 'unblock' })
  assert.equal(unblocked.ok, true)
  assert.equal(store.getNode('p1', 't1').blockedReason, null)
})

test('store.transition：节点 version 变化后旧 expectedVersion 被拒', async () => {
  const store = await seeded()
  // 模拟规格变更：节点 version 2
  const node = store.getNode('p1', 't1')
  await store.putNode({ ...node, version: 2 })
  assert.equal(store.getNode('p1', 't1').version, 2)
  const stale = await store.transition('p1', 't1', {
    to: 'queued', event: 'dispatch', expectedVersion: 1,
  })
  assert.equal(stale.code, 'stale-transition')
  const ok = await store.transition('p1', 't1', {
    to: 'queued', event: 'dispatch', expectedVersion: 2,
  })
  assert.equal(ok.ok, true)
})
