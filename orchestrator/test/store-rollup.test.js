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

test('P6-05 容器聚合：系统门禁（计划审批/影响门禁）不算交付物，不把容器翻成 awaiting-human', async () => {
  const store = await seeded()
  await set(store, 't1', 'ready')
  await set(store, 't2', 'ready')
  assert.equal(store.getNode('p1', 'ph').status, 'ready')
  assert.equal(store.getNode('p1', 'root').status, 'ready')

  // 计划审批门禁挂在根上（system:true）：它 awaiting-human 只代表「审批在等人/在审」，
  // 不能把项目容器也带成 awaiting-human（否则画布会数出「项目名 待人工」）。
  await store.putNode({
    id: 'sys:plan-approval-v1', projectId: 'p1', parentId: 'root', kind: 'gate',
    name: '计划审批 v1', status: 'awaiting-human', system: true, executor: 'agent',
  })
  await set(store, 't1', 'ready')
  assert.equal(store.getNode('p1', 'ph').status, 'ready')
  assert.equal(store.getNode('p1', 'root').status, 'ready')

  // 普通（非系统）人工门禁仍然要把容器聚合出来。
  await store.putNode({
    id: 'human-gate', projectId: 'p1', parentId: 'ph', kind: 'human',
    name: '人工确认', status: 'awaiting-human',
  })
  await set(store, 't2', 'ready')
  assert.equal(store.getNode('p1', 'ph').status, 'awaiting-human')
  assert.equal(store.getNode('p1', 'root').status, 'awaiting-human')
})

test('P6-05 启动修复：recomputeContainers 把被旧聚合带歪的容器状态纠正回来', async () => {
  const store = await seeded()
  await set(store, 't1', 'ready')
  await set(store, 't2', 'ready')
  await set(store, 'ph', 'ready')
  // 模拟旧版本留下的脏状态：计划门禁 awaiting-human 时容器也被写成 awaiting-human。
  await store.putNode({ id: 'sys:plan-approval-v1', projectId: 'p1', parentId: 'root', kind: 'gate', name: '计划审批 v1', status: 'awaiting-human', system: true })
  await store.putNode({ ...store.getNode('p1', 'ph'), status: 'awaiting-human' })
  await store.putNode({ ...store.getNode('p1', 'root'), status: 'awaiting-human' })
  assert.equal(store.getNode('p1', 'root').status, 'awaiting-human')

  const done = await store.recomputeContainers('p1')
  assert.equal(done.ok, true)
  assert.equal(store.getNode('p1', 'ph').status, 'ready')
  assert.equal(store.getNode('p1', 'root').status, 'ready')
  // 规划中的项目不聚合（语义：未批准的计划节点都是 draft）。
  assert.equal((await store.recomputeContainers('nope')).code, 'unknown-project')
})
