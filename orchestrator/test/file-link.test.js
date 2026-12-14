/**
 * 面板内文件预览桥的纯逻辑：错误判定 / 地址解析 / 预览请求 / 路径展示。
 *
 * 这些函数是「面板模式下点文件链接」的唯一判定层：宿主 `openResource` 抛
 * `sidebarRight: no session surface is mounted` 时才接管，其它错误必须原样抛出。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  NO_SESSION_SURFACE_MESSAGE,
  createFilePreviewBridge,
  directoryOf,
  fileNameOf,
  filePreviewRequest,
  imageMimeOf,
  isNoSessionSurfaceError,
  parseFileResourceAddress,
} from '../src/shared/file-link.js'

test('isNoSessionSurfaceError 只认宿主这一条原文', () => {
  assert.equal(isNoSessionSurfaceError(new Error(NO_SESSION_SURFACE_MESSAGE)), true)
  assert.equal(isNoSessionSurfaceError(NO_SESSION_SURFACE_MESSAGE), true)
  // 宿主在错误前可能带前缀（同一 message 里追加细节），仍算命中。
  assert.equal(isNoSessionSurfaceError(new Error(`open failed: ${NO_SESSION_SURFACE_MESSAGE}`)), true)
  assert.equal(isNoSessionSurfaceError(new Error('sidebarRight: no tab type is registered as "browser"')), false)
  assert.equal(isNoSessionSurfaceError(new Error('sidebarRight: no registered tab type claims "x"')), false)
  assert.equal(isNoSessionSurfaceError(null), false)
  assert.equal(isNoSessionSurfaceError(undefined), false)
  assert.equal(isNoSessionSurfaceError({}), false)
})

test('parseFileResourceAddress 解析 session / absolute 两种作用域', () => {
  assert.deepEqual(parseFileResourceAddress('dsh-resource://file/session/s-1/.orchestrator/acceptance/t/a.md'), {
    scope: 'session',
    sessionId: 's-1',
    path: '.orchestrator/acceptance/t/a.md',
  })
  // 每个 id / 路径段都是组件编码，解码后才能当路径用。
  assert.deepEqual(parseFileResourceAddress('dsh-resource://file/session/s%201/a/b%20c.md?x=1'), {
    scope: 'session',
    sessionId: 's 1',
    path: 'a/b c.md',
  })
  assert.deepEqual(parseFileResourceAddress('dsh-resource://file/absolute/home/y/notes.txt'), {
    scope: 'absolute',
    path: '/home/y/notes.txt',
  })
  // Windows 盘符保持原样（不加前导斜杠）；UNC 保留 `//`。
  assert.deepEqual(parseFileResourceAddress('dsh-resource://file/absolute/C:/x/y.txt'), {
    scope: 'absolute',
    path: 'C:/x/y.txt',
  })
  assert.deepEqual(parseFileResourceAddress('dsh-resource://file/absolute//server/share/x.txt'), {
    scope: 'absolute',
    path: '//server/share/x.txt',
  })
})

test('parseFileResourceAddress 拒绝非文件地址与残缺地址', () => {
  assert.equal(parseFileResourceAddress('dsh-resource://browser/https://x'), null)
  assert.equal(parseFileResourceAddress('https://example.com/a.md'), null)
  assert.equal(parseFileResourceAddress('dsh-resource://file/session'), null)
  assert.equal(parseFileResourceAddress('dsh-resource://file/session/s-1'), null)
  assert.equal(parseFileResourceAddress('dsh-resource://file/'), null)
  assert.equal(parseFileResourceAddress(undefined), null)
  assert.equal(parseFileResourceAddress(42), null)
})

test('filePreviewRequest 带上行号与会话归属', () => {
  const request = filePreviewRequest('dsh-resource://file/session/s-1/src/a.md', { params: { line: 42 } })
  assert.deepEqual(request, {
    address: 'dsh-resource://file/session/s-1/src/a.md',
    scope: 'session',
    sessionId: 's-1',
    path: 'src/a.md',
    line: 42,
  })
  // 没有行号 / 非法行号 → null（预览从头显示）。
  assert.equal(filePreviewRequest('dsh-resource://file/absolute/tmp/a.md').line, null)
  assert.equal(filePreviewRequest('dsh-resource://file/absolute/tmp/a.md', { params: { line: 0 } }).line, null)
  assert.equal(filePreviewRequest('dsh-resource://file/absolute/tmp/a.md', { params: { line: '7' } }).line, null)
  // absolute 作用域不编造会话。
  assert.equal(filePreviewRequest('dsh-resource://file/absolute/tmp/a.md').sessionId, null)
  // 非文件地址返回 null，调用方据此重抛原错误。
  assert.equal(filePreviewRequest('dsh-resource://browser/x'), null)
})

test('imageMimeOf / fileNameOf / directoryOf 是纯展示逻辑', () => {
  assert.equal(imageMimeOf('a/b.PNG'), 'image/png')
  assert.equal(imageMimeOf('a/b.jpeg'), 'image/jpeg')
  assert.equal(imageMimeOf('C:\\tmp\\shot.webp'), 'image/webp')
  assert.equal(imageMimeOf('a/b.md'), null)
  assert.equal(imageMimeOf('a/b.png.bak'), null)
  assert.equal(imageMimeOf('png'), null)

  assert.equal(fileNameOf('.orchestrator/acceptance/t/round-1/report.md'), 'report.md')
  assert.equal(fileNameOf('/a/b/'), 'b')
  assert.equal(fileNameOf('a.md'), 'a.md')
  assert.equal(directoryOf('.orchestrator/acceptance/t/round-1/report.md'), '.orchestrator/acceptance/t/round-1/')
  assert.equal(directoryOf('a.md'), '')
})

test('createFilePreviewBridge：只在「没有在屏会话 + 文件地址 + 面板已挂载」时接管', () => {
  const bridge = createFilePreviewBridge()
  const opened = []
  const calls = []
  const service = {
    openResource(address, options) {
      calls.push({ address, options })
      throw new Error(NO_SESSION_SURFACE_MESSAGE)
    },
  }
  const release = bridge.install(service)
  assert.equal(bridge.installed(), true)

  // 面板没挂载：桥不接管，宿主的错误原样抛。
  assert.throws(() => service.openResource('dsh-resource://file/session/s-1/a.md'), /no session surface is mounted/)
  assert.equal(calls.length, 1)
  assert.equal(opened.length, 0)

  // 面板挂载后：同一条错误被接住，打开器收到解析好的请求（含行号）。
  const disarm = bridge.arm((request) => { opened.push(request) })
  assert.equal(service.openResource('dsh-resource://file/session/s-1/src/a.md', { params: { line: 12 } }), undefined)
  assert.deepEqual(opened, [{
    address: 'dsh-resource://file/session/s-1/src/a.md',
    scope: 'session',
    sessionId: 's-1',
    path: 'src/a.md',
    line: 12,
  }])
  assert.equal(calls.length, 2, '桥必须让原方法先跑（只兜底它抛出的那一条错误）')

  // 收起面板（disarm）：回到宿主行为。
  disarm()
  assert.throws(() => service.openResource('dsh-resource://file/session/s-1/a.md'), /no session surface is mounted/)

  release()
  assert.equal(bridge.installed(), false)
})

test('createFilePreviewBridge：换服务时先还原上一层的包装', () => {
  const bridge = createFilePreviewBridge()
  const first = { openResource() {} }
  const originalFirst = first.openResource
  bridge.install(first)
  assert.notEqual(first.openResource, originalFirst)
  const second = { openResource() {} }
  bridge.install(second)
  assert.equal(first.openResource, originalFirst, '旧服务的包装必须被还原')
  assert.equal(bridge.installed(), true)
})

test('createFilePreviewBridge：其它错误与非文件地址一律原样抛', () => {
  const bridge = createFilePreviewBridge()
  const opened = []
  bridge.arm((request) => { opened.push(request) })
  const other = { openResource() { throw new Error('sidebarRight: no registered tab type claims "x"') } }
  bridge.install(other)
  assert.throws(() => other.openResource('dsh-resource://file/session/s-1/a.md'), /no registered tab type claims/)

  const noSession = { openResource() { throw new Error(NO_SESSION_SURFACE_MESSAGE) } }
  bridge.install(noSession)
  // 是那条错误，但地址不是文件（例如浏览器页）→ 不接管。
  assert.throws(() => noSession.openResource('dsh-resource://browser/https://x'), /no session surface is mounted/)

  // 收起面板（arm(null)）后，即使命中错误也不接管。
  bridge.arm(null)
  assert.throws(() => noSession.openResource('dsh-resource://file/session/s-1/a.md'), /no session surface is mounted/)
  assert.equal(opened.length, 0)
})

test('createFilePreviewBridge：install 幂等，卸载只还原自己那层', () => {
  const bridge = createFilePreviewBridge()
  const original = function openResource() {}
  const service = { openResource: original }
  const releaseA = bridge.install(service)
  const releaseB = bridge.install(service)
  assert.equal(releaseA, releaseB, '同一服务重复安装必须返回同一个还原函数')
  releaseA()
  assert.equal(service.openResource, original)
  // 已卸载后再次调用 release 不报错，也不会二次还原。
  releaseA()
  assert.equal(service.openResource, original)
  // 服务缺席时 install 返回空操作。
  const noop = bridge.install(undefined)
  assert.equal(typeof noop, 'function')
  noop()
  assert.equal(bridge.installed(), false)
})

