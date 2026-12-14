/**
 * Task 6c：原型画布「视觉 + 可点行为」对齐守卫。
 *
 * 用户反馈（2026-11-18）：图例/项目卡/topbar 与原型不匹配、控件看起来可点却没效果、
 * 卡片选中态不对。本轮的原则是**直接取原型标记**（不照截图手抄），所以这里把
 * `docs/superpowers/mocks/orchestrator-ui.html` 与 `client.js` 的 shadow stage 做逐块比对：
 *
 *   - 图例：`<div class="float legend">` 整块 markup 与原型逐字一致（顺序/符号/线型样式）；
 *   - 项目卡：`line3` 四个 `tbtn` 与原型一致，且暂停/停止**不是** disabled（点击给 overlay-notice）；
 *   - topbar：原型 5 个工具按钮顺序一致，「刷新」是唯一追加的 P1 按钮；
 *   - 快捷键浮层 / 右键菜单 / overlay-notice：原型标记原样搬入；
 *   - 卡片 class / data-* / 动作行可见性：`canvasCardPresentation` 纯函数（构建时内联）；
 *   - 叶子指标：`canvasLeafMetricItems` 的顺序与「尝试」warn 档。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  canvasCardPresentation,
  canvasLeafMetricItems,
} from '../src/shared/canvas-data.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT_TEXT = readFileSync(join(HERE, '..', 'client.js'), 'utf8')
const PROTOTYPE_TEXT = readFileSync(join(HERE, '..', '..', 'docs', 'superpowers', 'mocks', 'orchestrator-ui.html'), 'utf8')

/** 归一化空白，让「复制原型标记」只受缩进影响。 */
const norm = (value) => value.replace(/\s+/g, ' ').trim()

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

/** 从 `text` 里切出 `startMarker` 之后、第一个 `</div>` 为止的块（这些块内没有嵌套 div）。 */
function blockAt (text, startMarker) {
  const start = text.indexOf(startMarker)
  assert.notEqual(start, -1, `缺少 ${startMarker}`)
  const end = text.indexOf('</div>', start)
  assert.notEqual(end, -1, `${startMarker} 缺少收尾 </div>`)
  return text.slice(start, end + '</div>'.length)
}

const prototypeBlock = (startMarker) => blockAt(PROTOTYPE_TEXT, startMarker)
const stageBlock = (startMarker) => blockAt(STAGE, startMarker)

const STAGE = clientTemplate('PROTOTYPE_CANVAS_STAGE')

test('图例整块 markup 与原型逐字一致（运行中/就绪/完成/过期/受阻 | 上游/下游/兄弟）', () => {
  const protoLegend = prototypeBlock('<div class="float legend">')
  const stageLegend = stageBlock('<div class="float legend">')
  assert.equal(norm(stageLegend), norm(protoLegend), '图例必须直接取原型标记（顺序/符号/线型一致）')
  // 逐项文本顺序 = 原型。
  const labels = [...stageLegend.matchAll(/<span[^>]*>(?:<i[^>]*><\/i>)?([^<]+)<\/span>/g)].map((match) => match[1].trim())
  assert.deepEqual(labels, ['运行中', '就绪', '完成', '过期', '受阻', '待人工', '停滞', '|', '上游', '下游', '兄弟'])
})

test('项目卡 line3 = 原型 4 按钮 + 引擎启动入口；暂停/停止可点且切换 modechip + 可见 toast', () => {
  const protoLine3 = prototypeBlock('<div class="line3">')
  const stageLine3 = stageBlock('<div class="line3">')
  // P3-14 补漏：画布项目卡追加「启动引擎 / 继续」按钮（否则 UI 无法启动引擎）。
  assert.ok(stageLine3.includes('id="engineRunBtn"'), '项目卡缺少引擎启动按钮')
  assert.ok(/id="engineRunBtn"[^>]*data-action="start"/.test(stageLine3), '启动按钮默认动作应为 start')
  const stageWithoutEngineBtn = stageLine3.replace(/<button class="tbtn" id="engineRunBtn"[^>]*>[^<]*<\/button>/, '')
  assert.equal(norm(stageWithoutEngineBtn), norm(protoLine3), '除引擎启动入口外，按钮组必须直接取原型标记')
  assert.equal(/data-action="pause"[^>]*disabled/.test(stageLine3), false, '暂停不能是 disabled 静默占位')
  assert.equal(/data-action="stop"[^>]*disabled/.test(stageLine3), false, '停止不能是 disabled 静默占位')
  // 点击反馈入口：引擎回调 → React toast（Task 6d）；shadow 内 overlay-notice 只作兜底。
  assert.ok(STAGE.includes('id="overlayNotice"'), '缺少原型 overlay-notice 元素')
  assert.ok(STAGE.includes('id="modeChip"'), '项目卡缺少 modechip（暂停/停止的可见状态）')
  assert.ok(STAGE.includes('<span class="live"></span>只读'), 'modechip 基线文案应为「只读」')
  assert.ok(CLIENT_TEXT.includes('applyRunAction(action)'), '暂停/停止必须走运行态状态机')
  assert.ok(CLIENT_TEXT.includes('renderModeChip()'), '暂停/停止必须更新 modechip')
  assert.ok(CLIENT_TEXT.includes('nextCanvasRunState(runState, action)'), '暂停/停止必须用 shared 状态机')
  assert.ok(STAGE.includes('id="shortcutBtn"'), '项目卡缺少原型「?」快捷键按钮')
})

test('topbar：原型 5 个工具按钮顺序一致，只追加 P1「刷新」', () => {
  const protoStart = PROTOTYPE_TEXT.indexOf('<div class="toolgroup">')
  const protoEnd = PROTOTYPE_TEXT.indexOf('</div>', protoStart)
  const protoButtons = [...PROTOTYPE_TEXT.slice(protoStart, protoEnd).matchAll(/id="([A-Za-z0-9]+)"/g)].map((match) => match[1])
  const stageStart = STAGE.indexOf('<div class="toolgroup">')
  const stageEnd = STAGE.indexOf('</div>', stageStart)
  const stageButtons = [...STAGE.slice(stageStart, stageEnd).matchAll(/id="([A-Za-z0-9]+)"/g)].map((match) => match[1])
  assert.deepEqual(protoButtons, ['gridBtn', 'depBtn', 'collapseAllBtn', 'expandAllBtn', 'themeBtn'])
  assert.deepEqual(stageButtons, [...protoButtons, 'refreshBtn'], '工具组必须保持原型顺序，只追加刷新')
  // 原型的搜索 / 筛选 / 返回对话也必须原样保留。
  for (const required of ['id="search"', 'id="filters"', 'placeholder="搜索节点…（⏎ 定位）"']) {
    assert.ok(STAGE.includes(required), `topbar 缺少原型结构：${required}`)
  }
})

test('快捷键浮层与右键菜单标记来自原型（行文案 / 六态演示 / 菜单项）', () => {
  // Task 7 修复轮：帮助浮层文案改走 i18n（`data-i18n` 标记），按可见文本与原型逐行一致；
  // 允许新增行（如「聚焦卡片上打开菜单」），原型行必须按序全部保留。
  const rowText = (html) => norm(html.replace(/<[^>]+>/g, ' '))
  const protoShortcutRows = [...PROTOTYPE_TEXT.matchAll(/<div class="sc-row">([\s\S]*?)<\/div>/g)].map((match) => rowText(match[1]))
  const stageShortcutRows = [...STAGE.matchAll(/<div class="sc-row">([\s\S]*?)<\/div>/g)].map((match) => rowText(match[1]))
  assert.ok(protoShortcutRows.length >= 10, '原型快捷键行解析失败')
  let cursor = 0
  for (const row of protoShortcutRows) {
    const index = stageShortcutRows.indexOf(row, cursor)
    assert.notEqual(index, -1, `快捷键浮层缺少原型行（或顺序变化/文案漂移）：${row}`)
    cursor = index + 1
  }
  const protoCaps = [...PROTOTYPE_TEXT.matchAll(/<span class="cap">([^<]+)<\/span>/g)].map((match) => match[1])
  const stageCaps = [...STAGE.matchAll(/<span class="cap"[^>]*>([^<]+)<\/span>/g)].map((match) => match[1])
  assert.deepEqual(stageCaps, protoCaps)
  assert.deepEqual(protoCaps, ['默认', '悬停', '按下', '禁用', '加载', '聚焦'], '原型六态演示必须是 6 张卡')

  assert.ok(STAGE.includes('id="ctxMenu"') && STAGE.includes('class="menu"'), '缺少原型右键菜单容器')
  const menuSource = CLIENT_TEXT.slice(CLIENT_TEXT.indexOf('function nodeMenu('), CLIENT_TEXT.indexOf('function showShortcuts('))
  for (const label of ['对话', '详情', '居中此节点', '折叠子树', '展开子树', '重置位置', '适应画面', '居中选中节点', '整理布局', '隐藏关联线', '显示关联线', '隐藏网格', '显示网格']) {
    assert.ok(menuSource.includes(label), `右键菜单缺少原型项：${label}`)
  }
  // 点击委托必须挂在 shadowRoot（render() 重建卡片后监听不能丢）。
  assert.ok(CLIENT_TEXT.includes('root.addEventListener(\'click\', onRootClick)'), '点击委托必须挂在 shadowRoot 上')
  assert.ok(CLIENT_TEXT.includes("root.addEventListener('keydown', onRootKeyDown)"), '键盘监听必须挂在 shadowRoot 上')
})

test('shadow CSS 模板完整（没被注释里的反引号截断）且包含新增浮层样式', () => {
  const css = clientTemplate('PROTOTYPE_CANVAS_CSS')
  // 尾块必须存在：模板若在注释处被反引号截断，这些规则会静默丢失（曾导致图例/浮层样式缺失）。
  for (const tail of [
    '@media (prefers-reduced-motion:reduce)',
    '.overlay-notice.show{',
    '.shortcuts{position:fixed',
    '.menu{position:fixed',
    '.legend .ln-sib{',
    '.minimap{',
  ]) {
    assert.ok(css.includes(tail), `shadow CSS 缺少规则：${tail}`)
  }
  // 模板内部不能出现反引号（否则 client.js 会在运行期变成 tagged template 表达式）。
  assert.equal(/`/.test(css), false, 'PROTOTYPE_CANVAS_CSS 模板内不能出现反引号')
  assert.equal(/`/.test(STAGE), false, 'PROTOTYPE_CANVAS_STAGE 模板内不能出现反引号')
  // 浮层样式与原型一致（原型 v0.4 的 z-index/圆角/背景）。
  for (const declaration of ['z-index:90', 'z-index:95', '.sc-card{', 'kbd{', '.demo-card.loading', '.overlay-notice{']) {
    assert.ok(css.includes(declaration), `shadow CSS 缺少原型浮层声明：${declaration}`)
  }
})

test('卡片 class / data-* / 动作行映射与原型 disabled/loading 分支一致', () => {
  const cases = [
    { node: { status: 'running' }, expected: { statusClass: 'running', dataStatus: 'running', dataState: 'default', isDisabled: false, isLoading: false, showActions: true } },
    { node: { status: 'draft' }, expected: { statusClass: 'draft', dataStatus: 'draft', dataState: 'default', showActions: true } },
    { node: { status: 'draft', disabled: true }, expected: { statusClass: 'disabled', dataStatus: 'disabled', dataState: 'disabled', isDisabled: true, isLoading: false, showActions: false } },
    { node: { status: 'running', loading: true }, expected: { statusClass: 'loading', dataStatus: 'loading', dataState: 'loading', isDisabled: false, isLoading: true, showActions: false } },
    { node: {}, expected: { statusClass: 'draft', dataStatus: 'draft', dataState: 'default' } },
    { node: null, expected: { statusClass: 'draft', dataStatus: 'draft', dataState: 'default', showActions: true } },
  ]
  for (const { node, expected } of cases) {
    assert.deepEqual(canvasCardPresentation(node), { ...canvasCardPresentation(node), ...expected })
  }
  // 渲染层必须用映射（不能再直接拼 `s-${status}`）+ 选中态保留 loading/disabled 的 data-state。
  assert.ok(CLIENT_TEXT.includes('canvasCardPresentation(node)'), 'nodeHTML 必须走 canvasCardPresentation')
  const styleBlock = CLIENT_TEXT.slice(CLIENT_TEXT.indexOf('function renderSelection('))
  assert.ok(styleBlock.includes("element.classList.contains('is-loading')"), 'renderSelection 未保留 loading data-state')
})

test('叶子指标顺序与「尝试」warn 档符合原型 leafMetrics', () => {
  assert.deepEqual(canvasLeafMetricItems({ acc: 3, files: 2, attempts: '1/2' }, 1), [
    { label: '验收', value: 3, tone: '' },
    { label: '文件', value: 2, tone: '' },
    { label: '上游', value: 1, tone: '' },
    { label: '尝试', value: '1/2', tone: 'warn' },
  ])
  // files:0 不渲染；attempts 以 0 开头不再 warn（原型 startsWith('0') 判据）。
  assert.deepEqual(canvasLeafMetricItems({ acc: 0, files: 0, attempts: '0/2' }, 0), [
    { label: '验收', value: 0, tone: '' },
    { label: '尝试', value: '0/2', tone: '' },
  ])
  assert.deepEqual(canvasLeafMetricItems({ attempts: '' }, 2), [{ label: '上游', value: 2, tone: '' }])
  assert.deepEqual(canvasLeafMetricItems(null, 0), [])
  // v0.5：停滞与最近失败原因进入叶子指标（停滞 warn / 上次失败 err）。
  assert.deepEqual(canvasLeafMetricItems({ attempts: '2/4', stalled: true, lastFail: '验收 2 项未过' }, 0), [
    { label: '尝试', value: '2/4', tone: 'warn' },
    { label: '停滞', value: '20m', tone: 'warn' },
    { label: '上次', value: '验收 2 项未过', tone: 'err' },
  ])
})

test('进入画布首屏：可见树在可用区内水平 + 垂直居中（面板打开时避开面板）', () => {
  const initial = CLIENT_TEXT.slice(CLIENT_TEXT.indexOf('function initialView()'), CLIENT_TEXT.indexOf('function centerOn('))
  assert.ok(initial.includes('const k = ZOOM_MIN'), '进入画布必须先缩到 45%（最小缩放）')
  assert.ok(initial.includes('const areaW = Math.max(240, rect.width - (panelVisible ? 430 : 0))'),
    '可用宽度必须扣除右侧面板')
  assert.ok(initial.includes('view.x = areaW / 2 - (bounds.minX + contentW / 2) * k'),
    '水平方向必须按整棵可见树居中')
  assert.ok(initial.includes('view.y = rect.height / 2 - (bounds.minY + contentH / 2) * k'),
    '垂直方向必须按整棵可见树居中')
  assert.equal(initial.includes('view.x = 24 - bounds.minX * k'), false, '首屏不能再固定左缘')
  // 首屏算居中前必须已经知道面板是否可见（否则会把收起的面板宽度也算掉）。
  const panelInit = CLIENT_TEXT.indexOf('if (opts.panelVisible !== undefined) setPanelVisible(opts.panelVisible)')
  const dataInit = CLIENT_TEXT.indexOf('setData(opts.data)')
  assert.ok(panelInit !== -1 && dataInit !== -1 && panelInit < dataInit, '面板可见性必须先于 setData 同步')
})

test('用户 2026-12-06：最小缩放 45%，节点内容不随缩放隐藏', () => {
  assert.ok(CLIENT_TEXT.includes('const ZOOM_MIN = 0.45'), '最小缩放必须是 45%')
  assert.ok(CLIENT_TEXT.includes('Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, view.k * factor))'), '滚轮缩放必须夹到新的最小值')
  assert.ok(CLIENT_TEXT.includes('Math.min(1.05, Math.max(ZOOM_MIN, '), '适应画面也必须夹到 45%')
  // 低缩放精简档（<50%）整体取消：intent/meta/metrics/progress 与徽标文案在任何缩放下都可见。
  assert.equal(CLIENT_TEXT.includes('data-zoom-tier'), false, '不得再按缩放隐藏节点内容')
  assert.equal(/view\.k < 0\.5/.test(CLIENT_TEXT), false, '不得再按 50% 切精简档')
  assert.ok(CLIENT_TEXT.includes('.node .intent{'), '节点正文样式必须保留')
  assert.ok(CLIENT_TEXT.includes('.node .metrics{'), '节点指标样式必须保留')
})
