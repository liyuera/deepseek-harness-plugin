    /** 宿主 `locale` 服务（`ctx.inject(['locale'])` 就绪后可用；HMR/缺席时为 null）。 */
    let localeService = null
    /** 宿主 bind 出来的翻译函数（字典已注册；调用时读当前 locale）。 */
    let localeTranslate = null

    /** 当前宿主语言：非 zh 一律用英文（只有 zh/en 两套字典；宿主对其它语言也会 fallback 到 en）。 */
    function activeLocaleIsZh() {
      try {
        const snapshot = localeService === null || typeof localeService.getSnapshot !== 'function'
          ? null
          : localeService.getSnapshot()
        const active = snapshot === null || snapshot === undefined ? '' : snapshot.active
        return typeof active !== 'string' || active === '' ? true : active.toLowerCase().startsWith('zh')
      } catch {
        return true
      }
    }

    /** 内联字典翻译（locale 服务未就绪时的兜底；缺 key 回退另一语言，再回退 key 本身）。 */
    function translateFromDictionary(key, params) {
      const zh = activeLocaleIsZh()
      const primary = zh ? ORCH_DICT_ZH : ORCH_DICT_EN
      const secondary = zh ? ORCH_DICT_EN : ORCH_DICT_ZH
      const template = primary[key] !== undefined ? primary[key] : (secondary[key] !== undefined ? secondary[key] : key)
      if (params === null || typeof params !== 'object') return template
      return template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
    }

    /**
     * 全局翻译入口：新增文案一律走这里（详情字段标题 / AX aria-label / aria-live 播报）。
     *
     * @param {string} key 字典 key
     * @param {Record<string, unknown>} [params] 占位符参数
     * @returns {string}
     */
    function t(key, params) {
      if (typeof localeTranslate === 'function') {
        try {
          return localeTranslate(key, params)
        } catch {
          /* 宿主 locale 异常时退回内联字典 */
        }
      }
      return translateFromDictionary(key, params)
    }

    /** locale 版本号（`useSyncExternalStore` 快照；语言/字典变化触发 React 重渲染）。 */
    let localeRevision = 0
    const localeListeners = new Set()

    function notifyLocaleChanged() {
      localeRevision += 1
      for (const listener of [...localeListeners]) {
        try {
          listener()
        } catch (error) {
          pushDiagError('locale-listener', error)
        }
      }
    }

    function subscribeLocale(listener) {
      localeListeners.add(listener)
      return () => {
        localeListeners.delete(listener)
      }
    }

    function getLocaleRevision() {
      return localeRevision
    }

    /** React hook：语言变化时重渲染（`t()` 在渲染期读取当前语言）。 */
    function useLocaleRevision() {
      return React.useSyncExternalStore(subscribeLocale, getLocaleRevision, getLocaleRevision)
    }

