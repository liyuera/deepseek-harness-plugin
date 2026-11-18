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
 *     overlayOpen: false,        // 编排台 surface 是否打开（Task 6g 后 = main 面板是否挂载）
 *     selectedNodeId: null,      // 当前选中节点（离开主面板后保留，重进恢复面板）
 *     open: false,               // 面板是否「打开」（无选中时永远 false）
 *     collapsed: false,          // 面板打开但收起成 FAB（保持 mounted，不 release 会话）
 *     emptyHidden: false,        // 无选中时的空态面板收起成 FAB（保持 mounted，不 release）
 *     tab: 'chat'                // 'chat' | 'detail'
 *   }
 *
 * 规则（用户 2026-11-18 明确语义：头部只有一个「关闭」= 缩小到 FAB）：
 *   - 面板头部只有**一个**关闭按钮，点击 = `collapse`（隐藏面板到右下角 FAB）：
 *       有选中 → open 保持 true、collapsed=true（对话 tab 保持 mounted，**不** release）；
 *       无选中 → `emptyHidden:true`（空态面板也保持 mounted，不 release）；
 *     FAB 在两种情况下都出现，点击 FAB = `expand` 恢复面板（有选中 open=true；无选中 emptyHidden=false）；
 *   - **只有离开编排台主面板**（`close-overlay` / 返回对话 / Esc 级联到顶层）才 unmount 面板并 release 会话；
 *   - `close-panel` 为旧 action，语义等同于 `collapse`（保留兼容，不再有独立 release 路径）；
 *   - `collapse` 对无选中是「隐藏空态面板」，对有选中是「collapsed=true」；均不 release 会话；
 *   - `select` 选中即打开面板：重置 `collapsed`、`emptyHidden`、`tab:'chat'`；
 *   - `deselect` 清空选中并关闭面板（回到 no-selection 空态；画布点空白 / Task 6 用）；
 *   - `close-overlay` 同时隐藏面板，但保留 selected（重进主面板时恢复上次节点面板）。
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
    // 旧 action：用户明确「头部关闭 = 缩小」后没有独立 release 路径，等价 collapse（兼容保留）。
    case 'collapse':
      // 头部唯一「关闭」按钮 = 收起面板到 FAB：不 release、不卸载对话体。
      // 无选中：隐藏空态面板（emptyHidden）；有选中：open 保持 true + collapsed=true。
      if (state.selectedNodeId === null) {
        return state.emptyHidden === true ? state : { ...state, emptyHidden: true }
      }
      return state.open && state.collapsed ? state : { ...state, open: true, collapsed: true }
    case 'expand':
      // FAB 恢复面板：无选中恢复空态面板；有选中展开对话面板。
      if (state.selectedNodeId === null) {
        return state.emptyHidden === false ? state : { ...state, emptyHidden: false }
      }
      return state.open && !state.collapsed ? state : { ...state, open: true, collapsed: false }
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
 *   - `panelHidden`：无选中时看 `emptyHidden`（空态面板收起），有选中时看 `open/collapsed`；
 *   - `panelVisible`：编排台 surface 打开（主面板挂载）且面板没有隐藏；
 *   - `fabVisible`：surface 打开且面板隐藏就显示（**不要求有选中**）——头部唯一「关闭」按钮
 *     收起后，空态面板也要能通过 FAB 恢复（用户 2026-11-18 明确语义）。
 *
 * 收起（header 关闭 / `collapse`）保持对话 tab mounted（不 release）；只有离开主面板
 * （`close-overlay`）才 unmount 面板并 release。FAB 的 `expand` 两种状态都能恢复。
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
    fabVisible: state.overlayOpen === true && panelHidden,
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
