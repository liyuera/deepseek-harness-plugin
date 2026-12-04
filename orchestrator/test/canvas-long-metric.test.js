/**
 * 画布卡片长指标（「上次驳回」整段理由）的样式守卫。
 *
 * 事故：`lastFail` 可能是整段驳回理由，被渲染成 nowrap 的 `.metric` chip，
 * 横向溢出 268px 卡片后被 `.body` 的 overflow:hidden 硬切，右边缘出现半截文字。
 *
 * 现在：长值加 `.metric.long`（最多两行 + 省略号），并挂 `title` 显示全文；
 * 普通指标仍然单行。卡片高度由既有 measure 逻辑按内容撑高。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT_TEXT = readFileSync(join(HERE, '..', 'client.js'), 'utf8')

test('长指标 chip：max-width + ellipsis，.long 最多两行', () => {
  assert.ok(CLIENT_TEXT.includes('.metric{font-size:10px;line-height:17px;padding:0 6px;border-radius:5px;background:var(--slate-soft);color:var(--text-2);white-space:nowrap;font-variant-numeric:tabular-nums;max-width:100%;overflow:hidden;text-overflow:ellipsis}'),
    '普通 metric 必须限宽并省略，不能溢出卡片')
  assert.ok(CLIENT_TEXT.includes('.metric.long{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;white-space:normal;overflow:hidden}'),
    '长指标必须两行截断')
})

test('长指标渲染：超过 24 字加 .long 并用 title 暴露全文', () => {
  assert.ok(CLIENT_TEXT.includes('const long = value.length > 24'), '缺少长值判定')
  assert.ok(CLIENT_TEXT.includes("${long ? ' long' : ''}"), '缺少 .long class 拼接')
  assert.ok(CLIENT_TEXT.includes('const title = long ? ` title="${escapeCanvasHtml(value)}"` : \'\''),
    '长指标必须挂 title 显示全文')
})
