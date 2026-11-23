import test from 'node:test'
import assert from 'node:assert/strict'
import {
  acceptanceItemsOf, buildTraceability, computeProgress, invalidationOfChangeset,
  nodeProgress, staleClosure, totalWeightOf,
} from '../src/host/engine/traceability.js'

const nodes = () => ([
  { id: 'root', parentId: null, kind: 'project', name: '根', status: 'running' },
  { id: 'phase', parentId: 'root', kind: 'phase', name: '阶段一', status: 'running' },
  {
    id: 'task-a', parentId: 'phase', kind: 'task', name: 'A', status: 'done', version: 2,
    requirementIds: ['req-1'],
    acceptance: ['缺省验收 1', '缺省验收 2'],
    scope: ['src/a.js'],
  },
  {
    id: 'task-b', parentId: 'phase', kind: 'task', name: 'B', status: 'ready', version: 1,
    requirementIds: ['req-1'],
    acceptanceItems: [
      { id: 'acc:b:1', text: '高权重', weight: 2 },
      { id: 'acc:b:2', text: '普通', weight: 1 },
    ],
    scope: ['src/b.js'],
  },
])

const edges = () => ([
  { id: 'e1', from: 'task-b', to: 'task-a', type: 'depends' },
])

const evidence = (over = {}) => ({
  evidenceId: 'ev-1', projectId: 'p1', nodeId: 'task-a', kind: 'test',
  contentHash: 'h', recordHash: 'r', status: 'valid', nodeVersion: 2,
  acceptanceIds: [], ...over,
})

test('acceptanceItemsOf：缺省从 acceptance 派生稳定 id；显式项保留权重', () => {
  const [a] = nodes().filter((node) => node.id === 'task-a')
  const items = acceptanceItemsOf(a)
  assert.deepEqual(items.map((item) => item.id), ['acc:task-a:0', 'acc:task-a:1'])
  assert.equal(items.every((item) => item.weight === 1), true)
  const b = nodes().find((node) => node.id === 'task-b')
  assert.equal(totalWeightOf(b), 3)
  assert.equal(acceptanceItemsOf(b)[0].weight, 2)
})

test('nodeProgress：空 acceptanceIds 覆盖全部验收项；版本过旧/失效不计', () => {
  const [a] = nodes().filter((node) => node.id === 'task-a')
  const covered = nodeProgress(a, [evidence()])
  assert.equal(covered.ratio, 1)
  assert.equal(covered.validWeight, 2)

  // 证据产生于 nodeVersion=1，节点已到 v2 → 失效
  const old = nodeProgress(a, [evidence({ nodeVersion: 1 })])
  assert.equal(old.ratio, 0)

  // 只覆盖一个验收项 → 0.5
  const partial = nodeProgress(a, [evidence({ acceptanceIds: ['acc:task-a:0'] })])
  assert.equal(partial.ratio, 0.5)

  // stale 证据不计
  assert.equal(nodeProgress(a, [evidence({ status: 'stale' })]).ratio, 0)
})

test('computeProgress：按验收项权重加权，容器按子树聚合', () => {
  const progress = computeProgress({
    nodes: nodes(),
    evidence: [
      evidence({ evidenceId: 'ev-a', nodeId: 'task-a', acceptanceIds: ['acc:task-a:0'] }),
      evidence({ evidenceId: 'ev-b', nodeId: 'task-b', acceptanceIds: ['acc:b:1'] }),
    ],
  })
  // task-a 1/2，task-b 2/3 → 3/5
  assert.equal(progress.totalWeight, 5)
  assert.equal(progress.validWeight, 3)
  assert.equal(progress.ratio, 3 / 5)
  const phase = progress.containers.find((item) => item.nodeId === 'phase')
  assert.equal(phase.ratio, 3 / 5)
  // 系统节点/根不参与叶子分母
  assert.equal(progress.leaves.length, 2)
})

test('buildTraceability：需求↔节点双向、缺口可列', () => {
  const requirements = [
    { requirementId: 'req-1', statement: '速记', status: 'active', priority: 'must' },
    { requirementId: 'req-2', statement: '无节点需求', status: 'active', priority: 'should' },
  ]
  const matrix = buildTraceability({
    requirements,
    nodes: [...nodes(), { id: 'task-c', parentId: 'phase', kind: 'task', name: 'C', status: 'ready' }],
    evidence: [evidence({ evidenceId: 'ev-a', nodeId: 'task-a' })],
  })
  const req1 = matrix.requirements.find((item) => item.requirementId === 'req-1')
  assert.deepEqual(req1.nodes.sort(), ['task-a', 'task-b'])
  assert.equal(req1.ratio, 2 / 5) // task-a 全过，task-b 无证据
  assert.deepEqual(matrix.gaps.requirementsWithoutNodes, ['req-2'])
  assert.deepEqual(matrix.gaps.nodesWithoutRequirements, ['task-c'])
  const unverified = matrix.gaps.unverifiedAcceptance.map((item) => item.nodeId)
  assert.ok(unverified.includes('task-b'))
})

test('staleClosure：子节点 + 反向依赖，含距离与 via', () => {
  const list = staleClosure({ nodes: nodes(), edges: edges(), seeds: ['task-a'] })
  // task-b depends on task-a → task-b 是下游
  assert.deepEqual(list.map((item) => item.nodeId), ['task-b'])
  assert.equal(list[0].via, 'depends')
  // 容器种子会传播到全部子孙
  const fromRoot = staleClosure({ nodes: nodes(), edges: [], seeds: ['phase'] })
  assert.deepEqual(fromRoot.map((item) => item.nodeId).sort(), ['task-a', 'task-b'])
})

test('invalidationOfChangeset：直接变更 rework、下游 verify-only、容器单列', () => {
  const ops = [
    { op: 'update-node', nodeId: 'task-a', fields: ['acceptance'], before: {}, after: {} },
  ]
  const result = invalidationOfChangeset({ nodes: nodes(), edges: edges(), ops, requirementDelta: null })
  const modes = Object.fromEntries(result.stale.map((item) => [item.nodeId, item.mode]))
  assert.equal(modes['task-a'], 'rework')
  assert.equal(modes['task-b'], 'verify-only')
  assert.deepEqual(result.containers, ['phase', 'root'])
  // 需求删除 → 关联节点 rework
  const removed = invalidationOfChangeset({
    nodes: nodes(), edges: [], ops: [],
    requirementDelta: { removed: [{ requirementId: 'req-1' }] },
  })
  assert.equal(removed.stale.find((item) => item.nodeId === 'task-a').reason, 'requirement-changed')
})
