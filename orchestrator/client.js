/**
 * 编排台 client 半边 —— P0 spike（Task 1 视图 + composer chain；Task 3 内嵌子会话面板；
 * 用户实测修复轮：面板常驻 + composer CSS 兜底 + 可见诊断 + 超时修正）。
 *
 * 本模块只做五件事（探针/路由的生命周期证据见 findings）：
 *   1. 注册全幅 `conversation.view`（id `orchestrator`，顶栏「编排台」tab）；
 *   2. 通过 `conversation.composer` chain 在编排台视图挂载期间接管宿主 composer；
 *      并用视图内 `<style>` 做**兜底隐藏**（chain 失效也不让用户误在主会话里输入）；
 *   3. **常驻面板**：视图一挂载就显示右侧面板外壳；没有节点会话时面板里显示占位 +
 *      「创建节点会话」，拿到 host 建好的子会话后用 `sessions.retain()` + `SessionProvider`
 *      + `renderFactorySlot('conversation.content')` 内嵌该子会话的宿主聊天；
 *   4. 自绘 composer 经 host 的临时 dev 路由（`/orchestrator-p0/{create,chat,abort}`）
 *      把发消息/中止交给 Task 2 探针；
 *   5. 暴露 `window.__orchP0`（含 `panelState()`）与左上角 `data-orch-p0="debug"` 诊断块，
 *      并用 error boundary 把渲染异常显示到画布上（不白屏）。诊断是 P0 临时物，P1 删除。
 *
 * 与 brief 的差异（按 0.2.2-rc.2 实际契约实现，依据见 findings 文档）：
 *   - `sessions.retain(target, options)` 的 target 既可以是 SessionId，也可以是
 *     `SubagentAddress {parentSessionId, childSessionId, mode}`；这里显式传 address，
 *     因为 host 刚建的子会话未必已进入 client 的会话列表/子代理目录，
 *     只传 SessionId 会被 `resolveTarget` 以 `unknown session` 拒绝。
 *   - retain 的 options 是 `{ source }`（source 是字符串标签，运行时不校验），
 *     返回值 `SessionReference {sessionId, binding, ready, release()}` 就是
 *     `SessionProvider` 的 `session` prop 需要的对象。
 *   - `renderFactorySlot` / `SessionProvider` 是 slot 注入的 props：`SessionProvider`
 *     只有当注册的 `children` 里存在非 root 作用域的 child slot 时才会注入
 *     （本视图声明的 `orchestrator.panel` 是 session 作用域，因此三件套成立。
 *     若把 children 删掉，SessionProvider 会变成 undefined）。
 *   - 内嵌 `conversation.content`（`variant:'embedded'`）会连带渲染**子会话自己的
 *     composer**；P0 用 scoped CSS 把 `[data-composer-seat]` 隐藏，让输入只走自绘 composer。
 *   - chain 注册字段是 `select` + `priority`，不是 `key`；chain 条目没有 `key`/`id`。
 *   - chain 选举只看 Session、不看当前 View，所以本模块在编排台视图 mount/unmount
 *     上注册/注销 chain 条目；`select` 还必须按 Session 过滤，避免抢同一页面里
 *     其它 Session 的 composer。
 *   - 全幅不能只靠高度 100%：视图根节点带 `data-conversation-composer-overlay`，
 *     conversation 的 CSS 才会把 viewArea 撑成 flex:1 1 0、把 composerSeat 改成
 *     absolute overlay（见 ConversationRoot.module.css）。
 *
 * 约束：只 require module table 的 `react`；颜色只用 `--dsw-alias-*` token
 * （P0 允许 fallback 字面值占位）。
 */
window.__ModuleLoader__.load({
  id: '@liyuera/dsh-orchestrator',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ID = '@liyuera/dsh-orchestrator'
    const VIEW_ID = 'orchestrator'

    /** P0 临时 dev 路由（host 半边 `spike/routes.js` 注册；P1 换 connection.fetch）。 */
    const DEV = {
      create: '/orchestrator-p0/create',
      chat: '/orchestrator-p0/chat',
      abort: '/orchestrator-p0/abort',
    }

    // ───────────────────────── panel state / debug ─────────────────────────
    // `window.__orchP0.panelState()` 与左上角诊断块读的值。只记调试用的状态，
    // 不写任何日志；节点会话 id 只出现在 window 调试对象里（不进 findings / commit）。
    const panelDebug = {
      phase: 'idle',
      nodeSessionId: null,
      referenceHeld: false,
      chainActive: false,
      error: null,
      fatal: null,
      lastSend: null,
      lastAbort: null,
    }

    /**
     * 面板记忆：视图按活跃 tab 挂载/卸载，切走再切回会重新 mount。
     * retain 必须在 unmount 释放（brief 要求），所以用模块级变量记住最后建的节点
     * 会话 id；重挂载时重新 retain（读持久化历史），面板与消息就还在。
     */
    const panelMemory = { nodeSessionId: null }

    const PHASE_TEXT = {
      idle: '空闲',
      creating: '创建中…',
      ready: '就绪',
      sending: '发送中…',
      aborting: '中止中…',
      error: '出错',
    }

    // ───────────────────────── 通用请求 ─────────────────────────

    const errorText = (body) => {
      const code = typeof body?.code === 'string' && body.code !== '' ? body.code : 'error'
      const message = typeof body?.message === 'string' && body.message !== '' ? body.message : '未知错误'
      return `${code}: ${message}`
    }

    /**
     * 超时必须覆盖 host 探针自己的预算，不能只看本地网络：
     * - create：探针等子会话**首轮**最多 90s（`probes.js` 的 first-turn 90_000），随后还要读
     *   2~3 次 sessionQuery（每次最长 20s），所以 120s 只是下限；这里给 150s。
     * - chat：探针等「新 turn 结束」最多 90s + 同样的 session 读取，给 150s。
     * - abort：纯 cancel 信号（manager.interrupt 是 fire-and-return），30s 足够。
     * 之前 create 用 10s 会必然超时（用户实测踩中 N1），不要回退。
     */
    const DEFAULT_TIMEOUT_MS = 30_000
    const CREATE_TIMEOUT_MS = 150_000
    const CHAT_TIMEOUT_MS = 150_000
    const ABORT_TIMEOUT_MS = 30_000

    /**
     * 打 host dev 路由并返回解析后的 JSON body（形状 `{ok, code?, message?, data?}`）。
     * 网络失败、超时、非 JSON、非对象一律转成同形的静态失败对象，调用方只判断 `ok`。
     * 每次请求都有 AbortController + 超时，响应回来后清掉 timer。
     */
    async function requestJson(url, init, timeoutMs = DEFAULT_TIMEOUT_MS) {
      const controller = typeof AbortController === 'function' ? new AbortController() : undefined
      const timer = controller === undefined ? undefined : setTimeout(() => controller.abort(), timeoutMs)
      let response
      try {
        response = await fetch(url, { ...init, ...(controller === undefined ? {} : { signal: controller.signal }) })
      } catch {
        return controller !== undefined && controller.signal.aborted
          ? { ok: false, code: 'timeout', message: `宿主 dev 路由超时（${Math.round(timeoutMs / 1000)}s）` }
          : { ok: false, code: 'network', message: '无法连接宿主 dev 路由' }
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
      const type = typeof response.headers?.get === 'function' ? response.headers.get('content-type') ?? '' : ''
      if (!type.includes('application/json')) {
        return { ok: false, code: `http-${response.status}`, message: `dev 路由返回 HTTP ${response.status}` }
      }
      let body
      try {
        body = await response.json()
      } catch {
        return { ok: false, code: 'invalid-response', message: 'dev 路由响应不是合法 JSON' }
      }
      if (body === null || typeof body !== 'object') {
        return { ok: false, code: 'invalid-response', message: 'dev 路由响应格式不合法' }
      }
      return body
    }

    // ───────────────────────── 内嵌聊天 ─────────────────────────

    /**
     * `conversation.content` factory 的 `views` 局部组件：固定渲染该子会话的
     * chat 视图（官方侧栏子会话同款写法）。`renderSlot` 由 factory 注入。
     */
    function EmbeddedChatView(props) {
      const viewProps = props === null || typeof props !== 'object' ? {} : props
      if (typeof viewProps.renderSlot !== 'function') return null
      return h(React.Fragment, null, viewProps.renderSlot('conversation.session', { view: 'chat' }))
    }

    /**
     * 内嵌子会话宿主聊天：`conversation.content` 是宿主复用的「对话内容」工厂，
     * 官方侧栏子会话就是用它在右栏嵌一个子会话 chat（dsh-client-ui-subagent
     * sidebar-chat）。`variant:'embedded'` 决定宽度轴与 hero 行为。
     */
    function EmbeddedChat({ renderFactorySlot }) {
      if (typeof renderFactorySlot !== 'function') {
        return h('div', {
          style: {
            padding: 12,
            color: 'var(--dsw-alias-label-secondary, #5f6368)',
            font: '12px/1.6 system-ui, sans-serif',
          },
        }, 'renderFactorySlot 未注入：conversation.content 无法内嵌')
      }
      return renderFactorySlot(
        'conversation.content',
        { variant: 'embedded', phase: 'active', hero: false },
        { slots: { views: EmbeddedChatView } },
      )
    }

    /**
     * 视图级 CSS（P0 临时）：
     *   - **composer CSS 兜底**：只要编排台视图在 DOM 里，就隐藏「包含该视图的
     *     conversation scrollBody」里的宿主 composer seat（`data-composer-seat` /
     *     `data-conversation-region="composer"`，源码 ConversationContent.tsx:185/202 已核对）。
     *     `:has()` 只命中主对话（内嵌会话/侧栏子会话的 scrollBody 不含本视图），
     *     chain 失效时宿主 composer 也看不见、点不到。
     *   - 同时隐藏面板内嵌内容自带的子会话 composer（P0 只用自绘 composer）。
     */
    const VIEW_CSS = [
      '[data-conversation-scroll]:has([data-orch-p0="view"]) [data-composer-seat]{display:none !important}',
      '[data-conversation-scroll]:has([data-orch-p0="view"]) [data-conversation-region="composer"]{display:none !important}',
      '[data-orch-p0="panel"] [data-composer-seat]{display:none !important}',
      '[data-orch-p0="panel"] [data-conversation-region="composer"]{display:none !important}',
      '[data-orch-p0="panel"] [data-conversation-region="chat"]{min-height:0;}',
    ].join('\n')

    const PANEL_BORDER = '1px solid var(--dsw-alias-border, #e7e7e2)'
    const MUTED = 'var(--dsw-alias-label-secondary, #5f6368)'
    const DANGER = 'var(--dsw-alias-label-danger, #c0392b)'

    // ───────────────────────── 常驻面板 ─────────────────────────

    /** 没有可用的节点会话时，面板内的占位（含「创建节点会话」按钮）。 */
    function PanelPlaceholder({ creating, pending, onCreate }) {
      return h('div', {
        'data-orch-p0': 'panel-placeholder',
        style: {
          flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', gap: 10, padding: 16,
          textAlign: 'center', color: MUTED, font: '13px/1.6 system-ui, sans-serif',
        },
      },
      h('div', null, pending ? '节点会话已创建，正在打开…' : '还没有节点会话'),
      h('div', { style: { fontSize: 12 } },
        pending ? '若长时间没有内容，请看左上角诊断与下方错误。' : '创建后这里会显示子会话的宿主聊天；输入走自绘 composer。'),
      h('button', {
        'data-orch-p0': 'panel-create',
        type: 'button',
        onClick: () => { void onCreate() },
        disabled: creating === true,
        style: { padding: '6px 14px', borderRadius: 8, cursor: creating === true ? 'default' : 'pointer' },
      }, creating === true ? '创建中…' : '创建节点会话'))
    }

    /** 面板本体：**永远渲染**；reference 就绪后才把占位换成内嵌聊天 + 自绘 composer。 */
    function Panel(props) {
      const {
        nodeSessionId, reference, SessionProvider, renderFactorySlot,
        draft, onDraft, onSend, onStop, sending, phase, error, onCreate,
      } = props
      // in-flight 时禁用：发送按钮在「发送中/中止中」都不可再点（防连点）；
      // 停止按钮只在「中止中」禁用——发送中必须可点，否则长 turn 无法中止。
      const busy = sending === true || phase === 'aborting'
      const open = reference !== null && reference !== undefined && typeof SessionProvider === 'function'
      const pending = typeof nodeSessionId === 'string' && nodeSessionId !== ''
      return h('div', {
        'data-orch-p0': 'panel',
        style: {
          position: 'absolute', right: 16, top: 70, bottom: 16, width: 440,
          display: 'flex', flexDirection: 'column',
          background: 'var(--dsw-alias-bg-card, #ffffff)',
          border: PANEL_BORDER,
          borderRadius: 14,
          overflow: 'hidden',
          boxShadow: '0 10px 30px rgba(0, 0, 0, 0.14)',
          color: 'var(--dsw-alias-label-primary, #1f1f1f)',
          font: '13px/1.5 system-ui, sans-serif',
          zIndex: 5,
        },
      },
      h('div', {
        style: {
          flex: 'none', display: 'flex', alignItems: 'center', gap: 8,
          padding: '8px 12px', borderBottom: PANEL_BORDER,
        },
      },
      h('strong', { style: { fontWeight: 600 } }, '节点会话'),
      h('code', { style: { fontSize: 11, opacity: 0.65 } }, pending ? String(nodeSessionId).slice(0, 8) : '未创建'),
      h('span', {
        'data-orch-p0': 'panel-phase',
        style: { marginLeft: 'auto', fontSize: 11, color: MUTED },
      }, PHASE_TEXT[phase] ?? phase)),
      h('div', {
        'data-orch-p0': 'embedded',
        style: {
          flex: 1, minHeight: 0, overflow: 'hidden',
          display: 'flex', flexDirection: 'column',
          background: 'var(--dsw-alias-bg-base, #ffffff)',
        },
      }, open
        ? h(SessionProvider, { session: reference }, h(EmbeddedChat, { renderFactorySlot }))
        : h(PanelPlaceholder, { creating: phase === 'creating', pending, onCreate })),
      error === null ? null : h('div', {
        'data-orch-p0': 'panel-error',
        style: {
          flex: 'none', padding: '6px 12px', fontSize: 12,
          color: DANGER, borderTop: PANEL_BORDER, overflowWrap: 'anywhere',
        },
      }, error),
      open
        ? h('div', {
          style: {
            flex: 'none', display: 'flex', gap: 8, padding: 8,
            borderTop: PANEL_BORDER, background: 'var(--dsw-alias-bg-card, #ffffff)',
          },
        },
        h('input', {
          'data-orch-p0': 'composer-input',
          value: draft,
          onChange: (event) => onDraft(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void onSend()
            }
          },
          placeholder: 'P0：经宿主 followup 发一条消息',
          style: {
            flex: 1, minWidth: 0, padding: '6px 8px', borderRadius: 8,
            border: PANEL_BORDER, background: 'var(--dsw-alias-bg-base, #ffffff)',
            color: 'inherit', font: 'inherit', outline: 'none',
          },
        }),
        h('button', {
          'data-orch-p0': 'composer-send',
          type: 'button',
          onClick: () => { void onSend() },
          disabled: busy,
          style: { padding: '6px 12px', borderRadius: 8, cursor: busy ? 'default' : 'pointer' },
        }, sending === true ? '发送中…' : '发送'),
        h('button', {
          'data-orch-p0': 'composer-stop',
          type: 'button',
          onClick: () => { void onStop() },
          disabled: phase === 'aborting',
          style: { padding: '6px 10px', borderRadius: 8, cursor: 'pointer' },
        }, '停止'))
        : null)
    }

    // ───────────────────────── 诊断 / 错误边界 ─────────────────────────

    /** 左上角常驻诊断块（P0 临时；pointerEvents:none 不挡交互）。 */
    function DebugBadge({ sessionId, sessions, chainActive, phase, error, reference, fatal }) {
      const yes = (value) => (value === true ? '有' : '无')
      const lines = [
        'P0 诊断',
        `sessionId: ${yes(typeof sessionId === 'string' && sessionId !== '')}`,
        `sessions 服务: ${yes(sessions !== undefined && sessions !== null)}`,
        `chain 接管: ${chainActive === true ? '开' : '关'}`,
        `phase: ${phase}`,
        `reference: ${yes(reference !== null && reference !== undefined)}`,
        `error: ${error === null ? '无' : error}`,
      ]
      if (typeof fatal === 'string' && fatal !== '') lines.push(`fatal: ${fatal}`)
      return h('div', {
        'data-orch-p0': 'debug',
        style: {
          position: 'absolute', left: 12, top: 12, zIndex: 6, maxWidth: '46%',
          padding: '8px 10px', borderRadius: 10, border: PANEL_BORDER,
          background: 'var(--dsw-alias-bg-card, #ffffff)', color: MUTED,
          font: '11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace',
          whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', pointerEvents: 'none',
        },
      }, lines.join('\n'))
    }

    /** React error boundary：渲染异常显示到画布上，不白屏；可点「重试渲染」。 */
    class P0ErrorBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error) {
        panelDebug.fatal = String(error?.message ?? error).slice(0, 300)
      }

      render() {
        if (this.state.error !== null) {
          const message = String(this.state.error?.message ?? this.state.error)
          return h('div', {
            'data-orch-p0': 'fatal',
            style: {
              position: 'absolute', inset: 0, zIndex: 8, display: 'flex', flexDirection: 'column',
              alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24,
              background: 'var(--dsw-alias-bg-base, #ffffff)', color: DANGER,
              font: '13px/1.6 system-ui, sans-serif', textAlign: 'center', overflowWrap: 'anywhere',
            },
          },
          h('strong', null, '编排台渲染出错（P0）'),
          h('div', null, message),
          h('button', {
            type: 'button',
            onClick: () => {
              panelDebug.fatal = null
              this.setState({ error: null })
            },
            style: { padding: '6px 12px', borderRadius: 8, cursor: 'pointer' },
          }, '重试渲染'))
        }
        return this.props.children
      }
    }

    // ───────────────────────── 编排台视图 ─────────────────────────

    function CanvasP0({ onCreate, phase }) {
      return h('div', {
        'data-orch-p0': 'canvas',
        style: {
          position: 'absolute', inset: 0, overflow: 'hidden',
          background: 'var(--dsw-alias-bg-base, #ffffff)',
          display: 'flex', flexDirection: 'column', gap: 12,
          alignItems: 'center', justifyContent: 'center',
          color: MUTED, font: '13px/1.6 system-ui, sans-serif',
        },
      },
      h('div', null, '编排台 P0 画布占位'),
      h('button', {
        'data-orch-p0': 'canvas-create',
        type: 'button',
        onClick: () => { void onCreate() },
        disabled: phase === 'creating',
        style: { padding: '6px 14px', borderRadius: 8, cursor: 'pointer' },
      }, phase === 'creating' ? '创建节点会话…' : '创建节点会话（P0 探针）'))
    }

    // chain 接管体：选举成立后由 renderChainResult 渲染，fallback 同时被 display:none
    // 隐藏。这里什么都不渲染，所以宿主 composer 既不可见也不占位。
    function ComposerTakeover() {
      return null
    }

    // 当前挂载中的编排台视图所属 Session。chain 选举必须只命中这些 Session：同一页面
    // 里还有别的 Session 的 composer（侧栏子会话的只读 composer 等），无路由的 select
    // 会把它们一起抢掉。视图（session 作用域）的 standard props 里带 `sessionId`。
    const activeSessions = new Set()

    // 视图 mount 期间接管 composer 的 claim/release 由 apply 里安装；`composerChainInstalled`
    // 是诊断用（chain 注册是否真的成功，失败时主要靠 VIEW_CSS 兜底）。
    let claimComposer = () => () => {}
    let composerChainInstalled = false

    // chain 路由：只对「正在显示编排台的 Session」当选，其余 Session 一律 decline
    // （返回 null = 不参与选举，fallback/其它 chain 条目照常生效）。这里只做只读判断，
    // 没有副作用。
    function selectComposer(owner) {
      const sessionId = owner === null || typeof owner !== 'object' ? undefined : owner.sessionId
      if (typeof sessionId !== 'string' || !activeSessions.has(sessionId)) return null
      return { owner: 'orchestrator' }
    }

    // 用 layout effect：chain 注册要在本次 commit 的 paint 之前完成，否则切到编排台
    // 的第一帧仍会闪出宿主 composer。浏览器端一定有 useLayoutEffect，`useEffect`
    // 只是模块表被裁剪时的兜底。
    const useMountEffect = React.useLayoutEffect ?? React.useEffect

    /**
     * 编排台视图：画布占位 + 左上诊断 + **常驻**内嵌节点子会话面板（D2）。
     * @param {object} props slot 注入的 standard props + apply 闭包注入的 `sessions`
     */
    function OrchestratorView(props) {
      const viewProps = props === null || typeof props !== 'object' ? {} : props
      // 全幅：`data-conversation-composer-overlay` 是 conversation 的既定约定——
      // `.scrollBody:has(...)` 把 viewArea 变为 flex:1 1 0、composerSeat 变为
      // absolute overlay；不写这个属性，视图只会占据内容高度的一部分。
      const sessionId = viewProps.sessionId
      const renderFactorySlot = viewProps.renderFactorySlot
      const SessionProvider = viewProps.SessionProvider
      const sessions = viewProps.sessions

      const [nodeSessionId, setNodeSessionId] = React.useState(() => panelMemory.nodeSessionId)
      const [reference, setReference] = React.useState(null)
      const [draft, setDraft] = React.useState('')
      const [phase, setPhase] = React.useState('idle')
      const [error, setError] = React.useState(null)
      const [sending, setSending] = React.useState(false)
      const [chainActive, setChainActive] = React.useState(false)

      useMountEffect(() => {
        const release = claimComposer(sessionId)
        setChainActive(composerChainInstalled)
        return () => {
          release()
          setChainActive(false)
        }
      }, [sessionId])

      const applyError = (text) => {
        setError(text)
        panelDebug.error = text
      }

      // 拿到 host 建的节点会话 id 后 retain 一次；unmount/换 id 时 release。
      // retain 的目标用 SubagentAddress（parent = 编排台所在会话，mode = continuable）：
      // 刚建的子会话不一定已在 client 的会话列表/子代理目录里，裸 SessionId 会被拒绝。
      React.useEffect(() => {
        if (typeof nodeSessionId !== 'string' || nodeSessionId === '') return undefined
        if (typeof sessionId !== 'string' || sessionId === '') {
          applyError('视图缺少 sessionId，无法 retain 子会话')
          setPhase('error')
          return undefined
        }
        if (sessions === undefined || typeof sessions.retain !== 'function') {
          applyError('sessions 服务不可用，无法 retain 子会话')
          setPhase('error')
          return undefined
        }
        let held
        try {
          held = sessions.retain({
            parentSessionId: sessionId,
            childSessionId: nodeSessionId,
            mode: 'continuable',
          }, { source: 'orchestratorP0' })
        } catch (caught) {
          applyError(`retain 失败：${caught instanceof Error ? caught.message : 'unknown'}`)
          setPhase('error')
          return undefined
        }
        setReference(held)
        panelDebug.referenceHeld = true
        return () => {
          panelDebug.referenceHeld = false
          try {
            held.release()
          } catch {
            /* 已释放过就忽略；卸载路径不抛 */
          }
        }
      }, [nodeSessionId, sessionId, sessions])

      // 调试快照：跟随面板状态（不写日志，不落盘）。
      React.useEffect(() => {
        panelDebug.phase = phase
        panelDebug.error = error
        panelDebug.chainActive = chainActive
      }, [phase, error, chainActive])
      React.useEffect(() => {
        panelDebug.nodeSessionId = nodeSessionId
        panelDebug.referenceHeld = reference !== null
      }, [nodeSessionId, reference])
      React.useEffect(() => () => {
        panelDebug.phase = 'idle'
        panelDebug.error = null
        panelDebug.chainActive = false
        panelDebug.referenceHeld = false
        panelDebug.nodeSessionId = null
      }, [])

      const create = async () => {
        if (phase === 'creating') return
        applyError(null)
        setPhase('creating')
        const body = await requestJson(DEV.create, {
          method: 'POST',
          headers: typeof sessionId === 'string' && sessionId !== '' ? { 'x-orch-session': sessionId } : {},
        }, CREATE_TIMEOUT_MS)
        if (body.ok !== true) {
          applyError(errorText(body))
          setPhase('error')
          return
        }
        const id = body.data === null || typeof body.data !== 'object' ? undefined : body.data.sessionId
        if (typeof id !== 'string' || id === '') {
          applyError('create: 响应缺少 data.sessionId')
          setPhase('error')
          return
        }
        panelMemory.nodeSessionId = id
        setNodeSessionId(id)
        setPhase('ready')
      }

      const send = async () => {
        const text = draft.trim()
        if (text === '' || typeof nodeSessionId !== 'string' || sending === true || phase === 'aborting') return
        setDraft('')
        setSending(true)
        applyError(null)
        setPhase('sending')
        const body = await requestJson(DEV.chat, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(typeof sessionId === 'string' && sessionId !== '' ? { 'x-orch-session': sessionId } : {}),
          },
          body: JSON.stringify({ sessionId: nodeSessionId, text }),
        }, CHAT_TIMEOUT_MS)
        setSending(false)
        if (body.ok !== true) {
          // 失败把草稿放回去（除非用户已经又输入了内容）。
          setDraft((current) => (current === '' ? text : current))
          applyError(errorText(body))
          setPhase('error')
          panelDebug.lastSend = { ok: false, code: typeof body.code === 'string' ? body.code : 'error' }
          return
        }
        setPhase('ready')
        panelDebug.lastSend = {
          ok: true,
          messageId: typeof body.data?.messageId === 'string' ? body.data.messageId : null,
          newTurn: body.data?.newTurn === true,
        }
      }

      const stop = async () => {
        if (typeof nodeSessionId !== 'string') return
        applyError(null)
        setPhase('aborting')
        const body = await requestJson(DEV.abort, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(typeof sessionId === 'string' && sessionId !== '' ? { 'x-orch-session': sessionId } : {}),
          },
          body: JSON.stringify({ sessionId: nodeSessionId }),
        }, ABORT_TIMEOUT_MS)
        if (body.ok !== true) {
          applyError(errorText(body))
          setPhase('error')
          panelDebug.lastAbort = { ok: false, code: typeof body.code === 'string' ? body.code : 'error' }
          return
        }
        panelDebug.lastAbort = { ok: true }
        setPhase('ready')
      }

      return h('div', {
        'data-orch-p0': 'view',
        'data-conversation-composer-overlay': '',
        style: {
          position: 'relative', width: '100%', height: '100%', minHeight: 0,
          display: 'flex', overflow: 'hidden',
        },
      },
      h('style', null, VIEW_CSS),
      h(CanvasP0, { onCreate: create, phase }),
      h(DebugBadge, {
        sessionId,
        sessions,
        chainActive,
        phase,
        error,
        reference,
        fatal: panelDebug.fatal,
      }),
      h(Panel, {
        nodeSessionId,
        reference,
        SessionProvider,
        renderFactorySlot,
        draft,
        onDraft: setDraft,
        onSend: send,
        onStop: stop,
        sending,
        phase,
        error,
        onCreate: create,
      }))
    }

    return {
      inject: ['slots', 'sessions'],
      apply(ctx) {
        // 视图要 retain 子会话并给 SessionProvider 传 SessionReference，需要 `sessions`
        // 服务；slot props 只注入 SessionProvider/renderFactorySlot，不注入服务本身。
        const sessions = ctx.get('sessions')

        // chain 条目在注册时就必须带 select（SlotCore 校验），且按 priority 升序选举：
        // -100 排在 ui-subagent 的只读 composer（-10）之前；但只有当 owner 的 sessionId
        // 正在显示编排台时 selectComposer 才会当选，所以不会跨 Session 抢占 composer。
        const installComposerChain = () => ctx.slots.inject('conversation.composer', () => ctx.slots.register({
          name: 'conversation.composer',
          priority: -100,
          select: selectComposer,
        }, ComposerTakeover))

        // 已挂载的编排台视图 Session 集合：首个 mount 注册 chain，最后一个 unmount 注销。
        // 实践中注册的 conversation.view 只会在主对话里渲染（内嵌会话用固定 views），
        // 所以集合大小是 0/1；引用计数保证重复 mount 时不会重复注册。
        let uninstallChain = null
        claimComposer = (sessionId) => {
          if (typeof sessionId !== 'string' || sessionId === '') return () => {}
          activeSessions.add(sessionId)
          if (activeSessions.size === 1) {
            try {
              uninstallChain = installComposerChain()
              composerChainInstalled = true
            } catch {
              // chain 注册失败也不能白屏：VIEW_CSS 仍会隐藏宿主 composer；诊断块显示「关」。
              uninstallChain = null
              composerChainInstalled = false
            }
          }
          let released = false
          return () => {
            if (released) return
            released = true
            activeSessions.delete(sessionId)
            if (activeSessions.size > 0) return
            const uninstall = uninstallChain
            uninstallChain = null
            composerChainInstalled = false
            if (uninstall !== null) uninstall()
          }
        }

        // 注册视图时套一层 error boundary：任何渲染异常都显示到画布上（不白屏）。
        ctx.effect(() => ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: VIEW_ID,
          order: 20,
          label: () => '编排台',
          // 声明 session 作用域的 child slot 是「三件套」的前提之一：
          // 渲染器只有见到非 root 作用域的 children 才注入 SessionProvider；
          // renderFactorySlot 则总是注入。Task 1 声明 `orchestrator.panel` 时就已
          // 为 Task 3 铺好，本 task 不实际渲染这个 child。
          children: { 'orchestrator.panel': { kind: 'single', scope: 'session' } },
        }, (viewProps) => h(P0ErrorBoundary, null,
          h(OrchestratorView, { ...viewProps, sessions })))), 'orchestrator: conversation.view')

        window.__orchP0 = {
          version: '0.0.0-p0',
          view: VIEW_ID,
          // 后续探针挂载点：报告当前是否处于「编排台视图接管 composer」状态。
          composerOwned: () => activeSessions.size > 0,
          // chain 是否真的注册成功（与 composerOwned 区分；失败时靠 CSS 兜底）。
          composerRegistered: () => composerChainInstalled,
          // D2 探针：面板阶段 / 是否 retain 成功 / 最近一次发送与中止的结果。
          panelState: () => ({ ...panelDebug }),
        }
        window.__orchP0.pluginId = ID
      },
    }
  },
})
