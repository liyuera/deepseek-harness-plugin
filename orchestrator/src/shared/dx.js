/**
 * DX 调试 API 工厂（P1 Task 7，spec §11.16 / §11.18；协议版本从 0.1.0 起）。
 *
 * 产物挂到 `window.orchestratorUI`——唯一的 window 调试入口（P1 收尾已删除
 * `__orchP1`/`__orchP0`/`__orchU5` 旧别名）。
 * `client.js` 是构建产物：构建时本模块去掉 `export` 内联进产物
 * （manifest `{ "shared": "dx" }`）；`test/ax-contract.test.js` 做行为测试，
 * `test/client-build.test.js` 校验产物最新。
 *
 * 约定：
 *   - 只暴露只读快照与明确动作，不返回完整会话 id（节点会话只给 id / 前缀由 UI 处理）；
 *   - 依赖服务缺席时返回固定结构（`{ok:false, code:'unavailable'}`），不抛、不静默改状态；
 *   - `measure()` 返回卡片几何（`x/y/w/h` + `counted`），供自动化复测布局。
 */

/** DX 契约版本（与 spec §11.16 的 `window.orchestratorUI` 版本对齐）。 */
export const ORCHESTRATOR_UI_VERSION = '0.1.0'

/** 六态名（画布视觉档位之外的 host 状态全集，调试时对照用）。 */
export const DX_STATES = Object.freeze([
  'draft', 'ready', 'running', 'awaiting-human', 'blocked', 'done', 'failed', 'cancelled', 'stale',
  // P3-02 执行状态：追加在尾部，保持既有 0.1.0 前缀不变。
  'queued', 'verifying',
])

/** 卡片三轴枚举（`data-state` / `data-selected` / `data-rel`）。 */
export const DX_AXES = Object.freeze({
  state: Object.freeze(['default', 'disabled', 'loading', 'focused']),
  selected: Object.freeze(['false', 'true']),
  rel: Object.freeze(['self', 'up', 'down', 'sib', 'dim', '']),
})

/** getPanel 的固定默认值（P1 面板体是原生 Chat、审批是占位）。 */
const PANEL_DEFAULTS = Object.freeze({
  surface: 'main.panel',
  nativeChat: true,
  approval: 'placeholder',
  permission: 'pinned',
})

function sourceOf(deps, name) {
  return deps !== null && typeof deps === 'object' && typeof deps[name] === 'function' ? deps[name] : null
}

function readObject(deps, name) {
  const fn = sourceOf(deps, name)
  if (fn === null) return {}
  try {
    const value = fn()
    return value !== null && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

function readValue(deps, name, fallback) {
  const fn = sourceOf(deps, name)
  if (fn === null) return fallback
  try {
    const value = fn()
    return value === undefined ? fallback : value
  } catch {
    return fallback
  }
}

/**
 * 执行一个动作；服务缺席/抛错都折成 `{ok:false, code}`，DX API 本身不抛。
 *
 * @param {object} deps 客户端注入的动作回调集合
 * @param {string} name 回调名
 * @returns {{ok: boolean, code?: string, message?: string, value?: unknown}}
 */
function runAction(deps, name) {
  const fn = sourceOf(deps, name)
  if (fn === null) return { ok: false, code: 'unavailable' }
  try {
    const value = fn()
    return value === false ? { ok: false, code: 'unavailable' } : { ok: true, value }
  } catch (error) {
    return { ok: false, code: 'error', message: String(error && error.message ? error.message : error) }
  }
}

/**
 * v0.5：从节点数组派生强提醒（不依赖画布是否可见；折叠子树也计入）。
 *
 * @param {Array<object>|null|undefined} nodes host 节点数组
 * @returns {{waiting: Array<{id: string, title: string, reason: string}>, stalled: Array<{id: string, title: string}>, bannerVisible: boolean}}
 */
export function remindersOf(nodes) {
  const waiting = []
  const stalled = []
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (node === null || typeof node !== 'object') continue
    const title = typeof node.name === 'string' && node.name !== ''
      ? node.name
      : typeof node.title === 'string' && node.title !== ''
        ? node.title
        : String(node.id)
    if (node.status === 'awaiting-human') {
      waiting.push({ id: String(node.id), title, reason: typeof node.waitFor === 'string' ? node.waitFor : '' })
    }
    if (node.stalled === true) stalled.push({ id: String(node.id), title })
  }
  return { waiting, stalled, bannerVisible: waiting.length > 0 }
}

/**
 * 构造 `window.orchestratorUI`（协议 0.1.0）。
 *
 * 依赖集合（全部可选，缺席时 API 仍保持稳定形状）：
 *   - 读：`state()` / `panel()` / `surface()` / `selected()` / `view()` / `nodes()` / `nodeState(id)` / `measure()`
 *   - 动作：`openPanel()` / `minimizePanel()` / `closeOverlay()` / `backToConversation()` / `select(id, tab)` /
 *     `clearSelection()` / `fit()` / `focus()` / `initialView()` / `theme(mode)`
 *
 * @param {object} [deps] 客户端回调集合
 * @returns {object} DX API 对象
 */
export function createOrchestratorUI(deps) {
  const sources = deps === null || typeof deps !== 'object' ? {} : deps
  const api = {
    version: ORCHESTRATOR_UI_VERSION,
    states: [...DX_STATES],
    axes: { state: [...DX_AXES.state], selected: [...DX_AXES.selected], rel: [...DX_AXES.rel] },
    /** 打开悬浮面板（主面板未挂载时由 client 先切 main 槽）。 */
    openPanel() {
      return runAction(sources, 'openPanel')
    },
    /** 收起悬浮面板到 FAB（不 release 会话）。 */
    minimizePanel() {
      return runAction(sources, 'minimizePanel')
    },
    /** 关闭覆盖层/主面板，回原生会话（等价 backToConversation，spec 命名兼容）。 */
    closeOverlay() {
      return runAction(sources, 'closeOverlay')
    },
    /** 回原生会话（`layout.selectPanel(null)`）。 */
    backToConversation() {
      return runAction(sources, 'backToConversation')
    },
    /** 承载面快照：`{surface, open, entry, panelKey, depthGuides, strongReminder}`。 */
    getSurface() {
      return {
        surface: 'main.panel',
        open: false,
        entry: 'sidebar.panellist',
        panelKey: 'orchestrator',
        depthGuides: false,
        strongReminder: true,
        ...readObject(sources, 'surface'),
      }
    },
    /**
     * 选中节点；`tab` 为 `'chat'`/`'detail'` 时同时展开面板并切 tab。
     * 第三参 `options.focus === false` 时不抢焦点（面板内跳转/自动化用），也接受
     * `select(id, {focus:false})` 的二参写法。
     *
     * @param {string} id 节点 id
     * @param {'chat'|'detail'|{focus?: boolean}} [tab] 目标 tab 或选项
     * @param {{focus?: boolean}} [options] 选项
     * @returns {{ok: boolean, nodeId?: string, tab?: string|null, focus?: boolean, code?: string, message?: string}}
     */
    select(id, tab, options) {
      if (typeof id !== 'string' || id === '') return { ok: false, code: 'not-found' }
      const fn = sourceOf(sources, 'select')
      if (fn === null) return { ok: false, code: 'unavailable' }
      let wantedTab = tab === 'chat' || tab === 'detail' ? tab : undefined
      let opts = options !== null && typeof options === 'object' ? options : undefined
      if (tab !== null && typeof tab === 'object') {
        wantedTab = undefined
        opts = tab
      }
      const shouldFocus = !(opts !== null && opts !== undefined && opts.focus === false)
      let result
      try {
        result = fn(id, wantedTab, { focus: shouldFocus })
      } catch (error) {
        return { ok: false, code: 'error', message: String(error && error.message ? error.message : error) }
      }
      if (result === null || result === undefined || result.ok !== true) {
        return { ok: false, code: (result !== null && result !== undefined && typeof result.code === 'string')
          ? result.code
          : 'not-found' }
      }
      return {
        ok: true,
        nodeId: typeof result.nodeId === 'string' && result.nodeId !== '' ? result.nodeId : id,
        tab: wantedTab ?? null,
        focus: shouldFocus,
      }
    },
    /** 清空选中（点画布空白的等价动作）。 */
    clearSelection() {
      return runAction(sources, 'clearSelection')
    },
    /** 状态快照（含宿主/画布/面板静态字段，不暴露会话 id）。 */
    state() {
      return {
        version: ORCHESTRATOR_UI_VERSION,
        ...readObject(sources, 'state'),
        reminders: remindersOf(readValue(sources, 'nodes', [])),
      }
    },
    /** 面板快照：`surface/nativeChat/approval/open/collapsed/tab/node`。 */
    getPanel() {
      return { ...PANEL_DEFAULTS, ...readObject(sources, 'panel') }
    },
    /** 选中节点 id（无选中 null）。 */
    getSelected() {
      const value = readValue(sources, 'selected', null)
      return typeof value === 'string' && value !== '' ? value : null
    },
    /** 画布视图变换 `{x, y, k}`（无画布 null）。 */
    getView() {
      const value = readValue(sources, 'view', null)
      return value !== null && typeof value === 'object' ? value : null
    },
    /** 节点树快照（只读数组；不做深拷贝以免大图开销，调用方不得修改）。 */
    getNodes() {
      const value = readValue(sources, 'nodes', null)
      return Array.isArray(value) ? value : []
    },
    /** v0.5：待人工/停滞强提醒（`{waiting, stalled, bannerVisible}`）。 */
    getReminders() {
      return remindersOf(readValue(sources, 'nodes', []))
    },
    /** 单节点 state/rel/selected 三轴（未知 id null）。 */
    getNodeState(id) {
      if (typeof id !== 'string' || id === '') return null
      const fn = sourceOf(sources, 'nodeState')
      if (fn === null) return null
      try {
        const value = fn(id)
        return value !== null && typeof value === 'object' ? value : null
      } catch {
        return null
      }
    },
    /**
     * 主题三态：`'dark' | 'light' | 'auto'`（auto = 跟随系统）。
     *
     * @param {'dark'|'light'|'auto'} mode
     * @returns {{ok: boolean, theme?: string, source?: string, code?: string, message?: string}}
     */
    theme(mode) {
      if (mode !== 'dark' && mode !== 'light' && mode !== 'auto') return { ok: false, code: 'invalid-mode' }
      const fn = sourceOf(sources, 'theme')
      if (fn === null) return { ok: false, code: 'unavailable' }
      try {
        const result = fn(mode)
        if (result === false) return { ok: false, code: 'unavailable' }
        return {
          ok: true,
          theme: mode,
          source: result !== null && typeof result === 'object' && typeof result.source === 'string'
            ? result.source
            : 'host',
        }
      } catch (error) {
        return { ok: false, code: 'error', message: String(error && error.message ? error.message : error) }
      }
    },
    /** 卡片几何：`{counted, zoom, cards:[{id,x,y,w,h}], bounds}`。 */
    measure() {
      const value = readValue(sources, 'measure', null)
      if (Array.isArray(value)) {
        return { counted: value.length, zoom: null, cards: value, bounds: null }
      }
      if (value !== null && typeof value === 'object') {
        const cards = Array.isArray(value.cards) ? value.cards : []
        return {
          counted: Number.isFinite(value.counted) ? value.counted : cards.length,
          zoom: Number.isFinite(value.zoom) ? value.zoom : null,
          cards,
          bounds: value.bounds !== null && typeof value.bounds === 'object' ? value.bounds : null,
        }
      }
      return { counted: 0, zoom: null, cards: [], bounds: null }
    },
    /** 视图动作：适应画面 / 居中选中 / 首屏视图。 */
    fit() { return runAction(sources, 'fit') },
    focus() { return runAction(sources, 'focus') },
    initialView() { return runAction(sources, 'initialView') },
  }
  // spec §11.16 里主题动作叫 setTheme；theme() 是既有名字，保留两个入口指向同一实现。
  api.setTheme = (mode) => api.theme(mode)
  return api
}
