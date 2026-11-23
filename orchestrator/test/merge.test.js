import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../src/host/store.js'
import { createMergeService, hashFileOf } from '../src/host/engine/merge.js'
import { makeEvidence } from '../src/host/engine/evidence.js'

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

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-merge-'))
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src/a.js'), 'export const a = 1\n')
  return dir
}

async function seeded(cwd) {
  const store = createStore(fakeDomain())
  await store.openProject({ id: 'p1', name: '演示', cwd, status: 'running', planVersion: 2, createdAt: 1000 })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  const putNode = await store.putNode({
    id: 'task-a', projectId: 'p1', parentId: 'root', kind: 'task', name: '接口', status: 'done',
    version: 2, acceptance: ['返回 200'], scope: ['src/a.js'],
  })
  assert.equal(putNode.ok, true, putNode.code)
  const evidence = makeEvidence({
    evidenceId: 'ev-1', projectId: 'p1', nodeId: 'task-a', kind: 'test', content: 'ok',
    nodeVersion: 2, treeVersion: 2,
  })
  assert.equal((await store.putEvidence(evidence)).ok, true)
  const audits = []
  const notices = []
  const service = createMergeService({
    store,
    audit: { record: async (input) => { audits.push(input) } },
    notifications: { notify: async (input) => { notices.push(input) } },
  })
  return { store, service, audits, notices }
}

test('hashFileOf：存在/缺失/删除标记', () => {
  const cwd = workspace()
  const present = hashFileOf(cwd, 'src/a.js')
  assert.match(present, /^[0-9a-f]{64}$/)
  assert.equal(hashFileOf(cwd, 'src/missing.js'), 'missing')
  assert.notEqual(hashFileOf(cwd, 'src/a.js'), hashFileOf(cwd, 'src/b.js'))
})

test('lockAcceptance 写锁；文件漂移 sweep 标记 stale + 证据失效 + 通知', async () => {
  const cwd = workspace()
  const { store, service, audits, notices } = await seeded(cwd)
  const locked = await service.lockAcceptance({
    projectId: 'p1', node: store.getNode('p1', 'task-a'), attemptId: 'attempt-1',
    treeVersion: 2, cwd, files: ['src/a.js'], deleted: [],
  })
  assert.ok(locked.lock)
  assert.equal(store.getAcceptanceLock('p1', 'task-a').files[0].path, 'src/a.js')
  assert.equal(store.listAcceptanceLocks('p1').length, 1)

  // 文件未变：sweep 无漂移
  assert.deepEqual((await service.sweepProject({ projectId: 'p1' })).drifted, [])
  assert.equal(store.getNode('p1', 'task-a').status, 'done')

  // 外部改动：sweep 检出 → stale + 证据失效 + 通知
  fs.writeFileSync(path.join(cwd, 'src/a.js'), 'export const a = 2\n')
  const swept = await service.sweepProject({ projectId: 'p1' })
  assert.deepEqual(swept.drifted, ['task-a'])
  assert.equal(store.getNode('p1', 'task-a').status, 'stale')
  assert.equal(store.getNode('p1', 'task-a').staleReason.code, 'merged-drift')
  assert.equal(store.getEvidence('p1', 'ev-1').status, 'stale')
  assert.equal(audits.some((item) => item.action === 'merge:drift'), true)
  assert.equal(notices[0].kind, 'node-drift')
})

test('applyIsolated：串行回写并落合并记录；冲突落 conflict', async () => {
  const cwd = workspace()
  const { store, service, audits } = await seeded(cwd)
  const calls = []
  const isolationService = {
    apply: async (input) => {
      calls.push(input)
      return { ok: true, files: ['src/a.js'], deleted: [] }
    },
  }
  const applied = await service.applyIsolated({
    projectId: 'p1', nodeId: 'task-a', attemptId: 'attempt-9', isolationService,
    prepared: { dir: '/tmp/iso' }, scope: ['src/a.js'], changedFiles: ['src/a.js'], deletedFiles: [],
  })
  assert.equal(applied.ok, true)
  assert.equal(applied.merge.status, 'applied')
  assert.equal(store.listMerges('p1').length, 1)
  assert.equal(audits.some((item) => item.action === 'merge:applied'), true)
  assert.deepEqual(calls[0].changedFiles, ['src/a.js'])

  const conflictService = { apply: async () => ({ ok: false, code: 'merge-conflict', files: ['src/a.js'] }) }
  const conflict = await service.applyIsolated({
    projectId: 'p1', nodeId: 'task-b', attemptId: 'attempt-10', isolationService: conflictService,
    prepared: { dir: '/tmp/iso' }, scope: ['src/a.js'], changedFiles: ['src/a.js'], deletedFiles: [],
  })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.merge.status, 'conflict')
  assert.deepEqual(conflict.merge.conflicts, ['src/a.js'])
})

test('recordDirect：非隔离直接写盘也落合并记录', async () => {
  const cwd = workspace()
  const { store, service } = await seeded(cwd)
  const merge = await service.recordDirect({
    projectId: 'p1', nodeId: 'task-a', attemptId: 'attempt-7', files: ['src/a.js'], deleted: [],
  })
  assert.ok(merge)
  assert.equal(merge.status, 'applied')
  assert.deepEqual(merge.files, ['src/a.js'])
  assert.equal(store.listMerges('p1').length, 1)
})

test('lockAcceptance 检出其它节点交叉漂移', async () => {
  const cwd = workspace()
  const { store, service } = await seeded(cwd)
  // 另一个 done 节点锁定了 src/a.js
  await store.putNode({ id: 'task-b', projectId: 'p1', parentId: 'root', kind: 'task', name: 'B', status: 'done', version: 1, acceptance: ['x'], scope: ['src/a.js'] })
  const lockB = await service.lockAcceptance({
    projectId: 'p1', node: store.getNode('p1', 'task-b'), attemptId: 'attempt-b', treeVersion: 2, cwd,
    files: ['src/a.js'], deleted: [],
  })
  assert.ok(lockB.lock)
  // task-a 合并后改动同一个文件：task-b 漂移 stale
  fs.writeFileSync(path.join(cwd, 'src/a.js'), 'export const a = 3\n')
  const second = await service.lockAcceptance({
    projectId: 'p1', node: store.getNode('p1', 'task-a'), attemptId: 'attempt-2', treeVersion: 2, cwd,
    files: ['src/a.js'], deleted: [],
  })
  assert.deepEqual(second.drifted, ['task-b'])
  assert.equal(store.getNode('p1', 'task-b').status, 'stale')
})


test('延迟合并队列：enqueue → processQueued 合并 + 节点/集成 checks → done + 锁', async () => {
  const cwd = workspace()
  const { store, service } = await seeded(cwd)
  // 节点进入 verifying（模拟 attempt 已 claim done、等待合并）
  await store.putNode({ ...store.getNode('p1', 'task-a'), status: 'verifying', intent: 'x' })
  await store.putAttempt({
    attemptId: 'attempt-q1', projectId: 'p1', nodeId: 'task-a', attemptNo: 1,
    trigger: 'initial', startedAt: 1000, retention: 'full',
    claim: { status: 'done', summary: '完成' },
  })
  const isoDir = path.join(cwd, 'iso')
  fs.mkdirSync(path.join(isoDir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(isoDir, 'src/a.js'), 'export const a = 9\n')
  const beforeHash = hashFileOf(cwd, 'src/a.js')
  const queued = await service.enqueue({
    projectId: 'p1', nodeId: 'task-a', attemptId: 'attempt-q1', attemptNo: 1,
    prepared: { dir: isoDir, root: cwd, files: new Map([['src/a.js', beforeHash]]) },
    scope: ['src/a.js'], changedFiles: ['src/a.js'], deletedFiles: [], workspaceDir: cwd,
    nodeVersion: 2, treeVersion: 2,
  })
  assert.equal(queued.ok, true, queued.code)
  assert.equal(store.getMerge('p1', queued.merge.mergeId).status, 'queued')

  const isolationService = {
    apply: async ({ changedFiles }) => {
      for (const relativePath of changedFiles) fs.writeFileSync(path.join(cwd, relativePath), fs.readFileSync(path.join(isoDir, relativePath)))
      return { ok: true, files: [...changedFiles], deleted: [] }
    },
    discard: async () => ({ ok: true }),
  }
  const processed = await service.processQueued({ projectId: 'p1', isolationService })
  assert.equal(processed.processed, 1)
  assert.equal(processed.results[0].status, 'applied')
  assert.equal(store.getNode('p1', 'task-a').status, 'done')
  const merge = store.listMerges('p1').find((item) => item.mergeId === queued.merge.mergeId)
  assert.equal(merge.status, 'applied')
  assert.ok(store.getAcceptanceLock('p1', 'task-a'))
  assert.equal(store.getAcceptanceLock('p1', 'task-a').files[0].hash, hashFileOf(cwd, 'src/a.js'))
  assert.equal(store.listEvidence('p1', 'task-a').length, 2) // seeded ev-1 + 合并后采集的新证据
})

test('集成检查失败：节点 blocked(integration-failed)、合并 failed', async () => {
  const cwd = workspace()
  const { store, service } = await seeded(cwd)
  await store.updateProject('p1', { settings: { integrationChecks: ['node -e "process.exit(1)"'] } })
  await store.putNode({ ...store.getNode('p1', 'task-a'), status: 'verifying' })
  await store.putAttempt({
    attemptId: 'attempt-q2', projectId: 'p1', nodeId: 'task-a', attemptNo: 1,
    trigger: 'initial', startedAt: 1000, retention: 'full', claim: { status: 'done', summary: '完成' },
  })
  const isoDir = path.join(cwd, 'iso')
  fs.mkdirSync(path.join(isoDir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(isoDir, 'src/a.js'), 'export const a = 8\n')
  await service.enqueue({
    projectId: 'p1', nodeId: 'task-a', attemptId: 'attempt-q2', attemptNo: 1,
    prepared: { dir: isoDir, root: cwd, files: new Map([['src/a.js', hashFileOf(cwd, 'src/a.js')]]) },
    scope: ['src/a.js'], changedFiles: ['src/a.js'], deletedFiles: [], workspaceDir: cwd,
    nodeVersion: 2, treeVersion: 2,
  })
  const isolationService = {
    apply: async ({ changedFiles }) => {
      for (const relativePath of changedFiles) fs.writeFileSync(path.join(cwd, relativePath), fs.readFileSync(path.join(isoDir, relativePath)))
      return { ok: true, files: [...changedFiles], deleted: [] }
    },
    discard: async () => ({ ok: true }),
  }
  const processed = await service.processQueued({ projectId: 'p1', isolationService })
  assert.equal(processed.results[0].status, 'failed')
  assert.equal(processed.results[0].code, 'integration-failed')
  assert.equal(store.getNode('p1', 'task-a').status, 'blocked')
  const merge = store.listMerges('p1')[0]
  assert.equal(merge.status, 'failed')
  assert.equal(merge.integration.code, 'integration-failed')
})


test('延迟合并队列按依赖拓扑排序（依赖方后合并）', async () => {
  const cwd = workspace()
  const { store, service } = await seeded(cwd)
  await store.putNode({ id: 'task-b', projectId: 'p1', parentId: 'root', kind: 'task', name: 'B', status: 'verifying', version: 1, acceptance: ['x'], scope: ['src/b.js'] })
  assert.equal((await store.putEdge({ id: 'e1', projectId: 'p1', from: 'task-b', to: 'task-a', type: 'depends' })).ok, true)
  await store.putNode({ ...store.getNode('p1', 'task-a'), status: 'verifying' })
  fs.writeFileSync(path.join(cwd, 'src/b.js'), 'export const b = 0\n')
  const isoA = path.join(cwd, 'iso-a'); const isoB = path.join(cwd, 'iso-b')
  for (const [dir, file, content] of [[isoA, 'src/a.js', 'a=1'], [isoB, 'src/b.js', 'b=2']]) {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
    fs.writeFileSync(path.join(dir, file), content)
  }
  const before = hashFileOf(cwd, 'src/a.js')
  const beforeB = hashFileOf(cwd, 'src/b.js')
  // 先入队 b（依赖方），再入队 a：处理顺序应为 a → b
  await service.enqueue({ projectId: 'p1', nodeId: 'task-b', attemptId: 'att-b', attemptNo: 1, prepared: { dir: isoB, root: cwd, files: new Map([['src/b.js', beforeB]]) }, scope: ['src/b.js'], changedFiles: ['src/b.js'], deletedFiles: [], workspaceDir: cwd, nodeVersion: 1, treeVersion: 2 })
  await service.enqueue({ projectId: 'p1', nodeId: 'task-a', attemptId: 'att-a', attemptNo: 1, prepared: { dir: isoA, root: cwd, files: new Map([['src/a.js', before]]) }, scope: ['src/a.js'], changedFiles: ['src/a.js'], deletedFiles: [], workspaceDir: cwd, nodeVersion: 2, treeVersion: 2 })
  const isolationService = {
    apply: async ({ prepared, changedFiles }) => {
      for (const relativePath of changedFiles) fs.writeFileSync(path.join(cwd, relativePath), fs.readFileSync(path.join(prepared.dir, relativePath)))
      return { ok: true, files: [...changedFiles], deleted: [] }
    },
    discard: async () => ({ ok: true }),
  }
  const processed = await service.processQueued({ projectId: 'p1', isolationService, limit: 2 })
  assert.deepEqual(processed.results.map((item) => item.nodeId), ['task-a', 'task-b'])
  assert.equal(store.getNode('p1', 'task-a').status, 'done')
  assert.equal(store.getNode('p1', 'task-b').status, 'done')
})
