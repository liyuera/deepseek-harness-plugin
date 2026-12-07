    /**
     * 取用户消息文本节点要渲染的字符串。
     * 与内置渲染器保持同一优先级：`display` 优先，其次 `text`，最后原始片段。
     * @param {unknown} node - UserText 节点。
     * @param {unknown} raw - 原文片段。
     * @returns {string} 待渲染文本。
     */
    function userTextOf (node, raw) {
      const data = node !== null && typeof node === 'object' ? node.data : undefined
      if (data !== null && typeof data === 'object') {
        if (typeof data.display === 'string') return data.display
        if (typeof data.text === 'string') return data.text
      }
      return typeof raw === 'string' ? raw : ''
    }

    /**
     * 判断渲染容器是单行裁剪（队列预览）还是正常文档流。
     * 只看布局信号，不认宿主的类名/属性名：`white-space: nowrap` 或
     * `-webkit-line-clamp` 出现即视为紧凑环境。
     * @param {Element} element - 我们的渲染根节点。
     * @returns {'doc' | 'inline'} 布局模式。
     */
    function detectLayout (element) {
      if (typeof window === 'undefined') return 'doc'
      let node = element.parentElement
      for (let depth = 0; node !== null && depth < LAYOUT_LOOKUP_DEPTH; depth += 1) {
        const style = window.getComputedStyle(node)
        if (style.whiteSpace === 'nowrap') return 'inline'
        const clamp = style.webkitLineClamp
        if (clamp !== undefined && clamp !== '' && clamp !== 'none') return 'inline'
        node = node.parentElement
      }
      return 'doc'
    }

    /**
     * 用户消息卡片的文本节点渲染器（覆盖内置 `text`）。
     *
     * Transcript、待发送回显、队列预览与 `/goal` 输入回显都走同一个 Factory，
     * 所以一处覆盖，四处的用户文本都按 Markdown 渲染。
     * @param {object} props - 槽 props：`node`/`raw`/`interactive` 与标准 props。
     * @returns {object} React 节点。
     */
    function MarkdownUserText (props) {
      const { node, raw } = props
      const cardsOn = useStoreSlice(store.selectCards)
      const text = userTextOf(node, raw)
      const rootRef = React.useRef(null)
      const [ layout, setLayout ] = React.useState('doc')

      // 首帧前量一次：队列预览的单行裁剪容器要降级成行内紧凑排版。
      React.useLayoutEffect(() => {
        const element = rootRef.current
        if (element === null || element === undefined) return
        setLayout(detectLayout(element))
      }, [text, cardsOn])

      const parsed = React.useMemo(() => {
        if (!cardsOn || text === '') return null
        try {
          return parseMarkdown(text)
        } catch {
          return null
        }
      }, [text, cardsOn])

      // 开关关闭、解析失败、或本来就是纯空白：保持内置纯文本外观。
      if (parsed === null || parsed.length === 0) {
        return h('span', { ref: rootRef, className: 'dmd-plain' }, text)
      }
      return h('div', {
        ref: rootRef,
        className: 'dmd-card',
        'data-md-composer': '',
        'data-layout': layout,
      }, renderMarkdown(h, parsed, { mode: layout }))
    }
