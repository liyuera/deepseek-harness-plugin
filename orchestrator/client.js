/**
 * 编排台 client 半边 —— P0 spike。
 *
 * 只做三件事，探针留给后续 task：
 *   1. 注册全幅 `conversation.view`（id `orchestrator`，顶栏「编排台」tab）；
 *   2. 通过 `conversation.composer` chain 在编排台视图挂载期间接管宿主 composer；
 *   3. 暴露 `window.__orchP0` 作为后续 task 的调试入口。
 *
 * 与 brief 的差异（按 0.2.2 实际契约实现，依据见 findings 文档）：
 *   - chain 注册字段是 `select` + `priority`，不是 `key`；chain 条目没有 `key`/`id`。
 *   - chain 的选举结果是组件本身，`select` 返回非 null 表示接管；接管体返回 null 时
 *     overlay fallback 被隐藏（composer 不可见且不占位）。
 *   - chain 选举只看 Session，不看当前 View，所以「切回对话 tab 恢复 composer」不能靠
 *     常驻注册：本模块在编排台视图的 mount/unmount 上注册/注销 chain 条目。
 *   - 同一个页面里还有其它 Session 的 composer（例如侧栏子会话的只读 composer），所以
 *     `select` 还必须按 Session 过滤：只接管「当前挂载的编排台视图所属 Session」的
 *     composer，其余 Session 一律 decline（返回 null），交回它们自己的 chain/fallback。
 *   - 全幅不能只靠高度 100%：视图根节点带 `data-conversation-composer-overlay`，
 *     conversation 的 CSS 才会把 viewArea 撑成 flex:1 1 0、把 composerSeat 改成
 *     absolute overlay（见 ConversationRoot.module.css）。
 *
 * 约束：只 require module table 的 `react`；颜色只用 `--dsw-alias-*` token（P0 允许
 * fallback 字面值占位）。
 */
window.__ModuleLoader__.load({
  id: '@liyuera/dsh-orchestrator',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ID = '@liyuera/dsh-orchestrator'
    const VIEW_ID = 'orchestrator'

    // P0 画布占位：只验证视图全幅与 composer 接管；P1 换成正式画布。
    function CanvasP0() {
      return h('div', {
        'data-orch-p0': 'canvas',
        style: {
          position: 'absolute', inset: 0, overflow: 'hidden',
          background: 'var(--dsw-alias-bg-base, #ffffff)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: 'var(--dsw-alias-label-secondary, #5f6368)', font: '13px/1.6 system-ui, sans-serif',
        },
      }, '编排台 P0 画布占位（视图全幅 + composer 接管验证）')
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

    // 视图 mount 期间接管 composer 的 claim/release 由 apply 里安装。
    let claimComposer = () => () => {}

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

    function OrchestratorView(props) {
      // 声明 children 后，渲染器会注入 SessionProvider / renderSlot（Task 3 用）。
      // 全幅：`data-conversation-composer-overlay` 是 conversation 的既定约定——
      // `.scrollBody:has(...)` 把 viewArea 变为 flex:1 1 0、composerSeat 变为
      // absolute overlay；不写这个属性，视图只会占据内容高度的一部分。
      const sessionId = props === null || typeof props !== 'object' ? undefined : props.sessionId
      useMountEffect(() => claimComposer(sessionId), [sessionId])
      return h('div', {
        'data-orch-p0': 'view',
        'data-conversation-composer-overlay': '',
        style: {
          position: 'relative', width: '100%', height: '100%', minHeight: 0,
          display: 'flex', overflow: 'hidden',
        },
      }, h(CanvasP0))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // chain 条目在注册时就必须带 select（SlotCore 校验），且按 priority 升序选举：
        // -100 排在 ui-subagent 的只读 composer（-10）之前；但只有当 owner 的 sessionId
        // 正在显示编排台时 selectComposer 才会当选，所以不会跨 Session 抢占 composer。
        const installComposerChain = () => ctx.slots.inject('conversation.composer', () => ctx.slots.register({
          name: 'conversation.composer',
          priority: -100,
          select: selectComposer,
        }, ComposerTakeover))

        // 已挂载的编排台视图 Session 集合：首个 mount 注册 chain，最后一个 unmount 注销。
        // 实践中注册的 conversation.view 只会在主对话里渲染（内嵌会话用固定 views），
        // 所以集合大小是 0/1；引用计数保证重复 mount 时不会重复注册。
        let uninstallChain = null
        claimComposer = (sessionId) => {
          if (typeof sessionId !== 'string' || sessionId === '') return () => {}
          activeSessions.add(sessionId)
          if (activeSessions.size === 1) uninstallChain = installComposerChain()
          let released = false
          return () => {
            if (released) return
            released = true
            activeSessions.delete(sessionId)
            if (activeSessions.size > 0) return
            const uninstall = uninstallChain
            uninstallChain = null
            if (uninstall !== null) uninstall()
          }
        }
        ctx.effect(() => ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: VIEW_ID,
          order: 20,
          label: () => '编排台',
          children: { 'orchestrator.panel': { kind: 'single', scope: 'session' } },
        }, OrchestratorView)), 'orchestrator: conversation.view')

        window.__orchP0 = {
          version: '0.0.0-p0',
          view: VIEW_ID,
          // 后续探针挂载点：报告当前是否处于「编排台视图接管 composer」状态。
          composerOwned: () => activeSessions.size > 0,
        }
        window.__orchP0.pluginId = ID
      },
    }
  },
})
