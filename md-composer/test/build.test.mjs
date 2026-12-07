/** 产物新鲜度：改了 src 却忘了 `npm run build:client` 时，在 CI/本地测试里挡住。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildClientSource, readBuiltClient } from '../scripts/build-client.mjs'

test('client.js 与源码一致（改了 src 必须重新构建）', () => {
  const expected = buildClientSource()
  const actual = readBuiltClient()
  assert.notEqual(actual, null, 'client.js 不存在，先跑 npm run build:client')
  assert.equal(actual, expected, 'client.js 已过期：npm run build:client')
})

test('产物是单文件懒加载 CJS（factory + require 形态）', () => {
  const source = buildClientSource()
  assert.ok(source.includes("window.__ModuleLoader__.load({\n"))
  assert.ok(source.includes("id: \"@liyuera/dsh-md-composer\""))
  assert.ok(source.includes('factory(require) {'))
  assert.ok(!/^import\s/mu.test(source), '产物里不能有 ESM import')
  assert.ok(!/^export\s/mu.test(source), '产物里不能有 ESM export')
})
