import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'

const fakeDomain = () => {
  const tables = new Map()
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    const mutate = (apply) => new Promise((resolve) => { setTimeout(() => { apply(); resolve() }, 0) })
    return {
      get: key => data.get(key),
      put: (key, value) => mutate(() => data.set(key, value)),
      delete: key => mutate(() => data.delete(key)),
      entries: () => [...data.entries()],
      keys: () => [...data.keys()],
    }
  }
  return { table }
}

async function seeded() {
  const store = createStore(fakeDomain())
  await store.openProject({ id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running' })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '根', status: 'draft' })
  await store.putNode({ id: 'ph', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段', status: 'draft' })
  await store.putNode({ id: 't1', projectId: 'p1', parentId: 'ph', kind: 'task', cat: 'api', name: 't1', status: 'draft', scope: ['src/**'], acceptance: ['ok'] })
  await store.putNode({ id: 't2', projectId: 'p1', parentId: 'ph', kind: 'task', cat: 'api', name: 't2', status: 'draft', scope: ['src/**'], acceptance: ['ok'] })
  return store
}

const set = async (store, id, status) => {
  const node = store.getNode('p1', id)
  const written = await store.putNode({ ...node, status })
  assert.equal(written.ok, true)
}

test('P6-05 容器聚合：全部叶子 done → phase/root done', async () => {
  const store = await seeded()
  await set(store, 'ph', 'ready')
  await set(store, 't1', 'ready')
  await set(store, 't2', 'ready')
  assert.equal(store.getNode('p1', 'ph').status, 'ready')
  await set(store, 't1', 'done')
  assert.equal(store.getNode('p1', 'ph').status, 'running')
  await set(store, 't2', 'done')
  assert.equal(store.getNode('p1', 'ph').status, 'done')
  assert.equal(store.getNode('p1', 'root').status, 'done')
})

test('P6-05 容器聚合优先级：blocked > stale > running > awaiting-human', async () => {
  const store = await seeded()
  await set(store, 't1', 'running')
  assert.equal(store.getNode('p1', 'ph').status, 'running')
  await set(store, 't2', 'awaiting-human')
  assert.equal(store.getNode('p1', 'ph').status, 'running')
  await set(store, 't1', 'stale')
  assert.equal(store.getNode('p1', 'ph').status, 'stale')
  await set(store, 't2', 'blocked')
  assert.equal(store.getNode('p1', 'ph').status, 'blocked')
  assert.equal(store.getNode('p1', 'root').status, 'blocked')
})
