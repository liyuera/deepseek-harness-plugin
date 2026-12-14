/**
 * 画布数据适配测试（P1 Task 6b）。
 *
 * `adaptCanvasNodes` 把 host `state` 的 nodes/edges 映射成原型 v0.4 画布消费的节点形状；
 * `client.js` 是构建产物，构建时内联（漂移由 `client-drift.test.js` 守）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  adaptCanvasNodes,
  adaptCanvasGraph,
  canvasBadgesFor,
  canvasExecutorLabel,
  canvasProjectSummary,
  canvasStatusOf,
  canvasStatusText,
  approvingGateIdOf,
} from '../src/shared/canvas-data.js'

/** host `NODE_SCHEMA.parse().value` 形状的最小节点。 */
function hostNode (overrides) {
  return {
    id: 'n1',
    projectId: 'p1',
    parentId: null,
    kind: 'api',
    name: '节点',
    status: 'draft',
    intent: '',
    executor: '',
    acceptance: [],
    scope: [],
    system: false,
    collapsed: false,
    order: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

test('adaptCanvasNodes maps host fields to the prototype node shape', () => {
  const nodes = [
    hostNode({
      id: 'root',
      parentId: null,
      kind: 'project',
      name: '会员中心',
      status: 'running',
      intent: 'root intent',
      executor: 'orchestrator',
      order: 0,
    }),
    hostNode({
      id: 'api-1',
      parentId: 'root',
      kind: 'api',
      name: '会员资料接口',
      status: 'ready',
      intent: '按契约实现',
      executor: 'worker',
      acceptance: ['字段一致', '错误码覆盖'],
      scope: ['src/server/profile.ts'],
      order: 1,
    }),
  ]
  const [root, api] = adaptCanvasNodes({ nodes, edges: [] })
  assert.equal(root.title, '会员中心')
  assert.equal(root.parent, null)
  assert.equal(root.kind, 'project')
  assert.equal(root.status, 'running')
  assert.equal(root.statusText, '运行中')
  assert.equal(root.exec, 'orchestrator')
  assert.equal(root.level, 1)
  assert.equal(api.title, '会员资料接口')
  assert.equal(api.parent, 'root')
  assert.equal(api.intent, '按契约实现')
  assert.equal(api.status, 'ready')
  assert.equal(api.statusText, '就绪')
  assert.equal(api.level, 2)
  assert.equal(api.acc, 2)
  assert.equal(api.files, 1)
  // 空 executor 不伪造成 worker。
  assert.equal(canvasExecutorLabel(''), '未指定')
  assert.equal(canvasExecutorLabel('  verifier  '), 'verifier')
})

test('depends edges become upstream deps (dashed edges); other edge types and unknown ids are dropped', () => {
  const nodes = [
    hostNode({ id: 'a', order: 0 }),
    hostNode({ id: 'b', order: 1 }),
    hostNode({ id: 'c', order: 2 }),
  ]
  const edges = [
    { id: 'e1', projectId: 'p1', from: 'a', to: 'b', type: 'depends' },
    { id: 'e2', projectId: 'p1', from: 'c', to: 'b', type: 'depends' },
    { id: 'e3', projectId: 'p1', from: 'a', to: 'c', type: 'informs' },
    { id: 'e4', projectId: 'p1', from: 'ghost', to: 'c', type: 'depends' },
  ]
  const adapted = adaptCanvasNodes({ nodes, edges })
  const byId = new Map(adapted.map((node) => [node.id, node]))
  assert.deepEqual(byId.get('a').deps, [])
  assert.deepEqual(byId.get('b').deps, ['a', 'c'])
  assert.deepEqual(byId.get('c').deps, [])
})

test('nodes are ordered by (order, id) and orphan parents are demoted to roots', () => {
  const nodes = [
    hostNode({ id: 'z-late', order: 5 }),
    hostNode({ id: 'a-first', order: 0 }),
    hostNode({ id: 'm-orphan', parentId: 'missing-parent', order: 1 }),
    hostNode({ id: 'a-orphan', parentId: 'a-first', order: 2 }),
  ]
  const adapted = adaptCanvasNodes({ nodes, edges: [] })
  assert.deepEqual(adapted.map((node) => node.id), ['a-first', 'm-orphan', 'a-orphan', 'z-late'])
  assert.equal(adapted[1].parent, null)
  assert.equal(adapted[2].parent, 'a-first')
  assert.equal(adapted[2].level, 2)
})

test('status mapping keeps the prototype visual tier and the real status text', () => {
  const cases = [
    ['draft', 'draft', '草稿', false],
    ['ready', 'ready', '就绪', false],
    ['queued', 'ready', '排队中', false], // P3-02：排队复用 ready 视觉档
    ['running', 'running', '运行中', false],
    ['verifying', 'running', '验收中', false], // P3-02：验收复用 running 视觉档
    ['awaiting-human', 'stale', '待人工', false],
    ['blocked', 'blocked', '受阻', false],
    ['done', 'done', '完成', false],
    ['failed', 'blocked', '失败', false],
    ['cancelled', 'draft', '已取消', true],
    ['stale', 'stale', '过期', false],
  ]
  for (const [hostStatus, visual, text, disabled] of cases) {
    assert.equal(canvasStatusOf(hostStatus), visual, hostStatus)
    assert.equal(canvasStatusText(hostStatus), text, hostStatus)
    const [node] = adaptCanvasNodes({ nodes: [hostNode({ status: hostStatus })], edges: [] })
    assert.equal(node.status, visual)
    assert.equal(node.statusText, text)
    assert.equal(node.disabled, disabled)
  }
  assert.equal(canvasStatusOf('unknown-status'), 'draft')
  assert.equal(canvasStatusText(undefined), '未知')
})

test('v0.5: host status / attempt / stalled / lastFail are preserved for canvas reminder', () => {
  const [node] = adaptCanvasNodes({
    nodes: [hostNode({ status: 'awaiting-human', attempts: '2/4', stalled: true, lastFail: '验收 2 项未过' })],
    edges: [],
  })
  assert.equal(node.hostStatus, 'awaiting-human')
  assert.equal(node.attempts, '2/4')
  assert.equal(node.stalled, true)
  assert.equal(node.lastFail, '验收 2 项未过')
  // 视觉档位仍按 6 档，供卡片配色；强提醒用 hostStatus。
  assert.equal(node.status, 'stale')
  assert.equal(node.statusText, '待人工')
})

test('badges are derived from real fields only', () => {
  const layoutById = new Map([
    ['gate-1', hostNode({ id: 'gate-1', kind: 'gate', status: 'draft' })],
    ['human-1', hostNode({ id: 'human-1', kind: 'human', status: 'ready' })],
    ['contract-1', hostNode({ id: 'contract-1', kind: 'contract', status: 'done' })],
    ['dep-todo', hostNode({ id: 'dep-todo', status: 'running' })],
    ['dep-done', hostNode({ id: 'dep-done', status: 'done' })],
  ])
  assert.deepEqual(canvasBadgesFor(layoutById.get('gate-1'), 'draft', [], layoutById), ['gate'])
  assert.deepEqual(canvasBadgesFor(layoutById.get('human-1'), 'ready', [], layoutById), ['human'])
  assert.deepEqual(canvasBadgesFor(layoutById.get('contract-1'), 'done', [], layoutById), ['frozen'])
  assert.deepEqual(
    canvasBadgesFor(hostNode({ id: 'x', kind: 'api', status: 'draft' }), 'draft', ['dep-todo'], layoutById),
    ['wait'],
  )
  assert.deepEqual(
    canvasBadgesFor(hostNode({ id: 'x', kind: 'api', status: 'draft' }), 'draft', ['dep-done'], layoutById),
    [],
  )
  // awaiting-human → 视觉 stale，但仍要挂「门禁」徽章。
  const awaiting = adaptCanvasNodes({ nodes: [hostNode({ status: 'awaiting-human' })], edges: [] })[0]
  assert.deepEqual(awaiting.badges, ['gate'])
})

test('canvasProjectSummary counts leaves only and pending gates', () => {
  const nodes = [
    hostNode({ id: 'root', kind: 'project', status: 'running', order: 0 }),
    hostNode({ id: 'leaf-done', parentId: 'root', status: 'done', order: 1 }),
    hostNode({ id: 'leaf-run', parentId: 'root', status: 'running', order: 2 }),
    hostNode({ id: 'leaf-draft', parentId: 'root', status: 'draft', order: 3 }),
    hostNode({ id: 'gate-1', kind: 'gate', parentId: 'root', status: 'draft', order: 4 }),
    hostNode({ id: 'human-1', kind: 'human', parentId: 'root', status: 'awaiting-human', order: 5 }),
    hostNode({ id: 'gate-done', kind: 'gate', parentId: 'root', status: 'done', order: 6 }),
  ]
  const adapted = adaptCanvasNodes({ nodes, edges: [] })
  const summary = canvasProjectSummary(adapted)
  assert.equal(summary.total, 7)
  assert.equal(summary.leaves, 6)
  assert.equal(summary.done, 2)
  assert.equal(summary.running, 1)
  // gate-1（draft + gate）与 human-1（awaiting-human + gate）计入待审批；gate-done 已完成不计。
  assert.equal(summary.gates, 2)
})

test('adaptCanvasGraph normalizes the project and tolerates empty input', () => {
  const graph = adaptCanvasGraph({
    project: { id: 'p1', name: '会员中心 2.0', cwd: '/tmp/x' },
    nodes: [hostNode({ id: 'root', kind: 'project', name: '会员中心' })],
    edges: [],
  })
  assert.deepEqual(graph.project, { id: 'p1', name: '会员中心 2.0', status: null, statusReason: null })
  assert.equal(graph.nodes.length, 1)
  assert.deepEqual(graph.summary, { total: 1, leaves: 1, done: 0, running: 0, blocked: 0, gates: 0 })

  assert.deepEqual(adaptCanvasGraph({}), { project: null, nodes: [], summary: { total: 0, leaves: 0, done: 0, running: 0, blocked: 0, gates: 0 }, execution: null })
  assert.deepEqual(adaptCanvasGraph({ project: null, nodes: null, edges: null }).project, null)
  assert.deepEqual(adaptCanvasNodes({}), [])
  // 非对象 / 缺 id 的节点被丢弃，避免画布渲染出无 id 卡片。
  assert.deepEqual(adaptCanvasNodes({ nodes: [null, 42, { name: 'no id' }, hostNode({ id: '' })] }), [])
})

test('canvasProjectSummary：验收评审受阻的任务算「受阻」，不再冒充「运行中」', () => {
  // 真机 2026-12-06「测试5：登陆页面」：任务都 done 了，验收评审子节点因越界判 blocked，
  // 项目卡却还显示「4/6 完成 · 2 运行中」——用户看到的「全受阻」和卡片数据对不上。
  const nodes = [
    hostNode({ id: 'root', kind: 'project', status: 'blocked', order: 0 }),
    // 验收评审 blocked：任务不算完成，也不算运行中，而是受阻。
    hostNode({
      id: 't-stuck', parentId: 'root', kind: 'task', status: 'done',
      acceptanceStatus: 'pending', acceptanceRound: 1, order: 1,
    }),
    hostNode({
      id: 'acc:t-stuck:1', parentId: 't-stuck', kind: 'review', status: 'blocked',
      acceptanceOf: 't-stuck', acceptanceRound: 1, order: 0,
    }),
    // 验收评审还在跑：任务算运行中（有活）。
    hostNode({
      id: 't-live', parentId: 'root', kind: 'task', status: 'done',
      acceptanceStatus: 'pending', acceptanceRound: 1, order: 2,
    }),
    hostNode({
      id: 'acc:t-live:1', parentId: 't-live', kind: 'review', status: 'running',
      acceptanceOf: 't-live', acceptanceRound: 1, order: 0,
    }),
    // 验收已通过：算完成。
    hostNode({
      id: 't-ok', parentId: 'root', kind: 'task', status: 'done',
      acceptanceStatus: 'passed', order: 3,
    }),
    // 旧轮次受阻但最新一轮已通过：不能把任务重新算成受阻。
    hostNode({
      id: 'acc:t-ok:1', parentId: 't-ok', kind: 'review', status: 'blocked',
      acceptanceOf: 't-ok', acceptanceRound: 1, order: 0,
    }),
  ]
  const summary = canvasProjectSummary(adaptCanvasNodes({ nodes, edges: [] }))
  assert.equal(summary.leaves, 3, '验收子节点不是交付叶子')
  assert.equal(summary.done, 1, '只有验收通过的 t-ok 算完成')
  assert.equal(summary.blocked, 1, '验收评审受阻的 t-stuck 算受阻')
  assert.equal(summary.running, 1, '验收评审在跑的 t-live 算运行中')
})

test('canvasProjectSummary：已取消节点不算未完成叶子、也不算待审批', () => {
  const nodes = [
    hostNode({ id: 'root', kind: 'project', status: 'done', order: 0 }),
    hostNode({ id: 'leaf-done', parentId: 'root', status: 'done', order: 1 }),
    hostNode({ id: 'gate-old', kind: 'gate', parentId: 'root', status: 'cancelled', order: 2 }),
    hostNode({ id: 'gate-new', kind: 'gate', parentId: 'root', status: 'done', order: 3 }),
  ]
  const summary = canvasProjectSummary(adaptCanvasNodes({ nodes, edges: [] }))
  assert.equal(summary.leaves, 2, '叶子只有 leaf-done 与 gate-new（取消的 gate-old 不计）')
  assert.equal(summary.done, 2)
  assert.equal(summary.gates, 0)
})

test('approvingGateIdOf：只有「审批中 + 整数版本」才换算成计划门禁 id', () => {
  assert.equal(approvingGateIdOf({ inFlight: true, planVersion: 3 }), 'sys:plan-approval-v3')
  assert.equal(approvingGateIdOf({ inFlight: true, planVersion: 3, stage: 'final-review' }), 'sys:plan-final-review')
  assert.equal(approvingGateIdOf({ inFlight: true, planVersion: 0 }), 'sys:plan-approval-v0')
  assert.equal(approvingGateIdOf({ inFlight: false, planVersion: 3 }), null)
  assert.equal(approvingGateIdOf({ inFlight: true, planVersion: null }), null)
  assert.equal(approvingGateIdOf({ inFlight: true }), null)
  assert.equal(approvingGateIdOf(null), null)
  assert.equal(approvingGateIdOf(undefined), null)
})

test('adaptCanvasNodes：审批中的门禁对外是「自动审批中」，别的 awaiting-human 仍是待人工', () => {
  const nodes = [
    hostNode({ id: 'root', kind: 'project', status: 'draft' }),
    hostNode({ id: 'sys:plan-approval-v2', parentId: 'root', kind: 'gate', status: 'awaiting-human', system: true, executor: 'agent' }),
    hostNode({ id: 'human-gate', parentId: 'root', kind: 'gate', status: 'awaiting-human', system: false, order: 1 }),
  ]
  const adapted = adaptCanvasNodes({
    nodes,
    edges: [],
    approval: { inFlight: true, planVersion: 2, sessionId: 'child-9', startedAt: 1 },
  })
  const reviewing = adapted.find((node) => node.id === 'sys:plan-approval-v2')
  assert.equal(reviewing.approving, true)
  assert.equal(reviewing.hostStatus, 'approving')
  assert.equal(reviewing.statusText, '自动审批中')
  // 视觉档位仍是 stale（审批中和待人工都不算执行中），靠 approving 标记区分。
  assert.equal(reviewing.status, 'stale')
  const waiting = adapted.find((node) => node.id === 'human-gate')
  assert.equal(waiting.approving, undefined)
  assert.equal(waiting.hostStatus, 'awaiting-human')
  assert.equal(waiting.statusText, '待人工')

  // 没有在审（或版本不匹配）时回到普通 awaiting-human。
  const idle = adaptCanvasNodes({ nodes, edges: [], approval: { inFlight: false } })
  assert.equal(idle.find((node) => node.id === 'sys:plan-approval-v2').hostStatus, 'awaiting-human')
  const otherVersion = adaptCanvasNodes({ nodes, edges: [], approval: { inFlight: true, planVersion: 7 } })
  assert.equal(otherVersion.find((node) => node.id === 'sys:plan-approval-v2').hostStatus, 'awaiting-human')
})
