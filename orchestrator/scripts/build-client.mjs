#!/usr/bin/env node
/**
 * 编排台 client 产物构建器。
 *
 * DSH 的浏览器模块加载器只接受**单文件**懒加载 CJS 产物
 * （`window.__ModuleLoader__.load({ id, factory(require) { … } })`），
 * `factory` 里的 `require` 只能拿宿主模块表（`react` 等），拿不到仓库相对 import。
 * 因此 `client.js` 是**生成产物**，不是手写源：
 *
 *   src/client/manifest.json  有序段清单（`{ file }` 引用 src/client 下的段，
 *                             `{ shared }` 在当前位置注入 src/shared 的同名模块）
 *   src/client/*.js           手写源码段（按顺序拼进 factory 闭包）
 *   src/shared/*.js           host/client 共用的纯逻辑（ESM；构建时去掉 `export ` 内联）
 *   client.js                 构建产物（提交进仓库；host 从磁盘读它）
 *
 * 用法：
 *   node scripts/build-client.mjs           写入 client.js
 *   node scripts/build-client.mjs --check   只校验产物是否最新（测试用；过期退出码 1）
 *   npm run watch:client                    监听 src/client + src/shared 自动重建
 *
 * 约束：shared 模块**不重排缩进**——里面可能有跨行模板字符串，重排会改语义；
 * 段文件本身就是 4 空格缩进的 factory 体，原样拼接。改完任何源文件都必须重新构建，
 * `test/client-build.test.js` 会在 `npm test` 里挡住忘记构建的改动。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const CLIENT_DIR = join(ROOT, 'src', 'client')
export const SHARED_DIR = join(ROOT, 'src', 'shared')
export const CLIENT_PATH = join(ROOT, 'client.js')
export const PACKAGE_PATH = join(ROOT, 'package.json')

/**
 * 版本号占位符：client 源码里写 `const ORCHESTRATOR_VERSION = '__ORCHESTRATOR_VERSION__'`，
 * 构建时替换成 package.json 的 `version`（唯一版本源，新项目 UI 的版本徽标用它）。
 */
export const VERSION_TOKEN = '__ORCHESTRATOR_VERSION__'

/** 读 package.json 的版本号（构建时注入 client.js）。 */
export function readPackageVersion (path = PACKAGE_PATH) {
  return JSON.parse(readFileSync(path, 'utf8')).version
}

export const BANNER = [
  '// GENERATED FILE — do not edit client.js directly.',
  '// Source: src/client/*.js + src/shared/*.js (see src/client/manifest.json).',
  '// Rebuild: npm run build:client   (test/client-build.test.js checks freshness)',
  '',
].join('\n')

/** 读 manifest（每次构建都重读，watch 模式下改清单也能生效）。 */
export function readManifest (dir = CLIENT_DIR) {
  return JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
}

/**
 * 把一个 shared 模块内联进 factory 闭包。
 *
 * - 去掉行首 `export `（shared 是 ESM，factory 里没有模块语法）；
 * - 加一行来源注释，方便在产物里定位；
 * - **不重排缩进**（模板字符串语义优先）。
 *
 * @param {string} name shared 模块名（不含 `.js`）
 * @param {string} [sharedDir] shared 目录（测试可指向 fixture）
 * @returns {string} 可直接拼进 factory 体的源码
 */
export function inlineShared (name, sharedDir = SHARED_DIR) {
  const source = readFileSync(join(sharedDir, `${name}.js`), 'utf8')
  const body = source.replace(/^export\s+/gm, '')
  const normalized = body.endsWith('\n') ? body : `${body}\n`
  return [
    `    // ── BEGIN inlined src/shared/${name}.js (generated; edit the shared module) ──`,
    normalized + `    // ── END inlined src/shared/${name}.js ──`,
  ].join('\n')
}

/**
 * 按 manifest 拼出完整的 client.js 文本。
 *
 * @param {{ dir?: string, sharedDir?: string, banner?: boolean, version?: string }} [options]
 * @returns {string}
 */
export function buildClientSource (options = {}) {
  const dir = options.dir ?? CLIENT_DIR
  const sharedDir = options.sharedDir ?? SHARED_DIR
  const manifest = readManifest(dir)
  const parts = []
  if (options.banner !== false) parts.push(BANNER)
  parts.push(readPart(join(dir, manifest.header)))
  parts.push('window.__ModuleLoader__.load({\n')
  parts.push(`  id: '${manifest.id}',\n`)
  parts.push('  factory(require) {\n')
  for (const entry of manifest.body) {
    if (typeof entry.file === 'string') {
      parts.push(readPart(join(dir, entry.file)))
    } else if (typeof entry.shared === 'string') {
      parts.push(inlineShared(entry.shared, sharedDir))
    } else {
      throw new Error(`manifest entry 既不是 file 也不是 shared: ${JSON.stringify(entry)}`)
    }
  }
  parts.push('  },\n})\n')
  // 版本号单源：从 package.json 注入，避免 client 里再维护一份会漂移的字面量。
  const version = options.version ?? readPackageVersion()
  return parts.join('').replaceAll(`'${VERSION_TOKEN}'`, JSON.stringify(version))
}

/** 读一个段并把结尾归一化成恰好一个换行（防止手工新增段缺少末尾换行时粘行）。 */
function readPart (path) {
  const text = readFileSync(path, 'utf8')
  return text.endsWith('\n') ? text : `${text}\n`
}

/** 读当前提交的产物（构建产物不存在时返回 null）。 */
export function readBuiltClient (path = CLIENT_PATH) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function main () {
  const check = process.argv.includes('--check')
  const expected = buildClientSource()
  const actual = readBuiltClient()
  if (check) {
    if (actual === expected) {
      console.log('client.js is up to date')
      return
    }
    console.error('client.js is STALE: run `npm run build:client` and commit the result')
    process.exitCode = 1
    return
  }
  if (actual === expected) {
    console.log('client.js unchanged')
    return
  }
  writeFileSync(CLIENT_PATH, expected)
  console.log(`client.js written (${expected.split('\n').length - 1} lines)`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
