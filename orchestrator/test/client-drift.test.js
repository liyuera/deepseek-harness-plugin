/**
 * client 内联副本 ↔ shared 模块的「防漂移」测试 + 画布复用原型的结构守卫（P1 Task 6b）。
 *
 * `orchestrator/client.js` 跑在 DSH 的浏览器模块加载器里，拿不到仓库相对 import：
 *   - 画布数据适配（`src/shared/canvas-data.js`）在 client 里有一份**逐字内联副本**
 *     （同名函数、只差缩进）；本测试归一化空白后逐函数比对，任一边单独改动都会失败；
 *   - 画布样式/标记/脚本直接复用原型 v0.4（`docs/superpowers/mocks/orchestrator-ui.html`），
 *     这里守卫「确实搬进来了」并且「没有退回自绘画布 / 没有图层提升（will-change）」。
 *
 * 若确实要改适配规则：先改 `src/shared/canvas-data.js`，再同步 client 内联副本，
 * 然后跑 `node --test test/*.test.js`。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT_PATH = join(HERE, '..', 'client.js')
const SHARED_PATH = join(HERE, '..', 'src', 'shared', 'canvas-data.js')

const CLIENT_TEXT = readFileSync(CLIENT_PATH, 'utf8')
const SHARED_TEXT = readFileSync(SHARED_PATH, 'utf8')

/** 画布适配函数清单（shared 导出 ↔ client 内联同名副本）。 */
const ADAPTER_FUNCTIONS = Object.freeze([
  'canvasStatusOf',
  'canvasStatusText',
  'canvasExecutorLabel',
  'canvasCardPresentation',
  'canvasLeafMetricItems',
  'canvasBadgesFor',
  'adaptCanvasNodes',
  'canvasProjectSummary',
  'adaptCanvasGraph',
])

/**
 * 从源码文本里截出 `function <name>(...) { ... }` 的完整声明（含签名与函数体）。
 * 只做括号配对；适配函数体内没有字符串字面量/模板字符串，不会误判。
 *
 * @param {string} text 源码文本
 * @param {string} signature 例如 `'function canvasStatusOf('`
 * @returns {string} 从 `function` 到函数体收尾 `}` 的完整文本
 */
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
  let end = null
  for (let index = openBrace; index < text.length; index += 1) {
    const char = text[index]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        end = index
        break
      }
    }
  }
  assert.notEqual(end, null, `${signature} 的函数体括号没有配平`)
  return text.slice(start, end + 1)
}

/** 归一化空白后比对（两边只允许缩进不同）。 */
function normalizedPair (name) {
  const shared = extractFunction(SHARED_TEXT, `function ${name}(`).replace(/^export\s+/, '')
  const inline = extractFunction(CLIENT_TEXT, `function ${name}(`)
  return {
    sharedNormalized: shared.replace(/\s+/g, ' ').trim(),
    inlineNormalized: inline.replace(/\s+/g, ' ').trim(),
  }
}

/** 取出 client 里某个 ``const NAME = `…` `` 模板字符串的内容。 */
function templateLiteral (name) {
  const marker = `const ${name} = \``
  const start = CLIENT_TEXT.indexOf(marker)
  assert.notEqual(start, -1, `client.js 里找不到 ${marker}`)
  const bodyStart = start + marker.length
  // 模板内容里没有反引号：直接找下一个反引号即可。
  const bodyEnd = CLIENT_TEXT.indexOf('`', bodyStart)
  assert.notEqual(bodyEnd, -1, `${marker} 没有闭合`)
  return CLIENT_TEXT.slice(bodyStart, bodyEnd)
}

for (const name of ADAPTER_FUNCTIONS) {
  test(`client inlined ${name} matches shared canvas-data verbatim`, () => {
    const { sharedNormalized, inlineNormalized } = normalizedPair(name)
    assert.equal(
      inlineNormalized,
      sharedNormalized,
      `client.js 的 ${name} 与 src/shared/canvas-data.js 已漂移；请以 shared 为准同步内联副本`,
    )
  })
}

test('adapter functions are declared exactly once in client (no second/Inlined copy)', () => {
  for (const name of ADAPTER_FUNCTIONS) {
    const occurrences = CLIENT_TEXT.split(`function ${name}(`).length - 1
    assert.equal(occurrences, 1, `client.js 里 ${name} 应恰好定义一次，实际 ${occurrences} 次`)
    assert.equal(
      new RegExp(`function\\s+${name}Inlined\\s*\\(`).test(CLIENT_TEXT),
      false,
      `client.js 里不应再有 ${name}Inlined 变体`,
    )
  }
})

test('old self-drawn canvas is gone (no CanvasStage/CanvasCard/orch-canvas node rendering)', () => {
  for (const removed of [
    'function CanvasStage(',
    'function CanvasCard(',
    'function layoutGraphInlined(',
    'function canvasAnchors(',
    'function canvasCurve(',
  ]) {
    assert.equal(CLIENT_TEXT.includes(removed), false, `client.js 仍残留旧画布实现：${removed}`)
  }
  assert.equal(CLIENT_TEXT.includes('className: \'orch-canvas\''), false, '旧 React 画布舞台仍在渲染')
})

test('shadow canvas CSS is the prototype stage and keeps text crisp at any zoom', () => {
  const css = templateLiteral('PROTOTYPE_CANVAS_CSS')
  // 注释里会解释「为什么不用 will-change」，守卫只看真正的声明。
  const declarations = css.replace(/\/\*[\s\S]*?\*\//g, '')
  // 原型 token / stage 结构确实搬进来了。
  assert.ok(declarations.includes('--bg-canvas'), '缺少原型 token')
  assert.ok(declarations.includes('#world{'), '缺少原型 #world 规则')
  assert.ok(declarations.includes('transform-origin:0 0'), '#world 必须保持原型 transform-origin:0 0')
  assert.ok(declarations.includes(':host([data-theme="dark"])'), '深色主题选择器必须改成 :host([data-theme="dark"])')
  // 放大模糊根因：任何图层提升都会让 #world 按 100% 栅格化后整体 scale。
  for (const forbidden of ['will-change', 'translateZ', 'translate3d', 'backface-visibility']) {
    assert.equal(declarations.includes(forbidden), false, `shadow 画布 CSS 不得包含 ${forbidden}`)
  }
  // 面板样式由 light DOM 的 React 层负责，shadow 里不应再有第二套。
  for (const forbidden of ['.chatpanel', '.chatfab', '.cp-head', '.cp-body']) {
    assert.equal(declarations.includes(forbidden), false, `shadow 画布 CSS 不应包含面板样式 ${forbidden}`)
  }
})

test('shadow stage markup reuses the prototype structure', () => {
  const stage = templateLiteral('PROTOTYPE_CANVAS_STAGE')
  for (const required of [
    'id="viewport"',
    'id="world"',
    'id="worldInside"',
    'id="edges"',
    'id="orchHumanBanner"',
    'id="nodes"',
    'class="float project-card"',
    'class="float topbar-right"',
    'id="search"',
    'id="filters"',
    'id="minimap"',
    'class="float legend"',
    'class="float zoombar"',
    'class="float hint"',
    'data-action="close-overlay"',
    // Task 6c：原型可点的浮层也要搬进来（右键菜单 / 快捷键浮层 / overlay 提示）。
    'id="ctxMenu"',
    'id="shortcuts"',
    'id="scClose"',
    'id="shortcutBtn"',
    'id="overlayNotice"',
  ]) {
    assert.ok(stage.includes(required), `shadow stage 缺少原型结构：${required}`)
  }
  // 面板 / FAB / 原型 mock 面板不进 shadow（Task 5 的 React 层负责）。
  for (const forbidden of ['chatpanel', 'chatfab', 'native-mock']) {
    assert.equal(stage.includes(forbidden), false, `shadow stage 不应包含 ${forbidden}`)
  }
})

test('canvas engine is mounted through a shadow root', () => {
  assert.ok(CLIENT_TEXT.includes('attachShadow({ mode: \'open\' })'), '画布必须挂到 attachShadow 的 shadow root')
  assert.ok(CLIENT_TEXT.includes('function createPrototypeCanvas('), '缺少原型画布引擎')
  assert.ok(CLIENT_TEXT.includes('function PrototypeCanvasSurface('), '缺少画布宿主组件')
  assert.ok(CLIENT_TEXT.includes('adaptCanvasGraph({ project: canvasProject, nodes: canvasNodes, edges: canvasEdges, execution: data.execution })'),
    '画布数据必须经 adaptCanvasGraph 适配成原型节点形状（含执行面）')
})
