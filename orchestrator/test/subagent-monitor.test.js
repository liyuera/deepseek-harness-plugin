/**
 * 顶栏「子智能体」运行监控（用户 2026-12-03）：
 *
 *   1. shared 模型：项目里每个节点会话 = 一个子智能体；running/verifying 进「运行中」，
 *      跑过/开过会话的进「历史」，时长取最近 attempt，运行中未结束的行标 live；
 *   2. client 守卫：chip 在项目顶栏（counts 之前）、hover/Esc/点击都能开关、popover 分
 *      「运行中 / 历史」两段、每行点击 = 选中节点 + 打开对话（历史会话直接嵌回，不再新建）；
 *   3. CSS 守卫：popover 绝对定位在 chip 下方且层级高于悬浮面板；脉冲在 reduced-motion
 *      下停止。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildSubagentMonitor, formatSubagentDuration } from '../src/shared/detail.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT_TEXT = readFileSync(join(HERE, '..', 'client.js'), 'utf8')

/** 取出 client 里某个 ``const NAME = `…` `` 模板字符串的内容。 */
function templateLiteral (name) {
  const marker = `const ${name} = \``
  const start = CLIENT_TEXT.indexOf(marker)
  assert.notEqual(start, -1, `client.js 里找不到 ${marker}`)
  const bodyStart = start + marker.length
  const bodyEnd = CLIENT_TEXT.indexOf('`', bodyStart)
  assert.notEqual(bodyEnd, -1, `${marker} 没有闭合`)
  return CLIENT_TEXT.slice(bodyStart, bodyEnd)
}

const NODES = [
  { id: 'root', kind: 'project', name: '项目', status: 'running', chatSessionId: 's-root' },
  { id: 'phase', kind: 'phase', name: '阶段', status: 'ready' },
  { id: 'task-b', kind: 'task', name: '补测试', status: 'done', chatSessionId: 's-b', chatParentSessionId: 'driver-1' },
  { id: 'task-a', kind: 'task', name: '实现接口', status: 'running', chatSessionId: 's-a', chatParentSessionId: 'driver-1' },
  { id: 'task-d', kind: 'task', name: '手动开会话', status: 'ready', chatSessionId: 's-d', chatParentSessionId: 'driver-1' },
  { id: 'task-e', kind: 'task', name: '跑过但会话缺', status: 'failed' },
  { id: 'task-f', kind: 'task', name: '没跑过', status: 'ready' },
  { id: 'task-g', kind: 'task', name: '运行中但还没 attempt', status: 'running' },
  { id: 'sys', kind: 'task', name: '系统节点', status: 'running', system: true, chatSessionId: 's-sys' },
]

const EXECUTION = {
  attempts: [
    { nodeId: 'task-a', attemptNo: 1, startedAt: 1_000, endedAt: null, cost: { tokensIn: 1200, tokensOut: 300 } },
    { nodeId: 'task-b', attemptNo: 1, startedAt: 2_000, endedAt: 5_000 },
    { nodeId: 'task-b', attemptNo: 2, startedAt: 6_000, endedAt: 10_000 },
    { nodeId: 'task-e', attemptNo: 1, startedAt: 3_000, endedAt: 4_000 },
  ],
}

test('buildSubagentMonitor: 计划审批门 = 审批员子智能体（有会话才列，时长用节点起止）', () => {
  const nodes = [
    { id: 'sys:plan-approval-v1', kind: 'gate', name: '计划审批 v1', status: 'done', system: true, chatSessionId: 's-gate-1', createdAt: 1_000, updatedAt: 9_000 },
    { id: 'sys:plan-approval-v2', kind: 'gate', name: '计划审批 v2', status: 'awaiting-human', system: true },
    { id: 'sys:other', kind: 'gate', name: '其它系统门', status: 'done', system: true, chatSessionId: 's-x' },
  ]
  const model = buildSubagentMonitor(nodes, { attempts: [] }, { now: 20_000 })
  assert.deepEqual(model.history.map(row => row.id), ['sys:plan-approval-v1'], '只有跑过（有会话）的计划门进历史')
  const row = model.history[0]
  assert.equal(row.sessionId, 's-gate-1')
  assert.equal(row.durationMs, null, '门禁没有 attempt：时长留空（不编造）')
  assert.equal(model.total, 1, '其它系统门 / 没跑过的门不算子智能体')
})

test('buildSubagentMonitor: 运行中/历史分组 + 最近 attempt 时长', () => {
  const model = buildSubagentMonitor(NODES, EXECUTION, { now: 11_000 })
  assert.equal(model.total, 5, '项目/系统节点不算子智能体；没跑过/没会话的节点不出现')

  assert.deepEqual(model.running.map(row => row.id).sort(), ['task-a', 'task-g'])
  const running = model.running.find(row => row.id === 'task-a')
  assert.equal(running.durationMs, 10_000, '运行中时长 = now - startedAt')
  assert.equal(running.live, true, 'attempt 还没结束 → 行需要每秒走表')
  assert.equal(running.tokens, 1_500, '有真实 token 计量时透出（没有就 null）')
  assert.equal(running.sessionId, 's-a')
  const noAttempt = model.running.find(row => row.id === 'task-g')
  assert.equal(noAttempt.durationMs, null, '运行中但没 attempt 时长未知，不能伪造成 0 秒')
  assert.equal(noAttempt.live, false)

  assert.deepEqual(model.history.map(row => row.id), ['task-b', 'task-e', 'task-d'],
    '历史按最近活动倒序；手动开会话（无 attempt）排最后')
  const latest = model.history.find(row => row.id === 'task-b')
  assert.equal(latest.attempts, 2, 'attempt 计数来自 execution')
  assert.equal(latest.durationMs, 4_000, '用最近一次 attempt（attemptNo 2 = 6s→10s）')
  assert.equal(latest.live, false)
  assert.equal(model.history.find(row => row.id === 'task-e').durationMs, 1_000)
  assert.equal(model.history.find(row => row.id === 'task-d').durationMs, null)
})

test('buildSubagentMonitor: 空数据与非法输入不抛错', () => {
  assert.deepEqual(buildSubagentMonitor(null, null), { total: 0, running: [], history: [] })
  assert.deepEqual(buildSubagentMonitor([], undefined, { now: NaN }).total, 0)
  const ignored = buildSubagentMonitor([
    null,
    { id: '', kind: 'task', status: 'running' },
    { id: 'x', kind: 'task', status: 'ready' },
  ], { attempts: 'nope' })
  assert.equal(ignored.total, 0)
})

test('formatSubagentDuration: 秒/分/时 + 非法值返回空串', () => {
  assert.equal(formatSubagentDuration(0), '0 秒')
  assert.equal(formatSubagentDuration(1_500), '2 秒')
  assert.equal(formatSubagentDuration(62_000), '1 分 02 秒')
  assert.equal(formatSubagentDuration(3_661_000), '1 时 01 分')
  assert.equal(formatSubagentDuration(null), '')
  assert.equal(formatSubagentDuration(-1), '')
  assert.equal(formatSubagentDuration(Number.NaN), '')
})

// ───────────────────────── client 源码守卫 ─────────────────────────

test('项目顶栏在节点计数前渲染子智能体 chip，并接上打开回调', () => {
  assert.ok(CLIENT_TEXT.includes('function SubagentMonitor({ model, onOpen })'), '缺少 SubagentMonitor 组件')
  assert.ok(CLIENT_TEXT.includes('h(SubagentMonitor, { model: subagents, onOpen: onOpenSubagent })'),
    'OrchestratorBar 必须在项目视图渲染 chip，并接 onOpenSubagent')
  assert.ok(CLIENT_TEXT.includes('onOpenSubagent: openSubagent'), '顶栏缺少 onOpenSubagent 传参')
  assert.ok(CLIENT_TEXT.includes('buildSubagentMonitor(data.nodes, data.execution)'),
    '监控模型必须由 state 的 nodes + execution 派生')
  // chip 在 counts 之前（截图同款：chip / 25 节点 · 4 完成 / 执行配置 / 删除 / 刷新）。
  const actions = CLIENT_TEXT.indexOf("className: 'orch-head-actions'")
  const chip = CLIENT_TEXT.indexOf('h(SubagentMonitor', actions)
  const counts = CLIENT_TEXT.indexOf("className: 'orch-head-counts'", actions)
  assert.ok(actions !== -1 && chip !== -1 && counts !== -1 && chip < counts, 'chip 必须在节点计数左侧')
})

test('chip 打开方式：hover / 点击钉住 / Esc / 失焦关闭（不是只能 hover）', () => {
  const component = CLIENT_TEXT.slice(
    CLIENT_TEXT.indexOf('function SubagentMonitor('),
    CLIENT_TEXT.indexOf('/** 主面板顶栏：总览 ↔ 项目'),
  )
  assert.ok(component.includes('onMouseEnter: show'), 'hover 进入要打开列表')
  assert.ok(component.includes('onMouseLeave: scheduleHide'), 'hover 离开要延迟关闭（可移入下拉）')
  assert.ok(component.includes('onClick: () => {'), 'chip 点击要能钉住/关闭下拉')
  assert.ok(component.includes("event.key !== 'Escape'"), 'Esc 要关闭下拉')
  assert.ok(component.includes('chipRef.current.focus()'), 'Esc 关闭后焦点要回到 chip')
  assert.ok(component.includes('event.currentTarget.contains(event.relatedTarget)'), '失焦到组件外要关闭')
  assert.ok(component.includes("'aria-expanded': open ? 'true' : 'false'"), 'chip 必须有 aria-expanded')
  assert.ok(component.includes("'aria-controls': 'orch-subagents-popover'"), 'chip 必须指向下拉 id')
  assert.ok(component.includes("id: 'orch-subagents-popover'"), '下拉缺少稳定 id')
  assert.ok(component.includes("role: 'group'"), '下拉需要可访问 role')
})

test('下拉分「运行中 / 历史」两段，行点击选中节点并打开对话', () => {
  const component = CLIENT_TEXT.slice(
    CLIENT_TEXT.indexOf('function SubagentMonitor('),
    CLIENT_TEXT.indexOf('/** 主面板顶栏：总览 ↔ 项目'),
  )
  assert.ok(component.includes("section('运行中', runningCount, runningRows, '暂无运行中的子智能体')"),
    '运行中分段（空态也要说明暂无运行）')
  assert.ok(component.includes("section('历史', historyCount, historyRows, '')"), '历史分段')
  assert.ok(component.includes("'data-orch-act': 'open-subagent'"), '每一行必须是可点的子智能体入口')
  assert.ok(component.includes("'data-orch-node': row.id"), '行要带节点 id（点击定位用）')
  assert.ok(component.includes('onOpen(row.id)'), '点击行要回调父层打开节点')
  assert.ok(component.includes('const durationOf = (row) => {'), '运行中时长要本地走表')
  assert.ok(component.includes('setInterval(() => setNow(Date.now()), 1000)'), '运行中每秒刷新时长')
  assert.ok(component.includes('if (total === 0) return null'), '没有子智能体时不渲染空 chip')
  assert.ok(component.includes("className: 'orch-sub-pinned'"), '运行中分段要放在固定区')
  assert.ok(component.includes("className: 'orch-sub-body'"), '历史分段要包在独立滚动区里')
})

test('点击行：画布居中 + 选中节点 + 交给宿主决定打开哪个会话', () => {
  assert.ok(CLIENT_TEXT.includes('const openSubagent = React.useCallback((nodeId) => {'), '缺少 openSubagent')
  const handler = CLIENT_TEXT.slice(
    CLIENT_TEXT.indexOf('const openSubagent = React.useCallback((nodeId) => {'),
    CLIENT_TEXT.indexOf('const refresh = React.useCallback('),
  )
  assert.ok(handler.includes('canvas.center(nodeId)'), '点行要让画布居中到目标节点')
  assert.ok(handler.includes('openNodeChat(node)'), '统一走 session/open，由宿主选会话')
  // 不再按 chatSessionId 直接嵌回：那个绑定可能被覆盖成空会话 / 旧 driver 的会话。
  assert.equal(handler.includes("const childSessionId = typeof node.chatSessionId"), false,
    '不再按节点绑定直接嵌回（会打开空会话）')

  const openChat = CLIENT_TEXT.slice(
    CLIENT_TEXT.indexOf('const openNodeChat = React.useCallback((node) => {'),
    CLIENT_TEXT.indexOf('const openSubagent = React.useCallback((nodeId) => {'),
  )
  assert.ok(openChat.includes("dispatchPanel({ type: 'select', nodeId, tab: 'chat' })"), '要选中节点并落在对话 tab')
  assert.ok(openChat.includes("dispatchPanel({ type: 'expand' })"), '面板收起时要展开')
  assert.ok(openChat.includes('executionSessionId'), '节点又跑过一次（activeSessionId 变化）要重开会话')
})

test('CSS：popover 在 chip 下方且高于悬浮面板；脉冲尊重 reduced-motion', () => {
  const css = templateLiteral('OVERLAY_CSS')
  assert.ok(css.includes('.orch-sub-chip{'), '缺少 chip 样式')
  assert.ok(css.includes('.orch-sub-pop{position:absolute;top:calc(100% + 12px);right:0;z-index:80;width:404px;'),
    'popover 必须绝对定位在 chip 下方（右对齐 404px）')
  assert.ok(css.includes('background:var(--orch-surface);z-index:55}'), '.orch-head 层级要抬到 55（面板 40 / 弹窗 60 之间）')
  assert.ok(css.includes("@keyframes orch-sub-ping{"), '运行中圆点需要脉冲动画')
  assert.ok(css.includes('.orch-sub-chip.is-live .orch-sub-dot::after{animation:none;opacity:.35}'),
    'reduced-motion 下要停掉脉冲')
  assert.ok(css.includes('.orch-sub-pinned{flex:none;max-height:210px;overflow:auto;padding:6px 6px 0}'),
    '「运行中」区块要固定在顶部，不与历史列表一起滚走')
  assert.ok(css.includes('.orch-sub-body{flex:1;min-height:0;overflow:auto;padding:6px;border-top:1px solid var(--orch-border)}'),
    '只有「历史」列表滚动；滚动区与顶部固定区用分隔线隔开')
  assert.ok(css.includes('.orch-sub-foot{flex:none;padding:7px 14px;border-top:1px solid var(--orch-border);'),
    '底部提示固定在滚动区外，不遮行')
  assert.ok(css.includes(':focus-visible'), 'chip/行需要键盘焦点样式')
  assert.ok(css.includes(".orch-sub-row[data-state='running'] .orch-sub-status{color:var(--orch-accent)}"),
    '运行中状态文案要跟圆点同色')
})
