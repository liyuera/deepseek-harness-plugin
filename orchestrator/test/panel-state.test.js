import test from 'node:test'
import assert from 'node:assert/strict'
import { PANEL_INITIAL_STATE, reducePanel } from '../src/shared/panel-state.js'

const base = { ...PANEL_INITIAL_STATE, overlayOpen: true }

test('selecting a node opens the panel on chat tab', () => {
  const next = reducePanel(base, { type: 'select', nodeId: 'n1' })
  assert.equal(next.selectedNodeId, 'n1')
  assert.equal(next.open, true)
  assert.equal(next.tab, 'chat')
  assert.equal(next.collapsed, false)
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

test('switch node resets tab and collapsed', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'set-tab', tab: 'detail' })
  s = reducePanel(s, { type: 'collapse' })
  s = reducePanel(s, { type: 'select', nodeId: 'n2' })
  assert.equal(s.selectedNodeId, 'n2')
  assert.equal(s.tab, 'chat')
  assert.equal(s.collapsed, false)
})

test('closing overlay keeps selection but hides panel', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'close-overlay' })
  assert.equal(s.overlayOpen, false)
  assert.equal(s.open, false)
  assert.equal(s.selectedNodeId, 'n1')
})

test('deselect clears the selection and closes the panel', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'collapse' })
  s = reducePanel(s, { type: 'deselect' })
  assert.equal(s.selectedNodeId, null)
  assert.equal(s.open, false)
  assert.equal(s.collapsed, false)
})

test('deselect without selection is a no-op', () => {
  const s = reducePanel(base, { type: 'deselect' })
  assert.equal(s, base)
})

// ── Task 6e：空态面板只保留「关闭 ×」，关闭要真的收起空态面板 ──

test('closing the empty-state panel hides it (emptyHidden) instead of staying visible', () => {
  const closed = reducePanel(base, { type: 'close-panel' })
  assert.equal(closed.selectedNodeId, null)
  assert.equal(closed.open, false)
  assert.equal(closed.collapsed, false)
  assert.equal(closed.emptyHidden, true)
})

test('re-selecting a node after empty close reopens the panel', () => {
  let s = reducePanel(base, { type: 'close-panel' })
  s = reducePanel(s, { type: 'select', nodeId: 'n1' })
  assert.equal(s.selectedNodeId, 'n1')
  assert.equal(s.open, true)
  assert.equal(s.emptyHidden, false)
})

test('empty close survives a blank-canvas deselect no-op but not an overlay reopen', () => {
  let s = reducePanel(base, { type: 'close-panel' })
  // 无选中时画布点空白不会触发 deselect（客户端 clearSelection 直接 early-return），
  // 即使触发也不该把空态面板重新弹出来——这里只守卫「重开覆盖层才恢复」。
  s = reducePanel(s, { type: 'close-overlay' })
  assert.equal(s.emptyHidden, false)
  s = reducePanel(s, { type: 'open-overlay' })
  assert.equal(s.emptyHidden, false)
  assert.equal(s.open, false)
})
