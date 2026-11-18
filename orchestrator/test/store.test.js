import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'

// 与真实 storageDomain（dsh-storage-domain@0.2.2-rc.2）契约一致的 FakeDomain：
// - get/entries/keys 同步，但 entries() 返回单次迭代器（不是数组）；
// - put/delete 返回 Promise，且 await（真正的异步后端）之后表内数据才可见；
// - 未注册的 meta 表 table() 会 throw；可注入写失败。
function fakeDomain({ meta = true, failures = 0 } = {}) {
  const tables = new Map()
  const state = { failures, pending: 0 }
  const table = (name) => {
    if (name === 'meta' && meta === false) throw new Error(`数据表未注册：${name}`)
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    // setTimeout 模拟真实后端：put/delete 落库发生在 await 之后，而不是同步/microtask 内。
    const mutate = (apply) => new Promise((resolve, reject) => {
      state.pending += 1
      setTimeout(() => {
        state.pending -= 1
        if (state.failures > 0) {
          state.failures -= 1
          reject(new Error('storage backend down'))
          return
        }
        apply()
        resolve()
      }, 0)
    })
    return {
      get: key => data.get(key),
      put: (key, value) => mutate(() => data.set(key, value)),
      delete: key => mutate(() => data.delete(key)),
      entries: () => data.entries(),
      keys: () => data.keys(),
    }
  }
  return { table, _tables: tables, _state: state }
}

const project = { id: 'p1', name: '演示', cwd: '/tmp/demo' }
const root = { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' }
const phase = { id: 'ph', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段一' }

test('openProject persists and lists', async () => {
  const domain = fakeDomain()
  const store = createStore(domain)
  assert.equal((await store.openProject(project)).ok, true)
  assert.equal(store.listProjects().length, 1)
  assert.ok(Array.isArray(store.listProjects()))
  assert.equal(domain._tables.get('meta').get('write:seq'), 1)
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

test('setNodeChat keeps unspecified fields and persists chatSandboxPinned', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  await store.putNode(root)
  await store.putNode({ ...phase, id: 'a', kind: 'feature', parentId: 'root' })
  // 修复轮之前的记录没有该字段：写入路径归一化为 null（未知）。
  assert.equal(store.getNode('p1', 'a').chatSandboxPinned, null)
  await store.setNodeChat('p1', 'a', { chatSessionId: 's1', chatParentSessionId: 'd1', chatSandboxPinned: false })
  assert.equal(store.getNode('p1', 'a').chatSandboxPinned, false)
  // 只补写 pin 时不得把 chat ids 清空（复用分支的补 pin 路径）。
  assert.equal((await store.setNodeChat('p1', 'a', { chatSandboxPinned: true })).ok, true)
  assert.equal(store.getNode('p1', 'a').chatSessionId, 's1')
  assert.equal(store.getNode('p1', 'a').chatParentSessionId, 'd1')
  assert.equal(store.getNode('p1', 'a').chatSandboxPinned, true)
  // 显式 null 才清空为未知。
  await store.setNodeChat('p1', 'a', { chatSandboxPinned: null })
  assert.equal(store.getNode('p1', 'a').chatSandboxPinned, null)
  assert.equal(store.getNode('p1', 'a').chatSessionId, 's1')
})

test('async domain: awaited writes are immediately readable for the next graph check', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  assert.notEqual(store.getProject('p1'), undefined)
  assert.equal((await store.putNode(root)).ok, true)
  // 若 put 没有被 await，这里读不到 root，随后 putNode(phase) 会报 root-count。
  assert.notEqual(store.getNode('p1', 'root'), undefined)
  assert.equal((await store.putNode(phase)).ok, true)
  assert.equal(store.getNode('p1', 'ph').parentId, 'root')
})

test('concurrent depends edges: queue keeps graph valid', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  await store.putNode(root)
  await store.putNode({ ...phase, id: 'a', kind: 'feature', parentId: 'root' })
  await store.putNode({ ...phase, id: 'b', kind: 'feature', parentId: 'root' })
  const [e1, e2] = await Promise.all([
    store.putEdge({ id: 'e1', projectId: 'p1', from: 'a', to: 'b', type: 'depends' }),
    store.putEdge({ id: 'e2', projectId: 'p1', from: 'b', to: 'a', type: 'depends' }),
  ])
  assert.equal([e1, e2].filter(result => result.ok).length, 1)
  assert.equal([e1, e2].find(result => !result.ok).code, 'dependency-cycle')
  assert.equal(store.listEdges('p1').length, 1)
})

test('cascade delete reaches grandchildren via single BFS materialization', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  await store.putNode(root)
  await store.putNode(phase)
  await store.putNode({ ...phase, id: 'mod', kind: 'module', parentId: 'ph' })
  await store.putNode({ ...phase, id: 'x', kind: 'feature', parentId: 'root' })
  assert.equal((await store.deleteNode('p1', 'ph', { cascade: false })).code, 'has-children')
  const removed = await store.deleteNode('p1', 'root', { cascade: true })
  assert.deepEqual(removed.removed.sort(), ['mod', 'ph', 'root', 'x'])
  assert.deepEqual(store.listNodes('p1'), [])
})

test('reopen on the same tables restores projects and nodes (cold recovery)', async () => {
  const domain = fakeDomain()
  const first = createStore(domain)
  await first.openProject(project)
  await first.putNode(root)
  await first.putNode(phase)
  const second = createStore(domain)
  assert.equal(second.listProjects().length, 1)
  assert.equal(second.getProject('p1').name, '演示')
  assert.deepEqual(second.listNodes('p1').map(node => node.id).sort(), ['ph', 'root'])
  assert.equal(second.getNode('p1', 'ph').parentId, 'root')
  assert.equal(second.health().projects, 1)
  assert.equal(second.health().nodes, 2)
})

test('putNode/putEdge require an opened project', async () => {
  const store = createStore(fakeDomain())
  const node = await store.putNode(root)
  assert.equal(node.ok, false)
  assert.equal(node.code, 'unknown-project')
  const edge = await store.putEdge({ id: 'e1', projectId: 'p1', from: 'a', to: 'b', type: 'depends' })
  assert.equal(edge.ok, false)
  assert.equal(edge.code, 'unknown-project')
})

test('storage rejection becomes storage-failed and the queue keeps working', async () => {
  const domain = fakeDomain()
  const store = createStore(domain)
  await store.openProject(project)
  domain._state.failures = 1
  const failed = await store.putNode(root)
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'storage-failed')
  assert.equal(store.getNode('p1', 'root'), undefined)
  const retried = await store.putNode(root)
  assert.equal(retried.ok, true)
  assert.notEqual(store.getNode('p1', 'root'), undefined)
  assert.equal(domain._state.pending, 0)
})

test('store works when meta table is unregistered', async () => {
  const store = createStore(fakeDomain({ meta: false }))
  assert.equal((await store.openProject(project)).ok, true)
  assert.equal((await store.putNode(root)).ok, true)
  assert.equal(store.listNodes('p1').length, 1)
})

test('concurrent collapse and chat updates do not lose each other', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  await store.putNode(root)
  await store.putNode({ ...phase, id: 'a', kind: 'feature', parentId: 'root' })
  const [collapsed, chat] = await Promise.all([
    store.setNodeCollapsed('p1', 'a', true),
    store.setNodeChat('p1', 'a', { chatSessionId: 's1', chatParentSessionId: 'd1' }),
  ])
  assert.equal(collapsed.ok, true)
  assert.equal(chat.ok, true)
  const node = store.getNode('p1', 'a')
  assert.equal(node.collapsed, true)
  assert.equal(node.chatSessionId, 's1')
  assert.equal(node.chatParentSessionId, 'd1')
})
