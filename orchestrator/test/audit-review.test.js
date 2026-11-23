import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createAuditReviewService } from '../src/host/engine/audit-review.js'
import { issueDecision } from '../src/host/engine/decision.js'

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

const project = () => ({ id: 'p1', name: '演示', cwd: '/tmp/demo', planVersion: 1, createdAt: 1000 })

const seedDecision = async (store, over = {}) => {
  const issued = issueDecision({
    projectId: 'p1',
    kind: 'changeset',
    subject: { target: 'changeset', changesetId: 'cs-1', treeVersion: 1, treeHash: 'a'.repeat(64) },
    verdict: 'approve',
    risk: { class: 'critical', tags: ['secrets'] },
    policy: { id: 'orchestrator-policy', version: 1, rulesHash: 'r' },
    approver: { kind: 'human', id: 'policy-human' },
    author: { kind: 'agent', id: 'sess-planner' },
    nonce: 'nonce-1',
    ...over,
  })
  assert.equal(issued.ok, true, issued.code)
  const saved = await store.putDecision(issued.decision)
  assert.equal(saved.ok, true, saved.code)
  return saved.decision
}

test('抽样队列：critical approve 必被抽中，复核前 pending', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project())
  const decision = await seedDecision(store)
  const service = createAuditReviewService({ store })
  const listed = service.list({ projectId: 'p1' })
  assert.equal(listed.ok, true)
  assert.equal(listed.data.audit.sampled, 1)
  assert.equal(listed.data.audit.pending, 1)
  assert.deepEqual(listed.data.audit.pendingItems.map((item) => item.decisionId), [decision.decisionId])
})

test('review：记录 append-only audit-review 决策；重复复核/自审被拒', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project())
  const original = await seedDecision(store)
  const service = createAuditReviewService({ store })
  const reviewed = await service.review({
    projectId: 'p1',
    decisionId: original.decisionId,
    verdict: 'approve',
    reason: '复核无问题',
    actor: { kind: 'human', id: 'human-auditor' },
  })
  assert.equal(reviewed.ok, true, reviewed.message)
  assert.equal(reviewed.data.review.verdict, 'approve')
  assert.equal(reviewed.data.review.targetDecisionId, original.decisionId)
  assert.equal(reviewed.data.audit.pending, 0)
  assert.equal(reviewed.data.audit.reviewed, 1)
  assert.equal(store.getDecision('p1', reviewed.data.review.decisionId).kind, 'audit-review')

  const again = await service.review({
    projectId: 'p1', decisionId: original.decisionId, verdict: 'approve', actor: { kind: 'human', id: 'human-b' },
  })
  assert.equal(again.code, 'already-reviewed')

  // 自审：复核人 = 原 approver
  const store2 = createStore(fakeDomain())
  await store2.openProject(project())
  const humanDecision = await seedDecision(store2, {
    approver: { kind: 'human', id: 'human-a' },
    nonce: 'n2',
    subject: { target: 'changeset', changesetId: 'cs-2', treeVersion: 1, treeHash: 'b'.repeat(64) },
  })
  const service2 = createAuditReviewService({ store: store2 })
  const self = await service2.review({
    projectId: 'p1', decisionId: humanDecision.decisionId, verdict: 'approve', actor: { kind: 'human', id: 'human-a' },
  })
  assert.equal(self.code, 'self-review')
})

test('review reject：作为误放信号进入 audit 指标', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project())
  const original = await seedDecision(store)
  const service = createAuditReviewService({ store })
  const reviewed = await service.review({
    projectId: 'p1', decisionId: original.decisionId, verdict: 'reject', reason: '证据不足', actor: { kind: 'human', id: 'human-auditor' },
  })
  assert.equal(reviewed.ok, true, reviewed.message)
  assert.equal(reviewed.data.audit.rejected, 1)
  assert.equal(reviewed.data.audit.rejectRate, 1)
  assert.equal(reviewed.data.audit.reviewedItems[0].verdict, 'reject')
})
