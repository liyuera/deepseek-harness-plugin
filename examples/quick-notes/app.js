// P5-05 示例：最小可执行笔记应用（零依赖，纯 DOM）。
// 数据层采用 Note v2：{ title, content, tags }；兼容旧版字符串数组存储。
const STORAGE_KEY = 'quick-notes'

const normalizeTags = (tags) => (Array.isArray(tags) ? tags.filter((tag) => typeof tag === 'string') : [])

// 把单个存储项归一为完整 Note v2；无法识别或内容为空时返回 null，由调用方丢弃。
function normalizeNote(item) {
  if (typeof item === 'string') {
    const text = item.trim()
    return text === '' ? null : { title: text, content: text, tags: [] }
  }
  if (item === null || typeof item !== 'object' || Array.isArray(item)) return null
  const title = typeof item.title === 'string' ? item.title.trim() : ''
  const content = typeof item.content === 'string' ? item.content.trim() : ''
  const primary = title || content
  if (primary === '') return null
  return { title: primary, content: content || title, tags: normalizeTags(item.tags) }
}

export function loadNotes(storage) {
  try {
    const raw = storage.getItem(STORAGE_KEY)
    const parsed = raw === null ? [] : JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.map(normalizeNote).filter((note) => note !== null)
  } catch {
    return []
  }
}

export function saveNotes(storage, notes) {
  // 落盘前同样归一：保证存储始终是 Note v2，旧字符串数组写入时自动升级。
  const normalized = Array.isArray(notes) ? notes.map(normalizeNote).filter((note) => note !== null) : []
  storage.setItem(STORAGE_KEY, JSON.stringify(normalized))
}

// 标签输入解析：逗号分隔（兼容中文逗号），逐项 trim、丢弃空项、按首次出现去重。
// 非字符串/非数组输入（undefined、数字等）降级为空数组，保证 tags 字段始终是字符串数组。
export function parseTags(input) {
  const parts = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/[,，]/) : []
  const tags = []
  for (const value of parts) {
    const tag = typeof value === 'string' ? value.trim() : ''
    if (tag !== '' && !tags.includes(tag)) tags.push(tag)
  }
  return tags
}

// addNote：text 为空不新增；tags 可空，可直接传表单里的逗号分隔文本（也兼容字符串数组）。
export function addNote(notes, text, tags = '') {
  const value = typeof text === 'string' ? text.trim() : ''
  if (value === '') return notes
  return [...notes, { title: value, content: value, tags: parseTags(tags) }]
}

// ---- 检索核心（纯函数）：不改入参、返回新数组/新对象，便于单测直接覆盖。----

// 标签筛选的“全部”取值：空字符串（select 默认值）与“全部”都表示不按标签过滤。
const ALL_TAGS = new Set(['', '全部'])

const trimText = (value) => (typeof value === 'string' ? value.trim() : '')

// 提取单条笔记的检索字段；兼容旧版字符串存储，title 缺失时只按 content 匹配。
const searchFields = (note) => {
  if (typeof note === 'string') return { title: note, content: note, tags: [] }
  if (note === null || typeof note !== 'object') return { title: '', content: '', tags: [] }
  return {
    title: typeof note.title === 'string' ? note.title : '',
    content: typeof note.content === 'string' ? note.content : '',
    tags: normalizeTags(note.tags),
  }
}

// filterNotes：query 先 trim、大小写不敏感匹配 title 或 content；tag 单选，与 query 按 AND 组合。
export function filterNotes(notes, filters = {}) {
  const source = Array.isArray(notes) ? notes : []
  const { query, tag } = filters !== null && typeof filters === 'object' ? filters : {}
  const keyword = trimText(query).toLowerCase()
  const selectedTag = trimText(tag)
  const anyTag = ALL_TAGS.has(selectedTag)
  return source.filter((note) => {
    const fields = searchFields(note)
    if (!anyTag && !fields.tags.some((value) => trimText(value) === selectedTag)) return false
    if (keyword === '') return true
    return fields.title.toLowerCase().includes(keyword) || fields.content.toLowerCase().includes(keyword)
  })
}

// collectTags：按首次出现顺序去重，空字符串（含纯空白）标签丢弃。
export function collectTags(notes) {
  const tags = []
  for (const note of Array.isArray(notes) ? notes : []) {
    for (const value of searchFields(note).tags) {
      const tag = trimText(value)
      if (tag !== '' && !tags.includes(tag)) tags.push(tag)
    }
  }
  return tags
}

// clearFilters：返回一份全新的默认筛选状态（query 空、tag 取“全部”的空值）。
export function clearFilters() {
  return { query: '', tag: '' }
}

// ---- 视图接线：筛选状态驱动渲染；任一新控件缺失时静默降级（不抛错）。----

// 空状态文案：没有任何笔记 / 筛选后无命中，分开提示更准确。
const EMPTY_NOTES_TEXT = '暂无笔记，先添加一条吧'
const EMPTY_FILTERED_TEXT = '没有匹配的笔记'

// 事件取值：优先事件目标的值，其次控件自身的值，最后回退默认值，兼容无 event 的调用。
const eventValue = (event, control, fallback) => {
  const target = event !== null && typeof event === 'object' ? event.target : null
  if (target !== null && typeof target === 'object' && typeof target.value === 'string') return target.value
  if (control !== null && typeof control === 'object' && typeof control.value === 'string') return control.value
  return fallback
}

const isElement = (value) => value !== null && typeof value === 'object'
const canListen = (value) => isElement(value) && typeof value.addEventListener === 'function'

export function bindApp(document, storage) {
  const form = document.getElementById('note-form')
  const input = document.getElementById('note-input')
  const tagInput = document.getElementById('note-tags')
  const list = document.getElementById('note-list')
  const searchInput = document.getElementById('search-input')
  const tagFilter = document.getElementById('tag-filter')
  const clearButton = document.getElementById('clear-filters')
  let notes = loadNotes(storage)
  let filters = clearFilters()

  // 把内部筛选状态回写到控件：清除/筛选后输入框与下拉框始终与状态一致。
  // 仅在值不同时写入，避免输入过程中无谓赋值把光标顶到末尾。
  const syncControls = () => {
    if (isElement(searchInput) && searchInput.value !== filters.query) searchInput.value = filters.query
    if (isElement(tagFilter) && tagFilter.value !== filters.tag) tagFilter.value = filters.tag
  }

  // 标签选项跟随笔记数据重建，并尽量保留用户当前选择；选择失效时回落“全部”。
  const syncTagOptions = () => {
    if (!isElement(tagFilter)) return
    const tags = collectTags(notes)
    if (typeof tagFilter.textContent === 'string') tagFilter.textContent = ''
    const all = document.createElement('option')
    all.value = ''
    all.textContent = '全部标签'
    tagFilter.appendChild(all)
    for (const tag of tags) {
      const option = document.createElement('option')
      option.value = tag
      option.textContent = tag
      tagFilter.appendChild(option)
    }
    if (filters.tag !== '' && !tags.includes(filters.tag)) filters = { ...filters, tag: '' }
    tagFilter.value = filters.tag
  }

  // render 的唯一数据来源是 filterNotes(notes, filters)：无命中时渲染空状态。
  const render = () => {
    if (!isElement(list)) return
    const visible = filterNotes(notes, filters)
    list.textContent = ''
    if (visible.length === 0) {
      const empty = document.createElement('li')
      empty.className = 'empty'
      empty.textContent = notes.length === 0 ? EMPTY_NOTES_TEXT : EMPTY_FILTERED_TEXT
      list.appendChild(empty)
      return
    }
    for (const note of visible) {
      const item = document.createElement('li')
      item.textContent = note.title
      list.appendChild(item)
    }
  }

  if (canListen(form)) {
    form.addEventListener('submit', (event) => {
      if (event !== null && typeof event === 'object' && typeof event.preventDefault === 'function') event.preventDefault()
      const next = addNote(notes, isElement(input) ? input.value : '', isElement(tagInput) ? tagInput.value : '')
      if (next === notes) return
      notes = next
      saveNotes(storage, notes)
      if (isElement(input)) input.value = ''
      if (isElement(tagInput)) tagInput.value = ''
      syncTagOptions()
      render()
    })
  }

  if (canListen(searchInput)) {
    searchInput.addEventListener('input', (event) => {
      filters = { ...filters, query: eventValue(event, searchInput, '') }
      syncControls()
      render()
    })
  }

  if (canListen(tagFilter)) {
    tagFilter.addEventListener('change', (event) => {
      filters = { ...filters, tag: eventValue(event, tagFilter, '') }
      syncControls()
      render()
    })
  }

  if (canListen(clearButton)) {
    clearButton.addEventListener('click', () => {
      filters = clearFilters()
      syncControls()
      render()
    })
  }

  syncTagOptions()
  syncControls()
  render()
}

if (typeof document !== 'undefined' && typeof localStorage !== 'undefined') bindApp(document, localStorage)
