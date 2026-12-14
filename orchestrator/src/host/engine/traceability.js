/**
 * 需求追踪矩阵与完成量（S1-05/S1-06）：验收项稳定 id、需求↔节点↔证据双向查询、
 * 有效权重完成量、失效闭包与变更集的失效模式。
 *
 * 纯逻辑，不 import 宿主包。完成量口径（v2 设计 §3.5）：
 *   progress = Σ(有效验收项权重) / Σ(全部验收项权重)
 * 系统节点（system=true）不计入；容器按子树叶子聚合；证据失效即扣减。
 */
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''
const positive = (value) => (Number.isFinite(value) && value > 0 ? value : 1)

/** 验收项占位文案：策略 P-04 会升级人工，这里也用于完成量告警。 */
export const PLACEHOLDER_ACCEPTANCE = /^(tbd|todo|t\.b\.d\.?|待定|待补充|待完善|n\/a|na)$/i

/** 依赖类边：from 依赖/消费/验证 to → 下游 = 反向。 */
const DEPENDENCY_TYPES = new Set(['depends', 'consumes', 'verifies'])

/**
 * 节点的验收项列表（稳定 id + 权重）。
 *
 * 优先用显式 `acceptanceItems`；旧节点只有 `acceptance: string[]` 时按
 * `acc:<nodeId>:<index>` 派生（索引稳定，重排会被视为验收标准变更）。
 * 重复/缺失 id 用索引补全，保证同一节点内 id 唯一。
 */
export function acceptanceItemsOf(node) {
  const nodeId = isRecord(node) && nonEmpty(node.id) ? node.id : 'node'
  const explicit = isRecord(node) && Array.isArray(node.acceptanceItems) ? node.acceptanceItems : []
  const items = []
  const used = new Set()
  if (explicit.length > 0) {
    explicit.filter(isRecord).forEach((item, index) => {
      let id = nonEmpty(item.id) ? item.id : `acc:${nodeId}:${index}`
      while (used.has(id)) id = `${id}:${index}`
      used.add(id)
      items.push({
        id,
        text: typeof item.text === 'string' ? item.text : '',
        weight: positive(item.weight),
        ...(nonEmpty(item.requirementId) ? { requirementId: item.requirementId } : {}),
      })
    })
    return items
  }
  const acceptance = isRecord(node) && Array.isArray(node.acceptance) ? node.acceptance : []
  acceptance.forEach((text, index) => {
    items.push({ id: `acc:${nodeId}:${index}`, text: String(text ?? ''), weight: 1 })
  })
  return items
}

/** 节点验收项总权重。 */
export function totalWeightOf(node) {
  return acceptanceItemsOf(node).reduce((sum, item) => sum + item.weight, 0)
}

const childrenOf = (nodes) => {
  const children = new Map()
  for (const node of nodes) {
    if (!isRecord(node) || !nonEmpty(node.id)) continue
    if (node.parentId === null || node.parentId === undefined) continue
    if (!children.has(node.parentId)) children.set(node.parentId, [])
    children.get(node.parentId).push(node.id)
  }
  return children
}

/**
 * 交付叶子：非系统、非验收子节点；task 即使挂了验收 review 子节点也仍是交付叶子。
 *
 * 第三层验收的 review 子节点（`acceptanceOf`）不参与完成量/需求覆盖：它只是验收产物，
 * 不是交付物；否则 task 会被“有子节点”挤出叶子集合，进度直接归零。
 */
const leavesOf = (nodes) => {
  const children = childrenOf(nodes)
  return nodes.filter((node) => isRecord(node)
    && node.system !== true
    && !nonEmpty(node.acceptanceOf)
    && (node.kind === 'task' || !children.has(node.id)))
}

/** 节点的祖先 id（不含自身，按由近到远）。 */
export function ancestorsOf(nodeId, nodes) {
  const byId = new Map(nodes.filter((node) => isRecord(node) && nonEmpty(node.id)).map((node) => [node.id, node]))
  const out = []
  const seen = new Set([nodeId])
  let current = byId.get(nodeId)
  while (current !== undefined && current.parentId !== null && current.parentId !== undefined) {
    if (seen.has(current.parentId)) break
    seen.add(current.parentId)
    out.push(current.parentId)
    current = byId.get(current.parentId)
  }
  return out
}

/**
 * 证据对某节点是否有效：`status='valid'`，且证据产生时的 nodeVersion 不早于当前
 * 节点规格版本（规格变更会使旧证据失效）。旧证据没有 nodeVersion 视为未绑定（宽松）。
 */
export function isEvidenceValidFor(evidence, node) {
  if (!isRecord(evidence) || evidence.status !== 'valid') return false
  if (typeof evidence.nodeId === 'string' && evidence.nodeId !== node?.id) return false
  if (Number.isInteger(evidence.nodeVersion) && Number.isInteger(node?.version) && evidence.nodeVersion < node.version) {
    return false
  }
  return true
}

/**
 * 节点完成量：哪些验收项已有有效证据覆盖。
 * 证据的 `acceptanceIds` 为空 = 覆盖该节点全部验收项（兼容旧 attempt 证据）。
 *
 * @returns {{nodeId:string, totalWeight:number, validWeight:number, ratio:number, items:Array<{id:string,text:string,weight:number,valid:boolean,evidenceIds:string[]}>}}
 */
export function nodeProgress(node, evidenceList = []) {
  const items = acceptanceItemsOf(node)
  const effective = evidenceList.filter((evidence) => isEvidenceValidFor(evidence, node))
  const byItem = new Map(items.map((item) => [item.id, { ...item, valid: false, evidenceIds: [] }]))
  for (const evidence of effective) {
    const ids = Array.isArray(evidence.acceptanceIds) && evidence.acceptanceIds.length > 0
      ? evidence.acceptanceIds
      : items.map((item) => item.id)
    for (const id of ids) {
      const item = byItem.get(id)
      if (item === undefined) continue
      item.valid = true
      item.evidenceIds.push(evidence.evidenceId ?? '')
    }
  }
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0)
  const validWeight = [...byItem.values()].filter((item) => item.valid).reduce((sum, item) => sum + item.weight, 0)
  return {
    nodeId: node?.id ?? null,
    totalWeight,
    validWeight,
    ratio: totalWeight > 0 ? validWeight / totalWeight : 0,
    items: [...byItem.values()],
  }
}

/**
 * 项目完成量：叶子按验收项权重加权；容器 = 子树叶子聚合。
 *
 * @returns {{ratio:number, totalWeight:number, validWeight:number,
 *   leaves:Array<object>, containers:Array<{nodeId:string,totalWeight:number,validWeight:number,ratio:number}>,
 *   byNode:Map<string,object>, staleEvidence:string[]}}
 */
export function computeProgress({ nodes, evidence } = {}) {
  const nodeList = Array.isArray(nodes) ? nodes : []
  const evidenceList = Array.isArray(evidence) ? evidence : []
  const leaves = leavesOf(nodeList)
  // 逐节点兜底：节点尚无任何证据记录时按状态（done = 全部验收项有效），有证据即按证据算。
  // S2 证据采集因此是渐进的：旧项目不因证据表为空而归零，新跑过的节点又不会被旧状态掩盖。
  const byNode = new Map()
  const byId = new Map()
  let totalWeight = 0
  let validWeight = 0
  let statusFallback = 0
  for (const leaf of leaves) {
    const nodeEvidence = evidenceList.filter((evidenceItem) => evidenceItem.nodeId === leaf.id)
    let progress
    if (nodeEvidence.length === 0) {
      statusFallback += 1
      const done = leaf.status === 'done'
      const items = acceptanceItemsOf(leaf).map((item) => ({ ...item, valid: done, evidenceIds: [] }))
      const total = items.reduce((sum, item) => sum + item.weight, 0)
      progress = {
        nodeId: leaf.id,
        totalWeight: total,
        validWeight: done ? total : 0,
        ratio: done && total > 0 ? 1 : 0,
        items,
        source: 'status',
      }
    } else {
      progress = { ...nodeProgress(leaf, nodeEvidence), source: 'evidence' }
    }
    byNode.set(leaf.id, progress)
    byId.set(leaf.id, progress)
    totalWeight += progress.totalWeight
    validWeight += progress.validWeight
  }
  // 容器：子树内全部叶子聚合。
  const containers = []
  for (const node of nodeList) {
    if (!isRecord(node) || node.system === true) continue
    const subtreeLeaves = leaves.filter((leaf) => ancestorsOf(leaf.id, nodeList).includes(node.id))
    if (subtreeLeaves.length === 0) continue
    const containerTotal = subtreeLeaves.reduce((sum, leaf) => sum + (byId.get(leaf.id)?.totalWeight ?? 0), 0)
    const containerValid = subtreeLeaves.reduce((sum, leaf) => sum + (byId.get(leaf.id)?.validWeight ?? 0), 0)
    containers.push({
      nodeId: node.id,
      totalWeight: containerTotal,
      validWeight: containerValid,
      ratio: containerTotal > 0 ? containerValid / containerTotal : 0,
    })
  }
  const staleEvidence = evidenceList
    .filter((evidenceItem) => isRecord(evidenceItem) && (evidenceItem.status === 'stale' || evidenceItem.status === 'rejected'))
    .map((evidenceItem) => evidenceItem.evidenceId ?? '')
    .filter(nonEmpty)
  return {
    ratio: totalWeight > 0 ? validWeight / totalWeight : 0,
    totalWeight,
    validWeight,
    legacy: leaves.length > 0 && statusFallback === leaves.length,
    statusFallback,
    leaves: leaves.map((leaf) => byNode.get(leaf.id)),
    containers,
    byNode,
    staleEvidence,
  }
}

/**
 * 需求追踪矩阵：需求项 → 节点（`requirementIds` 或验收项 `requirementId`）→ 完成量。
 * 反向：节点 → 需求。另列三类缺口（无节点需求/无需求节点/无证据验收项）。
 */
export function buildTraceability({ requirements, nodes, evidence } = {}) {
  const requirementList = (Array.isArray(requirements) ? requirements : []).filter(isRecord)
  const nodeList = (Array.isArray(nodes) ? nodes : []).filter((node) => isRecord(node) && node.system !== true)
  const evidenceList = Array.isArray(evidence) ? evidence : []
  const progress = computeProgress({ nodes: nodeList, evidence: evidenceList })
  const linked = new Map(requirementList.map((requirement) => [requirement.requirementId, []]))
  const nodeEntries = []
  for (const node of nodeList) {
    const itemRequirements = [...new Set(acceptanceItemsOf(node).map((item) => item.requirementId).filter(nonEmpty))]
    const requirementIds = [...new Set([
      ...(Array.isArray(node.requirementIds) ? node.requirementIds : []).filter(nonEmpty),
      ...itemRequirements,
    ])]
    for (const id of requirementIds) {
      if (!linked.has(id)) linked.set(id, [])
      linked.get(id).push(node.id)
    }
    const nodeProgressValue = progress.byNode.get(node.id) ?? nodeProgress(node, evidenceList)
    nodeEntries.push({
      nodeId: node.id,
      requirementIds,
      totalWeight: nodeProgressValue.totalWeight,
      validWeight: nodeProgressValue.validWeight,
      ratio: nodeProgressValue.ratio,
      evidenceCount: evidenceList.filter((item) => item.nodeId === node.id).length,
    })
  }
  const requirementEntries = requirementList.map((requirement) => {
    const nodeIds = [...new Set(linked.get(requirement.requirementId) ?? [])]
    const totals = nodeIds.reduce((acc, nodeId) => {
      const entry = progress.byNode.get(nodeId)
      if (entry === undefined) return acc
      return { total: acc.total + entry.totalWeight, valid: acc.valid + entry.validWeight }
    }, { total: 0, valid: 0 })
    return {
      requirementId: requirement.requirementId,
      statement: String(requirement.statement ?? ''),
      priority: String(requirement.priority ?? 'should'),
      status: String(requirement.status ?? 'active'),
      nodes: nodeIds,
      totalWeight: totals.total,
      validWeight: totals.valid,
      ratio: totals.total > 0 ? totals.valid / totals.total : 0,
    }
  })
  const requirementsWithoutNodes = requirementEntries
    .filter((entry) => entry.status === 'active' && entry.nodes.length === 0)
    .map((entry) => entry.requirementId)
  const leafIds = new Set(leavesOf(nodeList).map((node) => node.id))
  const nodesWithoutRequirements = nodeEntries
    .filter((entry) => entry.requirementIds.length === 0 && leafIds.has(entry.nodeId))
    .map((entry) => entry.nodeId)
  const unverifiedAcceptance = nodeList
    .map((node) => {
      const value = progress.byNode.get(node.id)
      if (value === undefined) return null
      const missing = value.items.filter((item) => !item.valid).map((item) => item.id)
      return missing.length === 0 ? null : { nodeId: node.id, acceptanceIds: missing }
    })
    .filter((entry) => entry !== null)
  return {
    requirements: requirementEntries,
    nodes: nodeEntries,
    gaps: {
      requirementsWithoutNodes,
      nodesWithoutRequirements,
      unverifiedAcceptance,
    },
    coverage: requirementEntries.length > 0
      ? requirementEntries.filter((entry) => entry.status !== 'active' || entry.nodes.length > 0).length / requirementEntries.length
      : 1,
  }
}

/**
 * 失效闭包：从种子节点出发，沿「子节点 + 反向依赖边」找下游。
 * 返回不含种子的 [{nodeId, distance, via}]，按距离/ id 排序。
 */
export function staleClosure({ nodes, edges, seeds } = {}) {
  const nodeList = Array.isArray(nodes) ? nodes : []
  const seedList = [...new Set((Array.isArray(seeds) ? seeds : []).filter(nonEmpty))]
  const children = childrenOf(nodeList)
  const reverseDeps = new Map()
  for (const edge of Array.isArray(edges) ? edges : []) {
    if (!isRecord(edge) || !DEPENDENCY_TYPES.has(edge.type)) continue
    if (!reverseDeps.has(edge.to)) reverseDeps.set(edge.to, [])
    reverseDeps.get(edge.to).push({ nodeId: edge.from, via: edge.type })
  }
  const found = new Map()
  const queue = seedList.map((nodeId) => ({ nodeId, distance: 0 }))
  const seen = new Set(seedList)
  while (queue.length > 0) {
    const { nodeId, distance } = queue.shift()
    const neighbors = [
      ...(children.get(nodeId) ?? []).map((childId) => ({ nodeId: childId, via: 'child' })),
      ...(reverseDeps.get(nodeId) ?? []).map((dep) => ({ nodeId: dep.nodeId, via: dep.via })),
    ]
    for (const neighbor of neighbors) {
      if (seen.has(neighbor.nodeId)) continue
      seen.add(neighbor.nodeId)
      found.set(neighbor.nodeId, { nodeId: neighbor.nodeId, distance: distance + 1, via: neighbor.via })
      queue.push({ nodeId: neighbor.nodeId, distance: distance + 1 })
    }
  }
  return [...found.values()].sort((a, b) => a.distance - b.distance || a.nodeId.localeCompare(b.nodeId))
}

/**
 * 变更集的失效计划（纯计算，不写库）：
 *   - 直接 updated 节点 → `rework`（规格变了，任务要重做）；
 *   - 下游节点 → `verify-only`（实现/契约变了，重跑验收即可）；
 *   - 需求被删除/修改影响的节点 → `rework`；
 *   - 容器单独列出（不标状态，完成量重算）。
 * 已经是 draft/ready 的节点没有「有效产物」，仍记录失效计划供调度器决定是否重跑。
 */
export function invalidationOfChangeset({ nodes, edges, ops, requirementDelta } = {}) {
  const nodeList = Array.isArray(nodes) ? nodes : []
  const byId = new Map(nodeList.filter((node) => isRecord(node) && nonEmpty(node.id)).map((node) => [node.id, node]))
  const opList = Array.isArray(ops) ? ops : []
  const changedNodeIds = opList
    .filter((op) => isRecord(op) && (op.op === 'update-node' || op.op === 'add-node' || op.op === 'remove-node'))
    .map((op) => op.nodeId)
    .filter((id) => nonEmpty(id) && byId.has(id))
  const updatedNodeIds = opList
    .filter((op) => isRecord(op) && op.op === 'update-node')
    .map((op) => op.nodeId)
    .filter((id) => nonEmpty(id) && byId.has(id))
  const removedRequirements = requirementDelta?.removed
  const removedRequirementIds = new Set(
    (Array.isArray(removedRequirements) ? removedRequirements : [])
      .map((item) => (typeof item === 'string' ? item : item?.requirementId))
      .filter(nonEmpty),
  )
  const requirementChangedNodeIds = nodeList
    .filter((node) => isRecord(node) && Array.isArray(node.requirementIds)
      && node.requirementIds.some((id) => removedRequirementIds.has(id)))
    .map((node) => node.id)
  const stale = new Map()
  const mark = (nodeId, mode, reason) => {
    if (!byId.has(nodeId)) return
    const existing = stale.get(nodeId)
    if (existing !== undefined && existing.mode === 'rework') return
    const node = byId.get(nodeId)
    stale.set(nodeId, { nodeId, mode, reason, status: node.status ?? null })
  }
  for (const nodeId of updatedNodeIds) mark(nodeId, 'rework', 'spec-changed')
  for (const nodeId of requirementChangedNodeIds) mark(nodeId, 'rework', 'requirement-changed')
  for (const item of staleClosure({ nodes: nodeList, edges, seeds: changedNodeIds })) {
    mark(item.nodeId, 'verify-only', `upstream-changed:${item.via}`)
  }
  const staleList = [...stale.values()].sort((a, b) => {
    if (a.mode !== b.mode) return a.mode === 'rework' ? -1 : 1
    return a.nodeId.localeCompare(b.nodeId)
  })
  const affected = [...new Set([...changedNodeIds, ...staleList.map((item) => item.nodeId)])]
  const containers = [...new Set(affected.flatMap((nodeId) => ancestorsOf(nodeId, nodeList)))].sort()
  return { stale: staleList, containers, affected }
}
