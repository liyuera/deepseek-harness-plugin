import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_MAX_WORKERS,
  computeWaves,
  createScheduler,
  criticalPath,
  executorOf,
  planTick,
  scopesOverlap,
} from '../src/host/engine/scheduler.js'

// ---------------------------------------------------------------------------
// P3-05 调度骨架（spec §8.1 / §8.2）
//
// 只写 queued、不执行：planTick 输出确定的派发计划，createScheduler().tick()
// 通过注入的 transition 逐条 ready/stale → queued（CAS），并保证 tick 单飞。
// ---------------------------------------------------------------------------

const task = (id, patch = {}) => ({
  id,
  projectId: 'p1',
  parentId: null,
  kind: 'task',
  cat: 'api',
  name: id,
  status: 'ready',
  scope: [`src/${id}/**`],
  acceptance: ['ok'],
  order: 0,
  createdAt: 1,
  updatedAt: 1,
  ...patch,
})
const projectOf = (patch = {}) => ({
  id: 'p1',
  name: '演示',
  cwd: '/tmp/demo',
  status: 'running',
  approvedPlanVersion: 1,
  settings: {},
  ...patch,
})
const edgeOf = (from, to, type = 'depends') => ({ id: `${from}>${to}:${type}`, projectId: 'p1', from, to, type })
const driverOf = (patch = {}) => ({ sessionId: 'session-driver', live: true, ...patch })
const inputOf = (over = {}) => ({
  project: projectOf(),
  nodes: [],
  edges: [],
  driver: driverOf(),
  now: 1000,
  ...over,
})

test('executorOf：所有 task 都按 cat 派发（含 readOnly/设计类），review→verifier，门禁→审批员', () => {
  assert.equal(executorOf(task('a')), 'worker')
  assert.equal(executorOf(task('a', { cat: 'test' })), 'system')
  assert.equal(executorOf(task('a', { kind: 'review' })), 'verifier')
  // P6-03：设计/决策/契约类 task 也必须执行（按 worker 派发）
  assert.equal(executorOf(task('a', { cat: 'spec' })), 'worker')
  assert.equal(executorOf(task('a', { cat: 'decision' })), 'worker')
  assert.equal(executorOf(task('a', { cat: 'contract' })), 'worker')
  // readOnly 只限制写文件，不改变执行者：仍要派发（P6-02 修正）
  assert.equal(executorOf(task('a', { readOnly: true })), 'worker')
  assert.equal(executorOf(task('a', { readOnly: true, cat: 'test' })), 'system')
  // P6-17：普通门禁/人工节点交给审批员子代理；系统门禁（system=true）例外
  assert.equal(executorOf(task('a', { kind: 'gate' })), 'approver')
  assert.equal(executorOf(task('a', { kind: 'human' })), 'approver')
  assert.equal(executorOf(task('a', { kind: 'gate', system: true })), 'human')
  assert.equal(executorOf(task('a', { kind: 'phase' })), 'none')
  assert.equal(executorOf(null), 'none')
})

test('wave/criticalPath：依赖 DAG 的拓扑深度与最长链', () => {
  const nodes = [task('a'), task('b'), task('c'), task('d')]
  const edges = [edgeOf('b', 'a'), edgeOf('c', 'b')]
  const waves = computeWaves({ nodes, edges })
  assert.equal(waves.get('a'), 1)
  assert.equal(waves.get('b'), 2)
  assert.equal(waves.get('c'), 3)
  assert.equal(waves.get('d'), 1)
  assert.equal(criticalPath({ nodes, edges }), 3)
})

test('就绪：依赖全部 done 才可排队；running/blocked 依赖被跳过', () => {
  const ready = planTick(inputOf({
    nodes: [task('a'), task('b')],
    edges: [edgeOf('b', 'a')],
  }))
  assert.equal(ready.ok, true)
  // a 无依赖先排；b 依赖 a 且 a 还 ready → b 未就绪
  assert.deepEqual(ready.queued.map((item) => item.nodeId), ['a'])
  assert.deepEqual(ready.skipped.map((item) => item.nodeId), ['b'])
  assert.equal(ready.skipped[0].reason, 'dependency-not-done')

  const done = planTick(inputOf({
    nodes: [task('a', { status: 'done' }), task('b')],
    edges: [edgeOf('b', 'a')],
  }))
  assert.deepEqual(done.queued.map((item) => item.nodeId), ['b'])

  const blocked = planTick(inputOf({
    nodes: [task('a', { status: 'blocked' }), task('b')],
    edges: [edgeOf('b', 'a')],
  }))
  assert.deepEqual(blocked.queued, [])
  assert.equal(blocked.skipped[0].reason, 'dependency-blocked')
})

test('stale 叶子按 requeue 进派生队列；draft/queued/running 不参与', () => {
  const plan = planTick(inputOf({
    nodes: [
      task('s', { status: 'stale' }),
      task('draft', { status: 'draft' }),
      task('queued', { status: 'queued' }),
      task('running', { status: 'running' }),
    ],
  }))
  assert.deepEqual(plan.queued.map((item) => item.nodeId), ['s'])
  assert.equal(plan.queued[0].from, 'stale')
})

test('sorted by (wave, order, id)', () => {
  const plan = planTick(inputOf({
    nodes: [
      task('later', { order: 5 }),
      task('first', { order: 1 }),
      task('deep', { order: 0 }),
      task('root', { status: 'done' }),
    ],
    edges: [edgeOf('deep', 'root')],
  }))
  assert.deepEqual(plan.queued.map((item) => item.nodeId), ['first', 'later', 'deep'])
  assert.deepEqual(plan.queued.map((item) => item.wave), [1, 1, 2])
})

test('容量：默认 3；项目 maxWorkers 可到 100，但仍受宿主 capacity-2 截断', () => {
  assert.equal(DEFAULT_MAX_WORKERS, 3)
  const nodes = [task('a'), task('b'), task('c'), task('d'), task('e')]
  const full = planTick(inputOf({
    nodes: [
      ...nodes,
      task('r1', { status: 'running' }),
      task('r2', { status: 'running' }),
      task('r3', { status: 'verifying' }),
    ],
  }))
  assert.deepEqual(full.queued, [])
  assert.equal(full.skipped.filter((item) => item.reason === 'capacity').length, 5)

  const oneFree = planTick(inputOf({
    nodes: [...nodes, task('r1', { status: 'running' }), task('r2', { status: 'running' })],
  }))
  assert.equal(oneFree.queued.length, 1)
  assert.deepEqual(oneFree.summary, { criticalPath: 1, slots: 3, active: 2, free: 1, candidates: 5 })

  const capped = planTick(inputOf({ nodes, capacity: 4 }))
  assert.equal(capped.summary.slots, 2)
  assert.equal(capped.queued.length, 2)

  const zero = planTick(inputOf({ nodes, capacity: 2 }))
  assert.equal(zero.summary.slots, 0)
  assert.equal(zero.queued.length, 0)

  // 项目设置 10（UI 默认）：无宿主容量信息时按设置值；有容量时 min(10, capacity-2)。
  const ten = planTick(inputOf({ project: projectOf({ settings: { maxWorkers: 10 } }), nodes }))
  assert.equal(ten.summary.slots, 10)
  const tenCapped = planTick(inputOf({ project: projectOf({ settings: { maxWorkers: 10 } }), nodes, capacity: 8 }))
  assert.equal(tenCapped.summary.slots, 6)
  assert.equal(tenCapped.queued.length, 5)
  // 设置上限 100 也不会越过宿主容量。
  const hundredCapped = planTick(inputOf({ project: projectOf({ settings: { maxWorkers: 100 } }), nodes, capacity: 8 }))
  assert.equal(hundredCapped.summary.slots, 6)
})

test('scope 冲突：同批/与 active 节点重叠时串行', () => {
  const plan = planTick(inputOf({
    nodes: [
      task('a', { scope: ['src/app/**'] }),
      task('b', { scope: ['src/app/ui/**'] }),
      task('c', { scope: ['src/other/**'] }),
    ],
  }))
  assert.deepEqual(plan.queued.map((item) => item.nodeId), ['a', 'c'])
  assert.deepEqual(plan.skipped.map((item) => item.nodeId), ['b'])
  assert.equal(plan.skipped[0].reason, 'scope-conflict')

  const withActive = planTick(inputOf({
    nodes: [task('a', { scope: ['src/app/**'] }), task('x', { status: 'running', scope: ['src/app/ui/**'] })],
  }))
  assert.deepEqual(withActive.queued, [])
  assert.equal(withActive.skipped[0].reason, 'scope-conflict')

  assert.equal(scopesOverlap(['src/app/**'], ['src/app/ui/**']), true)
  assert.equal(scopesOverlap(['src/a/**'], ['src/b/**']), false)
  assert.equal(scopesOverlap(['**'], ['src/a/**']), true)
  assert.equal(scopesOverlap(['src/a.js'], ['src/**']), true)
  assert.equal(scopesOverlap(['src/a.js'], ['src/b.js']), false)
})

test('驱动租约：离线/过期时不派发', () => {
  const offline = planTick(inputOf({ nodes: [task('a')], driver: driverOf({ live: false }) }))
  assert.equal(offline.ok, false)
  assert.equal(offline.reason, 'driver-offline')
  assert.deepEqual(offline.queued, [])

  const expired = planTick(inputOf({
    nodes: [task('a')],
    driver: driverOf({ expiresAt: 900 }),
    now: 1000,
  }))
  assert.equal(expired.ok, false)
  assert.equal(expired.reason, 'lease-expired')

  const missing = planTick(inputOf({ nodes: [task('a')], driver: null }))
  assert.equal(missing.reason, 'driver-offline')
})

test('项目门禁：非 running / 未审批计划不派发', () => {
  const paused = planTick(inputOf({ project: projectOf({ status: 'paused' }), nodes: [task('a')] }))
  assert.equal(paused.ok, false)
  assert.equal(paused.reason, 'project-not-running')
  const unapproved = planTick(inputOf({ project: projectOf({ approvedPlanVersion: null }), nodes: [task('a')] }))
  assert.equal(unapproved.ok, false)
  assert.equal(unapproved.reason, 'plan-not-approved')
})

test('P6-03/P6-17：所有 task 进派发队列；普通门禁/人工节点由审批员审批（system 门禁不派发）', () => {
  // 设计/决策/契约类 task 逐个都能进入派发（容量默认 3，按单节点验证）
  for (const cat of ['spec', 'decision', 'contract']) {
    const plan = planTick(inputOf({
      nodes: [task('design-task', { cat, scope: [] })],
    }))
    assert.equal(plan.queued.length, 1, `${cat} 任务应进入派发队列`)
    assert.equal(plan.queued[0].executor, 'worker')
    assert.equal(plan.skipped.some((item) => item.reason === 'driver-leaf'), false, '不应再有 driver-leaf 跳过')
  }
  const gatePlan = planTick(inputOf({
    nodes: [task('gate', { kind: 'gate', scope: [] }), task('human', { kind: 'human', scope: [] })],
  }))
  const queuedIds = gatePlan.queued.map((item) => item.nodeId)
  assert.deepEqual(queuedIds, ['gate', 'human'])
  assert.equal(gatePlan.queued.every((item) => item.executor === 'approver'), true)

  // 系统门禁（计划审批 v*）由计划审批员/人工处理，不进调度队列
  const systemGate = planTick(inputOf({ nodes: [task('sys:gate', { kind: 'gate', scope: [], system: true })] }))
  assert.equal(systemGate.queued.length, 0)
})

test('祖先链：祖先 draft/cancelled 或 gate 未决时不就绪', () => {
  const nodes = [
    task('ph', { kind: 'phase', parentId: null, scope: [], status: 'running' }),
    task('child', { parentId: 'ph' }),
  ]
  assert.equal(planTick(inputOf({ nodes })).queued.length, 1)

  const draftParent = planTick(inputOf({
    nodes: [task('ph', { kind: 'phase', parentId: null, scope: [], status: 'draft' }), task('child', { parentId: 'ph' })],
  }))
  assert.deepEqual(draftParent.queued, [])
  assert.equal(draftParent.skipped[0].reason, 'ancestor-draft')

  const cancelledParent = planTick(inputOf({
    nodes: [
      task('ph', { kind: 'phase', parentId: null, scope: [], status: 'cancelled' }),
      task('child', { parentId: 'ph' }),
    ],
  }))
  assert.equal(cancelledParent.skipped[0].reason, 'ancestor-cancelled')

  const gateParent = planTick(inputOf({
    nodes: [
      task('g', { kind: 'gate', parentId: null, scope: [], status: 'awaiting-human' }),
      task('child', { parentId: 'g' }),
    ],
  }))
  assert.equal(gateParent.skipped[0].reason, 'gate-pending')
})

// ---------------------------------------------------------------------------
// createScheduler：tick 单飞 + 只写 queued + 重复 tick 不重复排队
// ---------------------------------------------------------------------------

function fakeEngine({ nodes, transitionImpl } = {}) {
  const state = { nodes: nodes.map((node) => ({ ...node })), calls: [] }
  const transition = transitionImpl ?? (async (nodeId, input) => {
    state.calls.push({ nodeId, ...input })
    const node = state.nodes.find((item) => item.id === nodeId)
    if (node === undefined) return { ok: false, code: 'unknown-node' }
    if (node.status !== input.expectedStatus) return { ok: false, code: 'stale-transition' }
    node.status = 'queued'
    return { ok: true, applied: true }
  })
  const scheduler = createScheduler({
    loadState: () => ({
      project: projectOf(),
      nodes: state.nodes.map((node) => ({ ...node })),
      edges: [],
      driver: driverOf(),
    }),
    transition,
  })
  return { scheduler, state }
}

test('tick 只把 ready 叶子写成 queued；重复 tick 不重复排队', async () => {
  const { scheduler, state } = fakeEngine({ nodes: [task('a'), task('b')] })
  const first = await scheduler.tick()
  assert.equal(first.ok, true)
  assert.deepEqual(first.applied.map((item) => item.nodeId), ['a', 'b'])
  assert.deepEqual(state.calls.map((call) => call.event), ['dispatch', 'dispatch'])
  assert.equal(state.calls[0].expectedStatus, 'ready')
  assert.equal(state.nodes.every((node) => node.status === 'queued'), true)

  const second = await scheduler.tick()
  assert.deepEqual(second.applied, [])
  assert.deepEqual(second.plan.queued, [])
  assert.equal(state.calls.length, 2)
})

test('tick 单飞：上一次未结束时的 tick 直接跳过', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const { scheduler } = fakeEngine({
    nodes: [task('a')],
    transitionImpl: async () => { await gate; return { ok: true, applied: true } },
  })
  const first = scheduler.tick()
  const second = await scheduler.tick()
  assert.equal(second.skipped, true)
  assert.equal(second.reason, 'tick-in-flight')
  release()
  const done = await first
  assert.equal(done.ok, true)
})

test('tick 遇到 CAS 失败不抛错，记录在 applied 结果里', async () => {
  const { scheduler } = fakeEngine({
    nodes: [task('a')],
    transitionImpl: async () => ({ ok: false, code: 'stale-transition' }),
  })
  const result = await scheduler.tick()
  assert.equal(result.ok, true)
  assert.equal(result.applied[0].ok, false)
  assert.equal(result.applied[0].code, 'stale-transition')
})

test('P6-02：readOnly 任务仍进入派发队列（不被 driver-leaf 跳过）', () => {
  const nodes = [
    { id: 'root', kind: 'project', parentId: null, status: 'ready', acceptance: [], scope: [] },
    { id: 't1', kind: 'task', cat: 'test', parentId: 'root', status: 'ready', acceptance: ['ok'], scope: [], readOnly: true, checks: [] },
  ]
  const plan = planTick({
    project: { id: 'p1', status: 'running', planVersion: 1, approvedPlanVersion: 1 },
    nodes,
    edges: [],
    driver: { sessionId: 's1', live: true, expiresAt: Date.now() + 60_000 },
    now: Date.now(),
  })
  assert.equal(plan.queued.some((item) => item.nodeId === 't1'), true, 'readOnly 任务应被调度')
})

test('P6-10：容器被聚合成 running 不占 worker 名额（叶子仍可派发）', () => {
  const nodes = [
    { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '根', status: 'running' },
    { id: 'ph', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段', status: 'running' },
    { id: 't1', projectId: 'p1', parentId: 'ph', kind: 'task', cat: 'api', name: '甲', status: 'ready', scope: ['src/a.js'], acceptance: ['a'] },
    { id: 't2', projectId: 'p1', parentId: 'ph', kind: 'task', cat: 'api', name: '乙', status: 'ready', scope: ['src/b.js'], acceptance: ['b'] },
  ]
  const plan = planTick({
    project: { id: 'p1', status: 'running', approvedPlanVersion: 1 },
    nodes,
    edges: [],
    driver: { sessionId: 'd1', live: true, expiresAt: Date.now() + 60_000 },
    now: Date.now(),
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.summary.active, 0, '容器不算活跃 worker')
  assert.equal(plan.summary.slots, 3)
  assert.equal(plan.summary.free, 3)
  assert.deepEqual(plan.queued.map((item) => item.nodeId).sort(), ['t1', 't2'])
  assert.equal(plan.skipped.some((item) => item.reason === 'capacity'), false)
})

test('P6-17：普通 gate/human 交给审批员（executor=approver）并进入派发队列；系统门禁仍跳过', () => {
  const nodes = [
    { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '根', status: 'ready' },
    { id: 'ph', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段', status: 'ready' },
    { id: 'gate1', projectId: 'p1', parentId: 'ph', kind: 'gate', name: '验收门禁', status: 'ready', acceptance: ['通过'] },
    { id: 'human1', projectId: 'p1', parentId: 'ph', kind: 'human', name: '人工确认', status: 'ready', acceptance: ['确认'] },
    { id: 'sys:plan-approval-v1', projectId: 'p1', parentId: 'root', kind: 'gate', name: '计划审批 v1', status: 'awaiting-human', system: true, acceptance: ['批'] },
  ]
  assert.equal(executorOf(nodes.find((node) => node.id === 'gate1')), 'approver')
  assert.equal(executorOf(nodes.find((node) => node.id === 'human1')), 'approver')
  assert.equal(executorOf(nodes.find((node) => node.id === 'sys:plan-approval-v1')), 'human')
  const plan = planTick({
    project: { id: 'p1', status: 'running', approvedPlanVersion: 1 },
    nodes,
    edges: [],
    driver: { sessionId: 'd1', live: true, expiresAt: Date.now() + 60_000 },
    now: Date.now(),
  })
  assert.equal(plan.ok, true)
  const queued = plan.queued.map((item) => item.nodeId).sort()
  assert.deepEqual(queued, ['gate1', 'human1'])
  assert.equal(plan.queued.find((item) => item.nodeId === 'gate1').executor, 'approver')
  // 系统计划门禁不在待办里（awaiting-human），不派发
  assert.equal(plan.queued.some((item) => item.nodeId === 'sys:plan-approval-v1'), false)
})
