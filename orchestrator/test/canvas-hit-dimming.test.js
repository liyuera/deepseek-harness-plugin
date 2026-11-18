/**
 * Task 6e 守卫：真机反馈的三处问题。
 *
 *   1. 项目卡四个按钮「只有边缘可 hover/click」：根因是 macOS Desktop 的窗口拖动区
 *      （Electron `-webkit-app-region:drag`）来自页头 `[data-window-drag]` 行；编排台覆盖层
 *      渲染在 `#root` 的 `.overlayLayer` 里，**窗口区域不按绘制层级裁剪**，页头矩形会继续
 *      吞掉画布顶部按钮的鼠标事件。DSH 0.2.2-rc.1 起要求自定义浮层在可见矩形上声明
 *      `data-window-drag-exclude`；shadow DOM 内的按钮也拿不到 base.css 的全局控件排除。
 *      这里守卫：覆盖层根有 `data-window-drag-exclude`、覆盖层/宿主/浮层/按钮都显式
 *      `-webkit-app-region:no-drag`，且浮层层级高于渐变/视口（真实坐标点击由 Chrome
 *      harness 另外验证，node 测试只守契约）。
 *   2. 空态面板只保留「关闭 ×」，且 × 真的隐藏空态（`emptyHidden`），重新选中/重开恢复。
 *   3. 淡化加强：`.node.dim/.node.rel-dim` 明显比原型 58% 混色更淡；选中自身与
 *      up/down/sib 不受影响（`applyFilter` / reducer 规则）。client.js 的 reducer 是
 *      `src/shared/panel-state.js` 的内联副本，这里再跑一遍行为等价守卫防漂移。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { derivePanelVisibility, PANEL_INITIAL_STATE, reducePanel } from '../src/shared/panel-state.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT_TEXT = readFileSync(join(HERE, '..', 'client.js'), 'utf8')
const SHARED_TEXT = readFileSync(join(HERE, '..', 'src', 'shared', 'panel-state.js'), 'utf8')

/** 取出 client 里某个 ``const NAME = `…` `` 模板字符串的内容（模板内没有反引号）。 */
function templateLiteral (name) {
  const marker = `const ${name} = \``
  const start = CLIENT_TEXT.indexOf(marker)
  assert.notEqual(start, -1, `client.js 里找不到 ${marker}`)
  const bodyStart = start + marker.length
  const bodyEnd = CLIENT_TEXT.indexOf('`', bodyStart)
  assert.notEqual(bodyEnd, -1, `${marker} 没有闭合`)
  return CLIENT_TEXT.slice(bodyStart, bodyEnd)
}

/** 从源码文本里截出 `function <name>(...) { ... }`（只做括号配对，函数体内无裸模板串）。 */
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
  assert.fail(`${signature} 的函数体没有配平`)
}

// ───────────────────────── 1. 命中区域：macOS 窗口拖动区排除 ─────────────────────────

test('overlay root excludes the macOS window drag region and keeps shadows no-drag', () => {
  // 覆盖层根节点：DSH 官方排除机制（ui-web base.css → -webkit-app-region:no-drag）。
  assert.ok(
    CLIENT_TEXT.includes("'data-window-drag-exclude': ''"),
    '覆盖层根必须声明 data-window-drag-exclude，否则页头拖动区会吞掉画布顶部按钮的点击',
  )
  // 三道保险：覆盖层 CSS、宿主 CSS、shadow 宿主/浮层/按钮都显式 no-drag。
  const overlayCss = templateLiteral('OVERLAY_CSS')
  assert.ok(overlayCss.includes('-webkit-app-region:no-drag'), 'OVERLAY_CSS 缺少 -webkit-app-region:no-drag')
  const canvasCss = templateLiteral('PROTOTYPE_CANVAS_CSS')
  assert.ok(canvasCss.includes('-webkit-app-region:no-drag'), 'shadow 画布 CSS 缺少 -webkit-app-region:no-drag')
  const hostRule = canvasCss.slice(canvasCss.indexOf(':host{'), canvasCss.indexOf('*{box-sizing'))
  assert.ok(hostRule.includes('-webkit-app-region:no-drag'), 'shadow :host 必须显式 no-drag')
  const floatRule = /\.float\{[^}]*\}/.exec(canvasCss)
  assert.notEqual(floatRule, null, 'shadow CSS 缺少 .float 规则')
  assert.ok(floatRule[0].includes('-webkit-app-region:no-drag'), '.float 必须显式 no-drag')
  assert.ok(/button\{[^}]*app-region:no-drag/.test(canvasCss), 'shadow button 规则必须显式 no-drag')
})

test('canvas floats stay above the stage gradients and viewport (no center occlusion)', () => {
  const canvasCss = templateLiteral('PROTOTYPE_CANVAS_CSS')
  const floatZ = /\.float\{[^}]*z-index:\s*(\d+)/.exec(canvasCss)
  const stageZ = /\.stage::before,\.stage::after\{[^}]*z-index:\s*(\d+)/.exec(canvasCss)
  assert.notEqual(floatZ, null, '.float 缺少 z-index')
  assert.notEqual(stageZ, null, '.stage::before/::after 缺少 z-index')
  assert.ok(Number(floatZ[1]) > Number(stageZ[1]), `.float z-index(${floatZ[1]}) 必须高于 stage 渐变层(${stageZ[1]})`)
  assert.ok(/\.float\{[^}]*pointer-events:auto/.test(canvasCss), '.float 必须显式 pointer-events:auto')
})

test('project card keeps four interactive tbuttons (no disabled center hit target)', () => {
  const stage = templateLiteral('PROTOTYPE_CANVAS_STAGE')
  for (const action of ['pause', 'stop', 'fit', 'tidy']) {
    const button = new RegExp(`<button[^>]*data-action="${action}"[^>]*>`).exec(stage)
    assert.notEqual(button, null, `项目卡缺少按钮 data-action="${action}"`)
    assert.equal(button[0].includes('disabled'), false, `data-action="${action}" 不应 disabled`)
  }
})

// ───────────────────────── 2. 空态面板：只有关闭，且关闭真的隐藏 ─────────────────────────

test('empty-state panel renders only the close button and closes via emptyHidden', () => {
  // 无选中时不渲染「−」按钮：减号按钮的 JSX 在 `noSelection ? null : h(...)` 分支里。
  const minusIndex = CLIENT_TEXT.indexOf("'data-orch-act': 'collapse'")
  assert.notEqual(minusIndex, -1, '面板缺少 collapse 按钮')
  const beforeMinus = CLIENT_TEXT.slice(Math.max(0, minusIndex - 420), minusIndex)
  assert.ok(beforeMinus.includes('noSelection'), 'collapse 按钮必须只在有选中节点时渲染（noSelection ? null）')
  assert.ok(CLIENT_TEXT.includes("'data-orch-act': 'close'"), '空态必须保留 close 按钮')
  // 可见性统一由 derivePanelVisibilityInlined 派生（无选中看 emptyHidden，有选中看 open/collapsed）。
  const deriveRule = /function derivePanelVisibilityInlined\(state\) \{[\s\S]{0,400}?panelHidden = noSelection[\s\S]{0,160}?emptyHidden === true[\s\S]{0,160}?: \(!state\.open \|\| state\.collapsed\)/.exec(CLIENT_TEXT)
  assert.notEqual(deriveRule, null, 'panelHidden 必须由 emptyHidden / open / collapsed 派生')
  assert.ok(CLIENT_TEXT.includes('const fabVisible = derived.fabVisible'), 'FAB 可见性必须走同一派生规则')
  assert.ok(SHARED_TEXT.includes('export function derivePanelVisibility('), 'shared 缺少 derivePanelVisibility')
  // 关闭动作统一走 close-panel（reducer 置 emptyHidden:true）。
  assert.ok(/case 'close-panel':[\s\S]{0,220}emptyHidden: true/.test(CLIENT_TEXT), 'inline reducer close-panel 必须置 emptyHidden:true')
  assert.ok(/case 'close-panel':[\s\S]{0,220}emptyHidden: true/.test(SHARED_TEXT), 'shared reducer close-panel 必须置 emptyHidden:true')
})

// ───────────────────────── 3. 淡化规则与内联 reducer 防漂移 ─────────────────────────

test('dim rules are clearly stronger than the prototype 58% mix and exclude selection', () => {
  const canvasCss = templateLiteral('PROTOTYPE_CANVAS_CSS')
  const rule = /\.node\.dim,\.node\.rel-dim\{([^}]*)\}/.exec(canvasCss)
  assert.notEqual(rule, null, '缺少 .node.dim/.node.rel-dim 规则')
  const body = rule[1]
  assert.equal(body.includes('58%'), false, '不得保留原型 58% 混色（用户要求更强淡化）')
  assert.ok(/opacity:\s*\.5(0)?\b/.test(body), '淡化 opacity 应为 .5（明显更淡）')
  const mix = /var\(--card\)\s*(\d+)%/.exec(body)
  assert.notEqual(mix, null, '淡化背景必须向 --bg-canvas 混色')
  assert.ok(Number(mix[1]) <= 40, `背景混色 ${mix[1]}% 必须 ≤40%（比原型 58% 更淡）`)
  // 选中/关系高亮不能落进 dim 选择器。
  assert.equal(/\.node\.sel[^{]*\.dim/.test(canvasCss), false, '选中节点不得被 dim 样式覆盖')
  const edge = /\.edge\.dim\{opacity:\s*(\.\d+)\}/.exec(canvasCss)
  assert.notEqual(edge, null, '缺少 .edge.dim 规则')
  assert.ok(Number(edge[1]) <= 0.08, `边淡化 opacity(${edge[1]}) 必须 ≤.08（同步加深）`)
  // 搜索/筛选：选中节点与 up/down/sib 关系节点跳过 dim。
  const applyFilter = extractFunction(CLIENT_TEXT, 'function applyFilter(')
  assert.ok(applyFilter.includes("element.classList.contains('sel')"), 'applyFilter 必须跳过选中节点')
  for (const rel of ['rel-up', 'rel-down', 'rel-sib']) {
    assert.ok(applyFilter.includes(`element.classList.contains('${rel}')`), `applyFilter 必须跳过 ${rel} 关系节点`)
  }
  assert.ok(/classList\.toggle\('dim', active && !ok && !related\)/.test(applyFilter), 'dim 必须排除 related 节点')
})

test('inline panel reducer matches shared reducer behavior (Task 6e empty-state rules)', () => {
  const inlineSource = extractFunction(CLIENT_TEXT, 'function reducePanelInlined(')
    .replace('function reducePanelInlined(', 'function reducePanel(')
  // 内联 reducer 是纯函数，可以直接求值后与 shared 模块逐 action 对比。
  // eslint-disable-next-line no-new-func
  const inlineReduce = new Function(`${inlineSource}\nreturn reducePanel`)()
  const actions = [
    { type: 'open-overlay' },
    { type: 'close-panel' },
    { type: 'select', nodeId: 'n1' },
    { type: 'set-tab', tab: 'detail' },
    { type: 'collapse' },
    { type: 'close-panel' },
    { type: 'open-panel' },
    { type: 'expand' },
    { type: 'deselect' },
    { type: 'toggle-overlay' },
    { type: 'open-overlay' },
    { type: 'collapse' },
  ]
  let shared = PANEL_INITIAL_STATE
  let inline = PANEL_INITIAL_STATE
  for (const action of actions) {
    shared = reducePanel(shared, action)
    inline = inlineReduce(inline, action)
    assert.deepEqual(inline, shared, `内联 reducer 与 shared 在 action ${action.type} 后漂移`)
  }
  // 空态关闭的语义（两处都验证一次，防止只改一边）。
  for (const reduce of [reducePanel, inlineReduce]) {
    const closed = reduce({ ...PANEL_INITIAL_STATE, overlayOpen: true }, { type: 'close-panel' })
    assert.equal(closed.emptyHidden, true, '空态关闭必须置 emptyHidden')
    assert.equal(reduce(closed, { type: 'select', nodeId: 'n1' }).emptyHidden, false, '重新选中节点必须恢复空态面板可见')
  }
})

// ── Task 6e 追加：顶栏「返回对话」移到最右 + 暗色 token + 可见性派生防漂移 ──

test('topbar「返回对话」是最后一个控件（在工具组之后）', () => {
  const stage = templateLiteral('PROTOTYPE_CANVAS_STAGE')
  const start = stage.indexOf('<div class="float topbar-right">')
  assert.notEqual(start, -1, '缺少 topbar-right')
  const end = stage.indexOf('<!-- 左下', start)
  const topbar = stage.slice(start, end)
  const toolgroup = topbar.indexOf('<div class="toolgroup">')
  const exit = topbar.indexOf('<button class="overlay-exit"')
  assert.notEqual(toolgroup, -1, 'topbar 缺少工具组')
  assert.notEqual(exit, -1, 'topbar 缺少返回对话按钮')
  assert.ok(exit > toolgroup, '「返回对话」必须挪到工具组之后（最右）')
  // 返回对话之后不能还有其他控件，只允许收尾标签/空白。
  const tail = topbar.slice(exit)
  assert.ok(/<\/button>\s*<\/div>\s*$/.test(tail), '「返回对话」必须是 topbar-right 的最后一个元素')
  // 其余控件顺序不变：搜索 → 筛选 → 工具组。
  assert.ok(topbar.indexOf('<div class="search">') < topbar.indexOf('<div class="filters"'))
  assert.ok(topbar.indexOf('<div class="filters"') < toolgroup)
})

test('暗色下返回对话 / FAB 使用主题 token（原型暗色块覆盖，无硬编码浅色）', () => {
  const canvasCss = templateLiteral('PROTOTYPE_CANVAS_CSS')
  const overlayCss = templateLiteral('OVERLAY_CSS')
  const exitRule = /\.overlay-exit\{([^}]*)\}/.exec(canvasCss)
  assert.notEqual(exitRule, null, '缺少 .overlay-exit 规则')
  for (const token of ['var(--card)', 'var(--border)', 'var(--text-2)']) {
    assert.ok(exitRule[1].includes(token), `.overlay-exit 必须用主题 token ${token}`)
  }
  assert.equal(/#fff|#ffffff|rgba\(255,\s*255,\s*255/i.test(exitRule[1]), false, '.overlay-exit 不得硬编码浅色')
  const darkBlock = /:host\(\[data-theme="dark"\]\)\{([\s\S]*?)\n\}/.exec(canvasCss)
  assert.notEqual(darkBlock, null, '缺少 shadow 暗色色板')
  for (const token of ['--card:', '--border:', '--text-2:', '--bg-canvas:']) {
    assert.ok(darkBlock[1].includes(token), `暗色色板缺少 ${token}`)
  }
  const fabRule = /\.orch-fab\{([^}]*)\}/.exec(overlayCss)
  assert.notEqual(fabRule, null, '缺少 .orch-fab 规则')
  for (const token of ['var(--orch-surface)', 'var(--orch-border)', 'var(--orch-accent)']) {
    assert.ok(fabRule[1].includes(token), `.orch-fab 必须用主题 token ${token}`)
  }
  for (const token of ['--orch-surface:', '--orch-border:', '--orch-accent:']) {
    assert.ok(overlayCss.includes(token), `OVERLAY_CSS 缺少 ${token} 映射`)
  }
  // FAB 位置契约（用户要求 right16/bottom70）。
  assert.ok(/\.orch-fab\{[^}]*right:16px[^}]*bottom:70px/.test(overlayCss), 'FAB 必须 right:16px / bottom:70px')
})

test('inline visibility derivation matches shared derivePanelVisibility', () => {
  const inlineSource = extractFunction(CLIENT_TEXT, 'function derivePanelVisibilityInlined(')
    .replace('function derivePanelVisibilityInlined(', 'function derivePanelVisibility(')
  // eslint-disable-next-line no-new-func
  const inlineDerive = new Function(`${inlineSource}\nreturn derivePanelVisibility`)()
  const states = [
    PANEL_INITIAL_STATE,
    { ...PANEL_INITIAL_STATE, overlayOpen: true },
    { ...PANEL_INITIAL_STATE, overlayOpen: true, emptyHidden: true },
    { ...PANEL_INITIAL_STATE, overlayOpen: true, selectedNodeId: 'n1', open: true },
    { ...PANEL_INITIAL_STATE, overlayOpen: true, selectedNodeId: 'n1', open: true, collapsed: true },
    { ...PANEL_INITIAL_STATE, overlayOpen: true, selectedNodeId: 'n1', open: false },
    { ...PANEL_INITIAL_STATE, overlayOpen: false, selectedNodeId: 'n1', open: false },
  ]
  for (const state of states) {
    assert.deepEqual(inlineDerive(state), derivePanelVisibility(state), `内联派生与 shared 漂移：${JSON.stringify(state)}`)
  }
})
