import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createHub } from '../src/host/pubsub.js'
import { makeRouteHandlers } from '../src/host/routes.js'
import { createAuditLog, withAuditStore, boundedDetail } from '../src/host/audit.js'
import { createFileAudit, projectFolderOf, logTypeOf, dateOf, verifyAuditChain } from '../src/host/audit-files.js'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

test('audit：createAuditLog 只写文件（项目/日期/类型）', async () => {
  const written = []
  const audit = createAuditLog({ fileLog: { append: async (entry) => { written.push(entry); return { ok: true } } }, now: () => 1795190000000 })
  await audit.record({ actor: { kind: 'engine' }, action: 'engine:transition', source: 'engine', projectId: 'p1', detail: { to: 'done' } })
  await audit.record({ actor: { kind: 'user' }, action: 'ui:canvas:gridBtn', source: 'ui', projectId: 'p1' })
  assert.equal(written.length, 2)
  assert.equal(written[0].action, 'engine:transition')
  assert.equal(written[0].projectId, 'p1')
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


test('routes：命令/画布按钮写入文件审计', async () => {
  const store = createStore(fakeDomain())
  await store.openProject({ id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running' })
  const written = []
  const audit = createAuditLog({ fileLog: { append: async (entry) => { written.push(entry); return { ok: true } } } })
  const pubsub = createHub()
  const handlers = makeRouteHandlers({ store, lookupWorkspace: () => undefined, pubsub, audit })

  const uiCommand = await handlers.command({
    body: { clientId: 'c1', commandId: 'cmd-ui', type: 'ui-action', payload: { action: 'canvas:gridBtn', projectId: 'p1' } },
  })
  assert.equal((await uiCommand.json()).ok, true)

  const command = await handlers.command({
    body: { clientId: 'c1', commandId: 'cmd-1', type: 'project', payload: { action: 'open', projectId: 'p1' } },
  })
  assert.equal((await command.json()).ok, true)

  await new Promise((resolve) => setTimeout(resolve, 50))
  const actions = written.map((entry) => entry.action)
  assert.ok(actions.includes('ui:canvas:gridBtn'), `缺少画布按钮日志：${actions.join(',')}`)
  assert.ok(actions.some((action) => action.startsWith('command:project')), `缺少命令日志：${actions.join(',')}`)
  const ui = written.find((entry) => entry.action === 'ui:canvas:gridBtn')
  assert.equal(ui.source, 'ui')
  assert.deepEqual(ui.actor, { kind: 'user' })
})


test('S7 审计哈希链：逐条 prevHash/hash 串接；离线可校验；篡改可检出', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orch-audit-chain-'))
  try {
    const fileAudit = createFileAudit({ root, projectNameOf: () => '演示' })
    const first = await fileAudit.append({ at: 1795190000000, actor: { kind: 'engine' }, action: 'engine:a', source: 'engine', projectId: 'p1' })
    const second = await fileAudit.append({ at: 1795190001000, actor: { kind: 'engine' }, action: 'engine:b', source: 'engine', projectId: 'p1' })
    assert.equal(first.ok, true)
    assert.equal(second.ok, true)
    const text = await readFile(second.path, 'utf8')
    const lines = text.split('\n').filter(Boolean).map((line) => JSON.parse(line))
    assert.equal(lines.length, 2)
    assert.equal(lines[0].prevHash, '')
    assert.match(lines[0].hash, /^[0-9a-f]{64}$/)
    assert.equal(lines[1].prevHash, lines[0].hash)
    const verified = await verifyAuditChain({ root })
    assert.equal(verified.ok, true)
    assert.equal(verified.files, 1)
    assert.equal(verified.lines, 2)
    // 篡改中间字段 → hash-mismatch
    const tampered = { ...lines[0], action: 'engine:tampered' }
    await writeFile(second.path, `${JSON.stringify(tampered)}\n${JSON.stringify(lines[1])}\n`, 'utf8')
    const broken = await verifyAuditChain({ root })
    assert.equal(broken.ok, false)
    assert.equal(broken.broken[0].reason, 'hash-mismatch')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
