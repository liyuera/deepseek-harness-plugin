/**
 * Task 6d：画布「色板 1:1 原型」+「点击反馈必须可见」守卫。
 *
 * 用户反馈（2026-11-18）：选中卡片外框是琥珀（原型是蓝色 `--accent`）、项目卡/工具栏/图例
 * 与原型整体不一致、可点的地方点了没效果。两个根因：
 *
 *   1. 画布 `:host` 把原型 token 映射到了 `--dsw-alias-*`（DSH 主题的 brand/state 色与原型不同）
 *      → 本测试把原型 v0.4 的 `:root` / `html[data-theme="dark"]` 字面色板与画布 CSS 逐 token
 *      比对，任何「映射回 DSH token」或改色都会失败；
 *   2. 画布内的浮层/提示在 shadow root 里会被 light DOM 面板/层叠裁掉 → 统一改为
 *      `onNotice(text)` 回调 + 覆盖层 light DOM toast（`data-orch-toast`，z-index 高于面板）。
 *
 * 运行态状态机（暂停/停止 → modechip「已暂停/已停止」再点恢复）落在 shared
 * `src/shared/canvas-run-state.js`，client.js 由构建时内联（这里做归一化比对防漂移）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  canvasBlockedNodes,
  canvasHostStatusOf,
  canvasIsDeadlocked,
  canvasRunStateOf,
  nextCanvasRunState,
} from '../src/shared/canvas-run-state.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT_TEXT = readFileSync(join(HERE, '..', 'client.js'), 'utf8')
const SHARED_RUN_TEXT = readFileSync(join(HERE, '..', 'src', 'shared', 'canvas-run-state.js'), 'utf8')
const PROTOTYPE_TEXT = readFileSync(join(HERE, '..', '..', 'docs', 'superpowers', 'mocks', 'orchestrator-ui.html'), 'utf8')

/** 取出 client 里某个 ``const NAME = `…` `` 模板字符串的内容。 */
function clientTemplate (name) {
  const marker = `const ${name} = \``
  const start = CLIENT_TEXT.indexOf(marker)
  assert.notEqual(start, -1, `client.js 缺少 ${marker}`)
  const bodyStart = start + marker.length
  const bodyEnd = CLIENT_TEXT.indexOf('`', bodyStart)
  assert.notEqual(bodyEnd, -1, `${marker} 未闭合`)
  return CLIENT_TEXT.slice(bodyStart, bodyEnd)
}

/** 从 `text` 里截出 `function <name>(...) { ... }`（括号配对；函数体内无模板字符串）。 */
function extractFunction (text, name) {
  const signature = `function ${name}(`
  const start = text.indexOf(signature)
  assert.notEqual(start, -1, `源码里找不到 ${signature}`)
  const openParen = text.indexOf('(', start)
  let depth = 0
  let cursor = openParen
  for (; cursor < text.length; cursor += 1) {
    if (text[cursor] === '(') depth += 1
    else if (text[cursor] === ')') {
      depth -= 1
      if (depth === 0) break
    }
  }
  assert.equal(depth, 0, `${signature} 参数括号没有配平`)
  const openBrace = text.indexOf('{', cursor)
  depth = 0
  let end = null
  for (let index = openBrace; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1
    else if (text[index] === '}') {
      depth -= 1
      if (depth === 0) {
        end = index
        break
      }
    }
  }
  assert.notEqual(end, null, `${signature} 函数体括号没有配平`)
  return text.slice(start, end + 1)
}

/** 从原文里截出 `selector{...}` 的块（这些块内没有嵌套花括号）。 */
function selectorBlock (text, selector) {
  const start = text.indexOf(`${selector}{`)
  assert.notEqual(start, -1, `缺少 ${selector}{ 块`)
  const open = start + selector.length
  const end = text.indexOf('}', open)
  assert.notEqual(end, -1, `${selector} 块没有收尾`)
  return text.slice(open + 1, end)
}

/** 把 CSS 块解析成 { token: value }（值做空白归一化）。 */
function parseTokens (block) {
  const map = new Map()
  for (const part of block.replace(/\/\*[\s\S]*?\*\//g, '').split(';')) {
    const index = part.indexOf(':')
    if (index === -1) continue
    const key = part.slice(0, index).trim()
    if (!key.startsWith('--')) continue
    map.set(key, part.slice(index + 1).replace(/\s+/g, ' ').trim())
  }
  return map
}

const cssDeclarations = css => css.replace(/\/\*[\s\S]*?\*\//g, '')

const PROTOTYPE_LIGHT = parseTokens(selectorBlock(PROTOTYPE_TEXT, ':root'))
const PROTOTYPE_DARK = parseTokens(selectorBlock(PROTOTYPE_TEXT, 'html[data-theme="dark"]'))
const CANVAS_CSS = clientTemplate('PROTOTYPE_CANVAS_CSS')
const CSS_LIGHT = parseTokens(selectorBlock(cssDeclarations(CANVAS_CSS), ':host'))
const CSS_DARK = parseTokens(selectorBlock(cssDeclarations(CANVAS_CSS), ':host([data-theme="dark"])'))

// ───────────────────────── 1. 运行态状态机（暂停/停止 → modechip + toast）─────────────────────────

test('运行态：暂停 →「已暂停」+ toast，再点恢复；停止 →「已停止」+ toast，再点恢复', () => {
  const baseline = nextCanvasRunState('live', 'noop')
  assert.equal(baseline.state, 'live')
  assert.equal(baseline.changed, false)
  assert.equal(baseline.modechip.label, '运行中', 'P3-14 基线是引擎运行态')
  assert.equal(baseline.modechip.tone, 'ok')
  assert.equal(baseline.notice, '', '未知动作不该弹提示')

  const paused = nextCanvasRunState('live', 'pause')
  assert.deepEqual(
    { state: paused.state, changed: paused.changed, label: paused.modechip.label, tone: paused.modechip.tone },
    { state: 'paused', changed: true, label: '已暂停', tone: 'warn' },
  )
  assert.match(paused.notice, /已暂停/)
  assert.equal(/P1/.test(paused.notice), false)

  const resumed = nextCanvasRunState('paused', 'pause')
  assert.deepEqual(
    { state: resumed.state, label: resumed.modechip.label, tone: resumed.modechip.tone },
    { state: 'live', label: '运行中', tone: 'ok' },
  )
  assert.match(resumed.notice, /已恢复/)

  const stopped = nextCanvasRunState('live', 'stop')
  assert.deepEqual(
    { state: stopped.state, label: stopped.modechip.label, tone: stopped.modechip.tone },
    { state: 'stopped', label: '已停止', tone: 'danger' },
  )
  assert.match(stopped.notice, /已停止/)

  // 暂停中可直接停止；已停止再点恢复；未知状态按 live 兜底。
  assert.equal(nextCanvasRunState('paused', 'stop').state, 'stopped')
  assert.equal(nextCanvasRunState('stopped', 'stop').state, 'live')
  assert.equal(nextCanvasRunState('stopped', 'pause').state, 'paused')
  assert.equal(nextCanvasRunState('bogus', 'pause').state, 'paused')
  assert.equal(nextCanvasRunState(undefined, 'noop').state, 'live')
})

test('运行态状态机：client.js 内联块与 shared 逐字一致（构建防漂移）', () => {
  const shared = extractFunction(SHARED_RUN_TEXT, 'nextCanvasRunState').replace(/\s+/g, ' ').trim()
  const inline = extractFunction(CLIENT_TEXT, 'nextCanvasRunState').replace(/\s+/g, ' ').trim()
  assert.equal(inline, shared, 'client.js 的 nextCanvasRunState 与 src/shared/canvas-run-state.js 已漂移')
  assert.ok(CLIENT_TEXT.includes('renderModeChip()'), '引擎必须把运行态同步到 modechip')
  assert.ok(CLIENT_TEXT.includes('const modeChipEl = q(\'#modeChip\')'), '缺少 modechip 引用')
})

// ───────────────────────── 2. 画布色板 = 原型 v0.4 字面值 ─────────────────────────

test('画布 token = 原型 :root 字面值（浅色），不再映射 DSH token', () => {
  assert.ok(PROTOTYPE_LIGHT.size >= 20, '原型 :root 色板解析失败')
  for (const [token, value] of PROTOTYPE_LIGHT) {
    assert.equal(CSS_LIGHT.get(token), value, `画布浅色 ${token} 必须等于原型字面值 ${value}`)
  }
  // 用户截图里的关键色：选中 outline 的 accent、警告/危险实心按钮、图例状态色。
  assert.equal(CSS_LIGHT.get('--accent'), '#4d6bfe')
  assert.equal(CSS_LIGHT.get('--accent-soft'), '#eef1ff')
  assert.equal(CSS_LIGHT.get('--amber-solid'), '#a3630a')
  assert.equal(CSS_LIGHT.get('--red-solid'), '#cf3d3d')
  assert.equal(CSS_LIGHT.get('--bg-canvas'), '#fafaf8')
  assert.equal(CSS_LIGHT.get('--text-3'), '#6b7178')
  for (const forbidden of ['--dsw-alias-brand-primary', '--dsw-alias-state-warn-primary', '--dsw-alias-bg-base']) {
    assert.equal(CSS_LIGHT.has(forbidden), false, `画布 token 不得再映射 DSH token：${forbidden}`)
    assert.equal(CSS_DARK.has(forbidden), false, `画布深色 token 不得再映射 DSH token：${forbidden}`)
  }
  // 整个画布 shadow CSS 里都不应出现 DSH alias（否则又会随宿主主题偏色）。
  assert.equal(cssDeclarations(CANVAS_CSS).includes('--dsw-alias-'), false, '画面 shadow CSS 仍引用 --dsw-alias-*')
})

test('画布深色块 = 原型 html[data-theme="dark"] 字面值', () => {
  assert.ok(PROTOTYPE_DARK.size >= 20, '原型深色色板解析失败')
  for (const [token, value] of PROTOTYPE_DARK) {
    assert.equal(CSS_DARK.get(token), value, `画布深色 ${token} 必须等于原型字面值 ${value}`)
  }
  assert.equal(CSS_DARK.get('--accent'), '#7c92ff')
  assert.equal(CSS_DARK.get('--accent-soft'), '#22283f')
  assert.equal(CSS_DARK.get('--card'), '#1f2125')
  // data-theme 由宿主主题初始化/监听：Surface 用 useHostTheme() 同步到 shadow 宿主。
  assert.ok(CLIENT_TEXT.includes('function useHostTheme()'), '缺少宿主主题 hook')
  assert.ok(CLIENT_TEXT.includes('host.setAttribute(\'data-theme\', hostTheme)'), '画布宿主未同步 data-theme')
  assert.ok(CLIENT_TEXT.includes("attributes: true, attributeFilter: ['data-theme', 'class', 'data-ds-theme-source']"),
    '未监听宿主主题属性变化')
  assert.ok(CLIENT_TEXT.includes("attributeFilter: ['data-theme', 'class', 'data-ds-dark-theme']"),
    '未监听 body[data-ds-dark-theme]（DSH 实际暗色标记）')
})

test('选中态：.node.sel = 2.5px 原型 accent（不再有琥珀误色），关系色沿用原型', () => {
  const declarations = cssDeclarations(CANVAS_CSS)
  assert.ok(declarations.includes('.node.sel{outline:2.5px solid var(--accent);outline-offset:2px;border-color:transparent}'),
    '选中态必须保留原型 .node.sel outline 2.5px var(--accent)')
  assert.ok(declarations.includes('.node:hover .actions,.node.sel .actions{display:flex}'),
    '选中后动作行必须显示（原型 .sel .actions）')
  assert.ok(declarations.includes('.node.rel-up{outline:2px solid var(--amber)'), '上游关系色应为原型 amber')
  assert.ok(declarations.includes('.node.rel-down{outline:3px double var(--accent)'), '下游关系色应为原型 accent')
  assert.ok(declarations.includes('.node.rel-sib{outline:2px dashed var(--violet)'), '兄弟关系色应为原型 violet')
  // 主选中的 computed 期望值可静态推出：#4d6bfe → rgb(77, 107, 254)。
  assert.equal(CSS_LIGHT.get('--accent'), '#4d6bfe')
  assert.equal(CSS_DARK.get('--accent'), '#7c92ff')
})

// ───────────────────────── 3. 点击反馈：onNotice → light DOM toast ─────────────────────────

test('toast 接线条：引擎 onNotice 回调 + 覆盖层 data-orch-toast + z-index 高于面板 + 2.6s', () => {
  // 引擎：所有提示先走宿主回调（没有回调才退回 shadow 内 .overlay-notice）。
  assert.ok(CLIENT_TEXT.includes('typeof opts.onNotice === \'function\''), 'showOverlayNotice 未走 onNotice 回调')
  assert.ok(CLIENT_TEXT.includes("onNotice: (text) => { const callback = callbacksRef.current.onNotice"),
    'PrototypeCanvasSurface 未把 onNotice 桥接给引擎')
  assert.ok(CLIENT_TEXT.includes('onNotice: showToast'), '覆盖层未把 showToast 传给画布')
  // React toast 标记：data-orch-toast / role=status / 2.6s 自动消失。
  assert.ok(CLIENT_TEXT.includes("'data-orch-toast': 'true'"), '缺少 data-orch-toast 标记')
  assert.ok(CLIENT_TEXT.includes("role: 'status'"), 'toast 必须 role=status')
  assert.ok(CLIENT_TEXT.includes('setToast(null) }, 2600)'), 'toast 必须在 2.6s 后消失')
  assert.ok(CLIENT_TEXT.includes('const showToast = React.useCallback'), '缺少 toast 展示函数')
  // 样式：固定底部居中、z-index 120 > 面板 40，深色按原型深色字面值。
  const overlayCss = clientTemplate('OVERLAY_CSS').replace(/\/\*[\s\S]*?\*\//g, '')
  assert.ok(overlayCss.includes('.orch-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:120'),
    '.orch-toast 必须是 fixed 底部居中且 z-index 高于面板')
  assert.ok(overlayCss.includes('.orch-toast[data-theme="dark"]{background:#1f2125;border-color:#3a3e45;color:#a1a7ae'),
    '.orch-toast 深色必须用原型深色字面值')
  const panelZ = /\.orch-panel\{[^}]*z-index:(\d+)/.exec(overlayCss)
  const toastZ = /\.orch-toast\{[^}]*z-index:(\d+)/.exec(overlayCss)
  assert.notEqual(panelZ, null, '解析不到 .orch-panel z-index')
  assert.notEqual(toastZ, null, '解析不到 .orch-toast z-index')
  assert.ok(Number(toastZ[1]) > Number(panelZ[1]), 'toast 必须盖过面板')
})

test('逐项反馈：所有 P1 占位/无后端动作都有可见 toast（不再静默 no-op）', () => {
  const notices = [
    '已适应画面',
    '已居中选中节点',
    '已整理布局',
    '已显示网格',
    '已隐藏网格',
    '已显示关联线',
    '已隐藏关联线',
    '已折叠全部',
    '已展开全部',
    '已切换为',
    '宿主主题服务未就绪',
    '正在重新读取项目与节点',
    '没有匹配「',
    '先选中一个节点再居中',
    '先选中一个容器节点再折叠/展开',
    '选中节点没有子节点，无法折叠/展开',
    '该节点没有子节点',
    '已重置该节点位置',
    '画布还没有就绪',
    '搜索：输入关键词后按 ⏎ 定位节点',
    '没有可折叠的容器节点',
    '画布还没有可适应的节点',
  ]
  for (const text of notices) {
    assert.ok(CLIENT_TEXT.includes(text), `缺少可见反馈文案：${text}`)
  }
  // O 不再要求先选中节点（头部唯一按钮 = 缩小，空态面板也能通过 FAB 恢复）。
  assert.equal(CLIENT_TEXT.includes('先选中一个节点再切换对话面板'), false, 'O 不再要求先选中节点')
  assert.ok(CLIENT_TEXT.includes("if (derivePanelVisibility(state).panelHidden) dispatchPanel({ type: 'expand' })"),
    'O 必须按 panelHidden 切换收起/恢复')
  // 暂停/停止的 toast 来自 shared 状态机（构建时内联），必须被引擎消费。
  assert.ok(CLIENT_TEXT.includes('showOverlayNotice(next.notice)'), '运行态 toast 未接到 showOverlayNotice')
  // 点击委托仍挂在 shadowRoot（render 重建卡片不丢监听）。
  assert.ok(CLIENT_TEXT.includes("root.addEventListener('click', onRootClick)"), '点击委托必须挂在 shadowRoot 上')
})


test('运行态 idle：项目 running 但引擎未启动 →「待启动」；点 start → 运行中', () => {
  const idle = nextCanvasRunState('idle', 'noop')
  assert.equal(idle.state, 'idle')
  assert.equal(idle.modechip.label, '待启动')
  assert.equal(idle.modechip.tone, 'warn')

  const started = nextCanvasRunState('idle', 'start')
  assert.equal(started.state, 'live')
  assert.equal(started.changed, true)
  assert.equal(started.modechip.label, '运行中')
  assert.match(started.notice, /已启动/)

  const paused = nextCanvasRunState('idle', 'pause')
  assert.equal(paused.state, 'paused')
})

test('canvasRunStateOf：项目已完成优先于引擎运行态，总览卡与画布不再自相矛盾', () => {
  // 用户反馈（2026-12-06）：总览卡「已完成」，进入项目画布却显示「待启动」。
  const passed = { status: 'done', statusReason: { code: 'quality-gate-passed' } }
  assert.equal(canvasRunStateOf(passed, { running: false }), 'done')
  assert.equal(canvasRunStateOf(passed, { running: true }), 'done', '引擎还在 tick 也不能盖掉终态')
  assert.equal(canvasRunStateOf(passed, null), 'done')
  // 其余映射保持原语义：暂停（含 stopped 原因）/ 未运行 / 运行中。
  assert.equal(canvasRunStateOf({ status: 'paused', statusReason: { code: 'stopped' } }, { running: false }), 'stopped')
  assert.equal(canvasRunStateOf({ status: 'paused', statusReason: null }, { running: false }), 'paused')
  assert.equal(canvasRunStateOf({ status: 'running' }, { running: false }), 'idle')
  assert.equal(canvasRunStateOf({ status: 'running' }, { running: true }), 'live')
  assert.equal(canvasRunStateOf(null, { running: true }), 'live')
  // React 层必须用同一映射（不允许再在 useEffect 里手写 status === 'paused' 分支）。
  assert.ok(CLIENT_TEXT.includes('engineRef.current.setRunState(canvasRunStateOf(project, engine, nodes))'),
    '画布运行态必须走 shared canvasRunStateOf（并把节点树传进去）')
})

test('运行态 blocked：全受阻时不再显示「运行中」（用户反馈 2026-12-06）', () => {
  // 现场：项目 running + 引擎 running，但 3 个验收评审节点 blocked(scope-violation)、
  // 没有任何在途/可派发节点 → 引擎每 2s tick 一次却什么都派不出去，卡片却写「运行中」。
  const blockedReview = { id: 'acc:t-business:1', kind: 'review', hostStatus: 'blocked', status: 'blocked' }
  const blockedRoot = { id: 'root', kind: 'project', hostStatus: 'blocked', status: 'blocked' }
  const doneTask = { id: 't-art', kind: 'task', hostStatus: 'done', status: 'done' }
  const runningProject = { status: 'running', statusReason: null }

  assert.equal(
    canvasRunStateOf(runningProject, { running: true }, [blockedRoot, blockedReview, doneTask]),
    'blocked',
    '引擎在跑但没有可派发的活、又有受阻节点 → 受阻',
  )
  // 还有可派发的活 / 在途的活 → 运行中。
  assert.equal(
    canvasRunStateOf(runningProject, { running: true }, [blockedReview, { id: 'r', kind: 'task', hostStatus: 'ready' }]),
    'live',
  )
  assert.equal(
    canvasRunStateOf(runningProject, { running: true }, [blockedReview, { id: 'v', kind: 'task', status: 'verifying' }]),
    'live',
  )
  // 在等人工的节点属于「待人工」，不是「重试就能好」，不误报受阻。
  assert.equal(
    canvasRunStateOf(runningProject, { running: true }, [blockedReview, { id: 'h', kind: 'gate', hostStatus: 'awaiting-human' }]),
    'live',
  )
  // 没有受阻节点 → 运行中；引擎没跑 → 待启动；不传节点保持旧口径（向后兼容）。
  assert.equal(canvasRunStateOf(runningProject, { running: true }, [doneTask]), 'live')
  assert.equal(canvasRunStateOf(runningProject, { running: false }, [blockedReview]), 'idle')
  assert.equal(canvasRunStateOf(runningProject, { running: true }), 'live')
  // 暂停 / 终态优先于受阻。
  assert.equal(canvasRunStateOf({ status: 'paused', statusReason: null }, { running: true }, [blockedReview]), 'paused')
  assert.equal(canvasRunStateOf({ status: 'done' }, { running: true }, [blockedReview]), 'done')
})

test('canvasBlockedNodes / canvasIsDeadlocked：只数可重试的节点，容器不算', () => {
  assert.equal(canvasBlockedNodes([]), 0)
  assert.equal(canvasBlockedNodes(null), 0)
  const nodes = [
    { id: 'root', kind: 'project', hostStatus: 'blocked' },
    { id: 'phase', kind: 'phase', status: 'blocked' },
    { id: 'rev', kind: 'review', hostStatus: 'blocked' },
    { id: 'task', kind: 'task', status: 'failed' },
    { id: 'cancelled', kind: 'task', status: 'cancelled', disabled: true },
    { id: 'fine', kind: 'task', hostStatus: 'done' },
  ]
  assert.equal(canvasBlockedNodes(nodes), 2, '根/阶段容器与已取消节点不计数')
  assert.equal(canvasIsDeadlocked(nodes), true)
  assert.equal(canvasIsDeadlocked([]), false)
  // host 状态优先于视觉档位：queued 在画布是「ready」视觉档，但仍然是活的。
  assert.equal(canvasHostStatusOf({ status: 'ready', hostStatus: 'queued' }), 'queued')
  assert.equal(canvasIsDeadlocked([{ id: 'q', kind: 'task', status: 'ready', hostStatus: 'queued' }]), false)
})

test('运行态 blocked：modechip「受阻」+ 启停仍可用，按钮不写回「启动引擎」', () => {
  const chip = nextCanvasRunState('blocked', 'noop')
  assert.deepEqual(
    { state: chip.state, changed: chip.changed, label: chip.modechip.label, tone: chip.modechip.tone },
    { state: 'blocked', changed: false, label: '受阻', tone: 'danger' },
  )
  assert.match(chip.modechip.title, /重试/, 'tooltip 要告诉用户怎么解卡')
  // 引擎还在跑：暂停/停止仍可点，且不会把 chip 顶回「运行中」。
  assert.equal(nextCanvasRunState('blocked', 'pause').state, 'paused')
  assert.equal(nextCanvasRunState('blocked', 'stop').state, 'stopped')
  assert.equal(nextCanvasRunState('blocked', 'start').state, 'live')
  // 产物：引擎按钮在受阻态仍显示「引擎运行中」（disabled），不能退回「启动引擎」。
  assert.ok(CLIENT_TEXT.includes("(runState === 'live' || runState === 'blocked')"), '引擎按钮缺少受阻分支')
  assert.ok(CLIENT_TEXT.includes('canvasProjectSummary(nodes).blocked'), 'modechip tooltip 缺少受阻计数（需与卡片统计同口径）')
  assert.ok(CLIENT_TEXT.includes("state === 'paused' || state === 'stopped' || state === 'idle' || state === 'done' || state === 'blocked'"),
    'setRunState 必须接受 blocked')
})

test('运行态 done：modechip「已完成」，启停动作保持终态（不把已完成项目打回 paused/live）', () => {
  const done = nextCanvasRunState('done', 'noop')
  assert.equal(done.state, 'done')
  assert.equal(done.changed, false)
  assert.equal(done.modechip.label, '已完成')
  assert.equal(done.modechip.tone, 'done')
  assert.match(done.modechip.title, /质量门禁/)
  for (const action of ['start', 'resume', 'pause', 'stop']) {
    const next = nextCanvasRunState('done', action)
    assert.equal(next.state, 'done', `终态不应被 ${action} 改变`)
    assert.equal(next.changed, false)
    assert.equal(next.modechip.label, '已完成')
  }
})

test('终态项目：画布启停按钮禁用（可见说明），样式与操作兜底都在产物里', () => {
  assert.ok(CLIENT_TEXT.includes("modeChipEl.classList.toggle('done', chip.tone === 'done')"),
    'modechip 未接 done 色档')
  assert.ok(CLIENT_TEXT.includes('.modechip.done{background:var(--accent-soft);color:var(--accent)}'),
    '缺少与总览卡一致的 done chip 样式')
  assert.ok(CLIENT_TEXT.includes('renderEngineStopButtons()'), '暂停/停止未随终态禁用')
  assert.ok(CLIENT_TEXT.includes("button.textContent = '已完成'"), '启动引擎按钮未切换为已完成')
  assert.ok(CLIENT_TEXT.includes("button.title = '项目已完成（质量门禁通过）：无需启动引擎'"))
  assert.ok(CLIENT_TEXT.includes('项目已完成（质量门禁通过），无需再启动、暂停或停止引擎'),
    '终态下 applyRunAction 缺少兜底提示')
})
