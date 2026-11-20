import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'

// ---------------------------------------------------------------------------
// P2.8 项目删除：级联清理 节点/边/attempt/通知/提议，写队列内原子执行。
// ---------------------------------------------------------------------------

function fakeDomain() {
  const tables = new Map()
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    const mutate = (apply) => new Promise((resolve) => {
      setTimeout(() => {
        apply()
        resolve()
      }, 0)
    })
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
  await store.openProject({ id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running', planVersion: 1, approvedPlanVersion: 1 })
  await store.openProject({ id: 'p2', name: '保留', cwd: '/tmp/keep', status: 'running' })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({ id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', name: 't1' })
  await store.putNode({ id: 'k1', projectId: 'p2', parentId: null, kind: 'project', name: '保留' })
  await store.putEdge({ id: 'e1', projectId: 'p1', from: 't1', to: 'root', type: 'depends' })
  await store.putAttempt({ attemptId: 'a1', projectId: 'p1', nodeId: 't1', attemptNo: 1, trigger: 'initial', sessionId: 's1', startedAt: 1 })
  await store.putNotification({ projectId: 'p1', dedupeKey: 'k', kind: 'blocked', message: 'x' })
  await store.putProposal({ proposalId: 'prop-1', projectId: 'p1', nodeId: 't1', changeClass: 'spec', patch: { intent: 'x' } })
  return store
}

test('deleteProject：级联删除本项目数据，不影响其它项目', async () => {
  const store = await seeded()
  const removed = await store.deleteProject('p1')
  assert.equal(removed.ok, true)
  assert.deepEqual(removed.removed, { nodes: 2, edges: 1, attempts: 1, notifications: 1, proposals: 1, audit: 0 })
  assert.equal(store.getProject('p1'), undefined)
  assert.equal(store.listNodes('p1').length, 0)
  assert.equal(store.listEdges('p1').length, 0)
  assert.equal(store.listProposals('p1').length, 0)
  // 其它项目完整保留
  assert.equal(store.getProject('p2').status, 'running')
  assert.equal(store.listNodes('p2').length, 1)
})

test('deleteProject：未知项目 / 重复删除返回 unknown-project', async () => {
  const store = await seeded()
  assert.equal((await store.deleteProject('nope')).code, 'unknown-project')
  await store.deleteProject('p1')
  assert.equal((await store.deleteProject('p1')).code, 'unknown-project')
})
