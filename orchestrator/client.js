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
 * **U5（并行新增，不替代 E）**：验证「`shell.overlay` 全屏画布取代工作区 + 卡片内 100% 原生
 * Chat」能否同时成立。入口是侧栏底部 `sidebar.footer.action`（id `orchestrator.u5.toggle`），
 * 覆盖层是 root 作用域 `shell.overlay`（id `orchestrator.u5.root`）。覆盖层注册时声明一个
 * session 作用域 child（`children: { 'orchestrator.u5.chat': { kind:'single', scope:'session' } }`）
 * 以拿到 `SessionProvider`/`renderSlot` 注入；每张卡片创建子会话后
 * `sessions.retain(SubagentAddress)` → `SessionProvider` → `renderSlot('orchestrator.u5.chat')`
 * → 复用 E 的 `ConversationPanel` → 宿主 `conversation.content`。诊断 `window.__orchU5`
 * （`state()/instances()/errors`）。U5 的具体依据与结论见
 * `docs/superpowers/spikes/2026-11-18-orchestrator-u5-overlay-chat.md`。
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
 * （P0 允许 fallback 字面值占位）；节点会话 id 只在内存与右栏标题，不打印不落盘
 * （U5 的 childId 同理：诊断只给前 6 位 prefix）。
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

    // ───────────────────────── U5：shell.overlay 画布 + 卡片内原生 Chat ─────────────────────────

    /**
     * U5 spike：验证「画布覆盖工作区 + 卡片内 100% 原生 Chat」能否同时成立。
     *
     * 与 E 方案（右栏 tab）的区别只在**挂载位置**：覆盖层注册在 `shell.overlay`（root 作用域
     * list slot，`dsh-client-ui-layout/src/client/index.ts:107`），位于主对话
     * `conversation.content` factory 树之外，所以卡片里再渲染 `conversation.content`
     * 不会触发 P0 的 `recursive render of factory` 保护。
     *
     * 注入依据（rc.2 源码）：
     *   - 声明了非 root 作用域 children 的 entry 会拿到 `SessionProvider` 与 `renderSlot`
     *     （`dsh-client-ui-renderer/src/client/scoped-slots.tsx` 的 `standardKit`，:590-641）；
     *   - `renderFactorySlot` 对所有 entry 都注入（同文件 :591）；
     *   - `sessions.retain(SubagentAddress)` 返回的 `SessionReference` 才能传给
     *     `SessionProvider`（`dsh-client-ui-session/src/client/index.ts` 的 `bindingSource`）。
     *
     * 目录结构：
     *   `sidebar.footer.action`（`orchestrator.u5.toggle`）→ 开关覆盖层；
     *   `shell.overlay`（`orchestrator.u5.root`）→ 全屏画布 + 3 张节点卡片；
     *   卡片内 `sessions.retain` → `SessionProvider` → `renderSlot('orchestrator.u5.chat')`
     *   → `ConversationPanel`（复用 E 的 phase 计算）→ `renderFactorySlot('conversation.content',
     *   {variant:'embedded', …}, {slots:{views:FixedChatView}})`。
     *
     * 约束：不 require 宿主 UI 包；颜色只用 `--dsw-alias-*`；childId 只在内存与 retain 里出现，
     * 不打印、不落盘（`window.__orchU5.instances()` 只给前 6 位 prefix）。
     */

    /** U5 卡片里的会话作用域 child slot（由 overlay entry 声明，下面 inject 注册组件）。 */
    const U5_CHAT_SLOT = 'orchestrator.u5.chat'
    /** 侧栏底部入口（list slot，owner props 只有 `{ wide }`）。 */
    const U5_TOGGLE_ID = 'orchestrator.u5.toggle'
    /** 全屏覆盖层（root 作用域 list slot，注册时声明上面的 session child）。 */
    const U5_OVERLAY_ID = 'orchestrator.u5.root'
    /** 三张固定节点卡片：U5 只验证「多份原生 Chat 能否共存」，不做 P1 节点模型。 */
    const U5_NODES = Object.freeze([
      { nodeId: 'A', title: '节点 A' },
      { nodeId: 'B', title: '节点 B' },
      { nodeId: 'C', title: '节点 C' },
    ])
    const U5_CARD_WIDTH = 268
    const U5_CARD_HEIGHT = 340
    const U5_SCALE_MIN = 0.4
    const U5_SCALE_MAX = 2

    /**
     * 节点卡片的模块级状态：只放内存，不写 URL / 日志 / 磁盘。`childId` 只用于
     * `sessions.retain(SubagentAddress)`；关层时卡片 unmount → release，重开时同一个
     * `childId` 重新 retain（宿主 Session 历史因此恢复）。
     */
    const u5NodeStates = U5_NODES.map((node) => ({
      nodeId: node.nodeId,
      title: node.title,
      childId: null,
      parentSessionId: null,
      /** idle | creating | ready | error */
      phase: 'idle',
      error: null,
      mounted: false,
      chatMounted: false,
      chatError: null,
    }))

    /** U5 诊断与开关状态（`errors` 即 `window.__orchU5.errors`，有界）。 */
    const u5 = { open: false, version: 0, errors: [] }
    const u5Listeners = new Set()

    function u5Bump() {
      u5.version += 1
      for (const listener of [...u5Listeners]) listener()
    }

    function u5Subscribe(listener) {
      u5Listeners.add(listener)
      return () => { u5Listeners.delete(listener) }
    }

    function u5Version() {
      return u5.version
    }

    function u5NodeState(nodeId) {
      return u5NodeStates.find((node) => node.nodeId === nodeId)
    }

    /** 记录一条卡片错误（静态化文本，供复测/截图；不写 console、不落盘）。 */
    function u5PushError(nodeId, label, error) {
      const raw = error instanceof Error ? error.message : String(error)
      u5.errors.push({ nodeId, label, message: raw.length > 300 ? `${raw.slice(0, 300)}…` : raw })
      if (u5.errors.length > 20) u5.errors.splice(0, u5.errors.length - 20)
    }

    function u5SetOpen(next) {
      const value = next === true
      if (u5.open === value) return
      u5.open = value
      u5Bump()
    }

    /** `U5 instances: n / overlays`：n = 已挂载的原生 Chat 数，overlays = 打开中的覆盖层数。 */
    function u5Instances() {
      let mounted = 0
      let chat = 0
      for (const node of u5NodeStates) {
        if (node.mounted) mounted += 1
        if (node.chatMounted) chat += 1
      }
      return { mounted, chat, overlays: u5.open ? 1 : 0 }
    }

    /** 订阅模块级 U5 版本（getSnapshot 返回稳定原始值，满足 useSyncExternalStore）。 */
    function useU5Version() {
      return React.useSyncExternalStore(u5Subscribe, u5Version, u5Version)
    }

    /**
     * 当前 on-screen 会话 id：`ctx.uiSession.adapter.current.getSnapshot().key`
     * （与 `dsh-client-ui-sidebar-right/src/client/index.ts:119` 同款）。
     * 只用于 `x-orch-session` 头与 retain 的 parentSessionId，不打印。
     */
    function u5CurrentSessionId() {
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

    /**
     * 卡片内「创建会话（探针）」：调 P0 dev 路由建 continuable 子会话（宿主等首轮最多 90s，
     * 这里沿用 150s client 超时）。childId 只写内存。
     */
    async function u5CreateNode(nodeId) {
      const node = u5NodeState(nodeId)
      if (node === undefined || node.phase === 'creating') return
      const parentSessionId = u5CurrentSessionId()
      if (parentSessionId === null) {
        node.phase = 'error'
        node.error = '没有 on-screen 会话：拿不到 x-orch-session，无法创建节点会话'
        u5PushError(nodeId, 'create', node.error)
        u5Bump()
        return
      }
      node.phase = 'creating'
      node.error = null
      u5Bump()
      const body = await requestJson(DEV.create, {
        method: 'POST',
        headers: { 'x-orch-session': parentSessionId },
      }, CREATE_TIMEOUT_MS)
      if (body.ok !== true) {
        node.phase = 'error'
        node.error = errorText(body)
        u5PushError(nodeId, 'create', node.error)
        u5Bump()
        return
      }
      const childId = body.data === null || typeof body.data !== 'object' ? undefined : body.data.sessionId
      if (typeof childId !== 'string' || childId === '') {
        node.phase = 'error'
        node.error = 'create: 响应缺少 data.sessionId'
        u5PushError(nodeId, 'create', node.error)
        u5Bump()
        return
      }
      node.childId = childId
      node.parentSessionId = parentSessionId
      node.phase = 'ready'
      u5Bump()
    }

    /** 卡片「关闭会话」：清掉 childId → effect cleanup release；卡片回到「创建会话」。 */
    function u5ReleaseNode(nodeId) {
      const node = u5NodeState(nodeId)
      if (node === undefined) return
      node.childId = null
      node.parentSessionId = null
      node.phase = 'idle'
      node.error = null
      node.chatError = null
      node.chatMounted = false
      u5Bump()
    }

    /** 卡片内的单行占位/错误文本。 */
    function U5CardPlaceholder({ text, danger }) {
      return h('div', {
        'data-orch-u5': 'card-placeholder',
        style: {
          flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
          padding: 12, textAlign: 'center', font: '12px/1.6 system-ui, sans-serif',
          color: danger === true ? DANGER : MUTED, overflowWrap: 'anywhere',
        },
      }, text)
    }

    /**
     * 卡片级 error boundary：任何卡片（含卡片内原生 Chat）的渲染异常只落在这一张卡片里，
     * 并写进 `window.__orchU5.errors`；整个覆盖层不白屏。
     */
    class U5CardBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error) {
        const node = u5NodeState(this.props.nodeId)
        if (node !== undefined) {
          node.chatMounted = false
          node.chatError = error instanceof Error ? error.message : String(error)
        }
        u5PushError(this.props.nodeId, 'render', error)
        u5Bump()
      }

      render() {
        if (this.state.error === null) return this.props.children
        const message = this.state.error instanceof Error ? this.state.error.message : String(this.state.error)
        return h('div', {
          'data-orch-u5': 'card-error',
          style: {
            flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center', gap: 8, padding: 12,
            textAlign: 'center', font: '12px/1.6 system-ui, sans-serif', overflowWrap: 'anywhere',
            color: DANGER, background: 'var(--dsw-alias-bg-card, #ffffff)',
          },
        },
        h('div', null, '卡片渲染出错'),
        h('div', { style: { fontSize: 11, color: MUTED } }, message),
        h('button', {
          type: 'button',
          onClick: () => { this.setState({ error: null }) },
          style: { padding: '4px 10px', borderRadius: 8, cursor: 'pointer', font: 'inherit' },
        }, '重试渲染'))
      }
    }

    /** 覆盖层级 error boundary：覆盖层自身渲染异常时给出可关闭的错误面板。 */
    class U5OverlayBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error) {
        u5PushError(null, 'overlay', error)
        u5Bump()
      }

      render() {
        if (this.state.error === null) return this.props.children
        const message = this.state.error instanceof Error ? this.state.error.message : String(this.state.error)
        return h('div', {
          'data-orch-u5': 'overlay-error',
          style: {
            position: 'fixed', inset: 0, zIndex: 1001, display: 'flex', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24,
            textAlign: 'center', font: '13px/1.6 system-ui, sans-serif', overflowWrap: 'anywhere',
            color: DANGER, background: 'var(--dsw-alias-bg-base, #ffffff)',
          },
        },
        h('strong', null, '编排台覆盖层渲染出错（U5）'),
        h('div', null, message),
        h('button', {
          type: 'button',
          onClick: () => { this.setState({ error: null }) },
          style: { padding: '6px 12px', borderRadius: 8, cursor: 'pointer' },
        }, '重试渲染'),
        h('button', {
          type: 'button',
          onClick: () => { u5SetOpen(false); this.setState({ error: null }) },
          style: { padding: '6px 12px', borderRadius: 8, cursor: 'pointer' },
        }, '关闭覆盖层'))
      }
    }

    /**
     * 一张节点卡片：childId 存在时 retain → `SessionProvider` → 渲染自注册的会话作用域
     * child slot（`ConversationPanel` → 宿主 `conversation.content`）。
     * 关卡片/关层时 release，重开重新 retain。
     */
    function U5Card(props) {
      const nodeId = props.nodeId
      const sessions = props.sessions
      const renderSlot = props.renderSlot
      const SessionProvider = props.SessionProvider
      useU5Version()
      const node = u5NodeState(nodeId)
      const [held, setHeld] = React.useState({ key: null, reference: null })
      const [retainError, setRetainError] = React.useState(null)
      const childId = node === undefined ? null : node.childId
      const parentSessionId = node === undefined ? null : node.parentSessionId
      const retainKey = childId === null || parentSessionId === null
        ? null
        : `${parentSessionId}\u0000${childId}`

      // 挂载计数（诊断实例数用）。
      React.useEffect(() => {
        const current = u5NodeState(nodeId)
        if (current === undefined) return undefined
        current.mounted = true
        u5Bump()
        return () => {
          current.mounted = false
          current.chatMounted = false
          u5Bump()
        }
      }, [nodeId])

      // retain：key 变化（新建/关闭）时换 reference；cleanup 必 release。
      React.useEffect(() => {
        const current = u5NodeState(nodeId)
        if (current === undefined) return undefined
        setHeld({ key: null, reference: null })
        setRetainError(null)
        current.chatError = null
        if (retainKey === null) {
          current.chatMounted = false
          u5Bump()
          return undefined
        }
        if (sessions === undefined || sessions === null || typeof sessions.retain !== 'function') {
          const text = 'sessions 服务不可用，无法打开节点会话'
          setRetainError(text)
          current.chatError = text
          u5PushError(nodeId, 'retain', text)
          u5Bump()
          return undefined
        }
        let reference
        try {
          // target 必传 SubagentAddress：宿主刚建的子会话未必已进 client 列表/子代理目录。
          reference = sessions.retain({
            parentSessionId,
            childSessionId: childId,
            mode: 'continuable',
          }, { source: 'orchestratorU5' })
        } catch (caught) {
          const text = `retain 失败：${caught instanceof Error ? caught.message : 'unknown'}`
          setRetainError(text)
          current.chatError = text
          u5PushError(nodeId, 'retain', caught)
          u5Bump()
          return undefined
        }
        setHeld({ key: retainKey, reference })
        u5Bump()
        return () => {
          try {
            reference.release()
          } catch {
            /* 已释放过就忽略；卸载路径不抛 */
          }
        }
      }, [retainKey, sessions, nodeId])

      // 原生 Chat 挂载计数（心跳只给诊断；渲染异常由 U5CardBoundary 兜住）。
      React.useEffect(() => {
        const current = u5NodeState(nodeId)
        if (current === undefined || held.reference === null) return undefined
        current.chatMounted = true
        u5Bump()
        return () => {
          current.chatMounted = false
          u5Bump()
        }
      }, [held.reference, nodeId])

      const chatReady = held.key !== null && held.key === retainKey && held.reference !== null
      const status = node === undefined
        ? 'unknown'
        : node.phase === 'creating'
          ? '创建中…'
          : node.phase === 'error'
            ? '出错'
            : chatReady
              ? '原生 Chat'
              : childId === null ? '未创建' : '打开中…'

      let body
      if (retainError !== null || (node !== undefined && node.error !== null)) {
        body = h('div', {
          'data-orch-u5': 'node-error',
          style: {
            flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center', gap: 8, padding: 12,
            textAlign: 'center', font: '12px/1.6 system-ui, sans-serif', overflowWrap: 'anywhere',
            color: DANGER,
          },
        },
        h('div', null, retainError ?? node.error),
        h('button', {
          type: 'button',
          onClick: () => {
            if (retainError !== null) {
              // retain 失败：清掉 childId 重新创建（旧子会话不删，rc.2 无删除 API）。
              u5ReleaseNode(nodeId)
              setRetainError(null)
            } else {
              u5ReleaseNode(nodeId)
            }
          },
          style: { padding: '4px 10px', borderRadius: 8, cursor: 'pointer', font: 'inherit' },
        }, retainError !== null ? '重新创建' : '重试'))
      } else if (node !== undefined && node.phase === 'creating') {
        body = h(U5CardPlaceholder, { text: '创建节点会话中…（宿主等首轮，最长约 90s）' })
      } else if (childId === null) {
        body = h('div', {
          style: { flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 },
        },
        h('button', {
          'data-orch-u5': 'create',
          type: 'button',
          onClick: () => { void u5CreateNode(nodeId) },
          style: {
            padding: '8px 14px', borderRadius: 8, cursor: 'pointer',
            border: BORDER, background: 'var(--dsw-alias-bg-base, #ffffff)', color: LABEL,
            font: 'inherit',
          },
        }, '创建会话（探针）'))
      } else if (!chatReady) {
        body = h(U5CardPlaceholder, { text: '正在 retain 节点会话…' })
      } else if (SessionProvider === undefined || typeof renderSlot !== 'function') {
        body = h(U5CardPlaceholder, {
          text: 'SessionProvider/renderSlot 未注入（children 声明未生效）',
          danger: true,
        })
      } else {
        body = h('div', {
          'data-orch-u5': 'chat',
          style: { flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' },
        },
        h(SessionProvider, { session: held.reference }, renderSlot(U5_CHAT_SLOT, {})))
      }

      return h('section', {
        'data-orch-u5': 'card',
        'data-orch-u5-node': nodeId,
        'data-orch-u5-status': status,
        style: {
          width: '100%', height: '100%', display: 'flex', flexDirection: 'column',
          minHeight: 0, overflow: 'hidden', borderRadius: 12,
          border: BORDER, background: 'var(--dsw-alias-bg-card, #ffffff)',
          boxShadow: '0 8px 24px rgba(0, 0, 0, 0.08)',
          pointerEvents: 'auto',
        },
      },
      h('header', {
        style: {
          flex: 'none', display: 'flex', alignItems: 'center', gap: 8,
          height: 34, padding: '0 10px', borderBottom: BORDER,
          font: '12px/1.4 system-ui, sans-serif',
        },
      },
      h('span', { style: { fontWeight: 600, color: LABEL } }, node === undefined ? nodeId : node.title),
      h('span', { style: { color: MUTED, fontSize: 11 } }, status),
      h('span', { style: { flex: 1 } }),
      childId === null
        ? null
        : h('button', {
          'data-orch-u5': 'release',
          type: 'button',
          title: '关闭会话（release）',
          onClick: () => { u5ReleaseNode(nodeId) },
          style: {
            border: 'none', background: 'transparent', color: MUTED, cursor: 'pointer',
            font: '12px/1 system-ui, sans-serif', padding: 4,
          },
        }, '✕')),
      h('div', { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } },
        h(U5CardBoundary, { nodeId, key: retainKey ?? 'none' }, body)))
    }

    /** 侧栏底部入口：打开/关闭覆盖层（rail 宽度下只显示图标）。 */
    function U5Toggle(props) {
      const wide = props !== null && typeof props === 'object' && props.wide === true
      useU5Version()
      const open = u5.open
      return h('button', {
        'data-orch-u5': 'toggle',
        'data-orch-u5-open': open,
        type: 'button',
        title: open ? '关闭编排台画布' : '打开编排台画布（U5 overlays）',
        'aria-pressed': open,
        onClick: () => { u5SetOpen(!u5.open) },
        style: {
          display: 'inline-flex', alignItems: 'center', justifyContent: wide ? 'flex-start' : 'center',
          gap: 8, width: wide ? '100%' : 36, height: wide ? 42 : 36,
          margin: wide ? '8px 0 0' : '0', padding: wide ? '0 10px 0 8px' : 0,
          border: 'none', borderRadius: wide ? 12 : 999,
          background: open ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
          color: 'var(--dsw-alias-text-primary, #1f1f1f)',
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

    /**
     * 全屏覆盖层：顶栏（标题 + 实例数 + 关闭）、画布视口（背景拖拽平移、滚轮缩放）、
     * 世界层里三张节点卡片。画布固定在 `fixed inset:0`，取代工作区。
     *
     * 交互边界：卡片内的滚轮/指针事件一律留给原生 Chat（缩放与平移只在卡片之外触发），
     * 这样「平移/缩放画布」不会吃掉 Chat 的滚动与输入。
     */
    function U5Overlay(props) {
      const sessions = props.sessions
      const renderSlot = props.renderSlot
      const SessionProvider = props.SessionProvider
      useU5Version()
      const open = u5.open
      const [view, setView] = React.useState({ x: 32, y: 24, scale: 1 })
      const [dragging, setDragging] = React.useState(false)
      const viewportRef = React.useRef(null)
      const dragRef = React.useRef(null)

      // Esc 关闭（用户复测步骤 1/6）。
      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') u5SetOpen(false)
        }
        window.addEventListener('keydown', onKey)
        return () => { window.removeEventListener('keydown', onKey) }
      }, [open])

      // 滚轮缩放：卡片内滚轮不拦截（交给原生 Chat 滚动），卡片外以光标为锚点缩放。
      React.useEffect(() => {
        if (!open) return undefined
        const element = viewportRef.current
        if (element === null) return undefined
        const onWheel = (event) => {
          const target = event.target
          if (target instanceof Element && target.closest('[data-orch-u5="card"]') !== null) return
          event.preventDefault()
          const rect = element.getBoundingClientRect()
          const pointerX = event.clientX - rect.left
          const pointerY = event.clientY - rect.top
          setView((previous) => {
            const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12
            const scale = Math.min(U5_SCALE_MAX, Math.max(U5_SCALE_MIN, previous.scale * factor))
            if (scale === previous.scale) return previous
            const worldX = (pointerX - previous.x) / previous.scale
            const worldY = (pointerY - previous.y) / previous.scale
            return { scale, x: pointerX - worldX * scale, y: pointerY - worldY * scale }
          })
        }
        element.addEventListener('wheel', onWheel, { passive: false })
        return () => { element.removeEventListener('wheel', onWheel) }
      }, [open])

      // 背景拖拽平移（起点不在卡片/顶栏内，避免抢走 Chat 的指针事件）。
      React.useEffect(() => {
        if (!dragging) return undefined
        const onMove = (event) => {
          const drag = dragRef.current
          if (drag === null || event.pointerId !== drag.pointerId) return
          setView((previous) => ({
            ...previous,
            x: drag.originX + (event.clientX - drag.startX),
            y: drag.originY + (event.clientY - drag.startY),
          }))
        }
        const onEnd = (event) => {
          const drag = dragRef.current
          if (drag === null || event.pointerId !== drag.pointerId) return
          dragRef.current = null
          setDragging(false)
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onEnd)
        window.addEventListener('pointercancel', onEnd)
        return () => {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onEnd)
          window.removeEventListener('pointercancel', onEnd)
        }
      }, [dragging])

      if (!open) return null

      const onPointerDown = (event) => {
        if (event.button !== 0) return
        const target = event.target
        if (target instanceof Element) {
          if (target.closest('[data-orch-u5="card"]') !== null) return
          if (target.closest('[data-orch-u5="toolbar"]') !== null) return
        }
        event.preventDefault()
        dragRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          originX: view.x,
          originY: view.y,
        }
        setDragging(true)
      }

      const summary = u5Instances()
      const worldStyle = {
        position: 'absolute', left: 0, top: 0,
        width: U5_CARD_WIDTH * U5_NODES.length + 40 * (U5_NODES.length + 1),
        height: U5_CARD_HEIGHT + 120,
        transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
        transformOrigin: '0 0',
        willChange: 'transform',
      }

      return h('div', {
        'data-orch-u5': 'root',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '编排台画布（U5 实验）',
        style: {
          position: 'fixed', inset: 0, zIndex: 1000,
          display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0,
          background: 'var(--dsw-alias-bg-base, #ffffff)',
          color: LABEL, font: '13px/1.5 system-ui, sans-serif',
          pointerEvents: 'auto',
        },
      },
      h('div', {
        'data-orch-u5': 'toolbar',
        style: {
          flex: 'none', height: 48, display: 'flex', alignItems: 'center', gap: 12,
          padding: '0 16px', borderBottom: BORDER,
          background: 'var(--dsw-alias-bg-base, #ffffff)',
        },
      },
      h('span', { style: { fontWeight: 600 } }, '编排台 U5 · shell.overlay 画布'),
      h('span', {
        'data-orch-u5': 'instances',
        style: {
          font: '11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace', color: MUTED,
        },
      }, `U5 instances: ${summary.chat} / overlays ${summary.overlays}`),
      h('span', { style: { flex: 1 } }),
      h('span', { style: { fontSize: 11, color: MUTED } }, '背景拖拽平移 · 滚轮缩放（卡片内滚轮=Chat 滚动）'),
      h('button', {
        'data-orch-u5': 'reset-view',
        type: 'button',
        onClick: () => { setView({ x: 32, y: 24, scale: 1 }) },
        style: {
          padding: '4px 10px', borderRadius: 8, cursor: 'pointer', font: '12px/1 system-ui, sans-serif',
          border: BORDER, background: 'var(--dsw-alias-bg-base, #ffffff)', color: LABEL,
        },
      }, '重置视图'),
      h('button', {
        'data-orch-u5': 'close',
        type: 'button',
        title: '关闭覆盖层（Esc）',
        onClick: () => { u5SetOpen(false) },
        style: {
          padding: '4px 12px', borderRadius: 8, cursor: 'pointer', font: '12px/1 system-ui, sans-serif',
          border: BORDER, background: 'var(--dsw-alias-bg-base, #ffffff)', color: LABEL,
        },
      }, '关闭')),
      h('div', {
        'data-orch-u5': 'viewport',
        ref: viewportRef,
        onPointerDown,
        style: {
          position: 'relative', flex: 1, minHeight: 0, overflow: 'hidden',
          cursor: dragging ? 'grabbing' : 'grab', touchAction: 'none',
          background: 'var(--dsw-alias-bg-base, #ffffff)',
          backgroundImage: 'radial-gradient(var(--dsw-alias-border-l2, #e0e0e0) 1px, transparent 1px)',
          backgroundSize: '24px 24px',
        },
      },
      h('div', { 'data-orch-u5': 'world', style: worldStyle },
        U5_NODES.map((node, index) => h('div', {
          key: node.nodeId,
          style: {
            position: 'absolute',
            left: 40 + index * (U5_CARD_WIDTH + 40),
            top: 40,
            width: U5_CARD_WIDTH,
            height: U5_CARD_HEIGHT,
          },
        },
        h(U5Card, {
          nodeId: node.nodeId,
          sessions,
          renderSlot,
          SessionProvider,
        }))))))
    }

    // 模块级 `sessions`（tab 体 retain 用）；apply 时从 ctx 取一次。
    let sessions
    // `uiSession` 服务（U5 读当前 on-screen 会话 id 用）；组合里晚就绪时由 ctx.inject 等它。
    let uiSessionService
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

        // U5：当前 on-screen 会话 id 的唯一来源（`ctx.uiSession.adapter.current`）。
        // 与官方 ui-sidebar-right 同款；服务晚就绪时 ctx.inject 会等它，缺失时只是创建按钮报错。
        ctx.inject(['uiSession'], (scope) => scope.effect(() => {
          uiSessionService = scope.uiSession
          return () => { uiSessionService = undefined }
        }, 'orchestrator: uiSession reference'))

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

        // 5) U5：侧栏底部入口（list slot，owner props 只有 `{ wide }`）。
        ctx.effect(() => ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: U5_TOGGLE_ID,
          order: 40,
        }, (toggleProps) => h(U5Toggle, toggleProps))), 'orchestrator: u5 sidebar footer toggle')

        // 6) U5：`shell.overlay` 全屏画布（root 作用域 list slot，位于 conversation factory 树外）。
        //    `children` 声明是这个 entry 被注入 `SessionProvider`/`renderSlot` 的唯一前提：
        //    `scoped-slots.tsx` 的 standardKit 只在 entry.children 里出现非 root 作用域时
        //    才注入 SessionProvider（:623-641），而 renderSlot 在声明 children 后注入（:590）。
        ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: U5_OVERLAY_ID,
          order: 200,
          children: { [U5_CHAT_SLOT]: { kind: 'single', scope: 'session' } },
        }, (overlayProps) => h(U5OverlayBoundary, null,
          h(U5Overlay, { ...overlayProps, sessions })))), 'orchestrator: u5 overlay canvas')

        // 7) U5：卡片内会话作用域 Chat 子 slot（由上面的 children 声明，和 E 的 tab body 同款）。
        //    它拿到 session 标准 kit（useSession/useConversation），再复用 E 的 ConversationPanel
        //    渲染宿主 `conversation.content` factory。
        ctx.effect(() => ctx.slots.inject(U5_CHAT_SLOT, () => ctx.slots.register({
          name: U5_CHAT_SLOT,
        }, (panelProps) => h(ConversationPanel, panelProps))), 'orchestrator: u5 overlay conversation')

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

        // U5 诊断（临时）：`state()/instances()/errors` + 打开/关闭入口。
        // 只暴露 childId 前 6 位 prefix；不写 console、不落盘。
        window.__orchU5 = {
          version: '0.0.0-u5',
          overlayId: U5_OVERLAY_ID,
          toggleId: U5_TOGGLE_ID,
          open: () => { u5SetOpen(true) },
          close: () => { u5SetOpen(false) },
          state: () => ({
            open: u5.open,
            instances: u5Instances(),
            nodes: u5NodeStates.map((node) => ({
              nodeId: node.nodeId,
              phase: node.phase,
              hasChild: node.childId !== null,
              mounted: node.mounted,
              chatMounted: node.chatMounted,
            })),
            errors: u5.errors.length,
          }),
          instances: () => u5NodeStates.map((node) => ({
            nodeId: node.nodeId,
            childIdPrefix: node.childId === null ? null : node.childId.slice(0, 6),
            mounted: node.mounted,
            chatMounted: node.chatMounted,
            error: node.chatError ?? node.error,
          })),
          errors: u5.errors,
        }
      },
    }
  },
})
