// quick-notes 的最小验收：load/save/add 纯函数行为（Note v2 模型）+ 搜索/标签筛选/清除/旧数据迁移，
// 以及“新增笔记可输入标签并写入 tags”的表单接线（假 DOM 驱动 bindApp）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { addNote, bindApp, clearFilters, collectTags, filterNotes, loadNotes, parseTags, saveNotes } from './app.js'

const memory = () => {
  const data = new Map()
  return { getItem: (key) => (data.has(key) ? data.get(key) : null), setItem: (key, value) => data.set(key, value) }
}

// 假 DOM 元素：只实现 bindApp 用到的最小接口（value / textContent / appendChild / addEventListener），
// textContent 置空时同步清空子节点，模拟真实 DOM 的“先清空再重建”。
const createElement = (tagName = 'div') => {
  const element = {
    tagName,
    value: '',
    children: [],
    className: '',
    listeners: {},
    _text: '',
    addEventListener(type, handler) {
      if (!element.listeners[type]) element.listeners[type] = []
      element.listeners[type].push(handler)
    },
    appendChild(child) {
      element.children.push(child)
      return child
    },
    // 触发已注册监听器；event 由调用方按需传入（如 submit 的 preventDefault、change 的 target）。
    fire(type, event = { target: element }) {
      for (const handler of element.listeners[type] || []) handler(event)
    },
    get textContent() {
      return element._text
    },
    set textContent(value) {
      element._text = String(value)
      if (element._text === '') element.children.length = 0
    },
  }
  return element
}

// 组装 bindApp 需要的 document：按 id 取元素，createElement 用于 render/syncTagOptions 创建节点。
const fakeDocument = (elements) => ({
  getElementById: (id) => elements[id] ?? null,
  createElement,
})

// Note v2 完整对象：{ title, content, tags }
const note = (title, content = title, tags = []) => ({ title, content, tags })

// 固定数据集：标题/正文/标签都有区分度，便于分别验证各条筛选路径。
const sample = () => [
  note('买牛奶', '顺便买鸡蛋', ['生活']),
  note('TypeScript 笔记', '泛型与 infer 的用法', ['技术', '学习']),
  note('会议纪要', '周三评审 Quick Notes 的搜索需求', ['工作']),
]

test('addNote：空/空白不新增，正常文本追加为完整 Note v2 对象', () => {
  assert.deepEqual(addNote([], '  '), [])
  assert.deepEqual(addNote([], ' 买牛奶 '), [note('买牛奶')])
  assert.deepEqual(addNote([note('a')], 'b'), [note('a'), note('b')])
})

test('parseTags：逗号拆分、trim、去空、去重，非字符串输入降级为空数组', () => {
  // 英文逗号与中文逗号都能拆
  assert.deepEqual(parseTags('生活, 技术，学习'), ['生活', '技术', '学习'])
  // 空项、纯空白项丢弃；重复标签按首次出现去重
  assert.deepEqual(parseTags(' 生活 , , 生活 , 技术 '), ['生活', '技术'])
  // 空输入 / 只有分隔符 / 非字符串、非数组输入 → []
  assert.deepEqual(parseTags(''), [])
  assert.deepEqual(parseTags(' , ， '), [])
  for (const value of [undefined, null, 0, 42, {}, true]) assert.deepEqual(parseTags(value), [])
  // 数组输入同样归一：去空白、丢非字符串与空串、去重
  assert.deepEqual(parseTags([' 技术 ', '', '技术', 1, null, '生活']), ['技术', '生活'])
  // 每次返回新数组，可安全修改
  assert.notEqual(parseTags('生活'), parseTags('生活'))
})

test('addNote：tags 来自输入并按逗号拆分/trim/去空/去重，可空且不覆盖既有笔记', () => {
  // 不传 tags / 空字符串 / 纯空白 → tags 为 []
  assert.deepEqual(addNote([], '买牛奶'), [note('买牛奶')])
  assert.deepEqual(addNote([], '买牛奶', ''), [note('买牛奶')])
  assert.deepEqual(addNote([], '买牛奶', '   '), [note('买牛奶')])
  // 逗号分隔输入（含中文逗号、两端空白、空项、重复项）
  assert.deepEqual(addNote([], '买牛奶', ' 生活 , 技术，生活 ,, '), [note('买牛奶', '买牛奶', ['生活', '技术'])])
  // 追加时既有笔记与其标签保持不变
  assert.deepEqual(addNote([note('a', 'a', ['旧'])], 'b', '新'), [note('a', 'a', ['旧']), note('b', 'b', ['新'])])
  // 文本为空时即使带了标签也不新增
  assert.deepEqual(addNote([], '   ', '生活'), [])
})

test('带标签新增的笔记可持久化、被标签筛选命中并进入标签集合', () => {
  const storage = memory()
  let notes = loadNotes(storage)
  notes = addNote(notes, '买牛奶', '生活, 采购')
  notes = addNote(notes, 'TypeScript 笔记', '技术，学习')
  assert.deepEqual(notes[0].tags, ['生活', '采购'])
  assert.deepEqual(notes[1].tags, ['技术', '学习'])

  // 落盘再读回：新写入的 tags 不丢失
  saveNotes(storage, notes)
  const reloaded = loadNotes(storage)
  assert.deepEqual(reloaded, notes)
  assert.deepEqual(collectTags(reloaded), ['生活', '采购', '技术', '学习'])

  // 新标签立即可用于筛选，并与搜索按 AND 组合
  assert.deepEqual(filterNotes(reloaded, { tag: '采购' }), [reloaded[0]])
  assert.deepEqual(filterNotes(reloaded, { query: 'typescript', tag: '学习' }), [reloaded[1]])
})

test('load/save：v2 往返一致、旧格式字符串归一、坏数据降级为空', () => {
  const storage = memory()
  assert.deepEqual(loadNotes(storage), [])

  saveNotes(storage, [note('标题', '正文', ['生活'])])
  assert.deepEqual(loadNotes(storage), [note('标题', '正文', ['生活'])])

  // saveNotes 落盘前归一：旧字符串数组写入也会升级为 v2
  saveNotes(storage, ['旧写入'])
  assert.deepEqual(loadNotes(storage), [note('旧写入')])

  // 旧格式字符串数组归一为 Note v2（title/content 同为原文，tags 补 []）
  storage.setItem('quick-notes', JSON.stringify(['买牛奶']))
  assert.deepEqual(loadNotes(storage), [note('买牛奶')])

  // v2 对象缺 tags / tags 非数组 → []；非字符串标签被丢弃
  storage.setItem(
    'quick-notes',
    JSON.stringify([
      { title: '缺标签', content: '内容' },
      { title: '坏标签', content: '内容', tags: '生活' },
      { title: '混合标签', content: '内容', tags: ['生活', 1] },
    ]),
  )
  assert.deepEqual(loadNotes(storage), [note('缺标签', '内容'), note('坏标签', '内容'), note('混合标签', '内容', ['生活'])])

  // 损坏 JSON 与顶层非数组仍返回 []
  storage.setItem('quick-notes', '{bad')
  assert.deepEqual(loadNotes(storage), [])
  storage.setItem('quick-notes', '{"title":"x"}')
  assert.deepEqual(loadNotes(storage), [])
})

test('filterNotes：标题命中，query 先 trim 且空 query 返回全部', () => {
  const notes = sample()
  assert.deepEqual(filterNotes(notes, { query: '牛奶' }), [notes[0]])
  assert.deepEqual(filterNotes(notes, { query: '  笔记  ' }), [notes[1]])

  // 空 query / 缺省 filters / null filters 都不参与过滤，返回全部
  assert.deepEqual(filterNotes(notes, { query: '' }), notes)
  assert.deepEqual(filterNotes(notes, {}), notes)
  assert.deepEqual(filterNotes(notes), notes)
  assert.deepEqual(filterNotes(notes, null), notes)
})

test('filterNotes：内容命中（标题不含关键字时也能搜到）', () => {
  const notes = sample()
  // “鸡蛋”只出现在内容里；标题“买牛奶”不含它
  assert.deepEqual(filterNotes(notes, { query: '鸡蛋' }), [notes[0]])
  // “infer”只出现在第二条的正文里
  assert.deepEqual(filterNotes(notes, { query: 'infer' }), [notes[1]])
  // 不存在的关键字 → 空结果
  assert.deepEqual(filterNotes(notes, { query: '不存在的关键字' }), [])
})

test('filterNotes：大小写不敏感（标题与正文同等处理）', () => {
  const notes = sample()
  for (const query of ['typescript', 'TYPESCRIPT', 'TyPeScRiPt']) {
    assert.deepEqual(filterNotes(notes, { query }), [notes[1]])
  }
  // 正文大小写：Quick Notes 正文存在于第三条
  for (const query of ['quick notes', 'QUICK NOTES']) {
    assert.deepEqual(filterNotes(notes, { query }), [notes[2]])
  }
})

test('filterNotes：标签筛选（单选、trim、“全部”/空不过滤、未知标签无命中）', () => {
  const notes = sample()
  assert.deepEqual(filterNotes(notes, { tag: '生活' }), [notes[0]])
  assert.deepEqual(filterNotes(notes, { tag: '技术' }), [notes[1]])
  // 标签值两端空白被忽略
  assert.deepEqual(filterNotes(notes, { tag: '  工作  ' }), [notes[2]])

  // “全部”与空字符串都表示不按标签过滤
  assert.deepEqual(filterNotes(notes, { tag: '' }), notes)
  assert.deepEqual(filterNotes(notes, { tag: '全部' }), notes)

  // 不存在的标签 → 空结果
  assert.deepEqual(filterNotes(notes, { tag: '不存在' }), [])
})

test('filterNotes：搜索与标签按 AND 组合', () => {
  const notes = sample()
  // 关键字命中但标签不符 → 无结果
  assert.deepEqual(filterNotes(notes, { query: '牛奶', tag: '工作' }), [])
  // 标签命中但关键字不符 → 无结果
  assert.deepEqual(filterNotes(notes, { query: '不存在', tag: '生活' }), [])
  // 两者同时命中 → 只剩该条
  assert.deepEqual(filterNotes(notes, { query: '牛奶', tag: '生活' }), [notes[0]])
  assert.deepEqual(filterNotes(notes, { query: '笔记', tag: '技术' }), [notes[1]])
  // 标签为“全部”时组合退化为纯搜索
  assert.deepEqual(filterNotes(notes, { query: '纪要', tag: '全部' }), [notes[2]])
})

test('filterNotes：不修改入参（纯函数）', () => {
  const notes = sample()
  const snapshot = JSON.parse(JSON.stringify(notes))
  const result = filterNotes(notes, { query: '牛奶', tag: '生活' })
  assert.deepEqual(notes, snapshot)
  assert.notEqual(result, notes)
})

test('clearFilters：返回默认筛选状态，重置后恢复全部笔记', () => {
  const notes = sample()

  const cleared = clearFilters()
  assert.deepEqual(cleared, { query: '', tag: '' })

  // 每次调用都是新对象，互不共享引用
  assert.notEqual(clearFilters(), cleared)

  // 从“搜索 + 标签”组合状态清除后，过滤结果等于全部笔记
  const filtered = filterNotes(notes, { query: '牛奶', tag: '生活' })
  assert.equal(filtered.length, 1)
  assert.deepEqual(filterNotes(notes, { ...cleared }), notes)

  // 清除只重置筛选，不影响已存在的笔记集合
  assert.deepEqual(notes, sample())
})

test('旧数据迁移：旧字符串数组升级为 v2 后仍可被搜索与标签筛选', () => {
  const storage = memory()

  // 1) 旧版存储：纯字符串数组
  storage.setItem('quick-notes', JSON.stringify(['买牛奶', 'TypeScript 笔记']))
  const migrated = loadNotes(storage)
  assert.deepEqual(migrated, [note('买牛奶'), note('TypeScript 笔记')])
  // 归一后旧笔记无标签，但标题/正文都可检索（大小写不敏感）
  assert.deepEqual(filterNotes(migrated, { query: '牛奶' }), [migrated[0]])
  assert.deepEqual(filterNotes(migrated, { query: 'typescript' }), [migrated[1]])
  assert.deepEqual(filterNotes(migrated, { tag: '' }), migrated)

  // 2) 旧数据直接传给 filterNotes（未经过 loadNotes）也兼容：字符串按标题+正文匹配
  assert.deepEqual(filterNotes(['买牛奶'], { query: '牛奶' }), ['买牛奶'])
  assert.deepEqual(filterNotes(['买牛奶'], { query: 'TYPESCRIPT' }), [])

  // 3) 落盘再读回：迁移结果保持 v2 且不丢数据
  saveNotes(storage, migrated)
  assert.deepEqual(loadNotes(storage), migrated)
  assert.deepEqual(JSON.parse(storage.getItem('quick-notes')), migrated)
})

test('collectTags：按首次出现顺序去重、丢弃空白标签、非数组输入降级', () => {
  const notes = [
    note('a', 'a', ['技术', '生活']),
    note('b', 'b', ['生活', ' 技术 ', '', '  ']),
    note('c', 'c', []),
    note('d', 'd', ['工作']),
  ]
  assert.deepEqual(collectTags(notes), ['技术', '生活', '工作'])
  assert.deepEqual(collectTags([]), [])
  assert.deepEqual(collectTags(null), [])

  // 标签集合可直接驱动筛选：每个标签至少命中一条笔记
  for (const tag of collectTags(notes)) {
    assert.ok(filterNotes(notes, { tag }).length >= 1)
  }
})

// ---- 表单接线：index.html 的标签输入框 → addNote → 存储 / 标签筛选 ----

test('index.html：新增表单内存在可空的标签输入框', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  const form = (html.match(/<form id="note-form">[\s\S]*?<\/form>/) || [])[0] || ''
  assert.match(form, /id="note-input"/)
  const tagInput = form.match(/<input[^>]*id="note-tags"[^>]*>/)
  assert.ok(tagInput, '表单内应有 id="note-tags" 的输入框')
  // 标签不是必填项：可空
  assert.doesNotMatch(tagInput[0], /\brequired\b/)
})

test('bindApp：提交表单时把标签输入写入 tags，并清空输入、刷新标签选项', () => {
  const storage = memory()
  const elements = {
    'note-form': createElement('form'),
    'note-input': createElement('input'),
    'note-tags': createElement('input'),
    'note-list': createElement('ul'),
    'search-input': createElement('input'),
    'tag-filter': createElement('select'),
    'clear-filters': createElement('button'),
  }
  bindApp(fakeDocument(elements), storage)

  // 初始空状态：只有“全部标签”一个选项
  assert.deepEqual(loadNotes(storage), [])
  assert.deepEqual(elements['tag-filter'].children.map((option) => option.value), [''])

  elements['note-input'].value = '买牛奶'
  elements['note-tags'].value = ' 生活 , 采购，生活 '
  elements['note-form'].fire('submit', { preventDefault() {} })

  // 标签按逗号拆分/trim/去重后写入存储
  assert.deepEqual(loadNotes(storage), [note('买牛奶', '买牛奶', ['生活', '采购'])])
  // 两个输入框提交后清空
  assert.equal(elements['note-input'].value, '')
  assert.equal(elements['note-tags'].value, '')
  // 标签下拉跟随新笔记重建
  assert.deepEqual(elements['tag-filter'].children.map((option) => option.value), ['', '生活', '采购'])
  assert.deepEqual(elements['note-list'].children.map((item) => item.textContent), ['买牛奶'])

  // 标签留空也能新增（可空），tags 为 []
  elements['note-input'].value = '无标签笔记'
  elements['note-form'].fire('submit', { preventDefault() {} })
  assert.deepEqual(loadNotes(storage).at(-1), note('无标签笔记'))
  assert.deepEqual(elements['note-list'].children.map((item) => item.textContent), ['买牛奶', '无标签笔记'])

  // 新写入的标签可立即筛选命中（不再只命中存量数据）
  elements['tag-filter'].value = '采购'
  elements['tag-filter'].fire('change', { target: { value: '采购' } })
  assert.deepEqual(elements['note-list'].children.map((item) => item.textContent), ['买牛奶'])
})

test('bindApp：页面缺少标签输入框时静默降级，仍可用空 tags 新增', () => {
  const storage = memory()
  const elements = {
    'note-form': createElement('form'),
    'note-input': createElement('input'),
    'note-list': createElement('ul'),
    'search-input': createElement('input'),
    'tag-filter': createElement('select'),
    'clear-filters': createElement('button'),
  }
  bindApp(fakeDocument(elements), storage)
  elements['note-input'].value = '旧页面笔记'
  elements['note-form'].fire('submit', { preventDefault() {} })
  assert.deepEqual(loadNotes(storage), [note('旧页面笔记')])
})

// ---- 筛选区接线：index.html 的三个筛选控件 + 三类事件 ----

test('index.html：三个筛选控件 #search-input / #tag-filter / #clear-filters 均存在', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  // 三个控件应同处一个 role="search" 的筛选区
  const filters = (html.match(/<div class="filters"[\s\S]*?<\/div>/) || [])[0] || ''
  assert.ok(filters, 'index.html 应有 class="filters" 的筛选区')

  // #search-input：搜索输入框，type="search"
  const searchInput = filters.match(/<input[^>]*id="search-input"[^>]*>/)
  assert.ok(searchInput, '筛选区应有 id="search-input" 的输入框')
  assert.match(searchInput[0], /type="search"/)

  // #tag-filter：标签下拉，默认选项为“全部标签”（value=""）
  const tagFilter = filters.match(/<select[^>]*id="tag-filter"[^>]*>[\s\S]*?<\/select>/)
  assert.ok(tagFilter, '筛选区应有 id="tag-filter" 的下拉框')
  assert.match(tagFilter[0], /<option value="">全部标签<\/option>/)

  // #clear-filters：清除按钮，type="button" 以免触发表单提交
  const clearButton = filters.match(/<button[^>]*id="clear-filters"[^>]*>/)
  assert.ok(clearButton, '筛选区应有 id="clear-filters" 的按钮')
  assert.match(clearButton[0], /type="button"/)

  // 三个 id 在整份文档中唯一，避免 getElementById 取到非预期节点
  for (const id of ['search-input', 'tag-filter', 'clear-filters']) {
    assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, `id="${id}" 应只出现一次`)
  }
})

test('bindApp：#search-input 的 input 与 #tag-filter 的 change 驱动筛选（AND）', () => {
  const storage = memory()
  saveNotes(storage, sample())

  const elements = {
    'note-form': createElement('form'),
    'note-input': createElement('input'),
    'note-tags': createElement('input'),
    'note-list': createElement('ul'),
    'search-input': createElement('input'),
    'tag-filter': createElement('select'),
    'clear-filters': createElement('button'),
  }
  bindApp(fakeDocument(elements), storage)
  const titles = () => elements['note-list'].children.map((item) => item.textContent)

  // bindApp 初始渲染：全量笔记 + 标签下拉跟随数据
  assert.deepEqual(titles(), ['买牛奶', 'TypeScript 笔记', '会议纪要'])
  assert.deepEqual(elements['tag-filter'].children.map((option) => option.value), ['', '生活', '技术', '学习', '工作'])

  // input 事件：关键字取自 event.target.value，标题/正文命中即过滤
  elements['search-input'].value = '牛奶'
  elements['search-input'].fire('input', { target: { value: '牛奶' } })
  assert.deepEqual(titles(), ['买牛奶'])

  // 无 event 时回退到控件自身 value（eventValue 的兜底路径）
  elements['search-input'].value = '纪要'
  elements['search-input'].fire('input')
  assert.deepEqual(titles(), ['会议纪要'])

  // 清空关键字恢复全量；change 事件单独生效为标签筛选
  elements['search-input'].fire('input', { target: { value: '' } })
  assert.deepEqual(titles(), ['买牛奶', 'TypeScript 笔记', '会议纪要'])
  elements['tag-filter'].fire('change', { target: { value: '技术' } })
  assert.deepEqual(titles(), ['TypeScript 笔记'])

  // 关键字与标签按 AND 组合：关键字只在别的笔记里 → 无命中，渲染空状态
  elements['search-input'].fire('input', { target: { value: '牛奶' } })
  assert.deepEqual(titles(), ['没有匹配的笔记'])
  assert.equal(elements['tag-filter'].value, '技术')

  // 同一标签下换成正文关键词 → 重新命中，并把状态回写到搜索框
  elements['search-input'].fire('input', { target: { value: 'infer' } })
  assert.equal(elements['search-input'].value, 'infer')
  assert.deepEqual(titles(), ['TypeScript 笔记'])
})

test('bindApp：#clear-filters 的 click 重置筛选控件并恢复全量', () => {
  const storage = memory()
  saveNotes(storage, sample())

  const elements = {
    'note-form': createElement('form'),
    'note-input': createElement('input'),
    'note-tags': createElement('input'),
    'note-list': createElement('ul'),
    'search-input': createElement('input'),
    'tag-filter': createElement('select'),
    'clear-filters': createElement('button'),
  }
  bindApp(fakeDocument(elements), storage)
  const titles = () => elements['note-list'].children.map((item) => item.textContent)
  const search = elements['search-input']
  const tagFilter = elements['tag-filter']

  // 先叠加搜索 + 标签筛选，确认列表已收窄
  search.value = '牛奶'
  search.fire('input', { target: { value: '牛奶' } })
  tagFilter.value = '生活'
  tagFilter.fire('change', { target: { value: '生活' } })
  assert.deepEqual(titles(), ['买牛奶'])
  assert.equal(search.value, '牛奶')
  assert.equal(tagFilter.value, '生活')

  // 点击清除：两个控件回写默认值，列表恢复全量
  elements['clear-filters'].fire('click')
  assert.equal(search.value, '')
  assert.equal(tagFilter.value, '')
  assert.deepEqual(titles(), ['买牛奶', 'TypeScript 笔记', '会议纪要'])

  // 幂等：无筛选时再次点击不改变控件与列表
  elements['clear-filters'].fire('click')
  assert.equal(search.value, '')
  assert.equal(tagFilter.value, '')
  assert.deepEqual(titles(), ['买牛奶', 'TypeScript 笔记', '会议纪要'])
})
