

    // ───────────────────────── 侧栏面板行图标 ─────────────────────────

    /**
     * `sidebar.panellist` 行的图标（Task 6g）。侧栏行本体/点击/选中态由 shell 负责：
     * 它把 `{ size, active }` 传给本组件——宽栏 `size=16`、收成 56px rail 时 `size=18`；
     * `active` 是当前 main 槽是否选中编排台。图形与 `icon.svg` 同源（轨道环 + 中心节点
     * + 两个对角节点），内联 SVG 不依赖宿主图标包。
     *
     * @param {{size?: number, active?: boolean}} props 侧栏图标展示参数
     */
    function OrchestratorPanelIcon(props) {
      const options = props !== null && typeof props === 'object' ? props : {}
      const size = typeof options.size === 'number' && options.size > 0 ? options.size : 16
      const active = options.active === true
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.75,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        'data-orch-icon': 'sidebar',
        'data-orch-icon-active': active ? 'true' : 'false',
        style: { display: 'block', width: size, height: size, flex: 'none' },
      },
      h('circle', { cx: 12, cy: 12, r: 8.5, strokeOpacity: 0.35 }),
      h('rect', { x: 9.5, y: 9.5, width: 5, height: 5, rx: 1.5, fill: 'currentColor', stroke: 'none' }),
      h('circle', { cx: 6, cy: 6, r: 1.75, fill: 'currentColor', stroke: 'none' }),
      h('circle', { cx: 18, cy: 18, r: 1.75, fill: 'currentColor', stroke: 'none' }))
    }

