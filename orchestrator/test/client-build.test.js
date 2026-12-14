/**
 * 构建产物的新鲜度与内联完整性守卫。
 *
 * `client.js` 是 `scripts/build-client.mjs` 从 `src/client/*`（有序段）和
 * `src/shared/*`（构建时内联）生成的**单文件产物**；host 只认这个文件。
 * 这组测试负责两件事：
 *
 *   1. **不许忘记构建**：提交的 `client.js` 必须与当前源码逐字节一致
 *      （`npm test` 红了就跑 `npm run build:client`，并把产物一起提交）；
 *   2. **内联没有走样**：manifest 引用的文件都在、shared 模块逐个注入且去掉了
 *      `export`、产物里不再残留 ESM 语法。
 *
 * 真正的行为回归仍由 `ax-contract`（VM 里真跑产物）、`client-drift` 等测试覆盖。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  BANNER,
  CLIENT_DIR,
  CLIENT_PATH,
  ROOT,
  SHARED_DIR,
  VERSION_TOKEN,
  buildClientSource,
  readBuiltClient,
  readManifest,
} from '../scripts/build-client.mjs'

const MANIFEST = readManifest()
const COMMITTED = readBuiltClient()

/** 产物里由构建注入的 shared 模块块（BEGIN/END 标记见 build-client.mjs）。 */
function inlinedBlock (name) {
  assert.notEqual(COMMITTED, null, 'client.js 不存在：先跑 npm run build:client')
  const begin = `// ── BEGIN inlined src/shared/${name}.js`
  const end = `// ── END inlined src/shared/${name}.js`
  const start = COMMITTED.indexOf(begin)
  const stop = COMMITTED.indexOf(end)
  assert.notEqual(start, -1, `产物缺少 shared/${name}.js 的内联块`)
  assert.notEqual(stop, -1, `产物缺少 shared/${name}.js 的内联块结束标记`)
  assert.ok(stop > start, `shared/${name}.js 的内联块标记顺序错误`)
  return COMMITTED.slice(start, stop)
}

test('client.js 与 src/client + src/shared 同步（忘记构建时失败）', () => {
  assert.notEqual(COMMITTED, null, 'client.js 不存在：先跑 npm run build:client')
  const expected = buildClientSource()
  assert.equal(
    COMMITTED,
    expected,
    'client.js 与源码不一致：跑 `npm run build:client` 并把产物一起提交',
  )
  assert.ok(COMMITTED.startsWith(BANNER), '产物必须带 GENERATED 横幅')
})


test('产物注入 package.json 版本号（唯一版本源）', () => {
  assert.notEqual(COMMITTED, null, 'client.js 不存在：先跑 npm run build:client')
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(typeof pkg.version, 'string')
  assert.ok(COMMITTED.includes(`const ORCHESTRATOR_VERSION = ${JSON.stringify(pkg.version)}`),
    'client.js 的 ORCHESTRATOR_VERSION 应等于 package.json version')
  assert.equal(COMMITTED.includes(`'${VERSION_TOKEN}'`), false, '产物不能残留版本号占位符')
})

test('manifest 引用的段文件与 shared 模块都存在', () => {
  assert.ok(existsSync(join(CLIENT_DIR, MANIFEST.header)), `缺少 header 段 ${MANIFEST.header}`)
  assert.equal(typeof MANIFEST.id, 'string')
  assert.ok(Array.isArray(MANIFEST.body) && MANIFEST.body.length > 0, 'manifest.body 不能为空')
  for (const entry of MANIFEST.body) {
    if (typeof entry.file === 'string') {
      assert.ok(existsSync(join(CLIENT_DIR, entry.file)), `manifest 引用了不存在的段：${entry.file}`)
    } else if (typeof entry.shared === 'string') {
      assert.ok(existsSync(join(SHARED_DIR, `${entry.shared}.js`)), `manifest 引用了不存在的 shared 模块：${entry.shared}`)
    } else {
      assert.fail(`manifest entry 既不是 file 也不是 shared：${JSON.stringify(entry)}`)
    }
  }
})

test('每个 shared 模块在产物里内联一次，且内容 = 源文件去掉 export', () => {
  const names = MANIFEST.body.filter(entry => typeof entry.shared === 'string').map(entry => entry.shared)
  assert.ok(names.length > 0, 'manifest 应至少内联一个 shared 模块')
  for (const name of names) {
    const block = inlinedBlock(name)
    assert.equal(
      COMMITTED.split(`// ── BEGIN inlined src/shared/${name}.js`).length - 1,
      1,
      `shared/${name}.js 在产物里内联了多次`,
    )
    const expected = readFileSync(join(SHARED_DIR, `${name}.js`), 'utf8').replace(/^export\s+/gm, '')
    assert.ok(block.includes(expected), `shared/${name}.js 的内联内容与源文件不一致`)
  }
})

test('产物里没有残留 ESM export 语句', () => {
  assert.notEqual(COMMITTED, null)
  const exported = COMMITTED.match(/^export\s+/gm)
  assert.equal(exported, null, `产物残留 ${exported === null ? 0 : exported.length} 处 ESM export；构建应去掉`)
})

test('build-client --check 对当前产物返回 0', () => {
  const result = spawnSync(process.execPath, [join(CLIENT_DIR, '..', '..', 'scripts', 'build-client.mjs'), '--check'], {
    cwd: join(CLIENT_DIR, '..', '..'),
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, `--check 失败：${result.stderr || result.stdout}`)
  assert.match(result.stdout, /up to date/)
})

test('产物可通过语法检查（node --check）', () => {
  const result = spawnSync(process.execPath, ['--check', CLIENT_PATH], { encoding: 'utf8' })
  assert.equal(result.status, 0, `client.js 语法错误：${result.stderr}`)
})
