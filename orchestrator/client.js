/**
 * 编排台 client 半边 —— P1 Task 6g：编排台是侧栏一级面板（main panel），不再是全屏覆盖层。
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
 *     的 `returnToConversation` 内联副本）。
 *
 * 画布数据流：
 *   - `POST /api/orchestrator/project { sessionId, action:'list' }` → 取第一个项目；
 *     无项目时显示空态（提示让 agent 用 `orch_project` 创建）；
 *   - `GET  /api/orchestrator/state?sessionId=&projectId=` → project/nodes/edges；
 *   - `adaptCanvasGraph`（shared `src/shared/canvas-data.js` 的逐字内联副本）把 host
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
 * 面板行为（状态机副本见 `src/shared/panel-state.js`，client 内联同款 reducer）：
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
 * `dsh-client-ui-permission-presets` 的 `PermissionSelect`），并在面板头部放一个**不可点**
 * 的静态 chip「权限：工作区内修改（编排台固定）」（`data-orch-permission="pinned"`）。
 * 识别谓词见 `src/shared/permission-ui.js`（client 内联同款）。
 *
 * 诊断：`window.__orchP1 = { state(), panel(), canvas(), dispatch(action),
 * backToConversation(), errors[], perf(count) }`。只暴露布尔/名称/节点 id 前缀，
 * 不打印会话 id（不写 console、不落盘）。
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
    /** 侧栏一级面板契约（内联 `src/shared/panel-surface.js`；改契约时两处同步）。 */
    const PANEL_SURFACE = 'main.panel'
    /** `main` 槽的 key，同时是 `sidebar.panellist` 行的 id（shell 点击行时按同名 id 选面板）。 */
    const PANEL_KEY = 'orchestrator'
    /** 侧栏面板行元数据：`order` 11 = 紧跟「自动化任务」（schedules，order 10）。 */
    const PANEL_ROW = Object.freeze({ id: PANEL_KEY, order: 11, label: '编排台' })
    /** 只为拿 `SessionProvider` 注入而声明的 session 作用域子槽（不渲染）。 */
    const ANCHOR_SLOT = 'orchestrator.anchor'

    /**
     * 回到 conversation 面板（内联 `src/shared/panel-surface.js#returnToConversation`）。
     * `layout` 服务不可用时返回 false 而不抛错（早期加载 / 可选服务缺席不打断面板渲染）。
     *
     * @param {{selectPanel?: (id: string | null) => void} | null | undefined} layout `ctx.layout`
     * @returns {boolean} 是否真的把 main 槽切回 conversation
     */
    function returnToConversation(layout) {
      if (layout === null || layout === undefined || typeof layout.selectPanel !== 'function') return false
      layout.selectPanel(null)
      return true
    }

    /** Task 4 已注册的只读路由（全部走官方 `connection.fetch` 通道）。 */
    const API = {
      project: '/api/orchestrator/project',
      state: '/api/orchestrator/state',
      sessionOpen: '/api/orchestrator/session/open',
    }
    /** 列表/状态读取的 client 超时；`session/open` 要等宿主首轮（≤90s），用更长的。 */
    const REQUEST_TIMEOUT_MS = 20_000
    const OPEN_TIMEOUT_MS = 150_000

    // ───────────────────────── 节点元数据（照原型 KIND/TONE/STATUS）─────────────────────────
    // 颜色全部映射到 `--dsw-alias-*` 真 token（见 CSS 里的 --orch-* 变量）；原型字面值只作 fallback。
    const KIND_META = Object.freeze({
      project: { label: '项目', icon: 'folder', tone: 'slate' },
      phase: { label: '阶段', icon: 'flag', tone: 'slate' },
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

    const STATUS_META = Object.freeze({
      draft: { label: '草稿', tone: 'slate' },
      ready: { label: '就绪', tone: 'accent' },
      running: { label: '运行中', tone: 'accent' },
      'awaiting-human': { label: '待审批', tone: 'amber' },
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

    // ───────────────────────── 权限选择器识别（内联 `src/shared/permission-ui.js`）─────────────────────────
    // 原生 Chat composer 的 `conversation.input.permission` 槽由宿主
    // `dsh-client-ui-permission-presets` 的 `PermissionSelect` 渲染，触发器是
    // `button[aria-label={t('mode', { name })}]`；对编排台创建的子会话该切换不生效
    //（权限在创建时 pin 成 workspace-write），所以面板里必须隐藏，避免「看着可点却没效果」。
    // 关键字来自宿主 `permission.access` 的 8 个 locale `mode` 文案 + 権限/权限 兜底；
    // 改关键字时与 shared 模块同步（client 不能相对 require）。
    const PERMISSION_TRIGGER_KEYWORDS = Object.freeze([
      '访问模式',
      'access mode',
      'アクセスモード',
      'modo de acceso',
      "mode d'accès",
      'zugriffsmodus',
      'режим доступа',
      '権限',
      '权限',
    ])

    /** true = 该 `aria-label` 属于权限选择器，面板内要隐藏（对应 shared `isPermissionTriggerLabel`）。 */
    function isPermissionTriggerLabelInlined(label) {
      if (typeof label !== 'string') return false
      const normalized = label.trim().toLowerCase().replaceAll('\u2019', "'")
      if (normalized === '') return false
      return PERMISSION_TRIGGER_KEYWORDS.some(keyword => normalized.includes(keyword))
    }

    // ───────────────────────── 面板状态机（内联 `src/shared/panel-state.js`）─────────────────────────
    // client 运行在浏览器模块加载器里，拿不到仓库相对 import，所以这份 reducer 是内联副本；
    // `orchestrator/test/panel-state.test.js` 跑的是 shared 模块。改规则时两处必须同步。
    const PANEL_INITIAL_STATE = Object.freeze({
      overlayOpen: false,
      selectedNodeId: null,
      open: false,
      collapsed: false,
      /** 无选中时空态面板被「关闭」隐藏（Task 6e）；`select` / 重进主面板恢复。 */
      emptyHidden: false,
      tab: 'chat',
    })

    /** 与 `src/shared/panel-state.js#reducePanel` 同款（无变化的分支返回原对象）。 */
    function reducePanelInlined(state, action) {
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
          // 无选中且面板已收起时是 no-op（保持快照稳定）；否则清空选中并关闭面板。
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
     * 与 `src/shared/panel-state.js#derivePanelVisibility` 同款：
     * 面板隐藏 / 可见 / FAB 可见只由状态派生，不在 React 里散落第二套条件。
     * 头部唯一「关闭」= 缩小到 FAB：面板隐藏就显示 FAB（空态面板也一样，不要求有选中）。
     */
    function derivePanelVisibilityInlined(state) {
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
      const next = reducePanelInlined(panelStore.state, action)
      if (next === panelStore.state) return panelStore.state
      panelStore.state = next
      for (const listener of [...panelStore.listeners]) listener()
      return next
    }

    function usePanelState() {
      return React.useSyncExternalStore(subscribePanel, getPanelSnapshot, getPanelSnapshot)
    }

    // ───────────────────────── 诊断（`window.__orchP1`）─────────────────────────
    // 只放调试用的静态状态：不含会话 id、不写 console、不落盘。
    const diag = {
      errors: [],
      dataPhase: 'idle',
      nodeCount: 0,
      projectName: null,
      driverKnown: false,
      chatPhase: 'idle',
      hasReference: false,
      permissionTriggersHidden: 0,
      /** 画布静态快照（卡数/依赖边数/tier/测量轮次/运行态/最近提示），只给 `window.__orchP1.canvas()` 调试。 */
      canvas: { nodes: 0, dependsEdges: 0, tier: 'normal', cards: 0, runState: 'live', lastNotice: '' },
      /** 最近一次 React toast 文案（验证「点击有可见反馈」用）。 */
      lastNotice: '',
      /** 最近一次「实测高收敛」的快照（tier + nodeId→卡片高），只给 `__orchP1.perf` 用。 */
      measuredCards: null,
    }

    /** `window.__orchP1.perf(count)` 的实现（由 MainPanelRoot 挂载；Task 8 清理调试入口时删除）。 */
    let perfRunner = null
    /** 当前挂载的画布引擎（`__orchP1.canvas()` 读实时运行态/最近提示；空态时为 null）。 */
    let canvasEngine = null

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
        pushDiagError('layout', 'layout.selectPanel 不可用：编排台主面板已关闭，但没能切回 conversation')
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
          ? { ok: false, code: 'timeout', message: `编排台请求超时（${Math.round(timeoutMs / 1000)}s）` }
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

    // ───────────────────────── 画布数据适配（内联 `src/shared/canvas-data.js`）─────────────────────────
    // client 运行在浏览器模块加载器里，拿不到仓库相对 import，所以适配函数在这里**逐字内联**
    //（仅缩进不同；`orchestrator/test/client-drift.test.js` 归一化空白后逐函数比对）。
    // 改规则时先改 shared，再原样同步这里，然后跑 `node --test test/*.test.js`。
    function canvasStatusOf(status) {
      switch (status) {
        case 'ready': return 'ready'
        case 'running': return 'running'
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
        case 'running': return '运行中'
        case 'blocked': return '受阻'
        case 'failed': return '失败'
        case 'awaiting-human': return '待审批'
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
     * 把 host 节点/边适配成原型画布节点数组（保持 `order` 稳定排序，子节点顺序可复现）。
     *
     * @param {{nodes?: Array<object>, edges?: Array<object>}} graph host `state` 数据
     * @returns {Array<object>} 原型节点形状
     */
    function adaptCanvasNodes({ nodes, edges } = {}) {
      const list = Array.isArray(nodes) ? nodes : []
      const edgeList = Array.isArray(edges) ? edges : []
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
        return {
          id: node.id,
          parent,
          kind: typeof node.kind === 'string' ? node.kind : 'api',
          title: typeof node.name === 'string' ? node.name : node.id,
          status: canvasStatusOf(node.status),
          statusText: canvasStatusText(node.status),
          intent: typeof node.intent === 'string' ? node.intent : '',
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

    /**
     * 项目卡统计（完成 / 运行中 / 待审批）：只统计叶子（无子节点的节点），
     * 待审批 = 带 gate/human 徽章且仍在草稿/过期档的节点。
     *
     * @param {Array<object>} nodes 已适配的原型节点（也接受 host 节点，字段同名即可）
     * @returns {{total: number, leaves: number, done: number, running: number, gates: number}}
     */
    function canvasProjectSummary(nodes) {
      const list = Array.isArray(nodes) ? nodes : []
      const parents = new Set()
      for (const node of list) {
        if (node !== null && typeof node === 'object' && node.parent !== null && node.parent !== undefined) parents.add(node.parent)
      }
      let leaves = 0
      let done = 0
      let running = 0
      let gates = 0
      for (const node of list) {
        if (node === null || typeof node !== 'object') continue
        if (!parents.has(node.id)) {
          leaves += 1
          if (node.status === 'done') done += 1
          if (node.status === 'running') running += 1
        }
        const badges = Array.isArray(node.badges) ? node.badges : []
        if ((badges.includes('gate') || badges.includes('human')) && (node.status === 'draft' || node.status === 'stale')) gates += 1
      }
      return { total: list.length, leaves, done, running, gates }
    }

    /**
     * 一次性适配 project + 节点（画布引擎的 `data` 入参）。
     *
     * @param {{project?: {id?: string, name?: string}|null, nodes?: Array<object>, edges?: Array<object>}} graph
     * @returns {{project: {id: string, name: string}|null, nodes: Array<object>, summary: object}}
     */
    function adaptCanvasGraph({ project, nodes, edges } = {}) {
      const adaptedNodes = adaptCanvasNodes({ nodes, edges })
      const adaptedProject = project === null || project === undefined
        ? null
        : {
          id: typeof project.id === 'string' ? project.id : '',
          name: typeof project.name === 'string' ? project.name : '',
        }
      return { project: adaptedProject, nodes: adaptedNodes, summary: canvasProjectSummary(adaptedNodes) }
    }

    /**
     * 画布运行态（P1 占位）状态机 —— shared `src/shared/canvas-run-state.js` 的逐字内联副本。
     * 原型项目卡的暂停/停止在 P1 没有执行引擎：至少让 modechip 与 toast 有可见状态变化。
     */
    function nextCanvasRunState(state, action) {
      const current = state === 'paused' || state === 'stopped' ? state : 'live'
      const liveChip = { label: '只读', tone: '', title: 'P1 只读：暂无执行引擎，暂停/停止为状态占位' }
      const pausedChip = { label: '已暂停', tone: 'warn', title: '已暂停（P1 占位状态，P2 接入执行引擎后生效）' }
      const stoppedChip = { label: '已停止', tone: 'danger', title: '已停止（P1 占位状态，P2 接入执行引擎后生效）' }
      const resumedNotice = '已恢复：P1 只读状态（暂无执行引擎，P2 接入后生效）'
      if (action === 'pause') {
        if (current === 'paused') {
          return { state: 'live', changed: true, modechip: liveChip, notice: resumedNotice }
        }
        return {
          state: 'paused',
          changed: true,
          modechip: pausedChip,
          notice: '已暂停：P1 只读占位（暂无执行引擎，P2 接入后生效）',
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
          notice: '已停止：P1 只读占位（暂无执行引擎，P2 接入后生效）',
        }
      }
      return {
        state: current,
        changed: false,
        modechip: current === 'paused' ? pausedChip : current === 'stopped' ? stoppedChip : liveChip,
        notice: '',
      }
    }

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
    function PanelChatBody({ parentSessionId, childSessionId, sessions: sessionsService, SessionProvider, renderFactorySlot }) {
      const [held, setHeld] = React.useState({ key: null, reference: null })
      const [error, setError] = React.useState(null)
      const [retainNonce, setRetainNonce] = React.useState(0)
      const retainKey = `${parentSessionId}\u0000${childSessionId}`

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
          // target 必须是 SubagentAddress：宿主刚建的子会话未必已进 client 列表/子代理目录，
          // 裸 SessionId 会被 resolveTarget 以 `unknown session` 拒绝。
          reference = sessionsService.retain({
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
      }, [parentSessionId, childSessionId, retainKey, sessionsService, retainNonce])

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

    /** 详情 tab（Task 7 的占位）：name/kind/status/acceptance/scope + 禁用的审批按钮。 */
    function NodeDetail({ node, nodes }) {
      if (node === null) return h(PanelPlaceholder, { title: '未选择节点', detail: '点击画布上的节点卡片。' })
      const meta = kindMeta(node.kind)
      const status = statusMeta(node.status)
      const level = nodeLevel(nodes, node)
      const acceptance = Array.isArray(node.acceptance) ? node.acceptance : []
      const scope = Array.isArray(node.scope) ? node.scope : []
      const section = (title, children) => h('div', { className: 'orch-dsec' },
        h('div', { className: 'orch-dsec-h' }, title),
        children)
      return h('div', { className: 'orch-detail', 'data-orch-detail': 'placeholder' },
        section('概览', h('div', { className: 'orch-kv' },
          h('span', { className: 'k' }, '名称'), h('span', { className: 'v' }, node.name),
          h('span', { className: 'k' }, '类型'), h('span', { className: 'v' }, `${meta.label}（${node.kind}）`),
          h('span', { className: 'k' }, '状态'), h('span', { className: 'v' }, status.label),
          h('span', { className: 'k' }, '执行者'), h('span', { className: 'v' }, node.executor === '' || node.executor === undefined ? 'worker' : node.executor),
          h('span', { className: 'k' }, '层级'), h('span', { className: 'v' }, `L${String(level)}`))),
        node.intent === undefined || node.intent === '' ? null : section('目标', h('div', { className: 'orch-note' }, node.intent)),
        section('验收', acceptance.length === 0
          ? h('div', { className: 'orch-note' }, '未设置验收要点。')
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            acceptance.map((item, index) => h('div', { className: 'orch-check', key: index },
              h('span', { className: 'b' }, '✓'),
              h('span', null, item))))),
        section('写范围', scope.length === 0
          ? h('div', { className: 'orch-note' }, '未设置涉及文件/范围。')
          : h('div', { className: 'orch-scopelist' },
            scope.map((item, index) => h('code', { key: index }, item)))),
        section('审批', h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          h('div', { className: 'orch-note' }, '统一审批点（计划 / 门禁 / 影响审批）。P1 只读占位，P2 接 ', h('code', null, 'sys:plan-approval'), '。'),
          h('button', {
            type: 'button',
            className: 'orch-approve',
            'data-approval': 'placeholder',
            disabled: true,
            title: 'P1 占位：审批流未实现',
          }, '批准计划（占位）'))))
    }

    /**
     * 悬浮对话面板（原型 `.chatpanel`）。收起/关闭都只加隐藏 class；区别是关闭会把
     * 「对话」tab 体 unmount（→ release），收起保持 mounted。
     */
    function ChatPanel(props) {
      const {
        panel, panelHidden, selectedNode, nodes, target, opening, error,
        sessions: sessionsService, SessionProvider, renderFactorySlot, panelRef,
        onSetTab, onCollapse, onOpenChat,
      } = props
      const noSelection = panel.selectedNodeId === null
      const meta = selectedNode === null ? DEFAULT_KIND_META : kindMeta(selectedNode.kind)
      const status = selectedNode === null ? null : statusMeta(selectedNode.status)
      const level = selectedNode === null ? 1 : nodeLevel(nodes, selectedNode)
      const title = selectedNode === null ? '未选择节点' : selectedNode.name
      const subline = selectedNode === null
        ? '编排台 · 画布'
        : `${meta.label} · L${String(level)} · ${selectedNode.executor === '' || selectedNode.executor === undefined ? 'worker' : selectedNode.executor}`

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
      // 对子会话无效（权限由编排台 pin），命中 `isPermissionTriggerLabelInlined` 的
      // `button[aria-label]` 一律隐藏并打标记；聊天内容异步渲染，用 MutationObserver 跟进。
      React.useEffect(() => {
        const root = panelRef === null || panelRef === undefined ? null : panelRef.current
        if (root === null) return undefined
        const applyHiding = () => {
          for (const node of root.querySelectorAll('button[aria-label]')) {
            const label = node.getAttribute('aria-label')
            if (!isPermissionTriggerLabelInlined(label)) continue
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

      const tabButton = (tab, label) => h('button', {
        type: 'button',
        role: 'tab',
        className: `orch-cptab${panel.tab === tab ? ' on' : ''}`,
        'data-tab': tab,
        'aria-selected': panel.tab === tab ? 'true' : 'false',
        disabled: noSelection,
        onClick: () => { if (!noSelection) onSetTab(tab) },
      }, label)

      // 「对话」tab 体：open 时始终 mounted（切到详情 tab 也保持 mounted，不 release）；
      // 头部「关闭」= collapse 时 `open` 仍为 true，因此对话体保持 mounted（只加隐藏 class）
      // ——release 只发生在换节点 / 退出主面板（unmount）。
      let chatBody = null
      if (!noSelection && panel.open) {
        let inner
        if (opening === panel.selectedNodeId) {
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
          inner = h(PanelPlaceholder, {
            title: '这个节点还没有打开对话',
            detail: '点「打开节点会话」在面板里与节点子代理对话（原生 DSH Chat）。',
          })
          inner = h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, flex: 1, justifyContent: 'center' } },
            inner,
            h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'open-chat',
              onClick: () => { onOpenChat() },
            }, svgIcon('chat', 13), '打开节点会话'))
        }
        chatBody = h('div', {
          className: 'orch-cp-chat',
          style: { display: panel.tab === 'chat' ? 'flex' : 'none' },
        }, inner)
      }

      const detailBody = !noSelection && panel.open && panel.tab === 'detail'
        ? h('div', { className: 'orch-cp-body' }, h(NodeDetail, { node: selectedNode, nodes }))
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
        'aria-label': '节点对话面板',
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
            status === null
              ? null
              : h('span', {
                className: `orch-chip orch-chip-${status.tone}`,
                'data-orch-status': selectedNode.status,
              }, status.label),
            h('span', {
              className: 'orch-cp-perm',
              'data-orch-permission': 'pinned',
              title: '节点子会话权限由编排台创建时固定为 workspace-write，面板内不可切换',
            }, '权限：工作区内修改（编排台固定）'))),
        h('span', {
          className: 'orch-cp-badge',
          'data-native-chat': 'true',
          title: '面板「对话」tab 由宿主原生 DSH Chat 渲染：消息/输入/流式/工具行全部宿主负责',
        }, '原生 Chat'),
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
      h('div', { className: 'orch-cp-tabs', role: 'tablist', 'aria-label': '节点面板' },
        tabButton('chat', '对话'),
        tabButton('detail', '详情'),
        h('span', { style: { flex: 1 } }),
        h('span', { className: 'orch-cp-hint' }, '原生 DSH 对话 · 本节点')),
      noSelection
        ? h('div', { className: 'orch-cp-body' },
          h(PanelPlaceholder, {
            title: '未选择节点',
            detail: '点击画布上的节点卡片查看详情；点卡片上的「对话」在右侧打开该节点的原生 DSH 对话。',
          }))
        : chatBody,
      detailBody)
    }

    /** 收起/关闭后出现的 FAB（原型 `.chatfab`）。 */
    function ChatFab({ visible, expanded, buttonRef, onExpand }) {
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
      h('span', { className: 'orch-fab-dot', 'aria-hidden': 'true' }))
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
     *   - 标记：`#viewport/#world/#worldInside/#edges/#guides/#nodes` + project-card（含 ?）+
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
.colguide{position:absolute;width:0;border-left:1px dashed var(--border);pointer-events:none}
.collabel{position:absolute;font-size:11px;font-weight:600;letter-spacing:.1em;color:var(--text-3);pointer-events:none;
  text-transform:uppercase;padding:3px 8px;border-radius:6px;background:color-mix(in srgb,var(--bg-canvas) 82%,transparent);backdrop-filter:blur(4px)}
.node{position:absolute;width:268px;background:var(--card);border:1px solid var(--border);border-radius:12px;
  box-shadow:var(--shadow-card);cursor:default;user-select:none;overflow:visible;
  transition:box-shadow .16s,border-color .16s,opacity .18s,outline-color .16s}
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
.metric{font-size:10px;line-height:17px;padding:0 6px;border-radius:5px;background:var(--slate-soft);color:var(--text-2);white-space:nowrap;font-variant-numeric:tabular-nums}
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
.node.s-draft{border-style:dashed;background:transparent}
.node.s-draft .dot{background:transparent;box-shadow:inset 0 0 0 1.5px var(--text-3)}
.node.sel{outline:2.5px solid var(--accent);outline-offset:2px;border-color:transparent}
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
.project-card{left:16px;top:14px;display:flex;flex-direction:column;gap:8px;padding:11px 12px;background:var(--card);
  border:1px solid var(--border);border-radius:12px;box-shadow:var(--shadow-float);min-width:274px}
.project-card .line1{display:flex;align-items:center;gap:7px}
.project-card .pname{font-size:13px;font-weight:650;color:var(--text)}
.modechip{font-size:10px;padding:1px 7px;border-radius:20px;background:var(--accent-soft);color:var(--accent);font-weight:600;display:flex;align-items:center;gap:4px}
.modechip .live{width:5px;height:5px;border-radius:50%;background:var(--accent);animation:pulse 1.8s infinite}
/* Task 6d：暂停/停止的可见状态（原型没有这两个状态，扩自同一套状态色板）。 */
.modechip.warn{background:var(--amber-soft);color:var(--amber)}
.modechip.warn .live{background:var(--amber);animation:none}
.modechip.danger{background:var(--red-soft);color:var(--red)}
.modechip.danger .live{background:var(--red);animation:none}
.project-card .line2{display:flex;align-items:center;gap:7px;font-size:10.5px;color:var(--text-2);flex-wrap:wrap}
.project-card .line2 b{color:var(--text);font-weight:650;font-variant-numeric:tabular-nums}
.project-card .line3{display:flex;gap:6px;flex-wrap:wrap}
.tbtn{display:flex;align-items:center;gap:4px;font-size:11px;padding:3px 10px;border-radius:7px;border:1px solid var(--border);background:var(--card);color:var(--text-2);white-space:nowrap}
.tbtn:hover{background:rgba(0,0,0,.04)}
:host([data-theme="dark"]) .tbtn:hover{background:rgba(255,255,255,.06)}
.tbtn.warn{background:var(--amber-solid);border-color:var(--amber-solid);color:#fff;font-weight:600}
.tbtn.warn:hover{filter:brightness(1.08);background:var(--amber-solid)}
.tbtn.danger{background:var(--red-solid);border-color:var(--red-solid);color:#fff;font-weight:600}
.tbtn.danger:hover{filter:brightness(1.08);background:var(--red-solid)}
.tbtn.primary{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
.tbtn.primary:hover{filter:brightness(1.05)}
.topbar-right{right:16px;top:14px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;max-width:calc(100% - 340px)}
.search{display:flex;align-items:center;gap:6px;padding:5px 9px;background:var(--card);border:1px solid var(--border);border-radius:9px;box-shadow:var(--shadow-float)}
.search input{border:0;outline:0;background:transparent;font-size:11.5px;color:var(--text);width:146px;font-family:inherit}
.search input::placeholder{color:var(--text-3)}
.search svg{width:12px;height:12px;color:var(--text-3)}
.filters{display:flex;gap:2px;padding:3px;background:var(--card);border:1px solid var(--border);border-radius:9px;box-shadow:var(--shadow-float)}
.fchip{font-size:10.5px;padding:3px 8px;border-radius:6px;color:var(--text-2)}
.fchip.on{background:var(--accent-soft);color:var(--accent);font-weight:600}
.iconbtn{width:28px;height:28px;border-radius:8px;border:1px solid var(--border);background:var(--card);color:var(--text-2);
  display:flex;align-items:center;justify-content:center;box-shadow:var(--shadow-float)}
.iconbtn svg{width:14px;height:14px}
.iconbtn:hover{background:rgba(0,0,0,.04)}
:host([data-theme="dark"]) .iconbtn:hover{background:rgba(255,255,255,.06)}
.iconbtn.on{background:var(--accent-soft);border-color:transparent;color:var(--accent)}
.toolgroup{display:flex;gap:4px;align-items:center;padding:3px;background:var(--card);border:1px solid var(--border);border-radius:10px;box-shadow:var(--shadow-float)}
.toolgroup .iconbtn{box-shadow:none;border-color:transparent;width:24px;height:24px}
.zoombar{right:16px;bottom:16px;display:flex;align-items:center;gap:2px;padding:3px;background:var(--card);
  border:1px solid var(--border);border-radius:9px;box-shadow:var(--shadow-float)}
.zoombar .z{font-size:10.5px;color:var(--text-2);padding:0 6px;min-width:40px;text-align:center;font-variant-numeric:tabular-nums}
.legend{left:16px;bottom:16px;display:flex;align-items:center;gap:10px;font-size:10px;color:var(--text-2);
  padding:5px 10px;background:color-mix(in srgb,var(--card) 90%,transparent);border:1px solid var(--border);border-radius:9px;backdrop-filter:blur(6px);flex-wrap:wrap;max-width:400px}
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
.overlay-exit{display:flex;align-items:center;gap:4px;font-size:11px;padding:4px 10px;border-radius:8px;border:1px solid var(--border);
  background:var(--card);color:var(--text-2);box-shadow:var(--shadow-float);white-space:nowrap}
.overlay-exit svg{width:12px;height:12px}
.overlay-exit:hover{color:var(--text);border-color:var(--border-strong)}
#nodes.measuring .node .actions{display:flex}
#world[data-zoom-tier="small"] .node{padding:9px 11px}
#world[data-zoom-tier="small"] .node .intent, #world[data-zoom-tier="small"] .node .meta, #world[data-zoom-tier="small"] .node .metrics, #world[data-zoom-tier="small"] .node .progress{display:none}
#world[data-zoom-tier="small"] .node .dot{width:10px;height:10px;margin-top:3px;border-radius:50%}
#world[data-zoom-tier="small"] .node.s-blocked .dot{border-radius:2px;transform:rotate(45deg)}
#world[data-zoom-tier="small"] .node.s-stale .dot{border-radius:0;clip-path:polygon(50% 0,100% 100%,0 100%)}
#world[data-zoom-tier="small"] .node.s-done .dot{border-radius:50%}
#world[data-zoom-tier="small"] .node .badge{width:8px;height:8px;min-width:8px;padding:0;border-radius:50%;font-size:0;line-height:0;color:transparent;overflow:hidden}
#world[data-zoom-tier="small"] .badge.lock{background:var(--violet)}
#world[data-zoom-tier="small"] .badge.gate{background:var(--amber)}
#world[data-zoom-tier="small"] .badge.human,#world[data-zoom-tier="small"] .badge.muted{background:var(--slate)}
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
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}`

    const PROTOTYPE_CANVAS_STAGE = `<div class="stage" id="stage" data-surface="canvas" data-orch-stage="canvas">
  <div id="viewport">
    <div id="world"><div id="worldInside">
      <svg id="edges"></svg>
      <div id="guides"></div>
      <div id="nodes"></div>
    </div></div>
  </div>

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
    <button class="overlay-exit" data-action="close-overlay" title="返回对话：回到原生会话（Esc）"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M13 8H3M7 4 3 8l4 4"/></svg>返回对话</button>
  </div>

  <!-- 左下：小地图 + 图例 -->
  <div class="float minimap" id="minimap" role="group" aria-label="画布小地图：点击或拖动导航" title="小地图：点击/拖动导航"><div id="mmNodes"></div><div class="mm-view" id="mmView"></div></div>
  <div class="float legend">
    <span><i style="background:var(--accent)"></i>运行中</span>
    <span><i style="background:transparent;box-shadow:inset 0 0 0 1.5px var(--text-3)"></i>就绪</span>
    <span><i style="background:var(--green)"></i>完成</span>
    <span><i style="background:var(--amber)"></i>过期</span>
    <span><i style="background:var(--red)"></i>受阻</span>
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

  <!-- 右键菜单 / 快捷键浮层 / 覆盖层提示（原型 v0.4 标记原样） -->
  <div class="menu" id="ctxMenu" style="display:none"></div>
  <div class="shortcuts" id="shortcuts">
    <div class="sc-card">
      <h4>画布快捷键与节点状态</h4>
      <div class="sc-row"><span>平移画布</span><span><kbd>拖动空白</kbd> / <kbd>滚轮</kbd></span></div>
      <div class="sc-row"><span>缩放</span><span><kbd>⌘/Ctrl</kbd> + <kbd>滚轮</kbd> / <kbd>+</kbd> <kbd>-</kbd></span></div>
      <div class="sc-row"><span>适应画面</span><kbd>0</kbd></div>
      <div class="sc-row"><span>居中选中节点</span><kbd>F</kbd></div>
      <div class="sc-row"><span>展开 / 折叠</span><kbd>E</kbd></div>
      <div class="sc-row"><span>搜索</span><kbd>/</kbd></div>
      <div class="sc-row"><span>打开 / 收起对话面板</span><kbd>O</kbd></div>
      <div class="sc-row"><span>取消选中 → 收起面板</span><kbd>Esc</kbd></div>
      <div class="sc-row"><span>关闭覆盖层（回原生会话）</span><span><kbd>Esc</kbd> / 工具栏「返回对话」</span></div>
      <div class="sc-row"><span>显示本快捷键</span><kbd>?</kbd></div>
      <div class="sc-row"><span>双击节点</span><span>直接打开对话</span></div>
      <div class="sc-row"><span>右键节点 / 空白</span><span>上下文菜单</span></div>
      <div class="sc-row"><span>点击画布空白</span><span>取消选中与关联高亮</span></div>
      <h4 style="margin:14px 0 2px;font-size:12.5px">节点六态</h4>
      <div class="states">
        <div class="state"><div class="demo-card"><span class="t">会员资料接口</span><span class="m">接口 · 运行中</span><span class="d"></span></div><span class="cap">默认</span></div>
        <div class="state"><div class="demo-card hover"><span class="t">会员资料接口</span><span class="m">接口 · 运行中</span><span class="d"></span><span class="demo-acts">对话 详情</span></div><span class="cap">悬停</span></div>
        <div class="state"><div class="demo-card active"><span class="t">会员资料接口</span><span class="m">接口 · 运行中</span><span class="d"></span></div><span class="cap">按下</span></div>
        <div class="state"><div class="demo-card disabled"><span class="t">会员删除接口</span><span class="m">接口 · 禁用</span><span class="d"></span></div><span class="cap">禁用</span></div>
        <div class="state"><div class="demo-card loading"><span class="t">积分规则接口</span><span class="m">接口 · 加载中</span><span class="d"></span></div><span class="cap">加载</span></div>
        <div class="state"><div class="demo-card focused"><span class="t">会员资料接口</span><span class="m">接口 · 已聚焦</span><span class="d"></span></div><span class="cap">聚焦</span></div>
      </div>
      <div style="text-align:right;margin-top:12px"><button class="tbtn" id="scClose">知道了</button></div>
    </div>
  </div>
  <div class="overlay-notice" id="overlayNotice" role="status" aria-live="polite"></div>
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
     * @param {(diag: object) => void} [options.onDiag] 画布诊断快照（`__orchP1.canvas`）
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
      const guidesEl = q('#guides')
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
      // 快捷键浮层要盖住 light DOM 里的 React 面板（原型 z-index:95 > 面板 40）：
      // 打开时把整个画布宿主抬到面板之上，关闭后恢复（CSS 里 `.orch-canvas-host{z-index:0}`）。
      const hostElement = host

      // 原型冻结常量（NW/GAPX/GAPY/OX/OY/LEAF_H/CONT_H）。
      const NW = 268
      const GAPX = 84
      const GAPY = 26
      const OX = 9000
      const OY = 7000
      const LEAF_H = 136
      const CONT_H = 124
      const ZOOM_MIN = 0.2
      const ZOOM_MAX = 1.8

      let nodes = []
      let byId = Object.create(null)
      let roots = []
      let project = null
      let selected = null
      let panelVisible = true
      /** 运行态（P1 占位）：live / paused / stopped，见 shared `canvas-run-state.js`。 */
      let runState = 'live'
      let offsets = new Map()
      let collapsed = new Set()
      let filterMode = 'all'
      let query = ''
      let showDeps = true
      let showGrid = true
      let view = { x: 0, y: 0, k: 1 }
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

      // ── 数据（原型 NODES 的替代：host state 经 adaptCanvasNodes 适配）──
      const childrenOf = (id) => nodes.filter(node => node.parent === id)
      const isContainer = (node) => childrenOf(node.id).length > 0

      function statusLabel(node) {
        return node.statusText === undefined || node.statusText === null || node.statusText === ''
          ? '就绪'
          : String(node.statusText)
      }

      function renderStats() {
        if (projNameEl !== null) {
          projNameEl.textContent = project === null || project === undefined || project.name === undefined
            ? '未选择项目'
            : String(project.name)
        }
        if (projStatsEl === null) return
        const stats = canvasProjectSummary(nodes)
        projStatsEl.innerHTML = `<span><b>${String(stats.done)}</b>/${String(stats.leaves)} 完成</span>`
          + '<span>·</span>'
          + `<span><b>${String(stats.running)}</b> 运行中</span>`
          + '<span>·</span>'
          + `<span><b>${String(stats.gates)}</b> 待审批</span>`
      }

      // ── 布局（原型 computeLayout：列 = 树深，横向步长 352，叶子纵向 gap 26）──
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
        // 与原型 leafMetrics 逐字对齐：验收/文件/上游是 `class="metric"`，只有「尝试」带 tone
        // （原型 `class="metric ${n.attempts.startsWith('0')?'':'warn'}"`，空 tone 会留一个尾空格）。
        return items.map((item) => item.label === '尝试'
          ? `<span class="metric ${item.tone}">${escapeCanvasHtml(item.label)} <b>${escapeCanvasHtml(item.value)}</b></span>`
          : `<span class="metric">${escapeCanvasHtml(item.label)} <b>${escapeCanvasHtml(item.value)}</b></span>`).join('')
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
        const down = downCount(node.id)
        if (down > 0) metrics.push(`<span class="metric">下游 <b>${String(down)}</b></span>`)
        return metrics.join('')
      }

      function badgesHTML(node) {
        const badges = node.badges === undefined || node.badges === null ? [] : node.badges
        return badges.map((badge) => {
          if (badge === 'frozen') return '<span class="badge lock" title="契约已冻结">契约冻结</span>'
          if (badge === 'gate') return '<span class="badge gate" title="需要人工门禁">门禁</span>'
          if (badge === 'human') return '<span class="badge human" title="只能由人推进">人工</span>'
          if (badge === 'wait') return '<span class="badge muted" title="等待依赖就绪">依赖未就绪</span>'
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

      function nodeHTML(node) {
        const kind = KIND[node.kind] || KIND_FALLBACK
        const tone = TONE[kind.tone] || TONE.slate
        const container = isContainer(node)
        const height = ownH.get(node.id) || (container ? CONT_H : LEAF_H)
        const [done, total] = container ? leafProgress(node.id) : [0, 0]
        const progress = container
          ? `<div class="progress"><div class="bar"><i style="width:${total ? String(Math.round(done / total * 100)) : '0'}%"></i></div><span class="num">${String(done)}/${String(total)}</span></div>`
          : ''
        // 原型 disabled/loading 两个演示态的 class / data-* / 动作行映射（与 shared 同款纯函数）。
        const presentation = canvasCardPresentation(node)
        const actions = presentation.showActions
          ? `<div class="actions">
        <button class="act" data-act="chat" data-action="chat" data-id="${escapeCanvasHtml(node.id)}">${iconHtml('file')}对话</button>
        <button class="act" data-act="detail" data-action="detail" data-id="${escapeCanvasHtml(node.id)}">${iconHtml('eye')}详情</button>
      </div>`
          : ''
        const title = escapeCanvasHtml(node.title)
        const intent = escapeCanvasHtml(node.intent)
        const exec = node.exec === undefined || node.exec === null || node.exec === '' ? '未指定' : String(node.exec)
        const label = statusLabel(node)
        return `<div class="node s-${escapeCanvasHtml(presentation.statusClass)}${presentation.isDisabled ? ' is-disabled' : ''}${presentation.isLoading ? ' is-loading' : ''}"
    data-id="${escapeCanvasHtml(node.id)}" data-node-id="${escapeCanvasHtml(node.id)}" data-kind="${escapeCanvasHtml(node.kind)}" data-status="${escapeCanvasHtml(presentation.dataStatus)}" data-state="${escapeCanvasHtml(presentation.dataState)}" data-selected="false" data-rel=""
    role="button" aria-label="${title} · ${escapeCanvasHtml(kind.label)} · ${escapeCanvasHtml(label)}" aria-pressed="false"
    tabindex="0"${presentation.isDisabled ? ' aria-disabled="true"' : ''} style="height:${String(height)}px">
    <div class="body">
    <div class="row1">
      <span class="kindicon" style="background:${tone.bg};color:${tone.fg}">${iconHtml(kind.icon)}</span>
      <div class="tt">
        <div class="title">${title}</div>
        <div class="intent">${intent}</div>
      </div>
      <span class="dot"></span>
    </div>
    <div class="meta"><span>${escapeCanvasHtml(kind.label)}</span><span class="sp">·</span><span>${escapeCanvasHtml(exec)}</span><span class="sp">·</span><span>${escapeCanvasHtml(label)}</span></div>
    ${progress}
    <div class="metrics">${container ? containerMetrics(node) : leafMetrics(node)}</div>
    <div class="foot"><div class="badges">${badgesHTML(node)}</div>${actions}</div>
    </div>
    ${container ? `<button class="collapse" data-collapse="${escapeCanvasHtml(node.id)}" aria-expanded="${collapsed.has(node.id) ? 'false' : 'true'}" aria-label="${collapsed.has(node.id) ? '展开' : '折叠'} ${title} 子树（${String(countDesc(node.id))} 个节点）" title="${collapsed.has(node.id) ? '展开 ' + String(countDesc(node.id)) + ' 个节点' : '折叠'}">${collapsed.has(node.id) ? '+' + String(countDesc(node.id)) : '−'}</button>` : ''}
  </div>`
      }

      // ── 渲染（原型 render：布局 → 卡片 → 参考线 → 边 → 选中 → 小地图 → 过滤 → 量高）──
      function render() {
        if (destroyed) return
        renderPass = renderPass === undefined ? 1 : renderPass
        computeLayout()
        const visible = visibleNodes()
        const visibleSet = new Set(visible.map(node => node.id))
        nodesEl.innerHTML = visible.map(nodeHTML).join('')
        for (const element of nodesEl.children) {
          const point = pos.get(element.dataset.id)
          if (point === undefined) continue
          element.style.left = `${String(point.x)}px`
          element.style.top = `${String(point.y)}px`
        }
        // 层级参考线（原型：项目 / 阶段 / 泳道 / 任务 四列）
        const depths = [0, 1, 2, 3]
        const depthNames = ['项目', '阶段', '泳道', '任务']
        let minY = 1e9
        let maxY = -1e9
        for (const node of visible) {
          const point = pos.get(node.id)
          if (point === undefined) continue
          minY = Math.min(minY, point.y)
          maxY = Math.max(maxY, point.y + (ownH.get(node.id) || LEAF_H))
        }
        const guideX = (depth) => OX + depth * (NW + GAPX) - GAPX / 2
        guidesEl.innerHTML = minY === 1e9
          ? ''
          : depths.map((depth, index) => `<div class="colguide" style="left:${String(guideX(depth))}px;top:${String(minY - 58)}px;height:${String(maxY - minY + 70)}px"></div>`
            + `<div class="collabel" style="left:${String(guideX(depth) + 8)}px;top:${String(minY - 84)}px">${depthNames[index]}</div>`).join('')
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
          render()
          return
        }
        renderPass = 1
        if (world.dataset.zoomTier !== 'small') measuredCards = { tier: world.dataset.zoomTier === undefined ? 'normal' : world.dataset.zoomTier, heights: Object.fromEntries(cardH) }
        if (typeof opts.onDiag === 'function') {
          let dependsEdges = 0
          for (const node of nodes) dependsEdges += (node.deps === undefined ? 0 : node.deps.length)
          opts.onDiag({
            nodes: visible.length,
            dependsEdges,
            tier: world.dataset.zoomTier === undefined ? 'normal' : world.dataset.zoomTier,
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
            element.setAttribute('aria-pressed', 'false')
            element.setAttribute('data-state', element.classList.contains('is-disabled')
              ? 'disabled'
              : element.classList.contains('is-loading') ? 'loading' : 'default')
          }
          for (const edge of edgesEl.querySelectorAll('.edge[data-edge]')) paintEdge(edge, false, false, false)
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
          element.setAttribute('aria-pressed', isSel ? 'true' : 'false')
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
      }

      function applyFilter() {
        const active = filterMode !== 'all' || query !== ''
        for (const element of nodesEl.children) {
          const node = byId[element.dataset.id]
          if (node === undefined) continue
          let ok = true
          if (filterMode === 'running') ok = node.status === 'running'
          if (filterMode === 'ready') ok = node.status === 'ready'
          if (filterMode === 'blocked') ok = node.status === 'blocked' || node.status === 'stale'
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
        const tier = view.k < 0.5 ? 'small' : 'normal'
        if (world.dataset.zoomTier !== tier) {
          world.dataset.zoomTier = tier
          cardH.clear() // 低缩放隐藏正文，基准高回退；拉回后重新量
          render()
        }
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
        applyView()
        hasFit = true
        return true
      }

      /**
       * 原型 `initialView`（首屏视图，与 `fitAll` 不同）：k 在 0.45–0.85 之间、
       * 左缘固定 24px、纵向把选中节点（无选中时取第一个根节点）居中。
       */
      function initialView() {
        const bounds = treeBounds()
        if (bounds.minX === 1e9) return false
        const rect = viewportRect()
        if (rect.width < 80 || rect.height < 80) return false
        const availW = rect.width - 24 - (panelVisible ? 430 : 24)
        const k = Math.min(0.85, Math.max(0.45, availW / (bounds.maxX - bounds.minX)))
        const focusId = selected !== null && pos.get(selected) !== undefined
          ? selected
          : (roots.length === 0 ? null : roots[0].id)
        const point = focusId === null ? null : pos.get(focusId)
        const height = focusId === null ? LEAF_H : (ownH.get(focusId) || LEAF_H)
        view.k = k
        view.x = 24 - bounds.minX * k
        view.y = rect.height * 0.5 - ((point === null ? 0 : point.y) + height / 2) * k
        applyView()
        hasFit = true
        return true
      }

      function focusSelected() {
        if (selected === null) return
        const point = pos.get(selected)
        if (point === undefined) return
        const rect = viewportRect()
        const k = Math.max(view.k, 0.85)
        const availW = rect.width - 24 - (panelVisible ? 430 : 24)
        view.k = k
        view.x = 24 + (availW - NW * k) / 2 - point.x * k
        view.y = rect.height / 2 - (point.y + ownH.get(selected) / 2) * k
        applyView()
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
          const color = node.status === 'running' ? 'var(--accent)'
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
      function select(id, tab) {
        if (id === null || id === undefined || byId[id] === undefined) return { ok: false, code: 'not-found' }
        selected = id
        renderSelection()
        const element = nodeElement(id)
        if (element !== null && element.getAttribute('tabindex') === '0') {
          try {
            element.focus({ preventScroll: true })
          } catch {
            element.focus()
          }
        }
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
        if (selected === null) return { ok: true }
        selected = null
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
        if (typeof opts.onDeselect === 'function') opts.onDeselect()
        return { ok: true }
      }

      function toggleCollapse(id) {
        const wasCollapsed = collapsed.has(id)
        if (wasCollapsed) collapsed.delete(id)
        else collapsed.add(id)
        if (!wasCollapsed && selected !== null && isDesc(id, selected)) select(id)
        render()
      }

      // ── 覆盖层提示 / 右键菜单 / 快捷键浮层 / 工具栏动作（原型 v0.4 行为）──
      /**
       * 统一提示入口（Task 6d）：优先走 `opts.onNotice` → 主面板 React 的 light DOM toast
       * （`data-orch-toast`，2.6s，z-index 高于面板，一定可见）；没有宿主回调时（harness /
       * 无 React 层）才退回 shadow 内的原型 `.overlay-notice`，避免任何动作静默。
       *
       * @param {string} text 用户可读提示
       */
      function showOverlayNotice(text) {
        const message = String(text === null || text === undefined ? '' : text)
        if (message === '') return
        lastNotice = message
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
        modeChipEl.classList.toggle('warn', chip.tone === 'warn')
        modeChipEl.classList.toggle('danger', chip.tone === 'danger')
        modeChipEl.title = chip.title
        modeChipEl.dataset.runState = runState
      }

      /** 项目卡暂停/停止：切换 modechip + 可见 toast（P1 无执行引擎，再点恢复）。 */
      function applyRunAction(action) {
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
      }

      /** 原型 `openMenu`：菜单 DOM 每次重建；点击委托在 shadowRoot 上（回调查 `menuItems`）。 */
      function openMenu(x, y, items) {
        if (ctxMenuEl === null) return
        menuItems = items
        ctxMenuEl.innerHTML = items.map((item) => item.sep
          ? '<div class="sep"></div>'
          : `<button data-key="${escapeCanvasHtml(item.key)}">${item.icon || ''}<span>${escapeCanvasHtml(item.label)}</span></button>`).join('')
        ctxMenuEl.style.display = 'block'
        ctxMenuEl.style.left = `${String(Math.min(x, window.innerWidth - 210))}px`
        ctxMenuEl.style.top = `${String(Math.min(y, window.innerHeight - ctxMenuEl.offsetHeight - 12))}px`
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
        shortcutsEl.classList.add('show')
        // 原型 `.shortcuts{z-index:95}` 盖在面板（40）之上；shadow 内容受宿主层叠上下文限制，
        // 打开时把画布宿主抬到面板之上，关闭后恢复（Open 期间画布即模态背景）。
        if (hostElement !== null && hostElement !== undefined) hostElement.style.zIndex = '60'
      }

      function hideShortcuts() {
        if (shortcutsEl === null) return
        shortcutsEl.classList.remove('show')
        if (hostElement !== null && hostElement !== undefined) hostElement.style.zIndex = ''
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

      const onNodesKeyDown = (event) => {
        const element = event.target.closest('.node')
        if (element === null) return
        if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
          event.preventDefault()
          select(element.dataset.id)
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
          select(act.dataset.id, act.dataset.act === 'chat' ? 'chat' : 'detail')
          return
        }
        const actionElement = target.closest('[data-action]')
        if (actionElement !== null) {
          const action = actionElement.dataset.action
          if (action === 'close-overlay') {
            if (typeof opts.onCloseOverlay === 'function') opts.onCloseOverlay()
            return
          }
          if (action === 'pause' || action === 'stop') {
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
          select(minimapHit.dataset.nodeId)
          return
        }
        const chip = target.closest('#filters [data-f]')
        if (chip !== null) {
          filterMode = chip.dataset.f
          for (const entry of filterEls) entry.classList.toggle('on', entry === chip)
          applyFilter()
          return
        }
        const element = target.closest('.node')
        if (element !== null) select(element.dataset.id)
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
        if (world.dataset.zoomTier === undefined) world.dataset.zoomTier = 'normal'
        renderStats()
        render()
        if (!hasFit && !initialView() && frameId === null) {
          // 宿主还没布局出尺寸（隐藏/首帧）：下一帧或 ResizeObserver 再 initialView。
          frameId = requestAnimationFrame(() => {
            frameId = null
            if (!destroyed) initialView()
          })
        }
      }

      function setSelected(id) {
        const next = id === null || id === undefined || byId[id] === undefined ? null : id
        if (next === selected) return
        selected = next
        renderSelection()
      }

      function setPanelVisible(visible) {
        panelVisible = visible === true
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
          tier: world.dataset.zoomTier === undefined ? 'normal' : world.dataset.zoomTier,
          transform: world.style.transform,
          measuring: nodesEl.classList.contains('measuring'),
          measuredCards,
        }
      }

      function destroy() {
        destroyed = true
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
        if (noticeTimer !== null) clearTimeout(noticeTimer)
        noticeTimer = null
        if (searchEl !== null) {
          searchEl.removeEventListener('input', onSearchInput)
          searchEl.removeEventListener('keydown', onSearchKeyDown)
        }
        root.innerHTML = ''
      }

      setData(opts.data)
      renderModeChip()
      if (opts.selected !== undefined) setSelected(opts.selected)
      if (opts.panelVisible !== undefined) setPanelVisible(opts.panelVisible)

      return {
        setData,
        setSelected,
        setPanelVisible,
        select,
        clearSelection,
        toggleCollapse,
        fit: fitAll,
        focus: focusSelected,
        initialView,
        zoomBy: (factor) => zoomAt(factor),
        getView: () => ({ ...view }),
        getSelected: () => selected,
        /** 运行态（P1 占位）：live / paused / stopped；诊断与用户复测用。 */
        getRunState: () => runState,
        /** 最近一次 toast 文案（空字符串 = 还没有提示过）。 */
        getLastNotice: () => lastNotice,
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
      if (themeService !== null && typeof themeService.setTheme === 'function') {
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
     * React 侧的画布宿主：只渲染一个 `<div>` 并挂 `createPrototypeCanvas`；
     * 画布 DOM 全在 shadow root 里，React 不参与画布节点的 reconciliation。
     */
    function PrototypeCanvasSurface(props) {
      const {
        data, selectedNodeId, panelVisible, apiRef,
        onSelect, onOpenChat, onOpenDetail, onDeselect, onCloseOverlay, onRefresh, onNotice,
      } = props
      const hostRef = React.useRef(null)
      const engineRef = React.useRef(null)
      const callbacksRef = React.useRef({})
      callbacksRef.current = { onSelect, onOpenChat, onOpenDetail, onDeselect, onCloseOverlay, onRefresh, onNotice }
      const hostTheme = useHostTheme()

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
          onDiag: (info) => { diag.canvas = info },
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
      }, [data])

      React.useEffect(() => {
        if (engineRef.current !== null) engineRef.current.setSelected(selectedNodeId)
      }, [selectedNodeId])

      React.useEffect(() => {
        if (engineRef.current !== null) engineRef.current.setPanelVisible(panelVisible)
      }, [panelVisible])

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

    /** 画布空态：数据未就绪 / 无项目 / 项目无节点（画布骨架不挂载）。 */
    function CanvasEmptyState(props) {
      const { phase, detail, onRefresh } = props
      return h('div', { className: 'orch-canvas-empty', 'data-orch-surface': 'canvas', 'data-orch-stage': 'canvas', 'data-orch-state': phase },
        h('div', { className: 'orch-empty' },
          h('strong', null, detail.title),
          h('span', null, detail.text),
          detail.refresh === true
            ? h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'refresh',
              onClick: onRefresh,
            }, svgIcon('refresh', 12), '刷新')
            : null))
    }
    /**
     * 200 节点合成 fixture —— 只给 `window.__orchP1.perf(count)` 调试用（不入库、不落盘）。
     * Task 8 清理调试入口时一并删除。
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
        h('strong', null, '编排台主面板渲染出错'),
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

      // Task 6g：main 面板挂载/卸载 = 编排台打开/关闭。挂载同步打开状态机（保留上次选中，
      // 重进恢复面板）；卸载同步关闭（下一帧会 unmount 整棵树 → PanelChatBody cleanup release）。
      // 用 layout effect：首帧 `overlayOpen` 还是 false（gate 返回 null），这里派发后在同一帧
      // 重渲染，用户看不到空帧。
      React.useLayoutEffect(() => {
        dispatchPanel({ type: 'open-overlay' })
        return () => { dispatchPanel({ type: 'close-overlay' }) }
      }, [])
      // Task 6e：面板隐藏 / 可见 / FAB 可见统一由 `derivePanelVisibilityInlined` 派生——
      // 无选中看空态 `emptyHidden`（空态 × 关闭），有选中看 open/collapsed；
      // FAB 只在「有选中 + 面板隐藏」出现（空态关闭不出现，没有可重开的会话）。
      const derived = derivePanelVisibilityInlined(panel)
      const noSelection = derived.noSelection
      const panelHidden = derived.panelHidden
      const panelVisible = derived.panelVisible

      const [data, setData] = React.useState({
        phase: 'idle',
        driverId: null,
        project: null,
        projects: [],
        nodes: [],
        edges: [],
        error: null,
      })
      /** nodeId → { parentSessionId, childSessionId }（本页打开过的节点会话绑定）。 */
      const [targets, setTargets] = React.useState({})
      /** 正在等 session/open 的节点 id（同时只允许一个）。 */
      const [openingNodeId, setOpeningNodeId] = React.useState(null)
      /** nodeId → 打开会话的静态错误文本。 */
      const [chatErrors, setChatErrors] = React.useState({})
      const [reloadToken, setReloadToken] = React.useState(0)
      /** light DOM toast（`data-orch-toast`）：画布 `onNotice` 推来的可见反馈，2.6s 自动消失。 */
      const [toast, setToast] = React.useState(null)
      const toastNonceRef = React.useRef(0)
      /** 宿主题（toast 用原型色板的浅/深两套，和画布一致）。 */
      const hostTheme = useHostTheme()
      /** 画布调试 fixture（`window.__orchP1.perf(count)`；null = 真实数据）。 */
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

      // 数据层：主面板挂载时读 driver session → project list → state（只读，不回写）。
      React.useEffect(() => {
        if (!panel.overlayOpen) return undefined
        let cancelled = false
        const load = async () => {
          const driverId = currentDriverSessionId()
          if (cancelled) return
          if (driverId === null) {
            diag.dataPhase = 'error'
            diag.driverKnown = false
            setData({
              phase: 'error', driverId: null, project: null, projects: [], nodes: [], edges: [],
              error: '没有 on-screen 会话：拿不到当前驱动会话 id，无法读取编排项目',
            })
            return
          }
          diag.driverKnown = true
          diag.dataPhase = 'loading'
          setData(previous => ({ ...previous, phase: 'loading', error: null }))

          // driver 变了（用户在原生会话间切换后再进主面板）：**在请求返回前**就清掉上一
          // driver 的节点会话绑定，否则重进主面板会先渲染旧 driver 的 ghost reference。
          if (loadedDriverRef.current !== null && loadedDriverRef.current !== driverId) {
            setTargets({})
            setChatErrors({})
            setOpeningNodeId(null)
            openingRef.current = null
            // 选中节点属于上一 driver 的项目视图：一起清掉，重进主面板回到 no-selection。
            dispatchPanel({ type: 'deselect' })
          }
          loadedDriverRef.current = driverId

          const listBody = await postJson(API.project, { sessionId: driverId, action: 'list' })
          if (cancelled) return
          if (listBody.ok !== true) {
            diag.dataPhase = 'error'
            setData({ phase: 'error', driverId, project: null, projects: [], nodes: [], edges: [], error: errorText(listBody) })
            return
          }
          const projects = Array.isArray(listBody.data?.projects) ? listBody.data.projects : []
          if (projects.length === 0) {
            diag.dataPhase = 'empty'
            setData({ phase: 'empty', driverId, project: null, projects: [], nodes: [], edges: [], error: null })
            return
          }
          const project = projects[0]
          const stateBody = await requestJson(
            `${API.state}?sessionId=${encodeURIComponent(driverId)}&projectId=${encodeURIComponent(project.id)}`,
            { method: 'GET', headers: { accept: 'application/json' } })
          if (cancelled) return
          if (stateBody.ok !== true) {
            diag.dataPhase = 'error'
            setData({ phase: 'error', driverId, project, projects, nodes: [], edges: [], error: errorText(stateBody) })
            return
          }
          diag.dataPhase = 'ready'
          setData({
            phase: 'ready',
            driverId,
            project: stateBody.data?.project ?? project,
            projects,
            nodes: Array.isArray(stateBody.data?.nodes) ? stateBody.data.nodes : [],
            edges: Array.isArray(stateBody.data?.edges) ? stateBody.data.edges : [],
            error: null,
          })
        }
        void load()
        return () => { cancelled = true }
      }, [panel.overlayOpen, reloadToken])

      // 诊断镜像（只读调试快照；不写 console、不落盘）。
      React.useEffect(() => {
        diag.dataPhase = data.phase
        diag.nodeCount = data.nodes.length
        diag.projectName = data.project === null ? null : data.project.name
      }, [data])

      const selectedNode = panel.selectedNodeId === null
        ? null
        : data.nodes.find(node => node.id === panel.selectedNodeId) ?? null
      const selectedTarget = panel.selectedNodeId === null ? null : targets[panel.selectedNodeId] ?? null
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

      /** 画布回调桥接：选中节点（可选切 detail tab），不在这里维护第二份 selected。 */
      const selectNodeById = React.useCallback((nodeId, tab) => {
        if (typeof nodeId !== 'string' || nodeId === '') return
        dispatchPanel({ type: 'select', nodeId })
        if (tab === 'detail') dispatchPanel({ type: 'set-tab', tab: 'detail' })
      }, [])

      /**
       * 卡片/面板「对话」：选中节点 → 已有本 driver 的 chatSessionId 直接 retain（跳过请求），
       * 否则 `POST session/open` 拿 child → 记 target（面板里的 PanelChatBody 负责 retain）。
       */
      const openNodeChat = React.useCallback((node) => {
        if (node === null || node === undefined || typeof node.id !== 'string') return
        const nodeId = node.id
        dispatchPanel({ type: 'select', nodeId })
        if (targets[nodeId] !== undefined) return
        if (openingRef.current !== null) return
        const driverId = data.driverId
        const project = data.project
        if (driverId === null || project === null) return
        // 复用路径：节点已经由本 driver 建过 continuable 子会话（host 判据同款）。
        if (typeof node.chatSessionId === 'string' && node.chatSessionId !== ''
          && node.chatParentSessionId === driverId) {
          setTargets(previous => ({ ...previous, [nodeId]: { parentSessionId: driverId, childSessionId: node.chatSessionId } }))
          return
        }
        openingRef.current = nodeId
        setOpeningNodeId(nodeId)
        setChatErrors(previous => {
          if (previous[nodeId] === undefined) return previous
          const next = { ...previous }
          delete next[nodeId]
          return next
        })
        const open = async () => {
          const body = await postJson(API.sessionOpen, {
            sessionId: driverId,
            projectId: project.id,
            nodeId,
          }, OPEN_TIMEOUT_MS)
          openingRef.current = null
          setOpeningNodeId(null)
          if (body.ok !== true) {
            const message = errorText(body)
            pushDiagError('session-open', message)
            setChatErrors(previous => ({ ...previous, [nodeId]: message }))
            return
          }
          const parentSessionId = typeof body.data?.parentSessionId === 'string' && body.data.parentSessionId !== ''
            ? body.data.parentSessionId
            : driverId
          const childSessionId = typeof body.data?.childSessionId === 'string' ? body.data.childSessionId : ''
          if (childSessionId === '') {
            const message = 'session/open: 响应缺少 data.childSessionId'
            pushDiagError('session-open', message)
            setChatErrors(previous => ({ ...previous, [nodeId]: message }))
            return
          }
          setTargets(previous => ({ ...previous, [nodeId]: { parentSessionId, childSessionId } }))
          // 回填本地节点记录（后续再选同一节点可直接 retain，不用再发请求）。
          setData(previous => ({
            ...previous,
            nodes: previous.nodes.map(entry => entry.id === nodeId
              ? { ...entry, chatSessionId: childSessionId, chatParentSessionId: parentSessionId }
              : entry),
          }))
        }
        void open()
      }, [data.driverId, data.project, targets])

      const refresh = React.useCallback(() => {
        openingRef.current = null
        setOpeningNodeId(null)
        setReloadToken(value => value + 1)
      }, [])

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

      // toast 自动消失（原型 `.overlay-notice` 类似；这里 2.6s，避免停留过久挡画布）。
      React.useEffect(() => {
        if (toast === null) return undefined
        const timer = setTimeout(() => { setToast(null) }, 2600)
        return () => clearTimeout(timer)
      }, [toast])

      // ── 画布（Task 6b）：数据派生（host nodes/edges → 原型节点形状）/ 回调桥接 / 性能 fixture ──
      // fixture 只由 `window.__orchP1.perf(count)` 设置（调试用，不入库、不落盘）。
      const canvasProject = fixture === null ? data.project : fixture.project
      const canvasNodes = fixture === null ? data.nodes : fixture.nodes
      const canvasEdges = fixture === null ? data.edges : fixture.edges
      const canvasResetKey = `${data.driverId ?? ''}:${data.project === null ? '' : data.project.id}:${String(reloadToken)}:${fixture === null ? 'live' : `perf-${String(fixture.count)}-${String(fixture.nonce)}`}`

      // 适配是纯函数（shared `canvas-data.js` 的逐字内联副本）：换数据才重算，画布以 key 重挂载。
      const canvasGraph = React.useMemo(
        () => adaptCanvasGraph({ project: canvasProject, nodes: canvasNodes, edges: canvasEdges }),
        [canvasProject, canvasNodes, canvasEdges],
      )

      /** 画布「对话」/双击：按 id 找到 host 节点，走 Task 5 的 openNodeChat（会话复用/打开）。 */
      const openNodeChatById = React.useCallback((nodeId) => {
        if (typeof nodeId !== 'string') return
        const node = data.nodes.find((entry) => entry.id === nodeId) ?? null
        if (node !== null) openNodeChat(node)
      }, [data.nodes, openNodeChat])

      // `window.__orchP1.perf(count)`：合成 fixture 挂到画布上，等「实测高 + 首次 fit」收敛后
      // 再采 renderMs / tier / 卡片高；传 0 清除 fixture。只用于人工/自动化性能验收。
      // 采样口径：startedAt → 首屏 2×rAF → `#nodes` 连续 2 帧签名不变（且不在 measuring）
      // → 额外 1 帧确认 → 采样；`renderMs` 是「到收敛」的总时长，`firstPaintMs` 是 2×rAF 上界。
      React.useEffect(() => {
        if (typeof window === 'undefined') return undefined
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
            const canvas = canvasApiRef.current
            if (canvas !== null && typeof canvas.hideTransient === 'function' && canvas.hideTransient()) {
              event.preventDefault()
              return
            }
            event.preventDefault()
            // Esc 级联：面板可见（有选中或空态）→ 先收起面板（FAB 出现，不 release）；
            // 面板已收起 → 再离开主面板（此时才 unmount 面板并 release 会话）。
            if (derivePanelVisibilityInlined(state).panelVisible) {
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
            if (derivePanelVisibilityInlined(state).panelHidden) dispatchPanel({ type: 'expand' })
            else dispatchPanel({ type: 'collapse' })
          }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => { window.removeEventListener('keydown', onKeyDown) }
      }, [panel.overlayOpen, showToast])

      if (!panel.overlayOpen) return null

      // 头部「关闭」= 缩小到 FAB：面板隐藏就显示 FAB（空态面板也一视同仁）。
      // 对话体保持 mounted（不 release），点 FAB `expand` 直接恢复，不重新 retain。
      const fabVisible = derived.fabVisible
      const nodes = data.nodes
      // 有节点才挂载 shadow 画布；加载中 / 无项目 / 项目无节点显示空态（画布骨架不挂载）。
      // fixture（`__orchP1.perf`）不依赖真实项目数据；有画布数据就挂载。
      const canvasReady = (data.phase === 'ready' || fixture !== null) && canvasNodes.length > 0
      const emptyPhase = data.phase === 'ready' ? 'no-nodes' : data.phase
      const emptyTitle = data.phase === 'loading' ? '读取编排项目…'
        : data.phase === 'error' ? '读取失败'
          : data.phase === 'empty' ? '当前工作区还没有编排项目'
            : data.phase === 'idle' ? '准备中…'
              : `项目「${data.project === null ? '未命名' : data.project.name}」还没有节点`
      const emptyText = data.phase === 'loading' ? '正在读取当前工作区的编排项目与节点。'
        : data.phase === 'error' ? data.error ?? '未知错误'
          : data.phase === 'empty' ? '让 agent 用 orch_project 创建项目（action:create），或点「刷新」重读。'
            : data.phase === 'idle' ? '切换到编排台后读取项目。'
              : '让 agent 用 orch_node 建根节点（kind:project，parentId:null），或点「刷新」重读。'
      const emptyRefresh = data.phase === 'error' || data.phase === 'empty' || data.phase === 'ready'

      return h('div', {
        className: 'orch-main',
        'data-orch-surface': PANEL_SURFACE,
        'data-surface': PANEL_SURFACE,
        // Task 6e/6g：macOS Desktop 的窗口拖动区（Electron `-webkit-app-region:drag`）来自页头
        // `[data-window-drag]` 行；本主面板在 `#root` 内、盖住了这些行，但**窗口区域不是按
        // 绘制层级裁剪的**，所以页头矩形会继续吞掉画布顶部（项目卡四个按钮中心）的鼠标事件，
        // 只剩按钮边缘可点。DSH 0.2.2-rc.1 起要求自定义浮层显式排除自己的可见矩形：
        // `data-window-drag-exclude`（ui-web base.css → no-drag）。这里在整块主面板上排除。
        'data-window-drag-exclude': '',
        role: 'region',
        'aria-label': '编排台',
      },
      h('style', null, OVERLAY_CSS),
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
        })
        : h(CanvasEmptyState, {
          phase: emptyPhase,
          detail: { title: emptyTitle, text: emptyText, refresh: emptyRefresh },
          onRefresh: refresh,
        }),
      h(ChatFab, {
        visible: fabVisible,
        expanded: !panelHidden,
        buttonRef: fabRef,
        onExpand: () => dispatchPanel({ type: 'expand' }),
      }),
      h(ChatPanel, {
        panel,
        panelHidden,
        selectedNode,
        nodes,
        target: selectedTarget,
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
      }),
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

    // ───────────────────────── 侧栏面板行图标 ─────────────────────────

    /**
     * `sidebar.panellist` 行的图标（Task 6g）。侧栏行本体/点击/选中态由 shell 负责：
     * 它把 `{ size, active }` 传给本组件——宽栏 `size=16`、收成 56px rail 时 `size=18`；
     * `active` 是当前 main 槽是否选中编排台。图形复用 `icon.svg` 的编排节点语义
     * （两个上层节点 + 一个下层节点 + 连线），内联 SVG 不依赖宿主图标包。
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
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        'aria-hidden': 'true',
        'data-orch-icon': 'sidebar',
        'data-orch-icon-active': active ? 'true' : 'false',
        style: { display: 'block', width: size, height: size, flex: 'none' },
      },
      h('rect', { x: 2.5, y: 3, width: 4, height: 4, rx: 1 }),
      h('rect', { x: 9.5, y: 3, width: 4, height: 4, rx: 1 }),
      h('rect', { x: 6, y: 9.5, width: 4, height: 4, rx: 1 }),
      h('path', { d: 'M4.5 7v2.5h7V7M8 9.5V11' }))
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
  --orch-border:var(--dsw-alias-border-l1,#e7e7e2);
  --orch-border-strong:var(--dsw-alias-border-l2,#d5d5cf);
  --orch-text:var(--dsw-alias-label-primary,#1f1f1f);
  --orch-text-2:var(--dsw-alias-label-secondary,#5f6368);
  --orch-text-3:color-mix(in srgb,var(--dsw-alias-label-secondary,#5f6368) 62%,transparent);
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
  font:inherit;font-size:11px;line-height:16px;cursor:pointer;white-space:nowrap}
.orch-btn:hover{color:var(--orch-text);border-color:var(--orch-border-strong)}
.orch-btn:disabled{opacity:.5;cursor:not-allowed}
.orch-kindicon{width:22px;height:22px;flex:none;border-radius:6px;display:flex;align-items:center;justify-content:center;margin-top:1px}
.orch-kindicon svg{width:13px;height:13px}
.orch-chip{font-size:10px;line-height:16px;padding:0 6px;border-radius:20px;font-weight:600;white-space:nowrap;flex:none}
.orch-chip-slate{background:var(--orch-slate-soft);color:var(--orch-slate)}
.orch-chip-accent{background:var(--orch-accent-soft);color:var(--orch-accent)}
.orch-chip-green{background:var(--orch-green-soft);color:var(--orch-green)}
.orch-chip-amber{background:var(--orch-amber-soft);color:var(--orch-amber)}
.orch-chip-red{background:var(--orch-red-soft);color:var(--orch-red)}
.orch-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;
  padding:96px 24px 48px;text-align:center;font-size:12.5px;line-height:1.7;color:var(--orch-text-2)}
.orch-empty strong{font-size:13px;font-weight:600;color:var(--orch-text)}
.orch-empty .orch-btn{margin-top:4px}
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
.orch-cp-badge{flex:none;align-self:flex-start;margin-top:1px;font-size:9.5px;line-height:15px;padding:0 6px;
  border-radius:5px;background:var(--orch-green-soft);color:var(--orch-green);font-weight:650;letter-spacing:.02em}
.orch-cp-perm{font-size:10px;line-height:15px;padding:0 6px;border-radius:5px;background:var(--orch-amber-soft);
  color:var(--orch-amber);font-weight:600;white-space:nowrap;cursor:default}
.orch-panel[data-orch-panel='chat'] [data-orch-permission-trigger='hidden']{display:none!important}
.orch-cp-btn{width:24px;height:24px;flex:none;display:flex;align-items:center;justify-content:center;
  border:none;border-radius:6px;background:transparent;color:var(--orch-text-3);cursor:pointer;padding:0}
.orch-cp-btn:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary,#1f1f1f) 6%,transparent);color:var(--orch-text)}
.orch-cp-tabs{display:flex;align-items:center;gap:2px;padding:7px 10px 0;flex:none}
.orch-cptab{font:inherit;font-size:11.5px;line-height:18px;padding:4px 10px;border-radius:6px;border:none;
  background:transparent;color:var(--orch-text-2);cursor:pointer}
.orch-cptab.on{background:var(--orch-slate-soft);color:var(--orch-text);font-weight:600}
.orch-cptab:disabled{cursor:not-allowed}
.orch-cp-hint{font-size:10px;color:var(--orch-text-3);padding-right:2px;white-space:nowrap}
.orch-cp-chat{flex:1;min-height:0;display:flex;overflow:hidden;background:var(--orch-surface)}
.orch-native-chat{display:flex;width:100%;height:100%;min-width:0;min-height:0}
.orch-cp-body{flex:1;min-height:0;overflow:auto;padding:12px}
.orch-cp-body::-webkit-scrollbar{width:8px}
.orch-cp-body::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--dsw-alias-label-primary,#1f1f1f) 14%,transparent);border-radius:8px}
.orch-cp-placeholder{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;
  gap:6px;padding:18px;text-align:center;font-size:12px;line-height:1.65;color:var(--orch-text-2);overflow-wrap:anywhere}
.orch-cp-placeholder strong{font-size:12.5px;font-weight:600;color:var(--orch-text)}
.orch-detail{display:flex;flex-direction:column;gap:14px}
.orch-dsec{display:flex;flex-direction:column;gap:6px}
.orch-dsec-h{font-size:10.5px;font-weight:650;color:var(--orch-text-3);letter-spacing:.06em;text-transform:uppercase}
.orch-kv{display:grid;grid-template-columns:70px 1fr;gap:6px;font-size:11.5px;line-height:1.6}
.orch-kv .k{color:var(--orch-text-3)}
.orch-kv .v{min-width:0;color:var(--orch-text-2);word-break:break-word}
.orch-check{display:flex;gap:6px;font-size:11.5px;line-height:1.6;color:var(--orch-text-2)}
.orch-check .b{flex:none;color:var(--orch-green)}
.orch-scopelist{display:flex;flex-direction:column;gap:3px}
.orch-scopelist code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;width:fit-content;max-width:100%;
  overflow-wrap:anywhere;background:var(--orch-slate-soft);padding:2px 6px;border-radius:5px;color:var(--orch-text-2)}
.orch-note{font-size:11.5px;line-height:1.6;color:var(--orch-text-2)}
.orch-note code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;background:var(--orch-slate-soft);padding:1px 4px;border-radius:4px}
.orch-approve{display:inline-flex;align-items:center;gap:5px;align-self:flex-start;padding:4px 12px;border-radius:7px;
  border:1px solid var(--orch-border);background:var(--orch-surface);color:var(--orch-text-2);
  font:inherit;font-size:11px;cursor:not-allowed;opacity:.55}
.orch-fab{position:absolute;right:16px;bottom:70px;width:46px;height:46px;border-radius:14px;z-index:45;
  display:none;align-items:center;justify-content:center;background:var(--orch-surface);
  border:1px solid var(--orch-border);box-shadow:0 12px 28px rgba(16,24,40,.18);color:var(--orch-accent);cursor:pointer;padding:0}
.orch-fab.show{display:flex}
.orch-fab:hover{box-shadow:0 18px 48px rgba(16,24,40,.2)}
.orch-fab-dot{position:absolute;top:8px;right:9px;width:7px;height:7px;border-radius:50%;background:var(--orch-amber)}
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
@media (prefers-reduced-motion:reduce){.orch-panel{transition:none}.orch-toast{animation:none}}`

    return {
      // 只依赖画布必需的服务；`uiSession` 可能晚就绪，用 ctx.inject 等它（官方 ui-subagent 同款）。
      inject: ['slots', 'sessions'],
      apply(ctx) {
        sessions = ctx.get('sessions')

        ctx.inject(['uiSession'], (scope) => scope.effect(() => {
          uiSessionService = scope.uiSession
          return () => { uiSessionService = undefined }
        }, 'orchestrator: uiSession reference'))

        // 宿主 `theme` 服务（原型「主题」按钮走它的唯一写入口 setTheme；不可用时画布兜底并给提示）。
        ctx.inject(['theme'], (scope) => scope.effect(() => {
          themeService = scope.theme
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

        // 3) P1 诊断（临时；Task 8 再决定去留）。只暴露布尔/名称/节点 id，不暴露会话 id。
        window.__orchP1 = {
          version: '0.2.0-p1',
          panelKey: PANEL_KEY,
          panelRow: { id: PANEL_ROW.id, order: PANEL_ROW.order, label: PANEL_ROW.label },
          state: () => {
            const state = panelStore.state
            const visibility = derivePanelVisibilityInlined(state)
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
          },
          canvas: () => {
            const api = canvasEngine
            const runState = api !== null && api !== undefined && typeof api.getRunState === 'function'
              ? api.getRunState()
              : diag.canvas.runState
            const lastNotice = api !== null && api !== undefined && typeof api.getLastNotice === 'function'
              ? api.getLastNotice()
              : diag.lastNotice
            return { surface: 'canvas', ...diag.canvas, runState, lastNotice }
          },
          panel: () => {
            const state = panelStore.state
            const visibility = derivePanelVisibilityInlined(state)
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
          },
          dispatch: (action) => dispatchPanel(action),
          /** 「返回对话」/Esc 顶层：回 conversation 面板（自动化复测/单测用真实退出路径）。 */
          backToConversation: () => exitToConversation(),
          /** 200 节点性能基准（合成 fixture，不落库）；传 0 清除。 */
          perf: (count) => (perfRunner === null
            ? Promise.resolve({ ok: false, reason: 'main-panel-not-mounted' })
            : perfRunner(count)),
          errors: diag.errors,
        }
        window.__orchP1.pluginId = ID
      },
    }
  },
})
