/**
 * Task 6g：编排台从 `shell.overlay` 全屏覆盖层迁成侧栏一级面板（main panel）的守卫。
 *
 * 背景（rc.2 面板机制）：
 *   - 侧栏面板行 = `sidebar.panellist` 注册（id 与 main key 同名，options.label 是行文字，
 *     注册的组件是行**图标**，owner props `{ size, active }`）；点击行由 shell 调
 *     `ctx.layout.selectPanel(id)`（`packages/client/ui-sidebar/src/client/index.ts`）；
 *   - `main` 是 `{kind:'keyed', scope:'root'}`，`AppFrame` 按
 *     `usePanelInfo(info => info.activePanelId) ?? 'conversation'` 作为 entryKey 渲染
 *     （`packages/client/ui-layout/src/client/AppFrame.tsx:47-50`）；
 *   - `selectPanel(null)` 回 conversation（`packages/client/ui-layout/src/client/service.ts:72`）；
 *   - 渲染器只对「声明了非 root 作用域 children」的 entry 注入 `SessionProvider`
 *     （`packages/client/ui-renderer/src/client/scoped-slots.tsx#standardKit`），
 *     所以 main 注册用 `orchestrator.anchor` 子槽换注入（与 Task 5 overlay 同款）。
 *
 * 这份测试做三件事：
 *   1. Node stub ctx **真跑** client.js 的 `apply`，断言注册序列只有 `main` +
 *      `sidebar.panellist`（不含 `shell.overlay` / `sidebar.footer.action`）；
 *   2. 通过 `window.orchestratorUI.backToConversation()` 走真实退出路径，断言
 *      `layout.selectPanel(null)`；layout 缺席时返回 false 不抛；
 *   3. 与 `src/shared/panel-surface.js` 的契约常量/`returnToConversation` 防漂移，
 *      并守卫主面板根容器/卸载 release 等静态契约。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import {
  PANEL_KEY,
  PANEL_ROW,
  PANEL_SURFACE,
  returnToConversation,
} from '../src/shared/panel-surface.js'
import { PANEL_INITIAL_STATE, derivePanelVisibility, reducePanel } from '../src/shared/panel-state.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT_PATH = join(HERE, '..', 'client.js')
const SHARED_PATH = join(HERE, '..', 'src', 'shared', 'panel-surface.js')
const CLIENT_TEXT = readFileSync(CLIENT_PATH, 'utf8')
const SHARED_TEXT = readFileSync(SHARED_PATH, 'utf8')

/** 取 `const NAME = \`…\`` 模板字符串内容（这些模板里没有第二个反引号）。 */
function clientTemplate (name) {
  const marker = `const ${name} = \``
  const start = CLIENT_TEXT.indexOf(marker)
  assert.notEqual(start, -1, `client.js 缺少 ${marker}`)
  const bodyStart = start + marker.length
  const bodyEnd = CLIENT_TEXT.indexOf('`', bodyStart)
  assert.notEqual(bodyEnd, -1, `${marker} 未闭合`)
  return CLIENT_TEXT.slice(bodyStart, bodyEnd)
}

/** 从源码文本里截出 `function <signature>(...) { ... }` 的完整声明。 */
function extractFunction (text, signature) {
  const start = text.indexOf(signature)
  assert.notEqual(start, -1, `源码里找不到 ${signature}`)
  const openParen = text.indexOf('(', start)
  let depth = 0
  let cursor = openParen
  for (; cursor < text.length; cursor += 1) {
    const char = text[cursor]
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) break
    }
  }
  assert.equal(depth, 0, `${signature} 的参数括号没有配平`)
  const openBrace = text.indexOf('{', cursor)
  depth = 0
  for (let index = openBrace; index < text.length; index += 1) {
    const char = text[index]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  assert.fail(`${signature} 的函数体括号没有配平`)
}

/**
 * 在 Node 里加载 `client.js`：stub 掉浏览器模块加载器（`window.__ModuleLoader__`）与
 * `react`，然后跑 `apply(ctx)` 抓注册序列。只 stub 组件渲染期用到的 React API——
 * `apply` 不会渲染组件，`react` 只需能给 `class MainPanelBoundary extends React.Component` 用。
 *
 * @param {{withLayout?: boolean}} [options] `withLayout:false` 模拟 layout 服务缺席
 * @returns {{registrations: Array, layoutCalls: Array, sandbox: object, module: object}}
 */
function loadClient (options = {}) {
  const withLayout = options.withLayout !== false
  const sidebarRight = options.sidebarRight ?? undefined
  const registrations = []
  const layoutCalls = []
  const layout = withLayout ? { selectPanel: (id) => { layoutCalls.push(id) } } : null
  const reactStub = {
    Component: class Component {
      constructor (props) { this.props = props; this.state = {} }
      setState () {}
    },
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: 'Fragment',
    useCallback: (fn) => fn,
    useEffect: () => {},
    useLayoutEffect: () => {},
    useMemo: (factory) => factory(),
    useRef: (initial) => ({ current: initial }),
    useState: (initial) => [initial, () => {}],
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  }
  const documentStub = {
    body: { appendChild () {}, removeChild () {}, contains: () => false },
    documentElement: { dataset: {}, hasAttribute: () => false, addEventListener () {}, removeEventListener () {}, setAttribute () {} },
    createElement: () => ({
      style: {}, dataset: {}, classList: { add () {}, remove () {}, contains: () => false },
      setAttribute () {}, appendChild () {}, addEventListener () {}, removeEventListener () {},
    }),
    createTextNode: (text) => ({ textContent: text }),
    getElementById: () => null,
    addEventListener () {},
    removeEventListener () {},
  }
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    AbortController: class AbortController {
      constructor () { this.signal = { aborted: false } }
      abort () { this.signal.aborted = true }
    },
    Element: class Element {},
    HTMLElement: class HTMLElement {},
    ResizeObserver: class ResizeObserver { observe () {} disconnect () {} unobserve () {} },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: false, addEventListener () {}, removeEventListener () {} }),
    fetch: async () => { throw new Error('registration smoke stub: no network') },
    document: documentStub,
    navigator: { userAgent: 'node' },
  }
  sandbox.window = sandbox
  sandbox.self = sandbox
  let module = null
  sandbox.__ModuleLoader__ = {
    load (definition) {
      assert.equal(definition.id, '@liyuera/dsh-orchestrator')
      module = definition.factory((name) => {
        if (name === 'react') return reactStub
        throw new Error(`registration smoke stub: unexpected require('${name}')`)
      })
    },
  }
  sandbox.window.addEventListener = () => {}
  sandbox.window.removeEventListener = () => {}
  vm.createContext(sandbox)
  vm.runInContext(CLIENT_TEXT, sandbox, { filename: 'orchestrator/client.js' })
  assert.notEqual(module, null, 'client.js 没有通过 window.__ModuleLoader__ 导出模块')
  assert.equal(typeof module.apply, 'function')

  const ctx = {
    get: (name) => (name === 'sessions' ? { retain () {} } : undefined),
    /** cordis `ctx.inject(deps, cb)`：依赖可用时立刻用 scope 跑 cb，不可用就不跑。 */
    inject (deps, callback) {
      const hasLayout = deps.includes('layout')
      if (hasLayout && layout === null) return () => {}
      const scope = {
        effect: (fn) => fn(),
        on: () => () => {},
      }
      if (hasLayout) scope.layout = layout
      if (deps.includes('sidebarRight')) scope.sidebarRight = sidebarRight
      if (deps.includes('uiSession')) scope.uiSession = undefined
      if (deps.includes('theme')) scope.theme = undefined
      const dispose = callback(scope)
      return () => { if (typeof dispose === 'function') dispose() }
    },
    effect: (fn) => fn(),
    on: () => () => {},
    slots: {
      inject: (_name, callback) => {
        callback()
        return () => {}
      },
      register: (registrationOptions, component) => {
        registrations.push({
          name: registrationOptions.name,
          options: registrationOptions,
          component,
        })
        return () => {}
      },
      entries: () => [],
      entriesOfSlot: () => [],
      subscribe: () => () => {},
      provideRoot: () => () => {},
    },
  }
  module.apply(ctx)
  return { registrations, layoutCalls, sandbox, module }
}

// ───────────────────────── 1. 注册 smoke（真跑 apply）─────────────────────────

test('register smoke: main key=orchestrator + sidebar.panellist row, no footer action / no overlay', () => {
  const { registrations } = loadClient()
  const names = registrations.map(entry => entry.name)
  assert.deepEqual(names, ['main', 'sidebar.panellist'], 'Task 6g 只允许注册 main + sidebar.panellist')

  const main = registrations.find(entry => entry.name === 'main')
  assert.equal(main.options.key, PANEL_KEY)
  assert.equal(PANEL_KEY, 'orchestrator')
  assert.equal(typeof main.component, 'function', 'main 必须注册面板组件')
  // SessionProvider 注入依据：children 里必须有非 root 作用域的槽（该槽不渲染）。
  const anchor = main.options.children?.['orchestrator.anchor']
  assert.notEqual(anchor, undefined, 'main 注册必须声明 orchestrator.anchor 子槽')
  assert.equal(anchor.kind, 'single')
  assert.equal(anchor.scope, 'session')
  assert.equal(Object.values(main.options.children).some(spec => spec.scope !== 'root'), true)

  const row = registrations.find(entry => entry.name === 'sidebar.panellist')
  assert.equal(row.options.id, 'orchestrator')
  assert.equal(row.options.order, 11, 'Lattice 行必须紧跟「自动化任务」（schedules，order 10）')
  const label = typeof row.options.label === 'function' ? row.options.label() : row.options.label
  assert.equal(label, 'Lattice')
  assert.equal(typeof row.component, 'function', 'sidebar.panellist 注册的组件是行图标')

  assert.equal(registrations.some(entry => entry.name === 'shell.overlay'), false, '不得再注册全屏覆盖层')
  assert.equal(registrations.some(entry => entry.name === 'sidebar.footer.action'), false, '不得再注册侧栏底部入口')
  assert.equal(CLIENT_TEXT.includes("name: 'shell.overlay'"), false)
  assert.equal(CLIENT_TEXT.includes("name: 'sidebar.footer.action'"), false)
  assert.equal(CLIENT_TEXT.includes('sidebar.footer.action'), false)
})

test('sidebar row icon adapts to shell size (16/18) and stays aria-hidden', () => {
  const { registrations } = loadClient()
  const row = registrations.find(entry => entry.name === 'sidebar.panellist')
  // 真实渲染器把注册组件当 FC 渲染：先拿 element，再渲染它的 type（图标组件）。
  const element = row.component({ size: 16, active: true })
  assert.equal(typeof element.type, 'function', 'sidebar.panellist 注册的组件必须是行图标 FC')
  const wide = element.type(element.props)
  assert.equal(wide.type, 'svg')
  assert.equal(wide.props.width, 16)
  assert.equal(wide.props.height, 16)
  assert.equal(wide.props['aria-hidden'], 'true')
  const railElement = row.component({ size: 18, active: false })
  const rail = railElement.type(railElement.props)
  assert.equal(rail.props.width, 18)
  assert.equal(rail.props.height, 18)
  assert.equal(rail.props['data-orch-icon-active'], 'false')
})

// ───────────────────────── 2. 文件链接预览桥 ─────────────────────────

test('apply() wraps sidebarRight.openResource for in-panel file previews', () => {
  // 复刻宿主的写路径：主列被 main 面板占用时没有「在屏会话」，openResource 抛这一条。
  const sidebarRight = {
    openResource () { throw new Error('sidebarRight: no session surface is mounted') },
  }
  const original = sidebarRight.openResource
  loadClient({ sidebarRight })
  assert.notEqual(sidebarRight.openResource, original, 'apply 必须包一层 openResource（面板模式兜底）')
  // 面板没挂载时桥不接管：面板外的行为保持宿主原样（这里仍是原错误）。
  assert.throws(
    () => sidebarRight.openResource('dsh-resource://file/session/s-1/a.md'),
    /no session surface is mounted/,
  )
})

test('file preview bridge survives a sidebarRight service that never appears', () => {
  // sidebarRight 缺席（更老的宿主）：apply 不能抛，面板照常注册。
  const { registrations } = loadClient({ sidebarRight: undefined })
  assert.equal(registrations.some(entry => entry.name === 'main'), true)
})

// ───────────────────────── 3. 返回对话 / 卸载 release ─────────────────────────

test('backToConversation calls layout.selectPanel(null) and closes the panel state', () => {
  const { sandbox, layoutCalls } = loadClient()
  const ui = sandbox.window.orchestratorUI
  assert.notEqual(ui, undefined, 'apply() 后没有 window.orchestratorUI')
  assert.equal(ui.state().surface, PANEL_SURFACE)
  assert.equal(ui.getSurface().panelKey, 'orchestrator')
  assert.equal(ui.backToConversation().ok, true)
  assert.deepEqual(Array.from(layoutCalls), [null], '「返回对话」必须调 layout.selectPanel(null)')
  assert.equal(ui.state().overlayOpen, false)
  // P1 收尾：旧调试入口已删除，不再有 __orch* 别名。
  assert.equal(sandbox.window.__orchP1, undefined)
  assert.equal(sandbox.window.__orchP0, undefined)
  assert.equal(sandbox.window.__orchU5, undefined)
})

test('backToConversation without a layout service returns ok:false instead of throwing', () => {
  const { sandbox, layoutCalls } = loadClient({ withLayout: false })
  const ui = sandbox.window.orchestratorUI
  assert.deepEqual(JSON.parse(JSON.stringify(ui.backToConversation())), { ok: false, code: 'unavailable' })
  assert.equal(layoutCalls.length, 0)
  assert.equal(ui.state().surface, PANEL_SURFACE)
  assert.ok(ui.state().errorCount >= 1, 'layout 缺席要留一条静态诊断（state().errorCount）')
})

test('surface mount/unmount keeps selection and panel visibility in sync', () => {
  // main 面板挂载 = open-overlay（保留上次选中）；卸载 = close-overlay（unmount → release）。
  let state = reducePanel({ ...PANEL_INITIAL_STATE, selectedNodeId: 'n1' }, { type: 'select', nodeId: 'n1' })
  state = reducePanel(state, { type: 'open-overlay' })
  assert.equal(derivePanelVisibility(state).panelVisible, true)
  assert.equal(state.selectedNodeId, 'n1')
  state = reducePanel(state, { type: 'close-overlay' })
  assert.equal(derivePanelVisibility(state).panelVisible, false, '卸载后面板不可见（FAB 也不在）')
  assert.equal(derivePanelVisibility(state).fabVisible, false)
  assert.equal(state.selectedNodeId, 'n1', '卸载保留选中，重进主面板恢复')
  state = reducePanel(state, { type: 'open-overlay' })
  assert.equal(derivePanelVisibility(state).panelVisible, true, '重进主面板恢复上次节点面板')
  assert.equal(state.open, true)
  assert.equal(state.collapsed, false)
})

test('main unmount releases the chat body (cleanup release + close-overlay on unmount)', () => {
  // 对话体 unmount 时 release（Task 5 已有契约，迁移不得回归）。
  assert.ok(/reference\.release\(\)/.test(CLIENT_TEXT), 'PanelChatBody 卸载 cleanup 必须 release 会话')
  // 卸载 main 面板时状态机同步关闭；整棵树 unmount 触发上面的 release。
  assert.ok(
    /React\.useLayoutEffect\(\(\) => \{\s*dispatchPanel\(\{ type: 'open-overlay' \}\)\s*return \(\) => \{ dispatchPanel\(\{ type: 'close-overlay' \}\) \}\s*\}, \[\]\)/.test(CLIENT_TEXT),
    'main 面板挂载/卸载必须同步状态机（open-overlay / close-overlay）')
  assert.ok(/if \(!panel\.overlayOpen\) return null/.test(CLIENT_TEXT), '关闭时仍要 return null，让整棵树 unmount')
})

// ───────────────────────── 3. 主面板形态（不是全屏覆盖层）─────────────────────────

test('root container fills the main slot (relative, not fixed/z-index 1000)', () => {
  const css = clientTemplate('OVERLAY_CSS')
  const root = /\.orch-main\{([\s\S]*?)\n\}/.exec(css)
  assert.notEqual(root, null, '缺少 .orch-main 规则')
  assert.ok(root[1].includes('position:relative'), '主面板根必须 position:relative（填满 main 槽）')
  assert.equal(root[1].includes('position:fixed'), false, '不得再 fixed 全屏')
  assert.equal(css.includes('z-index:1000'), false, '不得再用 z-index:1000 压侧栏')
  assert.ok(/flex:1 1 auto/.test(root[1]) && /width:100%/.test(root[1]) && /height:100%/.test(root[1]),
    '主面板根必须撑满 main 面板')
  assert.ok(/\.orch-canvas-host\{position:absolute;inset:0/.test(css), '画布宿主仍铺满主面板，fit 用主区域尺寸')
  // ResizeObserver 保留（画布 fit 跟随主区域尺寸变化）。
  assert.ok(CLIENT_TEXT.includes('new ResizeObserver'), '画布必须保留 ResizeObserver 跟随主区域尺寸')
})

test('root exposes data-surface="main.panel" and diagnostics surface is main.panel', () => {
  assert.ok(CLIENT_TEXT.includes("'data-surface': PANEL_SURFACE"), '根容器必须写 data-surface')
  assert.ok(CLIENT_TEXT.includes("'data-orch-surface': PANEL_SURFACE"), '根容器必须写 data-orch-surface')
  assert.ok(CLIENT_TEXT.includes("const PANEL_SURFACE = 'main.panel'"))
  assert.ok(CLIENT_TEXT.includes("surface: PANEL_SURFACE"), 'DX state() 的 surface 必须是 main.panel')
  assert.equal(CLIENT_TEXT.includes("surface: 'shell.overlay'"), false)
})

test('returnToConversation is inlined verbatim (shared ↔ client drift guard)', () => {
  const shared = extractFunction(SHARED_TEXT, 'function returnToConversation(').replace(/^export\s+/, '')
  const inline = extractFunction(CLIENT_TEXT, 'function returnToConversation(')
  assert.equal(inline.replace(/\s+/g, ' ').trim(), shared.replace(/\s+/g, ' ').trim(),
    'client.js 的 returnToConversation 与 src/shared/panel-surface.js 已漂移')
  assert.equal(CLIENT_TEXT.split('function returnToConversation(').length - 1, 1,
    'client.js 里只能有一份 returnToConversation')
})

test('exit routes go through exitToConversation (返回对话 / Esc 顶层)', () => {
  assert.ok(/if \(state\.overlayOpen\) exitToConversation\(\)/.test(CLIENT_TEXT), 'Esc 顶层必须回 conversation')
  assert.ok(CLIENT_TEXT.includes('onCloseOverlay: () => { exitToConversation() }'),
    '画布「返回对话」必须回 conversation')
  assert.ok(/function exitToConversation\(\)/.test(CLIENT_TEXT), '缺少统一退出函数')
  assert.equal(CLIENT_TEXT.includes("dispatchPanel({ type: 'close-overlay' })"), true,
    '退出函数内部才 dispatch close-overlay')
  assert.equal(/onCloseOverlay: \(\) => \{ dispatchPanel\(\{ type: 'close-overlay' \}\) \}/.test(CLIENT_TEXT), false,
    '画布「返回对话」不得只关状态机（那样会卡在空的主面板）')
})

// ───────────────────────── 4. 共享契约 ─────────────────────────

test('shared contract constants match the shell panel mechanism', () => {
  assert.equal(PANEL_SURFACE, 'main.panel')
  assert.equal(PANEL_KEY, 'orchestrator')
  assert.equal(PANEL_ROW.id, PANEL_KEY, '侧栏行 id 必须与 main key 同名（shell 按 id 选面板）')
  assert.equal(PANEL_ROW.order, 11)
  assert.equal(PANEL_ROW.label, 'Lattice')
  assert.equal(Object.isFrozen(PANEL_ROW), true, 'PANEL_ROW 必须冻结，避免被就地改写')
})

test('returnToConversation delegates to layout.selectPanel(null) and tolerates a missing service', () => {
  const calls = []
  assert.equal(returnToConversation({ selectPanel: (id) => calls.push(id) }), true)
  assert.deepEqual(calls, [null])
  assert.equal(returnToConversation(null), false, 'layout 为 null 时返回 false，不抛错')
  assert.equal(returnToConversation(undefined), false)
  assert.equal(returnToConversation({}), false, '缺少 selectPanel 的 layout 视为不可用')
  assert.equal(returnToConversation({ selectPanel: 'nope' }), false, 'selectPanel 不是函数视为不可用')
})

// ───────────────────────── 2. P2.5 全局入口守卫 ─────────────────────────

test('global hub: overview reads /projects, not the on-screen session workspace', () => {
  // 入口不依赖 on-screen 会话：旧的「没有 on-screen 会话」错误必须消失。
  assert.equal(CLIENT_TEXT.includes('没有 on-screen 会话：拿不到当前驱动会话 id'), false)
  assert.equal(CLIENT_TEXT.includes("API.projects"), true)
  assert.equal(CLIENT_TEXT.includes("API.sessionEnsure"), true)
  assert.equal(CLIENT_TEXT.includes('data-orch-view'), true)
  assert.equal(CLIENT_TEXT.includes('function ProjectHub'), true)
  assert.equal(CLIENT_TEXT.includes('function OrchestratorBar'), true)

  // 项目状态请求里 sessionId 只作为可选 query，不再作为列表入口的硬条件。
  assert.match(CLIENT_TEXT, /API\.projects, \{ method: 'GET'/)
  assert.match(CLIENT_TEXT, /driverId === null \? '' : `&sessionId=/)
  assert.match(CLIENT_TEXT, /GET \/api\/orchestrator\/projects/)
})

test('侧栏收起：主面板头部与画布项目卡让出 DSH 左上角 leading seat（展开按钮可点）', () => {
  // DSH 收起侧栏后会在主面板左上角浮出 frame .leadingSeat（z-index 15）；
  // 插件头部 z-index 55 的实心底与画布项目卡都会盖住它，必须按宿主契约让位。
  assert.match(CLIENT_TEXT, /\.orch-head\{[^}]*margin-left:var\(--dsh-frame-leading-clearance/,
    '主面板头部未让出侧栏收起后的 leading seat')
  assert.match(CLIENT_TEXT, /\.project-card\{left:calc\(16px \+ max\(0px, var\(--dsh-frame-leading-clearance/,
    '画布项目卡未让出侧栏收起后的 leading seat')
})

test('进入项目默认收起右侧悬浮栏；项目规划阶段（status=planning）例外', () => {
  const openProject = CLIENT_TEXT.slice(
    CLIENT_TEXT.indexOf('const openProject = React.useCallback'),
    CLIENT_TEXT.indexOf('/** 回到全局项目总览。 */'),
  )
  assert.ok(openProject.includes("if (projectStatus !== 'planning') dispatchPanel({ type: 'collapse' })"),
    '非规划阶段进入项目必须收起面板（clear-selection 后 collapse）')
  assert.ok(CLIENT_TEXT.includes('onOpenProject(project.id, project.status)'),
    '总览卡打开项目必须带上项目状态')
  assert.ok(CLIENT_TEXT.includes("openProject(created.id, created.status ?? 'planning')"),
    '新建项目按规划阶段处理（保留面板）')
  // 首次 state 到达时 driver 若变化，不能再用 clear-selection 把已收起的面板重新展开。
  assert.ok(CLIENT_TEXT.includes('panelSnapshot.emptyHidden !== true'),
    'driver 变更时必须尊重「进入项目已收起」的面板状态')
})

test('node chat always embeds the subagent inside the panel (no conversation jump)', () => {
  // 非 inline 场景：先 session/ensure 拿驱动，再 session/open，然后 setTargets 在悬浮窗内嵌。
  assert.match(CLIENT_TEXT, /const openEmbedded = async \(\) => \{/)
  assert.match(CLIENT_TEXT, /API\.sessionEnsure, \{ projectId: project\.id \}/)
  assert.match(CLIENT_TEXT, /setTargets\(previous => \(\{ \.\.\.previous, \[nodeId\]: \{ parentSessionId, childSessionId \} \}\)\)/)
  assert.match(CLIENT_TEXT, /dispatchPanel\(\{ type: 'set-tab', tab: 'chat' \}\)/)
  // 不再把用户带到普通对话：openNodeChat 里不应出现 workspace.openSession。
  const start = CLIENT_TEXT.indexOf('const openNodeChat = React.useCallback')
  const end = CLIENT_TEXT.indexOf('void openEmbedded()', start)
  assert.ok(start !== -1 && end > start, '找不到 openNodeChat/openEmbedded')
  assert.equal(CLIENT_TEXT.slice(start, end).includes('workspace.openSession'), false, '打开节点会话不应跳转普通对话')
})
