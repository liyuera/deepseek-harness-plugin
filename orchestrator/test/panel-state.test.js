import test from 'node:test'
import assert from 'node:assert/strict'
import { derivePanelVisibility, PANEL_INITIAL_STATE, reducePanel } from '../src/shared/panel-state.js'

const base = { ...PANEL_INITIAL_STATE, overlayOpen: true }

test('selecting a node while no node panel is showing opens the detail tab', () => {
  // 空态面板可见 / 空态收起成 FAB / 覆盖层关闭：都算「对话栏未打开」，默认看详情。
  const variants = [
    ['空态面板可见', base],
    ['空态收起成 FAB', { ...base, emptyHidden: true }],
    ['覆盖层关闭', { ...base, overlayOpen: false }],
  ]
  for (const [label, from] of variants) {
    const next = reducePanel(from, { type: 'select', nodeId: 'n1' })
    assert.equal(next.selectedNodeId, 'n1', label)
    assert.equal(next.open, true, label)
    assert.equal(next.collapsed, false, label)
    assert.equal(next.emptyHidden, false, label)
    assert.equal(next.tab, 'detail', `${label}：打开对话栏默认选中详情`)
  }
})

test('selecting a node after collapsing to the FAB reopens on the detail tab', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'set-tab', tab: 'chat' })
  s = reducePanel(s, { type: 'collapse' })
  s = reducePanel(s, { type: 'select', nodeId: 'n2' })
  assert.equal(s.selectedNodeId, 'n2')
  assert.equal(s.open, true)
  assert.equal(s.collapsed, false, '从 FAB 选中节点必须重新展开面板')
  assert.equal(s.tab, 'detail', '面板此前未打开，默认详情而不是沿用上一个节点的 tab')
})

test('collapse keeps panel open but hidden; expand restores', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'collapse' })
  assert.equal(s.open, true)
  assert.equal(s.collapsed, true)
  s = reducePanel(s, { type: 'expand' })
  assert.equal(s.collapsed, false)
  assert.equal(s.open, true)
})

test('closing panel without selection is a no-op', () => {
  const s = reducePanel(base, { type: 'open-panel' })
  assert.equal(s.open, false)
})

test('switching nodes while the panel is open keeps the active tab', () => {
  let onDetail = reducePanel(base, { type: 'select', nodeId: 'n1' })
  onDetail = reducePanel(onDetail, { type: 'set-tab', tab: 'detail' })
  onDetail = reducePanel(onDetail, { type: 'select', nodeId: 'n2' })
  assert.equal(onDetail.selectedNodeId, 'n2')
  assert.equal(onDetail.tab, 'detail', '面板开着时切换节点不切 tab')

  let onChat = reducePanel(base, { type: 'select', nodeId: 'n1' })
  onChat = reducePanel(onChat, { type: 'set-tab', tab: 'chat' })
  onChat = reducePanel(onChat, { type: 'select', nodeId: 'n2' })
  assert.equal(onChat.selectedNodeId, 'n2')
  assert.equal(onChat.tab, 'chat', '面板开着时切换节点不切 tab')
  assert.equal(onChat.collapsed, false)
})

test('closing overlay keeps selection but hides panel', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'close-overlay' })
  assert.equal(s.overlayOpen, false)
  assert.equal(s.open, false)
  assert.equal(s.selectedNodeId, 'n1')
})

test('deselect clears the selection and closes the panel to the FAB', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'set-tab', tab: 'detail' })
  s = reducePanel(s, { type: 'deselect' })
  assert.equal(s.selectedNodeId, null)
  assert.equal(s.open, false)
  assert.equal(s.collapsed, false)
  assert.equal(s.emptyHidden, true, '点空白关闭面板（空态也收起，露出 FAB）')
  const visibility = derivePanelVisibility(s)
  assert.equal(visibility.panelVisible, false)
  assert.equal(visibility.fabVisible, true, '关闭后保留 FAB，可再次打开')
})

test('deselect without selection is a no-op', () => {
  const s = reducePanel(base, { type: 'deselect' })
  assert.equal(s, base)
})

// ── 用户 2026-11-18 语义：头部只有一个「关闭」= 缩小到 FAB（有选中/无选中一致） ──

test('header close on a selected node collapses to FAB without releasing (open stays true)', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'collapse' })
  assert.equal(s.selectedNodeId, 'n1', '收起不能清掉选中（FAB 恢复时用）')
  assert.equal(s.open, true, '收起不卸载对话体（open 保持 true，不 release）')
  assert.equal(s.collapsed, true)
  let visibility = derivePanelVisibility(s)
  assert.equal(visibility.panelHidden, true)
  assert.equal(visibility.fabVisible, true, '有选中收起后出现 FAB')
})

test('FAB restores the selected-node panel without a selection round-trip', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'collapse' })
  s = reducePanel(s, { type: 'expand' })
  assert.equal(s.selectedNodeId, 'n1')
  assert.equal(s.open, true)
  assert.equal(s.collapsed, false)
  const visibility = derivePanelVisibility(s)
  assert.equal(visibility.panelVisible, true)
  assert.equal(visibility.fabVisible, false)
})

test('header close on the empty state also collapses to FAB (emptyHidden) and FAB restores it', () => {
  let s = reducePanel(base, { type: 'collapse' })
  assert.equal(s.selectedNodeId, null)
  assert.equal(s.open, false)
  assert.equal(s.emptyHidden, true)
  assert.equal(derivePanelVisibility(s).panelHidden, true)
  assert.equal(derivePanelVisibility(s).fabVisible, true, '空态收起后也要出现 FAB（用户明确要求）')
  s = reducePanel(s, { type: 'expand' })
  assert.equal(s.emptyHidden, false)
  assert.equal(derivePanelVisibility(s).panelVisible, true)
  assert.equal(derivePanelVisibility(s).fabVisible, false)
})

test('legacy close-panel aliases collapse: hide to FAB, no separate release path', () => {
  const selected = reducePanel(reducePanel(base, { type: 'select', nodeId: 'n1' }), { type: 'close-panel' })
  const collapsed = reducePanel(reducePanel(base, { type: 'select', nodeId: 'n1' }), { type: 'collapse' })
  assert.deepEqual(selected, collapsed)
  const empty = reducePanel(base, { type: 'close-panel' })
  assert.equal(empty.emptyHidden, true)
  assert.equal(derivePanelVisibility(empty).fabVisible, true)
})

test('only closing the overlay hides the panel for good (reopen restores it)', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'collapse' })
  s = reducePanel(s, { type: 'close-overlay' })
  assert.equal(s.selectedNodeId, 'n1', '关覆盖层保留选中（重开恢复）')
  assert.equal(s.open, false)
  assert.equal(s.emptyHidden, false)
  const visibility = derivePanelVisibility(s)
  assert.equal(visibility.panelVisible, false)
  assert.equal(visibility.fabVisible, false, '覆盖层关闭时 FAB 不显示')
})

test('collapse / expand never change the selection or the overlay flag', () => {
  const states = [
    reducePanel(base, { type: 'select', nodeId: 'n1' }),
    reducePanel(base, { type: 'collapse' }),
  ]
  for (const state of states) {
    for (const action of [{ type: 'collapse' }, { type: 'expand' }]) {
      const next = reducePanel(state, action)
      assert.equal(next.selectedNodeId, state.selectedNodeId)
      assert.equal(next.overlayOpen, state.overlayOpen)
    }
  }
})

test('deselect after collapse keeps the panel closed to the FAB', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'collapse' })
  s = reducePanel(s, { type: 'deselect' })
  assert.equal(s.selectedNodeId, null)
  assert.equal(s.open, false)
  assert.equal(s.emptyHidden, true)
  assert.equal(derivePanelVisibility(s).panelVisible, false)
  assert.equal(derivePanelVisibility(s).fabVisible, true)
})

test('clear-selection resets to the visible empty panel (project switch / driver change)', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'collapse' })
  s = reducePanel(s, { type: 'clear-selection' })
  assert.equal(s.selectedNodeId, null)
  assert.equal(s.open, false)
  assert.equal(s.collapsed, false)
  assert.equal(s.emptyHidden, false, '程序化换项目只清选中，空态面板保持可见')
  const visibility = derivePanelVisibility(s)
  assert.equal(visibility.panelVisible, true)
  assert.equal(visibility.fabVisible, false)
  assert.equal(reducePanel(s, { type: 'clear-selection' }), s, '已经干净时保持快照稳定')
})
