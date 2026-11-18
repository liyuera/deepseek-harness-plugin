/**
 * 编排台 client 半边 —— P1 Task 6：`shell.overlay` 覆盖层内的完整画布（布局 / 卡片 / 边 /
 * 自适应高度 / 六态 / 关系 / 折叠胶囊 / 小地图 / 图例 / 工具栏）+ Task 5 的悬浮原生 Chat
 * 面板（保留入口 / 404 面板 / 权限 chip / deselect / inert 逻辑）。
 *
 * 结构（照原型 v0.4 `docs/superpowers/mocks/orchestrator-ui.html` 的 `.node` / `.edge` /
 * `.minimap` / `.legend` / `.chatpanel` / `.chatfab`）：
 *
 *   1. `sidebar.footer.action`（id `@liyuera/dsh-orchestrator.entry`）：侧栏底部「编排台」
 *      按钮，切换覆盖层；
 *   2. `shell.overlay`（id `@liyuera/dsh-orchestrator.overlay`，`kind:'list'`、root
 *      作用域）：全屏覆盖层 `data-orch-surface="shell.overlay"`，顶栏（标题 / 项目名 /
 *      搜索占位 / 缩放 / 适应画面 / 折叠全部 / 展开全部 / 返回对话）+ 画布舞台
 *      `data-orch-surface="canvas"`（`#world` / `#nodes` / SVG `#edges` / 小地图 / 图例 /
 *      空态）+ 悬浮面板 + FAB。注册时声明
 *      `children: { 'orchestrator.anchor': { kind:'single', scope:'session' } }`
 *      **只为拿到 `SessionProvider` 注入**（渲染器对声明了非 root 子槽的 entry 才注入
 *      `SessionProvider`；`renderFactorySlot` 对所有 entry 都注入），该子槽不渲染；
 *   3. 悬浮面板（`data-orch-panel="chat"`、`data-native-chat="true"`）：头部（kind 图标 /
 *      标题 / kind·level·executor + 状态 chip / 收起 / 关闭）、「对话 / 详情」tabs、对话
 *      tab 体是**宿主原生 Chat**（`SessionProvider session={reference}` +
 *      `renderFactorySlot('conversation.content', { variant:'embedded', phase:'active',
 *      hero:false }, { slots:{ views: FixedChatView } })`），详情 tab 是 Task 7 的占位
 *      （name/kind/status/acceptance/scope + 禁用的「批准计划（占位）」按钮）；
 *   4. FAB（`data-orch-panel="fab"`）：面板收起/关闭后出现，点击恢复。
 *
 * 为什么覆盖层里能渲染 `conversation.content`：覆盖层挂在 AppFrame 的 `shell.overlay`
 * 层（`dsh-client-ui-layout/src/client/index.ts:107`），不在主对话 `conversation.content`
 * factory 的祖先链里，`FactoryAncestryContext` 为空，因此不会触发 P0-D2 的
 * `recursive render of factory 'conversation.content'` 保护；这与官方右栏
 * sidebar-chat 的合法路径同源。证据见
 * `docs/superpowers/spikes/2026-11-18-orchestrator-u5-overlay-chat.md` §2。
 *
 * 数据层（全走 Task 4 已注册的 `connection.fetch` 路由，只读）：
 *   - driver session id = `ctx.uiSession.adapter.current.getSnapshot().key`
 *     （与 `dsh-client-ui-sidebar-right/src/client/index.ts:119` 同款）；
 *   - `POST /api/orchestrator/project { sessionId, action:'list' }` → 取第一个项目；
 *     无项目时显示空态（提示让 agent 用 `orch_project` 创建）；
 *   - `GET  /api/orchestrator/state?sessionId=&projectId=` → project/nodes/edges；
 *   - 卡片「对话」→ `select` 节点 → 节点已有本 driver 的 `chatSessionId` 时直接 retain
 *     （跳过请求），否则 `POST /api/orchestrator/session/open { sessionId, projectId,
 *     nodeId }` → `{ parentSessionId, childSessionId }` →
 *     `sessions.retain({ parentSessionId, childSessionId, mode:'continuable' },
 *     { source:'orchestratorPanel' })`。
 *
 * 面板行为（状态机副本见 `src/shared/panel-state.js`，client 内联同款 reducer）：
 *   - 选中节点即打开面板（chat tab）；无选中时面板是 `no-selection` 空态（tabs 禁用）；
 *   - 收起（`collapse`）只加隐藏 class：**不** unmount、**不** release，滚动位置与
 *     原生 Chat 状态保留；关闭（`close-panel`）/ 换节点 / 退出覆盖层才 release；
 *   - `deselect`（画布点空白 / Task 6）清空选中并关闭面板，回到 no-selection 空态；
 *   - 隐藏面板（收起/关闭后仍 mounted）加 `inert`（React 18.2 下 `inert=""`；ref 兜底
 *     直接 setAttribute），收起时 focus FAB、展开时 focus 面板容器，避免 Tab 进隐藏面板；
 *   - `O` 切换面板（输入框内不触发）；`Esc` 先收起面板、再关闭覆盖层（原型级联）；
 *   - `返回对话` 按钮关闭覆盖层。
 *
 * 画布（Task 6，视觉照原型 v0.4；`docs/superpowers/mocks/shot-orchestrator-v04-open.jpg`）：
 *   - 纯布局在 `src/shared/layout.js`（`layoutGraph` / `relationsOf` / `tierForZoom`），
 *     client 运行在浏览器模块加载器里拿不到相对 import，所以在下方内联了一份同名实现
 *     （`layoutGraphInlined` / `relationsOfInlined` / `tierForZoomInlined`），测试跑 shared 模块；
 *   - 舞台 `data-orch-surface="canvas"` → `#world`（`transform` + `will-change:transform`）
 *     → SVG `#edges` + `#nodes`；工具栏、小地图、图例、空态都在舞台内；
 *   - 卡片 DOM 契约：`.node[data-node-id][data-state][data-selected][data-rel][data-kind]
 *     [data-status]`、`[data-act="chat"|"detail"|"collapse"]`；六态
 *     default/disabled/loading/focused/selected/draft 的映射见 `visualStateOf`；
 *   - 高度自适应：渲染后量 `.body.scrollHeight`（`#nodes.measuring` 期间强制动作行
 *     `display:flex`），回写 `cardHeights` 重排，最多 4 轮；叶子最小 136、容器最小 124，
 *     **不固定高**（P0-7 契约）；
 *   - 折叠胶囊是**本地状态**（P1 不调 host、不落库；`node.collapsed` 字段暂不参与渲染），
 *     点空白 → `deselect`；小地图按 bounds 缩放 + 视口矩形，图例只读；
 *   - 工具栏缩放/适应画面走 `transform`（不重排卡片）；低缩放 tier 隐藏正文并重测高度。
 *
 * 权限 UI（Task 5 修复轮）：节点子会话的 `/permission` 在宿主里不生效——权限由编排台
 * 创建会话时 pin 成 `workspace-write`（`src/host/sessions.js`）。因此面板内隐藏原生
 * Chat composer 的权限选择器（`conversation.input.permission` → 宿主
 * `dsh-client-ui-permission-presets` 的 `PermissionSelect`，触发器是
 * `button[aria-label="访问模式，当前：…"]` 这类多语言文案），并在面板头部放一个**不可点**
 * 的静态 chip「权限：工作区内修改（编排台固定）」（`data-orch-permission="pinned"`）。
 * 识别谓词见 `src/shared/permission-ui.js`（client 内联同款）。
 *
 * 诊断：`window.__orchP1 = { state(), panel(), dispatch(action), errors[] }`。只暴露
 * 布尔/名称/节点 id 前缀，不打印会话 id（不写 console、不落盘）。
 *
 * 约束：不 require 宿主 UI 包（只用 slot props + `react`）；颜色只用 `--dsw-alias-*`
 * 真 token（原型 CSS 变量仅作 fallback）；不改 host 文件；不重启 DSH。
 */
window.__ModuleLoader__.load({
  id: '@liyuera/dsh-orchestrator',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ID = '@liyuera/dsh-orchestrator'
    /** 侧栏底部入口（list slot，owner props 只有 `{ wide }`）。 */
    const ENTRY_ID = `${ID}.entry`
    /** 全屏覆盖层（root 作用域 list slot）。 */
    const OVERLAY_ID = `${ID}.overlay`
    /** 只为拿 `SessionProvider` 注入而声明的 session 作用域子槽（不渲染）。 */
    const ANCHOR_SLOT = 'orchestrator.anchor'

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
      gate: { label: '审批', icon: 'shield', tone: 'amber' },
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
      db: [['path', { d: 'M3 4c0-1.1 2.2-2 5-2s5 .9 5 2M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2' }]],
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
          }
        case 'open-overlay':
          return { ...state, overlayOpen: true, open: state.selectedNodeId !== null, collapsed: false }
        case 'close-overlay':
          return { ...state, overlayOpen: false, open: false, collapsed: false }
        case 'select':
          return { ...state, selectedNodeId: action.nodeId, open: true, collapsed: false, tab: 'chat' }
        case 'open-panel':
          return state.selectedNodeId === null ? state : { ...state, open: true, collapsed: false }
        case 'close-panel':
          return { ...state, open: false, collapsed: false }
        case 'collapse':
          return state.open ? { ...state, collapsed: true } : state
        case 'expand':
          return state.selectedNodeId === null ? state : { ...state, open: true, collapsed: false }
        case 'deselect':
          // 无选中且面板已收起时是 no-op（保持快照稳定）；否则清空选中并关闭面板。
          return state.selectedNodeId === null && state.open === false && state.collapsed === false
            ? state
            : { ...state, selectedNodeId: null, open: false, collapsed: false }
        case 'set-tab':
          return { ...state, tab: action.tab }
        default:
          return state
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
      /** 画布静态快照（卡数/依赖边数/tier/测量轮次），只给 `window.__orchP1.canvas()` 调试。 */
      canvas: { nodes: 0, dependsEdges: 0, tier: 'large', cards: 0 },
      /** 最近一次「实测高收敛」的快照（tier + nodeId→卡片高），只给 `__orchP1.perf` 用。 */
      measuredCards: null,
    }

    /** `window.__orchP1.perf(count)` 的实现（由 OverlayRoot 挂载；Task 8 清理调试入口时删除）。 */
    let perfRunner = null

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

    // ───────────────────────── 画布纯布局（内联 `src/shared/layout.js`）─────────────────────────
    // client 运行在浏览器模块加载器里，拿不到仓库相对 import，所以布局/关系/缩放档位在这里
    // 内联一份实现：**函数体与 `src/shared/layout.js` 逐字一致**（仅函数名加 Inlined 后缀），
    // `orchestrator/test/client-drift.test.js` 会归一化空白后逐函数比对，防止两份实现漂移。
    // 改规则时以 shared 为准，同步这里并跑漂移测试 + layout 测试。
    const X_STEP = 352
    const Y_GAP = 26
    const CARD_W = 268
    const LEAF_MIN_H = 136
    const CONTAINER_MIN_H = 124

    const CANVAS = Object.freeze({
      cardW: CARD_W,
      xStep: X_STEP,
      yGap: Y_GAP,
      guideOffset: 42, // 列参考线相对列左边缘的偏移（GAPX/2）
      leafMinH: LEAF_MIN_H,
      containerMinH: CONTAINER_MIN_H,
      /** world 坐标左边距/上边距：给列标题（collabel）和卡片 outline 留空间。 */
      marginX: 96,
      marginY: 150,
    })

    function layoutGraphInlined({ nodes, edges, cardHeights }) {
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

    function relationsOfInlined(selectedId, { nodes, edges }) {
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

    function tierForZoomInlined(zoom) {
  if (zoom >= 0.75) return 'large'
  if (zoom >= 0.5) return 'medium'
  return 'small'
}

    /** 六态视觉映射（`data-state`；冻结原型只有 disabled/loading/default/focused 四态，Task 6 扩到六态）。
     *
     * Task 1 `NODE_STATUSES` → 视觉六态的完整映射（优先级从上到下）：
     *   - `cancelled`                → `disabled`（灰化、隐藏动作行；P1 仍可点开详情）
     *   - 该卡片正在打开节点会话        → `loading`（转圈点；来自 `openingNodeId`）
     *   - 当前选中节点                 → `selected`（accent 2.5px outline）
     *   - 键盘聚焦的卡片（`:focus`）    → `focused`（accent 2px outline）
     *   - `draft`                    → `draft`（虚线边框、透明底、空心点）
     *   - `ready` / `running` / `awaiting-human` / `blocked` / `done` / `failed` / `stale`
     *                                → `default`（圆点颜色仍由 `.s-<status>` 类表达）
     * 卡片上同时保留 `s-<status>` 类，六态之外的深浅色/形状差异（运行中脉冲、受阻红点、
     * 过期琥珀点、失败红点）由状态类与 `STATUS_META` 的 tone 表达。
     */
    function visualStateOf(node, { selected, focused, opening }) {
      if (node.status === 'cancelled') return 'disabled'
      if (opening === true) return 'loading'
      if (selected === true) return 'selected'
      if (focused === true) return 'focused'
      if (node.status === 'draft') return 'draft'
      return 'default'
    }

    /** nodeId → 直接子节点（父子关系、折叠、子树统计共用）。 */
    function canvasChildrenMap(nodes) {
      const map = new Map(nodes.map(node => [node.id, []]))
      for (const node of nodes) {
        if (node.parentId === null || node.parentId === undefined) continue
        map.get(node.parentId)?.push(node)
      }
      return map
    }

    /** 容器子树统计：子孙节点数 / 叶子完成数 / 叶子总数 / 运行中叶子数。 */
    function canvasContainerStats(nodes, childrenOf, rootId) {
      const byId = new Map(nodes.map(node => [node.id, node]))
      const stats = { descendants: 0, doneLeaves: 0, totalLeaves: 0, runningLeaves: 0 }
      const walk = (node) => {
        const children = childrenOf.get(node.id) ?? []
        if (children.length === 0) {
          stats.totalLeaves += 1
          if (node.status === 'done') stats.doneLeaves += 1
          if (node.status === 'running') stats.runningLeaves += 1
          return
        }
        for (const child of children) {
          stats.descendants += 1
          walk(child)
        }
      }
      const root = byId.get(rootId)
      if (root !== undefined) walk(root)
      return stats
    }

    /** 依赖边计数：上游（入边 depends）/ 下游（出边 depends）。 */
    function canvasDependencyMaps(edges) {
      const upstream = new Map()
      const downstream = new Map()
      for (const edge of edges) {
        if (edge.type !== 'depends') continue
        upstream.set(edge.to, (upstream.get(edge.to) ?? 0) + 1)
        downstream.set(edge.from, (downstream.get(edge.from) ?? 0) + 1)
      }
      return { upstream, downstream }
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
     * 只有关闭面板 / 换节点 / 退出覆盖层会 unmount（= release）；收起不 unmount。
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
          detail: 'SessionProvider / renderFactorySlot 未注入（覆盖层 children 声明未生效）。',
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
        onSetTab, onClose, onCollapse, onOpenChat,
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
      // collapsed 时也保持 mounted（只加隐藏 class）——因此 release 只发生在
      // close-panel / 换节点 / 退出覆盖层。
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
            onClose,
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
        h('button', {
          type: 'button',
          className: 'orch-cp-btn',
          'data-orch-act': 'collapse',
          title: '收起到底部（O）',
          'aria-label': '收起对话框',
          onClick: onCollapse,
        }, svgIcon('minus', 15)),
        h('button', {
          type: 'button',
          className: 'orch-cp-btn',
          'data-orch-act': 'close',
          title: '关闭（释放节点会话）',
          'aria-label': '关闭对话面板',
          onClick: onClose,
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

    // ───────────────────────── 画布舞台（world / nodes / edges / 小地图 / 图例）─────────────────────────

    const MINIMAP_W = 184
    const MINIMAP_H = 118
    const MINIMAP_PAD = 10
    const ZOOM_MIN = 0.2
    const ZOOM_MAX = 1.8

    /** 收敛到 1 位小数，避免 SVG path 里出现超长浮点串。 */
    function canvasRound(value) {
      return Math.round(value * 10) / 10
    }

    /** 卡片锚点：左/右中点（world 坐标，含 margin 偏移）。 */
    function canvasAnchors(layout) {
      const anchors = new Map()
      for (const [id, position] of layout.positions) {
        const left = position.x + CANVAS.marginX
        const top = position.y + CANVAS.marginY
        anchors.set(id, {
          l: { x: left, y: top + position.h / 2 },
          r: { x: left + position.w, y: top + position.h / 2 },
        })
      }
      return anchors
    }

    /** 父子/依赖边的水平三次贝塞尔曲线。 */
    function canvasCurve(from, to) {
      const mx = (from.x + to.x) / 2
      return `M${canvasRound(from.x)} ${canvasRound(from.y)} C${canvasRound(mx)} ${canvasRound(from.y)} ${canvasRound(mx)} ${canvasRound(to.y)} ${canvasRound(to.x)} ${canvasRound(to.y)}`
    }

    /** 树边（父子）的关系类：up 优先，其次 down，其余 dim；无选中 → 无类。 */
    function hierarchyEdgeRel(selectedId, relationMap, childId, parentId) {
      if (selectedId === null || relationMap === null) return ''
      const childRel = relationMap.get(childId)
      if (childRel === 'up') return 'up'
      if (childId === selectedId && relationMap.get(parentId) === 'up') return 'up'
      if (childRel === 'down') return 'down'
      return 'dim'
    }

    /** 依赖边（depends）的关系类：端点命中关系 → up/down；无关 → dim；相邻但无关系 → 默认。 */
    function dependencyEdgeRel(selectedId, relationMap, fromId, toId) {
      if (selectedId === null || relationMap === null) return ''
      const up = toId === selectedId || relationMap.get(toId) === 'up'
      const down = fromId === selectedId || relationMap.get(fromId) === 'down'
      if (up) return 'up'
      if (down) return 'down'
      const hit = fromId === selectedId || toId === selectedId
        || relationMap.get(fromId) === 'up' || relationMap.get(toId) === 'up'
        || relationMap.get(fromId) === 'down' || relationMap.get(toId) === 'down'
      return hit ? '' : 'dim'
    }

    /** 画布卡片（原型 `.node`）：内容裁剪在 `.body`，折叠胶囊外挂在卡片右侧（overflow:visible）。 */
    function CanvasCard(props) {
      const {
        node, position, selected, relation, focused, opening, collapsed, childCount, stats,
        depUp, depDown, chatPhase, onSelect, onOpenChat, onOpenDetail, onToggleCollapse, onFocusChange,
      } = props
      const meta = kindMeta(node.kind)
      const status = statusMeta(node.status)
      const state = visualStateOf(node, { selected, focused, opening })
      const disabled = state === 'disabled'
      const hasChildren = childCount > 0
      const rel = selected ? 'self' : relation ?? ''
      const relClass = selected
        ? ' sel'
        : rel === 'up' ? ' rel-up'
          : rel === 'down' ? ' rel-down'
            : rel === 'sib' ? ' rel-sib'
              : rel === 'dim' ? ' rel-dim'
                : ''
      const intent = typeof node.intent === 'string' ? node.intent : ''
      const acceptance = Array.isArray(node.acceptance) ? node.acceptance.length : 0
      const scope = Array.isArray(node.scope) ? node.scope.length : 0
      const executor = node.executor === '' || node.executor === undefined ? 'worker' : node.executor

      const metrics = []
      if (hasChildren && stats !== null) {
        metrics.push({ key: 'children', label: '子节点', value: String(stats.descendants) })
        metrics.push({ key: 'done', label: '完成', value: `${String(stats.doneLeaves)}/${String(stats.totalLeaves)}`, tone: 'ok' })
        if (stats.runningLeaves > 0) metrics.push({ key: 'running', label: '运行', value: String(stats.runningLeaves), tone: 'warn' })
        if (depDown > 0) metrics.push({ key: 'down', label: '下游', value: String(depDown) })
      } else {
        if (acceptance > 0) metrics.push({ key: 'acceptance', label: '验收', value: String(acceptance) })
        if (scope > 0) metrics.push({ key: 'scope', label: '写范围', value: String(scope) })
        if (depUp > 0) metrics.push({ key: 'up', label: '上游', value: String(depUp) })
      }
      // P0-7 偏差 #1 补齐：`.metric.err` / `.metric.warn` 的 P1 场景
      //（失败 → err；受阻 / 过期 / 待审批 → warn）。
      if (node.status === 'failed') metrics.push({ key: 'failed', label: '失败', tone: 'err' })
      else if (node.status === 'blocked') metrics.push({ key: 'blocked', label: '受阻', tone: 'warn' })
      else if (node.status === 'stale') metrics.push({ key: 'stale', label: '过期', tone: 'warn' })
      else if (node.status === 'awaiting-human') metrics.push({ key: 'awaiting', label: '待审批', tone: 'warn' })

      // 徽章：P1 只读，从已有字段/kind 派生（原型 badges 只是演示数据字段）。
      const badges = []
      if (node.kind === 'contract') badges.push({ key: 'contract', label: '契约', tone: 'lock' })
      if (node.kind === 'gate') badges.push({ key: 'gate', label: '门禁', tone: 'gate' })
      if (node.status === 'awaiting-human') badges.push({ key: 'human', label: '人工', tone: 'human' })
      if (node.system === true) badges.push({ key: 'system', label: '系统', tone: 'muted' })

      const progressPercent = stats === null || stats.totalLeaves === 0
        ? 0
        : Math.round((stats.doneLeaves / stats.totalLeaves) * 100)

      const actionButton = (kind, label, iconName, handler, extraClass) => h('button', {
        type: 'button',
        className: `act${extraClass === undefined ? '' : ` ${extraClass}`}`,
        'data-act': kind,
        'data-id': node.id,
        title: kind === 'chat'
          ? '在悬浮面板里打开该节点的原生 DSH 对话'
          : '在悬浮面板里查看节点详情',
        onClick: (event) => { event.stopPropagation(); handler() },
      }, svgIcon(iconName, 11), label)

      return h('article', {
        className: `node s-${node.status}${disabled ? ' is-disabled' : ''}${node.status === 'draft' ? ' s-draft' : ''}${relClass}${state === 'loading' ? ' is-loading' : ''}`,
        'data-node-id': node.id,
        'data-id': node.id,
        'data-kind': node.kind,
        'data-status': node.status,
        'data-state': state,
        'data-selected': selected ? 'true' : 'false',
        'data-rel': rel,
        'data-chat': chatPhase,
        'data-collapsed': collapsed ? 'true' : 'false',
        'data-has-children': hasChildren ? 'true' : 'false',
        role: 'button',
        // P0-7 偏差 #4 补齐：卡片可聚焦（Task 7 再升级成 roving tabindex / tree 语义）。
        tabIndex: 0,
        'aria-pressed': selected ? 'true' : 'false',
        'aria-label': `${node.name} · ${meta.label} · ${status.label}`,
        ...(disabled ? { 'aria-disabled': 'true' } : {}),
        style: {
          left: `${String(position.x + CANVAS.marginX)}px`,
          top: `${String(position.y + CANVAS.marginY)}px`,
          height: `${String(position.h)}px`,
        },
        onClick: (event) => {
          const target = event.target
          if (target instanceof Element
            && (target.closest('[data-act]') !== null || target.closest('[data-collapse]') !== null)) return
          onSelect()
        },
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
            event.preventDefault()
            onSelect()
          }
        },
        onFocus: () => { onFocusChange(node.id) },
        onBlur: () => { onFocusChange(null) },
      },
      h('div', { className: 'body' },
        h('div', { className: 'row1' },
          h('span', {
            className: 'orch-kindicon',
            'data-orch-kind': node.kind,
            style: { background: `var(--orch-${meta.tone}-soft)`, color: `var(--orch-${meta.tone})` },
          }, svgIcon(meta.icon, 13)),
          h('div', { className: 'tt' },
            h('div', { className: 'title', title: node.name }, node.name),
            intent === '' ? null : h('div', { className: 'intent' }, intent)),
          h('span', { className: 'dot', 'aria-hidden': 'true' })),
        h('div', { className: 'meta' },
          h('span', null, meta.label),
          h('span', { className: 'sp', 'aria-hidden': 'true' }, '·'),
          h('span', null, executor),
          h('span', {
            className: `orch-chip orch-chip-${status.tone}`,
            'data-orch-status-chip': node.status,
          }, status.label)),
        hasChildren
          ? h('div', { className: 'progress' },
            h('div', { className: 'bar' },
              h('i', { style: { width: `${String(progressPercent)}%` } })),
            h('span', { className: 'num' }, `${String(stats.doneLeaves)}/${String(stats.totalLeaves)}`))
          : null,
        h('div', { className: 'metrics' },
          metrics.map(metric => h('span', {
            key: metric.key,
            className: `metric${metric.tone === undefined ? '' : ` ${metric.tone}`}`,
          },
          metric.value === undefined
            ? metric.label
            : [metric.label, ' ', h('b', { key: 'v' }, metric.value)]))),
        h('div', { className: 'foot' },
          h('div', { className: 'badges' },
            badges.map(badge => h('span', { key: badge.key, className: `badge ${badge.tone}` }, badge.label))),
          disabled
            ? null
            : h('div', { className: 'actions' },
              actionButton('chat', '对话', 'chat', onOpenChat, 'act-chat'),
              actionButton('detail', '详情', 'detail', onOpenDetail)))),
      hasChildren
        ? h('button', {
          type: 'button',
          className: 'collapse',
          'data-act': 'collapse',
          'data-collapse': node.id,
          'aria-expanded': collapsed ? 'false' : 'true',
          'aria-label': `${collapsed ? '展开' : '折叠'} ${node.name} 子树（${String(stats.descendants)} 个节点）`,
          title: collapsed ? `展开 ${String(stats.descendants)} 个节点` : '折叠',
          onClick: (event) => { event.stopPropagation(); onToggleCollapse() },
        }, collapsed ? `+${String(stats.descendants)}` : '−')
        : null)
    }

    /**
     * 画布舞台：布局 / 视口变换（transform）/ 自适应高度 / 边 / 小地图 / 图例 / 空态。
     * 面板与 FAB 由 OverlayRoot 渲染，本组件只负责舞台内部。
     */
    function CanvasStage(props) {
      const {
        data, nodes, edges, selectedNodeId, collapsedIds, openingNodeId, chatErrors, targets,
        panelVisible, resetKey, zoomLabelRef, apiRef, onRefresh, onSelect, onOpenChat,
        onOpenDetail, onToggleCollapse, onDeselect,
      } = props
      const stageRef = React.useRef(null)
      const viewportRef = React.useRef(null)
      const worldRef = React.useRef(null)
      const nodesLayerRef = React.useRef(null)
      const minimapViewRef = React.useRef(null)
      const minimapScaleRef = React.useRef(1)
      const viewRef = React.useRef({ x: 0, y: 0, k: 1 })
      const cardHeightsRef = React.useRef({})
      const measureRoundRef = React.useRef(0)
      const needsInitialFitRef = React.useRef(true)
      const dragRef = React.useRef(null)
      const tierRef = React.useRef('large')
      const [zoomTier, setZoomTier] = React.useState('large')
      const [heightsVersion, setHeightsVersion] = React.useState(0)
      const [focusedNodeId, setFocusedNodeId] = React.useState(null)

      const childrenOf = React.useMemo(() => canvasChildrenMap(nodes), [nodes])
      // P1：折叠只来自本地 `collapsedIds`（不读 `node.collapsed`，不落库）。
      const nodesForLayout = React.useMemo(
        () => nodes.map(node => (collapsedIds.has(node.id) ? { ...node, collapsed: true } : node)),
        [nodes, collapsedIds])
      const layout = React.useMemo(
        () => layoutGraphInlined({ nodes: nodesForLayout, cardHeights: cardHeightsRef.current }),
        // heightsVersion 是刻意依赖：实测高回写后要重排。
        [nodesForLayout, heightsVersion])
      const relationMap = React.useMemo(
        () => (selectedNodeId === null ? null : relationsOfInlined(selectedNodeId, { nodes, edges })),
        [selectedNodeId, nodes, edges])
      const dependencyMaps = React.useMemo(() => canvasDependencyMaps(edges), [edges])
      const visibleNodes = React.useMemo(
        () => nodesForLayout.filter(node => layout.positions.has(node.id)),
        [nodesForLayout, layout])
      const minimapScale = React.useMemo(() => Math.min(
        (MINIMAP_W - MINIMAP_PAD * 2) / Math.max(1, layout.bounds.w),
        (MINIMAP_H - MINIMAP_PAD * 2) / Math.max(1, layout.bounds.h)), [layout])
      const worldWidth = Math.ceil(layout.bounds.w + CANVAS.marginX * 2)
      const worldHeight = Math.ceil(layout.bounds.h + CANVAS.marginY * 2)

      const updateMinimapView = React.useCallback(() => {
        const mmView = minimapViewRef.current
        const stage = stageRef.current
        if (mmView === null || stage === null) return
        const rect = stage.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return
        const view = viewRef.current
        const scale = minimapScaleRef.current
        const innerW = MINIMAP_W - MINIMAP_PAD * 2
        const innerH = MINIMAP_H - MINIMAP_PAD * 2
        let left = MINIMAP_PAD + ((-view.x / view.k) - CANVAS.marginX) * scale
        let top = MINIMAP_PAD + ((-view.y / view.k) - CANVAS.marginY) * scale
        let width = (rect.width / view.k) * scale
        let height = (rect.height / view.k) * scale
        left = Math.min(Math.max(left, MINIMAP_PAD), MINIMAP_PAD + innerW - 8)
        top = Math.min(Math.max(top, MINIMAP_PAD), MINIMAP_PAD + innerH - 8)
        width = Math.max(8, Math.min(width, MINIMAP_PAD + innerW - left))
        height = Math.max(8, Math.min(height, MINIMAP_PAD + innerH - top))
        mmView.style.left = `${String(left)}px`
        mmView.style.top = `${String(top)}px`
        mmView.style.width = `${String(width)}px`
        mmView.style.height = `${String(height)}px`
      }, [])

      /** 只改 `#world` 的 transform + 缩放标签 + 小地图视口矩形（不重排卡片）。 */
      const applyView = React.useCallback(() => {
        const world = worldRef.current
        if (world !== null) {
          const view = viewRef.current
          world.style.transform = `translate(${String(view.x)}px,${String(view.y)}px) scale(${String(view.k)})`
          const label = zoomLabelRef === null || zoomLabelRef === undefined ? null : zoomLabelRef.current
          if (label !== null) label.textContent = `${String(Math.round(view.k * 100))}%`
          const tier = tierForZoomInlined(view.k)
          if (tier !== tierRef.current) {
            const crossingSmall = (tier === 'small') !== (tierRef.current === 'small')
            tierRef.current = tier
            setZoomTier(tier)
            if (crossingSmall) {
              // small tier 隐藏正文/指标/进度：实测高失效，清空后重测。
              cardHeightsRef.current = {}
              measureRoundRef.current = 0
              setHeightsVersion(value => value + 1)
            }
          }
        }
        updateMinimapView()
      }, [updateMinimapView, zoomLabelRef])

      React.useEffect(() => {
        minimapScaleRef.current = minimapScale
        updateMinimapView()
      }, [minimapScale, updateMinimapView])

      const fit = React.useCallback(() => {
        const stage = stageRef.current
        if (stage === null) return
        const rect = stage.getBoundingClientRect()
        const contentW = Math.max(1, layout.bounds.w)
        const contentH = Math.max(1, layout.bounds.h)
        const padL = 30
        // 面板浮在画布右侧：适应画面时给它让位，避免选中节点被面板压住。
        const padR = panelVisible ? 436 : 30
        const padT = 72
        const padB = 96
        const availW = Math.max(240, rect.width - padL - padR)
        const availH = Math.max(240, rect.height - padT - padB)
        const k = Math.min(1.05, Math.max(ZOOM_MIN, Math.min(availW / contentW, availH / contentH)))
        viewRef.current = {
          k,
          x: padL + (availW - contentW * k) / 2 - CANVAS.marginX * k,
          y: padT + (availH - contentH * k) / 2 - CANVAS.marginY * k,
        }
        applyView()
      }, [layout, panelVisible, applyView])

      const zoomAt = React.useCallback((factor, cx, cy) => {
        const view = viewRef.current
        const nextK = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, view.k * factor))
        if (nextK === view.k) return
        let centerX = cx
        let centerY = cy
        if (centerX === undefined || centerY === undefined) {
          const stage = stageRef.current
          const rect = stage === null ? { width: 0, height: 0 } : stage.getBoundingClientRect()
          centerX = rect.width / 2
          centerY = rect.height / 2
        }
        view.x = centerX - (centerX - view.x) * (nextK / view.k)
        view.y = centerY - (centerY - view.y) * (nextK / view.k)
        view.k = nextK
        applyView()
      }, [applyView])

      // 工具栏通过 apiRef 调用；Task 7 的 DX（window.orchestratorUI）会复用这几个方法。
      React.useEffect(() => {
        if (apiRef === null || apiRef === undefined) return undefined
        apiRef.current = {
          fit,
          zoomBy: (factor) => { zoomAt(factor) },
          getView: () => ({ ...viewRef.current, tier: tierRef.current }),
        }
        return () => { apiRef.current = null }
      }, [apiRef, fit, zoomAt])

      // 换 driver/项目/刷新/fixture：视图、实测高、tier 全部归零，等布局收敛后再 fit。
      React.useEffect(() => {
        viewRef.current = { x: 0, y: 0, k: 1 }
        cardHeightsRef.current = {}
        measureRoundRef.current = 0
        tierRef.current = 'large'
        needsInitialFitRef.current = true
        setZoomTier('large')
        setHeightsVersion(value => value + 1)
      }, [resetKey])

      // 滚轮：⌘/Ctrl + 滚轮缩放（光标锚点），普通滚轮平移；只改 transform。
      React.useEffect(() => {
        const viewport = viewportRef.current
        if (viewport === null) return undefined
        const onWheel = (event) => {
          event.preventDefault()
          const rect = viewport.getBoundingClientRect()
          if (event.ctrlKey || event.metaKey) {
            zoomAt(Math.exp(-event.deltaY * 0.0022), event.clientX - rect.left, event.clientY - rect.top)
            return
          }
          viewRef.current.x -= event.deltaX
          viewRef.current.y -= event.deltaY
          applyView()
        }
        viewport.addEventListener('wheel', onWheel, { passive: false })
        return () => { viewport.removeEventListener('wheel', onWheel) }
      }, [applyView, zoomAt])

      // 自适应高度（P0-7 契约）：`#nodes.measuring` 期间动作行强制 display:flex，
      // 逐卡读 `.body.scrollHeight`；有增长就回写并重排，最多 4 轮（首轮 + 3 次回写）。
      React.useEffect(() => {
        const layer = nodesLayerRef.current
        if (layer === null) return
        layer.classList.add('measuring')
        let grew = false
        const heights = cardHeightsRef.current
        for (const card of layer.children) {
          const id = card.getAttribute('data-node-id')
          if (id === null) continue
          const body = card.querySelector('.body')
          if (body === null) continue
          const need = Math.ceil(body.scrollHeight) + 2
          const current = heights[id] ?? 0
          if (need > current + 0.5) {
            heights[id] = need
            grew = true
          }
        }
        layer.classList.remove('measuring')
        if (grew && measureRoundRef.current < 3) {
          measureRoundRef.current += 1
          setHeightsVersion(value => value + 1)
          return
        }
        measureRoundRef.current = 0
        diag.canvas = {
          nodes: visibleNodes.length,
          dependsEdges: edges.filter(edge => edge.type === 'depends').length,
          tier: zoomTier,
          cards: layer.children.length,
        }
        // 记录「内容实测高」快照（通常在首次 fit 前的 large tier）；small tier 内容隐藏后
        // heights 为空，不覆盖，便于 `__orchP1.perf` 报 P0-7 的卡片实测高口径。
        // 只记录「正文可见」档位的实测高（large/medium）；small tier 只回落兜底高，
        // 不覆盖 fit 前的内容高快照。
        const measuredHeights = { ...heights }
        if (Object.keys(measuredHeights).length > 0 && zoomTier !== 'small') {
          diag.measuredCards = { tier: zoomTier, heights: measuredHeights }
        }
        if (needsInitialFitRef.current) {
          needsInitialFitRef.current = false
          fit()
        }
      }, [nodesForLayout, zoomTier, heightsVersion, fit, edges, visibleNodes.length])

      const endDrag = (event) => {
        const drag = dragRef.current
        dragRef.current = null
        const viewport = viewportRef.current
        if (viewport !== null) {
          viewport.classList.remove('dragging')
          if (event !== undefined && typeof viewport.releasePointerCapture === 'function') {
            try {
              viewport.releasePointerCapture(event.pointerId)
            } catch {
              /* 未捕获或已释放：忽略 */
            }
          }
        }
        return drag
      }

      const onPointerDown = (event) => {
        if (event.button !== 0) return
        const target = event.target
        if (target instanceof Element
          && (target.closest('.node') !== null
            || target.closest('[data-act]') !== null
            || target.closest('[data-collapse]') !== null)) return
        dragRef.current = {
          sx: event.clientX,
          sy: event.clientY,
          vx: viewRef.current.x,
          vy: viewRef.current.y,
          moved: false,
        }
        const viewport = viewportRef.current
        if (viewport !== null) {
          viewport.classList.add('dragging')
          if (typeof viewport.setPointerCapture === 'function') {
            try {
              viewport.setPointerCapture(event.pointerId)
            } catch {
              /* pointer capture 不可用：忽略 */
            }
          }
        }
      }

      const onPointerMove = (event) => {
        const drag = dragRef.current
        if (drag === null) return
        const dx = event.clientX - drag.sx
        const dy = event.clientY - drag.sy
        if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true
        viewRef.current.x = drag.vx + dx
        viewRef.current.y = drag.vy + dy
        applyView()
      }

      const onPointerUp = (event) => {
        const drag = endDrag(event)
        if (drag !== null && !drag.moved) onDeselect()
      }

      const onPointerCancel = (event) => { endDrag(event) }

      const onMinimapClick = (event) => {
        const minimap = event.currentTarget
        const rect = minimap.getBoundingClientRect()
        const scale = minimapScaleRef.current
        if (scale <= 0) return
        const worldX = (event.clientX - rect.left - MINIMAP_PAD) / scale + CANVAS.marginX
        const worldY = (event.clientY - rect.top - MINIMAP_PAD) / scale + CANVAS.marginY
        const stage = stageRef.current
        const stageRect = stage === null ? { width: 0, height: 0 } : stage.getBoundingClientRect()
        viewRef.current.x = stageRect.width / 2 - worldX * viewRef.current.k
        viewRef.current.y = stageRect.height / 2 - worldY * viewRef.current.k
        applyView()
      }

      // 边：树边（父子）每个可见节点一条 + 依赖边（仅 depends）。down 用「实线 + 平行 echo」
      // 双线表达（不只靠颜色区分下游，原型 v0.3）。
      const edgeElements = React.useMemo(() => {
        const result = []
        const anchors = canvasAnchors(layout)
        const visibleIds = new Set(visibleNodes.map(node => node.id))
        const byId = new Map(nodes.map(node => [node.id, node]))
        for (const node of visibleNodes) {
          if (node.parentId === null || node.parentId === undefined) continue
          if (!visibleIds.has(node.parentId)) continue
          const parentAnchor = anchors.get(node.parentId)
          const childAnchor = anchors.get(node.id)
          if (parentAnchor === undefined || childAnchor === undefined) continue
          const rel = hierarchyEdgeRel(selectedNodeId, relationMap, node.id, node.parentId)
          const path = canvasCurve(parentAnchor.r, childAnchor.l)
          const key = `h:${node.id}`
          result.push(h('path', {
            key,
            className: `edge${rel === '' ? '' : ` ${rel}`}`,
            'data-edge': key,
            'data-child': node.id,
            'data-parent': node.parentId,
            'data-rel': rel,
            d: path,
          }))
          result.push(h('path', {
            key: `${key}:echo`,
            className: `edge echo${rel === 'down' ? ' on down' : ''}`,
            'data-echo': key,
            'data-rel': rel === 'down' ? 'down' : '',
            d: path,
            transform: 'translate(0,3.2)',
          }))
        }
        for (const edge of edges) {
          if (edge.type !== 'depends') continue
          if (!visibleIds.has(edge.from) || !visibleIds.has(edge.to)) continue
          const fromNode = byId.get(edge.from)
          const toNode = byId.get(edge.to)
          if (fromNode === undefined || toNode === undefined) continue
          // 父子之间的 depends 已被树边表达，跳过避免完全重叠。
          if (toNode.parentId === edge.from) continue
          const fromAnchor = anchors.get(edge.from)
          const toAnchor = anchors.get(edge.to)
          if (fromAnchor === undefined || toAnchor === undefined) continue
          const rel = dependencyEdgeRel(selectedNodeId, relationMap, edge.from, edge.to)
          const path = canvasCurve(fromAnchor.r, toAnchor.l)
          const key = `d:${edge.from}>${edge.to}`
          result.push(h('path', {
            key,
            className: `edge dep${rel === '' ? '' : ` ${rel}`}`,
            'data-edge': key,
            'data-from': edge.from,
            'data-to': edge.to,
            'data-rel': rel,
            markerEnd: 'url(#orch-edge-arrow)',
            d: path,
          }))
          result.push(h('path', {
            key: `${key}:echo`,
            className: `edge dep echo${rel === 'down' ? ' on down' : ''}`,
            'data-echo': key,
            'data-rel': rel === 'down' ? 'down' : '',
            d: path,
            transform: 'translate(0,3.2)',
          }))
        }
        return result
      }, [layout, visibleNodes, nodes, edges, selectedNodeId, relationMap])

      // 列参考线 + 列标题（collabel 带 backdrop-filter，P0-7 偏差 #2 已补）。
      const guideElements = React.useMemo(() => {
        const names = ['项目', '阶段', '泳道', '任务']
        const result = []
        const minY = CANVAS.marginY
        const maxY = CANVAS.marginY + layout.bounds.h
        for (let depth = 0; depth < layout.columns.length; depth += 1) {
          const guideX = CANVAS.marginX + depth * CANVAS.xStep - CANVAS.guideOffset
          result.push(h('div', {
            key: `guide:${String(depth)}`,
            className: 'colguide',
            style: {
              left: `${String(guideX)}px`,
              top: `${String(minY - 58)}px`,
              height: `${String(Math.max(96, maxY - minY + 70))}px`,
            },
          }))
          result.push(h('div', {
            key: `label:${String(depth)}`,
            className: 'collabel',
            style: { left: `${String(guideX + 8)}px`, top: `${String(minY - 84)}px` },
          }, names[depth] ?? `L${String(depth + 1)}`))
        }
        return result
      }, [layout])

      const cardElements = visibleNodes.map((node) => {
        const position = layout.positions.get(node.id)
        if (position === undefined) return null
        const childCount = (childrenOf.get(node.id) ?? []).length
        const stats = childCount > 0 ? canvasContainerStats(nodes, childrenOf, node.id) : null
        const chatPhase = openingNodeId === node.id
          ? 'opening'
          : chatErrors[node.id] !== undefined
            ? 'error'
            : targets[node.id] !== undefined ? 'ready' : 'idle'
        return h(CanvasCard, {
          key: node.id,
          node,
          position,
          selected: node.id === selectedNodeId,
          relation: relationMap === null ? '' : relationMap.get(node.id) ?? '',
          focused: node.id === focusedNodeId,
          opening: openingNodeId === node.id,
          collapsed: collapsedIds.has(node.id),
          childCount,
          stats,
          depUp: dependencyMaps.upstream.get(node.id) ?? 0,
          depDown: dependencyMaps.downstream.get(node.id) ?? 0,
          chatPhase,
          onSelect: () => { onSelect(node) },
          onOpenChat: () => { onOpenChat(node) },
          onOpenDetail: () => { onOpenDetail(node) },
          onToggleCollapse: () => { onToggleCollapse(node.id) },
          onFocusChange: (id) => { setFocusedNodeId(id) },
        })
      })

      const minimapNodes = visibleNodes.map((node) => {
        const position = layout.positions.get(node.id)
        if (position === undefined) return null
        const color = node.status === 'running'
          ? 'var(--orch-accent,#4d6bfe)'
          : node.status === 'done'
            ? 'var(--orch-green,#1f9d55)'
            : node.status === 'blocked' || node.status === 'failed'
              ? 'var(--orch-red,#d64545)'
              : node.status === 'stale' || node.status === 'awaiting-human'
                ? 'var(--orch-amber,#8a4f08)'
                : 'var(--orch-text-3,#6b7178)'
        return h('i', {
          key: node.id,
          className: 'mm-node',
          'data-node-id': node.id,
          style: {
            left: `${String(MINIMAP_PAD + position.x * minimapScale)}px`,
            top: `${String(MINIMAP_PAD + position.y * minimapScale)}px`,
            width: `${String(Math.max(2, position.w * minimapScale))}px`,
            height: `${String(Math.max(2, position.h * minimapScale))}px`,
            background: color,
          },
        })
      })

      const legendDots = [
        { key: 'running', label: '运行中', cls: 'run' },
        { key: 'ready', label: '就绪', cls: 'ready' },
        { key: 'done', label: '完成', cls: 'done' },
        { key: 'stale', label: '过期', cls: 'stale' },
        { key: 'blocked', label: '受阻', cls: 'blocked' },
      ]
      const legendLines = [
        { key: 'up', label: '上游', cls: 'ln-up' },
        { key: 'down', label: '下游', cls: 'ln-down' },
        { key: 'sib', label: '兄弟', cls: 'ln-sib' },
      ]

      // 空态：数据未就绪 / 无项目 / 项目无节点。画布骨架仍保留（同壳）。
      if (data.phase !== 'ready' || nodes.length === 0) {
        const phase = data.phase === 'ready' ? 'no-nodes' : data.phase
        const title = data.phase === 'loading' ? '读取编排项目…'
          : data.phase === 'error' ? '读取失败'
            : data.phase === 'empty' ? '当前工作区还没有编排项目'
              : data.phase === 'idle' ? '准备中…'
                : `项目「${data.project === null ? '未命名' : data.project.name}」还没有节点`
        const detail = data.phase === 'loading' ? '正在读取当前工作区的编排项目与节点。'
          : data.phase === 'error' ? data.error ?? '未知错误'
            : data.phase === 'empty' ? '让 agent 用 orch_project 创建项目（action:create），或点「刷新」重读。'
              : data.phase === 'idle' ? '打开覆盖层后读取项目。'
                : '让 agent 用 orch_node 建根节点（kind:project，parentId:null），或点「刷新」重读。'
        return h('div', {
          className: 'orch-canvas',
          'data-orch-surface': 'canvas',
          'data-orch-stage': 'canvas',
        },
        h('div', { className: 'orch-empty', 'data-orch-state': phase },
          h('strong', null, title),
          h('span', null, detail),
          (data.phase === 'error' || data.phase === 'empty' || data.phase === 'ready') && data.phase !== 'loading' && data.phase !== 'idle'
            ? h('button', {
              type: 'button',
              className: 'orch-btn',
              'data-orch-act': 'refresh',
              onClick: onRefresh,
            }, svgIcon('refresh', 12), '刷新')
            : null))
      }

      return h('div', {
        ref: stageRef,
        className: 'orch-canvas',
        'data-orch-surface': 'canvas',
        'data-orch-stage': 'canvas',
      },
      h('div', {
        className: 'orch-viewport',
        ref: viewportRef,
        onPointerDown,
        onPointerMove,
        onPointerUp,
        onPointerCancel,
      },
      h('div', {
        id: 'world',
        ref: worldRef,
        className: 'orch-world',
        'data-zoom-tier': zoomTier,
        // `#world` 需要实际尺寸：网格背景 + 让列标题/胶囊的负坐标可见。
        style: { width: `${String(worldWidth)}px`, height: `${String(worldHeight)}px` },
      },
      h('svg', {
        id: 'edges',
        className: 'orch-edges',
        width: worldWidth,
        height: worldHeight,
        'aria-hidden': 'true',
      },
      h('defs', null,
        h('marker', {
          id: 'orch-edge-arrow',
          viewBox: '0 0 8 8',
          refX: 7,
          refY: 4,
          markerWidth: 6,
          markerHeight: 6,
          orient: 'auto',
        }, h('path', { d: 'M0 0 8 4 0 8Z', fill: 'var(--orch-border-strong,#d9d9d3)' }))),
      edgeElements),
      h('div', { className: 'orch-guides', 'aria-hidden': 'true' }, guideElements),
      h('div', { id: 'nodes', ref: nodesLayerRef, className: 'orch-nodes' }, cardElements))),
      h('div', {
        className: 'orch-minimap',
        'data-orch-minimap': 'true',
        role: 'group',
        'aria-label': '画布小地图：点击导航',
        title: '画布小地图：点击导航',
        onClick: onMinimapClick,
      },
      h('div', { className: 'orch-mm-nodes', 'data-orch-mm-nodes': 'true' }, minimapNodes),
      h('div', { className: 'mm-view', 'data-orch-mm-view': 'true', ref: minimapViewRef })),
      h('div', { className: 'orch-legend', 'data-orch-legend': 'true' },
        legendDots.map(item => h('span', { key: item.key, className: 'orch-legend-item' },
          h('i', { className: `lg-dot lg-${item.cls}`, 'aria-hidden': 'true' }), item.label)),
        legendLines.map(item => h('span', { key: item.key, className: 'orch-legend-item' },
          h('i', { className: `lg-line ${item.cls}`, 'aria-hidden': 'true' }), item.label))))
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

    /** 覆盖层级 error boundary：覆盖层自身渲染异常时给出可关闭的错误面板（不白屏）。 */
    class OverlayBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error) {
        pushDiagError('overlay-render', error)
      }

      render() {
        if (this.state.error === null) return this.props.children
        const message = this.state.error instanceof Error ? this.state.error.message : String(this.state.error)
        return h('div', {
          'data-orch-surface': 'shell.overlay',
          style: {
            position: 'fixed', inset: 0, zIndex: 1001, display: 'flex', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24,
            textAlign: 'center', font: '13px/1.6 system-ui, sans-serif', overflowWrap: 'anywhere',
            color: 'var(--dsw-alias-state-error-primary, #c0392b)',
            background: 'var(--dsw-alias-bg-base, #ffffff)',
          },
        },
        h('strong', null, '编排台覆盖层渲染出错'),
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
            dispatchPanel({ type: 'close-overlay' })
            this.setState({ error: null })
          },
        }, '关闭覆盖层'))
      }
    }

    /**
     * 覆盖层根：数据层（project list / state）+ 顶栏 + 舞台 + 悬浮面板 + FAB + 快捷键。
     *
     * 关闭时 `return null`（面板 unmount → release 会话），但组件本身常驻，选中/已打开
     * 的节点会话绑定（targets）与面板状态在模块级 store / 本组件 state 里保留，重开后恢复。
     */
    function OverlayRoot(props) {
      const slotProps = props === null || typeof props !== 'object' ? {} : props
      const renderFactorySlot = slotProps.renderFactorySlot
      const SessionProvider = slotProps.SessionProvider
      const panel = usePanelState()
      const noSelection = panel.selectedNodeId === null
      // 无选中：面板以 no-selection 空态显示（tabs 禁用）。选中后由 open/collapsed 决定隐藏。
      const panelHidden = !noSelection && (!panel.open || panel.collapsed)
      const panelVisible = panel.overlayOpen && !panelHidden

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
      /** 画布本地折叠集合（P1 不落库、不调 host；换项目/刷新时清空）。 */
      const [collapsedIds, setCollapsedIds] = React.useState(() => new Set())
      /** 画布调试 fixture（`window.__orchP1.perf(count)`；null = 真实数据）。 */
      const [fixture, setFixture] = React.useState(null)
      /** CanvasStage 暴露的命令（fit / zoomBy），工具栏按钮通过它操作视图。 */
      const canvasApiRef = React.useRef(null)
      /** 缩放百分比标签：CanvasStage 直接改 textContent，避免整棵卡片树重渲染。 */
      const zoomLabelRef = React.useRef(null)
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

      // 数据层：打开覆盖层时读 driver session → project list → state（只读，不回写）。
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

          // driver 变了（用户在原生会话间切换后再开覆盖层）：**在请求返回前**就清掉上一
          // driver 的节点会话绑定，否则重开覆盖层会先渲染旧 driver 的 ghost reference。
          if (loadedDriverRef.current !== null && loadedDriverRef.current !== driverId) {
            setTargets({})
            setChatErrors({})
            setOpeningNodeId(null)
            openingRef.current = null
            // 选中节点属于上一 driver 的项目视图：一起清掉，重开覆盖层回到 no-selection。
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

      const selectNode = React.useCallback((node, tab) => {
        if (node === null || node === undefined || typeof node.id !== 'string') return
        dispatchPanel({ type: 'select', nodeId: node.id })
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

      // ── 画布（Task 6）：数据派生 / 本地折叠 / 视图命令 / 性能 fixture ──
      // fixture 只由 `window.__orchP1.perf(count)` 设置（调试用，不入库、不落盘）。
      const canvasProject = fixture === null ? data.project : fixture.project
      const canvasNodes = fixture === null ? data.nodes : fixture.nodes
      const canvasEdges = fixture === null ? data.edges : fixture.edges
      const canvasResetKey = `${data.driverId ?? ''}:${data.project === null ? '' : data.project.id}:${String(reloadToken)}:${fixture === null ? 'live' : `perf-${String(fixture.count)}-${String(fixture.nonce)}`}`

      // 换 driver/项目/刷新/切 fixture：清空折叠（CanvasStage 以 key 重挂载重置视图与实测高）。
      React.useEffect(() => {
        setCollapsedIds(new Set())
      }, [canvasResetKey])

      const toggleCollapse = React.useCallback((nodeId) => {
        setCollapsedIds((previous) => {
          const next = new Set(previous)
          if (next.has(nodeId)) next.delete(nodeId)
          else next.add(nodeId)
          return next
        })
      }, [])

      const collapseAll = React.useCallback(() => {
        const parents = new Set()
        for (const node of canvasNodes) {
          if (node.parentId !== null && node.parentId !== undefined) parents.add(node.parentId)
        }
        setCollapsedIds(parents)
      }, [canvasNodes])

      const expandAll = React.useCallback(() => { setCollapsedIds(new Set()) }, [])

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
        /** `#nodes` 的稳定签名：卡高 + .body.scrollHeight + tier + world transform + measuring。 */
        const settleSignature = () => {
          const layer = typeof document === 'undefined' ? null : document.getElementById('nodes')
          if (layer === null) return null
          const world = document.getElementById('world')
          const cards = [...layer.children].map((card) => {
            const body = card.querySelector('.body')
            return `${card.style.height}:${body === null ? '' : String(Math.ceil(body.scrollHeight))}`
          })
          const tier = world === null ? '' : `${String(world.getAttribute('data-zoom-tier'))}:${String(world.style.transform ?? '')}`
          return `${cards.join('|')}::${tier}::${layer.classList.contains('measuring') ? 'measuring' : 'idle'}`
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
          // 调试便利：覆盖层没开时先打开，否则没有 #nodes 可测。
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
          const layer = typeof document === 'undefined' ? null : document.getElementById('nodes')
          const cards = layer === null ? [] : [...layer.querySelectorAll('.node')]
          // offsetHeight = 布局高，不受 #world 的 scale 影响（getBoundingClientRect 会被缩放）。
          const cardHeight = card => card.offsetHeight
          const leafHeights = cards.filter(card => card.querySelector('[data-act="collapse"]') === null).map(cardHeight)
          const containerHeights = cards.filter(card => card.querySelector('[data-act="collapse"]') !== null).map(cardHeight)
          const settledHeight = { leaf: summarize(leafHeights), container: summarize(containerHeights) }
          // P0-7 卡片实测高口径：首次收敛（fit 前，通常 large tier）的内容高；small tier 会
          // 隐藏正文/指标，收敛后高度回落到 136/124 兜底，因此两组都返回、别混用。
          let cardHeightMeasured = null
          let contentTier = null
          const measured = diag.measuredCards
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
          const missing = cards.length === 0 ? nodeAttrs.slice() : nodeAttrs.filter(attr => !cards[0].hasAttribute(attr))
          const world = typeof document === 'undefined' ? null : document.getElementById('world')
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
            tier: world === null ? null : world.getAttribute('data-zoom-tier'),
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

      // 全局快捷键（只在本覆盖层打开且焦点不在输入框时生效）：
      //   Esc  先收起面板（若可见），再关闭覆盖层（原型级联）；
      //   O    切换面板（收起 ↔ 展开）。
      React.useEffect(() => {
        if (!panel.overlayOpen) return undefined
        const onKeyDown = (event) => {
          if (event.isComposing === true) return
          const target = event.target
          const typing = target instanceof Element && (
            target.tagName === 'INPUT'
            || target.tagName === 'TEXTAREA'
            || target.tagName === 'SELECT'
            || target.isContentEditable === true
          )
          if (typing) return
          const state = getPanelSnapshot()
          if (event.key === 'Escape') {
            event.preventDefault()
            if (state.selectedNodeId !== null && state.open && !state.collapsed) {
              dispatchPanel({ type: 'collapse' })
              return
            }
            if (state.overlayOpen) dispatchPanel({ type: 'close-overlay' })
            return
          }
          if (event.metaKey === true || event.ctrlKey === true || event.altKey === true) return
          if (event.key === 'o' || event.key === 'O') {
            event.preventDefault()
            if (state.selectedNodeId === null) return
            if (state.open && !state.collapsed) dispatchPanel({ type: 'collapse' })
            else dispatchPanel({ type: 'expand' })
          }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => { window.removeEventListener('keydown', onKeyDown) }
      }, [panel.overlayOpen])

      if (!panel.overlayOpen) return null

      const fabVisible = !noSelection && panelHidden
      const nodes = data.nodes
      const projectName = data.project === null ? '未选择项目' : data.project.name

      return h('div', {
        className: 'orch-overlay',
        'data-orch-surface': 'shell.overlay',
        'data-surface': 'shell.overlay',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '编排台',
      },
      h('style', null, OVERLAY_CSS),
      h('header', { className: 'orch-toolbar', 'data-orch-toolbar': 'true' },
        h('span', { className: 'orch-title' }, '编排台'),
        h('span', { className: 'orch-sep', 'aria-hidden': 'true' }),
        h('span', {
          className: 'orch-project-name',
          'data-orch-project': data.project === null ? '' : data.project.id,
          title: projectName,
        }, projectName),
        canvasNodes.length === 0
          ? null
          : h('span', { className: 'orch-count', 'data-orch-node-count': String(canvasNodes.length) }, `${String(canvasNodes.length)} 个节点`),
        h('span', { style: { flex: 1 } }),
        h('span', { className: 'orch-tools' },
          h('span', {
            className: 'orch-search',
            'data-orch-placeholder': 'search',
            title: '搜索节点（Task 7 接入 / 快捷键）',
          }, svgIcon('search', 12), '搜索节点'),
          h('button', {
            type: 'button',
            className: 'orch-btn',
            'data-orch-tool': 'zoom-out',
            title: '缩小',
            disabled: canvasNodes.length === 0,
            onClick: () => { if (canvasApiRef.current !== null) canvasApiRef.current.zoomBy(0.8) },
          }, svgIcon('minus', 12)),
          h('span', { ref: zoomLabelRef, className: 'orch-zoom', 'data-orch-tool': 'zoom-label' }, '100%'),
          h('button', {
            type: 'button',
            className: 'orch-btn',
            'data-orch-tool': 'zoom-in',
            title: '放大',
            disabled: canvasNodes.length === 0,
            onClick: () => { if (canvasApiRef.current !== null) canvasApiRef.current.zoomBy(1.25) },
          }, svgIcon('plus', 12)),
          h('button', {
            type: 'button',
            className: 'orch-btn',
            'data-orch-tool': 'fit',
            title: '适应画面',
            disabled: canvasNodes.length === 0,
            onClick: () => { if (canvasApiRef.current !== null) canvasApiRef.current.fit() },
          }, svgIcon('layout', 12), '适应'),
          h('button', {
            type: 'button',
            className: 'orch-btn',
            'data-orch-tool': 'collapse-all',
            title: '折叠全部容器（本地折叠，不落库）',
            disabled: canvasNodes.length === 0,
            onClick: collapseAll,
          }, svgIcon('collapseAll', 12), '折叠'),
          h('button', {
            type: 'button',
            className: 'orch-btn',
            'data-orch-tool': 'expand-all',
            title: '展开全部节点（本地折叠，不落库）',
            disabled: canvasNodes.length === 0,
            onClick: expandAll,
          }, svgIcon('expandAll', 12), '展开'),
          h('button', {
            type: 'button',
            className: 'orch-btn',
            'data-orch-tool': 'refresh',
            title: '重新读取项目与节点',
            onClick: refresh,
          }, svgIcon('refresh', 12), '刷新')),
        h('button', {
          type: 'button',
          className: 'orch-btn orch-return',
          'data-orch-act': 'back',
          title: '关闭覆盖层，回到原生对话（Esc）',
          onClick: () => dispatchPanel({ type: 'close-overlay' }),
        }, svgIcon('back', 12), '返回对话')),
      h(CanvasStage, {
        key: canvasResetKey,
        data: { ...data, project: canvasProject, nodes: canvasNodes, edges: canvasEdges },
        nodes: canvasNodes,
        edges: canvasEdges,
        selectedNodeId: fixture === null ? panel.selectedNodeId : null,
        collapsedIds,
        openingNodeId: fixture === null ? openingNodeId : null,
        chatErrors: fixture === null ? chatErrors : {},
        targets: fixture === null ? targets : {},
        panelVisible,
        resetKey: canvasResetKey,
        zoomLabelRef,
        apiRef: canvasApiRef,
        onRefresh: refresh,
        onSelect: selectNode,
        onOpenChat: openNodeChat,
        onOpenDetail: (node) => { selectNode(node, 'detail') },
        onToggleCollapse: toggleCollapse,
        // 画布点空白 → reducer `deselect`（清空选中并关闭面板；Task 5 已有逻辑）。
        onDeselect: () => { dispatchPanel({ type: 'deselect' }) },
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
        onClose: () => dispatchPanel({ type: 'close-panel' }),
        onCollapse: () => dispatchPanel({ type: 'collapse' }),
        onOpenChat: () => { if (selectedNode !== null) openNodeChat(selectedNode) },
      }))
    }

    // ───────────────────────── 侧栏底部入口 ─────────────────────────

    /** 侧栏底部「编排台」入口（rail 宽度下只显示图标）。样式内联：覆盖层 CSS 只在覆盖层内生效。 */
    function EntryButton(props) {
      const wide = props !== null && typeof props === 'object' && props.wide === true
      const panel = usePanelState()
      const open = panel.overlayOpen
      return h('button', {
        'data-orch-entry': 'true',
        'data-orch-entry-open': open ? 'true' : 'false',
        type: 'button',
        title: open ? '关闭编排台覆盖层' : '打开编排台覆盖层',
        'aria-pressed': open,
        onClick: () => { dispatchPanel({ type: 'toggle-overlay' }) },
        style: {
          display: 'inline-flex', alignItems: 'center', justifyContent: wide ? 'flex-start' : 'center',
          gap: 8, width: wide ? '100%' : 36, height: wide ? 42 : 36,
          margin: wide ? '8px 0 0' : '0', padding: wide ? '0 10px 0 8px' : 0,
          border: 'none', borderRadius: wide ? 12 : 999,
          background: open ? 'var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.06))' : 'transparent',
          color: 'var(--dsw-alias-label-primary, #1f1f1f)',
          font: 'inherit', fontSize: 14, cursor: 'pointer', overflow: 'hidden',
        },
      },
      h('span', { 'aria-hidden': 'true', style: { fontSize: 16, lineHeight: 1, flex: 'none' } }, '▦'),
      wide
        ? h('span', {
          style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        }, '编排台')
        : null)
    }

    // ───────────────────────── 覆盖层 CSS（照原型 v0.4；token 优先，字面值仅 fallback）─────────────────────────
    const OVERLAY_CSS = `
.orch-overlay{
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
  position:fixed;inset:0;z-index:1000;display:flex;flex-direction:column;
  min-width:0;min-height:0;background:var(--orch-bg);color:var(--orch-text);
  font-size:13px;line-height:1.5;pointer-events:auto;
}
/* 覆盖层内统一 border-box（同原型全局重置）：卡片宽度 268 / 高度测量都依赖它；
   只作用于覆盖层，避免影响宿主其它 UI。 */
.orch-overlay,.orch-overlay *{box-sizing:border-box}
.orch-overlay svg{display:block;flex:none}
.orch-toolbar{flex:none;display:flex;align-items:center;gap:10px;height:48px;padding:0 16px;
  border-bottom:1px solid var(--orch-border);background:var(--orch-bg);min-width:0;overflow:hidden}
.orch-title{font-size:14px;font-weight:600;letter-spacing:.01em;flex:none}
.orch-sep{width:1px;height:18px;background:var(--orch-border);flex:none}
.orch-project-name{font-size:12px;color:var(--orch-text-2);max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-count{font-size:11px;color:var(--orch-text-3);font-variant-numeric:tabular-nums;white-space:nowrap}
.orch-tools{display:flex;align-items:center;gap:4px;min-width:0}
.orch-search{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border-radius:8px;
  border:1px dashed var(--orch-border);background:transparent;color:var(--orch-text-3);
  font-size:11px;white-space:nowrap;cursor:not-allowed;opacity:.85;flex:none}
.orch-zoom{font-size:10.5px;color:var(--orch-text-2);min-width:40px;text-align:center;font-variant-numeric:tabular-nums}
.orch-btn{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:8px;
  border:1px solid var(--orch-border);background:var(--orch-surface);color:var(--orch-text-2);
  font:inherit;font-size:11px;line-height:16px;cursor:pointer;white-space:nowrap}
.orch-btn:hover{color:var(--orch-text);border-color:var(--orch-border-strong)}
.orch-btn:disabled{opacity:.5;cursor:not-allowed}
.orch-return:hover{color:var(--orch-text)}
.orch-canvas{position:relative;flex:1;min-width:0;min-height:0;overflow:hidden;background:var(--orch-canvas-bg)}
.orch-viewport{position:absolute;inset:0;overflow:hidden;cursor:grab;touch-action:none}
.orch-viewport.dragging{cursor:grabbing}
.orch-canvas #world{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform;
  background-image:radial-gradient(circle at 1px 1px,color-mix(in srgb,var(--dsw-alias-border-l2,#d5d5cf) 62%,transparent) 1.1px,transparent 0);
  background-size:22px 22px}
.orch-canvas #edges{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.orch-canvas .edge{fill:none;stroke:var(--orch-border-strong,#d9d9d3);stroke-width:1.7;transition:opacity .16s,stroke .16s}
.orch-canvas .edge.dep{stroke-dasharray:5 5;stroke-width:1.2;opacity:.42}
.orch-canvas .edge.up{stroke:var(--orch-amber,#8a4f08);opacity:1;stroke-width:2.2}
.orch-canvas .edge.down{stroke:var(--orch-accent,#4d6bfe);opacity:1;stroke-width:2.2}
.orch-canvas .edge.dep.up,.orch-canvas .edge.dep.down{stroke-dasharray:6 4}
.orch-canvas .edge.dim{opacity:.1}
.orch-canvas .edge.echo{display:none;stroke-width:2.2}
.orch-canvas .edge.echo.on{display:block}
.orch-guides{position:absolute;left:0;top:0}
.orch-canvas .colguide{position:absolute;width:0;border-left:1px dashed var(--orch-border);pointer-events:none}
.orch-canvas .collabel{position:absolute;font-size:11px;font-weight:600;letter-spacing:.1em;color:var(--orch-text-3);pointer-events:none;white-space:nowrap;width:max-content;
  text-transform:uppercase;padding:3px 8px;border-radius:6px;background:color-mix(in srgb,var(--orch-canvas-bg) 82%,transparent);backdrop-filter:blur(4px)}
.orch-canvas #nodes{position:absolute;left:0;top:0;width:0;height:0}
.orch-canvas .node{position:absolute;width:268px;background:var(--orch-surface);border:1px solid var(--orch-border);border-radius:12px;
  box-shadow:0 1px 2px rgba(16,24,40,.06),0 6px 16px rgba(16,24,40,.06);cursor:default;user-select:none;overflow:visible;
  transition:box-shadow .16s,border-color .16s,opacity .18s,outline-color .16s}
.orch-canvas .node .body{position:absolute;inset:0;padding:10px 12px;overflow:hidden;border-radius:11px}
.orch-canvas .node:hover{border-color:var(--orch-border-strong);box-shadow:0 2px 6px rgba(16,24,40,.06),0 12px 28px rgba(16,24,40,.10);transform:translateY(-1px)}
.orch-canvas .node:active{transform:translateY(0) scale(.994)}
.orch-canvas .node:focus-visible{outline:2px solid var(--orch-accent);outline-offset:3px}
.orch-canvas .node.is-disabled{opacity:.5;filter:grayscale(.35);cursor:not-allowed}
.orch-canvas .node.is-disabled:hover{border-color:var(--orch-border);box-shadow:0 1px 2px rgba(16,24,40,.06);transform:none}
.orch-canvas .node.is-loading .dot{background:transparent;border:2px solid color-mix(in srgb,var(--orch-accent,#4d6bfe) 28%,transparent);border-top-color:var(--orch-accent);animation:orch-spin .8s linear infinite}
.orch-canvas .node.is-loading .metrics{opacity:.55}
@keyframes orch-spin{to{transform:rotate(360deg)}}
.orch-canvas .node .row1{display:flex;align-items:flex-start;gap:8px}
.orch-kindicon{width:22px;height:22px;flex:none;border-radius:6px;display:flex;align-items:center;justify-content:center;margin-top:1px}
.orch-kindicon svg{width:13px;height:13px}
.orch-canvas .node .tt{flex:1;min-width:0}
.orch-canvas .node .title{font-size:13.5px;line-height:18px;font-weight:650;color:var(--orch-text);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.orch-canvas .node .intent{margin-top:3px;font-size:11px;line-height:15px;color:var(--orch-text-2);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.orch-canvas .node .dot{width:8px;height:8px;border-radius:50%;flex:none;margin-top:5px;background:var(--orch-text-3)}
.orch-canvas .node .meta{display:flex;align-items:center;gap:6px;margin-top:7px;font-size:10.5px;color:var(--orch-text-3);white-space:nowrap;min-width:0}
.orch-canvas .node .meta .sp{opacity:.6}
.orch-canvas .node .meta .orch-chip{margin-left:auto}
.orch-canvas .node .metrics{display:flex;align-items:center;gap:4px;margin-top:7px;flex-wrap:wrap}
.orch-canvas .metric{font-size:10px;line-height:17px;padding:0 6px;border-radius:5px;background:var(--orch-slate-soft);color:var(--orch-text-2);white-space:nowrap;font-variant-numeric:tabular-nums}
.orch-canvas .metric b{font-weight:650;color:var(--orch-text)}
.orch-canvas .metric.ok{background:var(--orch-green-soft);color:var(--orch-green)}
.orch-canvas .metric.warn{background:var(--orch-amber-soft);color:var(--orch-amber)}
.orch-canvas .metric.err{background:var(--orch-red-soft);color:var(--orch-red)}
.orch-canvas .node .foot{display:flex;align-items:center;gap:4px;margin-top:7px;min-height:18px}
.orch-canvas .node .badges{display:flex;align-items:center;gap:4px;flex-wrap:wrap;min-width:0}
.orch-canvas .badge{font-size:9.5px;line-height:16px;padding:0 6px;border-radius:4px;background:var(--orch-slate-soft);color:var(--orch-text-2);white-space:nowrap}
.orch-canvas .badge.lock{background:var(--orch-violet-soft);color:var(--orch-violet)}
.orch-canvas .badge.gate{background:var(--orch-amber-soft);color:var(--orch-amber)}
.orch-canvas .badge.human{background:var(--orch-slate-soft);color:var(--orch-text-2)}
.orch-canvas .badge.muted{background:var(--orch-slate-soft);color:var(--orch-text-2)}
.orch-canvas .node .progress{margin-top:6px;display:flex;align-items:center;gap:7px}
.orch-canvas .node .bar{flex:1;height:5px;border-radius:3px;background:var(--orch-slate-soft);overflow:hidden}
.orch-canvas .node .bar i{display:block;height:100%;border-radius:3px;background:var(--orch-green);transition:width .3s}
.orch-canvas .node .num{font-size:10px;color:var(--orch-text-3);font-variant-numeric:tabular-nums}
.orch-canvas .node .actions{display:none;gap:3px;margin-left:auto;flex:none}
.orch-canvas .node:hover .actions,.orch-canvas .node.sel .actions,.orch-canvas .node:focus-visible .actions{display:flex}
.orch-canvas #nodes.measuring .node .actions{display:flex}
.orch-canvas .node .act{font-size:10.5px;padding:2px 8px;border-radius:5px;color:var(--orch-text-2);display:flex;align-items:center;gap:4px;white-space:nowrap;border:1px solid transparent;background:none;cursor:pointer}
.orch-canvas .node .act svg{width:11px;height:11px}
.orch-canvas .node .act:hover{background:var(--orch-accent-soft);color:var(--orch-accent)}
.orch-canvas .node[data-chat="ready"] .act-chat{background:var(--orch-accent-soft);color:var(--orch-accent)}
.orch-canvas .node[data-chat="opening"] .act-chat{opacity:.6;cursor:progress}
.orch-canvas .node[data-chat="error"] .act-chat{background:var(--orch-red-soft);color:var(--orch-red)}
.orch-chip{font-size:10px;line-height:16px;padding:0 6px;border-radius:20px;font-weight:600;white-space:nowrap;flex:none}
.orch-chip-slate{background:var(--orch-slate-soft);color:var(--orch-slate)}
.orch-chip-accent{background:var(--orch-accent-soft);color:var(--orch-accent)}
.orch-chip-green{background:var(--orch-green-soft);color:var(--orch-green)}
.orch-chip-amber{background:var(--orch-amber-soft);color:var(--orch-amber)}
.orch-chip-red{background:var(--orch-red-soft);color:var(--orch-red)}
.orch-canvas .node.s-running .dot{background:var(--orch-accent);animation:orch-pulse 1.8s infinite}
.orch-canvas .node.s-running{border-color:color-mix(in srgb,var(--orch-accent,#4d6bfe) 36%,var(--orch-border))}
@keyframes orch-pulse{0%{box-shadow:0 0 0 0 rgba(77,107,254,.4)}70%{box-shadow:0 0 0 7px rgba(77,107,254,0)}100%{box-shadow:0 0 0 0 rgba(77,107,254,0)}}
.orch-canvas .node.s-done .dot{background:var(--orch-green)}
.orch-canvas .node.s-ready .dot{background:transparent;box-shadow:inset 0 0 0 1.5px var(--orch-text-3)}
.orch-canvas .node.s-blocked .dot{background:var(--orch-red)}
.orch-canvas .node.s-stale .dot{background:var(--orch-amber)}
.orch-canvas .node.s-awaiting-human .dot{background:var(--orch-amber)}
.orch-canvas .node.s-failed .dot{background:var(--orch-red)}
.orch-canvas .node.s-cancelled .dot{background:transparent;box-shadow:inset 0 0 0 1.5px var(--orch-text-3)}
.orch-canvas .node.s-draft{border-style:dashed;background:transparent}
.orch-canvas .node.s-draft .dot{background:transparent;box-shadow:inset 0 0 0 1.5px var(--orch-text-3)}
.orch-canvas .node.sel{outline:2.5px solid var(--orch-accent);outline-offset:2px;border-color:transparent}
.orch-canvas .node.rel-up{outline:2px solid var(--orch-amber);outline-offset:2px}
.orch-canvas .node.rel-down{outline:3px double var(--orch-accent);outline-offset:2px}
.orch-canvas .node.rel-sib{outline:2px dashed var(--orch-violet);outline-offset:2px}
.orch-canvas .node.rel-dim{background:color-mix(in srgb,var(--orch-surface) 58%,var(--orch-canvas-bg));border-color:var(--orch-border);box-shadow:none}
.orch-canvas .node.rel-dim .orch-kindicon{opacity:.6}
.orch-canvas .node.rel-dim .metrics,.orch-canvas .node.rel-dim .foot{opacity:.75}
.orch-canvas .node .collapse{position:absolute;right:-12px;top:50%;transform:translateY(-50%);height:22px;min-width:22px;padding:0 5px;border-radius:11px;
  background:var(--orch-surface);border:1px solid var(--orch-border);color:var(--orch-text-2);display:flex;align-items:center;justify-content:center;
  box-shadow:0 1px 2px rgba(16,24,40,.06);font-size:10.5px;line-height:1;z-index:3;font-variant-numeric:tabular-nums;font-family:inherit;cursor:pointer}
.orch-canvas .node .collapse:hover{background:var(--orch-accent-soft);color:var(--orch-accent);border-color:transparent}
.orch-canvas #world[data-zoom-tier="small"] .node{padding:9px 11px}
.orch-canvas #world[data-zoom-tier="small"] .node .body{padding:9px 11px}
.orch-canvas #world[data-zoom-tier="small"] .node .intent,
.orch-canvas #world[data-zoom-tier="small"] .node .meta,
.orch-canvas #world[data-zoom-tier="small"] .node .metrics,
.orch-canvas #world[data-zoom-tier="small"] .node .progress{display:none}
.orch-canvas #world[data-zoom-tier="small"] .node .dot{width:10px;height:10px;margin-top:3px;border-radius:50%}
.orch-canvas #world[data-zoom-tier="small"] .node.s-blocked .dot{border-radius:2px;transform:rotate(45deg)}
.orch-canvas #world[data-zoom-tier="small"] .node.s-stale .dot{border-radius:0;clip-path:polygon(50% 0,100% 100%,0 100%)}
.orch-canvas #world[data-zoom-tier="small"] .node.s-done .dot{border-radius:50%}
.orch-canvas #world[data-zoom-tier="small"] .node .badge{width:8px;height:8px;min-width:8px;padding:0;border-radius:50%;font-size:0;line-height:0;color:transparent;overflow:hidden}
.orch-canvas #world[data-zoom-tier="small"] .badge.lock{background:var(--orch-violet)}
.orch-canvas #world[data-zoom-tier="small"] .badge.gate{background:var(--orch-amber)}
.orch-canvas #world[data-zoom-tier="small"] .badge.human,.orch-canvas #world[data-zoom-tier="small"] .badge.muted{background:var(--orch-slate)}
.orch-minimap{position:absolute;left:16px;bottom:56px;width:184px;height:118px;z-index:30;background:var(--orch-surface);
  border:1px solid var(--orch-border);border-radius:10px;box-shadow:0 2px 6px rgba(16,24,40,.06),0 12px 28px rgba(16,24,40,.10);
  overflow:hidden;cursor:pointer}
.orch-mm-nodes{position:absolute;inset:0}
.orch-minimap .mm-node{position:absolute;border-radius:1.5px;opacity:.75}
.orch-minimap .mm-view{position:absolute;border:1.5px solid var(--orch-accent);border-radius:5px;
  background:color-mix(in srgb,var(--orch-accent) 10%,transparent);pointer-events:none}
.orch-legend{position:absolute;left:16px;bottom:16px;z-index:30;display:flex;align-items:center;gap:10px;flex-wrap:wrap;max-width:420px;
  padding:5px 10px;font-size:10px;color:var(--orch-text-2);background:color-mix(in srgb,var(--orch-surface) 90%,transparent);
  border:1px solid var(--orch-border);border-radius:9px;backdrop-filter:blur(6px)}
.orch-legend .orch-legend-item{display:inline-flex;align-items:center;white-space:nowrap}
.orch-legend .lg-dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:4px;vertical-align:1px}
.orch-legend .lg-run{background:var(--orch-accent)}
.orch-legend .lg-ready{background:transparent;box-shadow:inset 0 0 0 1.5px var(--orch-text-3)}
.orch-legend .lg-done{background:var(--orch-green)}
.orch-legend .lg-stale{background:var(--orch-amber)}
.orch-legend .lg-blocked{background:var(--orch-red)}
.orch-legend .lg-line{display:inline-block;width:14px;height:9px;margin-right:4px;vertical-align:-2px}
.orch-legend .ln-up{background:linear-gradient(var(--orch-amber),var(--orch-amber)) center/100% 2px no-repeat}
.orch-legend .ln-down{background:linear-gradient(var(--orch-accent),var(--orch-accent)) top/100% 2px no-repeat,linear-gradient(var(--orch-accent),var(--orch-accent)) bottom/100% 2px no-repeat}
.orch-legend .ln-sib{background:repeating-linear-gradient(90deg,var(--orch-violet) 0 3px,transparent 3px 6px) center/100% 2px no-repeat}
.orch-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;
  padding:96px 24px 48px;text-align:center;font-size:12.5px;line-height:1.7;color:var(--orch-text-2)}
.orch-empty strong{font-size:13px;font-weight:600;color:var(--orch-text)}
.orch-empty .orch-btn{margin-top:4px}
@media (prefers-reduced-motion:reduce){.orch-canvas .node,.orch-canvas .edge{transition:none}.orch-canvas .node.s-running .dot{animation:none}}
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
@media (prefers-reduced-motion:reduce){.orch-panel{transition:none}.orch-canvas .node,.orch-canvas .edge{transition:none}}
`

    return {
      // 只依赖画布必需的服务；`uiSession` 可能晚就绪，用 ctx.inject 等它（官方 ui-subagent 同款）。
      inject: ['slots', 'sessions'],
      apply(ctx) {
        sessions = ctx.get('sessions')

        ctx.inject(['uiSession'], (scope) => scope.effect(() => {
          uiSessionService = scope.uiSession
          return () => { uiSessionService = undefined }
        }, 'orchestrator: uiSession reference'))

        // 1) 侧栏底部「编排台」入口（list slot，owner props 只有 `{ wide }`）。
        ctx.effect(() => ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: ENTRY_ID,
          order: 40,
        }, (entryProps) => h(EntryButton, entryProps))), 'orchestrator: sidebar footer entry')

        // 2) `shell.overlay` 全屏覆盖层（root 作用域 list slot，位于 conversation factory 树外）。
        //    `children` 声明是这个 entry 被注入 `SessionProvider` 的唯一前提：
        //    `scoped-slots.tsx` 的 standardKit 只在 entry.children 里出现非 root 作用域时才注入
        //    SessionProvider；声明 children 即注入 renderSlot；renderFactorySlot 对所有 entry
        //    都注入。该子槽只为注入而声明，不在 UI 里渲染（面板直接 renderFactorySlot）。
        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: OVERLAY_ID,
          order: 200,
          children: { [ANCHOR_SLOT]: { kind: 'single', scope: 'session' } },
        }, (overlayProps) => h(OverlayBoundary, null,
          h(OverlayRoot, { ...overlayProps, sessions })))), 'orchestrator: shell overlay')

        // 3) P1 诊断（临时；Task 8 再决定去留）。只暴露布尔/名称/节点 id，不暴露会话 id。
        window.__orchP1 = {
          version: '0.2.0-p1',
          entryId: ENTRY_ID,
          overlayId: OVERLAY_ID,
          state: () => {
            const state = panelStore.state
            return {
              surface: 'shell.overlay',
              overlayOpen: state.overlayOpen,
              selectedNodeId: state.selectedNodeId,
              open: state.open,
              collapsed: state.collapsed,
              tab: state.tab,
              panelVisible: state.selectedNodeId === null || (state.open && !state.collapsed),
              dataPhase: diag.dataPhase,
              projectName: diag.projectName,
              nodeCount: diag.nodeCount,
              driverKnown: diag.driverKnown,
              chatPhase: describeChatPhase(),
              hasReference: diag.hasReference,
              permissionTriggersHidden: diag.permissionTriggersHidden,
              errorCount: diag.errors.length,
              canvas: diag.canvas,
            }
          },
          canvas: () => ({ surface: 'canvas', ...diag.canvas }),
          panel: () => {
            const state = panelStore.state
            return {
              open: state.open,
              collapsed: state.collapsed,
              tab: state.tab,
              node: state.selectedNodeId,
              surface: 'shell.overlay',
              nativeChat: true,
              approval: 'placeholder',
              permission: 'pinned',
            }
          },
          dispatch: (action) => dispatchPanel(action),
          /** 200 节点性能基准（合成 fixture，不落库）；传 0 清除。 */
          perf: (count) => (perfRunner === null
            ? Promise.resolve({ ok: false, reason: 'overlay-not-mounted' })
            : perfRunner(count)),
          errors: diag.errors,
        }
        window.__orchP1.pluginId = ID
      },
    }
  },
})
