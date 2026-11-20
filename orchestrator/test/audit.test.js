import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createHub } from '../src/host/pubsub.js'
import { makeRouteHandlers } from '../src/host/routes.js'
import { createAuditLog, withAuditStore, boundedDetail } from '../src/host/audit.js'
import { createFileAudit, projectFolderOf, logTypeOf, dateOf } from '../src/host/audit-files.js'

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

const record = (over = {}) => ({
  actor: { kind: 'user', id: 'session:abc' },
  action: 'command:approve-plan',
  source: 'command',
  projectId: 'p1',
  target: null,
  detail: null,
  result: { ok: true },
  ...over,
})

test('audit store：追加/列表/上限淘汰/项目隔离', async () => {
  const store = createStore(fakeDomain(), { auditLimit: 3 })
  for (let index = 0; index < 5; index += 1) {
    const result = await store.appendAudit({ at: 1000 + index, action: `a${index}`, actor: { kind: 'user' }, source: 'ui', projectId: 'p1' })
    assert.equal(result.ok, true)
  }
  const entries = store.listAudit('p1')
  assert.equal(entries.length, 3, '应淘汰最旧记录')
  assert.deepEqual(entries.map(entry => entry.action), ['a4', 'a3', 'a2'])
  await store.appendAudit({ at: 2000, action: 'g1', actor: { kind: 'system' }, source: 'system', projectId: null })
  assert.equal(store.listAudit('p1').length, 3, '全局日志不混入项目')
  assert.equal(store.listAudit(null).length, 1)
})

test('audit：createAuditLog 落存储 + 文件日志（项目/日期/类型）', async () => {
  const store = createStore(fakeDomain())
  const written = []
  const fileLog = { append: async (entry) => { written.push(entry); return { ok: true } } }
  const audit = createAuditLog({ store, fileLog, now: () => 1795190000000 })
  await audit.record({ actor: { kind: 'engine' }, action: 'engine:transition', source: 'engine', projectId: 'p1', detail: { to: 'done' } })
  await audit.record({ actor: { kind: 'user' }, action: 'ui:canvas:gridBtn', source: 'ui', projectId: 'p1' })
  const entries = store.listAudit('p1', { limit: 10 })
  assert.equal(entries.length, 2)
  assert.equal(written.length, 2, '文件日志同步写入')
  assert.equal(written[0].action, 'engine:transition')
})

test('withAuditStore：写成功/失败都记录，且带 projectId/target', async () => {
  const store = createStore(fakeDomain())
  await store.openProject({ id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running' })
  const audit = { record: async (entry) => { events.push(entry) } }
  const events = []
  const wrapped = withAuditStore(store, audit, { actor: { kind: 'engine' }, source: 'engine' })
  await wrapped.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '根' })
  assert.equal(events.length, 1)
  assert.equal(events[0].action, 'engine:putNode')
  assert.equal(events[0].projectId, 'p1')
  await wrapped.transition('p1', 'root', { to: 'ready', event: 'advance' })
  assert.equal(events[1].target.nodeId, 'root')
})

test('audit-files：项目/日期/类型路径 + 类型归类', async () => {
  assert.equal(projectFolderOf('proj-abcdef123456', 'UX验收'), 'UX验收-abcdef123456')
  assert.equal(projectFolderOf('proj-x', ''), 'proj-x-x'.replace('proj-x-x', 'proj-x-x'))
  assert.equal(dateOf(new Date(2026, 10, 21, 3).getTime()), '2026-11-21')
  assert.equal(logTypeOf({ source: 'engine', actor: { kind: 'engine' } }), 'engine')
  assert.equal(logTypeOf({ source: 'tool', actor: { kind: 'agent' } }), 'agent')
  assert.equal(logTypeOf({ source: 'ui', actor: { kind: 'user' } }), 'ui')
  assert.equal(logTypeOf({ source: 'command', actor: { kind: 'user' } }), 'human')
  assert.equal(logTypeOf({ source: 'system', actor: { kind: 'system' } }), 'system')

  const files = []
  const fileAudit = createFileAudit({
    root: '/tmp/audit-root',
    projectNameOf: () => '演示项目',
    fs: {
      mkdir: async (path) => { files.push({ kind: 'mkdir', path }) },
      appendFile: async (path, line) => { files.push({ kind: 'append', path, line }) },
    },
  })
  const result = await fileAudit.append({ at: 1795190000000, actor: { kind: 'engine' }, action: 'engine:dispatch', source: 'engine', projectId: 'p1' })
  assert.equal(result.ok, true)
  assert.match(files[0].path, /^\/tmp\/audit-root\/演示项目-p1\/\d{4}-\d{2}-\d{2}$/)
  assert.match(files[1].path, /^(.*)\/(engine)\.log$/)
  assert.match(files[1].line, /"action":"engine:dispatch"/)
})

test('boundedDetail：超长截断、字符串保留、不可序列化降级', () => {
  assert.equal(boundedDetail({ a: 1 }), '{"a":1}')
  assert.ok(boundedDetail('x'.repeat(3000)).length <= 2001)
  const cyclic = {}; cyclic.self = cyclic
  assert.equal(typeof boundedDetail(cyclic), 'string')
})


test('routes：命令/画布按钮写入审计，GET /audit 可读', async () => {
  const store = createStore(fakeDomain())
  await store.openProject({ id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running' })
  const audit = createAuditLog({ store })
  const pubsub = createHub()
  const handlers = makeRouteHandlers({ store, lookupWorkspace: () => undefined, pubsub, audit })

  // 画布按钮：只记日志
  const uiCommand = await handlers.command({
    body: { clientId: 'c1', commandId: 'cmd-ui', type: 'ui-action', payload: { action: 'canvas:gridBtn', projectId: 'p1' } },
  })
  assert.equal((await uiCommand.json()).ok, true)

  // 写命令：执行 + 记日志（pubsub 未连接 → 降级响应带结果）
  const command = await handlers.command({
    body: { clientId: 'c1', commandId: 'cmd-1', type: 'project', payload: { action: 'list' } },
  })
  const accepted = await command.json()
  assert.equal(accepted.ok, true)
  assert.equal(accepted.data.delivered, false)

  // 日志写入是异步旁路（不阻塞命令响应），测试里等它落库。
  await new Promise((resolve) => setTimeout(resolve, 50))
  const read = await handlers.auditRead({ url: new URL('http://x/api/orchestrator/audit?projectId=p1&limit=10') })
  const body = await read.json()
  assert.equal(body.ok, true)
  const actions = body.data.entries.map((entry) => entry.action)
  assert.ok(actions.includes('ui:canvas:gridBtn'), `缺少画布按钮日志：${actions.join(',')}`)
  const ui = body.data.entries.find((entry) => entry.action === 'ui:canvas:gridBtn')
  assert.equal(ui.source, 'ui')
  assert.deepEqual(ui.actor, { kind: 'user' })
  // 无项目上下文的命令进全局日志（不混入项目日志）。
  const globalRead = await handlers.auditRead({ url: new URL('http://x/api/orchestrator/audit?limit=10') })
  const globalActions = (await globalRead.json()).data.entries.map((entry) => entry.action)
  assert.ok(globalActions.some((action) => action.startsWith('command:project')), `缺少命令日志：${globalActions.join(',')}`)
})
