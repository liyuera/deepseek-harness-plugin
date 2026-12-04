    // ───────────────────────── 内部诊断（不挂 window）─────────────────────────
    // 只放调试用的静态状态：不含会话 id、不写 console、不落盘；DX 读它，
    // 显式调试开关下的 perf 采样也读它。
    const diag = {
      errors: [],
      dataPhase: 'idle',
      nodeCount: 0,
      projectName: null,
      driverKnown: false,
      chatPhase: 'idle',
      hasReference: false,
      permissionTriggersHidden: 0,
      /** 画布静态快照（卡数/依赖边数/tier/测量轮次/运行态/最近提示），只给内部诊断。 */
      canvas: { nodes: 0, dependsEdges: 0, tier: 'normal', cards: 0, runState: 'live', lastNotice: '' },
      /** 最近一次 React toast 文案（验证「点击有可见反馈」用）。 */
      lastNotice: '',
      /** 最近一次「实测高收敛」的快照（tier + nodeId→卡片高），只给显式调试开关下的 perf 采样用。 */
      measuredCards: null,
    }

    /** `window.orchestratorDebug.perf(count)` 的实现（由 MainPanelRoot 挂载；仅显式调试开关下启用）。 */
    let perfRunner = null
    /** 当前挂载的画布引擎（DX 的 select/measure/getNodes 与内部诊断读实时运行态；空态时为 null）。 */
    let canvasEngine = null
    /**
     * 本次应用运行内最近进入的项目：从编排台跳到节点原生对话再回来时恢复项目视图；
     * 应用重启 / 从「全部项目」退出后为 null，保证侧栏入口默认是全局总览。
     */
    let resumeProjectId = null
    /**
     * 跨工作区 fallback 打开的节点会话（普通对话）：`projectId/nodeId` →
     * `{ parentSessionId, childSessionId }`。module 级，主面板 unmount 后返回仍可显示。
     */
    const nativeChatTargets = new Map()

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

    /**
     * 面板 + 诊断状态快照（`window.orchestratorUI.state()` 的运行时形状）。
     * 只含布尔/名称/节点 id 前缀级信息，不含会话 id。
     *
     * @returns {object}
     */
    function panelDiagnosticState() {
      const state = panelStore.state
      const visibility = derivePanelVisibility(state)
      return {
        surface: PANEL_SURFACE,
        overlayOpen: state.overlayOpen,
        selectedNodeId: state.selectedNodeId,
        open: state.open,
        collapsed: state.collapsed,
        emptyHidden: state.emptyHidden,
        tab: state.tab,
        panelVisible: visibility.panelVisible,
        fabVisible: visibility.fabVisible,
        dataPhase: diag.dataPhase,
        projectName: diag.projectName,
        nodeCount: diag.nodeCount,
        driverKnown: diag.driverKnown,
        chatPhase: describeChatPhase(),
        hasReference: diag.hasReference,
        permissionTriggersHidden: diag.permissionTriggersHidden,
        errorCount: diag.errors.length,
        lastNotice: diag.lastNotice,
        canvas: diag.canvas,
      }
    }

    /**
     * 面板快照（`orchestratorUI.getPanel()` 的运行时形状）。
     *
     * @returns {object}
     */
    function panelDiagnosticSnapshot() {
      const state = panelStore.state
      const visibility = derivePanelVisibility(state)
      return {
        open: state.open,
        collapsed: state.collapsed,
        emptyHidden: state.emptyHidden === true,
        fabVisible: visibility.fabVisible,
        tab: state.tab,
        node: state.selectedNodeId,
        surface: PANEL_SURFACE,
        nativeChat: true,
        approval: 'placeholder',
        permission: 'pinned',
      }
    }

    /** `window.orchestratorUI.measure()` 的数据源：画布未挂载时返回稳定空形状。 */
    function measureCanvasCards() {
      const engine = canvasEngine
      if (engine === null || engine === undefined || typeof engine.getCardGeometry !== 'function') {
        return { counted: 0, zoom: null, cards: [], bounds: null }
      }
      try {
        return engine.getCardGeometry()
      } catch (error) {
        pushDiagError('measure', error)
        return { counted: 0, zoom: null, cards: [], bounds: null }
      }
    }

    /**
     * 「返回对话」/ Esc 顶层：先按状态机收起面板（`close-overlay`），再让 shell 把 main 槽
     * 换回 conversation（`layout.selectPanel(null)`）。shell 换槽会 unmount 编排台主面板，
     * 对话体 cleanup 里 release 会话（本次选中保留，重进编排台恢复面板）。
     *
     * @returns {boolean} layout 是否可用（false = 状态机已关闭但没能切回 conversation）
     */
    function exitToConversation() {
      dispatchPanel({ type: 'close-overlay' })
      const returned = returnToConversation(layoutService)
      if (!returned) {
        pushDiagError('layout', 'layout.selectPanel 不可用：Lattice 主面板已关闭，但没能切回 conversation')
      }
      return returned
    }

