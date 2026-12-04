import test from 'node:test'
import assert from 'node:assert/strict'
import {
  consumeDecision, decisionContentHash, issueDecision, revokeDecision,
  subjectHashOf, verifyDecision,
} from '../src/host/engine/decision.js'

const subject = () => ({
  target: 'changeset',
  changesetId: 'cs-2-abc',
  treeVersion: 2,
  treeHash: 'a'.repeat(64),
  checksHash: 'b'.repeat(64),
})
const policy = () => ({ id: 'orchestrator-policy', version: 1, rulesHash: 'c'.repeat(64), rules: [] })
const approver = () => ({ kind: 'policy', id: 'policy-engine', label: '策略引擎' })
const author = () => ({ kind: 'agent', id: 'sess-planner' })

const issue = (over = {}) => {
  const result = issueDecision({
    projectId: 'p1',
    kind: 'changeset',
    subject: subject(),
    verdict: 'approve',
    risk: { class: 'low', tags: [] },
    policy: policy(),
    approver: approver(),
    author: author(),
    now: 1000,
    ttlMs: 60_000,
    nonce: 'nonce-1',
    ...over,
  })
  assert.equal(result.ok, true)
  return result.decision
}

test('issueDecision：subjectHash/contentHash 稳定且可复核', () => {
  const decision = issue()
  assert.equal(decision.subjectHash, subjectHashOf(subject()))
  assert.equal(decision.contentHash, decisionContentHash({
    subjectHash: decision.subjectHash,
    verdict: decision.verdict,
    policy: decision.policy,
    approver: decision.approver,
    nonce: decision.nonce,
    issuedAt: decision.issuedAt,
    expiresAt: decision.expiresAt,
    requiredApprovals: decision.requiredApprovals,
    approvals: decision.approvals,
  }))
  assert.equal(verifyDecision({ decision, subject: subject(), policyVersion: 1, now: 1001 }).ok, true)
})

test('verifyDecision：过期/消费/主题漂移/篡改/自证/policy 版本都可拒', () => {
  const decision = issue()
  assert.equal(verifyDecision({ decision, subject: subject(), now: 1000 + 60_000 }).code, 'decision-expired')
  assert.equal(verifyDecision({ decision: consumeDecision(decision, { by: 'apply' }).decision, subject: subject(), now: 1001 }).code, 'decision-consumed')
  assert.equal(verifyDecision({ decision, subject: { ...subject(), treeHash: 'd'.repeat(64) }, now: 1001 }).code, 'subject-mismatch')
  assert.equal(verifyDecision({ decision: { ...decision, contentHash: 'e'.repeat(64) }, subject: subject(), now: 1001 }).code, 'content-tampered')
  assert.equal(verifyDecision({ decision, subject: subject(), authorId: 'policy-engine', now: 1001 }).code, 'self-approval')
  assert.equal(verifyDecision({ decision, subject: subject(), policyVersion: 2, now: 1001 }).code, 'stale-policy')
})

test('issueDecision：作者=审批者直接拒绝（不产生决策）', () => {
  const result = issueDecision({
    projectId: 'p1', kind: 'changeset', subject: subject(), verdict: 'approve',
    policy: policy(), approver: { kind: 'agent', id: 'sess-planner' }, author: author(),
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'self-approval')
})

test('高风险：策略/agent 不得自动 approve，人工可以', () => {
  const agentTry = issueDecision({
    projectId: 'p1', kind: 'changeset', subject: subject(), verdict: 'approve',
    risk: { class: 'high', tags: ['security'] }, policy: policy(), approver: approver(), author: author(),
  })
  assert.equal(agentTry.ok, false)
  assert.equal(agentTry.code, 'risk-not-approvable')
  const human = issue({ risk: { class: 'high', tags: ['security'] }, approver: { kind: 'human', id: 'session-user' } })
  assert.equal(human.verdict, 'approve')
  assert.equal(verifyDecision({ decision: human, subject: subject(), now: 1001 }).ok, true)
})

test('consumeDecision 只能消费一次；revoke 后不可复核', () => {
  const decision = issue()
  const consumed = consumeDecision(decision, { by: 'changeset-apply', now: 2000 })
  assert.equal(consumed.ok, true)
  assert.equal(consumed.decision.status, 'consumed')
  assert.equal(consumed.decision.consumedBy, 'changeset-apply')
  assert.equal(consumeDecision(consumed.decision).ok, false)
  const revoked = revokeDecision(issue(), { supersededBy: 'dec-2' })
  assert.equal(revoked.status, 'revoked')
  assert.equal(verifyDecision({ decision: revoked, subject: subject() }).code, 'decision-revoked')
})


test('双人复核：requiredApprovals=2 时单票不可执行，两票可执行', () => {
  const partial = issue({
    requiredApprovals: 2,
    approvals: [{ approverId: 'human-a', kind: 'human', at: 1000 }],
    approver: { kind: 'human', id: 'human-a' },
    author: { kind: 'agent', id: 'sess-planner' },
  })
  assert.equal(verifyDecision({ decision: partial, subject: subject(), now: 1001 }).code, 'needs-second-approval')
  const complete = issue({
    requiredApprovals: 2,
    approvals: [
      { approverId: 'human-a', kind: 'human', at: 1000 },
      { approverId: 'human-b', kind: 'human', at: 1002 },
    ],
    approver: { kind: 'human', id: 'human-b' },
    author: { kind: 'agent', id: 'sess-planner' },
    nonce: 'nonce-2',
  })
  assert.equal(verifyDecision({ decision: complete, subject: subject(), now: 1001 }).ok, true)
})

test('高风险双人复核：两名独立 agent 审批员可 approve；单人 agent / critical 仍拒绝', () => {
  const twoAgent = issue({
    risk: { class: 'high', tags: ['security'] },
    approver: { kind: 'agent', id: 'reviewer-a' },
    requiredApprovals: 2,
    approvals: [
      { approverId: 'reviewer-a', kind: 'agent', at: 1000 },
      { approverId: 'reviewer-b', kind: 'agent', at: 1000 },
    ],
  })
  assert.equal(twoAgent.requiredApprovals, 2)
  assert.equal(verifyDecision({ decision: twoAgent, subject: subject(), now: 1001 }).ok, true)

  const single = issueDecision({
    projectId: 'p1', kind: 'changeset', subject: subject(), verdict: 'approve',
    risk: { class: 'high', tags: ['security'] }, policy: policy(),
    approver: { kind: 'agent', id: 'reviewer-a' }, author: author(),
  })
  assert.equal(single.ok, false)
  assert.equal(single.code, 'risk-not-approvable')

  const duplicate = issueDecision({
    projectId: 'p1', kind: 'changeset', subject: subject(), verdict: 'approve',
    risk: { class: 'high', tags: ['security'] }, policy: policy(),
    approver: { kind: 'agent', id: 'reviewer-a' }, author: author(),
    requiredApprovals: 2,
    approvals: [
      { approverId: 'reviewer-a', kind: 'agent', at: 1000 },
      { approverId: 'reviewer-a', kind: 'agent', at: 1001 },
    ],
  })
  assert.equal(duplicate.ok, false, '同一审批者重复投票不算双人复核')

  const critical = issueDecision({
    projectId: 'p1', kind: 'changeset', subject: subject(), verdict: 'approve',
    risk: { class: 'critical', tags: ['secrets'] }, policy: policy(),
    approver: { kind: 'agent', id: 'reviewer-a' }, author: author(),
    requiredApprovals: 2,
    approvals: [
      { approverId: 'reviewer-a', kind: 'agent', at: 1000 },
      { approverId: 'reviewer-b', kind: 'agent', at: 1000 },
    ],
  })
  assert.equal(critical.ok, false, 'critical 风险不允许 agent 自动批准')
  assert.equal(critical.code, 'risk-not-approvable')
})
