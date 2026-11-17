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
          background: 'var(--dsw-alias-bg-canvas, #fafaf8)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: 'var(--dsw-alias-text-2, #5f6368)', font: '13px/1.6 system-ui, sans-serif',
        },
      }, '编排台 P0 画布占位（视图全幅 + composer 接管验证）')
    }

    // chain 接管体：选举成立后由 renderChainResult 渲染，fallback 同时被 display:none
    // 隐藏。这里什么都不渲染，所以宿主 composer 既不可见也不占位。
    function ComposerTakeover() {
      return null
    }

    // 视图 mount 期间接管 composer 的 claim/release 由 apply 里安装。
    let claimComposer = () => () => {}

    // 用 layout effect：chain 注册要在本次 commit 的 paint 之前完成，否则切到编排台
    // 的第一帧仍会闪出宿主 composer。浏览器端一定有 useLayoutEffect，`useEffect`
    // 只是模块表被裁剪时的兜底。
    const useMountEffect = React.useLayoutEffect ?? React.useEffect

    function OrchestratorView() {
      // 声明 children 后，渲染器会注入 SessionProvider / renderSlot（Task 3 用）。
      // 全幅：`data-conversation-composer-overlay` 是 conversation 的既定约定——
      // `.scrollBody:has(...)` 把 viewArea 变为 flex:1 1 0、composerSeat 变为
      // absolute overlay；不写这个属性，视图只会占据内容高度的一部分。
      useMountEffect(() => claimComposer(), [])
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
        // -100 排在 ui-subagent 的只读 composer（-10）之前，编排台视图挂载时由本模块接管。
        const installComposerChain = () => ctx.slots.inject('conversation.composer', () => ctx.slots.register({
          name: 'conversation.composer',
          priority: -100,
          select: () => ({ owner: 'orchestrator' }),
        }, ComposerTakeover))

        // 视图可能同时出现在主对话与侧栏内嵌对话里，用引用计数只保留一条 chain 条目。
        let claims = 0
        let uninstallChain = null
        claimComposer = () => {
          claims += 1
          if (claims === 1) uninstallChain = installComposerChain()
          let released = false
          return () => {
            if (released) return
            released = true
            claims = Math.max(0, claims - 1)
            if (claims > 0) return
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
          composerOwned: () => claims > 0,
        }
        window.__orchP0.pluginId = ID
      },
    }
  },
})
