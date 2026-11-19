import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createProposalService } from '../src/host/engine/proposals.js'
import { createPropagationService } from '../src/host/engine/propagation.js'

// ---------------------------------------------------------------------------
// P4-04 传播执行与门禁（spec §9.2–§9.4）
//
// auto：patch 应用 + spec version bump + contract pending/frozenVersion+1 + 下游 stale；
// human：sys:gate-* + 受影响分支 blocked(gate-pending)；effect 幂等；
// running 不打断、queued 回 ready 再 stale。
// ---------------------------------------------------------------------------

function fakeDomain() {
  const tables = new Map()
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    const mutate = (apply) => new Promise((resolve) => {
      setTimeout(() => {
        apply()
        resolve()
      }, 0)
    })
    return {
      get: key => data.get(key),
      put: (key, value) => mutate(() => data.set(key, value)),
      delete: key => mutate(() => data.delete(key)),
      entries: () => data.entries(),
      keys: () => data.keys(),
    }
  }
  return { table, _tables: tables }
}

async function seeded({ consumerStatus = 'done', settings = { maxImpactAuto: 5 } } = {}) {
  const store = createStore(fakeDomain())
  await store.openProject({
    id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running', planVersion: 1, approvedPlanVersion: 1, settings,
  })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示', status: 'ready' })
  await store.putNode({ id: 'ph', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段', status: 'ready' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'ph', kind: 'task', cat: 'contract', name: '契约',
    status: 'done', scope: ['src/**'], acceptance: ['ok'], version: 2, frozenVersion: 1, freezeState: 'frozen',
  })
  await store.putNode({
    id: 't2', projectId: 'p1', parentId: 'ph', kind: 'task', cat: 'integration', name: '集成',
    status: consumerStatus, scope: ['src/integration/**'], acceptance: ['ok'],
  })
  await store.putEdge({ id: 'e:t2>t1', projectId: 'p1', from: 't2', to: 't1', type: 'consumes' })
  let proposalSeq = 0
  const proposalService = createProposalService({ store, now: () => 1_000_000, createProposalId: () => `prop-${(proposalSeq += 1)}` })
  const propagationService = createPropagationService({ store, now: () => 2_000_000 })
  return { store, proposalService, propagationService }
}

async function approved(proposalService, input) {
  const created = await proposalService.submit(input)
  await proposalService.decide({ proposalId: created.proposal.proposalId, action: 'approve' })
  return created.proposal
}

test('auto（spec）：patch 应用 + version+1 + 下游 done→stale；effect 幂等', async () => {
  const { store, proposalService, propagationService } = await seeded()
  const proposal = await approved(proposalService, {
    projectId: 'p1', nodeId: 't1', changeClass: 'spec', patch: { intent: '新意图' },
  })
  const result = await propagationService.execute({ proposalId: proposal.proposalId })
  assert.equal(result.ok, true)
  assert.equal(result.mode, 'auto')
  const node = store.getNode('p1', 't1')
  assert.equal(node.intent, '新意图')
  assert.equal(node.version, 3)
  assert.equal(store.getNode('p1', 't2').status, 'stale')
  assert.deepEqual(result.effect.markedStale, ['t2'])
  assert.ok(Number.isFinite(store.getProposal(proposal.proposalId).appliedAt))

  const again = await propagationService.execute({ proposalId: proposal.proposalId })
  assert.equal(again.already, true)
  assert.equal(store.getNode('p1', 't1').version, 3) // 不重复 bump
  assert.equal(store.listNodes('p1').filter((item) => item.kind === 'gate' && item.system === true).length, 0)
})

test('contract：human 门禁 → sys:gate + 下游 blocked(gate-pending) + pending/frozenVersion+1', async () => {
  const { store, proposalService, propagationService } = await seeded({ consumerStatus: 'ready' })
  const proposal = await approved(proposalService, {
    projectId: 'p1', nodeId: 't1', changeClass: 'contract', patch: { contract: 'v2' },
  })
  const result = await propagationService.execute({ proposalId: proposal.proposalId })
  assert.equal(result.ok, true)
  assert.equal(result.mode, 'human')
  assert.match(result.gateId, /^sys:gate-/)
  const gate = store.getNode('p1', result.gateId)
  assert.equal(gate.kind, 'gate')
  assert.equal(gate.status, 'awaiting-human')
  assert.equal(gate.system, true)
  const node = store.getNode('p1', 't1')
  assert.equal(node.freezeState, 'pending')
  assert.equal(node.frozenVersion, 2)
  assert.equal(store.getNode('p1', 't2').status, 'blocked')
  assert.equal(store.getNode('p1', 't2').blockedReason.code, 'gate-pending')
  assert.deepEqual(result.gated, ['t2'])

  // 幂等：重复执行不再创建门禁/不重复 block
  const again = await propagationService.execute({ proposalId: proposal.proposalId })
  assert.equal(again.already, true)
  assert.equal(store.listNodes('p1').filter((item) => item.id === result.gateId).length, 1)
})

test('running 下游不打断：影响面含 running → 人工门禁，running 记 deferred', async () => {
  const { store, proposalService, propagationService } = await seeded({ consumerStatus: 'running' })
  const runningProposal = await approved(proposalService, {
    projectId: 'p1', nodeId: 't1', changeClass: 'spec', patch: { intent: 'x' },
  })
  const result = await propagationService.execute({ proposalId: runningProposal.proposalId })
  assert.equal(result.mode, 'human')
  assert.ok(result.effect.reasons.includes('running-affected'))
  assert.deepEqual(result.effect.deferred, [{ nodeId: 't2', reason: 'running' }])
  assert.equal(store.getNode('p1', 't2').status, 'running')

  const queued = await seeded({ consumerStatus: 'queued', settings: { maxImpactAuto: 10 } })
  const queuedProposal = await approved(queued.proposalService, {
    projectId: 'p1', nodeId: 't1', changeClass: 'spec', patch: { intent: 'y' },
  })
  const queuedResult = await queued.propagationService.execute({ proposalId: queuedProposal.proposalId })
  assert.equal(queuedResult.mode, 'auto')
  assert.equal(queued.store.getNode('p1', 't2').status, 'stale')
})

test('structure 删减超阈值 → human 门禁；未批准提议不能传播', async () => {
  const { store, proposalService, propagationService } = await seeded({
    settings: { maxImpactAuto: 5, maxStructuralDeletes: 0 },
  })
  const proposal = await approved(proposalService, {
    projectId: 'p1', nodeId: 't1', changeClass: 'structure',
    patch: { deletes: ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'], intent: '结构变更' },
  })
  const result = await propagationService.execute({ proposalId: proposal.proposalId })
  assert.equal(result.mode, 'human')
  assert.ok(result.effect.reasons.includes('structural-deletes'))

  const pending = await proposalService.submit({
    projectId: 'p1', nodeId: 't1', changeClass: 'spec', patch: { intent: '未批准' },
  })
  const blocked = await propagationService.execute({ proposalId: pending.proposal.proposalId })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'invalid-status')
})

test('decideGate：批准 → 门禁 done + 分支解阻并 stale；驳回 → 门禁 cancelled、分支仍 blocked', async () => {
  const { store, proposalService, propagationService } = await seeded({ consumerStatus: 'ready' })
  const proposal = await approved(proposalService, {
    projectId: 'p1', nodeId: 't1', changeClass: 'contract', patch: { contract: 'v2' },
  })
  const executed = await propagationService.execute({ proposalId: proposal.proposalId })
  assert.equal(executed.mode, 'human')
  const gateId = executed.gateId

  const approvedGate = await propagationService.decideGate({ projectId: 'p1', gateId, action: 'approve' })
  assert.equal(approvedGate.ok, true)
  assert.equal(store.getNode('p1', gateId).status, 'done')
  assert.deepEqual(approvedGate.unblocked, ['t2'])
  assert.deepEqual(approvedGate.stale, ['t2'])
  assert.equal(store.getNode('p1', 't2').status, 'stale')
  const effect = store.getProposal(proposal.proposalId).effect
  assert.equal(effect.gateDecision.action, 'approved')

  // 第二个提议走驳回分支
  const second = await approved(proposalService, {
    projectId: 'p1', nodeId: 't1', changeClass: 'contract', patch: { contract: 'v3' },
  })
  const secondGate = await propagationService.execute({ proposalId: second.proposalId })
  assert.equal(secondGate.mode, 'human')
  const rejected = await propagationService.decideGate({ projectId: 'p1', gateId: secondGate.gateId, action: 'reject' })
  assert.equal(rejected.ok, true)
  assert.equal(rejected.rejected, true)
  assert.equal(store.getNode('p1', secondGate.gateId).status, 'cancelled')
  assert.equal(store.getProposal(second.proposalId).effect.gateDecision.action, 'rejected')
})

test('applyPatch 保留引擎字段：status/会话不被 patch 改写（不回落 draft）', async () => {
  const { store, proposalService, propagationService } = await seeded()
  await store.setNodeChat('p1', 't1', { chatSessionId: 'chat-1', chatParentSessionId: 'driver-1', chatSandboxPinned: true })
  const proposal = await approved(proposalService, {
    projectId: 'p1', nodeId: 't1', changeClass: 'structure', patch: { readOnly: false, status: 'failed' },
  })
  const result = await propagationService.execute({ proposalId: proposal.proposalId })
  assert.equal(result.mode, 'auto')
  const node = store.getNode('p1', 't1')
  assert.equal(node.status, 'done') // 保持原状态，不回落 draft，也不接受 patch.status
  assert.equal(node.readOnly, false)
  assert.equal(node.chatSessionId, 'chat-1')
  assert.equal(node.chatParentSessionId, 'driver-1')
  assert.equal(node.chatSandboxPinned, true)
})
