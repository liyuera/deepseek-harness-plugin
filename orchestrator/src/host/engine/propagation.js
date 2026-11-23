/**
 * 影响传播执行（P4-04，spec §9.2–§9.4）。
 *
 * 前提：proposal 已人工批准（status=approved）。执行：
 *   1. 重新计算影响面 + auto/human 判定（`decidePropagation`）；
 *   2. auto：应用 patch（spec 字段 bump `version`；contract 置 `freezeState=pending`、
 *      `frozenVersion+1`）→ 下游 `done/ready` 标 `stale`，`queued` 先回 `ready` 再标 stale；
 *      `running/verifying` 不打断（记 deferred）；
 *   3. human：创建 `sys:gate-<proposalId>`（awaiting-human），受影响分支
 *      `blocked(gate-pending)`（ready/stale/queued；running 记 deferred）；
 *   4. effect 幂等：proposal 落 `appliedAt/effect`，重复执行返回 `already:true`，不重复 bump/标 stale。
 *
 * 结构删减（patch.deletes）不自动执行：这类 patch 只走人工影响门禁（P4-05 处理）。
 */
import { computeImpact, decidePropagation } from './impact.js'
import { invalidateEvidenceFor } from './evidence-invalidation.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const fail = (code, message) => ({ ok: false, code, message })
const ACTIVE_STATUSES = new Set(['running', 'verifying'])
const SPEC_FIELDS = new Set(['intent', 'acceptance', 'scope', 'checks', 'contract', 'artifact'])
/** patch 里出现也必须忽略的引擎/宿主字段（防止提议改写状态与会话）。 */
const BLOCKED_PATCH_KEYS = new Set([
  'id', 'projectId', 'status', 'activeSessionId', 'lastAttemptId',
  'chatSessionId', 'chatParentSessionId', 'chatSandboxPinned',
  'stalled', 'blockedReason', 'createdAt', 'updatedAt', 'version',
])

/**
 * @param {object} deps
 * @param {object} deps.store
 * @param {() => number} [deps.now]
 * @param {(proposal: object) => string} [deps.createGateId]
 * @returns {{execute: Function}}
 */
export function createPropagationService({ store, now = Date.now, createGateId } = {}) {
  if (store === null || typeof store !== 'object'
    || typeof store.getProposal !== 'function' || typeof store.putProposal !== 'function') {
    throw new TypeError('createPropagationService({ store }) requires the opened store')
  }
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())
  const gateIdOf = typeof createGateId === 'function'
    ? createGateId
    : (proposal) => `sys:gate-${proposal.proposalId}`

  const rootIdOf = (projectId) => {
    const root = store.listNodes(projectId).find((node) => node.kind === 'project')
    return root === undefined ? null : root.id
  }

  /** 应用已批准 patch：只合并节点已知字段（NODE_SCHEMA 归一化），spec 字段 bump version。
   *  引擎/宿主字段（status/会话/attempt/阻塞）不允许被 patch 改写，且必须原样保留。 */
  async function applyPatch({ projectId, node, proposal }) {
    const patch = isRecord(proposal.patch) ? proposal.patch : {}
    const specTouched = Object.keys(patch).some((key) => SPEC_FIELDS.has(key))
    const next = { ...node }
    for (const [key, value] of Object.entries(patch)) {
      if (BLOCKED_PATCH_KEYS.has(key)) continue
      next[key] = value
    }
    next.projectId = projectId
    next.id = node.id
    next.status = node.status
    if (specTouched) next.version = (Number.isInteger(node.version) ? node.version : 1) + 1
    if (proposal.changeClass === 'contract') {
      next.freezeState = 'pending'
      next.frozenVersion = (Number.isInteger(node.frozenVersion) ? node.frozenVersion : 0) + 1
    }
    const written = await store.putNode(next)
    return written.ok ? { ok: true, node: written.node } : written
  }

  /** 下游 stale 标记；queued 先回 ready；running/verifying 记 deferred。 */
  async function markStale({ projectId, impact, changeClass }) {
    const markedStale = []
    const deferred = []
    for (const item of impact.downstream) {
      const node = store.getNode(projectId, item.nodeId)
      if (node === undefined) continue
      if (ACTIVE_STATUSES.has(node.status)) {
        deferred.push({ nodeId: node.id, reason: 'running' })
        continue
      }
      if (node.status === 'done' || node.status === 'ready') {
        const stale = await store.transition(projectId, node.id, {
          to: 'stale',
          event: 'stale',
          reason: { code: `stale-${changeClass}`, message: `${item.via} 上游变更` },
        })
        if (stale.ok === true) markedStale.push(node.id)
      } else if (node.status === 'queued') {
        const released = await store.transition(projectId, node.id, { to: 'ready', event: 'release' })
        if (released.ok === true) {
          const stale = await store.transition(projectId, node.id, { to: 'stale', event: 'stale' })
          if (stale.ok === true) markedStale.push(node.id)
        }
      }
    }
    return { markedStale, deferred }
  }

  /** 人工影响门禁：sys:gate + 受影响分支 blocked(gate-pending)。 */
  async function createGate({ projectId, proposal, impact, targets }) {
    const gateId = gateIdOf(proposal)
    const existing = store.getNode(projectId, gateId)
    const gated = []
    const deferred = []
    if (existing === undefined) {
      const parentId = rootIdOf(projectId)
      if (parentId === null) return fail('unknown-root', '项目缺少根节点，无法创建影响门禁')
      const node = store.getNode(projectId, proposal.nodeId)
      const written = await store.putNode({
        id: gateId,
        projectId,
        parentId,
        kind: 'gate',
        name: `影响审批：${isRecord(node) ? node.name : proposal.nodeId}`,
        status: 'awaiting-human',
        system: true,
        acceptance: ['人工确认影响面后继续'],
        waitFor: proposal.proposalId,
      })
      if (written.ok !== true) return written
    }
    for (const item of targets) {
      const node = store.getNode(projectId, item.nodeId)
      if (node === undefined) continue
      if (ACTIVE_STATUSES.has(node.status)) {
        deferred.push({ nodeId: node.id, reason: 'running' })
        continue
      }
      if (node.status === 'ready' || node.status === 'stale') {
        const blocked = await store.transition(projectId, node.id, {
          to: 'blocked',
          event: 'block',
          reason: { code: 'gate-pending', message: `等待影响审批：${gateId}` },
        })
        if (blocked.ok === true) gated.push(node.id)
      } else if (node.status === 'queued') {
        const released = await store.transition(projectId, node.id, { to: 'ready', event: 'release' })
        if (released.ok === true) {
          const blocked = await store.transition(projectId, node.id, {
            to: 'blocked',
            event: 'block',
            reason: { code: 'gate-pending', message: `等待影响审批：${gateId}` },
          })
          if (blocked.ok === true) gated.push(node.id)
        }
      }
    }
    return { gateId, gated, deferred }
  }

  async function recordEffect(proposal, effect) {
    const saved = await store.putProposal({
      ...proposal,
      appliedAt: timestamp(),
      effect,
    })
    return saved.ok ? saved.proposal : null
  }

  /**
   * 影响门禁决策（P4-05）：approve → 门禁 done + 当时 blocked(gate-pending) 的分支
   * 解阻并标 stale 重排；reject → 门禁 cancelled，受影响分支保持 blocked(gate-rejected)。
   *
   * @param {{projectId: string, gateId: string, action: 'approve'|'reject', by?: string}} input
   */
  async function decideGate({ projectId, gateId, action, by = 'user' } = {}) {
    if (typeof projectId !== 'string' || projectId === '') return fail('invalid-arguments', 'projectId 必填')
    if (typeof gateId !== 'string' || gateId === '') return fail('invalid-arguments', 'gateId 必填')
    if (action !== 'approve' && action !== 'reject') return fail('invalid-action', `未知 action：${String(action)}`)
    const gate = store.getNode(projectId, gateId)
    if (gate === undefined) return fail('unknown-gate', `门禁不存在：${gateId}`)
    if (gate.kind !== 'gate' || gate.system !== true) return fail('invalid-gate', '不是系统影响门禁')
    if (gate.status !== 'awaiting-human') return fail('invalid-status', `门禁状态 ${gate.status} 不能决策`)
    const proposal = typeof gate.waitFor === 'string' && gate.waitFor !== '' ? store.getProposal(gate.waitFor) : undefined
    if (proposal === undefined) return fail('unknown-proposal', '门禁关联的提议不存在')
    const effect = isRecord(proposal.effect) ? proposal.effect : {}
    const gated = Array.isArray(effect.gated) ? effect.gated.filter((id) => typeof id === 'string') : []
    const timestampValue = timestamp()

    if (action === 'reject') {
      const cancelled = await store.transition(projectId, gateId, { to: 'cancelled', event: 'cancel' })
      if (cancelled.ok !== true) return cancelled
      const saved = await store.putProposal({
        ...proposal,
        effect: { ...effect, gateDecision: { action: 'rejected', by, at: timestampValue } },
      })
      return { ok: true, gateId, rejected: true, proposal: saved.ok ? saved.proposal : proposal }
    }

    const unblocked = []
    const stale = []
    for (const nodeId of gated) {
      const node = store.getNode(projectId, nodeId)
      if (node === undefined) continue
      if (node.status !== 'blocked') continue
      const unblock = await store.transition(projectId, nodeId, { to: 'ready', event: 'unblock' })
      if (unblock.ok !== true) continue
      unblocked.push(nodeId)
      // 门禁批准后的下游重做：ready → stale，重新进调度（scheduler stale→queued）。
      const marked = await store.transition(projectId, nodeId, { to: 'stale', event: 'stale' })
      if (marked.ok === true) stale.push(nodeId)
    }
    const doneGate = await store.transition(projectId, gateId, { to: 'done', event: 'human-approve' })
    if (doneGate.ok !== true) return doneGate
    const invalidatedEvidence = await invalidateEvidenceFor({
      store,
      projectId,
      nodeIds: [proposal.nodeId, ...stale],
      code: 'propagation',
      message: `影响门禁 ${gateId} 批准`,
    })
    const saved = await store.putProposal({
      ...proposal,
      effect: { ...effect, gateDecision: { action: 'approved', by, at: timestampValue } },
    })
    return {
      ok: true,
      gateId,
      approved: true,
      unblocked,
      stale,
      evidenceInvalidated: invalidatedEvidence,
      proposal: saved.ok ? saved.proposal : proposal,
    }
  }

  return {
    decideGate,
    /**
     * 执行已批准提议的传播（幂等）。
     *
     * @param {{proposalId: string, by?: string}} input
     */
    async execute({ proposalId, by = 'user' } = {}) {
      if (typeof proposalId !== 'string' || proposalId === '') return fail('invalid-arguments', 'proposalId 必填')
      const proposal = store.getProposal(proposalId)
      if (proposal === undefined) return fail('unknown-proposal', `提议不存在：${proposalId}`)
      if (proposal.status !== 'approved') return fail('invalid-status', `提议状态 ${proposal.status} 不能执行传播`)
      if (Number.isFinite(proposal.appliedAt)) {
        return { ok: true, already: true, appliedAt: proposal.appliedAt, effect: proposal.effect, by }
      }
      const project = store.getProject(proposal.projectId)
      if (project === undefined) return fail('unknown-project', `项目不存在：${proposal.projectId}`)
      const nodes = store.listNodes(proposal.projectId)
      const edges = store.listEdges(proposal.projectId)
      const impact = computeImpact({
        nodes,
        edges,
        changedNodeId: proposal.nodeId,
        changeClass: proposal.changeClass,
      })
      const targets = [...impact.downstream, ...impact.siblings]
      const runningAffected = targets.some((item) => {
        const node = store.getNode(proposal.projectId, item.nodeId)
        return node !== undefined && ACTIVE_STATUSES.has(node.status)
      })
      const deletes = isRecord(proposal.patch) && Array.isArray(proposal.patch.deletes)
        ? proposal.patch.deletes.length
        : 0
      const decision = decidePropagation({
        impact,
        settings: isRecord(project.settings) ? project.settings : {},
        changeClass: proposal.changeClass,
        runningAffected,
        structuralDeletes: deletes,
        origin: proposal.origin === 'propagation' ? 'propagation' : 'user',
      })

      if (decision.mode === 'none') {
        const effect = { mode: 'none', reasons: decision.reasons, markedStale: [], gated: [], deferred: [] }
        const saved = await recordEffect(proposal, effect)
        return { ok: true, already: false, mode: 'none', effect, proposal: saved }
      }

      // 提议本身已经人工批准：patch（含 contract freeze pending / frozenVersion+1）先落地；
      // 影响门禁只管「传播动作」（stale/blocked）是否允许自动执行。
      const node = store.getNode(proposal.projectId, proposal.nodeId)
      if (node === undefined) return fail('unknown-node', `节点不存在：${proposal.nodeId}`)
      const applied = await applyPatch({ projectId: proposal.projectId, node, proposal })
      if (applied.ok !== true) return applied

      if (decision.mode === 'human') {
        const gate = await createGate({ projectId: proposal.projectId, proposal, impact, targets })
        if (gate.ok === false) return gate
        const effect = {
          mode: 'human',
          reasons: decision.reasons,
          appliedNode: { nodeId: node.id, version: applied.node.version },
          gateId: gate.gateId,
          gated: gate.gated,
          deferred: gate.deferred,
          affectedCount: targets.length,
        }
        const saved = await recordEffect(proposal, effect)
        return { ok: true, already: false, mode: 'human', gateId: gate.gateId, gated: gate.gated, deferred: gate.deferred, effect, proposal: saved }
      }

      // auto：下游 stale（patch 已在上方应用）
      const stale = await markStale({ projectId: proposal.projectId, impact, changeClass: proposal.changeClass })
      const invalidatedEvidence = await invalidateEvidenceFor({
        store,
        projectId: proposal.projectId,
        nodeIds: [proposal.nodeId, ...stale.markedStale, ...stale.deferred.map((item) => item.nodeId)],
        code: 'propagation',
        message: `提议 ${proposal.proposalId} 传播`,
      })
      const effect = {
        mode: 'auto',
        reasons: decision.reasons,
        appliedNode: { nodeId: node.id, version: applied.node.version },
        markedStale: stale.markedStale,
        deferred: stale.deferred,
        evidenceInvalidated: invalidatedEvidence,
        affectedCount: targets.length,
      }
      const saved = await recordEffect(proposal, effect)
      return { ok: true, already: false, mode: 'auto', effect, node: applied.node, evidenceInvalidated: invalidatedEvidence, proposal: saved }
    },
  }
}
