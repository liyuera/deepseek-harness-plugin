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
      if (themeService != null && typeof themeService.setTheme === 'function') {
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
     * DX `theme(mode)`：`dark` / `light` / `auto`（auto = 宿主主题偏好 `system`，跟随系统）。
     *
     * 优先写宿主 `theme.setTheme`（全局主题）；服务不可用/写失败时退化成只切画布，并返回
     * `source:'canvas'`（DX 是显式动作，不弹 toast 打扰）。
     *
     * @param {'dark'|'light'|'auto'} mode
     * @returns {{ok: boolean, theme: 'light'|'dark', source: 'host'|'canvas'}}
     */
    function setHostThemeMode(mode) {
      const wanted = mode === 'dark' || mode === 'light' || mode === 'auto' ? mode : 'auto'
      if (themeService != null && typeof themeService.setTheme === 'function') {
        try {
          themeService.setTheme(wanted === 'auto' ? 'system' : wanted)
          canvasThemeOverride = null
          notifyHostTheme()
          return { ok: true, theme: detectHostTheme(), source: 'host' }
        } catch {
          /* 服务写失败：退化成只切画布 */
        }
      }
      canvasThemeOverride = wanted === 'auto' ? null : wanted
      notifyHostTheme()
      return { ok: true, theme: detectHostTheme(), source: 'canvas' }
    }

    /**
     * React 侧的画布宿主：只渲染一个 `<div>` 并挂 `createPrototypeCanvas`；
     * 画布 DOM 全在 shadow root 里，React 不参与画布节点的 reconciliation。
     */
    function PrototypeCanvasSurface(props) {
      const {
        data, selectedNodeId, panelVisible, apiRef,
        onSelect, onOpenChat, onOpenDetail, onDeselect, onCloseOverlay, onRefresh, onNotice, onEngineAction, onUiAction,
      } = props
      const hostRef = React.useRef(null)
      const engineRef = React.useRef(null)
      const callbacksRef = React.useRef({})
      callbacksRef.current = { onSelect, onOpenChat, onOpenDetail, onDeselect, onCloseOverlay, onRefresh, onNotice, onUiAction, onEngineAction }
      const hostTheme = useHostTheme()
      // Task 7 i18n：语言变化 → 引擎重写节点 aria-label / 折叠按钮文案 / 静态 AX 标签。
      const localeRevision = useLocaleRevision()
      const localeRevisionRef = React.useRef(null)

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
          onUiAction: (action, detail) => { const callback = callbacksRef.current.onUiAction; if (typeof callback === 'function') callback(action, detail) },
          onEngineAction: (input) => {
            const callback = callbacksRef.current.onEngineAction
            return typeof callback === 'function' ? callback(input) : { ok: false, message: '执行引擎未装配' }
          },
          onDiag: (info) => { diag.canvas = info },
          // Task 7 i18n：引擎内的 AX aria-label / aria-live 播报文案走同一份字典。
          translate: (key, params) => t(key, params),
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
        if (engineRef.current !== null && typeof engineRef.current.setEngineRunning === 'function') {
          const snapshot = data !== null && typeof data === 'object' && data.execution !== null && typeof data.execution === 'object'
            ? data.execution.engine
            : null
          engineRef.current.setEngineRunning(snapshot !== null && snapshot !== undefined && snapshot.running === true)
        }
        if (engineRef.current !== null && typeof engineRef.current.setRunState === 'function') {
          const project = data !== null && typeof data === 'object' ? data.project : null
          const engine = data !== null && typeof data === 'object' && data.execution !== null && typeof data.execution === 'object'
            ? data.execution.engine
            : null
          let desired = 'live'
          if (project !== null && project !== undefined && project.status === 'paused') {
            desired = project.statusReason !== null && project.statusReason !== undefined && project.statusReason.code === 'stopped'
              ? 'stopped'
              : 'paused'
          } else if (engine === null || engine === undefined || engine.running !== true) {
            // 项目 running 但引擎没跑：这是「待启动」，不是「已暂停」（避免总览运行中/画布已暂停的矛盾）。
            desired = 'idle'
          }
          engineRef.current.setRunState(desired)
        }
      }, [data])

      React.useEffect(() => {
        if (engineRef.current !== null) engineRef.current.setSelected(selectedNodeId)
      }, [selectedNodeId])

      React.useEffect(() => {
        if (engineRef.current !== null) engineRef.current.setPanelVisible(panelVisible)
      }, [panelVisible])

      // 语言切换：引擎重渲染（节点/折叠/静态 AX 标签的文案来自字典）。首次挂载跳过——
      // 引擎创建时已用当前语言构建。
      React.useEffect(() => {
        if (localeRevisionRef.current === null) {
          localeRevisionRef.current = localeRevision
          return
        }
        localeRevisionRef.current = localeRevision
        if (engineRef.current !== null && typeof engineRef.current.refresh === 'function') {
          engineRef.current.refresh()
        }
      }, [localeRevision])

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
      const { phase, detail, onRefresh, onStartPlan } = props
      return h('div', { className: 'orch-canvas-empty', 'data-orch-surface': 'canvas', 'data-orch-stage': 'canvas', 'data-orch-state': phase },
        h('div', { className: 'orch-empty' },
          h('strong', null, detail.title),
          h('span', null, detail.text),
          h('div', { className: 'orch-empty-actions' },
            detail.plan === true && typeof onStartPlan === 'function'
              ? h('button', {
                type: 'button',
                className: 'orch-btn orch-btn-primary',
                'data-orch-act': 'start-plan',
                onClick: onStartPlan,
              }, svgIcon('spark', 12), t('plan.emptyAction'))
              : null,
            detail.refresh === true
              ? h('button', {
                type: 'button',
                className: 'orch-btn',
                'data-orch-act': 'refresh',
                onClick: onRefresh,
              }, svgIcon('refresh', 12), '刷新')
              : null)))
    }
    /**
     * 200 节点合成 fixture —— 只给显式调试开关（`localStorage['orch:debug']='1'`）下的
     * `window.orchestratorDebug.perf(count)` 验收用（不入库、不落盘）。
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
        h('strong', null, 'Lattice 主面板渲染出错'),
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

