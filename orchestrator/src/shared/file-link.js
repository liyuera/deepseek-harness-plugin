/**
 * 文件链接 → 面板内预览的纯逻辑（host / client 共用）。
 *
 * 背景（真机 2026-12-07）：编排台是 `main` 一级面板，面板占用主列时宿主
 * `ui-sidebar-right` 会把「在屏会话」置空（`show(activePanelId === null ? … : undefined)`），
 * 于是 `ctx.sidebarRight.openResource()` 的写路径在 `require()` 里抛
 * `sidebarRight: no session surface is mounted`：聊天里点任何文件链接都会弹
 * 「无法打开文件」。插件不该依赖这条只对「有在屏会话」成立的链路，因此：
 *
 *   1. 面板挂载期间接管 `ctx.sidebarRight.openResource`，**只**捕获这一条错误；
 *   2. 把 `dsh-resource://file/…` 地址解析成「路径 + 行号 + 会话」的预览请求；
 *   3. 预览请求走插件自己的 host 路由 `GET /api/orchestrator/file` 读文件。
 *
 * 本模块只管纯函数（地址语法、错误判定、路径展示、图片扩展名），不碰 DOM 与
 * cordis，供 `src/client/*.js`（构建时内联）与 `src/host/routes.js` 共用。
 */

/** 宿主右侧栏在「没有在屏会话」时抛的错误原文（唯一匹配依据）。 */
export const NO_SESSION_SURFACE_MESSAGE = 'sidebarRight: no session surface is mounted'

/** `dsh-resource://file/` 前缀（`@deepseek-ai/dsh-util-workspace-path` 的地址语法）。 */
const FILE_ADDRESS_PREFIX = 'dsh-resource://file/'

/** 图片预览的扩展名 → MIME；与服务端读取共用一张表，避免两边各写一份。 */
const IMAGE_MIME_BY_EXTENSION = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
})

/**
 * 是否是「宿主没有在屏会话」这一条错误。
 *
 * 只认这一条：其余 `openResource` 失败（没有 tab 类型认领地址、会话 store 未 adopt）
 * 必须原样抛给宿主，不能被桥静默吞掉。
 *
 * @param {unknown} error 捕获到的错误（Error / 字符串 / 任意值）
 * @returns {boolean} 是否是的那条错误
 */
export function isNoSessionSurfaceError(error) {
  const message = typeof error === 'string'
    ? error
    : (error !== null && typeof error === 'object' && typeof error.message === 'string' ? error.message : '')
  return message.includes(NO_SESSION_SURFACE_MESSAGE)
}

/** 一个路径段解码失败就整体判为非法（与宿主的地址解析同语义）。 */
function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

/**
 * 解析 `dsh-resource://file/…` 地址（忽略 `?`/`#` 之后的部分）。
 *
 * @param {unknown} address 资源地址
 * @returns {{`scope: 'session', sessionId: string, path: string}` | {`scope: 'absolute', path: string}` | null}
 *   解析结果；不是文件地址时返回 null
 */
export function parseFileResourceAddress(address) {
  if (typeof address !== 'string' || !address.startsWith(FILE_ADDRESS_PREFIX)) return null
  const cut = address.search(/[?#]/)
  const body = cut === -1 ? address.slice(FILE_ADDRESS_PREFIX.length) : address.slice(FILE_ADDRESS_PREFIX.length, cut)
  const parts = body.split('/')
  const scope = parts[0]
  const rest = parts.slice(1)
  if (scope === 'session') {
    const [id, ...segments] = rest
    if (id === undefined || id === '' || segments.length === 0) return null
    const sessionId = decodeSegment(id)
    const decoded = segments.map(decodeSegment)
    if (sessionId === null || decoded.some(segment => segment === null)) return null
    return { scope: 'session', sessionId, path: decoded.join('/') }
  }
  if (scope === 'absolute') {
    // UNC 路径：`//server/share/x` 在地址里保留一个空的首段。
    const unc = rest[0] === '' && rest.length > 1
    const segments = (unc ? rest.slice(1) : rest).map(decodeSegment)
    if (segments.length === 0 || segments.some(segment => segment === null)) return null
    // Windows 盘符段（`C:`）保持原样，不加前导斜杠（与宿主地址语法一致）。
    const drive = /^[A-Za-z]:$/.test(segments[0] ?? '')
    const path = unc ? `//${segments.join('/')}` : drive ? segments.join('/') : `/${segments.join('/')}`
    if (path === '/') return null
    return { scope: 'absolute', path }
  }
  return null
}

/**
 * 把一次「宿主没打开」的文件地址转成预览请求。
 *
 * @param {unknown} address 资源地址
 * @param {{params?: {line?: unknown}} | null | undefined} [options] 宿主 `openResource` 的第二个参数
 * @returns {{`address: string, scope: 'session' | 'absolute', sessionId: string | null, path: string, line: number | null}` | null}
 *   预览请求；地址不是文件地址时返回 null
 */
export function filePreviewRequest(address, options) {
  const parsed = parseFileResourceAddress(address)
  if (parsed === null) return null
  const rawLine = options !== null && typeof options === 'object' && options.params !== null && typeof options.params === 'object'
    ? options.params.line
    : undefined
  const line = Number.isInteger(rawLine) && rawLine > 0 ? rawLine : null
  return {
    address,
    scope: parsed.scope,
    sessionId: parsed.scope === 'session' ? parsed.sessionId : null,
    path: parsed.path,
    line,
  }
}

/**
 * 图片扩展名对应的 MIME；不是图片返回 null。
 *
 * @param {string} path 文件路径（`/` 或平台分隔符均可）
 * @returns {string | null} MIME
 */
export function imageMimeOf(path) {
  if (typeof path !== 'string') return null
  const name = path.replace(/\\/g, '/').split('/').pop() ?? ''
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return null
  return IMAGE_MIME_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null
}

/**
 * 路径的最后一段（预览标题用）。
 *
 * @param {string} path 文件路径
 * @returns {string} 文件名；路径为空时返回原值
 */
export function fileNameOf(path) {
  if (typeof path !== 'string' || path === '') return ''
  const trimmed = path.replace(/[/\\]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return cut === -1 ? trimmed : trimmed.slice(cut + 1)
}

/**
 * 路径里文件名之前的部分（预览副标题用）。
 *
 * @param {string} path 文件路径
 * @returns {string} 目录前缀（保留结尾分隔符）；没有目录时返回空串
 */
export function directoryOf(path) {
  if (typeof path !== 'string') return ''
  const name = fileNameOf(path)
  if (name === '') return ''
  return path.slice(0, path.length - name.length)
}

/**
 * 面板内预览的 `openResource` 兜底桥。
 *
 * 用法（client 侧）：
 *   const bridge = createFilePreviewBridge()
 *   bridge.install(ctx.sidebarRight)            // 服务就绪时装一次；返回还原函数
 *   const release = bridge.arm(request => …)    // 面板挂载时登记打开器；返回撤销函数
 *
 * 语义（三条都要成立才接管，其余一律原样抛）：
 *   1. 原方法真的抛了 `sidebarRight: no session surface is mounted`；
 *   2. 面板已挂载（`arm` 过的打开器存在）；
 *   3. 地址能解析成 `dsh-resource://file/…`。
 *
 * @returns {{
 *   install: (service: object | null | undefined) => (() => void),
 *   arm: (open: ((request: object) => void) | null) => (() => void),
 *   installed: () => boolean,
 * }}
 */
export function createFilePreviewBridge() {
  /** 面板挂载时登记的打开器；null = 面板没开，桥不接管。 */
  let opener = null
  /** 已安装的包装（同一服务只包一次）。 */
  let bridge = null
  return {
    install(service) {
      if (service === null || service === undefined || typeof service.openResource !== 'function') return () => {}
      if (bridge !== null && bridge.service === service) return bridge.release
      // 换服务（热更新/服务重挂）：先还原上一个，别把旧包装留在旧对象上。
      if (bridge !== null) bridge.release()
      const original = service.openResource
      const wrapped = function openResourceWithFilePreview(address, options) {
        try {
          return original.call(this, address, options)
        } catch (error) {
          // 只拦「没有在屏会话」：其它失败（没有 tab 类型认领地址等）必须原样抛。
          if (!isNoSessionSurfaceError(error)) throw error
          const request = opener === null ? null : filePreviewRequest(address, options)
          if (request === null) throw error
          opener(request)
          return undefined
        }
      }
      service.openResource = wrapped
      const release = () => {
        if (bridge === null || bridge.service !== service) return
        if (service.openResource === wrapped) service.openResource = original
        bridge = null
      }
      bridge = { service, release }
      return release
    },
    arm(open) {
      opener = typeof open === 'function' ? open : null
      return () => { if (opener === open) opener = null }
    },
    installed: () => bridge !== null,
  }
}

