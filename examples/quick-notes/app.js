// P5-05 示例：最小可执行笔记应用（零依赖，纯 DOM）。
const STORAGE_KEY = 'quick-notes'

export function loadNotes(storage) {
  try {
    const raw = storage.getItem(STORAGE_KEY)
    const parsed = raw === null ? [] : JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string' && item !== '') : []
  } catch {
    return []
  }
}

export function saveNotes(storage, notes) {
  storage.setItem(STORAGE_KEY, JSON.stringify(Array.isArray(notes) ? notes : []))
}

export function addNote(notes, text) {
  const value = typeof text === 'string' ? text.trim() : ''
  if (value === '') return notes
  return [...notes, value]
}

export function bindApp(document, storage) {
  const form = document.getElementById('note-form')
  const input = document.getElementById('note-input')
  const list = document.getElementById('note-list')
  let notes = loadNotes(storage)
  const render = () => {
    list.textContent = ''
    for (const note of notes) {
      const item = document.createElement('li')
      item.textContent = note
      list.appendChild(item)
    }
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const next = addNote(notes, input.value)
    if (next === notes) return
    notes = next
    saveNotes(storage, notes)
    input.value = ''
    render()
  })
  render()
}

if (typeof document !== 'undefined' && typeof localStorage !== 'undefined') bindApp(document, localStorage)
