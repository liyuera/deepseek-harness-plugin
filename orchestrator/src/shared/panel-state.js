/**
 * 悬浮对话面板的纯状态机（P1 Task 5）。
 *
 * `client.js` 运行在浏览器的模块加载器里，拿不到本仓库的相对 import，所以它在文件内
 * **内联了一份同款 reducer**（`reducePanelInlined`）。这份模块是那份逻辑的可测试副本：
 * `orchestrator/test/panel-state.test.js` 直接跑这里；改规则时两处必须同步。
 *
 * 状态形状（照原型 v0.4 的 `.chatpanel` / `.chatfab`）：
 *
 *   {
 *     overlayOpen: false,        // shell.overlay 是否可见
 *     selectedNodeId: null,      // 当前选中节点（覆盖层关闭后保留，重开恢复面板）
 *     open: false,               // 面板是否「打开」（无选中时永远 false）
 *     collapsed: false,          // 面板打开但收起成 FAB（保持 mounted，不 release 会话）
 *     emptyHidden: false,        // 无选中时的空态面板被「关闭」隐藏（Task 6e：重选中/重开恢复）
 *     tab: 'chat'                // 'chat' | 'detail'
 *   }
 *
 * 规则（照原型级联与 P1 brief）：
 *   - 无选中节点时 `open` 永远 false；空态面板只显示「关闭（×）」，
 *     `close-panel` 置 `emptyHidden:true` 真的收起空态面板，直到 `select` / 重开覆盖层；
 *   - `collapse` 只在 panel open 时有效；收起**不** release 会话（DOM 保留、只加隐藏 class）；
 *   - `expand` 恢复 open=true 且 collapsed=false；无选中时是 no-op；
 *   - `select` 选中即打开面板：重置 `collapsed`、`emptyHidden`、`tab:'chat'`；
 *   - `deselect` 清空选中并关闭面板（回到 no-selection 空态；画布点空白 / Task 6 用）；
 *   - `close-overlay` 同时隐藏面板，但保留 selected（重开覆盖层时恢复上次节点面板）。
 */

/** 覆盖层的初始面板状态（overlay 关闭、无选中）。 */
export const PANEL_INITIAL_STATE = Object.freeze({
  overlayOpen: false,
  selectedNodeId: null,
  open: false,
  collapsed: false,
  emptyHidden: false,
  tab: 'chat',
})

/**
 * 纯 reducer：`(state, action) => nextState`。返回的 state 可被 React 的
 * `useSyncExternalStore` 安全使用（无变化的分支返回原对象）。
 *
 * @param {object} state 当前状态（形状见文件头）
 * @param {{type: string, nodeId?: string|null, tab?: 'chat'|'detail'}} action
 * @returns {object} 新状态
 */
export function reducePanel(state, action) {
  switch (action.type) {
    case 'toggle-overlay':
      return {
        ...state,
        overlayOpen: !state.overlayOpen,
        open: !state.overlayOpen && state.selectedNodeId !== null,
        collapsed: false,
        emptyHidden: false,
      }
    case 'open-overlay':
      return {
        ...state,
        overlayOpen: true,
        open: state.selectedNodeId !== null,
        collapsed: false,
        emptyHidden: false,
      }
    case 'close-overlay':
      return { ...state, overlayOpen: false, open: false, collapsed: false, emptyHidden: false }
    case 'select':
      return {
        ...state,
        selectedNodeId: action.nodeId,
        open: true,
        collapsed: false,
        emptyHidden: false,
        tab: 'chat',
      }
    case 'open-panel':
      return state.selectedNodeId === null
        ? state
        : { ...state, open: true, collapsed: false, emptyHidden: false }
    case 'close-panel':
      // 有选中：隐藏面板（收起 FAB 由 open/collapsed 派生）；无选中：关闭空态面板，
      // 记录 `emptyHidden`，否则空态面板会一直挂在右下角（Task 6e 用户反馈）。
      return { ...state, open: false, collapsed: false, emptyHidden: true }
    case 'collapse':
      return state.open ? { ...state, collapsed: true } : state
    case 'expand':
      return state.selectedNodeId === null
        ? state
        : { ...state, open: true, collapsed: false, emptyHidden: false }
    case 'deselect':
      // 无选中且面板已收起时是 no-op（保持快照稳定），否则清空选中并关闭面板。
      return state.selectedNodeId === null && state.open === false && state.collapsed === false
        && state.emptyHidden === false
        ? state
        : { ...state, selectedNodeId: null, open: false, collapsed: false, emptyHidden: false }
    case 'set-tab':
      return { ...state, tab: action.tab }
    default:
      return state
  }
}

/**
 * 面板可见性派生（reducer 之外的纯派生；client 内联同款，测试与 `__orchP1` 诊断共用一套规则）：
 *
 *   - `panelHidden`：无选中时看 `emptyHidden`（空态「×」真的收起），有选中时看 `open/collapsed`；
 *   - `panelVisible`：覆盖层打开且面板没有隐藏；
 *   - `fabVisible`：**只有「有选中节点 + 面板隐藏」**才出现——FAB 的作用是重开节点会话，
 *     空态关闭（无选中）没有可重开的会话，不得显示 FAB（Task 6e 用户真机反馈）。
 *
 * 关闭（×）与收起（−）都让 `fabVisible` 为 true；区别在 ChatPanel 的渲染：收起保持
 * 对话 tab mounted（不 release），关闭会 unmount 对话体（release），点 FAB 后 `expand`
 * 重新 mounted（re-retain）。
 *
 * @param {object} state 面板状态（形状见文件头）
 * @returns {{noSelection: boolean, panelHidden: boolean, panelVisible: boolean, fabVisible: boolean}}
 */
export function derivePanelVisibility(state) {
  const noSelection = state.selectedNodeId === null
  const panelHidden = noSelection
    ? state.emptyHidden === true
    : (!state.open || state.collapsed)
  return {
    noSelection,
    panelHidden,
    panelVisible: state.overlayOpen === true && !panelHidden,
    fabVisible: state.overlayOpen === true && !noSelection && panelHidden,
  }
}

/**
 * 极简可订阅 store（client 里内联同款；这里供测试/其它调用方使用）。
 *
 * @param {object} [initial] 覆盖 `PANEL_INITIAL_STATE` 的初始字段
 * @returns {{get: () => object, set: (patch: object) => object, dispatch: (action: object) => object, subscribe: (listener: () => void) => () => void}}
 */
export function createPanelState(initial) {
  let state = { ...PANEL_INITIAL_STATE, ...(initial ?? {}) }
  const listeners = new Set()
  const emit = () => {
    for (const listener of [...listeners]) listener()
  }
  return {
    get: () => state,
    /** 浅合并 patch；无字段变化时返回原对象、不通知。 */
    set(patch) {
      const next = { ...state, ...(patch ?? {}) }
      if (Object.keys(patch ?? {}).every(key => Object.is(next[key], state[key]))) return state
      state = next
      emit()
      return state
    },
    /** 按 reducer 规则派发一个 action；state 未变化时返回原对象、不通知。 */
    dispatch(action) {
      const next = reducePanel(state, action)
      if (next === state) return state
      state = next
      emit()
      return state
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
