// GENERATED FILE — do not edit client.js directly.
// Source: src/client/*.js + src/shared/*.js (see src/client/manifest.json).
// Rebuild: npm run build:client   (test/build.test.mjs checks freshness)
window.__ModuleLoader__.load({
  id: "@liyuera/dsh-md-composer",
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** loader 注册名 / 样式标签 / 存储键共用的插件 id。 */
    const PLUGIN_ID = 'md-composer'
    /** 客户端 locale 命名空间。 */
    const NS = 'mdComposer'
    /** 偏好存储键（全局、不进会话日志）。 */
    const STORAGE_KEY = 'dsh.md-composer.v1'
    /**
     * `react-dom` 是否在平台模块表里：在就用 portal，把浮层挪到 body 下，
     * 避免被 composer 卡片（`will-change: transform` + 裁剪）挡住。
     */
    const createPortal = (() => {
      try {
        const dom = require('react-dom')
        return typeof dom.createPortal === 'function' ? dom.createPortal : null
      } catch {
        return null
      }
    })()

    /** 消息卡片里 inline 与 doc 两种布局的判定阈值（祖先层数）。 */
    const LAYOUT_LOOKUP_DEPTH = 8
    // ── BEGIN inlined src/shared/markdown.js (generated; edit the shared module) ──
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
function parseMarkdown (source) {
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
function renderMarkdown (h, blocks, options = {}) {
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
function markdownStats (source, blocks) {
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
function safeUrl (value, kind = 'link') {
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
    // ── END inlined src/shared/markdown.js ──
    // ── BEGIN inlined src/shared/format.js (generated; edit the shared module) ──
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
function applyFormat (format, draft, start, end, options = {}) {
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
const FORMAT_ACTIONS = [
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
    // ── END inlined src/shared/format.js ──
    /** 简体中文字典（键源）。 */
    const zh = {
      'toolbar.label': 'MD',
      'toolbar.title': 'Markdown 格式',
      'panel.title': 'Markdown 格式',
      'panel.hint': '选中文字后点按钮套用；再点一次取消',
      'switch.preview': '实时预览',
      'switch.cards': '卡片渲染 MD',
      'action.bold': '加粗',
      'action.italic': '斜体',
      'action.strike': '删除线',
      'action.code': '行内代码',
      'action.codeblock': '代码块',
      'action.quote': '引用',
      'action.ul': '无序',
      'action.ol': '有序',
      'action.task': '任务',
      'action.h1': '一级标题',
      'action.h2': '二级标题',
      'action.h3': '三级标题',
      'action.link': '链接',
      'action.table': '表格',
      'action.hr': '分隔线',
      'placeholder.text': '文本',
      'placeholder.link': '链接',
      'table.col1': '列 1',
      'table.col2': '列 2',
      'preview.title': 'MD 预览',
      'preview.empty': '在输入框里写 Markdown，这里实时显示发送后的样子。',
      'preview.failed': '预览解析失败，已按原文显示。',
      'preview.copy': '复制 MD',
      'preview.copied': '已复制',
      'preview.close': '收起预览',
      'preview.stats': '{chars} 字 · {lines} 行 · {blocks} 块',
    }

    /** English dictionary, keyed by the same names. */
    const en = {
      'toolbar.label': 'MD',
      'toolbar.title': 'Markdown formatting',
      'panel.title': 'Markdown formatting',
      'panel.hint': 'Select text, then click an action; click again to undo',
      'switch.preview': 'Live preview',
      'switch.cards': 'Render cards as MD',
      'action.bold': 'Bold',
      'action.italic': 'Italic',
      'action.strike': 'Strikethrough',
      'action.code': 'Inline code',
      'action.codeblock': 'Code block',
      'action.quote': 'Quote',
      'action.ul': 'Bullet list',
      'action.ol': 'Numbered list',
      'action.task': 'Task list',
      'action.h1': 'Heading 1',
      'action.h2': 'Heading 2',
      'action.h3': 'Heading 3',
      'action.link': 'Link',
      'action.table': 'Table',
      'action.hr': 'Divider',
      'placeholder.text': 'text',
      'placeholder.link': 'link',
      'table.col1': 'Column 1',
      'table.col2': 'Column 2',
      'preview.title': 'MD preview',
      'preview.empty': 'Write Markdown in the composer; this shows exactly what will be sent.',
      'preview.failed': 'Preview failed to parse; showing the raw text.',
      'preview.copy': 'Copy MD',
      'preview.copied': 'Copied',
      'preview.close': 'Hide preview',
      'preview.stats': '{chars} chars · {lines} lines · {blocks} blocks',
    }
    /** 订阅者集合（偏好变化时同步通知）。 */
    const subscribers = new Set()

    /** 当前偏好：`preview` = 实时预览面板，`cards` = 用户消息卡片 MD 渲染。 */
    const prefs = readPrefs()

    /** 偏好 store：getSnapshot 返回同一个对象，选择器只取原始值。 */
    const store = {
      subscribe (listener) {
        subscribers.add(listener)
        return () => { subscribers.delete(listener) }
      },
      selectPreview () { return prefs.preview },
      selectCards () { return prefs.cards },
      setPreview (value) { updatePreferences({ preview: value === true }) },
      setCards (value) { updatePreferences({ cards: value !== false }) },
    }

    /**
     * 写偏好并通知订阅者。
     * @param {{ preview?: boolean, cards?: boolean }} patch - 要改的字段。
     * @returns {void}
     */
    function updatePreferences (patch) {
      let changed = false
      for (const key of Object.keys(patch)) {
        if (prefs[key] !== patch[key]) {
          prefs[key] = patch[key]
          changed = true
        }
      }
      if (!changed) return
      writePrefs()
      for (const listener of [...subscribers]) listener()
    }

    /**
     * 读本地偏好（损坏或不可用都退回默认值）。
     * @returns {{ preview: boolean, cards: boolean }}
     */
    function readPrefs () {
      const fallback = { preview: false, cards: true }
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        if (raw === null) return fallback
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object') return fallback
        return { preview: parsed.preview === true, cards: parsed.cards !== false }
      } catch {
        return fallback
      }
    }

    /** 落盘偏好；存储不可用（隐私模式/配额）时静默放弃。 */
    function writePrefs () {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ preview: prefs.preview, cards: prefs.cards }))
      } catch {}
    }

    /** React 18+ 的 useSyncExternalStore；老运行时退回 useState。 */
    const useSyncExternalStore = typeof React.useSyncExternalStore === 'function' ? React.useSyncExternalStore : null

    /**
     * 订阅偏好切片。
     * @param {() => boolean} selector - 取一个原始值。
     * @returns {boolean} 当前值。
     */
    function useStoreSlice (selector) {
      if (useSyncExternalStore !== null) return useSyncExternalStore(store.subscribe, selector, selector)
      const [ value, setValue ] = React.useState(selector)
      React.useEffect(() => store.subscribe(() => setValue(selector())), [])
      return value
    }
    /**
     * 生成一个 14×14 线性 SVG 图标。
     * @param {object[]} paths - `h('path', …)` 子节点（自带 key）。
     * @returns {object} React 节点。
     */
    function lineIcon (paths) {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, paths)
    }

    /**
     * 文字字形图标（与线性图标同尺寸，靠 CSS 对齐）。
     * @param {string} text - 字形。
     * @param {string} variant - 追加的 class 后缀。
     * @returns {object} React 节点。
     */
    function glyphIcon (text, variant) {
      return h('span', { className: `dmd-glyph dmd-glyph-${variant}` }, text)
    }

    /** 工具栏动作图标表：键与 `FORMAT_ACTIONS` 一致。 */
    const ACTION_ICONS = {
      bold: () => glyphIcon('B', 'bold'),
      italic: () => glyphIcon('I', 'italic'),
      strike: () => glyphIcon('S', 'strike'),
      code: () => glyphIcon('</>', 'code'),
      codeblock: () => lineIcon([
        h('path', { key: 'l', d: 'M6 3 2.5 8 6 13' }),
        h('path', { key: 'r', d: 'M10 3 13.5 8 10 13' }),
      ]),
      quote: () => glyphIcon('❝', 'quote'),
      ul: () => lineIcon([
        h('circle', { key: 'd1', cx: 3, cy: 4.5, r: 0.9 }),
        h('circle', { key: 'd2', cx: 3, cy: 8, r: 0.9 }),
        h('circle', { key: 'd3', cx: 3, cy: 11.5, r: 0.9 }),
        h('path', { key: 'l1', d: 'M6 4.5h7M6 8h7M6 11.5h7' }),
      ]),
      ol: () => lineIcon([
        h('path', { key: 'n1', d: 'M2.4 4.2l.9-.5v2.6' }),
        h('path', { key: 'n2', d: 'M2.2 7.9c.5-.5 1.3-.4 1.4.3.1.6-.5.9-1.4 1.7h1.5' }),
        h('path', { key: 'l', d: 'M6 4.5h7M6 8h7M6 11.5h7' }),
      ]),
      task: () => lineIcon([
        h('rect', { key: 'box', x: 1.6, y: 1.6, width: 5.4, height: 5.4, rx: 1.2 }),
        h('path', { key: 'tick', d: 'M3 4.4 4 5.5 5.8 3.2' }),
        h('path', { key: 'l1', d: 'M9 4.3h5' }),
        h('path', { key: 'l2', d: 'M9 11.7h5' }),
      ]),
      h1: () => glyphIcon('H1', 'head'),
      h2: () => glyphIcon('H2', 'head'),
      h3: () => glyphIcon('H3', 'head'),
      link: () => lineIcon([
        h('path', { key: 'a', d: 'M6.6 9.4a2.6 2.6 0 0 0 3.7 0l1.9-1.9a2.6 2.6 0 0 0-3.7-3.7l-1 1' }),
        h('path', { key: 'b', d: 'M9.4 6.6a2.6 2.6 0 0 0-3.7 0L3.8 8.5a2.6 2.6 0 0 0 3.7 3.7l1-1' }),
      ]),
      table: () => lineIcon([
        h('rect', { key: 'r', x: 1.8, y: 2.6, width: 12.4, height: 10.8, rx: 1.4 }),
        h('path', { key: 'h', d: 'M1.8 6.2h12.4' }),
        h('path', { key: 'v1', d: 'M6.2 6.2v7.2' }),
        h('path', { key: 'v2', d: 'M10.2 6.2v7.2' }),
      ]),
      hr: () => lineIcon([h('path', { key: 'l', d: 'M2.5 8h11' })]),
    }

    /**
     * 取某个动作的图标。
     * @param {string} format - 动作名。
     * @returns {object} React 节点。
     */
    function actionIcon (format) {
      const build = ACTION_ICONS[format]
      return build === undefined ? glyphIcon('?', 'plain') : build()
    }

    /** 面板标题旁的 Markdown 标记。 */
    function MarkdownMark () {
      return lineIcon([
        h('rect', { key: 'r', x: 1.6, y: 2.8, width: 12.8, height: 10.4, rx: 2 }),
        h('path', { key: 'left', d: 'M4.6 10.6V6.4l1.7 2.2 1.7-2.2v4.2' }),
        h('path', { key: 'right', d: 'M11.3 6.4v4.2M9.6 8.9l1.7 1.7 1.7-1.7' }),
      ])
    }
    /** 浮层宽度（px），同时用于可视区夹取。 */
    const PANEL_WIDTH = 316
    /** 浮层与视口边缘的最小间距。 */
    const PANEL_MARGIN = 8

    /**
     * 阻止按钮抢走编辑器的焦点与选区。
     * Lexical 的选区只在编辑器仍持焦时才是“活”的，而 `captureInsertion()`
     * 依赖它；所以整块工具栏在 `mousedown` 阶段就取消默认行为。
     * @param {MouseEvent} event - 鼠标按下事件。
     * @returns {void}
     */
    function keepEditorFocus (event) {
      event.preventDefault()
    }

    /**
     * 输入框工具行的「MD」按钮 + 格式浮层。
     * @param {object} props - 槽 props：InputZone（session、input）与标准 props。
     * @returns {object | null} React 节点。
     */
    function Toolbar (props) {
      const { input, inputActions, t } = props
      const [ open, setOpen ] = React.useState(false)
      const [ anchor, setAnchor ] = React.useState(null)
      const buttonRef = React.useRef(null)
      const panelRef = React.useRef(null)
      const draft = input !== null && input !== undefined && typeof input.draft === 'string' ? input.draft : ''
      const previewOn = useStoreSlice(store.selectPreview)
      const cardsOn = useStoreSlice(store.selectCards)

      /** 记录按钮位置，供浮层定位。 */
      const measure = React.useCallback(() => {
        const element = buttonRef.current
        if (element === null || element === undefined) return
        const rect = element.getBoundingClientRect()
        setAnchor({ left: rect.left, top: rect.top })
      }, [])

      React.useEffect(() => {
        if (!open) return undefined
        measure()
        window.addEventListener('resize', measure)
        window.addEventListener('scroll', measure, true)
        return () => {
          window.removeEventListener('resize', measure)
          window.removeEventListener('scroll', measure, true)
        }
      }, [open, measure])

      React.useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (!(target instanceof Element)) return
          if (panelRef.current !== null && panelRef.current !== undefined && panelRef.current.contains(target)) return
          if (buttonRef.current !== null && buttonRef.current !== undefined && buttonRef.current.contains(target)) return
          setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
        }
      }, [open])

      if (typeof inputActions === 'undefined' || inputActions === null) return null

      /**
       * 套用一个格式动作：捕获选区 → 纯函数改写 → 写回草稿。
       * @param {string} format - 动作名。
       * @returns {void}
       */
      const runAction = (format) => {
        const span = inputActions.captureInsertion()
        const result = applyFormat(format, draft, span.start, span.end, {
          placeholder: t('placeholder.text'),
          linkLabel: t('placeholder.link'),
          columns: [t('table.col1'), t('table.col2')],
        })
        if (result === null) return
        const applied = inputActions.insertText(result.text, {
          start: result.start,
          end: result.end,
          draftRev: span.draftRev,
        })
        if (applied) inputActions.persistDraft()
      }

      const panel = open && anchor !== null
        ? h(ToolbarPanel, {
          anchor,
          panelRef,
          t,
          previewOn,
          cardsOn,
          onAction: runAction,
          onTogglePreview: () => store.setPreview(!previewOn),
          onToggleCards: () => store.setCards(!cardsOn),
        })
        : null

      return h(React.Fragment, null,
        h('button', {
          ref: buttonRef,
          type: 'button',
          className: 'dmd-trigger',
          'data-md-composer': '',
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          'data-open': open ? 'true' : 'false',
          title: t('toolbar.title'),
          onMouseDown: keepEditorFocus,
          onClick: () => setOpen((value) => !value),
        }, h('span', { className: 'dmd-trigger-mark' }, 'MD'), h('span', { className: 'dmd-trigger-caret', 'aria-hidden': 'true' }, '▾')),
        panel === null ? null : (createPortal === null ? panel : createPortal(panel, document.body)))
    }

    /**
     * 格式浮层本体（portal 到 body，按按钮矩形向上定位）。
     * @param {object} props - 位置、文案、开关状态与回调。
     * @returns {object} React 节点。
     */
    function ToolbarPanel ({ anchor, panelRef, t, previewOn, cardsOn, onAction, onTogglePreview, onToggleCards }) {
      const viewportWidth = typeof window === 'undefined' ? 1024 : window.innerWidth
      const viewportHeight = typeof window === 'undefined' ? 768 : window.innerHeight
      const left = Math.max(PANEL_MARGIN, Math.min(anchor.left, viewportWidth - PANEL_WIDTH - PANEL_MARGIN))
      const bottom = Math.max(PANEL_MARGIN, viewportHeight - anchor.top + PANEL_MARGIN)
      return h('div', {
        ref: panelRef,
        className: 'dmd-pop',
        role: 'dialog',
        'aria-label': t('panel.title'),
        'data-md-composer': '',
        style: { left: `${left}px`, bottom: `${bottom}px`, width: `${PANEL_WIDTH}px` },
        onMouseDown: keepEditorFocus,
      },
      h('div', { className: 'dmd-pop-head' },
        h('span', { className: 'dmd-pop-title' }, h(MarkdownMark), h('span', null, t('panel.title'))),
        h('span', { className: 'dmd-pop-hint' }, t('panel.hint'))),
      h('div', { className: 'dmd-grid' }, FORMAT_ACTIONS.map((format) => h('button', {
        key: format,
        type: 'button',
        className: 'dmd-cell',
        title: t(`action.${format}`),
        'aria-label': t(`action.${format}`),
        'data-format': format,
        onClick: () => onAction(format),
      },
      h('span', { className: 'dmd-cell-icon' }, actionIcon(format)),
      h('span', { className: 'dmd-cell-label' }, t(`action.${format}`))))),
      h('div', { className: 'dmd-foot' },
        switchRow('preview', t('switch.preview'), previewOn, onTogglePreview),
        switchRow('cards', t('switch.cards'), cardsOn, onToggleCards)))
    }

    /**
     * 一个开关行（`role="switch"`，可键盘操作）。
     * @param {string} id - 状态键，用于 `data-switch`。
     * @param {string} label - 文案。
     * @param {boolean} checked - 是否开启。
     * @param {() => void} onToggle - 切换回调。
     * @returns {object} React 节点。
     */
    function switchRow (id, label, checked, onToggle) {
      return h('button', {
        type: 'button',
        className: 'dmd-switch',
        role: 'switch',
        'aria-checked': checked ? 'true' : 'false',
        'data-switch': id,
        onClick: onToggle,
      },
      h('span', { className: 'dmd-switch-label' }, label),
      h('span', { className: 'dmd-track', 'data-on': checked ? 'true' : 'false' },
        h('span', { className: 'dmd-knob' })))
    }
    /** 复制反馈的保留时长（ms）。 */
    const COPY_FEEDBACK_MS = 1400

    /**
     * 输入框上方的实时 MD 预览面板。
     * 数据直接来自槽的 owner props（`InputZone.input.draft`），
     * 渲染器与消息卡片共用，所以预览就是发送后的样子。
     * @param {object} props - 槽 props：InputZone 与标准 props。
     * @returns {object | null} React 节点。
     */
    function PreviewDock (props) {
      const { input, t } = props
      const open = useStoreSlice(store.selectPreview)
      const draft = input !== null && input !== undefined && typeof input.draft === 'string' ? input.draft : ''
      const [ copied, setCopied ] = React.useState(false)
      const timerRef = React.useRef(0)

      React.useEffect(() => () => {
        if (timerRef.current !== 0) window.clearTimeout(timerRef.current)
      }, [])

      const parsed = React.useMemo(() => {
        try {
          return parseMarkdown(draft)
        } catch {
          return null
        }
      }, [draft])

      const stats = React.useMemo(
        () => markdownStats(draft, parsed === null ? [] : parsed),
        [draft, parsed],
      )

      if (!open) return null

      /**
       * 复制整份 Markdown 原文。
       * @returns {void}
       */
      const copy = () => {
        const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
        if (clipboard === undefined || typeof clipboard.writeText !== 'function') return
        clipboard.writeText(draft).then(() => {
          setCopied(true)
          if (timerRef.current !== 0) window.clearTimeout(timerRef.current)
          timerRef.current = window.setTimeout(() => { setCopied(false); timerRef.current = 0 }, COPY_FEEDBACK_MS)
        }, () => {})
      }

      const empty = draft.trim() === ''
      let body
      if (empty) body = h('div', { className: 'dmd-preview-empty' }, t('preview.empty'))
      else if (parsed === null) body = h('div', { className: 'dmd-preview-empty' }, t('preview.failed'))
      else body = renderMarkdown(h, parsed, { mode: 'doc' })

      return h('div', { className: 'dmd-preview', 'data-md-composer': '' },
        h('div', { className: 'dmd-preview-head' },
          h('span', { className: 'dmd-preview-title' }, h(MarkdownMark), h('span', null, t('preview.title'))),
          h('span', { className: 'dmd-preview-stats' }, t('preview.stats', stats)),
          h('span', { className: 'dmd-preview-actions' },
            h('button', {
              type: 'button',
              className: 'dmd-mini',
              onClick: copy,
              disabled: empty,
              'data-copied': copied ? 'true' : 'false',
            }, copied ? t('preview.copied') : t('preview.copy')),
            h('button', {
              type: 'button',
              className: 'dmd-mini dmd-mini-icon',
              onClick: () => store.setPreview(false),
              title: t('preview.close'),
              'aria-label': t('preview.close'),
            }, '✕'))),
        h('div', { className: 'dmd-preview-body' }, body))
    }
    /**
     * 取用户消息文本节点要渲染的字符串。
     * 与内置渲染器保持同一优先级：`display` 优先，其次 `text`，最后原始片段。
     * @param {unknown} node - UserText 节点。
     * @param {unknown} raw - 原文片段。
     * @returns {string} 待渲染文本。
     */
    function userTextOf (node, raw) {
      const data = node !== null && typeof node === 'object' ? node.data : undefined
      if (data !== null && typeof data === 'object') {
        if (typeof data.display === 'string') return data.display
        if (typeof data.text === 'string') return data.text
      }
      return typeof raw === 'string' ? raw : ''
    }

    /**
     * 判断渲染容器是单行裁剪（队列预览）还是正常文档流。
     * 只看布局信号，不认宿主的类名/属性名：`white-space: nowrap` 或
     * `-webkit-line-clamp` 出现即视为紧凑环境。
     * @param {Element} element - 我们的渲染根节点。
     * @returns {'doc' | 'inline'} 布局模式。
     */
    function detectLayout (element) {
      if (typeof window === 'undefined') return 'doc'
      let node = element.parentElement
      for (let depth = 0; node !== null && depth < LAYOUT_LOOKUP_DEPTH; depth += 1) {
        const style = window.getComputedStyle(node)
        if (style.whiteSpace === 'nowrap') return 'inline'
        const clamp = style.webkitLineClamp
        if (clamp !== undefined && clamp !== '' && clamp !== 'none') return 'inline'
        node = node.parentElement
      }
      return 'doc'
    }

    /**
     * 用户消息卡片的文本节点渲染器（覆盖内置 `text`）。
     *
     * Transcript、待发送回显、队列预览与 `/goal` 输入回显都走同一个 Factory，
     * 所以一处覆盖，四处的用户文本都按 Markdown 渲染。
     * @param {object} props - 槽 props：`node`/`raw`/`interactive` 与标准 props。
     * @returns {object} React 节点。
     */
    function MarkdownUserText (props) {
      const { node, raw } = props
      const cardsOn = useStoreSlice(store.selectCards)
      const text = userTextOf(node, raw)
      const rootRef = React.useRef(null)
      const [ layout, setLayout ] = React.useState('doc')

      // 首帧前量一次：队列预览的单行裁剪容器要降级成行内紧凑排版。
      React.useLayoutEffect(() => {
        const element = rootRef.current
        if (element === null || element === undefined) return
        setLayout(detectLayout(element))
      }, [text, cardsOn])

      const parsed = React.useMemo(() => {
        if (!cardsOn || text === '') return null
        try {
          return parseMarkdown(text)
        } catch {
          return null
        }
      }, [text, cardsOn])

      // 开关关闭、解析失败、或本来就是纯空白：保持内置纯文本外观。
      if (parsed === null || parsed.length === 0) {
        return h('span', { ref: rootRef, className: 'dmd-plain' }, text)
      }
      return h('div', {
        ref: rootRef,
        className: 'dmd-card',
        'data-md-composer': '',
        'data-layout': layout,
      }, renderMarkdown(h, parsed, { mode: layout }))
    }
    /** 插件样式：只用主题 token，随插件卸载一起移除。 */
    const STYLE_TEXT = `
.dmd-trigger{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 8px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:600;line-height:1;letter-spacing:.02em;cursor:pointer;transition:background .12s ease,color .12s ease}
.dmd-trigger:hover,.dmd-trigger[data-open="true"]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dmd-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dmd-trigger-caret{font-size:9px;line-height:1;opacity:.65;transform:translateY(1px)}
.dmd-pop{position:fixed;z-index:70;box-sizing:border-box;padding:10px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-overlay);box-shadow:0 12px 32px rgba(0,0,0,.16);color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.4}
.dmd-pop-head{display:flex;flex-direction:column;gap:2px;padding:2px 4px 8px}
.dmd-pop-title{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600}
.dmd-pop-hint{color:var(--dsw-alias-label-secondary);font-size:11px}
.dmd-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px}
.dmd-cell{display:flex;flex-direction:column;align-items:center;gap:3px;padding:6px 2px 5px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:1.2;cursor:pointer;transition:background .12s ease,color .12s ease}
.dmd-cell:hover,.dmd-cell:focus-visible{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);outline:none}
.dmd-cell-icon{display:flex;align-items:center;justify-content:center;width:18px;height:18px}
.dmd-cell-label{white-space:nowrap;overflow:hidden;max-width:100%;text-overflow:ellipsis}
.dmd-glyph{display:flex;align-items:center;justify-content:center;min-width:14px;height:14px;font-size:12px;line-height:1;color:inherit}
.dmd-glyph-bold{font-weight:800}
.dmd-glyph-italic{font-family:Georgia,serif;font-style:italic;font-weight:600}
.dmd-glyph-strike{text-decoration:line-through;font-weight:600}
.dmd-glyph-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:8.5px;letter-spacing:-.04em}
.dmd-glyph-quote{font-size:13px;transform:translateY(-1px)}
.dmd-glyph-head{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:9.5px;font-weight:700;letter-spacing:-.02em}
.dmd-foot{display:flex;flex-direction:column;gap:1px;margin-top:8px;padding-top:7px;border-top:1px solid var(--dsw-alias-border-l1)}
.dmd-switch{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:6px 4px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.dmd-switch:hover,.dmd-switch:focus-visible{background:var(--dsw-alias-bg-layer-2);outline:none}
.dmd-switch-label{text-align:left}
.dmd-track{position:relative;flex:none;width:28px;height:16px;border-radius:999px;background:var(--dsw-alias-border-l2);transition:background .16s ease}
.dmd-track[data-on="true"]{background:var(--dsw-alias-brand-primary)}
.dmd-knob{position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:var(--dsw-alias-bg-base);box-shadow:0 1px 2px rgba(0,0,0,.2);transition:transform .16s ease}
.dmd-track[data-on="true"] .dmd-knob{transform:translateX(12px)}
.dmd-preview{margin:0 0 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);overflow:hidden;color:var(--dsw-alias-label-primary)}
.dmd-preview-head{display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);font-size:12px;color:var(--dsw-alias-label-secondary)}
.dmd-preview-title{display:inline-flex;align-items:center;gap:5px;flex:none;font-weight:600;color:var(--dsw-alias-label-primary)}
.dmd-preview-stats{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px}
.dmd-preview-actions{display:inline-flex;align-items:center;gap:6px;margin-left:auto;flex:none}
.dmd-mini{height:22px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:1;cursor:pointer;transition:background .12s ease,color .12s ease}
.dmd-mini:hover:not(:disabled),.dmd-mini:focus-visible:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);outline:none}
.dmd-mini:disabled{opacity:.45;cursor:default}
.dmd-mini[data-copied="true"]{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.dmd-mini-icon{padding:0;width:22px;font-size:11px}
.dmd-preview-body{max-height:34vh;overflow:auto;overscroll-behavior:contain;padding:10px 12px;font-size:13px}
.dmd-preview-empty{padding:10px 2px 12px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6}
.dmd-plain{white-space:pre-wrap}
.dmd-card{display:block;min-width:0;max-width:100%;overflow-wrap:anywhere;white-space:normal;line-height:1.62;color:inherit}
.dmd-doc > :first-child{margin-top:0}
.dmd-doc > :last-child{margin-bottom:0}
.dmd-p{margin:0 0 .55em}
.dmd-h{margin:.85em 0 .4em;font-weight:650;line-height:1.35;color:var(--dsw-alias-label-primary)}
.dmd-h1{font-size:1.22em}
.dmd-h2{font-size:1.12em}
.dmd-h3{font-size:1.05em}
.dmd-h4,.dmd-h5,.dmd-h6{font-size:1em}
.dmd-list{margin:0 0 .55em;padding-left:1.45em}
.dmd-list .dmd-list{margin:.15em 0 .1em}
.dmd-li{margin:.12em 0}
.dmd-li > .dmd-p{margin:0}
.dmd-li.dmd-task{list-style:none;position:relative;margin-left:-1.2em;padding-left:18px}
.dmd-check{position:absolute;left:0;top:.42em;margin:0;width:12px;height:12px;accent-color:var(--dsw-alias-brand-primary);cursor:default}
.dmd-quote{margin:0 0 .55em;padding:2px 0 2px 10px;border-left:3px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.dmd-quote > :last-child{margin-bottom:0}
.dmd-code{margin:0 0 .65em;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.dmd-code-lang{padding:3px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.5;letter-spacing:.02em}
.dmd-pre{margin:0;padding:8px 10px;overflow-x:auto;overscroll-behavior-x:contain;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em;line-height:1.55;white-space:pre;tab-size:2}
.dmd-code-inline{padding:1px 4px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em;white-space:break-spaces}
.dmd-table-wrap{margin:0 0 .65em;overflow-x:auto;overscroll-behavior-x:contain}
.dmd-table{border-collapse:collapse;font-size:.94em;line-height:1.5}
.dmd-table th,.dmd-table td{min-width:52px;padding:4px 9px;border:1px solid var(--dsw-alias-border-l1);text-align:left;vertical-align:top}
.dmd-table th{background:var(--dsw-alias-bg-layer-2);font-weight:600}
.dmd-align-left{text-align:left}
.dmd-align-center{text-align:center}
.dmd-align-right{text-align:right}
.dmd-hr{margin:.7em 0;border:0;border-top:1px solid var(--dsw-alias-border-l1)}
.dmd-link{color:var(--dsw-alias-brand-primary);text-decoration:underline;text-underline-offset:2px;text-decoration-thickness:1px;cursor:pointer}
.dmd-link:hover{text-decoration-thickness:2px}
.dmd-link-blocked{color:inherit;text-decoration:underline dotted;text-underline-offset:2px}
.dmd-img{display:block;max-width:100%;margin:.3em 0;border-radius:8px}
.dmd-strong{font-weight:650}
.dmd-inline{white-space:nowrap}
.dmd-inline-strong{font-weight:650}
`

    /**
     * 注入插件样式表（卸载时移除）。
     * @returns {() => void} 清理函数。
     */
    function injectStyles () {
      const element = document.createElement('style')
      element.dataset.plugin = PLUGIN_ID
      element.textContent = STYLE_TEXT
      document.head.append(element)
      return () => { element.remove() }
    }

    /** 浏览器半边插件名。 */
    const name = PLUGIN_ID

    /** 需要的能力：插槽、词典。 */
    const inject = ['slots', 'locale']

    /**
     * 注册三个官方扩展点 + 样式。
     * @param {object} ctx - client 根上下文。
     * @returns {void}
     */
    function apply (ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'md-composer: dictionaries')
      ctx.effect(() => injectStyles(), 'md-composer: styles')

      // 输入框工具行：「MD」按钮与格式浮层。
      ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
        name: 'conversation.input.left',
        id: 'md-composer.toolbar',
        order: 18,
        locale: NS,
      }, Toolbar))

      // 输入框上方：实时 MD 预览面板。
      ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
        name: 'conversation.input.dock',
        id: 'md-composer.preview',
        order: 30,
        locale: NS,
      }, PreviewDock))

      // 用户文本节点：覆盖内置纯文本渲染器（内置注册在 priority 100，最低者渲染）。
      ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
        name: 'conversation.user.text.node',
        key: 'text',
        priority: 0,
        locale: NS,
      }, MarkdownUserText))
    }

    return { name, inject, apply }
  },
})
