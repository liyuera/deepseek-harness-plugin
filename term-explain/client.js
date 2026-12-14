// GENERATED SHAPE: 手写的浏览器半边，按 `window.__ModuleLoader__.load({ id, factory })`
// 的懒加载 CJS 形态产出（宿主模块表里只有 `react` 这类基线模块，源码不能相对 import）。
/**
 * term-explain 浏览器半边 —— 「AI 名词解释」的入口、列表与高亮。
 *
 * 三个扩展点，各管一段：
 *   1. `uiConversation.interactions.register({ id:'term-explain' })`
 *      + `conversation.chat.text-interaction`（keyed, key = `term-explain`）
 *      → **右键**划词弹出「AI 名词解释」。官方「引用」占的是 `selection` 手势的 `quote` 席位，
 *        它显式忽略 `contextmenu`，所以这里零冲突、不依赖注册顺序。
 *   2. `conversation.session.header.utilities`（list, id = `term-explain`）
 *      → 会话头部「术语表」按钮，带条数徽标；hover 打开列表、点击钉住。
 *   3. `shell.overlay`（root list, id = `term-explain.panel`）
 *      → 整窗浮层：术语表卡片 + 划词高亮的 hover 释义气泡。头部区域会裁剪溢出，
 *        所以浮层本体必须画在这里，只把按钮的 rect 传过去定位。
 *
 * 高亮用 CSS Custom Highlight（`CSS.highlights` + `::highlight()`）：纯读 Range，不改宿主
 * React 树。宿主重渲染/分页会让 Range 失效，因此监听 `[data-conversation-scroll]` 的
 * 变动，去抖后按当前 DOM 重建。
 */
window.__ModuleLoader__.load({
  id: '@liyuera/dsh-term-explain',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** 客户端 locale 命名空间。 */
    const NS = 'termExplain'
    /** host 半边注册的解释路由。 */
    const ROUTE = '/api/term-explain'
    /** 术语表持久化键（按 sessionId 分组；插件自有数据，不进会话日志）。 */
    const STORAGE_KEY = 'dsh.term-explain.v1'
    /** CSS Custom Highlight 的注册名，同时也是 `::highlight()` 的参数。 */
    const HIGHLIGHT_NAME = 'dsh-term-explain'
    /** 单个术语长度上限，与 host 半边一致。 */
    const MAX_TERM = 200
    /** 送给解释器的上下文上限。 */
    const MAX_CONTEXT = 6000
    /** hover 关闭延迟：给鼠标从按钮/卡片之间移动留出通道。 */
    const CLOSE_DELAY_MS = 220
    /** 右键快照有效期：超过它就认为不是本次手势。 */
    const SNAPSHOT_TTL_MS = 5000
    /** 一次重建最多画多少个 Range，防止超长会话拖慢 hover。 */
    const MAX_RANGES = 600
    /** 重建去抖。 */
    const REBUILD_DEBOUNCE_MS = 320

    /** 简体中文字典（键源）。 */
    const zh = {
      'header.label': '术语表',
      'header.empty': '还没有解释过的术语',
      'header.hint': '在回答里划选词语，然后右键选择「AI 名词解释」',
      'menu.title': 'AI 名词解释',
      'menu.action': '解释这个词',
      'menu.busy': '解释中…',
      'menu.hint': '由当前会话派生子代理解释',
      'panel.title': '术语表',
      'panel.count': '{n} 条',
      'panel.empty': '还没有解释过的术语',
      'panel.pending': '解释中…',
      'panel.failed': '解释失败',
      'panel.retry': '重试',
      'panel.remove': '移除',
      'panel.close': '关闭',
      'card.close': '关闭释义',
      'panel.locate': '定位到原文',
      'panel.missed': '当前视图里没有这一行，翻到对应分页后会自动定位',
      'kind.concept': '概念',
      'kind.acronym': '缩写',
      'kind.code': '代码',
      'kind.product': '产品',
      'kind.person': '人物',
      'kind.other': '术语',
      'error.session': '这个会话当前没有运行中的 Agent，无法派生子代理',
      'error.timeout': '解释超时了，重试一次',
      'error.generic': '解释失败',
    }

    /** English dictionary, keyed by the same names. */
    const en = {
      'header.label': 'Glossary',
      'header.empty': 'No explained terms yet',
      'header.hint': 'Select a word in a reply, then right-click and choose “Explain with AI”',
      'menu.title': 'Explain with AI',
      'menu.action': 'Explain this term',
      'menu.busy': 'Explaining…',
      'menu.hint': 'Runs a subagent from this session',
      'panel.title': 'Glossary',
      'panel.count': '{n}',
      'panel.empty': 'No explained terms yet',
      'panel.pending': 'Explaining…',
      'panel.failed': 'Explanation failed',
      'panel.retry': 'Retry',
      'panel.remove': 'Remove',
      'panel.close': 'Close',
      'card.close': 'Close explanation',
      'panel.locate': 'Jump to text',
      'panel.missed': 'That line is not loaded yet; it will jump once it appears',
      'kind.concept': 'Concept',
      'kind.acronym': 'Acronym',
      'kind.code': 'Code',
      'kind.product': 'Product',
      'kind.person': 'Person',
      'kind.other': 'Term',
      'error.session': 'This session has no running agent to spawn a subagent from',
      'error.timeout': 'Explaining timed out, please retry',
      'error.generic': 'Explanation failed',
    }

    /** 宿主对 `::highlight()` 支持的样式有限：背景、颜色、装饰线、阴影。 */
    const STYLE_TEXT = `
.dte-header{display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 8px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;cursor:pointer;transition:background .12s ease,color .12s ease}
.dte-header:hover,.dte-header[data-open="true"]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dte-header svg{display:block}
.dte-badge{min-width:15px;height:15px;padding:0 4px;border-radius:8px;background:var(--dsw-alias-brand-primary);color:#fff;font-size:10px;line-height:15px;text-align:center}
.dte-menu{width:236px;padding:6px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-overlay);box-shadow:0 8px 24px rgba(0,0,0,.16);color:var(--dsw-alias-label-primary);font-size:13px}
.dte-menu-term{padding:4px 8px 6px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.4;word-break:break-all;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.dte-menu-action{display:flex;align-items:center;gap:8px;width:100%;padding:7px 8px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dte-menu-action:hover{background:var(--dsw-alias-bg-layer-2)}
.dte-menu-action[disabled]{opacity:.6;cursor:default}
.dte-menu-hint{padding:6px 8px 2px;border-top:1px solid var(--dsw-alias-border-l1);margin-top:4px;color:var(--dsw-alias-label-secondary);font-size:11px}
.dte-panel{position:fixed;z-index:30;display:flex;flex-direction:column;width:340px;max-height:380px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-overlay);box-shadow:0 12px 32px rgba(0,0,0,.18);color:var(--dsw-alias-label-primary);pointer-events:auto;overflow:hidden}
.dte-panel-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:13px;font-weight:600}
.dte-panel-count{color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:400}
.dte-panel-body{overflow-y:auto;padding:4px}
.dte-row{display:block;width:100%;padding:8px 8px 9px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dte-row:hover{background:var(--dsw-alias-bg-layer-2)}
.dte-row-top{display:flex;align-items:center;gap:6px;margin-bottom:3px}
.dte-row-term{font-size:13px;font-weight:600;line-height:1.4;word-break:break-word}
.dte-kind{padding:0 5px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:10px;line-height:16px;white-space:nowrap}
.dte-row-def{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5;word-break:break-word}
.dte-row[data-status="error"] .dte-row-def{color:var(--dsw-alias-state-error-primary)}
.dte-row-missed{display:block;margin-top:4px;color:var(--dsw-alias-state-warn-primary);font-size:11px;line-height:1.4}
.dte-empty{padding:22px 16px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6;text-align:center}
.dte-card{position:fixed;z-index:32;display:flex;flex-direction:column;box-sizing:border-box;width:380px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-overlay);box-shadow:0 14px 34px rgba(0,0,0,.2);color:var(--dsw-alias-label-primary);font-size:12.5px;line-height:1.6;pointer-events:auto;overscroll-behavior:contain}
.dte-card-scroll{display:flex;flex-direction:column;gap:6px;min-height:0;overflow-y:auto;overscroll-behavior:contain}
.dte-card-scroll::-webkit-scrollbar{width:8px}
.dte-card-scroll::-webkit-scrollbar-track{background:transparent}
.dte-card-scroll::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2);border-radius:4px}
.dte-card-head{flex:none;padding-bottom:6px}
.dte-card-head{display:flex;align-items:center;gap:6px}
.dte-card-term{flex:1;min-width:0;font-size:13.5px;font-weight:600;word-break:break-word}
.dte-card-close{flex:none;width:22px;height:22px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:16px;line-height:1;cursor:pointer}
.dte-card-close:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dte-card-def{font-weight:500}
.dte-card-body{color:var(--dsw-alias-label-primary)}
.dte-card-context{padding-top:6px;border-top:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-size:12px}
.dte-tip{position:fixed;z-index:31;max-width:340px;padding:9px 11px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-overlay);box-shadow:0 10px 26px rgba(0,0,0,.18);color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.55;pointer-events:none}
.dte-tip-term{font-size:13px;font-weight:600;margin-bottom:3px}
.dte-tip-def{color:var(--dsw-alias-label-primary)}
.dte-tip-more{margin-top:4px;color:var(--dsw-alias-label-secondary)}
::highlight(${HIGHLIGHT_NAME}){background-color:rgba(36,123,191,.24);background-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, transparent);text-decoration:underline dotted;text-decoration-color:rgba(36,123,191,.8);text-decoration-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 70%, transparent)}
`

    /** 当前界面语言（host 不需要 locale 服务，用浏览器语言猜一次即可）。 */
    function guessLocale() {
      const lang = typeof navigator === 'undefined' ? 'zh' : String(navigator.language || 'zh')
      return lang.toLowerCase().startsWith('en') ? 'en' : 'zh'
    }

    /**
     * 选中的内容值不值得解释：至少要有一个字母、数字或汉字。
     * 双击常常只选中一个标点或空白，那种选区不该弹菜单。
     * @param {string} text - 选区文本。
     * @returns {boolean} 是否可以解释。
     */
    function isExplainable(text) {
      return /[\p{L}\p{N}]/u.test(text)
    }

    /**
     * 归一化空白，用于「同一段文本」的比较：DOM 里的换行与缩进不应影响匹配。
     * @param {unknown} value - 任意文本。
     * @returns {string} 折叠空白后的文本。
     */
    function normalizeText(value) {
      return String(value ?? '').replace(/\s+/gu, ' ').trim()
    }

    /**
     * 取一段文本里术语所在的句子：以中英文句末标点与换行为界，向两侧扩展到最近的边界。
     * @param {string} text - 段落全文。
     * @param {string} term - 术语。
     * @returns {string} 句子（找不到术语时返回段落前 200 字）。
     */
    function sentenceAround(text, term) {
      const flat = String(text || '').replace(/\s+/gu, ' ').trim()
      if (flat === '') return ''
      const at = flat.indexOf(term)
      if (at < 0) return flat.slice(0, 200)
      const stops = '。！？!?；;\n'
      let start = at
      while (start > 0 && !stops.includes(flat[start - 1])) start -= 1
      let end = at + term.length
      while (end < flat.length && !stops.includes(flat[end])) end += 1
      return flat.slice(start, Math.min(end + 1, start + 300)).trim()
    }

    /** 一个会话的术语记录持久化在 localStorage，按 sessionId 分组。 */
    function loadPersisted() {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        if (raw === null || raw === '') return {}
        const parsed = JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch {
        return {}
      }
    }

    /**
     * 记录身份：同一会话里同一个词只保留一条，重新解释就覆盖。
     * @param {string} sessionId - 会话 id。
     * @param {string} term - 术语。
     * @returns {string} 记录键。
     */
    function recordId(sessionId, term) {
      return `${sessionId}::${term}`
    }

    /**
     * 插件自己的客户端 store：术语表、浮层位置、hover 状态、右键快照。
     * 不引第三方状态库，订阅者只拿到一个自增 version，组件自行取需要的切片。
     * @returns {object} store 句柄。
     */
    function createStore() {
      const listeners = new Set()
      const records = new Map()
      const persisted = loadPersisted()
      let version = 0
      let closeTimer = null
      // 点「关闭」时指针还停在按钮上，鼠标一进去 onMouseEnter 会把面板又打开；
      // 用这个标记压住 hover 打开，直到指针真的离开按钮。
      let suppressHover = false
      let rebuildTimer = null
      let visibleSession = null
      const state = {
        panel: { sessionId: null, anchor: null, open: false, pinned: false },
        hover: null,
        snapshot: null,
        // 点开的释义卡片：与 hover 气泡互斥，带自己的关闭按钮。
        card: null,
      }

      // 冷启动：把持久化的词条按会话灌回来（只回灌 ready 的）。
      for (const [sessionId, list] of Object.entries(persisted)) {
        if (!Array.isArray(list)) continue
        records.set(sessionId, list.filter(item => item !== null && typeof item === 'object' && typeof item.term === 'string'))
      }

      function emit() {
        version += 1
        for (const listener of [...listeners]) listener()
      }

      function persist() {
        try {
          const plain = {}
          for (const [sessionId, list] of records) {
            const ready = list.filter(item => item.status === 'ready')
            if (ready.length > 0) plain[sessionId] = ready
          }
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(plain))
        } catch {
          // 隐私模式或配额满：术语表退化成内存态，不影响解释本身。
        }
      }

      /** 取某会话的词条（最新的在前）。 */
      function termsFor(sessionId) {
        if (typeof sessionId !== 'string') return []
        return records.get(sessionId) ?? []
      }

      /** 插入或覆盖一条记录。 */
      function upsert(sessionId, record) {
        const list = records.get(sessionId) ?? []
        const index = list.findIndex(item => item.id === record.id)
        if (index >= 0) list[index] = { ...list[index], ...record }
        else list.unshift(record)
        records.set(sessionId, list)
      }

      /** 由 host 错误码映射到用户可读文案（组件侧再用 t 翻一次）。 */
      function messageKeyFor(error) {
        const code = String(error?.code ?? error?.message ?? error ?? '')
        if (code.includes('session-not-running')) return 'error.session'
        if (code.includes('timeout')) return 'error.timeout'
        return 'error.generic'
      }

      /**
       * 发起一次解释。先插一条 pending 记录（列表立刻可见），再按结果覆盖。
       * @param {{sessionId: string, term: string, sentence?: string, context?: string}} input - 请求。
       * @returns {Promise<void>} 完成后 store 已经是终态。
       */
      async function explain(input) {
        const { sessionId } = input
        const term = String(input.term || '').trim().slice(0, MAX_TERM)
        if (sessionId === undefined || term === '') return
        const id = recordId(sessionId, term)
        const previous = termsFor(sessionId).find(item => item.id === id)
        const sentence = String(input.sentence || '')
        const context = String(input.context || '').slice(0, MAX_CONTEXT)
        upsert(sessionId, {
          id,
          term,
          sessionId,
          status: 'pending',
          at: Date.now(),
          // 句子/上下文留下来：一是重试要复用它，二是重建高亮时用它把范围收窄到当初那条消息。
          sentence,
          context,
          ...previous?.definition === undefined ? {} : { definition: previous.definition },
          ...previous?.kind === undefined ? {} : { kind: previous.kind },
        })
        emit()
        let body
        let status = 0
        try {
          const response = await fetch(ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({
              sessionId,
              term,
              sentence,
              context,
              locale: guessLocale(),
            }),
          })
          status = response.status
          body = await response.json().catch(() => null)
        } catch (error) {
          upsert(sessionId, {
            id,
            term,
            sessionId,
            status: 'error',
            error: String(error?.message ?? error),
            messageKey: 'error.generic',
            at: Date.now(),
          })
          emit()
          return
        }
        if (body !== null && typeof body === 'object' && body.ok === true && body.item !== undefined && body.item !== null) {
          const item = body.item
          upsert(sessionId, {
            id,
            term,
            sessionId,
            status: 'ready',
            kind: typeof item.kind === 'string' ? item.kind : 'other',
            definition: typeof item.definition === 'string' ? item.definition : '',
            explanation: typeof item.explanation === 'string' ? item.explanation : '',
            context: typeof item.context === 'string' ? item.context : '',
            aliases: Array.isArray(item.aliases) ? item.aliases : [],
            at: Date.now(),
          })
        } else {
          const code = body !== null && typeof body === 'object' && typeof body.error === 'string'
            ? body.error
            : `http-${status}`
          upsert(sessionId, {
            id,
            term,
            sessionId,
            status: 'error',
            error: code,
            messageKey: messageKeyFor(code),
            at: Date.now(),
          })
        }
        emit()
        persist()
        store.scheduleRebuild()
      }

      const store = {
        get version() { return version },
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        termsFor,
        explain,
        panelState() { return state.panel },
        hoverState() { return state.hover },
        cardState() { return state.card },
        snapshotState() { return state.snapshot },

        /**
         * 打开一张钉住的释义卡片（点高亮、或点列表条目时用）。
         * @param {object} record - 术语记录。
         * @param {number} x - 锚点 clientX。
         * @param {number} y - 锚点 clientY。
         */
        openCard(record, x, y) {
          state.card = { record, x, y }
          state.hover = null
          emit()
        },

        /** 关掉释义卡片。 */
        closeCard() {
          if (state.card === null) return
          state.card = null
          emit()
        },
        visibleSession() { return visibleSession },

        retry(record) {
          return explain({
            sessionId: record.sessionId,
            term: record.term,
            sentence: record.sentence,
            context: record.context,
          })
        },

        remove(sessionId, id) {
          const list = records.get(sessionId)
          if (list === undefined) return
          records.set(sessionId, list.filter(item => item.id !== id))
          emit()
          persist()
          store.scheduleRebuild()
        },

        setVisibleSession(sessionId) {
          if (visibleSession === sessionId) return
          visibleSession = sessionId
          if (state.panel.sessionId !== null && state.panel.sessionId !== sessionId) {
            state.panel = { sessionId: null, anchor: null, open: false, pinned: false }
            state.hover = null
            emit()
          }
          store.scheduleRebuild()
        },

        setSnapshot(snapshot) {
          state.snapshot = snapshot
        },

        openPanel(sessionId, anchor) {
          if (suppressHover && state.panel.open === false) return
          if (closeTimer !== null) { window.clearTimeout(closeTimer); closeTimer = null }
          state.panel = { sessionId, anchor, open: true, pinned: state.panel.pinned && state.panel.sessionId === sessionId }
          emit()
        },

        togglePanel(sessionId, anchor) {
          // 显式点击不受 hover 抑制影响，并且会把它解除。
          suppressHover = false
          if (closeTimer !== null) { window.clearTimeout(closeTimer); closeTimer = null }
          const same = state.panel.sessionId === sessionId && state.panel.open
          if (same && state.panel.pinned) {
            state.panel = { sessionId, anchor, open: false, pinned: false }
          } else {
            state.panel = { sessionId, anchor, open: true, pinned: true }
          }
          emit()
        },

        closePanel(options) {
          if (closeTimer !== null) { window.clearTimeout(closeTimer); closeTimer = null }
          if (options?.suppressHover === true) suppressHover = true
          state.panel = { sessionId: null, anchor: null, open: false, pinned: false }
          emit()
        },

        /** 指针对着按钮时不要再被 hover 重新打开。 */
        hoverSuppressed() { return suppressHover },

        /** 指针真的离开按钮后解除抑制。 */
        releaseHoverSuppression() { suppressHover = false },

        scheduleClose() {
          if (closeTimer !== null) window.clearTimeout(closeTimer)
          closeTimer = window.setTimeout(() => {
            closeTimer = null
            if (state.panel.pinned) return
            state.panel = { sessionId: null, anchor: null, open: false, pinned: false }
            emit()
          }, CLOSE_DELAY_MS)
        },

        cancelClose() {
          if (closeTimer !== null) { window.clearTimeout(closeTimer); closeTimer = null }
        },

        setHover(value) {
          const previous = state.hover
          if (previous === null && value === null) return
          if (previous !== null && value !== null && previous.record.id === value.record.id
            && Math.abs(previous.x - value.x) < 4 && Math.abs(previous.y - value.y) < 4) return
          state.hover = value
          emit()
        },

        scheduleRebuild() {
          highlight.scheduleRebuild()
        },
      }

      return { store, emit }
    }

    /**
     * 当前可见的对话滚动容器。
     *
     * 不能只取 `document.querySelector`：切换会话后旧会话的 DOM 可能仍在文档里，
     * 命中第一个可能拿到隐藏视图，那个视图里没有要标的文本。
     * @returns {Element[]} 至少一个可搜索的根。
     */
    function conversationRoots() {
      const all = [...document.querySelectorAll('[data-conversation-scroll]')]
      const visible = all.filter(element => element.getClientRects().length > 0)
      if (visible.length > 0) return visible
      return all.length > 0 ? all : [document.body]
    }

    /** 高亮索引：Range + 它对应的记录，hover 命中测试直接用。 */
    const highlight = {
      entries: [],
      scheduled: false,
      /** 上一次定位失败、等重建命中后自动滚的记录 id。 */
      pendingLocate: null,
      /** 去抖重建（DOM 变动、词条变动都走这里）。 */
      scheduleRebuild() {
        if (this.scheduled) return
        this.scheduled = true
        window.setTimeout(() => {
          this.scheduled = false
          this.rebuild()
        }, REBUILD_DEBOUNCE_MS)
      },
      /** 清掉注册的高亮与索引。 */
      clear() {
        this.entries = []
        try {
          if (typeof CSS !== 'undefined' && CSS.highlights !== undefined) CSS.highlights.delete(HIGHLIGHT_NAME)
        } catch {
          // 老内核没有 Highlight API：高亮整体降级，列表与 tooltip 不受影响。
        }
      },
      /** 按当前 DOM 重建所有会话可见词条的 Range。 */
      rebuild() {
        this.clear()
        if (typeof CSS === 'undefined' || CSS.highlights === undefined || typeof Highlight === 'undefined') return
        const sessionId = store.visibleSession()
        if (sessionId === null) return
        const terms = store.termsFor(sessionId).filter(item => item.status === 'ready' && typeof item.term === 'string' && item.term !== '')
        if (terms.length === 0) return
        const ranges = []
        const entries = []
        records:
        for (const record of terms) {
          const needles = [record.term, ...(Array.isArray(record.aliases) ? record.aliases : [])]
            .filter(value => typeof value === 'string' && value.trim().length > 1)
          if (needles.length === 0) continue
          // 作用域：优先只标「当初划词的那条消息」，避免一个常用词把整个会话都点亮。
          const scope = this.scopeOf(record)
          const nodes = scope !== null ? this.textNodesOf(scope) : this.textNodesOf(conversationRoots())
          if (nodes.length === 0) continue
          let placed = 0
          for (const needle of needles) {
            for (const textNode of nodes) {
              const haystack = textNode.nodeValue
              if (haystack === null) continue
              let from = 0
              for (;;) {
                const at = haystack.indexOf(needle, from)
                if (at < 0) break
                const range = document.createRange()
                range.setStart(textNode, at)
                range.setEnd(textNode, at + needle.length)
                ranges.push(range)
                entries.push({ range, record })
                placed += 1
                // 找不到作用域时只标第一处：宁可少标，也不要把整篇的同一个词都点亮。
                if (scope === null && placed >= 1) continue records
                if (ranges.length >= MAX_RANGES) break records
                from = at + needle.length
              }
            }
          }
        }
        if (ranges.length === 0) return
        this.entries = entries
        try {
          CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(...ranges))
        } catch {
          this.entries = []
          return
        }
        // 上次点「定位」时目标还没渲染出来：这一轮 Index 建好后补一次滚动。
        if (this.pendingLocate !== null) {
          const entry = entries.find(item => item.record.id === this.pendingLocate)
          this.pendingLocate = null
          if (entry !== undefined) {
            const element = this.elementOf(entry.range)
            if (element !== null) element.scrollIntoView({ block: 'center', behavior: 'smooth' })
          }
        }
      },
      /**
       * 术语当初所在的那条消息（按保存的句子匹配），没匹配上就返回 null。
       * @param {object} record - 术语记录。
       * @returns {Element[] | null} 作用域内的文本源。
       */
      scopeOf(record) {
        if (typeof record.sentence !== 'string') return null
        const needle = normalizeText(record.sentence).slice(0, 40)
        if (needle.length < 4) return null
        const matched = [...document.querySelectorAll('[data-text-interaction-source]')]
          .filter(element => element.getClientRects().length > 0
            && normalizeText(element.textContent ?? '').includes(needle))
        return matched.length > 0 ? matched : null
      },
      /**
       * 收集若干元素下的全部文本节点。
       * @param {Element[]} elements - 起点元素。
       * @returns {Text[]} 文本节点。
       */
      textNodesOf(elements) {
        const nodes = []
        for (const element of elements) {
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
          let node = walker.nextNode()
          while (node !== null) {
            if (node.nodeValue !== null && node.nodeValue !== '') nodes.push(node)
            node = walker.nextNode()
          }
        }
        return nodes
      },
      /**
       * 命中测试：某个屏幕坐标落在哪条高亮里。
       * @param {number} x - clientX。
       * @param {number} y - clientY。
       * @returns {{record: object, range: Range} | null} 命中项。
       */
      hitTest(x, y) {
        if (this.entries.length === 0) return null
        let container = null
        let offset = 0
        if (typeof document.caretRangeFromPoint === 'function') {
          const caret = document.caretRangeFromPoint(x, y)
          if (caret === null) return null
          container = caret.startContainer
          offset = caret.startOffset
        } else if (typeof document.caretPositionFromPoint === 'function') {
          const caret = document.caretPositionFromPoint(x, y)
          if (caret === null) return null
          container = caret.offsetNode
          offset = caret.offset
        } else {
          return null
        }
        for (const entry of this.entries) {
          try {
            if (entry.range.comparePoint(container, offset) === 0) return entry
          } catch {
            // 节点不在同一棵树：这条 Range 已失效，跳过。
          }
        }
        return null
      },
      /**
       * 定位一条记录的原文并滚到视口中央。
       *
       * 三级兜底：索引里已有 Range → 直接滚；索引为空（刚切会话 / 该行被分页卸载）→ 按文本
       * 直搜当前 DOM；仍然找不到（消息还没加载进来）→ 记下来，等下一次重建命中后自动滚。
       * @param {object} record - 术语记录。
       * @returns {DOMRect | null} 命中元素的矩形，找不到返回 null。
       */
      locate(record) {
        const entry = this.entries.find(item => item.record.id === record.id)
        if (entry !== undefined) {
          const element = this.elementOf(entry.range)
          if (element !== null) {
            element.scrollIntoView({ block: 'center', behavior: 'smooth' })
            this.pendingLocate = null
            return element.getBoundingClientRect()
          }
        }
        const element = this.findByText(record)
        if (element !== null) {
          element.scrollIntoView({ block: 'center', behavior: 'smooth' })
          this.pendingLocate = null
          return element.getBoundingClientRect()
        }
        this.pendingLocate = record.id
        return null
      },
      /** 拖动/定位共用的 Range → 元素换算。 */
      elementOf(range) {
        const node = range.startContainer
        const element = node.nodeType === 1 ? node : node.parentElement
        return element ?? null
      },
      /**
       * 在可见对话里按文本找术语的第一个承载元素（不依赖高亮索引）。
       * @param {object} record - 术语记录。
       * @returns {Element | null} 承载元素。
       */
      findByText(record) {
        const needles = [record.term, ...(Array.isArray(record.aliases) ? record.aliases : [])]
          .filter(value => typeof value === 'string' && value.trim() !== '')
        for (const scroller of conversationRoots()) {
          const walker = document.createTreeWalker(scroller, NodeFilter.SHOW_TEXT)
          let node = walker.nextNode()
          while (node !== null) {
            const text = node.nodeValue
            const host = node.parentElement?.closest('[data-text-interaction-source]') ?? null
            if (text !== null && host !== null && needles.some(needle => text.includes(needle))) {
              return node.parentElement
            }
            node = walker.nextNode()
          }
        }
        return null
      },
    }

    const { store } = createStore()

    /** 订阅 store 的版本号；组件据此重渲染。 */
    function useStoreVersion() {
      const [version, setVersion] = React.useState(store.version)
      React.useEffect(() => store.subscribe(() => setVersion(store.version)), [])
      return version
    }

    /** 小图标：`Aa` 形态的术语表按钮，跟宿主 header 里的线性图标同风格。 */
    function GlossaryIcon(props) {
      const size = props?.size ?? 16
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M2.5 3.5h4.2M4.6 3.5v9M2.5 12.5h4.2' }),
        h('path', { d: 'M11.2 5.6v6.9M9.4 7.9c.4-1.5 1.3-2.3 2.6-2.3 1.4 0 2.3.8 2.3 2.2v.5M9.4 12.5c.5 0 .9-.2 1.2-.5' }),
      )
    }

    /**
     * 划词右键后的小菜单。宿主已经把 surface 定位到右键点，组件只画内容。
     * @param {object} props - `TextInteractionSurface` + 标准 session props + `t`。
     * @returns {object | null} React 节点。
     */
    function TermMenu(props) {
      const { readText, dismiss, clearSelection, sessionId, t } = props
      const [busy] = React.useState(false)
      const snapshot = store.snapshotState()
      const fresh = snapshot !== null && typeof snapshot === 'object'
        && Date.now() - snapshot.at < SNAPSHOT_TTL_MS && snapshot.sessionId === sessionId
      const term = fresh ? snapshot.term : (readText() ?? '')
      if (term === '') return null
      const run = () => {
        if (busy) return
        clearSelection()
        dismiss()
        store.explain({
          sessionId,
          term,
          sentence: fresh ? snapshot.sentence : '',
          context: fresh ? snapshot.context : '',
        })
      }
      return h('div', { className: 'dte-menu', 'data-term-explain-ui': '', onPointerDown: event => event.preventDefault() },
        h('div', { className: 'dte-menu-term', title: term }, term),
        h('button', { type: 'button', className: 'dte-menu-action', onClick: run, disabled: busy },
          h(GlossaryIcon, { size: 14 }),
          h('span', null, busy ? t('menu.busy') : t('menu.action')),
        ),
        h('div', { className: 'dte-menu-hint' }, t('menu.hint')),
      )
    }

    /**
     * 会话头部「术语表」按钮：hover 打开列表，点击钉住，徽标显示条数。
     * @param {object} props - 标准 session props + `t`。
     * @returns {object} React 节点。
     */
    function HeaderButton(props) {
      const { sessionId, t } = props
      useStoreVersion()
      const terms = store.termsFor(sessionId)
      const buttonRef = React.useRef(null)
      const open = store.panelState()
      const isOpen = open.open && open.sessionId === sessionId
      React.useEffect(() => {
        store.setVisibleSession(sessionId)
        return () => store.setVisibleSession(null)
      }, [sessionId])
      const anchorOf = () => {
        const rect = buttonRef.current?.getBoundingClientRect()
        if (rect === undefined) return null
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
      }
      return h('button', {
        ref: buttonRef,
        type: 'button',
        className: 'dte-header',
        'data-open': isOpen ? 'true' : undefined,
        'aria-label': t('header.label'),
        title: t('header.label'),
        onClick: () => {
          const anchor = anchorOf()
          if (anchor === null) return
          // 点一下钉住、再点一下关闭；关闭时压住 hover，免得指针还在按钮上就又被打开。
          if (isOpen && store.panelState().pinned) store.closePanel({ suppressHover: true })
          else store.togglePanel(sessionId, anchor)
        },
        onMouseEnter: () => {
          if (store.hoverSuppressed()) return
          const anchor = anchorOf()
          if (anchor !== null) store.openPanel(sessionId, anchor)
        },
        onMouseLeave: () => {
          store.releaseHoverSuppression()
          store.scheduleClose()
        },
      },
        h(GlossaryIcon, { size: 15 }),
        terms.length > 0 ? h('span', { className: 'dte-badge' }, String(terms.length)) : null,
      )
    }

    /**
     * 整窗浮层：术语表卡片与 hover 释义气泡。锚点来自头部按钮的 rect。
     * @param {object} props - root 作用域 props + `t`。
     * @returns {object | null} React 节点。
     */
    function OverlayPanel(props) {
      const { t } = props
      useStoreVersion()
      const panel = store.panelState()
      const hover = store.hoverState()
      const card = store.cardState()
      const [missed, setMissed] = React.useState(null)
      // 定位失败提示是瞬时的：3 秒后自己消失，避免面板里留下一条不会更新的状态行。
      React.useEffect(() => {
        if (missed === null) return undefined
        const timer = window.setTimeout(() => setMissed(null), 3200)
        return () => window.clearTimeout(timer)
      }, [missed])
      const nodes = []

      if (panel.open && panel.anchor !== null) {
        const width = 340
        const gap = 8
        const left = Math.max(8, Math.min(panel.anchor.right - width, window.innerWidth - width - 8))
        const top = Math.min(panel.anchor.bottom + gap, window.innerHeight - 120)
        const terms = store.termsFor(panel.sessionId)
        nodes.push(h('div', {
          key: 'panel',
          className: 'dte-panel',
          style: { left: `${left}px`, top: `${Math.max(8, top)}px`, width: `${width}px` },
          'data-term-explain-panel': '',
          'data-term-explain-ui': '',
          onMouseEnter: () => store.cancelClose(),
          onMouseLeave: () => store.scheduleClose(),
        },
          h('div', { className: 'dte-panel-head' },
            h('span', null, t('panel.title')),
            h('span', { className: 'dte-panel-count' }, t('panel.count').replace('{n}', String(terms.length))),
          ),
          h('div', { className: 'dte-panel-body' },
            terms.length === 0
              ? h('div', { className: 'dte-empty' }, t('panel.empty'))
              : terms.map(record => h('button', {
                key: record.id,
                type: 'button',
                className: 'dte-row',
                'data-status': record.status,
                onClick: (event) => {
                  if (record.status === 'error') { void store.retry(record); return }
                  if (record.status !== 'ready') return
                  const rect = highlight.locate(record)
                  store.closePanel()
                  if (rect === null) {
                    setMissed(record.id)
                    store.openCard(record, event.clientX, event.clientY)
                    return
                  }
                  store.openCard(record, rect.left, rect.bottom)
                },
                onDoubleClick: () => store.remove(record.sessionId, record.id),
                title: record.status === 'ready' ? `${t('panel.locate')}\n${t('panel.remove')}：双击` : undefined,
              },
                h('span', { className: 'dte-row-top' },
                  h('span', { className: 'dte-row-term' }, record.term),
                  h('span', { className: 'dte-kind' }, t(`kind.${record.kind ?? 'other'}`)),
                ),
                h('span', { className: 'dte-row-def' },
                  record.status === 'pending'
                    ? t('panel.pending')
                    : record.status === 'error'
                      ? t(record.messageKey ?? 'error.generic')
                      : record.definition,
                ),
                missed === record.id
                  ? h('span', { className: 'dte-row-missed' }, t('panel.missed'))
                  : null,
              )),
          ),
        ))
      }

      if (card !== null) {
        // 高度必须按「锚点以下还剩多少」算，只给 60vh 会让贴着底边的卡片被窗口裁掉；
        // 交叉轴也留出余量：窄窗口下 380px 要收成可用宽度。
        const width = Math.max(240, Math.min(380, window.innerWidth - 24))
        const left = Math.max(8, Math.min(card.x + 12, window.innerWidth - width - 8))
        const top = Math.max(8, Math.min(card.y + 16, window.innerHeight - 180))
        const maxHeight = Math.max(160, window.innerHeight - top - 12)
        nodes.push(h('div', {
          key: 'card',
          className: 'dte-card',
          style: {
            left: `${left}px`, top: `${top}px`, width: `${width}px`,
            maxHeight: `${maxHeight}px`, boxSizing: 'border-box', overflow: 'hidden',
          },
          'data-term-explain-ui': '',
        },
          h('div', { className: 'dte-card-head' },
            h('span', { className: 'dte-card-term' }, card.record.term),
            h('span', { className: 'dte-kind' }, t(`kind.${card.record.kind ?? 'other'}`)),
            h('button', {
              type: 'button',
              className: 'dte-card-close',
              'aria-label': t('card.close'),
              title: t('card.close'),
              onClick: () => store.closeCard(),
            }, '×'),
          ),
          h('div', {
            className: 'dte-card-scroll',
            style: { minHeight: '0', overflowY: 'auto', overscrollBehavior: 'contain' },
          },
            h('div', { className: 'dte-card-def' }, card.record.definition ?? ''),
            card.record.explanation !== undefined && card.record.explanation !== ''
              ? h('div', { className: 'dte-card-body' }, card.record.explanation)
              : null,
            card.record.context !== undefined && card.record.context !== ''
              ? h('div', { className: 'dte-card-context' }, card.record.context)
              : null,
          ),
        ))
      }

      if (hover !== null && panel.open === false && card === null) {
        const left = Math.min(hover.x + 14, window.innerWidth - 356)
        const top = Math.min(hover.y + 18, window.innerHeight - 160)
        nodes.push(h('div', {
          key: 'tip',
          className: 'dte-tip',
          'data-term-explain-ui': '',
          style: { left: `${Math.max(8, left)}px`, top: `${Math.max(8, top)}px` },
        },
          h('div', { className: 'dte-tip-term' }, hover.record.term),
          h('div', { className: 'dte-tip-def' }, hover.record.definition ?? ''),
          hover.record.explanation !== undefined && hover.record.explanation !== ''
            ? h('div', { className: 'dte-tip-more' }, String(hover.record.explanation).slice(0, 160))
            : null,
        ))
      }

      return nodes.length === 0 ? null : h(React.Fragment, null, nodes)
    }

    /** 浏览器半边插件名。 */
    const name = 'term-explain'

    /** 需要的能力：插槽、词典、会话装配（划词手势挂在这里）。 */
    const inject = ['slots', 'locale', 'uiConversation']

    /**
     * 注册手势、入口、浮层与高亮。
     * @param {object} ctx - client 根上下文。
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'term-explain: dictionaries')
      // 头部条目的 label 由宿主在每次投影时重读，所以用 bind 出来的 t，跟面板文案同一个词典。
      const label = ctx.locale.bind(NS)

      // 样式与 `::highlight()` 规则：随插件卸载一起移除。
      ctx.effect(() => {
        const tag = document.createElement('style')
        tag.dataset.plugin = name
        tag.textContent = STYLE_TEXT
        document.head.appendChild(tag)
        return () => { tag.remove() }
      }, 'term-explain: styles')

      // 右键前的选区快照：要在宿主派发 contextmenu 之前拿到 Range，才能给出所在句子
      // 与整条消息正文（请求里只带文本，宿主不读 session log）。
      ctx.effect(() => {
        const capture = () => {
          try {
            const selection = window.getSelection()
            if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) {
              store.setSnapshot(null)
              return
            }
            const text = selection.toString().replace(/\s+/gu, ' ').trim()
            if (text === '' || text.length > MAX_TERM || !isExplainable(text)) { store.setSnapshot(null); return }
            const range = selection.getRangeAt(0)
            const start = range.startContainer
            const element = start.nodeType === 1 ? start : start.parentElement
            const source = element?.closest?.('[data-text-interaction-source]')
            if (source === undefined || source === null) { store.setSnapshot(null); return }
            if (element.closest('button, input, textarea, [contenteditable="true"]') !== null) {
              store.setSnapshot(null)
              return
            }
            const block = element.closest('p, li, h1, h2, h3, h4, h5, h6, pre, td, th, blockquote') ?? source
            const context = String(source.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, MAX_CONTEXT)
            store.setSnapshot({
              at: Date.now(),
              term: text,
              sentence: sentenceAround(block.textContent ?? '', text),
              context,
              sessionId: null,
            })
          } catch {
            store.setSnapshot(null)
          }
        }
        document.addEventListener('contextmenu', capture, true)
        return () => document.removeEventListener('contextmenu', capture, true)
      }, 'term-explain: selection snapshot')

      // 右键手势的 admission：官方「引用」只认 `selection`，这里只接管 `contextmenu`。
      ctx.effect(() => ctx.uiConversation.interactions.register({
        id: 'term-explain',
        onInteraction(request) {
          if (request.trigger !== 'contextmenu') return
          const snapshot = store.snapshotState()
          const fresh = snapshot !== null && typeof snapshot === 'object'
            && Date.now() - snapshot.at < SNAPSHOT_TTL_MS
          const text = request.readText() ?? (fresh ? snapshot.term : null)
          if (text === null || text.trim() === '' || !isExplainable(text)) return
          if (fresh) store.setSnapshot({ ...snapshot, sessionId: request.sessionId })
          request.preventDefault()
          request.open()
        },
      }), 'term-explain: contextmenu interaction')

      ctx.slots.inject('conversation.chat.text-interaction', () => ctx.slots.register({
        name: 'conversation.chat.text-interaction', key: 'term-explain', locale: NS,
      }, TermMenu))

      ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
        name: 'conversation.session.header.utilities', id: 'term-explain', order: 55, locale: NS,
        label: () => label('header.label'),
      }, HeaderButton))

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: 'term-explain.panel', order: 55, locale: NS,
      }, OverlayPanel))

      // 宿主重渲染 / 分页 / 切换会话都会让 Range 失效，去抖重建；hover 命中测试走同一份索引。
      ctx.effect(() => {
        const observer = new MutationObserver(() => store.scheduleRebuild())
        // 会话切换会换掉整个滚动容器，所以每个周期都对**当前全部**容器重新挂一遍；
        // 旧的观察对象在断开时自然释放。
        let observed = []
        const attach = () => {
          const live = conversationRoots().filter(element => element !== document.body)
          const keys = live.map(element => element)
          const changed = keys.length !== observed.length || keys.some((element, index) => element !== observed[index])
          if (!changed) return observed.length > 0
          observer.disconnect()
          for (const element of live) {
            observer.observe(element, { childList: true, subtree: true, characterData: true })
          }
          observed = keys
          if (live.length > 0) store.scheduleRebuild()
          return live.length > 0
        }
        if (!attach()) store.scheduleRebuild()
        const retry = window.setInterval(() => { attach() }, 1000)
        let frame = 0
        const pointerMove = event => {
          if (frame !== 0) return
          frame = window.requestAnimationFrame(() => {
            frame = 0
            const hit = highlight.hitTest(event.clientX, event.clientY)
            store.setHover(hit === null ? null : { x: event.clientX, y: event.clientY, record: hit.record })
          })
        }
        document.addEventListener('pointermove', pointerMove, true)
        return () => {
          document.removeEventListener('pointermove', pointerMove, true)
          observer.disconnect()
          window.clearInterval(retry)
          if (frame !== 0) window.cancelAnimationFrame(frame)
          highlight.clear()
        }
      }, 'term-explain: highlight tracking')

      // 点高亮 → 就地展开释义卡片（`::highlight` 本身没有 hover 事件，点击是最稳的入口）；
      // 点空白或按 Esc 收起。判重点前先看选区：用户正在划词时不要抢。
      ctx.effect(() => {
        const inOwnUi = (target) => target instanceof Element && target.closest('[data-term-explain-ui]') !== null
        const onPointerDown = (event) => {
          if (store.cardState() === null) return
          if (inOwnUi(event.target)) return
          store.closeCard()
        }
        const onClick = (event) => {
          if (inOwnUi(event.target)) return
          const selection = window.getSelection()
          if (selection !== null && !selection.isCollapsed) return
          if (event.target instanceof Element && event.target.closest('button, a, input, textarea, [contenteditable="true"]') !== null) return
          const hit = highlight.hitTest(event.clientX, event.clientY)
          if (hit === null) return
          store.openCard(hit.record, event.clientX, event.clientY)
        }
        const onKeyDown = (event) => {
          if (event.key !== 'Escape' || store.cardState() === null) return
          store.closeCard()
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('click', onClick, true)
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('click', onClick, true)
          document.removeEventListener('keydown', onKeyDown, true)
        }
      }, 'term-explain: card')
    }

    return { name, inject, apply }
  },
})
