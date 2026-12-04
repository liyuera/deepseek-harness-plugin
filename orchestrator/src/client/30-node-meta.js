    // ───────────────────────── 节点元数据（照原型 KIND/TONE/STATUS）─────────────────────────
    // 颜色全部映射到 `--dsw-alias-*` 真 token（见 CSS 里的 --orch-* 变量）；原型字面值只作 fallback。
    const KIND_META = Object.freeze({
      project: { label: '项目', icon: 'folder', tone: 'slate' },
      phase: { label: '阶段', icon: 'flag', tone: 'slate' },
      task: { label: '任务', icon: 'spark', tone: 'accent' },
      stream: { label: '泳道', icon: 'layers', tone: 'slate' },
      module: { label: '模块', icon: 'grid', tone: 'slate' },
      feature: { label: '功能', icon: 'spark', tone: 'slate' },
      spec: { label: '规格', icon: 'file', tone: 'violet' },
      decision: { label: '决策', icon: 'scale', tone: 'violet' },
      contract: { label: '契约', icon: 'lock', tone: 'violet' },
      api: { label: '接口', icon: 'plug', tone: 'accent' },
      migration: { label: '迁移', icon: 'db', tone: 'accent' },
      page: { label: '页面', icon: 'layout', tone: 'accent' },
      component: { label: '组件', icon: 'box', tone: 'accent' },
      integration: { label: '联调', icon: 'link', tone: 'accent' },
      test: { label: '测试', icon: 'check', tone: 'green' },
      review: { label: '评审', icon: 'eye', tone: 'green' },
      gate: { label: '门禁', icon: 'shield', tone: 'amber' },
      bugfix: { label: '修复', icon: 'bug', tone: 'red' },
      refactor: { label: '重构', icon: 'box', tone: 'accent' },
      spike: { label: '探针', icon: 'spark', tone: 'violet' },
      experiment: { label: '实验', icon: 'spark', tone: 'violet' },
      data: { label: '数据', icon: 'db', tone: 'accent' },
      style: { label: '样式', icon: 'layout', tone: 'accent' },
      deploy: { label: '部署', icon: 'link', tone: 'accent' },
      doc: { label: '文档', icon: 'file', tone: 'violet' },
      human: { label: '人工', icon: 'eye', tone: 'slate' },
    })
    const DEFAULT_KIND_META = Object.freeze({ label: '节点', icon: 'file', tone: 'slate' })
    /** v0.5 task.cat 展示名（只影响文案/图标，不改变行为）。 */
    const CAT_LABELS = Object.freeze({
      spec: '规格', decision: '决策', contract: '契约', api: '接口', page: '页面',
      component: '组件', migration: '迁移', integration: '联调', test: '测试', doc: '文档', bugfix: '修复',
    })

    const STATUS_META = Object.freeze({
      draft: { label: '草稿', tone: 'slate' },
      ready: { label: '就绪', tone: 'accent' },
      queued: { label: '排队中', tone: 'accent' },
      running: { label: '运行中', tone: 'accent' },
      verifying: { label: '验收中', tone: 'accent' },
      'awaiting-human': { label: '待人工', tone: 'red' },
      blocked: { label: '受阻', tone: 'red' },
      done: { label: '完成', tone: 'green' },
      failed: { label: '失败', tone: 'red' },
      cancelled: { label: '已取消', tone: 'slate' },
      stale: { label: '过期', tone: 'amber' },
    })
    const DEFAULT_STATUS_META = Object.freeze({ label: '未知', tone: 'slate' })

    /** 原型 ICONS 的子集（每个图标 = 若干 SVG 子元素）。 */
    const ICONS = Object.freeze({
      folder: [['path', { d: 'M2 4.5h4l1.2 1.5H14v7H2z' }]],
      flag: [['path', { d: 'M4 14V2.5M4 3h7l-1.4 2.4L11 8H4' }]],
      layers: [['path', { d: 'M8 2.5 14 6l-6 3.5L2 6l6-3.5ZM2 9l6 3.5L14 9' }]],
      grid: [['rect', { x: 2.5, y: 2.5, width: 4.5, height: 4.5, rx: 1 }], ['rect', { x: 9, y: 2.5, width: 4.5, height: 4.5, rx: 1 }], ['rect', { x: 2.5, y: 9, width: 4.5, height: 4.5, rx: 1 }], ['rect', { x: 9, y: 9, width: 4.5, height: 4.5, rx: 1 }]],
      spark: [['path', { d: 'M8 2.5 9.4 6.6 13.5 8 9.4 9.4 8 13.5 6.6 9.4 2.5 8 6.6 6.6Z' }]],
      file: [['path', { d: 'M4 2.5h5l3 3V13.5H4z' }], ['path', { d: 'M9 2.5v3h3' }]],
      scale: [['path', { d: 'M8 2.5V13M3 6h10M3 6 1.8 9.2h2.4ZM13 6l-1.2 3.2h2.4Z' }]],
      lock: [['rect', { x: 3.5, y: 7, width: 9, height: 6.5, rx: 1.2 }], ['path', { d: 'M5.5 7V5a2.5 2.5 0 0 1 5 0v2' }]],
      plug: [['path', { d: 'M5.5 2.5v4M10.5 2.5v4M3.5 6.5h9v2a4.5 4.5 0 0 1-9 0ZM8 13v1' }]],
      db: [['ellipse', { cx: 8, cy: 4, rx: 5, ry: 2 }], ['path', { d: 'M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2' }]],
      layout: [['rect', { x: 2.5, y: 3, width: 11, height: 10, rx: 1.2 }], ['path', { d: 'M2.5 6h11M6 6v7' }]],
      box: [['path', { d: 'M8 2.5 13.5 5v6L8 13.5 2.5 11V5Z' }], ['path', { d: 'M2.5 5 8 7.5 13.5 5M8 7.5v6' }]],
      link: [['path', { d: 'M6.5 9.5 9.5 6.5M5 11.5l-1 1a2.4 2.4 0 0 1-3.4-3.4l2.2-2.2A2.4 2.4 0 0 1 6.2 7M11 4.5l1-1a2.4 2.4 0 0 1 3.4 3.4l-2.2 2.2a2.4 2.4 0 0 1-3.4 0' }]],
      check: [['circle', { cx: 8, cy: 8, r: 5.5 }], ['path', { d: 'M5.6 8.2 7.3 10l3.2-3.6' }]],
      eye: [['path', { d: 'M1.8 8S4 4 8 4s6.2 4 6.2 4S12 12 8 12 1.8 8 1.8 8Z' }], ['circle', { cx: 8, cy: 8, r: 1.8 }]],
      shield: [['path', { d: 'M8 2.2 13 4v4c0 3-2.2 5-5 5.8C5.2 13 3 11 3 8V4Z' }], ['path', { d: 'M6 8l1.4 1.4L10 6.8' }]],
      bug: [['rect', { x: 4, y: 5, width: 8, height: 8, rx: 4 }], ['path', { d: 'M8 5V2.5M3 7.5 1.5 7M13 7.5l1.5-.5M3 11l-1.5.6M13 11l1.5.6' }]],
      minus: [['path', { d: 'M3.5 8h9' }]],
      close: [['path', { d: 'M4 4l8 8M12 4l-8 8' }]],
      trash: [['path', { d: 'M3 4.5h10M6.2 4.5V3h3.6v1.5M4.6 4.5l.5 8.5h5.8l.5-8.5M6.5 7v3.5M9.5 7v3.5' }]],
      back: [['path', { d: 'M13 8H3M7 4 3 8l4 4' }]],
      chat: [['path', { d: 'M3 4.5h14v9.5H8.5L4.5 17v-3H3z' }], ['path', { d: 'M6.5 8.5h7M6.5 11h4.5' }]],
      refresh: [['path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5V5H11' }]],
      detail: [['circle', { cx: 8, cy: 8, r: 5.5 }], ['path', { d: 'M8 7.4V11M8 5.2v.2' }]],
      plus: [['path', { d: 'M8 3.5v9M3.5 8h9' }]],
      search: [['circle', { cx: 7, cy: 7, r: 4.2 }], ['path', { d: 'M10.2 10.2 13.5 13.5' }]],
      collapseAll: [['path', { d: 'M3 5h10M5 8h6M6.5 11h3' }]],
      expandAll: [['path', { d: 'M3 11h10M5 8h6M6.5 5h3' }]],
    })

    /** 渲染一个原型同款小图标（16×16 viewBox，currentColor 描边）。 */
    function svgIcon(name, size) {
      const parts = ICONS[name] ?? ICONS.file
      const dimension = typeof size === 'number' ? size : 13
      return h('svg', {
        viewBox: '0 0 16 16',
        width: dimension,
        height: dimension,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, parts.map((part, index) => h(part[0], { key: index, ...part[1] })))
    }

    function kindMeta(kind) {
      return (typeof kind === 'string' ? KIND_META[kind] : undefined) ?? DEFAULT_KIND_META
    }

    function statusMeta(status) {
      return (typeof status === 'string' ? STATUS_META[status] : undefined) ?? DEFAULT_STATUS_META
    }

