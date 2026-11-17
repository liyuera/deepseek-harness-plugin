/**
 * 编排台 client 半边 —— P0 Task 1 视图 + composer chain；Task 3E（E 方案）右栏宿主 Chat。
 *
 * E 方案（用户选定，替代原「view 内嵌宿主 Chat」）：**画布占主内容区，节点会话的宿主 Chat
 * 放右侧栏 tab**。原因见 findings `## D2 阻断`：`conversation.content` factory 有递归保护，
 * `conversation.view` 本身就在该 factory 树内，视图里再渲染会抛
 * `recursive render of factory 'conversation.content'`；右侧栏在 layout 里、不在该 factory
 * 祖先链内，所以右栏 tab 里可以合法内嵌宿主 Chat（与官方 `dsh-client-ui-subagent`
 * 的 sidebar-chat 同款）。
 *
 * 本模块只做四件事（证据与阻断结论见 findings）：
 *   1. 注册全幅 `conversation.view`（id `orchestrator`，顶栏「编排台」tab）：画布占位 +
 *      「创建节点会话」/「打开节点对话」按钮 + 左上诊断块；通过 `conversation.composer` chain
 *      在视图挂载期间接管宿主 composer，并用视图内 `<style>` 做兜底隐藏；
 *   2. 注册右侧栏页面 tab（kind `orchchat`，标题「节点对话」）：
 *      tab 体内 `sessions.retain(SubagentAddress)` 持有节点会话 → `SessionProvider` 切换
 *      scope → 渲染自注册的 conversation slot → 该 slot 里 `renderFactorySlot(
 *      'conversation.content', { variant:'embedded', … }, { slots:{ views: FixedChatView } })`
 *      复用宿主完整 Chat（composer/streaming/markdown/工具卡片都由宿主渲染）；
 *   3. 节点会话的选择用模块级 store（`setSelection` / `subscribeSelection`）在画布与右栏 tab
 *      之间共享；创建成功后自动 `ctx.sidebarRight.openTab('orchchat')`，画布按钮可重开；
 *   4. 暴露 `window.__orchP0`（诊断用，P1 删除）。
 *
 * 关键事实（rc.2 源码，详见 findings）：
 *   - 右栏 tab 体注册在 keyed slot `sidebar.right.pane.tab`，`key` 必须等于
 *     `sidebarRightTabs.register({ id })` 的 id（`SidebarRight.tsx` 的 `renderSlot(seat, {}, { entryKey: definition?.id })`）。
 *   - tab 体只有声明了非 root 作用域的 children（`{ 'orchestrator.chat.conversation':
 *     { kind:'single', scope:'session' } }`）才会拿到 `SessionProvider` 与 `renderSlot`
 *     （`dsh-client-ui-renderer/src/client/scoped-slots.tsx:633-641`）。
 *   - `SessionProvider` 接收的 `session` 必须是 `sessions.retain()` 返回的 `SessionReference`
 *     （`dsh-client-ui-session/src/client/index.ts:353-361` 会校验它属于当前 Controller generation）。
 *   - `sessions.retain(target, options)` 的 target 必须传 `SubagentAddress {parentSessionId,
 *     childSessionId, mode:'continuable'}`：host 刚建的子会话未必已进 client 列表/子代理目录，
 *     裸 SessionId 会被 `resolveTarget` 以 `unknown session` 拒绝。
 *   - `ctx.sidebarRight.openTab(kind, options?)` 是页面型 tab 的导航口（无需 resource/address），
 *     无 on-screen Session 或 kind 未注册时抛错（`dsh-client-ui-sidebar-right/src/client/service.ts:390-393`）。
 *
 * 约束：只 require module table 的 `react`；颜色只用 `--dsw-alias-*` token
 * （P0 允许 fallback 字面值占位）；节点会话 id 只在内存与右栏标题，不打印不落盘。
 */
window.__ModuleLoader__.load({
  id: '@liyuera/dsh-orchestrator',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ID = '@liyuera/dsh-orchestrator'
    const VIEW_ID = 'orchestrator'
    /** 右栏页面 tab 的 kind；body 注册的 key 必须等于 tab 类型的 id（见文件头）。 */
    const TAB_KIND = 'orchchat'
    const TAB_TITLE = '节点对话'
    /** 由 tab 体声明、由本插件自注册的 conversation slot。 */
    const CHAT_SLOT = 'orchestrator.chat.conversation'

    /** P0 临时 dev 路由（client 只用 create；chat/abort 保留给 P0-3 通道探针）。 */
    const DEV = {
      create: '/orchestrator-p0/create',
    }

    /**
     * P0-3 通道探针路径（与 `spike/channel.js` 的 `CHANNEL_PROBE_PATHS` 保持一致）：
     *   - connection: 官方 `ctx.connection.fetch` 注册的 exact route（只有认证 owner peer 能到）；
     *   - webServer:  自建 `webServer` 对照路由（没有 carrier 鉴权）。
     */
    const CHANNEL = {
      connection: '/api/orchestrator/ping',
      webServer: '/orchestrator-p0/ping',
    }

    // ───────────────────────── 诊断 / 节点会话选择 store ─────────────────────────
    // `window.__orchP0.diag()` 与左上角诊断块读的值。只记调试用的状态，不写日志。
    const diag = {
      phase: 'idle',
      nodeSessionId: null,
      selected: false,
      chainActive: false,
      rightTabOpened: false,
      rightTabError: null,
      error: null,
      fatal: null,
    }

    /**
     * P0-3 通道探针结果（诊断用，不写日志、不落盘）：`window.__orchP0.channel` 直接指向
     * 本对象，按钮点一次原地更新 `connection` / `webServer` 两个 `{ status, via, error }`。
     */
    const channelProbe = {
      connection: null,
      webServer: null,
    }

    /**
     * 打一条 ping 路由。只保留 `status` / `via` / `error` 三个字段，错误也静态化
     * （network / invalid-json），不把响应体或异常 message 带进诊断对象。
     */
    async function runChannelProbe(key) {
      const result = { status: null, via: null, error: null }
      try {
        const response = await fetch(CHANNEL[key], {
          method: 'GET',
          headers: { accept: 'application/json' },
        })
        result.status = response.status
        try {
          const body = await response.json()
          if (body !== null && typeof body === 'object' && typeof body.via === 'string') result.via = body.via
        } catch {
          result.error = 'invalid-json'
        }
      } catch {
        result.error = 'network'
      }
      channelProbe[key] = result
      return result
    }

    /** 探针结果的一行文本（画布左下角）；`pending` 只活在一次点击到响应之间。 */
    function describeProbe(entry) {
      if (entry === null) return '未测'
      if (entry.pending === true) return '请求中…'
      // 有 HTTP 响应但 body 不是 JSON 时，status 仍然有意义，两个都显示。
      if (entry.error !== null) {
        return entry.status === null
          ? `error=${entry.error}`
          : `status=${String(entry.status)} error=${entry.error}`
      }
      return `status=${String(entry.status)} via=${entry.via === null ? '—' : entry.via}`
    }

    // 画布（视图）与右栏 tab 是两个兄弟渲染树，靠模块级 store 共享「当前节点会话」。
    // 只放内存：不写 URL、不写日志、不落盘（brief 约束）；页面刷新后回到「未创建」。
    const selectionState = { value: null }
    const selectionListeners = new Set()

    function getSelection() {
      return selectionState.value
    }

    function subscribeSelection(listener) {
      selectionListeners.add(listener)
      return () => {
        selectionListeners.delete(listener)
      }
    }

    /** 设置当前节点会话；值未变化时不通知（useSyncExternalStore 要求快照稳定）。 */
    function setSelection(next) {
      const current = selectionState.value
      if (
        current !== null
        && next !== null
        && current.parentSessionId === next.parentSessionId
        && current.nodeSessionId === next.nodeSessionId
      ) return
      selectionState.value = next
      diag.selected = next !== null
      diag.nodeSessionId = next === null ? null : next.nodeSessionId
      for (const listener of [...selectionListeners]) listener()
    }

    // ───────────────────────── 通用请求 / 超时 ─────────────────────────

    const errorText = (body) => {
      const code = typeof body?.code === 'string' && body.code !== '' ? body.code : 'error'
      const message = typeof body?.message === 'string' && body.message !== '' ? body.message : '未知错误'
      return `${code}: ${message}`
    }

    /**
     * create 的 host 探针等子会话**首轮**最多 90s（`probes.js` 的 first-turn 90_000），
     * 随后还要读 2~3 次 sessionQuery（每次最长 20s），所以 120s 只是下限；这里给 150s。
     * 之前 10s 会必然超时（用户实测踩中 N1），不要回退。
     */
    const CREATE_TIMEOUT_MS = 150_000

    /**
     * 打 host dev 路由并返回解析后的 JSON body（形状 `{ok, code?, message?, data?}`）。
     * 网络失败、超时、非 JSON、非对象一律转成同形的静态失败对象，调用方只判断 `ok`。
     */
    async function requestJson(url, init, timeoutMs = CREATE_TIMEOUT_MS) {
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

    // ───────────────────────── 右栏 tab：宿主 Chat ─────────────────────────

    const BORDER = '1px solid var(--dsw-alias-border, #e7e7e2)'
    const MUTED = 'var(--dsw-alias-label-secondary, #5f6368)'
    const LABEL = 'var(--dsw-alias-label-primary, #1f1f1f)'
    const DANGER = 'var(--dsw-alias-label-danger, #c0392b)'

    /** 固定 Chat 选择：换掉 factory 的 view 区，其余（scrollBody/composer/历史）复用宿主实现。 */
    function FixedChatView(props) {
      return props.renderSlot('conversation.session', { view: 'chat' })
    }

    /**
     * 右栏 conversation slot 本体：按官方 sidebar-chat 的 phase 计算渲染宿主
     * `conversation.content` factory（这里不在主对话 factory 树内，不会触发递归保护）。
     */
    function ConversationPanel(props) {
      const { useSession, useConversation, useSessions, renderFactorySlot } = props
      const session = useSession((value) => value)
      const conversation = useConversation((value) => value)
      const active = conversation.activeTargets.size > 0
        || (!session.blank && !session.awaitingFirstTurn)
        || session.running
      const shellPhase = active ? 'active' : session.promptAttempted ? 'engaging' : 'blank'
      const summaryBlank = useSessions((state) => state.byId[props.sessionId]?.blank)
      const settling = shellPhase === 'blank' && session.openState === 'loading' && summaryBlank !== true
      const hero = shellPhase === 'blank' && (session.openState === 'open' || summaryBlank === true)
      const phase = settling ? 'settling' : hero ? 'hero' : 'active'
      return renderFactorySlot('conversation.content', { variant: 'embedded', phase, hero }, {
        slots: { views: FixedChatView },
      })
    }

    /** tab 体内的占位/错误（没有节点会话、未选中、retain 失败）。 */
    function ChatPlaceholder({ title, detail, danger }) {
      return h('div', {
        'data-orch-p0': 'chat-placeholder',
        style: {
          flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', gap: 8, padding: 16,
          textAlign: 'center', font: '13px/1.6 system-ui, sans-serif',
          color: danger === true ? DANGER : MUTED,
        },
      },
      h('div', null, title),
      detail === undefined || detail === '' ? null : h('div', { style: { fontSize: 12 } }, detail))
    }

    /**
     * 右栏 tab 体（`sidebar.right.pane.tab` 的 body）：读模块级选择 → retain 节点会话 →
     * `SessionProvider` 把 scope 切到子会话 → 渲染自注册的 conversation slot。
     * tab 隐藏/关闭时 unmount 并 release（下次挂载重新 retain、重读历史）。
     */
    function ChatTabBody(props) {
      const tabProps = props === null || typeof props !== 'object' ? {} : props
      const sessionId = tabProps.sessionId
      const SessionProvider = tabProps.SessionProvider
      const renderSlot = tabProps.renderSlot
      const selection = React.useSyncExternalStore(subscribeSelection, getSelection, getSelection)
      // 一次 retain 连同它的选择 key 一起存：选择一变，旧 reference 立刻停止被渲染
      // （release 发生在 effect cleanup，而 cleanup 与重渲染之间可能还有一次 render，
      // 拿已释放的 reference 去 SessionProvider 会抛「not active in this Controller」）。
      const [heldState, setHeldState] = React.useState({ key: null, reference: null })
      const [error, setError] = React.useState(null)
      // 右栏是「会话自己」的栏：若选中的节点会话属于别的父会话，这里没有可显示的内容。
      const mismatch = selection !== null && selection.parentSessionId !== sessionId
      const selectionKey = selection === null
        ? null
        : `${selection.parentSessionId}\u0000${selection.nodeSessionId}`
      const reference = heldState.key !== null && heldState.key === selectionKey
        ? heldState.reference
        : null

      React.useEffect(() => {
        setHeldState({ key: null, reference: null })
        if (selection === null || mismatch) {
          setError(null)
          return undefined
        }
        if (sessions === undefined || sessions === null || typeof sessions.retain !== 'function') {
          setError('sessions 服务不可用，无法打开节点会话')
          return undefined
        }
        let held
        try {
          // target 用 SubagentAddress：刚建的子会话可能还没进 client 列表，裸 id 会被拒绝。
          held = sessions.retain({
            parentSessionId: selection.parentSessionId,
            childSessionId: selection.nodeSessionId,
            mode: 'continuable',
          }, { source: 'orchestratorChat' })
        } catch (caught) {
          setError(`retain 失败：${caught instanceof Error ? caught.message : 'unknown'}`)
          return undefined
        }
        setHeldState({ key: selectionKey, reference: held })
        setError(null)
        return () => {
          try {
            held.release()
          } catch {
            /* 已释放过就忽略；卸载路径不抛 */
          }
        }
      }, [selectionKey, mismatch, sessionId])

      let body
      if (mismatch) {
        body = h(ChatPlaceholder, {
          title: '这个会话里没有节点对话',
          detail: '先在编排台创建节点会话，再点「打开节点对话」。',
        })
      } else if (selection === null) {
        body = h(ChatPlaceholder, {
          title: '还没有节点会话',
          detail: '先在编排台画布上点「创建节点会话」。',
        })
      } else if (error !== null) {
        body = h('div', {
          'data-orch-p0': 'chat-error',
          style: {
            flex: 1, minHeight: 0, padding: 16, color: DANGER,
            font: '13px/1.6 system-ui, sans-serif', overflowWrap: 'anywhere',
          },
        }, error)
      } else if (reference === null) {
        body = h(ChatPlaceholder, { title: '正在打开节点会话…', detail: '子会话历史读取中。' })
      } else if (SessionProvider === undefined || typeof renderSlot !== 'function') {
        body = h(ChatPlaceholder, {
          title: '右栏会话未就绪',
          detail: 'SessionProvider/renderSlot 缺失（children 声明未生效）。',
          danger: true,
        })
      } else {
        body = h(SessionProvider, { session: reference }, renderSlot(CHAT_SLOT, {}))
      }

      return h('div', {
        'data-orch-p0': 'chat-tab',
        style: {
          display: 'flex', width: '100%', height: '100%', minWidth: 0, minHeight: 0,
          overflow: 'hidden', background: 'var(--dsw-alias-bg-base, #ffffff)',
        },
      }, body)
    }

    // ───────────────────────── 诊断 / 错误边界 ─────────────────────────

    /** 左上角常驻诊断块（P0 临时；pointerEvents:none 不挡交互）。 */
    function DebugBadge({ sessionId, sessions, chainActive, selected, rightTabOpened, phase, error, fatal }) {
      const yes = (value) => (value === true ? '有' : '无')
      const lines = [
        'P0 诊断（E 方案：右栏宿主 Chat）',
        `sessionId: ${yes(typeof sessionId === 'string' && sessionId !== '')}`,
        `sessions 服务: ${yes(sessions !== undefined && sessions !== null)}`,
        `chain 接管: ${chainActive === true ? '开' : '关'}`,
        `selected node session: ${yes(selected === true)}`,
        `右栏 tab 已开: ${rightTabOpened === true ? '是' : '否'}`,
        `phase: ${phase}`,
        `error: ${error === null ? '无' : error}`,
      ]
      if (typeof fatal === 'string' && fatal !== '') lines.push(`fatal: ${fatal}`)
      return h('div', {
        'data-orch-p0': 'debug',
        style: {
          position: 'absolute', left: 12, top: 12, zIndex: 6, maxWidth: '46%',
          padding: '8px 10px', borderRadius: 10, border: BORDER,
          background: 'var(--dsw-alias-bg-card, #ffffff)', color: MUTED,
          font: '11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace',
          whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', pointerEvents: 'none',
        },
      }, lines.join('\n'))
    }

    /** React error boundary：渲染异常显示到画布/右栏上，不白屏；可点「重试渲染」。 */
    class P0ErrorBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error) {
        diag.fatal = String(error?.message ?? error).slice(0, 300)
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
              diag.fatal = null
              this.setState({ error: null })
            },
            style: { padding: '6px 12px', borderRadius: 8, cursor: 'pointer' },
          }, '重试渲染'))
        }
        return this.props.children
      }
    }

    // ───────────────────────── 编排台视图（画布）─────────────────────────

    function Canvas({ phase, selected, onCreate, onOpen, onProbe, channel }) {
      const creating = phase === 'creating'
      return h('div', {
        'data-orch-p0': 'canvas',
        style: {
          position: 'absolute', inset: 0, overflow: 'hidden',
          background: 'var(--dsw-alias-bg-base, #ffffff)',
          display: 'flex', flexDirection: 'column', gap: 10,
          alignItems: 'center', justifyContent: 'center',
          color: MUTED, font: '13px/1.6 system-ui, sans-serif',
        },
      },
      h('div', { style: { fontWeight: 600, color: LABEL } }, '编排台 P0 画布'),
      h('div', { 'data-orch-p0': 'canvas-hint' }, '节点会话的宿主 Chat 在右侧栏「节点对话」tab 里'),
      h('div', { style: { fontSize: 12 } }, selected ? '已选节点会话（右栏可对话）' : '还没有节点会话'),
      h('div', { style: { display: 'flex', gap: 8, marginTop: 4 } },
        h('button', {
          'data-orch-p0': 'canvas-create',
          type: 'button',
          onClick: () => { void onCreate() },
          disabled: creating,
          style: { padding: '6px 14px', borderRadius: 8, cursor: creating ? 'default' : 'pointer' },
        }, creating ? '创建节点会话…' : '创建节点会话'),
        h('button', {
          'data-orch-p0': 'canvas-open',
          type: 'button',
          onClick: onOpen,
          style: { padding: '6px 14px', borderRadius: 8, cursor: 'pointer' },
        }, '打开节点对话')),
      // P0-3 通道探针（画布左下角；绝对定位，不遮挡中央「创建节点会话/打开节点对话」）。
      h('div', {
        'data-orch-p0': 'channel-probe',
        style: {
          position: 'absolute', left: 12, bottom: 12, zIndex: 6,
          display: 'flex', flexDirection: 'column', gap: 6, maxWidth: '46%',
          padding: '8px 10px', borderRadius: 10, border: BORDER,
          background: 'var(--dsw-alias-bg-card, #ffffff)', color: MUTED,
          font: '11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace',
          overflowWrap: 'anywhere',
        },
      },
      h('div', { style: { fontWeight: 600, color: LABEL } }, 'P0-3 通道探针'),
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
        h('button', {
          'data-orch-p0': 'probe-connection',
          type: 'button',
          onClick: () => { void onProbe('connection') },
          style: { padding: '3px 8px', borderRadius: 6, cursor: 'pointer', font: 'inherit' },
        }, '/api/orchestrator/ping'),
        h('button', {
          'data-orch-p0': 'probe-webserver',
          type: 'button',
          onClick: () => { void onProbe('webServer') },
          style: { padding: '3px 8px', borderRadius: 6, cursor: 'pointer', font: 'inherit' },
        }, '/orchestrator-p0/ping')),
      h('div', { 'data-orch-p0': 'probe-result', style: { whiteSpace: 'pre-wrap' } },
        `connection.fetch: ${describeProbe(channel.connection)}\nwebServer: ${describeProbe(channel.webServer)}`)))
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
     * 编排台视图：画布 + 创建/打开按钮 + 左上诊断；composer 仍由 chain 接管（画布全幅）。
     * @param {object} props slot 注入的 standard props + apply 闭包注入的 `sessions`/`getSidebarRight`
     */
    function OrchestratorView(props) {
      const viewProps = props === null || typeof props !== 'object' ? {} : props
      // 全幅：`data-conversation-composer-overlay` 是 conversation 的既定约定——
      // `.scrollBody:has(...)` 把 viewArea 变为 flex:1 1 0、composerSeat 变为
      // absolute overlay；不写这个属性，视图只会占据内容高度的一部分。
      const sessionId = viewProps.sessionId
      const sessions = viewProps.sessions
      // 右栏服务可能晚于本插件就绪，所以在点击时再读（getSidebarRight 是 apply 注入的闭包）。
      const getSidebarRight = viewProps.getSidebarRight

      const [phase, setPhase] = React.useState('idle')
      const [chainActive, setChainActive] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [selectedState, setSelectedState] = React.useState(() => getSelection())
      const [tabOpened, setTabOpened] = React.useState(false)
      // P0-3：通道探针的渲染快照（模块级 `channelProbe` 是 window.__orchP0.channel 的实时对象）。
      const [channelState, setChannelState] = React.useState(() => ({ ...channelProbe }))

      useMountEffect(() => {
        const release = claimComposer(sessionId)
        setChainActive(composerChainInstalled)
        return () => {
          release()
          setChainActive(false)
        }
      }, [sessionId])

      // 订阅模块级选择 store（画布与右栏 tab 共享）。只把「属于当前会话」的选择算作已选：
      // 右栏是当前会话自己的栏，别的父会话下的节点会话不会出现在它的 tab 里。
      React.useEffect(() => {
        setSelectedState(getSelection())
        return subscribeSelection(() => { setSelectedState(getSelection()) })
      }, [])
      const selectedHere = selectedState !== null && selectedState.parentSessionId === sessionId

      const applyError = (text) => {
        setError(text)
        diag.error = text
      }

      // 调试快照：跟随视图状态（不写日志，不落盘）。
      React.useEffect(() => {
        diag.phase = phase
        diag.error = error
        diag.chainActive = chainActive
        diag.rightTabOpened = tabOpened
      }, [phase, error, chainActive, tabOpened])
      React.useEffect(() => () => {
        diag.phase = 'idle'
        diag.error = null
        diag.chainActive = false
      }, [])

      // 打开右栏「节点对话」tab。openTab 需要 on-screen Session 的 store 已 adopt；
      // 编排台视图显示时该 Session 就是在屏会话，所以这里直接导航。
      const openChat = () => {
        const sidebarRight = typeof getSidebarRight === 'function' ? getSidebarRight() : undefined
        if (sidebarRight === undefined || sidebarRight === null || typeof sidebarRight.openTab !== 'function') {
          const text = 'sidebarRight 服务不可用，无法打开右栏 tab'
          applyError(text)
          diag.rightTabOpened = false
          diag.rightTabError = text
          setTabOpened(false)
          return
        }
        try {
          sidebarRight.openTab(TAB_KIND)
          applyError(null)
          diag.rightTabOpened = true
          diag.rightTabError = null
          setTabOpened(true)
        } catch (caught) {
          const text = `打开右栏 tab 失败：${caught instanceof Error ? caught.message : 'unknown'}`
          applyError(text)
          diag.rightTabOpened = false
          diag.rightTabError = text
          setTabOpened(false)
        }
      }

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
        if (typeof sessionId !== 'string' || sessionId === '') {
          applyError('视图缺少 sessionId，无法选择节点会话')
          setPhase('error')
          return
        }
        // 选择写进模块级 store，右栏 tab 体据此 retain；随后打开右栏。
        setSelection({ parentSessionId: sessionId, nodeSessionId: id })
        setPhase('ready')
        openChat()
      }

      /**
       * P0-3 通道探针：打一条 ping 路由并把结果写进 `window.__orchP0.channel` + 画布左下角。
       * 只做只读 GET；失败也静态化显示（不发日志、不落盘）。
       */
      const probeChannel = async (key) => {
        setChannelState((previous) => ({ ...previous, [key]: { pending: true } }))
        const result = await runChannelProbe(key)
        setChannelState((previous) => ({ ...previous, [key]: result }))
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
      h(Canvas, {
        phase,
        selected: selectedHere,
        onCreate: create,
        onOpen: openChat,
        onProbe: probeChannel,
        channel: channelState,
      }),
      h(DebugBadge, {
        sessionId,
        sessions,
        chainActive,
        selected: selectedHere,
        rightTabOpened: tabOpened,
        phase,
        error,
        fatal: diag.fatal,
      }),
      error === null ? null : h('div', {
        'data-orch-p0': 'view-error',
        style: {
          position: 'absolute', left: 16, right: 16, bottom: 12, zIndex: 7,
          padding: '6px 10px', borderRadius: 8, border: BORDER,
          background: 'var(--dsw-alias-bg-card, #ffffff)', color: DANGER,
          font: '12px/1.5 system-ui, sans-serif', overflowWrap: 'anywhere',
        },
      }, error))
    }

    /**
     * 视图级 CSS（P0 临时）：**composer CSS 兜底**——只要编排台视图在 DOM 里，就隐藏
     * 「包含该视图的 conversation scrollBody」里的宿主 composer seat
     * （`data-composer-seat` / `data-conversation-region="composer"`）。
     * `:has()` 只命中主对话（右栏 tab 里的 scrollBody 不含本视图），chain 失效时
     * 宿主 composer 也看不见、点不到。
     */
    const VIEW_CSS = [
      '[data-conversation-scroll]:has([data-orch-p0="view"]) [data-composer-seat]{display:none !important}',
      '[data-conversation-scroll]:has([data-orch-p0="view"]) [data-conversation-region="composer"]{display:none !important}',
    ].join('\n')

    // 模块级 `sessions`（tab 体 retain 用）；apply 时从 ctx 取一次。
    let sessions
    // 右栏服务的惰性引用：它可能在组合里晚于本插件就绪（或用 ctx.inject 等它）。
    let sidebarRightService

    function getSidebarRight() {
      return sidebarRightService
    }

    return {
      // 顶层只依赖画布必需的服务（slots/sessions），保证任何组合下画布都能加载；
      // 右栏相关服务用 ctx.inject 等就绪（官方 ui-subagent 同款），缺失时只是没有右栏 tab。
      inject: ['slots', 'sessions'],
      apply(ctx) {
        sessions = ctx.get('sessions')

        ctx.inject(['sidebarRight'], (scope) => scope.effect(() => {
          sidebarRightService = scope.sidebarRight
          return () => { sidebarRightService = undefined }
        }, 'orchestrator: sidebarRight reference'))

        // chain 条目在注册时就必须带 select（SlotCore 校验），且按 priority 升序选举：
        // -100 排在 ui-subagent 的只读 composer（-10）之前；但只有当 owner 的 sessionId
        // 正在显示编排台时 selectComposer 才会当选，所以不会跨 Session 抢占 composer。
        const installComposerChain = () => ctx.slots.inject('conversation.composer', () => ctx.slots.register({
          name: 'conversation.composer',
          priority: -100,
          select: selectComposer,
        }, ComposerTakeover))

        // 已挂载的编排台视图 Session 集合：首个 mount 注册 chain，最后一个 unmount 注销。
        // 实践中注册的 conversation.view 只会在主对话里渲染，所以集合大小是 0/1；
        // 引用计数保证重复 mount 时不会重复注册。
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

        // 右栏 tab 的三件注册都等在 sidebarRightTabs 就绪后做（组合里没有右栏时整个跳过）。
        ctx.inject(['sidebarRightTabs'], (scope) => {
          // 1) 右栏 tab 类型（页面型：无 patterns/canOpen，openTab 按 kind 打开）。
          scope.effect(() => scope.sidebarRightTabs.register({
            id: ID,
            kind: TAB_KIND,
            title: () => TAB_TITLE,
          }), 'orchestrator: right sidebar chat tab type')

          // 2) 右栏 tab 体（keyed slot，key=tab 类型的 id）；children 声明让渲染器注入
          //    SessionProvider/renderSlot（见文件头证据）。
          scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
            name: 'sidebar.right.pane.tab',
            key: ID,
            children: { [CHAT_SLOT]: { kind: 'single', scope: 'session' } },
          }, (tabProps) => h(P0ErrorBoundary, null, h(ChatTabBody, { ...tabProps, sessions })))), 'orchestrator: right sidebar chat tab body')

          // 3) 自注册的 conversation slot：照官方 sidebar-chat，在右栏 factory 树之外
          //    渲染宿主 `conversation.content`（不会触发递归保护）。
          scope.effect(() => scope.slots.inject(CHAT_SLOT, () => scope.slots.register({
            name: CHAT_SLOT,
          }, (panelProps) => h(P0ErrorBoundary, null, h(ConversationPanel, panelProps)))), 'orchestrator: right sidebar conversation')
        })

        // 4) 编排台视图（画布）；套一层 error boundary：任何渲染异常都显示到画布上（不白屏）。
        ctx.effect(() => ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: VIEW_ID,
          order: 20,
          label: () => '编排台',
        }, (viewProps) => h(P0ErrorBoundary, null,
          h(OrchestratorView, { ...viewProps, sessions, getSidebarRight })))), 'orchestrator: conversation.view')

        window.__orchP0 = {
          version: '0.0.0-p0e',
          view: VIEW_ID,
          tabKind: TAB_KIND,
          // 后续探针挂载点：报告当前是否处于「编排台视图接管 composer」状态。
          composerOwned: () => activeSessions.size > 0,
          // chain 是否真的注册成功（与 composerOwned 区分；失败时靠 CSS 兜底）。
          composerRegistered: () => composerChainInstalled,
          // E 方案诊断：选择/右栏 tab 状态；节点会话 id 只在内存（不打印、不落盘）。
          diag: () => ({ ...diag }),
          // P0-3 通道探针结果（点击画布左下角按钮后原地更新；只含 status/via/error）。
          channel: channelProbe,
          selection: () => (selectionState.value === null ? null : { ...selectionState.value }),
          openChat: () => { getSidebarRight()?.openTab?.(TAB_KIND) },
        }
        window.__orchP0.pluginId = ID
      },
    }
  },
})
