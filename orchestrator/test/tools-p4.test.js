import test from 'node:test'
import assert from 'node:assert/strict'
import { makeToolHandlers } from '../src/host/tools.js'
import { createStore } from '../src/host/store.js'
import { createProposalService } from '../src/host/engine/proposals.js'

// ---------------------------------------------------------------------------
// P4-03：orch_impact（只读预演）/ orch_propose（写提议 + 影响面）/
// orch_node 既有节点 human-only 字段 needs-human。
// ---------------------------------------------------------------------------

function fakeDomain() {
  const tables = new Map()
  return {
    table: (name) => {
      if (!tables.has(name)) tables.set(name, new Map())
      const data = tables.get(name)
      return {
        get: key => data.get(key),
        put: (key, value) => data.set(key, value),
        delete: key => data.delete(key),
        entries: () => [...data.entries()],
        keys: () => [...data.keys()],
      }
    },
  }
}

const workspace = { cwd: '/tmp/demo', sessionId: 'driver-1' }

async function seeded() {
  const store = createStore(fakeDomain())
  await store.openProject({
    id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running', planVersion: 1, approvedPlanVersion: 1,
    settings: { maxImpactAuto: 5 },
  })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示', status: 'ready' })
  await store.putNode({ id: 'ph', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段', status: 'ready' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'ph', kind: 'task', cat: 'contract', name: '契约',
    status: 'done', scope: ['src/**'], acceptance: ['ok'], version: 2,
  })
  await store.putNode({
    id: 't2', projectId: 'p1', parentId: 'ph', kind: 'task', cat: 'integration', name: '集成',
    status: 'ready', scope: ['src/integration/**'], acceptance: ['ok'],
  })
  await store.putEdge({ id: 'e:t2>t1', projectId: 'p1', from: 't2', to: 't1', type: 'consumes' })
  const proposalService = createProposalService({ store, now: () => 1_000_000 })
  const handlers = makeToolHandlers({ store, proposalService })
  return { store, handlers }
}

test('orch_impact：只读预演（下游/类别/mode），不写 proposal', async () => {
  const { store, handlers } = await seeded()
  const result = await handlers.impact({
    projectId: 'p1',
    nodeId: 't1',
    change: { fields: ['freezeState'] },
  }, workspace)
  assert.equal(result.ok, true)
  assert.equal(result.data.changeClass, 'contract')
  assert.equal(result.data.impactCount, 1) // t2 consumes t1
  assert.equal(result.data.nodes.some((item) => item.nodeId === 't2'), true)
  assert.equal(result.data.mode, 'human') // contract 变更需人工
  assert.equal(store.listProposals('p1').length, 0)
})

test('orch_impact：未知类别拒绝；node 不存在拒绝', async () => {
  const { handlers } = await seeded()
  assert.equal((await handlers.impact({ projectId: 'p1', nodeId: 't1', change: { fields: ['wat'] } }, workspace)).code, 'invalid-change')
  assert.equal((await handlers.impact({ projectId: 'p1', nodeId: 'nope' }, workspace)).code, 'unknown-node')
})

test('orch_propose：创建提议 + blastRadius；同 node+类别合并', async () => {
  const { store, handlers } = await seeded()
  const first = await handlers.propose({
    projectId: 'p1',
    nodeId: 't1',
    changeClass: 'contract',
    patch: { freezeState: 'pending' },
    rationale: '接口加字段',
  }, workspace)
  assert.equal(first.ok, true)
  assert.equal(first.data.proposal.status, 'pending')
  assert.equal(first.data.merged, false)
  assert.equal(first.data.blastRadius.nodeCount >= 1, true)
  assert.equal(first.data.blastRadius.mode, 'human')
  assert.equal(store.listProposals('p1').length, 1)

  const second = await handlers.propose({
    projectId: 'p1',
    nodeId: 't1',
    changeClass: 'contract',
    patch: { frozenVersion: 3 },
    rationale: '再改',
  }, workspace)
  assert.equal(second.data.merged, true)
  assert.equal(second.data.proposal.proposalId, first.data.proposal.proposalId)
  assert.equal(store.listProposals('p1').length, 1)
})

test('orch_propose：patch 过大 / 缺 patch / 未知类别 / 服务缺席', async () => {
  const { store, handlers } = await seeded()
  const big = await handlers.propose({
    projectId: 'p1', nodeId: 't1', changeClass: 'spec', patch: { text: 'x'.repeat(17 * 1024) },
  }, workspace)
  assert.equal(big.code, 'invalid-patch')
  const missing = await handlers.propose({ projectId: 'p1', nodeId: 't1', changeClass: 'spec' }, workspace)
  assert.equal(missing.code, 'invalid-patch')
  const badClass = await handlers.propose({
    projectId: 'p1', nodeId: 't1', changeClass: 'wat', patch: { intent: 'x' },
  }, workspace)
  assert.equal(badClass.code, 'invalid-change')

  const bare = makeToolHandlers({ store })
  const unavailable = await bare.propose({
    projectId: 'p1', nodeId: 't1', changeClass: 'spec', patch: { intent: 'x' },
  }, workspace)
  assert.equal(unavailable.code, 'proposal-service-unavailable')
})

test('orch_node update：既有节点的结构/范围字段 → needs-human；相同值放行', async () => {
  const { store, handlers } = await seeded()
  for (const [field, value] of [
    ['scope', ['docs/**']],
    ['parentId', 'root'],
    ['kind', 'review'],
    ['executor', 'verifier'],
    ['system', true],
  ]) {
    const result = await handlers.node({
      action: 'update', projectId: 'p1', node: { id: 't1', [field]: value },
    }, workspace)
    assert.equal(result.ok, false, `${field} 应被拒`)
    assert.equal(result.code, 'needs-human', field)
  }
  // 不改变的 scope 随 update 一起发回不算变更
  const same = await handlers.node({
    action: 'update', projectId: 'p1', node: { id: 't1', scope: ['src/**'], acceptance: ['ok2'] },
  }, workspace)
  assert.equal(same.ok, true)
  assert.deepEqual(store.getNode('p1', 't1').acceptance, ['ok2'])
  // 普通字段仍可改
  const normal = await handlers.node({
    action: 'update', projectId: 'p1', node: { id: 't1', intent: '新意图' },
  }, workspace)
  assert.equal(normal.ok, true)
})
