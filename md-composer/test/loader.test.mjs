/**
 * 产物装载冒烟测试：在 Node 里用最小 DOM/React 替身执行 `client.js`，
 * 走一遍 loader 注册 → factory 执行 → apply 注册插槽的完整路径。
 *
 * 目的不是渲染 React（渲染由浏览器里的真实 React 负责），而是挡住
 * factory 初始化错误、`ctx.slots.register` 参数写错、以及忘写 `return` 之类的硬故障。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = readFileSync(join(ROOT, 'client.js'), 'utf8')

/**
 * 造一个够用的 React 替身（只关心 createElement 与 hooks 的存在性）。
 * @returns {object} React 伪实现。
 */
function fakeReact () {
  const hooks = []
  return {
    createElement (type, props, ...children) {
      return { type, props, children }
    },
    useState (initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
    useRef (initial) { return { current: initial } },
    useEffect () {},
    useLayoutEffect () {},
    useMemo (factory) { return factory() },
    useCallback (fn) { return fn },
    useSyncExternalStore (subscribe, getSnapshot) { return getSnapshot() },
    Fragment: 'Fragment',
  }
}

/**
 * 造一个最小的 `window`/`document` 环境，并执行产物。
 * @returns {{ definition: object, registrations: object[], styles: string[] }}
 */
function loadPlugin () {
  const registrations = []
  const styles = []
  const element = {
    dataset: {},
    textContent: '',
    remove () {},
    append () {},
    getBoundingClientRect () { return { left: 0, top: 0, right: 10, bottom: 10 } },
    contains () { return false },
  }
  const document = {
    body: { append () {} },
    head: { append (node) { styles.push(node.textContent) } },
    createElement () { return { ...element } },
    addEventListener () {},
    removeEventListener () {},
    querySelectorAll () { return [] },
  }
  let definition = null
  const window = {
    innerWidth: 1440,
    innerHeight: 900,
    localStorage: {
      getItem () { return null },
      setItem () {},
    },
    addEventListener () {},
    removeEventListener () {},
    setTimeout () { return 0 },
    clearTimeout () {},
    __ModuleLoader__: { load (value) { definition = value } },
  }
  const context = vm.createContext({
    window,
    document,
    navigator: { clipboard: { writeText: async () => {} } },
    console,
    setTimeout,
    clearTimeout,
    Element: class Element {},
    getComputedStyle: () => ({ whiteSpace: 'pre-wrap', webkitLineClamp: 'none' }),
    require: (id) => {
      if (id === 'react') return fakeReact()
      throw new Error(`unexpected require(${JSON.stringify(id)})`)
    },
  })
  vm.runInContext(SOURCE, context, { filename: 'client.js' })
  assert.notEqual(definition, null, 'client.js 必须调用 window.__ModuleLoader__.load')

  const module = definition.factory((id) => {
    if (id === 'react') return fakeReact()
    throw new Error(`unexpected require(${JSON.stringify(id)})`)
  })
  assert.equal(typeof module.apply, 'function')
  assert.equal(module.name, 'md-composer')

  const ctx = {
    effect (fn) {
      const disposer = fn()
      assert.equal(typeof disposer, 'function', 'ctx.effect 必须返回清理函数')
      disposer()
      return disposer
    },
    locale: {
      register (ns, dicts) {
        assert.equal(ns, 'mdComposer')
        assert.equal(typeof dicts.zh, 'object')
        assert.equal(typeof dicts.en, 'object')
        return () => {}
      },
    },
    slots: {
      inject (owner, callback) {
        const registration = callback()
        assert.equal(typeof registration, 'function', 'slot 注册必须返回 disposer')
        return registration
      },
      register (options, component) {
        assert.equal(typeof options.name, 'string')
        assert.equal(typeof options.locale, 'string')
        assert.equal(typeof component, 'function', `slot ${options.name} 需要组件`)
        registrations.push(options)
        return () => {}
      },
    },
  }
  module.apply(ctx)
  return { module, registrations, styles }
}

test('client.js 能被 loader 装载并注册三个插槽', () => {
  const { registrations, styles } = loadPlugin()
  const byName = new Map(registrations.map(options => [options.name, options]))
  assert.deepEqual([...byName.keys()].sort(), [
    'conversation.input.dock',
    'conversation.input.left',
    'conversation.user.text.node',
  ])
  assert.equal(byName.get('conversation.input.left').id, 'md-composer.toolbar')
  assert.equal(byName.get('conversation.input.dock').id, 'md-composer.preview')
  // 覆盖内置 text 渲染器：必须显式低于内置的 priority 100。
  assert.equal(byName.get('conversation.user.text.node').key, 'text')
  assert.equal(byName.get('conversation.user.text.node').priority, 0)
  assert.equal(styles.length, 1)
  assert.ok(styles[0].includes('.dmd-trigger'))
  assert.ok(styles[0].includes('--dsw-alias-'))
})

test('样式只用主题 token（不出现写死的十六进制色）', () => {
  const { styles } = loadPlugin()
  const css = styles[0]
  const hex = css.match(/#[0-9a-f]{3,8}\b/giu)
  assert.equal(hex, null, `样式里不应写死颜色: ${hex === null ? '' : hex.join(',')}`)
})
