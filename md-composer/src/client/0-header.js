    const React = require('react')
    const h = React.createElement

    /** loader 注册名 / 样式标签 / 存储键共用的插件 id。 */
    const PLUGIN_ID = 'md-composer'
    /** 客户端 locale 命名空间。 */
    const NS = 'mdComposer'
    /** 偏好存储键（全局、不进会话日志）。 */
    const STORAGE_KEY = 'dsh.md-composer.v1'
    /**
     * `react-dom` 是否在平台模块表里：在就用 portal，把浮层挪到 body 下，
     * 避免被 composer 卡片（`will-change: transform` + 裁剪）挡住。
     */
    const createPortal = (() => {
      try {
        const dom = require('react-dom')
        return typeof dom.createPortal === 'function' ? dom.createPortal : null
      } catch {
        return null
      }
    })()

    /** 消息卡片里 inline 与 doc 两种布局的判定阈值（祖先层数）。 */
    const LAYOUT_LOOKUP_DEPTH = 8
