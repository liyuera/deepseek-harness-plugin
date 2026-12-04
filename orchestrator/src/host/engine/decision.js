/**
 * 审批决策记录（S1 地基 / S3 接入）：内容绑定、nonce、过期、单次消费、身份分离。
 *
 * 纯逻辑，不 import 宿主包。一个 decision 绑定一个 subject（树版本/变更集/节点验收）：
 *   subjectHash  = sha256(canonical(subject))            // 被审对象
 *   contentHash  = sha256(canonical({subjectHash, verdict, policy, approver, nonce, issuedAt, expiresAt}))
 *
 * 执行/应用前必须 `verifyDecision` 并通过，然后 `consumeDecision` 标记单次使用。
 * 这样自动审批不是「模型说通过」，而是「一条可复核、可过期、可追责、不可重放的决策记录」。
 */
import { canonicalJson, sha256 } from './tree-version.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

export const DECISION_KINDS = Object.freeze(['plan', 'changeset', 'node-acceptance', 'audit-review', 'blind-review'])
export const DECISION_VERDICTS = Object.freeze(['approve', 'reject', 'escalate'])
export const DECISION_STATUSES = Object.freeze(['active', 'consumed', 'expired', 'revoked'])
/** 决策默认有效期：24h（变更集/树版本变化后应重新审批）。 */
export const DECISION_TTL_MS = 24 * 60 * 60 * 1000
const RISK_ORDER = Object.freeze({ low: 0, medium: 1, high: 2, critical: 3 })

/** subject 只保留已知字段（顺序无关），避免不同调用方拼出不同哈希。 */
export function normalizeSubject(subject) {
  const source = isRecord(subject) ? subject : {}
  const normalized = {}
  for (const field of ['target', 'changesetId', 'decisionId', 'treeVersion', 'treeHash', 'checksHash', 'nodeId', 'nodeVersion', 'planVersion']) {
    if (source[field] === undefined || source[field] === null) continue
    normalized[field] = source[field]
  }
  return normalized
}

export function subjectHashOf(subject) {
  return sha256(normalizeSubject(subject))
}

export function normalizeApprover(approver) {
  const source = isRecord(approver) ? approver : {}
  const kind = ['policy', 'agent', 'human'].includes(source.kind) ? source.kind : 'agent'
  return {
    kind,
    id: nonEmpty(source.id) ? source.id : '',
    sessionId: nonEmpty(source.sessionId) ? source.sessionId : null,
    model: nonEmpty(source.model) ? source.model : null,
    label: typeof source.label === 'string' ? source.label : '',
  }
}

export function decisionContentHash({ subjectHash, verdict, policy, approver, nonce, issuedAt, expiresAt, requiredApprovals = 1, approvals = [] }) {
  return sha256({
    subjectHash,
    verdict,
    policy: {
      id: policy?.id ?? null,
      version: policy?.version ?? null,
      rulesHash: policy?.rulesHash ?? null,
    },
    approver: normalizeApprover(approver),
    nonce,
    issuedAt,
    expiresAt,
    requiredApprovals,
    approvals: normalizeApprovals(approvals),
  })
}

/** 双人复核的审批记录归一化（去重按 approverId，保留首次时间）。 */
export function normalizeApprovals(approvals) {
  const seen = new Set()
  const list = []
  for (const entry of Array.isArray(approvals) ? approvals : []) {
    if (!isRecord(entry) || !nonEmpty(entry.approverId)) continue
    if (seen.has(entry.approverId)) continue
    seen.add(entry.approverId)
    list.push({
      approverId: entry.approverId,
      kind: ['policy', 'agent', 'human'].includes(entry.kind) ? entry.kind : 'human',
      at: Number.isFinite(entry.at) ? entry.at : null,
    })
  }
  return list
}

/** 双人复核进度：`{required, approved, approverIds, missing}`。 */
export function approvalCoverage(decision) {
  const required = Number.isInteger(decision?.requiredApprovals) && decision.requiredApprovals > 0
    ? decision.requiredApprovals
    : 1
  const approvals = normalizeApprovals(decision?.approvals)
  return {
    required,
    approved: approvals.length,
    approverIds: approvals.map((entry) => entry.approverId),
    missing: Math.max(0, required - approvals.length),
  }
}

/**
 * 生成一条决策记录。
 *
 * @param {object} input
 * @param {string} input.projectId
 * @param {'plan'|'changeset'|'node-acceptance'} input.kind
 * @param {object} input.subject 被审对象（树版本/变更集/节点验收）
 * @param {'approve'|'reject'|'escalate'} input.verdict
 * @param {{class?: string, tags?: string[]}} [input.risk]
 * @param {{id:string, version:number, rulesHash:string, rules?:object[]}} input.policy
 * @param {{kind:'policy'|'agent'|'human', id:string, sessionId?:string, model?:string, label?:string}} input.approver
 * @param {{kind?:string, id?:string}} [input.author] 被审对象的作者（用于身份分离）
 * @param {string} [input.reason]
 * @param {number} [input.ttlMs]
 * @param {number} [input.now]
 * @param {string} [input.nonce]
 * @param {string} [input.decisionId]
 */
export function issueDecision({
  projectId, kind, subject, verdict, risk, policy, approver, author = null,
  reason = '', ttlMs = DECISION_TTL_MS, now = Date.now(), nonce, decisionId,
  requiredApprovals = 1, approvals = [],
} = {}) {
  if (!nonEmpty(projectId)) return { ok: false, code: 'invalid-decision', message: 'projectId 必填' }
  if (!DECISION_KINDS.includes(kind)) return { ok: false, code: 'invalid-decision', message: `未知决策类型：${String(kind)}` }
  if (!DECISION_VERDICTS.includes(verdict)) return { ok: false, code: 'invalid-decision', message: `未知判定：${String(verdict)}` }
  const subjectNormalized = normalizeSubject(subject)
  const subjectHash = subjectHashOf(subjectNormalized)
  const approverNormalized = normalizeApprover(approver)
  if (!nonEmpty(approverNormalized.id)) return { ok: false, code: 'invalid-decision', message: '审批者 id 必填' }
  if (verdict === 'approve' && isRecord(author) && nonEmpty(author.id) && author.id === approverNormalized.id) {
    return { ok: false, code: 'self-approval', message: `审批者与作者同一身份：${author.id}` }
  }
  const issuedAt = Number.isFinite(now) ? now : Date.now()
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DECISION_TTL_MS
  const expiresAt = issuedAt + ttl
  const finalNonce = nonEmpty(nonce) ? nonce : `nonce-${issuedAt.toString(36)}-${String(Math.random()).slice(2, 10)}`
  const required = Number.isInteger(requiredApprovals) && requiredApprovals > 0 ? requiredApprovals : 1
  const explicitApprovals = normalizeApprovals(approvals)
  // 未显式给审批记录时，把当前审批者记为第一票（单人审批 required=1 时即可通过）。
  const approvalList = explicitApprovals.length > 0
    ? explicitApprovals
    : [{ approverId: approverNormalized.id, kind: approverNormalized.kind, at: issuedAt }]
  // 非人工审批的风险门槛：critical 永远转人工；high 允许两名独立 agent
  // 审批员（requiredApprovals ≥ 2 且两票齐全），单人 agent 仍拒绝。
  if (verdict === 'approve' && approverNormalized.kind !== 'human'
    && RISK_ORDER[risk?.class] >= RISK_ORDER.high) {
    const coverage = approvalCoverage({ requiredApprovals: required, approvals: approvalList })
    const twoAgentHigh = risk?.class === 'high' && coverage.required >= 2 && coverage.missing === 0
    if (!twoAgentHigh) {
      return { ok: false, code: 'risk-not-approvable', message: `风险等级 ${risk.class} 需要人工/双人复核` }
    }
  }
  const contentHash = decisionContentHash({
    subjectHash,
    verdict,
    policy,
    approver: approverNormalized,
    nonce: finalNonce,
    issuedAt,
    expiresAt,
    requiredApprovals: required,
    approvals: approvalList,
  })
  return {
    ok: true,
    decision: {
      decisionId: nonEmpty(decisionId)
        ? decisionId
        : `dec-${issuedAt.toString(36)}-${String(Math.random()).slice(2, 8)}`,
      projectId,
      kind,
      subject: subjectNormalized,
      subjectHash,
      policy: {
        id: policy?.id ?? null,
        version: policy?.version ?? null,
        rulesHash: policy?.rulesHash ?? null,
        rules: Array.isArray(policy?.rules) ? policy.rules : [],
      },
      risk: { class: risk?.class ?? 'low', tags: Array.isArray(risk?.tags) ? risk.tags : [] },
      verdict,
      approver: approverNormalized,
      author: isRecord(author) ? { kind: author.kind ?? null, id: author.id ?? null } : null,
      requiredApprovals: required,
      approvals: approvalList,
      nonce: finalNonce,
      issuedAt,
      expiresAt,
      status: 'active',
      contentHash,
      consumedAt: null,
      consumedBy: null,
      supersededBy: null,
      reason: typeof reason === 'string' ? reason.slice(0, 2000) : '',
      createdAt: issuedAt,
    },
  }
}

/**
 * 执行前复核。返回 `{ok, code}`；`ok=false` 时调用方必须拒绝执行并重新审批。
 *
 * 校验：状态 active、未过期、subjectHash 与实时 subject 一致、contentHash 未被篡改、
 * 审批者≠作者、policyVersion 为当前版本、自动审批不得放行高风险。
 */
export function verifyDecision({ decision, subject, policyVersion, authorId, now = Date.now() } = {}) {
  if (!isRecord(decision)) return { ok: false, code: 'invalid-decision' }
  if (decision.status !== 'active') {
    return { ok: false, code: decision.status === 'consumed' ? 'decision-consumed' : `decision-${String(decision.status)}` }
  }
  if (!Number.isFinite(decision.expiresAt) || decision.expiresAt <= now) return { ok: false, code: 'decision-expired' }
  if (subject !== undefined) {
    const liveHash = subjectHashOf(subject)
    if (liveHash !== decision.subjectHash) return { ok: false, code: 'subject-mismatch' }
  }
  const expected = decisionContentHash({
    subjectHash: decision.subjectHash,
    verdict: decision.verdict,
    policy: decision.policy,
    approver: decision.approver,
    nonce: decision.nonce,
    issuedAt: decision.issuedAt,
    expiresAt: decision.expiresAt,
    requiredApprovals: Number.isInteger(decision.requiredApprovals) ? decision.requiredApprovals : 1,
    approvals: decision.approvals ?? [],
  })
  if (expected !== decision.contentHash) return { ok: false, code: 'content-tampered' }
  if (nonEmpty(authorId) && nonEmpty(decision.approver?.id) && decision.approver.id === authorId) {
    return { ok: false, code: 'self-approval' }
  }
  // policy 版本号按严格相等比较（0.1.0 这类语义版本不是整数；旧实现用
  // Number.isInteger 判断，字符串版本会被静默跳过校验）。
  if (policyVersion !== undefined && policyVersion !== null && decision.policy?.version !== policyVersion) {
    return { ok: false, code: 'stale-policy' }
  }
  if (decision.verdict === 'approve' && decision.approver?.kind !== 'human'
    && RISK_ORDER[decision.risk?.class] >= RISK_ORDER.high) {
    const coverage = approvalCoverage(decision)
    const twoAgentHigh = decision.risk?.class === 'high' && coverage.required >= 2 && coverage.missing === 0
    if (!twoAgentHigh) return { ok: false, code: 'risk-not-approvable' }
  }
  if (decision.verdict === 'approve') {
    const coverage = approvalCoverage(decision)
    if (coverage.missing > 0) return { ok: false, code: 'needs-second-approval' }
  }
  return { ok: true, code: null }
}

/** 消费决策（单次）：只有 active 能消费。返回新记录或失败。 */
export function consumeDecision(decision, { by = null, now = Date.now() } = {}) {
  if (!isRecord(decision) || decision.status !== 'active') {
    return { ok: false, code: 'decision-not-active' }
  }
  return {
    ok: true,
    decision: {
      ...decision,
      status: 'consumed',
      consumedAt: Number.isFinite(now) ? now : Date.now(),
      consumedBy: typeof by === 'string' && by !== '' ? by : null,
    },
  }
}

/** 过期扫描：把到期的 active 决策标 expired（返回新数组，不改原记录）。 */
export function expireDecisions(decisions, now = Date.now()) {
  return (Array.isArray(decisions) ? decisions : []).map((decision) => (
    isRecord(decision) && decision.status === 'active' && Number.isFinite(decision.expiresAt) && decision.expiresAt <= now
      ? { ...decision, status: 'expired' }
      : decision
  ))
}

/** 撤销决策（树版本/变更集被新版本取代时）。 */
export function revokeDecision(decision, { supersededBy = null } = {}) {
  if (!isRecord(decision) || decision.status !== 'active') return { ...decision }
  return { ...decision, status: 'revoked', supersededBy: supersededBy ?? decision.supersededBy ?? null }
}
