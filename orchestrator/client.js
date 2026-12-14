// GENERATED FILE — do not edit client.js directly.
// Source: src/client/*.js + src/shared/*.js (see src/client/manifest.json).
// Rebuild: npm run build:client   (test/client-build.test.js checks freshness)
/**
 * 编排台 client 半边 —— P2.5：编排台是**全局**一级面板（main panel），入口/项目总览/
 * 项目画布都不再依赖当前 on-screen 会话；节点对话在有兼容会话时内嵌，否则作为普通对话打开。
 * （P1 Task 6g 已把它从全屏覆盖层迁成侧栏一级面板。）
 * 主面板内画布**直接复用原型 v0.4**（`docs/superpowers/mocks/orchestrator-ui.html`）的
 * stage 标记 + CSS + 画布 JS，装进 Shadow DOM；Task 5 的权限 / 面板逻辑保持不变。
 *
 * 为什么用 shadow root：原型 CSS 是一套完整 stage（`.stage/#world/.node/.edge/.float/
 * .minimap/.legend`…），直接放进宿主页面会污染全局类名；shadow 隔离后可以**原样沿用**
 * 原型样式，只把 `:root` 改成 `:host`、`html[data-theme="dark"]` 改成
 * `:host([data-theme="dark"])`。
 *
 * 色板（Task 6d）：画布 token **直接使用原型 v0.4 的字面色板**（浅色在 `:host`、
 * 深色在 `:host([data-theme="dark"])`），不要再映射到 `--dsw-alias-*`——DSH 主题的
 * brand/state 色与原型不同（曾导致选中 outline 变琥珀、图例/按钮/卡片整体偏色）。
 * `data-theme` 只决定用哪一套原型色板，由宿主主题（theme 服务 / `data-ds-dark-theme` 等）
 * 初始化并监听变化。
 *
 * 画布 DOM 由 `createPrototypeCanvas` 直接操作（非 React），父层只做数据/回调桥接。
 *
 * 结构（Task 6g 迁移后）：
 *   1. `main`（`kind:'keyed'`，key = `PANEL_KEY` = `orchestrator`）：编排台主面板。选中时
 *      占据中间主区域（左侧栏保持可见），根容器 `position:relative` 填满 main 面板，
 *      **不再** `fixed` / `z-index:1000`；根上有 `data-surface="main.panel"`。注册时声明
 *      `children: { 'orchestrator.anchor': { kind:'single', scope:'session' } }`
 *      **只为拿到 `SessionProvider` 注入**（渲染器对声明了非 root 子槽的 entry 才注入
 *      `SessionProvider`；`renderFactorySlot` 对所有 entry 都注入），该子槽不渲染；
 *   2. `sidebar.panellist`（id = `PANEL_KEY`、order 11、label「编排台」）：侧栏面板行，
 *      紧跟在「自动化任务」（`schedules`，order 10）之后。注册的组件只是行图标
 *      （内联 SVG，`size` 16/18 + `active` 高亮）；点击行由 shell 调
 *      `ctx.layout.selectPanel('orchestrator')`；
 *   3. 主面板内部：画布宿主 `<div data-orch-surface="canvas">`（shadow root 里是原型 stage：
 *      `#viewport/#world/#edges/#nodes` + project-card + topbar-right + zoombar + minimap +
 *      legend + hint）与 Task 5 的悬浮面板 / FAB；
 *   4. 悬浮面板（`data-orch-panel="chat"`、`data-native-chat="true"`，React 渲染）：
 *      头部（kind 图标 / 标题 / kind·level·executor + 状态 chip / 收起 / 关闭）、
 *      「对话 / 详情」tabs、对话 tab 体是**宿主原生 Chat**（`SessionProvider` +
 *      `renderFactorySlot('conversation.content', …)`），详情 tab 是占位
 *      （name/kind/status/acceptance/scope + 禁用的「批准计划（占位）」按钮）；
 *   5. FAB（`data-orch-panel="fab"`）：面板收起/关闭后出现，点击恢复。
 *
 * 打开/关闭语义（Task 6g）：
 *   - 面板是否挂载由 shell 的 main 槽选中决定；挂载时把状态机置为「面板打开」
 *     （`open-overlay`，保留上次选中），卸载时置回关闭（`close-overlay`）——
 *     卸载会让整棵 React 树 unmount，对话体 cleanup 里 release 会话；
 *   - 「返回对话」/Esc（顶层）→ `dispatchPanel({type:'close-overlay'})` +
 *     `ctx.layout.selectPanel(null)` 回 conversation（`src/shared/panel-surface.js`
 *     的 `returnToConversation`，构建时注入）。
 *
 * 画布数据流（P2.5 起全局化：入口不依赖 on-screen 会话）：
 *   - `GET /api/orchestrator/projects` → 跨工作区项目总览 + workspace 列表；
 *   - 用户点项目卡片 → `GET /api/orchestrator/state?projectId=[&sessionId=]` →
 *     project/nodes/edges/plan + `context.inlineChat`；`sessionId` 只决定能否内嵌
 *     节点对话，不决定项目是否可读；
 *   - 新建项目 → `POST /api/orchestrator/project { action:'create', name, cwd }`
 *     （cwd 从 host 返回的 workspace 列表选择）；
 *   - 无 on-screen 会话时点节点「对话」→ `POST session/ensure` 准备项目工作区
 *     driver → `POST session/open` → `uiWorkspace.openSession(child)` 在普通对话
 *     中打开；有同工作区会话时仍在悬浮面板内嵌原生 Chat。
 *   - `adaptCanvasGraph`（shared `src/shared/canvas-data.js`，构建时内联）把 host
 *     nodes/edges 映射成原型节点形状（title/kind/executor/status/intent/metrics/badges/
 *     system/parent/deps…），`depends` 边 → 上游 `deps`（原型画虚线）；
 *   - 原型布局 `computeLayout`（列 = 树深、横向 352、纵向 26）与自适应卡高都在引擎内部，
 *     不再经过 React 布局。
 *
 * 画布回调桥接：点节点 → reducer `select`；「对话」/双击 → `openNodeChat`（Task 5 的
 * `session/open` + `sessions.retain`）；「详情」→ 切 detail tab；点空白 → `deselect`；
 * 「返回对话」→ 回 conversation 面板；「刷新」→ 清选中 + 重读数据；暂停/停止 → 切换 modechip
 * 「已暂停/已停止」（再点恢复）+ 可见 toast（P1 无执行引擎，但**不是** disabled 静默）。
 *
 * 点击反馈（Task 6d）：shadow 内的提示会被 light DOM 面板/层叠裁掉，因此所有反馈统一走
 * 引擎的 `onNotice(text)` 回调 → 主面板 React 层的 **light DOM toast**（`data-orch-toast`，
 * `role="status"`，底部居中，2.6s 自动消失，z-index 高于面板）。每个可点控件要么产生真实
 * 状态变化（选中/折叠/缩放/筛选/主题/重读…），要么弹 toast 说明 P1 占位，不再有静默 no-op。
 *
 * 画布内全部可点控件按原型 v0.4 搬入并走 shadowRoot 委托（render() 重建卡片也不丢监听）：
 * 卡片（hover/选中动作行、折叠胶囊、双击、拖拽）、项目卡（暂停/停止/适应画面/整理布局/?）、
 * topbar（搜索+⏎、筛选、返回对话、网格、关联线、全部折叠/展开、主题、刷新）、zoombar
 * （+/−/百分比/居中/适应）、小地图（点击/拖动导航 + 点节点选中）、图例、键盘（0/F/+/-//?/E/Esc）、
 * 右键菜单（节点/空白）、快捷键浮层、「主题」→ 宿主 `theme.setTheme()`（不可用时画布兜底 + 提示）。
 *
 * 放大模糊修复：自绘实现曾在 `#world` 上写 `will-change:transform`，浏览器按 100%
 * 栅格化图层后整体 scale → 180% 时文字发虚。现在 `#world` 与原型一致：只有
 * `transform-origin:0 0` + `translate/scale`，**全链路没有 will-change / translateZ /
 * backface-visibility 图层提升**；任意缩放都由浏览器按当前 scale 重绘文字。
 *
 * 面板行为（状态机见 `src/shared/panel-state.js`，构建时内联）：
 *   - 选中节点即打开面板（chat tab）；无选中时面板是 `no-selection` 空态（tabs 禁用）；
 *   - 面板头部**只有一个「关闭」icon**，点击 = 缩小（`collapse`）：面板隐藏 + 右下角 FAB，
 *     **不** release 会话（对话 tab 保持 mounted）；有选中/无选中语义一致（空态面板也收起）；
 *   - 点 FAB（`expand`）恢复面板：有选中重开对话面板，无选中恢复空态面板；
 *   - **只有离开编排台主面板**（返回对话 / Esc 级联到顶层）才 unmount 面板、release 会话；
 *     换节点同样会 release 上一个节点的会话；
 *   - `deselect`（画布点空白）清空选中并打开回 no-selection 空态面板；
 *   - 隐藏面板加 `inert`；收起时 focus FAB、展开时 focus 面板容器；
 *   - `O` 切换面板（输入框内不触发）；`Esc` 先收起面板、再离开主面板（原型级联）；
 *   - 画布键盘快捷键（0/F/+/-//）只在焦点位于画布 shadow 内时生效，不抢面板输入。
 *
 * 命中区域（Task 6e 真机修复）：项目卡四个按钮「只有边缘可 hover/click」的根因是
 * macOS Desktop 的窗口拖动区——页头 `[data-window-drag]` 行会声明 Electron
 * `-webkit-app-region:drag`，而**窗口区域不按绘制层级/遮挡裁剪**，编排台主面板虽然画在
 * 页头之上，页头矩形仍会吞掉其下方按钮中心的鼠标事件。主面板渲染在 `#root` 内的
 * main 槽（中间列），拿不到 base.css 的 `body>:not(#root){no-drag}` 排除；
 * shadow DOM 里的 `<button>` 也匹配不到
 * `[data-window-drag] :is(button,…)` 的控件排除。修复：主面板根加 DSH 0.2.2-rc.1 起
 * 要求的 `data-window-drag-exclude`（ui-web base.css → no-drag），并在 OVERLAY_CSS /
 * shadow `:host` / `.float` / `button` 上再显式 `-webkit-app-region:no-drag` 兜底。
 *
 * 淡化（Task 6e，已批准偏差）：`.node.dim` / `.node.rel-dim` 从原型「58% 混色 +
 * opacity 1」加强为「opacity .5 + card 34% 混色 + 去阴影 + 图标/指标/文字再压暗」，
 * 边 `.edge.dim` opacity .06；`applyFilter` 跳过选中节点与 up/down/sib 关系节点，
 * 保证关系高亮优先于搜索/筛选淡化。
 *
 * 权限 UI（Task 5 修复轮）：节点子会话的 `/permission` 在宿主里不生效——权限由编排台
 * 创建会话时 pin 成 `workspace-write`（`src/host/sessions.js`）。因此面板内隐藏原生
 * Chat composer 的权限选择器（`conversation.input.permission` → 宿主
 * `dsh-client-ui-permission-presets` 的 `PermissionSelect`）。面板头部的静态权限 chip
 * 已于 2026-12-03 按用户要求移除；pin 行为不变。识别谓词见 `src/shared/permission-ui.js`
 * （构建时内联）。
 *
 * DX：`window.orchestratorUI`（协议 0.1.0；spec §11.16/§11.18）是唯一的调试 API——只读快照 +
 * 明确动作，不含会话 id、不写 console、不落盘。P0/U5 的 `window.__orchP1` /
 * `__orchP0` / `__orchU5` 调试入口已在 P1 收尾删除；仅当
 * `localStorage['orch:debug'] === '1'` 时额外挂 `window.orchestratorDebug.perf(count)`
 * （200 节点合成 fixture，只给人工/自动化性能验收，不落库、不属于生产 API）。
 *
 * 约束：不 require 宿主 UI 包（只用 slot props + `react`）；画布颜色只用原型 v0.4 字面色板
 * （不映射 DSH token），React 面板仍用 `--dsw-alias-*`；不改 host 文件；不重启 DSH。
 */
window.__ModuleLoader__.load({
  id: '@liyuera/dsh-orchestrator',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ID = '@liyuera/dsh-orchestrator'
    // `PANEL_SURFACE` / `PANEL_KEY` / `PANEL_ROW` / `returnToConversation` 来自
    // `src/shared/panel-surface.js`（manifest 里 `{ "shared": "panel-surface" }` 在
    // 本段之后注入），不要在 client 源码里再手写一份。
    /** 空项目在画布上的合成项目节点 id（真实 plan 到达前用它承载项目主控会话）。 */
    const PROJECT_NODE_ID = '__project__'
    /** 插件版本（构建时从 package.json 注入；新项目落地页的版本徽标用它）。 */
    const ORCHESTRATOR_VERSION = "0.1.1"
    /** 只为拿 `SessionProvider` 注入而声明的 session 作用域子槽（不渲染）。 */
    const ANCHOR_SLOT = 'orchestrator.anchor'

    /**
     * 显式调试开关：只有 `localStorage['orch:debug'] === '1'` 时才挂 200 节点性能
     * fixture（`window.orchestratorDebug.perf(count)`）。默认没有 `window.__orch*`
     * 调试入口；`localStorage` 不可用（隐私模式/禁用存储）一律视为关闭。
     */
    const DEBUG_ENABLED = (() => {
      try {
        if (typeof window === 'undefined' || window.localStorage === null || window.localStorage === undefined) return false
        return window.localStorage.getItem('orch:debug') === '1'
      } catch {
        return false
      }
    })()

    /** Task 4 已注册的只读路由（全部走官方 `connection.fetch` 通道）。 */
    const API = {
      projects: '/api/orchestrator/projects',
      project: '/api/orchestrator/project',
      state: '/api/orchestrator/state',
      sessionOpen: '/api/orchestrator/session/open',
      sessionEnsure: '/api/orchestrator/session/ensure',
      planDraft: '/api/orchestrator/plan/draft',
      action: '/api/orchestrator/action',
      snapshot: '/api/orchestrator/snapshot',
      engine: '/api/orchestrator/engine',
      impact: '/api/orchestrator/impact',
      proposal: '/api/orchestrator/proposal',
      gate: '/api/orchestrator/gate',
      retry: '/api/orchestrator/retry',
      changeset: '/api/orchestrator/changeset',
      file: '/api/orchestrator/file',
      audit: '/api/orchestrator/audit',
      evidence: '/api/orchestrator/evidence',
      command: '/api/orchestrator/command',
      audit: '/api/orchestrator/audit',
    }
    /** 列表/状态读取的 client 超时；`session/open` 要等宿主首轮（≤90s），用更长的。 */
    const REQUEST_TIMEOUT_MS = 20_000
    const OPEN_TIMEOUT_MS = 150_000
    // ── BEGIN inlined src/shared/panel-surface.js (generated; edit the shared module) ──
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
 * `orchestrator/client.js` 是构建产物：构建时本模块去掉 `export` 内联进产物
 * （manifest `{ "shared": "panel-surface" }`），常量与 `returnToConversation` 不再手抄。
 * `orchestrator/test/main-panel.test.js` 用 Node stub ctx 跑 `apply` 做注册 smoke。
 */

/** 主面板根容器的 `data-surface`，也是 `window.orchestratorUI.state().surface` 的值。 */
const PANEL_SURFACE = 'main.panel'

/** `main` 槽的 key，同时是 `sidebar.panellist` 行的 id（shell 点击行时用同名 id 选面板）。 */
const PANEL_KEY = 'orchestrator'

/** 侧栏面板行元数据：`order` 11 = 紧跟「自动化任务」（schedules，order 10）。 */
const PANEL_ROW = Object.freeze({
  id: PANEL_KEY,
  order: 11,
  label: 'Lattice',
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
function returnToConversation(layout) {
  if (layout === null || layout === undefined || typeof layout.selectPanel !== 'function') return false
  layout.selectPanel(null)
  return true
}
    // ── END inlined src/shared/panel-surface.js ──
    // ───────────────────────── P6-01 订阅发布（pub-sub）─────────────────────────
    //
    // 读：`GET /api/orchestrator/subscribe`（SSE，EventSource）——连接即推
    //     `hello`→`projects`→（指定项目时）`state`，之后宿主写操作触发
    //     `project-dirty/projects-dirty` 时由服务端合并重建快照再推 `state/projects`。
    // 写：`POST /api/orchestrator/command`（命令通道）——结果通过同一订阅连接的
    //     `command-result` 事件回传，客户端不再依赖“请求-响应拿状态”。
    // 降级：SSE 不可用/未就绪时，命令响应会携带 `delivered:false + result`，客户端
    //       直接用响应结果；读取仅在订阅断线时用一次 GET /state 兜底（见 silentRefresh）。

    const PUBSUB_PATH = '/api/orchestrator/subscribe'
    const COMMAND_PATH = '/api/orchestrator/command'
    /** POST 路由 → 命令类型（写操作统一走命令通道）。 */
    const COMMAND_TYPES = new Map([
      [API.project, 'project'],
      [API.node, 'node'],
      [API.sessionOpen, 'sessionOpen'],
      [API.sessionEnsure, 'sessionEnsure'],
      [API.planDraft, 'planDraft'],
      [API.action, 'action'],
      [API.engine, 'engine'],
      [API.proposal, 'proposal'],
      [API.gate, 'gate'],
      [API.retry, 'retry'],
    ])

    const newClientId = () => {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return `orch-${crypto.randomUUID()}`
      } catch { /* fall through */ }
      return `orch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    }

    const pubsubClient = {
      clientId: newClientId(),
      es: null,
      projectId: null,
      sessionId: null,
      connected: false,
      ready: null,
      readyResolve: null,
      pending: new Map(),
      stateWaiters: new Set(),
      onEvent: null,
      onStatus: null,
    }

    const psStatus = (status) => {
      if (typeof pubsubClient.onStatus === 'function') {
        try { pubsubClient.onStatus(status) } catch { /* 忽略渲染层错误 */ }
      }
    }

    function psClose() {
      const es = pubsubClient.es
      pubsubClient.es = null
      pubsubClient.connected = false
      if (es !== null && es !== undefined) {
        try { es.close() } catch { /* 已关闭 */ }
      }
      pubsubClient.ready = null
      pubsubClient.readyResolve = null
      for (const resolve of pubsubClient.stateWaiters) resolve(null)
      pubsubClient.stateWaiters.clear()
      psStatus('closed')
    }

    function psConnect({ projectId = null, sessionId = null, onEvent, onStatus } = {}) {
      psClose()
      pubsubClient.projectId = typeof projectId === 'string' && projectId !== '' ? projectId : null
      pubsubClient.sessionId = typeof sessionId === 'string' && sessionId !== '' ? sessionId : null
      pubsubClient.onEvent = typeof onEvent === 'function' ? onEvent : null
      pubsubClient.onStatus = typeof onStatus === 'function' ? onStatus : null
      const Ctor = typeof window !== 'undefined' ? window.EventSource : undefined
      if (typeof Ctor !== 'function') {
        psStatus('unsupported')
        return null
      }
      const params = new URLSearchParams()
      params.set('clientId', pubsubClient.clientId)
      if (pubsubClient.projectId !== null) params.set('projectId', pubsubClient.projectId)
      if (pubsubClient.sessionId !== null) params.set('sessionId', pubsubClient.sessionId)
      pubsubClient.ready = new Promise((resolve) => { pubsubClient.readyResolve = resolve })
      const source = new Ctor(`${PUBSUB_PATH}?${params.toString()}`)
      pubsubClient.es = source
      source.onmessage = (message) => {
        let event
        try { event = JSON.parse(message.data) } catch { return }
        if (event === null || typeof event !== 'object') return
        if (event.type === 'hello') {
          pubsubClient.connected = true
          if (typeof pubsubClient.readyResolve === 'function') pubsubClient.readyResolve(true)
          psStatus('connected')
          return
        }
        if (event.type === 'ping') return
        if (event.type === 'command-result') {
          const resolve = pubsubClient.pending.get(event.commandId)
          if (resolve !== undefined) {
            pubsubClient.pending.delete(event.commandId)
            resolve(event.result)
          }
          return
        }
        if (event.type === 'state') {
          for (const resolve of [...pubsubClient.stateWaiters]) {
            pubsubClient.stateWaiters.delete(resolve)
            resolve(event)
          }
        }
        if (typeof pubsubClient.onEvent === 'function') pubsubClient.onEvent(event)
      }
      source.onerror = () => {
        pubsubClient.connected = false
        psStatus('reconnecting')
      }
      return source
    }

    /** 等订阅就绪（hello）；超时则按降级路径继续（命令响应会带回结果）。 */
    function psWaitReady(timeoutMs = 2500) {
      const ready = pubsubClient.ready
      if (ready === null) return Promise.resolve(false)
      return Promise.race([
        ready,
        new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs)),
      ])
    }

    /** 等下一次 `state` 事件（命令后刷新用；超时返回 null 由调用方兜底）。 */
    function psWaitState(timeoutMs = 6000) {
      return new Promise((resolve) => {
        const done = (event) => {
          clearTimeout(timer)
          pubsubClient.stateWaiters.delete(done)
          resolve(event)
        }
        const timer = setTimeout(() => {
          pubsubClient.stateWaiters.delete(done)
          resolve(null)
        }, timeoutMs)
        pubsubClient.stateWaiters.add(done)
      })
    }

    /**
     * 发布写命令并等待 `command-result`。
     * 返回与旧 POST 相同的 `{ ok, code?, message?, data? }` 形状。
     */
    async function psSendCommand(type, payload, timeoutMs = REQUEST_TIMEOUT_MS) {
      const commandId = newClientId()
      const body = {
        clientId: pubsubClient.clientId,
        commandId,
        type,
        payload: payload ?? {},
        // 认证身份：session/open 等命令的 payload.sessionId 是项目工作区的 driver，
        // 必须优先用它；否则宿主按“当前外壳会话的 cwd”校验项目所有权 → 404 unknown-project。
        sessionId: (typeof payload?.sessionId === 'string' && payload.sessionId !== '')
          ? payload.sessionId
          : (currentDriverSessionId() ?? undefined),
      }
      // 先挂 pending 再发请求，避免结果比响应先到。
      const resultPromise = new Promise((resolve) => {
        pubsubClient.pending.set(commandId, (result) => resolve(result))
        setTimeout(() => {
          if (pubsubClient.pending.delete(commandId)) {
            resolve({ ok: false, code: 'command-timeout', message: '命令结果超时（订阅通道未回传）' })
          }
        }, timeoutMs)
      })
      await psWaitReady()
      const accepted = await requestJson(COMMAND_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      }, timeoutMs)
      if (accepted.ok !== true) {
        pubsubClient.pending.delete(commandId)
        return accepted
      }
      if (accepted.data?.delivered === false && accepted.data?.result !== undefined) {
        pubsubClient.pending.delete(commandId)
        return accepted.data.result
      }
      return resultPromise
    }
    /**
     * P6-04：上报一条画布人工操作（只记日志，不改变宿主状态）。
     * 失败静默：日志不能影响 UI。
     */
    function reportUiAction(action, detail = null) {
      const name = typeof action === 'string' ? action : ''
      if (name === '') return
      const commandId = newClientId()
      const body = {
        clientId: pubsubClient.clientId,
        commandId,
        type: 'ui-action',
        sessionId: currentDriverSessionId() ?? undefined,
        payload: {
          action: name,
          projectId: currentProjectIdForAudit(),
          target: detail?.target ?? null,
          detail: detail === null || detail === undefined ? null : detail,
        },
      }
      try {
        void requestJson(API.command, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(body),
        }, 4000).catch(() => undefined)
      } catch {
        /* 忽略 */
      }
    }

    /** 由主面板注册：上报日志时带当前项目 id。 */
    let currentProjectIdForAudit = () => null
    function setAuditProjectId(projectId) {
      currentProjectIdForAudit = () => (typeof projectId === 'string' && projectId !== '' ? projectId : null)
    }


    // ───────────────────────── 节点元数据（照原型 KIND/TONE/STATUS）─────────────────────────
    // 颜色全部映射到 `--dsw-alias-*` 真 token（见 CSS 里的 --orch-* 变量）；原型字面值只作 fallback。
    const KIND_META = Object.freeze({
      project: { label: '项目', icon: 'folder', tone: 'slate' },
      phase: { label: '阶段', icon: 'flag', tone: 'slate' },
      task: { label: '任务', icon: 'spark', tone: 'accent' },
      stream: { label: '泳道', icon: 'layers', tone: 'slate' },
      module: { label: '模块', icon: 'grid', tone: 'slate' },
      feature: { label: '功能', icon: 'spark', tone: 'slate' },
      spec: { label: '规格', icon: 'file', tone: 'violet' },
      decision: { label: '决策', icon: 'scale', tone: 'violet' },
      contract: { label: '契约', icon: 'lock', tone: 'violet' },
      api: { label: '接口', icon: 'plug', tone: 'accent' },
      migration: { label: '迁移', icon: 'db', tone: 'accent' },
      page: { label: '页面', icon: 'layout', tone: 'accent' },
      component: { label: '组件', icon: 'box', tone: 'accent' },
      integration: { label: '联调', icon: 'link', tone: 'accent' },
      test: { label: '测试', icon: 'check', tone: 'green' },
      review: { label: '评审', icon: 'eye', tone: 'green' },
      gate: { label: '门禁', icon: 'shield', tone: 'amber' },
      bugfix: { label: '修复', icon: 'bug', tone: 'red' },
      refactor: { label: '重构', icon: 'box', tone: 'accent' },
      spike: { label: '探针', icon: 'spark', tone: 'violet' },
      experiment: { label: '实验', icon: 'spark', tone: 'violet' },
      data: { label: '数据', icon: 'db', tone: 'accent' },
      style: { label: '样式', icon: 'layout', tone: 'accent' },
      deploy: { label: '部署', icon: 'link', tone: 'accent' },
      doc: { label: '文档', icon: 'file', tone: 'violet' },
      human: { label: '人工', icon: 'eye', tone: 'slate' },
    })
    const DEFAULT_KIND_META = Object.freeze({ label: '节点', icon: 'file', tone: 'slate' })
    /** v0.5 task.cat 展示名（只影响文案/图标，不改变行为）。 */
    const CAT_LABELS = Object.freeze({
      spec: '规格', decision: '决策', contract: '契约', api: '接口', page: '页面',
      component: '组件', migration: '迁移', integration: '联调', test: '测试', doc: '文档', bugfix: '修复',
    })

    const STATUS_META = Object.freeze({
      draft: { label: '草稿', tone: 'slate' },
      ready: { label: '就绪', tone: 'accent' },
      queued: { label: '排队中', tone: 'accent' },
      running: { label: '运行中', tone: 'accent' },
      verifying: { label: '验收中', tone: 'accent' },
      'awaiting-human': { label: '待人工', tone: 'red' },
      blocked: { label: '受阻', tone: 'red' },
      done: { label: '完成', tone: 'green' },
      failed: { label: '失败', tone: 'red' },
      cancelled: { label: '已取消', tone: 'slate' },
      stale: { label: '过期', tone: 'amber' },
    })
    const DEFAULT_STATUS_META = Object.freeze({ label: '未知', tone: 'slate' })

    /** 原型 ICONS 的子集（每个图标 = 若干 SVG 子元素）。 */
    const ICONS = Object.freeze({
      folder: [['path', { d: 'M2 4.5h4l1.2 1.5H14v7H2z' }]],
      flag: [['path', { d: 'M4 14V2.5M4 3h7l-1.4 2.4L11 8H4' }]],
      layers: [['path', { d: 'M8 2.5 14 6l-6 3.5L2 6l6-3.5ZM2 9l6 3.5L14 9' }]],
      grid: [['rect', { x: 2.5, y: 2.5, width: 4.5, height: 4.5, rx: 1 }], ['rect', { x: 9, y: 2.5, width: 4.5, height: 4.5, rx: 1 }], ['rect', { x: 2.5, y: 9, width: 4.5, height: 4.5, rx: 1 }], ['rect', { x: 9, y: 9, width: 4.5, height: 4.5, rx: 1 }]],
      spark: [['path', { d: 'M8 2.5 9.4 6.6 13.5 8 9.4 9.4 8 13.5 6.6 9.4 2.5 8 6.6 6.6Z' }]],
      file: [['path', { d: 'M4 2.5h5l3 3V13.5H4z' }], ['path', { d: 'M9 2.5v3h3' }]],
      scale: [['path', { d: 'M8 2.5V13M3 6h10M3 6 1.8 9.2h2.4ZM13 6l-1.2 3.2h2.4Z' }]],
      lock: [['rect', { x: 3.5, y: 7, width: 9, height: 6.5, rx: 1.2 }], ['path', { d: 'M5.5 7V5a2.5 2.5 0 0 1 5 0v2' }]],
      plug: [['path', { d: 'M5.5 2.5v4M10.5 2.5v4M3.5 6.5h9v2a4.5 4.5 0 0 1-9 0ZM8 13v1' }]],
      db: [['ellipse', { cx: 8, cy: 4, rx: 5, ry: 2 }], ['path', { d: 'M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2' }]],
      layout: [['rect', { x: 2.5, y: 3, width: 11, height: 10, rx: 1.2 }], ['path', { d: 'M2.5 6h11M6 6v7' }]],
      box: [['path', { d: 'M8 2.5 13.5 5v6L8 13.5 2.5 11V5Z' }], ['path', { d: 'M2.5 5 8 7.5 13.5 5M8 7.5v6' }]],
      link: [['path', { d: 'M6.5 9.5 9.5 6.5M5 11.5l-1 1a2.4 2.4 0 0 1-3.4-3.4l2.2-2.2A2.4 2.4 0 0 1 6.2 7M11 4.5l1-1a2.4 2.4 0 0 1 3.4 3.4l-2.2 2.2a2.4 2.4 0 0 1-3.4 0' }]],
      check: [['circle', { cx: 8, cy: 8, r: 5.5 }], ['path', { d: 'M5.6 8.2 7.3 10l3.2-3.6' }]],
      eye: [['path', { d: 'M1.8 8S4 4 8 4s6.2 4 6.2 4S12 12 8 12 1.8 8 1.8 8Z' }], ['circle', { cx: 8, cy: 8, r: 1.8 }]],
      shield: [['path', { d: 'M8 2.2 13 4v4c0 3-2.2 5-5 5.8C5.2 13 3 11 3 8V4Z' }], ['path', { d: 'M6 8l1.4 1.4L10 6.8' }]],
      bug: [['rect', { x: 4, y: 5, width: 8, height: 8, rx: 4 }], ['path', { d: 'M8 5V2.5M3 7.5 1.5 7M13 7.5l1.5-.5M3 11l-1.5.6M13 11l1.5.6' }]],
      minus: [['path', { d: 'M3.5 8h9' }]],
      close: [['path', { d: 'M4 4l8 8M12 4l-8 8' }]],
      trash: [['path', { d: 'M3 4.5h10M6.2 4.5V3h3.6v1.5M4.6 4.5l.5 8.5h5.8l.5-8.5M6.5 7v3.5M9.5 7v3.5' }]],
      back: [['path', { d: 'M13 8H3M7 4 3 8l4 4' }]],
      chat: [['path', { d: 'M3 4.5h14v9.5H8.5L4.5 17v-3H3z' }], ['path', { d: 'M6.5 8.5h7M6.5 11h4.5' }]],
      refresh: [['path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5V5H11' }]],
      detail: [['circle', { cx: 8, cy: 8, r: 5.5 }], ['path', { d: 'M8 7.4V11M8 5.2v.2' }]],
      plus: [['path', { d: 'M8 3.5v9M3.5 8h9' }]],
      search: [['circle', { cx: 7, cy: 7, r: 4.2 }], ['path', { d: 'M10.2 10.2 13.5 13.5' }]],
      collapseAll: [['path', { d: 'M3 5h10M5 8h6M6.5 11h3' }]],
      expandAll: [['path', { d: 'M3 11h10M5 8h6M6.5 5h3' }]],
    })

    /** 渲染一个原型同款小图标（16×16 viewBox，currentColor 描边）。 */
    function svgIcon(name, size) {
      const parts = ICONS[name] ?? ICONS.file
      const dimension = typeof size === 'number' ? size : 13
      return h('svg', {
        viewBox: '0 0 16 16',
        width: dimension,
        height: dimension,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, parts.map((part, index) => h(part[0], { key: index, ...part[1] })))
    }

    function kindMeta(kind) {
      return (typeof kind === 'string' ? KIND_META[kind] : undefined) ?? DEFAULT_KIND_META
    }

    function statusMeta(status) {
      return (typeof status === 'string' ? STATUS_META[status] : undefined) ?? DEFAULT_STATUS_META
    }

    // ── BEGIN inlined src/shared/permission-ui.js (generated; edit the shared module) ──
/**
 * 节点面板「权限选择器」识别（P1 Task 5 修复轮）。
 *
 * 背景：原生 DSH Chat 的 composer 会渲染 `conversation.input.permission` 槽（宿主
 * `@deepseek-ai/dsh-client-ui-permission-presets` 的 `PermissionSelect`）。它对本插件
 * 创建的**子会话**无效——子会话的 `/permission` 不生效，权限在编排台创建会话时已 pin
 * 成 `workspace-write`（`src/host/sessions.js`）。所以面板必须把这个「看起来可点但
 * 没有效果」的按钮隐藏掉，而不是让用户误操作。
 *
 * 识别依据（rc.2 源码）：
 *   - `dsh-client-ui-permission-presets/src/client/PermissionSelect.tsx` 的触发器：
 *     `<button type="button" aria-label={t('mode', { name: currentLabel })} …>`
 *   - 同一包 `src/client/locales.ts` 的 8 个 `access*.mode` 文案：
 *     访问模式 / Access mode / アクセスモード / Modo de acceso / Mode d'accès /
 *     Zugriffsmodus / Режим доступа / Modo de acesso
 *   - 另有 `権限` / `权限` 作为兜底关键字（含权限字样的权限类按钮同样视为该触发器）。
 *
 * `client.js` 是构建产物：构建时本模块去掉 `export` 内联进产物
 * （manifest `{ "shared": "permission-ui" }`）；改关键字后跑 `npm run build:client`。
 */

/**
 * 触发器 aria-label 的关键字（小写比较；法语撇号会先归一化成 ASCII `'`）。
 * 命中任意一条即视为权限选择器；全部来自宿主 `permission.access` 的 `mode` 文案。
 */
const PERMISSION_TRIGGER_KEYWORDS = Object.freeze([
  '访问模式',
  'access mode',
  'アクセスモード',
  'modo de acceso',
  "mode d'accès",
  'zugriffsmodus',
  'режим доступа',
  // 兜底：权限字样（日文「権限」/ 中文「权限」）
  '権限',
  '权限',
])

/**
 * 判断一个按钮的 `aria-label` 是否属于原生 Chat 的权限选择器。
 *
 * @param {unknown} label 按钮 `aria-label`（可能是 undefined/null）
 * @returns {boolean} true = 应当在本插件的节点面板里隐藏
 */
function isPermissionTriggerLabel(label) {
  if (typeof label !== 'string') return false
  const normalized = label.trim().toLowerCase().replaceAll('\u2019', "'")
  if (normalized === '') return false
  return PERMISSION_TRIGGER_KEYWORDS.some(keyword => normalized.includes(keyword))
}
    // ── END inlined src/shared/permission-ui.js ──    // ── BEGIN inlined src/shared/i18n.js (generated; edit the shared module) ──
/**
 * 编排台 i18n 字典（P1 Task 7）。
 *
 * `ctx.locale.register('orchestrator', { zh, en })` 注册；新增的详情字段标题、
 * AX aria-label / 替代文本 / aria-live 播报文案必须走 `t()`。
 *
 * P1 已知限制（README/报告注明）：画布原型模板（`PROTOTYPE_CANVAS_STAGE`）里的
 * 中文标签、Task 5 面板既有的中文文案保留字面值，不进字典；`zh`/`en` key 集必须一致
 * （`test/ax-contract.test.js` 校验），缺 key 时 `t()` 回退到 key 本身。
 *
 * `client.js` 是构建产物：构建时本模块去掉 `export` 内联进产物
 * （manifest `{ "shared": "i18n" }`）；改文案后跑 `npm run build:client`。
 */

/** locale 命名空间（`ctx.locale.register` 的第一个参数）。 */
const ORCH_LOCALE_NS = 'orchestrator'

/** 中文（默认/fallback）字典。 */
const ORCH_DICT_ZH = Object.freeze({
  'ax.tree': '编排任务树',
  'ax.menu': '节点与画布操作',
  'ax.shortcuts': '画布快捷键与节点状态',
  'ax.annot.upstream': '有上游依赖',
  'ax.annot.downstream': '有下游依赖',
  'ax.annot.none': '无依赖',
  'ax.collapse': '折叠 {title} 子树（{count} 个节点）',
  'ax.expand': '展开 {title} 子树（{count} 个节点）',
  'ax.selected': '已选中 {title}（{status}）',
  'ax.cleared': '已取消选中',
  'ax.collapsed': '已折叠 {title} 子树',
  'ax.expanded': '已展开 {title} 子树',
  'ax.relSummary': '上游依赖 {up} · 下游依赖 {down}',

  'panel.region': '节点对话面板',
  'panel.tabList': '节点面板',
  'panel.tab.chat': '对话',
  'panel.tab.detail': '详情',
  'panel.noSelectionTitle': '未选择节点',
  'panel.noSelectionText': '点击画布上的节点卡片查看详情；点卡片上的「对话」在右侧打开该节点的原生 DSH 对话。',
  'panel.nativeOpenedTitle': '已在普通对话中打开',
  'panel.nativeOpenedText': '节点会话已在悬浮窗内打开。',
  'panel.reopenNative': '再次打开普通对话',

  // Task 7 修复轮：`?` 帮助浮层（含 O 行）全部走字典。
  'shortcuts.title': '画布快捷键与节点状态',
  'shortcuts.pan': '平移画布',
  'shortcuts.kbd.dragBlank': '拖动空白',
  'shortcuts.kbd.wheel': '滚轮',
  'shortcuts.zoom': '缩放',
  'shortcuts.fit': '适应画面',
  'shortcuts.focus': '居中选中节点',
  'shortcuts.expandCollapse': '展开 / 折叠',
  'shortcuts.search': '搜索',
  'shortcuts.panel': '打开 / 收起对话面板',
  'shortcuts.escape': '取消选中 → 收起面板',
  'shortcuts.closeOverlay': '关闭覆盖层（回原生会话）',
  'shortcuts.kbd.toolbarExit': '工具栏「返回对话」',
  'shortcuts.help': '显示本快捷键',
  'shortcuts.menu': '聚焦卡片上打开菜单',
  'shortcuts.dblclick': '双击节点',
  'shortcuts.dblclickAction': '直接打开对话',
  'shortcuts.contextmenu': '右键节点 / 空白',
  'shortcuts.contextmenuAction': '上下文菜单',
  'shortcuts.blankClick': '点击画布空白',
  'shortcuts.blankClickAction': '取消选中与关联高亮',
  'shortcuts.statesTitle': '节点六态',
  'shortcuts.state.default': '默认',
  'shortcuts.state.hover': '悬停',
  'shortcuts.state.active': '按下',
  'shortcuts.state.disabled': '禁用',
  'shortcuts.state.loading': '加载',
  'shortcuts.state.focused': '聚焦',
  'shortcuts.close': '知道了',

  'detail.overview': '概览',
  'detail.name': '名称',
  'detail.kind': '类型',
  'detail.status': '状态',
  'detail.executor': '执行者',
  'detail.level': '层级',
  'detail.system': '系统节点',
  'detail.createdAt': '创建时间',
  'detail.unknown': '未知',
  'detail.systemYes': '是',
  'detail.systemNo': '否',
  'detail.executorUnset': '未指定',
  'detail.intent': '意图',
  'detail.intentEmpty': '未填写意图。',
  'detail.acceptance': '验收标准',
  'detail.acceptanceEmpty': '未设置验收要点。',
  'detail.acceptanceDone': '已验收',
  'detail.acceptanceUnverified': '未验证',
  'detail.scope': '写范围',
  'detail.scopeEmpty': '未设置涉及文件/范围。',
  'detail.dependencies': '依赖',
  'detail.upstream': '上游依赖',
  'detail.downstream': '下游依赖',
  'detail.noUpstream': '无上游依赖',
  'detail.noDownstream': '无下游依赖',
  'detail.session': '会话信息',
  'detail.sessionNode': '节点会话',
  'detail.sessionParent': '父会话',
  'detail.sessionDriver': '驱动会话',
  'detail.sessionPinned': '沙箱固定',
  'detail.sessionPinnedYes': '已固定 workspace-write',
  'detail.sessionPinnedNo': '未固定',
  'detail.sessionNone': '该节点还没有打开过会话。',
  'detail.attempts': '最近执行',
  'detail.attemptsEmpty': '暂无执行记录（引擎尚未为该节点创建 attempt）。',
  'detail.evidence': '证据',
  'detail.evidenceEmpty': '暂无证据。',
  'detail.stale': '失效原因',
  'detail.pendingChangesets': '待审批变更集',
  'detail.approveApply': '批准并应用',
  'detail.reject': '驳回',
  'detail.evidenceChain': '证据链',
  'detail.merges': '合并记录',
  'detail.mergesEmpty': '暂无合并记录。',
  'detail.locks': '验收锁',
  'detail.quality': '质量门禁',
  'detail.qualityPass': '通过',
  'detail.qualityFail': '未通过',
  'detail.audit': '审计与复核',
  'detail.security': '安全策略',
  'detail.securityRisk': '风险等级',
  'detail.securityScope': 'scope 覆盖',
  'detail.securityUnsafe': '危险检查',
  'detail.securityUnscoped': '未配置 scope',
  'detail.securityAdvice': '建议',
  'detail.evidenceReplay': '重放',
  'detail.auditApprove': '复核通过',
  'detail.auditReject': '标记误放',
  'detail.qualityMissRate': '漏检率',
  'detail.qualityImpactRecall': '影响召回率',
  'detail.qualityConfidence': '自动验收置信度',
  'detail.versionSnapshot': '版本快照',
  'detail.changesetOps': '变更 ops',
  'detail.mergeQueue': '合并队列',
  'detail.auditPending': '抽样待复核',
  'detail.auditReviewed': '已复核',
  'detail.auditBlind': '盲评',
  'detail.acceptanceReview': '验收评审',
  'detail.acceptanceStatus': '验收状态',
  'detail.acceptancePending': '待验收',
  'detail.acceptancePassed': '已通过',
  'detail.acceptanceRejected': '未通过',
  'detail.acceptanceRound': '轮次',
  'detail.acceptanceDoc': '验收文档',
  'detail.acceptanceDocOpen': '查看验收文档',
  'detail.acceptanceDocLoading': '正在读取验收文档…',
  'detail.acceptanceDocFailed': '验收文档读取失败',
  'detail.acceptanceDocMissing': '验收文档尚未生成',
  'detail.acceptanceChecklist': '核对项',
  'detail.acceptanceCheckPass': '通过',
  'detail.acceptanceCheckFail': '不通过',
  'detail.acceptanceCheckPending': '未核对',
  'detail.acceptanceIssues': '不通过项',
  'detail.acceptanceScreenshots': '截图',
  'detail.acceptanceHistory': '历史验收',
  'detail.acceptanceTarget': '被验收任务',
  'detail.acceptanceFeedback': '打回反馈',
  'detail.acceptanceNoReviews': '暂无验收记录',
  'detail.acceptanceEmpty': '还没有进入第三层验收。',
  'hub.summary.running': '运行中',
  'hub.summary.done': '已完成',
  'hub.summary.paused': '已暂停',
  'hub.summary.qualityFailed': '质量未通过',
  'hub.summary.awaitingHuman': '待人工',
  'detail.locksEmpty': '暂无验收锁。',
  'detail.evidenceChainEmpty': '暂无内容寻址证据（S2 采集后出现）。',
  'detail.evidenceCount': '证据',
  'detail.evidenceValid': '有效',
  'detail.evidenceStale': '失效',
  'detail.specVersion': '规格版本',
  'detail.requirements': '关联需求',
  'detail.versions': '版本与变更',
  'detail.currentTree': '当前树',
  'detail.treeVersions': '树版本',
  'detail.changesets': '变更集',
  'detail.decisions': '审批决策',
  'detail.requirementsList': '需求',
  'detail.noVersions': '还没有树版本（提交计划或应用变更集后生成）。',
  'detail.approved': '已审批',
  'detail.unapproved': '未审批',
  'detail.decisionConsumed': '已执行',
  'hub.progress': '完成 {pct}%',
  'hub.stale': '失效',
  'detail.approval': '审批',
  'detail.approvePlan': '批准计划（占位）',
  'detail.approvePlanTitle': 'P1 占位：审批流未实现',
  'detail.approvalNote': '统一审批点（计划 / 门禁 / 影响审批）：待人工的计划门禁与影响门禁都在这里批准。',
  'detail.noNodeTitle': '未选择节点',
  'detail.noNodeText': '点击画布上的节点卡片。',
  'hub.title': 'Lattice',
  'hub.subtitle': '非常规工作区的自动化交付层',
  'hub.newProject': '新建项目',
  'hub.refresh': '刷新',
  'hub.back': '全部项目',
  'hub.loading': '正在读取编排项目…',
  'hub.loadingHint': '项目列表来自 host 的全局存储，不依赖当前打开的会话。',
  'hub.errorTitle': '读取项目失败',
  'hub.emptyTitle': '还没有编排项目',
  'hub.emptyText': '选择一个工作区新建项目。',
  'hub.workspace': '工作区',
  'hub.noWorkspace': '没有可用工作区',
  'hub.name': '项目名称',
  'hub.namePlaceholder': '例如：会员中心重构',
  'hub.untitled': '未命名项目',
  'hub.createTitle': '新建',
  'hub.createHint': '项目绑定到所选工作区目录；节点会话在该目录执行。',
  'hub.creating': '创建中…',
  'hub.create': '创建',
  'hub.cancel': '取消',
  'hub.settingsAct': '执行配置',
  'hub.settingsTitle': '项目执行配置',
  'hub.settingsHint': '只影响之后派发的节点；正在运行的 attempt 不会被打断。',
  'hub.execSettings': '执行配置',
  'hub.execHint': '推荐保持「隔离 + 合并队列 + 质量门禁」开启；关闭质量门禁后项目不会自动完成。',
  'hub.isolate': '隔离工作区',
  'hub.isolateHint': '每个节点在 .orchestrator/iso 副本里写盘，验收通过后按 scope 回写。',
  'hub.mergeQueue': '合并队列',
  'hub.mergeQueueHint': '验收通过先入队，引擎合并并重跑集成检查后才算完成。',
  'hub.qualityGate': '质量门禁',
  'hub.qualityGateHint': '所有任务完成后评估证据覆盖率、失效证据、误放与集成失败率。',
  'hub.workers': '并发 worker（5–100）',
  'hub.workersHint': '实际并发还受宿主 maxActiveSubagents 限制（默认 8，预留 2 个名额）。',
  'hub.advanced': '高级：集成检查与质量阈值',
  'hub.integrationChecks': '项目集成检查（每行一条命令，最多 10 条）',
  'hub.thresholds': '质量阈值（留空用默认值）',
  'hub.thresholdEvidence': '证据覆盖率 ≥',
  'hub.thresholdStale': '失效证据率 ≤',
  'hub.thresholdAudit': '抽样误放率 ≤',
  'hub.thresholdIntegration': '合并集成失败率 ≤',
  'hub.thresholdConfidence': '自动验收置信度 ≥',
  'hub.save': '保存',
  'hub.saving': '保存中…',
  'hub.otherDirectory': '其他目录',
  'hub.nodes': '节点',
  'hub.done': '完成',
  'hub.awaiting': '待人工',
  'hub.planVersion': '计划 v{version}',
  'hub.noPlan': '尚无计划',
  'hub.chatOpened': '已在对话中打开节点会话',
  'hub.status.planning': '规划中',
  'hub.status.awaitingApproval': '待审批',
  'hub.status.awaitingFinalReview': '终审中',
  'hub.status.running': '运行中',
  'hub.status.idle': '待启动',
  'hub.status.paused': '已暂停',
  'hub.status.stopped': '已停止',
  'hub.status.done': '已完成',
  'hub.status.blocked': '受阻',
  'plan.title': '生成编排计划',
  'plan.intro': '会在项目自己的 workspace 里打开一个规划会话；agent 只拆解计划，不改代码，提交后仍需你审批。',
  'plan.requirement': '需求',
  'plan.placeholder': '例如：为会员中心新增资料接口，包含契约、实现与测试',
  'plan.submit': '开始规划',
  'plan.cancel': '取消',
  'plan.starting': '正在发起…',
  'plan.started': '已打开规划会话；生成后回 Lattice 刷新',
  'plan.openFailed': '规划已发起，但会话导航不可用，请到项目工作区会话查看',
  'plan.emptyAction': '生成计划',
  // 新项目落地页（DSH 新会话构图）：品牌 + 版本 + 一句话 composer。
  'landing.placeholder': '描述你想要构建的内容，可直接粘贴图片或文件；Lattice 会拆解成任务树',
  'landing.hint': '在「{project}」工作区规划 · 拆解后需审批',
  'landing.send': '生成计划',
  'landing.loading': '正在读取项目…',
  'landing.preparing': '正在准备…',
  'landing.error': '读取项目失败',
  'landing.retry': '重试',
  'landing.attach': '添加图片或文件',
  'landing.attachReading': '正在读取附件…',
  'landing.attachTooMany': '最多附加 {max} 个附件',
  'landing.attachTooLarge': '「{name}」超过 {max} MB',
  'landing.attachTotalTooLarge': '附件总大小超过 {max} MB',
  'landing.attachReadFailed': '读取附件失败，请重试',
  'landing.attachRemove': '移除「{name}」',
  'landing.attachFallbackName': '附件',
  'landing.attachHostStale': '宿主附件通道未就绪，请重启 DSH 后重试',
  'hub.planner': '主控会话',
  'hub.plannerOpened': '已打开项目主控会话',
  'hub.plannerUnavailable': '项目主控会话暂不可用',
})

/** English dictionary（key 集与中文完全一致）。 */
const ORCH_DICT_EN = Object.freeze({
  'ax.tree': 'Lattice task tree',
  'ax.menu': 'Node and canvas actions',
  'ax.shortcuts': 'Canvas shortcuts and node states',
  'ax.annot.upstream': 'Has upstream dependencies',
  'ax.annot.downstream': 'Has downstream dependencies',
  'ax.annot.none': 'No dependencies',
  'ax.collapse': 'Collapse {title} subtree ({count} nodes)',
  'ax.expand': 'Expand {title} subtree ({count} nodes)',
  'ax.selected': 'Selected {title} ({status})',
  'ax.cleared': 'Selection cleared',
  'ax.collapsed': 'Collapsed {title} subtree',
  'ax.expanded': 'Expanded {title} subtree',
  'ax.relSummary': 'Upstream {up} · downstream {down}',

  'panel.region': 'Node conversation panel',
  'panel.tabList': 'Node panel',
  'panel.tab.chat': 'Chat',
  'panel.tab.detail': 'Details',
  'panel.noSelectionTitle': 'No node selected',
  'panel.noSelectionText': 'Click a node card to view details; click "Chat" on a card to open that node\'s native DSH conversation.',
  'panel.nativeOpenedTitle': 'Opened in a regular conversation',
  'panel.nativeOpenedText': 'The node session is open inside this panel.',
  'panel.reopenNative': 'Reopen regular conversation',

  // Task 7 fix round: the `?` help overlay (including the O row) is dictionary-backed.
  'shortcuts.title': 'Canvas shortcuts and node states',
  'shortcuts.pan': 'Pan canvas',
  'shortcuts.kbd.dragBlank': 'Drag blank',
  'shortcuts.kbd.wheel': 'Wheel',
  'shortcuts.zoom': 'Zoom',
  'shortcuts.fit': 'Fit view',
  'shortcuts.focus': 'Center selected node',
  'shortcuts.expandCollapse': 'Expand / collapse',
  'shortcuts.search': 'Search',
  'shortcuts.panel': 'Open / minimize chat panel',
  'shortcuts.escape': 'Clear selection → minimize panel',
  'shortcuts.closeOverlay': 'Close overlay (back to conversation)',
  'shortcuts.kbd.toolbarExit': 'toolbar "Back to conversation"',
  'shortcuts.help': 'Show this help',
  'shortcuts.menu': 'Open menu on focused card',
  'shortcuts.dblclick': 'Double-click a node',
  'shortcuts.dblclickAction': 'Open chat directly',
  'shortcuts.contextmenu': 'Right-click node / blank',
  'shortcuts.contextmenuAction': 'Context menu',
  'shortcuts.blankClick': 'Click blank canvas',
  'shortcuts.blankClickAction': 'Clear selection and relation highlight',
  'shortcuts.statesTitle': 'Node states',
  'shortcuts.state.default': 'Default',
  'shortcuts.state.hover': 'Hover',
  'shortcuts.state.active': 'Active',
  'shortcuts.state.disabled': 'Disabled',
  'shortcuts.state.loading': 'Loading',
  'shortcuts.state.focused': 'Focused',
  'shortcuts.close': 'Got it',

  'detail.overview': 'Overview',
  'detail.name': 'Name',
  'detail.kind': 'Type',
  'detail.status': 'Status',
  'detail.executor': 'Executor',
  'detail.level': 'Level',
  'detail.system': 'System node',
  'detail.createdAt': 'Created at',
  'detail.unknown': 'Unknown',
  'detail.systemYes': 'Yes',
  'detail.systemNo': 'No',
  'detail.executorUnset': 'Unspecified',
  'detail.intent': 'Intent',
  'detail.intentEmpty': 'No intent recorded.',
  'detail.acceptance': 'Acceptance criteria',
  'detail.acceptanceEmpty': 'No acceptance criteria.',
  'detail.acceptanceDone': 'Verified',
  'detail.acceptanceUnverified': 'Not verified',
  'detail.scope': 'Write scope',
  'detail.scopeEmpty': 'No files/scope recorded.',
  'detail.dependencies': 'Dependencies',
  'detail.upstream': 'Upstream',
  'detail.downstream': 'Downstream',
  'detail.noUpstream': 'No upstream dependencies',
  'detail.noDownstream': 'No downstream dependencies',
  'detail.session': 'Session',
  'detail.sessionNode': 'Node session',
  'detail.sessionParent': 'Parent session',
  'detail.sessionDriver': 'Driver session',
  'detail.sessionPinned': 'Sandbox pinned',
  'detail.sessionPinnedYes': 'Pinned to workspace-write',
  'detail.sessionPinnedNo': 'Not pinned',
  'detail.sessionNone': 'This node has no session yet.',
  'detail.attempts': 'Latest run',
  'detail.attemptsEmpty': 'No execution records yet (the engine has not created an attempt for this node).',
  'detail.evidence': 'Evidence',
  'detail.evidenceEmpty': 'No evidence yet.',
  'detail.stale': 'Invalidation',
  'detail.pendingChangesets': 'Pending change sets',
  'detail.approveApply': 'Approve & apply',
  'detail.reject': 'Reject',
  'detail.evidenceChain': 'Evidence chain',
  'detail.merges': 'Merge records',
  'detail.mergesEmpty': 'No merge records yet.',
  'detail.locks': 'Acceptance locks',
  'detail.quality': 'Quality gate',
  'detail.qualityPass': 'passed',
  'detail.qualityFail': 'failed',
  'detail.audit': 'Audit & reviews',
  'detail.security': 'Security',
  'detail.securityRisk': 'Risk level',
  'detail.securityScope': 'Scope coverage',
  'detail.securityUnsafe': 'Unsafe checks',
  'detail.securityUnscoped': 'Unscoped',
  'detail.securityAdvice': 'Recommendations',
  'detail.evidenceReplay': 'Replay',
  'detail.auditApprove': 'Review pass',
  'detail.auditReject': 'Mark misrelease',
  'detail.qualityMissRate': 'Miss rate',
  'detail.qualityImpactRecall': 'Impact recall',
  'detail.qualityConfidence': 'Auto-accept confidence',
  'detail.versionSnapshot': 'Version snapshot',
  'detail.changesetOps': 'Changeset ops',
  'detail.mergeQueue': 'Merge queue',
  'detail.auditPending': 'Sampled pending',
  'detail.auditReviewed': 'Reviewed',
  'detail.auditBlind': 'Blind review',
  'detail.acceptanceReview': 'Acceptance review',
  'detail.acceptanceStatus': 'Acceptance',
  'detail.acceptancePending': 'Pending',
  'detail.acceptancePassed': 'Passed',
  'detail.acceptanceRejected': 'Rejected',
  'detail.acceptanceRound': 'Round',
  'detail.acceptanceDoc': 'Acceptance document',
  'detail.acceptanceDocOpen': 'Open acceptance document',
  'detail.acceptanceDocLoading': 'Loading acceptance document…',
  'detail.acceptanceDocFailed': 'Failed to load acceptance document',
  'detail.acceptanceDocMissing': 'Acceptance document not generated yet',
  'detail.acceptanceChecklist': 'Checklist',
  'detail.acceptanceCheckPass': 'Pass',
  'detail.acceptanceCheckFail': 'Fail',
  'detail.acceptanceCheckPending': 'Not checked',
  'detail.acceptanceIssues': 'Issues',
  'detail.acceptanceScreenshots': 'Screenshots',
  'detail.acceptanceHistory': 'Acceptance history',
  'detail.acceptanceTarget': 'Target task',
  'detail.acceptanceFeedback': 'Rework feedback',
  'detail.acceptanceNoReviews': 'No acceptance reviews yet',
  'detail.acceptanceEmpty': 'Not in the third acceptance layer yet.',
  'hub.summary.running': 'Running',
  'hub.summary.done': 'Done',
  'hub.summary.paused': 'Paused',
  'hub.summary.qualityFailed': 'Quality failed',
  'hub.summary.awaitingHuman': 'Awaiting human',
  'detail.locksEmpty': 'No acceptance locks yet.',
  'detail.evidenceChainEmpty': 'No content-addressed evidence yet (appears after S2 collection).',
  'detail.evidenceCount': 'Evidence',
  'detail.evidenceValid': 'valid',
  'detail.evidenceStale': 'stale',
  'detail.specVersion': 'Spec version',
  'detail.requirements': 'Requirements',
  'detail.versions': 'Versions & changes',
  'detail.currentTree': 'Current tree',
  'detail.treeVersions': 'Tree versions',
  'detail.changesets': 'Change sets',
  'detail.decisions': 'Approval decisions',
  'detail.requirementsList': 'Requirements',
  'detail.noVersions': 'No tree version yet (created on plan submit or change-set apply).',
  'detail.approved': 'approved',
  'detail.unapproved': 'not approved',
  'detail.decisionConsumed': 'applied',
  'hub.progress': '{pct}% done',
  'hub.stale': 'stale',
  'detail.approval': 'Approval',
  'detail.approvePlan': 'Approve plan (placeholder)',
  'detail.approvePlanTitle': 'P1 placeholder: approval flow not implemented',
  'detail.approvalNote': 'Single approval point: plan gates and impact gates waiting for a human are approved here.',
  'detail.noNodeTitle': 'No node selected',
  'detail.noNodeText': 'Click a node card on the canvas.',
  'hub.title': 'Lattice',
  'hub.subtitle': 'Automated delivery layer for unconventional workspaces',
  'hub.newProject': 'New project',
  'hub.refresh': 'Refresh',
  'hub.back': 'All projects',
  'hub.loading': 'Loading projects…',
  'hub.loadingHint': 'The project list comes from global host storage, not the open conversation.',
  'hub.errorTitle': 'Failed to load projects',
  'hub.emptyTitle': 'No orchestration projects yet',
  'hub.emptyText': 'Create one in a workspace.',
  'hub.workspace': 'Workspace',
  'hub.noWorkspace': 'No workspace available',
  'hub.name': 'Project name',
  'hub.namePlaceholder': 'e.g. Membership revamp',
  'hub.untitled': 'Untitled project',
  'hub.createTitle': 'New project',
  'hub.createHint': 'The project is bound to the selected workspace; node sessions run in that directory.',
  'hub.creating': 'Creating…',
  'hub.create': 'Create',
  'hub.cancel': 'Cancel',
  'hub.settingsAct': 'Execution settings',
  'hub.settingsTitle': 'Project execution settings',
  'hub.settingsHint': 'Applies to nodes dispatched after saving; running attempts are not interrupted.',
  'hub.execSettings': 'Execution settings',
  'hub.execHint': 'Recommended: keep isolation, merge queue and quality gate on. With the quality gate off the project never completes automatically.',
  'hub.isolate': 'Isolated workspace',
  'hub.isolateHint': 'Each node writes in a .orchestrator/iso copy; accepted files are written back by scope.',
  'hub.mergeQueue': 'Merge queue',
  'hub.mergeQueueHint': 'Accepted work is queued; the engine merges and re-runs integration checks before done.',
  'hub.qualityGate': 'Quality gate',
  'hub.qualityGateHint': 'After all tasks finish, check evidence coverage, stale evidence, audit rejects and merge failures.',
  'hub.workers': 'Worker concurrency (5–100)',
  'hub.workersHint': 'Effective concurrency is capped by host maxActiveSubagents (default 8, 2 slots reserved).',
  'hub.advanced': 'Advanced: integration checks and thresholds',
  'hub.integrationChecks': 'Project integration checks (one command per line, max 10)',
  'hub.thresholds': 'Quality thresholds (blank = defaults)',
  'hub.thresholdEvidence': 'Evidence coverage >=',
  'hub.thresholdStale': 'Stale evidence <=',
  'hub.thresholdAudit': 'Audit reject rate <=',
  'hub.thresholdIntegration': 'Integration failure rate <=',
  'hub.thresholdConfidence': 'Auto-acceptance confidence >=',
  'hub.save': 'Save',
  'hub.saving': 'Saving…',
  'hub.otherDirectory': 'Other directory',
  'hub.nodes': 'nodes',
  'hub.done': 'done',
  'hub.awaiting': 'need you',
  'hub.planVersion': 'plan v{version}',
  'hub.noPlan': 'No plan yet',
  'hub.chatOpened': 'Opened the node conversation',
  'hub.status.planning': 'Planning',
  'hub.status.awaitingApproval': 'Awaiting approval',
  'hub.status.awaitingFinalReview': 'Awaiting final review',
  'hub.status.running': 'Running',
  'hub.status.idle': 'Idle',
  'hub.status.paused': 'Paused',
  'hub.status.stopped': 'Stopped',
  'hub.status.done': 'Done',
  'hub.status.blocked': 'Blocked',
  'plan.title': 'Generate orchestration plan',
  'plan.intro': 'Opens a planning conversation in the project workspace; the agent only drafts the plan and does not change code. You still approve it.',
  'plan.requirement': 'Requirement',
  'plan.placeholder': 'e.g. Add a member profile API with contract, implementation, and tests',
  'plan.submit': 'Start planning',
  'plan.cancel': 'Cancel',
  'plan.starting': 'Starting…',
  'plan.started': 'Planning conversation opened; return and refresh after it finishes',
  'plan.openFailed': 'Planning started, but session navigation is unavailable; check the project workspace conversation',
  'plan.emptyAction': 'Generate plan',
  'landing.placeholder': 'Describe what you want to build; paste images or files directly. Lattice will break it into a task tree',
  'landing.hint': 'Plan in "{project}" · you approve before execution',
  'landing.send': 'Generate plan',
  'landing.loading': 'Loading project…',
  'landing.preparing': 'Preparing…',
  'landing.error': 'Failed to load project',
  'landing.retry': 'Retry',
  'landing.attach': 'Add images or files',
  'landing.attachReading': 'Reading attachments…',
  'landing.attachTooMany': 'You can attach at most {max} files',
  'landing.attachTooLarge': '"{name}" is larger than {max} MB',
  'landing.attachTotalTooLarge': 'Attachments exceed {max} MB in total',
  'landing.attachReadFailed': 'Could not read the attachment. Try again',
  'landing.attachRemove': 'Remove "{name}"',
  'landing.attachFallbackName': 'Attachment',
  'landing.attachHostStale': 'Attachment upload is unavailable until DSH restarts',
  'hub.planner': 'Project agent',
  'hub.plannerOpened': 'Opened the project agent session',
  'hub.plannerUnavailable': 'The project agent session is unavailable',
})
    // ── END inlined src/shared/i18n.js ──    /** 宿主 `locale` 服务（`ctx.inject(['locale'])` 就绪后可用；HMR/缺席时为 null）。 */
    let localeService = null
    /** 宿主 bind 出来的翻译函数（字典已注册；调用时读当前 locale）。 */
    let localeTranslate = null

    /** 当前宿主语言：非 zh 一律用英文（只有 zh/en 两套字典；宿主对其它语言也会 fallback 到 en）。 */
    function activeLocaleIsZh() {
      try {
        const snapshot = localeService === null || typeof localeService.getSnapshot !== 'function'
          ? null
          : localeService.getSnapshot()
        const active = snapshot === null || snapshot === undefined ? '' : snapshot.active
        return typeof active !== 'string' || active === '' ? true : active.toLowerCase().startsWith('zh')
      } catch {
        return true
      }
    }

    /** 内联字典翻译（locale 服务未就绪时的兜底；缺 key 回退另一语言，再回退 key 本身）。 */
    function translateFromDictionary(key, params) {
      const zh = activeLocaleIsZh()
      const primary = zh ? ORCH_DICT_ZH : ORCH_DICT_EN
      const secondary = zh ? ORCH_DICT_EN : ORCH_DICT_ZH
      const template = primary[key] !== undefined ? primary[key] : (secondary[key] !== undefined ? secondary[key] : key)
      if (params === null || typeof params !== 'object') return template
      return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
    }

    /**
     * 全局翻译入口：新增文案一律走这里（详情字段标题 / AX aria-label / aria-live 播报）。
     *
     * @param {string} key 字典 key
     * @param {Record<string, unknown>} [params] 占位符参数
     * @returns {string}
     */
    function t(key, params) {
      if (typeof localeTranslate === 'function') {
        try {
          return localeTranslate(key, params)
        } catch {
          /* 宿主 locale 异常时退回内联字典 */
        }
      }
      return translateFromDictionary(key, params)
    }

    /** locale 版本号（`useSyncExternalStore` 快照；语言/字典变化触发 React 重渲染）。 */
    let localeRevision = 0
    const localeListeners = new Set()

    function notifyLocaleChanged() {
      localeRevision += 1
      for (const listener of [...localeListeners]) {
        try {
          listener()
        } catch (error) {
          pushDiagError('locale-listener', error)
        }
      }
    }

    function subscribeLocale(listener) {
      localeListeners.add(listener)
      return () => {
        localeListeners.delete(listener)
      }
    }

    function getLocaleRevision() {
      return localeRevision
    }

    /** React hook：语言变化时重渲染（`t()` 在渲染期读取当前语言）。 */
    function useLocaleRevision() {
      return React.useSyncExternalStore(subscribeLocale, getLocaleRevision, getLocaleRevision)
    }

    // ── BEGIN inlined src/shared/ax.js (generated; edit the shared module) ──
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
function nextFocusId(currentId, key, order) {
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
function ariaForNode(node, selected, level = 2) {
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
function annotationFor(node, edges, translate) {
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
function isInteractiveKeyTarget(info) {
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
function treeKeyIntent(key, interactive) {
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
function nextMenuIndex(currentIndex, key, length) {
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
function focusRestorePlan(snapshot, visibleIds) {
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
    // ── END inlined src/shared/ax.js ──    // ── BEGIN inlined src/shared/panel-state.js (generated; edit the shared module) ──
/**
 * 悬浮对话面板的纯状态机（P1 Task 5）。
 *
 * `client.js` 是构建产物：构建时本模块去掉 `export` 内联进产物
 * （manifest `{ "shared": "panel-state" }`）。`orchestrator/test/panel-state.test.js`
 * 直接跑这里；改规则后跑 `npm run build:client`。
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
 *   - `select` 选中即打开面板：重置 `collapsed` / `emptyHidden`；**面板此前没在显示节点**
 *     （空态 / FAB / 覆盖层关闭）时默认 `tab:'detail'`，面板正开着且有选中节点时保持当前 tab
 *     （切换节点不切 tab）；action 显式带 `tab` 时以显式值为准；
 *   - `deselect` 画布点空白：有选中 → 清空选中并把面板收起到 FAB（`emptyHidden:true`）；
 *     无选中 → no-op（不清空空态面板的展开/收起状态）；
 *   - `clear-selection` 程序化重置（换项目 / driver 变更）：清空选中并恢复空态面板可见；
 *   - `close-overlay` 同时隐藏面板，但保留 selected（重进主面板时恢复上次节点面板）。
 */

/** 覆盖层的初始面板状态（overlay 关闭、无选中）。 */
const PANEL_INITIAL_STATE = Object.freeze({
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
function reducePanel(state, action) {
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
    case 'select': {
      // 面板「开着且正在显示某个节点」= 用户正在看它的对话/详情：切换节点保留当前 tab。
      // 其余情况（空态面板 / 收起成 FAB / 覆盖层关闭）都算「对话栏没打开」：默认详情。
      const showingNode = state.overlayOpen === true
        && state.selectedNodeId !== null
        && state.open === true
        && state.collapsed === false
      const tab = action.tab === 'chat' || action.tab === 'detail'
        ? action.tab
        : showingNode ? state.tab : 'detail'
      return {
        ...state,
        selectedNodeId: action.nodeId,
        open: true,
        collapsed: false,
        emptyHidden: false,
        tab,
      }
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
      // 画布点空白：没有选中时是无操作（别把用户展开的空态面板也收掉）。
      // 有选中：清空选中并把面板收起到 FAB（emptyHidden 让空态面板也隐藏，露出 FAB）。
      return state.selectedNodeId === null
        ? state
        : { ...state, selectedNodeId: null, open: false, collapsed: false, emptyHidden: true }
    case 'clear-selection':
      // 程序化重置（换项目 / driver 变更）：只清选中，空态面板恢复可见（保留重进后的工作区观感）。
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
 * 面板可见性派生（reducer 之外的纯派生；client 产物内联同一份，测试与 DX 诊断共用一套规则）：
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
function derivePanelVisibility(state) {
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
 * 极简可订阅 store（client 产物里也内联了本模块；`createPanelState` 客户端未使用，这里供测试/其它调用方使用）。
 *
 * @param {object} [initial] 覆盖 `PANEL_INITIAL_STATE` 的初始字段
 * @returns {{get: () => object, set: (patch: object) => object, dispatch: (action: object) => object, subscribe: (listener: () => void) => () => void}}
 */
function createPanelState(initial) {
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
    // ── END inlined src/shared/panel-state.js ──
    const panelStore = {
      state: PANEL_INITIAL_STATE,
      listeners: new Set(),
    }

    function getPanelSnapshot() {
      return panelStore.state
    }

    function subscribePanel(listener) {
      panelStore.listeners.add(listener)
      return () => {
        panelStore.listeners.delete(listener)
      }
    }

    /** 派发一个面板 action；state 未变化时不通知订阅者（useSyncExternalStore 要求快照稳定）。 */
    function dispatchPanel(action) {
      const next = reducePanel(panelStore.state, action)
      if (next === panelStore.state) return panelStore.state
      panelStore.state = next
      for (const listener of [...panelStore.listeners]) listener()
      return next
    }

    function usePanelState() {
      return React.useSyncExternalStore(subscribePanel, getPanelSnapshot, getPanelSnapshot)
    }

    // ───────────────────────── 内部诊断（不挂 window）─────────────────────────
    // 只放调试用的静态状态：不含会话 id、不写 console、不落盘；DX 读它，
    // 显式调试开关下的 perf 采样也读它。
    const diag = {
      errors: [],
      dataPhase: 'idle',
      nodeCount: 0,
      projectName: null,
      driverKnown: false,
      chatPhase: 'idle',
      hasReference: false,
      permissionTriggersHidden: 0,
      /** 画布静态快照（卡数/依赖边数/tier/测量轮次/运行态/最近提示），只给内部诊断。 */
      canvas: { nodes: 0, dependsEdges: 0, tier: 'normal', cards: 0, runState: 'live', lastNotice: '' },
      /** 最近一次 React toast 文案（验证「点击有可见反馈」用）。 */
      lastNotice: '',
      /** 最近一次「实测高收敛」的快照（tier + nodeId→卡片高），只给显式调试开关下的 perf 采样用。 */
      measuredCards: null,
    }

    /** `window.orchestratorDebug.perf(count)` 的实现（由 MainPanelRoot 挂载；仅显式调试开关下启用）。 */
    let perfRunner = null
    /** 当前挂载的画布引擎（DX 的 select/measure/getNodes 与内部诊断读实时运行态；空态时为 null）。 */
    let canvasEngine = null
    /**
     * 本次应用运行内最近进入的项目：从编排台跳到节点原生对话再回来时恢复项目视图；
     * 应用重启 / 从「全部项目」退出后为 null，保证侧栏入口默认是全局总览。
     */
    let resumeProjectId = null
    /**
     * 跨工作区 fallback 打开的节点会话（普通对话）：`projectId/nodeId` →
     * `{ parentSessionId, childSessionId }`。module 级，主面板 unmount 后返回仍可显示。
     */
    const nativeChatTargets = new Map()

    /** 记录一条静态化错误（最多 20 条；`error.message` 可能含宿主动态文本，但宿主错误都是静态短句）。 */
    function pushDiagError(scope, error) {
      const raw = error instanceof Error ? error.message : String(error)
      const message = raw.length > 300 ? `${raw.slice(0, 300)}…` : raw
      diag.errors.push({ scope, message })
      if (diag.errors.length > 20) diag.errors.splice(0, diag.errors.length - 20)
    }

    function describeChatPhase() {
      const state = panelStore.state
      if (state.selectedNodeId === null) return 'idle'
      return diag.chatPhase
    }

    /**
     * 面板 + 诊断状态快照（`window.orchestratorUI.state()` 的运行时形状）。
     * 只含布尔/名称/节点 id 前缀级信息，不含会话 id。
     *
     * @returns {object}
     */
    function panelDiagnosticState() {
      const state = panelStore.state
      const visibility = derivePanelVisibility(state)
      return {
        surface: PANEL_SURFACE,
        overlayOpen: state.overlayOpen,
        selectedNodeId: state.selectedNodeId,
        open: state.open,
        collapsed: state.collapsed,
        emptyHidden: state.emptyHidden,
        tab: state.tab,
        panelVisible: visibility.panelVisible,
        fabVisible: visibility.fabVisible,
        dataPhase: diag.dataPhase,
        projectName: diag.projectName,
        nodeCount: diag.nodeCount,
        driverKnown: diag.driverKnown,
        chatPhase: describeChatPhase(),
        hasReference: diag.hasReference,
        permissionTriggersHidden: diag.permissionTriggersHidden,
        errorCount: diag.errors.length,
        lastNotice: diag.lastNotice,
        canvas: diag.canvas,
      }
    }

    /**
     * 面板快照（`orchestratorUI.getPanel()` 的运行时形状）。
     *
     * @returns {object}
     */
    function panelDiagnosticSnapshot() {
      const state = panelStore.state
      const visibility = derivePanelVisibility(state)
      return {
        open: state.open,
        collapsed: state.collapsed,
        emptyHidden: state.emptyHidden === true,
        fabVisible: visibility.fabVisible,
        tab: state.tab,
        node: state.selectedNodeId,
        surface: PANEL_SURFACE,
        nativeChat: true,
        approval: 'placeholder',
        permission: 'pinned',
      }
    }

    /** `window.orchestratorUI.measure()` 的数据源：画布未挂载时返回稳定空形状。 */
    function measureCanvasCards() {
      const engine = canvasEngine
      if (engine === null || engine === undefined || typeof engine.getCardGeometry !== 'function') {
        return { counted: 0, zoom: null, cards: [], bounds: null }
      }
      try {
        return engine.getCardGeometry()
      } catch (error) {
        pushDiagError('measure', error)
        return { counted: 0, zoom: null, cards: [], bounds: null }
      }
    }

    /**
     * 「返回对话」/ Esc 顶层：先按状态机收起面板（`close-overlay`），再让 shell 把 main 槽
     * 换回 conversation（`layout.selectPanel(null)`）。shell 换槽会 unmount 编排台主面板，
     * 对话体 cleanup 里 release 会话（本次选中保留，重进编排台恢复面板）。
     *
     * @returns {boolean} layout 是否可用（false = 状态机已关闭但没能切回 conversation）
     */
    function exitToConversation() {
      dispatchPanel({ type: 'close-overlay' })
      const returned = returnToConversation(layoutService)
      if (!returned) {
        pushDiagError('layout', 'layout.selectPanel 不可用：Lattice 主面板已关闭，但没能切回 conversation')
      }
      return returned
    }

    // ───────────────────────── 通用请求 ─────────────────────────

    const errorText = (body) => {
      const code = typeof body?.code === 'string' && body.code !== '' ? body.code : 'error'
      const message = typeof body?.message === 'string' && body.message !== '' ? body.message : '未知错误'
      return `${code}: ${message}`
    }

    /**
     * 打一条 host `connection.fetch` 路由并返回解析后的 JSON body（形状 `{ok, code?, message?, data?}`）。
     * 网络失败 / 超时 / 非 JSON / 非对象一律转成同形静态失败对象，调用方只判断 `ok`。
     */
    async function requestJson(url, init, timeoutMs = REQUEST_TIMEOUT_MS) {
      const controller = typeof AbortController === 'function' ? new AbortController() : undefined
      const timer = controller === undefined ? undefined : setTimeout(() => controller.abort(), timeoutMs)
      let response
      try {
        response = await fetch(url, { ...init, ...(controller === undefined ? {} : { signal: controller.signal }) })
      } catch {
        return controller !== undefined && controller.signal.aborted
          ? { ok: false, code: 'timeout', message: `Lattice 请求超时（${Math.round(timeoutMs / 1000)}s）` }
          : { ok: false, code: 'network', message: '无法连接宿主路由' }
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
      const type = typeof response.headers?.get === 'function' ? response.headers.get('content-type') ?? '' : ''
      if (!type.includes('application/json')) {
        return { ok: false, code: `http-${response.status}`, message: `路由返回 HTTP ${response.status}` }
      }
      let body
      try {
        body = await response.json()
      } catch {
        return { ok: false, code: 'invalid-response', message: '路由响应不是合法 JSON' }
      }
      if (body === null || typeof body !== 'object') {
        return { ok: false, code: 'invalid-response', message: '路由响应格式不合法' }
      }
      return body
    }

    /** POST 一个 JSON body（content-type 必须显式给：carrier 只按 JSON 解析 buffered body）。 */
    function postJson(url, payload, timeoutMs = REQUEST_TIMEOUT_MS) {
      // P6-01：写操作统一走命令通道（结果由订阅连接的 command-result 回传）。
      const commandType = COMMAND_TYPES.get(url)
      if (commandType !== undefined) return psSendCommand(commandType, payload, timeoutMs)
      return requestJson(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload ?? {}),
      }, timeoutMs)
    }

    /**
     * 绕过命令通道，直接 POST 到 route（用于带图片/文件的 plan/draft：命令通道的
     * JSON body 上限仍是 64 KiB，附件 base64 会超限；该路由单独放宽到 24 MiB）。
     * 默认给更长的超时：图片要在宿主侧解码/规范化。
     */
    function postJsonDirect(url, payload, timeoutMs = 60_000) {
      return requestJson(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload ?? {}),
      }, timeoutMs)
    }

    // ───────────────────────── 会话 / 图工具 ─────────────────────────

    /** 模块级 `sessions` 服务（retain 用）与 `uiSession` 服务（读当前 on-screen 会话 id）。 */
    let sessions
    let uiSessionService
    /** 全局编排台：没有 on-screen 会话时，把节点会话作为普通对话打开。 */
    let uiWorkspaceService
    /** 模块级 `layout` 服务（「返回对话」→ `layout.selectPanel(null)`；由 ctx.inject 捕获）。 */
    let layoutService = null

    /**
     * 当前 driver session id：`ctx.uiSession.adapter.current.getSnapshot().key`
     * （与 `dsh-client-ui-sidebar-right/src/client/index.ts:119` 同款）。
     * 只用于 `sessionId` 参数与 retain 的 parentSessionId，不打印、不落盘。
     */
    function currentDriverSessionId() {
      const service = uiSessionService
      if (service === undefined || service === null) return null
      try {
        const snapshot = service.adapter?.current?.getSnapshot?.()
        const key = snapshot?.key
        return typeof key === 'string' && key !== '' ? key : null
      } catch {
        return null
      }
    }

    /** 节点在树里的层级（根=1）；父链缺失/成环时截断，保证不挂死。 */
    function nodeLevel(nodes, node) {
      if (node === null || node === undefined) return 1
      const byId = new Map(nodes.map(entry => [entry.id, entry]))
      let level = 1
      let current = node
      const seen = new Set()
      while (current !== null && current !== undefined && current.parentId !== null && current.parentId !== undefined) {
        if (seen.has(current.id)) break
        seen.add(current.id)
        const parent = byId.get(current.parentId)
        if (parent === undefined) break
        current = parent
        level += 1
      }
      return level
    }

    // ── BEGIN inlined src/shared/file-link.js (generated; edit the shared module) ──
/**
 * 文件链接 → 面板内预览的纯逻辑（host / client 共用）。
 *
 * 背景（真机 2026-12-07）：编排台是 `main` 一级面板，面板占用主列时宿主
 * `ui-sidebar-right` 会把「在屏会话」置空（`show(activePanelId === null ? … : undefined)`），
 * 于是 `ctx.sidebarRight.openResource()` 的写路径在 `require()` 里抛
 * `sidebarRight: no session surface is mounted`：聊天里点任何文件链接都会弹
 * 「无法打开文件」。插件不该依赖这条只对「有在屏会话」成立的链路，因此：
 *
 *   1. 面板挂载期间接管 `ctx.sidebarRight.openResource`，**只**捕获这一条错误；
 *   2. 把 `dsh-resource://file/…` 地址解析成「路径 + 行号 + 会话」的预览请求；
 *   3. 预览请求走插件自己的 host 路由 `GET /api/orchestrator/file` 读文件。
 *
 * 本模块只管纯函数（地址语法、错误判定、路径展示、图片扩展名），不碰 DOM 与
 * cordis，供 `src/client/*.js`（构建时内联）与 `src/host/routes.js` 共用。
 */

/** 宿主右侧栏在「没有在屏会话」时抛的错误原文（唯一匹配依据）。 */
const NO_SESSION_SURFACE_MESSAGE = 'sidebarRight: no session surface is mounted'

/** `dsh-resource://file/` 前缀（`@deepseek-ai/dsh-util-workspace-path` 的地址语法）。 */
const FILE_ADDRESS_PREFIX = 'dsh-resource://file/'

/** 图片预览的扩展名 → MIME；与服务端读取共用一张表，避免两边各写一份。 */
const IMAGE_MIME_BY_EXTENSION = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
})

/**
 * 是否是「宿主没有在屏会话」这一条错误。
 *
 * 只认这一条：其余 `openResource` 失败（没有 tab 类型认领地址、会话 store 未 adopt）
 * 必须原样抛给宿主，不能被桥静默吞掉。
 *
 * @param {unknown} error 捕获到的错误（Error / 字符串 / 任意值）
 * @returns {boolean} 是否是的那条错误
 */
function isNoSessionSurfaceError(error) {
  const message = typeof error === 'string'
    ? error
    : (error !== null && typeof error === 'object' && typeof error.message === 'string' ? error.message : '')
  return message.includes(NO_SESSION_SURFACE_MESSAGE)
}

/** 一个路径段解码失败就整体判为非法（与宿主的地址解析同语义）。 */
function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

/**
 * 解析 `dsh-resource://file/…` 地址（忽略 `?`/`#` 之后的部分）。
 *
 * @param {unknown} address 资源地址
 * @returns {{`scope: 'session', sessionId: string, path: string}` | {`scope: 'absolute', path: string}` | null}
 *   解析结果；不是文件地址时返回 null
 */
function parseFileResourceAddress(address) {
  if (typeof address !== 'string' || !address.startsWith(FILE_ADDRESS_PREFIX)) return null
  const cut = address.search(/[?#]/)
  const body = cut === -1 ? address.slice(FILE_ADDRESS_PREFIX.length) : address.slice(FILE_ADDRESS_PREFIX.length, cut)
  const parts = body.split('/')
  const scope = parts[0]
  const rest = parts.slice(1)
  if (scope === 'session') {
    const [id, ...segments] = rest
    if (id === undefined || id === '' || segments.length === 0) return null
    const sessionId = decodeSegment(id)
    const decoded = segments.map(decodeSegment)
    if (sessionId === null || decoded.some(segment => segment === null)) return null
    return { scope: 'session', sessionId, path: decoded.join('/') }
  }
  if (scope === 'absolute') {
    // UNC 路径：`//server/share/x` 在地址里保留一个空的首段。
    const unc = rest[0] === '' && rest.length > 1
    const segments = (unc ? rest.slice(1) : rest).map(decodeSegment)
    if (segments.length === 0 || segments.some(segment => segment === null)) return null
    // Windows 盘符段（`C:`）保持原样，不加前导斜杠（与宿主地址语法一致）。
    const drive = /^[A-Za-z]:$/.test(segments[0] ?? '')
    const path = unc ? `//${segments.join('/')}` : drive ? segments.join('/') : `/${segments.join('/')}`
    if (path === '/') return null
    return { scope: 'absolute', path }
  }
  return null
}

/**
 * 把一次「宿主没打开」的文件地址转成预览请求。
 *
 * @param {unknown} address 资源地址
 * @param {{params?: {line?: unknown}} | null | undefined} [options] 宿主 `openResource` 的第二个参数
 * @returns {{`address: string, scope: 'session' | 'absolute', sessionId: string | null, path: string, line: number | null}` | null}
 *   预览请求；地址不是文件地址时返回 null
 */
function filePreviewRequest(address, options) {
  const parsed = parseFileResourceAddress(address)
  if (parsed === null) return null
  const rawLine = options !== null && typeof options === 'object' && options.params !== null && typeof options.params === 'object'
    ? options.params.line
    : undefined
  const line = Number.isInteger(rawLine) && rawLine > 0 ? rawLine : null
  return {
    address,
    scope: parsed.scope,
    sessionId: parsed.scope === 'session' ? parsed.sessionId : null,
    path: parsed.path,
    line,
  }
}

/**
 * 图片扩展名对应的 MIME；不是图片返回 null。
 *
 * @param {string} path 文件路径（`/` 或平台分隔符均可）
 * @returns {string | null} MIME
 */
function imageMimeOf(path) {
  if (typeof path !== 'string') return null
  const name = path.replace(/\\/g, '/').split('/').pop() ?? ''
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return null
  return IMAGE_MIME_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null
}

/**
 * 路径的最后一段（预览标题用）。
 *
 * @param {string} path 文件路径
 * @returns {string} 文件名；路径为空时返回原值
 */
function fileNameOf(path) {
  if (typeof path !== 'string' || path === '') return ''
  const trimmed = path.replace(/[/\\]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return cut === -1 ? trimmed : trimmed.slice(cut + 1)
}

/**
 * 路径里文件名之前的部分（预览副标题用）。
 *
 * @param {string} path 文件路径
 * @returns {string} 目录前缀（保留结尾分隔符）；没有目录时返回空串
 */
function directoryOf(path) {
  if (typeof path !== 'string') return ''
  const name = fileNameOf(path)
  if (name === '') return ''
  return path.slice(0, path.length - name.length)
}

/**
 * 面板内预览的 `openResource` 兜底桥。
 *
 * 用法（client 侧）：
 *   const bridge = createFilePreviewBridge()
 *   bridge.install(ctx.sidebarRight)            // 服务就绪时装一次；返回还原函数
 *   const release = bridge.arm(request => …)    // 面板挂载时登记打开器；返回撤销函数
 *
 * 语义（三条都要成立才接管，其余一律原样抛）：
 *   1. 原方法真的抛了 `sidebarRight: no session surface is mounted`；
 *   2. 面板已挂载（`arm` 过的打开器存在）；
 *   3. 地址能解析成 `dsh-resource://file/…`。
 *
 * @returns {{
 *   install: (service: object | null | undefined) => (() => void),
 *   arm: (open: ((request: object) => void) | null) => (() => void),
 *   installed: () => boolean,
 * }}
 */
function createFilePreviewBridge() {
  /** 面板挂载时登记的打开器；null = 面板没开，桥不接管。 */
  let opener = null
  /** 已安装的包装（同一服务只包一次）。 */
  let bridge = null
  return {
    install(service) {
      if (service === null || service === undefined || typeof service.openResource !== 'function') return () => {}
      if (bridge !== null && bridge.service === service) return bridge.release
      // 换服务（热更新/服务重挂）：先还原上一个，别把旧包装留在旧对象上。
      if (bridge !== null) bridge.release()
      const original = service.openResource
      const wrapped = function openResourceWithFilePreview(address, options) {
        try {
          return original.call(this, address, options)
        } catch (error) {
          // 只拦「没有在屏会话」：其它失败（没有 tab 类型认领地址等）必须原样抛。
          if (!isNoSessionSurfaceError(error)) throw error
          const request = opener === null ? null : filePreviewRequest(address, options)
          if (request === null) throw error
          opener(request)
          return undefined
        }
      }
      service.openResource = wrapped
      const release = () => {
        if (bridge === null || bridge.service !== service) return
        if (service.openResource === wrapped) service.openResource = original
        bridge = null
      }
      bridge = { service, release }
      return release
    },
    arm(open) {
      opener = typeof open === 'function' ? open : null
      return () => { if (opener === open) opener = null }
    },
    installed: () => bridge !== null,
  }
}

    // ── END inlined src/shared/file-link.js ──    // ── BEGIN inlined src/shared/detail.js (generated; edit the shared module) ──
/**
 * 详情 tab 的只读数据模型（P1 Task 7，无 DOM）。
 *
 * `orchestrator/client.js` 是构建产物：构建时本模块去掉 `export` 内联进产物
 * （manifest `{ "shared": "detail" }`）。改规则后跑 `npm run build:client`；
 * `test/ax-contract.test.js` 继续覆盖生成后的行为与内联块。
 *
 * spec §11.10 的 P1 子集：概览（名称/类型/状态/执行者/层级/系统节点/创建时间）、
 * 意图、验收标准、写范围、依赖（depends 边的 from/to，上游/下游）、会话信息
 * （`chatSessionId` 完整 id + 是否 pinned sandbox；tag 宽度可容纳展示）、最近执行
 * （attempt 列表 + 证据）、唯一审批面占位。
 */

/** 去掉首尾空白的字符串；非字符串 → 空串。 */
function textOfDetail(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** 字符串数组（过滤空项 / 非字符串）。 */
function listOfDetail(value) {
  return Array.isArray(value)
    ? value.map(textOfDetail).filter(item => item !== '')
    : []
}

/** 节点在树里的层级（根 = 1）；父链缺失/成环时截断，保证不挂死。 */
function detailLevelOf(nodes, node) {
  if (node === null || node === undefined) return 1
  const byId = new Map((Array.isArray(nodes) ? nodes : [])
    .filter(entry => entry !== null && typeof entry === 'object' && typeof entry.id === 'string')
    .map(entry => [entry.id, entry]))
  let level = 1
  let current = node
  const seen = new Set()
  while (current !== null && current !== undefined
    && current.parentId !== null && current.parentId !== undefined) {
    if (seen.has(current.id)) break
    seen.add(current.id)
    const parent = byId.get(current.parentId)
    if (parent === undefined) break
    current = parent
    level += 1
  }
  return level
}

/** 依赖节点的展示名：有 name 用 name，否则用 id。 */
function dependencyNameOf(byId, id) {
  const target = byId.get(id)
  const name = target === undefined ? '' : textOfDetail(target.name)
  return name === '' ? id : name
}

/**
 * 「关联需求」tag 的定位目标。
 *
 * tag 就挂在当前节点的详情里，点击它的目的是看**其它**承载该需求的节点；因此优先返回
 * 当前节点之外的第一个承载节点；只有当前节点承载时返回自身；没有承载节点返回 null。
 *
 * @param {Array<object>} nodes 画布可见节点
 * @param {string} requirementId 需求 id（如 R14）
 * @param {string} currentId 当前详情节点 id
 * @returns {string|null}
 */
function locateRequirementTarget(nodes, requirementId, currentId) {
  const wanted = textOfDetail(requirementId)
  if (wanted === '') return null
  const carriers = (Array.isArray(nodes) ? nodes : []).filter(entry =>
    entry !== null && typeof entry === 'object' && typeof entry.id === 'string'
    && Array.isArray(entry.requirementIds) && entry.requirementIds.includes(wanted))
  if (carriers.length === 0) return null
  const other = carriers.find(entry => entry.id !== currentId)
  return (other === undefined ? carriers[0] : other).id
}

/**
 * depends 边 → 上游/下游列表（含 from/to）。
 *
 * - 上游 = `edge.to === node.id`（别的节点依赖我）；
 * - 下游 = `edge.from === node.id`（我依赖别的节点，视觉上从上游指向下游）。
 *
 * @param {object} node 节点
 * @param {Array<object>} nodes 同项目节点（查展示名）
 * @param {Array<object>} edges 边
 * @returns {{upstream: Array<{id: string, name: string}>, downstream: Array<{id: string, name: string}>}}
 */
function dependencyEdgesOf(node, nodes, edges) {
  const self = node === null || typeof node !== 'object' ? {} : node
  const list = (Array.isArray(edges) ? edges : []).filter(edge => edge !== null
    && typeof edge === 'object'
    && edge.type === 'depends'
    && typeof edge.from === 'string'
    && typeof edge.to === 'string')
  const byId = new Map((Array.isArray(nodes) ? nodes : [])
    .filter(entry => entry !== null && typeof entry === 'object' && typeof entry.id === 'string')
    .map(entry => [entry.id, entry]))
  return {
    upstream: list
      .filter(edge => edge.to === self.id)
      .map(edge => ({ id: edge.from, name: dependencyNameOf(byId, edge.from) })),
    downstream: list
      .filter(edge => edge.from === self.id)
      .map(edge => ({ id: edge.to, name: dependencyNameOf(byId, edge.to) })),
  }
}

/**
 * 详情 tab 的只读模型。语言无关：值/枚举原样，字段标题由 UI 用 `t()` 渲染。
 *
 * @param {object|null} node host 节点记录（含 acceptance/scope/chatSessionId/createdAt/system）
 * @param {{nodes?: Array<object>, edges?: Array<object>, driverId?: string|null}} [options]
 * @returns {object|null} null = 没有选中节点
 */
function buildDetailModel(node, options) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  const opts = options === null || typeof options !== 'object' ? {} : options
  const nodes = Array.isArray(opts.nodes) ? opts.nodes : []
  const edges = Array.isArray(opts.edges) ? opts.edges : []
  const execution = opts.execution !== null && typeof opts.execution === 'object' ? opts.execution : null
  const nodeAttempts = execution !== null && Array.isArray(execution.attempts)
    ? execution.attempts
      .filter(attempt => attempt !== null && typeof attempt === 'object' && attempt.nodeId === node.id)
      .sort((a, b) => (Number.isFinite(b.attemptNo) ? b.attemptNo : 0) - (Number.isFinite(a.attemptNo) ? a.attemptNo : 0))
    : []
  // 最近执行按 attempt 分组展示：每个 attempt 的失败/摘要完整保留（UI 不再只渲染 latest）。
  const attemptItems = nodeAttempts.map(attempt => ({
    attemptNo: Number.isFinite(attempt.attemptNo) ? attempt.attemptNo : null,
    trigger: textOfDetail(attempt.trigger),
    stopReason: textOfDetail(attempt.stopReason),
    failure: attempt.failure !== null && attempt.failure !== undefined && typeof attempt.failure === 'object'
      ? { code: textOfDetail(attempt.failure.code), message: textOfDetail(attempt.failure.message) }
      : null,
    resultSummary: textOfDetail(attempt.resultSummary),
    correctionRounds: Number.isInteger(attempt.correctionRounds) ? attempt.correctionRounds : 0,
    endedAt: Number.isFinite(attempt.endedAt) ? attempt.endedAt : null,
  }))
  const latestEvidence = nodeAttempts.length > 0
    && nodeAttempts[0].evidence !== null && nodeAttempts[0].evidence !== undefined && typeof nodeAttempts[0].evidence === 'object'
    ? nodeAttempts[0].evidence
    : null
  const nodeSession = textOfDetail(node.chatSessionId)
  const parentSession = textOfDetail(node.chatParentSessionId)
  const driverSession = textOfDetail(opts.driverId)
  const budget = execution !== null && execution.budget !== null && typeof execution.budget === 'object'
    ? execution.budget
    : null
  return {
    id: textOfDetail(node.id),
    name: textOfDetail(node.name) === '' ? textOfDetail(node.id) : textOfDetail(node.name),
    kind: textOfDetail(node.kind) === '' ? 'node' : textOfDetail(node.kind),
    status: textOfDetail(node.status) === '' ? 'draft' : textOfDetail(node.status),
    executor: textOfDetail(node.executor),
    level: detailLevelOf(nodes, node),
    system: node.system === true,
    createdAt: Number.isFinite(node.createdAt) ? node.createdAt : null,
    intent: textOfDetail(node.intent),
    acceptance: listOfDetail(node.acceptance).map(text => ({ text, done: false })),
    scope: listOfDetail(node.scope),
    dependencies: dependencyEdgesOf(node, nodes, edges),
    session: {
      node: nodeSession === '' ? null : nodeSession,
      parent: parentSession === '' ? null : parentSession,
      driver: driverSession === '' ? null : driverSession,
      sandboxPinned: node.chatSandboxPinned === true,
      hasSession: nodeSession !== '',
    },
    // P3-14：真实 attempt/证据（来自 state 路由的 execution；无引擎数据时保持占位形状）。
    attempts: {
      available: attemptItems.length > 0,
      count: attemptItems.length,
      latest: attemptItems.length > 0 ? attemptItems[0] : null,
      items: attemptItems,
    },
    evidence: {
      available: latestEvidence !== null,
      count: latestEvidence === null
        ? 0
        : (Array.isArray(latestEvidence.files) ? latestEvidence.files.length : 0)
          + (Array.isArray(latestEvidence.checks) ? latestEvidence.checks.length : 0),
      latest: latestEvidence,
    },
    budget,
    // 唯一审批面（P2 接 sys:plan-approval-v*）：P1 只读占位。
    approval: { placeholder: true, disabled: true },
  }
}

/**
 * 顶栏「子智能体」运行监控模型（用户 2026-12-03）。
 *
 * 编排台里每个节点会话就是宿主的一个子智能体：引擎跑节点 = 子智能体 turn。
 * - 运行中：节点状态 `running` / `verifying`（引擎正在执行这个节点）；
 * - 历史：开过会话（`chatSessionId`）或跑过 attempt、但当前没在执行的节点。
 *
 * 时长取最近一次 attempt 的 `startedAt/endedAt`：运行中且还没 ended 的行标
 * `live:true`，UI 用本地时钟每秒重算；已经 ended 的行用固定时长（不随 hover 变化）。
 *
 * @param {Array<object>} nodes 画布节点（state 路由）
 * @param {{attempts?: Array<object>}|null} execution state 路由的 execution 摘要
 * @param {{now?: number}} [options] 时钟（测试 seam）
 * @returns {{total: number, running: Array<object>, history: Array<object>}}
 */
function buildSubagentMonitor(nodes, execution, options) {
  const list = Array.isArray(nodes) ? nodes : []
  const attemptsList = execution !== null && typeof execution === 'object'
    && Array.isArray(execution.attempts)
    ? execution.attempts
    : []
  const opts = options !== null && typeof options === 'object' ? options : {}
  const now = Number.isFinite(opts.now) ? opts.now : Date.now()
  const byNode = new Map()
  for (const attempt of attemptsList) {
    if (attempt === null || typeof attempt !== 'object' || typeof attempt.nodeId !== 'string') continue
    const bucket = byNode.get(attempt.nodeId)
    if (bucket === undefined) byNode.set(attempt.nodeId, [attempt])
    else bucket.push(attempt)
  }
  const rows = []
  for (const node of list) {
    if (node === null || typeof node !== 'object' || typeof node.id !== 'string' || node.id === '') continue
    // 项目主控节点直接跑在主控会话里，不是子智能体。
    if (node.kind === 'project') continue
    // 计划审批门 = 审批员子智能体（P6-17）：审批员跑过（绑定了会话）才列；
    // 其余系统节点（同步占位等）不列。
    const gate = node.system === true && node.kind === 'gate' && /^sys:plan-approval-v\d+$/.test(String(node.id))
    if (node.system === true && !gate) continue
    if (gate && textOfDetail(node.chatSessionId) === '') continue
    const attempts = byNode.get(node.id) ?? []
    attempts.sort((left, right) => {
      const leftNo = Number.isFinite(left.attemptNo) ? left.attemptNo : 0
      const rightNo = Number.isFinite(right.attemptNo) ? right.attemptNo : 0
      if (leftNo !== rightNo) return rightNo - leftNo
      return (Number.isFinite(right.startedAt) ? right.startedAt : 0)
        - (Number.isFinite(left.startedAt) ? left.startedAt : 0)
    })
    const latest = attempts.length > 0 ? attempts[0] : null
    const status = textOfDetail(node.status) === '' ? 'draft' : textOfDetail(node.status)
    const running = status === 'running' || status === 'verifying'
    const chatSession = textOfDetail(node.chatSessionId)
    const activeSession = textOfDetail(node.activeSessionId)
    const sessionId = chatSession !== '' ? chatSession : activeSession
    // 既没在跑、也没会话/历史 attempt 的节点从未作为子智能体出现过。
    if (!running && sessionId === '' && attempts.length === 0) continue
    // 门禁没有 attempt，也没有可靠的审批起止（updatedAt 会被后续绑定会话改写）：
    // 时长留空（UI 显示「—」），不用一个会骗人的数字。
    const startedAt = latest !== null && Number.isFinite(latest.startedAt) ? latest.startedAt : null
    const endedAt = latest !== null && Number.isFinite(latest.endedAt) ? latest.endedAt : null
    const live = running && startedAt !== null && endedAt === null
    const durationMs = startedAt === null
      ? null
      : endedAt !== null
        ? Math.max(0, endedAt - startedAt)
        : running ? Math.max(0, now - startedAt) : null
    const cost = latest !== null && latest.cost !== null && typeof latest.cost === 'object' ? latest.cost : null
    const tokensIn = cost !== null && Number.isFinite(cost.tokensIn) ? cost.tokensIn : 0
    const tokensOut = cost !== null && Number.isFinite(cost.tokensOut) ? cost.tokensOut : 0
    rows.push({
      id: node.id,
      name: textOfDetail(node.name) === '' ? node.id : textOfDetail(node.name),
      kind: textOfDetail(node.kind) === '' ? 'node' : textOfDetail(node.kind),
      status,
      running,
      live,
      sessionId: sessionId === '' ? null : sessionId,
      attempts: attempts.length,
      startedAt,
      endedAt,
      durationMs,
      tokens: tokensIn + tokensOut > 0 ? tokensIn + tokensOut : null,
    })
  }
  const running = rows.filter(row => row.running).sort((left, right) => {
    const leftAt = left.startedAt === null ? Number.POSITIVE_INFINITY : left.startedAt
    const rightAt = right.startedAt === null ? Number.POSITIVE_INFINITY : right.startedAt
    return leftAt - rightAt || left.name.localeCompare(right.name)
  })
  const history = rows.filter(row => !row.running).sort((left, right) => {
    const leftAt = left.endedAt ?? left.startedAt ?? 0
    const rightAt = right.endedAt ?? right.startedAt ?? 0
    return rightAt - leftAt || left.name.localeCompare(right.name)
  })
  return { total: rows.length, running, history }
}

/**
 * 子智能体时长文案：`42 秒` / `1 分 02 秒` / `1 时 05 分`；非法值返回空串
 * （UI 用「—」占位，绝不把 null 渲染成 0 秒）。
 *
 * @param {number|null|undefined} ms
 * @returns {string}
 */
function formatSubagentDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return ''
  const totalSeconds = Math.round(ms / 1000)
  if (totalSeconds < 60) return String(totalSeconds) + ' 秒'
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return String(minutes) + ' 分 ' + String(seconds).padStart(2, '0') + ' 秒'
  const hours = Math.floor(minutes / 60)
  return String(hours) + ' 时 ' + String(minutes % 60).padStart(2, '0') + ' 分'
}
    // ── END inlined src/shared/detail.js ──    // ── BEGIN inlined src/shared/canvas-data.js (generated; edit the shared module) ──
/**
 * 画布数据适配（P1 Task 6b）：把 host `GET /api/orchestrator/state` 的节点/边映射成
 * 原型 v0.4 画布消费的节点形状（`docs/superpowers/mocks/orchestrator-ui.html` 的 `NODES`）：
 *
 *   { id, parent, kind, title, status, statusText, intent, exec, level, system,
 *     collapsed, disabled, deps, acc, files, badges }
 *
 * 映射规则：
 *   - `title` ← `node.name`，`parent` ← `node.parentId`（父节点不存在的孤儿降级为根）；
 *   - `status` 用原型视觉档位（draft/ready/running/blocked/stale/done），`statusText` 保留
 *     真实中文状态（例如 `awaiting-human` → 视觉 `stale`，文案仍是「待人工」）；
 *   - `deps` ← `edges` 中 `type === 'depends'` 且 `edge.to === node.id` 的 `edge.from`
 *     （即上游依赖；原型用它画虚线并计入「上游 / 下游」指标）；
 *   - `acc` ← `acceptance.length`，`files` ← `scope.length`（原型卡片指标）；
 *   - `badges` 只由真实字段派生：`gate`/`human` 节点类型、`awaiting-human` 状态、
 *     `done` 的 `contract`（契约冻结）、`draft` 但依赖未完成的节点（依赖未就绪）；
 *   - `exec` ← `executor`（空字符串显示「未指定」，绝不伪造成 worker）。
 *
 * `client.js` 是构建产物：构建时本模块去掉 `export` 内联进产物
 * （manifest `{ "shared": "canvas-data" }`）；改完跑 `npm run build:client`，
 * `test/client-build.test.js` 校验产物最新，`test/client-drift.test.js` 继续做行为层比对。
 */

/**
 * host 状态 → 原型视觉档位（原型只有 draft/ready/running/blocked/stale/done 六档）。
 *
 * @param {string|null|undefined} status host `NODE_STATUSES` 之一
 * @returns {'draft'|'ready'|'running'|'blocked'|'stale'|'done'}
 */
function canvasStatusOf(status) {
  switch (status) {
    case 'ready': return 'ready'
    case 'queued': return 'ready'
    case 'running': return 'running'
    case 'verifying': return 'running'
    case 'blocked': return 'blocked'
    case 'failed': return 'blocked'
    case 'awaiting-human': return 'stale'
    case 'stale': return 'stale'
    case 'done': return 'done'
    case 'draft': return 'draft'
    case 'cancelled': return 'draft'
    default: return 'draft'
  }
}

/**
 * host 状态的用户可读文案（画布卡片 meta / aria-label 用真实文案，不用视觉档位顶替）。
 *
 * @param {string|null|undefined} status host `NODE_STATUSES` 之一
 * @returns {string}
 */
function canvasStatusText(status) {
  switch (status) {
    case 'ready': return '就绪'
    case 'queued': return '排队中'
    case 'running': return '运行中'
    case 'verifying': return '验收中'
    case 'blocked': return '受阻'
    case 'failed': return '失败'
    case 'awaiting-human': return '待人工'
    case 'stale': return '过期'
    case 'done': return '完成'
    case 'draft': return '草稿'
    case 'cancelled': return '已取消'
    default: return '未知'
  }
}

/**
 * 执行者展示文案：host `executor` 是自由文本，空字符串不伪造成 worker。
 *
 * @param {unknown} executor
 * @returns {string}
 */
function canvasExecutorLabel(executor) {
  if (typeof executor !== 'string') return '未指定'
  const trimmed = executor.trim()
  return trimmed === '' ? '未指定' : trimmed
}

/**
 * 原型卡片的 class / data-* / 动作行映射（原型 `nodeHTML` 的 `disabled`/`loading` 分支）。
 *
 * 原型只有 `disabled` / `loading` 两个演示态与六个视觉档位：禁用节点渲染
 * `class="node s-disabled is-disabled"` + `data-status="disabled"` + `data-state="disabled"`，
 * 加载节点渲染 `s-loading is-loading` + `data-state="loading"`，两者都不出动作行；其余状态
 * 直接透传视觉档位。host 侧 `cancelled` 映射成视觉 `draft` + `disabled:true`，因此渲染时必须
 * 走这里而不能直接拼 `s-${status}`（否则禁用卡片会多出草稿的虚线边框）。
 *
 * @param {{status?: string, disabled?: boolean, loading?: boolean}|null|undefined} node 原型节点形状
 * @returns {{statusClass: string, dataStatus: string, dataState: string,
 *   isDisabled: boolean, isLoading: boolean, showActions: boolean}}
 */
function canvasCardPresentation(node) {
  const source = node === null || typeof node !== 'object' ? {} : node
  const disabled = source.disabled === true
  const loading = source.loading === true
  const status = typeof source.status === 'string' && source.status !== '' ? source.status : 'draft'
  const visual = disabled ? 'disabled' : loading ? 'loading' : status
  return {
    statusClass: visual,
    dataStatus: visual,
    dataState: disabled ? 'disabled' : loading ? 'loading' : 'default',
    isDisabled: disabled,
    isLoading: loading,
    showActions: !disabled && !loading,
  }
}

/**
 * 原型叶子卡片指标项（原型 `leafMetrics`；顺序 = 渲染顺序）。
 *
 * - 验收：`acc !== undefined`；
 * - 文件：`files > 0`；
 * - 上游：依赖数 `> 0`；
 * - 尝试：`attempts` 非空字符串，非 `0` 开头时用 `warn` 档（原型 `startsWith('0')` 判据）。
 *
 * @param {{acc?: number, files?: number, attempts?: string}|null|undefined} node 原型节点形状
 * @param {number} upstreamCount 上游依赖数
 * @returns {Array<{label: string, value: string|number, tone: string}>} 指标项
 */
function canvasLeafMetricItems(node, upstreamCount) {
  const source = node === null || typeof node !== 'object' ? {} : node
  const count = Number.isFinite(upstreamCount) ? upstreamCount : 0
  const items = []
  if (source.acc !== undefined) items.push({ label: '验收', value: source.acc, tone: '' })
  if (source.files !== undefined && source.files > 0) items.push({ label: '文件', value: source.files, tone: '' })
  if (count > 0) items.push({ label: '上游', value: count, tone: '' })
  if (typeof source.attempts === 'string' && source.attempts !== '') {
    items.push({ label: '尝试', value: source.attempts, tone: source.attempts.startsWith('0') ? '' : 'warn' })
  }
  if (source.stalled === true) items.push({ label: '停滞', value: '20m', tone: 'warn' })
  if (typeof source.lastFail === 'string' && source.lastFail !== '') items.push({ label: '上次', value: source.lastFail, tone: 'err' })
  return items
}

/**
 * 原型卡片徽章，只由真实字段派生（顺序 = 渲染顺序）。
 *
 * @param {{kind?: string, status?: string}} node host 节点
 * @param {string|undefined} statusCanvas 已映射的视觉档位
 * @param {string[]} deps 该节点的上游依赖 id
 * @param {Map<string, object>} byId nodeId → host 节点
 * @returns {string[]} `frozen` / `gate` / `human` / `wait` 子集
 */
function canvasBadgesFor(node, statusCanvas, deps, byId) {
  const badges = []
  const status = statusCanvas === undefined ? node.status : statusCanvas
  if (node.kind === 'gate' || node.status === 'awaiting-human') badges.push('gate')
  if (node.kind === 'human') badges.push('human')
  if (node.kind === 'contract' && node.status === 'done') badges.push('frozen')
  // 第三层验收：任务 done 但验收未完成时，卡片上必须能看出来。
  if (node.acceptanceStatus === 'pending') badges.push('accepting')
  if (node.acceptanceStatus === 'rejected') badges.push('accept-rejected')
  if (status === 'draft' && deps.length > 0) {
    const waiting = deps.some((dep) => {
      const target = byId.get(dep)
      return target === undefined || target.status !== 'done'
    })
    if (waiting) badges.push('wait')
  }
  return badges
}

/**
 * 审批进行中的计划门禁节点 id（`sys:plan-approval-v<planVersion>`）。
 *
 * 为什么需要它：门禁节点在自动审批期间仍然是 `awaiting-human`（审批员出结论才翻状态），
 * 只按 host 状态渲染会让用户以为「要自己点批准」。UI 用这个 id 把卡片/详情切成
 * 「自动审批中」。没有审批员服务或没在审时返回 null。
 *
 * @param {{inFlight?: boolean, planVersion?: number|null}|null|undefined} approval
 *   state 路由的 `approval` 字段
 * @returns {string|null}
 */
function approvingGateIdOf(approval) {
  if (approval === null || typeof approval !== 'object') return null
  if (approval.inFlight !== true) return null
  // 审批 v2：终审阶段的高亮节点是终审节点，不是审批门。
  if (approval.stage === 'final-review') return 'sys:plan-final-review'
  if (!Number.isInteger(approval.planVersion)) return null
  return `sys:plan-approval-v${String(approval.planVersion)}`
}

/**
 * 把 host 节点/边适配成原型画布节点数组（保持 `order` 稳定排序，子节点顺序可复现）。
 *
 * @param {{nodes?: Array<object>, edges?: Array<object>, approval?: object|null}} graph
 *   host `state` 数据（`approval` 用 `approvingGateIdOf` 判定审批进行中）
 * @returns {Array<object>} 原型节点形状
 */
function adaptCanvasNodes({ nodes, edges, approval } = {}) {
  const list = Array.isArray(nodes) ? nodes : []
  const edgeList = Array.isArray(edges) ? edges : []
  const approvingGateId = approvingGateIdOf(approval)
  const depsOf = new Map()
  for (const edge of edgeList) {
    if (edge === null || typeof edge !== 'object' || edge.type !== 'depends') continue
    if (typeof edge.from !== 'string' || typeof edge.to !== 'string') continue
    if (!depsOf.has(edge.to)) depsOf.set(edge.to, [])
    depsOf.get(edge.to).push(edge.from)
  }
  const sorted = list
    .filter((node) => node !== null && typeof node === 'object' && typeof node.id === 'string' && node.id !== '')
    .sort((a, b) => {
      const orderA = Number.isFinite(a.order) ? a.order : 0
      const orderB = Number.isFinite(b.order) ? b.order : 0
      if (orderA !== orderB) return orderA - orderB
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
  const byId = new Map(sorted.map((node) => [node.id, node]))
  const ids = new Set(sorted.map((node) => node.id))
  const levelOf = (id) => {
    let level = 1
    let current = byId.get(id)
    const seen = new Set()
    while (current !== undefined && current.parentId !== null && current.parentId !== undefined) {
      if (seen.has(current.id)) break
      seen.add(current.id)
      const parent = byId.get(current.parentId)
      if (parent === undefined) break
      current = parent
      level += 1
    }
    return level
  }
  return sorted.map((node) => {
    const deps = (depsOf.get(node.id) ?? [])
      .filter((dep) => ids.has(dep) && dep !== node.id)
      .sort()
    const parent = typeof node.parentId === 'string' && ids.has(node.parentId) && node.parentId !== node.id
      ? node.parentId
      : null
    // P6-17+：自动审批进行中——门禁 node.status 仍是 awaiting-human，但对外语义是「审批中」。
    const approving = approvingGateId !== null && node.id === approvingGateId
    return {
      id: node.id,
      parent,
      kind: typeof node.kind === 'string' ? node.kind : 'api',
      title: typeof node.name === 'string' ? node.name : node.id,
      status: canvasStatusOf(node.status),
      statusText: approving ? '自动审批中' : canvasStatusText(node.status),
      cat: typeof node.cat === 'string' && node.cat !== '' ? node.cat : null,
      // v0.5：保留 host 真实状态，供 awaiting-human 强提醒与卡片专属样式使用（视觉档位仍走 status）。
      hostStatus: approving ? 'approving' : (typeof node.status === 'string' ? node.status : 'draft'),
      ...(approving ? { approving: true } : {}),
      ...(typeof node.attempts === 'string' ? { attempts: node.attempts } : {}),
      ...(node.stalled === true ? { stalled: true } : {}),
      ...(typeof node.lastFail === 'string' ? { lastFail: node.lastFail } : {}),
      intent: typeof node.intent === 'string' ? node.intent : '',
      // 第三层验收：验收子节点要可见/可点，但项目卡统计不能把它当成交付叶子。
      ...(typeof node.acceptanceOf === 'string' && node.acceptanceOf !== '' ? { acceptanceOf: node.acceptanceOf } : {}),
      ...(typeof node.acceptanceStatus === 'string' && node.acceptanceStatus !== '' ? { acceptanceStatus: node.acceptanceStatus } : {}),
      ...(Number.isInteger(node.acceptanceRound) ? { acceptanceRound: node.acceptanceRound } : {}),
      ...(typeof node.acceptanceVerdict === 'string' && node.acceptanceVerdict !== '' ? { acceptanceVerdict: node.acceptanceVerdict } : {}),
      exec: canvasExecutorLabel(node.executor),
      level: levelOf(node.id),
      system: node.system === true,
      collapsed: node.collapsed === true,
      disabled: node.status === 'cancelled',
      deps,
      acc: Array.isArray(node.acceptance) ? node.acceptance.length : 0,
      files: Array.isArray(node.scope) ? node.scope.length : 0,
      badges: canvasBadgesFor(node, canvasStatusOf(node.status), deps, byId),
    }
  })
}

/** 节点真实状态：适配后的节点把 host 状态放在 `hostStatus`（`status` 是原型视觉档位）。 */
const nodeHostStatus = (node) => (typeof node.hostStatus === 'string' && node.hostStatus !== '' ? node.hostStatus : node.status)

/**
 * 项目卡统计（完成 / 运行中 / 受阻 / 待审批）：只统计叶子（无子节点的节点），
 * 待审批 = 带 gate/human 徽章且仍在草稿/过期档的节点。
 *
 * 第三层验收要对得上真实状态：叶子任务 done 但验收子节点受阻时，不能算「完成」，
 * 也不能算「运行中」（旧实现按 acceptanceStatus=pending 一律计入运行中，于是全受阻的
 * 项目卡还会显示「2 运行中」），而是计入「受阻」——那才是用户需要动手的地方。
 *
 * @param {Array<object>} nodes 已适配的原型节点（也接受 host 节点，字段同名即可）
 * @returns {{total: number, leaves: number, done: number, running: number, blocked: number, gates: number}}
 */
function canvasProjectSummary(nodes) {
  const list = Array.isArray(nodes) ? nodes : []
  const parents = new Set()
  // 验收子节点按被验收任务归组：判断验收是「在跑」还是「卡住」。
  const reviewsByTask = new Map()
  for (const node of list) {
    if (node === null || typeof node !== 'object') continue
    // 验收 review 子节点不参与“父/叶”统计：任务本身才是交付叶子。
    if (typeof node.acceptanceOf === 'string' && node.acceptanceOf !== '') {
      const bucket = reviewsByTask.get(node.acceptanceOf)
      if (bucket === undefined) reviewsByTask.set(node.acceptanceOf, [node])
      else bucket.push(node)
      continue
    }
    if (node.parent !== null && node.parent !== undefined) parents.add(node.parent)
  }
  /** 某任务最新一轮验收子节点（轮次最大；没有轮次时按数组顺序取最后一条）。 */
  const latestReviewOf = (taskId) => {
    const reviews = reviewsByTask.get(taskId)
    if (reviews === undefined || reviews.length === 0) return null
    let latest = reviews[0]
    for (const review of reviews) {
      const round = Number.isInteger(review.acceptanceRound) ? review.acceptanceRound : -1
      const best = Number.isInteger(latest.acceptanceRound) ? latest.acceptanceRound : -1
      if (round > best) latest = review
    }
    return latest
  }
  let leaves = 0
  let done = 0
  let running = 0
  let blocked = 0
  let gates = 0
  for (const node of list) {
    if (node === null || typeof node !== 'object') continue
    // 已取消节点（旧版计划门禁等）既不算未完成叶子，也不算待审批。
    if (node.disabled === true) continue
    // 验收 review 子节点单独展示，不计入交付叶子。
    if (typeof node.acceptanceOf === 'string' && node.acceptanceOf !== '') continue
    if (!parents.has(node.id)) {
      leaves += 1
      const status = nodeHostStatus(node)
      const acceptanceOpen = node.acceptanceStatus === 'pending' || node.acceptanceStatus === 'rejected'
      const review = acceptanceOpen ? latestReviewOf(node.id) : null
      const reviewStatus = review === null ? null : nodeHostStatus(review)
      // 验收子节点自己受阻/失败 → 任务实质上卡在验收，等人工重试评审，不是「运行中」。
      const acceptanceBlocked = reviewStatus === 'blocked' || reviewStatus === 'failed'
      if (status === 'done' && !acceptanceOpen) done += 1
      if (status === 'queued' || status === 'running' || status === 'verifying') running += 1
      // 验收没跑完但评审还活着（或还没建出来）时，任务卡在验收阶段 = 有活。
      else if (acceptanceOpen && !acceptanceBlocked) running += 1
      if (status === 'blocked' || status === 'failed' || (acceptanceOpen && acceptanceBlocked)) blocked += 1
    }
    const badges = Array.isArray(node.badges) ? node.badges : []
    if ((badges.includes('gate') || badges.includes('human')) && (node.status === 'draft' || node.status === 'stale')) gates += 1
  }
  return { total: list.length, leaves, done, running, blocked, gates }
}

/**
 * 一次性适配 project + 节点（画布引擎的 `data` 入参）。
 *
 * @param {{project?: {id?: string, name?: string}|null, nodes?: Array<object>, edges?: Array<object>,
 *   execution?: object|null, approval?: object|null}} graph
 * @returns {{project: {id: string, name: string}|null, nodes: Array<object>, summary: object}}
 */
function adaptCanvasGraph({ project, nodes, edges, execution, approval } = {}) {
  const adaptedNodes = adaptCanvasNodes({ nodes, edges, approval })
  const adaptedProject = project === null || project === undefined
    ? null
    : {
      id: typeof project.id === 'string' ? project.id : '',
      name: typeof project.name === 'string' ? project.name : '',
      // P3-14 修复：画布运行态需要 project.status/statusReason（暂停/停止 chip）。
      status: typeof project.status === 'string' ? project.status : null,
      statusReason: project.statusReason !== null && typeof project.statusReason === 'object' ? project.statusReason : null,
    }
  return {
    project: adaptedProject,
    nodes: adaptedNodes,
    summary: canvasProjectSummary(adaptedNodes),
    // P3-14 修复：执行面（engine.running）驱动「启动/继续/引擎运行中」按钮。
    execution: execution !== null && typeof execution === 'object' ? execution : null,
  }
}
    // ── END inlined src/shared/canvas-data.js ──    // ── BEGIN inlined src/shared/canvas-run-state.js (generated; edit the shared module) ──
/**
 * 画布运行态状态机 —— Task 6d / P3-14。
 *
 * 原型 v0.4 的项目卡有「暂停 / 停止」两个按钮。P3-14 起这两个按钮接真实引擎路由
 * （`POST /api/orchestrator/engine`），本函数只负责把引擎结果映射到 modechip 文案；
 * 无引擎回调时保留本地状态机兜底（不静默）。
 *
 * 这里把「运行态 + modechip 文案 + 提示文案」收敛成一个纯函数：
 *   - 基线 `live`（modechip「运行中」）；
 *   - 「暂停」↔「已暂停」（amber），再点一下恢复（引擎 resume）；
 *   - 「停止」→「已停止」（red），再点一下恢复；暂停中可直接停止；
 *   - `done`（项目终态「已完成」）、`idle`（引擎没跑「待启动」）、
 *     `blocked`（引擎在跑但已派不出活、剩下全是受阻节点「受阻」）；
 *   - 每次切换都返回一条用户可读的 toast 文案。
 *
 * `client.js` 是构建产物：构建时本模块去掉 `export` 内联进产物
 * （manifest `{ "shared": "canvas-run-state" }`）；`test/canvas-feedback.test.js`
 * 读两份源码做归一化比对，`test/client-build.test.js` 校验产物最新。
 */

/** modechip 的状态名（与返回值的 `state` 一致）：idle=项目运行但引擎未启动，done=项目终态，blocked=引擎在跑但没有可派发的活。 */
const CANVAS_RUN_STATES = Object.freeze(['live', 'idle', 'paused', 'stopped', 'done', 'blocked'])

/** 引擎占着名额的工作态（与调度器 ACTIVE_STATUSES 同口径）。 */
const RUN_ACTIVE_STATUSES = Object.freeze(['queued', 'running', 'verifying'])
/** 下一 tick 就能派发的工作态：有它们就还有活，不算卡死。 */
const RUN_DISPATCHABLE_STATUSES = Object.freeze(['ready', 'stale'])
/** 容器是子树聚合，不是可重试的活：统计受阻节点时不数它们。 */
const RUN_CONTAINER_KINDS = Object.freeze(['project', 'phase'])

/**
 * 节点的真实 host 状态：画布适配后的节点把原始状态放在 `hostStatus`（`status` 是视觉档位），
 * 直接拿 host 节点调用时两者相同。
 *
 * @param {object|null|undefined} node
 * @returns {string|undefined}
 */
function canvasHostStatusOf(node) {
  if (node === null || typeof node !== 'object') return undefined
  if (typeof node.hostStatus === 'string' && node.hostStatus !== '') return node.hostStatus
  return typeof node.status === 'string' ? node.status : undefined
}

/**
 * 受阻节点数（不含 project/phase 容器：容器的受阻是子树聚合，不是可重试的活）。
 *
 * @param {Array<object>} [nodes]
 * @returns {number}
 */
function canvasBlockedNodes(nodes) {
  const list = Array.isArray(nodes) ? nodes : []
  let blocked = 0
  for (const node of list) {
    if (node === null || typeof node !== 'object') continue
    if (node.disabled === true) continue
    if (RUN_CONTAINER_KINDS.includes(node.kind)) continue
    const status = canvasHostStatusOf(node)
    if (status === 'blocked' || status === 'failed') blocked += 1
  }
  return blocked
}

/**
 * 「引擎在跑，但已经无事可做」：没有在途/可派发/待人工/草稿节点，且存在受阻节点。
 *
 * 这正是「全受阻」现场：唯一出路是人工重试受阻节点（画布「重试」/ orch_retry）或停止项目，
 * 引擎自己再 tick 也不会推进。只受阻、还有活（或还在等人）时不算，避免乱报。
 *
 * @param {Array<object>} [nodes] 画布节点（host 节点也接受）
 * @returns {boolean}
 */
function canvasIsDeadlocked(nodes) {
  if (!Array.isArray(nodes) || nodes.length === 0) return false
  let blocked = 0
  for (const node of nodes) {
    if (node === null || typeof node !== 'object') continue
    if (node.disabled === true) continue
    const status = canvasHostStatusOf(node)
    if (RUN_ACTIVE_STATUSES.includes(status) || RUN_DISPATCHABLE_STATUSES.includes(status)) return false
    // 待人工 / 草稿都还有「等外部动作」的可能，不属于「怎么 tick 都不动」。
    if (status === 'awaiting-human' || status === 'draft') return false
    if (status === 'blocked' || status === 'failed') blocked += 1
  }
  return blocked > 0
}

/**
 * 项目状态 + 引擎运行态 → 画布运行态（总览卡与画布共用，P5-07）。
 *
 * 项目终态 `done` 优先于引擎运行态：质量门禁通过后，引擎即使还在 tick 也不该再显示
 * 「运行中 / 待启动」——那会和总览卡的「已完成」自相矛盾；终态项目也不接受启停动作。
 *
 * 项目 `running` + 引擎 `running` 也不能一律显示「运行中」：全部剩余节点受阻时引擎每 2s
 * tick 一次却什么都派不出去，用户看到的却是「运行中」（真机 v0.1.1「测试5：登陆页面」
 * 连挂 3 个验收评审节点后就是这么误导的），这里按节点树判成 `blocked`。
 *
 * @param {{status?: string, statusReason?: {code?: string}|null}|null|undefined} project
 * @param {{running?: boolean}|null|undefined} engine
 * @param {Array<object>} [nodes] 画布节点（不传时退回旧的「引擎在跑=运行中」口径）
 * @returns {'live'|'idle'|'paused'|'stopped'|'done'|'blocked'}
 */
function canvasRunStateOf(project, engine, nodes) {
  const status = project !== null && typeof project === 'object' ? project.status : undefined
  if (status === 'done') return 'done'
  if (status === 'paused') {
    const code = project.statusReason !== null && typeof project.statusReason === 'object'
      ? project.statusReason.code
      : undefined
    return code === 'stopped' ? 'stopped' : 'paused'
  }
  const running = engine !== null && typeof engine === 'object' && engine.running === true
  if (running && canvasIsDeadlocked(nodes)) return 'blocked'
  return running ? 'live' : 'idle'
}

/**
 * 根据当前运行态与用户动作（`pause` / `stop`）算出下一态、modechip 与提示文案。
 *
 * @param {'live'|'paused'|'stopped'|'idle'|'done'|'blocked'|null|undefined} state 当前运行态（未知值按 live 处理）
 * @param {'pause'|'stop'|string} action 用户动作
 * @returns {{state: 'live'|'paused'|'stopped'|'idle'|'done'|'blocked', changed: boolean,
 *   modechip: {label: string, tone: ''|'ok'|'warn'|'danger'|'done', title: string}, notice: string}}
 */
function nextCanvasRunState(state, action) {
  const current = state === 'paused' || state === 'stopped' || state === 'idle' || state === 'done' || state === 'blocked'
    ? state
    : 'live'
  const liveChip = { label: '运行中', tone: 'ok', title: '执行引擎运行中（2s tick）' }
  const idleChip = { label: '待启动', tone: 'warn', title: '引擎未启动：点「启动引擎」开始派发' }
  const pausedChip = { label: '已暂停', tone: 'warn', title: '已暂停派发：已开始的 turn 会继续到结束' }
  const stoppedChip = { label: '已停止', tone: 'danger', title: '已停止：在途 turn 已中止，可恢复' }
  const doneChip = { label: '已完成', tone: 'done', title: '项目已完成（质量门禁通过）：无需再启动引擎' }
  const blockedChip = {
    label: '受阻',
    tone: 'danger',
    title: '引擎在运行，但没有可派发的节点：全部剩余节点都受阻。修复后点「重试」，或停止项目收口',
  }
  const resumedNotice = '已恢复：继续派发'
  // 终态项目不再接受启停动作：按钮在 UI 上已禁用，这里兜底防止状态被打回 paused/live。
  if (current === 'done') {
    return { state: 'done', changed: false, modechip: doneChip, notice: '' }
  }
  if (action === 'start' || action === 'resume') {
    if (current === 'live') {
      return { state: 'live', changed: false, modechip: liveChip, notice: action === 'start' ? '已启动：开始派发' : '' }
    }
    return { state: 'live', changed: true, modechip: liveChip, notice: action === 'start' ? '已启动：开始派发' : resumedNotice }
  }
  if (action === 'pause') {
    if (current === 'paused') {
      return { state: 'live', changed: true, modechip: liveChip, notice: resumedNotice }
    }
    return {
      state: 'paused',
      changed: true,
      modechip: pausedChip,
      notice: '已暂停：不再派发新 attempt',
    }
  }
  if (action === 'stop') {
    if (current === 'stopped') {
      return { state: 'live', changed: true, modechip: liveChip, notice: resumedNotice }
    }
    return {
      state: 'stopped',
      changed: true,
      modechip: stoppedChip,
      notice: '已停止：在途 turn 已中止',
    }
  }
  return {
    state: current,
    changed: false,
    modechip: current === 'paused'
      ? pausedChip
      : current === 'stopped'
        ? stoppedChip
        : current === 'idle'
          ? idleChip
          : current === 'blocked'
            ? blockedChip
            : liveChip,
    notice: '',
  }
}
    // ── END inlined src/shared/canvas-run-state.js ──
    // ───────────────────────── 原生 Chat（面板「对话」tab 体）─────────────────────────

    /**
     * 固定 Chat 选择：换掉 factory 的 view 区，其余（消息列表 / composer / streaming /
     * 工具卡片 / 历史）全部复用宿主实现。与官方 `dsh-client-ui-subagent`
     * `FixedChatConversationView` 同款；local slot 组件会拿到 factory 的 `renderSlot`。
     */
    function FixedChatView(props) {
      return props.renderSlot('conversation.session', { view: 'chat' })
    }

    /** 面板里的一行占位/错误（不依赖原生 Chat）。 */
    function PanelPlaceholder({ title, detail, danger }) {
      return h('div', {
        className: 'orch-cp-placeholder',
        'data-orch-panel-state': danger === true ? 'error' : 'placeholder',
        style: danger === true ? { color: 'var(--orch-red)' } : undefined,
      },
        title === undefined || title === '' ? null : h('strong', null, title),
        detail === undefined || detail === '' ? null : h('span', null, detail))
    }

    /**
     * 面板「对话」tab 的会话持有者：target（parentSessionId/childSessionId）变化时先 release
     * 旧 reference，再 `sessions.retain(SubagentAddress)` 新 reference，失败可重试。
     * 只有关闭面板 / 换节点 / 退出主面板会 unmount（= release）；收起不 unmount。
     */
    function PanelChatBody({ parentSessionId, childSessionId, plainSessionId, sessions: sessionsService, SessionProvider, renderFactorySlot }) {
      const [held, setHeld] = React.useState({ key: null, reference: null })
      const [error, setError] = React.useState(null)
      const [retainNonce, setRetainNonce] = React.useState(0)
      // plainSessionId：普通会话（项目主控会话）直接按 SessionId retain；
      // 其余情况是节点子会话的 SubagentAddress（parent/child + continuable）。
      const retainKey = typeof plainSessionId === 'string' && plainSessionId !== ''
        ? `plain\u0000${plainSessionId}`
        : `${parentSessionId}\u0000${childSessionId}`

      React.useEffect(() => {
        setHeld({ key: null, reference: null })
        setError(null)
        diag.hasReference = false
        if (sessionsService === undefined || sessionsService === null || typeof sessionsService.retain !== 'function') {
          setError('sessions 服务不可用，无法打开节点会话')
          diag.chatPhase = 'error'
          return undefined
        }
        let reference
        try {
          // 普通会话（项目主控）用裸 SessionId；节点子会话用 SubagentAddress + continuable。
          reference = typeof plainSessionId === 'string' && plainSessionId !== ''
            ? sessionsService.retain(plainSessionId, { source: 'orchestratorPanel' })
            : sessionsService.retain({
              parentSessionId,
              childSessionId,
              mode: 'continuable',
            }, { source: 'orchestratorPanel' })
        } catch (caught) {
          const message = `retain 失败：${caught instanceof Error ? caught.message : 'unknown'}`
          setError(message)
          diag.chatPhase = 'error'
          pushDiagError('retain', message)
          return undefined
        }
        setHeld({ key: retainKey, reference })
        diag.hasReference = true
        diag.chatPhase = 'ready'
        return () => {
          diag.hasReference = false
          try {
            reference.release()
          } catch {
            /* 已释放过就忽略；卸载路径不抛 */
          }
        }
      }, [parentSessionId, childSessionId, plainSessionId, retainKey, sessionsService, retainNonce])

      if (error !== null) {
        return h('div', { className: 'orch-cp-placeholder', 'data-orch-panel-state': 'error' },
          h('strong', { style: { color: 'var(--orch-red)' } }, '节点会话打开失败'),
          h('span', null, error),
          h('button', {
            type: 'button',
            className: 'orch-btn',
            'data-orch-act': 'retry-retain',
            onClick: () => { setRetainNonce(value => value + 1) },
          }, '重试'))
      }
      const reference = held.key === retainKey ? held.reference : null
      if (reference === null) {
        return h(PanelPlaceholder, {
          title: '正在打开节点会话…',
          detail: '子会话历史读取中。',
        })
      }
      if (SessionProvider === undefined || typeof renderFactorySlot !== 'function') {
        return h(PanelPlaceholder, {
          title: '原生 Chat 注入缺失',
          detail: 'SessionProvider / renderFactorySlot 未注入（main 面板 children 声明未生效）。',
          danger: true,
        })
      }
      // 宿主 `conversation.content` factory（消息列表 + composer + streaming + 工具卡片）。
      return h('div', { className: 'orch-native-chat', 'data-native-chat': 'true' },
        h(SessionProvider, { session: reference },
          renderFactorySlot('conversation.content', {
            variant: 'embedded',
            phase: 'active',
            hero: false,
          }, { slots: { views: FixedChatView } })))
    }

    /** 面板「对话」tab 的兜底：原生 Chat 渲染异常不白屏，也不影响画布。 */
    class ChatBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error) {
        diag.chatPhase = 'error'
        pushDiagError('chat-render', error)
      }

      render() {
        if (this.state.error === null) return this.props.children
        const message = this.state.error instanceof Error ? this.state.error.message : String(this.state.error)
        return h('div', { className: 'orch-cp-placeholder', 'data-orch-panel-state': 'error' },
          h('strong', { style: { color: 'var(--orch-red)' } }, '原生 Chat 渲染出错'),
          h('span', null, message),
          h('div', { style: { display: 'flex', gap: 8, marginTop: 4 } },
            h('button', {
              type: 'button',
              className: 'orch-btn',
              onClick: () => { this.setState({ error: null }) },
            }, '重试渲染'),
            h('button', {
              type: 'button',
              className: 'orch-btn',
              onClick: () => { this.props.onClose?.() },
            }, '关闭面板')))
      }
    }

    // ───────────────────────── 悬浮面板 ─────────────────────────

    /** createdAt（ms）→ 本地 `YYYY-MM-DD HH:mm`；非法值返回 null（UI 显示「未知」）。 */
    function formatDetailTimestamp(value) {
      if (!Number.isFinite(value)) return null
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return null
      const pad = (part) => String(part).padStart(2, '0')
      return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    /**
     * P2 计划审批面：只在 `sys:plan-approval-vN` 门禁节点、且项目 `awaiting-approval` 时
     * 渲染真实动作；其它节点保留只读说明。所有动作走 `POST /api/orchestrator/action`，
     * 带 `expectedVersion = project.planVersion`，成功后父层 refresh。
     *
     * @param {{node: object, plan: object|null, project: object|null, approval?: object|null, busy?: boolean,
     *   onApprove?: Function, onReject?: Function}} props
     */
    // 策略引擎风险标签的中文名（与 engine/policy.js 的 RISK_TAG_RULES 一一对应）。
    const RISK_TAG_LABELS = {
      'data-migration': '数据迁移',
      'external-side-effect': '外部副作用',
      destructive: '破坏性操作',
      permission: '权限/角色',
      security: '认证/鉴权',
      secrets: '密钥/凭证',
    }

    function PlanApproval({ node, plan, project, approval, escalation, nodes, onLocate, busy, onApprove, onReject, onRetry }) {
      const [reason, setReason] = React.useState('')
      const isPlanGate = node.system === true && typeof node.id === 'string' && /^sys:plan-approval-v\d+$/.test(node.id)
      const isSubApproval = node.system === true && typeof node.id === 'string' && /^sys:plan-approval-v\d+-sub-\d+$/.test(node.id)
      // 门禁 id 里的版本号：`sys:plan-approval-v3` → 3。只有「当前版本 + 仍在待审批 + 门禁
      // 未结束」才渲染批准/驳回；已结束（cancelled/done）或旧版本的门禁只显示结论，不再给按钮。
      const gateVersion = isPlanGate ? Number.parseInt(node.id.slice('sys:plan-approval-v'.length), 10) : NaN
      const currentVersion = project !== null && project !== undefined && Number.isInteger(project.planVersion) ? project.planVersion : null
      const isCurrentGate = isPlanGate && currentVersion !== null && gateVersion === currentVersion
      const gateOpen = node.status === 'awaiting-human'
      const awaiting = isCurrentGate && gateOpen && project.status === 'awaiting-approval'
      const isFinalReview = node.system === true && node.id === 'sys:plan-final-review'
      const awaitingFinalReview = project !== null && project !== undefined && project.status === 'awaiting-final-review'
      const needsHumanApproval = awaiting && approval !== null && approval !== undefined && approval.needsHuman?.approval === true
      // 没有审批员服务（旧宿主/未注入）时，人工仍是唯一路径；正常自动路径不显示按钮。
      const canHumanAct = awaiting && (needsHumanApproval || approval === null || approval === undefined || approval.available === false)
      const needsHumanFinal = isFinalReview && awaitingFinalReview && approval !== null && approval !== undefined && approval.needsHuman?.finalReview === true
      const finalReviewRunning = approval !== null && approval !== undefined && approval.inFlight === true && approval.stage === 'final-review'
      const summary = plan !== null && plan !== undefined && typeof plan === 'object' ? plan : null
      // 审批员子代理在审：项目仍是 awaiting-approval，但不需要用户动手，先把这个事实说清楚。
      const reviewing = awaiting && approvingGateIdOf(approval) === node.id
      const reviewingNote = reviewing
        ? h('div', {
          className: 'orch-note',
          'data-orch-approval': 'reviewing',
        }, `审批员（会话 ${typeof approval.sessionId === 'string' ? `${String(approval.sessionId).slice(0, 8)}…` : '—'}）正在审这份计划；`
          + '通过后进入终审，终审通过才开工；驳回会把理由回传规划代理重改。通常一两分钟内出结论。'
          + (Array.isArray(approval.chunks) && approval.chunks.length > 0 ? ` 本计划分片 ${String(approval.chunks.length)} 个，分片结果会汇总后再给审批结论。` : ''))
        : null
      if (isSubApproval) {
        const approved = node.status === 'done'
        const blocked = node.status === 'blocked'
        const running = node.status === 'running'
        const cancelled = node.status === 'cancelled'
        const reason = typeof node.lastFail === 'string' ? node.lastFail : ''
        const sessionId = typeof node.chatSessionId === 'string' ? node.chatSessionId : null
        const note = approved
          ? '本分片已通过；最终审批结论以父审批节点的汇总判断为准。'
          : blocked
            ? `本分片未通过：${reason === '' ? '未给出理由' : reason}`
            : cancelled
              ? '本分片所属计划版本已被新提交取代，不再参与审批。'
              : running
                ? '本分片正在审批；结论会汇总到父审批节点。'
                : '等待自动审批。'
        return h('div', {
          className: 'orch-approval',
          'data-orch-approval': 'sub-approval',
          'data-orch-approval-status': node.status,
        },
        h('div', { className: 'orch-approval-h' }, typeof node.name === 'string' && node.name !== '' ? node.name : '分片审批'),
        h('div', { className: 'orch-kv' },
          h('span', { className: 'k' }, '状态'), h('span', { className: 'v' }, approved ? '已通过' : blocked ? '未通过' : cancelled ? '已取消' : running ? '审批中' : '待审批'),
          h('span', { className: 'k' }, '父审批'), h('span', { className: 'v' }, typeof node.parentId === 'string' ? node.parentId : '—'),
          h('span', { className: 'k' }, '会话'), h('span', { className: 'v' }, sessionId === null ? '—' : `${sessionId.slice(0, 8)}…`)),
        h('div', { className: 'orch-note' }, note))
      }
      if (isFinalReview) {
        const approved = node.status === 'done'
        const blocked = node.status === 'blocked'
        const running = node.status === 'running' || finalReviewRunning
        const finalSession = approval !== null && approval !== undefined
          && approval.finalReview !== null && approval.finalReview !== undefined
          ? approval.finalReview.sessionId
          : (typeof node.chatSessionId === 'string' ? node.chatSessionId : null)
        const reasonText = typeof node.lastFail === 'string' ? node.lastFail : ''
        const note = approved
          ? '终审已通过，计划已生效。'
          : blocked
            ? `终审未通过：${reasonText === '' ? '未给出理由' : reasonText}`
            : running
              ? `终审进行中${typeof finalSession === 'string' ? `（会话 ${String(finalSession).slice(0, 8)}…）` : ''}；通过后计划自动生效。`
              : awaitingFinalReview
                ? '等待终审审批员；如终审不可用，可在下面人工批准/驳回。'
                : '审批通过后才会派发终审。'
        return h('div', {
          className: 'orch-approval',
          'data-orch-approval': 'final-review',
          'data-orch-approval-status': node.status,
        },
        h('div', { className: 'orch-approval-h' }, '计划终审'),
        h('div', { className: 'orch-kv' },
          h('span', { className: 'k' }, '状态'), h('span', { className: 'v' }, approved ? '已通过' : blocked ? '未通过' : running ? '终审中' : '待终审'),
          h('span', { className: 'k' }, '对应审批'), h('span', { className: 'v' }, typeof node.targetNodeId === 'string' ? node.targetNodeId : '—'),
          h('span', { className: 'k' }, '会话'), h('span', { className: 'v' }, typeof finalSession === 'string' ? `${String(finalSession).slice(0, 8)}…` : '—')),
        h('div', { className: 'orch-note' }, note),
        needsHumanFinal === true
          ? h('div', { className: 'orch-approval-actions' },
            h('input', {
              className: 'orch-approval-reason',
              type: 'text',
              value: reason,
              placeholder: '驳回理由（可选）',
              'aria-label': '驳回理由',
              onChange: (event) => { setReason(event.target.value) },
            }),
            h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'retry-final-review',
              disabled: busy === true,
              onClick: () => { if (typeof onRetry === 'function') onRetry('final') },
            }, '重试终审'),
            h('button', {
              type: 'button',
              className: 'orch-btn orch-btn-success',
              'data-orch-act': 'approve-final-review',
              disabled: busy === true,
              onClick: () => { if (typeof onApprove === 'function') onApprove('final') },
            }, busy === true ? '处理中…' : '批准终审'),
            h('button', {
              type: 'button',
              className: 'orch-btn orch-btn-danger',
              'data-orch-act': 'reject-final-review',
              disabled: busy === true,
              onClick: () => { if (typeof onReject === 'function') onReject(reason, 'final') },
            }, '驳回终审'))
          : (awaitingFinalReview === true && running !== true
            ? h('div', { className: 'orch-note' },
              '等待终审；如长时间无进展可重试。',
              h('button', {
                type: 'button',
                className: 'orch-btn',
                'data-orch-act': 'retry-final-review',
                disabled: busy === true,
                onClick: () => { if (typeof onRetry === 'function') onRetry('final') },
              }, '重试终审'))
            : null))
      }
      if (!awaiting) {
        // 已经结束的门禁：给结论，不给操作（用户点错「批准」会去批一个已关闭的版本）。
        if (isPlanGate && !gateOpen) {
          const approved = node.status === 'done'
          const verdict = approved
            ? (awaitingFinalReview ? '已通过，等待终审' : '已批准')
            : node.status === 'cancelled' ? '已驳回' : '已结束'
          const at = Number.isFinite(node.updatedAt) ? formatDetailTimestamp(node.updatedAt) : null
          const approvalRecord = approved && project !== null && project !== undefined && Array.isArray(project.planApprovals)
            ? project.planApprovals.find((item) => item !== null && typeof item === 'object' && item.version === gateVersion) ?? null
            : null
          const reasonText = approved
            ? (approvalRecord !== null && typeof approvalRecord.note === 'string' ? approvalRecord.note : '')
            : (typeof node.lastFail === 'string' ? node.lastFail : '')
          const byText = approved && approvalRecord !== null && typeof approvalRecord.by === 'string'
            ? (approvalRecord.by === 'agent' ? '审批员' : '人工')
            : null
          const superseded = !approved && currentVersion !== null && gateVersion < currentVersion
          return h('div', {
            className: 'orch-approval orch-approval-done',
            'data-orch-approval': 'result',
            'data-orch-approval-version': String(gateVersion),
            'data-orch-approval-verdict': approved ? 'approved' : 'rejected',
          },
          h('div', { className: 'orch-approval-h' }, `计划审批 v${String(gateVersion)} · ${verdict}`),
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, '结论'), h('span', { className: 'v' }, verdict),
            h('span', { className: 'k' }, '时间'), h('span', { className: 'v' }, at ?? '未知'),
            ...(byText !== null ? [h('span', { className: 'k' }, '审批者'), h('span', { className: 'v' }, byText)] : []),
            ...(reasonText !== ''
              ? [h('span', { className: 'k' }, approved ? '备注' : '驳回理由'), h('span', { className: 'v' }, reasonText)]
              : [])),
          h('div', { className: 'orch-note' },
            superseded
              ? `本门禁已被计划 v${String(currentVersion)} 的新审批取代，不再接受操作。`
              : awaitingFinalReview
                ? '审批已通过，计划将在终审通过后生效；到终审节点查看进度。'
                : '本门禁已结束，不再接受批准/驳回；新的 orch_plan 会生成新的审批门禁。'))
        }
        const note = !isPlanGate
          ? t('detail.approvalNote')
          : project !== null && project !== undefined && project.status === 'running' && Number.isInteger(project.approvedPlanVersion)
            ? `计划 v${String(project.approvedPlanVersion)} 已批准，项目运行中；新的 orch_plan 会生成新的审批门禁。`
            : project !== null && project !== undefined && project.status === 'planning'
              ? '当前没有待审批的计划；让主 agent 提交 orch_plan 后会出现新的审批节点。'
              : '当前没有待审批的计划。'
        return h('div', {
          className: 'orch-note',
          'data-orch-approval': 'idle',
          'data-orch-approval-note': 'true',
        }, note)
      }
      const planVersion = summary?.planVersion ?? project.planVersion
      // 「为什么这次没有自动通过」：策略升级（escalate 决策）和审批员复核驳回（lastFail）都要说清楚。
      const whyNotes = []
      if (escalation !== null && escalation !== undefined) {
        const riskClass = escalation.risk !== null && typeof escalation.risk === 'object' && typeof escalation.risk.class === 'string'
          ? escalation.risk.class
          : 'high'
        whyNotes.push(h('div', { className: 'orch-note', 'data-orch-approval-why': 'escalated' },
          `策略把本计划判为 ${riskClass} 风险，自动批准已升级为人工裁决：${typeof escalation.reason === 'string' && escalation.reason !== '' ? escalation.reason : '需人工确认'}`))
      }
      if (typeof node.lastFail === 'string' && node.lastFail !== '') {
        whyNotes.push(h('div', { className: 'orch-note', 'data-orch-approval-why': 'reviewer' }, `上次自动审批：${node.lastFail}`))
      }
      const checks = Array.isArray(summary?.checks) ? summary.checks : []
      const scopeUnion = Array.isArray(summary?.scopeUnion) ? summary.scopeUnion : []
      const firstWave = Array.isArray(summary?.firstWave) ? summary.firstWave : []
      const risks = Array.isArray(summary?.risks) ? summary.risks : []
      // 风险明细：把「high 风险」落到具体节点与命中文本上，人工才判断得了该不该批。
      const riskInfo = summary !== null && typeof summary.risk === 'object' && summary.risk !== null ? summary.risk : null
      const riskReasons = riskInfo !== null && Array.isArray(riskInfo.reasons) ? riskInfo.reasons : []
      const riskTags = riskInfo !== null && Array.isArray(riskInfo.tags) ? riskInfo.tags : []
      const nodeNameOf = (nodeId) => {
        if (typeof nodeId !== 'string' || nodeId === '') return '（项目级）'
        const hit = (Array.isArray(nodes) ? nodes : []).find((entry) => entry !== null && typeof entry === 'object' && entry.id === nodeId)
        return hit !== undefined && typeof hit.name === 'string' && hit.name !== '' ? hit.name : nodeId
      }
      // 风险标签语义 + 全计划兜底水平（后端 risk.tagMeta / risk.safeguards 给）。
      const riskTagMeta = riskInfo !== null && Array.isArray(riskInfo.tagMeta) ? riskInfo.tagMeta : []
      const riskSafeguards = riskInfo !== null && riskInfo.safeguards !== null && typeof riskInfo.safeguards === 'object'
        ? riskInfo.safeguards
        : null
      const RISK_LEVEL_ORDER = { critical: 0, high: 1, medium: 2, low: 3 }
      const riskGroups = []
      for (const item of riskReasons) {
        let group = riskGroups.find((entry) => entry.tag === item.tag)
        if (group === undefined) {
          group = { tag: item.tag, level: item.level, items: [] }
          riskGroups.push(group)
        }
        group.items.push(item)
      }
      riskGroups.sort((a, b) => (RISK_LEVEL_ORDER[a.level] ?? 3) - (RISK_LEVEL_ORDER[b.level] ?? 3))
      const RISK_CONTEXT_LABELS = { prod: '生产代码', test: '测试任务', doc: '文档任务' }
      const RISK_CONTEXT_ORDER = { prod: 0, test: 1, doc: 2 }
      for (const group of riskGroups) {
        group.items.sort((a, b) => (RISK_CONTEXT_ORDER[a.context] ?? 9) - (RISK_CONTEXT_ORDER[b.context] ?? 9))
      }
      const riskContextCounts = riskInfo !== null && riskInfo.contextCounts !== null && typeof riskInfo.contextCounts === 'object'
        ? riskInfo.contextCounts
        : null
      const metaOf = (tag) => riskTagMeta.find((entry) => entry !== null && typeof entry === 'object' && entry.tag === tag) ?? null
      const factLine = (item) => {
        const scope = Array.isArray(item.scope) ? item.scope : []
        const where = item.readOnly === true
          ? '只读任务（不改文件）'
          : scope.length === 0
            ? '未声明写范围'
            : `写入 ${String(scope.length)} 个路径：${scope.slice(0, 3).join('、')}${scope.length > 3 ? ' 等' : ''}`
        const impact = []
        if (Number.isFinite(item.downstream) && item.downstream > 0) impact.push(`下游 ${String(item.downstream)} 个节点依赖它`)
        if (Number.isFinite(item.upstream) && item.upstream > 0) impact.push(`上游 ${String(item.upstream)} 个`)
        return `${where}${impact.length > 0 ? ` · ${impact.join(' · ')}` : ''}`
      }
      const safeguardLine = (item) => {
        const checks = Number.isFinite(item.checks) ? item.checks : 0
        const acceptance = Number.isFinite(item.acceptance) ? item.acceptance : 0
        const commands = Array.isArray(item.acceptanceCommands) ? item.acceptanceCommands.length : 0
        const undo = Array.isArray(item.undoSignals) ? item.undoSignals : []
        const gap = checks === 0
        return {
          gap,
          text: `兜底：${gap ? '无节点级 checks' : `${String(checks)} 条节点级 checks`}；验收 ${String(acceptance)} 条${commands > 0 ? `（含 ${String(commands)} 条可执行命令）` : '（无可执行命令）'}`
            + (undo.length > 0 ? `；提到回滚/备份：${undo[0]}` : ''),
        }
      }
      const safeguardsNote = riskSafeguards === null
        ? null
        : h('div', {
          className: 'orch-note',
          'data-orch-risk-safeguards': riskSafeguards.leafChecks === 0 ? 'none' : 'some',
        }, `全计划 ${String(riskSafeguards.leaves ?? '?')} 个叶子，${String(riskSafeguards.leavesWithChecks ?? '?')} 个带节点级 checks（共 ${String(riskSafeguards.leafChecks ?? 0)} 条）`
          + (riskSafeguards.leafChecks === 0
            ? ' —— 合入门禁只能按节点状态判过，上面这些高风险任务没有任何机器可验证的检查，风险只能靠人工判断。'
            : ''))
      const riskBlock = riskReasons.length === 0 && riskTags.length === 0
        ? h('div', { className: 'orch-risk-sec' },
          h('div', { className: 'orch-dsec-h' }, '风险明细（策略引擎）'),
          h('div', { className: 'orch-note', 'data-orch-risk': 'none' }, '策略引擎未命中高风险标签（low/medium），无需人工复核风险项。'))
        : h('div', {
          className: 'orch-risk-sec',
          'data-orch-risk': riskInfo?.class ?? 'high',
        },
        h('div', { className: 'orch-dsec-h' }, '风险明细（策略引擎）'),
        h('div', { className: 'orch-note' },
          `按任务文本 / 写范围 / kind 做启发式命中（不等于已确认事故）：命中 ${riskTags.length === 0 ? '—' : riskTags.map((tag) => RISK_TAG_LABELS[tag] ?? tag).join('、')}。`
          + (riskContextCounts === null
            ? ''
            : ` 其中改生产代码 ${String(riskContextCounts.prod ?? 0)} 条、测试任务 ${String(riskContextCounts.test ?? 0)} 条、文档任务 ${String(riskContextCounts.doc ?? 0)} 条。`)
          + ' 下面每条给出「会出什么事 / 会动什么 / 有没有兜底」。'),
        safeguardsNote,
        h('div', { className: 'orch-risk-list' }, riskGroups.map((group) => {
          const meta = metaOf(group.tag)
          return h('div', { className: 'orch-risk-group', key: `risk-group:${group.tag}` },
            h('div', { className: 'orch-risk-why' },
              h('span', { className: 'orch-risk-tag' }, RISK_TAG_LABELS[group.tag] ?? String(group.tag)),
              h('span', null, meta !== null && typeof meta.why === 'string' && meta.why !== '' ? meta.why : '命中高风险规则。')),
            meta !== null && Array.isArray(meta.verify) && meta.verify.length > 0
              ? h('div', { className: 'orch-risk-verify' }, `人工核验：${meta.verify.join(' · ')}`)
              : null,
            group.items.map((item, index) => {
              const safeguard = safeguardLine(item)
              return h('div', {
                className: 'orch-risk-item',
                key: `risk:${group.tag}:${String(index)}`,
                'data-orch-risk-context': item.context ?? 'prod',
              },
                h('div', { className: 'orch-risk-item-head' },
                  h('button', {
                  type: 'button',
                  className: 'orch-risk-node',
                  'data-orch-act': 'locate-risk-node',
                  'data-orch-risk-node': item.nodeId ?? '',
                  title: item.nodeId === null || item.nodeId === undefined ? '项目级命中' : `定位 ${String(item.nodeId)}`,
                  onClick: () => {
                    if (typeof onLocate === 'function' && typeof item.nodeId === 'string' && item.nodeId !== '') onLocate(item.nodeId)
                  },
                }, nodeNameOf(item.nodeId)),
                  h('span', {
                    className: `orch-risk-context orch-risk-context-${item.context ?? 'prod'}`,
                  }, RISK_CONTEXT_LABELS[item.context ?? 'prod'] ?? '生产代码')),
                h('div', { className: 'orch-risk-facts' }, factLine(item)),
                h('div', {
                  className: safeguard.gap ? 'orch-risk-gap' : 'orch-risk-ok',
                }, safeguard.text),
                (() => {
                  const commands = [
                    ...(Array.isArray(item.checkCommands) ? item.checkCommands : []).map((command) => ({ kind: 'check', command })),
                    ...(Array.isArray(item.acceptanceCommands) ? item.acceptanceCommands : []).map((command) => ({ kind: 'acceptance', command })),
                  ].slice(0, 3)
                  return commands.length === 0
                    ? null
                    : h('div', { className: 'orch-risk-cmds' }, commands.map((entry, index) => h('div', {
                      className: 'orch-risk-cmd',
                      key: `cmd:${String(index)}`,
                    }, h('span', null, entry.kind === 'check' ? 'check' : '验收命令'), h('code', {
                      title: String(entry.command),
                    }, String(entry.command).length > 160 ? `${String(entry.command).slice(0, 160)}…` : String(entry.command)))))

                })(),
                h('div', { className: 'orch-risk-hit' }, `命中原文：${String(item.match ?? '')}`))
            }))
        })))
      return h('div', {
        className: 'orch-approval',
        'data-orch-approval': 'ready',
        'data-orch-approval-version': String(planVersion),
        ...(reviewing ? { 'data-orch-approval-reviewing': '1' } : {}),
      },
      h('div', { className: 'orch-approval-h' }, `计划审批 v${String(planVersion)}`),
      reviewingNote,
      ...whyNotes,
      h('div', { className: 'orch-kv' },
        h('span', { className: 'k' }, '节点'), h('span', { className: 'v' }, `${String(summary?.nodeCount ?? '?')} 个（叶子 ${String(summary?.leafCount ?? '?')}）`),
        h('span', { className: 'k' }, '首波'), h('span', { className: 'v' }, `${String(firstWave.length)} 个`),
        h('span', { className: 'k' }, '预算估算'), h('span', { className: 'v' }, `attempts ≈ ${String(summary?.attemptsEstimate ?? '?')} · token ≈ ${String(summary?.tokenEstimate ?? '?')}`)),
      h('div', { className: 'orch-dsec-h' }, 'checks（全量）'),
      checks.length === 0
        ? h('div', { className: 'orch-note' }, '没有节点级 checks；项目 checks 仍会在执行时生效。')
        : h('div', { className: 'orch-plan-checks' }, checks.slice(0, 20).map((check, index) => h('div', {
          className: 'orch-plan-check',
          key: `check:${String(index)}`,
        }, h('code', null, check.command === '' ? check.name : check.command), h('span', null, check.nodeId)))),
      h('div', { className: 'orch-dsec-h' }, '写范围并集'),
      scopeUnion.length === 0
        ? h('div', { className: 'orch-note' }, '无写范围（设计/审批类计划）')
        : h('div', { className: 'orch-scopelist' }, scopeUnion.slice(0, 20).map((scope, index) => h('code', { key: `scope:${String(index)}` }, scope))),
      h('div', { className: 'orch-dsec-h' }, '首波节点'),
      h('div', { className: 'orch-plan-wave' }, firstWave.length === 0
        ? h('div', { className: 'orch-note' }, '首波没有候选（检查依赖/空容器）')
        : firstWave.map((item, index) => h('div', { className: 'orch-plan-wave-item', key: `wave:${String(index)}` },
          h('span', null, item.title),
          h('code', null, item.cat === null || item.cat === undefined ? item.kind : `${item.kind} · ${item.cat}`)))),
      riskBlock,
      risks.length > 0 && riskReasons.length === 0
        ? h('div', { className: 'orch-plan-risk' }, risks.slice(0, 5).map((risk, index) => h('div', { key: `risk:${String(index)}` }, `⚠ ${String(risk)}`)))
        : null,
      canHumanAct === true
        ? h('div', { className: 'orch-approval-actions' },
          h('input', {
            className: 'orch-approval-reason',
            type: 'text',
            value: reason,
            placeholder: '驳回理由（可选）',
            'aria-label': '驳回理由',
            onChange: (event) => { setReason(event.target.value) },
          }),
          h('button', {
            type: 'button',
            className: 'orch-btn',
            'data-orch-act': 'retry-approval',
            disabled: busy === true,
            onClick: () => { if (typeof onRetry === 'function') onRetry('approval') },
          }, '重试审批'),
          h('button', {
            type: 'button',
            className: 'orch-btn orch-btn-success',
            'data-orch-act': 'approve-plan',
            disabled: busy === true,
            onClick: () => { if (typeof onApprove === 'function') onApprove('approval') },
          }, busy === true ? '处理中…' : '批准计划'),
          h('button', {
            type: 'button',
            className: 'orch-btn orch-btn-danger',
            'data-orch-act': 'reject-plan',
            disabled: busy === true,
            onClick: () => { if (typeof onReject === 'function') onReject(reason, 'approval') },
          }, '驳回'))
        : h('div', { className: 'orch-note' },
          approval !== null && approval !== undefined && approval.inFlight === true
            ? '自动审批进行中；需要人工时这里会出现批准/驳回。'
            : '等待自动审批；如长时间无进展可重试。',
          approval === null || approval === undefined || approval.inFlight !== true
            ? h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'retry-approval',
              disabled: busy === true,
              onClick: () => { if (typeof onRetry === 'function') onRetry('approval') },
            }, '重试审批')
            : null))
    }

    /**
     * 详情 tab（Task 7）：只读完整详情 + 唯一审批面占位（P2 接 `sys:plan-approval-v*`）。
     *
     * 数据来自 shared `buildDetailModel`（构建时内联，纯函数可测）；字段标题 / AX
     * 标签 / 空态文案全部走 `t()`。区块顺序：概览 → 意图 → 验收标准 → 写范围 → 依赖 →
     * 会话信息 → 最近执行/证据（P1 占位）→ 审批（`data-approval="placeholder"`）。
     *
     * @param {{node: object|null, nodes: Array<object>, edges: Array<object>, driverId: string|null,
     *   project?: object|null, plan?: object|null, approvalBusy?: boolean,
     *   onApprovePlan?: Function, onRejectPlan?: Function}} props
     */
    function NodeDetail({ node, nodes, edges, driverId, project, plan, approval, execution, proposals, approvalBusy, versions, onApprovePlan, onRejectPlan, onRetryPlan, onProposalAction, onGateAction, onRetryNode, onChangesetAction, onAuditAction, onEvidenceReplay, onLocateNode }) {
      // S6：版本快照与变更集 diff 展开（只读回看）。
      const [expandedVersion, setExpandedVersion] = React.useState(null)
      const [expandedChangeset, setExpandedChangeset] = React.useState(null)
      // 第三层验收：选中验收子节点时按需读取验收文档/截图（只读路由，不接受任意路径）。
      const acceptanceReviewId = node !== null && node !== undefined && typeof node.acceptanceOf === 'string' ? node.id : null
      const acceptanceProjectId = project !== null && project !== undefined && typeof project.id === 'string'
        ? project.id
        : (node !== null && node !== undefined && typeof node.projectId === 'string' ? node.projectId : '')
      const [acceptanceDoc, setAcceptanceDoc] = React.useState(null)
      const [acceptanceDocState, setAcceptanceDocState] = React.useState('idle')
      React.useEffect(() => {
        setAcceptanceDoc(null)
        setAcceptanceDocState('idle')
        if (acceptanceReviewId === null || acceptanceProjectId === '') return undefined
        let cancelled = false
        setAcceptanceDocState('loading')
        requestJson(
          `/api/orchestrator/acceptance?projectId=${encodeURIComponent(acceptanceProjectId)}&reviewId=${encodeURIComponent(acceptanceReviewId)}`,
          { method: 'GET', headers: { accept: 'application/json' } },
          30000,
        ).then((body) => {
          if (cancelled) return
          if (body !== null && body !== undefined && body.ok === true) {
            setAcceptanceDoc(body.data ?? null)
            setAcceptanceDocState('ready')
          } else {
            setAcceptanceDoc({ error: body ?? {} })
            setAcceptanceDocState('error')
          }
        }).catch(() => {
          if (!cancelled) {
            setAcceptanceDoc({ error: { code: 'network', message: 'network' } })
            setAcceptanceDocState('error')
          }
        })
        return () => { cancelled = true }
      }, [acceptanceReviewId, acceptanceProjectId, node?.status, node?.acceptanceVerdict, node?.acceptanceReviewedAt])
      const model = buildDetailModel(node, { nodes, edges, driverId, execution })
      const nodeProposals = proposals !== null && proposals !== undefined && Array.isArray(proposals.pending)
        ? proposals.pending.filter((item) => item.nodeId === model.id)
        : []
      // 影响门禁只认提议派生的 `sys:gate-<proposalId>`；计划审批门禁是
      // `sys:plan-approval-vN`，由下方「审批」块单独渲染（否则同一节点会渲染两组
      // 批准/驳回，且顶部那组走 decideGate 会报“门禁/提议不存在”）。
      const gatePending = node !== null && node !== undefined && node.kind === 'gate' && node.system === true
        && node.status === 'awaiting-human' && typeof node.id === 'string' && node.id.startsWith('sys:gate-')
      if (model === null) {
        return h(PanelPlaceholder, { title: t('detail.noNodeTitle'), detail: t('detail.noNodeText') })
      }
      const meta = kindMeta(model.kind)
      const status = statusMeta(model.status)
      // 审批进行中：节点在 store 里仍是 awaiting-human，详情要显示「自动审批中」而不是「待人工」。
      const approvingNode = node !== null && node !== undefined && approvingGateIdOf(approval) !== null
        && node.id === approvingGateIdOf(approval)
      const catLabel = node !== null && node !== undefined && typeof node.cat === 'string' ? CAT_LABELS[node.cat] : undefined
      const section = (titleKey, children) => h('div', {
        className: 'orch-dsec',
        'data-orch-detail-section': titleKey,
      },
      h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t(titleKey)),
      children)
      const subheading = (titleKey) => h('div', { className: 'orch-subh' }, t(titleKey))
      const dependencyBlock = (titleKey, items, emptyKey, edgeOf) => h('div', {
        className: 'orch-dsec',
        'data-orch-detail-section': titleKey,
      },
      subheading(titleKey),
      items.length === 0
        ? h('div', { className: 'orch-note' }, t(emptyKey))
        : h('div', { className: 'orch-dep' }, items.map((item, index) => h('div', {
          className: 'orch-dep-item',
          key: `${titleKey}:${item.id}:${String(index)}`,
        },
        h('span', null, item.name),
        h('code', null, edgeOf(item))))))
      const createdText = model.createdAt === null
        ? t('detail.unknown')
        : (formatDetailTimestamp(model.createdAt) ?? t('detail.unknown'))
      const shortHash = (value) => (typeof value === 'string' && value.length > 10 ? `${value.slice(0, 10)}…` : (typeof value === 'string' ? value : '—'))
      const staleReason = node !== null && node !== undefined && node.staleReason !== null && node.staleReason !== undefined
        ? node.staleReason
        : null
      const staleBlock = node !== null && node !== undefined && (node.status === 'stale' || staleReason !== null)
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'stale', 'data-orch-stale': '1' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.stale')),
          h('div', { className: 'orch-note' },
            staleReason === null ? '节点被标记过期，等待重新验证/重做。' : `${staleReason.code}${staleReason.message === '' ? '' : ` — ${staleReason.message}`}`),
          staleReason !== null && Number.isFinite(staleReason.at)
            ? h('div', { className: 'orch-note' }, formatDetailTimestamp(staleReason.at) ?? t('detail.unknown'))
            : null)
        : null
      const requirementIds = node !== null && node !== undefined && Array.isArray(node.requirementIds) ? node.requirementIds : []
      const requirementBlock = requirementIds.length === 0
        ? null
        : h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'requirements' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.requirements')),
          h('div', { className: 'orch-scopelist' }, requirementIds.map((id) => {
            // 只显示 R11/R12 无法分辨是哪个节点：把该需求点击后要定位的承载节点名一起展示。
            const target = locateRequirementTarget(nodes, id, model.id)
            const targetNode = target === null
              ? undefined
              : (Array.isArray(nodes) ? nodes : []).find((entry) => entry !== null && typeof entry === 'object' && entry.id === target)
            const targetName = targetNode !== undefined && typeof targetNode.name === 'string' ? targetNode.name.trim() : ''
            return h('button', {
              type: 'button',
              className: 'orch-req-tag',
              key: `req:${id}`,
              'data-orch-act': 'locate-requirement',
              'data-orch-requirement': id,
              title: targetName === '' ? `定位 ${id} 关联的节点` : `定位 ${id} 关联节点：${targetName}`,
              onClick: () => {
                if (target !== null && typeof onLocateNode === 'function') onLocateNode(target)
              },
            },
            h('span', { className: 'orch-req-id' }, id),
            targetName === '' ? null : h('span', { className: 'orch-req-name' }, targetName))
          })))
      const versionsData = versions !== null && versions !== undefined && typeof versions === 'object' ? versions : null
      const nodeEvidence = versionsData !== null && Array.isArray(versionsData.evidence)
        ? versionsData.evidence.filter((entry) => entry.nodeId === model.id)
        : []
      const evidenceChainBlock = nodeEvidence.length === 0
        ? null
        : h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'evidence-chain' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.evidenceChain')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            nodeEvidence.slice(0, 10).map((item) => h('div', {
              className: 'orch-note',
              key: `ev-chain:${item.evidenceId}`,
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
            },
            h('span', null,
              `${String(item.evidenceId)} · ${String(item.kind)} · ${item.status === 'valid' ? t('detail.evidenceValid') : (item.status === 'stale' ? t('detail.evidenceStale') : String(item.status))} · ${String(item.trustLevel ?? 'E1')} · ${shortHash(item.contentHash)}${Number.isFinite(item.capturedAt) ? ` · ${formatDetailTimestamp(item.capturedAt) ?? ''}` : ''}${Array.isArray(item.acceptanceIds) && item.acceptanceIds.length > 0 ? ` · ${String(item.acceptanceIds.length)} 验收项` : ''}`),
            h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'replay-evidence',
              onClick: () => { if (typeof onEvidenceReplay === 'function') onEvidenceReplay(item.evidenceId) },
            }, t('detail.evidenceReplay'))))))
      const versionListBlock = (title, items) => (items.length === 0 ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
        h('div', { className: 'orch-subh' }, title),
        items.map((entry, index) => h('div', { className: 'orch-note', key: `${title}:${String(index)}` }, entry))))
      const pendingChangesets = versionsData !== null && Array.isArray(versionsData.changesets)
        ? versionsData.changesets.filter((item) => item.status === 'pending-approval')
        : []
      const pendingChangesetRow = (item) => h('div', {
        className: 'orch-note',
        key: `pending-cs:${item.changesetId}`,
        style: { borderColor: 'var(--orch-amber, #d9a23b)', display: 'flex', flexDirection: 'column', gap: 4 },
      },
      h('div', null, `${String(item.changesetId)} · v${String(item.baseVersion)}→v${String(item.toVersion)} · 风险 ${String(item.risk?.class ?? 'low')} · ${String(item.counts?.updated ?? 0)} 更新 · ${String(item.changeClass ?? '')}`),
      (() => {
        const related = Array.isArray(versionsData?.decisions)
          ? versionsData.decisions.filter((decision) => decision.subjectHash === item.subjectHash)
          : []
        const requiredByRisk = item.risk?.class === 'critical' ? 2 : 1
        const required = related.reduce((max, decision) => Math.max(max, Number(decision.requiredApprovals) || 1), requiredByRisk)
        if (required <= 1) return null
        const approverIds = [...new Set(related
          .filter((decision) => decision.verdict === 'approve' && decision.status === 'active')
          .flatMap((decision) => (Array.isArray(decision.approvals) ? decision.approvals : []).map((vote) => vote.approverId))
          .filter((id) => typeof id === 'string' && id !== ''))]
        return h('div', { className: 'orch-note' }, `审批：${String(approverIds.length)}/${String(required)}（需 ${String(required)} 名独立审批者）`)
      })(),
      Array.isArray(item.invalidation?.stale) && item.invalidation.stale.length > 0
        ? h('div', { className: 'orch-note' }, `影响：${String(item.invalidation.stale.length)} 个节点失效`)
        : null,
      h('div', { style: { display: 'flex', gap: 6 } },
        h('button', { type: 'button', className: 'orch-btn orch-btn-success', 'data-orch-act': 'approve-changeset', onClick: () => { if (typeof onChangesetAction === 'function') onChangesetAction(item.changesetId, 'approve') } }, t('detail.approveApply')),
        h('button', { type: 'button', className: 'orch-btn orch-btn-danger', 'data-orch-act': 'reject-changeset', onClick: () => { if (typeof onChangesetAction === 'function') onChangesetAction(item.changesetId, 'reject') } }, t('detail.reject'))))
      const pendingChangesetBlock = node !== null && node !== undefined && node.kind === 'project' && pendingChangesets.length > 0
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'pending-changesets', 'data-orch-changeset': 'pending' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.pendingChangesets')),
          pendingChangesets.map(pendingChangesetRow))
        : null
      const mergesBlock = node !== null && node !== undefined && node.kind === 'project' && versionsData !== null
        && Array.isArray(versionsData.merges) && versionsData.merges.length > 0
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'merges' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.merges')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            versionsData.merges.map((item) => h('div', { className: 'orch-note', key: `merge:${String(item.mergeId)}` },
              `${String(item.nodeId)} · ${String(item.status)}${item.queuedAt === null || item.queuedAt === undefined ? '' : ' · 延迟队列'} · ${String((item.files ?? []).length)} 文件`
              + `${item.integration?.projectChecks > 0 ? ` · 集成 ${String(item.integration.projectChecks)}` : ''}`
              + `${Array.isArray(item.conflicts) && item.conflicts.length > 0 ? ` · 冲突 ${String(item.conflicts.length)}` : ''}`
              + `${Array.isArray(item.integration?.driftedNodes) && item.integration.driftedNodes.length > 0 ? ` · 漂移 ${String(item.integration.driftedNodes.length)}` : ''}`
              + `${Number.isFinite(item.finishedAt) ? ` · ${formatDetailTimestamp(item.finishedAt) ?? ''}` : ''}`))))
        : null
      const locksBlock = node !== null && node !== undefined && node.kind === 'project' && versionsData !== null
        && Array.isArray(versionsData.locks) && versionsData.locks.length > 0
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'locks' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.locks')),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            versionsData.locks.map((item) => h('div', { className: 'orch-note', key: `lock:${String(item.nodeId)}` },
              `${String(item.nodeId)} · ${String((item.files ?? []).length)} 文件 · tree v${String(item.treeVersion ?? '?')}`
              + `${Number.isFinite(item.updatedAt) ? ` · ${formatDetailTimestamp(item.updatedAt) ?? ''}` : ''}`))))
        : null
      const securityData = versionsData !== null && versionsData !== undefined ? versionsData.security : null
      const securityBlock = node !== null && node !== undefined && node.kind === 'project' && securityData !== null && securityData !== undefined
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'security' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.security')),
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, t('detail.securityRisk')),
            h('span', { className: 'v' }, String(securityData.riskLevel ?? 'low')),
            h('span', { className: 'k' }, t('detail.securityScope')),
            h('span', { className: 'v' }, `${String(Math.round((Number(securityData.scopeCoverage) || 0) * 100))}%`),
            h('span', { className: 'k' }, t('detail.securityUnsafe')),
            h('span', { className: 'v' }, String((securityData.unsafeChecks ?? []).length)),
            h('span', { className: 'k' }, t('detail.securityUnscoped')),
            h('span', { className: 'v' }, String((securityData.unscopedWritable ?? []).length))),
          h('div', { className: 'orch-note' },
            `隔离：${securityData.settings?.isolateWorktrees === true ? '开' : '关'} · 合并队列：${securityData.settings?.mergeQueue === true ? '开' : '关'} · 质量门禁：${securityData.settings?.qualityGate === true ? '开' : '关'}`
            + `${securityData.settings?.allowDangerousChecks === true ? ' · 危险命令放行：开' : ''}`),
          h('div', { className: 'orch-note' }, `安全清单：${securityData.checklistOk === true ? '通过' : '未通过'}`),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
            (Array.isArray(securityData.checklist) ? securityData.checklist : []).map((item) => h('div', { className: 'orch-note', key: `sec-check:${String(item.id)}` },
              `${item.ok === true ? '✓' : '✗'} ${String(item.id)} · ${String(item.detail ?? '')}`))),
          (Array.isArray(securityData.unsafeChecks) ? securityData.unsafeChecks : []).slice(0, 5).map((item) => h('div', { className: 'orch-note', key: `unsafe:${String(item.checkId ?? '')}:${String(item.nodeId ?? '')}` },
            `${String(item.nodeId ?? '项目级')} · ${String(item.checkId ?? '')} · ${item.blocked === true ? '已拦截' : '警告'} · ${(item.findings ?? []).map((finding) => finding.reason).join('；')}`)),
          (Array.isArray(securityData.recommendations) && securityData.recommendations.length > 0)
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
              h('div', { className: 'orch-subh' }, t('detail.securityAdvice')),
              securityData.recommendations.map((text, index) => h('div', { className: 'orch-note', key: `sec-advice:${String(index)}` }, text)))
            : null)
        : null
      const auditData = versionsData !== null && versionsData !== undefined ? versionsData.audit : null
      const auditReviewRows = versionsData !== null && versionsData !== undefined && Array.isArray(versionsData.auditReviews) ? versionsData.auditReviews : []
      const blindReviewRows = versionsData !== null && versionsData !== undefined && Array.isArray(versionsData.blindReviews) ? versionsData.blindReviews : []
      const auditBlock = node !== null && node !== undefined && node.kind === 'project' && auditData !== null && auditData !== undefined
        && ((auditData.pending ?? 0) > 0 || auditReviewRows.length > 0 || blindReviewRows.length > 0)
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'audit' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.audit')),
          h('div', { className: 'orch-note' },
            `${t('detail.auditPending')}：${String(auditData.pending ?? 0)} · ${t('detail.auditReviewed')}：${String(auditData.reviewed ?? 0)}`
            + `${(auditData.rejected ?? 0) > 0 ? `（误放 ${String(auditData.rejected)}）` : ''}`),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            (Array.isArray(auditData.pendingItems) ? auditData.pendingItems : []).map((item) => h('div', {
              className: 'orch-note',
              key: `audit-pending:${String(item.decisionId)}`,
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderColor: 'var(--orch-amber, #d9a23b)' },
            },
            h('span', null, `${String(item.decisionId)} · ${String(item.risk ?? 'low')} · bucket ${String(item.bucket ?? '?')}`),
            h('span', { style: { display: 'flex', gap: 6 } },
              h('button', { type: 'button', className: 'orch-btn orch-btn-success', 'data-orch-act': 'approve-audit', onClick: () => { if (typeof onAuditAction === 'function') onAuditAction(item.decisionId, 'approve') } }, t('detail.auditApprove')),
              h('button', { type: 'button', className: 'orch-btn orch-btn-danger', 'data-orch-act': 'reject-audit', onClick: () => { if (typeof onAuditAction === 'function') onAuditAction(item.decisionId, 'reject') } }, t('detail.auditReject'))))),
            auditReviewRows.map((item) => h('div', { className: 'orch-note', key: `audit-review:${String(item.decisionId)}` },
              `复核 · ${String(item.verdict)} · ${String(item.targetDecisionId ?? '')}${item.reason ? ` · ${String(item.reason).slice(0, 60)}` : ''}`)),
            blindReviewRows.map((item) => h('div', { className: 'orch-note', key: `blind-review:${String(item.decisionId)}` },
              `${t('detail.auditBlind')} · ${String(item.verdict)} · ${String(item.nodeId ?? '')}${item.reason ? ` · ${String(item.reason).slice(0, 60)}` : ''}`))))
        : null
      const qualityBlock = node !== null && node !== undefined && node.kind === 'project' && versionsData !== null && versionsData.quality !== null && versionsData.quality !== undefined
        ? (() => {
          const quality = versionsData.quality
          const labelOf = {
            'evidence-coverage': '证据覆盖',
            'stale-evidence-rate': '失效证据率',
            'audit-reject-rate': '抽样误放率',
            'integration-failure-rate': '集成失败率',
          }
          const pct = (value) => `${String(Math.round((Number(value) || 0) * 100))}%`
          return h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'quality' },
            h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.quality')),
            h('div', { className: 'orch-note' }, `门禁：${quality.ok === true ? t('detail.qualityPass') : t('detail.qualityFail')}`),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
              (Array.isArray(quality.gates) ? quality.gates : []).map((gate) => h('div', { className: 'orch-note', key: `quality:${String(gate.id)}` },
                `${labelOf[gate.id] ?? String(gate.id)}：${pct(gate.actual)} ${gate.ok === true ? '✓' : '✗'}（阈值 ${gate.direction === 'min' ? '≥' : '≤'} ${pct(gate.threshold)}）`))),
            h('div', { className: 'orch-note' },
              `${t('detail.qualityMissRate')}：${pct(quality.metrics?.missRate)} · ${t('detail.qualityImpactRecall')}：${pct(quality.metrics?.impactRecall)} · ${t('detail.qualityConfidence')}：${pct(quality.metrics?.autoAcceptanceConfidence)}`))
        })()
        : null
      const versionsBlock = node !== null && node !== undefined && node.kind === 'project' && versionsData !== null
        && ((versionsData.treeVersions ?? []).length > 0 || (versionsData.changesets ?? []).length > 0)
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'versions', 'data-orch-versions': '1' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.versions')),
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, t('detail.currentTree')),
            h('span', { className: 'v' }, versionsData.current?.treeVersion === null || versionsData.current?.treeVersion === undefined
              ? t('detail.unknown')
              : `v${String(versionsData.current.treeVersion.version)} · ${shortHash(versionsData.current.treeVersion.hash)} · ${versionsData.current.treeVersion.approval === null || versionsData.current.treeVersion.approval === undefined ? t('detail.unapproved') : t('detail.approved')}`),
            h('span', { className: 'k' }, t('detail.evidenceCount')),
            h('span', { className: 'v' }, versionsData.evidence === null || versionsData.evidence === undefined
              ? '0'
              : `${String(versionsData.evidence.length)} · ${t('detail.evidenceValid')} ${String(versionsData.evidence.filter((entry) => entry.status === 'valid').length)}`),
            h('span', { className: 'k' }, t('hub.done')),
            h('span', { className: 'v' }, versionsData.progress === null || versionsData.progress === undefined
              ? t('detail.unknown')
              : `${String(Math.round((versionsData.progress.ratio ?? 0) * 100))}%${versionsData.progress.legacy === true ? '（按状态）' : ''}${versionsData.progress.staleEvidence > 0 ? ` · ${String(versionsData.progress.staleEvidence)} 条失效证据` : ''}`)),
          (versionsData.treeVersions ?? []).length === 0 ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            h('div', { className: 'orch-subh' }, t('detail.treeVersions')),
            (versionsData.treeVersions ?? []).map((item) => h('div', { className: 'orch-note', key: `axis:v${String(item.version)}` },
              h('button', {
                type: 'button',
                className: 'orch-btn',
                'data-orch-act': 'version-snapshot',
                'aria-expanded': expandedVersion === item.version ? 'true' : 'false',
                style: { width: '100%', textAlign: 'left' },
                onClick: () => setExpandedVersion(expandedVersion === item.version ? null : item.version),
              }, `v${String(item.version)} · ${shortHash(item.hash)} · ${item.approval === null || item.approval === undefined ? t('detail.unapproved') : t('detail.approved')} · ${String(item.nodeCount ?? '?')} 节点`),
              expandedVersion === item.version
                ? h('div', { className: 'orch-note', 'data-orch-version-snapshot': String(item.version) },
                  `${t('detail.versionSnapshot')}：${(Array.isArray(item.nodes) ? item.nodes : []).map((n) => `${String(n.name || n.id)}(${String(n.status ?? '')})`).join('、').slice(0, 300) || '—'}`)
                : null))),
          (versionsData.changesets ?? []).length === 0 ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            h('div', { className: 'orch-subh' }, t('detail.changesets')),
            (versionsData.changesets ?? []).map((item) => h('div', { className: 'orch-note', key: `cs-axis:${String(item.changesetId)}` },
              h('button', {
                type: 'button',
                className: 'orch-btn',
                'data-orch-act': 'changeset-diff',
                'aria-expanded': expandedChangeset === item.changesetId ? 'true' : 'false',
                style: { width: '100%', textAlign: 'left' },
                onClick: () => setExpandedChangeset(expandedChangeset === item.changesetId ? null : item.changesetId),
              }, `${String(item.changesetId)} · ${String(item.status)} · v${String(item.baseVersion)}→v${String(item.toVersion)} · ${String(item.counts?.updated ?? 0)} 更新 · 风险 ${String(item.risk?.class ?? 'low')}`),
              expandedChangeset === item.changesetId
                ? h('div', { className: 'orch-note', 'data-orch-changeset-diff': String(item.changesetId) },
                  `${t('detail.changesetOps')}：${(Array.isArray(item.ops) ? item.ops : []).map((op) => `${String(op.op)} ${String(op.nodeId ?? '')}`).join('、') || '—'}`
                  + `${item.progress !== null && item.progress !== undefined ? ` · 进度 ${String(Math.round((item.progress.before ?? 0) * 100))}%→${String(Math.round((item.progress.after ?? 0) * 100))}%` : ''}`
                  + `${Array.isArray(item.invalidation?.stale) && item.invalidation.stale.length > 0 ? ` · 需重开 ${String(item.invalidation.stale.length)}` : ''}`)
                : null))),
          versionListBlock(t('detail.decisions'), (versionsData.decisions ?? []).map((item) => `${String(item.decisionId)} · ${String(item.verdict)} · ${String(item.approver?.kind ?? '?')} · ${String(item.status)}${typeof item.consumedBy === 'string' && item.consumedBy !== '' ? ` · ${item.consumedBy}` : ''}`)),
          versionListBlock(t('detail.requirementsList'), (versionsData.requirements ?? []).map((item) => `${String(item.requirementId)} · ${String(item.status)} · ${String(item.statement).slice(0, 60)} · ${String((item.nodes ?? []).length)} 节点`)))
        : null
      // 第三层验收：任务看状态/历史，验收子节点看核对项/结论/文档/截图。
      const acceptanceStatusText = (value) => {
        if (value === 'passed') return t('detail.acceptancePassed')
        if (value === 'rejected') return t('detail.acceptanceRejected')
        if (value === 'pending') return t('detail.acceptancePending')
        return t('detail.unknown')
      }
      const acceptanceReviews = (Array.isArray(nodes) ? nodes : [])
        .filter((entry) => entry !== null && typeof entry === 'object' && entry.acceptanceOf === model.id)
        .sort((a, b) => (a.acceptanceRound ?? 0) - (b.acceptanceRound ?? 0))
      const acceptanceFeedback = node !== null && node !== undefined && node.acceptanceFeedback !== null
        && typeof node.acceptanceFeedback === 'object' ? node.acceptanceFeedback : null
      const taskAcceptanceBlock = model.kind === 'task'
        && ((node !== null && node !== undefined && typeof node.acceptanceStatus === 'string') || acceptanceReviews.length > 0)
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'acceptance', 'data-orch-acceptance-status': String(node?.acceptanceStatus ?? '') },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, t('detail.acceptanceReview')),
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, t('detail.acceptanceStatus')),
            h('span', { className: 'v' }, acceptanceStatusText(node?.acceptanceStatus)),
            h('span', { className: 'k' }, t('detail.acceptanceRound')),
            h('span', { className: 'v' }, Number.isInteger(node?.acceptanceRound) ? String(node.acceptanceRound) : t('detail.unknown'))),
          acceptanceFeedback !== null && Array.isArray(acceptanceFeedback.issues) && acceptanceFeedback.issues.length > 0
            ? h('div', { className: 'orch-note', 'data-orch-acceptance-feedback': '1' },
              `${t('detail.acceptanceFeedback')}：${acceptanceFeedback.issues.slice(0, 6).join('；')}`)
            : null,
          acceptanceReviews.length === 0
            ? h('div', { className: 'orch-note' }, t('detail.acceptanceEmpty'))
            : h('div', { className: 'orch-acc-list' }, acceptanceReviews.map((review) => h('button', {
              type: 'button',
              className: 'orch-acc-row',
              key: `acc-review:${String(review.id)}`,
              'data-orch-acceptance-review': review.id,
              onClick: () => { if (typeof onLocateNode === 'function') onLocateNode(review.id) },
            },
            h('span', { className: 'orch-acc-row-round' }, `第 ${String(review.acceptanceRound ?? '?')} 轮`),
            h('span', { className: 'orch-acc-row-status' }, `${String(statusMeta(review.status).label)}${review.acceptanceVerdict === 'pass' ? ' · ✓' : review.acceptanceVerdict === 'reject' ? ' · ✗' : ''}`),
            h('span', { className: 'orch-acc-row-doc' }, review.acceptanceDocPath ?? t('detail.acceptanceDocMissing'))))),
          h('div', { className: 'orch-note' }, `${t('detail.acceptanceHistory')}：${String(acceptanceReviews.length)} 轮`))
        : null
      const reviewChecklist = node !== null && node !== undefined && Array.isArray(node.acceptanceChecklist) ? node.acceptanceChecklist : []
      const acceptanceTargetNode = node !== null && node !== undefined && typeof node.acceptanceOf === 'string'
        ? (Array.isArray(nodes) ? nodes : []).find((entry) => entry !== null && typeof entry === 'object' && entry.id === node.acceptanceOf) ?? null
        : null
      const reviewResultMap = new Map((Array.isArray(node?.acceptanceResults) ? node.acceptanceResults : []).map((item) => [item.id, item]))
      const docReady = acceptanceDocState === 'ready' && acceptanceDoc !== null && typeof acceptanceDoc === 'object'
      const docResultMap = docReady && Array.isArray(acceptanceDoc.results)
        ? new Map(acceptanceDoc.results.map((item) => [item.id, item]))
        : reviewResultMap
      const acceptanceReviewBlock = node !== null && node !== undefined && typeof node.acceptanceOf === 'string'
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'acceptance-review', 'data-orch-acceptance-review': node.id },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, `${t('detail.acceptanceReview')} · ${t('detail.acceptanceRound')} ${String(node.acceptanceRound ?? '?')}`),
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, t('detail.acceptanceTarget')),
            h('span', { className: 'v' }, acceptanceTargetNode !== null && typeof acceptanceTargetNode.name === 'string' && acceptanceTargetNode.name !== '' ? acceptanceTargetNode.name : node.acceptanceOf),
            h('span', { className: 'k' }, t('detail.acceptanceStatus')),
            h('span', { className: 'v' }, acceptanceStatusText(node.acceptanceVerdict === 'pass' ? 'passed' : node.acceptanceVerdict === 'reject' ? 'rejected' : 'pending')),
            h('span', { className: 'k' }, t('detail.acceptanceDoc')),
            h('span', { className: 'v' }, node.acceptanceDocPath ?? t('detail.acceptanceDocMissing'))),
          reviewChecklist.length === 0
            ? null
            // 用户 2026-12-07：404 面板里三列表格会被「整条核对命令」的最大内容宽度撑爆，
            // ID/状态两列被挤成一字一行、整表横向溢出。核对项改成一列卡片：
            // 头行（结论 + 核对项 id + 结论文案）+ 核对项全文 + 实测备注，整行跟面板同宽。
            : h('div', { className: 'orch-acc-checks', 'data-orch-acceptance-checklist': String(reviewChecklist.length) },
              h('div', { className: 'orch-subh' }, t('detail.acceptanceChecklist')),
              reviewChecklist.map((item) => {
                const result = docResultMap.get(item.id) ?? null
                const tone = result === null ? 'pending' : (result.ok === true ? 'pass' : 'fail')
                const verdict = result === null
                  ? t('detail.acceptanceCheckPending')
                  : (result.ok === true ? t('detail.acceptanceCheckPass') : t('detail.acceptanceCheckFail'))
                return h('div', {
                  key: `acc-check:${String(item.id)}`,
                  className: 'orch-acc-check',
                  'data-orch-acc-check': String(item.id),
                  'data-tone': tone,
                },
                h('div', { className: 'orch-acc-check-head' },
                  h('span', { className: 'orch-acc-check-mark', 'aria-hidden': 'true' }, result === null ? '—' : (result.ok === true ? '✓' : '✗')),
                  h('code', { className: 'orch-acc-check-id' }, String(item.id)),
                  h('span', { className: 'orch-acc-check-verdict' }, verdict)),
                h('div', { className: 'orch-acc-check-text' }, item.text),
                result !== null && typeof result.note === 'string' && result.note !== ''
                  ? h('div', { className: 'orch-acc-check-note' }, result.note)
                  : null)
              })),
          Array.isArray(node.acceptanceIssues) && node.acceptanceIssues.length > 0
            ? h('div', { className: 'orch-note', 'data-orch-acceptance-issues': '1' },
              `${t('detail.acceptanceIssues')}：${node.acceptanceIssues.slice(0, 8).join('；')}`)
            : null,
          h('div', { className: 'orch-subh' }, t('detail.acceptanceDoc')),
          acceptanceDocState === 'loading'
            ? h('div', { className: 'orch-note' }, t('detail.acceptanceDocLoading'))
            : acceptanceDocState === 'error'
              ? h('div', { className: 'orch-note' },
                acceptanceDoc?.error?.code === 'doc-missing'
                  ? t('detail.acceptanceDocMissing')
                  : `${t('detail.acceptanceDocFailed')}${acceptanceDoc?.error?.message ? `：${String(acceptanceDoc.error.message)}` : ''}`)
              : docReady
                ? h('div', { className: 'orch-acc-doc-wrap' },
                  h('pre', { className: 'orch-acc-doc' }, String(acceptanceDoc.doc ?? '')),
                  Array.isArray(acceptanceDoc.screenshots) && acceptanceDoc.screenshots.length > 0
                    ? h('div', { className: 'orch-acc-shots' }, acceptanceDoc.screenshots.map((shot) => h('img', {
                      key: `acc-shot:${String(shot.path)}`,
                      src: `data:${String(shot.mime)};base64,${String(shot.base64)}`,
                      alt: String(shot.path),
                      title: String(shot.path),
                    })))
                    : null)
                : h('div', { className: 'orch-note' }, t('detail.acceptanceDocMissing')))
        : null
      return h('div', {
        className: 'orch-detail',
        'data-orch-detail': 'full',
        'data-orch-detail-node': model.id,
      },
      section('detail.overview', h('div', { className: 'orch-kv' },
        h('span', { className: 'k' }, t('detail.name')), h('span', { className: 'v' }, model.name),
        h('span', { className: 'k' }, t('detail.kind')), h('span', { className: 'v' }, `${meta.label}${catLabel === undefined ? '' : ` · ${catLabel}`}（${model.kind}）`),
        h('span', { className: 'k' }, t('detail.status')), h('span', { className: 'v', 'data-orch-status': approvingNode ? 'approving' : model.status }, approvingNode ? '自动审批中' : status.label),
        h('span', { className: 'k' }, t('detail.executor')), h('span', { className: 'v' }, model.executor === '' ? t('detail.executorUnset') : model.executor),
        h('span', { className: 'k' }, t('detail.level')), h('span', { className: 'v' }, `L${String(model.level)}`),
        h('span', { className: 'k' }, t('detail.system')), h('span', { className: 'v' }, model.system ? t('detail.systemYes') : t('detail.systemNo')),
        h('span', { className: 'k' }, t('detail.specVersion')), h('span', { className: 'v' }, `v${String(node !== null && node !== undefined && Number.isInteger(node.version) ? node.version : 1)}`),
        h('span', { className: 'k' }, t('detail.createdAt')), h('span', { className: 'v' }, createdText))),
      staleBlock,
      requirementBlock,
      section('detail.intent', model.intent === ''
        ? h('div', { className: 'orch-note' }, t('detail.intentEmpty'))
        : h('div', { className: 'orch-tag' }, model.intent)),
      section('detail.acceptance', model.acceptance.length === 0
        ? h('div', { className: 'orch-note' }, t('detail.acceptanceEmpty'))
        : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          model.acceptance.map((item, index) => h('div', { className: 'orch-check', key: `accept:${String(index)}` },
            h('span', {
              className: 'b',
              'data-orch-check': item.done ? 'done' : 'unverified',
              'aria-hidden': 'true',
            }, item.done ? '✓' : '—'),
            h('span', { className: 'orch-sr-only' }, t(item.done ? 'detail.acceptanceDone' : 'detail.acceptanceUnverified')),
            h('span', { className: 'orch-check-text' }, item.text))))),
      taskAcceptanceBlock,
      acceptanceReviewBlock,
      section('detail.scope', model.scope.length === 0
        ? h('div', { className: 'orch-note' }, t('detail.scopeEmpty'))
        : h('div', { className: 'orch-scopelist' },
          model.scope.map((item, index) => h('code', { key: `scope:${String(index)}` }, item)))),
      section('detail.dependencies', h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        dependencyBlock('detail.upstream', model.dependencies.upstream, 'detail.noUpstream', (item) => `${item.id} → ${model.id}`),
        dependencyBlock('detail.downstream', model.dependencies.downstream, 'detail.noDownstream', (item) => `${model.id} → ${item.id}`))),
      section('detail.session', h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
        model.session.hasSession
          ? h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, t('detail.sessionNode')), h('span', { className: 'v' }, h('code', { className: 'orch-session-id' }, model.session.node)),
            h('span', { className: 'k' }, t('detail.sessionParent')), h('span', { className: 'v' }, model.session.parent === null ? t('detail.unknown') : h('code', { className: 'orch-session-id' }, model.session.parent)),
            h('span', { className: 'k' }, t('detail.sessionDriver')), h('span', { className: 'v' }, model.session.driver === null ? t('detail.unknown') : h('code', { className: 'orch-session-id' }, model.session.driver)))
          : h('div', { className: 'orch-note' }, t('detail.sessionNone')),
        h('div', { className: 'orch-kv' },
          h('span', { className: 'k' }, t('detail.sessionPinned')), h('span', { className: 'v' }, model.session.sandboxPinned ? t('detail.sessionPinnedYes') : t('detail.sessionPinnedNo'))))),
      section('detail.attempts', model.attempts.available && model.attempts.items.length > 0
        ? h('div', { 'data-orch-attempts': 'available', className: 'orch-attempts' },
          model.attempts.items.map((item) => {
            const stop = item.stopReason === '' ? '进行中' : item.stopReason
            const tone = stop === 'completed' ? 'green' : (stop === 'failed' || stop === 'error' ? 'red' : 'slate')
            const ended = item.endedAt === null ? null : formatDetailTimestamp(item.endedAt)
            const meta = [
              item.correctionRounds > 0 ? `continuation 轮次 ${String(item.correctionRounds)}` : '',
              ended === null ? '' : `结束 ${ended}`,
            ].filter((text) => text !== '').join(' · ')
            return h('div', {
              className: 'orch-attempt',
              key: `attempt:${String(item.attemptNo ?? '?')}`,
              'data-orch-attempt': String(item.attemptNo ?? ''),
            },
            h('div', { className: 'orch-attempt-head' },
              h('span', { className: 'orch-attempt-no' }, `#${String(item.attemptNo ?? '?')}`),
              h('span', { className: `orch-chip orch-chip-${tone}` }, stop),
              item.trigger === '' ? null : h('span', { className: 'orch-attempt-trigger' }, `触发 ${item.trigger}`)),
            item.failure === null
              ? null
              : h('div', { className: 'orch-attempt-fail' },
                `失败：${item.failure.code}${item.failure.message === '' ? '' : ` — ${item.failure.message}`}`),
            meta === '' ? null : h('div', { className: 'orch-attempt-meta' }, meta),
            item.resultSummary === '' ? null : h('div', { className: 'orch-attempt-summary' }, item.resultSummary))
          }),
          h('div', { className: 'orch-attempts-count' }, `共 ${String(model.attempts.count)} 次 attempt`))
        : h('div', { className: 'orch-note', 'data-orch-attempts': 'empty' }, t('detail.attemptsEmpty'))),
      section('detail.evidence', model.evidence.available && model.evidence.latest !== null
        ? h('div', { 'data-orch-evidence': 'available', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, '改动文件'),
            h('span', { className: 'v' }, String(Array.isArray(model.evidence.latest.files) ? model.evidence.latest.files.length : 0)),
            h('span', { className: 'k' }, '删除'),
            h('span', { className: 'v' }, String(Array.isArray(model.evidence.latest.deleted) ? model.evidence.latest.deleted.length : 0)),
            h('span', { className: 'k' }, '范围外'),
            h('span', { className: 'v' }, String(Array.isArray(model.evidence.latest.outOfScope) ? model.evidence.latest.outOfScope.length : 0))),
          Array.isArray(model.evidence.latest.files) && model.evidence.latest.files.length > 0
            ? h('div', { className: 'orch-scopelist' }, model.evidence.latest.files.slice(0, 8).map((file, index) => h('code', { key: `ev-file:${String(index)}` }, file)))
            : null,
          Array.isArray(model.evidence.latest.checks) && model.evidence.latest.checks.length > 0
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
              model.evidence.latest.checks.slice(0, 8).map((check, index) => h('div', { className: 'orch-check', key: `ev-check:${String(index)}`, 'data-orch-check': check.ok === true ? 'done' : 'unverified' },
                h('span', { className: 'b', 'aria-hidden': 'true' }, check.ok === true ? '✓' : '✗'),
                h('span', null, `${String(check.id ?? check.name ?? 'check')}${check.exitCode === null || check.exitCode === undefined ? '' : ` (exit ${String(check.exitCode)})`}${check.timedOut === true ? ' · timeout' : ''}`))))
            : null)
        : h('div', { className: 'orch-note', 'data-orch-evidence': 'empty' }, t('detail.evidenceEmpty'))),
      evidenceChainBlock,
      model.budget !== null
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'budget' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, '预算'),
          h('div', { className: 'orch-kv' },
            h('span', { className: 'k' }, 'attempts'),
            h('span', { className: 'v' }, `${String(model.budget.used?.attemptsBudgetCounted ?? 0)} / ${String(model.budget.limits?.attempts ?? '?')}`),
            h('span', { className: 'k' }, 'tokens'),
            h('span', { className: 'v' }, `${String((model.budget.used?.tokensIn ?? 0) + (model.budget.used?.tokensOut ?? 0))} / ${String(model.budget.limits?.tokens ?? '?')}`),
            h('span', { className: 'k' }, 'activeMs'),
            h('span', { className: 'v' }, `${String(model.budget.used?.activeMs ?? 0)} ms`),
            h('span', { className: 'k' }, 'dayTokens'),
            h('span', { className: 'v' }, `${String(model.budget.used?.dayTokensUsed ?? 0)} / ${String(model.budget.limits?.dayTokens ?? '?')}`)))
        : null,
      node !== null && node !== undefined && model.status === 'blocked'
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'retry', 'data-orch-retry': 'blocked' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, '受阻'),
          h('div', { className: 'orch-note' }, node.blockedReason !== null && node.blockedReason !== undefined && typeof node.blockedReason.message === 'string'
            ? node.blockedReason.message
            : '节点受阻，可人工重试。'),
          h('div', { style: { display: 'flex', gap: 6 } },
            h('button', { type: 'button', className: 'orch-btn', 'data-orch-act': 'retry-node', onClick: () => { if (typeof onRetryNode === 'function') onRetryNode(model.id) } }, '重试')))
        : null,
      nodeProposals.length > 0
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'proposals', 'data-orch-proposals': 'pending' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, `待确认变更（${nodeProposals.length}）`),
          nodeProposals.map((item) => h('div', {
            className: 'orch-note',
            key: `proposal:${item.proposalId}`,
            'data-orch-proposal': item.proposalId,
            style: { borderColor: 'var(--orch-amber, #d9a23b)', display: 'flex', flexDirection: 'column', gap: 4 },
          },
          h('div', null, `影响面 · ${item.changeClass} · ${item.status}`),
          item.rationale === '' ? null : h('div', null, item.rationale),
          h('div', { style: { display: 'flex', gap: 6 } },
            h('button', { type: 'button', className: 'orch-btn orch-btn-success', 'data-orch-act': 'approve-proposal', onClick: () => { if (typeof onProposalAction === 'function') onProposalAction(item.proposalId, 'approve') } }, '批准'),
            h('button', { type: 'button', className: 'orch-btn orch-btn-danger', 'data-orch-act': 'reject-proposal', onClick: () => { if (typeof onProposalAction === 'function') onProposalAction(item.proposalId, 'reject') } }, '驳回'),
            h('button', { type: 'button', className: 'orch-btn', 'data-orch-act': 'snooze-proposal', onClick: () => { if (typeof onProposalAction === 'function') onProposalAction(item.proposalId, 'snooze') } }, '稍后')))))
        : null,
      gatePending
        ? h('div', { className: 'orch-dsec', 'data-orch-detail-section': 'gate', 'data-orch-gate': 'pending' },
          h('div', { className: 'orch-dsec-h', role: 'heading', 'aria-level': 3 }, '影响门禁等待确认'),
          h('div', { className: 'orch-note' }, '批准后受影响分支将解阻并标记 stale 重排。'),
          h('div', { style: { display: 'flex', gap: 6 } },
            h('button', { type: 'button', className: 'orch-btn orch-btn-success', 'data-orch-act': 'approve-gate', onClick: () => { if (typeof onGateAction === 'function') onGateAction(model.id, 'approve') } }, '批准'),
            h('button', { type: 'button', className: 'orch-btn orch-btn-danger', 'data-orch-act': 'reject-gate', onClick: () => { if (typeof onGateAction === 'function') onGateAction(model.id, 'reject') } }, '驳回')))
        : null,
      versionsBlock,
      securityBlock,
      auditBlock,
      qualityBlock,
      mergesBlock,
      locksBlock,
      pendingChangesetBlock,
      section('detail.approval', h(PlanApproval, {
        node,
        plan,
        project,
        approval,
        // 当前计划的 escalate 决策：审批卡用它解释「为什么这次不自动通过」。
        nodes,
        onLocate: onLocateNode,
        escalation: Array.isArray(versionsData?.decisions)
          ? versionsData.decisions.find((item) => item !== null && typeof item === 'object'
            && item.kind === 'plan' && item.verdict === 'escalate' && item.status === 'active') ?? null
          : null,
        busy: approvalBusy === true,
        onApprove: onApprovePlan,
        onReject: onRejectPlan,
        onRetry: onRetryPlan,
      })))
    }

    /**
     * 悬浮对话面板（原型 `.chatpanel`）。收起/关闭都只加隐藏 class；区别是关闭会把
     * 「对话」tab 体 unmount（→ release），收起保持 mounted。
     */
    function ChatPanel(props) {
      const {
        panel, panelHidden, selectedNode, nodes, edges, driverId, project, plan, approval, execution, proposals, approvalBusy, inlineChat, versions,
        projectChatSessionId,
        target, nativeTarget, opening, error,
        sessions: sessionsService, SessionProvider, renderFactorySlot, panelRef,
        onSetTab, onCollapse, onOpenChat, onApprovePlan, onRejectPlan, onRetryPlan, onProposalAction, onGateAction, onRetryNode, onChangesetAction, onAuditAction, onEvidenceReplay, onLocateNode,
      } = props
      const noSelection = panel.selectedNodeId === null
      const meta = selectedNode === null ? DEFAULT_KIND_META : kindMeta(selectedNode.kind)
      const status = selectedNode === null ? null : statusMeta(selectedNode.status)
      const title = selectedNode === null ? '未选择节点' : selectedNode.name
      // v0.5：去掉 L0–L4 层级字样（深度只是布局，不是语义）；显示 kind + 执行者。
      const catLabel = selectedNode !== null && typeof selectedNode.cat === 'string' ? CAT_LABELS[selectedNode.cat] : undefined
      const subline = selectedNode === null
        ? 'Lattice · 画布'
        : `${meta.label}${catLabel === undefined ? '' : ` · ${catLabel}`} · ${selectedNode.executor === '' || selectedNode.executor === undefined ? 'worker' : selectedNode.executor}`
      // 审批进行中（审批员子代理在审）不是「等你决定」：同一门禁节点在 state 里仍是
      // awaiting-human，靠 `approval.inFlight` + planVersion 换成「自动审批中」。
      const approvingGateId = approvingGateIdOf(approval)
      const approving = selectedNode !== null && approvingGateId !== null && selectedNode.id === approvingGateId
      const reminder = selectedNode === null
        ? null
        : approving
          ? {
            tone: 'approving',
            text: `审批员正在审计划 v${String(Number.isInteger(approval.planVersion) ? approval.planVersion : project?.planVersion ?? '?')}`
              + `${typeof approval.sessionId === 'string' ? `（会话 ${String(approval.sessionId).slice(0, 8)}…）` : ''}；`
              + '出结论后自动继续 —— 驳回会把理由回传给规划代理，通过则直接开工。也可以现在直接批准/驳回覆盖。',
          }
          : selectedNode.status === 'awaiting-human'
            ? { tone: 'awaiting-human', text: `${typeof selectedNode.waitFor === 'string' && selectedNode.waitFor !== '' ? selectedNode.waitFor : '需要你的决定'}。引擎已暂停此节点，处理后才继续。` }
            : selectedNode.stalled === true
              ? { tone: 'stalled', text: '已停滞 20 分钟：会话仍在运行但无活动。可等待、看对话，或让阶段会话决定继续/延长/重试。' }
              : null

      // 隐藏面板（收起 / 关闭后仍 mounted）不能被 Tab / 读屏访问。宿主所有 client-ui 包的
      // react peerDeps 是 ^18.2.0，React 18 里 `inert` 作为字符串属性透传（`inert=''`）；
      // 这里再用 ref 兜底 setAttribute，避免 React 19 把空字符串当 false 时失效。
      React.useEffect(() => {
        const root = panelRef === null || panelRef === undefined ? null : panelRef.current
        if (root === null) return
        if (panelHidden) root.setAttribute('inert', '')
        else root.removeAttribute('inert')
      }, [panelHidden, panelRef])

      // 权限选择器隐藏：原生 Chat composer 的 `conversation.input.permission` 触发
      // 对子会话无效（权限由编排台 pin），命中 `isPermissionTriggerLabel` 的
      // `button[aria-label]` 一律隐藏并打标记；聊天内容异步渲染，用 MutationObserver 跟进。
      React.useEffect(() => {
        const root = panelRef === null || panelRef === undefined ? null : panelRef.current
        if (root === null) return undefined
        const applyHiding = () => {
          for (const node of root.querySelectorAll('button[aria-label]')) {
            const label = node.getAttribute('aria-label')
            if (!isPermissionTriggerLabel(label)) continue
            if (node.getAttribute('data-orch-permission-trigger') === 'hidden') continue
            node.setAttribute('data-orch-permission-trigger', 'hidden')
            node.setAttribute('hidden', '')
            node.setAttribute('tabindex', '-1')
            node.style.display = 'none'
          }
          diag.permissionTriggersHidden = root.querySelectorAll('[data-orch-permission-trigger="hidden"]').length
        }
        applyHiding()
        if (typeof MutationObserver !== 'function') return undefined
        const observer = new MutationObserver(() => { applyHiding() })
        observer.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['aria-label'],
        })
        return () => {
          observer.disconnect()
          diag.permissionTriggersHidden = 0
        }
      }, [panelRef])

      // tabs（role=tablist + role=tab）：没有选中时 tabs 禁用；方向键/Home/End 在
      // 两个 tab 间移动并切换（roving tabindex：只有当前 tab 进 Tab 顺序）。
      const tabOrder = ['chat', 'detail']
      const focusTabButton = (tab) => {
        const root = panelRef === null || panelRef === undefined ? null : panelRef.current
        const button = root === null ? null : root.querySelector(`[data-tab="${tab}"]`)
        if (button !== null && typeof button.focus === 'function') {
          try {
            button.focus()
          } catch {
            /* 忽略焦点异常 */
          }
        }
      }
      const onTabsKeyDown = (event) => {
        if (noSelection) return
        const current = tabOrder.indexOf(panel.tab)
        if (current === -1) return
        let next = null
        if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
          next = tabOrder[(current - 1 + tabOrder.length) % tabOrder.length]
        } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
          next = tabOrder[(current + 1) % tabOrder.length]
        } else if (event.key === 'Home') {
          next = tabOrder[0]
        } else if (event.key === 'End') {
          next = tabOrder[tabOrder.length - 1]
        }
        if (next === null) return
        event.preventDefault()
        onSetTab(next)
        focusTabButton(next)
      }

      const tabButton = (tab, label) => h('button', {
        type: 'button',
        role: 'tab',
        id: `orch-tab-${tab}`,
        className: `orch-cptab${panel.tab === tab ? ' on' : ''}`,
        'data-tab': tab,
        'aria-selected': panel.tab === tab ? 'true' : 'false',
        'aria-controls': `orch-tabpanel-${tab}`,
        // roving tabindex：只有当前 tab 在 Tab 顺序里，其余用方向键到达。
        tabIndex: panel.tab === tab ? 0 : -1,
        disabled: noSelection,
        onClick: () => { if (!noSelection) onSetTab(tab) },
      }, label)

      // 「对话」tab 体：open 时始终 mounted（切到详情 tab 也保持 mounted，不 release）；
      // 头部「关闭」= collapse 时 `open` 仍为 true，因此对话体保持 mounted（只加隐藏 class）
      // ——release 只发生在换节点 / 退出主面板（unmount）。
      const isProjectNode = selectedNode !== null && selectedNode.kind === 'project'
      let chatBody = null
      if (!noSelection && panel.open) {
        let inner
        if (isProjectNode) {
          // 项目节点 = 项目主控会话（普通会话，直接按 SessionId retain；不建子代理）。
          inner = typeof projectChatSessionId === 'string' && projectChatSessionId !== ''
            ? h(ChatBoundary, {
              key: `plain\u0000${projectChatSessionId}`,
              onClose: onCollapse,
            }, h(PanelChatBody, {
              plainSessionId: projectChatSessionId,
              sessions: sessionsService,
              SessionProvider,
              renderFactorySlot,
            }))
            : h(PanelPlaceholder, {
              title: '项目主控会话还没有创建',
              detail: '点「生成计划」后，项目在主控会话里拆解任务，这里会显示该会话。',
            })
        } else if (opening === panel.selectedNodeId) {
          inner = h(PanelPlaceholder, {
            title: '正在打开节点会话…',
            detail: '宿主正在创建/唤醒节点会话（等首轮，最长约 90s）。',
          })
        } else if (error !== null) {
          inner = h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, flex: 1, justifyContent: 'center' } },
            h(PanelPlaceholder, { title: '节点会话打开失败', detail: error, danger: true }),
            h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'retry-open',
              onClick: () => { onOpenChat() },
            }, svgIcon('refresh', 12), '重试'))
        } else if (target === null && nativeTarget !== null && nativeTarget !== undefined) {
          inner = h(PanelPlaceholder, {
            title: t('panel.nativeOpenedTitle'),
            detail: t('panel.nativeOpenedText'),
          })
          inner = h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, flex: 1, justifyContent: 'center' } },
            inner,
            h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'reopen-native-chat',
              onClick: () => { onOpenChat() },
            }, svgIcon('chat', 13), t('panel.reopenNative')))
        } else if (target !== null) {
          inner = h(ChatBoundary, {
            key: `${target.parentSessionId}\u0000${target.childSessionId}`,
            // 错误兜底里的「关闭面板」同样只是收起（不释放会话）。
            onClose: onCollapse,
          }, h(PanelChatBody, {
            parentSessionId: target.parentSessionId,
            childSessionId: target.childSessionId,
            sessions: sessionsService,
            SessionProvider,
            renderFactorySlot,
          }))
        } else {
          // 文案与「打开节点会话」作为一组居中（按钮紧贴文案下方，不再被 placeholder 的
          // flex:1 撑到面板底部）。
          inner = h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, flex: 1, justifyContent: 'center', textAlign: 'center' } },
            h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 } },
              h(PanelPlaceholder, {
                title: '这个节点还没有打开对话',
                detail: '点「打开节点会话」，在悬浮窗内与节点子代理对话（原生 DSH Chat）。',
              }),
              h('button', {
                type: 'button',
                className: 'orch-btn',
                'data-orch-act': 'open-chat',
                onClick: () => { onOpenChat() },
              }, svgIcon('chat', 13), '打开节点会话')))
        }
        chatBody = h('div', {
          className: 'orch-cp-chat',
          role: 'tabpanel',
          id: 'orch-tabpanel-chat',
          'aria-labelledby': 'orch-tab-chat',
          // 非当前 tab 用 display:none（同时移出 AX 树），保持 mounted（不 release 会话）。
          style: { display: panel.tab === 'chat' ? 'flex' : 'none' },
        }, inner)
      }

      const detailBody = !noSelection && panel.open && panel.tab === 'detail'
        ? h('div', {
          className: 'orch-cp-body',
          role: 'tabpanel',
          id: 'orch-tabpanel-detail',
          'aria-labelledby': 'orch-tab-detail',
        }, h(NodeDetail, { node: selectedNode, nodes, edges, driverId, project, plan, approval, execution, proposals, approvalBusy, versions, onApprovePlan, onRejectPlan, onRetryPlan, onProposalAction, onGateAction, onRetryNode, onChangesetAction, onAuditAction, onEvidenceReplay, onLocateNode }))
        : null

      return h('section', {
        id: 'orch-chat-panel',
        ref: panelRef,
        tabIndex: -1,
        inert: panelHidden ? '' : undefined,
        className: `orch-panel${noSelection ? ' orch-no-selection' : ''}${panelHidden ? ' orch-hidden' : ''}`,
        'data-orch-panel': 'chat',
        'data-native-chat': 'true',
        'data-hidden': panelHidden ? 'true' : 'false',
        'data-no-selection': noSelection ? 'true' : 'false',
        'data-panel-tab': panel.tab,
        role: 'region',
        'aria-label': t('panel.region'),
        'aria-hidden': panelHidden ? 'true' : 'false',
      },
      h('div', { className: 'orch-cp-head' },
        h('span', {
          className: 'orch-kindicon',
          'data-orch-kind': selectedNode === null ? '' : selectedNode.kind,
          style: {
            background: `var(--orch-${meta.tone}-soft)`,
            color: `var(--orch-${meta.tone})`,
          },
        }, svgIcon(meta.icon, 14)),
        h('div', { className: 'orch-cp-title' },
          h('h3', { title }, title),
          h('div', { className: 'orch-cp-sub' },
            h('span', { 'data-orch-node-sub': 'true' }, subline),
            // 用户 2026-12-03：头部「权限固定」chip 移除；会话权限仍由宿主 pin 住。
            status === null
              ? null
              : h('span', {
                className: `orch-chip orch-chip-${approving ? 'warn' : status.tone}`,
                'data-orch-status': approving ? 'approving' : selectedNode.status,
              }, approving ? '自动审批中' : status.label))),
        // 用户 2026-12-03：「原生 Chat」徽标移除（面板体仍由宿主渲染，见 section 的 data-native-chat）。
        // 用户 2026-11-18 明确语义：头部只保留**一个**「关闭」icon，点击 = 缩小（collapse）——
        // 面板隐藏到右下角 FAB，不释放会话（对话 tab 保持 mounted）；有选中/无选中一致。
        // 只有离开编排台主面板（返回对话 / Esc 级联到顶层）才 unmount 面板并 release。
        h('button', {
          type: 'button',
          className: 'orch-cp-btn',
          'data-orch-act': 'collapse',
          title: '关闭面板（收起，右下角 FAB 可恢复）',
          'aria-label': '关闭面板（收起）',
          onClick: onCollapse,
        }, svgIcon('close', 14))),
      h('div', {
        className: 'orch-cp-tabs',
        role: 'tablist',
        'aria-label': t('panel.tabList'),
        onKeyDown: onTabsKeyDown,
      },
        tabButton('chat', t('panel.tab.chat')),
        tabButton('detail', t('panel.tab.detail'))),
      // v0.5：选中节点待人工 / 停滞时的面板强提醒（不在头部按钮区，不破坏「头部唯一关闭」）
      reminder === null
        ? null
        : h('div', {
          className: 'orch-cp-alert',
          role: 'alert',
          'data-tone': reminder.tone === 'stalled' || reminder.tone === 'approving' ? 'warn' : 'danger',
          'data-orch-reminder': reminder.tone,
        },
        h('span', { className: 'a-ic', 'aria-hidden': 'true' }, reminder.tone === 'approving' ? '…' : '!'),
        h('div', { className: 'a-text' }, h('b', null, reminder.tone === 'approving' ? '自动审批中' : reminder.tone === 'awaiting-human' ? '待人工处理' : '已停滞'), '：', reminder.text),
        h('button', {
          type: 'button',
          className: 'a-act',
          'data-orch-act': 'reminder-go',
          onClick: () => { onSetTab('detail') },
        }, reminder.tone === 'awaiting-human' ? '去处理' : '看详情')),
      noSelection
        ? h('div', { className: 'orch-cp-body' },
          h(PanelPlaceholder, {
            title: t('panel.noSelectionTitle'),
            detail: t('panel.noSelectionText'),
          }))
        : chatBody,
      detailBody)
    }

    /** 收起/关闭后出现的 FAB（原型 `.chatfab`）。 */
    function ChatFab({ visible, expanded, buttonRef, onExpand, alert }) {
      return h('button', {
        ref: buttonRef,
        className: `orch-fab${visible ? ' show' : ''}`,
        'data-orch-panel': 'fab',
        type: 'button',
        title: '打开对话面板（O）',
        'aria-label': '打开对话面板（O）',
        'aria-controls': 'orch-chat-panel',
        'aria-expanded': expanded ? 'true' : 'false',
        onClick: onExpand,
      }, svgIcon('chat', 20),
      h('span', { className: 'orch-fab-dot', 'aria-hidden': 'true', 'data-alert': alert === true ? 'true' : undefined }))
    }

    /* ───────────────────────── 文件链接预览（面板模式下宿主的右侧栏不可用）───────────────────────── */

    /*
     * 真机 2026-12-07：编排台是 `main` 一级面板，面板占用主列时宿主
     * `ui-sidebar-right` 把「在屏会话」置空（`show(activePanelId === null ? … : undefined)`），
     * 于是 `ctx.sidebarRight.openResource()` 的写路径在 `require()` 里抛
     * `sidebarRight: no session surface is mounted` —— 聊天里点任何文件链接都弹「无法打开文件」，
     * 和 subagent / 路径 / 权限都无关。
     *
     * 这里包一层 `openResource`：**只**捕获这一条错误，把 `dsh-resource://file/…` 地址转成
     * 面板内预览（`GET /api/orchestrator/file` 读文件）。其它错误原样抛给宿主；面板没挂载时
     * 桥保持透明（opener 为 null），面板外的行为完全不变。
     */

    /**
     * 桥本体在 `src/shared/file-link.js`（`createFilePreviewBridge`）：纯逻辑可单测，
     * client 只负责「服务就绪时 install」与「面板挂载时 arm」。
     */
    const filePreviewBridge = createFilePreviewBridge()

    /** 字节数（面板内预览的元信息，不参与任何判定）。 */
    function formatFileBytes(value) {
      const bytes = Number(value)
      if (!Number.isFinite(bytes) || bytes < 0) return ''
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
      return `${(bytes / 1024 / 1024).toFixed(1)} MB`
    }

    /** 文本页：每行一个 div（行号 + 内容），目标行高亮（`data-target`）。 */
    function FilePreviewTextPage({ data, line }) {
      const rows = String(data.text ?? '').split('\n')
      // 文件以换行结尾时 split 多出一个空串：保留行号语义，但不渲染这条空行。
      if (rows.length > 1 && rows[rows.length - 1] === '') rows.pop()
      const offset = Number.isInteger(data.offset) && data.offset > 0 ? data.offset : 1
      return h('div', { className: 'orch-file-code' }, rows.map((row, index) => {
        const number = offset + index
        return h('div', {
          key: number,
          className: 'orch-file-line',
          'data-orch-line': number,
          'data-target': line !== null && number === line ? 'true' : undefined,
        },
        h('span', { className: 'ln', 'aria-hidden': 'true' }, String(number)),
        h('span', { className: 'lc' }, row === '' ? ' ' : row))
      }))
    }

    /**
     * 面板内文件预览弹窗：文本一页 / 图片一张；读不到时给静态原因。
     *
     * @param {{request: {path: string, line: number | null, sessionId: string | null, cwd: string | null} | null, onClose: () => void}} props
     */
    function FilePreviewModal({ request, onClose }) {
      const [state, setState] = React.useState({ phase: 'loading' })
      const bodyRef = React.useRef(null)
      const line = request === null ? null : request.line
      const key = request === null ? '' : `${request.path}\u0000${line ?? ''}\u0000${request.sessionId ?? ''}`
      React.useEffect(() => {
        if (request === null) return undefined
        const params = new URLSearchParams({ path: request.path })
        if (request.sessionId !== null) params.set('sessionId', request.sessionId)
        if (request.cwd !== null && request.cwd !== undefined && request.cwd !== '') params.set('cwd', request.cwd)
        if (line !== null) params.set('line', String(line))
        let cancelled = false
        setState({ phase: 'loading' })
        requestJson(`${API.file}?${params.toString()}`, { method: 'GET', headers: { accept: 'application/json' } })
          .then((body) => {
            if (cancelled) return
            if (body === null || typeof body !== 'object' || body.ok !== true) {
              setState({ phase: 'error', message: errorText(body) })
              return
            }
            setState({ phase: 'ready', data: body.data })
          })
          .catch(() => {
            if (!cancelled) setState({ phase: 'error', message: 'network: 预览请求失败' })
          })
        return () => { cancelled = true }
      }, [key])
      // 有行号时把目标行滚到视口中间（openFile(path, {line}) 的语义）。
      React.useEffect(() => {
        if (line === null || state.phase !== 'ready') return
        const root = bodyRef.current
        if (root === null || root === undefined || typeof root.querySelector !== 'function') return
        const target = root.querySelector(`[data-orch-line="${line}"]`)
        if (target !== null && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center' })
      }, [state, line])
      const data = state.phase === 'ready' ? state.data : null
      const name = request === null ? '' : (fileNameOf(request.path) === '' ? request.path : fileNameOf(request.path))
      const meta = data === null
        ? null
        : data.kind === 'image'
          ? `${data.mime} · ${formatFileBytes(data.bytes)}`
          : `${data.totalLines} 行 · ${formatFileBytes(data.bytes)}`
      const note = data === null
        ? null
        : data.kind === 'text' && data.truncated === true
          ? `只显示第 ${data.offset}–${data.offset + data.lines - 1} 行（共 ${data.totalLines} 行）· ${formatFileBytes(data.bytes)}`
          : line === null ? null : `定位到第 ${line} 行`
      return h('div', {
        className: 'orch-modal-backdrop',
        'data-orch-modal': 'file-preview',
        onClick: (event) => { if (event.target === event.currentTarget) onClose() },
      },
      h('div', {
        className: 'orch-modal orch-file-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': `文件预览：${name}`,
      },
      h('div', { className: 'orch-file-head' },
        h('div', { className: 'orch-file-title' },
          h('strong', { 'data-orch-file-name': 'true' }, name),
          h('code', { className: 'orch-file-path', title: request === null ? '' : request.path }, request === null ? '' : request.path)),
        meta === null ? null : h('span', { className: 'orch-file-meta' }, meta),
        h('button', {
          type: 'button',
          className: 'orch-cp-btn',
          'data-orch-act': 'close-file-preview',
          title: '关闭预览',
          'aria-label': '关闭预览',
          onClick: onClose,
        }, svgIcon('close', 14))),
      h('div', { className: 'orch-file-body', ref: bodyRef },
        state.phase === 'loading'
          ? h('div', { className: 'orch-file-placeholder', 'data-orch-file-state': 'loading' }, '正在读取…')
          : state.phase === 'error'
            ? h('div', { className: 'orch-file-placeholder', 'data-orch-file-state': 'error', 'data-tone': 'danger' }, state.message)
            : data.kind === 'image'
              ? h('img', { className: 'orch-file-image', src: `data:${data.mime};base64,${data.base64}`, alt: name })
              : h(FilePreviewTextPage, { data, line })),
      note === null ? null : h('div', { className: 'orch-file-note', 'data-orch-file-note': 'true' }, note)))
    }

    /* ───────────────────────── Task 6b：原型画布（Shadow DOM 直接复用原型 stage/CSS/JS）───────────────────────── */

    /*
     * 用户反馈：Task 6 自绘画布与原型差距大、180% 放大文字模糊。根因是自绘实现给 `#world`
     * 加了 `will-change:transform`：浏览器把图层按 100% 栅格化后整体 scale，文字必然发虚。
     * 这里改成**直接把原型 v0.4 的 stage 标记 + CSS + 画布脚本搬进 Shadow DOM**：
     *   - CSS：`docs/superpowers/mocks/orchestrator-ui.html` 的 `<style>` 原样拷贝，只做
     *     `:root → :host`、`html[data-theme="dark"] → :host([data-theme="dark"])`，色板用原型字面值；
     *     删除 DSH 外壳（`.app/.side/.main/...`）与右侧对话面板（`.chatpanel/.chatfab/.cp-*`，
     *     面板仍由 Task 5 的 React 层渲染）；**不含任何 will-change / translateZ**；
     *   - 标记：`#viewport/#world/#worldInside/#edges/#orchHumanBanner/#nodes` + project-card（含 ?）+
     *     topbar-right（搜索/筛选/返回对话/网格/关联线/折叠展开/主题/刷新）+ zoombar + minimap +
     *     legend + hint + 右键菜单 `#ctxMenu` + 快捷键浮层 `#shortcuts` + `#overlayNotice`；
     *   - JS：原型 `render/computeLayout/edges/select/relations/applyView/fitAll/minimap/
     *     filter/search/collapse/zoom/pan` 搬进 `createPrototypeCanvas(shadowRoot, data)`，
     *     数据换成 host `state` 适配后的原型节点形状，回调桥接父层（选中/对话/详情/空白/
     *     返回对话/刷新）。
     */

    const PROTOTYPE_CANVAS_CSS = `/* 原型 v0.4 画布 CSS（docs/superpowers/mocks/orchestrator-ui.html）原样搬入 shadow root：
   :root → :host，html[data-theme="dark"] → :host([data-theme="dark"])；已删除 DSH 外壳与右侧
   对话面板（面板由 Task 5 的 React 层渲染）。
   刻意不写 will-change:transform：原型没有，加了会让 #world 按 100% 栅格化后整体放大 → 文字模糊。 */
/* 原型 v0.4 字面色板（docs/superpowers/mocks/orchestrator-ui.html 的 :root / html[data-theme="dark"]）：
   画布 token 直接取原型字面值，**不再映射 --dsw-alias-***（DSH 主题的 brand/state 色与原型不同，
   曾导致选中 outline 变琥珀、项目卡按钮/图例/卡片整体偏色）。宿主暗色只决定用哪一套。 */
:host{
  --bg:#ffffff; --bg-app:#f6f6f4; --bg-side:#f2f2ef; --bg-canvas:#fafaf8;
  --card:#ffffff; --card-hover:#ffffff; --border:#e7e7e2; --border-strong:#d9d9d3;
  --text:#1d1e20; --text-2:#5f6368; --text-3:#6b7178;
  --accent:#4d6bfe; --accent-soft:#eef1ff;
  --green:#1f9d55; --green-soft:#e9f7ef;
  --amber:#8a4f08; --amber-solid:#a3630a; --amber-soft:#fdf3e2;
  --red:#d64545; --red-solid:#cf3d3d; --red-soft:#fdecec;
  --violet:#7b61ff; --violet-soft:#f1eeff;
  --slate:#64748b; --slate-soft:#eef1f5; --blue-soft:#eaf0ff;
  --shadow-card:0 1px 2px rgba(16,24,40,.06), 0 6px 16px rgba(16,24,40,.06);
  --shadow-panel:0 8px 16px rgba(16,24,40,.06), 0 24px 48px rgba(16,24,40,.10);
  --shadow-float:0 2px 6px rgba(16,24,40,.06), 0 12px 28px rgba(16,24,40,.10);
  --mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  --font:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  position:absolute;inset:0;display:flex;min-width:0;min-height:0;overflow:hidden;
  color:var(--text);background:var(--bg-canvas);font-family:var(--font);font-size:16px;line-height:normal;
  -webkit-font-smoothing:antialiased;
  /* Task 6e（macOS Desktop 命中区域）：页头 [data-window-drag] 的拖动区不按绘制层级裁剪，
     会盖住画布顶部按钮。shadow 宿主/浮层/卡片/按钮全部显式 no-drag；主面板根另有
     [data-window-drag-exclude]（ui-web base.css 的官方排除机制）。 */
  -webkit-app-region:no-drag;
}
/* 原型 html[data-theme="dark"] 深色块（宿主主题切换后由 engine 同步 data-theme）。 */
:host([data-theme="dark"]){
  --bg:#141517; --bg-app:#141517; --bg-side:#1a1c1f; --bg-canvas:#151619;
  --card:#1f2125; --card-hover:#23252a; --border:#2c2f35; --border-strong:#3a3e45;
  --text:#ececec; --text-2:#a1a7ae; --text-3:#9aa1a8;
  --accent:#7c92ff; --accent-soft:#22283f;
  --green:#59c98a; --green-soft:#1c2c24;
  --amber:#f0b873; --amber-solid:#8f5a12; --amber-soft:#2e2519;
  --red:#ef7d7d; --red-solid:#a93333; --red-soft:#2f1e1e;
  --violet:#a894ff; --violet-soft:#262138;
  --slate:#94a3b8; --slate-soft:#23272e; --blue-soft:#1d2438;
  --shadow-card:0 1px 2px rgba(0,0,0,.35), 0 6px 16px rgba(0,0,0,.3);
  --shadow-panel:0 8px 16px rgba(0,0,0,.4), 0 24px 48px rgba(0,0,0,.5);
  --shadow-float:0 2px 8px rgba(0,0,0,.4), 0 12px 28px rgba(0,0,0,.5);
}
*{box-sizing:border-box}
button{font-family:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-app-region:no-drag}
svg{display:block;flex:none}
.stage{position:relative;flex:1;min-height:0;overflow:hidden;background:var(--bg-canvas)}
#viewport{position:absolute;inset:0;overflow:hidden;cursor:grab;touch-action:none}
#viewport.dragging{cursor:grabbing}
#world{position:absolute;left:0;top:0;width:24000px;height:18000px;transform-origin:0 0;
  background-image:radial-gradient(circle at 1px 1px,rgba(30,34,45,.13) 1.1px,transparent 0);background-size:22px 22px}
:host([data-theme="dark"]) #world{background-image:radial-gradient(circle at 1px 1px,rgba(255,255,255,.10) 1.1px,transparent 0)}
#world.no-grid{background-image:none}
#worldInside{position:absolute;left:0;top:0;width:0;height:0}
#edges{position:absolute;overflow:visible;pointer-events:none}
.edge{fill:none;stroke:var(--border-strong);stroke-width:1.7;transition:opacity .16s,stroke .16s}
.edge.dep{stroke-dasharray:5 5;stroke-width:1.2;opacity:.42}
.edge.dep.hidden{display:none}
.edge.up{stroke:var(--amber);opacity:1;stroke-width:2.2}
.edge.down{stroke:var(--accent);opacity:1;stroke-width:2.2}
.edge.dep.up,.edge.dep.down{stroke-dasharray:6 4}
.edge.dim{opacity:.06}
.edge.echo{display:none;stroke-width:2.2}
.edge.echo.on{display:block}
/* v0.5：删除列刻度（.colguide/.collabel）——树深度只是布局，不是语义 */
.node{position:absolute;width:268px;background:var(--card);border:1px solid var(--border);border-radius:12px;
  box-shadow:var(--shadow-card);cursor:default;user-select:none;overflow:visible;
  transition:box-shadow .16s,border-color .16s,opacity .18s,outline-color .16s,transform .16s}
.node .body{position:absolute;inset:0;padding:10px 12px 10px;overflow:hidden;border-radius:11px}
.node:hover{border-color:var(--border-strong);box-shadow:var(--shadow-float);transform:translateY(-1px)}
.node:active{transform:translateY(0) scale(.994);box-shadow:0 1px 2px rgba(16,24,40,.06)}
.node:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.node.is-disabled{opacity:.5;filter:grayscale(.35);cursor:not-allowed}
.node.is-disabled:hover{border-color:var(--border);box-shadow:var(--shadow-card);transform:none}
.node.s-loading .dot{background:transparent;border:2px solid color-mix(in srgb,var(--accent) 28%,transparent);border-top-color:var(--accent);animation:spin .8s linear infinite}
.node.s-loading .metrics{opacity:.55}
@keyframes spin{to{transform:rotate(360deg)}}
.node .row1{display:flex;align-items:flex-start;gap:8px}
.kindicon{width:22px;height:22px;flex:none;border-radius:6px;display:flex;align-items:center;justify-content:center;margin-top:1px}
.kindicon svg{width:13px;height:13px}
.node .tt{flex:1;min-width:0}
.node .title{font-size:13.5px;line-height:18px;font-weight:650;color:var(--text);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.node .intent{margin-top:3px;font-size:11px;line-height:15px;color:var(--text-2);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.node .dot{width:8px;height:8px;border-radius:50%;flex:none;margin-top:5px;background:var(--text-3)}
.node .meta{display:flex;align-items:center;gap:6px;margin-top:7px;font-size:10.5px;color:var(--text-3);white-space:nowrap}
.node .meta .sp{color:var(--text-3);opacity:.6}
.node .metrics{display:flex;align-items:center;gap:4px;margin-top:7px;flex-wrap:wrap}
.metric{font-size:10px;line-height:17px;padding:0 6px;border-radius:5px;background:var(--slate-soft);color:var(--text-2);white-space:nowrap;font-variant-numeric:tabular-nums;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.metric.long{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;white-space:normal;overflow:hidden}
.metric b{font-weight:650;color:var(--text)}
.metric.ok{background:var(--green-soft);color:var(--green)}
.metric.warn{background:var(--amber-soft);color:var(--amber)}
.metric.err{background:var(--red-soft);color:var(--red)}
.node .foot{display:flex;align-items:center;gap:4px;margin-top:7px;min-height:18px}
.node .badges{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.badge{font-size:9.5px;line-height:16px;padding:0 6px;border-radius:4px;background:var(--slate-soft);color:var(--text-2);white-space:nowrap}
.badge.lock{background:var(--violet-soft);color:var(--violet)}
.badge.gate{background:var(--amber-soft);color:var(--amber)}
.badge.human{background:var(--slate-soft);color:var(--text-2)}
.badge.muted{background:var(--slate-soft);color:var(--text-2)}
.node .progress{margin-top:6px;display:flex;align-items:center;gap:7px}
.node .bar{flex:1;height:5px;border-radius:3px;background:var(--slate-soft);overflow:hidden}
.node .bar i{display:block;height:100%;border-radius:3px;background:var(--green);transition:width .3s}
.node .num{font-size:10px;color:var(--text-3);font-variant-numeric:tabular-nums}
.node .actions{display:none;gap:3px;margin-left:auto;flex:none}
.node:hover .actions,.node.sel .actions{display:flex}
/* Task 7 修复轮：键盘焦点在卡片/卡片动作上时同样展示动作行（Tab 进入对话/详情可见）。 */
.node:focus .actions,.node:focus-within .actions{display:flex}
.act{font-size:10.5px;padding:2px 8px;border-radius:5px;color:var(--text-2);display:flex;align-items:center;gap:4px;white-space:nowrap}
.act svg{width:11px;height:11px}
.act:hover{background:var(--accent-soft);color:var(--accent)}
.node.s-running .dot{background:var(--accent);animation:pulse 1.8s infinite}
.node.s-running{border-color:color-mix(in srgb,var(--accent) 36%,var(--border))}
@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(77,107,254,.4)}70%{box-shadow:0 0 0 7px rgba(77,107,254,0)}100%{box-shadow:0 0 0 0 rgba(77,107,254,0)}}
.node.s-done .dot{background:var(--green)}
.node.s-ready .dot{background:transparent;box-shadow:inset 0 0 0 1.5px var(--text-3)}
.node.s-blocked .dot{background:var(--red)}
.node.s-stale .dot{background:var(--amber)}
.node.s-awaiting-human{border-color:color-mix(in srgb,var(--red) 52%,var(--border))}
.node.s-awaiting-human .dot{background:var(--red);animation:pulse-red 1.6s infinite}
/* 自动审批中（审批员子代理在审）：琥珀色提示「正在推进」，不是红色的「等你动手」。 */
.node.s-approving{border-color:color-mix(in srgb,var(--amber) 46%,var(--border))}
.node.s-approving .dot{background:var(--amber);animation:pulse 1.8s infinite}
.badge.approving{background:var(--amber-soft);color:var(--amber)}
.badge.accepting{background:var(--amber-soft);color:var(--amber)}
.node.is-stalled{border-color:color-mix(in srgb,var(--amber-solid) 48%,var(--border))}
.node.is-stalled .dot{background:var(--amber);animation:pulse-red 2.2s infinite}
@keyframes pulse-red{0%{box-shadow:0 0 0 0 rgba(214,69,69,.42)}70%{box-shadow:0 0 0 8px rgba(214,69,69,0)}100%{box-shadow:0 0 0 0 rgba(214,69,69,0)}}
.node.s-draft{border-style:dashed;background:transparent}
.node.s-draft .dot{background:transparent;box-shadow:inset 0 0 0 1.5px var(--text-3)}
.node.sel{outline:2.5px solid var(--accent);outline-offset:2px;border-color:transparent}
/* 关联需求定位（用户 2026-12-03 确认方案 A）：柔光晕脉冲，不改边框/不描边，避免和「选中」蓝框混淆。 */
@keyframes locate-halo{
  0%{box-shadow:0 0 10px 1px color-mix(in srgb,var(--accent) 34%,transparent), 0 0 22px 4px color-mix(in srgb,var(--accent) 18%,transparent), var(--shadow-card)}
  100%{box-shadow:0 0 26px 14px transparent, 0 0 40px 22px transparent, var(--shadow-card)}
}
.node.locate{animation:locate-halo .8s ease-out 2}
.node.rel-up{outline:2px solid var(--amber);outline-offset:2px}
.node.rel-down{outline:3px double var(--accent);outline-offset:2px}
.node.rel-sib{outline:2px dashed var(--violet);outline-offset:2px}
/* Task 6e：淡化加强（用户明确要求强于原型 58% 混色，记录为已批准偏差）。
   搜索/筛选未匹配（.dim）与「与选中节点无关」的关系节点（.rel-dim）都走这里；
   选中节点自身与 up/down/sib 关系节点**不**带这两个 class，因此不受影响。
   组合手段：整体 opacity + 背景向画布混更多 + 去阴影 + 图标/指标/文字再压暗。 */
.node.dim,.node.rel-dim{opacity:.5;background:color-mix(in srgb,var(--card) 34%,var(--bg-canvas));
  border-color:color-mix(in srgb,var(--border) 55%,var(--bg-canvas));box-shadow:none}
.node.dim .kindicon,.node.rel-dim .kindicon{opacity:.4;filter:grayscale(.55)}
.node.dim .metrics,.node.dim .foot,.node.rel-dim .metrics,.node.rel-dim .foot{opacity:.45}
.node.dim .title,.node.rel-dim .title{color:color-mix(in srgb,var(--text) 52%,var(--bg-canvas))}
.node.dim .intent,.node.dim .meta,.node.rel-dim .intent,.node.rel-dim .meta{
  color:color-mix(in srgb,var(--text-2) 52%,var(--bg-canvas))}
.node.dim .dot,.node.rel-dim .dot{opacity:.45}
.node .collapse{position:absolute;right:-12px;top:50%;transform:translateY(-50%);height:22px;min-width:22px;padding:0 5px;border-radius:11px;
  background:var(--card);border:1px solid var(--border);color:var(--text-2);display:flex;align-items:center;justify-content:center;
  box-shadow:var(--shadow-card);font-size:10.5px;line-height:1;z-index:3;font-variant-numeric:tabular-nums}
.node .collapse:hover{background:var(--accent-soft);color:var(--accent);border-color:transparent}
.stage::before,.stage::after{content:'';position:absolute;left:0;right:0;pointer-events:none;z-index:20}
.stage::before{top:0;height:108px;background:linear-gradient(var(--bg-canvas),transparent)}
.stage::after{bottom:0;height:156px;background:linear-gradient(transparent,var(--bg-canvas))}
.float{position:absolute;z-index:30;pointer-events:auto;-webkit-app-region:no-drag}
/* v0.5：awaiting-human 强提醒——画布顶栏中央，role=alert，折叠子树也计入。
   P2.7 样式修复：横幅与面板一致用「圆点徽标 + 常规文字 + 链接式动作」，
   不再整段红色加粗，避免和错误态混淆。 */
.human-banner{left:50%;top:64px;transform:translateX(-50%);display:flex;align-items:center;gap:8px;
  padding:6px 12px;border-radius:999px;border:1px solid color-mix(in srgb,var(--red) 34%,var(--border));
  background:color-mix(in srgb,var(--red-soft) 88%,var(--card));color:var(--text);box-shadow:var(--shadow-float);
  font-size:11.5px;font-weight:500;z-index:50;cursor:pointer;font-family:inherit;text-align:left}
.human-banner[hidden]{display:none}
.human-banner .hb-ic{width:14px;height:14px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;
  background:var(--red);color:#fff;font-size:9px;font-weight:800;line-height:1;flex:none}
.human-banner .hb-go{margin-left:2px;font-size:11px;font-weight:650;color:var(--red);white-space:nowrap}
.human-banner{transition:border-color .16s ease,box-shadow .16s ease,background-color .16s ease}
.human-banner:hover{border-color:color-mix(in srgb,var(--red) 60%,var(--border));box-shadow:var(--shadow-panel)}
/* 面板内待人工/停滞提示：与 .orch-note/.orch-btn 同一套 tokens（soft 底、细边框、小号按钮）。 */
.orch-cp-alert{display:flex;align-items:flex-start;gap:8px;margin:8px 10px 0;padding:8px 10px;border-radius:10px;
  font-size:11px;line-height:1.55;font-weight:400;border:1px solid color-mix(in srgb,var(--red) 30%,var(--border));
  background:color-mix(in srgb,var(--red-soft) 82%,var(--card));color:var(--text-2)}
.orch-cp-alert[hidden]{display:none}
.orch-cp-alert[data-tone="warn"]{border-color:color-mix(in srgb,var(--amber-solid) 30%,var(--border));background:var(--amber-soft)}
.orch-cp-alert .a-ic{width:14px;height:14px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;
  background:var(--red);color:#fff;font-size:9px;font-weight:800;line-height:1;flex:none;margin-top:1px}
.orch-cp-alert[data-tone="warn"] .a-ic{background:var(--amber-solid)}
.orch-cp-alert .a-text{flex:1;min-width:0;color:var(--text-2)}
.orch-cp-alert .a-text b{color:var(--text);font-weight:650}
.orch-cp-alert[data-tone="warn"] .a-text b{color:var(--text)}
.orch-cp-alert .a-act{flex:none;align-self:center;border:1px solid color-mix(in srgb,var(--red) 34%,var(--border));
  background:var(--card);padding:2px 9px;border-radius:7px;font:inherit;font-size:10.5px;font-weight:650;
  color:var(--red);cursor:pointer;white-space:nowrap}
.orch-cp-alert .a-act:hover{background:var(--red-soft);border-color:color-mix(in srgb,var(--red) 52%,var(--border))}
.orch-cp-alert[data-tone="warn"] .a-act{color:var(--amber-solid);border-color:color-mix(in srgb,var(--amber-solid) 34%,var(--border))}
.orch-cp-alert[data-tone="warn"] .a-act:hover{background:var(--amber-soft)}
/* 侧栏收起时让出 DSH 左上角窗口 chrome（展开按钮所在的 leading seat），否则项目卡压住它。 */
.project-card{left:calc(16px + max(0px, var(--dsh-frame-leading-clearance, 0px) - 16px));top:14px;display:flex;flex-direction:column;gap:8px;padding:11px 12px;background:var(--card);
  border:1px solid var(--border);border-radius:12px;box-shadow:var(--shadow-float);min-width:274px}
.project-card .line1{display:flex;align-items:center;gap:7px}
.project-card .pname{font-size:13px;font-weight:650;color:var(--text)}
.modechip{font-size:10px;padding:1px 7px;border-radius:20px;background:var(--accent-soft);color:var(--accent);font-weight:600;display:flex;align-items:center;gap:4px}
.modechip .live{width:5px;height:5px;border-radius:50%;background:var(--accent);animation:pulse 1.8s infinite}
/* P5-07：运行态色板与总览卡统一（运行中=green，待启动/已暂停=amber，已停止=red）。 */
.modechip.ok{background:var(--green-soft);color:var(--green)}
.modechip.ok .live{background:var(--green)}
/* Task 6d：暂停/停止的可见状态（原型没有这两个状态，扩自同一套状态色板）。 */
.modechip.warn{background:var(--amber-soft);color:var(--amber)}
.modechip.warn .live{background:var(--amber);animation:none}
.modechip.danger{background:var(--red-soft);color:var(--red)}
.modechip.danger .live{background:var(--red);animation:none}
/* 项目终态（quality-gate-passed）：与总览卡「已完成」同为 accent 色，不用运行中的脉冲点。 */
.modechip.done{background:var(--accent-soft);color:var(--accent)}
.modechip.done .live{background:var(--accent);animation:none}
.project-card .line2{display:flex;align-items:center;gap:7px;font-size:10.5px;color:var(--text-2);flex-wrap:wrap}
.project-card .line2 b{color:var(--text);font-weight:650;font-variant-numeric:tabular-nums}
.project-card .line3{display:flex;gap:6px;flex-wrap:wrap}
.tbtn{display:flex;align-items:center;gap:4px;font-size:11px;padding:3px 10px;border-radius:7px;border:1px solid var(--border);background:var(--card);color:var(--text-2);white-space:nowrap;
  transition:background-color .14s ease,border-color .14s ease,color .14s ease,box-shadow .14s ease}
.tbtn:hover{background:rgba(0,0,0,.04)}
:host([data-theme="dark"]) .tbtn:hover{background:rgba(255,255,255,.06)}
/* 画布内语义按钮与面板同规范：常态镂空，hover 填充 + 白字。 */
.tbtn.warn{background:transparent;border-color:color-mix(in srgb,var(--amber) 40%,var(--border));color:var(--amber);font-weight:650;
  transition:background-color .14s ease,color .14s ease,border-color .14s ease}
.tbtn.warn:hover{background:var(--amber-solid);border-color:var(--amber-solid);color:#fff}
.tbtn.danger{background:transparent;border-color:color-mix(in srgb,var(--red) 40%,var(--border));color:var(--red);font-weight:650;
  transition:background-color .14s ease,color .14s ease,border-color .14s ease}
.tbtn.danger:hover{background:var(--red-solid);border-color:var(--red-solid);color:#fff}
/* 终态项目：启停按钮禁用（保留可见，说明「为什么不能点」）。 */
.tbtn:disabled{opacity:.5;cursor:not-allowed}
.tbtn:disabled:hover{background:var(--card)}
.tbtn.warn:disabled:hover{background:transparent;border-color:color-mix(in srgb,var(--amber) 40%,var(--border));color:var(--amber)}
.tbtn.danger:disabled:hover{background:transparent;border-color:color-mix(in srgb,var(--red) 40%,var(--border));color:var(--red)}
.tbtn.primary{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
.tbtn.primary:hover{filter:brightness(1.05)}
.topbar-right{right:16px;top:14px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;max-width:calc(100% - 340px)}
/* P2.5：顶栏四个模块统一 34px 高；内部控件按 32/26 层级对齐。 */
.topbar-right > .search,
.topbar-right > .filters,
.topbar-right > .toolgroup{height:34px;box-sizing:border-box}
.search{display:flex;align-items:center;gap:6px;padding:0 9px;background:var(--card);border:1px solid var(--border);border-radius:9px;box-shadow:var(--shadow-float)}
.search input{border:0;outline:0;background:transparent;font-size:11.5px;color:var(--text);width:146px;height:32px;line-height:32px;padding:0;font-family:inherit}
.search input::placeholder{color:var(--text-3)}
.search svg{width:12px;height:12px;color:var(--text-3)}
.filters{display:flex;align-items:center;gap:2px;padding:3px;background:var(--card);border:1px solid var(--border);border-radius:9px;box-shadow:var(--shadow-float)}
.fchip{display:flex;align-items:center;justify-content:center;height:26px;font-size:10.5px;padding:0 8px;border-radius:6px;color:var(--text-2);line-height:1}
.fchip.on{background:var(--accent-soft);color:var(--accent);font-weight:600}
.iconbtn{width:28px;height:28px;border-radius:8px;border:1px solid var(--border);background:var(--card);color:var(--text-2);
  display:flex;align-items:center;justify-content:center;box-shadow:var(--shadow-float)}
.iconbtn svg{width:14px;height:14px}
.iconbtn:hover{background:rgba(0,0,0,.04)}
:host([data-theme="dark"]) .iconbtn:hover{background:rgba(255,255,255,.06)}
.iconbtn.on{background:var(--accent-soft);border-color:transparent;color:var(--accent)}
.toolgroup{display:flex;gap:4px;align-items:center;padding:3px;background:var(--card);border:1px solid var(--border);border-radius:10px;box-shadow:var(--shadow-float)}
.toolgroup .iconbtn{box-shadow:none;border-color:transparent;width:26px;height:26px}
.zoombar{right:16px;bottom:16px;display:flex;align-items:center;gap:2px;padding:3px;background:var(--card);
  border:1px solid var(--border);border-radius:9px;box-shadow:var(--shadow-float)}
.zoombar .z{font-size:10.5px;color:var(--text-2);padding:0 6px;min-width:40px;text-align:center;font-variant-numeric:tabular-nums}
.legend{left:16px;bottom:16px;display:flex;align-items:center;gap:8px;font-size:10px;color:var(--text-2);
  /* P2.13：图例强制单行（原来 max-width:400px 会折成两行，把高度顶到小地图上造成重叠）。 */
  padding:5px 10px;background:color-mix(in srgb,var(--card) 90%,transparent);border:1px solid var(--border);border-radius:9px;backdrop-filter:blur(6px);
  flex-wrap:nowrap;white-space:nowrap;max-width:min(680px,calc(100% - 32px));overflow:hidden}
.legend i{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:4px;vertical-align:1px}
.legend .ln{display:inline-block;width:14px;height:9px;margin-right:4px;vertical-align:-2px}
.legend .ln-up{background:linear-gradient(var(--amber),var(--amber)) center/100% 2px no-repeat}
.legend .ln-down{background:linear-gradient(var(--accent),var(--accent)) top/100% 2px no-repeat,linear-gradient(var(--accent),var(--accent)) bottom/100% 2px no-repeat}
.legend .ln-sib{background:repeating-linear-gradient(90deg,var(--violet) 0 3px,transparent 3px 6px) center/100% 2px no-repeat}
.hint{left:50%;bottom:18px;transform:translateX(-50%);font-size:10.5px;color:var(--text-3);background:color-mix(in srgb,var(--bg-canvas) 70%,transparent);
  padding:4px 12px;border-radius:20px;pointer-events:none;white-space:nowrap}
.minimap{left:16px;bottom:56px;width:184px;height:118px;background:var(--card);border:1px solid var(--border);border-radius:10px;
  box-shadow:var(--shadow-float);overflow:hidden;cursor:pointer}
.mm-node{position:absolute;border-radius:1.5px;opacity:.75}
.mm-view{position:absolute;border:1.5px solid var(--accent);border-radius:5px;background:color-mix(in srgb,var(--accent) 10%,transparent);pointer-events:none}
.tbtn[disabled]{opacity:.55;cursor:not-allowed}
#nodes.measuring .node .actions{display:flex}
/* 用户 2026-12-06：最小缩放 45%，取消原型 <50% 的「small」精简档——
   节点正文（intent/meta/metrics/progress）与徽标文案在任何缩放级别都保持可见。 */
/* 右键菜单 / 快捷键面板 / 覆盖层提示（原型 v0.4 原样：.menu、.shortcuts、.overlay-notice） */
.menu{position:fixed;z-index:90;background:var(--card);border:1px solid var(--border);border-radius:10px;box-shadow:var(--shadow-panel);padding:5px;min-width:186px}
.menu button{display:flex;align-items:center;gap:8px;width:100%;padding:6px 9px;border-radius:6px;font-size:12px;color:var(--text);text-align:left}
.menu button:hover{background:var(--accent-soft);color:var(--accent)}
.menu button svg{width:13px;height:13px;color:var(--text-3)}
.menu button:hover svg{color:var(--accent)}
.menu .sep{height:1px;background:var(--border);margin:4px 2px}
.shortcuts{position:fixed;inset:0;z-index:95;background:rgba(0,0,0,.28);display:none;align-items:center;justify-content:center}
.shortcuts.show{display:flex}
.sc-card{width:360px;background:var(--card);border:1px solid var(--border);border-radius:14px;box-shadow:var(--shadow-panel);padding:16px 18px}
.sc-card h4{margin:0 0 10px;font-size:13px}
.sc-row{display:flex;align-items:center;justify-content:space-between;font-size:12px;color:var(--text-2);padding:4px 0}
kbd{font-family:var(--mono);font-size:10.5px;background:var(--slate-soft);border:1px solid var(--border);border-radius:5px;padding:1px 6px;color:var(--text)}
/* 节点六态演示（快捷键面板内） */
.states{display:grid;grid-template-columns:repeat(3,1fr);gap:9px;margin-top:4px}
.state{display:flex;flex-direction:column;gap:5px}
.state .cap{font-size:10.5px;color:var(--text-3);text-align:center}
.demo-card{position:relative;height:56px;border:1px solid var(--border);border-radius:9px;background:var(--card);padding:8px 9px;overflow:hidden}
.demo-card .t{display:block;font-size:11px;font-weight:650;line-height:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-right:12px}
.demo-card .m{display:block;font-size:9.5px;color:var(--text-3);margin-top:3px}
.demo-card .d{position:absolute;right:8px;top:9px;width:6px;height:6px;border-radius:50%;background:var(--green)}
.demo-card.hover{border-color:var(--border-strong);box-shadow:var(--shadow-float);transform:translateY(-1px)}
.demo-card.active{transform:scale(.99);box-shadow:inset 0 1px 4px rgba(16,24,40,.14);background:var(--bg-canvas)}
.demo-card .demo-acts{position:absolute;right:6px;bottom:5px;font-size:8.5px;line-height:14px;padding:0 5px;border-radius:4px;background:var(--accent-soft);color:var(--accent);font-weight:600}
.demo-card.disabled{opacity:.5;filter:grayscale(.35)}
.demo-card.disabled .d{background:var(--text-3)}
.demo-card.loading .d{background:transparent;border:2px solid color-mix(in srgb,var(--accent) 28%,transparent);border-top-color:var(--accent);animation:spin .8s linear infinite;width:8px;height:8px;right:7px;top:8px}
.demo-card.focused{outline:2px solid var(--accent);outline-offset:2px}
.overlay-notice{position:fixed;left:50%;bottom:24px;transform:translateX(-50%) translateY(6px);z-index:110;background:var(--card);border:1px solid var(--border);
  box-shadow:var(--shadow-panel);border-radius:9px;padding:6px 12px;font-size:11px;color:var(--text-2);opacity:0;pointer-events:none;
  transition:opacity .16s,transform .16s;max-width:calc(100% - 40px);text-align:center;line-height:1.5}
.overlay-notice.show{opacity:1;transform:translateX(-50%) translateY(0)}
/* Task 7：AX 辅助文本（读屏可见、视觉隐藏）。节点内的 .rel-text 是依赖替代文本；
   #orchAnnouncer 是 aria-live 播报器（选中/折叠/搜索无结果/操作提示）。 */
.orch-sr-only,.node .rel-text{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}
  .node.locate{box-shadow:0 0 0 10px color-mix(in srgb,var(--accent) 16%,transparent), var(--shadow-card)}}`

    const PROTOTYPE_CANVAS_STAGE = `<div class="stage" id="stage" data-surface="canvas" data-orch-stage="canvas">
  <div id="viewport">
    <div id="world"><div id="worldInside">
      <svg id="edges" aria-hidden="true" focusable="false"></svg>
      <div id="nodes" role="tree" aria-multiselectable="false"></div>
    </div></div>
  </div>

  <!-- v0.5：待人工强提醒（role=alert；折叠子树也计入） -->
  <button class="float human-banner" id="orchHumanBanner" type="button" role="alert" aria-live="assertive" hidden
    title="有待人工处理的节点；点击定位到第一个">
    <span class="hb-ic" aria-hidden="true">!</span>
    <span id="orchHumanBannerText">有节点等待人工处理</span>
    <span class="hb-go">去处理 →</span>
  </button>

  <!-- 左上：项目 / 运行控制（P1 无执行引擎：暂停/停止点击给原型同款 overlay-notice 占位反馈） -->
  <div class="float project-card">
    <div class="line1">
      <span class="pname" id="projName">未选择项目</span>
      <span class="modechip" id="modeChip" title="P1 只读：暂无执行引擎，暂停/停止为占位反馈"><span class="live"></span>只读</span>
      <span style="flex:1"></span>
      <button class="iconbtn" id="shortcutBtn" title="快捷键" style="width:22px;height:22px;box-shadow:none;border-color:transparent;font-size:12px;color:var(--text-3)">?</button>
    </div>
    <div class="line2" id="projStats"></div>
    <div class="line3">
      <button class="tbtn" id="engineRunBtn" data-action="start" title="启动执行引擎（未启动时）/ 继续（暂停或停止后）">启动引擎</button>
      <button class="tbtn warn" data-action="pause">暂停</button>
      <button class="tbtn danger" data-action="stop">停止</button>
      <button class="tbtn" id="fitBtn2" data-action="fit">适应画面</button>
      <button class="tbtn" id="tidyBtn" data-action="tidy">整理布局</button>
    </div>
  </div>

  <!-- 右上：搜索 / 筛选 / 视图开关 -->
  <div class="float topbar-right">
    <div class="search">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2 14 14"/></svg>
      <input id="search" placeholder="搜索节点…（⏎ 定位）" />
    </div>
    <div class="filters" id="filters">
      <button class="fchip on" data-f="all">全部</button>
      <button class="fchip" data-f="running">运行</button>
      <button class="fchip" data-f="ready">就绪</button>
      <button class="fchip" data-f="blocked">异常</button>
      <button class="fchip" data-f="done">完成</button>
    </div>
    <div class="toolgroup">
      <button class="iconbtn on" id="gridBtn" title="网格"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 6h12M2 10h12M6 2v12M10 2v12"/></svg></button>
      <button class="iconbtn on" id="depBtn" title="关联线"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M6.5 9.5 9.5 6.5M5 11.5l-1 1a2.4 2.4 0 0 1-3.4-3.4l2.2-2.2A2.4 2.4 0 0 1 6.2 7M11 4.5l1-1a2.4 2.4 0 0 1 3.4 3.4l-2.2 2.2a2.4 2.4 0 0 1-3.4 0"/></svg></button>
      <button class="iconbtn" id="collapseAllBtn" title="全部折叠"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 5h10M5 8h6M6.5 11h3"/></svg></button>
      <button class="iconbtn" id="expandAllBtn" title="全部展开"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 11h10M5 8h6M6.5 5h3"/></svg></button>
      <button class="iconbtn" id="themeBtn" title="主题"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M13 9.6A5.6 5.6 0 0 1 6.4 3a5.6 5.6 0 1 0 6.6 6.6Z"/></svg></button>
      <button class="iconbtn" id="refreshBtn" title="刷新项目与节点（重新 fit、清选中）"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5V5H11"/></svg></button>
    </div>
  </div>

  <!-- 左下：小地图 + 图例 -->
  <div class="float minimap" id="minimap" role="group" aria-label="画布小地图：点击或拖动导航" title="小地图：点击/拖动导航"><div id="mmNodes"></div><div class="mm-view" id="mmView"></div></div>
  <div class="float legend">
    <span><i style="background:var(--accent)"></i>运行中</span>
    <span><i style="background:transparent;box-shadow:inset 0 0 0 1.5px var(--text-3)"></i>就绪</span>
    <span><i style="background:var(--green)"></i>完成</span>
    <span><i style="background:var(--amber)"></i>过期</span>
    <span><i style="background:var(--red)"></i>受阻</span>
    <span><i style="background:var(--red);box-shadow:0 0 0 2px color-mix(in srgb,var(--red) 22%,transparent)"></i>待人工</span>
    <span><i style="background:var(--amber)"></i>停滞</span>
    <span style="color:var(--text-3)">|</span>
    <span><i class="ln ln-up"></i>上游</span>
    <span><i class="ln ln-down"></i>下游</span>
    <span><i class="ln ln-sib"></i>兄弟</span>
  </div>
  <div class="float hint" id="hint">拖动空白平移 · ⌘/Ctrl + 滚轮缩放 · 点击节点看关系 · 点击空白取消选中 · 双击节点直接对话</div>

  <!-- 右下：缩放 / 聚焦 -->
  <div class="float zoombar">
    <button class="iconbtn" id="zoomOut" style="box-shadow:none;border-color:transparent"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3.5 8h9"/></svg></button>
    <span class="z" id="zoomLabel">100%</span>
    <button class="iconbtn" id="zoomIn" style="box-shadow:none;border-color:transparent"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 3.5v9M3.5 8h9"/></svg></button>
    <button class="iconbtn" id="focusBtn" title="居中选中节点" style="box-shadow:none;border-color:transparent"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="2.4"/><path d="M8 1.5v2.4M8 12.1v2.4M1.5 8h2.4M12.1 8h2.4"/></svg></button>
    <button class="iconbtn" id="fitBtn" title="适应画面" style="box-shadow:none;border-color:transparent"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/></svg></button>
  </div>

  <!-- 右键菜单 / 快捷键浮层 / 覆盖层提示（原型 v0.4 标记原样；补 AX role） -->
  <div class="menu" id="ctxMenu" role="menu" style="display:none"></div>
  <div class="shortcuts" id="shortcuts" role="dialog" aria-modal="true">
    <div class="sc-card">
      <h4 data-i18n="shortcuts.title">画布快捷键与节点状态</h4>
      <div class="sc-row"><span data-i18n="shortcuts.pan">平移画布</span><span><kbd data-i18n="shortcuts.kbd.dragBlank">拖动空白</kbd> / <kbd data-i18n="shortcuts.kbd.wheel">滚轮</kbd></span></div>
      <div class="sc-row"><span data-i18n="shortcuts.zoom">缩放</span><span><kbd>⌘/Ctrl</kbd> + <kbd data-i18n="shortcuts.kbd.wheel">滚轮</kbd> / <kbd>+</kbd> <kbd>-</kbd></span></div>
      <div class="sc-row"><span data-i18n="shortcuts.fit">适应画面</span><kbd>0</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.focus">居中选中节点</span><kbd>F</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.expandCollapse">展开 / 折叠</span><kbd>E</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.search">搜索</span><kbd>/</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.panel">打开 / 收起对话面板</span><kbd>O</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.menu">聚焦卡片上打开菜单</span><span><kbd>Shift+F10</kbd> / <kbd>M</kbd></span></div>
      <div class="sc-row"><span data-i18n="shortcuts.escape">取消选中 → 收起面板</span><kbd>Esc</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.closeOverlay">关闭覆盖层（回原生会话）</span><span><kbd>Esc</kbd> / <span data-i18n="shortcuts.kbd.toolbarExit">工具栏「返回对话」</span></span></div>
      <div class="sc-row"><span data-i18n="shortcuts.help">显示本快捷键</span><kbd>?</kbd></div>
      <div class="sc-row"><span data-i18n="shortcuts.dblclick">双击节点</span><span data-i18n="shortcuts.dblclickAction">直接打开对话</span></div>
      <div class="sc-row"><span data-i18n="shortcuts.contextmenu">右键节点 / 空白</span><span data-i18n="shortcuts.contextmenuAction">上下文菜单</span></div>
      <div class="sc-row"><span data-i18n="shortcuts.blankClick">点击画布空白</span><span data-i18n="shortcuts.blankClickAction">取消选中与关联高亮</span></div>
      <h4 style="margin:14px 0 2px;font-size:12.5px" data-i18n="shortcuts.statesTitle">节点六态</h4>
      <div class="states">
        <div class="state"><div class="demo-card"><span class="t">会员资料接口</span><span class="m">接口 · 运行中</span><span class="d"></span></div><span class="cap" data-i18n="shortcuts.state.default">默认</span></div>
        <div class="state"><div class="demo-card hover"><span class="t">会员资料接口</span><span class="m">接口 · 运行中</span><span class="d"></span><span class="demo-acts">对话 详情</span></div><span class="cap" data-i18n="shortcuts.state.hover">悬停</span></div>
        <div class="state"><div class="demo-card active"><span class="t">会员资料接口</span><span class="m">接口 · 运行中</span><span class="d"></span></div><span class="cap" data-i18n="shortcuts.state.active">按下</span></div>
        <div class="state"><div class="demo-card disabled"><span class="t">会员删除接口</span><span class="m">接口 · 禁用</span><span class="d"></span></div><span class="cap" data-i18n="shortcuts.state.disabled">禁用</span></div>
        <div class="state"><div class="demo-card loading"><span class="t">积分规则接口</span><span class="m">接口 · 加载中</span><span class="d"></span></div><span class="cap" data-i18n="shortcuts.state.loading">加载</span></div>
        <div class="state"><div class="demo-card focused"><span class="t">会员资料接口</span><span class="m">接口 · 已聚焦</span><span class="d"></span></div><span class="cap" data-i18n="shortcuts.state.focused">聚焦</span></div>
      </div>
      <div style="text-align:right;margin-top:12px"><button class="tbtn" id="scClose" data-i18n="shortcuts.close">知道了</button></div>
    </div>
  </div>
  <div class="overlay-notice" id="overlayNotice" role="status" aria-live="polite"></div>
  <!-- Task 7：aria-live 播报器（选中变化 / 折叠 / 搜索无结果 / 操作 toast 文本；与 light DOM toast 同源） -->
  <div class="orch-sr-only" id="orchAnnouncer" role="status" aria-live="polite" aria-atomic="true"></div>
</div>`

    /** 原型样式的 HTML 转义：宿主节点名/说明来自 agent 写入，必须当文本而不是标签。 */
    function escapeCanvasHtml(value) {
      return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
    }

    /** 原型同款图标的字符串版本（shadow root 内的 innerHTML 用；React 版是 `svgIcon`）。 */
    function iconHtml(name, cls) {
      const parts = ICONS[name] === undefined ? ICONS.file : ICONS[name]
      const body = parts.map((part) => {
        const attributes = Object.keys(part[1]).map((key) => `${key}="${String(part[1][key])}"`).join(' ')
        return `<${part[0]} ${attributes}/>`
      }).join('')
      return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" class="${cls || ''}">${body}</svg>`
    }

    /**
     * 把原型 v0.4 的画布脚本装进 `host` 的 shadow root（纯 DOM，不经过 React）。
     *
     * @param {HTMLElement} host 挂载点（React 渲染的普通 div）
     * @param {object} options
     * @param {{project: {id: string, name: string}|null, nodes: Array<object>}} options.data
     *   已由 `adaptCanvasNodes` 适配成原型节点形状的数据
     * @param {string|null} [options.selected] 初始选中节点 id
     * @param {boolean} [options.panelVisible] 右侧面板是否可见（fit 让位用）
     * @param {(id: string) => void} [options.onSelect] 单选（不切面板 tab）
     * @param {(id: string) => void} [options.onOpenChat] 「对话」/双击 → 父层开节点会话
     * @param {(id: string) => void} [options.onDetail] 「详情」→ 父层切 detail tab
     * @param {() => void} [options.onDeselect] 点空白 → 父层 deselect
     * @param {() => void} [options.onCloseOverlay] 「返回对话」→ 父层回 conversation
     * @param {() => void} [options.onRefresh] 「刷新」→ 父层重读数据
     * @param {(text: string) => void} [options.onNotice] 画布内任何动作的可见提示 →
     *   主面板 React 层的 light DOM toast（`data-orch-toast`）；shadow 内的 `#overlayNotice`
     *   只作为没有宿主回调时的兜底（会被 light DOM 面板/层叠裁剪，不能依赖）。
     * @param {(diag: object) => void} [options.onDiag] 画布诊断快照（内部诊断）
     * @returns {object} 引擎 API（setData/setSelected/setPanelVisible/getPerfSnapshot/destroy…）
     */
    function createPrototypeCanvas(host, options) {
      const opts = options === null || typeof options !== 'object' ? {} : options
      const root = host.shadowRoot === null || host.shadowRoot === undefined
        ? host.attachShadow({ mode: 'open' })
        : host.shadowRoot
      root.innerHTML = `<style>${PROTOTYPE_CANVAS_CSS}</style>${PROTOTYPE_CANVAS_STAGE}`

      const q = (selector) => root.querySelector(selector)
      const world = q('#world')
      const viewport = q('#viewport')
      const nodesEl = q('#nodes')
      const edgesEl = q('#edges')
      const humanBannerEl = q('#orchHumanBanner')
      const humanBannerTextEl = q('#orchHumanBannerText')
      const zoomLabelEl = q('#zoomLabel')
      const minimapEl = q('#minimap')
      const mmNodesEl = q('#mmNodes')
      const mmViewEl = q('#mmView')
      const projNameEl = q('#projName')
      const projStatsEl = q('#projStats')
      const searchEl = q('#search')
      const filterEls = [...root.querySelectorAll('#filters [data-f]')]
      const ctxMenuEl = q('#ctxMenu')
      const shortcutsEl = q('#shortcuts')
      const overlayNoticeEl = q('#overlayNotice')
      const modeChipEl = q('#modeChip')
      // Task 7：aria-live 播报器（选中/折叠/搜索无结果/操作提示；与 React toast 同源）。
      const announcerEl = q('#orchAnnouncer')
      /** 引擎侧翻译入口：新增 AX aria-label / 播报文案走字典（locale 变化后 refresh() 重渲染）。 */
      const translate = typeof opts.translate === 'function' ? opts.translate : (key) => key
      // 快捷键浮层要盖住 light DOM 里的 React 面板（原型 z-index:95 > 面板 40）：
      // 打开时把整个画布宿主抬到面板之上，关闭后恢复（CSS 里 `.orch-canvas-host{z-index:0}`）。
      const hostElement = host

      /** 静态 AX 标签（aria-label 不进原型模板，统一走字典，locale 变化时 refresh 重写）。 */
      function applyStaticAriaLabels() {
        if (nodesEl !== null) nodesEl.setAttribute('aria-label', translate('ax.tree'))
        if (ctxMenuEl !== null) ctxMenuEl.setAttribute('aria-label', translate('ax.menu'))
        if (shortcutsEl !== null) shortcutsEl.setAttribute('aria-label', translate('ax.shortcuts'))
        applyShortcutsI18n()
      }

      /**
       * `?` 帮助浮层的文案走字典（含 O 行）：原型模板带 `data-i18n` 标记，locale 变化时
       * `refresh()` 重写 textContent。演示卡的样例标题（「会员资料接口」等）是原型视觉示例，
       * P1 保持字面值（已知限制）。
       */
      function applyShortcutsI18n() {
        if (shortcutsEl === null) return
        for (const element of shortcutsEl.querySelectorAll('[data-i18n]')) {
          const key = element.getAttribute('data-i18n')
          if (typeof key !== 'string' || key === '') continue
          element.textContent = translate(key)
        }
      }
      applyStaticAriaLabels()

      // 原型冻结常量（NW/GAPX/GAPY/OX/OY/LEAF_H/CONT_H）。
      // P2.8：节点间距整体加宽 100%（原 84/26 → 168/52），画布更疏朗。
      // 用户 2026-12-06：横向间距再 +50%（168 → 252），纵向 52 不变。
      const NW = 268
      const GAPX = 252
      const GAPY = 52
      const OX = 9000
      const OY = 7000
      const LEAF_H = 136
      const CONT_H = 124
      // 用户 2026-12-06：最小缩放 45%（原 20% 太远，节点不可读）。
      const ZOOM_MIN = 0.45
      const ZOOM_MAX = 1.8

      let nodes = []
      let byId = Object.create(null)
      let roots = []
      let project = null
      let selected = null
      let panelVisible = true
      /** 运行态（P1 占位）：live / paused / stopped，见 shared `canvas-run-state.js`。 */
      let runState = 'live'
      let engineRunning = false
      let offsets = new Map()
      let collapsed = new Set()
      let filterMode = 'all'
      let query = ''
      let showDeps = true
      let showGrid = true
      let view = { x: 0, y: 0, k: 1 }
      /** 关联需求定位时短暂高亮目标卡片（不改选中）。 */
      let locateTimer = null
      const pos = new Map()
      const ownH = new Map()
      const subH = new Map()
      const cardH = new Map()
      let renderPass = 1
      let destroyed = false
      let hasFit = false
      let mmScale = 1
      let mmBounds = null
      let measuredCards = null
      let lastData = null
      let frameId = null
      /** 是否已按数据里的 `collapsed` 播种过折叠态（只播种一次，避免数据刷新重置用户手动折叠）。 */
      let collapsedSeeded = false
      /** shadow 内兜底提示（原型 `.overlay-notice`）的自动隐藏计时器。 */
      let noticeTimer = null
      /** 最近一次 toast 文案（诊断快照用）。 */
      let lastNotice = ''
      /** 当前右键菜单项（菜单 DOM 每次重建，回调用这个数组查）。 */
      let menuItems = []
      /** 右键菜单打开前的焦点元素（菜单 role=menu，关闭时还原焦点）。 */
      let menuReturnFocus = null
      /** 快捷键浮层（role=dialog）打开前的焦点元素。 */
      let shortcutsReturnFocus = null
      /**
       * roving tabindex 的焦点节点 id（Task 7）。整棵树里只有它/选中节点 tabindex=0，
       * 其余 -1：Tab 只进出整棵树，树内移动用方向键（spec §11.17）。
       */
      let rovingId = null

      // ── 数据（原型 NODES 的替代：host state 经 adaptCanvasNodes 适配）──
      const childrenOf = (id) => nodes.filter(node => node.parent === id)
      const isContainer = (node) => childrenOf(node.id).length > 0

      function statusLabel(node) {
        return node.statusText === undefined || node.statusText === null || node.statusText === ''
          ? '就绪'
          : String(node.statusText)
      }

      /**
       * 「待人工」只算需要用户动手的节点：容器（project/phase）的状态是子树聚合，
       * 系统门禁在审时也不算（approving）。否则横幅会数出「墨卷图书馆借阅预约系统 等」。
       */
      const isActionableWaiting = (node) => node.hostStatus === 'awaiting-human'
        && node.approving !== true
        && node.kind !== 'project' && node.kind !== 'phase'

      function renderStats() {
        if (projNameEl !== null) {
          projNameEl.textContent = project === null || project === undefined || project.name === undefined
            ? '未选择项目'
            : String(project.name)
        }
        if (projStatsEl === null) return
        const stats = canvasProjectSummary(nodes)
        let stalled = 0
        let waiting = 0
        let reviewing = 0
        for (const node of nodes) {
          if (node.stalled === true) stalled += 1
          if (node.approving === true) reviewing += 1
          else if (isActionableWaiting(node)) waiting += 1
        }
        // 受阻是用户要动手的地方，和「待人工」一样单独显红；不要混进「运行中」。
        projStatsEl.innerHTML = `<span><b>${String(stats.done)}</b>/${String(stats.leaves)} 完成</span>`
          + '<span>·</span>'
          + `<span><b>${String(stats.running)}</b> 运行中</span>`
          + (stats.blocked > 0 ? `<span>·</span><span style="color:var(--red)"><b>${String(stats.blocked)}</b> 受阻</span>` : '')
          + (stalled > 0 ? `<span>·</span><span style="color:var(--amber)"><b>${String(stalled)}</b> 停滞</span>` : '')
          + (reviewing > 0 ? `<span>·</span><span style="color:var(--amber)"><b>${String(reviewing)}</b> 审批中</span>` : '')
          + `<span>·</span><span style="color:var(--red)"><b>${String(waiting)}</b> 待人工</span>`
          + '<span>·</span>'
          + `<span><b>${String(stats.gates)}</b> 待审批</span>`
      }

      /** v0.5：强提醒横幅点击 → 展开祖先、定位并打开第一个待人工节点的详情。 */
      function focusFirstWaiting() {
        const waiting = nodes.filter(isActionableWaiting)
        if (waiting.length === 0) return
        const id = waiting[0].id
        expandAncestors(id)
        render()
        select(id, 'detail')
      }

      /** v0.5：awaiting-human 强提醒——画布顶部横幅（折叠子树也计入；审批中的门禁不算）。 */
      function renderHumanReminder() {
        if (humanBannerEl === null) return
        const waiting = nodes.filter(isActionableWaiting)
        if (waiting.length === 0) {
          humanBannerEl.hidden = true
          humanBannerEl.removeAttribute('data-first')
          return
        }
        humanBannerEl.hidden = false
        humanBannerEl.setAttribute('data-first', waiting[0].id)
        humanBannerEl.setAttribute('data-count', String(waiting.length))
        if (humanBannerTextEl !== null) {
          humanBannerTextEl.textContent = `${String(waiting.length)} 个节点等待人工处理：${waiting[0].title}${waiting.length > 1 ? ' 等' : ''}`
        }
      }

      // ── 布局（原型 computeLayout：列 = 树深，横向步长 NW+GAPX = 520，叶子纵向 gap 52）──
      function visibleChildren(id) {
        return collapsed.has(id) ? [] : childrenOf(id)
      }

      function expandAncestors(id) {
        let parent = byId[id] === undefined ? null : byId[id].parent
        while (parent !== null && parent !== undefined) {
          collapsed.delete(parent)
          parent = byId[parent] === undefined ? null : byId[parent].parent
        }
      }

      function isDesc(ancestorId, id) {
        let current = byId[id]
        while (current !== undefined && current.parent !== null && current.parent !== undefined) {
          if (current.parent === ancestorId) return true
          current = byId[current.parent]
        }
        return false
      }

      function countDesc(id) {
        let count = 0
        for (const child of childrenOf(id)) count += 1 + countDesc(child.id)
        return count
      }

      function leafProgress(id) {
        let done = 0
        let total = 0
        const walk = (node) => {
          const kids = childrenOf(node.id)
          if (kids.length === 0) {
            total += 1
            if (node.status === 'done') done += 1
          } else {
            for (const child of kids) walk(child)
          }
        }
        walk(byId[id])
        return [done, total]
      }

      const upCount = (id) => (byId[id] === undefined || byId[id].deps === undefined ? 0 : byId[id].deps.length)

      function downCount(id) {
        let count = 0
        for (const node of nodes) {
          if (node.deps === undefined) continue
          for (const dep of node.deps) if (dep === id) count += 1
        }
        return count
      }

      function visibleNodes() {
        const out = []
        const walk = (id) => {
          const node = byId[id]
          if (node === undefined) return
          out.push(node)
          for (const child of visibleChildren(id)) walk(child.id)
        }
        for (const node of roots) walk(node.id)
        return out
      }

      // ── AX（Task 7）：可视树顺序 / 依赖替代文本 / roving tabindex / aria-live ──
      /** 可视树顺序的 id 序列（折叠隐藏的子树已跳过；方向键与 roving 用）。 */
      function visibleOrder() {
        return visibleNodes().map(node => node.id)
      }

      /** 适配节点上的 `deps`（上游 id 列表）→ depends 边（`annotationFor` 的输入）。 */
      function dependencyEdges() {
        const list = []
        for (const node of nodes) {
          const deps = Array.isArray(node.deps) ? node.deps : []
          for (const dep of deps) {
            if (typeof dep === 'string' && dep !== '') list.push({ from: dep, to: node.id, type: 'depends' })
          }
        }
        return list
      }

      /** 节点替代文本：标题 · 类型 · 状态 · 依赖（边只用颜色/线型不可读）。 */
      function nodeAriaLabel(node, edges) {
        const kind = KIND[node.kind] || KIND_FALLBACK
        return [
          node.title,
          kind.label,
          statusLabel(node),
          annotationFor(node, edges, translate),
        ].join(' · ')
      }

      /** 节点内的 `.rel-text` sr-only 摘要（上游/下游计数，读屏可定位关系）。 */
      function nodeRelText(node, edges) {
        return `${annotationFor(node, edges, translate)} · ${translate('ax.relSummary', {
          up: String(upCount(node.id)),
          down: String(downCount(node.id)),
        })}`
      }

      /** 结点是否在可视树里（pos 只在 computeLayout 后存在）。 */
      function isVisibleNode(id) {
        return id !== null && id !== undefined && pos.get(id) !== undefined
      }

      /** 当前唯一 tabindex=0 的节点：roving 焦点 > 选中 > 可视树首个。 */
      function rovingTargetId() {
        if (rovingId !== null && byId[rovingId] !== undefined && isVisibleNode(rovingId)) return rovingId
        if (selected !== null && isVisibleNode(selected)) return selected
        const order = visibleOrder()
        return order.length === 0 ? null : order[0]
      }

      /**
       * 把 roving tabindex 刷到画布卡片上（render/renderSelection 收尾调用）。
       * 卡片内的动作按钮/折叠胶囊跟随同一 roving 目标：只有焦点卡片上的控件是 0，
       * 其余 -1（Tab 只在整棵树/焦点卡片控件之间走，不产生 200 份按钮的 Tab 停点）。
       */
      function applyRovingTabindex() {
        const target = rovingTargetId()
        for (const element of nodesEl.children) {
          const isTarget = element.dataset.id === target
          element.setAttribute('tabindex', isTarget ? '0' : '-1')
          for (const control of element.querySelectorAll('.actions button, [data-collapse]')) {
            control.setAttribute('tabindex', isTarget ? '0' : '-1')
          }
        }
      }

      /** aria-live 播报（清空再写，保证同一句重复播报也能触发）。 */
      function announce(text) {
        if (announcerEl === null) return
        const message = String(text === null || text === undefined ? '' : text)
        if (message === '') return
        try {
          announcerEl.textContent = ''
          announcerEl.textContent = message
        } catch {
          /* 播报失败不影响画布 */
        }
      }

      /** 焦点移到某个 treeitem（方向键移动；元素先有 tabindex=0 再 focus）。 */
      function focusNodeById(id) {
        if (id === null || id === undefined) return false
        const element = nodeElement(id)
        if (element === null) return false
        rovingId = id
        applyRovingTabindex()
        try {
          element.focus({ preventScroll: true })
        } catch {
          try { element.focus() } catch { return false }
        }
        return true
      }

      /** 选中变化播报：`已选中 <标题>（<状态>）`。 */
      function announceSelection(id) {
        const node = byId[id]
        if (node === undefined) return
        announce(translate('ax.selected', { title: node.title, status: statusLabel(node) }))
      }

      /**
       * 事件路径上离目标最近的「卡片内交互控件」（按钮/输入/可编辑/data-act/data-collapse）。
       * 命中时卡片 keydown 必须让位给原生控件（Task 7 修复轮：Enter/Space 激活按钮）。
       */
      function interactiveKeyOrigin(event) {
        const path = typeof event.composedPath === 'function' ? event.composedPath() : []
        for (const entry of path) {
          if (!(entry instanceof Element)) continue
          if (entry === nodesEl) break
          const info = {
            tagName: entry.tagName,
            contentEditable: entry.isContentEditable === true,
            hasAct: typeof entry.hasAttribute === 'function' && entry.hasAttribute('data-act'),
            hasCollapse: typeof entry.hasAttribute === 'function' && entry.hasAttribute('data-collapse'),
          }
          if (isInteractiveKeyTarget(info)) return entry
        }
        return null
      }

      /** Shift+F10 / 右键菜单键 / M（无修饰）在焦点卡片上打开节点菜单。 */
      function isMenuShortcut(event) {
        if (event.key === 'ContextMenu') return true
        if (event.key === 'F10' && event.shiftKey === true) return true
        return (event.key === 'm' || event.key === 'M')
          && event.metaKey !== true && event.ctrlKey !== true
          && event.altKey !== true && event.shiftKey !== true
      }

      /** 在焦点卡片位置打开右键菜单（键盘路径；菜单 role=menu，焦点进第一项）。 */
      function openCardMenu(id) {
        const element = nodeElement(id)
        if (element === null) return false
        const rect = element.getBoundingClientRect()
        openMenu(rect.left + 10, rect.top + Math.min(Math.max(rect.height - 6, 10), 52), nodeMenu(id))
        return true
      }


      function computeLayout() {
        pos.clear()
        ownH.clear()
        subH.clear()
        const measure = (node) => {
          const kids = visibleChildren(node.id)
          const height = cardH.get(node.id) || (isContainer(node) ? CONT_H : LEAF_H)
          ownH.set(node.id, height)
          if (kids.length === 0) {
            subH.set(node.id, height)
            return height
          }
          let total = 0
          kids.forEach((child, index) => {
            total += measure(child)
            if (index < kids.length - 1) total += GAPY
          })
          subH.set(node.id, total)
          return total
        }
        const place = (node, x, top) => {
          const kids = visibleChildren(node.id)
          if (kids.length === 0) {
            pos.set(node.id, { x, y: top })
            return
          }
          let cursor = top
          for (const child of kids) {
            place(child, x + NW + GAPX, cursor)
            cursor += subH.get(child.id) + GAPY
          }
          const first = pos.get(kids[0].id)
          const last = pos.get(kids[kids.length - 1].id)
          const firstCenter = first.y + ownH.get(kids[0].id) / 2
          const lastCenter = last.y + ownH.get(kids[kids.length - 1].id) / 2
          pos.set(node.id, { x, y: (firstCenter + lastCenter) / 2 - ownH.get(node.id) / 2 })
        }
        let cursor = OY
        for (const node of roots) {
          measure(node)
          place(node, OX, cursor)
          cursor += (subH.get(node.id) || 0) + GAPY
        }
        for (const [id, offset] of offsets) {
          const point = pos.get(id)
          if (point !== undefined) pos.set(id, { x: point.x + offset.dx, y: point.y + offset.dy })
        }
      }

      // ── 节点渲染（原型 nodeHTML / metrics / badges）──
      function leafMetrics(node) {
        const items = canvasLeafMetricItems(node, upCount(node.id))
        // v0.5：按 item.tone 渲染（尝试=warn、停滞=warn、上次失败=err）；空 tone 不带多余空格。
        // 「上次驳回」的 value 可能是整段理由：长值加 `.long`（最多两行、省略号）并挂 title 显示全文，
        // 否则 nowrap 的 chip 会横向溢出 268px 卡片、被 .body 的 overflow:hidden 硬切。
        return items.map((item) => {
          const value = String(item.value)
          const long = value.length > 24
          const cls = `metric${item.tone === '' ? '' : ` ${item.tone}`}${long ? ' long' : ''}`
          const title = long ? ` title="${escapeCanvasHtml(value)}"` : ''
          return `<span class="${cls}"${title}>${escapeCanvasHtml(item.label)} <b>${escapeCanvasHtml(item.value)}</b></span>`
        }).join('')
      }

      function containerMetrics(node) {
        const [done, total] = leafProgress(node.id)
        let running = 0
        for (const entry of nodes) {
          if (entry.status !== 'running') continue
          if (isDesc(node.id, entry.id)) running += 1
        }
        const metrics = [
          `<span class="metric">子节点 <b>${String(countDesc(node.id))}</b></span>`,
          `<span class="metric ok">完成 <b>${String(done)}/${String(total)}</b></span>`,
        ]
        if (running > 0) metrics.push(`<span class="metric warn">运行 <b>${String(running)}</b></span>`)
        let stalled = 0
        let waiting = 0
        let reviewing = 0
        for (const entry of nodes) {
          if (!isDesc(node.id, entry.id)) continue
          if (entry.stalled === true) stalled += 1
          if (entry.hostStatus === 'awaiting-human' && entry.kind !== 'project' && entry.kind !== 'phase') waiting += 1
          if (entry.approving === true) reviewing += 1
        }
        if (stalled > 0) metrics.push(`<span class="metric warn">停滞 <b>${String(stalled)}</b></span>`)
        if (reviewing > 0) metrics.push(`<span class="metric warn">审批中 <b>${String(reviewing)}</b></span>`)
        if (waiting > 0) metrics.push(`<span class="metric err">待人工 <b>${String(waiting)}</b></span>`)
        const down = downCount(node.id)
        if (down > 0) metrics.push(`<span class="metric">下游 <b>${String(down)}</b></span>`)
        return metrics.join('')
      }

      function badgesHTML(node) {
        const badges = node.badges === undefined || node.badges === null ? [] : node.badges
        // 审批进行中（审批员子代理在审）≠ 待人工：前者出结论后自动继续，后者才需要用户动手。
        const waiting = node.approving === true
          ? '<span class="badge approving" title="审批员正在审这份计划；出结论后自动继续">自动审批中</span>'
          : node.hostStatus === 'awaiting-human'
            ? '<span class="badge gate" style="background:var(--red-soft);color:var(--red)" title="等待人工处理">待人工处理</span>'
            : ''
        return waiting + badges.map((badge) => {
          if (badge === 'frozen') return '<span class="badge lock" title="契约已冻结">契约冻结</span>'
          if (badge === 'gate') return '<span class="badge gate" title="需要人工门禁">门禁</span>'
          if (badge === 'human') return '<span class="badge human" title="只能由人推进">人工</span>'
          if (badge === 'wait') return '<span class="badge muted" title="等待依赖就绪">依赖未就绪</span>'
          if (badge === 'accepting') return '<span class="badge approving" title="第三层验收进行中">验收中</span>'
          if (badge === 'accept-rejected') return '<span class="badge gate" style="background:var(--red-soft);color:var(--red)" title="验收未通过，任务已打回">验收未通过</span>'
          return ''
        }).join('')
      }

      const KIND_FALLBACK = { label: '节点', icon: 'file', tone: 'slate' }
      const KIND = KIND_META
      const TONE = {
        slate: { bg: 'var(--slate-soft)', fg: 'var(--slate)' },
        violet: { bg: 'var(--violet-soft)', fg: 'var(--violet)' },
        blue: { bg: 'var(--blue-soft)', fg: 'var(--accent)' },
        green: { bg: 'var(--green-soft)', fg: 'var(--green)' },
        amber: { bg: 'var(--amber-soft)', fg: 'var(--amber)' },
        red: { bg: 'var(--red-soft)', fg: 'var(--red)' },
        accent: { bg: 'var(--blue-soft)', fg: 'var(--accent)' },
      }

      function nodeHTML(node, edges) {
        const kind = KIND[node.kind] || KIND_FALLBACK
        const tone = TONE[kind.tone] || TONE.slate
        const kids = childrenOf(node.id)
        const container = kids.length > 0
        const height = ownH.get(node.id) || (container ? CONT_H : LEAF_H)
        const [done, total] = container ? leafProgress(node.id) : [0, 0]
        const progress = container
          ? `<div class="progress"><div class="bar"><i style="width:${total ? String(Math.round(done / total * 100)) : '0'}%"></i></div><span class="num">${String(done)}/${String(total)}</span></div>`
          : ''
        // 原型 disabled/loading 两个演示态的 class / data-* / 动作行映射（与 shared 同款纯函数）。
        const presentation = canvasCardPresentation(node)
        // Task 7 修复轮：选中/焦点卡片的动作按钮进 Tab 顺序（其余卡片 -1），
        // 键盘用户 Tab 可从卡片进入「对话/详情」，Esc/← 回卡片（onNodesKeyDown 只处理卡片本身）。
        const isRoving = node.id === rovingTargetId()
        const actions = presentation.showActions
          ? `<div class="actions">
        <button class="act" data-act="chat" data-action="chat" data-id="${escapeCanvasHtml(node.id)}" tabindex="${isRoving ? '0' : '-1'}">${iconHtml('file')}对话</button>
        <button class="act" data-act="detail" data-action="detail" data-id="${escapeCanvasHtml(node.id)}" tabindex="${isRoving ? '0' : '-1'}">${iconHtml('eye')}详情</button>
      </div>`
          : ''
        const title = escapeCanvasHtml(node.title)
        const intent = escapeCanvasHtml(node.intent)
        const exec = node.exec === undefined || node.exec === null || node.exec === '' ? '未指定' : String(node.exec)
        const label = statusLabel(node)
        // Task 7：treeitem 语义。aria-level 用适配后的树深（根=1）；容器才有 aria-expanded；
        // roving tabindex 由 rovingTargetId() 决定（选中/焦点节点唯一 0，其余 -1）。
        const level = Number.isFinite(node.level) && node.level > 0 ? node.level : 1
        const aria = ariaForNode({
          id: node.id,
          children: kids.map(child => child.id),
          collapsed: collapsed.has(node.id),
        }, node.id === selected, level)
        const expandedAttr = aria['aria-expanded'] === undefined
          ? ''
          : ` aria-expanded="${aria['aria-expanded'] ? 'true' : 'false'}"`
        const siblings = node.parent === null || node.parent === undefined ? roots : childrenOf(node.parent)
        const posinset = Math.max(1, siblings.findIndex(entry => entry.id === node.id) + 1)
        const tabindex = isRoving ? '0' : '-1'
        const ariaLabel = escapeCanvasHtml(nodeAriaLabel(node, edges))
        const relText = escapeCanvasHtml(nodeRelText(node, edges))
        const collapsedNow = collapsed.has(node.id)
        const collapseLabel = collapsedNow
          ? translate('ax.expand', { title: node.title, count: String(countDesc(node.id)) })
          : translate('ax.collapse', { title: node.title, count: String(countDesc(node.id)) })
        const collapseTitle = collapsedNow ? '展开 ' + String(countDesc(node.id)) + ' 个节点' : '折叠'
        // v0.5：awaiting-human 用专属红点/红边框；stalled 是 running 的健康标志，不是独立终态。
        const visualStatus = node.approving === true
          ? 'approving'
          : node.hostStatus === 'awaiting-human' ? 'awaiting-human' : presentation.statusClass
        const stalledClass = node.stalled === true ? ' is-stalled' : ''
        return `<div class="node s-${escapeCanvasHtml(visualStatus)}${stalledClass}${presentation.isDisabled ? ' is-disabled' : ''}${presentation.isLoading ? ' is-loading' : ''}"
    data-id="${escapeCanvasHtml(node.id)}" data-node-id="${escapeCanvasHtml(node.id)}" data-kind="${escapeCanvasHtml(node.kind)}" data-cat="${escapeCanvasHtml(node.cat === undefined ? '' : node.cat)}" data-host-status="${escapeCanvasHtml(node.hostStatus === undefined ? '' : node.hostStatus)}" data-status="${escapeCanvasHtml(presentation.dataStatus)}" data-state="${escapeCanvasHtml(presentation.dataState)}" data-selected="false" data-rel=""
    role="${aria.role}" aria-level="${String(aria['aria-level'])}" aria-selected="false"${expandedAttr}
    aria-setsize="${String(siblings.length)}" aria-posinset="${String(posinset)}"
    aria-label="${ariaLabel}" tabindex="${tabindex}"${presentation.isDisabled ? ' aria-disabled="true"' : ''} style="height:${String(height)}px">
    <div class="body">
    <div class="row1">
      <span class="kindicon" style="background:${tone.bg};color:${tone.fg}">${iconHtml(kind.icon)}</span>
      <div class="tt">
        <div class="title">${title}</div>
        <div class="intent">${intent}</div>
      </div>
      <span class="dot"></span>
    </div>
    <div class="meta"><span>${escapeCanvasHtml(node.cat !== null && node.cat !== undefined && CAT_LABELS[node.cat] !== undefined ? kind.label + ' · ' + CAT_LABELS[node.cat] : kind.label)}</span><span class="sp">·</span><span>${escapeCanvasHtml(exec)}</span><span class="sp">·</span><span>${escapeCanvasHtml(label)}</span></div>
    ${progress}
    <div class="metrics">${container ? containerMetrics(node) : leafMetrics(node)}</div>
    <div class="foot"><div class="badges">${badgesHTML(node)}</div>${actions}</div>
    <span class="rel-text">${relText}</span>
    </div>
    ${container ? `<button class="collapse" data-collapse="${escapeCanvasHtml(node.id)}" tabindex="${isRoving ? '0' : '-1'}" aria-expanded="${collapsedNow ? 'false' : 'true'}" aria-label="${escapeCanvasHtml(collapseLabel)}" title="${escapeCanvasHtml(collapseTitle)}">${collapsedNow ? '+' + String(countDesc(node.id)) : '−'}</button>` : ''}
  </div>`
      }

      // ── 渲染（原型 render：布局 → 卡片 → 参考线 → 边 → 选中 → 小地图 → 过滤 → 量高）──
      /**
       * 重渲染前的画布焦点快照：卡片本身（`node`）、动作按钮（`act:chat|detail`）或
       * 折叠胶囊（`collapse`）。焦点不在画布内（面板输入框/菜单等）→ null。
       */
      function captureCanvasFocus() {
        const active = root.activeElement
        if (active === null || !(active instanceof Element)) return null
        const node = active.closest('.node')
        if (node === null) return null
        const nodeId = node.dataset.id
        if (typeof nodeId !== 'string' || nodeId === '') return null
        if (typeof active.hasAttribute === 'function' && active.hasAttribute('data-act')) {
          const act = typeof active.dataset === 'object' ? active.dataset.act : undefined
          return { nodeId, control: typeof act === 'string' && act !== '' ? `act:${act}` : 'node' }
        }
        if (typeof active.hasAttribute === 'function' && active.hasAttribute('data-collapse')) {
          return { nodeId, control: 'collapse' }
        }
        return { nodeId, control: 'node' }
      }

      /**
       * 重渲染后恢复焦点（zoom tier 切换 / locale refresh / setData 都会重建卡片 DOM）：
       * 节点还在 → 原卡片/原控件；节点被折叠或删除 → 可视树首个节点（`focusRestorePlan`）。
       */
      function restoreCanvasFocus(snapshot) {
        const plan = focusRestorePlan(snapshot, visibleOrder())
        if (plan === null) return
        rovingId = plan.nodeId
        applyRovingTabindex()
        if (plan.fallback === true || plan.control === 'node') {
          focusNodeById(plan.nodeId)
          return
        }
        const node = nodeElement(plan.nodeId)
        if (node === null) {
          focusNodeById(plan.nodeId)
          return
        }
        let target = null
        if (plan.control === 'collapse') target = node.querySelector('[data-collapse]')
        else if (plan.control.startsWith('act:')) target = node.querySelector(`[data-act="${plan.control.slice(4)}"]`)
        if (target === null || typeof target.focus !== 'function') {
          focusNodeById(plan.nodeId)
          return
        }
        try {
          target.focus({ preventScroll: true })
        } catch {
          try { target.focus() } catch { focusNodeById(plan.nodeId) }
        }
      }

      /** 对外 `render()`：捕获→重建→恢复焦点（内部递归收敛走 `renderOnce`，避免重复捕获）。 */
      function render() {
        if (destroyed) return
        const focusSnapshot = captureCanvasFocus()
        renderOnce()
        renderHumanReminder()
        restoreCanvasFocus(focusSnapshot)
      }

      function renderOnce() {
        if (destroyed) return
        renderPass = renderPass === undefined ? 1 : renderPass
        computeLayout()
        const visible = visibleNodes()
        const visibleSet = new Set(visible.map(node => node.id))
        const axEdges = dependencyEdges()
        nodesEl.innerHTML = visible.map(node => nodeHTML(node, axEdges)).join('')
        for (const element of nodesEl.children) {
          const point = pos.get(element.dataset.id)
          if (point === undefined) continue
          element.style.left = `${String(point.x)}px`
          element.style.top = `${String(point.y)}px`
        }
        // v0.5：不再画层级参考线/列标签；深度只决定树布局缩进，不再是语义
        // 边（父子实线 + depends 虚线 + echo 平行副本）
        const anchors = {}
        for (const node of visible) {
          const point = pos.get(node.id)
          if (point === undefined) continue
          const height = ownH.get(node.id) || LEAF_H
          anchors[node.id] = {
            l: { x: point.x, y: point.y + height / 2 },
            r: { x: point.x + NW, y: point.y + height / 2 },
          }
        }
        let paths = ''
        const edgePair = (id, cls, attrs, d) => `<path class="edge${cls}" data-edge="${id}" ${attrs} d="${d}"/><path class="edge echo" data-echo="${id}" d="${d}" transform="translate(0,3.2)"/>`
        for (const node of visible) {
          if (node.parent === null || node.parent === undefined || !visibleSet.has(node.parent)) continue
          const a = anchors[node.parent]
          const b = anchors[node.id]
          if (a === undefined || b === undefined) continue
          const mx = (a.r.x + b.l.x) / 2
          paths += edgePair('h:' + node.id, '', `data-child="${escapeCanvasHtml(node.id)}" data-parent="${escapeCanvasHtml(node.parent)}"`,
            `M${a.r.x} ${a.r.y} C${mx} ${a.r.y} ${mx} ${b.l.y} ${b.l.x} ${b.l.y}`)
        }
        if (showDeps) {
          for (const node of visible) {
            for (const dep of (node.deps || [])) {
              if (!visibleSet.has(dep)) continue
              if (anchors[dep] === undefined || anchors[node.id] === undefined) continue
              if (node.parent === dep) continue
              const a = anchors[dep].r
              const b = anchors[node.id].l
              const mx = (a.x + b.x) / 2
              paths += edgePair('d:' + dep + '>' + node.id, ' dep', `data-from="${escapeCanvasHtml(dep)}" data-to="${escapeCanvasHtml(node.id)}" marker-end="url(#arrow)"`,
                `M${a.x} ${a.y} C${mx} ${a.y} ${mx} ${b.y} ${b.x} ${b.y}`)
            }
          }
        }
        edgesEl.innerHTML = `<defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 8 4 0 8Z" fill="var(--border-strong)"/></marker></defs>${paths}`
        renderSelection()
        renderMinimap()
        applyFilter()
        // 量高：`#nodes.measuring` 期间把动作行也算进去，测量后按内容撑高（原型同款，最多 4 轮）
        nodesEl.classList.add('measuring')
        let grew = false
        for (const element of nodesEl.children) {
          const id = element.dataset.id
          const body = element.querySelector('.body')
          if (body === null) continue
          const need = Math.ceil(body.scrollHeight) + 2
          if (need > (ownH.get(id) || 0) + 0.5) {
            cardH.set(id, need)
            grew = true
          }
        }
        nodesEl.classList.remove('measuring')
        if (grew && renderPass < 4) {
          renderPass += 1
          renderOnce()
          return
        }
        renderPass = 1
        measuredCards = { tier: 'normal', heights: Object.fromEntries(cardH) }
        if (typeof opts.onDiag === 'function') {
          let dependsEdges = 0
          for (const node of nodes) dependsEdges += (node.deps === undefined ? 0 : node.deps.length)
          opts.onDiag({
            nodes: visible.length,
            dependsEdges,
            // 用户 2026-12-06：最小缩放 45%，不再有低缩放精简档（节点内容始终可见）。
            tier: 'normal',
            cards: nodesEl.children.length,
            runState,
            lastNotice,
          })
        }
      }

      // ── 选择 / 关系高亮（原型 relationsOf + renderSelection）──
      function relationsOf(id) {
        const up = new Set()
        const down = new Set()
        const sib = new Set()
        const self = byId[id]
        if (self === undefined) return { up, down, sib }
        let current = self.parent
        while (current !== null && current !== undefined) {
          up.add(current)
          current = byId[current] === undefined ? null : byId[current].parent
        }
        for (const dep of (self.deps || [])) up.add(dep)
        for (const node of nodes) {
          for (const dep of (node.deps || [])) if (dep === id) down.add(node.id)
        }
        const walk = (parentId) => childrenOf(parentId).forEach((child) => {
          down.add(child.id)
          walk(child.id)
        })
        walk(id)
        const parent = self.parent
        if (parent !== null && parent !== undefined) {
          for (const child of childrenOf(parent)) if (child.id !== id) sib.add(child.id)
        }
        up.delete(id)
        down.delete(id)
        sib.delete(id)
        return { up, down, sib }
      }

      function paintEdge(main, up, down, dim) {
        main.classList.toggle('up', up)
        main.classList.toggle('down', down)
        main.classList.toggle('dim', dim)
        main.dataset.rel = up ? 'up' : down ? 'down' : dim ? 'dim' : ''
        // 不用属性选择器拼 id（host 的节点 id 是自由字符串，可能含引号/反斜杠）。
        let echo = null
        if (main.dataset.edge !== undefined) {
          for (const candidate of edgesEl.querySelectorAll('.edge.echo')) {
            if (candidate.dataset.echo === main.dataset.edge) {
              echo = candidate
              break
            }
          }
        }
        if (echo !== null) {
          echo.classList.toggle('on', down)
          echo.classList.toggle('down', down)
          echo.dataset.rel = down ? 'down' : ''
        }
      }

      function nodeElement(id) {
        for (const element of nodesEl.children) {
          if (element.dataset.id === id) return element
        }
        return null
      }

      function renderSelection() {
        const allNodes = [...nodesEl.children]
        if (selected === null) {
          for (const element of allNodes) {
            element.classList.remove('sel', 'rel-up', 'rel-down', 'rel-sib', 'rel-dim')
            element.dataset.selected = 'false'
            element.dataset.rel = ''
            element.setAttribute('aria-selected', 'false')
            element.setAttribute('data-state', element.classList.contains('is-disabled')
              ? 'disabled'
              : element.classList.contains('is-loading') ? 'loading' : 'default')
          }
          for (const edge of edgesEl.querySelectorAll('.edge[data-edge]')) paintEdge(edge, false, false, false)
          applyRovingTabindex()
          return
        }
        const relation = relationsOf(selected)
        for (const element of allNodes) {
          const id = element.dataset.id
          const isSel = id === selected
          const isUp = relation.up.has(id)
          const isDown = relation.down.has(id)
          const isSib = relation.sib.has(id)
          element.classList.toggle('sel', isSel)
          element.classList.toggle('rel-up', isUp && !isSel)
          element.classList.toggle('rel-down', isDown && !isSel && !isUp)
          element.classList.toggle('rel-sib', isSib && !isSel && !isUp && !isDown)
          element.classList.toggle('rel-dim', !isSel && !isUp && !isDown && !isSib)
          element.dataset.selected = isSel ? 'true' : 'false'
          element.dataset.rel = isSel ? 'self' : isUp ? 'up' : isDown ? 'down' : isSib ? 'sib' : 'dim'
          element.setAttribute('aria-selected', isSel ? 'true' : 'false')
          element.setAttribute('data-state', element.classList.contains('is-disabled')
            ? 'disabled'
            : element.classList.contains('is-loading')
              ? 'loading'
              : isSel ? 'focused' : 'default')
        }
        for (const edge of edgesEl.querySelectorAll('.edge[data-child]')) {
          const child = edge.dataset.child
          const parent = edge.dataset.parent
          const isUp = relation.up.has(child) || (child === selected && relation.up.has(parent))
          const isDown = relation.down.has(child)
          paintEdge(edge, isUp, isDown && !isUp, !isUp && !isDown)
        }
        for (const edge of edgesEl.querySelectorAll('.edge[data-from]')) {
          const from = edge.dataset.from
          const to = edge.dataset.to
          const hit = (from === selected) || (to === selected)
            || relation.up.has(from) || relation.up.has(to)
            || relation.down.has(from) || relation.down.has(to)
          paintEdge(edge, to === selected || relation.up.has(to), from === selected || relation.down.has(from), !hit)
        }
        applyFilter()
        applyRovingTabindex()
      }

      function applyFilter() {
        const active = filterMode !== 'all' || query !== ''
        for (const element of nodesEl.children) {
          const node = byId[element.dataset.id]
          if (node === undefined) continue
          let ok = true
          if (filterMode === 'running') ok = node.status === 'running'
          if (filterMode === 'ready') ok = node.status === 'ready'
          if (filterMode === 'blocked') ok = node.approving !== true && (node.status === 'blocked' || node.status === 'stale' || node.hostStatus === 'awaiting-human' || node.stalled === true)
          if (filterMode === 'done') ok = node.status === 'done'
          if (query !== '') {
            ok = ok && ((node.title || '').toLowerCase().includes(query)
              || node.id.includes(query)
              || (node.intent || '').toLowerCase().includes(query))
          }
          // Task 6e：选中节点自身与 up/down/sib 关系节点不参与淡化——关系高亮优先于
          // 搜索/筛选的「未命中」淡化（用户：淡化加强但不能影响选中与关系节点）。
          const related = element.classList.contains('sel')
            || element.classList.contains('rel-up')
            || element.classList.contains('rel-down')
            || element.classList.contains('rel-sib')
          element.classList.toggle('dim', active && !ok && !related)
        }
      }

      // ── 视图变换 / 小地图（原型 applyView / fitAll / renderMinimap）──
      function applyView() {
        if (destroyed) return
        world.style.transform = `translate(${String(view.x)}px,${String(view.y)}px) scale(${String(view.k)})`
        if (zoomLabelEl !== null) zoomLabelEl.textContent = `${String(Math.round(view.k * 100))}%`
        renderMinimapView()
      }

      function treeBounds() {
        const visible = visibleNodes()
        let minX = 1e9
        let minY = 1e9
        let maxX = -1e9
        let maxY = -1e9
        for (const node of visible) {
          const point = pos.get(node.id)
          if (point === undefined) continue
          const height = ownH.get(node.id) || LEAF_H
          minX = Math.min(minX, point.x)
          minY = Math.min(minY, point.y)
          maxX = Math.max(maxX, point.x + NW)
          maxY = Math.max(maxY, point.y + height)
        }
        return { minX, minY, maxX, maxY }
      }

      function viewportRect() {
        return viewport.getBoundingClientRect()
      }

      function fitAll() {
        const perfStarted = canvasPerfNow()
        const bounds = treeBounds()
        if (bounds.minX === 1e9) return false
        const rect = viewportRect()
        if (rect.width < 80 || rect.height < 80) return false
        const padL = 30
        const padT = 100
        const padB = 150
        const padR = panelVisible ? 430 : 30
        const availW = Math.max(240, rect.width - padL - padR)
        const availH = Math.max(240, rect.height - padT - padB)
        const k = Math.min(1.05, Math.max(ZOOM_MIN, Math.min(availW / (bounds.maxX - bounds.minX), availH / (bounds.maxY - bounds.minY))))
        view.k = k
        view.x = padL + (availW - (bounds.maxX - bounds.minX) * k) / 2 - bounds.minX * k
        view.y = padT + (availH - (bounds.maxY - bounds.minY) * k) / 2 - bounds.minY * k
        reportCanvasPerf('fit', perfStarted, { width: Math.round(rect.width), height: Math.round(rect.height) })
        applyView()
        hasFit = true
        return true
      }

      /**
       * 原型 `initialView`（首屏视图，与 `fitAll` 不同）：进入画布固定缩到最小缩放 45%
       * （用户 2026-12-06），再把整棵可见树在画布可用区内**水平 + 垂直居中**。
       * 右侧面板打开时可用区 = 视口减去面板宽度，内容不会被面板压住。
       */
      function initialView() {
        const bounds = treeBounds()
        if (bounds.minX === 1e9) return false
        const rect = viewportRect()
        if (rect.width < 80 || rect.height < 80) return false
        const perfStarted = canvasPerfNow()
        const areaW = Math.max(240, rect.width - (panelVisible ? 430 : 0))
        const contentW = Math.max(1, bounds.maxX - bounds.minX)
        const contentH = Math.max(1, bounds.maxY - bounds.minY)
        // 用户 2026-12-06：进入画布先缩小到 45%（= ZOOM_MIN），再按整树居中。
        const k = ZOOM_MIN
        view.k = k
        view.x = areaW / 2 - (bounds.minX + contentW / 2) * k
        view.y = rect.height / 2 - (bounds.minY + contentH / 2) * k
        applyView()
        reportCanvasPerf('initial-view', perfStarted, { width: Math.round(rect.width), height: Math.round(rect.height) })
        hasFit = true
        return true
      }

      /**
       * 把指定节点移到画布中心并短暂高亮——**不改变选中**、不触发面板切换。
       * 详情「关联需求」tag 用它定位承载节点（用户 2026-12-03：是聚焦，不是选中）。
       *
       * @param {string} id 节点 id
       * @returns {boolean} false = 节点不存在
       */
      function centerOn(id) {
        if (id === null || id === undefined) return false
        const point = pos.get(id)
        if (point === undefined) return false
        const rect = viewportRect()
        const k = Math.max(view.k, 0.85)
        const availW = rect.width - 24 - (panelVisible ? 430 : 24)
        view.k = k
        view.x = 24 + (availW - NW * k) / 2 - point.x * k
        view.y = rect.height / 2 - (point.y + (ownH.get(id) || LEAF_H) / 2) * k
        applyView()
        // 用户 2026-12-03 修正：选中的卡片也播放聚焦效果（统一柔光晕）。
        const element = nodeElement(id)
        if (element !== null) {
          element.classList.remove('locate')
          // 重新触发动画（连续定位同一节点时也能看到脉冲）。
          void element.offsetWidth
          element.classList.add('locate')
          if (locateTimer !== null) clearTimeout(locateTimer)
          locateTimer = setTimeout(() => {
            locateTimer = null
            const current = nodeElement(id)
            if (current !== null) current.classList.remove('locate')
          }, 1700)
        }
        return true
      }

      function focusSelected() {
        if (selected === null) return
        centerOn(selected)
      }

      function zoomAt(factor, cx, cy) {
        const nextK = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, view.k * factor))
        if (nextK === view.k) return
        let centerX = cx
        let centerY = cy
        if (centerX === undefined || centerY === undefined) {
          const rect = viewportRect()
          centerX = rect.width / 2
          centerY = rect.height / 2
        }
        view.x = centerX - (centerX - view.x) * (nextK / view.k)
        view.y = centerY - (centerY - view.y) * (nextK / view.k)
        view.k = nextK
        applyView()
      }

      function renderMinimap() {
        const bounds = treeBounds()
        if (bounds.minX === 1e9) {
          if (mmNodesEl !== null) mmNodesEl.innerHTML = ''
          mmBounds = null
          return
        }
        const width = (minimapEl === null ? 0 : minimapEl.clientWidth) || 184
        const height = (minimapEl === null ? 0 : minimapEl.clientHeight) || 118
        const pad = 10
        mmScale = Math.min((width - pad * 2) / (bounds.maxX - bounds.minX), (height - pad * 2) / (bounds.maxY - bounds.minY))
        mmBounds = bounds
        if (mmNodesEl === null) return
        const visible = visibleNodes()
        mmNodesEl.innerHTML = visible.map((node) => {
          const point = pos.get(node.id)
          if (point === undefined) return ''
          const nodeHeight = ownH.get(node.id) || LEAF_H
          const color = node.approving === true ? 'var(--amber)'
            : node.hostStatus === 'awaiting-human' ? 'var(--red)'
            : node.stalled === true ? 'var(--amber)'
              : node.status === 'running' ? 'var(--accent)'
                : node.status === 'done' ? 'var(--green)'
                  : node.status === 'blocked' ? 'var(--red)'
                    : node.status === 'stale' ? 'var(--amber)'
                      : 'var(--text-3)'
          return `<i class="mm-node" data-node-id="${escapeCanvasHtml(node.id)}" role="button" aria-label="${escapeCanvasHtml(node.title)}" style="left:${String(pad + (point.x - bounds.minX) * mmScale)}px;top:${String(pad + (point.y - bounds.minY) * mmScale)}px;width:${String(Math.max(2, NW * mmScale))}px;height:${String(Math.max(2, nodeHeight * mmScale))}px;background:${color}"></i>`
        }).join('')
        renderMinimapView()
      }

      function renderMinimapView() {
        if (mmBounds === null || mmViewEl === null) return
        const width = (minimapEl === null ? 0 : minimapEl.clientWidth) || 184
        const height = (minimapEl === null ? 0 : minimapEl.clientHeight) || 118
        const pad = 10
        const rect = viewportRect()
        const wx = -view.x / view.k
        const wy = -view.y / view.k
        const ww = rect.width / view.k
        const wh = rect.height / view.k
        const innerW = width - pad * 2
        const innerH = height - pad * 2
        const x = pad + (wx - mmBounds.minX) * mmScale
        const y = pad + (wy - mmBounds.minY) * mmScale
        let vw = Math.max(8, ww * mmScale)
        let vh = Math.max(8, wh * mmScale)
        const left = Math.min(Math.max(x, pad), pad + innerW - 8)
        const top = Math.min(Math.max(y, pad), pad + innerH - 8)
        vw = Math.min(vw, pad + innerW - left)
        vh = Math.min(vh, pad + innerH - top)
        mmViewEl.style.left = `${String(left)}px`
        mmViewEl.style.top = `${String(top)}px`
        mmViewEl.style.width = `${String(vw)}px`
        mmViewEl.style.height = `${String(vh)}px`
      }

      function jumpToMinimap(event) {
        if (mmBounds === null || minimapEl === null) return
        const rect = minimapEl.getBoundingClientRect()
        const pad = 10
        const viewportSize = viewportRect()
        const wx = mmBounds.minX + (event.clientX - rect.left - pad) / mmScale
        const wy = mmBounds.minY + (event.clientY - rect.top - pad) / mmScale
        view.x = viewportSize.width / 2 - wx * view.k
        view.y = viewportSize.height / 2 - wy * view.k
        applyView()
      }

      // ── 选中 / 对话 / 详情（桥接给父层；不在 shadow 里维护面板）──
      /**
       * 选中节点。
       *
       * @param {string} id 节点 id
       * @param {'chat'|'detail'} [tab] 面板目标 tab
       * @param {{focus?: boolean}} [options] `focus:false` = 只改选中/roving，不抢焦点
       *   （spec §11.16 `select(id, tab, opts)` 的焦点语义；面板内跳转/自动化用）
       * @returns {{ok: boolean, nodeId?: string, code?: string}}
       */
      function select(id, tab, options) {
        if (id === null || id === undefined || byId[id] === undefined) return { ok: false, code: 'not-found' }
        const focus = !(options !== null && options !== undefined
          && typeof options === 'object' && options.focus === false)
        const changed = selected !== id
        selected = id
        // Task 7：roving tabindex 目标跟随选中；renderSelection 会把它刷成唯一 tabindex=0。
        rovingId = id
        renderSelection()
        const element = nodeElement(id)
        if (focus && element !== null) {
          try {
            element.focus({ preventScroll: true })
          } catch {
            try { element.focus() } catch { /* 忽略焦点异常 */ }
          }
        }
        if (changed) announceSelection(id)
        if (tab === 'chat') {
          if (typeof opts.onOpenChat === 'function') opts.onOpenChat(id)
        } else if (tab === 'detail') {
          if (typeof opts.onDetail === 'function') opts.onDetail(id)
        } else if (typeof opts.onSelect === 'function') {
          opts.onSelect(id)
        }
        return { ok: true, nodeId: id }
      }

      function clearSelection() {
        if (selected === null && rovingId === null) return { ok: true }
        selected = null
        // 清选中后 roving 焦点回到可视树首个节点（spec：清选中 blur，Tab 再从树首进入）。
        rovingId = null
        for (const element of nodesEl.children) {
          if (element.classList.contains('node') && root.activeElement === element) {
            try {
              element.blur()
            } catch {
              /* 忽略 */
            }
          }
        }
        renderSelection()
        announce(translate('ax.cleared'))
        if (typeof opts.onDeselect === 'function') opts.onDeselect()
        return { ok: true }
      }

      function toggleCollapse(id) {
        const wasCollapsed = collapsed.has(id)
        const focusedBefore = rovingId
        if (wasCollapsed) collapsed.delete(id)
        else collapsed.add(id)
        if (!wasCollapsed && selected !== null && isDesc(id, selected)) select(id)
        const node = byId[id]
        const title = node === undefined ? id : node.title
        render()
        // 折叠/展开会重建卡片 DOM：把焦点放回该节点（被折叠隐藏则回到它自己）。
        const target = focusedBefore !== null && focusedBefore !== id && isVisibleNode(focusedBefore)
          ? focusedBefore
          : id
        rovingId = target
        applyRovingTabindex()
        focusNodeById(target)
        announce(wasCollapsed
          ? translate('ax.expanded', { title })
          : translate('ax.collapsed', { title }))
      }

      // ── 覆盖层提示 / 右键菜单 / 快捷键浮层 / 工具栏动作（原型 v0.4 行为）──
      /**
       * 统一提示入口（Task 6d）：优先走 `opts.onNotice` → 主面板 React 的 light DOM toast
       * （`data-orch-toast`，2.6s，z-index 高于面板，一定可见）；没有宿主回调时（harness /
       * 无 React 层）才退回 shadow 内的原型 `.overlay-notice`，避免任何动作静默。
       *
       * @param {string} text 用户可读提示
       */
      /** P6-04：上报画布人工操作（opts.onUiAction → 主面板 → 宿主日志）。 */
      function reportUiAction(action, detail) {
        if (typeof opts.onUiAction !== 'function') return
        try { opts.onUiAction(action, detail === undefined ? null : detail) } catch { /* 日志失败不影响 UI */ }
      }

      // P5-04：画布真实数据的耗时埋点（只写宿主审计日志 ui.log，失败静默）。
      const canvasPerfNow = () => (typeof performance === 'object' && typeof performance.now === 'function' ? performance.now() : Date.now())
      function reportCanvasPerf(kind, startedAt, extra) {
        try {
          const ms = Math.round((canvasPerfNow() - startedAt) * 10) / 10
          const nodeCount = Array.isArray(nodes) ? nodes.length : 0
          reportUiAction('canvas:perf', { detail: { kind, ms, nodes: nodeCount, k: Math.round(view.k * 100) / 100, ...(extra ?? {}) } })
        } catch { /* 计时失败不影响 UI */ }
      }

      function showOverlayNotice(text) {
        const message = String(text === null || text === undefined ? '' : text)
        if (message === '') return
        lastNotice = message
        // Task 7：同一句提示也写进画布 shadow 内的 aria-live 播报器（与 React toast 同源）。
        announce(message)
        if (typeof opts.onNotice === 'function') {
          try {
            opts.onNotice(message)
          } catch (error) {
            pushDiagError('notice', error)
          }
          return
        }
        if (overlayNoticeEl === null) return
        overlayNoticeEl.textContent = message
        overlayNoticeEl.classList.add('show')
        if (noticeTimer !== null) clearTimeout(noticeTimer)
        noticeTimer = setTimeout(() => {
          noticeTimer = null
          if (overlayNoticeEl !== null) overlayNoticeEl.classList.remove('show')
        }, 2600)
      }

      /** 把运行态同步到项目卡 modechip（文案 / 状态色 / tooltip）。 */
      function renderModeChip() {
        if (modeChipEl === null) return
        const chip = nextCanvasRunState(runState, 'noop').modechip
        modeChipEl.textContent = ''
        const dot = document.createElement('span')
        dot.className = 'live'
        modeChipEl.appendChild(dot)
        modeChipEl.appendChild(document.createTextNode(chip.label))
        modeChipEl.classList.toggle('ok', chip.tone === 'ok')
        modeChipEl.classList.toggle('warn', chip.tone === 'warn')
        modeChipEl.classList.toggle('danger', chip.tone === 'danger')
        modeChipEl.classList.toggle('done', chip.tone === 'done')
        // 受阻时把「几个节点」写进 tooltip：用户点开卡片就知道该重试谁。
        // 口径与卡片统计一致（交付叶子级），避免 tooltip 说 3、统计说 2。
        const blockedCount = runState === 'blocked' ? canvasProjectSummary(nodes).blocked : 0
        modeChipEl.title = blockedCount > 0
          ? `${String(blockedCount)} 个节点受阻：引擎在运行但没有可派发的活。修复后点「重试」，或停止项目收口`
          : chip.title
        modeChipEl.dataset.runState = runState
      }

      /** 同步引擎（或宿主快照）给出的运行态；只改 chip，不写状态机。 */
      function setRunState(state) {
        const nextState = state === 'paused' || state === 'stopped' || state === 'idle' || state === 'done' || state === 'blocked'
          ? state
          : 'live'
        if (nextState === runState) return
        runState = nextState
        renderModeChip()
        renderEngineRunButton()
      }

      /**
       * 项目终态（done）不再接受启停：暂停/停止按钮置灰，
       * 避免把「已完成」项目点成 paused（引擎仍会写库）。
       */
      function renderEngineStopButtons() {
        const terminal = runState === 'done'
        for (const action of ['pause', 'stop']) {
          const button = q(`.line3 .tbtn[data-action="${action}"]`)
          if (button === null) continue
          button.disabled = terminal
          if (terminal) button.title = '项目已完成：无需暂停/停止'
          else button.removeAttribute('title')
        }
      }

      /** 引擎运行态 → 「启动引擎 / 继续 / 引擎运行中 / 已完成」按钮（P3-14 补漏的启动入口）。 */
      function renderEngineRunButton() {
        renderEngineStopButtons()
        const button = q('#engineRunBtn')
        if (button === null) return
        if (runState === 'done') {
          button.textContent = '已完成'
          button.dataset.action = 'none'
          button.disabled = true
          button.title = '项目已完成（质量门禁通过）：无需启动引擎'
          return
        }
        if (engineRunning === true && (runState === 'live' || runState === 'blocked')) {
          button.textContent = '引擎运行中'
          button.dataset.action = 'none'
          button.disabled = true
          // 受阻时引擎确实还在跑（只是没活可派），别把按钮文案写回「启动引擎」。
          button.title = runState === 'blocked'
            ? '引擎在运行，但没有可派发的节点：修复受阻节点后点「重试」'
            : '引擎正在运行'
          return
        }
        button.disabled = false
        if (runState === 'paused' || runState === 'stopped') {
          button.textContent = '继续'
          button.dataset.action = 'resume'
          button.title = '继续派发（恢复引擎）'
          return
        }
        button.textContent = '启动引擎'
        button.dataset.action = 'start'
        button.title = '启动执行引擎'
      }

      /** 宿主快照 → 引擎运行态（决定启动/继续按钮文案）。 */
      function setEngineRunning(flag) {
        const next = flag === true
        if (next === engineRunning) return
        engineRunning = next
        renderEngineRunButton()
      }

      /**
       * 项目卡暂停/停止：P3-14 起优先交给宿主引擎动作（`POST /engine`），
       * 失败/未装配时退回本地状态机（至少可见，不静默）。
       */
      async function applyRunAction(action) {
        // 终态兜底：按钮已禁用；万一手动触发，也不要把「已完成」项目打回 paused/live。
        if (runState === 'done') {
          showOverlayNotice('项目已完成（质量门禁通过），无需再启动、暂停或停止引擎')
          return
        }
        if (typeof opts.onEngineAction === 'function') {
          showOverlayNotice(action === 'pause'
            ? '正在暂停引擎…'
            : action === 'stop'
              ? '正在停止引擎…'
              : action === 'start'
                ? '正在启动引擎…'
                : '正在恢复引擎…')
          let result
          try {
            result = await opts.onEngineAction({ action, current: runState })
          } catch {
            result = { ok: false, message: '引擎动作失败' }
          }
          if (result === null || result === undefined || result.ok !== true) {
            showOverlayNotice((result !== null && typeof result === 'object' && typeof result.message === 'string')
              ? result.message
              : '引擎动作失败')
            return
          }
          if (typeof result.runState === 'string') setRunState(result.runState)
          showOverlayNotice(typeof result.notice === 'string' && result.notice !== '' ? result.notice : '已提交')
          return
        }
        const next = nextCanvasRunState(runState, action)
        if (!next.changed) {
          showOverlayNotice(next.notice || '当前状态没有变化')
          return
        }
        runState = next.state
        renderModeChip()
        showOverlayNotice(next.notice)
      }

      function hideMenu() {
        if (ctxMenuEl !== null) ctxMenuEl.style.display = 'none'
        menuItems = []
        const returnTo = menuReturnFocus
        menuReturnFocus = null
        if (returnTo !== null && typeof returnTo.focus === 'function') {
          try { returnTo.focus() } catch { /* 忽略焦点异常 */ }
        }
      }

      /** 原型 `openMenu`：菜单 DOM 每次重建；点击委托在 shadowRoot 上（回调查 `menuItems`）。 */
      function openMenu(x, y, items) {
        if (ctxMenuEl === null) return
        menuItems = items
        menuReturnFocus = root.activeElement instanceof Element ? root.activeElement : null
        ctxMenuEl.innerHTML = items.map((item) => item.sep
          ? '<div class="sep"></div>'
          : `<button type="button" role="menuitem" data-key="${escapeCanvasHtml(item.key)}">${item.icon || ''}<span>${escapeCanvasHtml(item.label)}</span></button>`).join('')
        ctxMenuEl.style.display = 'block'
        ctxMenuEl.style.left = `${String(Math.min(x, window.innerWidth - 210))}px`
        ctxMenuEl.style.top = `${String(Math.min(y, window.innerHeight - ctxMenuEl.offsetHeight - 12))}px`
        // 菜单是 role=menu：打开后焦点进第一项，Esc/点空白关闭时还原到打开前元素。
        const firstItem = ctxMenuEl.querySelector('button[role="menuitem"]')
        if (firstItem !== null) {
          try { firstItem.focus() } catch { /* 忽略焦点异常 */ }
        }
      }

      /**
       * 右键菜单键盘（Task 7 修复轮）：↑↓/Home/End 在菜单项间移动（首尾循环），
       * Enter/Space 走按钮原生 click（点击委托触发对应动作），Esc 关闭并把焦点还给打开前的卡片。
       */
      const onMenuKeyDown = (event) => {
        if (ctxMenuEl === null || ctxMenuEl.style.display === 'none') return
        if (event.isComposing === true) return
        const items = [...ctxMenuEl.querySelectorAll('button[role="menuitem"]')]
        if (items.length === 0) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          hideMenu()
          return
        }
        if (event.key === 'Tab') {
          hideMenu()
          return
        }
        const current = items.indexOf(root.activeElement)
        const next = nextMenuIndex(current, event.key, items.length)
        if (next === -1) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
          event.preventDefault()
          event.stopPropagation()
          items[next].focus()
        }
      }

      function nodeMenu(id) {
        const node = byId[id]
        const container = node !== undefined && isContainer(node)
        return [
          { key: 'chat', label: '对话', icon: iconHtml('file'), run: () => select(id, 'chat') },
          { key: 'detail', label: '详情', icon: iconHtml('eye'), run: () => select(id, 'detail') },
          { key: 'focus', label: '居中此节点', icon: iconHtml('layout'), run: () => { select(id); focusSelectedWithNotice() } },
          { sep: true },
          { key: 'collapse', label: container ? (collapsed.has(id) ? '展开子树' : '折叠子树') : '没有子节点', icon: iconHtml('layers'), run: () => { if (container) toggleCollapse(id); else showOverlayNotice('该节点没有子节点，无法折叠/展开') } },
          { key: 'reset', label: '重置位置', icon: iconHtml('grid'), run: () => { offsets.delete(id); render(); showOverlayNotice('已重置该节点位置') } },
        ]
      }

      function canvasMenu() {
        return [
          { key: 'fit', label: '适应画面', icon: iconHtml('layout'), run: fitAllWithNotice },
          { key: 'focus', label: '居中选中节点', icon: iconHtml('eye'), run: focusSelectedWithNotice },
          { key: 'tidy', label: '整理布局', icon: iconHtml('grid'), run: tidyLayout },
          { sep: true },
          { key: 'deps', label: showDeps ? '隐藏关联线' : '显示关联线', icon: iconHtml('link'), run: toggleDeps },
          { key: 'grid', label: showGrid ? '隐藏网格' : '显示网格', icon: iconHtml('grid'), run: toggleGrid },
        ]
      }

      function showShortcuts() {
        if (shortcutsEl === null) return
        shortcutsReturnFocus = root.activeElement instanceof Element ? root.activeElement : null
        shortcutsEl.classList.add('show')
        // 原型 `.shortcuts{z-index:95}` 盖在面板（40）之上；shadow 内容受宿主层叠上下文限制，
        // 打开时把画布宿主抬到面板之上，关闭后恢复（Open 期间画布即模态背景）。
        if (hostElement !== null && hostElement !== undefined) hostElement.style.zIndex = '60'
      }

      function hideShortcuts() {
        if (shortcutsEl === null) return
        shortcutsEl.classList.remove('show')
        if (hostElement !== null && hostElement !== undefined) hostElement.style.zIndex = ''
        const returnTo = shortcutsReturnFocus
        shortcutsReturnFocus = null
        if (returnTo !== null && typeof returnTo.focus === 'function') {
          try { returnTo.focus() } catch { /* 忽略焦点异常 */ }
        }
      }

      /** 原型 Esc 级联的前两级：先收快捷键浮层、再收右键菜单；返回「是否消费了 Esc」。 */
      function hideTransient() {
        if (shortcutsEl !== null && shortcutsEl.classList.contains('show')) {
          hideShortcuts()
          return true
        }
        if (ctxMenuEl !== null && ctxMenuEl.style.display !== 'none') {
          hideMenu()
          return true
        }
        return false
      }

      /** 「适应画面」：真实重算视图 + toast（缩放到 180% 时视图变化容易被忽略）。 */
      function fitAllWithNotice() {
        if (fitAll() === false) {
          showOverlayNotice('画布还没有可适应的节点')
          return
        }
        showOverlayNotice(`已适应画面（${String(Math.round(view.k * 100))}%）`)
      }

      /** 「居中选中节点」：没有选中（或位置未知）时给出可见提示，而不是静默 no-op。 */
      function focusSelectedWithNotice() {
        if (selected === null) {
          showOverlayNotice('先选中一个节点再居中')
          return
        }
        if (pos.get(selected) === undefined) {
          showOverlayNotice('选中节点不在当前视图，无法居中')
          return
        }
        focusSelected()
        showOverlayNotice('已居中选中节点')
      }

      /** 「整理布局」：清掉手拖偏移并重新适应画面（原型 tidyBtn 同款 = offsets.clear + fit）。 */
      function tidyLayout() {
        const moved = offsets.size
        offsets.clear()
        render()
        fitAll()
        showOverlayNotice(moved === 0
          ? '已整理布局（没有手动拖动的节点）'
          : `已整理布局（复位 ${String(moved)} 个手动拖动的节点）`)
      }

      function toggleGrid() {
        showGrid = !showGrid
        const button = q('#gridBtn')
        if (button !== null) button.classList.toggle('on', showGrid)
        world.classList.toggle('no-grid', !showGrid)
        showOverlayNotice(showGrid ? '已显示网格' : '已隐藏网格')
      }

      function toggleDeps() {
        showDeps = !showDeps
        const button = q('#depBtn')
        if (button !== null) button.classList.toggle('on', showDeps)
        render()
        showOverlayNotice(showDeps ? '已显示关联线' : '已隐藏关联线')
      }

      function collapseAllNodes() {
        let count = 0
        for (const node of nodes) {
          if (!isContainer(node)) continue
          count += 1
          collapsed.add(node.id)
        }
        render()
        showOverlayNotice(count === 0 ? '没有可折叠的容器节点' : `已折叠全部 ${String(count)} 个容器`)
      }

      function expandAllNodes() {
        collapsed.clear()
        render()
        showOverlayNotice('已展开全部节点')
      }

      function toggleTheme() {
        const result = toggleHostTheme()
        // 主题服务写入后立即同步 shadow 的 data-theme（视觉变化不等 async 主题广播）。
        if (hostElement !== null && hostElement !== undefined) hostElement.setAttribute('data-theme', result.theme)
        if (result.source === 'host') {
          showOverlayNotice(`已切换为${result.theme === 'dark' ? '深色' : '浅色'}主题`)
        } else {
          showOverlayNotice(`宿主主题服务未就绪：画布已切换为${result.theme === 'dark' ? '深色' : '浅色'}（仅本画布）`)
        }
        render()
      }

      function refreshAll() {
        hideMenu()
        hideShortcuts()
        clearSelection()
        showOverlayNotice('正在重新读取项目与节点…')
        if (typeof opts.onRefresh === 'function') opts.onRefresh()
      }

      // ── 交互：平移 / 缩放 / 节点拖拽 / 点击（原型同款）──
      let dragging = false
      let dragStart = null
      let panMoved = false

      const onViewportPointerDown = (event) => {
        if (event.target.closest('.node') !== null) return
        if (event.button !== 0) return
        dragging = true
        panMoved = false
        viewport.classList.add('dragging')
        dragStart = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y }
        try {
          viewport.setPointerCapture(event.pointerId)
        } catch {
          /* 忽略 */
        }
      }
      const onViewportPointerMove = (event) => {
        if (!dragging || dragStart === null) return
        if (Math.abs(event.clientX - dragStart.x) + Math.abs(event.clientY - dragStart.y) > 3) panMoved = true
        view.x = dragStart.vx + (event.clientX - dragStart.x)
        view.y = dragStart.vy + (event.clientY - dragStart.y)
        applyView()
      }
      const onViewportPointerUp = () => {
        const clickedBlank = dragging && !panMoved
        dragging = false
        viewport.classList.remove('dragging')
        if (clickedBlank) clearSelection()
      }
      const onViewportWheel = (event) => {
        event.preventDefault()
        if (event.ctrlKey || event.metaKey) {
          const rect = viewportRect()
          zoomAt(Math.exp(-event.deltaY * 0.0022), event.clientX - rect.left, event.clientY - rect.top)
          return
        }
        view.x -= event.deltaX
        view.y -= event.deltaY
        applyView()
      }

      let nodeDrag = null
      const onNodesPointerDown = (event) => {
        if (event.target.closest('[data-act],[data-collapse]') !== null) return
        if (event.button !== 0) return
        const element = event.target.closest('.node')
        if (element === null) return
        if (element.classList.contains('is-disabled') || element.classList.contains('is-loading')) return
        const base = offsets.get(element.dataset.id) || { dx: 0, dy: 0 }
        nodeDrag = { id: element.dataset.id, sx: event.clientX, sy: event.clientY, base, moved: false }
        event.preventDefault()
      }
      const onWindowPointerMove = (event) => {
        if (nodeDrag === null) return
        if (event.buttons === 0) {
          nodeDrag = null
          return
        }
        const dx = (event.clientX - nodeDrag.sx) / view.k
        const dy = (event.clientY - nodeDrag.sy) / view.k
        if (!nodeDrag.moved && Math.abs(dx * view.k) + Math.abs(dy * view.k) <= 3) return
        nodeDrag.moved = true
        offsets.set(nodeDrag.id, { dx: nodeDrag.base.dx + dx, dy: nodeDrag.base.dy + dy })
        render()
      }
      const onWindowPointerUp = () => { nodeDrag = null }

      /**
       * 树内键盘（spec §11.17 / 计划 Task 7）：
       *   ArrowDown/Up 按可视树顺序移动（折叠子树跳过、首尾循环），Home/End 首/末；
       *   ArrowLeft 折叠容器（已折叠 → 去父节点），ArrowRight 展开容器（已展开 → 进首个子节点）；
       *   Enter/Space 选中节点（打开面板由选中驱动）。Tab 只进出整棵树（每节点内部控件
       *   tabindex=-1，靠方向键/鼠标操作）。
       */
      /**
       * 树内键盘（spec §11.17 / 计划 Task 7，含修复轮）：
       *   - 卡片本身：Enter/Space 选中；ArrowDown/Up/Home/End 按可视树移动；Left/Right 折叠/父·子；
       *     Shift+F10 / 菜单键 / M 打开卡片菜单（菜单↑↓移动、Enter 触发、Esc 关闭回卡片）；
       *   - 卡片内交互控件（动作按钮/折叠胶囊/输入框）：Enter/Space 等**交还原生**，不 preventDefault；
       *     只有 Esc/← 回卡片（`treeKeyIntent` 统一裁决，交互控件未被抢事件）。
       */
      const onNodesKeyDown = (event) => {
        if (event.isComposing === true) return
        const element = event.target.closest('.node')
        if (element === null) return
        const id = element.dataset.id
        const node = byId[id]
        if (node === undefined) return
        const origin = interactiveKeyOrigin(event)
        const intent = treeKeyIntent(event.key, origin !== null)
        if (intent.preventDefault) event.preventDefault()
        if (intent.stopPropagation) event.stopPropagation()
        if (intent.action === 'native') return
        if (intent.action === 'focus-card') {
          focusNodeById(id)
          return
        }
        if (intent.action === 'none') return
        if (intent.action === 'menu') {
          if (!isMenuShortcut(event)) return
          event.preventDefault()
          event.stopPropagation()
          openCardMenu(id)
          return
        }
        if (intent.action === 'select') {
          select(id)
          return
        }
        // navigate
        const container = isContainer(node)
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
          const next = nextFocusId(id, event.key, visibleOrder())
          if (next !== undefined) focusNodeById(next)
          return
        }
        if (event.key === 'ArrowLeft') {
          if (container && !collapsed.has(id)) {
            toggleCollapse(id)
          } else if (node.parent !== null && node.parent !== undefined) {
            focusNodeById(node.parent)
          }
          return
        }
        if (event.key === 'ArrowRight') {
          if (container && collapsed.has(id)) {
            toggleCollapse(id)
          } else if (container) {
            const child = childrenOf(id)[0]
            if (child !== undefined) focusNodeById(child.id)
          }
        }
      }
      const onNodesDblClick = (event) => {
        const element = event.target.closest('.node')
        if (element !== null) select(element.dataset.id, 'chat')
      }
      const onViewportContextMenu = (event) => {
        event.preventDefault()
        const target = event.target instanceof Element ? event.target : null
        const element = target === null ? null : target.closest('.node')
        if (element !== null) openMenu(event.clientX, event.clientY, nodeMenu(element.dataset.id))
        else openMenu(event.clientX, event.clientY, canvasMenu())
      }

      // ── 工具栏 / 搜索 / 筛选（原型同款，数据换成真实节点）──
      const onSearchInput = () => {
        query = (searchEl === null ? '' : searchEl.value).trim().toLowerCase()
        applyFilter()
      }
      const onSearchKeyDown = (event) => {
        if (event.key !== 'Enter') return
        const value = (event.target.value || '').trim().toLowerCase()
        if (value === '') return
        const hits = nodes.filter((node) => (node.title || '').toLowerCase().includes(value)
          || node.id.includes(value)
          || (node.intent || '').toLowerCase().includes(value))
        if (hits.length === 0) {
          showOverlayNotice(`没有匹配「${value}」的节点`)
          return
        }
        const current = hits.findIndex((node) => node.id === selected)
        const hit = hits[(current + 1) % hits.length]
        expandAncestors(hit.id)
        render()
        select(hit.id)
        focusSelected()
      }

      /**
       * 点击委托（原型关键：`render()` 会重建卡片，监听必须挂在 shadowRoot 上才能覆盖新增元素）：
       * 菜单项 → 节点动作 → data-action → id 控件 → 小地图 → 筛选 → 卡片。
       */
      const onRootClick = (event) => {
        const target = event.target instanceof Element ? event.target : null
        if (target === null) return
        // 右键菜单项（菜单 DOM 每次重建，回调按 key 从 menuItems 里查）
        const menuButton = target.closest('#ctxMenu button[data-key]')
        if (menuButton !== null) {
          const key = menuButton.dataset.key
          const item = menuItems.find((entry) => entry.key === key)
          hideMenu()
          if (item !== undefined && typeof item.run === 'function') item.run()
          return
        }
        if (ctxMenuEl !== null && ctxMenuEl.style.display !== 'none') hideMenu()
        // v0.5：待人工强提醒横幅 → 定位第一个待人工节点
        if (target.closest('#orchHumanBanner') !== null) {
          focusFirstWaiting()
          return
        }
        // 快捷键浮层：点「知道了」/点背景关闭，浮层内其它点击不穿透
        if (shortcutsEl !== null && shortcutsEl.classList.contains('show')) {
          if (target.closest('#scClose') !== null || target === shortcutsEl) {
            hideShortcuts()
            return
          }
          if (target.closest('#shortcuts') !== null) return
        }
        if (target.closest('#shortcutBtn') !== null) {
          showShortcuts()
          return
        }
        const collapse = target.closest('[data-collapse]')
        if (collapse !== null) {
          toggleCollapse(collapse.dataset.collapse)
          return
        }
        const act = target.closest('[data-act]')
        if (act !== null) {
          reportUiAction('canvas:node-action', { target: { kind: 'node', nodeId: act.dataset.id }, detail: { act: act.dataset.act } })
          select(act.dataset.id, act.dataset.act === 'chat' ? 'chat' : 'detail')
          return
        }
        const actionElement = target.closest('[data-action]')
        if (actionElement !== null) {
          const action = actionElement.dataset.action
          reportUiAction(`canvas:${action}`, null)
          if (action === 'close-overlay') {
            if (typeof opts.onCloseOverlay === 'function') opts.onCloseOverlay()
            return
          }
          if (action === 'pause' || action === 'stop' || action === 'start' || action === 'resume') {
            applyRunAction(action)
            return
          }
          if (action === 'fit') {
            fitAllWithNotice()
            return
          }
          if (action === 'tidy') {
            tidyLayout()
            return
          }
        }
        const button = target.closest('button')
        if (button !== null) {
          if (button.id !== undefined && button.id !== '') reportUiAction(`canvas:${button.id}`, null)
          switch (button.id) {
            case 'gridBtn': toggleGrid(); return
            case 'depBtn': toggleDeps(); return
            case 'collapseAllBtn': collapseAllNodes(); return
            case 'expandAllBtn': expandAllNodes(); return
            case 'themeBtn': toggleTheme(); return
            case 'refreshBtn': refreshAll(); return
            case 'zoomIn': zoomAt(1.15); return
            case 'zoomOut': zoomAt(1 / 1.15); return
            case 'focusBtn': focusSelectedWithNotice(); return
            case 'fitBtn':
            case 'fitBtn2': fitAllWithNotice(); return
            case 'tidyBtn': tidyLayout(); return
            case 'shortcutBtn': showShortcuts(); return
            case 'scClose': hideShortcuts(); return
            default: break
          }
        }
        const minimapHit = target.closest('#minimap [data-node-id]')
        if (minimapHit !== null) {
          reportUiAction('canvas:minimap-node', { target: { kind: 'node', nodeId: minimapHit.dataset.nodeId } })
          select(minimapHit.dataset.nodeId)
          return
        }
        const chip = target.closest('#filters [data-f]')
        if (chip !== null) {
          reportUiAction('canvas:filter', { detail: { filter: chip.dataset.f } })
          filterMode = chip.dataset.f
          for (const entry of filterEls) entry.classList.toggle('on', entry === chip)
          applyFilter()
          return
        }
        const element = target.closest('.node')
        if (element !== null) {
          reportUiAction('canvas:select-node', { target: { kind: 'node', nodeId: element.dataset.id } })
          select(element.dataset.id)
        }
      }

      // 小地图：pointerdown/拖动导航（点选节点在 onRootClick 委托里）。
      if (minimapEl !== null) {
        minimapEl.addEventListener('pointerdown', (event) => {
          jumpToMinimap(event)
          const move = (next) => jumpToMinimap(next)
          const up = () => {
            window.removeEventListener('pointermove', move)
            window.removeEventListener('pointerup', up)
          }
          window.addEventListener('pointermove', move)
          window.addEventListener('pointerup', up)
        })
      }

      // 键盘：只在焦点位于画布 shadow 内时生效，避免抢面板输入框 / React 的 O、Esc。
      // Esc 前两级（快捷键浮层、右键菜单）在画布内消费，其余级联交给 React（Task 5 行为）。
      const onRootKeyDown = (event) => {
        if (event.isComposing === true) return
        const path = typeof event.composedPath === 'function' ? event.composedPath() : []
        const origin = path[0] instanceof Element ? path[0] : event.target
        const typing = origin instanceof Element && (
          origin.tagName === 'INPUT' || origin.tagName === 'TEXTAREA'
          || origin.tagName === 'SELECT' || origin.isContentEditable === true)
        if (typing) return
        if (event.key === 'Escape') {
          if (hideTransient()) {
            event.preventDefault()
            event.stopPropagation()
          }
          return
        }
        if (event.key === '?') {
          event.preventDefault()
          event.stopPropagation()
          showShortcuts()
          return
        }
        if (event.key === '0') { fitAllWithNotice(); return }
        if (event.key === 'f' || event.key === 'F') { focusSelectedWithNotice(); return }
        if (event.key === '+' || event.key === '=') { zoomAt(1.15); return }
        if (event.key === '-') { zoomAt(1 / 1.15); return }
        if (event.key === '/') {
          event.preventDefault()
          if (searchEl !== null) searchEl.focus()
          showOverlayNotice('搜索：输入关键词后按 ⏎ 定位节点')
          return
        }
        if (event.key === 'e' || event.key === 'E') {
          if (selected === null || byId[selected] === undefined) {
            showOverlayNotice('先选中一个容器节点再折叠/展开')
            return
          }
          if (!isContainer(byId[selected])) {
            showOverlayNotice('选中节点没有子节点，无法折叠/展开')
            return
          }
          toggleCollapse(selected)
        }
      }

      // 事件挂载
      viewport.addEventListener('pointerdown', onViewportPointerDown)
      viewport.addEventListener('pointermove', onViewportPointerMove)
      viewport.addEventListener('pointerup', onViewportPointerUp)
      viewport.addEventListener('wheel', onViewportWheel, { passive: false })
      viewport.addEventListener('contextmenu', onViewportContextMenu)
      nodesEl.addEventListener('pointerdown', onNodesPointerDown)
      nodesEl.addEventListener('keydown', onNodesKeyDown)
      nodesEl.addEventListener('dblclick', onNodesDblClick)
      window.addEventListener('pointermove', onWindowPointerMove)
      window.addEventListener('pointerup', onWindowPointerUp)
      window.addEventListener('pointercancel', onWindowPointerUp)
      window.addEventListener('blur', onWindowPointerUp)
      root.addEventListener('click', onRootClick)
      root.addEventListener('keydown', onRootKeyDown)
      if (ctxMenuEl !== null) ctxMenuEl.addEventListener('keydown', onMenuKeyDown)
      if (searchEl !== null) {
        searchEl.addEventListener('input', onSearchInput)
        searchEl.addEventListener('keydown', onSearchKeyDown)
      }

      let resizeObserver = null
      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => {
          renderMinimapView()
          if (!hasFit) initialView()
        })
        resizeObserver.observe(viewport)
      } else {
        window.addEventListener('resize', renderMinimapView)
      }

      // ── 对外 API ──
      function setData(next) {
        if (next === lastData) return
        const perfStarted = canvasPerfNow()
        lastData = next
        const graph = next === null || typeof next !== 'object' ? {} : next
        project = graph.project === undefined ? null : graph.project
        nodes = Array.isArray(graph.nodes) ? graph.nodes : []
        byId = Object.create(null)
        for (const node of nodes) byId[node.id] = node
        roots = nodes.filter((node) => node.parent === null || node.parent === undefined)
        // 原型 mock 用 `collapsed: Set([...])` 表达初始折叠；host `node.collapsed` → 首次渲染播种。
        if (!collapsedSeeded) {
          collapsedSeeded = true
          for (const node of nodes) {
            if (node.collapsed === true) collapsed.add(node.id)
          }
        }
        if (selected !== null && byId[selected] === undefined) selected = null
        if (rovingId !== null && byId[rovingId] === undefined) rovingId = null
        renderStats()
        // modechip 的 tooltip 带「几个节点受阻」：数据变了即使运行态没变也要刷新。
        renderModeChip()
        render()
        if (!hasFit && !initialView() && frameId === null) {
          // 宿主还没布局出尺寸（隐藏/首帧）：下一帧或 ResizeObserver 再 initialView。
          frameId = requestAnimationFrame(() => {
            frameId = null
            if (!destroyed) initialView()
          })
        }
        reportCanvasPerf('set-data', perfStarted)
      }

      function setSelected(id) {
        const next = id === null || id === undefined || byId[id] === undefined ? null : id
        if (next === selected) return
        selected = next
        // roving tabindex 跟随外部选中（画布点击/面板/DX select）；不强行抢焦点，只改 tabindex。
        rovingId = next
        renderSelection()
      }

      function setPanelVisible(visible) {
        panelVisible = visible === true
      }

      /**
       * 卡片几何快照（`window.orchestratorUI.measure()` 用）：世界坐标 + 卡片宽高。
       * `x/y` 是 `#world` 内坐标（缩放前），`zoom` 是当前视图缩放；`bounds` 是整树包围盒。
       */
      function getCardGeometry() {
        const cards = []
        for (const element of nodesEl.children) {
          const id = element.dataset.id
          const point = pos.get(id)
          if (point === undefined) continue
          cards.push({
            id,
            x: point.x,
            y: point.y,
            w: NW,
            h: ownH.get(id) || element.offsetHeight || LEAF_H,
          })
        }
        let bounds = null
        if (cards.length > 0) {
          let minX = Infinity
          let minY = Infinity
          let maxX = -Infinity
          let maxY = -Infinity
          for (const card of cards) {
            minX = Math.min(minX, card.x)
            minY = Math.min(minY, card.y)
            maxX = Math.max(maxX, card.x + card.w)
            maxY = Math.max(maxY, card.y + card.h)
          }
          bounds = { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
        }
        return { counted: cards.length, zoom: view.k, cards, bounds }
      }

      /**
       * 树快照（DX `getNodes()`）：适配节点的稳定字段浅拷贝，不含会话 id。
       */
      function getNodesSnapshot() {
        return nodes.map(node => ({
          id: node.id,
          parent: node.parent,
          kind: node.kind,
          title: node.title,
          status: node.status,
          statusText: node.statusText,
          exec: node.exec,
          level: node.level,
          system: node.system === true,
          collapsed: collapsed.has(node.id) || node.collapsed === true,
          deps: Array.isArray(node.deps) ? [...node.deps] : [],
          badges: Array.isArray(node.badges) ? [...node.badges] : [],
        }))
      }

      /**
       * 单节点三轴快照（DX `getNodeState(id)`）：state/selected/rel 读当前 DOM（与视觉同源），
       * 再补层级/折叠/是否有子节点；未知 id → null。
       */
      function getNodeStateSnapshot(id) {
        if (typeof id !== 'string' || id === '') return null
        const node = byId[id]
        if (node === undefined) return null
        const element = nodeElement(id)
        return {
          id,
          state: element === null ? null : element.getAttribute('data-state'),
          selected: element !== null && element.getAttribute('data-selected') === 'true',
          rel: element === null ? null : element.getAttribute('data-rel'),
          level: Number.isFinite(node.level) ? node.level : null,
          collapsed: collapsed.has(id) || node.collapsed === true,
          hasChildren: isContainer(node),
        }
      }

      function getPerfSnapshot() {
        const cards = [...nodesEl.children].map((element) => {
          const attrs = {}
          for (const name of ['data-node-id', 'data-kind', 'data-status', 'data-state', 'data-selected', 'data-rel']) {
            attrs[name] = element.getAttribute(name)
          }
          const body = element.querySelector('.body')
          return {
            id: element.dataset.id,
            isContainer: element.querySelector('[data-act="collapse"]') !== null,
            height: element.offsetHeight,
            bodyScrollHeight: body === null ? 0 : Math.ceil(body.scrollHeight),
            styleHeight: element.style.height,
            attrs,
          }
        })
        return {
          cards,
          tier: 'normal',
          transform: world.style.transform,
          measuring: nodesEl.classList.contains('measuring'),
          measuredCards,
        }
      }

      function destroy() {
        destroyed = true
        if (locateTimer !== null) clearTimeout(locateTimer)
        locateTimer = null
        if (frameId !== null) cancelAnimationFrame(frameId)
        frameId = null
        if (resizeObserver !== null) resizeObserver.disconnect()
        resizeObserver = null
        viewport.removeEventListener('pointerdown', onViewportPointerDown)
        viewport.removeEventListener('pointermove', onViewportPointerMove)
        viewport.removeEventListener('pointerup', onViewportPointerUp)
        viewport.removeEventListener('wheel', onViewportWheel)
        viewport.removeEventListener('contextmenu', onViewportContextMenu)
        nodesEl.removeEventListener('pointerdown', onNodesPointerDown)
        nodesEl.removeEventListener('keydown', onNodesKeyDown)
        nodesEl.removeEventListener('dblclick', onNodesDblClick)
        window.removeEventListener('pointermove', onWindowPointerMove)
        window.removeEventListener('pointerup', onWindowPointerUp)
        window.removeEventListener('pointercancel', onWindowPointerUp)
        window.removeEventListener('blur', onWindowPointerUp)
        window.removeEventListener('resize', renderMinimapView)
        root.removeEventListener('click', onRootClick)
        root.removeEventListener('keydown', onRootKeyDown)
        if (ctxMenuEl !== null) ctxMenuEl.removeEventListener('keydown', onMenuKeyDown)
        if (noticeTimer !== null) clearTimeout(noticeTimer)
        noticeTimer = null
        if (searchEl !== null) {
          searchEl.removeEventListener('input', onSearchInput)
          searchEl.removeEventListener('keydown', onSearchKeyDown)
        }
        root.innerHTML = ''
      }

      // 先同步面板可见性，再 setData：首屏 initialView 要按「面板是否占用右侧」算居中区。
      if (opts.panelVisible !== undefined) setPanelVisible(opts.panelVisible)
      setData(opts.data)
      renderModeChip()
      if (opts.selected !== undefined) setSelected(opts.selected)

      return {
        setData,
        setSelected,
        setPanelVisible,
        select,
        clearSelection,
        toggleCollapse,
        fit: fitAll,
        focus: focusSelected,
        center: centerOn,
        initialView,
        zoomBy: (factor) => zoomAt(factor),
        getView: () => ({ ...view }),
        getSelected: () => selected,
        /** 运行态：live / idle / paused / stopped / done（引擎与项目终态真实写入）。 */
        getRunState: () => runState,
        /** 宿主快照 → modechip（引擎 start/pause/stop 后由 React 层调用）。 */
        setRunState,
        /** 宿主快照 → 启动/继续按钮（P3-14 补漏的引擎启动入口）。 */
        setEngineRunning,
        getEngineRunning: () => engineRunning,
        /** 最近一次 toast 文案（空字符串 = 还没有提示过）。 */
        getLastNotice: () => lastNotice,
        /** 当前 roving tabindex 焦点节点 id（AX 复测用）。 */
        getFocusId: () => rovingId,
        /** 卡片几何（`window.orchestratorUI.measure()` 的数据源）。 */
        getCardGeometry,
        /** 树快照（`window.orchestratorUI.getNodes()` 的数据源）。 */
        getNodes: getNodesSnapshot,
        /** 单节点三轴（`window.orchestratorUI.getNodeState(id)` 的数据源）。 */
        getNodeState: getNodeStateSnapshot,
        /**
         * locale 变化后重渲染：重写 shadow 内静态 AX 标签（tree/menu/dialog）并重建卡片
         * （节点 aria-label / 折叠按钮文案来自字典）。
         */
        refresh() {
          applyStaticAriaLabels()
          render()
        },
        /** 原型 `?` 快捷键浮层（light DOM 的 React 全局键盘也调这个）。 */
        showShortcuts,
        /** 原型 Esc 级联前两级（浮层/菜单）；React 的全局 Esc 先问画布是否消费。 */
        hideTransient,
        getPerfSnapshot,
        destroy,
      }
    }

    // ───────────────────────── 宿主主题（画布 `:host([data-theme])` 与原型「主题」按钮）─────────────────────────
    // DSH 的主题由 `theme` 服务持有（`active.colorScheme`），body 上带 `data-ds-dark-theme`；
    // 原型 `#themeBtn` 直接切 document 主题，这里改成走宿主的唯一写入口 `theme.setTheme()`。
    // 宿主主题服务还没就绪时退化成「只切画布」并由引擎给 overlay-notice 可见提示（不静默）。
    let themeService = null
    let canvasThemeOverride = null
    const themeListeners = new Set()

    /** 订阅「宿主主题变化」（`theme/change` + DOM 兜底观察都汇到这里）。 */
    function subscribeHostTheme(listener) {
      themeListeners.add(listener)
      return () => {
        themeListeners.delete(listener)
      }
    }

    function notifyHostTheme() {
      for (const listener of [...themeListeners]) {
        try {
          listener()
        } catch (error) {
          pushDiagError('theme-listener', error)
        }
      }
    }

    /**
     * 当前宿主主题名：`theme` 服务 → `data-ds-dark-theme` → `data-theme` / class → 系统偏好。
     * 画布 token 已由宿主 CSS 变量自动切换，这里只给 `:host([data-theme="dark"])` 兜底块用。
     *
     * @returns {'light'|'dark'}
     */
    function detectHostTheme() {
      if (canvasThemeOverride === 'dark' || canvasThemeOverride === 'light') return canvasThemeOverride
      try {
        const snapshot = themeService === null || typeof themeService.getTheme !== 'function' ? null : themeService.getTheme()
        const scheme = snapshot === null || snapshot === undefined || snapshot.active === undefined ? null : snapshot.active.colorScheme
        if (scheme === 'dark' || scheme === 'light') return scheme
      } catch {
        /* 服务异常时退回 DOM 探测 */
      }
      try {
        const element = document.documentElement
        const attribute = element.getAttribute('data-theme')
        if (attribute === 'dark' || attribute === 'light') return attribute
        if (element.classList.contains('dark')) return 'dark'
        const body = document.body
        if (body !== null) {
          // DSH 主题 presenter 用 body[data-ds-dark-theme]（见 dsh-client-ui-theme boot-theme）。
          if (body.hasAttribute('data-ds-dark-theme')) return 'dark'
          const bodyTheme = body.getAttribute('data-theme')
          if (bodyTheme === 'dark' || bodyTheme === 'light') return bodyTheme
          if (body.classList.contains('dark')) return 'dark'
        }
      } catch {
        /* 忽略 */
      }
      try {
        return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
      } catch {
        return 'light'
      }
    }

    /**
     * React hook：当前宿主主题（light/dark），画布的 `:host([data-theme])` 与 React toast 配色
     * 都靠它跟随宿主。订阅 `theme/change`（theme 服务）+ DOM 兜底（`data-ds-dark-theme` /
     * `data-theme` / class / 系统偏好），任一来源变化都会触发重渲染。
     *
     * @returns {'light'|'dark'}
     */
    function useHostTheme() {
      const [theme, setTheme] = React.useState(() => detectHostTheme())
      React.useEffect(() => {
        const apply = () => {
          const next = detectHostTheme()
          setTheme(previous => (previous === next ? previous : next))
        }
        apply()
        const unsubscribe = subscribeHostTheme(apply)
        let observer = null
        if (typeof MutationObserver === 'function') {
          observer = new MutationObserver(apply)
          observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'data-ds-theme-source'] })
          if (document.body !== null) {
            observer.observe(document.body, { attributes: true, attributeFilter: ['data-theme', 'class', 'data-ds-dark-theme'] })
          }
        }
        let media = null
        if (typeof matchMedia === 'function') {
          media = matchMedia('(prefers-color-scheme: dark)')
          if (typeof media.addEventListener === 'function') media.addEventListener('change', apply)
        }
        return () => {
          unsubscribe()
          if (observer !== null) observer.disconnect()
          if (media !== null && typeof media.removeEventListener === 'function') media.removeEventListener('change', apply)
        }
      }, [])
      return theme
    }

    /**
     * 原型 `#themeBtn`：切换浅/深色。优先写宿主 `theme` 服务（全局主题，符合原型语义）；
     * 服务不可用/写失败时只切画布并返回 `source:'canvas'`，由引擎弹 overlay-notice 提示。
     *
     * @returns {{ok: boolean, theme: 'light'|'dark', source: 'host'|'canvas'}}
     */
    function toggleHostTheme() {
      const next = detectHostTheme() === 'dark' ? 'light' : 'dark'
      if (themeService != null && typeof themeService.setTheme === 'function') {
        try {
          themeService.setTheme(next)
          canvasThemeOverride = null
          notifyHostTheme()
          return { ok: true, theme: next, source: 'host' }
        } catch {
          /* 服务写失败：退化成只切画布，不能静默 */
        }
      }
      canvasThemeOverride = next
      notifyHostTheme()
      return { ok: true, theme: next, source: 'canvas' }
    }

    /**
     * DX `theme(mode)`：`dark` / `light` / `auto`（auto = 宿主主题偏好 `system`，跟随系统）。
     *
     * 优先写宿主 `theme.setTheme`（全局主题）；服务不可用/写失败时退化成只切画布，并返回
     * `source:'canvas'`（DX 是显式动作，不弹 toast 打扰）。
     *
     * @param {'dark'|'light'|'auto'} mode
     * @returns {{ok: boolean, theme: 'light'|'dark', source: 'host'|'canvas'}}
     */
    function setHostThemeMode(mode) {
      const wanted = mode === 'dark' || mode === 'light' || mode === 'auto' ? mode : 'auto'
      if (themeService != null && typeof themeService.setTheme === 'function') {
        try {
          themeService.setTheme(wanted === 'auto' ? 'system' : wanted)
          canvasThemeOverride = null
          notifyHostTheme()
          return { ok: true, theme: detectHostTheme(), source: 'host' }
        } catch {
          /* 服务写失败：退化成只切画布 */
        }
      }
      canvasThemeOverride = wanted === 'auto' ? null : wanted
      notifyHostTheme()
      return { ok: true, theme: detectHostTheme(), source: 'canvas' }
    }

    /**
     * React 侧的画布宿主：只渲染一个 `<div>` 并挂 `createPrototypeCanvas`；
     * 画布 DOM 全在 shadow root 里，React 不参与画布节点的 reconciliation。
     */
    function PrototypeCanvasSurface(props) {
      const {
        data, selectedNodeId, panelVisible, apiRef,
        onSelect, onOpenChat, onOpenDetail, onDeselect, onCloseOverlay, onRefresh, onNotice, onEngineAction, onUiAction,
      } = props
      const hostRef = React.useRef(null)
      const engineRef = React.useRef(null)
      const callbacksRef = React.useRef({})
      callbacksRef.current = { onSelect, onOpenChat, onOpenDetail, onDeselect, onCloseOverlay, onRefresh, onNotice, onUiAction, onEngineAction }
      const hostTheme = useHostTheme()
      // Task 7 i18n：语言变化 → 引擎重写节点 aria-label / 折叠按钮文案 / 静态 AX 标签。
      const localeRevision = useLocaleRevision()
      const localeRevisionRef = React.useRef(null)

      React.useEffect(() => {
        const host = hostRef.current
        if (host === null) return undefined
        const engine = createPrototypeCanvas(host, {
          data,
          selected: selectedNodeId,
          panelVisible,
          onSelect: (id) => { const callback = callbacksRef.current.onSelect; if (typeof callback === 'function') callback(id) },
          onOpenChat: (id) => { const callback = callbacksRef.current.onOpenChat; if (typeof callback === 'function') callback(id) },
          onDetail: (id) => { const callback = callbacksRef.current.onOpenDetail; if (typeof callback === 'function') callback(id) },
          onDeselect: () => { const callback = callbacksRef.current.onDeselect; if (typeof callback === 'function') callback() },
          onCloseOverlay: () => { const callback = callbacksRef.current.onCloseOverlay; if (typeof callback === 'function') callback() },
          onRefresh: () => { const callback = callbacksRef.current.onRefresh; if (typeof callback === 'function') callback() },
          // 画布内一切动作的可见反馈 → 主面板 light DOM toast（不依赖 shadow 层叠，一定可见）。
          onNotice: (text) => { const callback = callbacksRef.current.onNotice; if (typeof callback === 'function') callback(text) },
          onUiAction: (action, detail) => { const callback = callbacksRef.current.onUiAction; if (typeof callback === 'function') callback(action, detail) },
          onEngineAction: (input) => {
            const callback = callbacksRef.current.onEngineAction
            return typeof callback === 'function' ? callback(input) : { ok: false, message: '执行引擎未装配' }
          },
          onDiag: (info) => { diag.canvas = info },
          // Task 7 i18n：引擎内的 AX aria-label / aria-live 播报文案走同一份字典。
          translate: (key, params) => t(key, params),
        })
        engineRef.current = engine
        canvasEngine = engine
        if (apiRef !== null && apiRef !== undefined) apiRef.current = engine
        host.setAttribute('data-theme', hostTheme)
        return () => {
          engineRef.current = null
          if (canvasEngine === engine) canvasEngine = null
          if (apiRef !== null && apiRef !== undefined) apiRef.current = null
          engine.destroy()
        }
        // 挂载一次；数据 / 选中 / 面板可见性走下面的独立 effect（避免重建 shadow 丢失视图）。
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])

      React.useEffect(() => {
        if (engineRef.current !== null) engineRef.current.setData(data)
        if (engineRef.current !== null && typeof engineRef.current.setEngineRunning === 'function') {
          const snapshot = data !== null && typeof data === 'object' && data.execution !== null && typeof data.execution === 'object'
            ? data.execution.engine
            : null
          engineRef.current.setEngineRunning(snapshot !== null && snapshot !== undefined && snapshot.running === true)
        }
        if (engineRef.current !== null && typeof engineRef.current.setRunState === 'function') {
          const project = data !== null && typeof data === 'object' ? data.project : null
          const engine = data !== null && typeof data === 'object' && data.execution !== null && typeof data.execution === 'object'
            ? data.execution.engine
            : null
          // 总览卡与画布共用同一套映射（shared）：项目 done 优先于引擎运行态，
          // 避免总览「已完成」、画布「待启动/运行中」自相矛盾；节点树一起传进去，
          // 才能把「引擎在跑但全部剩余节点受阻」显示成「受阻」而不是「运行中」。
          const nodes = data !== null && typeof data === 'object' && Array.isArray(data.nodes) ? data.nodes : []
          engineRef.current.setRunState(canvasRunStateOf(project, engine, nodes))
        }
      }, [data])

      React.useEffect(() => {
        if (engineRef.current !== null) engineRef.current.setSelected(selectedNodeId)
      }, [selectedNodeId])

      React.useEffect(() => {
        if (engineRef.current !== null) engineRef.current.setPanelVisible(panelVisible)
      }, [panelVisible])

      // 语言切换：引擎重渲染（节点/折叠/静态 AX 标签的文案来自字典）。首次挂载跳过——
      // 引擎创建时已用当前语言构建。
      React.useEffect(() => {
        if (localeRevisionRef.current === null) {
          localeRevisionRef.current = localeRevision
          return
        }
        localeRevisionRef.current = localeRevision
        if (engineRef.current !== null && typeof engineRef.current.refresh === 'function') {
          engineRef.current.refresh()
        }
      }, [localeRevision])

      // 主题跟随宿主：同步 `:host([data-theme])`，决定画布用原型浅色还是深色字面色板。
      React.useEffect(() => {
        const host = hostRef.current
        if (host !== null) host.setAttribute('data-theme', hostTheme)
      }, [hostTheme])

      return h('div', {
        ref: hostRef,
        className: 'orch-canvas-host',
        'data-orch-surface': 'canvas',
        'data-orch-stage': 'canvas',
      })
    }

    /**
     * 200 节点合成 fixture —— 只给显式调试开关（`localStorage['orch:debug']='1'`）下的
     * `window.orchestratorDebug.perf(count)` 验收用（不入库、不落盘）。
     */
    function buildPerfFixture(count) {
      const total = Math.max(16, Math.floor(count))
      const statuses = ['ready', 'running', 'done', 'blocked', 'stale', 'awaiting-human', 'failed', 'draft', 'cancelled']
      const kinds = ['api', 'page', 'component', 'test']
      const project = { id: 'perf-project', name: `性能基准 ${String(total)} 节点` }
      const nodes = [{
        id: 'perf-root', projectId: project.id, parentId: null, kind: 'project', name: '性能基准项目',
        status: 'running', intent: '合成数据：200 节点渲染/高度测量/关系重绘基准（不落库）',
        executor: 'orchestrator', acceptance: [], scope: [], system: true, collapsed: false, order: 0,
      }]
      const edges = []
      const phaseIds = []
      for (let index = 0; index < 3; index += 1) {
        const id = `perf-phase-${String(index)}`
        phaseIds.push(id)
        nodes.push({
          id, projectId: project.id, parentId: 'perf-root', kind: 'phase', name: `阶段 ${String(index + 1)}`,
          status: index === 0 ? 'running' : 'draft', intent: '合成阶段节点', executor: 'orchestrator',
          acceptance: [], scope: [], system: false, collapsed: false, order: index,
        })
      }
      const streamIds = []
      for (let index = 0; index < 12; index += 1) {
        const id = `perf-stream-${String(index)}`
        streamIds.push(id)
        nodes.push({
          id, projectId: project.id, parentId: phaseIds[index % phaseIds.length], kind: 'stream',
          name: `泳道 ${String(index + 1)}`, status: index % 3 === 0 ? 'running' : 'ready',
          intent: '合成泳道节点', executor: 'orchestrator', acceptance: [], scope: [],
          system: false, collapsed: false, order: index,
        })
      }
      let leafIndex = 0
      while (nodes.length < total) {
        const id = `perf-leaf-${String(leafIndex)}`
        const status = statuses[leafIndex % statuses.length]
        const parentId = streamIds[leafIndex % streamIds.length]
        nodes.push({
          id,
          projectId: project.id,
          parentId,
          kind: kinds[leafIndex % kinds.length],
          name: `任务 ${String(leafIndex + 1)} · ${['接口', '页面', '组件', '测试'][leafIndex % 4]}`,
          status,
          intent: '按契约实现并补单测；这是合成基准节点，用于测量卡片内容高度与动作行裁剪。',
          executor: leafIndex % 7 === 0 ? 'orchestrator' : 'worker',
          acceptance: ['契约字段一致', '错误码覆盖', '单测通过'].slice(0, 1 + (leafIndex % 3)),
          scope: ['src/server/member/profile.ts', 'test/member/profile.test.ts'].slice(0, 1 + (leafIndex % 2)),
          system: false,
          collapsed: false,
          order: leafIndex,
        })
        if (leafIndex > 0 && leafIndex % 5 === 0) {
          edges.push({ id: `perf-edge-${String(leafIndex)}`, from: `perf-leaf-${String(leafIndex - 5)}`, to: id, type: 'depends' })
        }
        leafIndex += 1
      }
      return { project, nodes, edges }
    }

    /** 编排台主面板 error boundary：面板自身渲染异常时给出可关闭的错误面板（不白屏）。 */
    class MainPanelBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error) {
        pushDiagError('panel-render', error)
      }

      render() {
        if (this.state.error === null) return this.props.children
        const message = this.state.error instanceof Error ? this.state.error.message : String(this.state.error)
        return h('div', {
          'data-surface': PANEL_SURFACE,
          'data-orch-surface': PANEL_SURFACE,
          style: {
            // Task 6g：主面板占中间列，错误面板填满它（不再 fixed 全屏 / 盖住侧栏）。
            position: 'relative', flex: '1 1 auto', minHeight: 0, width: '100%',
            display: 'flex', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24,
            textAlign: 'center', font: '13px/1.6 system-ui, sans-serif', overflowWrap: 'anywhere',
            color: 'var(--dsw-alias-state-error-primary, #c0392b)',
            background: 'var(--dsw-alias-bg-base, #ffffff)',
          },
        },
        h('strong', null, 'Lattice 主面板渲染出错'),
        h('div', null, message),
        h('button', {
          type: 'button',
          style: { padding: '6px 12px', borderRadius: 8, cursor: 'pointer' },
          onClick: () => { this.setState({ error: null }) },
        }, '重试渲染'),
        h('button', {
          type: 'button',
          style: { padding: '6px 12px', borderRadius: 8, cursor: 'pointer' },
          onClick: () => {
            exitToConversation()
            this.setState({ error: null })
          },
        }, '返回对话'))
      }
    }

    // ───────────────────────── P2.5：全局项目总览（不依赖 on-screen 会话）─────────────────────────
    // 编排台是公共功能：进入项目只依赖项目自己的 cwd，不要求先打开某个工作区会话。
    // 项目列表由 host 的 `/projects` 返回（跨工作区），新建项目显式选择工作区目录。

    const PROJECT_STATUS_META = Object.freeze({
      planning: { key: 'hub.status.planning', tone: 'slate' },
      'awaiting-approval': { key: 'hub.status.awaitingApproval', tone: 'amber' },
      'awaiting-final-review': { key: 'hub.status.awaitingFinalReview', tone: 'amber' },
      running: { key: 'hub.status.running', tone: 'green' },
      idle: { key: 'hub.status.idle', tone: 'amber' },
      paused: { key: 'hub.status.paused', tone: 'amber' },
      stopped: { key: 'hub.status.stopped', tone: 'red' },
      done: { key: 'hub.status.done', tone: 'accent' },
      // 引擎在跑，但已经派不出任何活（全部剩余节点受阻）：不能沿用绿色的「运行中」。
      blocked: { key: 'hub.status.blocked', tone: 'red' },
    })

    /**
     * P5-07：总览卡与画布共用运行态 —— 项目 running 但引擎没跑时显示「待启动」，
     * 避免同一个项目在总览「运行中」、在画布「待启动」。
     */
    function projectStatusMeta(status, runtime) {
      if (status === 'running' && (runtime === null || runtime === undefined || runtime.engineRunning !== true)) {
        return PROJECT_STATUS_META.idle
      }
      if (status === 'paused' && runtime !== null && runtime !== undefined && runtime.stopped === true) {
        return PROJECT_STATUS_META.stopped
      }
      // 总览与画布同口径（宿主侧用同一个 shared 判据算 runtime.stalled）：
      // 引擎在跑却已经派不出任何活、且有受阻节点 → 受阻，不能沿用绿色「运行中」。
      if (status === 'running' && runtime !== null && runtime !== undefined && runtime.stalled === true) {
        return PROJECT_STATUS_META.blocked
      }
      return PROJECT_STATUS_META[status] ?? { key: 'hub.status.planning', tone: 'slate' }
    }

    function formatProjectTime(timestamp) {
      if (!Number.isFinite(timestamp)) return ''
      try {
        return new Date(timestamp).toLocaleString(undefined, {
          month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
        })
      } catch {
        return ''
      }
    }

    function projectCounts(project) {
      const counts = project !== null && typeof project === 'object' && project.counts !== null && typeof project.counts === 'object'
        ? project.counts
        : {}
      const number = (value) => (Number.isFinite(value) ? value : 0)
      return {
        nodes: number(counts.nodes),
        done: number(counts.done),
        running: number(counts.running),
        ready: number(counts.ready),
        awaitingHuman: number(counts.awaitingHuman),
        blocked: number(counts.blocked),
      }
    }

    function countsOfNodes(nodes) {
      const counts = { nodes: 0, done: 0, running: 0, ready: 0, awaitingHuman: 0, blocked: 0 }
      for (const node of Array.isArray(nodes) ? nodes : []) {
        if (node === null || typeof node !== 'object') continue
        counts.nodes += 1
        if (node.status === 'done') counts.done += 1
        else if (node.status === 'running') counts.running += 1
        else if (node.status === 'ready') counts.ready += 1
        else if (node.status === 'awaiting-human') counts.awaitingHuman += 1
        else if (node.status === 'blocked' || node.status === 'failed' || node.status === 'stale') counts.blocked += 1
      }
      return counts
    }

    function groupProjects(projects, workspaces) {
      const groups = new Map()
      const order = []
      for (const workspace of workspaces) {
        if (workspace === null || typeof workspace !== 'object' || typeof workspace.path !== 'string') continue
        if (!groups.has(workspace.path)) {
          groups.set(workspace.path, { workspace, projects: [] })
          order.push(workspace.path)
        }
      }
      for (const project of projects) {
        if (project === null || typeof project !== 'object' || typeof project.cwd !== 'string') continue
        if (!groups.has(project.cwd)) {
          groups.set(project.cwd, { workspace: null, projects: [] })
          order.push(project.cwd)
        }
        groups.get(project.cwd).projects.push(project)
      }
      return order.map(path => groups.get(path)).filter(group => group.projects.length > 0)
    }

    // ── 执行配置（P7）：新建与编辑项目共用一套字段，避免只能走 agent 工具 ──
    // 默认推荐值：隔离工作区 + 合并队列 + 质量门禁；用户可在新建项目时直接改。
    const DEFAULT_EXECUTION_SETTINGS = Object.freeze({
      isolateWorktrees: true,
      mergeQueue: true,
      qualityGate: true,
      maxWorkers: 10,
      integrationChecks: [],
      qualityThresholds: {},
    })
    const THRESHOLD_FIELDS = Object.freeze([
      ['minEvidenceCoverage', 'hub.thresholdEvidence', '0.90'],
      ['maxStaleEvidenceRate', 'hub.thresholdStale', '0.20'],
      ['maxAuditRejectRate', 'hub.thresholdAudit', '0.10'],
      ['maxIntegrationFailureRate', 'hub.thresholdIntegration', '0.20'],
      ['minAutoAcceptanceConfidence', 'hub.thresholdConfidence', '0.90'],
    ])

    /** 把项目记录里的 settings 归一成表单状态（缺省值 = 关闭，避免篡改旧项目行为）。 */
    function settingsFromProject(project) {
      const stored = project !== null && typeof project === 'object'
        && project.settings !== null && typeof project.settings === 'object' && !Array.isArray(project.settings)
        ? project.settings
        : {}
      const thresholds = stored.qualityThresholds !== null && typeof stored.qualityThresholds === 'object'
        && !Array.isArray(stored.qualityThresholds) ? stored.qualityThresholds : {}
      return {
        isolateWorktrees: stored.isolateWorktrees === true,
        mergeQueue: stored.mergeQueue === true,
        qualityGate: stored.qualityGate === true,
        // 旧项目的 1–3 也按新最小值展示（保存时会被规范成 5–100）。
        maxWorkers: Number.isInteger(stored.maxWorkers)
          ? Math.min(100, Math.max(5, stored.maxWorkers)) : 10,
        integrationChecks: Array.isArray(stored.integrationChecks)
          ? stored.integrationChecks.filter((item) => typeof item === 'string' && item.trim() !== '')
          : [],
        qualityThresholds: { ...thresholds },
      }
    }

    /** 表单状态 → 提交给 host 的 settings（空值不提交，交给默认阈值）。 */
    function settingsPayload(settings) {
      const source = settings !== null && typeof settings === 'object' ? settings : DEFAULT_EXECUTION_SETTINGS
      const integrationChecks = (Array.isArray(source.integrationChecks) ? source.integrationChecks : [])
        .map((item) => String(item).trim()).filter((item) => item !== '')
      const qualityThresholds = {}
      for (const [key] of THRESHOLD_FIELDS) {
        const value = source.qualityThresholds === null || typeof source.qualityThresholds !== 'object'
          ? undefined : source.qualityThresholds[key]
        if (Number.isFinite(value)) qualityThresholds[key] = value
      }
      // 总是提交受管键（空数组/空对象也要提交）：编辑时用户清空集成检查或阈值，
      // patch 必须能覆盖旧值，而不是因为「没带这个键」被合并逻辑保留。
      return {
        isolateWorktrees: source.isolateWorktrees === true,
        mergeQueue: source.mergeQueue === true,
        qualityGate: source.qualityGate === true,
        maxWorkers: Number.isInteger(source.maxWorkers) ? Math.min(100, Math.max(5, source.maxWorkers)) : 10,
        integrationChecks,
        qualityThresholds,
      }
    }

    /** 联动：合并队列依赖隔离工作区；关隔离则关合并。 */
    function updateExecutionSetting(settings, patch) {
      const next = { ...settings, ...patch }
      if (next.mergeQueue === true && next.isolateWorktrees !== true) next.isolateWorktrees = true
      if (next.isolateWorktrees !== true) next.mergeQueue = false
      return next
    }

    /** 执行配置字段（新建/编辑共用）。 */
    function ExecutionSettingsFields({ settings, disabled, onChange }) {
      const set = (patch) => { onChange(updateExecutionSetting(settings, patch)) }
      const checksText = Array.isArray(settings.integrationChecks) ? settings.integrationChecks.join('\n') : ''
      const thresholds = settings.qualityThresholds !== null && typeof settings.qualityThresholds === 'object'
        ? settings.qualityThresholds : {}
      const checkbox = (key, labelKey, hintKey) => h('label', { className: 'orch-check' },
        h('input', {
          type: 'checkbox',
          checked: settings[key] === true,
          disabled,
          onChange: (event) => { set({ [key]: event.target.checked }) },
        }),
        h('span', null,
          h('strong', null, t(labelKey)),
          h('small', null, t(hintKey))))
      return h('div', { className: 'orch-settings', 'data-orch-settings': 'fields' },
        h('div', { className: 'orch-settings-title' }, t('hub.execSettings')),
        h('div', { className: 'orch-note' }, t('hub.execHint')),
        checkbox('isolateWorktrees', 'hub.isolate', 'hub.isolateHint'),
        checkbox('mergeQueue', 'hub.mergeQueue', 'hub.mergeQueueHint'),
        checkbox('qualityGate', 'hub.qualityGate', 'hub.qualityGateHint'),
        h('div', { className: 'orch-field' },
          h('label', null, t('hub.workers')),
          h('input', {
            type: 'number',
            min: 5,
            max: 100,
            step: 1,
            required: true,
            value: settings.maxWorkers === '' ? '' : String(settings.maxWorkers),
            disabled,
            onChange: (event) => {
              const raw = event.target.value
              if (raw === '') { set({ maxWorkers: '' }); return }
              const value = Number(raw)
              if (Number.isInteger(value)) set({ maxWorkers: value })
            },
          }),
          h('small', { className: 'orch-field-hint' }, t('hub.workersHint'))),
        h('details', { className: 'orch-advanced' },
          h('summary', null, t('hub.advanced')),
          h('div', { className: 'orch-field' },
            h('label', null, t('hub.integrationChecks')),
            h('textarea', {
              rows: 3,
              value: checksText,
              disabled,
              placeholder: 'node scripts/verify-project.mjs',
              onChange: (event) => { set({ integrationChecks: event.target.value.split('\n') }) },
            })),
          h('div', { className: 'orch-field' },
            h('label', null, t('hub.thresholds')),
            h('div', { className: 'orch-threshold-grid' }, THRESHOLD_FIELDS.map(([key, labelKey, placeholder]) => h('label', {
              key,
              className: 'orch-threshold',
            },
            h('span', null, t(labelKey)),
            h('input', {
              type: 'number',
              min: 0,
              max: 1,
              step: 0.05,
              value: Number.isFinite(thresholds[key]) ? String(thresholds[key]) : '',
              placeholder,
              disabled,
              onChange: (event) => {
                const raw = event.target.value
                const next = { ...thresholds }
                if (raw === '') delete next[key]
                else {
                  const value = Number(raw)
                  if (Number.isFinite(value)) next[key] = value
                }
                set({ qualityThresholds: next })
              },
            })))))))
    }

    /** 新建项目表单：项目属于某个已注册工作区；节点会话会在该目录执行。 */
    function NewProjectForm({ workspaces, busy, error, onSubmit, onCancel }) {
      const firstPath = workspaces.length > 0 ? workspaces[0].path : ''
      const [name, setName] = React.useState('')
      const [cwd, setCwd] = React.useState(firstPath)
      React.useEffect(() => {
        if (cwd === '' && firstPath !== '') setCwd(firstPath)
      }, [cwd, firstPath])
      const [exec, setExec] = React.useState(() => ({ ...DEFAULT_EXECUTION_SETTINGS }))
      const submit = (event) => {
        event.preventDefault()
        if (busy || cwd === '') return
        onSubmit({ name: name.trim() === '' ? t('hub.untitled') : name.trim(), cwd, settings: settingsPayload(exec) })
      }
      return h('form', {
        className: 'orch-create',
        'data-orch-create': 'form',
        onSubmit: submit,
      },
      h('div', { className: 'orch-create-title' }, t('hub.createTitle')),
      h('div', { className: 'orch-field' },
        h('label', null, t('hub.workspace')),
        h('select', {
          value: cwd,
          disabled: busy || workspaces.length === 0,
          onChange: (event) => { setCwd(event.target.value) },
        }, workspaces.length === 0
          ? h('option', { value: '' }, t('hub.noWorkspace'))
          : workspaces.map(workspace => h('option', { key: workspace.id ?? workspace.path, value: workspace.path },
            `${workspace.title === '' ? workspace.path : workspace.title} — ${workspace.path}`)))),
      h('div', { className: 'orch-field' },
        h('label', null, t('hub.name')),
        h('input', {
          type: 'text',
          value: name,
          placeholder: t('hub.namePlaceholder'),
          disabled: busy || workspaces.length === 0,
          onChange: (event) => { setName(event.target.value) },
          autoFocus: true,
        })),
      h(ExecutionSettingsFields, {
        settings: exec,
        disabled: busy || workspaces.length === 0,
        onChange: setExec,
      }),
      h('div', { className: 'orch-note' }, t('hub.createHint')),
      error === null || error === undefined
        ? null
        : h('div', { className: 'orch-form-error', role: 'alert' }, error),
      h('div', { className: 'orch-create-actions' },
        h('button', { type: 'submit', className: 'orch-btn orch-btn-primary', disabled: busy || cwd === '' },
          svgIcon('plus', 12), busy ? t('hub.creating') : t('hub.create')),
        h('button', { type: 'button', className: 'orch-btn', disabled: busy, onClick: onCancel }, t('hub.cancel'))))
    }

    /** 既有项目的执行配置弹窗（从画布顶栏打开；不经过 agent）。 */
    function ProjectSettingsForm({ project, busy, error, onSubmit, onCancel }) {
      const [exec, setExec] = React.useState(() => settingsFromProject(project))
      const submit = (event) => {
        event.preventDefault()
        if (busy) return
        onSubmit(settingsPayload(exec))
      }
      return h('form', {
        className: 'orch-create',
        'data-orch-settings': 'project',
        onSubmit: submit,
      },
      h('div', { className: 'orch-create-title' }, t('hub.settingsTitle')),
      h('div', { className: 'orch-note' }, `${project?.name ?? ''} — ${project?.cwd ?? ''}`),
      h('div', { className: 'orch-note' }, t('hub.settingsHint')),
      h(ExecutionSettingsFields, { settings: exec, disabled: busy, onChange: setExec }),
      error === null || error === undefined
        ? null
        : h('div', { className: 'orch-form-error', role: 'alert' }, error),
      h('div', { className: 'orch-create-actions' },
        h('button', { type: 'submit', className: 'orch-btn orch-btn-primary', disabled: busy },
          busy ? t('hub.saving') : t('hub.save')),
        h('button', { type: 'button', className: 'orch-btn', disabled: busy, onClick: onCancel }, t('hub.cancel'))))
    }

    /** 项目总览：按工作区分组；卡片显示节点/完成/待人工统计与更新时间。 */
    function ProjectHub({ data, creating, createBusy, createError, onStartCreate, onCancelCreate, onCreate, onOpenProject, onDeleteProject, onRefresh }) {
      const groups = groupProjects(data.projects, data.workspaces)
      // 注册表暂时为空时，至少用已有项目 cwd 作为可选工作区，避免表单直接不可用。
      const workspaceOptions = React.useMemo(() => {
        if (Array.isArray(data.workspaces) && data.workspaces.length > 0) return data.workspaces
        const seen = new Set()
        const options = []
        for (const project of Array.isArray(data.projects) ? data.projects : []) {
          if (project === null || typeof project !== 'object' || typeof project.cwd !== 'string' || project.cwd === '') continue
          if (seen.has(project.cwd)) continue
          seen.add(project.cwd)
          options.push({ id: project.cwd, path: project.cwd, title: project.cwd.split('/').filter(Boolean).pop() ?? project.cwd })
        }
        return options
      }, [data.projects, data.workspaces])
      const loading = data.phase === 'loading'
      const error = data.phase === 'error' ? data.error : null
      return h('div', { className: 'orch-hub', 'data-orch-surface': 'hub' },
        creating
          ? h('div', {
            className: 'orch-modal-backdrop',
            'data-orch-modal': 'create-project',
            // 点遮罩空白处关闭（点表单内部不关闭）；Esc 由面板级快捷键处理。
            onClick: (event) => { if (event.target === event.currentTarget) onCancelCreate() },
          },
          h('div', {
            className: 'orch-modal',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('hub.createTitle'),
          }, h(NewProjectForm, {
            workspaces: workspaceOptions,
            busy: createBusy,
            error: createError,
            onSubmit: onCreate,
            onCancel: onCancelCreate,
          })))
          : null,
        data.summary !== null && data.summary !== undefined && data.phase !== 'loading' && data.phase !== 'error'
          ? h('div', { className: 'orch-hub-summary', 'data-orch-hub-summary': '1' },
            h('span', null, `${String(data.summary.total ?? 0)} 项目`),
            h('span', null, `${t('hub.summary.running')} ${String(data.summary.running ?? 0)}`),
            h('span', null, `${t('hub.summary.done')} ${String(data.summary.done ?? 0)}`),
            h('span', null, `${t('hub.summary.paused')} ${String(data.summary.paused ?? 0)}`),
            data.summary.qualityFailed > 0
              ? h('span', { className: 'is-alert' }, `${t('hub.summary.qualityFailed')} ${String(data.summary.qualityFailed)}`)
              : null,
            data.summary.awaitingHuman > 0
              ? h('span', { className: 'is-alert' }, `${t('hub.summary.awaitingHuman')} ${String(data.summary.awaitingHuman)}`)
              : null)
          : null,
        loading
          ? h('div', { className: 'orch-hub-state', 'data-orch-hub-state': 'loading' },
            h('strong', null, t('hub.loading')),
            h('span', null, t('hub.loadingHint')))
          : error !== null
            ? h('div', { className: 'orch-hub-state', 'data-orch-hub-state': 'error' },
              h('strong', null, t('hub.errorTitle')),
              h('span', null, error))
            : groups.length === 0
              ? h('div', { className: 'orch-hub-state', 'data-orch-hub-state': 'empty' },
                h('strong', null, t('hub.emptyTitle')),
                h('span', null, t('hub.emptyText')),
                h('button', { type: 'button', className: 'orch-btn', onClick: onStartCreate }, svgIcon('plus', 12), t('hub.newProject')))
              : groups.map(group => h('section', {
                key: group.workspace === null ? group.projects[0].cwd : group.workspace.path,
                className: 'orch-workspace-group',
                'data-orch-workspace': group.workspace === null ? group.projects[0].cwd : group.workspace.id,
              },
              h('div', { className: 'orch-workspace-head' },
                h('strong', null, group.workspace === null ? t('hub.otherDirectory') : group.workspace.title),
                h('code', null, group.workspace === null ? group.projects[0].cwd : group.workspace.path)),
              h('div', { className: 'orch-project-grid' }, group.projects.map(project => {
                const counts = projectCounts(project)
                const status = projectStatusMeta(project.status, project.runtime)
                return h('div', {
                  key: project.id,
                  className: 'orch-project-card',
                  'data-orch-project': project.id,
                },
                // 整卡可点：透明按钮铺满卡片；内容层 pointer-events:none 让点击穿到按钮，
                // 删除按钮单独恢复 pointer-events。这样「名称/状态/删除」可以在同一行里
                // 用 flex 真正垂直居中，又不会形成按钮嵌套。
                h('button', {
                  type: 'button',
                  className: 'orch-project-open',
                  'aria-label': `打开项目 ${project.name}`,
                  onClick: () => { onOpenProject(project.id, project.status) },
                }),
                h('div', { className: 'orch-project-content' },
                  h('div', { className: 'orch-project-top' },
                    h('strong', null, project.name),
                    h('span', { className: `orch-chip orch-chip-${status.tone}` }, t(status.key)),
                    typeof onDeleteProject === 'function'
                      ? h('button', {
                        type: 'button',
                        className: 'orch-btn orch-btn-danger orch-project-delete',
                        'data-orch-act': 'delete-project-card',
                        'data-orch-delete-project': project.id,
                        title: `删除项目「${project.name}」`,
                        'aria-label': `删除项目 ${project.name}`,
                        onClick: (event) => {
                          event.stopPropagation()
                          onDeleteProject(project)
                        },
                      }, svgIcon('trash', 12))
                      : null),
                  project.status === 'paused' && project.statusReason?.code === 'quality-gate-failed'
                    ? h('div', { className: 'orch-note', 'data-orch-quality': 'failed', style: { color: 'var(--orch-red, #c0392b)' } }, '质量门禁未通过')
                    : project.status === 'done' && project.statusReason?.code === 'quality-gate-passed'
                      ? h('div', { className: 'orch-note', 'data-orch-quality': 'passed' }, '质量门禁通过')
                      : null,
                  h('div', { className: 'orch-project-stats' },
                    h('span', null, h('b', null, String(counts.nodes)), t('hub.nodes')),
                    h('span', null, h('b', null, String(counts.done)), t('hub.done')),
                    counts.awaitingHuman > 0
                      ? h('span', { className: 'is-alert' }, h('b', null, String(counts.awaitingHuman)), t('hub.awaiting'))
                      : h('span', null, h('b', null, '0'), t('hub.awaiting'))),
                  project.progress !== null && project.progress !== undefined && Number.isFinite(project.progress.ratio)
                    ? h('div', {
                      className: 'orch-project-progress',
                      'data-orch-progress': String(Math.round(project.progress.ratio * 100)),
                      'data-orch-progress-legacy': project.progress.legacy === true ? '1' : '0',
                    },
                    h('div', { className: 'bar' }, h('i', { style: { width: `${Math.round(project.progress.ratio * 100)}%` } })),
                    h('span', { className: 'pct' }, t('hub.progress', { pct: String(Math.round(project.progress.ratio * 100)) })),
                    project.progress.legacy === true
                      ? h('span', { className: 'hint' }, '按状态')
                      : (project.progress.statusFallback > 0 ? h('span', { className: 'hint' }, `按状态 ${String(project.progress.statusFallback)}`) : null),
                    counts.blocked > 0 ? h('span', { className: 'is-alert' }, `${t('hub.stale')} ${String(counts.blocked)}`) : null)
                    : null,
                  h('div', { className: 'orch-project-foot' },
                    h('span', null, project.planVersion > 0
                      ? t('hub.planVersion', { version: project.planVersion })
                      : t('hub.noPlan')),
                    h('span', null, formatProjectTime(project.updatedAt)))
                ))
              }))))
      )
    }

    /** 插件图标（`icon.svg` 内联）：新项目落地页的品牌标记。 */
    function LatticeMark({ size }) {
      const dimension = Number.isFinite(size) ? size : 46
      return h('svg', {
        className: 'orch-brand-mark',
        viewBox: '0 0 24 24',
        width: dimension,
        height: dimension,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('circle', { cx: 12, cy: 12, r: 8.5, strokeOpacity: 0.8 }),
      h('rect', { x: 9.5, y: 9.5, width: 5, height: 5, rx: 1.5, fill: 'currentColor', stroke: 'none' }),
      h('circle', { cx: 6, cy: 6, r: 1.75, fill: 'currentColor', stroke: 'none' }),
      h('circle', { cx: 18, cy: 18, r: 1.75, fill: 'currentColor', stroke: 'none' }))
    }

    /** 发送箭头（DSH 新会话 composer 同款，16×16 基准）。 */
    function SendArrow({ size }) {
      const dimension = Number.isFinite(size) ? size : 16
      return h('svg', {
        viewBox: '0 0 16 16',
        width: dimension,
        height: dimension,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('path', { d: 'M8 13V3.4' }),
      h('path', { d: 'M3.7 7.6 8 3.3l4.3 4.3' }))
    }

    // ── 新项目 composer 的附件（粘贴 / 选择 / 拖入）────────────────────────────
    // 数量/大小与 src/host/routes.js 的 MAX_PLAN_ATTACHMENTS / ... 保持一致。
    const LANDING_MAX_ATTACHMENTS = 8
    const LANDING_MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024
    const LANDING_MAX_ATTACHMENT_TOTAL_BYTES = 12 * 1024 * 1024
    const LANDING_IMAGE_EXTENSIONS = Object.freeze({
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/webp': 'webp',
      'image/gif': 'gif',
    })

    /** 受支持的四类图片走原生 ImageBlock；其余文件走只读 FileBlock（附件服务只认这四种图片）。 */
    function landingAttachmentKindOf(file) {
      const type = file !== null && file !== undefined && typeof file.type === 'string' ? file.type.toLowerCase() : ''
      const extension = LANDING_IMAGE_EXTENSIONS[type]
      if (extension !== undefined) return { kind: 'image', mediaType: type, extension }
      return { kind: 'file', mediaType: type === '' ? 'application/octet-stream' : type, extension: '' }
    }

    function newAttachmentId() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
      } catch {
        /* fall through */
      }
      return `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    }

    function formatAttachmentBytes(bytes) {
      const value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0
      if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`
      if (value >= 1024) return `${Math.max(1, Math.round(value / 1024))} KB`
      return `${value} B`
    }

    function readAttachmentAsDataUrl(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(new Error('read-failed'))
        reader.onload = () => { resolve(typeof reader.result === 'string' ? reader.result : '') }
        reader.readAsDataURL(file)
      })
    }

    /**
     * 新项目落地页（用户 2026-12-06）：沿用 DSH 新会话页的构图——品牌图标 + 标题 + 版本徽标 +
     * 一句话 composer。按需求去掉了 workspace/preset 选择、工作树、权限与模型选择；
     * 输入框内容就是规划会话的 requirement，回车 / 发送 = 原来的「生成计划」。
     */
    function ProjectLanding({ phase, project, busy, attachmentsSupported, error, onSubmit, onRefresh }) {
      const [requirement, setRequirement] = React.useState('')
      const [attachments, setAttachments] = React.useState([])
      const [readingAttachments, setReadingAttachments] = React.useState(false)
      const [attachmentError, setAttachmentError] = React.useState(null)
      const [dragActive, setDragActive] = React.useState(false)
      const fileInputRef = React.useRef(null)
      const attachmentsRef = React.useRef(attachments)
      const readingRef = React.useRef(false)
      React.useEffect(() => { attachmentsRef.current = attachments }, [attachments])
      const ready = phase === 'no-nodes' || phase === 'ready'
      const failed = phase === 'error' || phase === 'project-error'
      const canSubmit = ready && !busy && !readingAttachments && (requirement.trim() !== '' || attachments.length > 0)

      const removeAttachment = (id) => {
        setAttachments(previous => previous.filter(item => item.id !== id))
        setAttachmentError(null)
      }

      /** 校验数量/大小后读入 base64；图片同时保留 data URL 供缩略图。 */
      const addFiles = async (fileList) => {
        if (!ready || readingRef.current || busy) return
        if (attachmentsSupported !== true) {
          setAttachmentError(t('landing.attachHostStale'))
          return
        }
        const files = []
        for (const file of Array.from(fileList ?? [])) {
          if (file === null || typeof file !== 'object') continue
          if (typeof file.size !== 'number' || typeof file.type !== 'string') continue
          files.push(file)
        }
        if (files.length === 0) return
        const current = attachmentsRef.current
        let count = current.length
        let total = current.reduce((sum, item) => sum + (Number.isFinite(item.size) ? item.size : 0), 0)
        let nextError = null
        const accepted = []
        for (const file of files) {
          if (count >= LANDING_MAX_ATTACHMENTS) {
            nextError = t('landing.attachTooMany', { max: String(LANDING_MAX_ATTACHMENTS) })
            break
          }
          if (file.size > LANDING_MAX_ATTACHMENT_BYTES) {
            nextError = t('landing.attachTooLarge', { name: file.name || t('landing.attachFallbackName'), max: '8' })
            continue
          }
          if (total + file.size > LANDING_MAX_ATTACHMENT_TOTAL_BYTES) {
            nextError = t('landing.attachTotalTooLarge', { max: '12' })
            break
          }
          accepted.push(file)
          count += 1
          total += file.size
        }
        if (accepted.length === 0) {
          setAttachmentError(nextError)
          return
        }
        readingRef.current = true
        setReadingAttachments(true)
        setAttachmentError(null)
        try {
          const loaded = []
          for (let index = 0; index < accepted.length; index += 1) {
            const file = accepted[index]
            const dataUrl = await readAttachmentAsDataUrl(file)
            const comma = dataUrl.indexOf(',')
            const data = comma >= 0 ? dataUrl.slice(comma + 1) : ''
            if (data === '') continue
            const kind = landingAttachmentKindOf(file)
            const fallbackName = kind.kind === 'image'
              ? `pasted-image-${Date.now().toString(36)}-${String(index + 1)}.${kind.extension}`
              : `attachment-${Date.now().toString(36)}-${String(index + 1)}`
            const rawName = typeof file.name === 'string' && file.name.trim() !== '' ? file.name.trim() : fallbackName
            loaded.push({
              id: newAttachmentId(),
              kind: kind.kind,
              mediaType: kind.mediaType,
              name: rawName.slice(0, 255),
              size: file.size,
              data,
              previewUrl: kind.kind === 'image' ? dataUrl : null,
            })
          }
          if (loaded.length > 0) setAttachments(previous => [...previous, ...loaded])
          if (nextError !== null) setAttachmentError(nextError)
        } catch {
          setAttachmentError(t('landing.attachReadFailed'))
        } finally {
          readingRef.current = false
          setReadingAttachments(false)
        }
      }

      /** 粘贴：只接管文件/图片，纯文本粘贴保持浏览器默认行为。 */
      const onPaste = (event) => {
        const clipboard = event.clipboardData
        if (clipboard === null || clipboard === undefined) return
        let files = []
        try { files = Array.from(clipboard.files ?? []) } catch { files = [] }
        if (files.length === 0) {
          try {
            for (const item of Array.from(clipboard.items ?? [])) {
              if (item?.kind !== 'file' || typeof item.getAsFile !== 'function') continue
              const file = item.getAsFile()
              if (file !== null && file !== undefined) files.push(file)
            }
          } catch {
            /* ignore unusual clipboard shapes */
          }
        }
        if (files.length === 0) return
        event.preventDefault()
        void addFiles(files)
      }

      const onDrop = (event) => {
        event.preventDefault()
        setDragActive(false)
        let files = []
        try { files = Array.from(event.dataTransfer?.files ?? []) } catch { files = [] }
        if (files.length > 0) void addFiles(files)
      }

      const submitDraft = () => {
        if (!canSubmit) return
        setAttachmentError(null)
        onSubmit({
          requirement: requirement.trim(),
          attachments: attachments.map(item => ({
            kind: item.kind,
            ...(item.kind === 'image' ? { mediaType: item.mediaType } : {}),
            name: item.name,
            data: item.data,
          })),
        })
      }
      const submit = (event) => {
        event.preventDefault()
        submitDraft()
      }
      // Enter 发送、Shift+Enter 换行（中文输入法组词中不抢 Enter）。
      const onKeyDown = (event) => {
        if (event.key !== 'Enter' || event.shiftKey) return
        const native = event.nativeEvent
        if (native !== null && native !== undefined && (native.isComposing === true || native.keyCode === 229)) return
        event.preventDefault()
        submitDraft()
      }
      if (!ready) {
        return h('div', {
          className: 'orch-canvas-empty',
          'data-orch-surface': 'canvas',
          'data-orch-stage': 'canvas',
          'data-orch-state': phase,
        },
        h('div', { className: 'orch-landing' },
          h('div', { className: 'orch-landing-state' },
            failed
              ? h('strong', null, t('landing.error'))
              : h('span', { className: 'orch-spinner', 'aria-hidden': 'true' }),
            failed
              ? h('span', null, error ?? '未知错误')
              : h('span', null, phase === 'idle' ? t('landing.preparing') : t('landing.loading')),
            failed
              ? h('div', { className: 'orch-empty-actions' },
                h('button', {
                  type: 'button',
                  className: 'orch-btn',
                  'data-orch-act': 'refresh',
                  onClick: onRefresh,
                }, svgIcon('refresh', 12), t('landing.retry')))
              : null)))
      }
      const attachmentRail = attachments.length > 0 || readingAttachments
      return h('div', {
        className: 'orch-canvas-empty',
        'data-orch-surface': 'canvas',
        'data-orch-stage': 'canvas',
        'data-orch-state': 'no-nodes',
      },
      h('div', { className: 'orch-landing' },
        h('div', { className: 'orch-landing-inner' },
          h('div', { className: 'orch-brand' },
            h(LatticeMark, { size: 34 }),
            h('div', { className: 'orch-brand-title-group' },
              h('h1', { className: 'orch-brand-name' }, 'Lattice'),
              h('span', { className: 'orch-brand-version' }, `v${ORCHESTRATOR_VERSION}`))),
          h('form', {
            className: `orch-composer${dragActive ? ' is-dropping' : ''}`,
            'data-orch-landing': 'composer',
            'aria-label': t('plan.title'),
            onSubmit: submit,
            onPaste,
            onDragOver: (event) => {
              event.preventDefault()
              if (!dragActive) setDragActive(true)
            },
            onDragLeave: (event) => {
              if (event.currentTarget.contains(event.relatedTarget)) return
              setDragActive(false)
            },
            onDrop,
          },
          attachmentRail
            ? h('div', { className: 'orch-attachments', 'data-orch-attachments': String(attachments.length) },
              attachments.map(item => h('div', {
                key: item.id,
                className: `orch-attachment orch-attachment-${item.kind}`,
                'data-orch-attachment': item.kind,
              },
              item.kind === 'image'
                ? h('img', { className: 'orch-attachment-thumb', src: item.previewUrl, alt: item.name })
                : h('span', { className: 'orch-attachment-fileicon', 'aria-hidden': 'true' }, svgIcon('file', 18)),
              item.kind === 'image'
                ? null
                : h('span', { className: 'orch-attachment-meta' },
                  h('span', { className: 'orch-attachment-name', title: item.name }, item.name),
                  h('span', { className: 'orch-attachment-size' }, formatAttachmentBytes(item.size))),
              h('button', {
                type: 'button',
                className: 'orch-attachment-remove',
                'data-orch-act': 'remove-attachment',
                'aria-label': t('landing.attachRemove', { name: item.name }),
                title: t('landing.attachRemove', { name: item.name }),
                disabled: busy || readingAttachments,
                onClick: () => { removeAttachment(item.id) },
              }, svgIcon('close', 12)))),
              readingAttachments
                ? h('span', { className: 'orch-attachment-reading' },
                  h('span', { className: 'orch-spinner orch-spinner-sm', 'aria-hidden': 'true' }),
                  t('landing.attachReading'))
                : null)
            : null,
          h('textarea', {
            value: requirement,
            placeholder: t('landing.placeholder'),
            'aria-label': t('landing.placeholder'),
            rows: 3,
            autoFocus: true,
            disabled: busy,
            onChange: (event) => { setRequirement(event.target.value) },
            onKeyDown,
          }),
          h('div', { className: 'orch-composer-foot' },
            h('div', { className: 'orch-composer-tools' },
              h('button', {
                type: 'button',
                className: 'orch-attach',
                'data-orch-act': 'attach',
                'aria-label': attachmentsSupported === true ? t('landing.attach') : t('landing.attachHostStale'),
                title: attachmentsSupported === true ? t('landing.attach') : t('landing.attachHostStale'),
                disabled: busy || readingAttachments || attachments.length >= LANDING_MAX_ATTACHMENTS,
                onClick: () => {
                  if (attachmentsSupported !== true) {
                    setAttachmentError(t('landing.attachHostStale'))
                    return
                  }
                  fileInputRef.current?.click?.()
                },
              }, svgIcon('plus', 16)),
              h('span', { className: 'orch-composer-hint' },
                t('landing.hint', { project: project === null || project === undefined ? '' : project.name }))),
            h('button', {
              type: 'submit',
              className: 'orch-send',
              'data-orch-act': 'start-plan',
              disabled: !canSubmit,
              'aria-label': busy ? t('plan.starting') : t('landing.send'),
              title: busy ? t('plan.starting') : t('landing.send'),
            }, busy
              ? h('span', { className: 'orch-send-spin', 'aria-hidden': 'true' })
              : h(SendArrow, { size: 16 }))),
          h('input', {
            ref: fileInputRef,
            className: 'orch-file-input',
            type: 'file',
            multiple: true,
            tabIndex: -1,
            'aria-hidden': 'true',
            onChange: (event) => {
              // FileList 是 input 的 live 视图：先把 File 拷成静态数组，再清空 input，
              // 否则 value='' 会让 picked 立刻变空，用户通过 + 选的文件就“消失”了。
              const picked = event.currentTarget.files
              const files = picked === null || picked === undefined ? [] : Array.from(picked)
              event.currentTarget.value = ''
              if (files.length > 0) void addFiles(files)
            },
          }),
          attachmentError !== null
            ? h('div', { className: 'orch-form-error', role: 'alert' }, attachmentError)
            : null,
          error === null || error === undefined
            ? null
            : h('div', { className: 'orch-form-error', role: 'alert' }, error)))))
    }

    /**
     * 顶栏「子智能体」运行监控（用户 2026-12-03）：
     *
     * - 一个节点会话 = 一个子智能体；chip 显示总数，运行中时圆点脉冲；
     * - hover 打开列表（运行中 + 历史）；点 chip 钉住，点外部 / Esc 关闭；
     * - 点任意一行 = 画布居中 + 选中节点 + 打开对话（由父层 `onOpen` 处理）。
     *
     * 纯展示组件：数据由 `buildSubagentMonitor` 派生，不在组件里维护第二份明细。
     */
    function SubagentMonitor({ model, onOpen }) {
      const [open, setOpen] = React.useState(false)
      const [pinned, setPinned] = React.useState(false)
      const [now, setNow] = React.useState(() => Date.now())
      const wrapRef = React.useRef(null)
      const chipRef = React.useRef(null)
      const closeTimer = React.useRef(null)
      const openRef = React.useRef(false)
      const runningRows = model === null || model === undefined || !Array.isArray(model.running) ? [] : model.running
      const historyRows = model === null || model === undefined || !Array.isArray(model.history) ? [] : model.history
      const total = model === null || model === undefined || !Number.isFinite(model.total)
        ? runningRows.length + historyRows.length
        : model.total
      const runningCount = runningRows.length
      const historyCount = historyRows.length
      const liveCount = runningRows.filter(row => row.live === true).length
      const applyOpen = (value) => {
        openRef.current = value
        setOpen(value)
      }
      const clearCloseTimer = () => {
        if (closeTimer.current !== null) {
          clearTimeout(closeTimer.current)
          closeTimer.current = null
        }
      }
      const show = () => {
        clearCloseTimer()
        applyOpen(true)
      }
      const hide = () => {
        clearCloseTimer()
        setPinned(false)
        applyOpen(false)
      }
      const scheduleHide = () => {
        if (pinned) return
        clearCloseTimer()
        closeTimer.current = setTimeout(() => {
          closeTimer.current = null
          if (!openRef.current) return
          if (pinned) return
          applyOpen(false)
        }, 220)
      }
      // 运行中的行每秒走表；历史行用 build 时的固定时长。
      React.useEffect(() => {
        if (!open || liveCount === 0) return undefined
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [open, liveCount])
      // 钉住时点外部关闭（hover 打开不需要 document 监听）。
      React.useEffect(() => {
        if (!open || !pinned) return undefined
        const onPointerDown = (event) => {
          const wrap = wrapRef.current
          if (wrap !== null && event.target instanceof Node && wrap.contains(event.target)) return
          hide()
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        return () => document.removeEventListener('pointerdown', onPointerDown, true)
      }, [open, pinned])
      React.useEffect(() => () => clearCloseTimer(), [])
      if (total === 0) return null

      const durationOf = (row) => {
        const liveMs = row.live === true && row.startedAt !== null
          ? Math.max(0, now - row.startedAt)
          : row.durationMs
        const text = formatSubagentDuration(liveMs)
        return text === '' ? '—' : text
      }
      const rowView = (row) => {
        const meta = kindMeta(row.kind)
        const state = statusMeta(row.status)
        const stateKey = row.running ? 'running' : row.status
        const durationText = durationOf(row)
        const statusText = state.label
        const attemptText = row.attempts > 1 ? ` · 第 ${String(row.attempts)} 次` : ''
        return h('button', {
          key: row.id,
          type: 'button',
          className: 'orch-sub-row',
          'data-orch-act': 'open-subagent',
          'data-orch-node': row.id,
          'data-state': stateKey,
          'aria-label': `${row.name}，${meta.label}，${statusText}，${durationText}${attemptText}`,
          title: `${row.id}${row.sessionId === null ? '' : ` · ${row.sessionId}`}${attemptText}`,
          onClick: () => {
            hide()
            onOpen(row.id)
          },
        },
        h('span', { className: 'orch-sub-state', 'aria-hidden': 'true' }),
        h('span', { className: 'orch-sub-main' },
          h('span', { className: 'orch-sub-name' }, row.name),
          h('span', { className: 'orch-sub-meta' },
            h('span', { className: 'orch-sub-kind' }, meta.label),
            h('code', { className: 'orch-sub-id' }, row.id))),
        h('span', { className: 'orch-sub-side' },
          h('span', { className: 'orch-sub-time' }, durationText),
          h('span', { className: 'orch-sub-status' }, statusText)),
        h('span', { className: 'orch-sub-go', 'aria-hidden': 'true' }, '›'))
      }
      const section = (label, count, rows, emptyText) => h('div', { className: 'orch-sub-section' },
        h('div', { className: 'orch-sub-section-h' },
          h('span', null, label),
          h('span', { className: 'orch-sub-count' }, String(count))),
        rows.length > 0
          ? h('div', { className: 'orch-sub-rows' }, rows.map(rowView))
          : h('div', { className: 'orch-sub-none' }, emptyText))

      return h('div', {
        className: 'orch-sub-wrap',
        ref: wrapRef,
        onMouseEnter: show,
        onMouseLeave: scheduleHide,
        onBlur: (event) => {
          if (event.currentTarget.contains(event.relatedTarget)) return
          hide()
        },
        onKeyDown: (event) => {
          if (event.key !== 'Escape' || !openRef.current) return
          event.stopPropagation()
          hide()
          if (chipRef.current !== null) chipRef.current.focus()
        },
      },
      h('button', {
        type: 'button',
        ref: chipRef,
        className: `orch-sub-chip${runningCount > 0 ? ' is-live' : ''}${open ? ' is-open' : ''}`,
        'data-orch-act': 'subagents',
        'aria-haspopup': 'true',
        'aria-expanded': open ? 'true' : 'false',
        'aria-controls': 'orch-subagents-popover',
        'aria-label': `子智能体运行监控：${String(runningCount)} 个运行中，${String(historyCount)} 个历史`,
        title: `子智能体运行监控（${String(runningCount)} 个运行中）`,
        onClick: () => {
          if (openRef.current && pinned) {
            hide()
            return
          }
          clearCloseTimer()
          setPinned(true)
          applyOpen(true)
        },
      },
      h('span', { className: 'orch-sub-dot', 'aria-hidden': 'true' }),
      h('span', { className: 'orch-sub-label' }, `${String(total)} 个子智能体`)),
      open
        ? h('div', {
          id: 'orch-subagents-popover',
          className: 'orch-sub-pop',
          role: 'group',
          'aria-label': '子智能体运行监控',
        },
        h('div', { className: 'orch-sub-pinned' },
          section('运行中', runningCount, runningRows, '暂无运行中的子智能体')),
        historyCount > 0
          ? h('div', { className: 'orch-sub-body' },
            section('历史', historyCount, historyRows, ''))
          : null,
        h('div', { className: 'orch-sub-foot' }, '点击子智能体：选中节点并打开对话'))
        : null)
    }

    /** 主面板顶栏：总览 ↔ 项目；项目视图提供「全部项目」返回。 */
    function OrchestratorBar({ view, project, counts, subagents, onOpenSubagent, onBack, onRefresh, onNewProject, onOpenSettings, onDeleteProject, creating }) {
      const inProject = view === 'project' && project !== null && project !== undefined
      const nodeCounts = counts ?? { nodes: 0, done: 0, awaitingHuman: 0 }
      return h('header', { className: 'orch-head', 'data-orch-head': view },
        inProject
          ? h('button', {
            type: 'button',
            className: 'orch-head-back',
            'data-orch-act': 'back-to-projects',
            onClick: onBack,
          }, svgIcon('back', 13), t('hub.back'))
          : null,
        h('div', { className: 'orch-head-title' },
          h('strong', null, inProject ? project.name : t('hub.title')),
          h('span', null, inProject ? project.cwd : t('hub.subtitle'))),
        h('div', { className: 'orch-head-actions' },
          inProject
            ? h(SubagentMonitor, { model: subagents, onOpen: onOpenSubagent })
            : null,
          inProject
            ? h('span', { className: 'orch-head-counts' },
              `${nodeCounts.nodes} ${t('hub.nodes')} · ${nodeCounts.done} ${t('hub.done')}${nodeCounts.mergeQueue > 0 ? ` · ${t('detail.mergeQueue')} ${String(nodeCounts.mergeQueue)}` : ''}`)
            : h('button', {
              type: 'button',
              className: 'orch-btn orch-btn-primary',
              'data-orch-act': 'new-project',
              disabled: creating === true,
              onClick: onNewProject,
            }, svgIcon('plus', 12), t('hub.newProject')),
          inProject
            ? h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'project-settings',
              title: '执行配置：隔离工作区 / 合并队列 / 质量门禁 / 并发数',
              onClick: onOpenSettings,
            }, t('hub.settingsAct'))
            : null,
          inProject
            ? h('button', {
              type: 'button',
              className: 'orch-btn orch-btn-danger',
              'data-orch-act': 'delete-project',
              title: '删除项目（含节点与执行记录，不可恢复）',
              onClick: onDeleteProject,
            }, '删除')
            : null,
          h('button', {
            type: 'button',
            className: 'orch-btn',
            'data-orch-act': 'refresh-view',
            onClick: onRefresh,
          }, svgIcon('refresh', 12), t('hub.refresh'))))
    }

    /**
     * 编排台主面板（`main` keyed，key = `orchestrator`）：数据层（project list / state）+
     * 顶栏 + 舞台 + 悬浮面板 + FAB + 快捷键。
     *
     * 挂载 = 侧栏行选中了编排台（shell 把 main 槽切到本 key）；卸载 = 切回 conversation /
     * 其它面板。`return null` 的 gate 仍保留给「状态机认为 surface 已关」的一帧（退出动画前
     * 的同步收尾）：整棵树 unmount → 对话体 cleanup release 会话，选中与面板状态在模块级
     * store / 本组件 state 里保留，重进主面板恢复。
     */
    function MainPanelRoot(props) {
      const slotProps = props === null || typeof props !== 'object' ? {} : props
      const renderFactorySlot = slotProps.renderFactorySlot
      const SessionProvider = slotProps.SessionProvider
      const panel = usePanelState()
      // Task 7 i18n：语言切换时重渲染面板/详情（t() 在渲染期读当前语言；值不直接使用）。
      useLocaleRevision()

      // Task 6g：main 面板挂载/卸载 = 编排台打开/关闭。挂载同步打开状态机（保留上次选中，
      // 重进恢复面板）；卸载同步关闭（下一帧会 unmount 整棵树 → PanelChatBody cleanup release）。
      // 用 layout effect：首帧 `overlayOpen` 还是 false（gate 返回 null），这里派发后在同一帧
      // 重渲染，用户看不到空帧。
      React.useLayoutEffect(() => {
        dispatchPanel({ type: 'open-overlay' })
        return () => { dispatchPanel({ type: 'close-overlay' }) }
      }, [])
      // Task 6e：面板隐藏 / 可见 / FAB 可见统一由 `derivePanelVisibility` 派生——
      // 无选中看空态 `emptyHidden`（空态 × 关闭），有选中看 open/collapsed；
      // FAB 只在「有选中 + 面板隐藏」出现（空态关闭不出现，没有可重开的会话）。
      const derived = derivePanelVisibility(panel)
      const noSelection = derived.noSelection
      const panelHidden = derived.panelHidden
      const panelVisible = derived.panelVisible

      const [data, setData] = React.useState({
        phase: 'loading',
        /** 'overview' = 全局项目总览；'project' = 单个项目的画布。 */
        view: 'overview',
        driverId: null,
        project: null,
        projects: [],
        workspaces: [],
        summary: null,
        nodes: [],
        edges: [],
        plan: null,
        /** host 依据 on-screen 会话算出的嵌入资格；全局模式下 inlineChat=false。 */
        context: { driverSessionId: null, driverCwd: null, inlineChat: false },
        /** P3-14 执行面：engine 运行态 + attempt 摘要 + 预算（state 路由的 execution）。 */
        execution: null,
        /** P4-05：待确认提议（state 路由的 proposals）。 */
        proposals: null,
        /** v2/S1：版本/变更集/决策/需求（state 路由的 versions）。 */
        versions: null,
        /** 宿主能力（新 host 返回 `{attachments:boolean}`；旧 host 为 null → 附件入口禁用）。 */
        capabilities: null,
        error: null,
      })
      /** 当前打开的项目 id；null = 项目总览。 */
      const [selectedProjectId, setSelectedProjectId] = React.useState(null)
      const selectedProjectRef = React.useRef(null)
      /** 新建项目表单状态。 */
      const [creatingProject, setCreatingProject] = React.useState(false)
      const [createBusy, setCreateBusy] = React.useState(false)
      const [createError, setCreateError] = React.useState(null)
      /** 新项目落地页 composer 的提交状态与错误（发起到项目规划会话）。 */
      const [planDraftBusy, setPlanDraftBusy] = React.useState(false)
      const [planDraftError, setPlanDraftError] = React.useState(null)
      /** 删除项目确认弹窗：{ id, name, running }（总览卡片与项目顶栏共用）。 */
      const [deleteTarget, setDeleteTarget] = React.useState(null)
      const [deleteBusy, setDeleteBusy] = React.useState(false)
      /** 执行配置弹窗（隔离/合并/质量门禁/并发/集成检查/阈值）。 */
      const [settingsOpen, setSettingsOpen] = React.useState(false)
      const [settingsBusy, setSettingsBusy] = React.useState(false)
      const [settingsError, setSettingsError] = React.useState(null)
      /** 空项目是否在画布上合成/选中项目节点（生成计划后为 true；已有 plan 的项目也会在 planner 存在时显示）。 */
      const [showProjectNode, setShowProjectNode] = React.useState(false)
      /** nodeId → { parentSessionId, childSessionId }（本页打开过的节点会话绑定）。 */
      const [targets, setTargets] = React.useState({})
      /** 正在等 session/open 的节点 id（同时只允许一个）。 */
      const [openingNodeId, setOpeningNodeId] = React.useState(null)
      /** nodeId → 打开会话的静态错误文本。 */
      const [chatErrors, setChatErrors] = React.useState({})
      const [reloadToken, setReloadToken] = React.useState(0)
      /** 计划审批请求进行中（禁用重复点击；成功后 refresh 重读 state）。 */
      const [approvalBusy, setApprovalBusy] = React.useState(false)
      /** light DOM toast（`data-orch-toast`）：画布 `onNotice` 推来的可见反馈，2.6s 自动消失。 */
      const [toast, setToast] = React.useState(null)
      const toastNonceRef = React.useRef(0)
      /**
       * 面板内文件预览请求（`{ path, line, sessionId, cwd }`）：聊天里点文件链接时由
       * `installFilePreviewBridge`（100-panel.js）接住宿主抛的「没有在屏会话」错误后填进来；
       * null = 没有打开的预览。
       */
      const [filePreview, setFilePreview] = React.useState(null)
      // 宿主右侧栏在面板模式下没有「在屏会话」，聊天里的文件链接改由面板内预览（见
      // 100-panel.js 的 installFilePreviewBridge）。只在主面板挂载期间接管，卸载即撤；
      // 相对路径的根用当前项目工作区（节点会话都跑在项目工作区/它的隔离副本里）。
      const previewCwd = data.project !== null && data.project !== undefined && typeof data.project.cwd === 'string'
        ? data.project.cwd
        : (data.context !== null && data.context !== undefined && typeof data.context.driverCwd === 'string' ? data.context.driverCwd : null)
      const previewCwdRef = React.useRef(previewCwd)
      React.useEffect(() => { previewCwdRef.current = previewCwd }, [previewCwd])
      React.useLayoutEffect(() => filePreviewBridge.arm((request) => {
        setFilePreview({ ...request, cwd: previewCwdRef.current })
      }), [])
      /**
       * 画布可见反馈入口（Task 6d）：主面板 light DOM toast。重复文案用 nonce 重置计时，
       * 保证连点同一个按钮也每次都能看到提示。
       */
      const showToast = React.useCallback((text) => {
        const message = text === null || text === undefined ? '' : String(text).trim()
        if (message === '') return
        toastNonceRef.current += 1
        diag.lastNotice = message
        setToast({ text: message, nonce: toastNonceRef.current })
      }, [])
      /** 宿主题（toast 用原型色板的浅/深两套，和画布一致）。 */
      const hostTheme = useHostTheme()
      /** 画布调试 fixture（`window.orchestratorDebug.perf(count)`；null = 真实数据）。 */
      const [fixture, setFixture] = React.useState(null)
      /** 画布引擎（shadow root 内）暴露的 API：perf 采样 / 调试读快照用。 */
      const canvasApiRef = React.useRef(null)
      const loadedDriverRef = React.useRef(null)
      const openingRef = React.useRef(null)
      /** 面板 section 与 FAB 的 DOM ref（inert/focus 迁移用）。 */
      const panelRef = React.useRef(null)
      const fabRef = React.useRef(null)
      /** 上一次「面板可见」快照：null = 尚未观察过（首次挂载不抢焦点）。 */
      const wasPanelVisibleRef = React.useRef(null)

      // 收起/关闭时把焦点交给 FAB；展开时把焦点放回面板容器（tabIndex=-1），
      // 避免 Tab 顺序停在 opacity:0 / inert 的隐藏面板里。
      React.useEffect(() => {
        const previous = wasPanelVisibleRef.current
        wasPanelVisibleRef.current = panelVisible
        if (previous === null) return
        if (panelVisible && previous === false) {
          panelRef.current?.focus?.()
        } else if (!panelVisible && previous === true) {
          fabRef.current?.focus?.()
        }
      }, [panelVisible])

      // P6-04：画布按钮日志带上当前项目 id。
      React.useEffect(() => { setAuditProjectId(selectedProjectId) }, [selectedProjectId])

      // 数据层（P6-01）：读写全部走订阅发布。
      //
      // - 读：一条 SSE 连接（EventSource）；连接即收到 `projects`（总览）与（选中项目时）
      //   `state`（画布快照），之后宿主写操作触发的事件由服务端合并重建后推送。
      // - 写：`postJson` 拦截 POST 路由 → 命令通道，结果经同一连接回传（见 psSendCommand）。
      // - 降级：订阅 3s 未就绪（如宿主通道不可用）时用一次 GET 拉快照，且仅在断线时兜底。
      React.useEffect(() => {
        if (!panel.overlayOpen) {
          psClose()
          return undefined
        }
        let cancelled = false
        const projectId = selectedProjectId
        const applyProjects = (projects, workspaces, summary) => {
          if (cancelled || !Array.isArray(projects) || !Array.isArray(workspaces)) return
          const current = selectedProjectRef.current
          let next = current !== null && projects.some(project => project.id === current) ? current : null
          if (next === null && resumeProjectId !== null && projects.some(project => project.id === resumeProjectId)) {
            next = resumeProjectId
          }
          diag.dataPhase = next === null ? 'overview' : 'project'
          setData(previous => ({
            ...previous,
            projects,
            workspaces,
            summary: summary !== null && summary !== undefined ? summary : (previous.summary ?? null),
            phase: next === null ? 'overview' : (previous.view === 'overview' ? 'project-loading' : previous.phase),
            view: next === null ? 'overview' : 'project',
            error: next === null ? null : previous.error,
          }))
          if (next === null) resumeProjectId = null
          if (next !== current) {
            selectedProjectRef.current = next
            setSelectedProjectId(next)
          }
        }
        const applyState = (event) => {
          if (cancelled || event?.project?.id === undefined || event.project.id !== projectId) return
          const context = event.context !== null && typeof event.context === 'object'
            ? event.context
            : { driverSessionId: null, driverCwd: null, inlineChat: false }
          const nextDriver = typeof context.driverSessionId === 'string' ? context.driverSessionId : null
          // driver 变了（用户在原生会话间切换后再进主面板）：清掉上一 driver 的节点会话绑定。
          if (loadedDriverRef.current !== nextDriver) {
            setTargets({})
            setChatErrors({})
            setOpeningNodeId(null)
            openingRef.current = null
            // driver 变了：清选中但保留空态面板（不是用户点空白，别把面板收掉）。
            // 用户 2026-12-06：进入非规划项目时面板已主动收起（无选中 + emptyHidden），
            // 这里不能再 clear-selection 把它重新展开。
            const panelSnapshot = getPanelSnapshot()
            if (panelSnapshot.selectedNodeId !== null || panelSnapshot.emptyHidden !== true) {
              dispatchPanel({ type: 'clear-selection' })
            }
          }
          loadedDriverRef.current = nextDriver
          diag.dataPhase = 'ready'
          setData(previous => ({
            ...previous,
            phase: 'ready',
            view: 'project',
            driverId: nextDriver,
            project: event.project ?? previous.project,
            nodes: Array.isArray(event.nodes) ? event.nodes : [],
            edges: Array.isArray(event.edges) ? event.edges : [],
            plan: event.plan ?? null,
            context,
            execution: event.execution ?? null,
            proposals: event.proposals ?? null,
            versions: event.versions ?? previous.versions ?? null,
            capabilities: event.capabilities ?? previous.capabilities ?? null,
            error: null,
          }))
        }
        diag.dataPhase = 'loading'
        setData(previous => ({
          ...previous,
          phase: projectId === null ? 'loading' : 'project-loading',
          view: projectId === null ? 'overview' : 'project',
          error: null,
        }))
        const source = psConnect({
          projectId,
          sessionId: currentDriverSessionId(),
          onEvent: (event) => {
            if (event.type === 'projects') applyProjects(event.projects, event.workspaces, event.summary)
            else if (event.type === 'state') applyState(event)
          },
          onStatus: (status) => { diag.pubsub = status },
        })
        // 仅订阅不可用（无 EventSource / 3s 未 hello）时降级读一次；正常路径不轮询。
        const fallback = setTimeout(async () => {
          if (cancelled || pubsubClient.connected || source === null) return
          const body = projectId === null
            ? await requestJson(API.projects, { method: 'GET', headers: { accept: 'application/json' } })
            : await requestJson(`${API.state}?projectId=${encodeURIComponent(projectId)}${currentDriverSessionId() === null ? '' : `&sessionId=${encodeURIComponent(currentDriverSessionId())}`}`, { method: 'GET', headers: { accept: 'application/json' } })
          if (cancelled || pubsubClient.connected) return
          if (body.ok !== true) {
            diag.dataPhase = 'error'
            setData(previous => ({ ...previous, phase: projectId === null ? 'error' : 'project-error', view: projectId === null ? 'overview' : 'project', error: errorText(body) }))
            return
          }
          if (projectId === null) applyProjects(body.data?.projects, body.data?.workspaces, body.data?.summary)
          else applyState({ type: 'state', projectId, ...body.data })
        }, 3000)
        return () => {
          cancelled = true
          clearTimeout(fallback)
          psClose()
        }
      }, [panel.overlayOpen, selectedProjectId, reloadToken])

      /** 打开一个项目（总览卡片点击 / 新建成功）。 */
      const openProject = React.useCallback((projectId, projectStatus) => {
        if (typeof projectId !== 'string' || projectId === '') return
        selectedProjectRef.current = projectId
        resumeProjectId = projectId
        setSelectedProjectId(projectId)
        setCreatingProject(false)
        setCreateError(null)
        setPlanDraftError(null)
        // 换项目时重置「合成项目节点」显式开关（已有 planner 的项目会自动重新显示）。
        setShowProjectNode(false)
        dispatchPanel({ type: 'clear-selection' })
        // 用户 2026-12-06：进入项目默认收起右侧悬浮栏（只留右下角 FAB，点卡片再展开）；
        // 项目规划阶段（status=planning）例外，保留空态面板/规划入口。
        if (projectStatus !== 'planning') dispatchPanel({ type: 'collapse' })
        setData(previous => ({ ...previous, view: 'project', phase: 'project-loading', error: null }))
      }, [])

      /** 回到全局项目总览。 */
      const backToProjects = React.useCallback(() => {
        selectedProjectRef.current = null
        resumeProjectId = null
        setSelectedProjectId(null)
        setCreatingProject(false)
        setCreateError(null)
        setPlanDraftError(null)
        setDeleteTarget(null)
        setShowProjectNode(false)
        dispatchPanel({ type: 'clear-selection' })
        setData(previous => ({
          ...previous,
          view: 'overview',
          phase: 'overview',
          project: null,
          nodes: [],
          edges: [],
          plan: null,
          execution: null,
          proposals: null,
          versions: null,
          error: null,
        }))
      }, [])

      /** 删除项目（总览卡片或项目顶栏）：二次确认 → 先停引擎再删存储行。 */
      const runDeleteProject = React.useCallback(async () => {
        const target = deleteTarget
        if (target === null || deleteBusy) return
        setDeleteBusy(true)
        try {
          const body = await postJson(API.project, { action: 'delete', projectId: target.id })
          if (body.ok !== true) {
            showToast(errorText(body))
            return
          }
          setDeleteTarget(null)
          // 删的是当前打开的项目 → 回总览；总览里删卡片 → 留在总览刷新列表。
          if (data.project !== null && data.project.id === target.id) backToProjects()
          else setReloadToken(value => value + 1)
          showToast('项目已删除')
        } finally {
          setDeleteBusy(false)
        }
      }, [deleteTarget, deleteBusy, data.project, backToProjects, showToast])

      const openProjectSettings = React.useCallback(() => {
        setSettingsError(null)
        setSettingsOpen(true)
      }, [])

      /** 保存既有项目的执行配置（host 走 project action=update-settings）。 */
      const runSaveProjectSettings = React.useCallback(async (settings) => {
        if (data.project === null || settingsBusy) return
        setSettingsBusy(true)
        setSettingsError(null)
        try {
          const body = await postJson(API.project, {
            action: 'update-settings',
            projectId: data.project.id,
            settings,
          })
          if (body.ok !== true) {
            // 老宿主没有 update-settings 路由：明确提示需要重启，而不是只报「未知 action」。
            setSettingsError(body.code === 'invalid-action'
              ? '当前 DSH 宿主还没加载执行配置路由，请重启 DSH 后再保存。'
              : errorText(body))
            return
          }
          setSettingsOpen(false)
          setReloadToken(value => value + 1)
          showToast('执行配置已保存')
        } finally {
          setSettingsBusy(false)
        }
      }, [data.project, settingsBusy, showToast])

      /** 新建项目：显式选择工作区目录，创建成功后直接进入项目。 */
      const createProject = React.useCallback(async (input) => {
        if (createBusy) return
        setCreateBusy(true)
        setCreateError(null)
        try {
          const body = await postJson(API.project, {
            action: 'create',
            name: input?.name,
            cwd: input?.cwd,
            ...(input?.settings !== null && typeof input?.settings === 'object' ? { settings: input.settings } : {}),
          })
          if (body.ok !== true) {
            setCreateError(errorText(body))
            return
          }
          const created = body.data?.project
          if (created === null || created === undefined || typeof created.id !== 'string') {
            setCreateError('创建失败：响应缺少项目 id')
            return
          }
          // 老宿主会忽略 create 的 settings：创建成功但配置没落库时给出明确提示。
          const requested = input?.settings
          if (requested !== null && typeof requested === 'object') {
            const stored = created.settings !== null && typeof created.settings === 'object' ? created.settings : {}
            const notApplied = ['isolateWorktrees', 'mergeQueue', 'qualityGate', 'maxWorkers'].some(
              (key) => requested[key] !== undefined && stored[key] !== requested[key],
            )
            if (notApplied) showToast('项目已创建，但执行配置未写入：请重启 DSH 后重试')
          }
          setCreatingProject(false)
          // 新项目处于规划阶段：按 planning 处理，保留右侧面板（规划入口）。
          openProject(created.id, created.status ?? 'planning')
          setReloadToken(value => value + 1)
        } finally {
          setCreateBusy(false)
        }
      }, [createBusy, openProject, showToast])

      const startCreateProject = React.useCallback(() => {
        setCreatingProject(true)
        setCreateError(null)
        // 工作区注册表可能晚到/暂时为空，打开表单时重读一次。
        setReloadToken(value => value + 1)
      }, [])

      const cancelCreateProject = React.useCallback(() => {
        if (createBusy) return
        setCreatingProject(false)
        setCreateError(null)
      }, [createBusy])

      /** 空项目 → 打开「生成计划」表单。 */
      /** 打开项目主控会话（cwd-only，可能不在 workspace 会话列表里）。 */
      const openPlannerSession = React.useCallback(() => {
        const project = data.project
        if (project === null || typeof project.plannerSessionId !== 'string' || project.plannerSessionId === '') {
          showToast(t('hub.plannerUnavailable'))
          return
        }
        const workspace = uiWorkspaceService
        if (workspace === null || workspace === undefined || typeof workspace.openSession !== 'function') {
          showToast(t('hub.plannerUnavailable'))
          return
        }
        try {
          workspace.openSession(project.plannerSessionId)
          showToast(t('hub.plannerOpened'))
        } catch {
          showToast(t('hub.plannerUnavailable'))
        }
      }, [data.project, showToast])

      /** 在项目 workspace 发起规划会话；agent 只拆计划，审批仍回编排台。 */
      const createPlanDraft = React.useCallback(async (input) => {
        const project = data.project
        if (project === null || planDraftBusy) return
        const requirement = typeof input === 'string'
          ? input
          : (input !== null && typeof input === 'object' && typeof input.requirement === 'string' ? input.requirement : '')
        const attachments = input !== null && typeof input === 'object' && Array.isArray(input.attachments)
          ? input.attachments
          : []
        const text = requirement.trim()
        if (text === '' && attachments.length === 0) return
        setPlanDraftBusy(true)
        setPlanDraftError(null)
        try {
          const payload = {
            projectId: project.id,
            requirement: text,
            ...(attachments.length === 0 ? {} : { attachments }),
          }
          // 带附件要绕过命令通道：它的 JSON body 上限是 64 KiB；plan/draft 路由单独放宽。
          const body = attachments.length === 0
            ? await postJson(API.planDraft, payload)
            : await postJsonDirect(API.planDraft, payload)
          if (body.ok !== true) {
            setPlanDraftError(errorText(body))
            return
          }
          const driverSessionId = typeof body.data?.driverSessionId === 'string' ? body.data.driverSessionId : ''
          if (driverSessionId === '') {
            setPlanDraftError('规划已发起，但响应缺少 driverSessionId')
            return
          }
          // 不再跳转到会话：留在画布，立即绘制并选中项目节点；悬浮窗「对话」= 项目主控会话。
          setData(previous => previous.project === null
            ? previous
            : { ...previous, project: { ...previous.project, plannerSessionId: driverSessionId } })
          setShowProjectNode(true)
          dispatchPanel({ type: 'expand' })
          dispatchPanel({ type: 'select', nodeId: PROJECT_NODE_ID })
          dispatchPanel({ type: 'set-tab', tab: 'chat' })
          showToast(t('plan.started'))
        } finally {
          setPlanDraftBusy(false)
        }
      }, [data.project, planDraftBusy, showToast])

      // 诊断镜像（只读调试快照；不写 console、不落盘）。
      React.useEffect(() => {
        diag.dataPhase = data.phase
        diag.nodeCount = data.nodes.length
        diag.projectName = data.project === null ? null : data.project.name
      }, [data])

      const realNodes = Array.isArray(data.nodes) ? data.nodes : []
      const plannerSessionId = data.project !== null && typeof data.project.plannerSessionId === 'string' && data.project.plannerSessionId !== ''
        ? data.project.plannerSessionId
        : null
      // 空项目（0 节点）在以下情况绘制一个合成项目节点，让画布能显示并选中「项目」：
      // 用户刚点过「开始规划」，或项目已有主控会话（planning 进行中/重启后回来）。
      const syntheticProjectNode = fixture === null && data.view === 'project' && data.phase === 'ready'
        && data.project !== null && realNodes.length === 0 && (showProjectNode === true || plannerSessionId !== null)
        ? {
          id: PROJECT_NODE_ID,
          projectId: data.project.id,
          parentId: null,
          kind: 'project',
          name: data.project.name,
          status: 'ready',
          cat: null,
          intent: '',
          acceptance: [],
          scope: [],
          readOnly: false,
          executor: '',
          system: false,
        }
        : null
      const displayNodes = fixture !== null
        ? fixture.nodes
        : (syntheticProjectNode === null ? realNodes : [syntheticProjectNode])

      // 顶栏子智能体监控：每个节点会话 = 一个子智能体；运行中/历史分组在 shared 模型里做，
      // 这里只把 state 的 nodes + execution 喂进去（不维护第二份会话明细）。
      const subagents = React.useMemo(
        () => buildSubagentMonitor(data.nodes, data.execution),
        [data.nodes, data.execution],
      )

      const selectedNode = panel.selectedNodeId === null
        ? null
        : displayNodes.find(node => node.id === panel.selectedNodeId) ?? null
      const selectedTarget = panel.selectedNodeId === null ? null : targets[panel.selectedNodeId] ?? null
      const selectedNativeTarget = panel.selectedNodeId === null
        ? null
        : nativeChatTargets.get(`${data.project === null ? '' : data.project.id}/${panel.selectedNodeId}`) ?? null
      // 空项目：项目已有主控会话（planning 中）时自动显示合成项目节点。
      React.useEffect(() => {
        if (data.view !== 'project' || data.project === null) return
        if (realNodes.length > 0) return
        const planner = typeof data.project.plannerSessionId === 'string' && data.project.plannerSessionId !== ''
        if (planner) setShowProjectNode(true)
      }, [data.project, data.view, realNodes.length])

      // 真实节点到达后：合成项目节点消失 → 自动改选真实根节点（kind === 'project'）。
      React.useEffect(() => {
        if (panel.selectedNodeId !== PROJECT_NODE_ID) return
        if (realNodes.length === 0) return
        const root = realNodes.find(node => node.kind === 'project') ?? null
        dispatchPanel(root === null ? { type: 'clear-selection' } : { type: 'select', nodeId: root.id })
      }, [panel.selectedNodeId, realNodes])

      const selectedError = panel.selectedNodeId === null ? null : chatErrors[panel.selectedNodeId] ?? null
      const selectedOpening = panel.selectedNodeId !== null && openingNodeId === panel.selectedNodeId

      React.useEffect(() => {
        diag.chatPhase = selectedOpening
          ? 'opening'
          : selectedError !== null
            ? 'error'
            : selectedTarget !== null
              ? 'ready'
              : 'idle'
      }, [selectedOpening, selectedError, selectedTarget])

      /**
       * 画布回调桥接：选中节点（可选显式指定 tab），不在这里维护第二份 selected。
       * 不传 tab 时由 reducer 决定：面板没在显示节点 → 详情；正开着 → 保持当前 tab。
       */
      const selectNodeById = React.useCallback((nodeId, tab) => {
        if (typeof nodeId !== 'string' || nodeId === '') return
        dispatchPanel(tab === 'chat' || tab === 'detail'
          ? { type: 'select', nodeId, tab }
          : { type: 'select', nodeId })
      }, [])

      /**
       * 详情「关联需求」tag：只聚焦（居中 + 短暂高亮）目标节点，**不选中**、不切面板。
       * 用户 2026-12-03 明确：点击 tag 是为了看画布位置，不是切换当前节点。
       */
      const locateNodeOnCanvas = React.useCallback((nodeId) => {
        if (typeof nodeId !== 'string' || nodeId === '') return
        const canvas = canvasApiRef.current
        if (canvas === null || canvas === undefined) {
          showToast('画布未就绪，无法定位节点')
          return
        }
        try {
          if (typeof canvas.center !== 'function') {
            showToast('画布不支持定位节点')
            return
          }
          canvas.center(nodeId)
        } catch {
          showToast('定位节点失败')
        }
      }, [showToast])

      /**
       * 卡片/面板「对话」。
       *
       * - 有 on-screen 且属于项目工作区的 driver：走 session/open 后在悬浮面板内嵌原生 Chat；
       * - 没有（全局总览/跨工作区）：先 `session/ensure` 准备项目工作区的驱动会话，再
       *   创建节点子会话，并用宿主 `uiWorkspace.openSession(child)` 作为普通对话打开。
       *
       * 两种路径都复用节点已绑定的 child；只有 parent === driver 时才复用（spec 同款）。
       */
      const openNodeChat = React.useCallback((node) => {
        if (node === null || node === undefined || typeof node.id !== 'string') return
        const nodeId = node.id
        // 显式「对话」动作立刻落在对话 tab（面板原本关着时不要先闪一下详情）。
        dispatchPanel({ type: 'select', nodeId, tab: 'chat' })
        // 项目节点 = 项目主控会话：不创建子会话，直接在悬浮窗内嵌 planner。
        if (node.kind === 'project' || nodeId === PROJECT_NODE_ID) {
          dispatchPanel({ type: 'expand' })
          dispatchPanel({ type: 'set-tab', tab: 'chat' })
          return
        }
        // 已经开着这个节点：只有当节点又跑了一次（activeSessionId 变了）才重开——
        // 否则重复点击会重建会话，看不到最新那次执行。
        const cachedTarget = targets[nodeId]
        const executionSessionId = typeof node.activeSessionId === 'string' ? node.activeSessionId : ''
        if (cachedTarget !== undefined && (executionSessionId === '' || cachedTarget.childSessionId === executionSessionId)) return
        if (openingRef.current !== null) return
        const project = data.project
        if (project === null) return
        const driverId = data.driverId
        openingRef.current = nodeId
        setOpeningNodeId(nodeId)
        setChatErrors(previous => {
          if (previous[nodeId] === undefined) return previous
          const next = { ...previous }
          delete next[nodeId]
          return next
        })
        const fail = (message) => {
          pushDiagError('session-open', message)
          setChatErrors(previous => ({ ...previous, [nodeId]: message }))
        }
        const applyChild = (parentSessionId, childSessionId) => {
          setData(previous => ({
            ...previous,
            nodes: previous.nodes.map(entry => entry.id === nodeId
              ? { ...entry, chatSessionId: childSessionId, chatParentSessionId: parentSessionId }
              : entry),
          }))
        }

        /**
         * 统一在悬浮窗内嵌节点子代理会话（不再把用户带到普通对话）：
         * 1) 有同工作区 on-screen driver → 直接用它；否则 session/ensure 准备一个；
         * 2) session/open 创建/复用 continuable 子会话；
         * 3) setTargets(parent/child) → 面板「对话」tab 内嵌渲染。
         */
        const openEmbedded = async () => {
          let driverSessionId = typeof driverId === 'string' && driverId !== '' ? driverId : null
          if (driverSessionId === null) {
            const ensured = await postJson(API.sessionEnsure, { projectId: project.id })
            if (ensured.ok !== true) {
              fail(errorText(ensured))
              return
            }
            driverSessionId = typeof ensured.data?.driverSessionId === 'string' ? ensured.data.driverSessionId : ''
            if (driverSessionId === '') {
              fail('session/ensure: 响应缺少 data.driverSessionId')
              return
            }
          }
          const body = await postJson(API.sessionOpen, {
            sessionId: driverSessionId,
            projectId: project.id,
            nodeId,
          }, OPEN_TIMEOUT_MS)
          if (body.ok !== true) {
            fail(errorText(body))
            return
          }
          const parentSessionId = typeof body.data?.parentSessionId === 'string' && body.data.parentSessionId !== ''
            ? body.data.parentSessionId
            : driverSessionId
          const childSessionId = typeof body.data?.childSessionId === 'string' ? body.data.childSessionId : ''
          if (childSessionId === '') {
            fail('session/open: 响应缺少 data.childSessionId')
            return
          }
          setTargets(previous => ({ ...previous, [nodeId]: { parentSessionId, childSessionId } }))
          applyChild(parentSessionId, childSessionId)
          dispatchPanel({ type: 'expand' })
          dispatchPanel({ type: 'set-tab', tab: 'chat' })
        }

        void openEmbedded().finally(() => {
          openingRef.current = null
          setOpeningNodeId(null)
        })
      }, [data.driverId, data.project, targets])

      /**
       * 顶栏子智能体列表：点一行 = 画布居中 + 选中节点 + 打开对话。
       * 节点已经有 chatSessionId/chatParentSessionId 时直接嵌回原会话（历史 subagent 也能回看）；
       * 没有会话绑定时回退 `openNodeChat`（懒创建/复用节点会话）。
       */
      const openSubagent = React.useCallback((nodeId) => {
        if (typeof nodeId !== 'string' || nodeId === '') return
        const node = displayNodes.find(entry => entry.id === nodeId) ?? null
        if (node === null) return
        const canvas = canvasApiRef.current
        if (canvas !== null && canvas !== undefined && typeof canvas.center === 'function') {
          try {
            canvas.center(nodeId)
          } catch {
            // 定位失败不阻断打开对话（面板仍会打开）
          }
        }
        // 不再按 chatSessionId 直接嵌回：那个绑定可能被覆盖成空会话/旧 driver 的会话。
        // 统一走 session/open，由宿主决定开哪个（执行会话 → 审批员会话 → 绑定会话），
        // 保证点谁就是谁真正跑过的那个子智能体。
        openNodeChat(node)
      }, [displayNodes, openNodeChat])

      const refresh = React.useCallback(() => {
        openingRef.current = null
        setOpeningNodeId(null)
        setReloadToken(value => value + 1)
      }, [])

      /**
       * 静默刷新（P6-01）：等订阅推来下一次 `state` 快照（不切 loading 相位）。
       * 订阅已断线时才用一次 GET /state 兜底（正常路径没有轮询）。
       */
      const silentRefresh = React.useCallback(async () => {
        const projectId = selectedProjectRef.current
        if (projectId === null) return
        const pushed = await psWaitState(4000)
        if (pushed !== null) return
        const driverId = currentDriverSessionId()
        const query = `projectId=${encodeURIComponent(projectId)}`
          + (driverId === null ? '' : `&sessionId=${encodeURIComponent(driverId)}`)
        const body = await requestJson(`${API.state}?${query}`, { method: 'GET', headers: { accept: 'application/json' } })
        if (body.ok !== true) return
        setData(previous => previous.view === 'project' && previous.phase === 'ready'
          ? {
            ...previous,
            project: body.data?.project ?? previous.project,
            nodes: Array.isArray(body.data?.nodes) ? body.data.nodes : previous.nodes,
            edges: Array.isArray(body.data?.edges) ? body.data.edges : previous.edges,
            plan: body.data?.plan ?? previous.plan,
            execution: body.data?.execution ?? null,
            proposals: body.data?.proposals ?? previous.proposals,
            versions: body.data?.versions ?? previous.versions,
          }
          : previous)
      }, [])

      /** P3-14：项目卡暂停/停止/继续 → 真实引擎动作（失败退回可见 toast）。 */
      const runEngineAction = React.useCallback(async ({ action, current }) => {
        const project = data.project
        if (project === null) return { ok: false, message: '没有打开的项目' }
        const engineAction = action === 'start'
          ? 'start'
          : action === 'pause' && current === 'paused'
            ? 'resume'
            : action === 'stop' && current === 'stopped'
              ? 'resume'
              : action
        const sessionId = currentDriverSessionId()
        const body = await postJson(API.engine, {
          action: engineAction,
          projectId: project.id,
          ...(sessionId === null ? {} : { sessionId }),
        })
        if (body.ok !== true) return { ok: false, message: errorText(body) }
        await silentRefresh()
        const runState = engineAction === 'stop'
          ? 'stopped'
          : engineAction === 'pause'
            ? 'paused'
            : 'live'
        const notice = engineAction === 'stop'
          ? '已停止：在途 turn 已中止'
          : engineAction === 'pause'
            ? '已暂停：不再派发新 attempt'
            : engineAction === 'start'
              ? '已启动：开始派发'
              : '已恢复：继续派发'
        return { ok: true, runState, notice }
      }, [data.project, silentRefresh])

      /** P4-05：提议决策（批准 → 宿主执行传播；驳回/稍后）。 */
      const runProposalAction = React.useCallback(async (proposalId, action) => {
        const project = data.project
        if (project === null) return
        const item = (data.proposals !== null && Array.isArray(data.proposals.pending)
          ? data.proposals.pending.find((entry) => entry.proposalId === proposalId)
          : undefined)
        const body = await postJson(API.proposal, {
          action,
          proposalId,
          expectedVersion: action === 'approve' && item !== undefined && Number.isInteger(item.baseNodeVersion)
            ? item.baseNodeVersion
            : undefined,
          ...(action === 'reject' ? { reason: 'UI 驳回' } : {}),
        })
        if (body.ok !== true) {
          showToast(errorText(body))
          return
        }
        await silentRefresh()
        const propagation = body.data?.propagation
        showToast(action === 'approve'
          ? (propagation?.mode === 'human' ? '已批准：需人工确认影响门禁' : '已批准：影响传播已执行')
          : action === 'reject' ? '已驳回提议' : '已稍后处理（2h）')
      }, [data.project, data.proposals, silentRefresh, showToast])

      /** P5-06：受阻节点人工重试（blocked → ready）。 */
      const runRetryNode = React.useCallback(async (nodeId) => {
        const project = data.project
        if (project === null) return
        const body = await postJson(API.retry, { projectId: project.id, nodeId })
        if (body.ok !== true) {
          showToast(errorText(body))
          return
        }
        await silentRefresh()
        showToast('已重试：等待引擎派发（引擎未运行请先点启动引擎）')
      }, [data.project, silentRefresh, showToast])

      /** S3：变更集人工审批（approve = decide + apply；reject = 关闭变更集）。 */
      const runChangesetAction = React.useCallback(async (changesetId, decision) => {
        const project = data.project
        if (project === null || typeof changesetId !== 'string') return
        const body = await postJson(API.changeset, {
          action: 'decide',
          projectId: project.id,
          changesetId,
          decision,
          ...(decision === 'reject' ? { reason: 'UI 驳回' } : { reason: 'UI 批准' }),
        })
        if (body.ok !== true) {
          showToast(errorText(body))
          return
        }
        await silentRefresh()
        if (body.data?.needsSecondApproval === true) {
          const approved = Array.isArray(body.data.approvals) ? body.data.approvals.length : 1
          const required = body.data.requiredApprovals ?? 2
          showToast(`已记录第 ${String(approved)}/${String(required)} 名审批人：critical 风险需另一名独立审批者再批准一次`)
          return
        }
        showToast(decision === 'approve' ? '变更集已批准并应用（树版本 +1，受影响节点标 stale）' : '变更集已驳回')
      }, [data.project, silentRefresh, showToast])

      /** S5：抽样复核（approve=复核通过，reject=误放）。 */
      const runAuditAction = React.useCallback(async (decisionId, verdict) => {
        const project = data.project
        if (project === null || typeof decisionId !== 'string') return
        const body = await postJson(API.audit, {
          action: 'review',
          projectId: project.id,
          decisionId,
          verdict,
          ...(verdict === 'reject' ? { reason: 'UI 标记误放' } : { reason: 'UI 复核通过' }),
        })
        if (body.ok !== true) {
          showToast(errorText(body))
          return
        }
        await silentRefresh()
        showToast(verdict === 'reject' ? '已记录抽样误放（reject）' : '抽样复核通过')
      }, [data.project, silentRefresh, showToast])

      /** S6：证据重放（只读校验记录哈希/命令哈希/验收项/依赖锁）。 */
      const runEvidenceReplay = React.useCallback(async (evidenceId) => {
        const project = data.project
        if (project === null || typeof evidenceId !== 'string') return
        const body = await postJson(API.evidence, { action: 'replay', projectId: project.id, evidenceId })
        if (body.ok !== true) {
          showToast(errorText(body))
          return
        }
        const replay = body.data?.replay
        showToast(replay?.ok === true ? `证据重放一致（${evidenceId}）` : `证据重放不一致：${String((replay?.mismatches ?? []).join(', ') || '未知')}`)
      }, [data.project, showToast])

      /** P4-05：影响门禁决策（批准 → 分支解阻并 stale 重排）。 */
      const runGateAction = React.useCallback(async (gateId, action) => {
        const project = data.project
        if (project === null) return
        const body = await postJson(API.gate, { action, projectId: project.id, gateId })
        if (body.ok !== true) {
          showToast(errorText(body))
          return
        }
        await silentRefresh()
        showToast(action === 'approve' ? '门禁已批准：受影响分支重排' : '门禁已驳回')
      }, [data.project, silentRefresh, showToast])

      // P6-01：画布不再轮询；状态由订阅连接的 `state` 事件推送（见数据层 effect）。

      /** 计划审批（human-only）：批准 / 驳回当前 planVersion，成功后重读 state。 */
      const runPlanAction = React.useCallback(async (action, extra) => {
        const project = data.project
        if (project === null || approvalBusy) return
        setApprovalBusy(true)
        try {
          const body = await postJson(API.action, {
            projectId: project.id,
            action,
            expectedVersion: Number.isInteger(project.planVersion) ? project.planVersion : undefined,
            ...(extra !== null && typeof extra === 'object' ? extra : {}),
          })
          if (body.ok !== true) {
            showToast(errorText(body))
            return
          }
          const planVersion = body.data?.plan?.planVersion ?? project.planVersion
          showToast(action === 'approve-plan'
            ? `已批准计划 v${String(planVersion)}，叶子已置 ready`
            : action === 'reject-plan'
              ? '已驳回计划，项目回到 planning'
              : action === 'approve-final-review'
                ? `终审通过，计划 v${String(planVersion)} 已生效`
                : action === 'reject-final-review'
                  ? '终审驳回，项目回到 planning'
                  : action === 'retry-approval'
                    ? '已重新发起自动审批，进度见审批节点'
                    : action === 'retry-final-review'
                      ? '已重新发起终审，进度见终审节点'
                      : '计划动作已完成')
          refresh()
        } finally {
          setApprovalBusy(false)
        }
      }, [data.project, approvalBusy, refresh, showToast])

      // toast 自动消失（原型 `.overlay-notice` 类似；这里 2.6s，避免停留过久挡画布）。
      React.useEffect(() => {
        if (toast === null) return undefined
        const timer = setTimeout(() => { setToast(null) }, 2600)
        return () => clearTimeout(timer)
      }, [toast])

      // ── 画布（Task 6b）：数据派生（host nodes/edges → 原型节点形状）/ 回调桥接 / 性能 fixture ──
      // fixture 只由显式调试开关下的 `window.orchestratorDebug.perf(count)` 设置（不入库、不落盘）。
      const canvasProject = fixture === null ? data.project : fixture.project
      const canvasNodes = displayNodes
      const canvasEdges = fixture === null ? data.edges : fixture.edges
      const canvasResetKey = `${data.project === null ? '' : data.project.id}:${String(reloadToken)}:${fixture === null ? 'live' : `perf-${String(fixture.count)}-${String(fixture.nonce)}`}`

      // P5-04：adapt 耗时埋点（真实数据路径，只写 ui.log）。React.useMemo 内不能有副作用，
      // 计时结果先落 ref，再由 effect 上报一次。
      const adaptPerfRef = React.useRef(null)
      // 适配是纯函数（shared `canvas-data.js`，构建时内联）：换数据才重算，画布以 key 重挂载。
      const canvasGraph = React.useMemo(() => {
        const t0 = typeof performance === 'object' && typeof performance.now === 'function' ? performance.now() : Date.now()
        const graph = adaptCanvasGraph({ project: canvasProject, nodes: canvasNodes, edges: canvasEdges, execution: data.execution, approval: data.approval })
        const t1 = typeof performance === 'object' && typeof performance.now === 'function' ? performance.now() : Date.now()
        adaptPerfRef.current = {
          ms: Math.round((t1 - t0) * 10) / 10,
          nodes: graph.nodes.length,
          edges: Array.isArray(canvasEdges) ? canvasEdges.length : 0,
        }
        return graph
      }, [canvasProject, canvasNodes, canvasEdges, data.execution, data.approval])
      React.useEffect(() => {
        const entry = adaptPerfRef.current
        if (entry === null) return
        adaptPerfRef.current = null
        reportUiAction('canvas:perf', { detail: { kind: 'adapt', ...entry } })
      }, [canvasGraph])

      /** 画布「对话」/双击：按 id 找到 host 节点，走 Task 5 的 openNodeChat（会话复用/打开）。 */
      const openNodeChatById = React.useCallback((nodeId) => {
        if (typeof nodeId !== 'string') return
        const node = data.nodes.find((entry) => entry.id === nodeId) ?? null
        if (node !== null) openNodeChat(node)
      }, [data.nodes, openNodeChat])

      // `window.orchestratorDebug.perf(count)`：合成 fixture 挂到画布上，等「实测高 + 首次 fit」收敛后
      // 再采 renderMs / tier / 卡片高；传 0 清除 fixture。只用于人工/自动化性能验收。
      // 采样口径：startedAt → 首屏 2×rAF → `#nodes` 连续 2 帧签名不变（且不在 measuring）
      // → 额外 1 帧确认 → 采样；`renderMs` 是「到收敛」的总时长，`firstPaintMs` 是 2×rAF 上界。
      // 只有显式调试开关打开时才挂 perfRunner（默认不装配这条验收专用链路）。
      React.useEffect(() => {
        if (!DEBUG_ENABLED || typeof window === 'undefined') return undefined
        const scheduleFrame = (callback) => {
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(callback)
          else setTimeout(callback, 16)
        }
        const nextFrame = () => new Promise((resolve) => {
          scheduleFrame(() => { resolve() })
        })
        const round1 = value => Math.round(value * 10) / 10
        const now = () => (typeof performance === 'object' ? performance.now() : Date.now())
        /** 画布引擎快照：`#nodes` 在 shadow root 里，`document.getElementById` 拿不到。 */
        const canvasSnapshot = () => {
          const api = canvasApiRef.current
          if (api === null || api === undefined || typeof api.getPerfSnapshot !== 'function') return null
          try {
            return api.getPerfSnapshot()
          } catch {
            return null
          }
        }
        /** `#nodes` 的稳定签名：卡高 + .body.scrollHeight + tier + world transform + measuring。 */
        const settleSignature = () => {
          const snapshot = canvasSnapshot()
          if (snapshot === null) return null
          const cards = snapshot.cards.map((card) => `${String(card.styleHeight)}:${String(card.bodyScrollHeight)}`)
          return `${cards.join('|')}::${String(snapshot.tier)}:${String(snapshot.transform ?? '')}::${snapshot.measuring ? 'measuring' : 'idle'}`
        }
        /** 等 `#nodes` 连续 2 帧签名不变（且不在 measuring）+ 额外 1 帧确认。 */
        const waitSettled = async (maxFrames = 180) => {
          let previous = null
          let stableFrames = 0
          for (let frame = 0; frame < maxFrames; frame += 1) {
            await nextFrame()
            const signature = settleSignature()
            if (signature === null) {
              previous = null
              stableFrames = 0
              continue
            }
            if (signature === previous) stableFrames += 1
            else {
              previous = signature
              stableFrames = 0
            }
            if (stableFrames >= 2 && !signature.endsWith('measuring')) {
              await nextFrame()
              return { settled: true, frames: frame + 3 }
            }
          }
          return { settled: false, frames: maxFrames }
        }
        const summarize = (list) => (list.length === 0
          ? { count: 0, min: 0, max: 0 }
          : { count: list.length, min: Math.round(Math.min(...list)), max: Math.round(Math.max(...list)) })
        const run = async (requested) => {
          const count = Number.isFinite(requested) ? Math.floor(requested) : 200
          if (count <= 0) {
            setFixture(null)
            diag.measuredCards = null
            return { ok: true, cleared: true, settled: true }
          }
          // 调试便利：主面板没挂载时先打开，否则没有 #nodes 可测。
          if (getPanelSnapshot().overlayOpen !== true) dispatchPanel({ type: 'open-overlay' })
          const built = buildPerfFixture(count)
          diag.measuredCards = null
          const startedAt = now()
          // nonce：重复 perf(count) 也要重挂载画布（重置实测高/视图/折叠）。
          const nonce = `${String(Date.now())}-${String(Math.random()).slice(2, 7)}`
          setFixture({ count: built.nodes.length, nonce, nodes: built.nodes, edges: built.edges, project: built.project })
          // 首屏上界：两帧 = 至少跨过一个渲染帧（与 P0 基准页同口径）。
          await nextFrame()
          await nextFrame()
          const firstPaintMs = now() - startedAt
          const settle = await waitSettled()
          const settledAt = now()
          const snapshot = canvasSnapshot()
          const cards = snapshot === null ? [] : snapshot.cards
          // `height` = offsetHeight：布局高，不受 #world 的 scale 影响。
          const cardHeight = card => card.height
          const leafHeights = cards.filter(card => card.isContainer === false).map(cardHeight)
          const containerHeights = cards.filter(card => card.isContainer === true).map(cardHeight)
          const settledHeight = { leaf: summarize(leafHeights), container: summarize(containerHeights) }
          // P0-7 卡片实测高口径：首次收敛（fit 前，通常 normal tier）的内容高；small tier 会
          // 隐藏正文/指标，收敛后高度回落到 136/124 兜底，因此两组都返回、别混用。
          let cardHeightMeasured = null
          let contentTier = null
          const measured = snapshot === null ? null : snapshot.measuredCards
          diag.measuredCards = measured
          if (measured !== null) {
            const parentIds = new Set(built.nodes.map(node => node.parentId).filter(id => id !== null && id !== undefined))
            const contentLeaf = []
            const contentContainer = []
            for (const [id, height] of Object.entries(measured.heights)) {
              if (parentIds.has(id)) contentContainer.push(height)
              else contentLeaf.push(height)
            }
            cardHeightMeasured = { leaf: summarize(contentLeaf), container: summarize(contentContainer) }
            contentTier = measured.tier
          }
          const nodeAttrs = ['data-node-id', 'data-kind', 'data-status', 'data-state', 'data-selected', 'data-rel']
          const missing = cards.length === 0
            ? nodeAttrs.slice()
            : nodeAttrs.filter(attr => cards[0].attrs[attr] === null || cards[0].attrs[attr] === undefined)
          return {
            ok: true,
            settled: settle.settled,
            settleFrames: settle.frames,
            renderMs: round1(settledAt - startedAt),
            firstPaintMs: round1(firstPaintMs),
            count: cards.length,
            leaves: leafHeights.length,
            containers: containerHeights.length,
            dependsEdges: built.edges.length,
            tier: snapshot === null ? null : snapshot.tier,
            /** 卡片内容实测高（首次收敛 / fit 前，P0-7 契约：leaf ≥136、container ≥124）。 */
            cardHeight: cardHeightMeasured ?? settledHeight,
            contentTier,
            /** 收敛后当前 tier 的 DOM 高度（small tier 内容隐藏 → 回落 136/124 兜底，不固定高）。 */
            cardHeightSettled: settledHeight,
            dataAttrsMissing: missing,
          }
        }
        perfRunner = run
        return () => { perfRunner = null }
      }, [])

      // 文件预览的打开状态（Esc 级联用布尔值做依赖，避免每次请求都重装监听）。
      const filePreviewOpen = filePreview !== null

      // 全局快捷键（只在编排台主面板挂载且焦点不在输入框时生效）：
      //   Esc  原型级联：先收画布浮层/右键菜单 → 再收起面板 → 最后离开主面板；
      //   O    切换面板（收起 ↔ 展开）；? 打开原型快捷键浮层。
      React.useEffect(() => {
        if (!panel.overlayOpen) return undefined
        const onKeyDown = (event) => {
          if (event.isComposing === true) return
          // 画布搜索框在 shadow root 里：`event.target` 会被 retarget 成宿主 div，
          // 必须走 composedPath 才认得出「焦点在输入框」，否则 O / Esc 会被画布抢走。
          const path = typeof event.composedPath === 'function' ? event.composedPath() : []
          const origin = path.length > 0 && path[0] instanceof Element ? path[0] : event.target
          const typing = origin instanceof Element && (
            origin.tagName === 'INPUT'
            || origin.tagName === 'TEXTAREA'
            || origin.tagName === 'SELECT'
            || origin.isContentEditable === true
          )
          if (typing) return
          const state = getPanelSnapshot()
          // 画布内的 Esc 前两级（快捷键浮层 / 右键菜单）在画布 shadowRoot 里就消费并 stopPropagation；
          // 焦点在 light DOM（面板）时这里补问一次，保证「? 浮层 → 菜单 → 面板 → 返回对话」的级联一致。
          if (event.key === 'Escape') {
            // 文件预览在最上层：Esc 先关预览，不级联到「收起面板 / 离开主面板」。
            if (filePreviewOpen) {
              event.preventDefault()
              setFilePreview(null)
              return
            }
            const canvas = canvasApiRef.current
            if (canvas !== null && typeof canvas.hideTransient === 'function' && canvas.hideTransient()) {
              event.preventDefault()
              return
            }
            event.preventDefault()
            // Esc 级联：面板可见（有选中或空态）→ 先收起面板（FAB 出现，不 release）；
            // 面板已收起 → 再离开主面板（此时才 unmount 面板并 release 会话）。
            if (derivePanelVisibility(state).panelVisible) {
              dispatchPanel({ type: 'collapse' })
              return
            }
            // Task 6g：Esc 级联到顶层 = 离开编排台主面板、回 conversation。
            if (state.overlayOpen) exitToConversation()
            return
          }
          if (event.key === '?') {
            const canvas = canvasApiRef.current
            if (canvas !== null && typeof canvas.showShortcuts === 'function') {
              event.preventDefault()
              canvas.showShortcuts()
            } else {
              showToast('画布还没有就绪，快捷键浮层暂不可用')
            }
            return
          }
          if (event.metaKey === true || event.ctrlKey === true || event.altKey === true) return
          if (event.key === 'o' || event.key === 'O') {
            event.preventDefault()
            // 头部唯一按钮 = 缩小；O 对「有选中 / 空态」都做面板收起↔恢复切换。
            if (derivePanelVisibility(state).panelHidden) dispatchPanel({ type: 'expand' })
            else dispatchPanel({ type: 'collapse' })
          }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => { window.removeEventListener('keydown', onKeyDown) }
      }, [panel.overlayOpen, showToast, filePreviewOpen])

      if (!panel.overlayOpen) return null

      // 头部「关闭」= 缩小到 FAB：面板隐藏就显示 FAB（空态面板也一视同仁）。
      // 对话体保持 mounted（不 release），点 FAB `expand` 直接恢复，不重新 retain。
      const fabVisible = derived.fabVisible
      const nodes = data.nodes
      const inOverview = data.view === 'overview'
      const counts = data.project === null ? null : countsOfNodes(data.nodes)
      if (counts !== null) {
        const merges = data.versions !== null && data.versions !== undefined && Array.isArray(data.versions.merges) ? data.versions.merges : []
        counts.mergeQueue = merges.filter((item) => item.status === 'queued' || item.status === 'merging').length
      }
      // 有节点才挂载 shadow 画布；项目加载中 / 无节点显示空态（画布骨架不挂载）。
      // fixture（显式调试开关下的 `orchestratorDebug.perf`）不依赖真实项目数据；有画布数据就挂载。
      const canvasReady = !inOverview && (data.phase === 'ready' || fixture !== null) && canvasNodes.length > 0
      // 项目还没有计划（0 节点且无主控会话/未点生成计划）：不显示右侧悬浮窗与右下角 FAB。
      const emptyNoPlan = !inOverview && fixture === null && data.phase === 'ready'
        && data.project !== null && realNodes.length === 0 && syntheticProjectNode === null
      const emptyPhase = data.phase === 'ready' ? 'no-nodes' : data.phase

      return h('div', {
        className: 'orch-main',
        'data-orch-surface': PANEL_SURFACE,
        'data-surface': PANEL_SURFACE,
        'data-orch-view': data.view,
        // Task 6e/6g：macOS Desktop 的窗口拖动区（Electron `-webkit-app-region:drag`）来自页头
        // `[data-window-drag]` 行；本主面板在 `#root` 内、盖住了这些行，但**窗口区域不是按
        // 绘制层级裁剪的**，所以页头矩形会继续吞掉画布顶部（项目卡四个按钮中心）的鼠标事件，
        // 只剩按钮边缘可点。DSH 0.2.2-rc.1 起要求自定义浮层显式排除自己的可见矩形：
        // `data-window-drag-exclude`（ui-web base.css → no-drag）。这里在整块主面板上排除。
        'data-window-drag-exclude': '',
        role: 'region',
        'aria-label': 'Lattice',
      },
      h('style', null, OVERLAY_CSS),
      h(OrchestratorBar, {
        view: data.view,
        project: data.project,
        counts,
        subagents,
        onOpenSubagent: openSubagent,
        creating: creatingProject,
        onBack: backToProjects,
        onRefresh: refresh,
        onNewProject: startCreateProject,
        onOpenSettings: openProjectSettings,
        onDeleteProject: () => { setDeleteTarget({ id: data.project.id, name: data.project.name, running: data.project.status === 'running' }) },
      }),
      inOverview
        ? h(ProjectHub, {
          data,
          creating: creatingProject,
          createBusy,
          createError,
          onStartCreate: startCreateProject,
          onCancelCreate: cancelCreateProject,
          onCreate: createProject,
          onOpenProject: openProject,
          onDeleteProject: (project) => {
            setDeleteTarget({ id: project.id, name: project.name, running: project.status === 'running' })
          },
          onRefresh: refresh,
        })
        : h('div', { className: 'orch-body', 'data-orch-view': 'project' },
          canvasReady
            ? h(PrototypeCanvasSurface, {
              key: canvasResetKey,
              data: canvasGraph,
              selectedNodeId: fixture === null ? panel.selectedNodeId : null,
              panelVisible,
              apiRef: canvasApiRef,
              onSelect: (nodeId) => { selectNodeById(nodeId) },
              onOpenChat: openNodeChatById,
              onOpenDetail: (nodeId) => { selectNodeById(nodeId, 'detail') },
              // 画布点空白 → reducer `deselect`（清空选中并关闭面板；Task 5 已有逻辑）。
              onDeselect: () => { dispatchPanel({ type: 'deselect' }) },
              onCloseOverlay: () => { exitToConversation() },
              onRefresh: refresh,
              onNotice: showToast,
              onUiAction: (action, detail) => reportUiAction(action, detail ?? null),
              onEngineAction: runEngineAction,
            })
            : h(ProjectLanding, {
              phase: emptyPhase,
              project: data.project,
              busy: planDraftBusy,
              // 旧 host 的 state 没有 capabilities 字段：禁用附件入口，避免静默丢附件。
              attachmentsSupported: data.capabilities !== null && data.capabilities !== undefined
                && data.capabilities.attachments === true,
              // ready 时显示 composer 的提交错误；加载/失败相位显示 state 读取错误。
              error: data.phase === 'ready' ? planDraftError : (data.error ?? null),
              onSubmit: createPlanDraft,
              onRefresh: refresh,
            }),
          emptyNoPlan
            ? null
            : h(ChatFab, {
            visible: fabVisible,
            expanded: !panelHidden,
            buttonRef: fabRef,
            // 审批中的计划门禁不算「等人」：它由审批员子代理推进，用户不需要动手。
            // 容器（project/phase）的 awaiting-human 是子树聚合，不是「等人点」；审批中的门禁也不算。
            alert: Array.isArray(data.nodes) && data.nodes.some((node) => node !== null && typeof node === 'object'
              && node.status === 'awaiting-human'
              && node.kind !== 'project' && node.kind !== 'phase'
              && node.id !== approvingGateIdOf(data.approval)),
            onExpand: () => dispatchPanel({ type: 'expand' }),
          }),
          emptyNoPlan
            ? null
            : h(ChatPanel, {
            panel,
            panelHidden,
            selectedNode,
            projectChatSessionId: plannerSessionId,
            nodes: data.nodes,
            edges: data.edges,
            versions: data.versions,
            driverId: data.driverId,
            project: data.project,
            plan: data.plan,
            approval: data.approval,
            execution: data.execution,
            proposals: data.proposals,
            approvalBusy,
            inlineChat: data.context?.inlineChat === true,
            onApprovePlan: (stage) => { void runPlanAction(stage === 'final' ? 'approve-final-review' : 'approve-plan') },
            onRejectPlan: (reason, stage) => { void runPlanAction(stage === 'final' ? 'reject-final-review' : 'reject-plan', { reason }) },
            onRetryPlan: (stage) => { void runPlanAction(stage === 'final' ? 'retry-final-review' : 'retry-approval') },
            onProposalAction: (proposalId, action) => { void runProposalAction(proposalId, action) },
            onGateAction: (gateId, action) => { void runGateAction(gateId, action) },
            onRetryNode: (nodeId) => { void runRetryNode(nodeId) },
            onChangesetAction: (changesetId, decision) => { void runChangesetAction(changesetId, decision) },
            onAuditAction: (decisionId, verdict) => { void runAuditAction(decisionId, verdict) },
            onEvidenceReplay: (evidenceId) => { void runEvidenceReplay(evidenceId) },
            onLocateNode: locateNodeOnCanvas,
            target: selectedTarget,
            nativeTarget: selectedNativeTarget,
            opening: selectedOpening ? panel.selectedNodeId : null,
            error: selectedError,
            sessions,
            SessionProvider,
            renderFactorySlot,
            panelRef,
            onSetTab: (tab) => dispatchPanel({ type: 'set-tab', tab }),
            // 头部唯一按钮 = 缩小（`collapse`）：面板隐藏 + FAB，不 release；只有离开主面板才 release。
            onCollapse: () => dispatchPanel({ type: 'collapse' }),
            onOpenChat: () => { if (selectedNode !== null) openNodeChat(selectedNode) },
          })),
        deleteTarget !== null
          ? h('div', {
            className: 'orch-modal-backdrop',
            'data-orch-modal': 'delete-project',
            onClick: (event) => { if (event.target === event.currentTarget && !deleteBusy) setDeleteTarget(null) },
          },
          h('div', { className: 'orch-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '删除项目' },
            h('div', { className: 'orch-modal-title' }, '删除项目？'),
            h('div', { className: 'orch-note' }, `将删除项目「${deleteTarget.name}」及其全部节点、边、执行记录与提议，不可恢复。`),
            deleteTarget.running === true
              ? h('div', {
                className: 'orch-note',
                'data-orch-delete-running': '1',
                style: { color: 'var(--orch-amber, #a3630a)' },
              }, '项目正在运行：删除会先停止引擎，再级联删除。')
              : null,
            h('div', { className: 'orch-create-actions orch-delete-actions' },
              h('button', {
                type: 'button',
                className: 'orch-btn orch-btn-danger',
                'data-orch-act': 'confirm-delete-project',
                disabled: deleteBusy,
                onClick: () => { void runDeleteProject() },
              }, deleteBusy ? '删除中…' : '删除'),
              h('button', {
                type: 'button',
                className: 'orch-btn',
                disabled: deleteBusy,
                onClick: () => { setDeleteTarget(null) },
              }, '取消'))))
          : null,
      settingsOpen && data.project !== null
        ? h('div', {
          className: 'orch-modal-backdrop',
          'data-orch-modal': 'project-settings',
          onClick: (event) => { if (event.target === event.currentTarget && !settingsBusy) setSettingsOpen(false) },
        },
        h('div', {
          className: 'orch-modal orch-settings-modal',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('hub.settingsTitle'),
        }, h(ProjectSettingsForm, {
          project: data.project,
          busy: settingsBusy,
          error: settingsError,
          onSubmit: (settings) => { void runSaveProjectSettings(settings) },
          onCancel: () => { if (!settingsBusy) setSettingsOpen(false) },
        })))
        : null,
      // 面板内文件预览：聊天里点文件链接时（面板模式下宿主的右侧栏不可用）走这里。
      filePreview === null
        ? null
        : h(FilePreviewModal, { request: filePreview, onClose: () => { setFilePreview(null) } }),
      // 画布反馈 toast：light DOM + 固定底部居中 + z-index 高于面板（原型 `.overlay-notice` 同款
      // 位置，但不再受 shadow 层叠/面板遮挡）。`role=status` 让读屏也能读到。
      toast === null
        ? null
        : h('div', {
          className: 'orch-toast',
          'data-orch-toast': 'true',
          'data-orch-toast-text': toast.text,
          'data-theme': hostTheme,
          // Task 6g：主面板只占中间列，toast 改成相对主面板居中（CSS 的 left/bottom/
          // transform 不变，只把 fixed 换成 absolute——否则会按整个窗口居中、偏向侧栏）。
          style: { position: 'absolute' },
          role: 'status',
          'aria-live': 'polite',
        }, toast.text))

    }

    // ── BEGIN inlined src/shared/dx.js (generated; edit the shared module) ──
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
const ORCHESTRATOR_UI_VERSION = '0.1.0'

/** 六态名（画布视觉档位之外的 host 状态全集，调试时对照用）。 */
const DX_STATES = Object.freeze([
  'draft', 'ready', 'running', 'awaiting-human', 'blocked', 'done', 'failed', 'cancelled', 'stale',
  // P3-02 执行状态：追加在尾部，保持既有 0.1.0 前缀不变。
  'queued', 'verifying',
])

/** 卡片三轴枚举（`data-state` / `data-selected` / `data-rel`）。 */
const DX_AXES = Object.freeze({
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
function remindersOf(nodes) {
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
function createOrchestratorUI(deps) {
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
    // ── END inlined src/shared/dx.js ──

    // ───────────────────────── 侧栏面板行图标 ─────────────────────────

    /**
     * `sidebar.panellist` 行的图标（Task 6g）。侧栏行本体/点击/选中态由 shell 负责：
     * 它把 `{ size, active }` 传给本组件——宽栏 `size=16`、收成 56px rail 时 `size=18`；
     * `active` 是当前 main 槽是否选中编排台。图形与 `icon.svg` 同源（轨道环 + 中心节点
     * + 两个对角节点），内联 SVG 不依赖宿主图标包。
     *
     * @param {{size?: number, active?: boolean}} props 侧栏图标展示参数
     */
    function OrchestratorPanelIcon(props) {
      const options = props !== null && typeof props === 'object' ? props : {}
      const size = typeof options.size === 'number' && options.size > 0 ? options.size : 16
      const active = options.active === true
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.75,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        'data-orch-icon': 'sidebar',
        'data-orch-icon-active': active ? 'true' : 'false',
        style: { display: 'block', width: size, height: size, flex: 'none' },
      },
      h('circle', { cx: 12, cy: 12, r: 8.5, strokeOpacity: 0.35 }),
      h('rect', { x: 9.5, y: 9.5, width: 5, height: 5, rx: 1.5, fill: 'currentColor', stroke: 'none' }),
      h('circle', { cx: 6, cy: 6, r: 1.75, fill: 'currentColor', stroke: 'none' }),
      h('circle', { cx: 18, cy: 18, r: 1.75, fill: 'currentColor', stroke: 'none' }))
    }

    // ───────────────────────── 主面板 CSS（只留宿主 + Task 5 面板 / FAB / 空态）─────────────────────────
    const OVERLAY_CSS = `/* Task 6b/6g：主面板只剩「承载 shadow 画布的宿主 + Task 5 的 React 面板/FAB + 空态」。
   画布 CSS 在 shadow root 内（原型 stage 原样复用），这里不再有第二套自绘卡片/边/小地图样式。 */
.orch-canvas-host{position:absolute;inset:0;z-index:0;display:flex;min-width:0;min-height:0;
  pointer-events:auto;-webkit-app-region:no-drag}
.orch-canvas-empty{position:absolute;inset:0;z-index:1;display:flex;align-items:center;justify-content:center}
.orch-main{
  --orch-bg:var(--dsw-alias-bg-base,#ffffff);
  --orch-surface:var(--dsw-alias-bg-layer-1,#ffffff);
  /* 弹窗/提示卡底色：沿用图层 1（浅色=白、深色=深灰），不能再写死 #fff。 */
  --orch-card:var(--dsw-alias-bg-layer-1,#ffffff);
  --orch-border:var(--dsw-alias-border-l1,#e7e7e2);
  --orch-border-strong:var(--dsw-alias-border-l2,#d5d5cf);
  --orch-text:var(--dsw-alias-label-primary,#1f1f1f);
  --orch-text-2:var(--dsw-alias-label-secondary,#5f6368);
  --orch-text-3:var(--dsw-alias-label-tertiary,color-mix(in srgb,var(--dsw-alias-label-secondary,#5f6368) 62%,transparent));
  --orch-accent:var(--dsw-alias-brand-primary,#4d6bfe);
  --orch-accent-soft:color-mix(in srgb,var(--dsw-alias-brand-primary,#4d6bfe) 12%,transparent);
  --orch-green:var(--dsw-alias-state-success-primary,#1f9d55);
  --orch-green-soft:color-mix(in srgb,var(--dsw-alias-state-success-primary,#1f9d55) 13%,transparent);
  --orch-amber:var(--dsw-alias-state-warn-primary,#8a4f08);
  --orch-amber-soft:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#8a4f08) 14%,transparent);
  --orch-red:var(--dsw-alias-state-error-primary,#d64545);
  --orch-red-soft:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d64545) 12%,transparent);
  --orch-slate:var(--dsw-alias-state-idle-primary,#64748b);
  --orch-slate-soft:color-mix(in srgb,var(--dsw-alias-state-idle-primary,#64748b) 14%,transparent);
  --orch-violet:var(--dsw-alias-brand-primary,#7b61ff);
  --orch-violet-soft:color-mix(in srgb,var(--dsw-alias-brand-primary,#7b61ff) 12%,transparent);
  --orch-canvas-bg:color-mix(in srgb,var(--dsw-alias-bg-base,#ffffff) 97%,var(--dsw-alias-label-primary,#1f1f1f) 3%);
  /* Task 6g：主面板占满 main 槽（中间列），**不是**全屏覆盖层——
     .mainPanel 是 flex 列，这里用相对定位 + flex:1 填满它；absolute 子元素（画布宿主/
     面板/FAB）相对本容器定位，左上角不再压住左侧栏。 */
  position:relative;flex:1 1 auto;width:100%;height:100%;display:flex;flex-direction:column;
  min-width:0;min-height:0;overflow:hidden;background:var(--orch-bg);color:var(--orch-text);
  font-size:13px;line-height:1.5;pointer-events:auto;
  /* Task 6e/6g：主面板整块声明 no-drag（与 [data-window-drag-exclude] 双保险），
     避免 macOS 页头拖动区继续吞掉画布顶部控件的 hover/click。 */
  -webkit-app-region:no-drag;
}
.orch-main,.orch-main *{box-sizing:border-box}
.orch-main svg{display:block;flex:none}
.orch-btn{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:8px;
  border:1px solid var(--orch-border);background:var(--orch-surface);color:var(--orch-text-2);
  font:inherit;font-size:11px;line-height:16px;cursor:pointer;white-space:nowrap;
  transition:background-color .14s ease,border-color .14s ease,color .14s ease,box-shadow .14s ease,opacity .14s ease}
.orch-btn:hover{color:var(--orch-text);border-color:var(--orch-border-strong)}
.orch-btn:disabled{opacity:.5;cursor:not-allowed}
.orch-kindicon{width:22px;height:22px;flex:none;border-radius:6px;display:flex;align-items:center;justify-content:center;margin-top:1px}
.orch-kindicon svg{width:13px;height:13px}
.orch-chip{font-size:10px;line-height:16px;padding:0 6px;border-radius:20px;font-weight:600;white-space:nowrap;flex:none}
.orch-chip-slate{background:var(--orch-slate-soft);color:var(--orch-slate)}
.orch-chip-accent{background:var(--orch-accent-soft);color:var(--orch-accent)}
/* P5-07：总览卡状态色与画布 modechip 使用同一套原型字面色板（canvas 影子 DOM 不读 DSW 别名）。 */
.orch-chip-green{background:#e9f7ef;color:#1f9d55}
.orch-chip-amber{background:#fdf3e2;color:#8a4f08}
.orch-chip-red{background:#fdecec;color:#d64545}
/* DSH 实际深色标记是 body[data-ds-dark-theme]（见 110-theme 的 detectHostTheme），
   data-theme 只覆盖画布 shadow 宿主；两个都认，避免深色下状态 chip 仍是浅色底。 */
[data-theme="dark"] .orch-chip-green,
body[data-ds-dark-theme] .orch-chip-green{background:#1c2c24;color:#59c98a}
[data-theme="dark"] .orch-chip-amber,
body[data-ds-dark-theme] .orch-chip-amber{background:#2e2519;color:#f0b873}
[data-theme="dark"] .orch-chip-red,
body[data-ds-dark-theme] .orch-chip-red{background:#2f1e1e;color:#ef7d7d}
/* 新项目落地页：几何与 token 直接对齐 DSH 新会话页（HeroShell + InputBar）：
   headline 26/32 wt500 + 34px mark；卡片 max-width 952、radius 28、elevation-soft、
   padding-top 8；输入 14/24、min-height 52；底栏 + 28 / send 34（info fill，disabled 0.4）。
   按需求不含 workspace/preset 选择、工作树、权限与模型选择。 */
.orch-landing{position:absolute;inset:0;z-index:1;display:flex;align-items:center;justify-content:center;
  padding:24px;overflow:auto}
.orch-landing-inner{width:min(984px,100%);margin:auto;display:flex;flex-direction:column;gap:32px;
  padding-bottom:32px}
.orch-brand{display:flex;flex-wrap:wrap;column-gap:10px;row-gap:12px;align-items:center;justify-content:center;
  min-width:0;font-size:26px;line-height:32px;font-weight:500;
  color:var(--dsw-alias-label-primary,var(--orch-text))}
.orch-brand-mark{display:block;flex:none;overflow:visible;color:var(--dsw-alias-label-primary,var(--orch-text))}
.orch-brand-title-group{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;
  column-gap:7px;row-gap:4px;min-width:0}
.orch-brand-name{margin:0;font-size:26px;line-height:32px;font-weight:500;
  color:var(--dsw-alias-label-primary,var(--orch-text));white-space:nowrap}
.orch-brand-version{align-self:flex-start;margin-top:2px;padding:1px 7px 0;
  border:.5px solid var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));
  border-radius:999px;background:var(--dsw-alias-state-business-tertiary,#e8efff);
  color:var(--dsw-alias-label-primary-bluish,#123);
  font-family:var(--ds-font-family-code,'SF Mono',ui-monospace,Menlo,monospace);
  font-size:12px;line-height:18px;font-weight:500;white-space:nowrap}
.orch-composer{box-sizing:border-box;position:relative;display:flex;flex-direction:column;gap:12px;
  width:100%;max-width:952px;margin:0 auto;padding-top:8px;border:0;min-width:0;
  --dsw-elevation-stroke-color:var(--dsw-alias-border-l2,var(--orch-border));
  border-radius:var(--dsw-radius-panel,28px);
  background:var(--dsw-specific-input-major,var(--orch-surface));
  box-shadow:var(--dsw-elevation-soft,0 0 0 .5px var(--orch-border),0 4px 16px rgba(16,24,40,.03),0 0 24px rgba(16,24,40,.03));
  font-size:var(--dsh-content-font-size,14px);
  line-height:calc(24px + var(--dsh-content-font-delta,0px))}
.orch-composer textarea{box-sizing:border-box;width:100%;min-height:52px;max-height:336px;resize:none;
  border:0;outline:none;background:transparent;padding:4px 8px 0 14px;
  color:var(--dsw-alias-label-primary,var(--orch-text));
  font:inherit;font-size:inherit;line-height:inherit;
  caret-color:var(--dsw-alias-state-business-primary,var(--orch-accent));
  white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere}
.orch-composer textarea::placeholder{color:var(--dsw-alias-label-caption,var(--orch-text-3));opacity:1}
.orch-composer textarea:disabled{opacity:.6}
.orch-composer-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;
  gap:12px;padding:2px 8px 6px;min-width:0}
.orch-composer-tools{display:flex;align-items:center;gap:12px;min-width:0;flex:1 1 auto}
.orch-composer-hint{min-width:0;font-size:13px;line-height:20px;font-weight:500;
  color:var(--dsw-alias-label-secondary,var(--orch-text-2));
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-attach{display:grid;place-items:center;flex:none;width:28px;height:28px;padding:0;
  border:0;border-radius:999px;background:var(--dsw-specific-selector,color-mix(in srgb,var(--orch-text) 8%,transparent));
  color:var(--dsw-alias-label-primary,var(--orch-text));cursor:pointer;transition:background-color .1s ease}
.orch-attach:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid,color-mix(in srgb,var(--orch-text) 14%,transparent))}
.orch-attach:disabled{opacity:.5;cursor:default}
.orch-attach:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,var(--orch-accent));outline-offset:2px}
.orch-send{display:grid;place-items:center;flex:none;width:34px;height:34px;padding:0;border:0;
  border-radius:999px;background:var(--dsw-alias-button-info-fill,#3964fe);
  color:var(--dsw-alias-label-on-color,#fff);cursor:pointer;transform:translateY(-2px);
  transition:background-color .1s ease}
.orch-send:hover:not(:disabled){background:var(--dsw-alias-button-info-hover,#2f56e8)}
.orch-send:disabled{opacity:.4;cursor:default}
.orch-send:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,var(--orch-accent));outline-offset:2px}
.orch-send-spin{width:14px;height:14px;border-radius:50%;
  border:2px solid var(--dsw-alias-label-on-color,#fff);border-top-color:transparent;
  animation:orch-spin .8s linear infinite}
.orch-composer.is-dropping{box-shadow:inset 0 0 0 1.5px var(--dsw-alias-state-business-primary,#3964fe),
  var(--dsw-elevation-soft,0 0 0 .5px var(--orch-border))}
.orch-file-input{display:none}
.orch-attachments{display:flex;align-items:stretch;gap:10px;min-width:0;
  padding:2px 10px 0;margin-bottom:-6px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none}
.orch-attachments::-webkit-scrollbar{display:none}
.orch-attachment{position:relative;flex:none}
.orch-attachment-image{width:64px;height:64px}
.orch-attachment-thumb{display:block;width:64px;height:64px;object-fit:cover;
  border:.5px solid var(--dsw-alias-border-l2-darkmode-thin,rgba(0,0,0,.1));
  border-radius:var(--dsw-radius-xl,20px);
  background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.04))}
.orch-attachment-file{display:inline-flex;align-items:center;gap:10px;width:240px;height:64px;
  padding:0 12px;box-sizing:border-box;text-align:left;
  border:.5px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));
  border-radius:var(--dsw-radius-lg,16px);
  background:var(--dsw-specific-input-major,transparent)}
.orch-attachment-fileicon{display:inline-flex;flex:none;align-items:center;justify-content:center;
  width:28px;height:28px;color:var(--dsw-alias-label-secondary,var(--orch-text-2))}
.orch-attachment-meta{display:flex;flex:1;flex-direction:column;min-width:0;padding:8px 0}
.orch-attachment-name{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;
  color:var(--dsw-alias-label-primary,var(--orch-text));font-size:14px;font-weight:500;line-height:22px}
.orch-attachment-size{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;
  color:var(--dsw-alias-label-tertiary,var(--orch-text-3));font-size:12px;line-height:15px}
.orch-attachment-remove{position:absolute;top:4px;right:4px;z-index:1;display:grid;place-items:center;
  width:18px;height:18px;padding:0;border:0;border-radius:50%;
  background:var(--dsw-alias-button-contrast-fill,var(--orch-text-2));
  color:var(--dsw-alias-label-primary-inverted,#fff);cursor:pointer;
  opacity:0;transition:opacity .2s ease-in-out}
.orch-attachment-file .orch-attachment-remove{top:6px;right:6px}
.orch-attachment:hover .orch-attachment-remove,
.orch-attachment-remove:focus-visible{opacity:1}
@media (hover:none),(pointer:coarse){.orch-attachment-remove{opacity:1}}
.orch-attachment-file:hover .orch-attachment-name{padding-right:18px}
.orch-attachment-reading{display:inline-flex;align-items:center;gap:8px;flex:none;
  font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,var(--orch-text-3))}
.orch-spinner-sm{width:16px;height:16px;border-width:2px}
@media (max-width:720px){
  .orch-landing{padding:16px}
  .orch-landing-inner{width:100%;gap:24px}
  .orch-composer-hint{white-space:normal}
}
.orch-landing-state{display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center;
  font-size:12.5px;line-height:1.7;color:var(--orch-text-2)}
.orch-landing-state strong{font-size:13px;font-weight:600;color:var(--orch-text)}
.orch-spinner{width:20px;height:20px;border-radius:50%;flex:none;
  border:2px solid color-mix(in srgb,var(--orch-accent) 22%,transparent);border-top-color:var(--orch-accent);
  animation:orch-spin .8s linear infinite}
@keyframes orch-spin{to{transform:rotate(360deg)}}
@media (max-width:720px){
  .orch-landing{padding:24px 16px 48px}
  .orch-brand-name{font-size:27px}
  .orch-brand-mark{width:38px;height:38px}
  .orch-composer-hint{white-space:normal}
}
@media (prefers-reduced-motion:reduce){.orch-spinner,.orch-send-spin{animation:none}}
.orch-panel{position:absolute;right:16px;top:70px;bottom:16px;width:404px;z-index:40;
  display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden;
  background:var(--orch-surface);border:1px solid var(--orch-border);border-radius:14px;
  box-shadow:0 18px 48px rgba(16,24,40,.16);transition:opacity .16s,transform .16s}
.orch-panel.orch-hidden{opacity:0;transform:translateY(8px) scale(.98);pointer-events:none}
.orch-panel.orch-no-selection .orch-cp-tabs{opacity:.35;pointer-events:none}
.orch-panel:focus{outline:none}
.orch-cp-head{display:flex;align-items:flex-start;gap:8px;padding:11px 12px 9px;border-bottom:1px solid var(--orch-border);flex:none}
.orch-cp-head .orch-kindicon{width:24px;height:24px;border-radius:7px;margin-top:0}
.orch-cp-title{flex:1;min-width:0}
.orch-cp-title h3{margin:0;font-size:13px;font-weight:650;line-height:18px;color:var(--orch-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-cp-sub{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px;font-size:10.5px;color:var(--orch-text-3)}
.orch-panel[data-orch-panel='chat'] [data-orch-permission-trigger='hidden']{display:none!important}
.orch-cp-btn{width:24px;height:24px;flex:none;display:flex;align-items:center;justify-content:center;
  border:none;border-radius:6px;background:transparent;color:var(--orch-text-3);cursor:pointer;padding:0}
.orch-cp-btn:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary,#1f1f1f) 6%,transparent);color:var(--orch-text)}
.orch-cp-tabs{display:flex;align-items:center;gap:2px;padding:7px 10px 0;flex:none}
.orch-cptab{font:inherit;font-size:11.5px;line-height:18px;padding:4px 10px;border-radius:6px;border:none;
  background:transparent;color:var(--orch-text-2);cursor:pointer}
.orch-cptab.on{background:var(--orch-slate-soft);color:var(--orch-text);font-weight:600}
.orch-cptab:disabled{cursor:not-allowed}
.orch-cp-chat{flex:1;min-height:0;display:flex;overflow:hidden;background:var(--orch-surface)}
.orch-native-chat{display:flex;width:100%;height:100%;min-width:0;min-height:0}
.orch-cp-body{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overflow-x:clip;padding:12px}
.orch-cp-body::-webkit-scrollbar{width:8px;height:0}
.orch-cp-body::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--dsw-alias-label-primary,#1f1f1f) 14%,transparent);border-radius:8px}
.orch-cp-placeholder{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;
  gap:6px;padding:18px;text-align:center;font-size:12px;line-height:1.65;color:var(--orch-text-2);overflow-wrap:anywhere}
.orch-cp-placeholder strong{font-size:12.5px;font-weight:600;color:var(--orch-text)}
.orch-detail{display:flex;flex-direction:column;gap:14px;min-width:0;max-width:100%;overflow-wrap:anywhere}
/* 用户 2026-12-07：详情内容一律不得超出面板。长命令/路径在任意位置断行，
   并且所有后代都允许收缩（flex/grid 默认 min-width:auto 会被最长单词顶住，
   只把外层设成 overflow-x:hidden 会裁掉文字）。 */
.orch-detail *{min-width:0;max-width:100%}
.orch-detail .orch-sr-only{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0}
.orch-subh{font-size:10.5px;font-weight:650;color:var(--orch-text-3);letter-spacing:.04em}
.orch-dep{display:flex;flex-direction:column;gap:6px}
/* 用户 2026-12-03：每一条依赖单独成卡——上面是节点名，下面是 from→to 走向，视觉上一眼成组；
   同时名称/走向都完整展示（可换行，不省略）。 */
.orch-dep-item{display:flex;flex-direction:column;align-items:flex-start;gap:4px;min-width:0;
  padding:7px 9px;border:1px solid var(--orch-border);border-radius:8px;
  background:color-mix(in srgb,var(--orch-text) 2.5%,var(--orch-surface))}
.orch-dep-item span{min-width:0;max-width:100%;font-size:11.5px;line-height:1.55;font-weight:600;
  color:var(--orch-text);white-space:normal;overflow-wrap:anywhere}
.orch-dep-item code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;max-width:100%;
  white-space:normal;overflow-wrap:anywhere;background:var(--orch-slate-soft);padding:2px 6px;border-radius:4px;color:var(--orch-text-3)}
.orch-kv .v code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;background:var(--orch-slate-soft);padding:1px 5px;border-radius:4px;color:var(--orch-text-2);overflow-wrap:anywhere}
.orch-check .b[data-orch-check="unverified"]{color:var(--orch-text-3)}
.orch-dsec{display:flex;flex-direction:column;gap:6px}
.orch-dsec-h{font-size:10.5px;font-weight:650;color:var(--orch-text-3);letter-spacing:.06em;text-transform:uppercase}
/* 第三层验收：任务历史 / 验收子节点核对项与文档 */
.orch-acc-list{display:flex;flex-direction:column;gap:4px}
.orch-acc-row{display:grid;grid-template-columns:64px 82px minmax(0,1fr);gap:6px;align-items:baseline;
  width:100%;font:inherit;font-size:10.5px;line-height:16px;text-align:left;padding:4px 7px;border-radius:6px;
  border:1px solid transparent;background:var(--orch-slate-soft);color:var(--orch-text-2);cursor:pointer}
.orch-acc-row:hover{background:var(--orch-accent-soft);color:var(--orch-accent)}
.orch-acc-row:focus-visible{outline:2px solid color-mix(in srgb,var(--orch-accent) 45%,transparent);outline-offset:1px}
.orch-acc-row-round{font-weight:650;color:var(--orch-text);font-variant-numeric:tabular-nums;white-space:nowrap}
.orch-acc-row-status{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.orch-acc-row-doc{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px}
/* 用户 2026-12-07：核对项从三列表格改成卡片。
   404 面板里 table-layout:auto 会按「核对项全文」的最大内容宽度分配列宽：
   长命令（一次几百字符、没有空格）把整表撑到 400px 以上横向溢出，
   ID / 结果两列只剩一个字符宽，变成竖排。卡片是一列布局，宽度始终等于面板。 */
.orch-acc-checks{display:flex;flex-direction:column;gap:6px}
.orch-acc-check{display:flex;flex-direction:column;gap:4px;min-width:0;padding:7px 9px;
  border:1px solid var(--orch-border);border-radius:8px;
  background:color-mix(in srgb,var(--orch-text) 2%,var(--orch-surface))}
.orch-acc-check-head{display:flex;align-items:center;gap:6px;min-width:0}
.orch-acc-check-mark{flex:none;font-size:10.5px;font-weight:700;line-height:15px}
.orch-acc-check[data-tone="pass"] .orch-acc-check-mark{color:var(--orch-green)}
.orch-acc-check[data-tone="fail"] .orch-acc-check-mark{color:var(--orch-red)}
.orch-acc-check[data-tone="pending"] .orch-acc-check-mark{color:var(--orch-text-3)}
.orch-acc-check-id{flex:0 1 auto;min-width:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;
  line-height:15px;color:var(--orch-text-3);background:var(--orch-slate-soft);padding:1px 5px;border-radius:4px;
  overflow-wrap:anywhere}
.orch-acc-check-verdict{flex:none;margin-left:auto;font-size:10px;font-weight:600;line-height:15px;color:var(--orch-text-3)}
.orch-acc-check[data-tone="pass"] .orch-acc-check-verdict{color:var(--orch-green)}
.orch-acc-check[data-tone="fail"] .orch-acc-check-verdict{color:var(--orch-red)}
.orch-acc-check-text{min-width:0;max-width:100%;font-size:11px;line-height:1.65;color:var(--orch-text-2);overflow-wrap:anywhere;word-break:break-word}
.orch-acc-check-note{min-width:0;max-width:100%;font-size:10.5px;line-height:1.6;color:var(--orch-text-3);
  padding-left:7px;border-left:2px solid var(--orch-border);overflow-wrap:anywhere;word-break:break-word}
.orch-acc-doc-wrap{display:flex;flex-direction:column;gap:8px}
.orch-acc-doc{max-width:100%;max-height:280px;overflow:auto;margin:0;padding:8px 10px;border:1px solid var(--orch-border);border-radius:8px;
  background:var(--orch-surface);color:var(--orch-text-2);font-size:10.5px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.orch-acc-shots{display:flex;flex-direction:column;gap:6px}
.orch-acc-shots img{display:block;max-width:100%;height:auto;border:1px solid var(--orch-border);border-radius:8px;background:var(--orch-surface)}
.orch-kv{display:grid;grid-template-columns:70px minmax(0,1fr);min-width:0;max-width:100%;gap:6px;font-size:11.5px;line-height:1.6}
.orch-kv .k{color:var(--orch-text-3)}
.orch-kv .v{min-width:0;color:var(--orch-text-2);word-break:break-word}
.orch-check{display:flex;gap:6px;min-width:0;font-size:11.5px;line-height:1.6;color:var(--orch-text-2)}
.orch-check .b{flex:none;color:var(--orch-green)}
/* 验收标准里的核对命令可能是一次几百字符、没有空格的 token；
   文本必须能作为 flex item 收缩并任意断行，否则整行会撑出面板横向滚动条。 */
.orch-check-text{min-width:0;max-width:100%;overflow-wrap:anywhere;word-break:break-word}
.orch-scopelist{display:flex;flex-direction:column;gap:3px}
.orch-scopelist code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;width:fit-content;max-width:100%;
  overflow-wrap:anywhere;background:var(--orch-slate-soft);padding:2px 6px;border-radius:5px;color:var(--orch-text-2)}
/* 用户 2026-12-03：关联需求 tag 可点击（选中 + 画布居中）；意图内容也用 tag 样式。 */
.orch-req-tag{display:flex;align-items:baseline;gap:7px;width:100%;font:inherit;font-size:10.5px;line-height:16px;
  padding:3px 8px;border-radius:6px;border:1px solid transparent;background:var(--orch-slate-soft);
  color:var(--orch-text-2);cursor:pointer;text-align:left;transition:background-color .14s ease,color .14s ease}
.orch-req-id{flex:none;font-weight:650;color:var(--orch-text);font-variant-numeric:tabular-nums}
.orch-req-name{min-width:0;white-space:normal;overflow-wrap:anywhere;line-height:1.5}
.orch-req-tag:hover{background:var(--orch-accent-soft);color:var(--orch-accent)}
.orch-req-tag:hover .orch-req-id{color:var(--orch-accent)}
.orch-req-tag:focus-visible{outline:2px solid color-mix(in srgb,var(--orch-accent) 45%,transparent);outline-offset:1px}
.orch-tag{display:inline-block;max-width:100%;padding:2px 8px;border-radius:6px;background:var(--orch-slate-soft);
  color:var(--orch-text-2);font-size:11.5px;line-height:1.6;overflow-wrap:anywhere}
/* 用户 2026-12-03：会话 id tag 撑满剩余宽度（grid 的 1fr 列）。 */
.orch-session-id{display:block;width:100%;box-sizing:border-box;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 用户 2026-12-03：最近执行按 attempt 分组卡片；失败/摘要完整展示，视觉收敛。 */
.orch-attempts{display:flex;flex-direction:column;gap:8px}
.orch-attempt{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border:1px solid var(--orch-border);
  border-radius:9px;background:var(--orch-surface)}
.orch-attempt-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.orch-attempt-no{font-size:11.5px;font-weight:650;color:var(--orch-text);font-variant-numeric:tabular-nums}
.orch-attempt-trigger{font-size:10px;line-height:16px;padding:0 6px;border-radius:20px;
  background:var(--orch-slate-soft);color:var(--orch-text-3);white-space:nowrap}
.orch-attempt-fail{font-size:11px;line-height:1.55;color:var(--orch-red);overflow-wrap:anywhere;
  background:color-mix(in srgb,var(--orch-red) 8%,transparent);
  border:1px solid color-mix(in srgb,var(--orch-red) 28%,var(--orch-border));border-radius:7px;padding:5px 7px}
.orch-attempt-meta{font-size:10.5px;line-height:1.5;color:var(--orch-text-3)}
.orch-attempt-summary{font-size:11.5px;line-height:1.62;color:var(--orch-text-2);overflow-wrap:anywhere;
  white-space:pre-wrap;background:var(--orch-slate-soft);border-radius:7px;padding:6px 8px}
.orch-attempts-count{font-size:10.5px;color:var(--orch-text-3);text-align:right}
.orch-note{min-width:0;max-width:100%;font-size:11.5px;line-height:1.6;color:var(--orch-text-2);overflow-wrap:anywhere}
/* === 语义按钮（P2.15 统一规范） ===
   删除/驳回/批准等带语义色的按钮：常态「镂空」= 透明底 + 同色描边 + 同色文字；
   hover = 填充同色 + 白字 + 轻投影；active 压深；focus-visible 同色 ring；disabled 降不透明度。
   颜色由 --tone 决定：danger=红、warn=琥珀、success=绿（审批批准用绿、驳回用警告色）。 */
.orch-btn-danger{--tone:var(--orch-red)}
.orch-btn-warn{--tone:var(--orch-amber)}
.orch-btn-success{--tone:var(--orch-green)}
.orch-btn-danger,.orch-btn-warn,.orch-btn-success{background:transparent;
  border-color:color-mix(in srgb,var(--tone) 34%,var(--orch-border));color:var(--tone);
  transition:background-color .14s ease,border-color .14s ease,color .14s ease,box-shadow .14s ease}
.orch-btn-danger:hover,.orch-btn-warn:hover,.orch-btn-success:hover{background:var(--tone);border-color:var(--tone);color:#fff;
  box-shadow:0 2px 6px color-mix(in srgb,var(--tone) 28%,transparent)}
.orch-btn-danger:active,.orch-btn-warn:active,.orch-btn-success:active{
  background:color-mix(in srgb,var(--tone) 86%,#000);border-color:color-mix(in srgb,var(--tone) 86%,#000);color:#fff;box-shadow:none}
.orch-btn-danger:focus-visible,.orch-btn-warn:focus-visible,.orch-btn-success:focus-visible{
  outline:2px solid color-mix(in srgb,var(--tone) 45%,transparent);outline-offset:1px}
.orch-btn-danger:disabled,.orch-btn-warn:disabled,.orch-btn-success:disabled{
  opacity:.55;background:transparent;color:var(--tone);box-shadow:none}
.orch-modal-title{font-size:14px;font-weight:650;color:var(--orch-text);margin-bottom:6px}
/* 删除弹窗：说明与按钮组之间留更大间距（原约 6px → 18px，+200%）。 */
.orch-delete-actions{margin-top:18px}
/* P2.7 修复：待人工/停滞提示在 **light DOM**（悬浮面板）里，必须用 overlay 的 --orch-* tokens；
   之前样式只写在画布 shadow CSS，面板里等于没样式（浏览器默认按钮）。 */
.orch-cp-alert{display:flex;align-items:flex-start;gap:8px;margin:8px 12px 0;padding:8px 10px;border-radius:10px;
  font-size:11px;line-height:1.55;font-weight:400;color:var(--orch-text-2);
  border:1px solid color-mix(in srgb,var(--orch-red) 30%,var(--orch-border));
  background:color-mix(in srgb,var(--orch-red) 7%,var(--orch-card))}
.orch-cp-alert[data-tone="warn"]{border-color:color-mix(in srgb,var(--orch-amber) 32%,var(--orch-border));background:color-mix(in srgb,var(--orch-amber) 9%,var(--orch-card))}
.orch-cp-alert .a-ic{width:14px;height:14px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;
  background:var(--orch-red);color:#fff;font-size:9px;font-weight:800;line-height:1;flex:none;margin-top:1px}
.orch-cp-alert[data-tone="warn"] .a-ic{background:var(--orch-amber)}
.orch-cp-alert .a-text{flex:1;min-width:0}
.orch-cp-alert .a-text b{color:var(--orch-text);font-weight:650}
.orch-cp-alert .a-act{flex:none;align-self:center;border:1px solid color-mix(in srgb,var(--orch-red) 34%,var(--orch-border));
  background:transparent;padding:2px 9px;border-radius:7px;font:inherit;font-size:10.5px;font-weight:650;
  color:var(--orch-red);cursor:pointer;white-space:nowrap;transition:background-color .14s ease,color .14s ease,border-color .14s ease}
.orch-cp-alert .a-act:hover{background:var(--orch-red);border-color:var(--orch-red);color:#fff}
.orch-cp-alert[data-tone="warn"] .a-act{color:var(--orch-amber);border-color:color-mix(in srgb,var(--orch-amber) 34%,var(--orch-border))}
.orch-note code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;background:var(--orch-slate-soft);padding:1px 4px;border-radius:4px}
.orch-approve{display:inline-flex;align-items:center;gap:5px;align-self:flex-start;padding:4px 12px;border-radius:7px;
  border:1px solid var(--orch-border);background:var(--orch-surface);color:var(--orch-text-2);
  font:inherit;font-size:11px;cursor:not-allowed;opacity:.55}
/* P2：计划审批面（详情 tab） */
/* 审批块只保留警告色描边，不加底色（用户要求）；hover/展开时仍只变边框。 */
.orch-approval{display:flex;flex-direction:column;gap:8px;padding:9px 10px;border:1px solid color-mix(in srgb,var(--orch-amber) 48%,var(--orch-border));
  border-radius:9px;background:transparent;transition:border-color .16s ease,background-color .16s ease}
.orch-approval-h{font-size:12px;font-weight:650;color:var(--orch-text)}
.orch-plan-checks{display:flex;flex-direction:column;gap:3px;max-height:150px;overflow:auto}
.orch-plan-check{display:flex;align-items:center;gap:6px;min-width:0;font-size:10.5px;line-height:1.5;color:var(--orch-text-2)}
.orch-plan-check code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;min-width:0;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap;background:var(--orch-surface);padding:1px 5px;border-radius:4px;border:1px solid var(--orch-border)}
.orch-plan-check span{flex:none;font-size:9.5px;color:var(--orch-text-3)}
.orch-plan-wave{display:flex;flex-direction:column;gap:3px}
.orch-plan-wave-item{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:var(--orch-text-2)}
.orch-plan-wave-item code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;color:var(--orch-text-3);
  background:var(--orch-surface);padding:1px 5px;border-radius:4px;border:1px solid var(--orch-border)}
.orch-plan-risk{display:flex;flex-direction:column;gap:2px;font-size:10.5px;line-height:1.5;color:var(--orch-amber)}
/* 风险明细：标签 + 任务名（可点定位）+ 命中原文，人工据此判断 high 风险是否可接受。 */
/* 风险明细：标签语义（会出什么事）+ 每个任务的写入面/影响面/兜底 + 命中原文。 */
.orch-risk-sec{display:flex;flex-direction:column;gap:6px;padding:8px 9px;border:1px solid color-mix(in srgb,var(--orch-amber) 30%,var(--orch-border));border-radius:8px}
.orch-risk-list{display:flex;flex-direction:column;gap:9px}
.orch-risk-group{display:flex;flex-direction:column;gap:4px;padding-top:6px;border-top:1px dashed color-mix(in srgb,var(--orch-border-strong) 60%,transparent)}
.orch-risk-group:first-child{padding-top:0;border-top:0}
.orch-risk-why{display:flex;align-items:flex-start;gap:6px;font-size:11px;line-height:1.55;color:var(--orch-text)}
.orch-risk-verify{font-size:10.5px;line-height:1.55;color:var(--orch-text-3)}
.orch-risk-item[data-orch-risk-context='test'],.orch-risk-item[data-orch-risk-context='doc']{background:transparent;border:1px dashed color-mix(in srgb,var(--orch-border-strong) 55%,transparent)}
.orch-risk-item-head{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}
.orch-risk-context{flex:none;font-size:9px;line-height:15px;padding:0 5px;border-radius:4px;border:1px solid var(--orch-border);color:var(--orch-text-3)}
.orch-risk-context-prod{background:var(--orch-red-soft);border-color:transparent;color:var(--orch-red)}
.orch-risk-item{display:flex;flex-direction:column;gap:2px;padding:5px 7px;border-radius:6px;background:color-mix(in srgb,var(--orch-amber) 5%,transparent)}
.orch-risk-tag{flex:none;font-size:9.5px;line-height:16px;padding:0 6px;border-radius:4px;background:var(--orch-amber-soft);color:var(--orch-amber);white-space:nowrap}
.orch-risk-node{align-self:flex-start;max-width:100%;padding:0;border:0;background:transparent;color:var(--orch-text);font:inherit;font-size:11px;font-weight:600;
  cursor:pointer;text-decoration:underline dotted;text-underline-offset:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-risk-node:hover{color:var(--orch-accent)}
.orch-risk-facts{font-size:10.5px;line-height:1.55;color:var(--orch-text-2);overflow-wrap:anywhere}
.orch-risk-gap{font-size:10.5px;line-height:1.55;color:var(--orch-red);overflow-wrap:anywhere}
.orch-risk-ok{font-size:10.5px;line-height:1.55;color:var(--orch-text-2);overflow-wrap:anywhere}
.orch-risk-cmds{display:flex;flex-direction:column;gap:2px}
.orch-risk-cmd{display:flex;align-items:baseline;gap:5px;font-size:9.5px;line-height:1.5;color:var(--orch-text-3);min-width:0}
.orch-risk-cmd span{flex:none}
.orch-risk-cmd code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;color:var(--orch-text-2);
  background:var(--orch-surface);padding:1px 5px;border-radius:4px;border:1px solid var(--orch-border);overflow-wrap:anywhere}
.orch-risk-hit{font-size:9.5px;line-height:1.5;color:var(--orch-text-3);overflow-wrap:anywhere}
.orch-risk-match{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;color:var(--orch-text-2);
  background:var(--orch-surface);padding:1px 5px;border-radius:4px;border:1px solid var(--orch-border);overflow-wrap:anywhere}
.orch-approval-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px}
.orch-approval-reason{flex:1;min-width:120px;border:1px solid var(--orch-border);border-radius:6px;background:var(--orch-surface);
  color:var(--orch-text);font:inherit;font-size:11px;padding:4px 7px;outline:none}
.orch-approval-reason:focus{border-color:var(--orch-accent)}
.orch-fab{position:absolute;right:16px;bottom:70px;width:46px;height:46px;border-radius:14px;z-index:45;
  display:none;align-items:center;justify-content:center;background:var(--orch-surface);
  border:1px solid var(--orch-border);box-shadow:0 12px 28px rgba(16,24,40,.18);color:var(--orch-accent);cursor:pointer;padding:0}
.orch-fab.show{display:flex}
.orch-fab:hover{box-shadow:0 18px 48px rgba(16,24,40,.2)}
.orch-fab-dot{position:absolute;top:8px;right:9px;width:7px;height:7px;border-radius:50%;background:var(--orch-amber)}
/* v0.5：有待人工节点时 FAB 红点脉冲，收起面板也不漏提醒 */
.orch-fab-dot[data-alert="true"]{background:var(--orch-red);animation:pulse-red 1.6s infinite}
.orch-fab svg{width:20px;height:20px}
/* Task 6d：画布反馈 toast（light DOM）。位置/圆角/阴影/配色取原型 .overlay-notice，
   z-index:120 高于面板(40)/FAB(45)/快捷键浮层抬升的宿主(60)，且用原型字面色板两套。 */
.orch-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:120;
  max-width:min(560px,calc(100% - 40px));padding:7px 13px;border-radius:9px;border:1px solid #d9d9d3;
  background:#ffffff;box-shadow:0 8px 16px rgba(16,24,40,.06),0 24px 48px rgba(16,24,40,.10);
  color:#5f6368;font-size:11.5px;line-height:1.5;text-align:center;pointer-events:none;white-space:normal;
  animation:orch-toast-in .16s ease-out}
.orch-toast[data-theme="dark"]{background:#1f2125;border-color:#3a3e45;color:#a1a7ae;
  box-shadow:0 8px 16px rgba(0,0,0,.4),0 24px 48px rgba(0,0,0,.5)}
@keyframes orch-toast-in{from{opacity:0;transform:translateX(-50%) translateY(6px)}to{opacity:1;transform:translateX(-50%) translateY(0)}}
@media (prefers-reduced-motion:reduce){.orch-panel{transition:none}.orch-toast{animation:none}.orch-modal,.orch-modal-backdrop{animation:none}}
/* ── P2.5 全局项目总览 / 顶栏 ───────────────────────────────────────── */
.orch-head{flex:none;height:46px;display:flex;align-items:center;gap:12px;padding:0 16px;
  /* 侧栏收起时 DSH 会在主面板左上角浮出展开按钮（frame .leadingSeat）。
     头部是 z-index 55 的实心底，会盖住它导致「收起后再也点不开」；
     按宿主契约让出 --dsh-frame-leading-clearance（未收起时为 0）。 */
  margin-left:var(--dsh-frame-leading-clearance,0px);
  border-bottom:1px solid var(--orch-border);background:var(--orch-surface);z-index:55}
.orch-head-back{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border-radius:7px;
  border:1px solid var(--orch-border);background:var(--orch-bg);color:var(--orch-text-2);
  font:inherit;font-size:11px;cursor:pointer;white-space:nowrap}
.orch-head-back:hover{color:var(--orch-text);border-color:var(--orch-border-strong)}
.orch-head-title{min-width:0;flex:1;display:flex;flex-direction:column;gap:1px}
.orch-head-title strong{font-size:13px;font-weight:650;line-height:17px;color:var(--orch-text);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-head-title span{font-size:10.5px;line-height:14px;color:var(--orch-text-3);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-head-actions{flex:none;display:flex;align-items:center;gap:8px}
.orch-head-counts{font-size:10.5px;color:var(--orch-text-3);white-space:nowrap}
/* ── 顶栏子智能体运行监控（用户 2026-12-03）──────────────────────────────
   chip = 总数 + 运行中脉冲点；hover / 点击打开 popover，点行 = 选中节点 + 打开对话。
   .orch-head 的 z-index 抬到 55（高于悬浮面板 40、低于弹窗 60），否则下拉会被面板盖住。 */
.orch-sub-wrap{position:relative;display:flex;flex:none}
.orch-sub-chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:8px;
  border:1px solid var(--orch-border);background:var(--orch-surface);color:var(--orch-text-2);
  font:inherit;font-size:11px;line-height:16px;cursor:pointer;white-space:nowrap;
  transition:background-color .14s ease,border-color .14s ease,color .14s ease,box-shadow .14s ease}
.orch-sub-chip:hover,.orch-sub-chip.is-open{color:var(--orch-text);border-color:var(--orch-border-strong);
  background:color-mix(in srgb,var(--orch-text) 3%,var(--orch-surface))}
.orch-sub-chip:focus-visible{outline:2px solid var(--orch-accent);outline-offset:2px}
.orch-sub-dot{position:relative;width:7px;height:7px;border-radius:50%;flex:none;background:var(--orch-slate)}
.orch-sub-chip.is-live .orch-sub-dot{background:var(--orch-accent)}
.orch-sub-chip.is-live .orch-sub-dot::after{content:'';position:absolute;inset:-3px;border-radius:50%;
  border:1.5px solid color-mix(in srgb,var(--orch-accent) 55%,transparent);animation:orch-sub-ping 1.6s ease-out infinite}
@keyframes orch-sub-ping{0%{transform:scale(.55);opacity:.9}70%{transform:scale(1.55);opacity:0}100%{transform:scale(1.55);opacity:0}}
.orch-sub-label{font-variant-numeric:tabular-nums}
.orch-sub-pop{position:absolute;top:calc(100% + 12px);right:0;z-index:80;width:404px;
  max-width:calc(100vw - 40px);max-height:min(440px,calc(100vh - 140px));display:flex;flex-direction:column;
  overflow:hidden;background:var(--orch-surface);border:1px solid var(--orch-border);border-radius:14px;
  box-shadow:0 18px 48px rgba(16,24,40,.18);animation:orch-sub-in .14s ease-out}
@keyframes orch-sub-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
.orch-sub-pinned{flex:none;max-height:210px;overflow:auto;padding:6px 6px 0}
.orch-sub-pinned::-webkit-scrollbar{width:8px}
.orch-sub-pinned::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--orch-text) 14%,transparent);border-radius:8px}
.orch-sub-body{flex:1;min-height:0;overflow:auto;padding:6px;border-top:1px solid var(--orch-border)}
.orch-sub-body::-webkit-scrollbar{width:8px}
.orch-sub-body::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--orch-text) 14%,transparent);border-radius:8px}
.orch-sub-section{padding:2px 2px 4px}
.orch-sub-section-h{display:flex;align-items:center;justify-content:space-between;
  padding:4px 8px 2px;font-size:10px;font-weight:650;letter-spacing:.05em;color:var(--orch-text-3)}
.orch-sub-count{font-variant-numeric:tabular-nums}
.orch-sub-rows{display:flex;flex-direction:column;gap:1px}
.orch-sub-row{display:flex;align-items:center;gap:9px;width:100%;padding:7px 8px;border:none;border-radius:9px;
  background:transparent;color:var(--orch-text);font:inherit;text-align:left;cursor:pointer;
  transition:background-color .12s ease}
.orch-sub-row:hover,.orch-sub-row:focus-visible{background:var(--orch-slate-soft);outline:none}
.orch-sub-row:focus-visible{box-shadow:inset 0 0 0 1.5px var(--orch-accent)}
.orch-sub-state{width:9px;height:9px;border-radius:50%;flex:none;background:var(--orch-slate)}
.orch-sub-row[data-state='running'] .orch-sub-state{background:var(--orch-accent);box-shadow:0 0 0 3px var(--orch-accent-soft)}
.orch-sub-row[data-state='done'] .orch-sub-state{background:var(--orch-green)}
.orch-sub-row[data-state='failed'] .orch-sub-state,.orch-sub-row[data-state='blocked'] .orch-sub-state{background:var(--orch-red)}
.orch-sub-row[data-state='awaiting-human'] .orch-sub-state{background:var(--orch-red);box-shadow:0 0 0 3px var(--orch-red-soft)}
.orch-sub-row[data-state='stale'] .orch-sub-state{background:var(--orch-amber)}
.orch-sub-main{display:flex;flex-direction:column;gap:1px;flex:1;min-width:0}
.orch-sub-name{font-size:12px;line-height:17px;font-weight:600;color:var(--orch-text);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-sub-meta{display:flex;align-items:center;gap:6px;min-width:0;font-size:10.5px;line-height:14px;color:var(--orch-text-3)}
.orch-sub-kind{flex:none}
.orch-sub-id{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;line-height:13px;
  background:var(--orch-slate-soft);color:var(--orch-text-3);padding:0 5px;border-radius:4px}
.orch-sub-side{display:flex;flex-direction:column;align-items:flex-end;gap:1px;flex:none;
  font-variant-numeric:tabular-nums;text-align:right}
.orch-sub-time{font-size:10.5px;line-height:15px;color:var(--orch-text-2);white-space:nowrap}
.orch-sub-status{font-size:9.5px;line-height:13px;color:var(--orch-text-3);white-space:nowrap}
.orch-sub-row[data-state='running'] .orch-sub-status{color:var(--orch-accent)}
.orch-sub-row[data-state='done'] .orch-sub-status{color:var(--orch-green)}
.orch-sub-row[data-state='failed'] .orch-sub-status,.orch-sub-row[data-state='blocked'] .orch-sub-status{color:var(--orch-red)}
.orch-sub-row[data-state='awaiting-human'] .orch-sub-status{color:var(--orch-red)}
.orch-sub-row[data-state='stale'] .orch-sub-status{color:var(--orch-amber)}
.orch-sub-go{flex:none;padding-left:2px;color:var(--orch-text-3);font-size:15px;line-height:1}
.orch-sub-none{padding:4px 8px 6px;font-size:11px;color:var(--orch-text-3)}
.orch-sub-foot{flex:none;padding:7px 14px;border-top:1px solid var(--orch-border);
  background:var(--orch-surface);font-size:10px;line-height:14px;color:var(--orch-text-3);border-radius:0 0 13px 13px}
@media (prefers-reduced-motion:reduce){
  .orch-sub-pop{animation:none}
  .orch-sub-chip.is-live .orch-sub-dot::after{animation:none;opacity:.35}
}
.orch-body{position:relative;flex:1 1 auto;min-height:0;display:flex;flex-direction:column}
.orch-body .orch-panel{top:64px;bottom:16px}
/* FAB 保持基类 right:16px / bottom:70px（原型 .chatfab 同款）：画布右下角 zoombar 占
   16px 底距 + 36px 高，FAB 再下移到 20px 会直接压住缩放的「适应画面」按钮（用户反馈重叠）。
   这里不要再加 .orch-body .orch-fab 的 bottom 覆盖；要改位置请同时确认 zoombar 顶边（52px）。 */
.orch-hub{position:relative;flex:1 1 auto;min-height:0;overflow:auto;padding:22px 28px 48px;display:flex;flex-direction:column;gap:20px}
/* 弹窗层级最高（60）：高于右侧悬浮面板（40）与画布控件，遮罩同时压暗面板。 */
.orch-modal-backdrop{position:absolute;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(15,23,42,.38)}
.orch-modal{width:440px;max-width:100%;background:var(--orch-card,#fff);border:1px solid var(--orch-border,#e5e7eb);border-radius:14px;box-shadow:0 24px 60px rgba(15,23,42,.24);padding:18px 20px;
  animation:orch-modal-in .16s ease-out}
@keyframes orch-modal-in{from{opacity:0;transform:translateY(6px) scale(.985)}to{opacity:1;transform:none}}
@keyframes orch-backdrop-in{from{opacity:0}to{opacity:1}}
.orch-modal-backdrop{animation:orch-backdrop-in .14s ease-out}
.orch-modal .orch-create{background:transparent;border:0;box-shadow:none;padding:0}
.orch-modal .orch-create-title{font-size:15px}
/* 面板内文件预览：面板模式下宿主的右侧栏没有在屏会话，聊天里的文件链接落到这里。 */
.orch-file-modal{width:min(920px,100%);height:min(78vh,760px);max-height:100%;display:flex;flex-direction:column;
  padding:0;overflow:hidden}
.orch-file-head{display:flex;align-items:center;gap:10px;padding:11px 14px;border-bottom:1px solid var(--orch-border);min-width:0}
.orch-file-title{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto}
.orch-file-title strong{font-size:13px;font-weight:650;line-height:18px;color:var(--orch-text);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-file-path{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;line-height:15px;
  color:var(--orch-text-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-file-meta{flex:none;font-size:10.5px;color:var(--orch-text-3);white-space:nowrap;font-variant-numeric:tabular-nums}
.orch-file-body{flex:1 1 auto;min-height:0;overflow:auto;background:var(--orch-surface)}
.orch-file-placeholder{display:flex;align-items:center;justify-content:center;height:100%;padding:24px;
  color:var(--orch-text-3);font-size:12px;line-height:18px;text-align:center;white-space:pre-wrap;word-break:break-word}
.orch-file-placeholder[data-tone="danger"]{color:var(--orch-red)}
.orch-file-image{display:block;max-width:100%;margin:0 auto;padding:14px}
.orch-file-code{margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;line-height:18px}
.orch-file-line{display:flex;gap:10px;padding:0 12px;min-width:0}
.orch-file-line[data-target="true"]{background:var(--orch-amber-soft)}
.orch-file-line .ln{flex:none;min-width:40px;text-align:right;color:var(--orch-text-3);user-select:none;
  font-variant-numeric:tabular-nums}
.orch-file-line .lc{flex:1 1 auto;min-width:0;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;
  color:var(--orch-text)}
.orch-file-note{padding:6px 14px;border-top:1px solid var(--orch-border);font-size:10.5px;line-height:16px;
  color:var(--orch-text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.orch-hub::-webkit-scrollbar{width:9px}
.orch-hub::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--orch-text) 16%,transparent);border-radius:9px}
.orch-hub-lead{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;flex-wrap:wrap}
.orch-hub-lead-text h2{margin:0;font-size:19px;line-height:26px;font-weight:680;letter-spacing:-.01em;color:var(--orch-text)}
.orch-hub-lead-text p{margin:3px 0 0;font-size:12px;line-height:18px;color:var(--orch-text-2)}
.orch-hub-actions{display:flex;align-items:center;gap:8px}
.orch-empty-actions{display:flex;align-items:center;gap:8px;margin-top:5px}
.orch-btn-primary{background:var(--orch-accent);border-color:var(--orch-accent);
  /* 深色主题 brand-primary 是近白色，按钮文字必须用主题的反色 token，不能写死 #fff。 */
  color:var(--dsw-alias-label-primary-foreground,#fff)}
.orch-btn-primary:hover{filter:brightness(1.04);color:var(--dsw-alias-label-primary-foreground,#fff);border-color:var(--orch-accent)}
/* 禁用态用主题 dimmed 底 + 次级文字，避免深色下「白底白字」/浅色下灰到看不清。 */
.orch-btn-primary:disabled{opacity:1;background:var(--dsw-alias-button-primary-dimmed,var(--orch-border));
  border-color:transparent;color:var(--orch-text-2);filter:none}
.orch-create{display:flex;flex-direction:column;gap:12px;padding:16px;border:1px solid var(--orch-border);
  border-radius:12px;background:var(--orch-surface);box-shadow:0 6px 20px rgba(16,24,40,.05);max-width:620px}
.orch-create-title{font-size:13px;font-weight:650;color:var(--orch-text)}
.orch-field{display:flex;flex-direction:column;gap:5px}
.orch-field label{font-size:10.5px;font-weight:600;color:var(--orch-text-3)}
.orch-field input,.orch-field select{height:30px;border:1px solid var(--orch-border);border-radius:7px;
  background:var(--orch-bg);color:var(--orch-text);font:inherit;font-size:12px;padding:0 9px;outline:none;min-width:0}
.orch-field input:focus,.orch-field select:focus{border-color:var(--orch-accent)}
.orch-field-hint{font-size:10.5px;line-height:1.5;color:var(--orch-text-3)}
.orch-settings{display:flex;flex-direction:column;gap:8px;margin-top:2px;padding-top:10px;border-top:1px solid var(--orch-border)}
.orch-settings-title{font-size:11px;font-weight:650;color:var(--orch-text-3);letter-spacing:.02em}
.orch-check{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:1.45;color:var(--orch-text-2);cursor:pointer}
.orch-check input{margin:2px 0 0;accent-color:var(--orch-accent)}
.orch-check strong{display:block;font-size:12px;font-weight:600;color:var(--orch-text)}
.orch-check small{display:block;font-size:11px;line-height:1.5;color:var(--orch-text-3)}
.orch-advanced{border-top:1px dashed var(--orch-border);padding-top:8px}
.orch-advanced summary{cursor:pointer;font-size:11.5px;font-weight:600;color:var(--orch-text-3);user-select:none}
.orch-advanced summary:hover{color:var(--orch-text)}
.orch-advanced[open] summary{margin-bottom:8px}
.orch-advanced .orch-field textarea{min-height:62px;padding:7px 9px;border:1px solid var(--orch-border);border-radius:7px;background:var(--orch-bg);color:var(--orch-text);font:inherit;font-size:11.5px;line-height:1.5;resize:vertical;outline:none}
.orch-advanced .orch-field textarea:focus{border-color:var(--orch-accent)}
.orch-threshold-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.orch-threshold{display:flex;flex-direction:column;gap:4px;font-size:10.5px;color:var(--orch-text-3)}
.orch-threshold input{height:28px;border:1px solid var(--orch-border);border-radius:7px;background:var(--orch-bg);color:var(--orch-text);font:inherit;font-size:11.5px;padding:0 8px;outline:none;min-width:0}
.orch-threshold input:focus{border-color:var(--orch-accent)}
.orch-settings-modal{width:560px}
.orch-create-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.orch-form-error{font-size:11.5px;line-height:1.6;color:var(--orch-red);padding:6px 8px;border-radius:6px;
  background:var(--orch-red-soft);overflow-wrap:anywhere}
.orch-hub-state{flex:1;min-height:280px;display:flex;flex-direction:column;align-items:center;justify-content:center;
  gap:8px;padding:40px 24px;text-align:center;font-size:12px;line-height:1.7;color:var(--orch-text-2);
  border:1px dashed var(--orch-border);border-radius:12px;background:color-mix(in srgb,var(--orch-surface) 55%,transparent)}
.orch-hub-state strong{font-size:13.5px;font-weight:650;color:var(--orch-text)}
.orch-workspace-group{display:flex;flex-direction:column;gap:9px}
.orch-workspace-head{display:flex;align-items:baseline;gap:9px;min-width:0}
.orch-workspace-head strong{font-size:12px;font-weight:650;color:var(--orch-text);white-space:nowrap}
.orch-workspace-head code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;
  color:var(--orch-text-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.orch-project-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:10px}
.orch-project-card{position:relative;border-radius:11px;border:1px solid var(--orch-border);background:var(--orch-surface);
  color:var(--orch-text);min-width:0;transition:border-color .14s,box-shadow .14s,transform .14s}
.orch-project-card:hover{border-color:var(--orch-border-strong);box-shadow:0 8px 22px rgba(16,24,40,.07);transform:translateY(-1px)}
.orch-project-open{position:absolute;inset:0;z-index:0;border:0;border-radius:inherit;background:transparent;cursor:pointer;padding:0}
.orch-project-open:focus-visible{outline:2px solid var(--orch-accent);outline-offset:-2px}
.orch-project-content{position:relative;z-index:1;pointer-events:none;display:flex;flex-direction:column;gap:8px;min-width:0;padding:13px 14px}
.orch-project-top{display:flex;align-items:center;gap:10px;min-width:0}
.orch-project-top strong{flex:1 1 auto;min-width:0;font-size:13px;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-project-delete{pointer-events:auto;position:relative;z-index:2;display:inline-flex;flex:0 0 auto;align-items:center;justify-content:center;
  width:24px;height:24px;padding:0;border-radius:7px;opacity:.55}
.orch-project-delete:hover,.orch-project-delete:focus-visible{opacity:1}
.orch-project-stats{display:flex;align-items:center;gap:13px;font-size:10.5px;color:var(--orch-text-3);white-space:nowrap;flex-wrap:wrap}
.orch-project-stats b{font-size:13px;font-weight:650;color:var(--orch-text-2);font-variant-numeric:tabular-nums;margin-right:3px}
.orch-project-stats .is-alert b{color:var(--orch-amber)}
.orch-project-progress{display:flex;align-items:center;gap:8px;font-size:10.5px;color:var(--orch-text-3)}
.orch-project-progress .bar{flex:1;height:4px;border-radius:999px;
  background:color-mix(in srgb,var(--orch-text) 12%,transparent);overflow:hidden}
.orch-project-progress .bar i{display:block;height:100%;background:var(--orch-green,#4caf7d);border-radius:999px}
.orch-project-progress .pct{font-variant-numeric:tabular-nums;white-space:nowrap}
.orch-project-progress .hint{opacity:.7}
.orch-project-progress .is-alert{color:var(--orch-amber)}
.orch-project-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:8px;
  border-top:1px solid var(--orch-border);font-size:10px;color:var(--orch-text-3);white-space:nowrap}
`

    return {
      // 只依赖画布必需的服务；`uiSession` 可能晚就绪，用 ctx.inject 等它（官方 ui-subagent 同款）。
      inject: ['slots', 'sessions'],
      apply(ctx) {
        sessions = ctx.get('sessions')

        // 全局编排台：节点会话没有可嵌入的 on-screen driver 时，用宿主的
        // `uiWorkspace.openSession(childSessionId)` 把它作为普通对话打开。
        ctx.inject(['uiWorkspace'], (scope) => scope.effect(() => {
          uiWorkspaceService = scope.uiWorkspace
          return () => { uiWorkspaceService = undefined }
        }, 'orchestrator: uiWorkspace reference'))

        ctx.inject(['uiSession'], (scope) => scope.effect(() => {
          uiSessionService = scope.uiSession
          return () => { uiSessionService = undefined }
        }, 'orchestrator: uiSession reference'))

        // 宿主 `theme` 服务（原型「主题」按钮走它的唯一写入口 setTheme；不可用时画布兜底并给提示）。
        ctx.inject(['theme'], (scope) => scope.effect(() => {
          themeService = scope.theme === undefined ? null : scope.theme
          canvasThemeOverride = null
          const dispose = typeof scope.on === 'function' ? scope.on('theme/change', notifyHostTheme) : undefined
          notifyHostTheme()
          return () => {
            if (typeof dispose === 'function') dispose()
            themeService = null
            notifyHostTheme()
          }
        }, 'orchestrator: ui theme reference'))

        // 宿主 `layout` 服务：「返回对话」/Esc 顶层要 `layout.selectPanel(null)` 回 conversation。
        // 可能晚就绪（与 uiSession/theme 同款），用 ctx.inject 等它。
        ctx.inject(['layout'], (scope) => scope.effect(() => {
          layoutService = scope.layout
          return () => { layoutService = null }
        }, 'orchestrator: layout service'))

        // 面板模式的文件链接：宿主 `sidebarRight.openResource()` 在「主列被 main 面板占用」时
        // 没有在屏会话，写路径必抛 `sidebarRight: no session surface is mounted`。这里包一层，
        // 只把那一条错误转成面板内预览（见 100-panel.js 的 installFilePreviewBridge）。
        ctx.inject(['sidebarRight'], (scope) => scope.effect(() => filePreviewBridge.install(scope.sidebarRight),
          'orchestrator: sidebar file preview bridge'))

        // Task 7 i18n：`ctx.locale.register('orchestrator', { zh, en })`。locale 服务可能晚就绪，
        // 用 ctx.inject 等它；注册后 `t()` 走宿主 bind（fallback 链由宿主负责），未就绪时用内联
        // 字典兜底（默认中文）。字典注册/语言切换都会 notifyLocaleChanged() → React 重渲染 +
        // 画布引擎 refresh()（节点 aria-label / 折叠按钮 / 静态 AX 标签跟着切语言）。
        ctx.inject(['locale'], (scope) => scope.effect(() => {
          localeService = scope.locale === undefined ? null : scope.locale
          localeTranslate = null
          let disposeDictionaries
          if (localeService !== null && typeof localeService.register === 'function') {
            try {
              disposeDictionaries = localeService.register(ORCH_LOCALE_NS, {
                zh: ORCH_DICT_ZH,
                en: ORCH_DICT_EN,
              })
            } catch (error) {
              // 重复 apply / 热更新：命名空间已注册过，沿用现有字典（不让宿主启动失败）。
              pushDiagError('locale-register', error)
            }
            if (typeof localeService.bind === 'function') {
              try { localeTranslate = localeService.bind(ORCH_LOCALE_NS) } catch (error) { pushDiagError('locale-bind', error) }
            }
          }
          const disposeChange = typeof scope.on === 'function'
            ? scope.on('locale/change', () => { notifyLocaleChanged() })
            : undefined
          notifyLocaleChanged()
          return () => {
            if (typeof disposeChange === 'function') disposeChange()
            if (typeof disposeDictionaries === 'function') {
              try { disposeDictionaries() } catch { /* 已释放就忽略 */ }
            }
            localeService = null
            localeTranslate = null
            notifyLocaleChanged()
          }
        }, 'orchestrator: locale dictionaries'))

        // 1) `main` 主面板（keyed，key = PANEL_KEY）。面板是否挂载由 shell 的 main 槽选中
        //    决定：点侧栏「编排台」行 → `ctx.layout.selectPanel('orchestrator')`。
        //    `children` 声明是这个 entry 被注入 `SessionProvider` 的唯一前提：
        //    `scoped-slots.tsx` 的 standardKit 只在 entry.children 里出现非 root 作用域时才注入
        //    SessionProvider；声明 children 即注入 renderSlot；renderFactorySlot 对所有 entry
        //    都注入。该子槽只为注入而声明，不在 UI 里渲染（面板直接 renderFactorySlot）。
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_KEY,
          children: { [ANCHOR_SLOT]: { kind: 'single', scope: 'session' } },
        }, (mainProps) => h(MainPanelBoundary, null,
          h(MainPanelRoot, { ...mainProps, sessions })))), 'orchestrator: main panel')

        // 2) 侧栏面板行（`sidebar.panellist`，id 与 main key 同名）：shell 渲染行按钮 +
        //    调 `selectPanel(id)`；行文字取 options.label，图标取这里注册的组件
        //    （`{ size, active }`）。order 11 = 紧跟「自动化任务」（schedules，order 10）。
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ROW.id,
          order: PANEL_ROW.order,
          label: () => PANEL_ROW.label,
        }, (iconProps) => h(OrchestratorPanelIcon, iconProps))), 'orchestrator: sidebar panel row')

        // 3) 显式调试开关（验收专用）：只有 `localStorage['orch:debug'] === '1'` 时才挂
        //    `window.orchestratorDebug.perf(count)`（200 节点合成 fixture，不落库；传 0 清除）。
        //    默认不存在任何 window.__orch* 入口，生产调试面只有下面的 `window.orchestratorUI`。
        if (DEBUG_ENABLED) {
          window.orchestratorDebug = {
            perf: (count) => (perfRunner === null
              ? Promise.resolve({ ok: false, reason: 'main-panel-not-mounted' })
              : perfRunner(count)),
          }
        }

        // 4) DX 契约（spec §11.16 / 计划 Task 7，版本 0.4.0）：`window.orchestratorUI`。
        //    只读快照 + 明确动作；未知 id/服务缺席返回 {ok:false, code}；不暴露完整会话 id。
        //    这是唯一的 window 调试入口（P0/U5 的 `__orchP1`/`__orchP0`/`__orchU5` 已删除）。
        const orchestratorUI = createOrchestratorUI({
          state: () => panelDiagnosticState(),
          panel: () => panelDiagnosticSnapshot(),
          surface: () => ({
            surface: PANEL_SURFACE,
            open: panelStore.state.overlayOpen === true,
            entry: 'sidebar.panellist',
            panelKey: PANEL_KEY,
          }),
          openPanel: () => {
            if (panelStore.state.overlayOpen !== true
              && layoutService !== null && typeof layoutService.selectPanel === 'function') {
              try { layoutService.selectPanel(PANEL_KEY) } catch (error) { pushDiagError('layout', error) }
            }
            dispatchPanel({ type: 'expand' })
            return { ok: true }
          },
          minimizePanel: () => {
            dispatchPanel({ type: 'collapse' })
            return { ok: true }
          },
          closeOverlay: () => exitToConversation(),
          backToConversation: () => exitToConversation(),
          select: (nodeId, tab, options) => {
            const engine = canvasEngine
            if (engine === null || engine === undefined || typeof engine.select !== 'function') {
              return { ok: false, code: 'unavailable' }
            }
            return engine.select(nodeId, tab, options)
          },
          clearSelection: () => {
            const engine = canvasEngine
            if (engine !== null && engine !== undefined && typeof engine.clearSelection === 'function') {
              return engine.clearSelection()
            }
            dispatchPanel({ type: 'deselect' })
            return { ok: true }
          },
          selected: () => panelStore.state.selectedNodeId,
          nodes: () => {
            const engine = canvasEngine
            if (engine === null || engine === undefined || typeof engine.getNodes !== 'function') return []
            try {
              return engine.getNodes()
            } catch (error) {
              pushDiagError('nodes', error)
              return []
            }
          },
          nodeState: (id) => {
            const engine = canvasEngine
            if (engine === null || engine === undefined || typeof engine.getNodeState !== 'function') return null
            try {
              return engine.getNodeState(id)
            } catch (error) {
              pushDiagError('node-state', error)
              return null
            }
          },
          view: () => (canvasEngine !== null && canvasEngine !== undefined && typeof canvasEngine.getView === 'function'
            ? canvasEngine.getView()
            : null),
          measure: () => measureCanvasCards(),
          theme: (mode) => setHostThemeMode(mode),
          fit: () => {
            const engine = canvasEngine
            if (engine === null || engine === undefined || typeof engine.fit !== 'function') return false
            return engine.fit() !== false
          },
          focus: () => {
            const engine = canvasEngine
            if (engine === null || engine === undefined || typeof engine.focus !== 'function') return false
            engine.focus()
            return true
          },
          initialView: () => {
            const engine = canvasEngine
            if (engine === null || engine === undefined || typeof engine.initialView !== 'function') return false
            return engine.initialView() !== false
          },
        })
        window.orchestratorUI = orchestratorUI
      },
    }
  },
})
