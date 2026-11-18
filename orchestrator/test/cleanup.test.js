/**
 * P1 Task 8 收尾守卫：P0/U5 spike 与临时调试面已从交付物里移除。
 *
 * 这不是行为测试，而是「交付物形状」守卫：P0 的探针工具 / 自建 webServer 路由 /
 * 通道对照探针、client 的 `__orchP1`/`__orchP0`/`__orchU5` 调试入口、Task 6b 后
 * 无调用方的 `src/shared/layout.js` 都必须在 P1 交付时消失；`package.json#files`
 * 不得再把 `spike/` 打进安装包。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const read = (relative) => readFileSync(join(ROOT, relative), 'utf8')

test('P0 spike directory and dead layout module are gone', () => {
  assert.equal(existsSync(join(ROOT, 'spike')), false, 'orchestrator/spike/ 必须删除')
  assert.equal(existsSync(join(ROOT, 'src', 'shared', 'layout.js')), false, 'src/shared/layout.js 已无调用方')
  assert.equal(existsSync(join(ROOT, 'test', 'layout.test.js')), false, 'layout.test.js 随 layout.js 删除')
  // 交付的 src/test 目录不含任何 *probe* / spike 实现文件。
  for (const directory of ['src', 'src/host', 'src/shared', 'test']) {
    const entries = readdirSync(join(ROOT, directory))
    for (const entry of entries) {
      assert.equal(/probe|spike/i.test(entry), false, `${directory} 仍残留 P0 文件：${entry}`)
    }
  }
})

test('host entry only wires the P1 surface (no probe tool, no /orchestrator-p0 routes)', () => {
  const index = read('index.js')
  for (const removed of [
    "name: 'orch_p0_probe'",
    'createProbes(',
    'registerDevRoutes(',
    'probeConnectionDispatch(',
    'registerChannelProbe(',
    '/orchestrator-p0/',
    "from './spike/",
    "require('./spike/",
  ]) {
    assert.equal(index.includes(removed), false, `index.js 仍残留 P0 面：${removed}`)
  }
  // 正式装配仍在。
  for (const wired of [
    "from './src/host/domain-open.js'",
    "from './src/host/routes.js'",
    "from './src/host/sessions.js'",
    "from './src/host/store.js'",
    "from './src/host/tools.js'",
    'makeToolDefinitions',
    'registerChannelRoutes',
    'createNodeSessionService',
  ]) {
    assert.ok(index.includes(wired), `index.js 缺少正式装配：${wired}`)
  }
})

test('package.json ships src but not the removed spike directory', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.ok(Array.isArray(pkg.files), 'files 必须是数组')
  assert.ok(pkg.files.includes('src'), 'files 应保留 src')
  assert.equal(pkg.files.includes('spike'), false, 'files 不得再包含 spike')
  assert.equal(pkg.files.includes('scripts'), true, 'files 保留 scripts（baseline 冒烟脚本）')
})

test('host entry module graph loads under plain Node (no deleted spike imports)', async () => {
  const module = await import(pathToFileURL(join(ROOT, 'index.js')).href)
  assert.equal(module.name, 'orchestrator')
  assert.deepEqual([...module.inject], ['tools', 'connection', 'agents', 'subagents'])
  assert.equal(typeof module.apply, 'function')
})
