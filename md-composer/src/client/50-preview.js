    /** 复制反馈的保留时长（ms）。 */
    const COPY_FEEDBACK_MS = 1400

    /**
     * 输入框上方的实时 MD 预览面板。
     * 数据直接来自槽的 owner props（`InputZone.input.draft`），
     * 渲染器与消息卡片共用，所以预览就是发送后的样子。
     * @param {object} props - 槽 props：InputZone 与标准 props。
     * @returns {object | null} React 节点。
     */
    function PreviewDock (props) {
      const { input, t } = props
      const open = useStoreSlice(store.selectPreview)
      const draft = input !== null && input !== undefined && typeof input.draft === 'string' ? input.draft : ''
      const [ copied, setCopied ] = React.useState(false)
      const timerRef = React.useRef(0)

      React.useEffect(() => () => {
        if (timerRef.current !== 0) window.clearTimeout(timerRef.current)
      }, [])

      const parsed = React.useMemo(() => {
        try {
          return parseMarkdown(draft)
        } catch {
          return null
        }
      }, [draft])

      const stats = React.useMemo(
        () => markdownStats(draft, parsed === null ? [] : parsed),
        [draft, parsed],
      )

      if (!open) return null

      /**
       * 复制整份 Markdown 原文。
       * @returns {void}
       */
      const copy = () => {
        const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
        if (clipboard === undefined || typeof clipboard.writeText !== 'function') return
        clipboard.writeText(draft).then(() => {
          setCopied(true)
          if (timerRef.current !== 0) window.clearTimeout(timerRef.current)
          timerRef.current = window.setTimeout(() => { setCopied(false); timerRef.current = 0 }, COPY_FEEDBACK_MS)
        }, () => {})
      }

      const empty = draft.trim() === ''
      let body
      if (empty) body = h('div', { className: 'dmd-preview-empty' }, t('preview.empty'))
      else if (parsed === null) body = h('div', { className: 'dmd-preview-empty' }, t('preview.failed'))
      else body = renderMarkdown(h, parsed, { mode: 'doc' })

      return h('div', { className: 'dmd-preview', 'data-md-composer': '' },
        h('div', { className: 'dmd-preview-head' },
          h('span', { className: 'dmd-preview-title' }, h(MarkdownMark), h('span', null, t('preview.title'))),
          h('span', { className: 'dmd-preview-stats' }, t('preview.stats', stats)),
          h('span', { className: 'dmd-preview-actions' },
            h('button', {
              type: 'button',
              className: 'dmd-mini',
              onClick: copy,
              disabled: empty,
              'data-copied': copied ? 'true' : 'false',
            }, copied ? t('preview.copied') : t('preview.copy')),
            h('button', {
              type: 'button',
              className: 'dmd-mini dmd-mini-icon',
              onClick: () => store.setPreview(false),
              title: t('preview.close'),
              'aria-label': t('preview.close'),
            }, '✕'))),
        h('div', { className: 'dmd-preview-body' }, body))
    }
