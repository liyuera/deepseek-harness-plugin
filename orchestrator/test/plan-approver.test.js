import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlanApprover } from '../src/host/plan-approver.js'

const DRIVER = { id: 'driver-1', session: { header: { cwd: '/tmp/p1' }, append() {} } }

function fakeStore({ nodes = null } = {}) {
  const project = {
    id: 'p1', name: '演示', cwd: '/tmp/p1', brief: '做一个功能',
    status: 'awaiting-approval', planVersion: 3, approvedPlanVersion: null,
    driverLease: { sessionId: 'driver-1', heartbeatAt: 1, expiresAt: 9e12 },
    settings: {},
    planApprovals: [],
  }
  const gate = {
    id: 'sys:plan-approval-v3', projectId: 'p1', kind: 'gate', system: true,
    status: 'awaiting-human', lastFail: '', chatSessionId: null,
  }
  const map = new Map([['sys:plan-approval-v3', gate]])
  const list = nodes ?? [
    { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示', order: 0 },
    { id: 'ph', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段', order: 1 },
    { id: 't1', projectId: 'p1', parentId: 'ph', kind: 'task', name: '任务', scope: ['src/**'], acceptance: ['ok'], order: 2 },
  ]
  return {
    project,
    gate,
    chats: [],
    getProject: () => project,
    listNodes: () => list,
    getNode: (projectId, nodeId) => map.get(nodeId),
    async putNode(node) { map.set(node.id, node); if (node.id === gate.id) Object.assign(gate, node); return { ok: true, node } },
    async setNodeChat(projectId, nodeId, chat) { this.chats.push({ projectId, nodeId, chat }); return { ok: true } },
    setProject(next) { Object.assign(project, next) },
  }
}

function fakePlanService({ passResult, rejectResult, finishResult, beginSubResult } = {}) {
  const calls = { pass: [], reject: [], beginFinal: [], finishFinal: [], beginSub: [], finishSub: [] }
  return {
    calls,
    async planSummary() { return { ok: true, summary: { planVersion: 3, nodeCount: 3 } } },
    async passApproval(input) {
      calls.pass.push(input)
      return passResult ?? { ok: true, pendingFinalReview: true, project: { id: 'p1', status: 'awaiting-final-review', planVersion: 3 } }
    },
    async rejectPlan(input) {
      calls.reject.push(input)
      return rejectResult ?? { ok: true, project: { id: 'p1', status: 'planning', planVersion: 3 } }
    },
    async beginFinalReview(input) {
      calls.beginFinal.push(input)
      return { ok: true, node: { id: 'sys:plan-final-review', status: 'running' } }
    },
    async finishFinalReview(input) {
      calls.finishFinal.push(input)
      return finishResult ?? {
        ok: true,
        approved: input.approved === true,
        project: { id: 'p1', status: input.approved === true ? 'running' : 'planning', planVersion: 3 },
      }
    },
    async beginSubApproval(input) {
      calls.beginSub.push(input)
      return beginSubResult ?? { ok: true, node: { id: 'sub-' + String(input.index) } }
    },
    async finishSubApproval(input) { calls.finishSub.push(input); return { ok: true } },
  }
}

function fakeSubagents(results, { agentOptions = true } = {}) {
  const created = []
  const queue = [...results]
  return {
    created,
    getProvider: () => ({ capabilities: { agentOptions } }),
    async startActivation(spec) {
      const next = queue.shift()
      if (next instanceof Error) throw next
      const id = 'child-' + String(created.length + 1)
      created.push({ id, spec })
      const result = typeof next === 'function' ? next({ id, spec }) : next
      return {
        childId: id,
        result: Promise.resolve(result),
        dispose: async () => {},
      }
    },
  }
}

function makeApprover({ store, planService, subagents } = {}) {
  return createPlanApprover({
    store: store ?? fakeStore(),
    planService: planService ?? fakePlanService(),
    subagents: subagents ?? fakeSubagents([{ structured: { approved: true, reason: '计划完整' } }]),
    agents: { get: (id) => (id === 'driver-1' ? DRIVER : undefined) },
    ensureDriver: async () => ({ ok: true, sessionId: 'driver-1' }),
    childWait: { attempts: 1, intervalMs: 0 },
    audit: { record: async () => {} },
  })
}

test('小计划：审批通过 → 派终审 → 终审通过；两个会话绑定到两个节点', async () => {
  const store = fakeStore()
  const planService = fakePlanService()
  const subagents = fakeSubagents([
    { structured: { approved: true, reason: '审批通过' } },
    { structured: { approved: true, reason: '终审通过' } },
  ])
  const approver = makeApprover({ store, planService, subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.approved, true)
  assert.equal(result.applied, true)
  assert.equal(result.review, 'final-review')
  assert.equal(planService.calls.pass.length, 1)
  assert.equal(planService.calls.pass[0].approverSessionId, 'child-1')
  assert.equal(planService.calls.beginFinal.length, 1)
  assert.equal(planService.calls.beginFinal[0].sessionId, 'child-2')
  assert.equal(planService.calls.finishFinal.length, 1)
  assert.equal(planService.calls.finishFinal[0].approved, true)
  assert.equal(planService.calls.finishFinal[0].sessionId, 'child-2')
  assert.equal(store.chats.length, 1)
  assert.equal(store.chats[0].nodeId, 'sys:plan-approval-v3')
  assert.equal(store.chats[0].chat.chatSessionId, 'child-1')
})

test('审批员驳回：rejectPlan，不派终审', async () => {
  const store = fakeStore()
  const planService = fakePlanService()
  const subagents = fakeSubagents([{ structured: { approved: false, reason: '缺少 checks' } }])
  const approver = makeApprover({ store, planService, subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.approved, false)
  assert.equal(result.applied, true)
  assert.equal(planService.calls.reject.length, 1)
  assert.match(planService.calls.reject[0].reason, /缺少 checks/)
  assert.equal(planService.calls.beginFinal.length, 0)
})

test('策略 needs-human：不自动驳回、不派终审；门禁 lastFail，statusOf 提示人工', async () => {
  const store = fakeStore()
  const planService = fakePlanService({
    passResult: { ok: false, code: 'needs-human', message: 'P-08 风险等级 critical' },
  })
  const subagents = fakeSubagents([{ structured: { approved: true, reason: '审批通过' } }])
  const approver = makeApprover({ store, planService, subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'needs-human')
  assert.equal(planService.calls.reject.length, 0)
  assert.equal(planService.calls.beginFinal.length, 0)
  assert.match(store.gate.lastFail, /策略要求人工审批/)
  const status = approver.statusOf('p1')
  assert.equal(status.inFlight, false)
  assert.equal(status.needsHuman.approval, true)
})

test('审批员不可用：换会话重试一次；两次都失败则停在等待态并写 lastFail', async () => {
  const store = fakeStore()
  const planService = fakePlanService()
  const subagents = fakeSubagents([new Error('boom-1'), new Error('boom-2')], { agentOptions: false })
  const approver = makeApprover({ store, planService, subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'approval-unavailable')
  assert.equal(subagents.created.length, 0)
  assert.match(store.gate.lastFail, /自动审批不可用/)
  const status = approver.statusOf('p1')
  assert.equal(status.needsHuman.approval, true)
  assert.equal(planService.calls.beginFinal.length, 0)
})

test('终审驳回：finishFinalReview(approved:false)，结果 approved=false、applied=true', async () => {
  const store = fakeStore()
  const planService = fakePlanService()
  const subagents = fakeSubagents([
    { structured: { approved: true, reason: '审批通过' } },
    { structured: { approved: false, reason: '终审发现遗漏' } },
  ])
  const approver = makeApprover({ store, planService, subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.approved, false)
  assert.equal(result.applied, true)
  assert.equal(result.reason, '终审发现遗漏')
  assert.equal(planService.calls.finishFinal[0].approved, false)
})

test('大计划：分片并行审 → 汇总 → 终审；子审批节点真实创建', async () => {
  const nodes = [
    { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示', order: 0 },
    { id: 'ph', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段', order: 1 },
  ]
  for (let index = 1; index <= 30; index += 1) {
    nodes.push({ id: 't' + String(index), projectId: 'p1', parentId: 'ph', kind: 'task', name: '任务' + String(index), scope: ['src/f' + String(index) + '.js'], acceptance: ['ok'], order: index + 1 })
  }
  const store = fakeStore({ nodes })
  const planService = fakePlanService()
  const subagents = fakeSubagents([
    { structured: { approved: true, reason: '分片 1 通过' } },
    { structured: { approved: true, reason: '分片 2 通过' } },
    { structured: { approved: true, reason: '汇总通过' } },
    { structured: { approved: true, reason: '终审通过' } },
  ])
  const approver = makeApprover({ store, planService, subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.approved, true)
  assert.deepEqual([...new Set(planService.calls.beginSub.map((item) => item.index))], [1, 2], '30 个叶子应切成 2 片')
  assert.equal(planService.calls.beginSub.filter((item) => typeof item.sessionId === 'string').length, 2, '每个分片会话要绑定一次')
  assert.equal(planService.calls.finishSub.length, 2)
  assert.equal(planService.calls.pass.length, 1)
  assert.equal(planService.calls.beginFinal.length, 1)
  assert.equal(subagents.created.length, 4, '2 分片 + 汇总 + 终审')
  assert.match(subagents.created[0].spec.label, /分片 1\/2/)
  assert.match(subagents.created[3].spec.label, /终审/)
  assert.equal(result.chunks.length, 2)
})

test('策略硬拒绝：自动驳回，不派终审', async () => {
  const store = fakeStore()
  const planService = fakePlanService({
    passResult: { ok: false, code: 'policy-reject', message: '策略拒绝计划：硬规则未通过' },
  })
  const subagents = fakeSubagents([{ structured: { approved: true, reason: '审批通过' } }])
  const approver = makeApprover({ store, planService, subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, true)
  assert.equal(result.approved, false)
  assert.equal(result.policyRejected, true)
  assert.equal(planService.calls.reject.length, 1)
  assert.equal(planService.calls.beginFinal.length, 0)
})

test('审批员不可用后 retryApproval：清 lastFail、重跑自动审批 → 终审', async () => {
  const store = fakeStore()
  const planService = fakePlanService()
  const broken = makeApprover({
    store,
    planService,
    subagents: fakeSubagents([new Error('boom-1'), new Error('boom-2')], { agentOptions: false }),
  })
  const first = await broken.reviewPlan({ projectId: 'p1' })
  assert.equal(first.ok, false)
  assert.match(store.gate.lastFail, /自动审批不可用/)

  const working = makeApprover({
    store,
    planService,
    subagents: fakeSubagents([
      { structured: { approved: true, reason: '重试通过' } },
      { structured: { approved: true, reason: '终审通过' } },
    ]),
  })
  const retried = await working.retryApproval({ projectId: 'p1' })
  assert.equal(retried.ok, true, JSON.stringify(retried))
  assert.equal(retried.applied, true)
  assert.equal(planService.calls.pass.length, 1)
  assert.equal(planService.calls.beginFinal.length, 1)
  assert.equal(store.gate.lastFail, '')
})
