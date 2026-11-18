/**
 * client 内联布局 ↔ shared 布局的「防漂移」测试（P1 Task 6 修复轮）。
 *
 * `orchestrator/client.js` 跑在 DSH 的浏览器模块加载器里，拿不到仓库相对 import，因此
 * `src/shared/layout.js` 的三个纯函数在 client 里有一份内联副本（函数名加 `Inlined` 后缀）。
 * 这份测试直接读两个文件的文本，归一化空白后逐函数比对**签名 + 函数体完全一致**；
 * 任何一边单独改动都会在这里失败（`layout.test.js` 只测 shared，抓不到内联漂移）。
 *
 * 若确实要改布局规则：先改 `src/shared/layout.js`，再把函数原样同步到 `client.js`
 * （只改函数名），然后跑 `node --test test/*.test.js`。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT_PATH = join(HERE, '..', 'client.js')
const SHARED_PATH = join(HERE, '..', 'src', 'shared', 'layout.js')

const CLIENT_TEXT = readFileSync(CLIENT_PATH, 'utf8')
const SHARED_TEXT = readFileSync(SHARED_PATH, 'utf8')

/**
 * 从源码文本里截出 `function <name>(...) { ... }` 的完整声明（含签名与函数体）。
 * 只做括号配对；这两个文件的布局函数体内没有字符串字面量/模板字符串，不会误判。
 *
 * @param {string} text 源码文本
 * @param {string} signature 例如 `'function layoutGraphInlined('`（含左括号）
 * @returns {string} 从 `function` 到函数体收尾 `}` 的完整文本
 */
function extractFunction(text, signature) {
  const start = text.indexOf(signature)
  assert.notEqual(start, -1, `源码里找不到 ${signature}`)
  const openParen = text.indexOf('(', start)
  let depth = 0
  let cursor = openParen
  for (; cursor < text.length; cursor += 1) {
    const char = text[cursor]
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) break
    }
  }
  assert.equal(depth, 0, `${signature} 的参数括号没有配平`)
  const openBrace = text.indexOf('{', cursor)
  depth = 0
  let end = null
  for (let index = openBrace; index < text.length; index += 1) {
    const char = text[index]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        end = index
        break
      }
    }
  }
  assert.notEqual(end, null, `${signature} 的函数体括号没有配平`)
  return text.slice(start, end + 1)
}

/** 归一化空白后比对；返回两边归一化文本（失败信息里方便定位）。 */
function normalizedPair(sharedName, inlineName) {
  const shared = extractFunction(SHARED_TEXT, `function ${sharedName}(`)
    .replace(/^export\s+/, '')
  const inline = extractFunction(CLIENT_TEXT, `function ${inlineName}(`)
    .replace(`function ${inlineName}(`, `function ${sharedName}(`, 1)
  const sharedNormalized = shared.replace(/\s+/g, ' ').trim()
  const inlineNormalized = inline.replace(/\s+/g, ' ').trim()
  return { sharedNormalized, inlineNormalized }
}

test('client inlined layoutGraph matches shared layoutGraph verbatim', () => {
  const { sharedNormalized, inlineNormalized } = normalizedPair('layoutGraph', 'layoutGraphInlined')
  assert.equal(
    inlineNormalized,
    sharedNormalized,
    'client.js 的 layoutGraphInlined 与 src/shared/layout.js 的 layoutGraph 已漂移；请以 shared 为准同步内联副本',
  )
})

test('client inlined relationsOf matches shared relationsOf verbatim', () => {
  const { sharedNormalized, inlineNormalized } = normalizedPair('relationsOf', 'relationsOfInlined')
  assert.equal(
    inlineNormalized,
    sharedNormalized,
    'client.js 的 relationsOfInlined 与 src/shared/layout.js 的 relationsOf 已漂移；请以 shared 为准同步内联副本',
  )
})

test('client inlined tierForZoom matches shared tierForZoom verbatim', () => {
  const { sharedNormalized, inlineNormalized } = normalizedPair('tierForZoom', 'tierForZoomInlined')
  assert.equal(
    inlineNormalized,
    sharedNormalized,
    'client.js 的 tierForZoomInlined 与 src/shared/layout.js 的 tierForZoom 已漂移；请以 shared 为准同步内联副本',
  )
})

test('layout constants are declared once per file and inline names stay unique', () => {
  for (const constant of ['const X_STEP = 352', 'const Y_GAP = 26', 'const CARD_W = 268', 'const LEAF_MIN_H = 136', 'const CONTAINER_MIN_H = 124']) {
    assert.ok(CLIENT_TEXT.includes(constant), `client.js 缺少内联常量：${constant}`)
    assert.ok(SHARED_TEXT.includes(constant), `src/shared/layout.js 缺少常量：${constant}`)
  }
  // 内联副本必须只出现一次，且不得再出现「非 Inlined」的第二套实现。
  for (const [sharedName, inlineName] of [['layoutGraph', 'layoutGraphInlined'], ['relationsOf', 'relationsOfInlined'], ['tierForZoom', 'tierForZoomInlined']]) {
    const inlineCount = CLIENT_TEXT.split(`function ${inlineName}(`).length - 1
    assert.equal(inlineCount, 1, `client.js 里 ${inlineName} 应恰好定义一次，实际 ${inlineCount} 次`)
    assert.equal(
      new RegExp(`function\\s+${sharedName}\\s*\\(`).test(CLIENT_TEXT),
      false,
      `client.js 里不应再有第二套 ${sharedName} 实现（请复用 ${inlineName}）`,
    )
  }
})
