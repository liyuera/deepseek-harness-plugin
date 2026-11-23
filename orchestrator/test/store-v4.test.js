import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { makeEvidence, verifyEvidenceChain } from '../src/host/engine/evidence.js'
import { buildChangeset } from '../src/host/engine/changeset.js'
import { issueDecision } from '../src/host/engine/decision.js'

const fakeDomain = () => {
  const tables = new Map()
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    const mutate = (apply) => new Promise((resolve) => { setTimeout(() => { apply(); resolve() }, 0) })
    return {
      get: key => data.get(key),
      put: (key, value) => mutate(() => data.set(key, value)),
      delete: key => mutate(() => data.delete(key)),
      entries: () => [...data.entries()],
      keys: () => [...data.keys()],
    }
  }
  return { table }
}

const project = () => ({
  id: 'p1', name: '演示', cwd: '/tmp/p1', planVersion: 1, approvedPlanVersion: 1, status: 'running', createdAt: 1000,
})

async function seeded() {
  const store = createStore(fakeDomain())
  assert.equal((await store.openProject(project())).ok, true)
  assert.equal((await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })).ok, true)
  return store
}

const requirement = (over = {}) => ({
  requirementId: 'req-1', projectId: 'p1', statement: '用户能创建速记', status: 'active', priority: 'must',
  ...over,
})

const changesetOf = (over = {}) => buildChangeset({
  projectId: 'p1',
  baseVersion: 0,
  baseTree: { nodes: [], edges: [] },
  nextTree: { nodes: [{ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' }], edges: [] },
  kind: 'initial-plan',
  ...over,
})

const decisionOf = (over = {}) => issueDecision({
  projectId: 'p1',
  kind: 'changeset',
  subject: { target: 'changeset', changesetId: 'cs-1-x', treeVersion: 1, treeHash: 'a'.repeat(64) },
  verdict: 'approve',
  policy: { id: 'orchestrator-policy', version: 1, rulesHash: 'b'.repeat(64) },
  approver: { kind: 'policy', id: 'policy-engine' },
  author: { kind: 'agent', id: 'sess-planner' },
  nonce: 'n-1',
  ...over,
}).decision

test('需求：写入/读取/更新保留 createdAt；未知项目拒绝', async () => {
  const store = await seeded()
  const first = await store.putRequirement(requirement())
  assert.equal(first.ok, true)
  const updated = await store.putRequirement(requirement({ statement: '用户能编辑速记' }))
  assert.equal(updated.created, false)
  assert.equal(updated.requirement.createdAt, first.requirement.createdAt)
  assert.equal(updated.requirement.statement, '用户能编辑速记')

  const list = store.listRequirements('p1')
  assert.equal(list.length, 1)
  assert.equal(store.getRequirement('p1', 'req-1').priority, 'must')
  assert.equal(store.listRequirements('other').length, 0)

  const missing = await store.putRequirement(requirement({ projectId: 'nope' }))
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'unknown-project')
})

test('树版本：只增不改；同 version 同 hash 幂等', async () => {
  const store = await seeded()
  const treeVersion = { version: 1, projectId: 'p1', hash: 'a'.repeat(64), snapshot: { nodes: [], edges: [] } }
  const first = await store.putTreeVersion(treeVersion)
  assert.equal(first.created, true)
  assert.equal(store.getTreeVersion('p1', 1).hash, 'a'.repeat(64))
  const again = await store.putTreeVersion(treeVersion)
  assert.equal(again.created, false)
  const conflict = await store.putTreeVersion({ ...treeVersion, hash: 'b'.repeat(64) })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, 'tree-version-immutable')
  assert.deepEqual(store.listTreeVersions('p1').map((item) => item.version), [1])
})

test('变更集：内容哈希不可改写；applied 状态不可回退', async () => {
  const store = await seeded()
  const changeset = changesetOf()
  assert.equal((await store.putChangeset(changeset)).ok, true)
  assert.equal(store.getChangeset('p1', changeset.changesetId).toVersion, 1)

  const tampered = { ...changeset, contentHash: 'f'.repeat(64) }
  const conflict = await store.putChangeset(tampered)
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, 'changeset-immutable')

  const applied = await store.putChangeset({ ...changeset, status: 'applied' })
  assert.equal(applied.changeset.status, 'applied')
  const rollback = await store.putChangeset({ ...changeset, status: 'draft' })
  assert.equal(rollback.ok, false)
  assert.equal(rollback.code, 'changeset-applied-immutable')
})

test('证据：追加自动补 prevHash/单调 createdAt，链可校验；篡改拒绝', async () => {
  const store = await seeded()
  const first = makeEvidence({ evidenceId: 'ev-1', projectId: 'p1', nodeId: 'root', kind: 'test', content: 'one', capturedAt: 1000 })
  assert.equal((await store.putEvidence(first)).ok, true)
  const second = makeEvidence({ evidenceId: 'ev-2', projectId: 'p1', nodeId: 'root', kind: 'test', content: 'two', capturedAt: 1001 })
  const secondSaved = await store.putEvidence(second)
  assert.equal(secondSaved.ok, true)
  const list = store.listEvidence('p1')
  assert.deepEqual(list.map((item) => item.evidenceId), ['ev-1', 'ev-2'])
  assert.equal(list[1].prevHash, list[0].recordHash)
  assert.equal(verifyEvidenceChain(list).ok, true)

  const tampered = { ...first, recordHash: '0'.repeat(64) }
  const rejected = await store.putEvidence(tampered)
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'evidence-corrupt')

  // 生命周期字段可更新（内容哈希不变）
  const stale = await store.putEvidence({ ...first, status: 'stale', staleReason: { code: 'upstream-changed', message: 'x', at: 2 } })
  assert.equal(stale.ok, true)
  assert.equal(store.getEvidence('p1', 'ev-1').status, 'stale')

  // 断链：显式错误 prevHash 拒绝
  const broken = makeEvidence({ evidenceId: 'ev-3', projectId: 'p1', nodeId: 'root', kind: 'test', content: 'three', prevHash: 'deadbeef' })
  const brokenSaved = await store.putEvidence(broken)
  assert.equal(brokenSaved.ok, false)
  assert.equal(brokenSaved.code, 'evidence-chain-mismatch')
})

test('决策：写入/读取/过滤；内容哈希不可改写', async () => {
  const store = await seeded()
  const decision = decisionOf()
  assert.equal((await store.putDecision(decision)).ok, true)
  assert.equal(store.getDecision('p1', decision.decisionId).verdict, 'approve')
  assert.equal(store.listDecisions('p1', { status: 'active' }).length, 1)
  assert.equal(store.listDecisions('p1', { kind: 'plan' }).length, 0)

  const tampered = { ...decision, contentHash: 'f'.repeat(64) }
  const rejected = await store.putDecision(tampered)
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'decision-immutable')
})

test('删除项目级联清空五张新表', async () => {
  const store = await seeded()
  await store.putRequirement(requirement())
  await store.putTreeVersion({ version: 1, projectId: 'p1', hash: 'a'.repeat(64), snapshot: { nodes: [], edges: [] } })
  await store.putChangeset(changesetOf())
  await store.putEvidence(makeEvidence({ evidenceId: 'ev-1', projectId: 'p1', nodeId: 'root', kind: 'test', content: 'one' }))
  await store.putDecision(decisionOf())

  assert.equal((await store.deleteProject('p1')).ok, true)
  assert.equal(store.getProject('p1'), undefined)
  assert.equal(store.listRequirements('p1').length, 0)
  assert.equal(store.listTreeVersions('p1').length, 0)
  assert.equal(store.listChangesets('p1').length, 0)
  assert.equal(store.listEvidence('p1').length, 0)
  assert.equal(store.listDecisions('p1').length, 0)
  assert.equal(store.health().requirements, 0)
})
