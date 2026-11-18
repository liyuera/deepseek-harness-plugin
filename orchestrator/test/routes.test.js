import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_BODY_BYTES, makeRouteHandlers, registerChannelRoutes } from '../src/host/routes.js'
import { createStore } from '../src/host/store.js'

// 与 brief 相同的 FakeDomain：entries() 可展开成数组，put/delete 返回 Promise。
function fakeDomain() {
  const tables = new Map()
  return {
    table: (name) => {
      if (!tables.has(name)) tables.set(name, new Map())
      const data = tables.get(name)
      return {
        get: (k) => data.get(k),
        put: (k, v) => data.set(k, v),
        delete: (k) => data.delete(k),
        entries: () => [...data.entries()],
        keys: () => [...data.keys()],
      }
    },
  }
}

const live = new Map([
  ['driver-1', { cwd: '/tmp/demo' }],
  ['driver-2', { cwd: '/tmp/other' }],
])
const routes = makeRouteHandlers({
  store: createStore(fakeDomain()),
  lookupWorkspace: (sessionId) => live.get(sessionId),
})

async function call(handler, { sessionId, body, query } = {}) {
  const url = new URL(`http://local/api/orchestrator/x?${query ?? ''}`)
  return handler({ sessionId, body: body ?? {}, url })
}

const bodyOf = async (response) => response.json()

test('state requires authorized live session', async () => {
  const ghost = await call(routes.state, { sessionId: 'ghost', query: 'projectId=p1' })
  assert.equal(ghost.status, 403)
  assert.equal((await bodyOf(ghost)).code, 'not-authorized')

  const anonymous = await call(routes.state, { query: 'projectId=p1' })
  assert.equal(anonymous.status, 401)
  assert.equal((await bodyOf(anonymous)).code, 'not-authenticated')
})

test('project create then state returns graph', async () => {
  const created = await call(routes.project, { sessionId: 'driver-1', body: { action: 'create', name: '演示', cwd: '/tmp/demo' } })
  assert.equal(created.status, 200)
  const createdBody = await bodyOf(created)
  assert.equal(createdBody.ok, true)
  assert.equal(createdBody.data.project.cwd, '/tmp/demo')

  const unknown = await call(routes.state, { sessionId: 'driver-1', query: 'projectId=none' })
  assert.equal(unknown.status, 404)
  assert.equal((await bodyOf(unknown)).code, 'unknown-project')

  const state = await call(routes.state, { sessionId: 'driver-1', query: `projectId=${encodeURIComponent(createdBody.data.project.id)}` })
  assert.equal(state.status, 200)
  const stateBody = await bodyOf(state)
  assert.equal(stateBody.ok, true)
  assert.deepEqual(stateBody.data.nodes, [])
  assert.deepEqual(stateBody.data.edges, [])
})

test('static 400/404 errors: unknown action, bad node data, cross-workspace project', async () => {
  const invalidAction = await call(routes.project, { sessionId: 'driver-1', body: { action: 'nope' } })
  assert.equal(invalidAction.status, 400)
  assert.equal((await bodyOf(invalidAction)).code, 'invalid-action')

  const listed = await call(routes.project, { sessionId: 'driver-1', body: { action: 'list' } })
  const projectId = (await bodyOf(listed)).data.projects[0].id

  // driver-2 是 live 会话，但工作区不同：项目既不可列也不可读（不泄露存在性）。
  const otherList = await call(routes.project, { sessionId: 'driver-2', body: { action: 'list' } })
  assert.deepEqual((await bodyOf(otherList)).data.projects, [])
  const otherState = await call(routes.state, { sessionId: 'driver-2', query: `projectId=${encodeURIComponent(projectId)}` })
  assert.equal(otherState.status, 404)
  const otherOpen = await call(routes.project, { sessionId: 'driver-2', body: { action: 'open', projectId } })
  assert.equal(otherOpen.status, 404)

  // 存储层的失败信息被静态化：只回静态文案 + code。
  const badNode = await call(routes.node, {
    sessionId: 'driver-1',
    body: { action: 'create', projectId, node: { id: 'bad', kind: 'not-a-kind', name: '坏节点' } },
  })
  assert.equal(badNode.status, 400)
  const badNodeBody = await bodyOf(badNode)
  assert.equal(badNodeBody.code, 'invalid-node')
  assert.equal(badNodeBody.message, '节点数据不合法')

  // 图校验失败也被静态化：先建根节点，再建一个父节点不存在的子节点。
  const root = await call(routes.node, {
    sessionId: 'driver-1',
    body: { action: 'create', projectId, node: { id: 'root', kind: 'project', name: '演示' } },
  })
  assert.equal(root.status, 200)
  // 已存在的 id 再 create → 409，不静默 upsert。
  const duplicate = await call(routes.node, {
    sessionId: 'driver-1',
    body: { action: 'create', projectId, node: { id: 'root', kind: 'project', name: '覆盖试试' } },
  })
  assert.equal(duplicate.status, 409)
  assert.equal((await bodyOf(duplicate)).code, 'duplicate-id')
  const orphan = await call(routes.node, {
    sessionId: 'driver-1',
    body: { action: 'create', projectId, node: { id: 'orphan', kind: 'phase', name: '孤儿', parentId: 'missing' } },
  })
  assert.equal(orphan.status, 400)
  const orphanBody = await bodyOf(orphan)
  assert.equal(orphanBody.code, 'missing-parent')
  assert.equal(orphanBody.message, '父节点不存在')
})

// ── connection.fetch 注册 + 请求体契约（64 KiB / JSON / 静态错误） ─────────────

function fakeConnection() {
  const registered = new Map()
  return {
    registered,
    fetch: {
      register: (route) => {
        if (registered.has(route.path)) throw new Error(`duplicate route ${route.path}`)
        registered.set(route.path, route)
        return async () => { registered.delete(route.path) }
      },
    },
  }
}

test('channel registers three exact routes and enforces the JSON body contract', async () => {
  const connection = fakeConnection()
  const warnings = []
  const dispose = registerChannelRoutes(connection, routes, { log: (message) => warnings.push(message) })
  assert.equal(connection.registered.size, 3)
  assert.deepEqual([...connection.registered.keys()].sort(), [
    '/api/orchestrator/node',
    '/api/orchestrator/project',
    '/api/orchestrator/state',
  ])
  assert.deepEqual(connection.registered.get('/api/orchestrator/state').methods, ['GET'])
  assert.deepEqual(connection.registered.get('/api/orchestrator/project').methods, ['POST'])
  assert.equal(connection.registered.get('/api/orchestrator/project').requestBody, 'buffered')
  assert.deepEqual(warnings, [])

  const state = connection.registered.get('/api/orchestrator/state')
  const project = connection.registered.get('/api/orchestrator/project')

  // 未认证：payload 里没有 sessionId → 401（carrier 鉴权之后的第二道门）。
  const anonymous = await project.fetch(new Request('http://local/api/orchestrator/project', {
    method: 'POST',
    body: JSON.stringify({ action: 'list' }),
  }))
  assert.equal(anonymous.status, 401)

  // 非法 JSON → 400 静态错误。
  const malformed = await project.fetch(new Request('http://local/api/orchestrator/project', {
    method: 'POST',
    body: '{oops',
  }))
  assert.equal(malformed.status, 400)
  assert.equal((await bodyOf(malformed)).code, 'invalid-body')

  // 非对象 JSON → 400。
  const arrayBody = await project.fetch(new Request('http://local/api/orchestrator/project', {
    method: 'POST',
    body: '[]',
  }))
  assert.equal(arrayBody.status, 400)
  assert.equal((await bodyOf(arrayBody)).code, 'invalid-body')

  // > 64 KiB → 413（我们的独立上限，不用宿主 buffered 上限）。
  const oversized = await project.fetch(new Request('http://local/api/orchestrator/project', {
    method: 'POST',
    body: JSON.stringify({ sessionId: 'driver-1', action: 'create', name: 'x'.repeat(MAX_BODY_BYTES) }),
  }))
  assert.equal(oversized.status, 413)
  assert.equal((await bodyOf(oversized)).code, 'body-too-large')

  // 正常写：driver-1 创建项目，然后 GET state 读回空图。
  const created = await project.fetch(new Request('http://local/api/orchestrator/project', {
    method: 'POST',
    body: JSON.stringify({ sessionId: 'driver-1', action: 'create', name: '演示' }),
  }))
  assert.equal(created.status, 200)
  const createdBody = await bodyOf(created)
  assert.equal(createdBody.ok, true)

  const read = await state.fetch(new Request(`http://local/api/orchestrator/state?sessionId=driver-1&projectId=${encodeURIComponent(createdBody.data.project.id)}`))
  assert.equal(read.status, 200)
  assert.deepEqual((await bodyOf(read)).data.nodes, [])

  // handler 抛错 → 500 静态错误，绝不透传异常文本（独立注册面，同一路径不能重复注册）。
  const throwingConnection = fakeConnection()
  const exploding = registerChannelRoutes(throwingConnection, {
    state: async () => { throw new Error('secret internal path /tmp/x') },
    project: routes.project,
    node: routes.node,
  })
  const failure = await throwingConnection.registered.get('/api/orchestrator/state').fetch(
    new Request('http://local/api/orchestrator/state?sessionId=driver-1&projectId=x'),
  )
  assert.equal(failure.status, 500)
  const failureText = JSON.stringify(await bodyOf(failure))
  assert.equal(failureText.includes('secret'), false)
  exploding()

  dispose()
  assert.equal(connection.registered.size, 0)
  dispose() // 幂等
})
