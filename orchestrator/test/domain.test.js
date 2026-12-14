import test from 'node:test'
import assert from 'node:assert/strict'
import {
  NODE_SCHEMA, PROJECT_SCHEMA, validateGraph, CONTAINER_KINDS, NODE_KINDS,
} from '../src/host/domain.js'

test('project schema rejects empty name and relative cwd', () => {
  assert.equal(PROJECT_SCHEMA.parse({ id: 'p1', name: 'x', cwd: '/tmp/x' }).ok, true)
  assert.equal(PROJECT_SCHEMA.parse({ id: 'p1', name: '', cwd: '/tmp/x' }).ok, false)
  assert.equal(PROJECT_SCHEMA.parse({ id: 'p1', name: 'x', cwd: 'rel' }).ok, false)
})

test('node schema normalizes status/kind and rejects unknown kind', () => {
  const ok = NODE_SCHEMA.parse({ id: 'n1', projectId: 'p1', kind: 'feature', name: '登录', status: 'draft' })
  assert.equal(ok.ok, true)
  assert.equal(ok.value.status, 'draft')
  assert.equal(NODE_SCHEMA.parse({ id: 'n1', projectId: 'p1', kind: 'nope', name: 'x' }).ok, false)
  assert.equal(NODE_KINDS.length, 26) // 25 旧 kind + v0.5 task
  assert.ok(CONTAINER_KINDS.has('project'))
})

test('validateGraph accepts a well-formed tree', () => {
  const nodes = [
    { id: 'p', projectId: 'p1', kind: 'project', name: '项目', parentId: null },
    { id: 'ph', projectId: 'p1', kind: 'phase', name: '阶段', parentId: 'p' },
    { id: 'l', projectId: 'p1', kind: 'feature', name: '叶子', parentId: 'ph' },
  ]
  assert.deepEqual(validateGraph({ nodes, edges: [] }), { ok: true })
})

test('validateGraph rejects duplicate id, missing parent, container-without-parent', () => {
  const base = [{ id: 'p', projectId: 'p1', kind: 'project', name: '项目', parentId: null }]
  const dup = [...base, { id: 'p', projectId: 'p1', kind: 'phase', name: 'x', parentId: 'p' }]
  assert.equal(validateGraph({ nodes: dup, edges: [] }).code, 'duplicate-id')
  const orphan = [...base, { id: 'a', projectId: 'p1', kind: 'phase', name: 'x', parentId: 'zz' }]
  assert.equal(validateGraph({ nodes: orphan, edges: [] }).code, 'missing-parent')
  const noRoot = [{ id: 'a', projectId: 'p1', kind: 'phase', name: 'x', parentId: null }]
  assert.equal(validateGraph({ nodes: noRoot, edges: [] }).code, 'root-not-project')
})

test('validateGraph rejects cross-project node and dependency cycle', () => {
  const nodes = [
    { id: 'p', projectId: 'p1', kind: 'project', name: '项目', parentId: null },
    { id: 'a', projectId: 'p1', kind: 'feature', name: 'A', parentId: 'p' },
    { id: 'b', projectId: 'p1', kind: 'feature', name: 'B', parentId: 'p' },
    { id: 'x', projectId: 'p2', kind: 'feature', name: 'X', parentId: 'p' },
  ]
  const edges = [
    { id: 'e1', projectId: 'p1', from: 'a', to: 'b', type: 'depends' },
    { id: 'e2', projectId: 'p1', from: 'b', to: 'a', type: 'depends' },
  ]
  assert.equal(validateGraph({ nodes, edges }).code, 'cross-project')
  assert.equal(validateGraph({ nodes: nodes.slice(0, 3), edges }).code, 'dependency-cycle')
})

test('validateGraph rejects parent cycle', () => {
  const nodes = [
    { id: 'p', projectId: 'p1', kind: 'project', name: '项目', parentId: null },
    { id: 'a', projectId: 'p1', kind: 'phase', name: 'A', parentId: 'ph' },
    { id: 'ph', projectId: 'p1', kind: 'phase', name: 'PH', parentId: 'a' },
  ]
  assert.equal(validateGraph({ nodes, edges: [] }).code, 'parent-cycle')
  const self = [
    { id: 'p', projectId: 'p1', kind: 'project', name: '项目', parentId: null },
    { id: 'a', projectId: 'p1', kind: 'phase', name: 'A', parentId: 'a' },
  ]
  assert.equal(validateGraph({ nodes: self, edges: [] }).code, 'parent-cycle')
})

test('validateGraph rejects non-object node', () => {
  const base = [
    { id: 'p', projectId: 'p1', kind: 'project', name: '项目', parentId: null },
    { id: 'a', projectId: 'p1', kind: 'feature', name: 'A', parentId: 'p' },
  ]
  assert.equal(validateGraph({ nodes: [null], edges: [] }).code, 'invalid-graph')
  assert.equal(validateGraph({ nodes: [...base, null], edges: [] }).code, 'invalid-graph')
})

test('validateGraph rejects duplicate edge id', () => {
  const base = [
    { id: 'p', projectId: 'p1', kind: 'project', name: '项目', parentId: null },
    { id: 'a', projectId: 'p1', kind: 'feature', name: 'A', parentId: 'p' },
    { id: 'b', projectId: 'p1', kind: 'feature', name: 'B', parentId: 'p' },
  ]
  const edges = [
    { id: 'e1', projectId: 'p1', from: 'a', to: 'b', type: 'depends' },
    { id: 'e1', projectId: 'p1', from: 'b', to: 'a', type: 'informs' },
  ]
  assert.equal(validateGraph({ nodes: base, edges }).code, 'duplicate-edge-id')
})

test('validateGraph：系统审批门禁可以挂系统子审批节点；普通 gate 仍是叶子', () => {
  const root = { id: 'p', projectId: 'p1', kind: 'project', name: '项目', parentId: null }
  const gate = { id: 'sys:plan-approval-v1', projectId: 'p1', kind: 'gate', system: true, name: '审批', parentId: 'p', status: 'awaiting-human' }
  const sub = { id: 'sys:plan-approval-v1-sub-1', projectId: 'p1', kind: 'gate', system: true, name: '分片', parentId: 'sys:plan-approval-v1', status: 'running' }
  assert.equal(validateGraph({ nodes: [root, gate, sub], edges: [] }).ok, true)

  const normalGate = { id: 'g', projectId: 'p1', kind: 'gate', system: false, name: '门禁', parentId: 'p', status: 'ready' }
  const child = { id: 'h', projectId: 'p1', kind: 'human', system: false, name: '确认', parentId: 'g', status: 'ready' }
  const invalid = validateGraph({ nodes: [root, normalGate, child], edges: [] })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'parent-not-container')
})
