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
