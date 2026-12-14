/**
 * 质量门禁与度量（S5）：
 *
 * - 质量报告：证据覆盖率 / 失效证据率 / 抽样误放率 / 合并集成失败率，
 *   以及审批与重开成本等观测指标；
 * - 门禁：项目 `settings.qualityGate === true` 时，引擎在所有叶子 done 后评估；
 *   通过 → 项目 `done`，失败 → 项目 `paused(quality-gate-failed)` + 通知/审计；
 * - 纯编排（store/注入），报告与门禁共用同一套计算，避免口径漂移。
 */
import { computeAuditMetrics, computeChangesetMetrics, computeDecisionMetrics } from './metrics.js'

/** 默认阈值（0–1）。 */
export const DEFAULT_QUALITY_THRESHOLDS = Object.freeze({
  minEvidenceCoverage: 0.9,
  maxStaleEvidenceRate: 0.2,
  maxAuditRejectRate: 0.1,
  maxIntegrationFailureRate: 0.2,
  minAutoAcceptanceConfidence: 0.9,
})

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''
const clamp01 = (value) => Math.min(1, Math.max(0, value))

/** 合并项目设置与默认阈值；非法值忽略。 */
export function qualityThresholdsOf(project) {
  const raw = isRecord(project?.settings) && isRecord(project.settings.qualityThresholds)
    ? project.settings.qualityThresholds
    : {}
  const thresholds = { ...DEFAULT_QUALITY_THRESHOLDS }
  for (const key of Object.keys(DEFAULT_QUALITY_THRESHOLDS)) {
    if (Number.isFinite(raw[key]) && raw[key] >= 0 && raw[key] <= 1) thresholds[key] = raw[key]
  }
  return thresholds
}

/**
 * 交付叶子 = 所有非系统 task 节点（无论是否有验收 review 子节点）。
 *
 * 第三层验收会在任务下挂 `kind=review` 的验收子节点；它不改变“任务是交付叶子”的
 * 事实，否则任务树完成后质量门禁会永远看不到任务，项目无法收口。
 */
function leafTasksOf(nodes) {
  return nodes.filter((node) => node.system !== true && node.kind === 'task')
}

/** 第三层验收未完成（历史任务没有 acceptanceStatus，按已通过处理）。 */
function acceptancePending(node) {
  return node.acceptanceStatus === 'pending' || node.acceptanceStatus === 'rejected'
}

/**
 * 计算项目质量报告。
 *
 * @param {{project: object, nodes?: object[], evidence?: object[], decisions?: object[], changesets?: object[], merges?: object[]}} input
 */
export function computeQualityReport({ project, nodes, evidence, decisions, changesets, merges } = {}) {
  const nodeList = Array.isArray(nodes) ? nodes : []
  const evidenceList = Array.isArray(evidence) ? evidence : []
  const leaves = leafTasksOf(nodeList)
  const doneLeaves = leaves.filter((node) => node.status === 'done')
  const validEvidenceNodes = new Set(evidenceList.filter((item) => item.status === 'valid').map((item) => item.nodeId))
  const evidenceCoverage = doneLeaves.length === 0
    ? 1
    : doneLeaves.filter((node) => validEvidenceNodes.has(node.id)).length / doneLeaves.length
  const staleEvidenceRate = evidenceList.length === 0
    ? 0
    : evidenceList.filter((item) => item.status === 'stale').length / evidenceList.length
  const audit = computeAuditMetrics({ decisions: Array.isArray(decisions) ? decisions : [] })
  const auditRejectRate = audit.reviewed === 0 ? 0 : clamp01(audit.rejectRate)
  const mergeList = Array.isArray(merges) ? merges : []
  const failedMerges = mergeList.filter((merge) => merge.status === 'failed' || merge.status === 'conflict').length
  const integrationFailureRate = mergeList.length === 0 ? 0 : failedMerges / mergeList.length
  const decisionsMetrics = computeDecisionMetrics({ decisions: Array.isArray(decisions) ? decisions : [] })
  const changesetMetrics = computeChangesetMetrics({ changesets: Array.isArray(changesets) ? changesets : [] })
  // S5 补充指标：漏检率（done 后证据失效）、影响召回率（变更集 expected 影响节点被标 stale 的比例）、自动验收置信度。
  const doneLeafIds = new Set(doneLeaves.map((node) => node.id))
  const missedNodes = new Set(evidenceList
    .filter((item) => item.status === 'stale' && doneLeafIds.has(item.nodeId)
      && ['merged-drift', 'changeset'].includes(item?.staleReason?.code))
    .map((item) => item.nodeId))
  const missRate = doneLeaves.length === 0 ? 0 : missedNodes.size / doneLeaves.length
  let expectedImpact = 0
  let invalidatedImpact = 0
  for (const changeset of (Array.isArray(changesets) ? changesets : [])) {
    if (changeset.status !== 'applied' || !isRecord(changeset.impact)) continue
    const expected = new Set()
    for (const id of Array.isArray(changeset.impact.direct) ? changeset.impact.direct : []) expected.add(id)
    for (const item of Array.isArray(changeset.impact.downstream) ? changeset.impact.downstream : []) {
      expected.add(typeof item === 'string' ? item : item?.nodeId)
    }
    expected.delete(undefined)
    const actual = new Set((Array.isArray(changeset.invalidation?.stale) ? changeset.invalidation.stale : []).map((item) => item?.nodeId))
    expectedImpact += expected.size
    invalidatedImpact += [...expected].filter((id) => actual.has(id)).length
  }
  const impactRecall = expectedImpact === 0 ? 1 : invalidatedImpact / expectedImpact
  const autoAcceptanceConfidence = clamp01(evidenceCoverage * (1 - staleEvidenceRate) * (1 - auditRejectRate))
  const thresholds = qualityThresholdsOf(project)
  const gate = (id, actual, threshold, direction) => ({
    id,
    actual,
    threshold,
    direction,
    ok: direction === 'min' ? actual >= threshold : actual <= threshold,
  })
  const gates = [
    gate('evidence-coverage', evidenceCoverage, thresholds.minEvidenceCoverage, 'min'),
    gate('stale-evidence-rate', staleEvidenceRate, thresholds.maxStaleEvidenceRate, 'max'),
    gate('audit-reject-rate', auditRejectRate, thresholds.maxAuditRejectRate, 'max'),
    gate('integration-failure-rate', integrationFailureRate, thresholds.maxIntegrationFailureRate, 'max'),
    gate('auto-acceptance-confidence', autoAcceptanceConfidence, thresholds.minAutoAcceptanceConfidence, 'min'),
  ]
  return {
    projectId: project?.id ?? null,
    generatedAt: Date.now(),
    thresholds,
    metrics: {
      leafTasks: leaves.length,
      doneLeafTasks: doneLeaves.length,
      evidenceCoverage,
      staleEvidenceRate,
      auditRejectRate,
      integrationFailureRate,
      missRate,
      impactRecall,
      autoAcceptanceConfidence,
      failedMerges,
      merges: mergeList.length,
      autoApprovalRate: decisionsMetrics.autoApprovalRate,
      humanInterventionRate: decisionsMetrics.humanInterventionRate,
      reopenNodes: changesetMetrics.reopenNodes,
      evidenceValid: evidenceList.filter((item) => item.status === 'valid').length,
      evidenceStale: evidenceList.filter((item) => item.status === 'stale').length,
    },
    gates,
    ok: gates.every((item) => item.ok),
  }
}

/** 项目是否处于「可评估」终态：所有非系统叶子 done，且没有在途/待合并。 */
export function completionReady({ nodes, merges } = {}) {
  const list = Array.isArray(nodes) ? nodes : []
  const leaves = leafTasksOf(list)
  if (leaves.length === 0) return { ready: false, reason: 'no-leaf-tasks' }
  const active = list.filter((node) => ['queued', 'running', 'verifying'].includes(node.status))
  if (active.length > 0) return { ready: false, reason: 'active-nodes' }
  if (leaves.some((node) => node.status !== 'done')) return { ready: false, reason: 'leaves-not-done' }
  if (leaves.some((node) => acceptancePending(node))) return { ready: false, reason: 'acceptance-pending' }
  const pendingMerges = (Array.isArray(merges) ? merges : []).filter((merge) => merge.status === 'queued' || merge.status === 'merging')
  if (pendingMerges.length > 0) return { ready: false, reason: 'pending-merges' }
  return { ready: true, reason: null }
}

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store
 * @param {{record: Function}} [deps.audit]
 * @param {{notify: Function}} [deps.notifications]
 * @param {() => number} [deps.now]
 */
export function createQualityGate({ store, audit, notifications, now = Date.now } = {}) {
  if (store === null || typeof store !== 'object' || typeof store.getProject !== 'function') {
    throw new TypeError('createQualityGate({ store }) requires the opened store')
  }
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())
  const recordAudit = async (input) => {
    if (audit === null || audit === undefined || typeof audit.record !== 'function') return
    try { await audit.record(input) } catch { /* ignore */ }
  }
  const notify = async (input) => {
    if (notifications === null || notifications === undefined || typeof notifications.notify !== 'function') return
    try { await notifications.notify(input) } catch { /* ignore */ }
  }

  /**
   * 项目达到终态时评估质量门禁（只对 settings.qualityGate === true 的项目生效）。
   * 返回 `{ok, action:'done'|'paused'|'none', report}`。
   */
  async function maybeComplete({ projectId } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined || project.status !== 'running') return { ok: false, code: 'not-running', action: 'none' }
    if (!isRecord(project.settings) || project.settings.qualityGate !== true) return { ok: true, action: 'none' }
    const nodes = store.listNodes(projectId)
    const merges = typeof store.listMerges === 'function' ? store.listMerges(projectId) : []
    const ready = completionReady({ nodes, merges })
    if (ready.ready !== true) return { ok: true, action: 'none', reason: ready.reason }
    const report = computeQualityReport({
      project,
      nodes,
      evidence: store.listEvidence(projectId),
      decisions: store.listDecisions(projectId),
      changesets: store.listChangesets(projectId),
      merges,
    })
    const failedGates = report.gates.filter((gate) => gate.ok !== true).map((gate) => gate.id)
    if (report.ok === true) {
      await store.updateProject(projectId, {
        status: 'done',
        statusReason: { code: 'quality-gate-passed', message: '质量门禁通过', at: timestamp(), report },
      })
      await recordAudit({
        actor: { kind: 'engine', id: 'quality-gate' },
        action: 'quality:gate-pass',
        source: 'engine',
        projectId,
        target: { kind: 'project', projectId },
        detail: { metrics: report.metrics, thresholds: report.thresholds },
      })
      await notify({
        projectId,
        nodeId: null,
        kind: 'quality-gate',
        dedupeKey: `quality:${projectId}:passed`,
        message: `项目「${project.name ?? projectId}」质量门禁通过（证据覆盖 ${Math.round(report.metrics.evidenceCoverage * 100)}%，失效 ${Math.round(report.metrics.staleEvidenceRate * 100)}%），已标记完成。`,
      })
      return { ok: true, action: 'done', report }
    }
    await store.updateProject(projectId, {
      status: 'paused',
      statusReason: { code: 'quality-gate-failed', message: `质量门禁未通过：${failedGates.join(', ')}`, at: timestamp(), report },
    })
    await recordAudit({
      actor: { kind: 'engine', id: 'quality-gate' },
      action: 'quality:gate-fail',
      source: 'engine',
      projectId,
      target: { kind: 'project', projectId },
      detail: { failedGates, metrics: report.metrics, thresholds: report.thresholds },
    })
    await notify({
      projectId,
      nodeId: null,
      kind: 'quality-gate',
      dedupeKey: `quality:${projectId}:failed`,
      message: `项目「${project.name ?? projectId}」质量门禁未通过（${failedGates.join(', ')}），已暂停；可在项目详情查看指标并调整阈值/修复后继续。`,
    })
    return { ok: true, action: 'paused', failedGates, report }
  }

  return { maybeComplete }
}
