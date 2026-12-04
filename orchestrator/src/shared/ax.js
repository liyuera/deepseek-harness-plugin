/**
 * 无 DOM 依赖的 AX 纯函数（P1 Task 7）。
 *
 * `orchestrator/client.js` 是构建产物：`scripts/build-client.mjs` 构建时把本模块
 * 去掉 `export` 内联进产物（`src/client/manifest.json` 的 `{ "shared": "ax" }`）。
 * 改完跑 `npm run build:client`；`test/client-build.test.js` 会挡住忘记构建的改动。
 *
 * 树语义（spec §11.17）：
 *   - 画布 `#nodes` 是 `role="tree"`，每张卡片是 `role="treeitem"`；
 *   - 整个树只用 roving tabindex（选中/焦点节点 0，其余 -1），不采用 application 方案；
 *   - 方向键在可视树顺序里移动（折叠隐藏的子树跳过），Home/End 跳到首/末；
 *   - 边的替代文本挂在节点上（`annotationFor`），边容器本身 `aria-hidden`。
 */

/**
 * 可视树顺序里的下一个焦点节点。
 *
 * `order` 是引擎 `visibleNodes()` 的 id 序列（深度优先、折叠子树已跳过）。
 * ArrowDown/ArrowUp 首尾循环（tree 只有 roving tabindex，Tab 只负责进出整棵树）。
 * `currentId` 不在 `order` 里（节点被折叠/刷新后消失）时回到第一个节点。
 *
 * @param {string|null|undefined} currentId 当前 roving 焦点节点 id
 * @param {string} key 键盘 key（ArrowDown/ArrowUp/Home/End）
 * @param {readonly string[]} order 可视树顺序
 * @returns {string|undefined} 下一个焦点 id（空树 undefined）
 */
export function nextFocusId(currentId, key, order) {
  const list = Array.isArray(order) ? order : []
  if (list.length === 0) return undefined
  if (key === 'Home') return list[0]
  if (key === 'End') return list[list.length - 1]
  const index = list.indexOf(currentId)
  if (index === -1) return list[0]
  if (key === 'ArrowDown') return list[(index + 1) % list.length]
  if (key === 'ArrowUp') return list[(index - 1 + list.length) % list.length]
  return currentId
}

/**
 * 节点的 treeitem ARIA 属性（纯值；引擎负责拼成 DOM 属性）。
 *
 * - `aria-level` 从 1 开始（根 = 1），由调用方传入（host 节点深度，引擎用适配后的 `node.level`）；
 * - 容器（有 `children` 且非空）才有 `aria-expanded`，叶子不输出该属性；
 * - `tabindex` 由本函数给出「选中 = 0」，引擎再用 roving 目标覆盖为实际唯一 0；
 * - `aria-selected` 是 treeitem 合法状态（不再用 `aria-pressed`）。
 *
 * @param {{id?: string, children?: string[], collapsed?: boolean}} node 原型节点
 * @param {boolean} selected 是否选中
 * @param {number} [level] 层级（从 1 开始）
 * @returns {{role: string, tabindex: number, 'aria-level': number, 'aria-expanded'?: boolean, 'aria-selected': boolean}}
 */
export function ariaForNode(node, selected, level = 2) {
  const source = node === null || typeof node !== 'object' ? {} : node
  const expanded = Array.isArray(source.children) && source.children.length > 0
    ? source.collapsed !== true
    : undefined
  return {
    role: 'treeitem',
    tabindex: selected === true ? 0 : -1,
    'aria-level': Number.isFinite(level) && level > 0 ? level : 2,
    ...(expanded === undefined ? {} : { 'aria-expanded': expanded }),
    'aria-selected': selected === true,
  }
}

const DEFAULT_ANNOTATION = Object.freeze({
  'ax.annot.downstream': '有下游依赖',
  'ax.annot.upstream': '有上游依赖',
  'ax.annot.none': '无依赖',
})

/**
 * 节点的依赖替代文本（边的视觉信息不能只靠颜色/线型）。
 *
 * 默认返回中文（计划里的纯函数契约）；client 传入 `t()` 后走 i18n 字典。
 * 只认 `type:'depends'` 的边：`from === node.id` = 该节点有下游；`to === node.id` = 有上游。
 *
 * @param {{id?: string}} node 节点
 * @param {Array<{from?: string, to?: string, type?: string}>} edges 依赖边
 * @param {(key: string) => string} [translate] 可选翻译函数（缺省用中文兜底）
 * @returns {string} 替代文本
 */
export function annotationFor(node, edges, translate) {
  const source = node === null || typeof node !== 'object' ? {} : node
  const list = Array.isArray(edges) ? edges : []
  const depends = list.filter(edge => edge !== null && typeof edge === 'object' && edge.type === 'depends')
  const t = typeof translate === 'function'
    ? translate
    : key => DEFAULT_ANNOTATION[key] ?? key
  if (depends.some(edge => edge.from === source.id)) return t('ax.annot.downstream')
  if (depends.some(edge => edge.to === source.id)) return t('ax.annot.upstream')
  return t('ax.annot.none')
}

/**
 * 键盘事件命中「交互控件」的判定（Task 7 修复轮）。
 *
 * 卡片 `.node`（treeitem）内部有「对话/详情」按钮与折叠胶囊：它们的 Enter/Space 必须走
 * 原生按钮激活，不能被卡片 keydown 抢成 select。判定只看事件路径上离目标最近的元素信息
 * （由引擎从 `event.composedPath()` 取出，纯函数便于测试）。
 *
 * @param {{tagName?: string, contentEditable?: boolean, hasAct?: boolean, hasCollapse?: boolean}} info
 * @returns {boolean} true = 交给原生控件处理（Esc/← 除外，见 `treeKeyIntent`）
 */
export function isInteractiveKeyTarget(info) {
  const source = info === null || typeof info !== 'object' ? {} : info
  const tag = typeof source.tagName === 'string' ? source.tagName.toUpperCase() : ''
  if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (source.contentEditable === true) return true
  return source.hasAct === true || source.hasCollapse === true
}

/**
 * 树内 keydown 的语义裁决（纯函数）：卡片本身 vs 卡片内按钮/输入框。
 *
 * - 交互控件：Enter/Space/方向键都是原生行为（`native`），只有 Esc/← 回卡片（`focus-card`）；
 * - 卡片：Enter/Space 选中（`select`）、方向键导航（`navigate`）、F10/M 开菜单（`menu`）。
 * 返回的 preventDefault/stopPropagation 让调用方直接照做，避免两边各写一份条件。
 *
 * @param {string} key KeyboardEvent.key
 * @param {boolean} interactive 事件目标是否卡片内交互控件
 * @returns {{action: string, preventDefault: boolean, stopPropagation: boolean}}
 */
export function treeKeyIntent(key, interactive) {
  if (interactive === true) {
    if (key === 'Escape' || key === 'ArrowLeft') {
      return { action: 'focus-card', preventDefault: true, stopPropagation: true }
    }
    return { action: 'native', preventDefault: false, stopPropagation: false }
  }
  if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
    return { action: 'select', preventDefault: true, stopPropagation: false }
  }
  if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End'
    || key === 'ArrowLeft' || key === 'ArrowRight') {
    return { action: 'navigate', preventDefault: true, stopPropagation: false }
  }
  if (key === 'F10' || key === 'ContextMenu' || key === 'm' || key === 'M') {
    return { action: 'menu', preventDefault: false, stopPropagation: false }
  }
  return { action: 'none', preventDefault: false, stopPropagation: false }
}

/**
 * 右键菜单（role=menu）内 ↑↓/Home/End 的下一个菜单项下标（纯函数，首尾循环）。
 *
 * @param {number} currentIndex 当前焦点项下标（-1 = 还没在菜单项上）
 * @param {string} key KeyboardEvent.key
 * @param {number} length 菜单项数量
 * @returns {number} 下一个下标（-1 = 不处理）
 */
export function nextMenuIndex(currentIndex, key, length) {
  if (!Number.isInteger(length) || length <= 0) return -1
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  const valid = Number.isInteger(currentIndex) && currentIndex >= 0 && currentIndex < length
  if (key === 'ArrowDown') return valid ? (currentIndex + 1) % length : 0
  if (key === 'ArrowUp') return valid ? (currentIndex - 1 + length) % length : length - 1
  return valid ? currentIndex : -1
}

/**
 * 重渲染（zoom tier 切换 / locale refresh / setData）后的焦点恢复计划。
 *
 * 节点还在可视树里 → 恢复原节点/原控件（卡片 / `act:*` / `collapse`）；
 * 节点被折叠或删除 → 回退到可视树第一个节点（保证方向键/Tab 仍有落点）。
 *
 * @param {{nodeId?: string, control?: string}|null} snapshot 重渲染前捕获的焦点快照
 * @param {readonly string[]} visibleIds 重渲染后的可视树 id 顺序
 * @returns {{nodeId: string, control: string, fallback: boolean}|null}
 */
export function focusRestorePlan(snapshot, visibleIds) {
  const ids = Array.isArray(visibleIds) ? visibleIds : []
  if (snapshot === null || snapshot === undefined || typeof snapshot !== 'object') return null
  if (typeof snapshot.nodeId !== 'string' || snapshot.nodeId === '') return null
  if (ids.includes(snapshot.nodeId)) {
    return {
      nodeId: snapshot.nodeId,
      control: typeof snapshot.control === 'string' && snapshot.control !== '' ? snapshot.control : 'node',
      fallback: false,
    }
  }
  if (ids.length === 0) return null
  return { nodeId: ids[0], control: 'node', fallback: true }
}
