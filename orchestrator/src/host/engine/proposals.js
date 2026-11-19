/**
 * 提议生命周期（P4-02，spec §9.5）：proposals 表之上的纯服务。
 *
 * - `submit`：节点会话/主 agent 提交变更提议；同 `(nodeId, changeClass)` 的
 *   pending/snoozed 合并为一条（保留 proposalId/createdAt）；
 * - `decide`：人工 approve/reject；带 `expectedVersion`（= baseNodeVersion）时
 *   快照过期返回 `stale-view`；
 * - `snooze`：稍后 2h（默认），进项目卡待办；`wakeSnoozed` 到点回到 pending；
 * - `expire`：pending 超过 24h → expired；
 * - `summarize`：节点的未决提议摘要（影响卡/详情待办用）。
 *
 * 批准后的传播执行属 P4-04；本模块只落状态，不改节点。
 */
import { PROPOSAL_CHANGE_CLASSES, PROPOSAL_TTL_MS } from '../domain.js'

/** 默认 snooze 时长：2h（spec §9.5）。 */
export const PROPOSAL_SNOOZE_MS = 2 * 60 * 60 * 1000

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''
const fail = (code, message) => ({ ok: false, code, message })
const timestampOf = (now) => (Number.isFinite(now()) ? now() : Date.now())

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store（putProposal/getProposal/listProposals/getNode/getProject）
 * @param {() => number} [deps.now]
 * @param {number} [deps.ttlMs]
 * @param {() => string} [deps.createProposalId]
 * @returns {object} proposal service
 */
export function createProposalService({ store, now = Date.now, ttlMs = PROPOSAL_TTL_MS, createProposalId } = {}) {
  if (store === null || typeof store !== 'object'
    || typeof store.putProposal !== 'function' || typeof store.listProposals !== 'function') {
    throw new TypeError('createProposalService({ store }) requires the opened store')
  }
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : PROPOSAL_TTL_MS
  const idFactory = typeof createProposalId === 'function'
    ? createProposalId
    : () => `prop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

  /** 未决（pending 或 snoozed）才算「同键合并」的目标。 */
  const activeOf = (projectId, nodeId, changeClass) => store.listProposals(projectId)
    .find((proposal) => proposal.nodeId === nodeId
      && proposal.changeClass === changeClass
      && (proposal.status === 'pending' || proposal.status === 'snoozed'))

  return {
    /**
     * 提交/合并一条提议。
     *
     * @param {{projectId: string, nodeId: string, changeClass: string, patch?: object, rationale?: string, baseNodeVersion?: number, basePlanVersion?: number, origin?: string}} input
     */
    async submit({
      projectId, nodeId, changeClass, patch, rationale, baseNodeVersion, basePlanVersion, origin = 'agent',
    } = {}) {
      if (!nonEmpty(projectId)) return fail('invalid-arguments', 'projectId 必填')
      if (!nonEmpty(nodeId)) return fail('invalid-arguments', 'nodeId 必填')
      if (!PROPOSAL_CHANGE_CLASSES.includes(changeClass)) return fail('invalid-change-class', `未知 changeClass：${String(changeClass)}`)
      if (!isRecord(patch)) return fail('invalid-patch', 'patch 必须是对象')
      const node = store.getNode(projectId, nodeId)
      if (node === undefined || node === null) return fail('unknown-node', `节点不存在：${nodeId}`)
      const project = store.getProject(projectId)
      const existing = activeOf(projectId, nodeId, changeClass)
      const currentTime = timestampOf(now)
      if (existing !== undefined) {
        const saved = await store.putProposal({
          ...existing,
          patch,
          rationale: typeof rationale === 'string' ? rationale.slice(0, 2000) : existing.rationale,
          baseNodeVersion: Number.isInteger(baseNodeVersion) ? baseNodeVersion : existing.baseNodeVersion,
          basePlanVersion: Number.isInteger(basePlanVersion) ? basePlanVersion : existing.basePlanVersion,
          origin: typeof origin === 'string' ? origin : existing.origin,
          status: 'pending',
          snoozedUntil: null,
        })
        return saved.ok ? { ok: true, proposal: saved.proposal, merged: true } : saved
      }
      const proposalId = idFactory()
      const saved = await store.putProposal({
        proposalId,
        projectId,
        nodeId,
        changeClass,
        patch,
        rationale: typeof rationale === 'string' ? rationale.slice(0, 2000) : '',
        baseNodeVersion: Number.isInteger(baseNodeVersion)
          ? baseNodeVersion
          : (Number.isInteger(node.version) ? node.version : null),
        basePlanVersion: Number.isInteger(basePlanVersion)
          ? basePlanVersion
          : (Number.isInteger(project?.planVersion) ? project.planVersion : null),
        origin: typeof origin === 'string' ? origin : 'agent',
        status: 'pending',
        expiresAt: currentTime + ttl,
      })
      return saved.ok ? { ok: true, proposal: saved.proposal, merged: false } : saved
    },

    /**
     * 人工批准/驳回。`expectedVersion` 命中 proposal.baseNodeVersion；过期返回 stale-view。
     */
    async decide({ proposalId, action, by = 'user', reason = '', expectedVersion } = {}) {
      if (!nonEmpty(proposalId)) return fail('invalid-arguments', 'proposalId 必填')
      if (action !== 'approve' && action !== 'reject') return fail('invalid-action', `未知 action：${String(action)}`)
      const proposal = store.getProposal(proposalId)
      if (proposal === undefined) return fail('unknown-proposal', `提议不存在：${proposalId}`)
      if (proposal.status !== 'pending' && proposal.status !== 'snoozed') {
        return fail('invalid-status', `提议状态 ${proposal.status} 不能决策`)
      }
      if (Number.isInteger(expectedVersion) && Number.isInteger(proposal.baseNodeVersion)
        && expectedVersion !== proposal.baseNodeVersion) {
        return fail('stale-view', '节点版本已变化，请刷新后重试')
      }
      const saved = await store.putProposal({
        ...proposal,
        status: action === 'approve' ? 'approved' : 'rejected',
        decidedBy: nonEmpty(by) ? by.slice(0, 200) : 'user',
        decidedAt: timestampOf(now),
        decisionNote: typeof reason === 'string' ? reason.slice(0, 2000) : '',
        snoozedUntil: null,
      })
      return saved.ok ? { ok: true, proposal: saved.proposal } : saved
    },

    /** 稍后处理（默认 2h）；不丢待办。 */
    async snooze({ proposalId, by = 'user', until } = {}) {
      if (!nonEmpty(proposalId)) return fail('invalid-arguments', 'proposalId 必填')
      const proposal = store.getProposal(proposalId)
      if (proposal === undefined) return fail('unknown-proposal', `提议不存在：${proposalId}`)
      if (proposal.status !== 'pending' && proposal.status !== 'snoozed') {
        return fail('invalid-status', `提议状态 ${proposal.status} 不能 snooze`)
      }
      const currentTime = timestampOf(now)
      const snoozedUntil = Number.isFinite(until) ? until : currentTime + PROPOSAL_SNOOZE_MS
      const saved = await store.putProposal({
        ...proposal,
        status: 'snoozed',
        snoozedUntil,
        decidedBy: nonEmpty(by) ? by.slice(0, 200) : 'user',
      })
      return saved.ok ? { ok: true, proposal: saved.proposal } : saved
    },

    /** snooze 到点的提议回到 pending（影响卡/待办重新出现）。 */
    async wakeSnoozed({ projectId } = {}) {
      const currentTime = timestampOf(now)
      const woken = []
      for (const proposal of store.listProposals(projectId)) {
        if (proposal.status !== 'snoozed') continue
        if (!Number.isFinite(proposal.snoozedUntil) || proposal.snoozedUntil > currentTime) continue
        const saved = await store.putProposal({ ...proposal, status: 'pending', snoozedUntil: null })
        if (saved.ok === true) woken.push(saved.proposal.proposalId)
      }
      return { ok: true, woken }
    },

    /** 超期 pending → expired（24h）。 */
    async expire({ projectId } = {}) {
      const currentTime = timestampOf(now)
      const expired = []
      for (const proposal of store.listProposals(projectId)) {
        if (proposal.status !== 'pending') continue
        if (!Number.isFinite(proposal.expiresAt) || proposal.expiresAt > currentTime) continue
        const saved = await store.putProposal({ ...proposal, status: 'expired' })
        if (saved.ok === true) expired.push(saved.proposal.proposalId)
      }
      return { ok: true, expired }
    },

    /** 刷新时先做一遍过期/唤醒（P4-03 的影响卡数据面入口）。 */
    async sweep({ projectId } = {}) {
      const expired = await this.expire({ projectId })
      const woken = await this.wakeSnoozed({ projectId })
      return { ok: true, expired: expired.expired, woken: woken.woken }
    },

    /** 节点未决提议摘要（pending + snoozed），按 createdAt 升序。 */
    summarize({ projectId, nodeId } = {}) {
      const items = store.listProposals(projectId)
        .filter((proposal) => (nodeId === undefined || proposal.nodeId === nodeId)
          && (proposal.status === 'pending' || proposal.status === 'snoozed'))
        .map((proposal) => ({
          proposalId: proposal.proposalId,
          nodeId: proposal.nodeId,
          changeClass: proposal.changeClass,
          rationale: proposal.rationale,
          baseNodeVersion: proposal.baseNodeVersion,
          status: proposal.status,
          snoozedUntil: proposal.snoozedUntil,
          expiresAt: proposal.expiresAt,
          createdAt: proposal.createdAt,
        }))
      return { ok: true, count: items.length, items }
    },
  }
}
