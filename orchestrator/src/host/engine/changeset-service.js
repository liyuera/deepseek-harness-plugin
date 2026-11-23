/**
 * 变更集服务（S1-09/S1-10/S1-11）：需求登记、变更集预览/应用、失效传播执行。
 *
 * 写路径（v2 设计 I1/I4）：
 *   preview → 生成 draft changeset（含 ops/影响/风险/失效计划/内容哈希）+ 基线树版本
 *   apply   → 校验 subjectHash/决策（或策略自动批准）→ 写需求/节点/边 → 标 stale
 *             → 证据失效 → 写新树版本 → 更新项目 planVersion → changeset applied
 *
 * 所有判定用纯模块（changeset/traceability/policy/decision），本文件只做存储编排与审计。
 * 注意：预览会补一份基线 treeVersion（旧项目迁移）；不改写历史记录。
 */
import { NODE_SCHEMA, REQUIREMENT_SCHEMA, normalizePlanNode, validateGraph } from '../domain.js'
import {
  applyChangesetOps, buildChangeset, changesetView, markChangesetApplied,
  markChangesetClosed, subjectOfChangeset, taskTreeOf,
} from './changeset.js'
import { checksHashOf, treeHashOf } from './tree-version.js'
import { computeProgress } from './traceability.js'
import { budgetLimits } from './budget.js'
import { evaluatePolicy, POLICY_ID, POLICY_VERSION } from './policy.js'
import { consumeDecision, issueDecision, normalizeApprovals, revokeDecision, subjectHashOf, verifyDecision } from './decision.js'
import { invalidateEvidenceFor } from './evidence-invalidation.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''
const fail = (code, message) => ({ ok: false, code, message })

/** 变更集允许改的节点字段（结构/契约/human-only 字段留给人工或后续策略）。 */
export const CHANGESET_PATCH_FIELDS = Object.freeze([
  'name', 'intent', 'acceptance', 'acceptanceItems', 'scope', 'checks', 'requirementIds', 'cat', 'order',
])

/** 系统策略审批者身份（与作者分离；S3 会替换为风险分级审批）。 */
export const POLICY_APPROVER_ID = 'orchestrator-policy-engine'

const leafCountOf = (nodes) => {
  const children = new Set(nodes.filter((node) => node.parentId !== null && node.parentId !== undefined).map((node) => node.parentId))
  return nodes.filter((node) => node.system !== true && !children.has(node.id)).length
}

const requirementIdOf = (value) => (typeof value === 'string' ? value : value?.requirementId)

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store（可带 audit/pubsub 包装）
 * @param {(input: object) => Promise<unknown>} [deps.audit] 审计记录器（audit.record）
 * @param {() => number} [deps.now]
 */
export function createChangesetService({ store, audit, startEngine, now = Date.now } = {}) {
  if (store === null || typeof store !== 'object' || typeof store.getProject !== 'function') {
    throw new TypeError('createChangesetService({ store }) requires the opened store')
  }
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())
  const auditOf = (input) => {
    if (typeof audit !== 'function') return
    try { void audit(input) } catch { /* 审计失败不影响主流程 */ }
  }

  const treeOf = (projectId) => taskTreeOf(store.listNodes(projectId), store.listEdges(projectId))
  const evidenceOf = (projectId) => store.listEvidence(projectId)

  const leafIdsOf = (nodes) => {
    const children = new Set(nodes.filter((node) => node.parentId !== null && node.parentId !== undefined).map((node) => node.parentId))
    return new Set(nodes.filter((node) => node.system !== true && !children.has(node.id)).map((node) => node.id))
  }

  /** 基线树版本：存在且哈希一致直接复用；旧项目/手工漂移则补一个新版本（不改写旧记录）。 */
  async function ensureBaseline(projectId) {
    const project = store.getProject(projectId)
    if (project === undefined) throw new Error(`unknown-project:${projectId}`)
    const tree = treeOf(projectId)
    const hash = treeHashOf(tree)
    const existing = store.getTreeVersion(projectId, project.planVersion)
    if (existing !== undefined && existing.hash === hash) return { project, tree, version: project.planVersion }
    const version = existing === undefined ? Math.max(0, project.planVersion) : project.planVersion + 1
    const written = await store.putTreeVersion({
      version,
      projectId,
      parentVersion: version > 0 ? version - 1 : null,
      changesetId: null,
      hash,
      checksHash: checksHashOf(tree.nodes),
      nodeCount: tree.nodes.length,
      leafCount: leafIdsOf(tree.nodes).size,
      snapshot: tree,
      approval: null,
      createdAt: timestamp(),
    })
    if (!written.ok) throw new Error(`tree-version-write-failed:${written.code ?? ''}`)
    const updated = version === project.planVersion
      ? project
      : await store.updateProject(projectId, {
        planVersion: version,
        approvedPlanVersion: project.approvedPlanVersion === null ? null : version,
      })
    if (updated !== undefined && updated.ok === false) throw new Error(`project-update-failed:${updated.code ?? ''}`)
    // 基线漂移/迁移后，基于旧基线的草案已不可应用：标 superseded（保留审计）。
    for (const draft of store.listChangesets(projectId)) {
      if (draft.status !== 'draft' || draft.baseVersion >= version) continue
      await store.putChangeset(markChangesetClosed(draft, { status: 'superseded', now: timestamp() }))
    }
    const fresh = updated !== undefined && updated.ok === true ? updated.project : store.getProject(projectId)
    return { project: fresh, tree, version, rebaselined: true }
  }

  /** 需求增量归一化：added/updated/removed → 可写对象 + 应用后的 active 列表。 */
  async function normalizeRequirementDelta({ projectId, raw, author }) {
    const input = isRecord(raw) ? raw : {}
    const existing = store.listRequirements(projectId)
    const byId = new Map(existing.map((requirement) => [requirement.requirementId, requirement]))
    const now = timestamp()
    const added = []
    const updated = []
    const removed = []
    const source = isRecord(author) && author.kind === 'agent'
      ? { kind: 'agent', sessionId: nonEmpty(author.id) ? author.id : null, messageId: null }
      : { kind: 'agent', sessionId: null, messageId: null }
    // 变更集内容哈希要能对同一语义变更稳定复算：需求增量里去掉时间戳（写入时再补）。
    const stripTimes = (record) => {
      const { createdAt, updatedAt, ...rest } = record
      void createdAt
      void updatedAt
      return rest
    }
    for (const [index, item] of (Array.isArray(input.added) ? input.added : []).entries()) {
      const candidate = isRecord(item) ? item : {}
      const requirementId = nonEmpty(candidate.requirementId)
        ? candidate.requirementId
        : `req-${now.toString(36)}-${index + 1}`
      const parsed = REQUIREMENT_SCHEMA.parse({
        requirementId,
        projectId,
        statement: candidate.statement,
        priority: candidate.priority,
        status: candidate.status,
        acceptance: candidate.acceptance,
        source,
        createdAt: now,
        updatedAt: now,
      })
      if (!parsed.ok) return { ok: false, code: 'invalid-requirement', message: parsed.message }
      if (byId.has(requirementId)) {
        return { ok: false, code: 'duplicate-requirement', message: `需求已存在：${requirementId}` }
      }
      added.push(stripTimes(parsed.value))
    }
    for (const item of (Array.isArray(input.updated) ? input.updated : [])) {
      const candidate = isRecord(item) ? item : {}
      const requirementId = requirementIdOf(candidate)
      const base = byId.get(requirementId)
      if (!nonEmpty(requirementId) || base === undefined) {
        return { ok: false, code: 'unknown-requirement', message: `需求不存在：${String(requirementId)}` }
      }
      const patch = isRecord(candidate.patch) ? candidate.patch : {}
      const unknown = Object.keys(patch).filter((key) => !['statement', 'priority', 'acceptance', 'status'].includes(key))
      if (unknown.length > 0) return { ok: false, code: 'invalid-requirement', message: `未知需求字段：${unknown.join(', ')}` }
      const parsed = REQUIREMENT_SCHEMA.parse({ ...base, ...patch, requirementId, projectId, updatedAt: now })
      if (!parsed.ok) return { ok: false, code: 'invalid-requirement', message: parsed.message }
      updated.push({ requirementId, before: stripTimes(base), after: stripTimes(parsed.value) })
    }
    for (const item of (Array.isArray(input.removed) ? input.removed : [])) {
      const requirementId = requirementIdOf(item)
      if (!nonEmpty(requirementId)) return { ok: false, code: 'invalid-requirement', message: 'removed 缺 requirementId' }
      removed.push({
        requirementId,
        ...(isRecord(item) && typeof item.reason === 'string' && item.reason !== '' ? { reason: item.reason.slice(0, 500) } : {}),
      })
    }
    const delta = { added, updated, removed }
    const after = new Map(byId)
    for (const requirement of added) after.set(requirement.requirementId, requirement)
    for (const change of updated) after.set(change.requirementId, change.after)
    for (const change of removed) {
      const base = after.get(change.requirementId)
      if (base !== undefined) {
        after.set(change.requirementId, { ...base, status: 'dropped', droppedReason: change.reason ?? '' })
      }
    }
    return { ok: true, delta, after: [...after.values()] }
  }

  /**
   * 纯变换：把用户提交的 node/edge 变更叠到当前任务树上。
   * @returns {{ok:true, nodes:object[], edges:object[]} | {ok:false, code:string, message:string}}
   */
  function applyChangesToTree({ projectId, baseTree, changes }) {
    const input = isRecord(changes) ? changes : {}
    const nodes = baseTree.nodes.map((node) => ({ ...node }))
    const edges = baseTree.edges.map((edge) => ({ ...edge }))
    const byId = new Map(nodes.map((node) => [node.id, node]))
    const now = timestamp()
    for (const item of Array.isArray(input.nodes) ? input.nodes : []) {
      const change = isRecord(item) ? item : {}
      const op = change.op
      if (op === 'add') {
        const candidate = isRecord(change.node) ? change.node : {}
        if (!nonEmpty(candidate.id) || !nonEmpty(candidate.kind) || !nonEmpty(candidate.name)) {
          return { ok: false, code: 'invalid-change', message: 'add 需要 node.id/kind/name' }
        }
        if (byId.has(candidate.id)) return { ok: false, code: 'duplicate-id', message: `节点已存在：${candidate.id}` }
        const normalized = normalizePlanNode({ ...candidate, id: candidate.id }, projectId)
        normalized.createdAt = now
        normalized.updatedAt = now
        nodes.push(normalized)
        byId.set(normalized.id, normalized)
        continue
      }
      if (op === 'update') {
        const nodeId = nonEmpty(change.nodeId) ? change.nodeId : change.node?.id
        const base = byId.get(nodeId)
        if (base === undefined) return { ok: false, code: 'unknown-node', message: `节点不存在：${String(nodeId)}` }
        const patch = isRecord(change.patch) ? change.patch : {}
        const unknown = Object.keys(patch).filter((key) => !CHANGESET_PATCH_FIELDS.includes(key))
        if (unknown.length > 0) {
          return { ok: false, code: 'invalid-change', message: `字段不允许经变更集修改：${unknown.join(', ')}` }
        }
        const merged = { ...base, ...patch, projectId, version: (Number.isInteger(base.version) ? base.version : 1) + 1, updatedAt: now }
        nodes[nodes.indexOf(base)] = merged
        byId.set(nodeId, merged)
        continue
      }
      if (op === 'remove') {
        const nodeId = nonEmpty(change.nodeId) ? change.nodeId : change.node?.id
        const base = byId.get(nodeId)
        if (base === undefined) return { ok: false, code: 'unknown-node', message: `节点不存在：${String(nodeId)}` }
        const hasChildren = nodes.some((node) => node.parentId === nodeId)
        if (hasChildren) return { ok: false, code: 'has-children', message: `节点有子节点，不能直接移除：${nodeId}` }
        const index = nodes.indexOf(base)
        nodes.splice(index, 1)
        byId.delete(nodeId)
        for (let edgeIndex = edges.length - 1; edgeIndex >= 0; edgeIndex -= 1) {
          if (edges[edgeIndex].from === nodeId || edges[edgeIndex].to === nodeId) edges.splice(edgeIndex, 1)
        }
        continue
      }
      return { ok: false, code: 'invalid-change', message: `未知 node op：${String(op)}` }
    }
    for (const item of Array.isArray(input.edges) ? input.edges : []) {
      const change = isRecord(item) ? item : {}
      if (change.op === 'add') {
        const edge = isRecord(change.edge) ? change.edge : {}
        if (!nonEmpty(edge.from) || !nonEmpty(edge.to) || !nonEmpty(edge.type)) {
          return { ok: false, code: 'invalid-change', message: 'add edge 需要 from/to/type' }
        }
        if (!byId.has(edge.from) || !byId.has(edge.to)) {
          return { ok: false, code: 'missing-endpoint', message: `边端点不存在：${edge.from}→${edge.to}` }
        }
        const id = nonEmpty(edge.id) ? edge.id : `e:${edge.from}>${edge.to}:${now}`
        if (edges.some((existing) => existing.id === id)) {
          return { ok: false, code: 'duplicate-edge-id', message: `边已存在：${id}` }
        }
        edges.push({ id, projectId, from: edge.from, to: edge.to, type: edge.type })
        continue
      }
      if (change.op === 'remove') {
        const edgeId = nonEmpty(change.edgeId) ? change.edgeId : undefined
        const target = edges.find((edge) => (edgeId !== undefined ? edge.id === edgeId : false)
          || (edgeId === undefined && isRecord(change.edge)
            && edge.from === change.edge.from && edge.to === change.edge.to && edge.type === change.edge.type))
        if (target === undefined) return { ok: false, code: 'unknown-edge', message: '要移除的边不存在' }
        edges.splice(edges.indexOf(target), 1)
        continue
      }
      return { ok: false, code: 'invalid-change', message: `未知 edge op：${String(change.op)}` }
    }
    const graph = validateGraph({ nodes, edges })
    if (!graph.ok) return { ok: false, code: graph.code ?? 'invalid-graph', message: graph.message ?? '图校验失败' }
    return { ok: true, nodes, edges }
  }

  const changeKindOf = ({ changes, requirementDelta }) => {
    const explicit = changes?.kind
    if (['initial-plan', 'plan-revision', 'requirement-change', 'manual-edit', 'propagation'].includes(explicit)) return explicit
    const hasRequirements = requirementDelta.added.length + requirementDelta.updated.length + requirementDelta.removed.length > 0
    const hasNodes = (Array.isArray(changes?.nodes) ? changes.nodes.length : 0) > 0
      || (Array.isArray(changes?.edges) ? changes.edges.length : 0) > 0
    if (hasRequirements && hasNodes) return 'requirement-change'
    if (hasRequirements) return 'requirement-change'
    if (hasNodes) return 'manual-edit'
    return 'plan-revision'
  }

  /** 预览：生成变更集草案（draft），返回影响面/策略判定/进度预估。 */
  async function preview({ projectId, changes, author } = {}) {
    if (!nonEmpty(projectId)) return fail('invalid-arguments', 'projectId 必填')
    const baseline = await ensureBaseline(projectId)
    const project = baseline.project
    const requirementResult = await normalizeRequirementDelta({
      projectId,
      raw: isRecord(changes) ? changes.requirements : null,
      author,
    })
    if (!requirementResult.ok) return requirementResult
    const next = applyChangesToTree({ projectId, baseTree: baseline.tree, changes })
    if (!next.ok) return next
    const requirementDelta = requirementResult.delta
    const kind = changeKindOf({ changes, requirementDelta })
    const changeset = buildChangeset({
      projectId,
      baseVersion: baseline.version,
      baseTree: baseline.tree,
      nextTree: { nodes: next.nodes, edges: next.edges },
      kind,
      requirementDelta,
      author: isRecord(author) ? author : { kind: 'agent', id: null },
      now: timestamp(),
    })
    const policyEvaluation = evaluatePolicy({
      tree: { nodes: next.nodes, edges: next.edges },
      requirements: requirementResult.after,
      author,
      approverId: POLICY_APPROVER_ID,
      budget: { maxTokens: budgetLimits(project).tokens },
    })
    // 同一基线的旧草案标 superseded（保留审计，避免草案堆积干扰 apply 选择）。
    for (const older of store.listChangesets(projectId)) {
      if (older.status !== 'draft' || older.baseVersion !== changeset.baseVersion) continue
      if (older.changesetId === changeset.changesetId) continue
      await store.putChangeset(markChangesetClosed(older, { status: 'superseded', now: timestamp() }))
    }
    const stored = await store.putChangeset({ ...changeset, status: 'draft' })
    if (!stored.ok) return stored
    const before = computeProgress({ nodes: baseline.tree.nodes, evidence: evidenceOf(projectId) })
    const affected = new Set((changeset.invalidation?.stale ?? []).map((item) => item.nodeId))
    const previewNodes = next.nodes.map((node) => (affected.has(node.id) && node.status === 'done'
      ? { ...node, status: 'stale' }
      : node))
    const after = computeProgress({ nodes: previewNodes, evidence: evidenceOf(projectId) })
    auditOf({
      actor: { kind: 'agent', id: author?.id ?? null },
      action: 'changeset:preview',
      source: 'tool',
      projectId,
      target: { kind: 'changeset', changesetId: changeset.changesetId },
      detail: {
        kind,
        baseVersion: changeset.baseVersion,
        toVersion: changeset.toVersion,
        counts: changeset.counts,
        verdict: policyEvaluation.verdict,
        risk: policyEvaluation.risk,
        stale: changeset.invalidation?.stale?.length ?? 0,
      },
    })
    return {
      ok: true,
      data: {
        changeset: changesetView(stored.changeset),
        policy: {
          verdict: policyEvaluation.verdict,
          risk: policyEvaluation.risk,
          reasons: policyEvaluation.reasons,
          rules: policyEvaluation.policy.rules,
        },
        treeVersion: { version: changeset.toVersion, baseVersion: changeset.baseVersion, hash: changeset.toHash, checksHash: changeset.checksHash },
        progress: {
          before: { ratio: before.ratio, validWeight: before.validWeight, totalWeight: before.totalWeight, legacy: before.legacy === true },
          after: { ratio: after.ratio, validWeight: after.validWeight, totalWeight: after.totalWeight, legacy: after.legacy === true },
        },
        requirements: {
          added: requirementDelta.added.length,
          updated: requirementDelta.updated.length,
          removed: requirementDelta.removed.length,
        },
        next: policyEvaluation.verdict === 'approve'
          ? `变更集 ${changeset.changesetId} 已生成草案（策略判定可自动批准），执行 orch_change apply 应用`
          : `变更集 ${changeset.changesetId} 已生成草案，但策略判定为 ${policyEvaluation.verdict}；需人工/审批决策后才能应用`,
      },
    }
  }

  /** 应用：校验决策（或策略自动批准）→ 写需求/节点/边 → 失效证据/标 stale → 新树版本。 */
  async function apply({ projectId, changesetId, decisionId, actor } = {}) {
    if (!nonEmpty(projectId)) return fail('invalid-arguments', 'projectId 必填')
    if (!nonEmpty(changesetId)) return fail('invalid-arguments', 'changesetId 必填')
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
    const changeset = store.getChangeset(projectId, changesetId)
    if (changeset === undefined) return fail('unknown-changeset', `变更集不存在：${changesetId}`)
    if (!['draft', 'pending-approval'].includes(changeset.status)) {
      return fail('changeset-not-applicable', `变更集状态 ${changeset.status} 不能应用`)
    }
    const liveTree = treeOf(projectId)
    const liveHash = treeHashOf(liveTree)
    if (liveHash !== changeset.baseHash) {
      return fail('changeset-stale', '当前树与变更集基线不一致（期间有其它变更），请重新 preview')
    }
    // 策略判定/审批针对「应用后的树」，而不是当前基线——否则新增需求/节点在判定时尚不存在。
    const appliedPreview = applyChangesetOps({ nodes: liveTree.nodes, edges: liveTree.edges, changeset })
    if (!appliedPreview.ok) return appliedPreview
    const nextTreeForPolicy = { nodes: appliedPreview.nodes, edges: appliedPreview.edges }
    // 先校验目标哈希再写任何东西，避免“写了一半才发现 hash 不一致”留下半应用状态。
    if (treeHashOf(nextTreeForPolicy) !== changeset.toHash) {
      return fail('apply-hash-mismatch', '变更集 ops 生成的目标树与 toHash 不一致（数据/代码版本不一致），请重新 preview')
    }
    const requirements = store.listRequirements(projectId)
    const afterMap = new Map(requirements.map((requirement) => [requirement.requirementId, requirement]))
    for (const item of changeset.requirementDelta.added) afterMap.set(item.requirementId, item)
    for (const change of changeset.requirementDelta.updated) afterMap.set(change.requirementId, change.after)
    for (const change of changeset.requirementDelta.removed) {
      const base = afterMap.get(change.requirementId)
      if (base !== undefined) afterMap.set(change.requirementId, { ...base, status: 'dropped', droppedReason: change.reason ?? '' })
    }
    const requirementsAfter = [...afterMap.values()]

    // 审批：优先外部 decision；否则策略引擎判定（低/中风险自动批准，其余升级）。
    let decision = null
    if (nonEmpty(decisionId)) {
      const found = store.getDecision(projectId, decisionId)
      if (found === undefined) return fail('unknown-decision', `决策不存在：${decisionId}`)
      const verified = verifyDecision({
        decision: found,
        subject: subjectOfChangeset(changeset),
        policyVersion: POLICY_VERSION,
        authorId: changeset.author?.id,
        now: timestamp(),
      })
      if (!verified.ok) return fail(verified.code, '审批决策不可用（已过期/已消费/主题已变化/策略版本不符）')
      if (found.verdict !== 'approve') return fail('decision-rejected', `审批判定为 ${found.verdict}，不能应用变更集`)
      decision = consumeDecision(found, { by: `changeset:${changeset.changesetId}`, now: timestamp() })
      if (!decision.ok) return fail(decision.code, '审批决策消费失败')
      await store.putDecision(decision.decision)
      decision = decision.decision
    } else {
      const evaluation = evaluatePolicy({
        tree: nextTreeForPolicy,
        requirements: requirementsAfter,
        author: changeset.author,
        approverId: POLICY_APPROVER_ID,
        budget: { maxTokens: budgetLimits(project).tokens },
      })
      if (evaluation.verdict === 'reject') {
        const rejected = markChangesetClosed(changeset, { status: 'rejected', reason: evaluation.reasons.join('；'), now: timestamp() })
        await store.putChangeset(rejected)
        auditOf({
          actor: { kind: 'system', id: POLICY_APPROVER_ID },
          action: 'changeset:reject',
          source: 'engine',
          projectId,
          target: { kind: 'changeset', changesetId: changeset.changesetId },
          result: { ok: false, code: 'policy-reject' },
          detail: { reasons: evaluation.reasons, risk: evaluation.risk },
        })
        return { ok: false, code: 'policy-reject', message: `策略拒绝：${evaluation.reasons.join('；')}`, policy: evaluation }
      }
      if (evaluation.verdict === 'escalate') {
        // 落一条 escalate 决策（审计 + 过期），等待人工用 orch_change decide 审批。
        const escalated = issueDecision({
          projectId,
          kind: 'changeset',
          subject: subjectOfChangeset(changeset),
          verdict: 'escalate',
          risk: evaluation.risk,
          policy: evaluation.policy,
          approver: { kind: 'policy', id: POLICY_APPROVER_ID, label: '策略引擎' },
          author: changeset.author,
          reason: evaluation.reasons.join('；') || `风险等级 ${evaluation.risk.class}`,
          now: timestamp(),
        })
        if (!escalated.ok) return fail(escalated.code, escalated.message)
        await store.putDecision(escalated.decision)
        const pending = { ...changeset, status: 'pending-approval', updatedAt: timestamp() }
        await store.putChangeset(pending)
        auditOf({
          actor: { kind: 'system', id: POLICY_APPROVER_ID },
          action: 'approval:changeset:escalate',
          source: 'engine',
          projectId,
          target: { kind: 'changeset', changesetId: changeset.changesetId },
          detail: { decisionId: escalated.decision.decisionId, reasons: evaluation.reasons, risk: evaluation.risk },
        })
        return {
          ok: false,
          code: 'needs-approval',
          message: `策略判定需人工/独立审批：${evaluation.reasons.join('；') || '风险等级过高'}`,
          policy: { verdict: evaluation.verdict, risk: evaluation.risk, reasons: evaluation.reasons, rules: evaluation.policy.rules },
          decision: {
            decisionId: escalated.decision.decisionId,
            verdict: 'escalate',
            risk: escalated.decision.risk,
            expiresAt: escalated.decision.expiresAt,
          },
        }
      }
      const issued = issueDecision({
        projectId,
        kind: 'changeset',
        subject: subjectOfChangeset(changeset),
        verdict: 'approve',
        risk: evaluation.risk,
        policy: evaluation.policy,
        approver: { kind: 'policy', id: POLICY_APPROVER_ID, label: '策略引擎' },
        author: changeset.author,
        reason: '策略规则全部通过且风险不高于 medium',
        now: timestamp(),
      })
      if (!issued.ok) return fail(issued.code, issued.message)
      await store.putDecision(issued.decision)
      const consumed = consumeDecision(issued.decision, { by: `changeset:${changeset.changesetId}`, now: timestamp() })
      await store.putDecision(consumed.decision)
      decision = consumed.decision
    }

    // 写需求增量（先写需求，节点引用才有效）。
    for (const requirement of changeset.requirementDelta.added) {
      const written = await store.putRequirement(requirement)
      if (!written.ok) return fail(written.code ?? 'storage-failed', `需求写入失败：${requirement.requirementId}`)
    }
    for (const change of changeset.requirementDelta.updated) {
      const written = await store.putRequirement({ ...change.after, updatedAt: timestamp() })
      if (!written.ok) return fail(written.code ?? 'storage-failed', `需求更新失败：${change.requirementId}`)
    }
    for (const change of changeset.requirementDelta.removed) {
      const base = store.getRequirement(projectId, change.requirementId)
      if (base === undefined) continue
      const written = await store.putRequirement({
        ...base,
        status: 'dropped',
        droppedReason: change.reason ?? '',
        updatedAt: timestamp(),
      })
      if (!written.ok) return fail(written.code ?? 'storage-failed', `需求废弃失败：${change.requirementId}`)
    }

    // 写节点/边（ops 来自 preview 的 diff；add 走 NODE_SCHEMA 默认值）。
    const running = project.status === 'running'
    for (const op of changeset.ops) {
      if (op.op === 'add-node') {
        const parsed = NODE_SCHEMA.parse({
          ...op.after,
          projectId,
          status: running ? 'ready' : 'draft',
          createdAt: timestamp(),
          updatedAt: timestamp(),
        })
        if (!parsed.ok) return fail(parsed.code ?? 'invalid-node', parsed.message)
        const written = await store.putNode(parsed.value)
        if (!written.ok) return fail(written.code ?? 'storage-failed', `节点写入失败：${op.nodeId}`)
        continue
      }
      if (op.op === 'update-node') {
        const existing = store.getNode(projectId, op.nodeId)
        if (existing === undefined) return fail('unknown-node', `节点不存在：${op.nodeId}`)
        const merged = {
          ...existing,
          ...op.after,
          projectId,
          version: (Number.isInteger(existing.version) ? existing.version : 1) + 1,
          updatedAt: timestamp(),
        }
        const written = await store.putNode(merged)
        if (!written.ok) return fail(written.code ?? 'storage-failed', `节点更新失败：${op.nodeId}`)
        continue
      }
      if (op.op === 'remove-node') {
        const removed = await store.deleteNode(projectId, op.nodeId)
        if (!removed.ok) return fail(removed.code ?? 'storage-failed', `节点删除失败：${op.nodeId}`)
        continue
      }
      if (op.op === 'add-edge') {
        const written = await store.putEdge({ ...op.after, projectId })
        if (!written.ok) return fail(written.code ?? 'storage-failed', `边写入失败：${op.edgeId}`)
        continue
      }
      if (op.op === 'update-edge') {
        const existing = store.listEdges(projectId).find((edge) => edge.id === op.edgeId)
        if (existing === undefined) return fail('unknown-edge', `边不存在：${op.edgeId}`)
        const written = await store.putEdge({ ...existing, ...op.after })
        if (!written.ok) return fail(written.code ?? 'storage-failed', `边更新失败：${op.edgeId}`)
        continue
      }
      if (op.op === 'remove-edge') {
        const removed = await store.deleteEdge(projectId, op.edgeId)
        if (!removed.ok) return fail(removed.code ?? 'storage-failed', `边删除失败：${op.edgeId}`)
      }
    }

    // 失效传播：done/ready → stale；queued 先回 ready 再 stale；running/verifying 记 deferred。
    const evidenceBefore = store.listEvidence(projectId)
    const staleEntries = Array.isArray(changeset.invalidation?.stale) ? changeset.invalidation.stale : []
    const staleNodes = []
    const deferred = []
    for (const entry of staleEntries) {
      const node = store.getNode(projectId, entry.nodeId)
      if (node === undefined) continue
      if (node.status === 'running' || node.status === 'verifying') {
        deferred.push({ nodeId: node.id, status: node.status, reason: entry.reason })
        continue
      }
      if (node.status === 'queued') {
        const released = await store.transition(projectId, node.id, { to: 'ready', event: 'release' })
        if (!released.ok) continue
      }
      if (!['done', 'ready', 'stale', 'queued'].includes(node.status) && node.status !== 'queued') {
        deferred.push({ nodeId: node.id, status: node.status, reason: entry.reason })
        continue
      }
      const target = store.getNode(projectId, node.id)
      if (target === undefined) continue
      if (target.status === 'stale') {
        staleNodes.push({ nodeId: node.id, reason: entry.reason, already: true })
        continue
      }
      const transitioned = await store.transition(projectId, node.id, {
        to: 'stale',
        event: 'stale',
        reason: { code: entry.reason, message: `变更集 ${changeset.changesetId} 失效` },
      })
      if (transitioned.ok === true && transitioned.applied === true) {
        staleNodes.push({ nodeId: node.id, reason: entry.reason, mode: entry.mode })
      }
    }

    // 证据失效（内容不变，只改 status/staleReason）。
    const affectedNodeIds = new Set([
      ...staleNodes.map((item) => item.nodeId),
      ...deferred.map((item) => item.nodeId),
      ...(Array.isArray(changeset.invalidation?.affected) ? changeset.invalidation.affected : []),
    ])
    const evidenceInvalidated = await invalidateEvidenceFor({
      store,
      projectId,
      nodeIds: [...affectedNodeIds],
      code: 'changeset',
      message: `变更集 ${changeset.changesetId} 使证据失效`,
      now: timestamp,
    })

    // 新树版本（快照 = 应用后任务树；approval 绑定 decision）。
    const nextTree = treeOf(projectId)
    const nextHash = treeHashOf(nextTree)
    if (nextHash !== changeset.toHash) {
      return fail('apply-hash-mismatch', '应用后的树与变更集目标哈希不一致（ops 与存储不一致，请重新 preview）')
    }
    const treeVersion = await store.putTreeVersion({
      version: changeset.toVersion,
      projectId,
      parentVersion: changeset.baseVersion,
      changesetId: changeset.changesetId,
      hash: nextHash,
      checksHash: checksHashOf(nextTree.nodes),
      nodeCount: nextTree.nodes.length,
      leafCount: leafIdsOf(nextTree.nodes).size,
      snapshot: nextTree,
      approval: { decisionId: decision?.decisionId ?? null, contentHash: decision?.contentHash ?? null },
      createdAt: timestamp(),
    })
    if (!treeVersion.ok) return fail(treeVersion.code ?? 'storage-failed', '树版本写入失败')

    const progressBefore = computeProgress({ nodes: liveTree.nodes, evidence: evidenceBefore })
    const progressAfter = computeProgress({ nodes: nextTree.nodes, evidence: store.listEvidence(projectId) })
    const updatedProject = await store.updateProject(projectId, {
      planVersion: changeset.toVersion,
      approvedPlanVersion: project.approvedPlanVersion === null ? null : changeset.toVersion,
    })
    if (updatedProject.ok === false) return fail(updatedProject.code ?? 'storage-failed', '项目版本更新失败')
    const applied = markChangesetApplied(changeset, {
      treeVersion: changeset.toVersion,
      decisionId: decision?.decisionId ?? null,
      effect: {
        treeVersion: changeset.toVersion,
        staleNodes,
        deferred,
        evidenceInvalidated,
        progressBefore: progressBefore.ratio,
        progressAfter: progressAfter.ratio,
        budgetDeltaEstimate: 0,
      },
      now: timestamp(),
    })
    const saved = await store.putChangeset(applied)
    if (!saved.ok) return fail(saved.code ?? 'storage-failed', '变更集状态写入失败')
    // 应用成功后自动启动/续跑项目引擎（低人工目标：审批通过即可继续派发）。
    let engine = null
    if (typeof startEngine === 'function' && updatedProject.project?.status === 'running') {
      try {
        engine = await startEngine({ projectId, sessionId: actor?.id ?? null })
      } catch (error) {
        engine = { ok: false, code: 'engine-start-failed', message: error instanceof Error ? error.message : String(error) }
      }
    }
    auditOf({
      actor: { kind: 'agent', id: actor?.id ?? changeset.author?.id ?? null },
      action: 'changeset:apply',
      source: 'tool',
      projectId,
      target: { kind: 'changeset', changesetId: changeset.changesetId },
      detail: {
        treeVersion: changeset.toVersion,
        decisionId: decision?.decisionId ?? null,
        stale: staleNodes.length,
        deferred: deferred.length,
        evidenceInvalidated: evidenceInvalidated.length,
        progressBefore: progressBefore.ratio,
        progressAfter: progressAfter.ratio,
      },
    })
    return {
      ok: true,
      data: {
        changeset: changesetView(saved.changeset),
        treeVersion: { version: changeset.toVersion, hash: nextHash, checksHash: checksHashOf(nextTree.nodes) },
        decision: decision === null ? null : {
          decisionId: decision.decisionId,
          verdict: decision.verdict,
          approver: decision.approver,
          risk: decision.risk,
          expiresAt: decision.expiresAt,
        },
        staleNodes,
        deferred,
        evidenceInvalidated,
        progress: {
          before: { ratio: progressBefore.ratio, legacy: progressBefore.legacy === true },
          after: { ratio: progressAfter.ratio, legacy: progressAfter.legacy === true },
        },
        ...(engine !== null ? { engine } : {}),
        project: updatedProject.project,
      },
    }
  }

  /**
   * 人工审批一个 pending-approval 变更集（S3）：生成 human 决策（approve/reject），
   * 并把旧的 escalate 决策 revoke。approve 后调用 apply({decisionId}) 真正应用。
   *
   * @param {{projectId:string, changesetId:string, verdict:'approve'|'reject', reason?:string, actor?:object}} input
   */
  async function decide({ projectId, changesetId, verdict = 'approve', reason = '', actor } = {}) {
    if (!nonEmpty(projectId)) return fail('invalid-arguments', 'projectId 必填')
    if (!nonEmpty(changesetId)) return fail('invalid-arguments', 'changesetId 必填')
    if (!['approve', 'reject'].includes(verdict)) return fail('invalid-arguments', `未知判决：${String(verdict)}`)
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
    const changeset = store.getChangeset(projectId, changesetId)
    if (changeset === undefined) return fail('unknown-changeset', `变更集不存在：${changesetId}`)
    if (changeset.status !== 'pending-approval') {
      return fail('changeset-not-pending', `变更集状态 ${changeset.status} 不在待审批`)
    }
    const liveTree = treeOf(projectId)
    if (treeHashOf(liveTree) !== changeset.baseHash) {
      return fail('changeset-stale', '当前树与变更集基线不一致，请重新 preview')
    }
    const appliedPreview = applyChangesetOps({ nodes: liveTree.nodes, edges: liveTree.edges, changeset })
    if (!appliedPreview.ok) return appliedPreview
    const afterMap = new Map(store.listRequirements(projectId).map((item) => [item.requirementId, item]))
    for (const item of changeset.requirementDelta.added) afterMap.set(item.requirementId, item)
    for (const item of changeset.requirementDelta.updated) afterMap.set(item.requirementId, item.after)
    for (const item of changeset.requirementDelta.removed) {
      const base = afterMap.get(item.requirementId)
      if (base !== undefined) afterMap.set(item.requirementId, { ...base, status: 'dropped', droppedReason: item.reason ?? '' })
    }
    const approverId = nonEmpty(actor?.id) ? actor.id : 'human'
    const evaluation = evaluatePolicy({
      tree: { nodes: appliedPreview.nodes, edges: appliedPreview.edges },
      requirements: [...afterMap.values()],
      author: changeset.author,
      approverId,
      budget: { maxTokens: budgetLimits(project).tokens },
    })
    if (verdict === 'approve' && evaluation.verdict === 'reject') {
      return fail('policy-reject', `策略硬规则未通过，不能人工放行：${evaluation.reasons.join('；')}`, { policy: evaluation })
    }
    // S3 双人复核：critical 风险要求 2 名独立审批者；approve 决策可先记部分票。
    const subject = subjectOfChangeset(changeset)
    const subjectHash = subjectHashOf(subject)
    const requiredApprovals = evaluation.risk?.class === 'critical' ? 2 : 1
    const votes = []
    if (verdict === 'approve') {
      for (const old of store.listDecisions(projectId, { status: 'active' })) {
        if (old.kind !== 'changeset' || old.verdict !== 'approve' || old.subjectHash !== subjectHash) continue
        for (const entry of normalizeApprovals(old.approvals)) votes.push(entry)
      }
      if (!votes.some((entry) => entry.approverId === approverId)) {
        votes.push({ approverId, kind: 'human', at: timestamp() })
      }
    }
    const approvals = normalizeApprovals(votes)
    const complete = verdict !== 'approve' || approvals.length >= requiredApprovals
    const issued = issueDecision({
      projectId,
      kind: 'changeset',
      subject,
      verdict,
      risk: evaluation.risk,
      policy: evaluation.policy,
      approver: { kind: 'human', id: approverId, label: '人工审批' },
      author: changeset.author,
      reason: typeof reason === 'string' ? reason.slice(0, 2000) : '',
      now: timestamp(),
      requiredApprovals,
      approvals,
    })
    if (!issued.ok) return fail(issued.code, issued.message)
    const savedDecision = await store.putDecision(issued.decision)
    if (!savedDecision.ok) return fail(savedDecision.code ?? 'storage-failed', '审批决策写入失败')
    // 同一 subject 的旧决策（escalate / 部分 approve）revoke（已有更新的结论）。
    for (const old of store.listDecisions(projectId, { status: 'active' })) {
      if (old.kind !== 'changeset' || old.subjectHash !== subjectHash) continue
      if (old.decisionId === savedDecision.decision.decisionId) continue
      await store.putDecision(revokeDecision(old, { supersededBy: savedDecision.decision.decisionId }))
    }
    if (!complete) {
      auditOf({
        actor: { kind: 'agent', id: approverId },
        action: 'approval:changeset:partial',
        source: 'tool',
        projectId,
        target: { kind: 'changeset', changesetId: changeset.changesetId },
        detail: { decisionId: savedDecision.decision.decisionId, approved: approvals.length, required: requiredApprovals },
      })
      return {
        ok: true,
        data: {
          decision: {
            decisionId: savedDecision.decision.decisionId,
            verdict: 'approve',
            risk: savedDecision.decision.risk,
            expiresAt: savedDecision.decision.expiresAt,
            requiredApprovals,
            approvals,
          },
          needsSecondApproval: true,
          approvals,
          requiredApprovals,
          changeset: changesetView(changeset),
          next: `已记录第 ${String(approvals.length)}/${String(requiredApprovals)} 名审批人；critical 风险还需另一名独立审批者再点一次批准`,
        },
      }
    }
    if (verdict === 'reject') {
      const consumed = consumeDecision(savedDecision.decision, { by: 'changeset-reject', now: timestamp() })
      if (consumed.ok) await store.putDecision(consumed.decision)
      const rejected = markChangesetClosed(changeset, {
        status: 'rejected',
        reason: typeof reason === 'string' && reason !== '' ? reason : '人工驳回',
        now: timestamp(),
      })
      const saved = await store.putChangeset({ ...rejected, decisionId: savedDecision.decision.decisionId })
      if (!saved.ok) return fail(saved.code ?? 'storage-failed', '变更集状态写入失败')
      auditOf({
        actor: { kind: 'agent', id: approverId },
        action: 'approval:changeset:reject',
        source: 'tool',
        projectId,
        target: { kind: 'changeset', changesetId: changeset.changesetId },
        detail: { decisionId: savedDecision.decision.decisionId, reason },
      })
      return {
        ok: true,
        data: { changeset: changesetView(saved.changeset), decision: { decisionId: savedDecision.decision.decisionId, verdict: 'reject' } },
      }
    }
    auditOf({
      actor: { kind: 'agent', id: approverId },
      action: 'approval:changeset:approve',
      source: 'tool',
      projectId,
      target: { kind: 'changeset', changesetId: changeset.changesetId },
      detail: { decisionId: savedDecision.decision.decisionId, reason },
    })
    return {
      ok: true,
      data: {
        decision: { decisionId: savedDecision.decision.decisionId, verdict: 'approve', risk: savedDecision.decision.risk, expiresAt: savedDecision.decision.expiresAt },
        changeset: changesetView(changeset),
        next: `人工已批准，执行 orch_change apply（decisionId=${savedDecision.decision.decisionId}）应用变更集`,
      },
    }
  }

  /** 需求登记/更新/废弃（独立于变更集，供 orch_require）。 */
  async function require_(args = {}) {
    const projectId = args.projectId
    if (!nonEmpty(projectId)) return fail('invalid-arguments', 'projectId 必填')
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
    const action = args.action ?? 'list'
    if (action === 'list') {
      const requirements = store.listRequirements(projectId)
      const nodes = store.listNodes(projectId).filter((node) => node.system !== true)
      const links = new Map()
      for (const node of nodes) {
        for (const id of Array.isArray(node.requirementIds) ? node.requirementIds : []) {
          if (!links.has(id)) links.set(id, [])
          links.get(id).push(node.id)
        }
      }
      return {
        ok: true,
        data: {
          requirements: requirements.map((requirement) => ({
            ...requirement,
            nodes: links.get(requirement.requirementId) ?? [],
          })),
          total: requirements.length,
          active: requirements.filter((requirement) => requirement.status === 'active').length,
        },
      }
    }
    if (action === 'create') {
      const input = isRecord(args.requirement) ? args.requirement : {}
      const normalized = await normalizeRequirementDelta({
        projectId,
        raw: { added: [input] },
        author: args.author,
      })
      if (!normalized.ok) return normalized
      const requirement = normalized.delta.added[0]
      const written = await store.putRequirement(requirement)
      if (!written.ok) return written
      auditOf({
        actor: { kind: 'agent', id: args.author?.id ?? null },
        action: 'requirement:create', source: 'tool', projectId,
        target: { kind: 'requirement', requirementId: requirement.requirementId },
        detail: { statement: requirement.statement.slice(0, 200), priority: requirement.priority },
      })
      return { ok: true, data: { requirement: written.requirement } }
    }
    if (action === 'update') {
      const input = isRecord(args.requirement) ? args.requirement : {}
      if (!nonEmpty(input.requirementId)) return fail('invalid-arguments', 'update 需要 requirement.requirementId')
      const normalized = await normalizeRequirementDelta({
        projectId,
        raw: { updated: [{ requirementId: input.requirementId, patch: input.patch ?? input }] },
        author: args.author,
      })
      if (!normalized.ok) return normalized
      const change = normalized.delta.updated[0]
      const written = await store.putRequirement(change.after)
      if (!written.ok) return written
      auditOf({
        actor: { kind: 'agent', id: args.author?.id ?? null },
        action: 'requirement:update', source: 'tool', projectId,
        target: { kind: 'requirement', requirementId: change.requirementId },
        detail: { statement: change.after.statement.slice(0, 200), priority: change.after.priority },
      })
      return { ok: true, data: { requirement: written.requirement, before: change.before } }
    }
    if (action === 'drop') {
      const input = isRecord(args.requirement) ? args.requirement : {}
      const requirementId = input.requirementId
      if (!nonEmpty(requirementId)) return fail('invalid-arguments', 'drop 需要 requirement.requirementId')
      const base = store.getRequirement(projectId, requirementId)
      if (base === undefined) return fail('unknown-requirement', `需求不存在：${requirementId}`)
      const written = await store.putRequirement({
        ...base,
        status: 'dropped',
        droppedReason: typeof input.reason === 'string' ? input.reason.slice(0, 500) : '',
        updatedAt: timestamp(),
      })
      if (!written.ok) return written
      auditOf({
        actor: { kind: 'agent', id: args.author?.id ?? null },
        action: 'requirement:drop', source: 'tool', projectId,
        target: { kind: 'requirement', requirementId },
        detail: { reason: written.requirement.droppedReason },
      })
      return { ok: true, data: { requirement: written.requirement } }
    }
    return fail('invalid-action', `未知 action：${String(action)}`)
  }

  return {
    preview,
    apply,
    decide,
    require: require_,
    ensureBaseline,
    /** 只读：列出项目变更集（新→旧）。 */
    list(projectId, filter = {}) {
      return store.listChangesets(projectId)
        .filter((changeset) => filter.status === undefined || changeset.status === filter.status)
        .sort((a, b) => b.toVersion - a.toVersion)
        .slice(0, 50)
        .map((changeset) => changesetView(changeset))
    },
    get(projectId, changesetId) {
      const changeset = store.getChangeset(projectId, changesetId)
      return changeset === undefined ? null : changesetView(changeset)
    },
    policyOf: { id: POLICY_ID, version: POLICY_VERSION },
  }
}
