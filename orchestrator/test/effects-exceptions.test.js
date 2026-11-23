import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createEffectLog } from '../src/host/engine/effects.js'
import { createExceptionQueue, exceptionClassOf, REPAIR_LIMITS } from '../src/host/engine/exceptions.js'

function fakeDomain() {
  const tables = new Map()
  return {
    table: (name) => {
      if (!tables.has(name)) tables.set(name, new Map())
      const data = tables.get(name)
      return {
        get: (key) => data.get(key),
        put: (key, value) => data.set(key, value),
        delete: (key) => data.delete(key),
        entries: () => [...data.entries()],
        keys: () => [...data.keys()],
      }
    },
  }
}

async function seeded() {
  const store = createStore(fakeDomain())
  await store.openProject({ id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running', planVersion: 1, createdAt: 1000 })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({ id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', name: '发布', status: 'blocked', acceptance: ['x'], scope: ['src/a.js'] })
  return store
}

test('effect log：同 key 幂等（不新增行），状态可更新', async () => {
  const store = await seeded()
  const log = createEffectLog({ store })
  const first = await log.record({ projectId: 'p1', nodeId: 't1', key: 'deploy:release-1', kind: 'deploy', status: 'started' })
  assert.equal(first.ok, true)
  assert.equal(first.created, true)
  const second = await log.record({ projectId: 'p1', nodeId: 't1', key: 'deploy:release-1', kind: 'deploy', status: 'done', detail: { ledger: 'L1' } })
  assert.equal(second.ok, true)
  assert.equal(second.created, false)
  assert.equal(second.effect.status, 'done')
  assert.equal(store.listEffects('p1').length, 1)
  assert.equal(store.listEffects('p1')[0].detail.ledger, 'L1')
  assert.equal(log.get({ projectId: 'p1', key: 'deploy:release-1' }).data.exists, true)
  assert.equal(log.get({ projectId: 'p1', key: 'deploy:release-2' }).data.exists, false)
})

test('异常队列：同类同节点只保留一条 open；重试前可 resolve', async () => {
  const store = await seeded()
  const queue = createExceptionQueue({ store })
  const first = await queue.recordBlocked({ projectId: 'p1', nodeId: 't1', code: 'merge-conflict', message: '冲突 A', attempts: 1 })
  assert.equal(first.ok, true)
  assert.equal(first.exception.class, 'scope-conflict')
  assert.equal(first.limit, 0)
  const second = await queue.recordBlocked({ projectId: 'p1', nodeId: 't1', code: 'merge-conflict', message: '冲突 B', attempts: 2 })
  assert.equal(second.created, false)
  assert.equal(second.exception.attempts, 2)
  assert.equal(store.listExceptions('p1', { status: 'open' }).length, 1)
  assert.equal(second.exception.message, '冲突 B')

  const resolved = await queue.resolve({ projectId: 'p1', nodeId: 't1', resolution: 'manual-retry' })
  assert.deepEqual(resolved.resolved.length, 1)
  assert.equal(store.listExceptions('p1', { status: 'open' }).length, 0)
  const listed = queue.list({ projectId: 'p1' })
  assert.equal(listed.ok, true)
  assert.equal(listed.data.open, 0)
  assert.equal(listed.data.items[0].status, 'resolved')
})

test('异常分类与修复上限', () => {
  assert.equal(exceptionClassOf('merge-conflict'), 'scope-conflict')
  assert.equal(exceptionClassOf('scope-violation'), 'scope-conflict')
  assert.equal(exceptionClassOf('integration-failed'), 'integration-failed')
  assert.equal(exceptionClassOf('unsafe-check'), 'unsafe-check')
  assert.equal(exceptionClassOf('budget-exhausted'), 'budget')
  assert.equal(exceptionClassOf('session-error'), 'env')
  assert.equal(exceptionClassOf('whatever'), 'other')
  assert.equal(REPAIR_LIMITS['merge-conflict'], 2)
  assert.equal(REPAIR_LIMITS['unsafe-check'], 0)
})
