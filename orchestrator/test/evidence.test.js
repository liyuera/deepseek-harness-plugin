import test from 'node:test'
import assert from 'node:assert/strict'
import {
  contentHashOf, EVIDENCE_INLINE_MAX_BYTES, evidenceChainDigest, evidenceIntegrity,
  evidenceRecordHash, makeEvidence, markEvidenceStale, verifyEvidenceChain,
} from '../src/host/engine/evidence.js'

const build = (over = {}) => makeEvidence({
  evidenceId: 'ev-1',
  projectId: 'p1',
  nodeId: 'task-a',
  kind: 'test',
  content: 'ok 3 passing',
  producer: { kind: 'engine', sessionId: 'sess-1', label: 'checks' },
  capturedAt: 1000,
  ...over,
})

test('contentHashOf：同内容同哈希，不同内容不同哈希', () => {
  assert.equal(contentHashOf('abc'), contentHashOf(Buffer.from('abc')))
  assert.notEqual(contentHashOf('abc'), contentHashOf('abd'))
  const record = build()
  assert.equal(record.contentHash, contentHashOf('ok 3 passing'))
})

test('makeEvidence：记录哈希可复算，inline 大内容截断为 path', () => {
  const record = build()
  assert.equal(evidenceIntegrity(record), true)
  assert.equal(record.recordHash, evidenceRecordHash(record))
  assert.equal(record.inline, 'ok 3 passing')

  const big = build({ evidenceId: 'ev-big', content: 'x'.repeat(EVIDENCE_INLINE_MAX_BYTES + 1), path: '/tmp/big.log' })
  assert.equal(big.inline, null)
  assert.equal(big.path, '/tmp/big.log')
  assert.equal(evidenceIntegrity(big), true)
})

test('makeEvidence 拒绝未知 kind/缺内容', () => {
  assert.throws(() => build({ kind: 'nonsense' }), /未知证据类型/)
  assert.throws(() => makeEvidence({ projectId: 'p1', nodeId: 'n', kind: 'test' }), /content\/contentHash/)
})

test('哈希链：顺序追加验证通过；改字段/断链可检出', () => {
  const first = build({ evidenceId: 'ev-1' })
  const second = build({ evidenceId: 'ev-2', prevHash: first.recordHash })
  const third = build({ evidenceId: 'ev-3', prevHash: second.recordHash })
  assert.deepEqual(verifyEvidenceChain([first, second, third]).ok, true)

  const tampered = { ...second, inline: '改了内容' }
  const result = verifyEvidenceChain([first, tampered, third])
  assert.equal(result.ok, false)
  assert.equal(result.code, 'record-tampered')

  // 攻击者重算 recordHash 后仍断链：prevHash 指向不存在的记录
  const forged = { ...second, prevHash: 'deadbeef' }
  delete forged.recordHash
  forged.recordHash = evidenceRecordHash(forged)
  const broken = verifyEvidenceChain([first, forged, third])
  assert.equal(broken.ok, false)
  assert.equal(broken.code, 'chain-broken')
})

test('markEvidenceStale：只改生命周期字段，记录哈希与内容不变', () => {
  const record = build()
  const stale = markEvidenceStale(record, { code: 'upstream-changed', message: '上游改契约', at: 2000 })
  assert.equal(stale.status, 'stale')
  assert.equal(stale.staleReason.code, 'upstream-changed')
  assert.equal(stale.recordHash, record.recordHash)
  assert.equal(stale.contentHash, record.contentHash)
  assert.equal(evidenceIntegrity(stale), true)
  // 幂等
  assert.deepEqual(markEvidenceStale(stale), { ...stale })
})

test('证据链摘要稳定（状态变化会反映在摘要里）', () => {
  const first = build({ evidenceId: 'ev-1' })
  const second = build({ evidenceId: 'ev-2', prevHash: first.recordHash })
  const digest = evidenceChainDigest([first, second])
  assert.equal(digest, evidenceChainDigest([first, second]))
  assert.notEqual(digest, evidenceChainDigest([first, markEvidenceStale(second)]))
})
