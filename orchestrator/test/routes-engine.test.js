import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRouteHandlers } from '../src/host/routes.js'
import { createStore } from '../src/host/store.js'

// ---------------------------------------------------------------------------
// P3-13：GET /snapshot 与 POST /engine 的静态错误/权限映射。
// ---------------------------------------------------------------------------

function fakeDomain() {
  const tables = new Map()
  return {
    table: (name) => {
      if (!tables.has(name)) tables.set(name, new Map())
      const data = tables.get(name)
      return {
        get: key => data.get(key),
        put: (key, value) => data.set(key, value),
        delete: key => data.delete(key),
        entries: () => [...data.entries()],
        keys: () => [...data.keys()],
      }
    },
  }
}

async function seeded() {
  const store = createStore(fakeDomain())
  await store.openProject({
    id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running', planVersion: 1, approvedPlanVersion: 1, settings: {},
  })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  return store
}

const readJson = async (response) => response.json()

test('snapshot：返回项目/节点/执行态；缺 projectId/未知项目静态错误', async () => {
  const store = await seeded()
  const engineService = {
    snapshot: ({ projectId }) => ({
      ok: true,
      data: { project: store.getProject(projectId), nodes: store.listNodes(projectId), edges: [], engine: { running: false }, stats: {} },
    }),
  }
  const handlers = makeRouteHandlers({ store, engineService })
  const response = await handlers.snapshot({ url: new URL('http://local/api/orchestrator/snapshot?projectId=p1') })
  assert.equal(response.status, 200)
  const body = await readJson(response)
  assert.equal(body.ok, true)
  assert.equal(body.data.project.id, 'p1')

  const missing = await handlers.snapshot({ url: new URL('http://local/api/orchestrator/snapshot') })
  assert.equal(missing.status, 400)
  const unknown = await handlers.snapshot({ url: new URL('http://local/api/orchestrator/snapshot?projectId=nope') })
  assert.equal(unknown.status, 404)
})

test('engine：动作透传 projectId/sessionId，非法动作/未装配静态错误', async () => {
  const store = await seeded()
  const calls = []
  const engineService = {
    snapshot: () => ({ ok: true, data: {} }),
    async start(args) { calls.push({ action: 'start', ...args }); return { ok: true, already: false } },
    async pause(args) { calls.push({ action: 'pause', ...args }); return { ok: true, paused: true } },
  }
  const handlers = makeRouteHandlers({ store, engineService })

  const started = await handlers.engine({
    body: { action: 'start', projectId: 'p1', sessionId: 'driver-1' },
  })
  assert.equal(started.status, 200)
  const body = await readJson(started)
  assert.equal(body.ok, true)
  assert.equal(body.data.action, 'start')
  assert.deepEqual(calls[0], { action: 'start', projectId: 'p1', sessionId: 'driver-1' })

  const invalid = await handlers.engine({ body: { action: 'explode', projectId: 'p1' } })
  assert.equal(invalid.status, 400)

  const unavailable = makeRouteHandlers({ store })
  const off = await unavailable.engine({ body: { action: 'start', projectId: 'p1', sessionId: 'driver-1' } })
  assert.equal(off.status, 503)
})

test('engine：not-driver → 403；project-not-running → 409；内部异常 → 500 静态文案', async () => {
  const store = await seeded()
  const handlers = makeRouteHandlers({
    store,
    engineService: {
      snapshot: () => ({ ok: true, data: {} }),
      async start() { return { ok: false, code: 'not-driver' } },
      async pause() { return { ok: false, code: 'project-not-running' } },
      async stop() { throw new Error('boom') },
    },
  })

  const notDriver = await handlers.engine({ body: { action: 'start', projectId: 'p1', sessionId: 'other' } })
  assert.equal(notDriver.status, 403)
  assert.equal((await readJson(notDriver)).code, 'not-driver')

  const notRunning = await handlers.engine({ body: { action: 'pause', projectId: 'p1', sessionId: 'driver-1' } })
  assert.equal(notRunning.status, 409)

  const failed = await handlers.engine({ body: { action: 'stop', projectId: 'p1', sessionId: 'driver-1' } })
  assert.equal(failed.status, 500)
  const failedBody = await readJson(failed)
  assert.equal(failedBody.ok, false)
  assert.equal(failedBody.message.includes('boom'), false)
})
