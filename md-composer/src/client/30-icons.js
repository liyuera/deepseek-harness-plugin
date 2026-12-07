    /**
     * 生成一个 14×14 线性 SVG 图标。
     * @param {object[]} paths - `h('path', …)` 子节点（自带 key）。
     * @returns {object} React 节点。
     */
    function lineIcon (paths) {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, paths)
    }

    /**
     * 文字字形图标（与线性图标同尺寸，靠 CSS 对齐）。
     * @param {string} text - 字形。
     * @param {string} variant - 追加的 class 后缀。
     * @returns {object} React 节点。
     */
    function glyphIcon (text, variant) {
      return h('span', { className: `dmd-glyph dmd-glyph-${variant}` }, text)
    }

    /** 工具栏动作图标表：键与 `FORMAT_ACTIONS` 一致。 */
    const ACTION_ICONS = {
      bold: () => glyphIcon('B', 'bold'),
      italic: () => glyphIcon('I', 'italic'),
      strike: () => glyphIcon('S', 'strike'),
      code: () => glyphIcon('</>', 'code'),
      codeblock: () => lineIcon([
        h('path', { key: 'l', d: 'M6 3 2.5 8 6 13' }),
        h('path', { key: 'r', d: 'M10 3 13.5 8 10 13' }),
      ]),
      quote: () => glyphIcon('❝', 'quote'),
      ul: () => lineIcon([
        h('circle', { key: 'd1', cx: 3, cy: 4.5, r: 0.9 }),
        h('circle', { key: 'd2', cx: 3, cy: 8, r: 0.9 }),
        h('circle', { key: 'd3', cx: 3, cy: 11.5, r: 0.9 }),
        h('path', { key: 'l1', d: 'M6 4.5h7M6 8h7M6 11.5h7' }),
      ]),
      ol: () => lineIcon([
        h('path', { key: 'n1', d: 'M2.4 4.2l.9-.5v2.6' }),
        h('path', { key: 'n2', d: 'M2.2 7.9c.5-.5 1.3-.4 1.4.3.1.6-.5.9-1.4 1.7h1.5' }),
        h('path', { key: 'l', d: 'M6 4.5h7M6 8h7M6 11.5h7' }),
      ]),
      task: () => lineIcon([
        h('rect', { key: 'box', x: 1.6, y: 1.6, width: 5.4, height: 5.4, rx: 1.2 }),
        h('path', { key: 'tick', d: 'M3 4.4 4 5.5 5.8 3.2' }),
        h('path', { key: 'l1', d: 'M9 4.3h5' }),
        h('path', { key: 'l2', d: 'M9 11.7h5' }),
      ]),
      h1: () => glyphIcon('H1', 'head'),
      h2: () => glyphIcon('H2', 'head'),
      h3: () => glyphIcon('H3', 'head'),
      link: () => lineIcon([
        h('path', { key: 'a', d: 'M6.6 9.4a2.6 2.6 0 0 0 3.7 0l1.9-1.9a2.6 2.6 0 0 0-3.7-3.7l-1 1' }),
        h('path', { key: 'b', d: 'M9.4 6.6a2.6 2.6 0 0 0-3.7 0L3.8 8.5a2.6 2.6 0 0 0 3.7 3.7l1-1' }),
      ]),
      table: () => lineIcon([
        h('rect', { key: 'r', x: 1.8, y: 2.6, width: 12.4, height: 10.8, rx: 1.4 }),
        h('path', { key: 'h', d: 'M1.8 6.2h12.4' }),
        h('path', { key: 'v1', d: 'M6.2 6.2v7.2' }),
        h('path', { key: 'v2', d: 'M10.2 6.2v7.2' }),
      ]),
      hr: () => lineIcon([h('path', { key: 'l', d: 'M2.5 8h11' })]),
    }

    /**
     * 取某个动作的图标。
     * @param {string} format - 动作名。
     * @returns {object} React 节点。
     */
    function actionIcon (format) {
      const build = ACTION_ICONS[format]
      return build === undefined ? glyphIcon('?', 'plain') : build()
    }

    /** 面板标题旁的 Markdown 标记。 */
    function MarkdownMark () {
      return lineIcon([
        h('rect', { key: 'r', x: 1.6, y: 2.8, width: 12.8, height: 10.4, rx: 2 }),
        h('path', { key: 'left', d: 'M4.6 10.6V6.4l1.7 2.2 1.7-2.2v4.2' }),
        h('path', { key: 'right', d: 'M11.3 6.4v4.2M9.6 8.9l1.7 1.7 1.7-1.7' }),
      ])
    }
