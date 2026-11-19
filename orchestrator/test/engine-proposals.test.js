import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createProposalService, PROPOSAL_SNOOZE_MS } from '../src/host/engine/proposals.js'
import { PROPOSAL_TTL_MS } from '../src/host/domain.js'

// ---------------------------------------------------------------------------
// P4-02 提议生命周期（spec §9.5）：pending 合并 / approve-reject(stale-view) /
// snooze(2h) / 24h expire / 终态有界保留。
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

async function seeded(options = {}) {
  const store = createStore(fakeDomain(), options)
  await store.openProject({
    id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running', planVersion: 2, approvedPlanVersion: 2, settings: {},
  })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示', status: 'ready' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'api', name: '登录',
    status: 'done', version: 3, scope: ['src/**'], acceptance: ['ok'],
  })
  return store
}

function serviceOf(store, { nowRef, ids } = {}) {
  let sequence = 0
  return createProposalService({
    store,
    now: () => nowRef.value,
    createProposalId: ids ?? (() => `prop-${(sequence += 1)}`),
  })
}

const proposalOf = (over = {}) => ({
  projectId: 'p1',
  nodeId: 't1',
  changeClass: 'contract',
  patch: { freezeState: 'pending' },
  rationale: '接口加字段',
  ...over,
})

test('submit：新提议 pending + 24h 过期 + base 版本；summarize 可读', async () => {
  const store = await seeded()
  const nowRef = { value: 1_000_000 }
  const service = serviceOf(store, { nowRef })
  const created = await service.submit(proposalOf())
  assert.equal(created.ok, true)
  assert.equal(created.merged, false)
  assert.equal(created.proposal.status, 'pending')
  assert.equal(created.proposal.baseNodeVersion, 3)
  assert.equal(created.proposal.basePlanVersion, 2)
  assert.equal(created.proposal.expiresAt, 1_000_000 + PROPOSAL_TTL_MS)

  const summary = service.summarize({ projectId: 'p1', nodeId: 't1' })
  assert.equal(summary.count, 1)
  assert.equal(summary.items[0].changeClass, 'contract')

  const unknownNode = await service.submit(proposalOf({ nodeId: 'nope' }))
  assert.equal(unknownNode.code, 'unknown-node')
  const badClass = await service.submit(proposalOf({ changeClass: 'wat' }))
  assert.equal(badClass.code, 'invalid-change-class')
})

test('submit：同 (node, changeClass) pending 合并为一条（proposalId/createdAt 保留）', async () => {
  const store = await seeded()
  const nowRef = { value: 1_000_000 }
  const service = serviceOf(store, { nowRef })
  const first = await service.submit(proposalOf({ patch: { frozenVersion: 1 } }))
  const second = await service.submit(proposalOf({ patch: { frozenVersion: 2 }, rationale: '改了' }))
  assert.equal(second.merged, true)
  assert.equal(second.proposal.proposalId, first.proposal.proposalId)
  assert.deepEqual(second.proposal.patch, { frozenVersion: 2 })
  assert.equal(store.listProposals('p1').length, 1)
})

test('decide：approve 命中 baseNodeVersion；stale-view；重复决策拒绝', async () => {
  const store = await seeded()
  const service = serviceOf(store, { nowRef: { value: 1_000_000 } })
  const created = await service.submit(proposalOf())

  const stale = await service.decide({ proposalId: created.proposal.proposalId, action: 'approve', expectedVersion: 2 })
  assert.equal(stale.ok, false)
  assert.equal(stale.code, 'stale-view')

  const approved = await service.decide({
    proposalId: created.proposal.proposalId, action: 'approve', expectedVersion: 3, by: 'user',
  })
  assert.equal(approved.ok, true)
  assert.equal(approved.proposal.status, 'approved')
  assert.equal(approved.proposal.decidedBy, 'user')

  const again = await service.decide({ proposalId: created.proposal.proposalId, action: 'approve' })
  assert.equal(again.code, 'invalid-status')
})

test('decide reject：拒绝理由落 decisionNote', async () => {
  const store = await seeded()
  const service = serviceOf(store, { nowRef: { value: 1_000_000 } })
  const created = await service.submit(proposalOf())
  const rejected = await service.decide({
    proposalId: created.proposal.proposalId, action: 'reject', reason: '契约未评审',
  })
  assert.equal(rejected.ok, true)
  assert.equal(rejected.proposal.status, 'rejected')
  assert.equal(rejected.proposal.decisionNote, '契约未评审')
})

test('snooze：2h 后唤醒；snoozed 仍计入未决摘要', async () => {
  const store = await seeded()
  const nowRef = { value: 1_000_000 }
  const service = serviceOf(store, { nowRef })
  const created = await service.submit(proposalOf())
  const snoozed = await service.snooze({ proposalId: created.proposal.proposalId })
  assert.equal(snoozed.ok, true)
  assert.equal(snoozed.proposal.status, 'snoozed')
  assert.equal(snoozed.proposal.snoozedUntil, 1_000_000 + PROPOSAL_SNOOZE_MS)
  assert.equal(service.summarize({ projectId: 'p1' }).count, 1)

  // 未到点不唤醒
  const early = await service.wakeSnoozed({ projectId: 'p1' })
  assert.deepEqual(early.woken, [])
  // 到点唤醒回 pending
  nowRef.value += PROPOSAL_SNOOZE_MS
  const woken = await service.wakeSnoozed({ projectId: 'p1' })
  assert.deepEqual(woken.woken, [created.proposal.proposalId])
  assert.equal(store.getProposal(created.proposal.proposalId).status, 'pending')
})

test('expire：超 24h pending → expired，摘要清空', async () => {
  const store = await seeded()
  const nowRef = { value: 1_000_000 }
  const service = serviceOf(store, { nowRef })
  const created = await service.submit(proposalOf())
  const early = await service.expire({ projectId: 'p1' })
  assert.deepEqual(early.expired, [])
  nowRef.value += PROPOSAL_TTL_MS
  const expired = await service.expire({ projectId: 'p1' })
  assert.deepEqual(expired.expired, [created.proposal.proposalId])
  assert.equal(store.getProposal(created.proposal.proposalId).status, 'expired')
  assert.equal(service.summarize({ projectId: 'p1' }).count, 0)
})

test('终态有界保留：terminal 保留 N 条，pending 不淘汰', async () => {
  const store = await seeded({ proposalTerminalKeep: 2 })
  const service = serviceOf(store, { nowRef: { value: 1_000_000 } })
  const classes = ['contract', 'scope', 'structure']
  for (const changeClass of classes) {
    const created = await service.submit(proposalOf({ changeClass }))
    await service.decide({ proposalId: created.proposal.proposalId, action: 'approve' })
  }
  const approved = store.listProposals('p1').filter((proposal) => proposal.status === 'approved')
  assert.equal(approved.length, 2)

  await service.submit(proposalOf({ changeClass: 'contract', patch: { frozenVersion: 9 } }))
  const pending = store.listProposals('p1').filter((proposal) => proposal.status === 'pending')
  assert.equal(pending.length, 1)
  assert.equal(store.health().proposals, 3)
})
