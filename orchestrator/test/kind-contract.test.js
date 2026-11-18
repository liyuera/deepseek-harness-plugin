/**
 * v0.5 kind 契约测试（§6）：6 种 kind、task.cat、能力继承、旧 kind 迁移映射。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { NODE_KINDS } from '../src/host/domain.js'
import {
  CAPABILITIES,
  CAT_LABELS,
  KIND_CONTRACT,
  LEGACY_KIND_MAP,
  ORCH_KINDS,
  TASK_CATS,
  canContain,
  delegableCapabilities,
  displayKindLabel,
  effectiveCapabilities,
  isContainerKind,
  isOrchKind,
  mapLegacyKind,
} from '../src/shared/kind-contract.js'

test('v0.5 只有 6 种 kind，且每种都有完整契约', () => {
  assert.deepEqual([...ORCH_KINDS], ['project', 'phase', 'task', 'review', 'gate', 'human'])
  for (const kind of ORCH_KINDS) {
    const contract = KIND_CONTRACT[kind]
    assert.ok(contract !== undefined, kind)
    assert.equal(typeof contract.label, 'string')
    assert.equal(typeof contract.sessionRole, 'string')
    assert.ok(Array.isArray(contract.defaultCapabilities))
    assert.ok(Array.isArray(contract.grantableCapabilities))
    assert.equal(contract.terminalWrite, 'engine')
    for (const cap of [...contract.defaultCapabilities, ...contract.grantableCapabilities]) {
      assert.ok(CAPABILITIES[cap] !== undefined, `${kind} 引用了未知能力 ${cap}`)
    }
  }
})

test('深度只是结构：阶段可嵌套阶段，task 是叶子，父子规则由契约决定', () => {
  assert.equal(isContainerKind('phase'), true)
  assert.equal(isContainerKind('task'), false)
  assert.equal(canContain('phase', 'phase'), true, '阶段必须可以再套阶段')
  assert.equal(canContain('phase', 'task'), true)
  assert.equal(canContain('task', 'task'), false, 'task 是叶子，不能自己拆子节点')
  assert.equal(canContain('project', 'task'), true)
  assert.equal(canContain('task', 'gate'), false)
})

test('task.cat 只做交付物标签，不改变行为', () => {
  assert.ok(TASK_CATS.includes('api'))
  assert.ok(TASK_CATS.includes('contract'))
  assert.ok(TASK_CATS.includes('test'))
  assert.equal(TASK_CATS.includes('phase'), false)
  assert.equal(CAT_LABELS.api, '接口')
  assert.equal(KIND_CONTRACT.task.children, null, 'task 永远是叶子')
})

test('project.restart 结构性不可下沉；effective = (默认 ∪ 授予) ∩ 父有效', () => {
  assert.equal(CAPABILITIES['project.restart'].delegable, false)
  // task 即使拿到 grants 也拿不到 project.restart（不在默认/可授予集合）。
  const taskCaps = effectiveCapabilities('task', ['project.restart', 'code.write', 'env.request', 'env.allocate'], ['project.restart', 'env.request'])
  assert.deepEqual(taskCaps, ['code.write', 'env.request'])
  // phase 可以通过授予获得 env.allocate（默认没有），但必须父节点也有。
  assert.deepEqual(effectiveCapabilities('phase', ['env.allocate', 'node.create'], ['env.allocate']), ['env.allocate', 'node.create'])
  assert.deepEqual(effectiveCapabilities('phase', ['node.create'], ['env.allocate']), ['node.create'], '父没有的能力不能凭空出现')
  // 根节点：默认能力全部生效，grant 只能在默认 ∪ grantable 内。
  const rootCaps = effectiveCapabilities('phase', null, ['env.allocate', 'project.restart', 'unknown.cap'])
  assert.ok(rootCaps.includes('env.allocate'))
  assert.ok(rootCaps.includes('node.create'))
  assert.equal(rootCaps.includes('project.restart'), false)
  assert.equal(rootCaps.includes('unknown.cap'), false)
})

test('可委托能力只包含 delegable:true 的子集', () => {
  const caps = effectiveCapabilities('project', null)
  const delegable = delegableCapabilities(caps)
  assert.ok(delegable.includes('node.create'))
  assert.equal(delegable.includes('project.restart'), false, 'project.restart 不可委托')
  assert.deepEqual(delegableCapabilities(null), [])
})

test('旧 25 种 kind + v0.5 task 全部可映射；未知 kind 返回 null', () => {
  assert.equal(NODE_KINDS.length, 26) // 25 旧 kind + v0.5 task
  for (const legacy of NODE_KINDS) {
    const mapped = mapLegacyKind(legacy)
    assert.notEqual(mapped, null, `旧 kind 缺少迁移映射：${legacy}`)
    assert.ok(isOrchKind(mapped.kind), `${legacy} → 未知 kind ${mapped.kind}`)
    if (mapped.cat !== undefined) assert.ok(TASK_CATS.includes(mapped.cat), `${legacy} → 未知 cat ${mapped.cat}`)
  }
  assert.deepEqual(mapLegacyKind('stream'), { kind: 'phase' })
  assert.deepEqual(mapLegacyKind('contract'), { kind: 'task', cat: 'contract' })
  assert.deepEqual(mapLegacyKind('review'), { kind: 'review' })
  assert.equal(mapLegacyKind('not-a-kind'), null)
  assert.equal(mapLegacyKind(null), null)
  const mappedLegacy = Object.keys(LEGACY_KIND_MAP)
  assert.equal(mappedLegacy.length, new Set(mappedLegacy).size, '迁移映射键不能重复')
  assert.ok(mappedLegacy.length >= NODE_KINDS.length)
})

test('kind[·cat] 展示文案兼容旧 kind', () => {
  assert.equal(displayKindLabel('api'), '任务 · 接口')
  assert.equal(displayKindLabel('contract'), '任务 · 契约')
  assert.equal(displayKindLabel('stream'), '阶段')
  assert.equal(displayKindLabel('human'), '人工')
  assert.equal(displayKindLabel('task', 'page'), '任务 · 页面')
  assert.equal(displayKindLabel('unknown'), '节点')
})
