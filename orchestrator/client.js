/**
 * 编排台 client 半边 —— P1 Task 5：`shell.overlay` 覆盖层入口 + 悬浮面板（原生 DSH Chat）
 * + 收起/展开 FAB + 详情 tab 占位。
 *
 * 结构（照原型 v0.4 `docs/superpowers/mocks/orchestrator-ui.html` 的 `.chatpanel` /
 * `.chatfab` / `.cp-head` / `.cp-tabs`）：
 *
 *   1. `sidebar.footer.action`（id `@liyuera/dsh-orchestrator.entry`）：侧栏底部「编排台」
 *      按钮，切换覆盖层；
 *   2. `shell.overlay`（id `@liyuera/dsh-orchestrator.overlay`，`kind:'list'`、root
 *      作用域）：全屏覆盖层 `data-orch-surface="shell.overlay"`，顶栏（标题 / 项目名 /
 *      缩放·适应占位 / 返回对话）+ 节点卡片占位网格（Task 6 换成完整画布）+ 悬浮面板 +
 *      FAB。注册时声明 `children: { 'orchestrator.anchor': { kind:'single', scope:'session' } }`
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
    }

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

    // ───────────────────────── 覆盖层（顶栏 + 节点卡片占位网格）─────────────────────────

    /** 节点卡片（Task 6 会换成完整画布卡片；这里先渲染名字/状态/动作行，供选中与对话）。 */
    function NodeCard({ node, nodes, selected, chatPhase, onSelect, onOpenChat }) {
      const meta = kindMeta(node.kind)
      const status = statusMeta(node.status)
      const level = nodeLevel(nodes, node)
      const intent = typeof node.intent === 'string' ? node.intent : ''
      return h('article', {
        className: `orch-card orch-tone-${meta.tone}${selected ? ' selected' : ''}`,
        'data-node-id': node.id,
        'data-kind': node.kind,
        'data-status': node.status,
        'data-selected': selected ? 'true' : 'false',
        'data-chat': chatPhase,
        tabIndex: 0,
        role: 'button',
        'aria-pressed': selected,
        'aria-label': `${node.name}（${meta.label}，${status.label}）`,
        onClick: () => { onSelect() },
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onSelect()
          }
        },
      },
      h('header', { className: 'orch-card-head' },
        h('span', {
          className: 'orch-kindicon',
          style: { background: `var(--orch-${meta.tone}-soft)`, color: `var(--orch-${meta.tone})` },
        }, svgIcon(meta.icon, 13)),
        h('span', { className: 'orch-card-name', title: node.name }, node.name),
        h('span', { className: `orch-chip orch-chip-${status.tone}`, 'data-status-chip': node.status }, status.label)),
      intent === '' ? null : h('p', { className: 'orch-card-intent' }, intent),
      h('div', { className: 'orch-card-meta' },
        `${meta.label} · L${String(level)} · ${node.executor === '' || node.executor === undefined ? 'worker' : node.executor}`),
      h('div', { className: 'orch-card-acts' },
        h('button', {
          type: 'button',
          className: 'orch-act orch-act-chat',
          'data-act': 'chat',
          title: '在悬浮面板里打开该节点的原生 DSH 对话',
          onClick: (event) => {
            event.stopPropagation()
            onOpenChat()
          },
        }, svgIcon('chat', 12), '对话'),
        h('button', {
          type: 'button',
          className: 'orch-act',
          'data-act': 'detail',
          title: '在悬浮面板里查看节点详情',
          onClick: (event) => {
            event.stopPropagation()
            onSelect('detail')
          },
        }, svgIcon('detail', 12), '详情')))
    }

    /** 占位舞台：loading / error / 无项目 / 无节点 / 卡片网格（Task 6 换成完整画布）。 */
    function Stage(props) {
      const { data, nodes, selectedNodeId, targets, openingNodeId, chatErrors, onRefresh, onSelect, onOpenChat } = props
      const stateBlock = (title, detail, withRefresh) => h('div', { className: 'orch-state', 'data-orch-state': data.phase },
        h('strong', null, title),
        detail === undefined || detail === '' ? null : h('span', null, detail),
        withRefresh === true
          ? h('button', { type: 'button', className: 'orch-btn', 'data-orch-act': 'refresh', onClick: onRefresh }, svgIcon('refresh', 12), '刷新')
          : null)

      if (data.phase === 'loading') return stateBlock('读取编排项目…', '正在读取当前工作区的编排项目与节点。')
      if (data.phase === 'error') return stateBlock('读取失败', data.error ?? '未知错误', true)
      if (data.phase === 'empty') {
        return stateBlock('当前工作区还没有编排项目', '让 agent 用 orch_project 创建项目（action:create），或点「刷新」重读。', true)
      }
      if (data.phase === 'idle') return stateBlock('准备中…', '打开覆盖层后读取项目。')
      if (nodes.length === 0) {
        return stateBlock(`项目「${data.project === null ? '未命名' : data.project.name}」还没有节点`,
          '让 agent 用 orch_node 建根节点（kind:project，parentId:null），或点「刷新」重读。', true)
      }
      return h('div', { className: 'orch-grid', 'data-orch-stage': 'grid' },
        nodes.map((node) => h(NodeCard, {
          key: node.id,
          node,
          nodes,
          selected: node.id === selectedNodeId,
          chatPhase: openingNodeId === node.id
            ? 'opening'
            : chatErrors[node.id] !== undefined
              ? 'error'
              : targets[node.id] !== undefined
                ? 'ready'
                : 'idle',
          onSelect: (tab) => { onSelect(node, tab) },
          onOpenChat: () => { onOpenChat(node) },
        })))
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
        data.nodes.length === 0
          ? null
          : h('span', { className: 'orch-count', 'data-orch-node-count': String(data.nodes.length) }, `${String(data.nodes.length)} 个节点`),
        h('span', { style: { flex: 1 } }),
        h('span', { className: 'orch-tools' },
          h('button', { type: 'button', className: 'orch-btn', 'data-orch-tool': 'zoom-out', disabled: true, title: '缩小（Task 6 接入画布后启用）' }, svgIcon('minus', 12)),
          h('span', { className: 'orch-zoom', 'data-orch-tool': 'zoom-label' }, '100%'),
          h('button', { type: 'button', className: 'orch-btn', 'data-orch-tool': 'zoom-in', disabled: true, title: '放大（Task 6 接入画布后启用）' }, svgIcon('plus', 12)),
          h('button', { type: 'button', className: 'orch-btn', 'data-orch-tool': 'fit', disabled: true, title: '适应画面（Task 6 接入画布后启用）' }, '适应'),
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
      h('div', {
        className: 'orch-stage',
        'data-orch-stage': 'placeholder',
        style: { paddingRight: panelHidden ? 24 : 436 },
        // 画布点空白取消选中（原型 clearSelection；Task 6 画布沿用同一 action）。
        onClick: (event) => {
          const target = event.target
          if (target instanceof Element
            && (target.closest('[data-node-id]') !== null || target.closest('[data-orch-panel]') !== null)) return
          dispatchPanel({ type: 'deselect' })
        },
      },
      h(Stage, {
        data,
        nodes,
        selectedNodeId: panel.selectedNodeId,
        targets,
        openingNodeId,
        chatErrors,
        onRefresh: refresh,
        onSelect: selectNode,
        onOpenChat: openNodeChat,
      })),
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
  position:fixed;inset:0;z-index:1000;display:flex;flex-direction:column;
  min-width:0;min-height:0;background:var(--orch-bg);color:var(--orch-text);
  font-size:13px;line-height:1.5;pointer-events:auto;
}
.orch-toolbar{flex:none;display:flex;align-items:center;gap:10px;height:48px;padding:0 16px;
  border-bottom:1px solid var(--orch-border);background:var(--orch-bg)}
.orch-title{font-size:14px;font-weight:600;letter-spacing:.01em}
.orch-sep{width:1px;height:18px;background:var(--orch-border)}
.orch-project-name{font-size:12px;color:var(--orch-text-2);max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-count{font-size:11px;color:var(--orch-text-3);font-variant-numeric:tabular-nums}
.orch-tools{display:flex;align-items:center;gap:4px}
.orch-zoom{font-size:10.5px;color:var(--orch-text-2);min-width:40px;text-align:center;font-variant-numeric:tabular-nums}
.orch-btn{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:8px;
  border:1px solid var(--orch-border);background:var(--orch-surface);color:var(--orch-text-2);
  font:inherit;font-size:11px;line-height:16px;cursor:pointer;white-space:nowrap}
.orch-btn:hover{color:var(--orch-text);border-color:var(--orch-border-strong)}
.orch-btn:disabled{opacity:.5;cursor:not-allowed}
.orch-return:hover{color:var(--orch-text)}
.orch-stage{position:relative;flex:1;min-height:0;overflow:auto;background:var(--orch-bg);
  background-image:radial-gradient(color-mix(in srgb,var(--dsw-alias-border-l2,#d5d5cf) 80%,transparent) 1px,transparent 1px);
  background-size:24px 24px}
.orch-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(268px,1fr));gap:18px;
  align-content:start;padding:28px 24px 24px}
.orch-card{display:flex;flex-direction:column;gap:8px;min-width:0;padding:12px 13px;border-radius:12px;
  border:1px solid var(--orch-border);background:var(--orch-surface);box-shadow:0 1px 2px rgba(16,24,40,.04);
  cursor:pointer;transition:border-color .12s,box-shadow .12s,transform .12s;text-align:left}
.orch-card:hover{border-color:var(--orch-border-strong);box-shadow:0 8px 20px rgba(16,24,40,.08);transform:translateY(-1px)}
.orch-card.selected{border-color:transparent;outline:2px solid var(--orch-accent);outline-offset:1px}
.orch-card:focus-visible{outline:2px solid var(--orch-accent);outline-offset:2px}
.orch-card-head{display:flex;align-items:center;gap:8px;min-width:0}
.orch-kindicon{width:22px;height:22px;flex:none;border-radius:6px;display:flex;align-items:center;justify-content:center}
.orch-card-name{flex:1;min-width:0;font-size:13px;font-weight:600;color:var(--orch-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.orch-chip{font-size:10px;line-height:16px;padding:0 6px;border-radius:20px;font-weight:600;white-space:nowrap;flex:none}
.orch-chip-slate{background:var(--orch-slate-soft);color:var(--orch-slate)}
.orch-chip-accent{background:var(--orch-accent-soft);color:var(--orch-accent)}
.orch-chip-green{background:var(--orch-green-soft);color:var(--orch-green)}
.orch-chip-amber{background:var(--orch-amber-soft);color:var(--orch-amber)}
.orch-chip-red{background:var(--orch-red-soft);color:var(--orch-red)}
.orch-card-intent{margin:0;font-size:11.5px;line-height:1.55;color:var(--orch-text-2);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.orch-card-meta{font-size:10.5px;color:var(--orch-text-3);font-variant-numeric:tabular-nums}
.orch-card-acts{display:flex;gap:6px;margin-top:2px;opacity:.78;transition:opacity .12s}
.orch-card:hover .orch-card-acts,.orch-card.selected .orch-card-acts,.orch-card:focus-visible .orch-card-acts{opacity:1}
.orch-card[data-chat="ready"] .orch-act-chat{background:var(--orch-accent-soft);color:var(--orch-accent);border-color:transparent}
.orch-card[data-chat="opening"] .orch-act-chat{opacity:.6;cursor:progress}
.orch-card[data-chat="error"] .orch-act-chat{background:var(--orch-red-soft);color:var(--orch-red);border-color:transparent}
.orch-act{display:inline-flex;align-items:center;gap:4px;padding:2px 9px;border-radius:6px;
  border:1px solid var(--orch-border);background:transparent;color:var(--orch-text-2);
  font:inherit;font-size:11px;line-height:17px;cursor:pointer}
.orch-act:hover{background:var(--orch-accent-soft);color:var(--orch-accent);border-color:transparent}
.orch-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;
  padding:96px 24px 48px;text-align:center;font-size:12.5px;line-height:1.7;color:var(--orch-text-2)}
.orch-state strong{font-size:13px;font-weight:600;color:var(--orch-text)}
.orch-state .orch-btn{margin-top:4px}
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
@media (prefers-reduced-motion:reduce){.orch-panel,.orch-card{transition:none}}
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
          version: '0.1.0-p1',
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
            }
          },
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
          errors: diag.errors,
        }
        window.__orchP1.pluginId = ID
      },
    }
  },
})
