/**
 * 审批/验收度量与抽样（S3-⑤）：只读统计 + 确定性抽样，不写库。
 *
 * - 自动审批率 = 策略引擎批准 / 全部批准决策；
 * - 人工介入率 = human 决策 / 全部决策；
 * - 重开成本 = 已应用变更集的 invalidation.stale 节点数合计（每次失效=一次重开/重验）；
 * - 抽样审计：按风险等级设抽样率（critical 100% / high 50% / medium 10%），
 *   用 decisionId 的稳定哈希取桶，保证同一条决策每次都被同样抽样（可复查）。
 */
import { sha256 } from './tree-version.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** 默认抽样率（按风险等级）。 */
export const SAMPLE_RATES = Object.freeze({ critical: 1, high: 0.5, medium: 0.1, low: 0 })

/** 稳定桶：0–99，decisionId 相同则结果相同。 */
export function sampleBucket(decisionId) {
  const hash = sha256(String(decisionId ?? ''))
  return Number.parseInt(hash.slice(0, 8), 16) % 100
}

/** 是否抽样：按风险等级取桶（`bucket < rate*100`）。 */
export function isSampled(decision, rates = SAMPLE_RATES) {
  const risk = isRecord(decision) && isRecord(decision.risk) ? decision.risk.class : 'low'
  const rate = Number.isFinite(rates?.[risk]) ? rates[risk] : 0
  if (rate <= 0) return false
  return sampleBucket(decision.decisionId) < Math.round(rate * 100)
}

/**
 * 决策统计 + 抽样清单。
 *
 * @param {{decisions?: object[], rates?: object}} input
 */
export function computeDecisionMetrics({ decisions, rates = SAMPLE_RATES } = {}) {
  const list = (Array.isArray(decisions) ? decisions : []).filter(isRecord)
  const approvals = list.filter((decision) => decision.verdict === 'approve')
  const byApproverKind = { policy: 0, agent: 0, human: 0 }
  const byVerdict = { approve: 0, reject: 0, escalate: 0 }
  const byRisk = { low: 0, medium: 0, high: 0, critical: 0 }
  for (const decision of list) {
    const kind = decision.approver?.kind
    if (kind !== undefined && byApproverKind[kind] !== undefined) byApproverKind[kind] += 1
    if (byVerdict[decision.verdict] !== undefined) byVerdict[decision.verdict] += 1
    const risk = decision.risk?.class
    if (risk !== undefined && byRisk[risk] !== undefined) byRisk[risk] += 1
  }
  const policyApprovals = approvals.filter((decision) => decision.approver?.kind === 'policy').length
  const sampled = approvals
    .filter((decision) => isSampled(decision, rates))
    .map((decision) => ({
      decisionId: decision.decisionId,
      kind: decision.kind,
      verdict: decision.verdict,
      status: decision.status,
      risk: decision.risk?.class ?? 'low',
      approver: decision.approver ?? null,
      bucket: sampleBucket(decision.decisionId),
      reason: decision.risk?.class === 'critical' ? 'critical-risk-100%' : 'risk-sampling',
    }))
  return {
    total: list.length,
    approvals: approvals.length,
    byVerdict,
    byApproverKind,
    byRisk,
    autoApprovalRate: approvals.length === 0 ? 0 : policyApprovals / approvals.length,
    humanInterventionRate: list.length === 0 ? 0 : byApproverKind.human / list.length,
    sampled,
  }
}

/**
 * 抽样审计闭环：被抽中的 approve 决策是否已有 audit-review 结论。
 * `audit-review` 决策的 subject = { decisionId }，review verdict = approve/reject。
 */
export function computeAuditMetrics({ decisions, rates = SAMPLE_RATES } = {}) {
  const list = (Array.isArray(decisions) ? decisions : []).filter(isRecord)
  const reviews = new Map()
  for (const decision of list) {
    if (decision.kind !== 'audit-review') continue
    const target = decision.subject?.decisionId
    if (typeof target !== 'string' || target === '') continue
    reviews.set(target, decision)
  }
  const sampled = list.filter((decision) => decision.kind !== 'audit-review'
    && decision.verdict === 'approve'
    && isSampled(decision, rates))
  const pending = sampled.filter((decision) => !reviews.has(decision.decisionId))
  const reviewedItems = sampled
    .filter((decision) => reviews.has(decision.decisionId))
    .map((decision) => {
      const review = reviews.get(decision.decisionId)
      return {
        decisionId: decision.decisionId,
        risk: decision.risk?.class ?? 'low',
        reviewDecisionId: review.decisionId,
        verdict: review.verdict,
        reason: review.reason ?? '',
      }
    })
  const rejected = reviewedItems.filter((item) => item.verdict === 'reject').length
  return {
    sampled: sampled.length,
    reviewed: reviewedItems.length,
    pending: pending.length,
    rejected,
    rejectRate: reviewedItems.length === 0 ? 0 : rejected / reviewedItems.length,
    pendingItems: pending.map((decision) => ({
      decisionId: decision.decisionId,
      kind: decision.kind,
      risk: decision.risk?.class ?? 'low',
      approver: decision.approver ?? null,
      bucket: sampleBucket(decision.decisionId),
    })),
    reviewedItems,
  }
}

/** 变更集统计：应用/驳回/待审批/被取代 + 重开成本（stale 节点合计）。 */
export function computeChangesetMetrics({ changesets } = {}) {
  const list = (Array.isArray(changesets) ? changesets : []).filter(isRecord)
  const byStatus = { draft: 0, 'pending-approval': 0, applied: 0, rejected: 0, superseded: 0 }
  let reopenNodes = 0
  let appliedWithEffect = 0
  for (const changeset of list) {
    if (byStatus[changeset.status] !== undefined) byStatus[changeset.status] += 1
    if (changeset.status !== 'applied') continue
    const stale = Array.isArray(changeset.invalidation?.stale) ? changeset.invalidation.stale.length : 0
    if (changeset.effect !== null && changeset.effect !== undefined) {
      appliedWithEffect += 1
      const effectStale = Array.isArray(changeset.effect.staleNodes) ? changeset.effect.staleNodes.length : 0
      reopenNodes += effectStale
    } else {
      reopenNodes += stale
    }
  }
  return {
    total: list.length,
    byStatus,
    applied: byStatus.applied,
    rejected: byStatus.rejected,
    pending: byStatus['pending-approval'],
    reopenNodes,
    avgReopenPerApplied: appliedWithEffect === 0 ? 0 : reopenNodes / appliedWithEffect,
  }
}

/** 证据统计：有效/失效/总链长度。 */
export function computeEvidenceMetrics({ evidence } = {}) {
  const list = (Array.isArray(evidence) ? evidence : []).filter(isRecord)
  const valid = list.filter((item) => item.status === 'valid').length
  const stale = list.filter((item) => item.status === 'stale').length
  return { total: list.length, valid, stale, rejected: list.filter((item) => item.status === 'rejected').length }
}

/**
 * 项目级度量汇总。
 *
 * @param {{projectId?: string, decisions?: object[], changesets?: object[], evidence?: object[], rates?: object}} input
 */
export function computeMetrics({ projectId = null, decisions, changesets, evidence, rates = SAMPLE_RATES } = {}) {
  return {
    projectId,
    generatedAt: Date.now(),
    decisions: computeDecisionMetrics({ decisions, rates }),
    audit: computeAuditMetrics({ decisions, rates }),
    changesets: computeChangesetMetrics({ changesets }),
    evidence: computeEvidenceMetrics({ evidence }),
    sampleRates: { ...rates },
  }
}
