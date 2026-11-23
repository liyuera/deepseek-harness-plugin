/**
 * 变更集（S1-04）：树版本之间的唯一变更载体。
 *
 * 一条 changeset 记录：从哪棵树到哪棵树、做了什么（ops）、影响谁（direct/scopeConflict/
 * downstream/containers）、风险等级、变更集内容哈希、以及应用后的失效计划。
 * 树只能通过 changeset 改变（v2 设计 I1），因此审批绑定的是「变更集 + 树哈希」而不是
 * 一次性的节点列表。
 *
 * 纯逻辑，不写库；apply 只做纯变换，store 写入由 S1-09 的服务负责。
 */
import { canonicalTree, checksHashOf, diffTrees, sha256, treeHashOf } from './tree-version.js'
import { computeImpact } from './impact.js'
import { classifyRisk, scopesOverlap } from './policy.js'
import { ancestorsOf, invalidationOfChangeset } from './traceability.js'
import { subjectHashOf } from './decision.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

export const CHANGESET_KINDS = Object.freeze([
  'initial-plan', 'plan-revision', 'requirement-change', 'manual-edit', 'propagation',
])
export const CHANGESET_STATUSES = Object.freeze(['draft', 'pending-approval', 'applied', 'rejected', 'superseded'])

const CHANGE_CLASS_ORDER = Object.freeze(['contract', 'structure', 'scope', 'impl', 'evidence', 'spec'])
const worstClass = (...classes) => classes
  .filter((value) => CHANGE_CLASS_ORDER.includes(value))
  .sort((a, b) => CHANGE_CLASS_ORDER.indexOf(a) - CHANGE_CLASS_ORDER.indexOf(b))[0] ?? null

/**
 * 任务树视图：排除系统节点（计划审批门禁等编排产物）与指向它们的边。
 * 树哈希/变更集/快照都只针对任务树，否则门禁名称里的版本号会让每次提交都“树变了”。
 */
export function taskTreeOf(nodes, edges) {
  const filtered = (Array.isArray(nodes) ? nodes : []).filter((node) => isRecord(node) && node.system !== true)
  const ids = new Set(filtered.map((node) => node.id))
  return {
    nodes: filtered,
    edges: (Array.isArray(edges) ? edges : []).filter((edge) => isRecord(edge)
      && ids.has(edge.from) && ids.has(edge.to)),
  }
}

/** 变更集的被审 subject（与执行前复核使用同一拼装，保证哈希一致）。 */
export function subjectOfChangeset(changeset) {
  return {
    target: 'changeset',
    changesetId: changeset?.changesetId ?? null,
    treeVersion: changeset?.toVersion ?? null,
    treeHash: changeset?.toHash ?? null,
    checksHash: changeset?.checksHash ?? null,
  }
}

/** 依赖路径：a 是否可达 b（depends 边，方向 from→to）。 */
function dependsReach(nodes, edges, from, to) {
  const graph = new Map()
  for (const edge of edges) {
    if (!isRecord(edge) || edge.type !== 'depends') continue
    if (!graph.has(edge.from)) graph.set(edge.from, [])
    graph.get(edge.from).push(edge.to)
  }
  const queue = [from]
  const seen = new Set([from])
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === to) return true
    for (const next of graph.get(current) ?? []) {
      if (seen.has(next)) continue
      seen.add(next)
      queue.push(next)
    }
  }
  return false
}

/**
 * 写范围冲突：直接变更节点 vs 并行叶子（非祖先/后代、无依赖路径）的写范围相交。
 * 返回 [{nodeId, paths}]，只列冲突方（不含直接变更节点自身）。
 */
export function scopeConflictsOf({ nodes, edges, changedNodeIds }) {
  const nodeList = Array.isArray(nodes) ? nodes : []
  const edgeList = Array.isArray(edges) ? edges : []
  const children = new Map()
  for (const node of nodeList) {
    if (node.parentId === null || node.parentId === undefined) continue
    if (!children.has(node.parentId)) children.set(node.parentId, [])
    children.get(node.parentId).push(node.id)
  }
  const leaves = nodeList.filter((node) => node.system !== true && !children.has(node.id))
  const byId = new Map(nodeList.map((node) => [node.id, node]))
  const changed = new Set(changedNodeIds)
  const conflicts = []
  for (const node of leaves) {
    if (changed.has(node.id)) continue
    const touched = new Set()
    for (const changedId of changedNodeIds) {
      const other = byId.get(changedId)
      if (other === undefined) continue
      if (ancestorsOf(node.id, nodeList).includes(changedId)) continue
      if (ancestorsOf(changedId, nodeList).includes(node.id)) continue
      if (dependsReach(nodeList, edgeList, node.id, changedId) || dependsReach(nodeList, edgeList, changedId, node.id)) continue
      const shared = (Array.isArray(other.scope) ? other.scope : [])
        .filter((scope) => scopesOverlap([scope], node.scope))
      for (const path of shared) touched.add(path)
    }
    if (touched.size > 0) conflicts.push({ nodeId: node.id, paths: [...touched].sort() })
  }
  return conflicts.sort((a, b) => a.nodeId.localeCompare(b.nodeId))
}

/**
 * 构造一条变更集草案（status=draft）。
 *
 * @param {object} input
 * @param {string} input.projectId
 * @param {number} input.baseVersion 基线树版本
 * @param {{nodes?:object[],edges?:object[]}} input.baseTree
 * @param {{nodes?:object[],edges?:object[]}} input.nextTree
 * @param {'initial-plan'|'plan-revision'|'requirement-change'|'manual-edit'|'propagation'} [input.kind]
 * @param {{added?:object[],updated?:object[],removed?:object[]}} [input.requirementDelta]
 * @param {{kind?:string,id?:string}} [input.author]
 * @param {number} [input.now]
 * @returns {object} changeset
 */
export function buildChangeset({
  projectId, baseVersion, baseTree, nextTree,
  kind = 'plan-revision', requirementDelta, author = null, now = Date.now(),
} = {}) {
  if (!nonEmpty(projectId)) throw new TypeError('buildChangeset: projectId 必填')
  if (!Number.isInteger(baseVersion) || baseVersion < 0) throw new TypeError('buildChangeset: baseVersion 必须是非负整数')
  if (!CHANGESET_KINDS.includes(kind)) throw new TypeError(`buildChangeset: 未知 kind ${String(kind)}`)
  const baseNodes = Array.isArray(baseTree?.nodes) ? baseTree.nodes : []
  const baseEdges = Array.isArray(baseTree?.edges) ? baseTree.edges : []
  const nextNodes = Array.isArray(nextTree?.nodes) ? nextTree.nodes : []
  const nextEdges = Array.isArray(nextTree?.edges) ? nextTree.edges : []
  const baseHash = treeHashOf({ nodes: baseNodes, edges: baseEdges })
  const toHash = treeHashOf({ nodes: nextNodes, edges: nextEdges })
  const checksHash = checksHashOf(nextNodes)
  const diff = diffTrees({ nodes: baseNodes, edges: baseEdges }, { nodes: nextNodes, edges: nextEdges })
  const toVersion = baseVersion + 1
  const direct = [...new Set(diff.ops
    .filter((op) => op.op === 'update-node' || op.op === 'add-node' || op.op === 'remove-node')
    .map((op) => op.nodeId)
    .filter(nonEmpty))]
  // 下游：对每个直接变更节点分别算影响，合并取最小距离。
  const downstreamMap = new Map()
  for (const nodeId of diff.changedNodeIds) {
    const impact = computeImpact({ nodes: nextNodes, edges: nextEdges, changedNodeId: nodeId, changeClass: diff.changeClass })
    for (const item of impact.downstream) {
      if (direct.includes(item.nodeId)) continue
      const existing = downstreamMap.get(item.nodeId)
      if (existing === undefined || item.distance < existing.distance) {
        downstreamMap.set(item.nodeId, { nodeId: item.nodeId, distance: item.distance, via: item.via })
      }
    }
  }
  const downstream = [...downstreamMap.values()].sort((a, b) => a.distance - b.distance || a.nodeId.localeCompare(b.nodeId))
  const scopeConflict = scopeConflictsOf({ nodes: nextNodes, edges: nextEdges, changedNodeIds: diff.changedNodeIds })
  const containers = [...new Set([...direct, ...downstream.map((item) => item.nodeId)]
    .flatMap((nodeId) => ancestorsOf(nodeId, nextNodes)))].sort()
  const normalizedDelta = {
    added: Array.isArray(requirementDelta?.added) ? requirementDelta.added.filter(isRecord) : [],
    updated: Array.isArray(requirementDelta?.updated) ? requirementDelta.updated.filter(isRecord) : [],
    removed: Array.isArray(requirementDelta?.removed) ? requirementDelta.removed.filter(isRecord) : [],
  }
  const risk = classifyRisk({
    nodes: nextNodes,
    extraText: normalizedDelta.added.map((requirement) => String(requirement.statement ?? '')),
  })
  const invalidation = invalidationOfChangeset({ nodes: baseNodes, edges: baseEdges, ops: diff.ops, requirementDelta: normalizedDelta })
  const contentHash = sha256({
    projectId,
    kind,
    baseVersion,
    toVersion,
    baseHash,
    toHash,
    checksHash,
    ops: diff.ops,
    requirementDelta: normalizedDelta,
  })
  const changesetId = `cs-${String(toVersion)}-${contentHash.slice(0, 10)}`
  const subjectHash = subjectHashOf({
    target: 'changeset',
    changesetId,
    treeVersion: toVersion,
    treeHash: toHash,
    checksHash,
  })
  const timestamp = Number.isFinite(now) ? now : Date.now()
  return {
    changesetId,
    projectId,
    kind,
    baseVersion,
    toVersion,
    baseHash,
    toHash,
    checksHash,
    status: 'draft',
    ops: diff.ops,
    counts: diff.counts,
    changeClass: worstClass(diff.changeClass, kind === 'requirement-change' ? 'spec' : null) ?? diff.changeClass,
    requirementDelta: normalizedDelta,
    impact: {
      direct: direct.sort(),
      scopeConflict,
      downstream,
      containers,
      counts: {
        direct: direct.length,
        scopeConflict: scopeConflict.length,
        downstream: downstream.length,
        containers: containers.length,
      },
    },
    risk,
    invalidation,
    contentHash,
    subjectHash,
    author: isRecord(author) ? { kind: author.kind ?? null, id: author.id ?? null } : null,
    decisionId: null,
    appliedAt: null,
    effect: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  }
}

/**
 * 纯应用：把 changeset 的 ops 应用到一棵树上。
 *
 * 应用后重新计算树哈希，必须等于 changeset.toHash，否则说明基线已漂移
 * （`changeset-stale`）——调用方应拒绝应用并要求重新计算变更集。
 *
 * @returns {{ok:true, nodes:object[],edges:object[],stale:object[]} | {ok:false,code:string,message:string}}
 */
export function applyChangesetOps({ nodes, edges, changeset } = {}) {
  if (!isRecord(changeset) || !Array.isArray(changeset.ops)) {
    return { ok: false, code: 'invalid-changeset', message: 'changeset.ops 缺失' }
  }
  const baseNodes = (Array.isArray(nodes) ? nodes : []).filter((node) => isRecord(node) && nonEmpty(node.id))
  const baseEdges = (Array.isArray(edges) ? edges : []).filter((edge) => isRecord(edge) && nonEmpty(edge.id))
  if (nonEmpty(changeset.baseHash)) {
    const liveHash = treeHashOf({ nodes: baseNodes, edges: baseEdges })
    if (liveHash !== changeset.baseHash) {
      return { ok: false, code: 'changeset-stale', message: '当前树与变更集基线哈希不一致（基线已漂移）' }
    }
  }
  const nodeMap = new Map(baseNodes.map((node) => [node.id, { ...node }]))
  const edgeMap = new Map(baseEdges.map((edge) => [edge.id, { ...edge }]))
  for (const op of changeset.ops) {
    if (!isRecord(op)) return { ok: false, code: 'invalid-changeset', message: 'op 形状非法' }
    if (op.op === 'add-node' || op.op === 'update-node') {
      if (!nonEmpty(op.nodeId) || !isRecord(op.after)) {
        return { ok: false, code: 'invalid-changeset', message: `${op.op} 缺 nodeId/after` }
      }
      const current = nodeMap.get(op.nodeId) ?? {}
      nodeMap.set(op.nodeId, { ...current, ...op.after })
      continue
    }
    if (op.op === 'remove-node') {
      if (!nonEmpty(op.nodeId)) return { ok: false, code: 'invalid-changeset', message: 'remove-node 缺 nodeId' }
      nodeMap.delete(op.nodeId)
      continue
    }
    if (op.op === 'add-edge' || op.op === 'update-edge') {
      if (!nonEmpty(op.edgeId) || !isRecord(op.after)) {
        return { ok: false, code: 'invalid-changeset', message: `${op.op} 缺 edgeId/after` }
      }
      const current = edgeMap.get(op.edgeId) ?? {}
      edgeMap.set(op.edgeId, { ...current, ...op.after })
      continue
    }
    if (op.op === 'remove-edge') {
      if (!nonEmpty(op.edgeId)) return { ok: false, code: 'invalid-changeset', message: 'remove-edge 缺 edgeId' }
      edgeMap.delete(op.edgeId)
      continue
    }
    return { ok: false, code: 'invalid-changeset', message: `未知 op：${String(op.op)}` }
  }
  const nextNodes = [...nodeMap.values()]
  const nextEdges = [...edgeMap.values()]
  if (nonEmpty(changeset.toHash)) {
    const liveHash = treeHashOf({ nodes: nextNodes, edges: nextEdges })
    if (liveHash !== changeset.toHash) {
      return { ok: false, code: 'changeset-stale', message: '当前树与变更集目标哈希不一致（基线已漂移）' }
    }
  }
  const stale = Array.isArray(changeset.invalidation?.stale) ? changeset.invalidation.stale : []
  return { ok: true, nodes: nextNodes, edges: nextEdges, stale }
}

/** 标记变更集已应用（返回新对象；调用方负责落库）。 */
export function markChangesetApplied(changeset, { treeVersion, effect, decisionId, now = Date.now() } = {}) {
  return {
    ...changeset,
    status: 'applied',
    decisionId: decisionId ?? changeset.decisionId ?? null,
    appliedAt: Number.isFinite(now) ? now : Date.now(),
    effect: isRecord(effect) ? effect : {
      treeVersion: treeVersion ?? changeset.toVersion,
      staleNodes: changeset.invalidation?.stale ?? [],
      containers: changeset.invalidation?.containers ?? [],
    },
    updatedAt: Number.isFinite(now) ? now : Date.now(),
  }
}

/** 标记变更集被拒绝/取代（返回新对象）。 */
export function markChangesetClosed(changeset, { status = 'rejected', reason = '', now = Date.now() } = {}) {
  if (!['rejected', 'superseded'].includes(status)) throw new TypeError(`未知关闭状态：${status}`)
  return {
    ...changeset,
    status,
    effect: isRecord(changeset.effect) ? changeset.effect : null,
    updatedAt: Number.isFinite(now) ? now : Date.now(),
    ...(status === 'rejected' && nonEmpty(reason) ? { rejectedReason: reason.slice(0, 1000) } : {}),
  }
}

/** 变更集的稳定视图（UI/tool 返回用）。 */
export function changesetView(changeset) {
  if (!isRecord(changeset)) return null
  return {
    changesetId: changeset.changesetId,
    kind: changeset.kind,
    status: changeset.status,
    baseVersion: changeset.baseVersion,
    toVersion: changeset.toVersion,
    changeClass: changeset.changeClass,
    counts: changeset.counts,
    risk: changeset.risk,
    impact: changeset.impact,
    invalidation: {
      stale: (changeset.invalidation?.stale ?? []).map((item) => ({
        nodeId: item.nodeId, mode: item.mode, reason: item.reason, status: item.status,
      })),
      containers: changeset.invalidation?.containers ?? [],
    },
    ops: (Array.isArray(changeset.ops) ? changeset.ops : []).slice(0, 50).map((op) => {
      const node = op?.node ?? null
      return {
        op: op?.op ?? null,
        nodeId: op?.nodeId ?? node?.id ?? null,
        node: node === null || typeof node !== 'object' ? null : { id: node.id ?? null, name: node.name ?? '', kind: node.kind ?? null },
        patch: op?.patch ?? null,
      }
    }),
    progress: changeset.effect?.progress ?? changeset.progress ?? null,
    requirementDelta: changeset.requirementDelta ?? null,
    contentHash: changeset.contentHash,
    subjectHash: changeset.subjectHash ?? null,
    decisionId: changeset.decisionId ?? null,
    createdAt: changeset.createdAt,
  }
}

/** 变更集树（供 hover/详情用：canonical 形式，不含运行时字段）。 */
export function changesetTree(changeset) {
  return canonicalTree({ nodes: changeset?.nodes ?? [], edges: changeset?.edges ?? [] })
}
