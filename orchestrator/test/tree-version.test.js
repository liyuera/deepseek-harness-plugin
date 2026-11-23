import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canonicalJson, canonicalTree, checksHashOf, classifyFields, diffTrees,
  specProjectionOf, treeHashOf,
} from '../src/host/engine/tree-version.js'

const node = (over = {}) => ({
  id: 'task-a',
  projectId: 'p1',
  parentId: 'phase-1',
  kind: 'task',
  cat: 'api',
  name: '实现列表接口',
  intent: 'GET /notes 返回分页列表',
  acceptance: ['返回 200', '分页字段完整'],
  scope: ['src/api/notes.js'],
  readOnly: false,
  checks: [{ id: 'c1', name: '单测', command: 'node --test', kind: 'cmd', expectedExit: 0 }],
  targetNodeId: null,
  requirementIds: ['req-1'],
  order: 1,
  status: 'done',
  chatSessionId: 'sess-1',
  version: 3,
  estimate: { tokens: 1000 },
  updatedAt: 1,
  ...over,
})

const tree = (nodes, edges = []) => ({ nodes, edges })

test('canonicalJson 稳定：键序/数组序无关，undefined 省略', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, 1] }), canonicalJson({ a: [1, 2], b: 1 }))
  assert.equal(canonicalJson({ a: undefined, b: 2 }), '{"b":2}')
  assert.equal(canonicalJson([{ y: 2, x: 1 }]), canonicalJson([{ x: 1, y: 2 }]))
})

test('specProjection 只含规格字段，不含 status/会话/时间戳/估算', () => {
  const projected = specProjectionOf(node())
  for (const field of ['status', 'chatSessionId', 'version', 'estimate', 'updatedAt', 'blockedReason']) {
    assert.equal(Object.hasOwn(projected, field), false, `${field} 不应进入投影`)
  }
  assert.equal(projected.id, 'task-a')
  assert.deepEqual(projected.requirementIds, ['req-1'])
  assert.equal(projected.checks[0].command, 'node --test')
})

test('treeHash 与节点顺序/运行时字段无关，与规格字段有关', () => {
  const root = { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '根', scope: [] }
  const phase = { id: 'phase-1', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段', scope: [] }
  const base = treeHashOf(tree([root, phase, node()]))
  assert.equal(treeHashOf(tree([node(), root, phase])), base)
  assert.equal(treeHashOf(tree([{ ...root, status: 'done' }, phase, node({ status: 'running', chatSessionId: 'x' })])), base)
  assert.notEqual(treeHashOf(tree([root, phase, node({ scope: ['src/api/other.js'] })])), base)
  assert.notEqual(treeHashOf(tree([root, phase, node({ acceptance: ['返回 200'] })])), base)
  assert.notEqual(treeHashOf(tree([root, phase, node({ checks: [] })])), base)
})

test('缺省可选数组与空数组哈希一致（写入归一化不应改变树哈希）', () => {
  const without = { id: 't', projectId: 'p', parentId: null, kind: 'task', name: 'T', acceptance: ['x'], scope: ['src/a.js'] }
  const withArrays = { ...without, acceptanceItems: [], requirementIds: [] }
  assert.equal(treeHashOf(tree([without])), treeHashOf(tree([withArrays])))
  assert.equal(treeHashOf(tree([{ ...without, checks: [] }])), treeHashOf(tree([without])))
})

test('checksHash 只覆盖 checks；改命令会变，改验收文案不变', () => {
  const root = { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '根' }
  const base = checksHashOf([root, node()])
  assert.equal(checksHashOf([root, node({ acceptance: ['换文案'], status: 'running' })]), base)
  assert.notEqual(checksHashOf([root, node({ checks: [{ id: 'c1', command: 'npm test', kind: 'cmd' }] })]), base)
})

test('diffTrees 产出增删改/边操作与计数', () => {
  const root = { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '根' }
  const phase = { id: 'phase-1', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段' }
  const before = tree([
    root, phase, node(),
    { id: 'task-b', projectId: 'p1', parentId: 'phase-1', kind: 'task', name: '旧任务', scope: ['src/b.js'] },
  ], [{ id: 'e1', projectId: 'p1', from: 'task-a', to: 'phase-1', type: 'depends' }])
  const after = tree([
    root, phase,
    node({ name: '实现列表接口 v2', scope: ['src/api/notes.js', 'src/api/pagination.js'] }),
    { id: 'task-c', projectId: 'p1', parentId: 'phase-1', kind: 'task', name: '新任务', scope: ['src/c.js'] },
  ], [
    { id: 'e1', projectId: 'p1', from: 'task-a', to: 'phase-1', type: 'depends' },
    { id: 'e2', projectId: 'p1', from: 'task-c', to: 'task-a', type: 'depends' },
  ])
  const diff = diffTrees(before, after)
  assert.equal(diff.counts.added, 1)
  assert.equal(diff.counts.removed, 1)
  assert.equal(diff.counts.updated, 1)
  assert.equal(diff.counts.edgesAdded, 1)
  const update = diff.ops.find((op) => op.op === 'update-node')
  assert.deepEqual(update.fields.sort(), ['name', 'scope'])
  assert.deepEqual(update.after.scope, ['src/api/notes.js', 'src/api/pagination.js'])
  assert.equal(diff.changedNodeIds.includes('task-b'), false)
  // scope 比 spec 更敏感
  assert.equal(classifyFields(['scope', 'name']), 'scope')
  assert.equal(classifyFields(['name']), 'spec')
  assert.equal(classifyFields([], true), 'structure')
})

test('canonicalTree 排序并投影', () => {
  const canonical = canonicalTree(tree([node(), { id: 'a', kind: 'task', name: 'a' }], [{ id: 'e2', from: 'b', to: 'c', type: 'depends' }, { id: 'e1', from: 'a', to: 'b', type: 'depends' }]))
  assert.deepEqual(canonical.nodes.map((item) => item.id), ['a', 'task-a'])
  assert.deepEqual(canonical.edges.map((item) => item.id), ['e1', 'e2'])
})
