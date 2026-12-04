import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_BODY_BYTES, makeRouteHandlers, registerChannelRoutes } from '../src/host/routes.js'
import { createNodeSessionService } from '../src/host/sessions.js'
import { createStore } from '../src/host/store.js'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
const workspaces = [{ id: 'ws-demo', path: '/tmp/demo', title: 'Demo' }]
const routes = makeRouteHandlers({
  store: createStore(fakeDomain()),
  lookupWorkspace: (sessionId) => live.get(sessionId),
  listWorkspaces: () => workspaces,
  ensureDriver: async (cwd) => ({ ok: true, sessionId: cwd === '/tmp/demo' ? 'driver-1' : 'driver-2' }),
})

async function call(handler, { sessionId, body, query } = {}) {
  const url = new URL(`http://local/api/orchestrator/x?${query ?? ''}`)
  return handler({ sessionId, body: body ?? {}, url })
}

const bodyOf = async (response) => response.json()

test('state is global; a live session only controls inline chat context', async () => {
  const created = await call(routes.project, { sessionId: 'driver-1', body: { action: 'create', name: '全局状态' } })
  assert.equal(created.status, 200)
  const projectId = (await bodyOf(created)).data.project.id

  const anonymous = await call(routes.state, { query: `projectId=${encodeURIComponent(projectId)}` })
  assert.equal(anonymous.status, 200)
  const anonymousBody = await bodyOf(anonymous)
  assert.equal(anonymousBody.data.context.inlineChat, false)
  assert.equal(anonymousBody.data.context.driverSessionId, null)
  // v2/S1：state 带版本/变更集/决策/需求/进度快照（新项目为空，但结构必须存在）。
  assert.equal(Array.isArray(anonymousBody.data.versions.treeVersions), true)
  assert.equal(Array.isArray(anonymousBody.data.versions.changesets), true)
  assert.equal(Array.isArray(anonymousBody.data.versions.decisions), true)
  assert.equal(Array.isArray(anonymousBody.data.versions.requirements), true)
  assert.equal(anonymousBody.data.versions.progress.ratio, 0)
  assert.equal(anonymousBody.data.versions.progress.statusFallback, 0)
  assert.equal(Array.isArray(anonymousBody.data.versions.evidence), true)

  const sameWorkspace = await call(routes.state, { sessionId: 'driver-1', query: `projectId=${encodeURIComponent(projectId)}` })
  assert.equal(sameWorkspace.status, 200)
  const sameBody = await bodyOf(sameWorkspace)
  assert.equal(sameBody.data.context.inlineChat, true)
  assert.equal(sameBody.data.context.driverSessionId, 'driver-1')

  // 其他工作区的会话仍能看全局项目，只是不能内嵌该项目的节点会话。
  const crossWorkspace = await call(routes.state, { sessionId: 'driver-2', query: `projectId=${encodeURIComponent(projectId)}` })
  assert.equal(crossWorkspace.status, 200)
  assert.equal((await bodyOf(crossWorkspace)).data.context.inlineChat, false)

  // 非 live 的 sessionId 不改变全局可读性。
  const ghost = await call(routes.state, { sessionId: 'ghost', query: `projectId=${encodeURIComponent(projectId)}` })
  assert.equal(ghost.status, 200)
  assert.equal((await bodyOf(ghost)).data.context.inlineChat, false)

  const unknown = await call(routes.state, { query: 'projectId=none' })
  assert.equal(unknown.status, 404)
  assert.equal((await bodyOf(unknown)).code, 'unknown-project')
})

test('projects returns the global project list with node counts and workspaces', async () => {
  const listed = await call(routes.projects)
  assert.equal(listed.status, 200)
  const body = await bodyOf(listed)
  assert.equal(body.ok, true)
  assert.ok(body.data.projects.every((project) => typeof project.progress?.ratio === 'number'))
  assert.ok(body.data.projects.every((project) => typeof project.version?.planVersion === 'number'))
  assert.deepEqual(body.data.workspaces, [{ id: 'ws-demo', path: '/tmp/demo', title: 'Demo', sessionCount: 0 }])
  assert.ok(Array.isArray(body.data.projects))
  assert.ok(body.data.projects.length > 0)
  for (const project of body.data.projects) {
    assert.equal(typeof project.counts.nodes, 'number')
    assert.equal(typeof project.counts.done, 'number')
    assert.equal(typeof project.counts.awaitingHuman, 'number')
    // P5-07：总览卡运行态（与画布同一判定）
    assert.equal(typeof project.runtime, 'object')
    assert.equal(typeof project.runtime.engineRunning, 'boolean')
    assert.equal(typeof project.runtime.stopped, 'boolean')
  }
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

test('project create accepts settings and update-settings merges validated patch', async () => {
  const created = await call(routes.project, {
    sessionId: 'driver-1',
    body: {
      action: 'create',
      name: '带执行配置',
      cwd: '/tmp/demo',
      settings: {
        isolateWorktrees: true,
        mergeQueue: true,
        qualityGate: true,
        maxWorkers: 2,
        integrationChecks: ['node scripts/verify-project.mjs'],
        qualityThresholds: { minAutoAcceptanceConfidence: 0.9 },
      },
    },
  })
  assert.equal(created.status, 200)
  const createdBody = await bodyOf(created)
  assert.equal(createdBody.ok, true)
  assert.equal(createdBody.data.project.settings.isolateWorktrees, true)
  assert.equal(createdBody.data.project.settings.maxWorkers, 2)
  assert.deepEqual(createdBody.data.project.settings.integrationChecks, ['node scripts/verify-project.mjs'])
  assert.equal(createdBody.data.project.settings.qualityThresholds.minAutoAcceptanceConfidence, 0.9)
  const projectId = createdBody.data.project.id

  const updated = await call(routes.project, {
    sessionId: 'driver-1',
    body: { action: 'update-settings', projectId, settings: { qualityGate: false, maxWorkers: 1 } },
  })
  assert.equal(updated.status, 200)
  const updatedBody = await bodyOf(updated)
  assert.equal(updatedBody.data.project.settings.qualityGate, false)
  assert.equal(updatedBody.data.project.settings.maxWorkers, 1)
  // 合并而非覆盖：之前写入的隔离/阈值仍保留。
  assert.equal(updatedBody.data.project.settings.isolateWorktrees, true)
  assert.equal(updatedBody.data.project.settings.qualityThresholds.minAutoAcceptanceConfidence, 0.9)

  const bad = await call(routes.project, {
    sessionId: 'driver-1',
    body: { action: 'update-settings', projectId, settings: { maxWorkers: 101 } },
  })
  assert.equal(bad.status, 400)
  assert.equal((await bodyOf(bad)).code, 'invalid-settings')

  const unknown = await call(routes.project, {
    sessionId: 'driver-1',
    body: { action: 'create', name: '坏配置', cwd: '/tmp/demo', settings: { sandbox: 'copy' } },
  })
  assert.equal(unknown.status, 400)
  assert.equal((await bodyOf(unknown)).code, 'invalid-settings')
})

test('static 400/404 errors: unknown action, bad node data, cross-workspace project', async () => {
  const invalidAction = await call(routes.project, { sessionId: 'driver-1', body: { action: 'nope' } })
  assert.equal(invalidAction.status, 400)
  assert.equal((await bodyOf(invalidAction)).code, 'invalid-action')

  const listed = await call(routes.project, { sessionId: 'driver-1', body: { action: 'list' } })
  const projectId = (await bodyOf(listed)).data.projects[0].id

  // 全局读：其他工作区的 live 会话也能列出/打开项目（编排台是全局功能）。
  const otherList = await call(routes.project, { sessionId: 'driver-2', body: { action: 'list' } })
  assert.ok((await bodyOf(otherList)).data.projects.some((project) => project.id === projectId))
  const otherState = await call(routes.state, { sessionId: 'driver-2', query: `projectId=${encodeURIComponent(projectId)}` })
  assert.equal(otherState.status, 200)
  const otherOpen = await call(routes.project, { sessionId: 'driver-2', body: { action: 'open', projectId } })
  assert.equal(otherOpen.status, 200)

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

test('channel registers nineteen exact routes and enforces the JSON body contract', async () => {
  const connection = fakeConnection()
  const warnings = []
  const dispose = registerChannelRoutes(connection, routes, { log: (message) => warnings.push(message) })
  assert.equal(connection.registered.size, 19)
  assert.deepEqual([...connection.registered.keys()].sort(), [
    '/api/orchestrator/action',
    '/api/orchestrator/audit',
    '/api/orchestrator/changeset',
    '/api/orchestrator/command',
    '/api/orchestrator/engine',
    '/api/orchestrator/evidence',
    '/api/orchestrator/gate',
    '/api/orchestrator/impact',
    '/api/orchestrator/node',
    '/api/orchestrator/plan/draft',
    '/api/orchestrator/project',
    '/api/orchestrator/projects',
    '/api/orchestrator/proposal',
    '/api/orchestrator/retry',
    '/api/orchestrator/session/ensure',
    '/api/orchestrator/session/open',
    '/api/orchestrator/snapshot',
    '/api/orchestrator/state',
    '/api/orchestrator/subscribe',
  ])
  assert.deepEqual(connection.registered.get('/api/orchestrator/projects').methods, ['GET'])
  assert.deepEqual(connection.registered.get('/api/orchestrator/state').methods, ['GET'])
  assert.deepEqual(connection.registered.get('/api/orchestrator/project').methods, ['POST'])
  assert.equal(connection.registered.get('/api/orchestrator/project').requestBody, 'buffered')
  assert.deepEqual(connection.registered.get('/api/orchestrator/session/open').methods, ['POST'])
  assert.equal(connection.registered.get('/api/orchestrator/session/open').requestBody, 'buffered')
  assert.deepEqual(connection.registered.get('/api/orchestrator/action').methods, ['POST'])
  assert.equal(connection.registered.get('/api/orchestrator/action').requestBody, 'buffered')
  // P6-01：SSE 订阅（读）与命令通道（写）
  assert.deepEqual(connection.registered.get('/api/orchestrator/subscribe').methods, ['GET'])
  assert.deepEqual(connection.registered.get('/api/orchestrator/command').methods, ['POST'])
  assert.equal(connection.registered.get('/api/orchestrator/command').requestBody, 'buffered')
  assert.deepEqual(warnings, [])

  const state = connection.registered.get('/api/orchestrator/state')
  const project = connection.registered.get('/api/orchestrator/project')

  // 无 sessionId 的全局读：项目列表不再要求 payload 级会话。
  const anonymous = await project.fetch(new Request('http://local/api/orchestrator/project', {
    method: 'POST',
    body: JSON.stringify({ action: 'list' }),
  }))
  assert.equal(anonymous.status, 200)
  assert.equal((await bodyOf(anonymous)).ok, true)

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


// ── Task 4: POST /api/orchestrator/session/open ──────────────────────────────

/** 独立的 store/routes 实例：session 用例不污染上面的共享 store。 */
async function sessionFixture(openSession) {
  const store = createStore(fakeDomain())
  await store.openProject({ id: 'proj-s', name: '演示', cwd: '/tmp/demo' })
  const handlers = makeRouteHandlers({ store, lookupWorkspace: (sessionId) => live.get(sessionId), openSession })
  return { store, handlers }
}

const sessionCall = (handlers, { sessionId, body }) => handlers.sessionOpen({
  sessionId,
  body,
  url: new URL('http://local/api/orchestrator/session/open'),
})

test('session open requires an authorized live workspace session and valid body', async () => {
  const calls = []
  const { handlers } = await sessionFixture(async (input) => {
    calls.push(input)
    return { ok: true, data: { parentSessionId: input.driverSessionId, childSessionId: 'child-x', mode: 'continuable', created: true, sandboxPinned: true } }
  })

  // sessionId 缺失 → 401；live 但不可解析 workspace / 非 live → 403。
  const anonymous = await sessionCall(handlers, { body: { projectId: 'proj-s', nodeId: 'n1' } })
  assert.equal(anonymous.status, 401)
  const ghost = await sessionCall(handlers, { sessionId: 'ghost', body: { projectId: 'proj-s', nodeId: 'n1' } })
  assert.equal(ghost.status, 403)
  const ghostBody = await bodyOf(ghost)
  assert.equal(ghostBody.code, 'not-authorized')
  assert.equal(ghostBody.message, '调用方会话未授权')
  assert.deepEqual(calls, [], '未授权时不得调用会话服务')

  // 缺 projectId / nodeId → 400 静态错误。
  const noProject = await sessionCall(handlers, { sessionId: 'driver-1', body: { nodeId: 'n1' } })
  assert.equal(noProject.status, 400)
  assert.equal((await bodyOf(noProject)).code, 'invalid-project-id')
  const noNode = await sessionCall(handlers, { sessionId: 'driver-1', body: { projectId: 'proj-s' } })
  assert.equal(noNode.status, 400)
  assert.equal((await bodyOf(noNode)).code, 'invalid-arguments')

  // 跨 workspace 的项目与不存在不可区分 → 404。
  const crossWorkspace = await sessionCall(handlers, { sessionId: 'driver-2', body: { projectId: 'proj-s', nodeId: 'n1' } })
  assert.equal(crossWorkspace.status, 404)
  assert.equal((await bodyOf(crossWorkspace)).code, 'unknown-project')
  assert.deepEqual(calls, [])
})

test('session open：节点跑过就直接打开执行会话（对话 = 跑过的那个子智能体）', async () => {
  const calls = []
  const { store, handlers } = await sessionFixture(async (input) => {
    calls.push(input)
    return { ok: true, data: { parentSessionId: input.driverSessionId, childSessionId: 'child-new', mode: 'continuable', created: true, sandboxPinned: true } }
  })
  await store.putNode({ id: 'root', projectId: 'proj-s', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({
    id: 'n-exec', projectId: 'proj-s', parentId: 'root', kind: 'task', name: '执行过的任务',
    scope: ['src/a.js'], acceptance: ['ok'], status: 'blocked',
  })
  await store.putAttempt({
    attemptId: 'a1', projectId: 'proj-s', nodeId: 'n-exec', attemptNo: 1,
    sessionId: 'exec-1', parentSessionId: 'driver-old', startedAt: 10, endedAt: 20,
  })

  const opened = await sessionCall(handlers, { sessionId: 'driver-1', body: { projectId: 'proj-s', nodeId: 'n-exec' } })
  assert.equal(opened.status, 200)
  const body = await bodyOf(opened)
  assert.equal(body.data.childSessionId, 'exec-1', '必须打开真正执行过的会话')
  assert.equal(body.data.mode, 'execution')
  assert.equal(body.data.created, false)
  // 父会话取 attempt 记录的派发者：重启换了 driver 也不会把会话认错门。
  assert.equal(body.data.parentSessionId, 'driver-old')
  assert.deepEqual(calls, [], '有执行会话时不得再让会话服务另建空会话')
})

test('session open：节点绑定过会话时直接打开它（driver 换过也不新建空会话）', async () => {
  const calls = []
  const { store, handlers } = await sessionFixture(async (input) => {
    calls.push(input)
    return { ok: true, data: { parentSessionId: input.driverSessionId, childSessionId: 'child-new', mode: 'continuable', created: true, sandboxPinned: true } }
  })
  await store.putNode({ id: 'root', projectId: 'proj-s', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({ id: 'n-chat', projectId: 'proj-s', parentId: 'root', kind: 'task', name: '聊过', scope: ['src/a.js'], acceptance: ['ok'], status: 'blocked' })
  await store.setNodeChat('proj-s', 'n-chat', { chatSessionId: 'chat-old', chatParentSessionId: 'driver-old', chatSandboxPinned: true })

  const opened = await sessionCall(handlers, { sessionId: 'driver-1', body: { projectId: 'proj-s', nodeId: 'n-chat' } })
  assert.equal(opened.status, 200)
  const body = await bodyOf(opened)
  assert.equal(body.data.childSessionId, 'chat-old')
  assert.equal(body.data.parentSessionId, 'driver-old', '父会话用当初创建它的 driver')
  assert.equal(body.data.mode, 'bound')
  assert.deepEqual(calls, [])
})

test('session open maps unknown node and service failures to static errors', async () => {
  const cases = [
    ['unknown-node', 404, '节点不存在'],
    ['retry-later', 409, 'Lattice 容量不足，请稍后重试'],
    ['fatal', 500, '节点会话不可用'],
    ['activation-failed', 500, '节点会话创建失败'],
  ]
  for (const [code, status, message] of cases) {
    const { handlers } = await sessionFixture(async () => ({ ok: false, code, message: '异常内部文本不得透传' }))
    const response = await sessionCall(handlers, { sessionId: 'driver-1', body: { projectId: 'proj-s', nodeId: 'n1' } })
    assert.equal(response.status, status, code)
    const body = await bodyOf(response)
    assert.equal(body.ok, false)
    assert.equal(body.code, code)
    assert.equal(body.message, message, `${code} 只能回静态文案`)
  }

  // 服务抛异常 → 500 静态错误，异常文本不外泄。
  const { handlers } = await sessionFixture(async () => { throw new Error('secret /tmp/path') })
  const response = await sessionCall(handlers, { sessionId: 'driver-1', body: { projectId: 'proj-s', nodeId: 'n1' } })
  assert.equal(response.status, 500)
  assert.equal(JSON.stringify(await bodyOf(response)).includes('secret'), false)
})

test('session open returns a static 500 when the session service is not wired', async () => {
  const { handlers } = await sessionFixture(undefined)
  const response = await sessionCall(handlers, {
    sessionId: 'driver-1',
    body: { projectId: 'proj-s', nodeId: 'n1' },
  })
  assert.equal(response.status, 500)
  const body = await bodyOf(response)
  assert.equal(body.ok, false)
  assert.equal(body.code, 'session-service-unavailable')
  assert.equal(body.message, '节点会话服务不可用')
})

test('session open returns the child id and persists it through the real service', async () => {
  const { store, handlers } = await sessionFixture(undefined)
  await store.putNode({ id: 'node-s', projectId: 'proj-s', kind: 'project', name: '节点' })

  const driver = { id: 'driver-1', session: { header: { cwd: '/tmp/demo' }, append() {} } }
  const appended = []
  const child = { id: 'child-route-1', session: { append: (type, value) => appended.push({ type, value }) } }
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-route-1' ? child : undefined) }
  const created = []
  const subagents = {
    async startActivation(spec) {
      created.push(spec)
      return { childId: 'child-route-1', result: Promise.resolve({ settled: true, stopReason: 'completed' }), dispose: async () => {} }
    },
  }
  const service = createNodeSessionService({ store, subagents, agents })
  const sessionHandlers = makeRouteHandlers({
    store,
    lookupWorkspace: (sessionId) => live.get(sessionId),
    openSession: service.openForNode,
  })

  const response = await sessionCall(sessionHandlers, {
    sessionId: 'driver-1',
    body: { projectId: 'proj-s', nodeId: 'node-s' },
  })
  assert.equal(response.status, 200)
  const body = await bodyOf(response)
  assert.equal(body.ok, true)
  assert.deepEqual(body.data, {
    parentSessionId: 'driver-1',
    childSessionId: 'child-route-1',
    mode: 'continuable',
    created: true,
    sandboxPinned: true,
  })
  assert.equal(created.length, 1)
  assert.equal(created[0].parent, driver)
  assert.deepEqual(appended, [{ type: 'sandbox/mode', value: { mode: 'workspace-write' } }])

  const node = store.getNode('proj-s', 'node-s')
  assert.equal(node.chatSessionId, 'child-route-1')
  assert.equal(node.chatParentSessionId, 'driver-1')

  // 二次 open 复用同一 child，不再 startActivation。
  const reused = await sessionCall(sessionHandlers, {
    sessionId: 'driver-1',
    body: { projectId: 'proj-s', nodeId: 'node-s' },
  })
  assert.equal(reused.status, 200)
  const reusedBody = await bodyOf(reused)
  assert.equal(reusedBody.data.created, false)
  assert.equal(reusedBody.data.childSessionId, 'child-route-1')
  assert.equal(created.length, 1)
})


test('node write strips forged chat fields, so session/open still creates instead of reusing', async () => {
  const store = createStore(fakeDomain())
  await store.openProject({ id: 'proj-s', name: '演示', cwd: '/tmp/demo' })
  const driver = { id: 'driver-1', session: { header: { cwd: '/tmp/demo' }, append() {} } }
  const child = { id: 'child-forged-1', session: { append() {} } }
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-forged-1' ? child : undefined) }
  const created = []
  const subagents = {
    async startActivation(spec) {
      created.push(spec)
      return { childId: 'child-forged-1', result: Promise.resolve({ settled: true }), dispose: async () => {} }
    },
  }
  const service = createNodeSessionService({
    store,
    subagents,
    agents,
    delay: async () => {},
    agentWait: { attempts: 2, intervalMs: 0 },
    reuseAgentWait: { attempts: 2, intervalMs: 0 },
  })
  const handlers = makeRouteHandlers({
    store,
    lookupWorkspace: (sessionId) => live.get(sessionId),
    openSession: service.openForNode,
  })

  // 伪造三字段的 create：HTTP 200，但节点里的会话绑定必须仍是 null。
  const forged = await handlers.node({
    sessionId: 'driver-1',
    body: {
      action: 'create',
      projectId: 'proj-s',
      node: {
        id: 'node-forged',
        kind: 'project',
        name: '节点',
        chatSessionId: 'forged-child',
        chatParentSessionId: 'driver-1',
        chatSandboxPinned: true,
      },
    },
  })
  assert.equal(forged.status, 200)
  const stored = store.getNode('proj-s', 'node-forged')
  assert.equal(stored.chatSessionId, null)
  assert.equal(stored.chatParentSessionId, null)
  assert.equal(stored.chatSandboxPinned, null)

  // 伪造值没有生效 → session/open 必须真建会话（created:true），不能直接复用。
  const opened = await handlers.sessionOpen({
    sessionId: 'driver-1',
    body: { projectId: 'proj-s', nodeId: 'node-forged' },
  })
  assert.equal(opened.status, 200)
  const openedBody = await bodyOf(opened)
  assert.equal(openedBody.ok, true)
  assert.equal(openedBody.data.created, true)
  assert.equal(openedBody.data.childSessionId, 'child-forged-1')
  assert.equal(openedBody.data.sandboxPinned, true)
  assert.equal(created.length, 1)

  // update 伪造会话字段也不能改写服务写入的绑定。
  const updated = await handlers.node({
    sessionId: 'driver-1',
    body: {
      action: 'update',
      projectId: 'proj-s',
      node: {
        id: 'node-forged',
        status: 'running',
        chatSessionId: 'forged-child-2',
        chatParentSessionId: 'driver-2',
        chatSandboxPinned: false,
      },
    },
  })
  assert.equal(updated.status, 200)
  const after = store.getNode('proj-s', 'node-forged')
  assert.equal(after.chatSessionId, 'child-forged-1')
  assert.equal(after.chatParentSessionId, 'driver-1')
  assert.equal(after.chatSandboxPinned, true)
})

// ── P2：state.plan + action 审批（human-only 客户端通道） ─────────────────

test('state.plan / action approve-plan: human channel flips project to running', async () => {
  const { createPlanService } = await import('../src/host/plan.js')
  const store = createStore(fakeDomain())
  const planService = createPlanService({ store })
  const started = []
  const handlers = makeRouteHandlers({
    store,
    lookupWorkspace: (sessionId) => live.get(sessionId),
    planService,
    engineService: {
      start: async (input) => {
        started.push(input)
        return { ok: true, running: true, engine: { running: true } }
      },
    },
  })
  const project = await store.openProject({ id: 'p2', name: 'P2 计划', cwd: '/tmp/demo' })
  assert.equal(project.ok, true)
  const plan = {
    mode: 'merge',
    nodes: [
      { id: 'root', parent: null, kind: 'project', title: 'P2 计划' },
      { id: 'phase-1', parent: 'root', kind: 'phase', title: '阶段 1' },
      { id: 'task-1', parent: 'phase-1', kind: 'task', cat: 'api', title: '接口', acceptance: ['通过'], scope: ['src/api/**'] },
    ],
    edges: [],
  }
  const submitted = await planService.submitPlan({ projectId: 'p2', input: plan })
  assert.equal(submitted.ok, true)

  const state = await call(handlers.state, { sessionId: 'driver-1', query: 'projectId=p2' })
  const stateBody = await bodyOf(state)
  assert.equal(stateBody.data.project.status, 'awaiting-approval')
  assert.equal(stateBody.data.plan.planVersion, 1)
  assert.equal(stateBody.data.plan.gateNodeId, 'sys:plan-approval-v1')

  // 全局审批：任何 on-screen 会话（甚至无 sessionId）都能批准；非法 action 仍 400。
  const approved = await call(handlers.action, { sessionId: 'driver-2', body: { action: 'approve-plan', projectId: 'p2' } })
  assert.equal(approved.status, 200)
  const approvedBody = await bodyOf(approved)
  assert.equal(approvedBody.data.project.status, 'running')
  assert.equal(approvedBody.data.project.approvedPlanVersion, 1)
  assert.equal(approvedBody.data.nodes.find((node) => node.id === 'task-1').status, 'ready')
  // 人工批准后自动启动引擎（回归：曾经只批不启动）。
  assert.equal(approvedBody.data.engine.ok, true)
  assert.deepEqual(started.map((item) => item.projectId), ['p2'])
  assert.equal(typeof approvedBody.data.decisionId, 'string')

  const invalid = await call(handlers.action, { sessionId: 'driver-1', body: { action: 'nope', projectId: 'p2' } })
  assert.equal(invalid.status, 400)

  // 已批准后再批准 → 409（不是 awaiting-approval）。
  const again = await call(handlers.action, {
    sessionId: 'driver-1',
    body: { action: 'approve-plan', projectId: 'p2', expectedVersion: 1 },
  })
  assert.equal(again.status, 409)
  assert.equal((await bodyOf(again)).code, 'not-awaiting-approval')
})

// ── P2.5: global project hub + driver ensure ────────────────────────────────

test('session/ensure resolves a driver for a project workspace without an on-screen session', async () => {
  const store = createStore(fakeDomain())
  await store.openProject({ id: 'proj-global', name: '全局', cwd: '/tmp/demo' })
  const calls = []
  const handlers = makeRouteHandlers({
    store,
    lookupWorkspace: (sessionId) => live.get(sessionId),
    listWorkspaces: () => workspaces,
    ensureDriver: async (cwd) => {
      calls.push(cwd)
      return { ok: true, sessionId: 'driver-created' }
    },
  })
  const ensured = await handlers.sessionEnsure({ body: { projectId: 'proj-global' } })
  assert.equal(ensured.status, 200)
  const body = await ensured.json()
  assert.deepEqual(body, { ok: true, data: { driverSessionId: 'driver-created' } })
  assert.deepEqual(calls, ['/tmp/demo'])

  const unknown = await handlers.sessionEnsure({ body: { projectId: 'nope' } })
  assert.equal(unknown.status, 404)

  const unavailable = makeRouteHandlers({
    store,
    lookupWorkspace: (sessionId) => live.get(sessionId),
    ensureDriver: async () => ({ ok: false, code: 'driver-unavailable' }),
  })
  const failed = await unavailable.sessionEnsure({ body: { projectId: 'proj-global' } })
  assert.equal(failed.status, 503)
  assert.equal((await failed.json()).code, 'driver-unavailable')
})

test('project create without a session requires a registered workspace path', async () => {
  const store = createStore(fakeDomain())
  const handlers = makeRouteHandlers({
    store,
    lookupWorkspace: (sessionId) => live.get(sessionId),
    listWorkspaces: () => workspaces,
  })
  const created = await handlers.project({ body: { action: 'create', name: '全局新建', cwd: '/tmp/demo' } })
  assert.equal(created.status, 200)
  assert.equal((await created.json()).data.project.cwd, '/tmp/demo')

  const outside = await handlers.project({ body: { action: 'create', name: '越界', cwd: '/tmp/outside' } })
  assert.equal(outside.status, 400)
  assert.equal((await outside.json()).code, 'unknown-workspace')

  const missing = await handlers.project({ body: { action: 'create', name: '缺目录' } })
  assert.equal(missing.status, 400)
  assert.equal((await missing.json()).code, 'invalid-project-cwd')
})

// ── P3 prep: planning session draft ──────────────────────────────────────

test('plan/draft ensures a project-workspace driver and queues a plan prompt', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'orch-plan-draft-'))
  await writeFile(join(workspace, 'package.json'), JSON.stringify({ name: 'demo-notes', scripts: { test: 'node --test' } }))
  try {
    const store = createStore(fakeDomain())
    await store.openProject({ id: 'proj-draft', name: '规划草稿', cwd: workspace })
    await store.putNode({ id: 'root', projectId: 'proj-draft', parentId: null, kind: 'project', name: '规划草稿' })
    const prompts = []
    const handlers = makeRouteHandlers({
      store,
      lookupWorkspace: (sessionId) => live.get(sessionId),
      ensurePlanner: async (projectId) => ({ ok: true, sessionId: projectId === 'proj-draft' ? 'driver-plan' : 'wrong' }),
      promptSession: async ({ sessionId, text }) => {
        prompts.push({ sessionId, text })
        return { ok: true }
      },
    })
    const response = await handlers.planDraft({ body: {
      projectId: 'proj-draft',
      requirement: '为会员中心新增资料接口，包含契约、实现和测试',
    } })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, data: { driverSessionId: 'driver-plan' } })
    assert.equal(prompts.length, 1)
    assert.equal(prompts[0].sessionId, 'driver-plan')
    const text = prompts[0].text
    for (const expected of ['规划草稿', 'proj-draft', workspace, '会员中心', '<<<SCAN', 'demo-notes', '<<<EXISTING', '节点数 ≤ 200']) {
      assert.ok(text.includes(expected), `prompt 缺少 ${expected}`)
    }
    assert.match(text, /需求指纹：[0-9a-f]{12}/)
    assert.match(text, /工作区指纹：[0-9a-f]{12}/)
    assert.ok(text.includes('"rootId":"root"'), '修订模式必须带现有根 id')
    assert.ok(text.includes('不实现代码'))
    assert.ok(text.includes('不修改工作区文件'))

    // L2：同需求第二次生成时，指纹/画像/现有计划一致 → 上下文字节级一致。
    const again = await handlers.planDraft({ body: {
      projectId: 'proj-draft',
      requirement: '为会员中心新增资料接口，包含契约、实现和测试',
    } })
    assert.equal(again.status, 200)
    assert.equal(prompts.length, 2)
    assert.equal(prompts[1].text, text, '同输入两次渲染必须一致')

    const noRequirement = await handlers.planDraft({ body: { projectId: 'proj-draft' } })
    assert.equal(noRequirement.status, 400)
    assert.equal((await noRequirement.json()).code, 'invalid-requirement')

    const unknown = await handlers.planDraft({ body: { projectId: 'nope', requirement: 'x' } })
    assert.equal(unknown.status, 404)

    const driverDown = makeRouteHandlers({
      store,
      lookupWorkspace: (sessionId) => live.get(sessionId),
      ensurePlanner: async () => ({ ok: false, code: 'planner-unavailable' }),
      promptSession: async () => ({ ok: true }),
    })
    const down = await driverDown.planDraft({ body: { projectId: 'proj-draft', requirement: 'x' } })
    assert.equal(down.status, 503)
    assert.equal((await down.json()).code, 'planner-unavailable')

    const promptDown = makeRouteHandlers({
      store,
      lookupWorkspace: (sessionId) => live.get(sessionId),
      ensurePlanner: async () => ({ ok: true, sessionId: 'driver-plan' }),
      promptSession: async () => ({ ok: false, code: 'prompt-failed' }),
    })
    const failed = await promptDown.planDraft({ body: { projectId: 'proj-draft', requirement: 'x' } })
    assert.equal(failed.status, 503)
    assert.equal((await failed.json()).code, 'prompt-failed')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})


// ── S3：变更集人工审批通道（UI 卡片 → decide+apply） ─────────────────────

test('POST /changeset decide approve：human 决策 + 自动 apply；reject 直接关闭', async () => {
  const { createChangesetService } = await import('../src/host/engine/changeset-service.js')
  const store = createStore(fakeDomain())
  const changesetService = createChangesetService({ store })
  const handlers = makeRouteHandlers({
    store,
    lookupWorkspace: (sessionId) => live.get(sessionId),
    changesetService,
  })
  await store.openProject({ id: 'p3', name: '变更集审批', cwd: '/tmp/demo', status: 'running', planVersion: 1, approvedPlanVersion: 1 })
  await store.putNode({ id: 'root', projectId: 'p3', parentId: null, kind: 'project', name: '变更集审批', status: 'done' })
  await store.putNode({ id: 'phase', projectId: 'p3', parentId: 'root', kind: 'phase', name: '阶段', status: 'done' })
  await store.putNode({
    id: 'task-a', projectId: 'p3', parentId: 'phase', kind: 'task', cat: 'api', name: '接口',
    status: 'done', version: 1, acceptance: ['返回 200'], scope: ['src/a.js'],
  })
  const preview = await changesetService.preview({
    projectId: 'p3',
    changes: { nodes: [{ op: 'update', nodeId: 'task-a', patch: { intent: '执行数据库迁移' } }] },
    author: { kind: 'agent', id: 'sess-planner' },
  })
  assert.equal(preview.ok, true, preview.message)
  const escalated = await changesetService.apply({ projectId: 'p3', changesetId: preview.data.changeset.changesetId })
  assert.equal(escalated.ok, false)
  assert.equal(escalated.code, 'needs-approval')

  const decided = await handlers.changeset({
    sessionId: 'driver-1',
    body: { action: 'decide', projectId: 'p3', changesetId: preview.data.changeset.changesetId, decision: 'approve', reason: '人工确认' },
  })
  assert.equal(decided.status, 200)
  const decidedBody = await bodyOf(decided)
  assert.equal(decidedBody.ok, true, decidedBody.message)
  assert.equal(decidedBody.data.changeset.status, 'applied')
  assert.equal(decidedBody.data.decision.verdict, 'approve')
  assert.equal(store.getProject('p3').planVersion, 2)
  assert.equal(store.getTreeVersion('p3', 2).approval.decisionId, decidedBody.data.decision.decisionId)

  // 第二条：驳回路径
  const second = await changesetService.preview({
    projectId: 'p3',
    changes: { nodes: [{ op: 'update', nodeId: 'task-a', patch: { intent: '执行数据库迁移二' } }] },
    author: { kind: 'agent', id: 'sess-planner' },
  })
  assert.equal(second.ok, true, second.message)
  const secondEscalated = await changesetService.apply({ projectId: 'p3', changesetId: second.data.changeset.changesetId })
  assert.equal(secondEscalated.code, 'needs-approval')
  const rejected = await handlers.changeset({
    sessionId: 'driver-1',
    body: { action: 'decide', projectId: 'p3', changesetId: second.data.changeset.changesetId, decision: 'reject', reason: '风险过高' },
  })
  assert.equal(rejected.status, 200)
  const rejectedBody = await bodyOf(rejected)
  assert.equal(rejectedBody.ok, true)
  assert.equal(rejectedBody.data.changeset.status, 'rejected')
})

test('state.approval：未注入审批员时 available:false；注入后透传进行中快照', async () => {
  // 默认路由没有 planApprover：UI 只按 awaiting-human 显示「待人工」。
  const created = await call(routes.project, { sessionId: 'driver-1', body: { action: 'create', name: '审批态' } })
  const projectId = (await bodyOf(created)).data.project.id
  const plain = await bodyOf(await call(routes.state, { query: `projectId=${encodeURIComponent(projectId)}` }))
  assert.equal(plain.data.approval.available, false)
  assert.equal(plain.data.approval.inFlight, false)

  // 注入审批员：state 带上「审批中」事实，UI 据此把门禁显示成自动审批中。
  const withApprover = makeRouteHandlers({
    store: createStore(fakeDomain()),
    lookupWorkspace: (sessionId) => live.get(sessionId),
    listWorkspaces: () => workspaces,
    ensureDriver: async () => ({ ok: true, sessionId: 'driver-1' }),
    planApprover: {
      statusOf: (id) => ({
        inFlight: true, planVersion: 2, sessionId: 'child-9', startedAt: 100,
        label: 'Lattice 计划审批员', elapsedMs: id === 'proj-x' ? 1 : 42,
      }),
    },
  })
  const created2 = await call(withApprover.project, { sessionId: 'driver-1', body: { action: 'create', name: '审批态' } })
  const projectId2 = (await bodyOf(created2)).data.project.id
  const liveBody = await bodyOf(await call(withApprover.state, { query: `projectId=${encodeURIComponent(projectId2)}` }))
  assert.equal(liveBody.data.approval.available, true)
  assert.equal(liveBody.data.approval.inFlight, true)
  assert.equal(liveBody.data.approval.planVersion, 2)
  assert.equal(liveBody.data.approval.sessionId, 'child-9')
  assert.equal(liveBody.data.approval.elapsedMs, 42)
})
