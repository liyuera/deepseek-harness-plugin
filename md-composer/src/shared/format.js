/**
 * Markdown 格式改写：工具栏按钮 → 替换草稿某一段的纯函数。
 *
 * 纯逻辑、零依赖，可被 Node 直接 import 单测；构建时内联进浏览器半边。
 *
 * 返回的是**要替换的区间**（可能比原选区更宽，用于“再点一次取消格式”），
 * 调用方把它交给 `inputActions.insertText(text, { start, end, draftRev })`。
 */

/** 支持的行内包裹格式：格式名 → 分隔符。 */
const WRAP_DELIMITERS = {
  bold: '**',
  italic: '*',
  strike: '~~',
  code: '`',
}

/** 支持的行前缀格式：格式名 → 前缀（或前缀匹配规则）。 */
const LINE_PREFIXES = {
  ul: '- ',
  task: '- [ ] ',
  quote: '> ',
}

const ORDERED_PREFIX_RE = /^\d{1,9}[.)]\s/u

/**
 * 把一次格式动作套用到草稿上。
 *
 * @param {string} format - `bold` / `italic` / `strike` / `code` / `codeblock` /
 *   `quote` / `ul` / `ol` / `task` / `h1` / `h2` / `h3` / `link` / `table` / `hr`。
 * @param {string} draft - 当前草稿全文。
 * @param {number} start - 选区起点（草稿坐标）。
 * @param {number} end - 选区终点（草稿坐标）。
 * @param {{ placeholder?: string, linkLabel?: string, columns?: readonly string[] }} [options]
 *   文案占位（由 locale 提供，格式逻辑本身不写死界面文字）。
 * @returns {{ start: number, end: number, text: string } | null} 替换区间与替换文本；未知格式返回 null。
 */
export function applyFormat (format, draft, start, end, options = {}) {
  const text = String(draft === undefined || draft === null ? '' : draft)
  const from = clamp(start, 0, text.length)
  const to = clamp(end, from, text.length)
  const selected = text.slice(from, to)
  const placeholder = options.placeholder === undefined ? '文本' : options.placeholder

  if (Object.hasOwn(WRAP_DELIMITERS, format)) {
    const delimiter = WRAP_DELIMITERS[format]
    return toggleWrap(text, from, to, selected, delimiter, placeholder)
  }

  switch (format) {
    case 'codeblock':
      return blockInsert(text, from, to, selected === '' ? placeholder : selected, '```')
    case 'quote':
    case 'ul':
    case 'task':
      return toggleLinePrefix(text, from, to, selected, LINE_PREFIXES[format])
    case 'ol':
      return toggleOrderedPrefix(text, from, to, selected)
    case 'h1':
    case 'h2':
    case 'h3': {
      const marker = '#'.repeat(Number.parseInt(format.slice(1), 10)) + ' '
      return toggleHeading(text, from, to, selected, marker)
    }
    case 'link':
      return applyLink(text, from, to, selected, options.linkLabel === undefined ? '链接' : options.linkLabel)
    case 'table':
      return applyTable(text, from, to, options.columns)
    case 'hr':
      return blockInsert(text, from, to, '---', null)
    default:
      return null
  }
}

/**
 * 行内包裹 / 取消包裹。
 * @param {string} text - 全文。
 * @param {number} from - 选区起点。
 * @param {number} to - 选区终点。
 * @param {string} selected - 选中文本。
 * @param {string} delimiter - 分隔符。
 * @param {string} placeholder - 空选区占位词。
 * @returns {{ start: number, end: number, text: string }} 替换区间与文本。
 */
function toggleWrap (text, from, to, selected, delimiter, placeholder) {
  const width = delimiter.length
  const outsideBefore = text.slice(from - width, from)
  const outsideAfter = text.slice(to, to + width)
  // 已经是 `**x**` 且选区在中间：连分隔符一起替换掉。
  if (outsideBefore === delimiter && outsideAfter === delimiter && selected !== '') {
    return { start: from - width, end: to + width, text: selected }
  }
  // 选区自己带着分隔符：直接剥掉。
  if (selected.length > width * 2 && selected.startsWith(delimiter) && selected.endsWith(delimiter)) {
    return { start: from, end: to, text: selected.slice(width, selected.length - width) }
  }
  if (selected === '') return { start: from, end: to, text: `${delimiter}${placeholder}${delimiter}` }
  if (!selected.includes('\n')) {
    return { start: from, end: to, text: wrapTrimmed(selected, delimiter, delimiter, placeholder) }
  }
  // 多行选区逐行包裹，避免 `**a\nb**` 这种跨行强调失效。
  const lines = selected.split('\n').map(line => (line.trim() === '' ? line : wrapTrimmed(line, delimiter, delimiter, placeholder)))
  return { start: from, end: to, text: lines.join('\n') }
}

/**
 * 保留选区首尾空白地包裹。
 * @param {string} selected - 选中文本。
 * @param {string} prefix - 前缀。
 * @param {string} suffix - 后缀。
 * @param {string} placeholder - 空内容占位词。
 * @returns {string} 包裹结果。
 */
function wrapTrimmed (selected, prefix, suffix, placeholder) {
  const match = /^(\s*)([\s\S]*?)(\s*)$/u.exec(selected)
  const lead = match[1]
  const core = match[2]
  const trail = match[3]
  if (core === '') return `${prefix}${placeholder}${suffix}`
  return `${lead}${prefix}${core}${suffix}${trail}`
}

/**
 * 行前缀格式（引用 / 无序 / 任务）：全部行已有前缀时视为取消。
 * @param {string} text - 全文。
 * @param {number} from - 选区起点。
 * @param {number} to - 选区终点。
 * @param {string} selected - 选中文本。
 * @param {string} prefix - 行前缀。
 * @returns {{ start: number, end: number, text: string }} 替换区间与文本。
 */
function toggleLinePrefix (text, from, to, selected, prefix) {
  if (selected === '') return { start: from, end: to, text: prefix }
  const lines = selected.split('\n')
  const allPrefixed = lines.every(line => line.trim() === '' || line.startsWith(prefix))
  const next = lines.map((line) => {
    if (line.trim() === '') return line
    return allPrefixed ? line.slice(prefix.length) : `${prefix}${line}`
  }).join('\n')
  return { start: from, end: to, text: next }
}

/**
 * 有序列表：全部行已有 `N.` 前缀时取消，否则统一编号。
 * @param {string} text - 全文。
 * @param {number} from - 选区起点。
 * @param {number} to - 选区终点。
 * @param {string} selected - 选中文本。
 * @returns {{ start: number, end: number, text: string }} 替换区间与文本。
 */
function toggleOrderedPrefix (text, from, to, selected) {
  if (selected === '') return { start: from, end: to, text: '1. ' }
  const lines = selected.split('\n')
  const allOrdered = lines.every(line => line.trim() === '' || ORDERED_PREFIX_RE.test(line))
  if (allOrdered) {
    return { start: from, end: to, text: lines.map(line => (line.trim() === '' ? line : line.replace(ORDERED_PREFIX_RE, ''))).join('\n') }
  }
  let counter = 0
  const next = lines.map((line) => {
    if (line.trim() === '') return line
    counter += 1
    return `${counter}. ${line}`
  }).join('\n')
  return { start: from, end: to, text: next }
}

/**
 * 标题：已是同级别标题则取消，否则替换原有标题标记。
 * @param {string} text - 全文。
 * @param {number} from - 选区起点。
 * @param {number} to - 选区终点。
 * @param {string} selected - 选中文本。
 * @param {string} marker - 形如 `## ` 的前缀。
 * @returns {{ start: number, end: number, text: string }} 替换区间与文本。
 */
function toggleHeading (text, from, to, selected, marker) {
  const body = selected === '' ? '标题' : selected
  const lines = body.split('\n')
  const allSame = lines.every(line => line.trim() === '' || line.startsWith(marker))
  const next = lines.map((line) => {
    if (line.trim() === '') return line
    const stripped = line.replace(/^#{1,6}\s/u, '')
    return allSame ? stripped : `${marker}${stripped}`
  }).join('\n')
  return { start: from, end: to, text: next }
}

/**
 * 链接：选中 URL 时把它变成链接地址，否则用选中文字当标签。
 * @param {string} text - 全文。
 * @param {number} from - 选区起点。
 * @param {number} to - 选区终点。
 * @param {string} selected - 选中文本。
 * @param {string} label - 空选区时的标签词。
 * @returns {{ start: number, end: number, text: string }} 替换区间与文本。
 */
function applyLink (text, from, to, selected, label) {
  const trimmed = selected.trim()
  if (/^https?:\/\//iu.test(trimmed)) {
    return { start: from, end: to, text: `[${label}](${trimmed})` }
  }
  const body = selected === '' ? label : selected
  return { start: from, end: to, text: `[${body}](https://)` }
}

/**
 * 表格：选中内容按行灌进第一列，否则插入 2×2 模板。
 * @param {string} text - 全文。
 * @param {number} from - 选区起点。
 * @param {number} to - 选区终点。
 * @param {readonly string[] | undefined} columns - 表头文案。
 * @returns {{ start: number, end: number, text: string }} 替换区间与文本。
 */
function applyTable (text, from, to, columns) {
  const header = Array.isArray(columns) && columns.length >= 2 ? [columns[0], columns[1]] : ['列 1', '列 2']
  const selected = text.slice(from, to)
  const rows = selected.split('\n').map(line => line.trim()).filter(line => line !== '')
  const head = `| ${header[0]} | ${header[1]} |`
  const divider = '| --- | --- |'
  const body = rows.length === 0
    ? ['|  |  |']
    : rows.map(cell => `| ${cell.replace(/\|/gu, '\\|')} |  |`)
  return { start: from, end: to, text: [head, divider, ...body].join('\n') }
}

/**
 * 独占一行的块插入（围栏代码块 / 分隔线），必要时补首尾换行。
 * @param {string} text - 全文。
 * @param {number} from - 选区起点。
 * @param {number} to - 选区终点。
 * @param {string} body - 块内容。
 * @param {string | null} fence - 围栏字符；null 表示不包裹。
 * @returns {{ start: number, end: number, text: string }} 替换区间与文本。
 */
function blockInsert (text, from, to, body, fence) {
  const before = text.slice(0, from)
  const after = text.slice(to)
  const lead = before === '' || before.endsWith('\n') ? '' : '\n'
  const trail = after === '' || after.startsWith('\n') ? '' : '\n'
  const content = fence === null ? body : `${fence}\n${body}\n${fence}`
  return { start: from, end: to, text: `${lead}${content}${trail}` }
}

/**
 * 数值夹取。
 * @param {number} value - 原值。
 * @param {number} min - 下界。
 * @param {number} max - 上界。
 * @returns {number} 夹取结果。
 */
function clamp (value, min, max) {
  const number = Number.isFinite(value) ? Math.trunc(value) : min
  return Math.min(Math.max(number, min), max)
}

/** 工具栏动作清单：图标用文字字形，label 走 locale。 */
export const FORMAT_ACTIONS = [
  'bold',
  'italic',
  'strike',
  'code',
  'codeblock',
  'quote',
  'ul',
  'ol',
  'task',
  'h1',
  'h2',
  'h3',
  'link',
  'table',
  'hr',
]
