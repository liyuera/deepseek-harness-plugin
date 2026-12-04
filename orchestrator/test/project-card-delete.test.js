/**
 * 项目总览卡片删除入口的结构守卫。
 *
 * 需求：项目列表的每张卡片右上角有删除按钮，点击走现有的级联删除确认弹窗，
 * 不能误触「打开项目」。
 *
 * 卡片原来是整卡 `<button>`，删除按钮必须是它的**兄弟节点**（HTML 不允许嵌套
 * button）：外层 `div.orch-project-card` + 内部 `button.orch-project-open` +
 * 绝对定位的 `button.orch-project-delete`。这里锁住结构、文案和点击隔离。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT_TEXT = readFileSync(join(HERE, '..', 'client.js'), 'utf8')

test('项目卡删除按钮：外层 div + 内部 open 按钮 + 独立 delete 按钮', () => {
  // 外层容器不再是 button（否则内部删除按钮形成非法嵌套）。
  assert.ok(CLIENT_TEXT.includes("return h('div', {\n                  key: project.id,\n                  className: 'orch-project-card',"),
    '项目卡外层必须是 div.orch-project-card')
  assert.ok(CLIENT_TEXT.includes("className: 'orch-project-open'"), '缺少卡片内部可点区域 orch-project-open')
  assert.ok(CLIENT_TEXT.includes("className: 'orch-btn orch-btn-danger orch-project-delete'"),
    '删除按钮必须使用 danger 语义色')
  assert.ok(CLIENT_TEXT.includes("'data-orch-act': 'delete-project-card'"), '缺少删除按钮动作标记')
  assert.ok(CLIENT_TEXT.includes("'data-orch-delete-project': project.id"), '删除按钮必须携带项目 id')
  assert.ok(CLIENT_TEXT.includes("'aria-label': `删除项目 ${project.name}`"), '删除按钮缺少可读 aria-label')
  assert.ok(CLIENT_TEXT.includes('event.stopPropagation()'), '删除点击必须阻止冒泡，避免打开项目')
})

test('项目卡删除样式：铺满卡片的透明打开按钮 + 同一行垂直居中', () => {
  assert.ok(CLIENT_TEXT.includes('.orch-project-card{position:relative;'), '卡片容器必须是定位上下文')
  assert.ok(CLIENT_TEXT.includes('.orch-project-open{position:absolute;inset:0;'), '打开项目按钮必须铺满卡片')
  assert.ok(CLIENT_TEXT.includes('.orch-project-content{position:relative;z-index:1;pointer-events:none;'), '内容层必须让点击穿透到打开按钮')
  assert.ok(CLIENT_TEXT.includes('.orch-project-open:focus-visible'), '打开按钮缺少 focus-visible')
  assert.ok(CLIENT_TEXT.includes('.orch-project-delete{pointer-events:auto;'), '删除按钮必须恢复 pointer-events')
  assert.ok(CLIENT_TEXT.includes('.orch-project-top{display:flex;align-items:center;gap:10px;min-width:0}'),
    '名称/状态/删除必须在同一 flex 行垂直居中')
  assert.ok(CLIENT_TEXT.includes("'aria-label': `打开项目 ${project.name}`"), '铺满卡片的打开按钮缺少 aria-label')
})

test('项目卡不再渲染项目路径行', () => {
  assert.equal(CLIENT_TEXT.includes("className: 'orch-project-path'"), false, '项目卡不应再渲染 cwd 路径')
  assert.equal(CLIENT_TEXT.includes('.orch-project-path{'), false, '项目路径样式应已删除')
})

test('项目卡删除确认：复用级联删除弹窗，运行中项目有额外警示', () => {
  assert.ok(CLIENT_TEXT.includes('deleteTarget !== null'), '确认弹窗应由 deleteTarget 控制')
  assert.ok(CLIENT_TEXT.includes("'data-orch-modal': 'delete-project'"), '缺少删除确认弹窗')
  assert.ok(CLIENT_TEXT.includes('将删除项目「${deleteTarget.name}」及其全部节点、边、执行记录与提议，不可恢复。'),
    '确认文案必须显示项目名与级联范围')
  assert.ok(CLIENT_TEXT.includes("'data-orch-delete-running': '1'"), '运行中项目缺少额外警示标记')
  assert.ok(CLIENT_TEXT.includes('项目正在运行：删除会先停止引擎，再级联删除。'), '运行中警示文案缺失')
  assert.ok(CLIENT_TEXT.includes("action: 'delete', projectId: target.id"), '删除必须走现有 project delete 路由')
  assert.equal(CLIENT_TEXT.includes('deleteConfirmOpen'), false, '旧的单视图 deleteConfirmOpen 状态应已移除')
})
