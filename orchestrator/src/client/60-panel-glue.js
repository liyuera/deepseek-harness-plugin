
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
      const next = reducePanel(panelStore.state, action)
      if (next === panelStore.state) return panelStore.state
      panelStore.state = next
      for (const listener of [...panelStore.listeners]) listener()
      return next
    }

    function usePanelState() {
      return React.useSyncExternalStore(subscribePanel, getPanelSnapshot, getPanelSnapshot)
    }

