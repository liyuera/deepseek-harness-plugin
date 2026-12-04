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
  // max 档推理会把 180s 烧在逐条穷举上（实测 128k 字符还没出结论）；审批用 low 档。
  assert.deepEqual(subagents.created[0].agentOptions, { reasoningEffort: 'low' })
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
  // 驳回也要带审批员会话（决策里 approver.kind='agent'），门禁「对话」才找得回审批现场。
  assert.equal(planService.calls.reject[0].by, 'agent')
  assert.equal(planService.calls.reject[0].approverSessionId, 'child-1')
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

// ---------------------------------------------------------------------------
// 双人独立复核：high 风险（仅 P-08）→ 再派一名独立审批员；critical/驳回/不可用 → 人工。
// ---------------------------------------------------------------------------

function sequencedPlanService(results) {
  const calls = { approve: [], reject: [], finalReview: [] }
  return {
    calls,
    async planSummary() { return { ok: true, summary: { planVersion: 3, nodeCount: 2, planNodeCount: 2 } } },
    async approvePlan(input) {
      calls.approve.push(input)
      return results[Math.min(calls.approve.length - 1, results.length - 1)]
    },
    async rejectPlan(input) { calls.reject.push(input); return { ok: true, project: { id: 'p1', status: 'planning' } } },
    async beginFinalReview(input) { calls.finalReview.push({ kind: 'begin', ...input }); return { ok: true } },
    async finishFinalReview(input) { calls.finalReview.push({ kind: 'finish', ...input }); return { ok: true } },
  }
}

function sequentialSubagents(decisions) {
  const created = []
  return {
    created,
    async startActivation(spec) {
      created.push(spec)
      const decision = decisions[Math.min(created.length - 1, decisions.length - 1)]
      return {
        childId: `child-${created.length}`,
        result: Promise.resolve({ structured: decision }),
        dispose: async () => {},
      }
    },
  }
}

const ESCALATION = { riskOnly: true, riskClass: 'high', reasons: ['P-08 风险等级 high：destructive'] }

test('双人复核：high 风险 → 第二名独立审批员通过 → 用两名 approver 再次 approvePlan', async () => {
  const store = fakeStore()
  const planService = sequencedPlanService([
    { ok: false, code: 'needs-human', message: '策略判定需人工审批', escalation: ESCALATION },
    { ok: true, project: { id: 'p1', status: 'running', planVersion: 3 }, approvedPlanVersion: 3 },
  ])
  const subagents = sequentialSubagents([
    { approved: true, reason: '计划完整' },
    { approved: true, reason: '复核后可接受' },
  ])
  const approver = makeApprover({ store, planService, subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })

  assert.equal(result.ok, true)
  assert.equal(result.review, 'two-agent')
  assert.equal(result.secondSessionId, 'child-2')
  assert.equal(planService.calls.approve.length, 2)
  assert.equal(planService.calls.approve[1].secondApproverSessionId, 'child-2')
  assert.equal(planService.calls.approve[1].approverSessionId, 'child-1')
  assert.equal(subagents.created.length, 2)
  assert.match(subagents.created[1].label, /复核/)
  assert.match(subagents.created[1].prompt[0].text, /复核原因/)
  assert.match(subagents.created[1].prompt[0].text, /P-08/)
  // 终审是兄弟门禁节点：开审时派节点（绑定复核会话），结束时收尾。
  const begin = planService.calls.finalReview.find(entry => entry.kind === 'begin')
  const finish = planService.calls.finalReview.find(entry => entry.kind === 'finish')
  assert.equal(begin.sessionId, 'child-2', '终审节点要绑定复核审批员的会话')
  assert.equal(begin.parentSessionId, 'driver-1')
  assert.equal(finish.approved, true)
  // 第二名复核看的东西更多，保留 high 档；第一名仍是 low。
  assert.deepEqual(subagents.created[0].agentOptions, { reasoningEffort: 'low' })
  assert.deepEqual(subagents.created[1].agentOptions, { reasoningEffort: 'high' })
})

test('双人复核：critical 风险不再派第二名审批员，保留人工审批', async () => {
  const store = fakeStore()
  const planService = sequencedPlanService([
    { ok: false, code: 'needs-human', message: '策略判定需人工审批', escalation: { ...ESCALATION, riskClass: 'critical' } },
  ])
  const subagents = sequentialSubagents([{ approved: true, reason: '计划完整' }])
  const approver = makeApprover({ store, planService, subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'needs-human')
  assert.equal(subagents.created.length, 1, 'critical 不应启动复核审批员')
  assert.equal(planService.calls.approve.length, 1)
})

test('双人复核：复核审批员驳回 → 保留人工审批，不再调用 approvePlan', async () => {
  const store = fakeStore()
  const planService = sequencedPlanService([
    { ok: false, code: 'needs-human', message: '策略判定需人工审批', escalation: ESCALATION },
  ])
  const subagents = sequentialSubagents([
    { approved: true, reason: '计划完整' },
    { approved: false, reason: '风险范围过大' },
  ])
  const approver = makeApprover({ store, planService, subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'needs-human')
  assert.match(result.message ?? '', /复核审批员未通过/)
  assert.equal(planService.calls.approve.length, 1, '复核驳回后不得自动批准')
})

test('双人复核：复核审批员不可用 → 保留人工审批', async () => {
  const store = fakeStore()
  const planService = sequencedPlanService([
    { ok: false, code: 'needs-human', message: '策略判定需人工审批', escalation: ESCALATION },
  ])
  const subagents = {
    created: [],
    async startActivation(spec) {
      this.created.push(spec)
      if (this.created.length === 1) {
        return { childId: 'child-1', result: Promise.resolve({ structured: { approved: true, reason: '计划完整' } }), dispose: async () => {} }
      }
      throw new Error('capacity')
    },
  }
  const approver = makeApprover({ store, planService, subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'needs-human')
  assert.match(result.message ?? '', /复核审批员不可用/)
})

// ---------------------------------------------------------------------------
// 审批进行中状态（P6-17+）：门禁在审批员出结论前仍是 awaiting-human，UI 靠
// `statusOf()` 显示「自动审批中」；超时必须真兜底（曾经 signal 失效，一卡 6 分钟）。
// ---------------------------------------------------------------------------

/** 可控的审批员子会话：先挂起，测试再决定结论。 */
function deferredSubagents() {
  const created = []
  const disposed = []
  let settle = null
  return {
    created,
    disposed,
    async startActivation(spec) {
      created.push(spec)
      const result = new Promise((resolve) => { settle = resolve })
      return { childId: 'child-live', result, dispose: async () => { disposed.push(true) } }
    },
    finish(value) { settle(value) },
  }
}

test('statusOf：审批员在审 → inFlight（带会话/版本/耗时），结论落库后自动清空', async () => {
  const subagents = deferredSubagents()
  const approver = makeApprover({ subagents })
  const pending = approver.reviewPlan({ projectId: 'p1' })
  await new Promise((resolve) => setTimeout(resolve, 10))

  const live = approver.statusOf('p1')
  assert.equal(live.inFlight, true)
  assert.equal(live.planVersion, 3)
  assert.equal(live.sessionId, 'child-live')
  assert.equal(live.label, 'Lattice 计划审批员')
  assert.equal(typeof live.elapsedMs, 'number')
  // 别的项目不受影响
  assert.equal(approver.statusOf('p2').inFlight, false)

  subagents.finish({ structured: { approved: true, reason: '计划完整' } })
  const result = await pending
  assert.equal(result.ok, true)
  assert.deepEqual(approver.statusOf('p1'), {
    inFlight: false, planVersion: null, sessionId: null, startedAt: null, label: null, elapsedMs: 0,
  })
})

test('超时：审批员长时间不出结论 → approval-timeout + 释放会话 + fallback 审计 + 门禁写明原因', async () => {
  const subagents = deferredSubagents()
  const audits = []
  const planService = fakePlanService()
  const base = fakeStore()
  const gate = { id: 'sys:plan-approval-v3', projectId: 'p1', kind: 'gate', name: '计划审批 v3', status: 'awaiting-human', lastFail: '', updatedAt: 1 }
  const store = { ...base, getNode: () => gate, putNode: async (node) => { Object.assign(gate, node); return { ok: true } } }
  const approver = makeApprover({
    store,
    subagents,
    planService,
    timeoutMs: 40,
    audit: { record: async (entry) => { audits.push(entry) } },
  })
  const startedAt = Date.now()
  const result = await approver.reviewPlan({ projectId: 'p1' })
  const elapsed = Date.now() - startedAt

  assert.equal(result.ok, false)
  assert.equal(result.code, 'approval-timeout')
  assert.match(result.message ?? '', /转人工审批/)
  assert.ok(elapsed < 2000, `应在超时附近返回（实际 ${String(elapsed)}ms）`)
  assert.equal(subagents.disposed.length, 1, '超时后释放审批员会话')
  assert.equal(approver.statusOf('p1').inFlight, false, '超时后清空 inFlight')
  assert.equal(planService.calls.approve.length + planService.calls.reject.length, 0, '超时不得落任何审批决定')
  assert.equal(audits.length, 1)
  assert.equal(audits[0].action, 'approval:plan:fallback')
  assert.equal(audits[0].result.code, 'approval-timeout')
  // 超时也要能解释「为什么这次没自动通过」：否则门禁只剩 awaiting-human。
  assert.match(gate.lastFail, /^自动审批未通过：审批员 .*未给出结论/)
})

test('转人工：把「为什么等你」写到门禁 lastFail，重启后详情仍能解释', async () => {
  const base = fakeStore()
  const gate = { id: 'sys:plan-approval-v3', projectId: 'p1', kind: 'gate', name: '计划审批 v3', status: 'awaiting-human', lastFail: '', updatedAt: 1 }
  const store = {
    ...base,
    getNode: () => gate,
    putNode: async (node) => { Object.assign(gate, node); return { ok: true } },
  }
  const planService = fakePlanService({
    approveResult: {
      ok: false,
      code: 'needs-human',
      message: '策略判定需人工审批：P-08 风险等级 high（permission,security）',
      escalation: { riskOnly: false, riskClass: 'high', reasons: ['P-08'] },
    },
  })
  const approver = makeApprover({ store, planService })
  const result = await approver.reviewPlan({ projectId: 'p1' })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'needs-human')
  assert.match(gate.lastFail, /^自动审批未通过：策略判定需人工审批/)
  assert.equal(gate.status, 'awaiting-human')
  // 只写一次：已经有 lastFail 时不再覆盖（避免把人工备注冲掉）。
  await approver.reviewPlan({ projectId: 'p1' })
  assert.match(gate.lastFail, /^自动审批未通过：策略判定需人工审批/)
})

test('provider 声明不支持 agentOptions 时不传（避免把审批直接打成 fallback）', async () => {
  const subagents = fakeSubagents()
  subagents.getProvider = () => ({ name: 'spawn', capabilities: { agentOptions: false } })
  const approver = makeApprover({ subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })

  assert.equal(result.ok, true)
  assert.equal(subagents.created[0].agentOptions, undefined)
})

test('provider 拒收 agentOptions → 去掉选项重试一次仍能审批', async () => {
  const created = []
  const subagents = {
    async startActivation(spec) {
      created.push(spec)
      if (spec.agentOptions !== undefined) {
        const error = new Error('agentOptions unsupported by provider')
        error.code = 'UNSUPPORTED_CAPABILITY'
        throw error
      }
      return { childId: 'child-1', result: Promise.resolve({ structured: { approved: true, reason: '计划完整' } }), dispose: async () => {} }
    },
  }
  const approver = makeApprover({ subagents })
  const result = await approver.reviewPlan({ projectId: 'p1' })

  assert.equal(result.ok, true)
  assert.equal(created.length, 2, '先带选项、失败后无选项重试')
  assert.deepEqual(created[0].agentOptions, { reasoningEffort: 'low' })
  assert.equal(created[1].agentOptions, undefined)
})
