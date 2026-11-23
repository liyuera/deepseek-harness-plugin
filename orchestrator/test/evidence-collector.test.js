import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../src/host/store.js'
import {
  commandHashOf, depsHashOf, makeAttemptEvidence, recordAttemptEvidence, summarizeChecks,
} from '../src/host/engine/evidence-collector.js'
import { contentHashOf, evidenceIntegrity, verifyEvidenceChain } from '../src/host/engine/evidence.js'
import { sha256 } from '../src/host/engine/tree-version.js'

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

const project = () => ({ id: 'p1', name: '演示', cwd: '/tmp/demo', planVersion: 3, createdAt: 1000 })
const node = (over = {}) => ({
  id: 'task-a',
  projectId: 'p1',
  parentId: 'phase',
  kind: 'task',
  name: '接口',
  version: 2,
  acceptance: ['返回 200', '分页完整'],
  checks: [{ id: 'c1', command: 'node --test', kind: 'cmd', expectedExit: 0 }],
  ...over,
})
const attempt = () => ({ attemptId: 'attempt-1', attemptNo: 1 })
const claim = () => ({ status: 'done', summary: '实现完成', changedFiles: ['src/a.js'] })
const checkResult = () => ({ ok: true, results: [{ id: 'c1', ok: true, exitCode: 0, outputTail: 'secret log content' }] })

function tempCwd() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-evidence-'))
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3}')
  return dir
}

test('attempt 证据：内容寻址 + 环境锁 + 命令哈希 + 验收项覆盖', () => {
  const cwd = tempCwd()
  const record = makeAttemptEvidence({
    project: project(),
    node: node(),
    attempt: attempt(),
    claim: claim(),
    checkResult: checkResult(),
    evidence: { files: ['src/a.js'], deleted: [], applied: { files: ['src/a.js'], deleted: [] } },
    acceptance: { ok: true, weight: 1 },
    cwd,
    sessionId: 'sess-1',
    now: 2000,
  })
  assert.equal(record.evidenceId, 'ev-attempt-1')
  assert.equal(record.kind, 'test')
  assert.equal(record.status, 'valid')
  assert.equal(record.nodeVersion, 2)
  assert.equal(record.treeVersion, 3)
  assert.equal(record.capturedAt, 2000)
  assert.equal(record.producer.kind, 'engine')
  assert.equal(record.producer.sessionId, 'sess-1')
  assert.deepEqual(record.acceptanceIds, ['acc:task-a:0', 'acc:task-a:1'])
  assert.equal(record.contentHash, contentHashOf(record.inline))
  assert.equal(evidenceIntegrity(record), true)
  assert.equal(record.envLock.depsHash, sha256('{"lockfileVersion":3}'))
  assert.equal(record.envLock.os, process.platform)
  assert.equal(record.commandHash, commandHashOf(node().checks))
  const content = JSON.parse(record.inline)
  assert.equal(content.checks[0].outputHash, sha256('secret log content'))
  assert.equal(content.checks[0].exitCode, 0)
  assert.equal(record.inline.includes('secret log content'), false)
  assert.deepEqual(content.changedFiles, ['src/a.js'])
})

test('审批节点证据 kind=review；验收未通过时 acceptanceIds 为空', () => {
  const review = makeAttemptEvidence({
    project: project(), node: node({ kind: 'gate', checks: [] }), attempt: attempt(),
    claim: { status: 'done', summary: '通过' }, checkResult: { results: [] },
    acceptance: { ok: true }, cwd: null,
  })
  assert.equal(review.kind, 'review')
  const rejected = makeAttemptEvidence({
    project: project(), node: node(), attempt: attempt(), claim: claim(),
    checkResult: checkResult(), acceptance: { ok: false }, cwd: null,
  })
  assert.deepEqual(rejected.acceptanceIds, [])
})

test('依赖锁/命令哈希：没有锁文件为 null，命令变化会改变哈希', () => {
  assert.equal(depsHashOf(null), null)
  assert.equal(depsHashOf('/definitely/not/a/dir'), null)
  assert.notEqual(
    commandHashOf([{ id: 'c1', command: 'node --test', kind: 'cmd' }]),
    commandHashOf([{ id: 'c1', command: 'npm test', kind: 'cmd' }]),
  )
  assert.deepEqual(
    summarizeChecks([{ id: 'c1', ok: true, exitCode: 0, outputTail: 'x' }]),
    [{ id: 'c1', ok: true, exitCode: 0, timedOut: false, outputHash: sha256('x') }],
  )
})

test('写库：两次 attempt 证据自动串成哈希链；链可校验', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project())
  await store.putNode({ id: 'task-a', projectId: 'p1', parentId: null, kind: 'task', name: '接口', version: 2, acceptance: ['x'], status: 'verifying' })
  const first = await recordAttemptEvidence({
    store, project: project(), node: node(), attempt: attempt(), claim: claim(), checkResult: checkResult(),
    acceptance: { ok: true }, cwd: null, now: 1000,
  })
  assert.equal(first.ok, true, first.code)
  const second = await recordAttemptEvidence({
    store, project: project(), node: node(), attempt: { attemptId: 'attempt-2', attemptNo: 2 },
    claim: claim(), checkResult: { results: [{ id: 'c1', ok: true, exitCode: 0, outputTail: 'other' }] },
    acceptance: { ok: true }, cwd: null, now: 1001,
  })
  assert.equal(second.ok, true, second.code)
  const list = store.listEvidence('p1')
  assert.deepEqual(list.map((item) => item.evidenceId), ['ev-attempt-1', 'ev-attempt-2'])
  assert.equal(list[1].prevHash, list[0].recordHash)
  assert.equal(verifyEvidenceChain(list).ok, true)
  assert.notEqual(list[0].contentHash, list[1].contentHash)
})
