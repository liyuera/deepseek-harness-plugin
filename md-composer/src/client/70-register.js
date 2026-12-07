    /** 插件样式：只用主题 token，随插件卸载一起移除。 */
    const STYLE_TEXT = `
.dmd-trigger{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 8px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:600;line-height:1;letter-spacing:.02em;cursor:pointer;transition:background .12s ease,color .12s ease}
.dmd-trigger:hover,.dmd-trigger[data-open="true"]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dmd-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dmd-trigger-caret{font-size:9px;line-height:1;opacity:.65;transform:translateY(1px)}
.dmd-pop{position:fixed;z-index:70;box-sizing:border-box;padding:10px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-overlay);box-shadow:0 12px 32px rgba(0,0,0,.16);color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.4}
.dmd-pop-head{display:flex;flex-direction:column;gap:2px;padding:2px 4px 8px}
.dmd-pop-title{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600}
.dmd-pop-hint{color:var(--dsw-alias-label-secondary);font-size:11px}
.dmd-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px}
.dmd-cell{display:flex;flex-direction:column;align-items:center;gap:3px;padding:6px 2px 5px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:1.2;cursor:pointer;transition:background .12s ease,color .12s ease}
.dmd-cell:hover,.dmd-cell:focus-visible{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);outline:none}
.dmd-cell-icon{display:flex;align-items:center;justify-content:center;width:18px;height:18px}
.dmd-cell-label{white-space:nowrap;overflow:hidden;max-width:100%;text-overflow:ellipsis}
.dmd-glyph{display:flex;align-items:center;justify-content:center;min-width:14px;height:14px;font-size:12px;line-height:1;color:inherit}
.dmd-glyph-bold{font-weight:800}
.dmd-glyph-italic{font-family:Georgia,serif;font-style:italic;font-weight:600}
.dmd-glyph-strike{text-decoration:line-through;font-weight:600}
.dmd-glyph-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:8.5px;letter-spacing:-.04em}
.dmd-glyph-quote{font-size:13px;transform:translateY(-1px)}
.dmd-glyph-head{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:9.5px;font-weight:700;letter-spacing:-.02em}
.dmd-foot{display:flex;flex-direction:column;gap:1px;margin-top:8px;padding-top:7px;border-top:1px solid var(--dsw-alias-border-l1)}
.dmd-switch{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:6px 4px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.dmd-switch:hover,.dmd-switch:focus-visible{background:var(--dsw-alias-bg-layer-2);outline:none}
.dmd-switch-label{text-align:left}
.dmd-track{position:relative;flex:none;width:28px;height:16px;border-radius:999px;background:var(--dsw-alias-border-l2);transition:background .16s ease}
.dmd-track[data-on="true"]{background:var(--dsw-alias-brand-primary)}
.dmd-knob{position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:var(--dsw-alias-bg-base);box-shadow:0 1px 2px rgba(0,0,0,.2);transition:transform .16s ease}
.dmd-track[data-on="true"] .dmd-knob{transform:translateX(12px)}
.dmd-preview{margin:0 0 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);overflow:hidden;color:var(--dsw-alias-label-primary)}
.dmd-preview-head{display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:12px;color:var(--dsw-alias-label-secondary)}
.dmd-preview-title{display:inline-flex;align-items:center;gap:5px;flex:none;font-weight:600;color:var(--dsw-alias-label-primary)}
.dmd-preview-stats{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px}
.dmd-preview-actions{display:inline-flex;align-items:center;gap:6px;margin-left:auto;flex:none}
.dmd-mini{height:22px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:1;cursor:pointer;transition:background .12s ease,color .12s ease}
.dmd-mini:hover:not(:disabled),.dmd-mini:focus-visible:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);outline:none}
.dmd-mini:disabled{opacity:.45;cursor:default}
.dmd-mini[data-copied="true"]{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.dmd-mini-icon{padding:0;width:22px;font-size:11px}
.dmd-preview-body{max-height:34vh;overflow:auto;overscroll-behavior:contain;padding:10px 12px;font-size:13px}
.dmd-preview-empty{padding:10px 2px 12px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6}
.dmd-plain{white-space:pre-wrap}
.dmd-card{display:block;min-width:0;max-width:100%;overflow-wrap:anywhere;white-space:normal;line-height:1.62;color:inherit}
.dmd-doc > :first-child{margin-top:0}
.dmd-doc > :last-child{margin-bottom:0}
.dmd-p{margin:0 0 .55em}
.dmd-h{margin:.85em 0 .4em;font-weight:650;line-height:1.35;color:var(--dsw-alias-label-primary)}
.dmd-h1{font-size:1.22em}
.dmd-h2{font-size:1.12em}
.dmd-h3{font-size:1.05em}
.dmd-h4,.dmd-h5,.dmd-h6{font-size:1em}
.dmd-list{margin:0 0 .55em;padding-left:1.45em}
.dmd-list .dmd-list{margin:.15em 0 .1em}
.dmd-li{margin:.12em 0}
.dmd-li > .dmd-p{margin:0}
.dmd-li.dmd-task{list-style:none;position:relative;margin-left:-1.2em;padding-left:18px}
.dmd-check{position:absolute;left:0;top:.42em;margin:0;width:12px;height:12px;accent-color:var(--dsw-alias-brand-primary);cursor:default}
.dmd-quote{margin:0 0 .55em;padding:2px 0 2px 10px;border-left:3px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.dmd-quote > :last-child{margin-bottom:0}
.dmd-code{margin:0 0 .65em;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.dmd-code-lang{padding:3px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.5;letter-spacing:.02em}
.dmd-pre{margin:0;padding:8px 10px;overflow-x:auto;overscroll-behavior-x:contain;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em;line-height:1.55;white-space:pre;tab-size:2}
.dmd-code-inline{padding:1px 4px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em;white-space:break-spaces}
.dmd-table-wrap{margin:0 0 .65em;overflow-x:auto;overscroll-behavior-x:contain}
.dmd-table{border-collapse:collapse;font-size:.94em;line-height:1.5}
.dmd-table th,.dmd-table td{min-width:52px;padding:4px 9px;border:1px solid var(--dsw-alias-border-l1);text-align:left;vertical-align:top}
.dmd-table th{background:var(--dsw-alias-bg-layer-2);font-weight:600}
.dmd-align-left{text-align:left}
.dmd-align-center{text-align:center}
.dmd-align-right{text-align:right}
.dmd-hr{margin:.7em 0;border:0;border-top:1px solid var(--dsw-alias-border-l1)}
.dmd-link{color:var(--dsw-alias-brand-primary);text-decoration:underline;text-underline-offset:2px;text-decoration-thickness:1px;cursor:pointer}
.dmd-link:hover{text-decoration-thickness:2px}
.dmd-link-blocked{color:inherit;text-decoration:underline dotted;text-underline-offset:2px}
.dmd-img{display:block;max-width:100%;margin:.3em 0;border-radius:8px}
.dmd-strong{font-weight:650}
.dmd-inline{white-space:nowrap}
.dmd-inline-strong{font-weight:650}
`

    /**
     * 注入插件样式表（卸载时移除）。
     * @returns {() => void} 清理函数。
     */
    function injectStyles () {
      const element = document.createElement('style')
      element.dataset.plugin = PLUGIN_ID
      element.textContent = STYLE_TEXT
      document.head.append(element)
      return () => { element.remove() }
    }

    /** 浏览器半边插件名。 */
    const name = PLUGIN_ID

    /** 需要的能力：插槽、词典。 */
    const inject = ['slots', 'locale']

    /**
     * 注册三个官方扩展点 + 样式。
     * @param {object} ctx - client 根上下文。
     * @returns {void}
     */
    function apply (ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'md-composer: dictionaries')
      ctx.effect(() => injectStyles(), 'md-composer: styles')

      // 输入框工具行：「MD」按钮与格式浮层。
      ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
        name: 'conversation.input.left',
        id: 'md-composer.toolbar',
        order: 18,
        locale: NS,
      }, Toolbar))

      // 输入框上方：实时 MD 预览面板。
      ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
        name: 'conversation.input.dock',
        id: 'md-composer.preview',
        order: 30,
        locale: NS,
      }, PreviewDock))

      // 用户文本节点：覆盖内置纯文本渲染器（内置注册在 priority 100，最低者渲染）。
      ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
        name: 'conversation.user.text.node',
        key: 'text',
        priority: 0,
        locale: NS,
      }, MarkdownUserText))
    }

    return { name, inject, apply }
