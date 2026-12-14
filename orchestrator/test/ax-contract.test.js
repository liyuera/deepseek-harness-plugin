/**
 * P1 Task 7：详情 tab / AX 树语义 / DX API / i18n 的契约测试。
 *
 * 覆盖四块（计划 Task 7 + spec §11.10 / §11.16 / §11.17）：
 *   1. AX 纯函数（`src/shared/ax.js`）：roving focus 顺序、treeitem ARIA、依赖替代文本；
 *   2. 详情模型（`src/shared/detail.js`）：概览/意图/验收/写范围/依赖/会话前缀/attempt 占位/审批占位；
 *   3. i18n（`src/shared/i18n.js`）：zh/en key 集一致 + client 内联 JSON 字典与 shared 全等；
 *   4. DX API（`src/shared/dx.js`）：0.1.0 形状 / select / getPanel / measure / theme；
 *   5. client 源码守卫：树语义属性、roving tabindex、方向键、aria-live、详情渲染、
 *      `window.orchestratorUI` 注册、shared ↔ 产物内联块防漂移。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import {
  nextFocusId,
  ariaForNode,
  annotationFor,
  isInteractiveKeyTarget,
  treeKeyIntent,
  nextMenuIndex,
  focusRestorePlan,
} from '../src/shared/ax.js'
import {
  buildDetailModel,
  dependencyEdgesOf,
  locateRequirementTarget,
} from '../src/shared/detail.js'
import {
  ORCH_DICT_EN,
  ORCH_DICT_ZH,
  ORCH_LOCALE_NS,
} from '../src/shared/i18n.js'
import {
  ORCHESTRATOR_UI_VERSION,
  createOrchestratorUI,
} from '../src/shared/dx.js'
import {
  MAX_PLAN_ATTACHMENTS,
  MAX_PLAN_ATTACHMENT_BYTES,
  MAX_PLAN_ATTACHMENT_TOTAL_BYTES,
} from '../src/host/routes.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const CLIENT_TEXT = readFileSync(join(ROOT, 'client.js'), 'utf8')
const SHARED = {
  ax: readFileSync(join(ROOT, 'src', 'shared', 'ax.js'), 'utf8'),
  detail: readFileSync(join(ROOT, 'src', 'shared', 'detail.js'), 'utf8'),
  dx: readFileSync(join(ROOT, 'src', 'shared', 'dx.js'), 'utf8'),
}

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

/** 从源码里截出 `function <name>(...) { ... }`（括号配对；这些函数体内没有模板字符串）。 */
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
  assert.equal(depth, 0, `${signature} 的参数括号没有配平`)
  const openBrace = text.indexOf('{', cursor)
  depth = 0
  for (let index = openBrace; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1
    else if (text[index] === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  assert.fail(`${signature} 的函数体括号没有配平`)
}

const normalize = (text) => text.replace(/\s+/g, ' ').trim()

// ───────────────────────── 1. AX 纯函数（计划 Task 7 Step 1）─────────────────────────

test('roving focus follows tree order and wraps (ArrowDown/Up/Home/End)', () => {
  const order = ['p', 'a', 'b', 'a1']
  assert.equal(nextFocusId('a', 'ArrowDown', order), 'b')
  assert.equal(nextFocusId('a1', 'ArrowDown', order), 'p', '最后一个节点 ArrowDown 回到树首')
  assert.equal(nextFocusId('p', 'ArrowUp', order), 'a1', '第一个节点 ArrowUp 回到树尾')
  assert.equal(nextFocusId('a', 'Home', order), 'p')
  assert.equal(nextFocusId('a', 'End', order), 'a1')
  assert.equal(nextFocusId('missing', 'ArrowDown', order), 'p', '当前 id 不在可视树时从树首开始')
  assert.equal(nextFocusId('a', 'ArrowLeft', order), 'a', 'ArrowLeft/Right 折叠逻辑在引擎内，纯函数保持原地')
  assert.equal(nextFocusId('a', 'ArrowDown', []), undefined, '空树没有下一个焦点')
})

test('ariaForNode carries treeitem level, expanded and selection', () => {
  const node = { id: 'a', kind: 'phase', collapsed: false, children: ['a1'] }
  assert.deepEqual(ariaForNode(node, false), {
    role: 'treeitem',
    tabindex: -1,
    'aria-level': 2,
    'aria-expanded': true,
    'aria-selected': false,
  })
  // 叶子不输出 aria-expanded（undefined 不是合法属性值）。
  assert.equal(ariaForNode({ id: 'l', kind: 'feature', collapsed: false }, true)['aria-expanded'], undefined)
  assert.equal(ariaForNode({ id: 'l', kind: 'feature' }, true)['aria-selected'], true)
  assert.equal(ariaForNode({ id: 'l' }, false)['tabindex'], -1)
  assert.equal(ariaForNode({ id: 'l' }, true)['tabindex'], 0, '选中节点是 roving 的 0')
  assert.equal(ariaForNode({ id: 'l' }, false, 4)['aria-level'], 4, 'aria-level 从调用方传入（根=1）')
  // 折叠容器 → aria-expanded=false。
  assert.equal(ariaForNode({ id: 'c', children: ['x'], collapsed: true }, false)['aria-expanded'], false)
})

test('annotationFor gives an edge alternative text (and accepts a translator)', () => {
  const edges = [{ from: 'a1', to: 'b1', type: 'depends' }]
  assert.match(annotationFor({ id: 'a1' }, edges), /下游/)
  assert.match(annotationFor({ id: 'b1' }, edges), /上游/)
  assert.equal(annotationFor({ id: 'x' }, []), '无依赖')
  assert.equal(annotationFor({ id: 'x' }, [{ from: 'x', to: 'y', type: 'parent' }]), '无依赖', '只认 depends 边')
  // client 传 t()：走 i18n 字典。
  const t = key => ORCH_DICT_EN[key]
  assert.equal(annotationFor({ id: 'a1' }, edges, t), 'Has downstream dependencies')
  assert.equal(annotationFor({ id: 'x' }, [], t), 'No dependencies')
})

// ───────────────────────── 2. 详情 tab 模型 ─────────────────────────

const DETAIL_NODES = [
  { id: 'p', name: '项目', kind: 'project', status: 'running', parentId: null, createdAt: 1700000000000 },
  { id: 'a', name: '阶段 A', kind: 'phase', status: 'ready', parentId: 'p', system: true },
  {
    id: 'l',
    name: '登录接口',
    kind: 'api',
    status: 'running',
    parentId: 'a',
    executor: 'worker',
    intent: '实现登录接口',
    acceptance: ['契约字段一致', '错误码覆盖'],
    scope: ['src/server/auth.ts', 'test/auth.test.ts'],
    createdAt: 1700000001000,
    chatSessionId: '5f4dcc3b5aa765d61d8327deb882cf99',
    chatParentSessionId: 'parent-session-1234567890',
    chatSandboxPinned: true,
  },
]
const DETAIL_EDGES = [
  { from: 'l', to: 'b', type: 'depends' },
  { from: 'd', to: 'l', type: 'depends' },
  { from: 'l', to: 'b', type: 'parent' },
]

test('detail model：概览字段（name/kind/status/executor/level/system/createdAt）', () => {
  const model = buildDetailModel(DETAIL_NODES[2], {
    nodes: DETAIL_NODES,
    edges: DETAIL_EDGES,
    driverId: 'driver-session-abcdefghij',
  })
  assert.equal(model.name, '登录接口')
  assert.equal(model.kind, 'api')
  assert.equal(model.status, 'running')
  assert.equal(model.executor, 'worker')
  assert.equal(model.level, 3, '父链 project → phase → node = 3')
  assert.equal(model.system, false)
  assert.equal(model.createdAt, 1700000001000)
  // 没有 executor 时不伪造 worker（P1 详情显示「未指定」由 UI 走字典）。
  const noExecutor = buildDetailModel({ id: 'x', name: 'x', kind: 'api', status: 'draft' }, { nodes: [] })
  assert.equal(noExecutor.executor, '')
  assert.equal(noExecutor.level, 1)
  assert.equal(noExecutor.system, false)
  assert.equal(noExecutor.createdAt, null)
})

test('detail model：意图 / 验收标准 ✓— / 写范围 code 列表', () => {
  const model = buildDetailModel(DETAIL_NODES[2], { nodes: DETAIL_NODES, edges: DETAIL_EDGES })
  assert.equal(model.intent, '实现登录接口')
  assert.deepEqual(model.acceptance, [
    { text: '契约字段一致', done: false },
    { text: '错误码覆盖', done: false },
  ])
  assert.deepEqual(model.scope, ['src/server/auth.ts', 'test/auth.test.ts'])
  // 空列表给稳定形状（UI 显示空态文案）。
  const empty = buildDetailModel({ id: 'n', name: 'n', kind: 'api', status: 'draft' }, { nodes: [] })
  assert.deepEqual(empty.acceptance, [])
  assert.deepEqual(empty.scope, [])
  assert.equal(empty.intent, '')
  assert.equal(buildDetailModel(null), null)
})

test('detail model：依赖 = depends 边的上游/下游（含 from/to，忽略其它类型）', () => {
  const model = buildDetailModel(DETAIL_NODES[2], { nodes: DETAIL_NODES, edges: DETAIL_EDGES })
  assert.deepEqual(model.dependencies.upstream, [{ id: 'd', name: 'd' }])
  assert.deepEqual(model.dependencies.downstream, [{ id: 'b', name: 'b' }])
  const direct = dependencyEdgesOf({ id: 'l' }, DETAIL_NODES, DETAIL_EDGES)
  assert.equal(direct.upstream.length, 1)
  assert.equal(direct.downstream.length, 1)
  // 无依赖边 → 两个空列表（UI 显示「无上游/下游依赖」）。
  const none = dependencyEdgesOf({ id: 'p' }, DETAIL_NODES, DETAIL_EDGES)
  assert.deepEqual(none, { upstream: [], downstream: [] })
})

test('detail model：会话信息完整展示节点/父/驱动会话 id + pinned sandbox', () => {
  const model = buildDetailModel(DETAIL_NODES[2], {
    nodes: DETAIL_NODES,
    edges: DETAIL_EDGES,
    driverId: 'driver-session-abcdefghij',
  })
  // 用户 2026-12-03：会话 tag 的内容要撑满宽度 → 详情不再只给 10 字前缀。
  assert.equal(model.session.node, '5f4dcc3b5aa765d61d8327deb882cf99')
  assert.equal(model.session.parent, 'parent-session-1234567890')
  assert.equal(model.session.driver, 'driver-session-abcdefghij')
  assert.equal(model.session.sandboxPinned, true)
  assert.equal(model.session.hasSession, true)
  // 没打开会话的节点。
  const noSession = buildDetailModel({ id: 'n', name: 'n', kind: 'api', status: 'draft' }, { nodes: [] })
  assert.equal(noSession.session.hasSession, false)
  assert.equal(noSession.session.node, null)
  assert.equal(noSession.session.parent, null)
})

test('detail model：无引擎数据时 recent attempt/证据保持空形状，审批占位', () => {
  const model = buildDetailModel(DETAIL_NODES[2], { nodes: DETAIL_NODES, edges: DETAIL_EDGES })
  assert.deepEqual(model.attempts, { available: false, count: 0, latest: null, items: [] })
  assert.deepEqual(model.evidence, { available: false, count: 0, latest: null })
  assert.equal(model.budget, null)
  assert.deepEqual(model.approval, { placeholder: true, disabled: true })
})

test('detail model：execution 里的 attempt/证据/预算进入详情模型', () => {
  const execution = {
    budget: { used: { attemptsBudgetCounted: 2, tokensIn: 100, tokensOut: 20, activeMs: 1000, dayTokensUsed: 120 }, limits: { attempts: 200, tokens: 5000000, dayTokens: 8000000 } },
    attempts: [
      { attemptId: 'a1', nodeId: DETAIL_NODES[2].id, attemptNo: 1, trigger: 'initial', stopReason: 'completed', failure: null, correctionRounds: 1, resultSummary: '完成登录', evidence: { files: ['src/a.js'], deleted: [], outOfScope: [], checks: [{ id: 'build', ok: true, exitCode: 0 }] } },
    ],
  }
  const model = buildDetailModel(DETAIL_NODES[2], { nodes: DETAIL_NODES, edges: DETAIL_EDGES, execution })
  assert.equal(model.attempts.available, true)
  assert.equal(model.attempts.count, 1)
  assert.equal(model.attempts.latest.attemptNo, 1)
  assert.equal(model.attempts.latest.correctionRounds, 1)
  assert.equal(model.evidence.available, true)
  assert.equal(model.evidence.count, 2)
  assert.equal(model.budget.limits.attempts, 200)
})

test('detail 关联需求定位：优先其它承载节点，只有自身时回到自身', () => {
  const nodes = [
    { id: 'a', name: 'A', requirementIds: ['R1'] },
    { id: 'b', name: 'B', requirementIds: ['R1', 'R2'] },
    { id: 'c', name: 'C', requirementIds: ['R2'] },
    null,
    { id: 'd', name: 'D' },
  ]
  assert.equal(locateRequirementTarget(nodes, 'R1', 'a'), 'b', '从 a 详情点 R1 → 定位另一个承载节点 b')
  assert.equal(locateRequirementTarget(nodes, 'R1', 'b'), 'a')
  assert.equal(locateRequirementTarget(nodes, 'R2', 'c'), 'b')
  assert.equal(locateRequirementTarget(nodes, 'R1', 'z'), 'a', '当前节点不承载时按节点顺序取第一个')
  assert.equal(locateRequirementTarget([{ id: 'a', requirementIds: ['R1'] }], 'R1', 'a'), 'a', '只有自身承载时定位自身')
  assert.equal(locateRequirementTarget(nodes, 'R9', 'a'), null, '没有承载节点 → null')
  assert.equal(locateRequirementTarget(null, 'R1', 'a'), null)
})

test('detail model：attempt 列表按最新优先分组，执行内容完整保留', () => {
  const longSummary = 'HEAD 已满足，无 diff（HEAD=e1c6319，目标文件与 HEAD 完全一致，我未改任何文件）。'
    + '三列 分类/数量/面积（亩）齐全且已接入 SeasonDetailPanel；默认 unit=\'mu\'，面积表头为 button。'
    + '相对节点原验收的两处为已演进口径而非缺口。'
  const execution = {
    attempts: [
      { attemptId: 'a1', nodeId: DETAIL_NODES[2].id, attemptNo: 1, trigger: 'initial', stopReason: 'failed', failure: { code: 'scope-violation', message: '越界写入：src/.umi/appData.json' }, correctionRounds: 0, resultSummary: '第一次失败摘要' },
      { attemptId: 'a2', nodeId: DETAIL_NODES[2].id, attemptNo: 2, trigger: 'resume', stopReason: 'completed', failure: null, correctionRounds: 2, resultSummary: longSummary, endedAt: 1700000002000 },
      { attemptId: 'a3', nodeId: 'other', attemptNo: 3, stopReason: 'completed' },
    ],
  }
  const model = buildDetailModel(DETAIL_NODES[2], { nodes: DETAIL_NODES, edges: DETAIL_EDGES, execution })
  assert.equal(model.attempts.count, 2)
  assert.deepEqual(model.attempts.items.map((item) => item.attemptNo), [2, 1], 'attempt 按编号倒序分组')
  assert.equal(model.attempts.latest, model.attempts.items[0], 'latest 仍是列表首项')
  assert.equal(model.attempts.items[0].resultSummary, longSummary, '执行内容完整保留（不截断）')
  assert.equal(model.attempts.items[0].failure, null)
  assert.deepEqual(model.attempts.items[1].failure, { code: 'scope-violation', message: '越界写入：src/.umi/appData.json' })
  assert.equal(model.attempts.items[1].correctionRounds, 0)
  assert.equal(model.attempts.items[0].correctionRounds, 2)
})

// ───────────────────────── 3. i18n ─────────────────────────

test('i18n：zh/en 字典 key 集完全一致，详情/AX 必需 key 都有', () => {
  const zhKeys = Object.keys(ORCH_DICT_ZH).sort()
  const enKeys = Object.keys(ORCH_DICT_EN).sort()
  assert.deepEqual(enKeys, zhKeys, 'zh/en key 集必须一致（缺 key 会回退到 key 本身）')
  for (const key of [
    'ax.tree', 'ax.collapse', 'ax.expand', 'ax.selected', 'ax.cleared',
    'ax.collapsed', 'ax.expanded', 'ax.relSummary',
    'detail.overview', 'detail.name', 'detail.kind', 'detail.status', 'detail.executor',
    'detail.level', 'detail.system', 'detail.createdAt',
    'detail.intent', 'detail.acceptance', 'detail.scope', 'detail.dependencies',
    'detail.upstream', 'detail.downstream', 'detail.session', 'detail.sessionPinned',
    'detail.attempts', 'detail.attemptsEmpty', 'detail.evidence', 'detail.approval',
    'detail.approvePlan', 'detail.approvalNote',
    'panel.tab.chat', 'panel.tab.detail', 'panel.region', 'panel.noSelectionTitle',
    'shortcuts.title', 'shortcuts.panel', 'shortcuts.escape', 'shortcuts.closeOverlay',
    'shortcuts.help', 'shortcuts.menu', 'shortcuts.close', 'shortcuts.statesTitle',
    'shortcuts.state.default', 'shortcuts.state.hover', 'shortcuts.state.active',
    'shortcuts.state.disabled', 'shortcuts.state.loading', 'shortcuts.state.focused',
  ]) {
    assert.equal(typeof ORCH_DICT_ZH[key], 'string', `zh 字典缺少 ${key}`)
    assert.equal(typeof ORCH_DICT_EN[key], 'string', `en 字典缺少 ${key}`)
  }
  assert.equal(ORCH_LOCALE_NS, 'orchestrator')
  // 占位符在两语言里保留（t() 用 {name} 替换）。
  assert.match(ORCH_DICT_ZH['ax.collapse'], /\{title\}/)
  assert.match(ORCH_DICT_EN['ax.collapse'], /\{title\}/)
})

/** 从产物里取出构建注入的 shared 模块块（BEGIN/END 标记由 scripts/build-client.mjs 生成）。 */
function inlinedSharedBlock (name) {
  const begin = `// ── BEGIN inlined src/shared/${name}.js`
  const end = `// ── END inlined src/shared/${name}.js`
  const start = CLIENT_TEXT.indexOf(begin)
  const stop = CLIENT_TEXT.indexOf(end)
  assert.notEqual(start, -1, `client.js 缺少 shared/${name}.js 的内联块（先跑 npm run build:client）`)
  assert.notEqual(stop, -1, `client.js 缺少 shared/${name}.js 的内联块结束标记`)
  return CLIENT_TEXT.slice(start, stop)
}

/** 求值产物里的 i18n 内联块（`Object.freeze` 对象，不依赖 JSON 标记）。 */
function inlineDictionaries () {
  const block = inlinedSharedBlock('i18n')
  const evaluate = new Function(`${block}\nreturn { zh: ORCH_DICT_ZH, en: ORCH_DICT_EN }`)
  return evaluate()
}

test('i18n：产物内联字典与 shared i18n.js 全等（构建注入块，防只改一边）', () => {
  const inline = inlineDictionaries()
  assert.deepEqual(inline.zh, { ...ORCH_DICT_ZH })
  assert.deepEqual(inline.en, { ...ORCH_DICT_EN })
  assert.ok(CLIENT_TEXT.includes("const ORCH_LOCALE_NS = 'orchestrator'"), 'client 未内联 locale 命名空间')
  assert.ok(CLIENT_TEXT.includes('localeService.register(ORCH_LOCALE_NS'), 'client 未注册 locale 字典')
  assert.ok(CLIENT_TEXT.includes("ctx.inject(['locale']"), 'client 未等待宿主 locale 服务')
})

// ───────────────────────── 4. DX API（0.1.0）─────────────────────────

test('DX API 形状：version 0.1.0 + 计划要求的成员齐全', () => {
  const ui = createOrchestratorUI()
  assert.equal(ui.version, ORCHESTRATOR_UI_VERSION)
  assert.equal(ui.version, '0.1.0')
  for (const method of [
    'openPanel', 'backToConversation', 'getSurface', 'select', 'state', 'getPanel', 'theme', 'setTheme',
    'measure', 'minimizePanel', 'closeOverlay', 'clearSelection', 'getSelected', 'getView', 'getNodes',
    'getNodeState', 'getReminders', 'fit', 'focus',
  ]) {
    assert.equal(typeof ui[method], 'function', `DX API 缺少 ${method}()`)
  }
  assert.deepEqual(ui.states.slice(0, 3), ['draft', 'ready', 'running'])
  assert.deepEqual(ui.axes.rel, ['self', 'up', 'down', 'sib', 'dim', ''])
  // 服务缺席时动作返回稳定错误形状，不抛。
  assert.deepEqual(ui.openPanel(), { ok: false, code: 'unavailable' })
  assert.deepEqual(ui.backToConversation(), { ok: false, code: 'unavailable' })
})

test('DX API select：未知 id / 缺引擎返回 {ok:false}，成功带 tab；focus:false 不抢焦点', () => {
  const calls = []
  const ui = createOrchestratorUI({
    select: (id, tab, options) => {
      calls.push({ id, tab, options })
      return id === 'n1' ? { ok: true, nodeId: id, tab } : { ok: false, code: 'not-found' }
    },
  })
  assert.deepEqual(ui.select(''), { ok: false, code: 'not-found' })
  assert.deepEqual(ui.select('nope'), { ok: false, code: 'not-found' })
  assert.deepEqual(ui.select('n1', 'detail'), { ok: true, nodeId: 'n1', tab: 'detail', focus: true })
  assert.deepEqual(ui.select('n1', 'bogus'), { ok: true, nodeId: 'n1', tab: null, focus: true })
  // 三参 options 与二参 `{focus:false}` 两种写法都要透传 focus:false。
  assert.deepEqual(ui.select('n1', 'detail', { focus: false }), { ok: true, nodeId: 'n1', tab: 'detail', focus: false })
  assert.deepEqual(ui.select('n1', { focus: false }), { ok: true, nodeId: 'n1', tab: null, focus: false })
  assert.equal(calls[calls.length - 1].options.focus, false)
  assert.equal(calls[calls.length - 2].options.focus, false)
  assert.deepEqual(createOrchestratorUI().select('n1'), { ok: false, code: 'unavailable' })
})

test('DX API getPanel/getSurface/state：面板是原生 Chat + 审批占位，不暴露会话 id', () => {
  const ui = createOrchestratorUI({
    panel: () => ({ open: true, tab: 'detail', node: 'n1', surface: 'main.panel' }),
    surface: () => ({ surface: 'main.panel', open: true, entry: 'sidebar.panellist', panelKey: 'orchestrator' }),
    state: () => ({ selectedNodeId: 'n1', chatPhase: 'ready' }),
  })
  const panel = ui.getPanel()
  assert.equal(panel.nativeChat, true)
  assert.equal(panel.approval, 'placeholder')
  assert.equal(panel.permission, 'pinned')
  assert.equal(panel.tab, 'detail')
  assert.equal(ui.getSurface().surface, 'main.panel')
  assert.equal(ui.getSurface().open, true)
  assert.equal(ui.getSurface().panelKey, 'orchestrator')
  const state = ui.state()
  assert.equal(state.version, '0.1.0')
  assert.equal(state.selectedNodeId, 'n1')
  assert.equal(ui.getSurface().depthGuides, false)
  assert.equal(ui.getSurface().strongReminder, true)
  assert.deepEqual(ui.getReminders(), { waiting: [], stalled: [], bannerVisible: false })
  // 默认（无依赖）也有稳定形状。
  assert.equal(createOrchestratorUI().getPanel().nativeChat, true)
  assert.equal(createOrchestratorUI().getSurface().surface, 'main.panel')
})

test('DX API getReminders：awaiting-human / stalled 从节点派生，折叠子树也计入', () => {
  const nodes = [
    { id: 'p', name: '项目', status: 'running' },
    { id: 'wait-1', name: '上线确认', status: 'awaiting-human', waitFor: '确认回滚方案' },
    { id: 'stall-1', title: '长任务', status: 'running', stalled: true },
  ]
  const ui = createOrchestratorUI({ nodes: () => nodes })
  assert.deepEqual(ui.getReminders(), {
    waiting: [{ id: 'wait-1', title: '上线确认', reason: '确认回滚方案' }],
    stalled: [{ id: 'stall-1', title: '长任务' }],
    bannerVisible: true,
  })
  assert.deepEqual(ui.state().reminders.waiting.map((entry) => entry.id), ['wait-1'])
  // 只依赖有界数组，不修改输入。
  assert.equal(nodes.length, 3)
})

test('DX API measure/theme：卡片几何 x/y/w/h/counted + 主题三态校验', () => {
  const ui = createOrchestratorUI({
    measure: () => ({
      counted: 2,
      zoom: 0.85,
      cards: [{ id: 'n1', x: 9000, y: 7000, w: 268, h: 136 }, { id: 'n2', x: 9352, y: 7100, w: 268, h: 136 }],
      bounds: { x: 9000, y: 7000, w: 620, h: 236 },
    }),
    theme: mode => ({ ok: true, source: 'host', theme: mode }),
  })
  const measured = ui.measure()
  assert.equal(measured.counted, 2)
  assert.equal(measured.zoom, 0.85)
  assert.deepEqual(measured.cards[0], { id: 'n1', x: 9000, y: 7000, w: 268, h: 136 })
  assert.deepEqual(measured.bounds, { x: 9000, y: 7000, w: 620, h: 236 })
  // 无画布时稳定空形状。
  assert.deepEqual(createOrchestratorUI().measure(), { counted: 0, zoom: null, cards: [], bounds: null })
  // 数组兼容（旧实现可能只回 cards）。
  assert.equal(createOrchestratorUI({ measure: () => [{ id: 'a', x: 1, y: 2, w: 3, h: 4 }] }).measure().counted, 1)
  assert.equal(ui.theme('dark').theme, 'dark')
  assert.equal(ui.theme('auto').source, 'host')
  assert.deepEqual(ui.theme('neon'), { ok: false, code: 'invalid-mode' })
  assert.deepEqual(createOrchestratorUI().theme('dark'), { ok: false, code: 'unavailable' })
})

// ───────────────────────── 5. shared ↔ 产物内联块防漂移 ─────────────────────────

const INLINE_COPIES = [
  ['ax', [
    'nextFocusId', 'ariaForNode', 'annotationFor',
    'isInteractiveKeyTarget', 'treeKeyIntent', 'nextMenuIndex', 'focusRestorePlan',
  ]],
  ['detail', ['dependencyEdgesOf', 'locateRequirementTarget', 'buildDetailModel', 'buildSubagentMonitor', 'formatSubagentDuration']],
  ['dx', ['createOrchestratorUI']],
]

for (const [moduleName, functions] of INLINE_COPIES) {
  test(`client inlined ${moduleName}.js functions match shared verbatim`, () => {
    for (const name of functions) {
      const shared = normalize(extractFunction(SHARED[moduleName], name).replace(/^export\s+/, ''))
      const inline = normalize(extractFunction(CLIENT_TEXT, name))
      assert.equal(inline, shared, `client.js 的 ${name} 与 src/shared/${moduleName}.js 已漂移；请以 shared 为准同步`)
      const occurrences = CLIENT_TEXT.split(`function ${name}(`).length - 1
      assert.equal(occurrences, 1, `client.js 里 ${name} 应恰好定义一次，实际 ${occurrences} 次`)
    }
  })
}

// ───────────────────────── 6. client 源码守卫：AX 树语义 / 键盘 / 详情 / DX ─────────────────────────

test('画布树语义：role=tree/treeitem、aria-level/expanded/selected、roving tabindex、边 aria-hidden', () => {
  assert.ok(CLIENT_TEXT.includes('id="nodes" role="tree"'), '缺少 role=tree 容器')
  assert.ok(CLIENT_TEXT.includes('id="edges" aria-hidden="true"'), '边容器必须 aria-hidden')
  // v0.5：层级参考线已删除；awaiting-human 强提醒横幅必须是 role=alert。
  assert.ok(CLIENT_TEXT.includes('id="orchHumanBanner"'), '缺少待人工强提醒横幅')
  assert.ok(CLIENT_TEXT.includes('role="alert" aria-live="assertive"'), '待人工横幅必须是 role=alert + assertive')
  assert.ok(CLIENT_TEXT.includes("'data-orch-reminder'"), '面板待人工/停滞警示条缺少 data-orch-reminder')
  assert.ok(CLIENT_TEXT.includes('focusFirstWaiting'), '强提醒横幅点击必须能定位第一个待人工节点')
  assert.equal(CLIENT_TEXT.includes('class="colguide"'), false, 'v0.5 不允许再渲染层级列刻度')
  assert.ok(CLIENT_TEXT.includes("nodesEl.setAttribute('aria-label', translate('ax.tree'))"), '树 aria-label 必须走字典')
  // nodeHTML 的 treeitem 属性。
  for (const snippet of [
    'role="${aria.role}"',
    'aria-level="${String(aria[\'aria-level\'])}"',
    'aria-setsize="',
    'aria-posinset="',
    'aria-label="${ariaLabel}"',
    'tabindex="${tabindex}"',
    'class="rel-text"',
    'aria-expanded="${collapsedNow',
    'tabindex="${isRoving ? \'0\' : \'-1\'}"',
  ]) {
    assert.ok(CLIENT_TEXT.includes(snippet), `nodeHTML 缺少 AX 片段：${snippet}`)
  }
  assert.equal(CLIENT_TEXT.includes("setAttribute('aria-pressed'"), false, 'treeitem 不再写 aria-pressed')
  assert.equal(CLIENT_TEXT.includes('aria-pressed="'), false, 'treeitem 不再输出 aria-pressed')
  assert.ok(CLIENT_TEXT.includes('applyRovingTabindex()'), '缺少 roving tabindex 刷新')
})

test('树键盘：ArrowDown/Up/Home/End 按可视顺序移动，Left/Right 折叠/父子，Enter/Space 选中', () => {
  assert.ok(CLIENT_TEXT.includes("nextFocusId(id, event.key, visibleOrder())"), '方向键未走 nextFocusId(可视顺序)')
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowLeft', 'ArrowRight']) {
    assert.ok(CLIENT_TEXT.includes(`event.key === '${key}'`), `树键盘缺少 ${key}`)
  }
  assert.ok(CLIENT_TEXT.includes('toggleCollapse(id)'), 'ArrowLeft/Right 未接折叠')
  assert.ok(CLIENT_TEXT.includes("focusNodeById(next)"), '方向键未移动焦点')
  assert.ok(CLIENT_TEXT.includes('focusNodeById(node.parent)'), 'ArrowLeft 未回父节点')
  assert.ok(CLIENT_TEXT.includes('const child = childrenOf(id)[0]'), 'ArrowRight 未进首个子节点')
  // 输入框内不触发：画布 keydown 先查 typing（搜索框）。
  assert.ok(CLIENT_TEXT.includes("origin.tagName === 'INPUT'"), '画布键盘未排除输入框')
})

test('aria-live 播报器：选中/折叠/搜索/操作提示同一份文案，与 React toast 同源', () => {
  assert.ok(CLIENT_TEXT.includes('id="orchAnnouncer" role="status" aria-live="polite"'), '缺少画布 shadow 内播报器')
  assert.ok(CLIENT_TEXT.includes('function announce(text)'), '缺少 announce()')
  assert.ok(CLIENT_TEXT.includes('announceSelection(id)'), '选中变化未播报')
  assert.ok(CLIENT_TEXT.includes("announce(wasCollapsed"), '折叠/展开未播报')
  assert.ok(CLIENT_TEXT.includes("announce(translate('ax.cleared'))"), '取消选中未播报')
  assert.ok(CLIENT_TEXT.includes('announce(message)'), '操作 toast 未同步进播报器')
  // React toast 仍保留 role=status（Task 6d 行为不回归）。
  assert.ok(CLIENT_TEXT.includes("'data-orch-toast': 'true'"))
  assert.ok(CLIENT_TEXT.includes("role: 'status'"))
})

test('详情 tab：完整只读区块 + P2 计划审批面（data-orch-detail / data-orch-approval）', () => {
  assert.ok(CLIENT_TEXT.includes("'data-orch-detail': 'full'"), '详情根必须是完整详情（不是 placeholder）')
  assert.ok(CLIENT_TEXT.includes('data-orch-detail-section'), '详情区块缺少稳定标记')
  for (const sectionKey of [
    'detail.overview', 'detail.intent', 'detail.acceptance', 'detail.scope',
    'detail.dependencies', 'detail.session', 'detail.attempts', 'detail.evidence', 'detail.approval',
  ]) {
    assert.ok(CLIENT_TEXT.includes(`section('${sectionKey}'`), `详情缺少区块 ${sectionKey}`)
  }
  assert.ok(CLIENT_TEXT.includes("'data-orch-approval': 'ready'"), '计划审批面缺少 ready 标记')
  // 已结束的门禁只显示结论（approved/rejected + 时间 + 理由），不再给批准/驳回按钮。
  assert.ok(CLIENT_TEXT.includes("'data-orch-approval': 'result'"), '已结束的计划门禁缺少结论面')
  assert.ok(CLIENT_TEXT.includes("'data-orch-approval-verdict'"), '已结束的计划门禁缺少结论标记')
  assert.ok(CLIENT_TEXT.includes("h('span', { className: 'k' }, approved ? '备注' : '驳回理由')"), '结论面缺少理由行')
  // 风险明细：人工审批要看到「哪个任务命中了哪个风险标签」（不再只有一句 high 风险）。
  assert.ok(CLIENT_TEXT.includes("'data-orch-risk'"), '审批面缺少风险明细标记')
  assert.ok(CLIENT_TEXT.includes("'data-orch-act': 'locate-risk-node'"), '风险明细缺少「定位到节点」动作')
  // 人工判断依据：标签语义（会出什么事/怎么核验）、写入面、兜底水平，不能只有任务名+关键词。
  assert.ok(CLIENT_TEXT.includes("'data-orch-risk-safeguards'"), '风险明细缺少全计划兜底水平')
  assert.ok(CLIENT_TEXT.includes('人工核验：'), '风险明细缺少人工核验清单')
  assert.ok(CLIENT_TEXT.includes('写入'), '风险明细缺少写入面/影响面')
  assert.ok(CLIENT_TEXT.includes('命中原文：'), '风险明细缺少命中原文')
  assert.ok(CLIENT_TEXT.includes("'data-orch-act': 'approve-plan'"), '缺少批准计划动作')
  assert.ok(CLIENT_TEXT.includes("'data-orch-act': 'reject-plan'"), '缺少驳回计划动作')
  assert.ok(CLIENT_TEXT.includes("'data-orch-approval-version'"), '审批面缺少 planVersion 标记')
  assert.ok(CLIENT_TEXT.includes("action: '/api/orchestrator/action'"), 'client 缺少 P2 action 路由')
  assert.ok(CLIENT_TEXT.includes('function PlanApproval('), 'client 缺少 PlanApproval 审批面')
  assert.equal(CLIENT_TEXT.includes("'data-approval': 'placeholder'"), false, 'P2 不应再渲染占位审批按钮')
  assert.ok(CLIENT_TEXT.includes('onApprove: onApprovePlan'), '审批面必须把 onApprovePlan 映射到 onApprove')
  assert.ok(CLIENT_TEXT.includes('onReject: onRejectPlan'), '审批面必须把 onRejectPlan 映射到 onReject')
  assert.ok(CLIENT_TEXT.includes('buildDetailModel(node, { nodes, edges, driverId, execution })'), '详情未用 shared 详情模型（含执行面）')
  assert.ok(CLIENT_TEXT.includes('h(NodeDetail, { node: selectedNode, nodes, edges, driverId, project, plan, approval, execution, proposals, approvalBusy, versions, onApprovePlan, onRejectPlan, onRetryPlan, onProposalAction, onGateAction, onRetryNode, onChangesetAction, onAuditAction, onEvidenceReplay, onLocateNode })'), '面板未把 project/plan/approval/execution/proposals/回调传给详情')
  // 第三层验收：任务历史 + 验收子节点的核对项/文档/截图必须进详情，文档走受控只读路由。
  assert.ok(CLIENT_TEXT.includes("'data-orch-detail-section': 'acceptance-review'"), '验收子节点详情区块缺失')
  assert.ok(CLIENT_TEXT.includes("data-orch-acceptance-status"), '任务验收状态标记缺失')
  assert.ok(CLIENT_TEXT.includes('/api/orchestrator/acceptance?projectId='), '详情未按验收节点读取验收文档')
  assert.ok(CLIENT_TEXT.includes('orch-acc-doc'), '验收文档渲染缺失')
  // 用户 2026-12-07：核对项从三列表格改成卡片（窄面板里表格会被长命令撑爆、列挤成一字一行）。
  assert.ok(CLIENT_TEXT.includes("'data-orch-acceptance-checklist'"), '验收核对项列表缺失')
  assert.ok(CLIENT_TEXT.includes("'data-orch-acc-check'"), '验收核对项缺少逐条结果标记')
  assert.ok(CLIENT_TEXT.includes("'data-tone': tone"), '验收核对项缺少通过/不通过色调')
  assert.equal(CLIENT_TEXT.includes('orch-acc-table'), false, '核对项不应再用会横向溢出的表格')
  // P4-05：影响卡/门禁 UI 稳定标记
  assert.ok(CLIENT_TEXT.includes("'data-orch-proposals': 'pending'"), '缺少待确认提议区')
  assert.ok(CLIENT_TEXT.includes("'data-orch-gate': 'pending'"), '缺少影响门禁区')
  assert.ok(CLIENT_TEXT.includes("'data-orch-retry': 'blocked'"), '缺少受阻重试区')
  for (const act of ['approve-proposal', 'reject-proposal', 'snooze-proposal', 'approve-gate', 'reject-gate']) {
    assert.ok(CLIENT_TEXT.includes(`'data-orch-act': '${act}'`), `缺少动作 ${act}`)
  }
})

test('验收核对项：单列卡片（窄面板不横向溢出、长命令逐条换行）', () => {
  // 用户 2026-12-07 反馈「验收节点详情样式错乱」：table-layout:auto 按核对项全文的最大
  // 内容宽度分配列宽，一条几百字符的核对命令把整表撑到面板之外，ID/结果列挤成一字一行。
  const overlayCss = templateLiteral('OVERLAY_CSS')
  assert.match(overlayCss, /\.orch-acc-checks\{[^}]*flex-direction:column/, '核对项必须是单列卡片列表')
  assert.match(overlayCss, /\.orch-acc-check\{[^}]*min-width:0/, '核对项卡片必须能随面板收窄')
  assert.match(overlayCss, /\.orch-acc-check-text\{[^}]*overflow-wrap:anywhere/, '核对项全文必须能在任意位置断行')
  assert.equal(overlayCss.includes('.orch-acc-table{'), false, '不应保留会被长命令撑爆的表格样式')
})

test('详情面板：任何内容都不得撑出横向滚动条（长命令/文档/截图）', () => {
  // 用户 2026-12-07：验收标准里一条 node 命令（几百字符、没有空格）是 flex item，
  // 默认 min-width:auto 会把最长 token 当成最小宽度，直接把 .orch-cp-body 撑出
  // 横向滚动条。这里同时守两层：
  //   1) 根因：详情内所有元素可收缩 + 任意断行，长 token 也会在面板内换行；
  //   2) 兜底：滚动容器只允许纵向滚动，即使将来内容再变宽也不出现横向滚动条。
  const overlayCss = templateLiteral('OVERLAY_CSS')
  const bodyRule = /\.orch-cp-body\{([^}]*)\}/.exec(overlayCss)
  assert.notEqual(bodyRule, null, '缺少 .orch-cp-body 规则')
  assert.match(bodyRule[1], /overflow-y:auto/, '详情滚动容器必须保留纵向滚动')
  assert.match(bodyRule[1], /overflow-x:(?:hidden|clip)/, '详情滚动容器必须禁止横向滚动条')
  assert.equal(/\boverflow:auto\b/.test(bodyRule[1]), false, '不得再用 overflow:auto（会重新放回横向滚动条）')
  assert.match(overlayCss, /\.orch-detail\{[^}]*overflow-wrap:anywhere/, '详情根必须允许任意位置断行')
  assert.match(overlayCss, /\.orch-detail \*\{[^}]*min-width:0/, '详情后代必须能收缩到面板宽度')
  assert.match(overlayCss, /\.orch-check-text\{[^}]*overflow-wrap:anywhere/, '验收标准全文必须能在任意位置断行')
  assert.match(overlayCss, /\.orch-note\{[^}]*overflow-wrap:anywhere/, '说明/失败信息也必须能断行')
  assert.match(overlayCss, /\.orch-kv\{[^}]*minmax\(0,1fr\)/, '键值网格的值列必须可收缩')
  assert.match(overlayCss, /\.orch-acc-doc\{[^}]*max-width:100%/, '验收文档 pre 不得超出面板')
  assert.match(overlayCss, /\.orch-acc-shots img\{[^}]*max-width:100%/, '验收截图必须缩放到面板宽度')
  assert.ok(CLIENT_TEXT.includes("className: 'orch-check-text'"), '验收标准文本缺少可收缩/断行标记')
})

test('详情 tag：关联需求可点击定位、意图用 tag、依赖全文、会话 tag 撑满', () => {
  const overlayCss = templateLiteral('OVERLAY_CSS')
  assert.match(overlayCss, /\.orch-req-tag\{[^}]*cursor:pointer/, '关联需求 tag 必须是可点的按钮样式')
  assert.match(overlayCss, /\.orch-tag\{[^}]*background:var\(--orch-slate-soft\)/, '意图内容需要用 tag 样式')
  const depSpan = /\.orch-dep-item span\{([^}]*)\}/.exec(overlayCss)
  assert.notEqual(depSpan, null, '缺少 .orch-dep-item span 规则')
  assert.equal(/text-overflow:ellipsis/.test(depSpan[1]), false, '依赖名称不得再省略')
  assert.equal(/white-space:nowrap/.test(depSpan[1]), false, '依赖名称必须能换行展示完整内容')
  assert.match(overlayCss, /\.orch-session-id\{[^}]*width:100%/, '会话 id tag 必须撑满剩余宽度')
  assert.ok(CLIENT_TEXT.includes("'data-orch-act': 'locate-requirement'"), '关联需求 tag 缺少定位动作')
  assert.ok(CLIENT_TEXT.includes('locateRequirementTarget(nodes, id, model.id)'), '关联需求 tag 未按共享规则找目标节点')
  assert.ok(CLIENT_TEXT.includes('onLocateNode'), '面板未把 onLocateNode 传给详情')
  assert.ok(CLIENT_TEXT.includes("className: 'orch-tag'"), '意图区块未使用 tag 样式')
  assert.ok(CLIENT_TEXT.includes("className: 'orch-session-id'"), '会话 id 未使用撑满宽度的 tag')
  // 用户 2026-12-03：关联需求 tag 里要带承载节点名（只看 R11/R12 无法分辨节点）。
  assert.ok(CLIENT_TEXT.includes("className: 'orch-req-name'"), '关联需求 tag 未渲染节点名')
  assert.ok(CLIENT_TEXT.includes('targetName'), '关联需求 tag 未解析承载节点名')
  const reqTag = /\.orch-req-tag\{([^}]*)\}/.exec(overlayCss)
  assert.notEqual(reqTag, null, '缺少 .orch-req-tag 规则')
  assert.match(reqTag[1], /display:flex/, '关联需求 tag 需要 ID + 名称同一行')
  assert.match(reqTag[1], /width:100%/, '关联需求 tag 需要占满整行')
  assert.match(overlayCss, /\.orch-req-name\{[^}]*overflow-wrap:anywhere/, '节点名必须完整换行展示')
  // 用户 2026-12-03：关联需求 = 聚焦/居中（不改选中、不切面板）。
  assert.ok(CLIENT_TEXT.includes('center: centerOn'), '画布 API 未暴露 center')
  const locateStart = CLIENT_TEXT.indexOf('const locateNodeOnCanvas = React.useCallback')
  const locateEnd = CLIENT_TEXT.indexOf('}, [showToast])', locateStart)
  assert.ok(locateStart > 0 && locateEnd > locateStart, '找不到 locateNodeOnCanvas')
  const locateBlock = CLIENT_TEXT.slice(locateStart, locateEnd)
  assert.ok(locateBlock.includes('canvas.center(nodeId)'), '关联需求 tag 必须只把节点移到画布中心')
  assert.equal(locateBlock.includes('canvas.select'), false, '定位不得改变选中（否则会切走详情）')
  // 依赖每组：上下结构 + 卡片边界（名称在上、走向在下）。
  const depItem = /\.orch-dep-item\{([^}]*)\}/.exec(overlayCss)
  assert.notEqual(depItem, null, '缺少 .orch-dep-item 规则')
  assert.match(depItem[1], /flex-direction:column/, '依赖每组需要上下结构')
  assert.match(depItem[1], /border:1px solid/, '依赖每组需要卡片边界')
  // 最近执行：按 attempt 分组卡片，失败/摘要完整展示。
  assert.match(overlayCss, /\.orch-attempt\{/, '最近执行缺少分组卡片样式')
  assert.match(overlayCss, /\.orch-attempt-fail\{/, '缺少失败块样式')
  assert.match(overlayCss, /\.orch-attempt-summary\{[^}]*white-space:pre-wrap/, '执行摘要必须完整展示（保留换行、不截断）')
  assert.ok(CLIENT_TEXT.includes("'data-orch-attempt': String(item.attemptNo"), 'attempt 卡片缺少稳定标记')
  assert.ok(CLIENT_TEXT.includes('model.attempts.items.map'), '最近执行未按 attempt 列表分组渲染')
  // 会话 id 完整展示（tag 已够宽，不再 10 字前缀）。
  assert.equal(CLIENT_TEXT.includes('sessionIdPrefixOf'), false, '会话 id 不应再截断为 10 字前缀')
  // 用户 2026-12-03（设计已确认 A）：定位聚焦 = 柔光晕脉冲；选中的卡片不播放。
  const canvasCss = templateLiteral('PROTOTYPE_CANVAS_CSS')
  const locateRule = /\.node\.locate\{([^}]*)\}/.exec(canvasCss)
  assert.notEqual(locateRule, null, '缺少 .node.locate 规则')
  assert.match(locateRule[1], /animation:/, '定位聚焦必须有柔光动画')
  assert.equal(/outline:/.test(locateRule[1]), false, '定位聚焦不得再用描边（会和选中混淆）')
  assert.ok(canvasCss.includes('@keyframes locate-halo'), '缺少 locate-halo 柔光关键帧')
  assert.ok(canvasCss.includes('.node.locate{box-shadow:0 0 0 10px'), 'reduced-motion 需要静态柔光兜底')
  // 用户 2026-12-03 修正：选中的卡片也要播放聚焦效果（不能按选中跳过）。
  const centerOnSrc = extractFunction(CLIENT_TEXT, 'centerOn')
  assert.ok(centerOnSrc.includes("classList.add('locate')"), 'centerOn 必须播放定位聚焦')
  assert.equal(centerOnSrc.includes('id !== selected'), false, '选中的卡片也要播放定位聚焦')
})

test('P2 审批回调初始化顺序：showToast 必须先于 runPlanAction 定义（否则主面板 TDZ 崩溃）', () => {
  const showAt = CLIENT_TEXT.indexOf('const showToast = React.useCallback')
  const actionAt = CLIENT_TEXT.indexOf('const runPlanAction = React.useCallback')
  assert.ok(showAt > 0, '缺少 showToast useCallback')
  assert.ok(actionAt > 0, '缺少 runPlanAction useCallback')
  assert.ok(showAt < actionAt, 'showToast 必须在 runPlanAction 之前，避免 Cannot access showToast before initialization')
})

test('面板 tabs：tablist/tab/tabpanel + aria-selected/controls + 方向键切换', () => {
  assert.ok(CLIENT_TEXT.includes("role: 'tablist'"), '缺少 tablist')
  assert.ok(CLIENT_TEXT.includes("role: 'tab'"), '缺少 role=tab')
  assert.ok(CLIENT_TEXT.includes("'aria-controls': `orch-tabpanel-${tab}`"), 'tab 缺少 aria-controls')
  assert.ok(CLIENT_TEXT.includes("role: 'tabpanel'"), '缺少 tabpanel')
  assert.ok(CLIENT_TEXT.includes("'aria-labelledby': 'orch-tab-chat'"), 'chat tabpanel 缺少 aria-labelledby')
  assert.ok(CLIENT_TEXT.includes("'aria-labelledby': 'orch-tab-detail'"), 'detail tabpanel 缺少 aria-labelledby')
  assert.ok(CLIENT_TEXT.includes('tabIndex: panel.tab === tab ? 0 : -1'), 'tab 缺少 roving tabindex')
  assert.ok(CLIENT_TEXT.includes('onKeyDown: onTabsKeyDown'), 'tablist 缺少方向键处理')
  // FAB 焦点/AX（Task 5/6 行为保留）。
  assert.ok(CLIENT_TEXT.includes("'aria-controls': 'orch-chat-panel'"))
  assert.ok(CLIENT_TEXT.includes("'aria-expanded': expanded ? 'true' : 'false'"))
})

test('DX API 注册：window.orchestratorUI 0.1.0；P0/U5 调试入口已删除，只有显式 debug flag', () => {
  assert.ok(CLIENT_TEXT.includes('window.orchestratorUI = orchestratorUI'), '缺少 window.orchestratorUI')
  for (const member of [
    'state: () => panelDiagnosticState()',
    'panel: () => panelDiagnosticSnapshot()',
    'measure: () => measureCanvasCards()',
    'theme: (mode) => setHostThemeMode(mode)',
    'backToConversation: () => exitToConversation()',
    "entry: 'sidebar.panellist'",
  ]) {
    assert.ok(CLIENT_TEXT.includes(member), `DX 接线缺少：${member}`)
  }
  // P1 收尾：旧调试入口整体删除，client 里不能再有任何 window.__orch* 赋值/别名。
  for (const removed of [
    'window.__orchP1 = {',
    'window.__orchP0 = {',
    'window.__orchU5 = {',
    'window.__orchP1.orchestratorUI',
    'window.__orchP1.pluginId',
  ]) {
    assert.equal(CLIENT_TEXT.includes(removed), false, `client.js 仍残留旧调试入口：${removed}`)
  }
  // 200 节点 fixture 只在显式调试开关（localStorage['orch:debug']==='1'）下挂到
  // `window.orchestratorDebug`，不属于生产/DX API。
  assert.ok(CLIENT_TEXT.includes("window.localStorage.getItem('orch:debug') === '1'"))
  assert.ok(CLIENT_TEXT.includes('if (DEBUG_ENABLED) {'))
  assert.ok(CLIENT_TEXT.includes('window.orchestratorDebug = {'))
  assert.ok(CLIENT_TEXT.includes('perf: (count) =>'))
})

// ───────────────────────── 7. stub 冒烟：真跑 client.js apply() 的 DX/i18n 注册 ─────────────────────────

/**
 * 在 Node VM 里加载 client.js（stub 浏览器模块加载器 / react / DOM / 宿主服务），
 * 真跑 `apply(ctx)`，用于断言 DX API 与 locale 注册的**运行时形状**（不是源码字符串）。
 *
 * @param {{layout?: boolean, locale?: boolean}} [options] 是否提供 layout / locale 服务
 * @returns {{window: object, registrations: Array, layoutCalls: Array, registerCalls: Array}}
 */
function loadClientStub (options = {}) {
  const withLayout = options.layout !== false
  const withLocale = options.locale !== false
  // 显式调试开关（DEBUG_ENABLED）在 client 加载时读一次 localStorage。
  const debugLocalStorage = options.debug === true
    ? { getItem: (key) => (key === 'orch:debug' ? '1' : null), setItem () {}, removeItem () {} }
    : undefined
  const registrations = []
  const layoutCalls = []
  const registerCalls = []
  const layout = withLayout ? { selectPanel: (id) => { layoutCalls.push(id) } } : null
  const locale = withLocale
    ? {
        register: (ns, dicts) => { registerCalls.push({ ns, dicts }); return () => {} },
        bind: () => (key, params) => (params === undefined ? key : key),
        getSnapshot: () => ({ active: 'zh', locales: [{ id: 'zh' }, { id: 'en' }], revision: 1 }),
      }
    : null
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
    querySelector: () => null,
    querySelectorAll: () => [],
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
    fetch: async () => { throw new Error('stub: no network') },
    document: documentStub,
    navigator: { userAgent: 'node' },
  }
  sandbox.window = sandbox
  sandbox.self = sandbox
  sandbox.window.addEventListener = () => {}
  sandbox.window.removeEventListener = () => {}
  if (debugLocalStorage !== undefined) sandbox.localStorage = debugLocalStorage
  let module = null
  sandbox.__ModuleLoader__ = {
    load (definition) {
      assert.equal(definition.id, '@liyuera/dsh-orchestrator')
      module = definition.factory((name) => {
        if (name === 'react') return reactStub
        throw new Error(`stub: unexpected require('${name}')`)
      })
    },
  }
  vm.createContext(sandbox)
  vm.runInContext(CLIENT_TEXT, sandbox, { filename: 'orchestrator/client.js' })
  assert.notEqual(module, null, 'client.js 没有通过 window.__ModuleLoader__ 导出模块')

  const ctx = {
    get: (name) => (name === 'sessions' ? { retain () {} } : undefined),
    inject (deps, callback) {
      if (deps.includes('layout') && layout === null) return () => {}
      if (deps.includes('locale') && locale === null) return () => {}
      const scope = {
        effect: (fn) => fn(),
        on: () => () => {},
      }
      if (deps.includes('layout')) scope.layout = layout
      if (deps.includes('locale')) scope.locale = locale
      if (deps.includes('uiSession')) scope.uiSession = undefined
      if (deps.includes('theme')) scope.theme = undefined
      const dispose = callback(scope)
      return () => { if (typeof dispose === 'function') dispose() }
    },
    effect: (fn) => fn(),
    on: () => () => {},
    slots: {
      inject: (_name, callback) => { callback(); return () => {} },
      register: (registrationOptions, component) => {
        registrations.push({ name: registrationOptions.name, options: registrationOptions, component })
        return () => {}
      },
      entries: () => [],
      entriesOfSlot: () => [],
      subscribe: () => () => {},
      provideRoot: () => () => {},
    },
  }
  module.apply(ctx)
  return { window: sandbox.window, registrations, layoutCalls, registerCalls }
}

test('stub smoke：window.orchestratorUI 运行时形状（0.1.0）；默认无 __orch* / debug 入口', async () => {
  const { window, layoutCalls } = loadClientStub()
  const ui = window.orchestratorUI
  assert.notEqual(ui, undefined, 'apply() 后没有 window.orchestratorUI')
  assert.equal(ui.version, '0.1.0')
  for (const method of [
    'openPanel', 'backToConversation', 'getSurface', 'select', 'state', 'getPanel', 'theme', 'measure',
  ]) {
    assert.equal(typeof ui[method], 'function', `DX API 运行时缺少 ${method}()`)
  }
  // 未挂载画布：measure 稳定空形状，select 报 unavailable（不抛）。
  // 跨 VM realm 的对象原型不同，比较前先 JSON 往返（值相同即可）。
  const plain = value => JSON.parse(JSON.stringify(value))
  assert.deepEqual(plain(ui.measure()), { counted: 0, zoom: null, cards: [], bounds: null })
  assert.deepEqual(plain(ui.select('n1')), { ok: false, code: 'unavailable' })
  assert.deepEqual(plain(ui.theme('neon')), { ok: false, code: 'invalid-mode' })
  // 面板/表面快照：Task 6g 主面板 + 原生 Chat + 审批占位。
  const panel = ui.getPanel()
  assert.equal(panel.surface, 'main.panel')
  assert.equal(panel.nativeChat, true)
  assert.equal(panel.approval, 'placeholder')
  assert.equal(panel.permission, 'pinned')
  const surface = ui.getSurface()
  assert.equal(surface.surface, 'main.panel')
  assert.equal(surface.panelKey, 'orchestrator')
  assert.equal(surface.open, false)
  assert.equal(ui.state().surface, 'main.panel')
  assert.equal(ui.state().version, '0.1.0')
  // 「返回对话」走真实退出路径：layout.selectPanel(null)。
  assert.equal(ui.backToConversation().ok, true)
  assert.deepEqual(layoutCalls, [null])
  // P1 收尾：默认没有旧调试入口，也没有 200 节点 fixture 入口。
  assert.equal(window.__orchP1, undefined)
  assert.equal(window.__orchP0, undefined)
  assert.equal(window.__orchU5, undefined)
  assert.equal(window.orchestratorDebug, undefined)
  // 显式调试开关：只有 localStorage['orch:debug']='1' 时才挂 perf(count)。
  const debug = loadClientStub({ debug: true })
  assert.equal(debug.window.__orchP1, undefined)
  assert.equal(typeof debug.window.orchestratorDebug.perf, 'function')
  const perfDenied = await debug.window.orchestratorDebug.perf(200)
  assert.equal(perfDenied.ok, false, '主面板未挂载时 perf 返回 ok:false 而不是抛错')
  assert.equal(perfDenied.reason, 'main-panel-not-mounted')
})

test('stub smoke：ctx.locale.register(orchestrator,{zh,en}) 真调用 + 缺 locale 服务不抛', () => {
  const { registerCalls } = loadClientStub()
  assert.equal(registerCalls.length, 1, '应注册一次 orchestrator 命名空间')
  assert.equal(registerCalls[0].ns, 'orchestrator')
  const dicts = registerCalls[0].dicts
  assert.deepEqual(Object.keys(dicts).sort(), ['en', 'zh'])
  const plain = value => JSON.parse(JSON.stringify(value))
  assert.deepEqual(plain(dicts.zh), { ...ORCH_DICT_ZH })
  assert.deepEqual(plain(dicts.en), { ...ORCH_DICT_EN })
  // locale 服务缺席（宿主未注入）：apply 仍成功，DX API 照常存在（内联字典兜底）。
  const withoutLocale = loadClientStub({ locale: false })
  assert.equal(withoutLocale.registerCalls.length, 0)
  assert.equal(withoutLocale.window.orchestratorUI.version, '0.1.0')
  // layout 缺席：backToConversation 不抛，返回 ok:false（DX 固定错误形状）。
  const noLayout = loadClientStub({ layout: false })
  assert.equal(noLayout.window.orchestratorUI.backToConversation().ok, false)
})

test('画布引擎：measure 卡几何 + locale 切换 refresh + 静态 AX 标签走字典', () => {
  assert.ok(CLIENT_TEXT.includes('function getCardGeometry()'), '引擎缺少卡片几何')
  assert.ok(CLIENT_TEXT.includes('counted: cards.length'), 'measure 必须返回 counted')
  assert.ok(CLIENT_TEXT.includes('getCardGeometry,'), '引擎未暴露 getCardGeometry')
  assert.ok(CLIENT_TEXT.includes('translate: (key, params) => t(key, params)'), '画布引擎未接 i18n')
  assert.ok(CLIENT_TEXT.includes("translate('ax.tree')"), '树 aria-label 未走字典')
  assert.ok(CLIENT_TEXT.includes("translate('ax.collapse'"), '折叠 aria-label 未走字典')
  assert.ok(CLIENT_TEXT.includes('engineRef.current.refresh()'), '语言切换未 refresh 画布')
})

// ───────────────────────── 8. 修复轮：卡片动作键盘可达 / 菜单键盘 / roving 恢复 ─────────────────────────

test('键盘可达：卡片内按钮/输入框为交互目标，Enter/Space 交还原生（不被 select 抢）', () => {
  // 交互目标判定（composedPath 上最近的元素信息）。
  for (const info of [
    { tagName: 'BUTTON' },
    { tagName: 'button', hasAct: true },
    { tagName: 'INPUT' },
    { tagName: 'TEXTAREA' },
    { tagName: 'SELECT' },
    { tagName: 'DIV', contentEditable: true },
    { tagName: 'DIV', hasAct: true },
    { tagName: 'SPAN', hasCollapse: true },
  ]) {
    assert.equal(isInteractiveKeyTarget(info), true, `应判定为交互目标：${JSON.stringify(info)}`)
  }
  for (const info of [null, {}, { tagName: 'DIV' }, { tagName: 'SPAN' }, { tagName: 'BUTTON', hasAct: false }]) {
    if (info !== null && info.tagName === 'BUTTON') continue
    assert.equal(isInteractiveKeyTarget(info), false, `不应判定为交互目标：${JSON.stringify(info)}`)
  }
  // 交互控件上 Enter/Space：native（不 preventDefault → 原生按钮激活）。
  assert.deepEqual(treeKeyIntent('Enter', true), { action: 'native', preventDefault: false, stopPropagation: false })
  assert.deepEqual(treeKeyIntent(' ', true), { action: 'native', preventDefault: false, stopPropagation: false })
  assert.deepEqual(treeKeyIntent('ArrowDown', true), { action: 'native', preventDefault: false, stopPropagation: false })
  // 卡片上 Enter/Space：select（preventDefault，避免滚动/触发默认行为）。
  assert.deepEqual(treeKeyIntent('Enter', false), { action: 'select', preventDefault: true, stopPropagation: false })
  assert.deepEqual(treeKeyIntent(' ', false), { action: 'select', preventDefault: true, stopPropagation: false })
  // 卡片 keydown 必须走同一个裁决，且 native 分支在 preventDefault 之前返回。
  const keydown = CLIENT_TEXT.slice(CLIENT_TEXT.indexOf('const onNodesKeyDown ='), CLIENT_TEXT.indexOf('const onNodesDblClick ='))
  assert.ok(keydown.includes('const origin = interactiveKeyOrigin(event)'), '未识别卡片内交互目标')
  assert.ok(keydown.includes('treeKeyIntent(event.key, origin !== null)'), '未用 treeKeyIntent 裁决')
  assert.ok(keydown.includes('if (intent.action === \'native\') return'), '交互控件上的按键没有交还原生')
  assert.ok(keydown.includes('if (intent.preventDefault) event.preventDefault()'), 'preventDefault 应由裁决统一执行')
  // composedPath 识别按钮/输入框/data-act/data-collapse。
  assert.ok(CLIENT_TEXT.includes('event.composedPath()'), '交互目标识别应走 composedPath（shadow 事件重定向）')
  assert.ok(CLIENT_TEXT.includes('isInteractiveKeyTarget(info)'), '未使用纯函数判定交互目标')
})

test('键盘可达：Esc/← 从动作按钮回卡片；卡片动作/折叠按钮跟随 roving tabindex', () => {
  assert.deepEqual(treeKeyIntent('Escape', true), { action: 'focus-card', preventDefault: true, stopPropagation: true })
  assert.deepEqual(treeKeyIntent('ArrowLeft', true), { action: 'focus-card', preventDefault: true, stopPropagation: true })
  assert.deepEqual(treeKeyIntent('Escape', false), { action: 'none', preventDefault: false, stopPropagation: false })
  const keydown = CLIENT_TEXT.slice(CLIENT_TEXT.indexOf('const onNodesKeyDown ='), CLIENT_TEXT.indexOf('const onNodesDblClick ='))
  assert.ok(keydown.includes("if (intent.action === 'focus-card')"), 'Esc/← 未回卡片')
  assert.ok(keydown.includes('focusNodeById(id)'), 'Esc/← 未把焦点还给卡片')
  // 卡片动作按钮/折叠胶囊的 tabindex 跟随 roving（只有焦点卡片是 0）。
  assert.ok(CLIENT_TEXT.includes("tabindex=\"${isRoving ? '0' : '-1'}\""), '动作按钮 tabindex 未跟随 roving')
  assert.ok(CLIENT_TEXT.includes('function applyRovingTabindex()'), '缺少 roving 刷新')
  assert.ok(CLIENT_TEXT.includes("element.querySelectorAll('.actions button, [data-collapse]')"), 'applyRovingTabindex 未覆盖卡片内控件')
  // 焦点卡片展示动作行（Tab 进入后按钮可见）。
  assert.ok(CLIENT_TEXT.includes('.node:focus .actions,.node:focus-within .actions{display:flex}'), '焦点卡片未展示动作行')
})

test('键盘菜单：Shift+F10 / 右键菜单键 / M 打开 #ctxMenu，↑↓/Home/End 移动、Enter 原生触发、Esc 回卡片', () => {
  // 菜单项导航纯函数（首尾循环 / 无当前项时落首/末）。
  assert.equal(nextMenuIndex(-1, 'ArrowDown', 5), 0)
  assert.equal(nextMenuIndex(-1, 'ArrowUp', 5), 4)
  assert.equal(nextMenuIndex(4, 'ArrowDown', 5), 0)
  assert.equal(nextMenuIndex(0, 'ArrowUp', 5), 4)
  assert.equal(nextMenuIndex(2, 'Home', 5), 0)
  assert.equal(nextMenuIndex(2, 'End', 5), 4)
  assert.equal(nextMenuIndex(2, 'ArrowDown', 0), -1)
  assert.equal(nextMenuIndex(-1, 'Escape', 5), -1)
  // 卡片上 F10/M/ContextMenu 的意图 = menu；交互控件上不抢。
  assert.equal(treeKeyIntent('F10', false).action, 'menu')
  assert.equal(treeKeyIntent('ContextMenu', false).action, 'menu')
  assert.equal(treeKeyIntent('m', false).action, 'menu')
  assert.equal(treeKeyIntent('M', false).action, 'menu')
  assert.equal(treeKeyIntent('m', true).action, 'native')
  // 客户端接线：Shift+F10 判定、开菜单保焦点、菜单键盘、Esc 关闭还焦点。
  assert.ok(CLIENT_TEXT.includes("event.key === 'F10' && event.shiftKey === true"), '缺少 Shift+F10')
  assert.ok(CLIENT_TEXT.includes('isMenuShortcut(event)'), '缺少菜单快捷键判定')
  assert.ok(CLIENT_TEXT.includes('openCardMenu(id)'), '缺少卡片菜单打开入口')
  assert.ok(CLIENT_TEXT.includes('function openCardMenu(id)'), '缺少 openCardMenu 实现')
  assert.ok(CLIENT_TEXT.includes('ctxMenuEl.addEventListener(\'keydown\', onMenuKeyDown)'), '菜单未挂键盘监听')
  assert.ok(CLIENT_TEXT.includes('nextMenuIndex(current, event.key, items.length)'), '菜单未用 ↑↓ 导航')
  assert.ok(CLIENT_TEXT.includes('ctxMenuEl.querySelectorAll(\'button[role="menuitem"]\')'), '菜单项须 role=menuitem')
  assert.ok(CLIENT_TEXT.includes('items[next].focus()'), '菜单↑↓未移动焦点')
  // Esc：关闭菜单并还焦点（hideMenu 里 focus 回 menuReturnFocus）。
  const menuKeydown = CLIENT_TEXT.slice(CLIENT_TEXT.indexOf('const onMenuKeyDown ='), CLIENT_TEXT.indexOf('function nodeMenu('))
  assert.ok(menuKeydown.includes("event.key === 'Escape'"), '菜单 Esc 未处理')
  assert.ok(menuKeydown.includes('hideMenu()'), '菜单 Esc 未关闭')
  assert.ok(CLIENT_TEXT.includes('returnTo.focus()'), '菜单关闭未还焦点到卡片')
})

test('roving 焦点跨重渲染（locale refresh / setData）保持；最小缩放 45% 且节点内容不隐藏', () => {
  // 恢复计划：节点还在 → 原卡片/原控件；节点折叠/删除 → 可视树首个（fallback）。
  assert.deepEqual(focusRestorePlan({ nodeId: 'a', control: 'node' }, ['p', 'a', 'b']), {
    nodeId: 'a', control: 'node', fallback: false,
  })
  assert.deepEqual(focusRestorePlan({ nodeId: 'a', control: 'act:chat' }, ['a']), {
    nodeId: 'a', control: 'act:chat', fallback: false,
  })
  assert.deepEqual(focusRestorePlan({ nodeId: 'a', control: 'collapse' }, ['a']), {
    nodeId: 'a', control: 'collapse', fallback: false,
  })
  assert.deepEqual(focusRestorePlan({ nodeId: 'gone', control: 'node' }, ['p', 'b']), {
    nodeId: 'p', control: 'node', fallback: true,
  })
  assert.equal(focusRestorePlan({ nodeId: 'gone' }, []), null, '空树没有可恢复落点')
  assert.equal(focusRestorePlan(null, ['a']), null)
  assert.equal(focusRestorePlan({ nodeId: '' }, ['a']), null)
  // 引擎接线：render 包装捕获→重建→恢复，内部递归走 renderOnce（避免重复捕获/丢失）。
  assert.ok(CLIENT_TEXT.includes('function captureCanvasFocus()'), '缺少重渲染前焦点捕获')
  assert.ok(CLIENT_TEXT.includes('function restoreCanvasFocus(snapshot)'), '缺少重渲染后焦点恢复')
  assert.ok(CLIENT_TEXT.includes('focusRestorePlan(snapshot, visibleOrder())'), '恢复未用共享计划函数')
  assert.ok(CLIENT_TEXT.includes('function renderOnce()'), '缺少 renderOnce 内层渲染')
  const renderWrapper = CLIENT_TEXT.slice(CLIENT_TEXT.indexOf('function render() {'), CLIENT_TEXT.indexOf('function renderOnce() {'))
  assert.ok(renderWrapper.includes('captureCanvasFocus()'), 'render 包装未捕获焦点')
  assert.ok(renderWrapper.includes('renderOnce()'), 'render 包装未调用内层渲染')
  assert.ok(renderWrapper.includes('restoreCanvasFocus(focusSnapshot)'), 'render 包装未恢复焦点')
  // 用户 2026-12-06：最小缩放 45%，取消低缩放「small」精简档——节点内容在任何缩放下都可见。
  assert.ok(CLIENT_TEXT.includes('const ZOOM_MIN = 0.45'), '最小缩放必须是 45%')
  assert.equal(CLIENT_TEXT.includes('data-zoom-tier'), false, '不得再保留按缩放隐藏节点内容的档位')
  assert.ok(CLIENT_TEXT.includes('refresh() {'), '缺少 locale refresh 入口')
  const refresh = CLIENT_TEXT.slice(CLIENT_TEXT.indexOf('refresh() {'), CLIENT_TEXT.indexOf('showShortcuts,'))
  assert.ok(refresh.includes('render()'), 'locale refresh 未走 render 包装')
  const setData = CLIENT_TEXT.slice(CLIENT_TEXT.indexOf('function setData(next)'), CLIENT_TEXT.indexOf('function setSelected('))
  assert.ok(setData.includes('render()'), 'setData 未走 render 包装')
  assert.ok(CLIENT_TEXT.includes('getFocusId: () => rovingId'), 'getFocusId 未保留')
})

test('DX 修复：getNodes/getNodeState 透传真实数据，setTheme 是 theme 别名', () => {
  const nodes = [{ id: 'n1', title: '登录接口' }, { id: 'n2', title: '登录页面' }]
  const ui = createOrchestratorUI({
    nodes: () => nodes,
    nodeState: (id) => (id === 'n1' ? { id, state: 'focused', selected: true, rel: 'self' } : null),
    theme: (mode) => ({ ok: true, source: 'host', theme: mode }),
  })
  assert.deepEqual(ui.getNodes(), nodes)
  assert.deepEqual(ui.getNodeState('n1'), { id: 'n1', state: 'focused', selected: true, rel: 'self' })
  assert.equal(ui.getNodeState('missing'), null)
  assert.equal(createOrchestratorUI().getNodeState('n1'), null)
  // setTheme 与 theme 同一实现（返回形状一致）。
  assert.deepEqual(ui.setTheme('dark'), ui.theme('dark'))
  assert.deepEqual(createOrchestratorUI().setTheme('dark'), { ok: false, code: 'unavailable' })
  // client 引擎真正提供数据源（getNodes/getNodeState 快照函数）。
  assert.ok(CLIENT_TEXT.includes('function getNodesSnapshot()'), '引擎缺少 getNodes 快照')
  assert.ok(CLIENT_TEXT.includes('function getNodeStateSnapshot(id)'), '引擎缺少 getNodeState 快照')
  assert.ok(CLIENT_TEXT.includes('getNodes: getNodesSnapshot'), '引擎 API 未暴露 getNodes')
  assert.ok(CLIENT_TEXT.includes('getNodeState: getNodeStateSnapshot'), '引擎 API 未暴露 getNodeState')
  assert.ok(CLIENT_TEXT.includes('nodes: () => {'), 'DX 未接线 getNodes')
  assert.ok(CLIENT_TEXT.includes('nodeState: (id) => {'), 'DX 未接线 getNodeState')
  assert.ok(CLIENT_TEXT.includes('return engine.select(nodeId, tab, options)'), 'DX select 未透传 focus 选项')
})

test('i18n 修复：审批占位整句与 ? 帮助浮层（含 O 行）走字典', () => {
  assert.ok(CLIENT_TEXT.includes("t('detail.approvalNote')"), '审批占位整句未走 t()')
  assert.ok(CLIENT_TEXT.includes("'data-orch-approval-note': 'true'"), '审批占位整句缺少稳定标记')
  assert.ok(CLIENT_TEXT.includes('data-i18n="shortcuts.title"'), '帮助浮层标题未走字典')
  assert.ok(CLIENT_TEXT.includes('data-i18n="shortcuts.panel"'), '帮助浮层 O 行未走字典')
  assert.ok(CLIENT_TEXT.includes('data-i18n="shortcuts.close"'), '「知道了」未走字典')
  assert.ok(CLIENT_TEXT.includes('data-i18n="shortcuts.state.default"'), '六态演示 caption 未走字典')
  assert.ok(CLIENT_TEXT.includes('function applyShortcutsI18n()'), '缺少帮助浮层 i18n 应用器')
  assert.ok(CLIENT_TEXT.includes("shortcutsEl.querySelectorAll('[data-i18n]')"), '帮助浮层未按标记应用翻译')
  assert.ok(CLIENT_TEXT.includes('applyShortcutsI18n()'), '静态标签刷新未带上帮助浮层')
})

test('stub smoke：DX getNodes/getNodeState 在无画布时稳定空形状，setTheme 别名存在', () => {
  const { window } = loadClientStub()
  const ui = window.orchestratorUI
  const plain = value => JSON.parse(JSON.stringify(value))
  assert.deepEqual(plain(ui.getNodes()), [], '未挂载画布时 getNodes() 为空数组')
  assert.equal(ui.getNodeState('missing'), null, '未挂载画布时 getNodeState() 为 null')
  assert.equal(typeof ui.setTheme, 'function', 'DX 缺少 setTheme 别名')
  const themed = plain(ui.setTheme('dark'))
  assert.equal(themed.ok, true, '主题服务缺席时 setTheme 退化成只切画布（同步返回）')
  assert.equal(themed.source, 'canvas')
  assert.equal(themed.theme, 'dark')
})


test('P3-14 补漏：画布项目卡有启动/继续引擎按钮（engineRunBtn）', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  assert.ok(client.includes('id="engineRunBtn"'), '缺少引擎启动按钮')
  assert.ok(client.includes('启动引擎'), '启动按钮文案缺失')
  assert.ok(client.includes('引擎运行中'), '运行态文案缺失')
  assert.ok(client.includes('setEngineRunning'), '缺少 setEngineRunning 同步接口')
  assert.ok(client.includes("data-action=\"start\""), '缺少 start 动作')
})

test('运行态同步接受 idle（待启动）与 done（已完成），不会被归一化成 live', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  assert.ok(client.includes("state === 'paused' || state === 'stopped' || state === 'idle' || state === 'done'"),
    'setRunState 必须接受 idle/done')
})


test('P5-07：总览卡运行态与画布一致（running+引擎未启动 → 待启动）', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  assert.ok(client.includes("'hub.status.idle': '待启动'"), '缺少待启动文案')
  assert.ok(client.includes('hub.status.stopped'), '缺少已停止文案')
  assert.ok(client.includes('projectStatusMeta(project.status, project.runtime)'), '总览卡未使用 runtime 判定')
  assert.ok(client.includes('runtime.stalled === true'), '总览卡缺少引擎空转（全受阻）判定')
  assert.ok(client.includes('runtime.engineRunning !== true'), '缺少引擎未运行判定')
  // 全受阻的项目在总览也不能显示绿色的「运行中」（与画布 blocked modechip 同口径）。
  assert.ok(client.includes('PROJECT_STATUS_META.blocked'), '总览卡缺少受阻档')
  assert.ok(client.includes("'hub.status.blocked': '受阻'"), '缺少受阻文案')
})

test('P2.6：创建用 modal；生成计划留在画布；项目节点内嵌主控会话；空项目隐藏面板/FAB', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  // 1) 创建项目 = 弹窗（不是内联表单）
  assert.ok(client.includes("'data-orch-modal': 'create-project'"), '缺少创建项目弹窗')
  assert.ok(client.includes('orch-modal-backdrop'), '缺少弹窗遮罩')
  // 2) 空项目不显示悬浮窗/FAB
  assert.ok(client.includes('emptyNoPlan'), '缺少空项目隐藏面板/FAB 的判据')
  // 3) 合成项目节点 + 项目节点内嵌主控会话（裸 SessionId retain）
  assert.ok(client.includes("const PROJECT_NODE_ID = '__project__'"), '缺少合成项目节点 id')
  assert.ok(client.includes('plainSessionId'), '缺少主控会话直连 retain')
  // 4) 「开始规划」不再打开/跳转会话
  const start = client.indexOf('const createPlanDraft = React.useCallback')
  const end = client.indexOf('}, [data.project, planDraftBusy, showToast])', start)
  assert.ok(start !== -1 && end > start, '找不到 createPlanDraft')
  const body = client.slice(start, end + 40)
  assert.equal(body.includes('openSession'), false, '开始规划不应跳转会话')
  assert.ok(body.includes('setShowProjectNode(true)'), '开始规划后应显示项目节点')
  assert.ok(body.includes("nodeId: PROJECT_NODE_ID"), '开始规划后应选中项目节点')
})

test('P2.7：顶部不再有「主控会话」按钮；待人工提醒按插件样式（徽标+小按钮）', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  assert.equal(client.includes("'data-orch-act': 'open-planner'"), false, '顶部不应再有主控会话按钮')
  // 待人工提醒：圆形徽标 + 与 .orch-btn 同语言的小号描边按钮（不是裸文本链接/原生按钮）
  assert.ok(client.includes('.orch-cp-alert .a-ic{width:14px;height:14px;border-radius:50%'), '缺少圆形提示徽标')
  assert.ok(client.includes('.orch-cp-alert .a-act{flex:none;align-self:center;border:1px solid'), '待人工动作应为描边小按钮')
  assert.ok(client.includes('.orch-cp-alert .a-act:hover'), '缺少按钮 hover 态')
  assert.ok(client.includes('.human-banner .hb-ic{width:14px;height:14px;border-radius:50%'), '画布横幅应使用同款徽标')
  // 面板是 light DOM：必须使用 --orch-* tokens 的样式，而不是 shadow 里那套 --red/--amber。
  assert.ok(client.includes('color-mix(in srgb,var(--orch-red) 7%,var(--orch-card))'), '面板提示缺少 light DOM 样式')
  assert.ok(client.includes('.orch-cp-alert .a-act{flex:none;align-self:center;border:1px solid color-mix(in srgb,var(--orch-red)'), '面板动作按钮缺少 light DOM 描边样式')
})


test('P2.8 + 用户 2026-12-06：节点水平间距 252（168 再 +50%）/ GAPY 52，与项目删除入口', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  assert.ok(client.includes('const GAPX = 252'), '水平间距应在 168 基础上 +50%（252）')
  assert.ok(client.includes('const GAPY = 52'), '垂直间距保持翻倍后的 52（本次不动）')
  assert.ok(client.includes("'data-orch-act': 'delete-project'"), '顶栏缺少删除项目按钮')
  assert.ok(client.includes("'data-orch-act': 'confirm-delete-project'"), '缺少删除确认按钮')
  assert.ok(client.includes("action: 'delete'"), '删除请求应走 action:delete')
})

test('P2.9：新建/删除项目弹窗主按钮组右对齐', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  assert.ok(client.includes('.orch-create-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px}'), '弹窗按钮组应右对齐')
})

test('P2.10：删除项目弹窗按钮组与说明文字间距 +200%', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  assert.ok(client.includes('orch-create-actions orch-delete-actions'), '删除弹窗按钮组缺少专用 class')
  assert.ok(client.includes('.orch-delete-actions{margin-top:18px}'), '删除弹窗说明与按钮间距应为 18px')
})

test('P2.15 语义按钮统一：常态镂空 / hover 填充+白字；批准绿 驳回红', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  // 三色语义 variant + --tone 驱动
  for (const [name, value] of [['danger', 'var(--orch-red)'], ['warn', 'var(--orch-amber)'], ['success', 'var(--orch-green)']]) {
    assert.ok(client.includes(`.orch-btn-${name}{--tone:${value}}`), `缺少 .orch-btn-${name} 的 --tone`)
  }
  assert.ok(client.includes('.orch-btn-danger,.orch-btn-warn,.orch-btn-success{background:transparent;'), '常态应为镂空（透明底）')
  assert.ok(client.includes('.orch-btn-danger:hover,.orch-btn-warn:hover,.orch-btn-success:hover{background:var(--tone)'), 'hover 应填充 --tone')
  assert.ok(client.includes('color:#fff}'), 'hover 文字应为白色')
  assert.ok(client.includes('.orch-btn-warn:disabled'), '缺少 disabled 态')
  // 审批按钮映射：批准=success，驳回=warn
  for (const act of ['approve-plan', 'approve-gate', 'approve-proposal']) {
    assert.match(client, new RegExp(`className: 'orch-btn orch-btn-success',\\s*'data-orch-act': '${act}'`), `${act} 应为绿色 success`)
  }
  for (const act of ['reject-plan', 'reject-gate', 'reject-proposal']) {
    assert.match(client, new RegExp(`className: 'orch-btn orch-btn-danger',\\s*'data-orch-act': '${act}'`), `${act} 应使用删除色 danger`)
  }
  // 画布内暂停/停止同规范
  assert.ok(client.includes('.tbtn.warn{background:transparent;'), '画布暂停按钮常态应镂空')
  assert.ok(client.includes('.tbtn.danger:hover{background:var(--red-solid)'), '画布停止按钮 hover 应填充')
})

test('P2.13：画布图例单行，不与小地图重叠', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  // 图例单行（不再 wrap 成两行顶到 minimap 上）
  assert.ok(client.includes('flex-wrap:nowrap;white-space:nowrap;max-width:min(680px,calc(100% - 32px))'), '图例应强制单行并放宽最大宽度')
  // 小地图底边在 56px，图例单行高度约 30px（16+30+10=56 → 不重叠）
  assert.ok(client.includes('.minimap{left:16px;bottom:56px'), '缺少小地图定位规则')
})

test('P2.14：弹窗层级高于悬浮面板', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  const modal = /\.orch-modal-backdrop\{[^}]*z-index:(\d+)/.exec(client)
  const panel = /\.orch-panel\{[^}]*z-index:(\d+)/.exec(client)
  assert.notEqual(modal, null, '缺少弹窗遮罩规则')
  assert.notEqual(panel, null, '缺少悬浮面板规则')
  assert.ok(Number(modal[1]) > Number(panel[1]), `弹窗 z-index(${modal[1]}) 必须高于面板(${panel[1]})`)
})

test('P2.15 UI 规范文档存在且覆盖三色与层级', async () => {
  const { readFileSync, existsSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const doc = join(root, 'docs', 'superpowers', 'specs', '2026-11-21-orchestrator-ui-button-spec.md')
  assert.ok(existsSync(doc), '缺少 UI 按钮规范文档')
  const text = readFileSync(doc, 'utf8')
  for (const key of ['orch-btn-danger', 'orch-btn-warn', 'orch-btn-success', 'z-index', 'hover', '右对齐']) {
    assert.ok(text.includes(key), `规范文档缺少 ${key}`)
  }
  // README 是用户文档（是什么/怎么用/怎么装），开发规范链接放在 DETAIL.md。
  const detail = readFileSync(join(root, 'orchestrator', 'DETAIL.md'), 'utf8')
  assert.ok(detail.includes('2026-11-21-orchestrator-ui-button-spec.md'), 'DETAIL.md 应链接 UI 规范')
})


test('P2.16：审批块仅警告色描边无底色；CSS 有过渡动画', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  // 审批块：警告色边框 + 透明底
  assert.ok(/\.orch-approval\{[^}]*border:1px solid color-mix\(in srgb,var\(--orch-amber\) 48%/.test(client), '审批块应为警告色描边')
  assert.ok(/\.orch-approval\{[^}]*background:transparent/.test(client), '审批块不应加底色')
  // 过渡动画：基础按钮 / 画布节点 transform / 弹窗入场 / 动效降级
  assert.ok(client.includes('transition:background-color .14s ease,border-color .14s ease,color .14s ease,box-shadow .14s ease,opacity .14s ease'), '基础按钮缺少过渡')
  assert.ok(client.includes('outline-color .16s,transform .16s'), '画布节点 hover 位移缺少过渡')
  assert.ok(client.includes('@keyframes orch-modal-in'), '弹窗缺少入场动画')
  assert.ok(client.includes('.orch-modal,.orch-modal-backdrop{animation:none}'), 'reduced-motion 应关闭弹窗动画')
})

test('P2.17：计划审批门禁不再渲染「影响门禁」块（只认 sys:gate-）', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  assert.match(client, /const gatePending[\s\S]{0,400}?startsWith\('sys:gate-'\)/, '影响门禁判定必须限定 sys:gate- 前缀')
  // 计划门禁只认顶层 sys:plan-approval-v<N>（子审批节点 -sub- 单独展示）
  assert.match(client, /\/\^sys:plan-approval-v\\d\+\$\//, '缺少计划门禁判定（顶层门禁正则）')
})

test('P6-01：画布读写走订阅发布（SSE + 命令通道），不再轮询', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  // 订阅通道
  assert.ok(client.includes("const PUBSUB_PATH = '/api/orchestrator/subscribe'"), '缺订阅路径')
  assert.ok(client.includes('new Ctor(`${PUBSUB_PATH}?${params.toString()}`)'), '缺 EventSource 订阅')
  assert.ok(client.includes("event.type === 'command-result'"), '缺命令结果回传处理')
  // 写通道
  assert.ok(client.includes("const COMMAND_PATH = '/api/orchestrator/command'"), '缺命令路径')
  assert.ok(client.includes('const commandType = COMMAND_TYPES.get(url)'), 'postJson 未接命令通道')
  assert.ok(client.includes('await psWaitReady()'), '命令发送前应等订阅就绪')
  // 不再 2s 轮询
  assert.equal(client.includes('setInterval(() => {'), false, '画布不应再有轮询 setInterval')
  assert.equal(client.includes('更新项目/节点/执行面，不切 loading 相位（2s 轮询用）'), false, '轮询注释应移除')
  // 读取走订阅（初始 projects/state 由 SSE 推送；仅断线降级 GET）
  assert.ok(client.includes("event.type === 'projects'"), '缺 projects 推送处理')
  assert.ok(client.includes("event.type === 'state'"), '缺 state 推送处理')
})

test('P6-04：画布按钮回调包含 onUiAction（否则 ui.log 不落盘）', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  assert.ok(client.includes('callbacksRef.current = { onSelect, onOpenChat, onOpenDetail, onDeselect, onCloseOverlay, onRefresh, onNotice, onUiAction, onEngineAction }'),
    'callbacksRef 必须包含 onUiAction')
  assert.ok(client.includes('function reportUiAction(action, detail)'), '缺少画布按钮日志上报函数')
  assert.ok(client.includes("type: 'ui-action'"), '缺少 ui-action 命令')
})

test('P6-06：命令通道优先用 payload.sessionId 作为认证身份（session/open 断言）', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  assert.ok(client.includes("sessionId: (typeof payload?.sessionId === 'string' && payload.sessionId !== '')"),
    'psSendCommand 应优先使用 payload.sessionId')
  assert.ok(client.includes('否则宿主按“当前外壳会话的 cwd”校验项目所有权 → 404 unknown-project'), '缺少回归注释')
})

test('用户 2026-12-06：新项目落地页 = DSH 新会话构图（无 workspace/preset/工作树/权限/模型）', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { dirname, join } = await import('node:path')
  const client = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'client.js'), 'utf8')
  const start = client.indexOf('function ProjectLanding(')
  const end = client.indexOf('function SubagentMonitor(', start)
  assert.ok(start !== -1 && end > start, '找不到 ProjectLanding')
  const body = client.slice(start, end)
  assert.ok(body.includes("'data-orch-landing': 'composer'"), '缺少新会话式 composer')
  assert.ok(body.includes("className: 'orch-brand-name'"), '缺少 Lattice 标题')
  assert.ok(body.includes('`v${ORCHESTRATOR_VERSION}`'), '版本徽标应读构建注入的版本号')
  assert.ok(body.includes('h(LatticeMark'), '品牌图标应使用插件图标')
  assert.ok(body.includes("'data-orch-act': 'start-plan'"), '发送键应复用生成计划动作名')
  // 图片/文件：粘贴、选择、移除与缩略图/文件卡都挂在 composer 上。
  assert.ok(body.includes('onPaste'), '缺少粘贴附件处理')
  assert.ok(body.includes("'data-orch-act': 'attach'"), '缺少选择文件入口')
  assert.ok(body.includes("'data-orch-attachments'"), '缺少附件轨道')
  assert.ok(body.includes("'data-orch-act': 'remove-attachment'"), '缺少移除附件入口')
  assert.ok(body.includes("type: 'file'"), '缺少文件选择 input')
  assert.ok(body.includes('attachmentsSupported !== true'), '缺少旧宿主能力门禁')
  assert.ok(client.includes('attachmentsSupported: data.capabilities'), '落地页未接宿主 capabilities')
  // FileList 是 live 视图：必须先 Array.from 再清空 input，否则 + 选的文件会“消失”。
  const pickIndex = body.indexOf('Array.from(picked)')
  const clearIndex = body.indexOf("event.currentTarget.value = ''")
  assert.ok(pickIndex !== -1, '缺少 FileList 静态拷贝')
  assert.ok(clearIndex !== -1, '缺少 input 清空')
  assert.ok(pickIndex < clearIndex, '必须先拷贝 FileList 再清空 input')
  // 客户端与服务端的附件限额必须一致（drift 守卫）。
  assert.ok(client.includes(`const LANDING_MAX_ATTACHMENTS = ${MAX_PLAN_ATTACHMENTS}`), '附件数量上限与 host 不一致')
  assert.ok(client.includes(`const LANDING_MAX_ATTACHMENT_BYTES = ${MAX_PLAN_ATTACHMENT_BYTES / (1024 * 1024)} * 1024 * 1024`), '单附件上限与 host 不一致')
  assert.ok(client.includes(`const LANDING_MAX_ATTACHMENT_TOTAL_BYTES = ${MAX_PLAN_ATTACHMENT_TOTAL_BYTES / (1024 * 1024)} * 1024 * 1024`), '附件总大小上限与 host 不一致')
  for (const banned of ['<select', '工作树', '完全权限', '模型选择', '预设模式']) {
    assert.equal(body.includes(banned), false, `落地页不应包含 ${banned}`)
  }
})
