import test from 'node:test'
import assert from 'node:assert/strict'
import { makeToolDefinitions, makeToolHandlers } from '../src/host/tools.js'
import { createStore } from '../src/host/store.js'

// 与 brief 相同的 FakeDomain（与真实 storageDomain 契约兼容：entries() 可被展开
// 成数组，put/delete 返回 Promise——store 会 await 它们）。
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

const workspace = { cwd: '/tmp/demo', sessionId: 'driver-1' }

function harness() {
  const store = createStore(fakeDomain())
  const handlers = makeToolHandlers({ store })
  return { store, handlers }
}

test('orch_project create/list/open', async () => {
  const { handlers } = harness()
  const created = await handlers.project({ action: 'create', name: '演示', cwd: '/tmp/demo' }, workspace)
  assert.equal(created.ok, true)
  assert.equal(created.data.project.name, '演示')
  assert.equal((await handlers.project({ action: 'list' }, workspace)).data.projects.length, 1)
  assert.equal((await handlers.project({ action: 'open', projectId: 'missing' }, workspace)).code, 'unknown-project')
})

test('orch_node create root then child; update; has-children; unauthorized workspace', async () => {
  const { handlers } = harness()
  await handlers.project({ action: 'create', name: '演示', cwd: '/tmp/demo' }, workspace)
  const projectId = (await handlers.project({ action: 'list' }, workspace)).data.projects[0].id
  const root = await handlers.node({
    action: 'create',
    projectId,
    node: { id: 'root', kind: 'project', name: '演示' },
  }, workspace)
  assert.equal(root.ok, true)
  const phase = await handlers.node({
    action: 'create',
    projectId,
    node: { id: 'ph', kind: 'phase', name: '阶段', parentId: 'root' },
  }, workspace)
  assert.equal(phase.ok, true)
  const updated = await handlers.node({
    action: 'update',
    projectId,
    node: { id: 'ph', kind: 'phase', name: '阶段（改）', parentId: 'root' },
  }, workspace)
  assert.equal(updated.ok, true)
  assert.equal(updated.data.node.name, '阶段（改）')
  assert.equal((await handlers.node({ action: 'delete', projectId, nodeId: 'root', cascade: false }, workspace)).code, 'has-children')

  // 归属校验：另一个工作区既看不到项目，也不能按 id 读写它。
  const other = { cwd: '/tmp/other', sessionId: 'driver-2' }
  assert.equal((await handlers.project({ action: 'list' }, other)).data.projects.length, 0)
  assert.equal((await handlers.status({ projectId }, other)).code, 'unknown-project')
  assert.equal((await handlers.node({ action: 'delete', projectId, nodeId: 'ph' }, other)).code, 'unknown-project')
})

test('tool definitions resolve the workspace from exec.agent', async () => {
  const store = createStore(fakeDomain())
  const definitions = makeToolDefinitions({
    store,
    workspaceOf: (exec) => {
      const agent = exec?.agent
      const cwd = agent?.session?.header?.cwd
      return typeof cwd === 'string' && cwd !== '' ? { cwd, sessionId: agent.id } : undefined
    },
  })
  assert.deepEqual(definitions.map((definition) => definition.name).sort(), ['orch_node', 'orch_project', 'orch_status'])
  for (const definition of definitions) {
    assert.equal(definition.parameters.additionalProperties, false)
    assert.equal(typeof definition.execute, 'function')
  }

  const project = definitions.find((definition) => definition.name === 'orch_project')
  const exec = { agent: { id: 'driver-1', session: { header: { cwd: '/tmp/demo' } } } }
  assert.equal((await project.execute({ action: 'create', name: '演示' }, exec)).ok, true)
  assert.equal((await project.execute({ action: 'list' }, exec)).data.projects.length, 1)
  // 没有调用方 agent（工具上下文缺失）时返回静态错误码，而不是抛。
  const missing = await project.execute({ action: 'list' }, {})
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'workspace-unavailable')
})
