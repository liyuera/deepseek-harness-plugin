/**
 * 画布纯布局（P1 Task 6）。
 *
 * client.js 跑在浏览器的模块加载器里，拿不到本仓库的相对 import，所以这份逻辑在
 * `client.js` 里有一份**内联同名实现**（`layoutGraphInlined` / `relationsOfInlined` /
 * `tierForZoomInlined`）。`orchestrator/test/layout.test.js` 跑这里；改规则时两处必须同步。
 *
 * 布局模型（照原型 v0.4 `computeLayout`）：
 *   - 列 = 树深度，横向步长 352（卡片 268 + 间距 84）；
 *   - 叶子按出现顺序纵向堆叠，垂直 gap 26；
 *   - 容器（有子节点）在子树里垂直居中于首末子节点之间；
 *   - 折叠的容器（`node.collapsed === true`）不参与其子节点布局；
 *   - 卡片高度由 client 实测后经 `cardHeights` 传入（叶子最小 136、容器最小 124），
 *     布局本身**不固定高**。
 */

/** 横向步长：卡片宽 268 + 水平间距 84（原型冻结值）。 */
const X_STEP = 352
/** 垂直间距（原型冻结值）。 */
const Y_GAP = 26
/** 卡片宽（原型冻结值）。 */
const CARD_W = 268
/** 叶子卡片最小高。 */
const LEAF_MIN_H = 136
/** 容器卡片最小高。 */
const CONTAINER_MIN_H = 124

export { X_STEP, Y_GAP, CARD_W, LEAF_MIN_H, CONTAINER_MIN_H }

/**
 * 计算整棵树的绝对坐标。
 *
 * @param {object} input
 * @param {Array<{id: string, parentId?: string|null, collapsed?: boolean}>} input.nodes
 * @param {Array<{from: string, to: string, type?: string}>} input.edges 仅供调用方
 *   共用一份图数据；布局只用父子关系（依赖边不影响位置）。
 * @param {Record<string, number>} [input.cardHeights] nodeId → 实测卡片高
 * @returns {{positions: Map<string, {x:number,y:number,w:number,h:number}>, bounds: {w:number,h:number}, columns: string[][]}}
 */
export function layoutGraph({ nodes, edges, cardHeights }) { // eslint-disable-line no-unused-vars
  const childrenOf = new Map(nodes.map(node => [node.id, []]))
  const roots = []
  for (const node of nodes) {
    if (node.parentId === null || node.parentId === undefined) roots.push(node)
    else childrenOf.get(node.parentId)?.push(node)
  }
  const heightOf = node => cardHeights?.[node.id]
    ?? (childrenOf.get(node.id).length > 0 ? CONTAINER_MIN_H : LEAF_MIN_H)
  const positions = new Map()
  /** depth → 该列的节点 id（按出现顺序）。 */
  const columns = new Map()

  const place = (node, depth, top) => {
    const height = heightOf(node)
    const children = childrenOf.get(node.id).filter(() => node.collapsed !== true)
    if (children.length === 0) {
      positions.set(node.id, { x: depth * X_STEP, y: top, w: CARD_W, h: height })
      if (!columns.has(depth)) columns.set(depth, [])
      columns.get(depth).push(node.id)
      return height
    }
    let cursor = top
    let first = null
    let last = null
    for (const child of children) {
      const childHeight = place(child, depth + 1, cursor)
      if (first === null) first = positions.get(child.id).y
      last = positions.get(child.id).y + heightOf(child)
      cursor += childHeight + Y_GAP
    }
    const span = cursor - Y_GAP - top
    const subtreeHeight = Math.max(height, span)
    const center = (first + last) / 2
    const y = Math.max(top, center - height / 2)
    positions.set(node.id, { x: depth * X_STEP, y, w: CARD_W, h: height })
    if (!columns.has(depth)) columns.set(depth, [])
    columns.get(depth).push(node.id)
    return subtreeHeight
  }

  let cursor = 0
  for (const root of roots) cursor += place(root, 0, cursor) + Y_GAP

  const bounds = { w: 0, h: 0 }
  for (const position of positions.values()) {
    bounds.w = Math.max(bounds.w, position.x + position.w)
    bounds.h = Math.max(bounds.h, position.y + position.h)
  }
  return {
    positions,
    bounds,
    columns: [...columns.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, ids]) => ids),
  }
}

/**
 * 选中节点的关系标记（照原型 v0.4 `relationsOf`）：
 *   - 直接父级 / 入边 `depends` → `up`（上游）；
 *   - 直接子级 / 出边 `depends` → `down`（下游）；
 *   - 同父兄弟 → `sib`；
 *   - 其余 → `dim`（压暗）。
 * 选中节点自身**不在**结果 Map 里。
 *
 * @param {string|null} selectedId
 * @param {{nodes: Array<object>, edges: Array<object>}} graph
 * @returns {Map<string, 'up'|'down'|'sib'|'dim'>}
 */
export function relationsOf(selectedId, { nodes, edges }) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const selected = byId.get(selectedId)
  const result = new Map()
  if (selected === undefined) return result
  const parentId = selected.parentId ?? null
  const children = new Set(nodes.filter(node => node.parentId === selectedId).map(node => node.id))
  const incoming = new Set(edges.filter(edge => edge.to === selectedId && edge.type === 'depends').map(edge => edge.from))
  const outgoing = new Set(edges.filter(edge => edge.from === selectedId && edge.type === 'depends').map(edge => edge.to))
  for (const node of nodes) {
    if (node.id === selectedId) continue
    if (node.id === parentId || incoming.has(node.id)) { result.set(node.id, 'up'); continue }
    if (children.has(node.id) || outgoing.has(node.id)) { result.set(node.id, 'down'); continue }
    if (parentId !== null && node.parentId === parentId) { result.set(node.id, 'sib'); continue }
    result.set(node.id, 'dim')
  }
  return result
}

/**
 * 缩放档位（照原型 v0.3/0.4 的低缩放降级）：
 *   - `zoom >= 0.75` → `large`：完整卡片；
 *   - `>= 0.5` → `medium`：完整卡片（紧凑视图）；
 *   - `< 0.5` → `small`：隐藏 intent/meta/metrics/progress，胶囊收成色点。
 *
 * @param {number} zoom 当前缩放（1 = 100%）
 * @returns {'large'|'medium'|'small'}
 */
export function tierForZoom(zoom) {
  if (zoom >= 0.75) return 'large'
  if (zoom >= 0.5) return 'medium'
  return 'small'
}
