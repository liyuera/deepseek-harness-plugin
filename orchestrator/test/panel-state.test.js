import test from 'node:test'
import assert from 'node:assert/strict'
import { reducePanel } from '../src/shared/panel-state.js'

const base = { overlayOpen: true, selectedNodeId: null, open: false, collapsed: false, tab: 'chat' }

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
