// quick-notes 的最小验收：load/save/add 纯函数行为。
import test from 'node:test'
import assert from 'node:assert/strict'
import { addNote, loadNotes, saveNotes } from './app.js'

const memory = () => {
  const data = new Map()
  return { getItem: (key) => (data.has(key) ? data.get(key) : null), setItem: (key, value) => data.set(key, value) }
}

test('addNote：空/空白不新增，正常文本追加', () => {
  assert.deepEqual(addNote([], '  '), [])
  assert.deepEqual(addNote([], ' 买牛奶 '), ['买牛奶'])
  assert.deepEqual(addNote(['a'], 'b'), ['a', 'b'])
})

test('load/save：往返一致，坏数据降级为空', () => {
  const storage = memory()
  saveNotes(storage, ['x'])
  assert.deepEqual(loadNotes(storage), ['x'])
  storage.setItem('quick-notes', '{bad')
  assert.deepEqual(loadNotes(storage), [])
})
