import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRouteHandlers } from '../src/host/routes.js'
import { createStore } from '../src/host/store.js'
import { createProposalService } from '../src/host/engine/proposals.js'
import { createPropagationService } from '../src/host/engine/propagation.js'

// ---------------------------------------------------------------------------
// P4-03：GET /impact（影响卡数据面）与 POST /proposal（approve/reject/snooze）。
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

const readJson = async (response) => response.json()

async function seeded() {
  const store = createStore(fakeDomain())
  await store.openProject({
    id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running', planVersion: 1, approvedPlanVersion: 1, settings: {},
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
  return { store, proposalService }
}

test('GET /impact：影响面 + 待确认提议；缺参/未知节点静态错误', async () => {
  const { store, proposalService } = await seeded()
  const handlers = makeRouteHandlers({ store, proposalService })
  const response = await handlers.impact({
    url: new URL('http://local/api/orchestrator/impact?projectId=p1&nodeId=t1&changeClass=contract'),
  })
  assert.equal(response.status, 200)
  const body = await readJson(response)
  assert.equal(body.ok, true)
  assert.equal(body.data.changeClass, 'contract')
  assert.equal(body.data.impactCount, 1)
  assert.equal(body.data.nodes.some((item) => item.nodeId === 't2'), true)
  assert.equal(body.data.mode, 'human')
  assert.equal(body.data.pending.count, 0)

  const missing = await handlers.impact({ url: new URL('http://local/api/orchestrator/impact?projectId=p1') })
  assert.equal(missing.status, 400)
  const unknown = await handlers.impact({ url: new URL('http://local/api/orchestrator/impact?projectId=p1&nodeId=nope') })
  assert.equal(unknown.status, 404)
})

test('POST /proposal：approve/reject/snooze + stale-view/unknown/invalid 静态映射', async () => {
  const { store, proposalService } = await seeded()
  const handlers = makeRouteHandlers({ store, proposalService })
  const created = await proposalService.submit({
    projectId: 'p1', nodeId: 't1', changeClass: 'contract', patch: { freezeState: 'pending' }, rationale: '加字段',
  })
  const proposalId = created.proposal.proposalId

  const stale = await handlers.proposal({
    body: { action: 'approve', proposalId, expectedVersion: 1 },
  })
  assert.equal(stale.status, 409)
  assert.equal((await readJson(stale)).code, 'stale-view')

  const approved = await handlers.proposal({
    body: { action: 'approve', proposalId, expectedVersion: 2 },
  })
  assert.equal(approved.status, 200)
  assert.equal((await readJson(approved)).data.proposal.status, 'approved')

  const again = await handlers.proposal({ body: { action: 'approve', proposalId } })
  assert.equal(again.status, 409)

  const missing = await handlers.proposal({ body: { action: 'approve', proposalId: 'nope' } })
  assert.equal(missing.status, 404)
  const badAction = await handlers.proposal({ body: { action: 'explode', proposalId } })
  assert.equal(badAction.status, 400)
  const noService = makeRouteHandlers({ store })
  const unavailable = await noService.proposal({ body: { action: 'approve', proposalId } })
  assert.equal(unavailable.status, 503)
})

test('POST /proposal：reject 保留理由；snooze 可带 until', async () => {
  const { store, proposalService } = await seeded()
  const handlers = makeRouteHandlers({ store, proposalService })
  const a = await proposalService.submit({ projectId: 'p1', nodeId: 't1', changeClass: 'spec', patch: { intent: 'x' } })
  const rejected = await handlers.proposal({ body: { action: 'reject', proposalId: a.proposal.proposalId, reason: '不需要' } })
  assert.equal(rejected.status, 200)
  const rejectedBody = await readJson(rejected)
  assert.equal(rejectedBody.data.proposal.status, 'rejected')
  assert.equal(rejectedBody.data.proposal.decisionNote, '不需要')

  const b = await proposalService.submit({ projectId: 'p1', nodeId: 't1', changeClass: 'scope', patch: { scope: ['src/**'] } })
  const snoozed = await handlers.proposal({ body: { action: 'snooze', proposalId: b.proposal.proposalId, until: 2_000_000 } })
  assert.equal(snoozed.status, 200)
  assert.equal((await readJson(snoozed)).data.proposal.snoozedUntil, 2_000_000)
})

test('POST /proposal approve：批准后执行传播（auto）并返回 propagation', async () => {
  const { store, proposalService } = await seeded()
  const propagationService = createPropagationService({ store, now: () => 2_000_000 })
  const handlers = makeRouteHandlers({ store, proposalService, propagationService })
  const created = await proposalService.submit({
    projectId: 'p1', nodeId: 't1', changeClass: 'spec', patch: { intent: '新意图' }, rationale: '调整规格',
  })
  const response = await handlers.proposal({
    body: { action: 'approve', proposalId: created.proposal.proposalId, expectedVersion: 2 },
  })
  assert.equal(response.status, 200)
  const body = await readJson(response)
  assert.equal(body.data.propagation.mode, 'auto')
  assert.equal(store.getNode('p1', 't1').intent, '新意图')
  assert.equal(store.getNode('p1', 't2').status, 'stale')
})

test('POST /gate：批准门禁 → 分支 stale、门禁 done；state 返回待确认提议', async () => {
  const { store, proposalService } = await seeded()
  const propagationService = createPropagationService({ store, now: () => 2_000_000 })
  const handlers = makeRouteHandlers({ store, proposalService, propagationService, gateService: propagationService })

  const created = await proposalService.submit({
    projectId: 'p1', nodeId: 't1', changeClass: 'contract', patch: { contract: 'v2' }, rationale: '契约变更',
  })
  const approved = await handlers.proposal({
    body: { action: 'approve', proposalId: created.proposal.proposalId, expectedVersion: 2 },
  })
  const approvedBody = await readJson(approved)
  assert.equal(approvedBody.data.propagation.mode, 'human')
  const gateId = approvedBody.data.propagation.gateId

  const gateResponse = await handlers.gate({ body: { action: 'approve', projectId: 'p1', gateId } })
  assert.equal(gateResponse.status, 200)
  assert.equal(store.getNode('p1', gateId).status, 'done')
  assert.equal(store.getNode('p1', 't2').status, 'stale')

  // state 里的待确认提议
  const pending = await proposalService.submit({
    projectId: 'p1', nodeId: 't2', changeClass: 'spec', patch: { intent: '调整' },
  })
  const state = await handlers.state({ url: new URL('http://local/api/orchestrator/state?projectId=p1') })
  const stateBody = await readJson(state)
  assert.equal(stateBody.data.proposals.count, 1)
  assert.equal(stateBody.data.proposals.pending[0].proposalId, pending.proposal.proposalId)

  const badGate = await handlers.gate({ body: { action: 'approve', projectId: 'p1', gateId: 'nope' } })
  assert.equal(badGate.status, 404)
  const badAction = await handlers.gate({ body: { action: 'explode', projectId: 'p1', gateId } })
  assert.equal(badAction.status, 400)
})


test('POST /retry：blocked → ready；非 blocked 409；未知节点 404', async () => {
  const { store } = await seeded()
  const handlers = makeRouteHandlers({ store })
  // 先把 t2 置 blocked
  await store.transition('p1', 't2', { to: 'queued', event: 'dispatch' })
  await store.transition('p1', 't2', { to: 'running', event: 'start' })
  await store.transition('p1', 't2', { to: 'blocked', event: 'block', reason: { code: 'interrupted', message: 'x' } })
  const retried = await handlers.retry({ body: { projectId: 'p1', nodeId: 't2' } })
  assert.equal(retried.status, 200)
  assert.equal(store.getNode('p1', 't2').status, 'ready')
  const again = await handlers.retry({ body: { projectId: 'p1', nodeId: 't2' } })
  assert.equal(again.status, 409)
  const missing = await handlers.retry({ body: { projectId: 'p1', nodeId: 'nope' } })
  assert.equal(missing.status, 404)
})


test('POST /project delete：级联删除项目并返回 removed 统计', async () => {
  const { store } = await seeded()
  const handlers = makeRouteHandlers({ store })
  assert.ok(store.getProject('p1'))
  const deleted = await handlers.project({ body: { action: 'delete', projectId: 'p1' } })
  assert.equal(deleted.status, 200)
  const body = await readJson(deleted)
  assert.equal(body.ok, true)
  assert.equal(body.data.projectId, 'p1')
  assert.ok(body.data.removed.nodes >= 3)
  assert.equal(store.getProject('p1'), undefined)
  const again = await handlers.project({ body: { action: 'delete', projectId: 'p1' } })
  assert.equal(again.status, 404)
})
