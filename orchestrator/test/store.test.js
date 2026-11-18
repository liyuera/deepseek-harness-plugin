import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'

function fakeDomain() {
  const tables = new Map()
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    return {
      get: key => data.get(key),
      put: (key, value) => { data.set(key, value) },
      delete: key => { data.delete(key) },
      entries: () => [...data.entries()],
      keys: () => [...data.keys()],
    }
  }
  return { table, _tables: tables }
}

const project = { id: 'p1', name: '演示', cwd: '/tmp/demo' }
const root = { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' }
const phase = { id: 'ph', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段一' }

test('openProject persists and lists', async () => {
  const store = createStore(fakeDomain())
  assert.equal((await store.openProject(project)).ok, true)
  assert.equal(store.listProjects().length, 1)
})

test('putNode requires parent graph validity', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  assert.equal((await store.putNode(root)).ok, true)
  const bad = await store.putNode({ ...phase, parentId: 'missing' })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'missing-parent')
})

test('createTree then update node keeps graph valid and bumps updatedAt', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  assert.equal((await store.putNode(root)).ok, true)
  assert.equal((await store.putNode(phase)).ok, true)
  const before = store.getNode('p1', 'ph')
  const updated = await store.putNode({ ...phase, name: '阶段一（改）' })
  assert.equal(updated.ok, true)
  assert.ok(updated.node.updatedAt >= before.updatedAt)
  assert.equal(store.getNode('p1', 'ph').name, '阶段一（改）')
})

test('deleteNode refuses children unless cascade', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  await store.putNode(root)
  await store.putNode(phase)
  assert.equal((await store.deleteNode('p1', 'root', { cascade: false })).code, 'has-children')
  const removed = await store.deleteNode('p1', 'root', { cascade: true })
  assert.deepEqual(removed.removed.sort(), ['ph', 'root'])
})

test('edges must not dangle and setNodeChat persists session ids', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  await store.putNode(root)
  await store.putNode({ ...phase, id: 'a', kind: 'feature', parentId: 'root' })
  await store.putNode({ ...phase, id: 'b', kind: 'feature', parentId: 'root' })
  assert.equal((await store.putEdge({ id: 'e1', projectId: 'p1', from: 'a', to: 'nope', type: 'depends' })).code, 'missing-endpoint')
  assert.equal((await store.putEdge({ id: 'e2', projectId: 'p1', from: 'a', to: 'b', type: 'depends' })).ok, true)
  assert.equal((await store.putEdge({ id: 'e3', projectId: 'p1', from: 'b', to: 'a', type: 'depends' })).code, 'dependency-cycle')
  const marked = await store.setNodeChat('p1', 'a', { chatSessionId: 's1', chatParentSessionId: 'd1' })
  assert.equal(marked.ok, true)
  assert.equal(store.getNode('p1', 'a').chatSessionId, 's1')
})
