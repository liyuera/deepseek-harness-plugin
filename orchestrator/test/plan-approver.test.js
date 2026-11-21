import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlanApprover } from '../src/host/plan-approver.js'

// ---------------------------------------------------------------------------
// P6-17 计划审批员：子代理审查计划 → 通过/驳回 + 理由 → 落 planService 决定；
// 审批员不可用/解析失败时保留人工审批。
// ---------------------------------------------------------------------------

const DRIVER = { id: 'driver-1' }

function fakeStore({ status = 'awaiting-approval', version = 3 } = {}) {
  const project = {
    id: 'p1', name: '演示', cwd: '/tmp/p1', brief: '做一个功能',
    status, planVersion: version, approvedPlanVersion: null,
    driverLease: { sessionId: 'driver-1', heartbeatAt: 1, expiresAt: 9e12 },
    settings: {},
  }
  return {
    project,
    chats: [],
    getProject: () => project,
    async setNodeChat(projectId, nodeId, chat) { this.chats.push({ projectId, nodeId, chat }); return { ok: true } },
    listNodes: () => [{ id: 't1', projectId: 'p1', kind: 'task', name: '任务', scope: ['src/**'], acceptance: ['ok'] }],
    setProject(next) { Object.assign(project, next) },
  }
}

function fakePlanService({ approveResult, rejectResult } = {}) {
  const calls = { approve: [], reject: [] }
  return {
    calls,
    async planSummary() { return { ok: true, summary: { planVersion: 3, nodeCount: 2, planNodeCount: 2 } } },
    async approvePlan(input) { calls.approve.push(input); return approveResult ?? { ok: true, project: { id: 'p1', status: 'running', planVersion: 3 } } },
    async rejectPlan(input) { calls.reject.push(input); return rejectResult ?? { ok: true, project: { id: 'p1', status: 'planning', planVersion: 3 } } },
  }
}

function fakeSubagents(result = { structured: { approved: true, reason: '计划完整' } }, opts = {}) {
  const created = []
  const disposed = []
  let rejects = null
  const subagents = {
    created,
    disposed,
    failWith(error) { rejects = error },
    async startActivation(spec) {
      if (opts.unsupportedSchema === true) {
        const error = new Error('outputSchema unsupported by provider')
        error.code = 'unsupported'
        throw error
      }
      created.push(spec)
      return {
        childId: 'child-1',
        result: rejects !== null ? Promise.reject(rejects) : Promise.resolve(result),
        dispose: async () => { disposed.push(true) },
      }
    },
  }
  return subagents
}

function makeApprover({ store, planService, subagents, agents, ...rest } = {}) {
  return createPlanApprover({
    store: store ?? fakeStore(),
    planService: planService ?? fakePlanService(),
    subagents: subagents ?? fakeSubagents(),
    agents: agents ?? { get: (id) => (id === 'driver-1' ? DRIVER : undefined) },
    childWait: { attempts: 1, intervalMs: 0 },
    ...rest,
  })
}

test('通过：结构化 approved=true → approvePlan(expectedVersion)，审批员会话绑定到门禁节点', async () => {
  const store = fakeStore()
  const planService = fakePlanService()
  const subagents = fakeSubagents({ structured: { approved: true, reason: ' 计划完整、依赖清晰 ' } })
  const approver = makeApprover({ store, planService, subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, true)
  assert.equal(result.approved, true)
  assert.equal(result.applied, true)
  assert.equal(result.reason, '计划完整、依赖清晰')
  assert.equal(planService.calls.approve.length, 1)
  assert.equal(planService.calls.approve[0].expectedVersion, 3)
  assert.match(planService.calls.approve[0].note, /agent-approver: 计划完整/)
  assert.equal(planService.calls.reject.length, 0)
  // P6-17：会话绑定到计划门禁节点（用户可查看思考过程），因此不释放
  assert.equal(subagents.disposed.length, 0)
  assert.equal(store.chats.length, 1)
  assert.equal(store.chats[0].nodeId, 'sys:plan-approval-v3')
  // 审批员拿到的是独立会话（parent=driver、cwd=项目目录、结构化输出 schema）
  assert.equal(subagents.created[0].parent, DRIVER)
  assert.equal(subagents.created[0].cwd, '/tmp/p1')
  assert.equal(subagents.created[0].delivery, 'caller')
  assert.equal(subagents.created[0].outputSchema.properties.approved.type, 'boolean')
})

test('驳回：approved=false → rejectPlan(带理由)，理由回传', async () => {
  const store = fakeStore()
  const planService = fakePlanService()
  const approver = makeApprover({
    store,
    planService,
    subagents: fakeSubagents({ structured: { approved: false, reason: '缺少测试任务' } }),
  })
  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, true)
  assert.equal(result.approved, false)
  assert.equal(planService.calls.reject.length, 1)
  assert.equal(planService.calls.reject[0].expectedVersion, 3)
  assert.equal(planService.calls.reject[0].reason, '缺少测试任务')
  assert.equal(planService.calls.approve.length, 0)
})

test('结构化缺失时从文本里解析 JSON 结论', async () => {
  const store = fakeStore()
  const planService = fakePlanService()
  const subagents = fakeSubagents({
    stopReason: 'completed',
    output: [{ type: 'text', text: '我审阅后：\n```json\n{"approved": false, "reason": "scope 太宽"}\n```' }],
  })
  const approver = makeApprover({ store, planService, subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, true)
  assert.equal(result.approved, false)
  assert.equal(planService.calls.reject[0].reason, 'scope 太宽')
})

test('输出无法解析 → approval-unparsed，保留人工审批（不写决定）', async () => {
  const store = fakeStore()
  const planService = fakePlanService()
  const approver = makeApprover({ store, planService, subagents: fakeSubagents({ output: [{ type: 'text', text: '看起来还行' }] }) })
  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'approval-unparsed')
  assert.equal(planService.calls.approve.length, 0)
  assert.equal(planService.calls.reject.length, 0)
})

test('驱动不可用 / 项目不在待审批 → 直接失败，不启动审批员', async () => {
  const planService = fakePlanService()
  const subagents = fakeSubagents()
  const noDriver = makeApprover({ store: fakeStore(), planService, subagents, agents: { get: () => undefined } })
  assert.equal((await noDriver.reviewPlan({ projectId: 'p1' })).code, 'driver-unavailable')
  assert.equal(subagents.created.length, 0)

  const running = makeApprover({ store: fakeStore({ status: 'running' }), planService, subagents })
  assert.equal((await running.reviewPlan({ projectId: 'p1' })).code, 'not-awaiting-approval')
  assert.equal(subagents.created.length, 0)
})

test('审批员启动失败 / 执行失败 / planService 写入失败 → 返回 code 且不留半成品', async () => {
  const unsupported = makeApprover({ subagents: fakeSubagents(undefined, { unsupportedSchema: true }) })
  const unsupportedResult = await unsupported.reviewPlan({ projectId: 'p1' })
  assert.equal(unsupportedResult.ok, false)
  assert.equal(unsupportedResult.code, 'approval-unavailable')

  const failing = fakeSubagents()
  failing.failWith(Object.assign(new Error('approver crashed'), { code: 'PROVIDER_ERROR' }))
  const crashed = makeApprover({ subagents: failing })
  const crashedResult = await crashed.reviewPlan({ projectId: 'p1' })
  assert.equal(crashedResult.code, 'approval-unavailable')

  const planService = fakePlanService({ approveResult: { ok: false, code: 'stale-plan', message: '计划版本已变化' } })
  const stale = makeApprover({ planService })
  const staleResult = await stale.reviewPlan({ projectId: 'p1' })
  assert.equal(staleResult.ok, false)
  assert.equal(staleResult.code, 'stale-plan')
  assert.equal(staleResult.approved, true, '结论仍然回传，便于上层说明')
})

test('没有 live driver 时用 ensureDriver 现建一个（新项目首次出计划也能自动审）', async () => {
  const store = fakeStore()
  store.project.driverLease = null
  const ensured = []
  const approver = makeApprover({
    store,
    subagents: fakeSubagents({ structured: { approved: true, reason: '可用' } }),
    agents: { get: (id) => (id === 'driver-1' ? DRIVER : undefined) },
    ensureDriver: async (cwd) => { ensured.push(cwd); return { ok: true, sessionId: 'driver-1' } },
  })
  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, true)
  assert.equal(result.approved, true)
  assert.deepEqual(ensured, ['/tmp/p1'])
})

test('ensureDriver 失败 → driver-unavailable，保留人工审批', async () => {
  const store = fakeStore()
  store.project.driverLease = null
  const approver = makeApprover({
    store,
    agents: { get: () => undefined },
    ensureDriver: async () => ({ ok: false, code: 'driver-unavailable' }),
  })
  assert.equal((await approver.reviewPlan({ projectId: 'p1' })).code, 'driver-unavailable')
})

test('审批员会话绑定到计划门禁节点（UI 可看到思考过程），并写审计（含 sessionId）', async () => {
  const store = fakeStore()
  const planService = fakePlanService()
  const audits = []
  const audited = createPlanApprover({
    store,
    planService,
    subagents: fakeSubagents({ structured: { approved: true, reason: '计划完整' } }),
    agents: (() => {
      const child = { id: 'child-1', session: { append() {} } }
      return { get: (id) => (id === 'driver-1' ? DRIVER : id === 'child-1' ? child : undefined) }
    })(),
    audit: { async record(entry) { audits.push(entry) } },
    childWait: { attempts: 2, intervalMs: 0 },
  })
  const result = await audited.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, true)
  assert.equal(result.sessionId, 'child-1')
  assert.equal(result.chatBound, true)
  assert.equal(store.chats.length, 1)
  assert.equal(store.chats[0].nodeId, `sys:plan-approval-v${store.project.planVersion}`)
  assert.equal(store.chats[0].chat.chatSessionId, 'child-1')
  assert.equal(store.chats[0].chat.chatParentSessionId, 'driver-1')
  // 审计：批准结论 + 会话 id + 理由
  const approveAudit = audits.find((entry) => entry.action === 'approval:plan:approve')
  assert.ok(approveAudit !== undefined, '必须有 approval:plan:approve 审计')
  assert.equal(approveAudit.actor.id, 'child-1')
  assert.equal(approveAudit.projectId, 'p1')
  assert.equal(approveAudit.target.nodeId, `sys:plan-approval-v${store.project.planVersion}`)
  assert.match(approveAudit.detail.reason, /计划完整/)
  assert.equal(approveAudit.detail.sessionId, 'child-1')
})

test('解析失败 → 释放会话 + 写 fallback 审计', async () => {
  const store = fakeStore()
  const audits = []
  const subagents = fakeSubagents({ output: [{ type: 'text', text: '看着还行' }] })
  const approver = createPlanApprover({
    store,
    planService: fakePlanService(),
    subagents,
    agents: { get: (id) => (id === 'driver-1' ? DRIVER : undefined) },
    audit: { async record(entry) { audits.push(entry) } },
    childWait: { attempts: 1, intervalMs: 0 },
  })
  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.code, 'approval-unparsed')
  assert.equal(subagents.disposed.length, 1)
  assert.equal(audits.at(-1).action, 'approval:plan:fallback')
})
