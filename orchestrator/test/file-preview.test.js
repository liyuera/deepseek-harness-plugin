/**
 * 面板内文件预览的静态契约（client 产物）。
 *
 * 行为契约（错误判定 / 地址解析 / 桥语义）由 `test/file-link.test.js` 的单测覆盖，
 * 宿主读取由 `test/routes.test.js` 的 `filePreview` 用例覆盖；这里只守产物里必须存在的
 * 接线：桥装到 `sidebarRight`、弹窗语义（dialog/关闭/加载/错误/行号）、CSS 与 Esc 级联。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT = readFileSync(join(HERE, '..', 'client.js'), 'utf8')
const ROUTES = readFileSync(join(HERE, '..', 'src', 'host', 'routes.js'), 'utf8')

test('client 把文件预览桥装到 sidebarRight.openResource', () => {
  assert.ok(CLIENT.includes("ctx.inject(['sidebarRight']"), '缺少 sidebarRight 注入（桥不会安装）')
  assert.ok(CLIENT.includes('filePreviewBridge.install(scope.sidebarRight)'), 'install 必须接 ctx.sidebarRight')
  assert.ok(CLIENT.includes('filePreviewBridge.arm('), '面板挂载时必须 arm 预览打开器')
  // 只在面板挂载期间接管：arm 返回的撤销函数要交给 useLayoutEffect 的 cleanup。
  assert.ok(/useLayoutEffect\(\(\) => filePreviewBridge\.arm\(/.test(CLIENT), 'arm 必须挂在 layout effect 上（卸载即撤）')
})

test('预览弹窗：dialog 语义 + 关闭按钮 + 加载/错误/行号状态', () => {
  assert.ok(CLIENT.includes("'data-orch-modal': 'file-preview'"), '缺少预览弹窗标记')
  assert.ok(CLIENT.includes("className: 'orch-modal orch-file-modal'"), '缺少弹窗容器类名')
  assert.ok(CLIENT.includes("'aria-modal': 'true'"), '弹窗必须 aria-modal')
  assert.ok(CLIENT.includes("'data-orch-act': 'close-file-preview'"), '缺少关闭按钮')
  assert.ok(CLIENT.includes("'data-orch-file-state': 'loading'"), '缺少加载态')
  assert.ok(CLIENT.includes("'data-orch-file-state': 'error'"), '缺少错误态')
  assert.ok(CLIENT.includes("'data-orch-line': number"), '文本页必须按行渲染（行号定位）')
  assert.ok(CLIENT.includes("'data-target': line !== null && number === line ? 'true' : undefined"), '目标行必须高亮')
  assert.ok(CLIENT.includes("file: '/api/orchestrator/file'"), '缺少文件预览路由常量')
  assert.ok(CLIENT.includes('scrollIntoView'), '有行号时必须滚到目标行')
})

test('Esc 先关预览，不级联到「收起面板 / 离开主面板」', () => {
  const guard = CLIENT.indexOf('if (filePreviewOpen) {')
  assert.notEqual(guard, -1, 'Esc 分支里缺少预览守卫')
  const before = CLIENT.slice(Math.max(0, guard - 220), guard)
  assert.ok(before.includes("event.key === 'Escape'"), '预览守卫必须在 Escape 分支里')
  const after = CLIENT.slice(guard, guard + 260)
  assert.ok(after.includes('setFilePreview(null)'), 'Esc 必须关掉预览')
  assert.ok(after.includes('return'), '关掉预览后必须直接返回，不继续级联')
  // 画布/面板的级联在同一分支里、预览守卫之后。
  assert.ok(CLIENT.indexOf('canvasApiRef.current', guard) > guard, '级联必须排在关预览之后')
})

test('预览 CSS：弹窗尺寸、行号列、目标行底色、截断说明', () => {
  assert.ok(/\.orch-file-modal\{[^}]*min\(/.test(CLIENT), '弹窗必须限宽限高')
  assert.ok(CLIENT.includes('.orch-file-line .ln{'), '缺少行号列样式')
  assert.ok(CLIENT.includes('.orch-file-line[data-target="true"]{'), '缺少目标行高亮样式')
  assert.ok(CLIENT.includes('.orch-file-note{'), '缺少截断/定位说明样式')
  assert.ok(CLIENT.includes('.orch-file-image{'), '缺少图片预览样式')
})

test('宿主路由：filePreview 只读、带大小/行数上限、只允许项目工作区', () => {
  assert.ok(ROUTES.includes("['/api/orchestrator/file', ['GET'], 'filePreview']"), '路由必须注册为 GET')
  assert.ok(ROUTES.includes('FILE_PREVIEW_MAX_BYTES'), '缺少文本大小上限')
  assert.ok(ROUTES.includes('FILE_PREVIEW_MAX_IMAGE_BYTES'), '缺少图片大小上限')
  assert.ok(ROUTES.includes('FILE_PREVIEW_MAX_LINES'), '缺少分页行数上限')
  assert.ok(ROUTES.includes('previewRootsOf'), '缺少工作区白名单')
  assert.ok(ROUTES.includes("'path-not-allowed'"), '缺少越界拒绝')
})
