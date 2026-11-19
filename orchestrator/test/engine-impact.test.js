import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CHANGE_CLASSES,
  classifyChange,
  computeImpact,
  decidePropagation,
} from '../src/host/engine/impact.js'

// ---------------------------------------------------------------------------
// P4-01 影响面计算（spec §9.1–§9.4）：纯计算，不写库。
// ---------------------------------------------------------------------------

const node = (id, patch = {}) => ({
  id, projectId: 'p1', parentId: null, kind: 'task', cat: 'api', name: id, status: 'done', ...patch,
})
const edge = (from, to, type = 'depends') => ({ id: `${from}>${to}:${type}`, projectId: 'p1', from, to, type })

const ROOT = node('root', { kind: 'project' })
const PH1 = node('ph1', { kind: 'phase', parentId: 'root', cat: null })
const PH2 = node('ph2', { kind: 'phase', parentId: 'root', cat: null })

function fixture() {
  const a = node('a', { parentId: 'ph1' })
  const b = node('b', { parentId: 'ph1' })
  const c = node('c', { parentId: 'ph1' })
  const sib = node('sib', { parentId: 'ph1' })
  const reviewer = node('reviewer', { parentId: 'ph1', kind: 'review' })
  const contract = node('contract', { parentId: 'ph2', cat: 'contract' })
  const consumer = node('consumer', { parentId: 'ph1', cat: 'integration' })
  const nodes = [ROOT, PH1, PH2, a, b, c, sib, reviewer, contract, consumer]
  const edges = [
    edge('b', 'a'), // b depends on a
    edge('c', 'b'), // c depends on b
    edge('reviewer', 'a', 'verifies'),
    edge('consumer', 'contract', 'consumes'),
  ]
  return { nodes, edges }
}

test('classifyChange：spec/contract/structure/scope/impl/evidence 与未知字段', () => {
  assert.deepEqual([...CHANGE_CLASSES], ['spec', 'contract', 'structure', 'scope', 'impl', 'evidence'])
  assert.equal(classifyChange({ fields: ['intent'] }), 'spec')
  assert.equal(classifyChange({ fields: ['acceptance'] }), 'spec')
  assert.equal(classifyChange({ fields: ['freezeState'] }), 'contract')
  assert.equal(classifyChange({ fields: ['frozenVersion'] }), 'contract')
  assert.equal(classifyChange({ fields: ['parentId'] }), 'structure')
  assert.equal(classifyChange({ fields: ['scope'] }), 'scope')
  assert.equal(classifyChange({ fields: ['gate'] }), 'structure')
  assert.equal(classifyChange({ fields: ['checks'] }), 'structure')
  assert.equal(classifyChange({ fields: ['artifact'] }), 'impl')
  assert.equal(classifyChange({ fields: ['evidence'] }), 'evidence')
  assert.equal(classifyChange({ fields: ['intent', 'scope'] }), 'scope') // 更敏感的类优先
  assert.equal(classifyChange({ fields: ['wat'] }), null)
  assert.equal(classifyChange({ changeClass: 'contract' }), 'contract')
  assert.equal(classifyChange({ changeClass: 'bogus' }), null)
})

test('computeImpact：下游（depends/consumes/verifies 反向）、上游（祖先+提供方）、兄弟（同父）', () => {
  const { nodes, edges } = fixture()
  const impact = computeImpact({ nodes, edges, changedNodeId: 'a', changeClass: 'spec' })

  const downstream = new Map(impact.downstream.map((item) => [item.nodeId, item]))
  assert.equal(downstream.get('b').distance, 1)
  assert.equal(downstream.get('b').via, 'depends')
  assert.equal(downstream.get('c').distance, 2)
  assert.equal(downstream.get('reviewer').distance, 1)
  assert.equal(downstream.get('reviewer').via, 'verifies')

  const upstream = new Map(impact.upstream.map((item) => [item.nodeId, item]))
  assert.equal(upstream.get('ph1').distance, 1)
  assert.equal(upstream.get('root').distance, 2)
  assert.equal(upstream.get('ph1').via, 'ancestor')

  const siblings = new Map(impact.siblings.map((item) => [item.nodeId, item]))
  assert.equal(siblings.get('sib').via, 'sibling')

  // 距离去重 + 排序
  const distances = impact.all.map((item) => item.distance)
  assert.deepEqual(distances, [...distances].sort((x, y) => x - y))
  assert.equal(new Set(impact.all.map((item) => item.nodeId)).size, impact.all.length)
  // 首跳计数 = 下游距离 1 的节点数（b + reviewer）
  assert.equal(impact.impactCount, 2)
  assert.equal(impact.samePhaseSubtree, true)
})

test('computeImpact：contract 消费者的跨 phase 影响面不满足自动传播', () => {
  const { nodes, edges } = fixture()
  const impact = computeImpact({ nodes, edges, changedNodeId: 'contract', changeClass: 'contract' })
  const downstream = new Map(impact.downstream.map((item) => [item.nodeId, item]))
  assert.equal(downstream.get('consumer').distance, 1)
  assert.equal(downstream.get('consumer').via, 'consumes')
  // consumer 在 ph1，contract 在 ph2 → 跨 phase 子树
  assert.equal(impact.samePhaseSubtree, false)
  const decision = decidePropagation({ impact, settings: {} })
  assert.equal(decision.mode, 'human')
  assert.ok(decision.reasons.includes('contract-change'))
})

test('computeImpact：父子链（容器变更影响全部子孙）', () => {
  const { nodes, edges } = fixture()
  const impact = computeImpact({ nodes, edges, changedNodeId: 'ph1', changeClass: 'structure' })
  const downstream = new Map(impact.downstream.map((item) => [item.nodeId, item]))
  for (const id of ['a', 'b', 'c', 'sib', 'reviewer', 'consumer']) {
    assert.equal(downstream.has(id), true, `${id} 应为 ph1 的下游`)
    assert.equal(downstream.get(id).distance, 1)
    assert.equal(downstream.get(id).via, 'child')
  }
  assert.equal(impact.impactCount, 6)
})

test('decidePropagation：auto / contract / 阈值 / running / 结构删减 / propagation 不再传播', () => {
  const { nodes, edges } = fixture()
  const impact = computeImpact({ nodes, edges, changedNodeId: 'a', changeClass: 'spec' })

  assert.equal(decidePropagation({ impact, settings: {} }).mode, 'auto')

  assert.equal(
    decidePropagation({ impact, settings: {}, origin: 'propagation' }).mode,
    'none',
  )
  assert.ok(decidePropagation({ impact, settings: {}, origin: 'propagation' }).reasons.includes('origin-propagation'))

  assert.ok(decidePropagation({ impact: { ...impact, samePhaseSubtree: false }, settings: {} }).reasons.includes('cross-phase'))
  assert.ok(decidePropagation({ impact, settings: {}, runningAffected: true }).reasons.includes('running-affected'))

  // impactCount 超 maxImpactAuto（默认 5）
  const big = { ...impact, impactCount: 6 }
  assert.equal(decidePropagation({ impact: big, settings: {} }).mode, 'human')
  assert.ok(decidePropagation({ impact: big, settings: {} }).reasons.includes('impact-threshold'))
  assert.equal(decidePropagation({ impact: big, settings: { maxImpactAuto: 10 } }).mode, 'auto')

  // 结构删减超 maxStructuralDeletes（默认 5）
  const structural = { ...impact, impactCount: 1, samePhaseSubtree: true }
  assert.equal(decidePropagation({
    impact: structural, settings: {}, changeClass: 'structure', structuralDeletes: 6,
  }).mode, 'human')
  assert.ok(decidePropagation({
    impact: structural, settings: {}, changeClass: 'structure', structuralDeletes: 6,
  }).reasons.includes('structural-deletes'))
  assert.equal(decidePropagation({
    impact: structural, settings: {}, changeClass: 'structure', structuralDeletes: 2,
  }).mode, 'auto')
})
