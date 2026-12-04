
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

