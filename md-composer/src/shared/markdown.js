/**
 * Markdown（GFM 子集）解析器与 React 渲染器。
 *
 * 纯逻辑，零依赖：解析只产出可 JSON 序列化的 AST，渲染只调用调用方传进来的
 * `h`（`React.createElement`）。因此这个模块可以被 Node 直接 import 做单测，
 * 构建时原样内联进浏览器半边的 factory 闭包（见 `scripts/build-client.mjs`）。
 *
 * 设计取舍：
 * - **不渲染原始 HTML**：`<div>` 一律按转义文本输出，杜绝注入。
 * - **链接协议白名单**：只放行 http/https/mailto，其余（`javascript:`、`data:`、
 *   相对地址）降级为纯文本——消息里的相对地址没有可靠基准，点到就是打宿主页面。
 * - **软换行即硬换行**：聊天里用户按下的回车就是换行，所以段落内的 `\n` 直接变 `<br>`。
 * - **解析失败不抛**：`parseMarkdown` 自身不会因语法歧义抛错；渲染层另有兜底。
 */

/** 内联解析缓存上限（同一段文本在重渲染时直接命中）。 */
const INLINE_CACHE_LIMIT = 512
/** 段落内允许的最大嵌套深度，防止畸形输入把栈打穿。 */
const MAX_INLINE_DEPTH = 6
/** 块级递归上限（套娃引用 / 列表）。 */
const MAX_BLOCK_DEPTH = 12

/** 行内解析缓存：key = 深度 + 文本。 */
const inlineCache = new Map()

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[ \t]*$/
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/
const HR_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/
const QUOTE_RE = /^ {0,3}>[ \t]?(.*)$/
const LIST_RE = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+)(.*)$/
const ORDERED_MARKER_RE = /^\d{1,9}[.)]$/
const TABLE_DELIM_CELL_RE = /^:?-+:?$/
const SAFE_LINK_PROTOCOL_RE = /^(?:https?:|mailto:)/iu
const SAFE_IMAGE_PROTOCOL_RE = /^https?:/iu
const ESCAPABLE = '\\`*_{}[]()#+-.!|~<>"\''
const PUNCTUATION_RE = /[!-/:-@[-`{-~]/u
const WORD_CHAR_RE = /[\p{L}\p{N}]/u

// ── 入口 ────────────────────────────────────────────────────────────────────

/**
 * 把 Markdown 文本解析成块级 AST。
 * @param {unknown} source - 原始文本。
 * @returns {readonly object[]} 块数组（空文本返回空数组）。
 */
export function parseMarkdown (source) {
  const text = String(source === undefined || source === null ? '' : source).replace(/\r\n?/gu, '\n')
  if (text.trim() === '') return []
  const lines = text.split('\n').map(line => line.replace(/\t/gu, '    '))
  return parseBlocks(lines, 0)
}

/**
 * 把块级 AST 渲成 React 节点。
 * @param {Function} h - `React.createElement`。
 * @param {readonly object[]} blocks - `parseMarkdown` 的结果。
 * @param {{ mode?: 'doc' | 'inline' }} [options] - `inline` 用于单行容器（队列预览）。
 * @returns {object | null} React 节点；无可渲染内容时返回 null。
 */
export function renderMarkdown (h, blocks, options = {}) {
  if (!Array.isArray(blocks) || blocks.length === 0) return null
  if (options.mode === 'inline') return renderCompact(h, blocks)
  return h('div', { className: 'dmd-root dmd-doc' }, blocks.map((block, index) => renderBlock(h, block, index)))
}

/**
 * 统计草稿：字数（去空白）、行数、块数。
 * @param {string} source - 原始草稿。
 * @param {readonly object[]} [blocks] - 已解析的 AST，省略时现算。
 * @returns {{ chars: number, lines: number, blocks: number }}
 */
export function markdownStats (source, blocks) {
  const text = String(source === undefined || source === null ? '' : source)
  const trimmed = text.trim()
  const resolved = blocks === undefined ? parseMarkdown(text) : blocks
  return {
    chars: trimmed === '' ? 0 : Array.from(trimmed.replace(/\s+/gu, '')).length,
    lines: trimmed === '' ? 0 : text.split('\n').length,
    blocks: Array.isArray(resolved) ? resolved.length : 0,
  }
}

/**
 * 校验并归一化一个链接地址。
 * @param {unknown} value - Markdown 里的目标地址。
 * @param {'link' | 'image'} [kind] - 链接或图片（图片只允许 http/https）。
 * @returns {string | null} 可用地址；不安全时 null（调用方降级为纯文本）。
 */
export function safeUrl (value, kind = 'link') {
  const raw = String(value === undefined || value === null ? '' : value).trim()
  if (raw === '') return null
  const protocol = kind === 'image' ? SAFE_IMAGE_PROTOCOL_RE : SAFE_LINK_PROTOCOL_RE
  return protocol.test(raw) ? raw : null
}

// ── 块级解析 ────────────────────────────────────────────────────────────────

/**
 * 逐行解析块级结构。
 * @param {readonly string[]} lines - 归一化后的行（tab 已展开）。
 * @param {number} depth - 递归深度。
 * @returns {object[]} 块数组。
 */
function parseBlocks (lines, depth) {
  const blocks = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    if (line.trim() === '') {
      index += 1
      continue
    }
    if (depth >= MAX_BLOCK_DEPTH) {
      // 超深嵌套：退化成普通段落，保证不丢内容也不炸栈。
      const rest = lines.slice(index).join('\n')
      blocks.push({ type: 'paragraph', inline: parseInline(rest) })
      break
    }

    const fence = FENCE_RE.exec(line)
    if (fence !== null) {
      const read = readFence(lines, index, fence)
      blocks.push(read.block)
      index = read.next
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading !== null) {
      const content = (heading[2] === undefined ? '' : heading[2]).replace(/[ \t]+#+[ \t]*$/u, '').trim()
      blocks.push({ type: 'heading', level: heading[1].length, inline: parseInline(content) })
      index += 1
      continue
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' })
      index += 1
      continue
    }

    if (QUOTE_RE.test(line)) {
      const read = readQuote(lines, index, depth)
      blocks.push(read.block)
      index = read.next
      continue
    }

    const table = tryReadTable(lines, index)
    if (table !== null) {
      blocks.push(table.block)
      index = table.next
      continue
    }

    if (LIST_RE.test(line)) {
      const read = readList(lines, index, depth)
      blocks.push(read.block)
      index = read.next
      continue
    }

    const read = readParagraph(lines, index)
    blocks.push(read.block)
    index = read.next
  }
  return blocks
}

/**
 * 读围栏代码块。
 * @param {readonly string[]} lines - 全部行。
 * @param {number} start - 开围栏所在行。
 * @param {RegExpExecArray} match - 开围栏匹配结果。
 * @returns {{ block: object, next: number }}
 */
function readFence (lines, start, match) {
  const fence = match[1]
  const lang = (match[2] === undefined ? '' : match[2]).trim()
  const char = fence[0] === '`' ? '`' : '~'
  const closer = new RegExp(`^ {0,3}${char === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`)
  const body = []
  let index = start + 1
  while (index < lines.length && !closer.test(lines[index])) {
    body.push(lines[index])
    index += 1
  }
  if (index < lines.length) index += 1
  return { block: { type: 'code', lang, text: body.join('\n') }, next: index }
}

/**
 * 读引用块（含懒惰续行）。
 * @param {readonly string[]} lines - 全部行。
 * @param {number} start - 引用首行。
 * @param {number} depth - 递归深度。
 * @returns {{ block: object, next: number }}
 */
function readQuote (lines, start, depth) {
  const body = []
  let index = start
  while (index < lines.length) {
    const match = QUOTE_RE.exec(lines[index])
    if (match !== null) {
      body.push(match[1])
      index += 1
      continue
    }
    const line = lines[index]
    const blank = line.trim() === ''
    const last = body.length === 0 ? '' : body[body.length - 1]
    if (!blank && last.trim() !== '' && !startsNewBlock(line)) {
      body.push(line)
      index += 1
      continue
    }
    break
  }
  return { block: { type: 'blockquote', blocks: parseBlocks(body, depth + 1) }, next: index }
}

/**
 * 读列表（含嵌套与任务项）。
 * @param {readonly string[]} lines - 全部行。
 * @param {number} start - 列表首行。
 * @param {number} depth - 递归深度。
 * @returns {{ block: object, next: number }}
 */
function readList (lines, start, depth) {
  const first = LIST_RE.exec(lines[start])
  const ordered = ORDERED_MARKER_RE.test(first[2])
  const startNumber = ordered ? Number.parseInt(first[2], 10) : 1
  const baseIndent = first[1].length
  const items = []
  let index = start
  while (index < lines.length) {
    const match = LIST_RE.exec(lines[index])
    if (match === null) break
    if (match[1].length !== baseIndent) break
    if (ORDERED_MARKER_RE.test(match[2]) !== ordered) break

    const marker = match[2]
    const contentIndent = baseIndent + marker.length + match[3].length
    let content = match[4]
    let checked = null
    const task = /^\[([ xX])\](?:[ \t]+(.*))?$/u.exec(content)
    if (task !== null) {
      checked = task[1] !== ' '
      content = task[2] === undefined ? '' : task[2]
    }
    const itemLines = [content]
    index += 1
    let pendingBlank = 0
    while (index < lines.length) {
      const raw = lines[index]
      if (raw.trim() === '') {
        pendingBlank += 1
        index += 1
        continue
      }
      const sibling = LIST_RE.exec(raw)
      const isSibling = sibling !== null && sibling[1].length === baseIndent
      const indent = countIndent(raw)
      if (pendingBlank > 0) {
        if (isSibling) break
        if (indent >= contentIndent) {
          for (let blank = 0; blank < pendingBlank; blank += 1) itemLines.push('')
          pendingBlank = 0
        } else break
      } else if (isSibling) break
      if (indent >= contentIndent) {
        itemLines.push(raw.slice(contentIndent))
        index += 1
        continue
      }
      if (startsNewBlock(raw)) break
      if (sibling !== null && sibling[1].length < contentIndent) break
      // 懒惰续行：不缩进的续写仍属于本项。
      itemLines.push(raw.trim())
      index += 1
    }
    items.push({ checked, blocks: parseBlocks(itemLines, depth + 1) })
    // 吃掉项之间的空行：仅当下一行仍是同级列表项。
    let probe = index
    while (probe < lines.length && lines[probe].trim() === '') probe += 1
    if (probe > index) {
      const next = probe < lines.length ? LIST_RE.exec(lines[probe]) : null
      if (next !== null && next[1].length === baseIndent && ORDERED_MARKER_RE.test(next[2]) === ordered) {
        index = probe
        continue
      }
      break
    }
  }
  return {
    block: { type: 'list', ordered, start: startNumber, items },
    next: index,
  }
}

/**
 * 读段落（到空行或下一个块起始）。
 * @param {readonly string[]} lines - 全部行。
 * @param {number} start - 段落首行。
 * @returns {{ block: object, next: number }}
 */
function readParagraph (lines, start) {
  const buffer = []
  let index = start
  while (index < lines.length) {
    const line = lines[index]
    if (line.trim() === '') break
    if (index > start && startsNewBlock(line)) break
    buffer.push(line.trim())
    index += 1
  }
  return { block: { type: 'paragraph', inline: parseInline(buffer.join('\n')) }, next: index }
}

/**
 * 尝试把当前行读成 GFM 表格。
 * @param {readonly string[]} lines - 全部行。
 * @param {number} start - 表头所在行。
 * @returns {{ block: object, next: number } | null}
 */
function tryReadTable (lines, start) {
  if (start + 1 >= lines.length) return null
  const headerLine = lines[start]
  if (!headerLine.includes('|')) return null
  const align = readTableAlign(lines[start + 1])
  if (align === null) return null
  const header = splitTableRow(headerLine)
  if (header.length !== align.length) return null
  const rows = []
  let index = start + 2
  while (index < lines.length) {
    const line = lines[index]
    if (line.trim() === '' || !line.includes('|')) break
    if (startsNewBlock(line) && !line.trim().startsWith('|')) break
    const cells = splitTableRow(line)
    const padded = []
    for (let column = 0; column < header.length; column += 1) {
      padded.push(parseInline(cells[column] === undefined ? '' : cells[column]))
    }
    rows.push(padded)
    index += 1
  }
  return {
    block: {
      type: 'table',
      align,
      header: header.map(cell => parseInline(cell)),
      rows,
    },
    next: index,
  }
}

/**
 * 解析表格分隔行，返回每列对齐方式。
 * @param {string} line - 分隔行。
 * @returns {(('left' | 'center' | 'right') | null)[] | null} 对齐数组；不是分隔行时 null。
 */
function readTableAlign (line) {
  if (!line.includes('|')) return null
  const cells = splitTableRow(line)
  if (cells.length === 0) return null
  for (const cell of cells) {
    if (!TABLE_DELIM_CELL_RE.test(cell)) return null
  }
  return cells.map((cell) => {
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return null
  })
}

/**
 * 按未转义的 `|` 切表格行，去掉首尾竖线。
 * @param {string} line - 表格行。
 * @returns {string[]} 单元格文本。
 */
function splitTableRow (line) {
  let text = line.trim()
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1)
  const cells = []
  let buffer = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '\\' && text[index + 1] === '|') {
      buffer += '|'
      index += 1
      continue
    }
    if (char === '|') {
      cells.push(buffer.trim())
      buffer = ''
      continue
    }
    buffer += char
  }
  cells.push(buffer.trim())
  return cells
}

/**
 * 判断一行是否会开启一个新的块（段落/列表的终止条件）。
 * @param {string} line - 待判断行。
 * @returns {boolean} 是否为新块起始。
 */
function startsNewBlock (line) {
  return FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    QUOTE_RE.test(line) ||
    LIST_RE.test(line)
}

/**
 * 数行首空格数。
 * @param {string} line - 一行文本。
 * @returns {number} 缩进宽度。
 */
function countIndent (line) {
  let width = 0
  while (width < line.length && line[width] === ' ') width += 1
  return width
}

// ── 行内解析 ────────────────────────────────────────────────────────────────

/**
 * 解析行内 Markdown（带缓存）。
 * @param {string} text - 行内文本。
 * @param {number} [depth] - 嵌套深度。
 * @returns {readonly object[]} 行内节点数组。
 */
function parseInline (text, depth = 0) {
  const key = `${depth}\u0000${text}`
  const cached = inlineCache.get(key)
  if (cached !== undefined) return cached
  const nodes = parseInlineUncached(text, depth)
  if (inlineCache.size >= INLINE_CACHE_LIMIT) inlineCache.clear()
  inlineCache.set(key, nodes)
  return nodes
}

/**
 * 行内解析主循环。
 * @param {string} text - 行内文本。
 * @param {number} depth - 嵌套深度。
 * @returns {object[]} 行内节点数组。
 */
function parseInlineUncached (text, depth) {
  const nodes = []
  let buffer = ''
  const flush = () => {
    if (buffer !== '') {
      nodes.push({ type: 'text', value: buffer })
      buffer = ''
    }
  }
  let index = 0
  while (index < text.length) {
    const char = text[index]

    // 反斜杠转义
    if (char === '\\' && index + 1 < text.length && ESCAPABLE.includes(text[index + 1])) {
      buffer += text[index + 1]
      index += 2
      continue
    }

    // 行内代码
    if (char === '`') {
      const run = runLength(text, index, '`')
      const end = findCodeSpanEnd(text, index + run, run)
      if (end !== -1) {
        flush()
        nodes.push({ type: 'code', value: normalizeCodeSpan(text.slice(index + run, end)) })
        index = end + run
        continue
      }
    }

    // 图片
    if (char === '!' && text[index + 1] === '[') {
      const link = readLink(text, index + 1)
      if (link !== null) {
        flush()
        nodes.push({ type: 'image', src: link.href, alt: plainInline(parseInline(link.label, depth + 1)) })
        index = link.end
        continue
      }
    }

    // 链接
    if (char === '[') {
      const link = readLink(text, index)
      if (link !== null) {
        flush()
        nodes.push({
          type: 'link',
          href: link.href,
          title: link.title,
          children: parseInline(link.label, depth + 1),
        })
        index = link.end
        continue
      }
    }

    // <autolink>
    if (char === '<') {
      const auto = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/u.exec(text.slice(index))
      if (auto !== null) {
        flush()
        nodes.push({ type: 'link', href: auto[1], children: [{ type: 'text', value: auto[1] }] })
        index += auto[0].length
        continue
      }
    }

    // 强调 / 删除线
    if ((char === '*' || char === '_' || char === '~') && depth < MAX_INLINE_DEPTH) {
      const delimiter = readDelimiter(text, index, char)
      if (delimiter !== '') {
        const end = canOpen(text, index, delimiter, char)
          ? findEmphasisEnd(text, index + delimiter.length, delimiter, char)
          : -1
        if (end !== -1) {
          flush()
          nodes.push({
            type: delimiter === '~~' ? 'del' : (delimiter.length === 2 ? 'strong' : 'em'),
            children: parseInline(text.slice(index + delimiter.length, end), depth + 1),
          })
          index = end + delimiter.length
          continue
        }
      }
    }

    // 换行：聊天里回车就是换行
    if (char === '\n') {
      flush()
      nodes.push({ type: 'br' })
      index += 1
      continue
    }

    // 裸链接
    if ((char === 'h' || char === 'H') && (index === 0 || /\s|[（(【[<"'，。；：！？、]/u.test(text[index - 1]))) {
      const bare = /^(https?:\/\/[^\s<>"')）】]+)/iu.exec(text.slice(index))
      if (bare !== null) {
        const url = trimUrlTail(bare[1])
        if (url.length > 8) {
          flush()
          nodes.push({ type: 'link', href: url, children: [{ type: 'text', value: url }] })
          index += url.length
          continue
        }
      }
    }

    buffer += char
    index += 1
  }
  flush()
  return mergeTextNodes(nodes)
}

/**
 * 读一个强调分隔符。
 * @param {string} text - 文本。
 * @param {number} index - 起始下标。
 * @param {string} char - 分隔字符。
 * @returns {string} `**` / `*` / `~~` / `''`。
 */
function readDelimiter (text, index, char) {
  if (char === '~') return text[index + 1] === '~' ? '~~' : ''
  return text[index + 1] === char ? char + char : char
}

/**
 * 起始分隔符是否成立（后面不能是空白；`_` 不能在词内）。
 * @param {string} text - 文本。
 * @param {number} index - 起始下标。
 * @param {string} delimiter - 分隔符。
 * @param {string} char - 分隔字符。
 * @returns {boolean} 是否可开启强调。
 */
function canOpen (text, index, delimiter, char) {
  const after = text[index + delimiter.length]
  if (after === undefined || /\s/u.test(after)) return false
  if (char === '_') {
    const before = index > 0 ? text[index - 1] : ''
    if (before !== '' && WORD_CHAR_RE.test(before) && WORD_CHAR_RE.test(after)) return false
  }
  return true
}

/**
 * 找强调的结束分隔符。
 * @param {string} text - 文本。
 * @param {number} from - 起始下标。
 * @param {string} delimiter - 分隔符。
 * @param {string} char - 分隔字符。
 * @returns {number} 结束下标；没有时 -1。
 */
function findEmphasisEnd (text, from, delimiter, char) {
  let index = from
  while (index < text.length) {
    const found = text.indexOf(delimiter, index)
    if (found === -1) return -1
    const previous = text[found - 1]
    const next = text[found + delimiter.length]
    const closes = found > from - 1 &&
      previous !== undefined &&
      !/\s/u.test(previous) &&
      !(char === '_' && next !== undefined && WORD_CHAR_RE.test(previous) && WORD_CHAR_RE.test(next))
    // 单字符分隔符不能吃掉成对分隔符的一半（避免 `**x*` 这类错配）。
    const splitsPair = delimiter.length === 1 && text[found + 1] === char && text[found - 1] !== char
    if (closes && !splitsPair) return found
    index = found + delimiter.length
  }
  return -1
}

/**
 * 找行内代码的闭合反引号（必须等长）。
 * @param {string} text - 文本。
 * @param {number} from - 起始下标。
 * @param {number} run - 反引号个数。
 * @returns {number} 闭合下标；没有时 -1。
 */
function findCodeSpanEnd (text, from, run) {
  let index = from
  while (index < text.length) {
    const found = text.indexOf('`', index)
    if (found === -1) return -1
    const length = runLength(text, found, '`')
    if (length === run) return found
    index = found + length
  }
  return -1
}

/**
 * 数从 `index` 开始的连续相同字符个数。
 * @param {string} text - 文本。
 * @param {number} index - 起始下标。
 * @param {string} char - 字符。
 * @returns {number} 连续个数。
 */
function runLength (text, index, char) {
  let length = 0
  while (text[index + length] === char) length += 1
  return length
}

/**
 * 归一化行内代码：折叠换行，去掉首尾各一个填充空格（CommonMark 规则）。
 * @param {string} value - 代码原文。
 * @returns {string} 归一化结果。
 */
function normalizeCodeSpan (value) {
  let text = value.replace(/\n/gu, ' ')
  if (text.length > 2 && text.startsWith(' ') && text.endsWith(' ')) text = text.slice(1, -1)
  return text
}

/**
 * 读 `[label](href "title")`。
 * @param {string} text - 文本。
 * @param {number} start - `[` 所在下标。
 * @returns {{ label: string, href: string, title: string | undefined, end: number } | null}
 */
function readLink (text, start) {
  let depth = 0
  let labelEnd = -1
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (char === '\\') {
      index += 1
      continue
    }
    if (char === '[') depth += 1
    else if (char === ']') {
      depth -= 1
      if (depth === 0) {
        labelEnd = index
        break
      }
    }
  }
  if (labelEnd === -1 || text[labelEnd + 1] !== '(') return null
  const close = findParenEnd(text, labelEnd + 1)
  if (close === -1) return null
  const inside = text.slice(labelEnd + 2, close).trim()
  if (inside === '') return null
  let href = inside
  let title
  const titled = /^(\S*)\s+(?:"([^"]*)"|'([^']*)'|\(([^()]*)\))$/u.exec(inside)
  if (titled !== null) {
    href = titled[1]
    title = titled[2] === undefined ? (titled[3] === undefined ? titled[4] : titled[3]) : titled[2]
  }
  href = unescapePunctuation(href.replace(/^<|>$/gu, ''))
  return { label: text.slice(start + 1, labelEnd), href, title, end: close + 1 }
}

/**
 * 找配对的右括号。
 * @param {string} text - 文本。
 * @param {number} open - `(` 所在下标。
 * @returns {number} 配对下标；没有时 -1。
 */
function findParenEnd (text, open) {
  let depth = 0
  for (let index = open; index < text.length; index += 1) {
    const char = text[index]
    if (char === '\\') {
      index += 1
      continue
    }
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

/**
 * 去掉裸链接末尾的标点（句号、右括号等）。
 * @param {string} url - 候选地址。
 * @returns {string} 去掉尾部标点后的地址。
 */
function trimUrlTail (url) {
  let text = url
  // 中英文标点都可能直接粘在裸链接后面（`见 https://a.example/x。`）。
  while (text.length > 0 && /[.,;:!?'")\]}>。，、；：！？）】》」』]/u.test(text[text.length - 1])) {
    text = text.slice(0, -1)
  }
  // 只去掉不配对的右括号（维基链接 `Foo_(bar)` 要保住）
  while (text.endsWith(')') && countChar(text, '(') < countChar(text, ')')) text = text.slice(0, -1)
  return text
}

/**
 * 统计字符出现次数。
 * @param {string} text - 文本。
 * @param {string} char - 字符。
 * @returns {number} 次数。
 */
function countChar (text, char) {
  let count = 0
  for (const element of text) if (element === char) count += 1
  return count
}

/**
 * 反转义标点。
 * @param {string} text - 文本。
 * @returns {string} 反转义结果。
 */
function unescapePunctuation (text) {
  return text.replace(/\\([!-/:-@[-`{-~])/gu, '$1')
}

/**
 * 合并相邻文本节点。
 * @param {object[]} nodes - 行内节点数组。
 * @returns {object[]} 合并后的数组。
 */
function mergeTextNodes (nodes) {
  const merged = []
  for (const node of nodes) {
    const last = merged.length === 0 ? null : merged[merged.length - 1]
    if (node.type === 'text' && last !== null && last.type === 'text') {
      last.value += node.value
      continue
    }
    merged.push(node)
  }
  return merged
}

/**
 * 行内节点的纯文本投影（图片 alt、标题等）。
 * @param {readonly object[]} nodes - 行内节点。
 * @returns {string} 纯文本。
 */
function plainInline (nodes) {
  let text = ''
  for (const node of nodes) {
    if (node.type === 'text' || node.type === 'code') text += node.value
    else if (node.type === 'br') text += ' '
    else if (Array.isArray(node.children)) text += plainInline(node.children)
  }
  return text
}

// ── 渲染 ────────────────────────────────────────────────────────────────────

/**
 * 文档模式：一个块。
 * @param {Function} h - React.createElement。
 * @param {object} block - 块节点。
 * @param {number} key - React key。
 * @returns {object | null} React 节点。
 */
function renderBlock (h, block, key) {
  switch (block.type) {
    case 'paragraph':
      return h('div', { key, className: 'dmd-p' }, renderInline(h, block.inline))
    case 'heading':
      return h(`h${block.level}`, { key, className: `dmd-h dmd-h${block.level}` }, renderInline(h, block.inline))
    case 'code':
      return h('div', { key, className: 'dmd-code' },
        block.lang === '' ? null : h('div', { className: 'dmd-code-lang' }, block.lang),
        h('pre', { className: 'dmd-pre' }, h('code', null, block.text)))
    case 'hr':
      return h('hr', { key, className: 'dmd-hr' })
    case 'blockquote':
      return h('blockquote', { key, className: 'dmd-quote' },
        block.blocks.map((child, index) => renderBlock(h, child, index)))
    case 'list':
      return renderList(h, block, key)
    case 'table':
      return renderTable(h, block, key)
    default:
      return null
  }
}

/**
 * 文档模式：列表。
 * @param {Function} h - React.createElement。
 * @param {object} block - 列表节点。
 * @param {number} key - React key。
 * @returns {object} React 节点。
 */
function renderList (h, block, key) {
  const tag = block.ordered ? 'ol' : 'ul'
  const props = { key, className: 'dmd-list' }
  if (block.ordered && block.start !== 1) props.start = block.start
  return h(tag, props, block.items.map((item, index) => h('li', {
    key: index,
    className: item.checked === null ? 'dmd-li' : 'dmd-li dmd-task',
  },
  item.checked === null ? null : h('input', {
    type: 'checkbox',
    checked: item.checked,
    disabled: true,
    tabIndex: -1,
    className: 'dmd-check',
    'aria-hidden': 'true',
  }),
  item.blocks.map((child, childIndex) => renderBlock(h, child, childIndex)))))
}

/**
 * 文档模式：表格。
 * @param {Function} h - React.createElement。
 * @param {object} block - 表格节点。
 * @param {number} key - React key。
 * @returns {object} React 节点。
 */
function renderTable (h, block, key) {
  const alignClass = (value) => (value === null || value === undefined ? undefined : `dmd-align-${value}`)
  return h('div', { key, className: 'dmd-table-wrap' },
    h('table', { className: 'dmd-table' },
      h('thead', null, h('tr', null, block.header.map((cell, index) => h('th', {
        key: index,
        className: alignClass(block.align[index]),
      }, renderInline(h, cell))))),
      h('tbody', null, block.rows.map((row, rowIndex) => h('tr', { key: rowIndex }, row.map((cell, cellIndex) => h('td', {
        key: cellIndex,
        className: alignClass(block.align[cellIndex]),
      }, renderInline(h, cell))))))))
}

/**
 * 渲染行内节点数组。
 * @param {Function} h - React.createElement。
 * @param {readonly object[]} nodes - 行内节点。
 * @returns {Array<string | object>} React 子节点数组。
 */
function renderInline (h, nodes) {
  if (!Array.isArray(nodes)) return []
  return nodes.map((node, index) => renderInlineNode(h, node, index))
}

/**
 * 渲染一个行内节点。
 * @param {Function} h - React.createElement。
 * @param {object} node - 行内节点。
 * @param {number} key - React key。
 * @returns {string | object | null} React 子节点。
 */
function renderInlineNode (h, node, key) {
  switch (node.type) {
    case 'text':
      return node.value
    case 'br':
      return h('br', { key })
    case 'strong':
      return h('strong', { key, className: 'dmd-strong' }, renderInline(h, node.children))
    case 'em':
      return h('em', { key, className: 'dmd-em' }, renderInline(h, node.children))
    case 'del':
      return h('del', { key, className: 'dmd-del' }, renderInline(h, node.children))
    case 'code':
      return h('code', { key, className: 'dmd-code-inline' }, node.value)
    case 'link': {
      const href = safeUrl(node.href, 'link')
      if (href === null) return h('span', { key, className: 'dmd-link-blocked' }, renderInline(h, node.children))
      return h('a', {
        key,
        className: 'dmd-link',
        href,
        title: node.title,
        target: '_blank',
        rel: 'noreferrer noopener',
      }, renderInline(h, node.children))
    }
    case 'image': {
      const src = safeUrl(node.src, 'image')
      if (src === null) return h('span', { key, className: 'dmd-link-blocked' }, `[${node.alt}]`)
      return h('img', { key, className: 'dmd-img', src, alt: node.alt, loading: 'lazy' })
    }
    default:
      return null
  }
}

/**
 * 行内紧凑模式：单行容器（队列预览）里只产出内联节点。
 * @param {Function} h - React.createElement。
 * @param {readonly object[]} blocks - 块数组。
 * @returns {object} React 节点。
 */
function renderCompact (h, blocks) {
  const children = []
  let key = 0
  const pushBlocks = (list) => {
    for (const block of list) {
      switch (block.type) {
        case 'paragraph':
          children.push(...renderInline(h, block.inline))
          children.push(' ')
          break
        case 'heading':
          children.push(h('strong', { key: `c${key += 1}`, className: 'dmd-inline-strong' }, renderInline(h, block.inline)))
          children.push(' ')
          break
        case 'code':
          children.push(h('code', { key: `c${key += 1}`, className: 'dmd-code-inline' }, block.text.replace(/\s+/gu, ' ').trim()))
          children.push(' ')
          break
        case 'hr':
          children.push('— ')
          break
        case 'blockquote':
          children.push('❯ ')
          pushBlocks(block.blocks)
          break
        case 'list':
          for (const item of block.items) {
            children.push(item.checked === null ? '• ' : (item.checked ? '☑ ' : '☐ '))
            pushBlocks(item.blocks)
          }
          break
        case 'table':
          for (const row of [block.header, ...block.rows]) {
            children.push(row.map(cell => plainInline(cell)).join(' / '))
            children.push(' · ')
          }
          break
        default:
          break
      }
    }
  }
  pushBlocks(blocks)
  return h('span', { className: 'dmd-inline' }, children)
}
