/**
 * 抽样审计闭环（S3-⑤）：对自动/人工批准的决策做抽样复核，并把复核结论写成
 * `audit-review` 决策（kind=audit-review，subject={decisionId}）。
 *
 * - 抽样规则来自 `metrics.isSampled`（critical 100% / high 50% / medium 10%）；
 * - 复核人必须与被审决策的 approver 不同（P-07 式自审拦截）；
 * - 复核结论不修改原决策（历史不可变），只追加一条可复核的 review 决策；
 * - reject 只作为度量信号（误放），是否回滚由后续策略决定。
 *
 * 纯编排（store 注入），不 import 宿主包。
 */
import { computeAuditMetrics, isSampled, SAMPLE_RATES } from './metrics.js'
import { issueDecision } from './decision.js'

const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store（listDecisions/getDecision/putDecision）
 * @param {(input: object) => Promise<unknown>} [deps.audit]
 * @param {() => number} [deps.now]
 */
export function createAuditReviewService({ store, audit, now = Date.now } = {}) {
  if (store === null || typeof store !== 'object' || typeof store.getDecision !== 'function') {
    throw new TypeError('createAuditReviewService({ store }) requires the opened store')
  }
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())
  const auditOf = (input) => {
    if (typeof audit !== 'function') return
    try { void audit(input) } catch { /* 审计失败不影响主流程 */ }
  }

  /**
   * 抽样队列：返回被抽中的 approve 决策 + 是否已复核。
   *
   * @param {{projectId: string, rates?: object}} input
   */
  function list({ projectId, rates = SAMPLE_RATES } = {}) {
    if (!nonEmpty(projectId)) return { ok: false, code: 'invalid-arguments', message: 'projectId 必填' }
    const project = store.getProject(projectId)
    if (project === undefined) return { ok: false, code: 'unknown-project', message: `项目不存在：${projectId}` }
    const decisions = store.listDecisions(projectId)
    return { ok: true, data: { audit: computeAuditMetrics({ decisions, rates }), rates: { ...rates } } }
  }

  /**
   * 记录一次抽样复核。
   *
   * @param {{projectId: string, decisionId: string, verdict: 'approve'|'reject', reason?: string, actor?: object}} input
   */
  async function review({ projectId, decisionId, verdict = 'approve', reason = '', actor } = {}) {
    if (!nonEmpty(projectId)) return { ok: false, code: 'invalid-arguments', message: 'projectId 必填' }
    if (!nonEmpty(decisionId)) return { ok: false, code: 'invalid-arguments', message: 'decisionId 必填' }
    if (!['approve', 'reject'].includes(verdict)) {
      return { ok: false, code: 'invalid-arguments', message: `未知复核结论：${String(verdict)}` }
    }
    const original = store.getDecision(projectId, decisionId)
    if (original === undefined) return { ok: false, code: 'unknown-decision', message: `决策不存在：${decisionId}` }
    if (original.kind === 'audit-review') {
      return { ok: false, code: 'invalid-decision', message: '不能复核一条审计复核决策' }
    }
    const existing = store.listDecisions(projectId).find((decision) => decision.kind === 'audit-review'
      && decision.subject?.decisionId === decisionId
      && ['active', 'consumed'].includes(decision.status))
    if (existing !== undefined) {
      return { ok: false, code: 'already-reviewed', message: `该决策已有复核：${existing.decisionId}` }
    }
    const reviewerId = nonEmpty(actor?.id) ? actor.id : 'audit-reviewer'
    if (original.approver?.id === reviewerId) {
      return { ok: false, code: 'self-review', message: '复核人不能与被审决策的审批者同一身份' }
    }
    const issued = issueDecision({
      projectId,
      kind: 'audit-review',
      subject: { target: 'decision', decisionId },
      verdict,
      risk: original.risk,
      policy: { id: 'audit-review', version: 1, rulesHash: 'audit-review' },
      approver: { kind: 'human', id: reviewerId, label: '抽样复核' },
      author: { kind: original.approver?.kind ?? 'policy', id: original.approver?.id ?? 'policy' },
      reason: typeof reason === 'string' ? reason.slice(0, 2000) : '',
      now: timestamp(),
    })
    if (issued.ok !== true) return issued
    const saved = await store.putDecision(issued.decision)
    if (saved.ok !== true) return { ok: false, code: saved.code ?? 'storage-failed', message: '复核决策写入失败' }
    auditOf({
      actor: { kind: 'human', id: reviewerId },
      action: verdict === 'approve' ? 'audit:review:approve' : 'audit:review:reject',
      source: 'tool',
      projectId,
      target: { kind: 'decision', decisionId },
      detail: { reviewDecisionId: saved.decision.decisionId, reason },
    })
    const decisions = store.listDecisions(projectId)
    return {
      ok: true,
      data: {
        review: {
          decisionId: saved.decision.decisionId,
          verdict,
          reason: saved.decision.reason,
          targetDecisionId: decisionId,
          originalVerdict: original.verdict,
          originalRisk: original.risk,
        },
        audit: computeAuditMetrics({ decisions }),
      },
    }
  }

  return { list, review, isSampled }
}
