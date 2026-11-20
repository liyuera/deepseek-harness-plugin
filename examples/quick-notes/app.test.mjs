// quick-notes 的最小验收：load/save/add 纯函数行为（Note v2 模型）+ 搜索/标签筛选/清除/旧数据迁移。
import test from 'node:test'
import assert from 'node:assert/strict'
import { addNote, clearFilters, collectTags, filterNotes, loadNotes, saveNotes } from './app.js'

const memory = () => {
  const data = new Map()
  return { getItem: (key) => (data.has(key) ? data.get(key) : null), setItem: (key, value) => data.set(key, value) }
}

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
