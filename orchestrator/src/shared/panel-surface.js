/**
 * 编排台「一级面板（main panel）」入口契约（P1 Task 6g）。
 *
 * Task 6g 把编排台从 `shell.overlay` 全屏覆盖层迁成侧栏一级面板：
 *   - `sidebar.panellist` 一行「编排台」（order 11，紧跟「自动化任务」的 10）；
 *   - 点击该行由 shell 调 `ctx.layout.selectPanel(id)`，main 槽换到编排台 key，
 *     画布占据中间主区域、左侧栏保持可见；
 *   - 「返回对话」/Esc 顶层 → `ctx.layout.selectPanel(null)` 回 conversation 面板，
 *     编排台主面板卸载（= 对话体 unmount → PanelChatBody cleanup release 会话）。
 *
 * 这份模块是上面契约的可测试副本；`orchestrator/client.js` 跑在 DSH 浏览器模块加载器里，
 * 拿不到仓库相对 import，所以常量与 `returnToConversation` 在 client 里有一份内联副本：
 * `orchestrator/test/main-panel.test.js` 用 Node stub ctx 跑 `apply` 做注册 smoke，
 * 并归一化空白后比对 `returnToConversation` 防漂移。改契约时两处必须同步。
 */

/** 主面板根容器的 `data-surface`，也是 `window.orchestratorUI.state().surface` 的值。 */
export const PANEL_SURFACE = 'main.panel'

/** `main` 槽的 key，同时是 `sidebar.panellist` 行的 id（shell 点击行时用同名 id 选面板）。 */
export const PANEL_KEY = 'orchestrator'

/** 侧栏面板行元数据：`order` 11 = 紧跟「自动化任务」（schedules，order 10）。 */
export const PANEL_ROW = Object.freeze({
  id: PANEL_KEY,
  order: 11,
  label: '编排台',
})

/**
 * 回到 conversation 面板（main 槽换回 key `conversation`）。
 *
 * 调用方在**面板卸载前**调用；shell 换槽会 unmount 编排台主面板，对话体随之 release。
 * `layout` 服务不可用（未注入 / 早期加载）时返回 false 而不是抛错：入口逻辑不该因为
 * 可选服务缺席把整个面板渲染打断（诊断会记一条 `layout` 错误）。
 *
 * @param {{selectPanel?: (id: string | null) => void} | null | undefined} layout `ctx.layout` 服务
 * @returns {boolean} 是否真的把 main 槽切回 conversation
 */
export function returnToConversation(layout) {
  if (layout === null || layout === undefined || typeof layout.selectPanel !== 'function') return false
  layout.selectPanel(null)
  return true
}
