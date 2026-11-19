/**
 * 影响面计算（P4-01，spec §9.1–§9.4）：纯计算，不写库。
 *
 * - `classifyChange`：字段 → 变更类别（spec/contract/structure/scope/impl/evidence）；
 * - `computeImpact`：以变更节点为中心，算下游（depends/consumes/verifies 反向 + 全部子孙）、
 *   上游（祖先链 + 直接提供方）、兄弟（同父 + 同一契约的消费者），按距离去重并标注经由
 *   哪条边（`via`/`reason`）；`impactCount` 取首跳下游数量；
 * - `decidePropagation`：auto / human / none（origin=propagation 不再传播）判定，
 *   覆盖 maxImpactAuto、跨 phase 子树、running 受影响、结构删减、契约变更。
 *
 * 存储里目前只有 depends/informs/blocks/verifies/consumes 五种边（convention /
 * supersedes 留给 P5 存储升级）；兄弟的 convention 分量暂以「消费同一契约」近似。
 */

/** 变更类别（spec §9.1）。 */
export const CHANGE_CLASSES = Object.freeze(['spec', 'contract', 'structure', 'scope', 'impl', 'evidence'])

/** 依赖类边（from 依赖/消费/验证 to）：下游 = 反向。 */
const DEPENDENCY_TYPES = new Set(['depends', 'consumes', 'verifies'])

/** 字段 → 类别（多个字段命中时取更敏感的类）。 */
const FIELD_CLASS = Object.freeze({
  freezeState: 'contract', frozenVersion: 'contract', contract: 'contract', artifactVersion: 'contract',
  parentId: 'structure', parent: 'structure', addEdge: 'structure', removeEdge: 'structure',
  delete: 'structure', gate: 'structure', executor: 'structure', readOnly: 'structure',
  checks: 'structure', targetNodeId: 'structure', order: 'structure',
  scope: 'scope',
  artifact: 'impl', result: 'impl', changedFiles: 'impl', code: 'impl',
  evidence: 'evidence', verdict: 'evidence', findings: 'evidence',
  intent: 'spec', acceptance: 'spec', name: 'spec', title: 'spec',
})
/** 敏感度顺序（越靠前越需要人工）。 */
const CLASS_PRIORITY = Object.freeze(['contract', 'structure', 'scope', 'impl', 'evidence', 'spec'])

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value !== ''
const positive = (value) => (Number.isFinite(value) && value > 0 ? value : undefined)

/**
 * 字段 → 变更类别；显式 `changeClass` 优先。未知/空输入返回 null（由调用方决定拒绝或按 spec 处理）。
 *
 * @param {{changeClass?: string, fields?: string[]|string}} input
 * @returns {'spec'|'contract'|'structure'|'scope'|'impl'|'evidence'|null}
 */
export function classifyChange({ changeClass, fields } = {}) {
  if (typeof changeClass === 'string' && changeClass !== '') {
    return CHANGE_CLASSES.includes(changeClass) ? changeClass : null
  }
  const list = Array.isArray(fields) ? fields : (typeof fields === 'string' ? [fields] : [])
  let best = null
  for (const field of list) {
    const found = FIELD_CLASS[field]
    if (found === undefined) continue
    if (best === null || CLASS_PRIORITY.indexOf(found) < CLASS_PRIORITY.indexOf(best)) best = found
  }
  return best
}

/**
 * 计算一张图上的影响面。
 *
 * @param {{nodes?: object[], edges?: object[], changedNodeId?: string, changeClass?: string}} input
 * @returns {{
 *   changedNodeId: string,
 *   changeClass: string,
 *   downstream: Array<{nodeId: string, distance: number, via: string}>,
 *   upstream: Array<{nodeId: string, distance: number, via: string}>,
 *   siblings: Array<{nodeId: string, distance: number, via: string}>,
 *   all: Array<{nodeId: string, distance: number, reasons: string[]}>,
 *   impactCount: number,
 *   samePhaseSubtree: boolean,
 * }}
 */
export function computeImpact({ nodes, edges, changedNodeId, changeClass = 'spec' } = {}) {
  const list = Array.isArray(nodes) ? nodes : []
  const edgeList = Array.isArray(edges) ? edges : []
  const byId = new Map(list.filter(isRecord).map((node) => [node.id, node]))
  const children = new Map()
  for (const node of byId.values()) {
    if (node.parentId === null || node.parentId === undefined) continue
    if (!children.has(node.parentId)) children.set(node.parentId, [])
    children.get(node.parentId).push(node.id)
  }
  const reverseDeps = new Map()
  const forwardDeps = new Map()
  for (const edge of edgeList) {
    if (!isRecord(edge) || !DEPENDENCY_TYPES.has(edge.type)) continue
    if (!reverseDeps.has(edge.to)) reverseDeps.set(edge.to, [])
    reverseDeps.get(edge.to).push({ nodeId: edge.from, type: edge.type })
    if (!forwardDeps.has(edge.from)) forwardDeps.set(edge.from, [])
    forwardDeps.get(edge.from).push({ nodeId: edge.to, type: edge.type })
  }
  const changed = byId.get(changedNodeId)
  if (changed === undefined) {
    return {
      changedNodeId: String(changedNodeId ?? ''), changeClass, downstream: [], upstream: [], siblings: [],
      all: [], impactCount: 0, samePhaseSubtree: true,
    }
  }

  /** 宽度优先：返回 Map<nodeId, {distance, via}>。neighbors(id) → [{nodeId, via}] */
  const bfs = (neighbors) => {
    const found = new Map()
    const queue = [{ nodeId: changedNodeId, distance: 0 }]
    while (queue.length > 0) {
      const { nodeId, distance } = queue.shift()
      for (const neighbor of neighbors(nodeId)) {
        if (neighbor.nodeId === changedNodeId || found.has(neighbor.nodeId)) continue
        found.set(neighbor.nodeId, { distance: distance + 1, via: neighbor.via })
        queue.push({ nodeId: neighbor.nodeId, distance: distance + 1 })
      }
    }
    return found
  }

  // 下游：子孙 + depends/consumes/verifies 的消费者（反向）
  const downstreamMap = bfs((nodeId) => [
    ...(children.get(nodeId) ?? []).map((childId) => ({ nodeId: childId, via: 'child' })),
    ...(reverseDeps.get(nodeId) ?? []).map((dep) => ({ nodeId: dep.nodeId, via: dep.type })),
  ])
  // 上游：祖先链 + 直接提供方（正向依赖目标）
  const upstreamMap = bfs((nodeId) => {
    const node = byId.get(nodeId)
    const neighbors = []
    if (node !== undefined && node.parentId !== null && node.parentId !== undefined) {
      neighbors.push({ nodeId: node.parentId, via: 'ancestor' })
    }
    for (const dep of forwardDeps.get(nodeId) ?? []) neighbors.push({ nodeId: dep.nodeId, via: dep.type })
    return neighbors
  })

  // 兄弟：同父节点（排除自身与已在上下游的节点）+ 消费同一契约的节点
  const siblingsMap = new Map()
  const parentId = changed.parentId ?? null
  if (parentId !== null) {
    for (const siblingId of children.get(parentId) ?? []) {
      if (siblingId === changedNodeId || downstreamMap.has(siblingId) || upstreamMap.has(siblingId)) continue
      siblingsMap.set(siblingId, { distance: 1, via: 'sibling' })
    }
  }
  const sharedContracts = new Set((forwardDeps.get(changedNodeId) ?? [])
    .filter((dep) => dep.type === 'consumes')
    .map((dep) => dep.nodeId))
  if (sharedContracts.size > 0) {
    for (const edge of edgeList) {
      if (!isRecord(edge) || edge.type !== 'consumes' || edge.from === changedNodeId) continue
      if (!sharedContracts.has(edge.to)) continue
      if (edge.from === changedNodeId || downstreamMap.has(edge.from) || upstreamMap.has(edge.from)) continue
      siblingsMap.set(edge.from, { distance: 1, via: 'shared-contract' })
    }
  }

  const toList = (map, preferVia) => [...map.entries()]
    .map(([nodeId, entry]) => ({ nodeId, distance: entry.distance, via: typeof entry.via === 'string' ? entry.via : preferVia }))
    .sort((a, b) => a.distance - b.distance || a.nodeId.localeCompare(b.nodeId))
  const downstream = toList(downstreamMap, 'depends')
  const upstream = toList(upstreamMap, 'ancestor')
  const siblings = toList(siblingsMap, 'sibling')

  const merged = new Map()
  for (const item of [...downstream, ...upstream, ...siblings]) {
    const current = merged.get(item.nodeId)
    if (current === undefined) {
      merged.set(item.nodeId, { nodeId: item.nodeId, distance: item.distance, reasons: [item.via] })
      continue
    }
    current.distance = Math.min(current.distance, item.distance)
    if (!current.reasons.includes(item.via)) current.reasons.push(item.via)
  }
  const all = [...merged.values()].sort((a, b) => a.distance - b.distance || a.nodeId.localeCompare(b.nodeId))

  // phase 子树：只对传播目标（下游/兄弟）检查；上游祖先天然在父级，不参与判定。
  const phaseOf = (nodeId) => {
    let current = byId.get(nodeId)
    const seen = new Set()
    while (current !== undefined) {
      if (current.kind === 'phase') return current.id
      if (seen.has(current.id)) return null
      seen.add(current.id)
      current = current.parentId === null || current.parentId === undefined ? undefined : byId.get(current.parentId)
    }
    return null
  }
  const changedPhase = phaseOf(changedNodeId)
  const propagationTargets = [...downstream, ...siblings]
  const samePhaseSubtree = propagationTargets.every((item) => phaseOf(item.nodeId) === changedPhase)

  return {
    changedNodeId,
    changeClass,
    downstream,
    upstream,
    siblings,
    all,
    impactCount: downstream.filter((item) => item.distance === 1).length,
    samePhaseSubtree,
  }
}

/**
 * 自动传播 vs 人工门禁（spec §9.4）。
 *
 * @param {{impact?: object, settings?: object, changeClass?: string, origin?: string, runningAffected?: boolean, structuralDeletes?: number}} input
 * @returns {{mode: 'auto'|'human'|'none', reasons: string[], impactCount: number}}
 */
export function decidePropagation({
  impact,
  settings = {},
  changeClass,
  origin = 'user',
  runningAffected = false,
  structuralDeletes = 0,
} = {}) {
  const info = isRecord(impact) ? impact : {}
  const current = isRecord(settings) ? settings : {}
  const cls = nonEmpty(changeClass) ? changeClass : info.changeClass
  if (origin === 'propagation') return { mode: 'none', reasons: ['origin-propagation'], impactCount: info.impactCount ?? 0 }

  const reasons = []
  if (cls === 'contract') reasons.push('contract-change')
  if (info.samePhaseSubtree !== true) reasons.push('cross-phase')
  if (runningAffected === true) reasons.push('running-affected')
  const maxImpactAuto = positive(current.maxImpactAuto) ?? 5
  if ((info.impactCount ?? 0) > maxImpactAuto) reasons.push('impact-threshold')
  const maxStructuralDeletes = positive(current.maxStructuralDeletes) ?? 5
  if (structuralDeletes > maxStructuralDeletes) reasons.push('structural-deletes')
  return { mode: reasons.length > 0 ? 'human' : 'auto', reasons, impactCount: info.impactCount ?? 0 }
}
