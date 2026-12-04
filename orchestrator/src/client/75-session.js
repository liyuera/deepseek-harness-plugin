    // ───────────────────────── 会话 / 图工具 ─────────────────────────

    /** 模块级 `sessions` 服务（retain 用）与 `uiSession` 服务（读当前 on-screen 会话 id）。 */
    let sessions
    let uiSessionService
    /** 全局编排台：没有 on-screen 会话时，把节点会话作为普通对话打开。 */
    let uiWorkspaceService
    /** 模块级 `layout` 服务（「返回对话」→ `layout.selectPanel(null)`；由 ctx.inject 捕获）。 */
    let layoutService = null

    /**
     * 当前 driver session id：`ctx.uiSession.adapter.current.getSnapshot().key`
     * （与 `dsh-client-ui-sidebar-right/src/client/index.ts:119` 同款）。
     * 只用于 `sessionId` 参数与 retain 的 parentSessionId，不打印、不落盘。
     */
    function currentDriverSessionId() {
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

    /** 节点在树里的层级（根=1）；父链缺失/成环时截断，保证不挂死。 */
    function nodeLevel(nodes, node) {
      if (node === null || node === undefined) return 1
      const byId = new Map(nodes.map(entry => [entry.id, entry]))
      let level = 1
      let current = node
      const seen = new Set()
      while (current !== null && current !== undefined && current.parentId !== null && current.parentId !== undefined) {
        if (seen.has(current.id)) break
        seen.add(current.id)
        const parent = byId.get(current.parentId)
        if (parent === undefined) break
        current = parent
        level += 1
      }
      return level
    }

