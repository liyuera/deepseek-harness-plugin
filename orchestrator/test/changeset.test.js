import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyChangesetOps, buildChangeset, changesetView, markChangesetApplied,
  markChangesetClosed, subjectOfChangeset,
} from '../src/host/engine/changeset.js'
import { treeHashOf } from '../src/host/engine/tree-version.js'
import { subjectHashOf } from '../src/host/engine/decision.js'

const root = { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '根', status: 'running' }
const phase = { id: 'phase', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段', status: 'running' }
const task = (over = {}) => ({
  id: 'task-a', projectId: 'p1', parentId: 'phase', kind: 'task', name: '实现接口',
  intent: 'GET /notes', status: 'done', version: 1, requirementIds: [],
  acceptance: ['返回 200'], scope: ['src/api/notes.js'],
  ...over,
})
const edge = (over = {}) => ({ id: 'e1', projectId: 'p1', from: 'task-a', to: 'phase', type: 'depends', ...over })
const base = () => ({ nodes: [root, phase, task()], edges: [] })

test('initial-plan：空基线 → 全量新增、版本 1、内容哈希稳定', () => {
  const changeset = buildChangeset({
    projectId: 'p1', baseVersion: 0,
    baseTree: { nodes: [], edges: [] },
    nextTree: base(),
    kind: 'initial-plan',
    requirementDelta: { added: [{ requirementId: 'req-1', statement: '速记' }] },
    author: { kind: 'agent', id: 'sess-planner' },
    now: 1000,
  })
  assert.equal(changeset.toVersion, 1)
  assert.equal(changeset.status, 'draft')
  assert.equal(changeset.counts.added, 3)
  assert.deepEqual(changeset.impact.direct.sort(), ['phase', 'root', 'task-a'])
  assert.equal(changeset.toHash, treeHashOf(base()))
  assert.match(changeset.changesetId, /^cs-1-[0-9a-f]{10}$/)
  // 同输入同哈希/同 id
  const again = buildChangeset({
    projectId: 'p1', baseVersion: 0, baseTree: { nodes: [], edges: [] }, nextTree: base(),
    kind: 'initial-plan', requirementDelta: { added: [{ requirementId: 'req-1', statement: '速记' }] },
    now: 1000,
  })
  assert.equal(again.contentHash, changeset.contentHash)
  assert.equal(again.changesetId, changeset.changesetId)
  // 审批 subject 与 decision 的 subjectHash 口径一致
  assert.equal(subjectHashOf(subjectOfChangeset(changeset)), subjectHashOf(subjectOfChangeset(again)))
})

test('plan-revision：验收变更 → 直接 rework + 下游 verify-only', () => {
  const next = base()
  next.nodes[2] = task({ acceptance: ['返回 200', '分页字段完整'], version: 2 })
  next.edges = [edge()]
  next.nodes.push({
    id: 'task-b', projectId: 'p1', parentId: 'phase', kind: 'task', name: 'B',
    acceptance: ['B 完成'], scope: ['src/b.js'], status: 'ready',
  })
  const changeset = buildChangeset({
    projectId: 'p1', baseVersion: 1, baseTree: base(), nextTree: next, kind: 'plan-revision', now: 2000,
  })
  assert.equal(changeset.toVersion, 2)
  const update = changeset.ops.find((op) => op.op === 'update-node')
  assert.equal(update.nodeId, 'task-a')
  assert.deepEqual(update.fields.sort(), ['acceptance'])
  assert.equal(changeset.changeClass, 'spec')
  const modes = Object.fromEntries(changeset.invalidation.stale.map((item) => [item.nodeId, item.mode]))
  assert.equal(modes['task-a'], 'rework')
  assert.deepEqual(changeset.impact.containers, ['phase', 'root'])
})

test('写范围冲突：并行叶子 scope 相交被识别', () => {
  const before = {
    nodes: [root, phase, task({ scope: ['src/api/notes.js'] }), task({ id: 'task-b', scope: ['src/api/pagination.js'] })],
    edges: [],
  }
  const after = {
    nodes: [root, phase, task({ scope: ['src/api'], acceptance: ['返回 200', '分页'] }), task({ id: 'task-b', scope: ['src/api/pagination.js'] })],
    edges: [],
  }
  const changeset = buildChangeset({ projectId: 'p1', baseVersion: 1, baseTree: before, nextTree: after })
  assert.deepEqual(changeset.impact.scopeConflict.map((item) => item.nodeId), ['task-b'])
  assert.deepEqual(changeset.impact.scopeConflict[0].paths, ['src/api'])
})

test('applyChangesetOps：ops 应用后哈希一致；基线漂移返回 changeset-stale', () => {
  const next = base()
  next.nodes[2] = task({ acceptance: ['返回 200', '分页'], version: 2 })
  const changeset = buildChangeset({ projectId: 'p1', baseVersion: 1, baseTree: base(), nextTree: next })
  const applied = applyChangesetOps({ nodes: base().nodes, edges: base().edges, changeset })
  assert.equal(applied.ok, true)
  assert.equal(treeHashOf({ nodes: applied.nodes, edges: applied.edges }), changeset.toHash)
  assert.equal(applied.stale.length, 1)

  const drifted = base()
  drifted.nodes[2] = task({ acceptance: ['被别人改了'] })
  const stale = applyChangesetOps({ nodes: drifted.nodes, edges: drifted.edges, changeset })
  assert.equal(stale.ok, false)
  assert.equal(stale.code, 'changeset-stale')
})

test('状态流转：applied 记录 effect，closed 记录拒绝原因', () => {
  const changeset = buildChangeset({ projectId: 'p1', baseVersion: 0, baseTree: { nodes: [], edges: [] }, nextTree: base(), kind: 'initial-plan' })
  const applied = markChangesetApplied(changeset, { treeVersion: 1, decisionId: 'dec-1', now: 3000 })
  assert.equal(applied.status, 'applied')
  assert.equal(applied.decisionId, 'dec-1')
  assert.equal(applied.effect.treeVersion, 1)
  const rejected = markChangesetClosed(changeset, { status: 'rejected', reason: '需求不清' })
  assert.equal(rejected.status, 'rejected')
  assert.equal(rejected.rejectedReason, '需求不清')
  assert.throws(() => markChangesetClosed(changeset, { status: 'draft' }), /未知关闭状态/)
})

test('changesetView：稳定视图含影响/失效，不泄露 nodes 快照', () => {
  const changeset = buildChangeset({ projectId: 'p1', baseVersion: 0, baseTree: { nodes: [], edges: [] }, nextTree: base(), kind: 'initial-plan' })
  const view = changesetView(changeset)
  assert.equal(view.changesetId, changeset.changesetId)
  assert.equal(view.impact.counts.direct, 3)
  assert.equal(Object.hasOwn(view, 'ops'), true)
  assert.equal(Array.isArray(view.ops), true)
  assert.deepEqual(view.invalidation.containers, [])
})
