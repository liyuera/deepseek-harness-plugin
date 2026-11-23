import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SAMPLE_RATES, computeChangesetMetrics, computeDecisionMetrics, computeEvidenceMetrics,
  computeMetrics, isSampled, sampleBucket,
} from '../src/host/engine/metrics.js'

const decision = (over = {}) => ({
  decisionId: 'dec-1', kind: 'changeset', verdict: 'approve', status: 'consumed',
  risk: { class: 'low', tags: [] }, approver: { kind: 'policy', id: 'policy' }, ...over,
})

test('sampleBucket 稳定且 0–99；抽样按风险等级', () => {
  assert.equal(sampleBucket('dec-1'), sampleBucket('dec-1'))
  assert.notEqual(sampleBucket('dec-1'), sampleBucket('dec-2'))
  const critical = decision({ decisionId: 'dec-c', risk: { class: 'critical' } })
  assert.equal(isSampled(critical), true)
  const low = decision({ decisionId: 'dec-l', risk: { class: 'low' } })
  assert.equal(isSampled(low), false)
  const high = decision({ decisionId: 'dec-h', risk: { class: 'high' } })
  // 50% 抽样：桶 < 50
  assert.equal(isSampled(high), sampleBucket('dec-h') < 50)
})

test('决策度量：批准率/人工介入率/按风险与审批者分布', () => {
  const decisions = [
    decision({ decisionId: 'd1', verdict: 'approve', risk: { class: 'low' }, approver: { kind: 'policy', id: 'p' } }),
    decision({ decisionId: 'd2', verdict: 'approve', risk: { class: 'high' }, approver: { kind: 'human', id: 'h' } }),
    decision({ decisionId: 'd3', verdict: 'reject', risk: { class: 'medium' }, approver: { kind: 'human', id: 'h' } }),
    decision({ decisionId: 'd4', verdict: 'escalate', risk: { class: 'critical' }, approver: { kind: 'policy', id: 'p' } }),
  ]
  const metrics = computeDecisionMetrics({ decisions })
  assert.equal(metrics.total, 4)
  assert.equal(metrics.approvals, 2)
  assert.equal(metrics.byVerdict.approve, 2)
  assert.equal(metrics.byApproverKind.policy, 2)
  assert.equal(metrics.byApproverKind.human, 2)
  assert.equal(metrics.autoApprovalRate, 0.5)
  assert.equal(metrics.humanInterventionRate, 0.5)
  assert.equal(metrics.byRisk.critical, 1)
  assert.ok(Array.isArray(metrics.sampled))
})

test('变更集度量：状态计数 + 重开成本；证据度量', () => {
  const changesets = [
    { changesetId: 'c1', status: 'applied', invalidation: { stale: [{ nodeId: 'a' }] }, effect: { staleNodes: [{ nodeId: 'a' }, { nodeId: 'b' }] } },
    { changesetId: 'c2', status: 'applied', invalidation: { stale: [] }, effect: { staleNodes: [] } },
    { changesetId: 'c3', status: 'rejected', invalidation: { stale: [] }, effect: null },
    { changesetId: 'c4', status: 'pending-approval', invalidation: { stale: [{ nodeId: 'c' }] }, effect: null },
  ]
  const metrics = computeChangesetMetrics({ changesets })
  assert.equal(metrics.total, 4)
  assert.equal(metrics.applied, 2)
  assert.equal(metrics.rejected, 1)
  assert.equal(metrics.pending, 1)
  assert.equal(metrics.reopenNodes, 2)
  assert.equal(metrics.avgReopenPerApplied, 1)

  const evidence = computeEvidenceMetrics({
    evidence: [{ status: 'valid' }, { status: 'valid' }, { status: 'stale' }, { status: 'rejected' }],
  })
  assert.deepEqual(evidence, { total: 4, valid: 2, stale: 1, rejected: 1 })
})

test('computeMetrics 组合结构稳定', () => {
  const metrics = computeMetrics({
    projectId: 'p1',
    decisions: [decision({ decisionId: 'd1' })],
    changesets: [{ changesetId: 'c1', status: 'applied', effect: { staleNodes: [] }, invalidation: { stale: [] } }],
    evidence: [{ status: 'valid' }],
  })
  assert.equal(metrics.projectId, 'p1')
  assert.deepEqual(metrics.sampleRates, { ...SAMPLE_RATES })
  assert.equal(metrics.decisions.total, 1)
  assert.equal(metrics.changesets.applied, 1)
  assert.equal(metrics.evidence.valid, 1)
})
