import test from 'node:test'
import assert from 'node:assert/strict'
import { createDriverEnsurer } from '../src/host/driver.js'

const liveAgent = (id, cwd) => ({ id, session: { header: { cwd } } })

test('driver: reuses a live conversation in the project workspace', async () => {
  const calls = []
  const ensure = createDriverEnsurer({
    agents: {
      list: () => [liveAgent('s-other', '/tmp/other'), liveAgent('s-demo', '/tmp/demo')],
      get: () => undefined,
    },
    sessionController: {
      async create (request) { calls.push(request); return { sessionId: 'created' } },
    },
    workspaceRegistry: { resolveByPath: async () => ({ id: 'ws-demo' }) },
    delay: async () => {},
  })
  assert.deepEqual(await ensure('/tmp/demo'), { ok: true, sessionId: 's-demo' })
  assert.deepEqual(calls, [], 'an existing live driver must not create another session')
})

test('driver: creates a workspace-attached conversation and waits for it to be live', async () => {
  const created = []
  let live = false
  const ensure = createDriverEnsurer({
    agents: {
      list: () => [],
      get: (id) => (id === 's-created' && live ? liveAgent(id, '/tmp/demo') : undefined),
    },
    sessionController: {
      async create (request) { created.push(request); live = true; return { sessionId: 's-created' } },
    },
    workspaceRegistry: { resolveByPath: async (path) => path === '/tmp/demo' ? { id: 'ws-demo' } : undefined },
    wait: { attempts: 3, intervalMs: 0 },
    delay: async () => {},
  })
  assert.deepEqual(await ensure('/tmp/demo'), { ok: true, sessionId: 's-created' })
  assert.deepEqual(created, [{ workspaceId: 'ws-demo' }])
})

test('driver: falls back to cwd when the directory is not a registered workspace', async () => {
  const created = []
  const ensure = createDriverEnsurer({
    agents: { list: () => [], get: () => liveAgent('s-cwd', '/tmp/elsewhere') },
    sessionController: { async create (request) { created.push(request); return { sessionId: 's-cwd' } } },
    workspaceRegistry: { resolveByPath: async () => undefined },
    wait: { attempts: 1, intervalMs: 0 },
    delay: async () => {},
  })
  assert.deepEqual(await ensure('/tmp/elsewhere'), { ok: true, sessionId: 's-cwd' })
  assert.deepEqual(created, [{ cwd: '/tmp/elsewhere' }])
})

test('driver: concurrent calls for one cwd share a single creation', async () => {
  let creates = 0
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const ensure = createDriverEnsurer({
    agents: {
      list: () => [],
      get: (id) => (id === 's-shared' ? liveAgent(id, '/tmp/demo') : undefined),
    },
    sessionController: {
      async create () { creates += 1; await gate; return { sessionId: 's-shared' } },
    },
    wait: { attempts: 1, intervalMs: 0 },
    delay: async () => {},
  })
  const first = ensure('/tmp/demo')
  const second = ensure('/tmp/demo')
  release()
  const [a, b] = await Promise.all([first, second])
  assert.deepEqual(a, { ok: true, sessionId: 's-shared' })
  assert.deepEqual(b, a)
  assert.equal(creates, 1)
})

test('driver: missing controller and rejected creation map to driver-unavailable', async () => {
  const unavailable = createDriverEnsurer({ agents: { list: () => [] }, delay: async () => {} })
  assert.deepEqual(await unavailable('/tmp/demo'), { ok: false, code: 'driver-unavailable' })

  const throws = createDriverEnsurer({
    agents: { list: () => [] },
    sessionController: { async create () { throw new Error('secret /tmp/path') } },
    delay: async () => {},
  })
  assert.deepEqual(await throws('/tmp/demo'), { ok: false, code: 'driver-unavailable' })
})
