    /** 浮层宽度（px），同时用于可视区夹取。 */
    const PANEL_WIDTH = 316
    /** 浮层与视口边缘的最小间距。 */
    const PANEL_MARGIN = 8

    /**
     * 阻止按钮抢走编辑器的焦点与选区。
     * Lexical 的选区只在编辑器仍持焦时才是“活”的，而 `captureInsertion()`
     * 依赖它；所以整块工具栏在 `mousedown` 阶段就取消默认行为。
     * @param {MouseEvent} event - 鼠标按下事件。
     * @returns {void}
     */
    function keepEditorFocus (event) {
      event.preventDefault()
    }

    /**
     * 输入框工具行的「MD」按钮 + 格式浮层。
     * @param {object} props - 槽 props：InputZone（session、input）与标准 props。
     * @returns {object | null} React 节点。
     */
    function Toolbar (props) {
      const { input, inputActions, t } = props
      const [ open, setOpen ] = React.useState(false)
      const [ anchor, setAnchor ] = React.useState(null)
      const buttonRef = React.useRef(null)
      const panelRef = React.useRef(null)
      const draft = input !== null && input !== undefined && typeof input.draft === 'string' ? input.draft : ''
      const previewOn = useStoreSlice(store.selectPreview)
      const cardsOn = useStoreSlice(store.selectCards)

      /** 记录按钮位置，供浮层定位。 */
      const measure = React.useCallback(() => {
        const element = buttonRef.current
        if (element === null || element === undefined) return
        const rect = element.getBoundingClientRect()
        setAnchor({ left: rect.left, top: rect.top })
      }, [])

      React.useEffect(() => {
        if (!open) return undefined
        measure()
        window.addEventListener('resize', measure)
        window.addEventListener('scroll', measure, true)
        return () => {
          window.removeEventListener('resize', measure)
          window.removeEventListener('scroll', measure, true)
        }
      }, [open, measure])

      React.useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (!(target instanceof Element)) return
          if (panelRef.current !== null && panelRef.current !== undefined && panelRef.current.contains(target)) return
          if (buttonRef.current !== null && buttonRef.current !== undefined && buttonRef.current.contains(target)) return
          setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
        }
      }, [open])

      if (typeof inputActions === 'undefined' || inputActions === null) return null

      /**
       * 套用一个格式动作：捕获选区 → 纯函数改写 → 写回草稿。
       * @param {string} format - 动作名。
       * @returns {void}
       */
      const runAction = (format) => {
        const span = inputActions.captureInsertion()
        const result = applyFormat(format, draft, span.start, span.end, {
          placeholder: t('placeholder.text'),
          linkLabel: t('placeholder.link'),
          columns: [t('table.col1'), t('table.col2')],
        })
        if (result === null) return
        const applied = inputActions.insertText(result.text, {
          start: result.start,
          end: result.end,
          draftRev: span.draftRev,
        })
        if (applied) inputActions.persistDraft()
      }

      const panel = open && anchor !== null
        ? h(ToolbarPanel, {
          anchor,
          panelRef,
          t,
          previewOn,
          cardsOn,
          onAction: runAction,
          onTogglePreview: () => store.setPreview(!previewOn),
          onToggleCards: () => store.setCards(!cardsOn),
        })
        : null

      return h(React.Fragment, null,
        h('button', {
          ref: buttonRef,
          type: 'button',
          className: 'dmd-trigger',
          'data-md-composer': '',
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          'data-open': open ? 'true' : 'false',
          title: t('toolbar.title'),
          onMouseDown: keepEditorFocus,
          onClick: () => setOpen((value) => !value),
        }, h('span', { className: 'dmd-trigger-mark' }, 'MD'), h('span', { className: 'dmd-trigger-caret', 'aria-hidden': 'true' }, '▾')),
        panel === null ? null : (createPortal === null ? panel : createPortal(panel, document.body)))
    }

    /**
     * 格式浮层本体（portal 到 body，按按钮矩形向上定位）。
     * @param {object} props - 位置、文案、开关状态与回调。
     * @returns {object} React 节点。
     */
    function ToolbarPanel ({ anchor, panelRef, t, previewOn, cardsOn, onAction, onTogglePreview, onToggleCards }) {
      const viewportWidth = typeof window === 'undefined' ? 1024 : window.innerWidth
      const viewportHeight = typeof window === 'undefined' ? 768 : window.innerHeight
      const left = Math.max(PANEL_MARGIN, Math.min(anchor.left, viewportWidth - PANEL_WIDTH - PANEL_MARGIN))
      const bottom = Math.max(PANEL_MARGIN, viewportHeight - anchor.top + PANEL_MARGIN)
      return h('div', {
        ref: panelRef,
        className: 'dmd-pop',
        role: 'dialog',
        'aria-label': t('panel.title'),
        'data-md-composer': '',
        style: { left: `${left}px`, bottom: `${bottom}px`, width: `${PANEL_WIDTH}px` },
        onMouseDown: keepEditorFocus,
      },
      h('div', { className: 'dmd-pop-head' },
        h('span', { className: 'dmd-pop-title' }, h(MarkdownMark), h('span', null, t('panel.title'))),
        h('span', { className: 'dmd-pop-hint' }, t('panel.hint'))),
      h('div', { className: 'dmd-grid' }, FORMAT_ACTIONS.map((format) => h('button', {
        key: format,
        type: 'button',
        className: 'dmd-cell',
        title: t(`action.${format}`),
        'aria-label': t(`action.${format}`),
        'data-format': format,
        onClick: () => onAction(format),
      },
      h('span', { className: 'dmd-cell-icon' }, actionIcon(format)),
      h('span', { className: 'dmd-cell-label' }, t(`action.${format}`))))),
      h('div', { className: 'dmd-foot' },
        switchRow('preview', t('switch.preview'), previewOn, onTogglePreview),
        switchRow('cards', t('switch.cards'), cardsOn, onToggleCards)))
    }

    /**
     * 一个开关行（`role="switch"`，可键盘操作）。
     * @param {string} id - 状态键，用于 `data-switch`。
     * @param {string} label - 文案。
     * @param {boolean} checked - 是否开启。
     * @param {() => void} onToggle - 切换回调。
     * @returns {object} React 节点。
     */
    function switchRow (id, label, checked, onToggle) {
      return h('button', {
        type: 'button',
        className: 'dmd-switch',
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        'data-switch': id,
        onClick: onToggle,
      },
      h('span', { className: 'dmd-switch-label' }, label),
      h('span', { className: 'dmd-track', 'data-on': checked ? 'true' : 'false' },
        h('span', { className: 'dmd-knob' })))
    }
