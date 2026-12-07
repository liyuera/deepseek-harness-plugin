/** 格式改写的单元测试：所有动作都是纯函数，直接断言替换区间与文本。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { applyFormat, FORMAT_ACTIONS } from '../src/shared/format.js'

const OPTIONS = { placeholder: '文本', linkLabel: '链接', columns: ['列 1', '列 2'] }

/**
 * 把一次格式动作套用到整段草稿上，返回最终文本（模拟宿主替换选区）。
 * @param {string} format - 动作名。
 * @param {string} draft - 草稿全文。
 * @param {number} start - 选区起点。
 * @param {number} end - 选区终点。
 * @returns {string} 套用后的全文。
 */
function apply (format, draft, start, end) {
  const result = applyFormat(format, draft, start, end, OPTIONS)
  assert.notEqual(result, null, `${format} 应返回替换结果`)
  return draft.slice(0, result.start) + result.text + draft.slice(result.end)
}

test('动作清单覆盖全部格式（与面板一致）', () => {
  assert.equal(FORMAT_ACTIONS.length, 15)
  for (const format of FORMAT_ACTIONS) {
    assert.equal(typeof applyFormat(format, 'abc', 0, 3, OPTIONS), 'object', format)
  }
})

test('加粗：包裹、空选区、再点取消', () => {
  assert.equal(apply('bold', 'hello world', 0, 5), '**hello** world')
  assert.equal(apply('bold', 'abc', 1, 1), 'a**文本**bc')
  assert.equal(apply('bold', '**hello**', 2, 7), 'hello')
  // 选区自己带分隔符
  assert.equal(apply('bold', '**hello**', 0, 9), 'hello')
})

test('加粗：多行逐行包裹', () => {
  assert.equal(apply('bold', 'a\nb', 0, 3), '**a**\n**b**')
})

test('行内格式保留首尾空白', () => {
  assert.equal(apply('italic', ' a ', 0, 3), ' *a* ')
  assert.equal(apply('code', 'x', 0, 1), '`x`')
  assert.equal(apply('strike', 'x', 0, 1), '~~x~~')
})

test('无序 / 任务 / 引用：加前缀与取消', () => {
  assert.equal(apply('ul', 'a\nb', 0, 3), '- a\n- b')
  assert.equal(apply('ul', '- a\n- b', 0, 7), 'a\nb')
  assert.equal(apply('task', 'a', 0, 1), '- [ ] a')
  assert.equal(apply('quote', 'a\nb', 0, 3), '> a\n> b')
  assert.equal(apply('quote', 'abc', 1, 1), 'a> bc')
})

test('有序列表自动编号并能取消', () => {
  assert.equal(apply('ol', 'a\nb\nc', 0, 5), '1. a\n2. b\n3. c')
  assert.equal(apply('ol', '1. a\n2. b', 0, 9), 'a\nb')
})

test('标题：加前缀、换级别、取消', () => {
  assert.equal(apply('h2', 'title', 0, 5), '## title')
  assert.equal(apply('h3', '# title', 0, 7), '### title')
  assert.equal(apply('h2', '## title', 0, 8), 'title')
  assert.equal(apply('h1', '', 0, 0), '# 标题')
})

test('链接：URL 选区当地址，普通文本当标签', () => {
  assert.equal(apply('link', 'https://a.example', 0, 17), '[链接](https://a.example)')
  assert.equal(apply('link', '文档', 0, 2), '[文档](https://)')
  assert.equal(apply('link', '', 0, 0), '[链接](https://)')
})

test('代码块与分隔线：必要时补换行', () => {
  assert.equal(apply('codeblock', 'a = 1', 0, 5), '```\na = 1\n```')
  assert.equal(apply('codeblock', 'x: 前面\ny: 后面', 5, 5), 'x: 前面\n```\n文本\n```\ny: 后面')
  assert.equal(apply('hr', 'abc', 1, 1), 'a\n---\nbc')
})

test('表格：模板与把选中行灌进第一列', () => {
  const template = apply('table', '', 0, 0)
  assert.equal(template, '| 列 1 | 列 2 |\n| --- | --- |\n|  |  |')

  const filled = apply('table', 'a\nb', 0, 3)
  assert.equal(filled, '| 列 1 | 列 2 |\n| --- | --- |\n| a |  |\n| b |  |')
})

test('越界与非法入参被夹取，未知格式返回 null', () => {
  const result = applyFormat('bold', 'abc', -10, 99, OPTIONS)
  assert.deepEqual({ start: result.start, end: result.end, text: result.text }, { start: 0, end: 3, text: '**abc**' })
  assert.equal(applyFormat('nope', 'abc', 0, 1, OPTIONS), null)
  assert.doesNotThrow(() => applyFormat('bold', undefined, 0, 0, OPTIONS))
})
