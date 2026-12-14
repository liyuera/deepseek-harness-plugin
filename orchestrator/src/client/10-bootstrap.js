    const React = require('react')
    const h = React.createElement
    const ID = '@liyuera/dsh-orchestrator'
    // `PANEL_SURFACE` / `PANEL_KEY` / `PANEL_ROW` / `returnToConversation` 来自
    // `src/shared/panel-surface.js`（manifest 里 `{ "shared": "panel-surface" }` 在
    // 本段之后注入），不要在 client 源码里再手写一份。
    /** 空项目在画布上的合成项目节点 id（真实 plan 到达前用它承载项目主控会话）。 */
    const PROJECT_NODE_ID = '__project__'
    /** 插件版本（构建时从 package.json 注入；新项目落地页的版本徽标用它）。 */
    const ORCHESTRATOR_VERSION = '__ORCHESTRATOR_VERSION__'
    /** 只为拿 `SessionProvider` 注入而声明的 session 作用域子槽（不渲染）。 */
    const ANCHOR_SLOT = 'orchestrator.anchor'

    /**
     * 显式调试开关：只有 `localStorage['orch:debug'] === '1'` 时才挂 200 节点性能
     * fixture（`window.orchestratorDebug.perf(count)`）。默认没有 `window.__orch*`
     * 调试入口；`localStorage` 不可用（隐私模式/禁用存储）一律视为关闭。
     */
    const DEBUG_ENABLED = (() => {
      try {
        if (typeof window === 'undefined' || window.localStorage === null || window.localStorage === undefined) return false
        return window.localStorage.getItem('orch:debug') === '1'
      } catch {
        return false
      }
    })()

    /** Task 4 已注册的只读路由（全部走官方 `connection.fetch` 通道）。 */
    const API = {
      projects: '/api/orchestrator/projects',
      project: '/api/orchestrator/project',
      state: '/api/orchestrator/state',
      sessionOpen: '/api/orchestrator/session/open',
      sessionEnsure: '/api/orchestrator/session/ensure',
      planDraft: '/api/orchestrator/plan/draft',
      action: '/api/orchestrator/action',
      snapshot: '/api/orchestrator/snapshot',
      engine: '/api/orchestrator/engine',
      impact: '/api/orchestrator/impact',
      proposal: '/api/orchestrator/proposal',
      gate: '/api/orchestrator/gate',
      retry: '/api/orchestrator/retry',
      changeset: '/api/orchestrator/changeset',
      file: '/api/orchestrator/file',
      audit: '/api/orchestrator/audit',
      evidence: '/api/orchestrator/evidence',
      command: '/api/orchestrator/command',
      audit: '/api/orchestrator/audit',
    }
    /** 列表/状态读取的 client 超时；`session/open` 要等宿主首轮（≤90s），用更长的。 */
    const REQUEST_TIMEOUT_MS = 20_000
    const OPEN_TIMEOUT_MS = 150_000
