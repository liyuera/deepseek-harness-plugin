    /** 订阅者集合（偏好变化时同步通知）。 */
    const subscribers = new Set()

    /** 当前偏好：`preview` = 实时预览面板，`cards` = 用户消息卡片 MD 渲染。 */
    const prefs = readPrefs()

    /** 偏好 store：getSnapshot 返回同一个对象，选择器只取原始值。 */
    const store = {
      subscribe (listener) {
        subscribers.add(listener)
        return () => { subscribers.delete(listener) }
      },
      selectPreview () { return prefs.preview },
      selectCards () { return prefs.cards },
      setPreview (value) { updatePreferences({ preview: value === true }) },
      setCards (value) { updatePreferences({ cards: value !== false }) },
    }

    /**
     * 写偏好并通知订阅者。
     * @param {{ preview?: boolean, cards?: boolean }} patch - 要改的字段。
     * @returns {void}
     */
    function updatePreferences (patch) {
      let changed = false
      for (const key of Object.keys(patch)) {
        if (prefs[key] !== patch[key]) {
          prefs[key] = patch[key]
          changed = true
        }
      }
      if (!changed) return
      writePrefs()
      for (const listener of [...subscribers]) listener()
    }

    /**
     * 读本地偏好（损坏或不可用都退回默认值）。
     * @returns {{ preview: boolean, cards: boolean }}
     */
    function readPrefs () {
      const fallback = { preview: false, cards: true }
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        if (raw === null) return fallback
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object') return fallback
        return { preview: parsed.preview === true, cards: parsed.cards !== false }
      } catch {
        return fallback
      }
    }

    /** 落盘偏好；存储不可用（隐私模式/配额）时静默放弃。 */
    function writePrefs () {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ preview: prefs.preview, cards: prefs.cards }))
      } catch {}
    }

    /** React 18+ 的 useSyncExternalStore；老运行时退回 useState。 */
    const useSyncExternalStore = typeof React.useSyncExternalStore === 'function' ? React.useSyncExternalStore : null

    /**
     * 订阅偏好切片。
     * @param {() => boolean} selector - 取一个原始值。
     * @returns {boolean} 当前值。
     */
    function useStoreSlice (selector) {
      if (useSyncExternalStore !== null) return useSyncExternalStore(store.subscribe, selector, selector)
      const [ value, setValue ] = React.useState(selector)
      React.useEffect(() => store.subscribe(() => setValue(selector())), [])
      return value
    }
