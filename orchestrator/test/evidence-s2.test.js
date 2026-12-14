import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore } from '../src/host/store.js'
import { acceptanceTamperOf } from '../src/host/engine/attempt.js'
import { commandHashOf, makeAttemptEvidence } from '../src/host/engine/evidence-collector.js'
import { replayManifest } from '../src/host/engine/evidence-replay.js'
import { invalidateEvidenceFor } from '../src/host/engine/evidence-invalidation.js'
import { makeEvidence } from '../src/host/engine/evidence.js'
import { evidenceRecordHash } from '../src/host/engine/evidence.js'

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

const project = () => ({ id: 'p1', name: '演示', cwd: '/tmp/demo', planVersion: 2, createdAt: 1000 })
const node = (over = {}) => ({
  id: 'task-a', projectId: 'p1', parentId: 'phase', kind: 'task', name: '接口',
  version: 2, acceptance: ['返回 200'], checks: [{ id: 'c1', command: 'node --test', kind: 'cmd' }],
  ...over,
})

test('只读验收守卫：checks.paths 声明的验收文件被改动 → acceptance-tampered', () => {
  const checks = [{ id: 'c1', command: 'node --test', kind: 'cmd', paths: ['test/**', 'scripts/verify.mjs'] }]
  assert.equal(acceptanceTamperOf({ checks, evidence: { files: ['src/a.js'] } }), null)
  assert.equal(acceptanceTamperOf({ checks: [], evidence: { files: ['test/x.test.js'] } }), null)
  const hit = acceptanceTamperOf({
    checks,
    evidence: { files: ['src/a.js'], outOfScope: ['test/x.test.js'], deleted: ['scripts/verify.mjs'] },
  })
  assert.equal(hit.code, 'acceptance-tampered')
  assert.deepEqual(hit.paths.sort(), ['scripts/verify.mjs', 'test/x.test.js'])
  assert.match(hit.message, /验收文件被修改/)
})

test('只读验收守卫：glob/file 的 paths 是交付物，不算验收文件（P7 回归）', () => {
  // plan-prompt 教写盘节点用 {type:'glob', paths:[交付物]} 声明「本次必须命中」；
  // 旧实现把交付物也当验收夹具保护 → 写盘节点按验收写文件必被判 tampered。
  const glob = [{ id: 'files', type: 'glob', paths: ['docs/01-requirements.md', 'docs/02-spec.md'] }]
  const file = [{ id: 'doc', type: 'file', path: 'docs/01-requirements.md', contains: 'R12' }]
  const evidence = { files: ['docs/01-requirements.md', 'docs/02-spec.md'], outOfScope: [], deleted: [] }
  assert.equal(acceptanceTamperOf({ checks: glob, evidence }), null)
  assert.equal(acceptanceTamperOf({ checks: file, evidence }), null)
  // 命令类 check 的 paths 仍是受保护的验收脚本/夹具。
  const cmd = [{ id: 'verify', type: 'cmd', cmd: 'node scripts/verify.mjs', paths: ['scripts/verify.mjs'] }]
  assert.equal(acceptanceTamperOf({ checks: cmd, evidence: { files: ['scripts/verify.mjs'] } }).code, 'acceptance-tampered')
})

test('证据重放：完整记录 + 命令/验收项一致 → ok；篡改/过期/版本漂移可检出', () => {
  const record = makeEvidence({
    evidenceId: 'ev-1', projectId: 'p1', nodeId: 'task-a', kind: 'test', content: '{"a":1}',
    acceptanceIds: ['acc:task-a:0'], nodeVersion: 2, treeVersion: 2,
    commandHash: commandHashOf(node().checks),
  })
  const clean = replayManifest({ evidence: record, node: node(), now: 1000 })
  assert.equal(clean.ok, true)
  assert.deepEqual(clean.mismatches, [])

  const tampered = { ...record, contentHash: '0'.repeat(64) }
  const bad = replayManifest({ evidence: tampered, node: node() })
  assert.equal(bad.ok, false)
  assert.ok(bad.mismatches.some((item) => item.field === 'recordHash' || item.field === 'contentHash'))

  const stale = replayManifest({ evidence: { ...record, status: 'stale' }, node: node() })
  assert.equal(stale.ok, false)
  assert.ok(stale.mismatches.some((item) => item.field === 'status'))

  const drift = replayManifest({ evidence: record, node: node({ version: 3 }) })
  assert.equal(drift.ok, false)
  assert.ok(drift.mismatches.some((item) => item.field === 'nodeVersion'))

  const commandChanged = replayManifest({ evidence: record, node: node({ checks: [{ id: 'c1', command: 'npm test', kind: 'cmd' }] }) })
  assert.ok(commandChanged.mismatches.some((item) => item.field === 'commandHash'))

  const missingAcceptance = replayManifest({ evidence: record, node: node({ acceptance: [] }) })
  assert.ok(missingAcceptance.mismatches.some((item) => item.field === 'acceptanceIds'))
})

test('证据重放：依赖锁变化可检出', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-replay-'))
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"v":1}')
  const record = makeAttemptEvidence({
    project: project(), node: node(), attempt: { attemptId: 'attempt-1', attemptNo: 1 },
    claim: { status: 'done', summary: 'ok' }, checkResult: { results: [] },
    acceptance: { ok: true }, cwd: dir,
  })
  assert.equal(replayManifest({ evidence: record, node: node(), cwd: dir }).ok, true)
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"v":2}')
  const changed = replayManifest({ evidence: record, node: node(), cwd: dir })
  assert.equal(changed.ok, false)
  assert.ok(changed.mismatches.some((item) => item.field === 'depsHash'))
})

test('统一证据失效：只失效 valid、内容/哈希不变、幂等', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project())
  const put = async (evidenceId, nodeId, status = 'valid') => {
    const result = await store.putEvidence(makeEvidence({
      evidenceId, projectId: 'p1', nodeId, kind: 'test', content: evidenceId,
      nodeVersion: 1, treeVersion: 1, status,
    }))
    assert.equal(result.ok, true, result.code)
    return result.evidence
  }
  const first = await put('ev-a', 'task-a')
  await put('ev-b', 'task-b')
  await put('ev-c', 'task-a', 'stale')
  const firstHash = first.recordHash

  const invalidated = await invalidateEvidenceFor({
    store, projectId: 'p1', nodeIds: ['task-a', 'task-b'], code: 'changeset', message: '测试',
  })
  assert.deepEqual(invalidated.sort(), ['ev-a', 'ev-b'])
  const stale = store.getEvidence('p1', 'ev-a')
  assert.equal(stale.status, 'stale')
  assert.equal(stale.recordHash, firstHash)
  assert.equal(stale.contentHash, first.contentHash)
  assert.equal(stale.staleReason.code, 'changeset')
  // 幂等：第二次没有新失效
  assert.deepEqual(await invalidateEvidenceFor({ store, projectId: 'p1', nodeIds: ['task-a'] }), [])
})
