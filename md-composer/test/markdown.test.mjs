/** Markdown 解析与渲染的单元测试（纯逻辑，不需要浏览器）。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseMarkdown, renderMarkdown, markdownStats, safeUrl } from '../src/shared/markdown.js'

/**
 * 最小 `React.createElement` 替身：把 React 树变成可断言的普通对象。
 * @param {string | Function} type - 元素类型。
 * @param {object | null} props - 属性。
 * @param {...unknown} children - 子节点。
 * @returns {{ type: string | Function, props: object, children: unknown[] }}
 */
function h (type, props, ...children) {
  return { type, props: props === null ? {} : props, children: children.flat(Infinity) }
}

/**
 * 找到渲染树里第一个指定类型的节点。
 * @param {unknown} node - 渲染树节点。
 * @param {string} type - 元素类型。
 * @returns {object | null} 命中的节点。
 */
function find (node, type) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, type)
      if (hit !== null) return hit
    }
    return null
  }
  if (node.type === type) return node
  for (const child of node.children) {
    const hit = find(child, type)
    if (hit !== null) return hit
  }
  return null
}

/**
 * 收集渲染树里所有指定类型的节点。
 * @param {unknown} node - 渲染树节点。
 * @param {string} type - 元素类型。
 * @param {object[]} [out] - 收集容器。
 * @returns {object[]} 命中节点。
 */
function findAll (node, type, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, type, out)
    return out
  }
  if (typeof node !== 'object') return out
  if (node.type === type) out.push(node)
  for (const child of node.children) findAll(child, type, out)
  return out
}

/**
 * 把渲染树摊平成可搜索的纯文本。
 * @param {unknown} node - 渲染树节点。
 * @returns {string} 文本。
 */
function textOf (node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node !== 'object') return ''
  return node.children.map(textOf).join('')
}

test('段落：强调、删除线、行内代码与转义', () => {
  const tree = renderMarkdown(h, parseMarkdown('**粗** *斜* ~~删~~ `code` \\*不是斜\\*'))
  assert.equal(find(tree, 'strong').children.join(''), '粗')
  assert.equal(find(tree, 'em').children.join(''), '斜')
  assert.equal(find(tree, 'del').children.join(''), '删')
  assert.equal(find(tree, 'code').props.className, 'dmd-code-inline')
  assert.ok(textOf(tree).includes('*不是斜*'))
  assert.equal(findAll(tree, 'em').length, 1)
})

test('段落里的回车是换行', () => {
  const tree = renderMarkdown(h, parseMarkdown('第一行\n第二行'))
  assert.equal(findAll(tree, 'br').length, 1)
})

test('snake_case 不会被当成斜体', () => {
  const tree = renderMarkdown(h, parseMarkdown('读取 snake_case_name 字段'))
  assert.equal(findAll(tree, 'em').length, 0)
  assert.ok(textOf(tree).includes('snake_case_name'))
})

test('标题 1-6 与行尾井号', () => {
  const blocks = parseMarkdown('# 一\n\n### 三 ###\n\n###### 六')
  assert.deepEqual(blocks.map(block => block.type), ['heading', 'heading', 'heading'])
  assert.deepEqual(blocks.map(block => block.level), [1, 3, 6])
  assert.equal(find(renderMarkdown(h, blocks), 'h3').children.join(''), '三')
})

test('围栏代码块保留语言与内容', () => {
  const blocks = parseMarkdown('```ts\nconst a = 1\n```')
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'code')
  assert.equal(blocks[0].lang, 'ts')
  assert.equal(blocks[0].text, 'const a = 1')
  const tree = renderMarkdown(h, blocks)
  assert.equal(find(tree, 'pre').children[0].children.join(''), 'const a = 1')
  const boxes = findAll(tree, 'div').filter(node => node.props.className === 'dmd-code')
  assert.equal(boxes.length, 1)
})

test('嵌套无序列表与任务列表', () => {
  const blocks = parseMarkdown('- a\n  - b\n  - [x] done\n- c')
  assert.equal(blocks[0].type, 'list')
  assert.equal(blocks[0].items.length, 2)
  const nested = blocks[0].items[0].blocks[1]
  assert.equal(nested.type, 'list')
  assert.equal(nested.items.length, 2)
  assert.equal(nested.items[1].checked, true)
  const tree = renderMarkdown(h, blocks)
  assert.equal(findAll(tree, 'li').length, 4)
  assert.equal(findAll(tree, 'input').length, 1)
})

test('有序列表保留起始编号', () => {
  const blocks = parseMarkdown('3. a\n4. b')
  assert.equal(blocks[0].ordered, true)
  assert.equal(blocks[0].start, 3)
})

test('GFM 表格：对齐与单元格', () => {
  const blocks = parseMarkdown('| 名称 | 数值 |\n| :--- | ---: |\n| a | 1 |\n| b | 2 |')
  assert.equal(blocks[0].type, 'table')
  assert.deepEqual(blocks[0].align, ['left', 'right'])
  assert.equal(blocks[0].rows.length, 2)
  const tree = renderMarkdown(h, blocks)
  assert.equal(findAll(tree, 'th').length, 2)
  assert.equal(findAll(tree, 'td').length, 4)
  assert.equal(find(tree, 'th').props.className, 'dmd-align-left')
  const cells = findAll(tree, 'td')
  assert.equal(cells[0].props.className, 'dmd-align-left')
  assert.equal(cells[1].props.className, 'dmd-align-right')
})

test('表格单元格里的转义竖线不会被切开', () => {
  const blocks = parseMarkdown('| a | b |\n| --- | --- |\n| x \\| y | z |')
  assert.equal(blocks[0].rows[0].length, 2)
  assert.ok(textOf(renderMarkdown(h, blocks)).includes('x | y'))
})

test('引用块支持多段与嵌套块', () => {
  const blocks = parseMarkdown('> 第一段\n>\n> - 条目')
  assert.equal(blocks[0].type, 'blockquote')
  assert.deepEqual(blocks[0].blocks.map(block => block.type), ['paragraph', 'list'])
  const tree = renderMarkdown(h, blocks)
  assert.equal(findAll(tree, 'blockquote').length, 1)
  assert.equal(findAll(tree, 'li').length, 1)
})

test('分隔线', () => {
  const blocks = parseMarkdown('上面\n\n---\n\n下面')
  assert.deepEqual(blocks.map(block => block.type), ['paragraph', 'hr', 'paragraph'])
  assert.equal(findAll(renderMarkdown(h, blocks), 'hr').length, 1)
})

test('链接、自动链接与裸 URL', () => {
  const tree = renderMarkdown(h, parseMarkdown(
    '[文档](https://example.com "标题") <https://a.example> 见 https://b.example/x。',
  ))
  const links = findAll(tree, 'a')
  assert.equal(links.length, 3)
  assert.equal(links[0].props.href, 'https://example.com')
  assert.equal(links[0].props.title, '标题')
  assert.equal(links[0].props.rel, 'noreferrer noopener')
  assert.equal(links[1].props.href, 'https://a.example')
  assert.equal(links[2].props.href, 'https://b.example/x')
})

test('危险协议降级为纯文本', () => {
  const tree = renderMarkdown(h, parseMarkdown('[点我](javascript:alert(1)) [相对](./local)'))
  assert.equal(findAll(tree, 'a').length, 0)
  assert.equal(findAll(tree, 'span').filter(node => node.props.className === 'dmd-link-blocked').length, 2)
  assert.equal(safeUrl('javascript:alert(1)'), null)
  assert.equal(safeUrl('data:text/html,x'), null)
  assert.equal(safeUrl('/relative/path'), null)
  assert.equal(safeUrl('https://ok.example'), 'https://ok.example')
  assert.equal(safeUrl('apple.png', 'image'), null)
})

test('图片只放行 http(s)', () => {
  const okTree = renderMarkdown(h, parseMarkdown('![图](https://example.com/a.png)'))
  assert.equal(find(okTree, 'img').props.src, 'https://example.com/a.png')
  assert.equal(find(okTree, 'img').props.alt, '图')

  const blocked = renderMarkdown(h, parseMarkdown('![图](javascript:alert(1))'))
  assert.equal(find(blocked, 'img'), null)
})

test('行内模式不产出块级元素', () => {
  const blocks = parseMarkdown('# 标题\n\n- 一\n- 二\n\n```js\ncode\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |')
  const tree = renderMarkdown(h, blocks, { mode: 'inline' })
  assert.equal(tree.type, 'span')
  const blockTypes = ['div', 'ul', 'ol', 'li', 'table', 'pre', 'blockquote', 'h1', 'p']
  for (const type of blockTypes) assert.equal(findAll(tree, type).length, 0, `不应出现 ${type}`)
  const text = textOf(tree)
  assert.ok(text.includes('标题'))
  assert.ok(text.includes('• 一'))
  assert.ok(text.includes('code'))
})

test('纯文本消息渲染成段落，外观与原文一致', () => {
  const tree = renderMarkdown(h, parseMarkdown('普通一句话'))
  assert.equal(tree.props.className, 'dmd-root dmd-doc')
  assert.equal(textOf(tree), '普通一句话')
  assert.equal(findAll(tree, 'a').length, 0)
})

test('空文本与纯空白不渲染', () => {
  assert.deepEqual(parseMarkdown(''), [])
  assert.deepEqual(parseMarkdown('   \n\n'), [])
  assert.equal(renderMarkdown(h, []), null)
})

test('畸形输入不抛错', () => {
  const samples = [
    '```',
    '**未闭合',
    '[未闭合',
    '| a |\n| --- |',
    '> > > 深',
    '- ',
    '#',
    '~~',
    '![](javascript:x)',
    '> ```js\n> a',
    '***',
    '- [x]',
  ]
  for (const sample of samples) {
    assert.doesNotThrow(() => renderMarkdown(h, parseMarkdown(sample)), sample)
  }
})

test('统计：字数 / 行数 / 块数', () => {
  const source = '第一行\n第二行\n\n# 标题'
  const blocks = parseMarkdown(source)
  const stats = markdownStats(source, blocks)
  assert.equal(stats.lines, 4)
  assert.equal(stats.blocks, 2)
  assert.equal(stats.chars, Array.from('第一行第二行#标题'.replace(/\s+/gu, '')).length)
  assert.deepEqual(markdownStats('   ', []), { chars: 0, lines: 0, blocks: 0 })
})
