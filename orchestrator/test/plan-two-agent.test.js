/**
 * 计划审批：agent 审批员 + 策略升级时的「双人独立复核」。
 *
 * 生产事故：审批员已通过，但 P-08 把 high 风险升级为 needs-human，审批员的通过
 * 不落库，用户仍被要求手动点批准。现在的语义：
 *   - 只有「唯一软失败是 P-08 且 high」才允许第二名独立 agent 审批员复核，
 *     两票通过后自动生效（决策里记录两名 approver）；
 *   - critical、其它软失败、两名审批员是同一会话 → 仍转人工。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createPlanService } from '../src/host/plan.js'

function fakeDomain() {
  const tables = new Map()
  return {
    table: (name) => {
      if (!tables.has(name)) tables.set(name, new Map())
      const data = tables.get(name)
      return {
        get: (key) => data.get(key),
        put: (key, value) => data.set(key, value),
        delete: (key) => data.delete(key),
        entries: () => [...data.entries()],
        keys: () => [...data.keys()],
      }
    },
  }
}

const project = { id: 'p1', name: '会员中心', cwd: '/tmp/demo' }

/** 单个写任务；intent 用来命中策略的风险标签。 */
function planWithIntent(intent) {
  return {
    mode: 'merge',
    project: { brief: '会员体系二期' },
    nodes: [
      { id: 'root', parent: null, kind: 'project', title: '会员中心' },
      { id: 'phase-1', parent: 'root', kind: 'phase', title: '阶段 1' },
      {
        id: 't1', parent: 'phase-1', kind: 'task', cat: 'api', title: '会员资料接口',
        intent, acceptance: ['单测通过'], scope: ['src/server/member/**'],
      },
    ],
    edges: [],
  }
}

async function harness(intent) {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  const service = createPlanService({ store })
  const submitted = await service.submitPlan({ projectId: project.id, input: planWithIntent(intent) })
  assert.equal(submitted.ok, true, JSON.stringify(submitted))
  return { store, service }
}

test('high 风险（仅 P-08）：第一名 agent 审批员 → needs-human，带 escalation 元数据', async () => {
  const { service } = await harness('删除旧接口并重写实现')
  const first = await service.approvePlan({ projectId: 'p1', expectedVersion: 1, by: 'agent', approverSessionId: 'reviewer-a' })
  assert.equal(first.ok, false)
  assert.equal(first.code, 'needs-human')
  assert.equal(first.escalation.riskOnly, true)
  assert.equal(first.escalation.riskClass, 'high')
})

test('high 风险（仅 P-08）：第二名独立 agent 审批员通过 → 自动生效，决策记录两人', async () => {
  const { store, service } = await harness('删除旧接口并重写实现')
  const applied = await service.approvePlan({
    projectId: 'p1',
    expectedVersion: 1,
    by: 'agent',
    approverSessionId: 'reviewer-a',
    secondApproverSessionId: 'reviewer-b',
  })
  assert.equal(applied.ok, true, JSON.stringify(applied))
  assert.equal(applied.project.status, 'running')
  assert.equal(applied.project.approvedPlanVersion, 1)
  assert.equal(applied.project.planApprovals.at(-1).review, 'two-agent')
  assert.deepEqual(applied.project.planApprovals.at(-1).approvers, ['reviewer-a', 'reviewer-b'])
  assert.equal(applied.decision.requiredApprovals, 2)
  assert.deepEqual(applied.decision.approvals.map((entry) => entry.approverId), ['reviewer-a', 'reviewer-b'])

  const gate = store.getNode('p1', 'sys:plan-approval-v1')
  assert.equal(gate.status, 'done')
})

test('同一名审批员重复充当复核者不计入双人复核 → 仍 needs-human', async () => {
  const { service } = await harness('删除旧接口并重写实现')
  const applied = await service.approvePlan({
    projectId: 'p1',
    expectedVersion: 1,
    by: 'agent',
    approverSessionId: 'reviewer-a',
    secondApproverSessionId: 'reviewer-a',
  })
  assert.equal(applied.ok, false)
  assert.equal(applied.code, 'needs-human')
})

test('critical 风险：即使给第二名 agent 审批员也转人工', async () => {
  const { service } = await harness('读取 .env 中的 private key 并轮换')
  const applied = await service.approvePlan({
    projectId: 'p1',
    expectedVersion: 1,
    by: 'agent',
    approverSessionId: 'reviewer-a',
    secondApproverSessionId: 'reviewer-b',
  })
  assert.equal(applied.ok, false)
  assert.equal(applied.code, 'needs-human')
  assert.equal(applied.escalation.riskClass, 'critical')
})

test('人工审批（by=user/human）不受风险升级限制', async () => {
  const { service } = await harness('删除旧接口并重写实现')
  const applied = await service.approvePlan({ projectId: 'p1', expectedVersion: 1 })
  assert.equal(applied.ok, true)
  assert.equal(applied.project.status, 'running')
})

test('双人复核：第二名审批员驳回 → 转人工（不抛异常），复核理由写进门禁 lastFail', async () => {
  const { store, service } = await harness('删除旧接口并重写实现')
  const { createPlanApprover } = await import('../src/host/plan-approver.js')
  const reviewerResults = [
    { structured: { approved: true, reason: '计划完整、依赖清晰' } },
    { structured: { approved: false, reason: '34 个叶子节点的 checks 全为空，合入门禁会直接判通过' } },
  ]
  const subagents = {
    starts: 0,
    async startActivation() {
      const index = this.starts
      this.starts += 1
      return { childId: `child-${index}`, result: Promise.resolve(reviewerResults[index]), dispose: async () => {} }
    },
  }
  const audits = []
  const approver = createPlanApprover({
    store,
    planService: service,
    subagents,
    agents: { get: (id) => (id === 'driver-1' ? { id: 'driver-1' } : undefined) },
    ensureDriver: async () => ({ ok: true, sessionId: 'driver-1' }),
    childWait: { attempts: 1, intervalMs: 0 },
    audit: { record: async (entry) => { audits.push(entry) } },
  })

  const result = await approver.reviewPlan({ projectId: 'p1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'needs-human')
  assert.match(result.message ?? '', /复核/)
  assert.equal(subagents.starts, 2, '第一名通过后要派第二名独立审批员')
  const gate = store.getNode('p1', 'sys:plan-approval-v1')
  assert.equal(gate.status, 'awaiting-human')
  assert.match(gate.lastFail, /叶子节点的 checks 全为空/, '复核理由要落在门禁上（重启后仍可解释）')
  assert.equal(store.getProject('p1').status, 'awaiting-approval')
  assert.equal(store.getProject('p1').planApprovals.length, 0, '复核驳回不得落批准记录')
  assert.equal(audits.length, 1)
  assert.equal(audits[0].result.ok, false)
})

test('planSummary 暴露风险明细：标签语义 + 命中节点 + 影响面 + 兜底水平（人工审批的依据）', async () => {
  const { service } = await harness('删除旧接口并重写实现')
  const summary = await service.planSummary('p1')
  assert.equal(summary.ok, true)
  const risk = summary.summary.risk
  assert.equal(risk.class, 'high')
  assert.ok(risk.tags.includes('destructive'), `风险标签应含 destructive：${JSON.stringify(risk.tags)}`)
  // 标签语义：为什么会升级 + 人工该核验什么（通用文案，不针对某个项目）
  const meta = risk.tagMeta.find((item) => item.tag === 'destructive')
  assert.ok(meta !== undefined, '缺标签语义')
  assert.ok(meta.why.length > 0, '标签缺少「会出什么事」说明')
  assert.ok(Array.isArray(meta.verify) && meta.verify.length > 0, '标签缺少人工核验清单')
  // 逐条命中：节点 + 命中原文 + 实际写入面 + 上下游影响 + 兜底水平
  assert.ok(Array.isArray(risk.reasons) && risk.reasons.length > 0, '缺风险命中明细')
  const hit = risk.reasons[0]
  assert.equal(hit.nodeId, 't1')
  assert.equal(hit.nodeName, '会员资料接口')
  assert.equal(typeof hit.match, 'string')
  assert.deepEqual(hit.scope, ['src/server/member/**'])
  assert.equal(hit.readOnly, false)
  assert.equal(hit.checks, 0, '该计划没有节点级 checks')
  assert.equal(hit.acceptance, 1)
  assert.equal(typeof hit.downstream, 'number')
  assert.ok(summary.summary.risks.length > 0, 'risks 摘要也要有（审批员 prompt / 旧卡片用）')
  assert.match(summary.summary.risks[0], /t1/)
  // 全计划兜底水平：0 条节点级 checks 要在摘要里能直接看出来
  assert.deepEqual(risk.safeguards, { leaves: 1, leavesWithChecks: 0, leafChecks: 0 })
  // 命中上下文：改生产代码 vs 测试/文档任务（测试任务被标成生产风险会让清单失真）
  assert.equal(hit.context, 'prod')
  assert.deepEqual(risk.contextCounts, { prod: 1, test: 0, doc: 0 })
})

test('风险命中上下文按写范围判定：测试目录=test、纯文档=doc、doc 但写部署脚本=prod', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  const service = createPlanService({ store })
  const submitted = await service.submitPlan({
    projectId: 'p1',
    input: {
      mode: 'merge',
      nodes: [
        { id: 'root', parent: null, kind: 'project', title: '会员中心' },
        { id: 'ph', parent: 'root', kind: 'phase', title: '阶段' },
        { id: 't-test', parent: 'ph', kind: 'task', cat: 'test', title: '认证接口测试', scope: ['test/api/auth.test.mjs'], acceptance: ['node --test test/api/auth.test.mjs'] },
        { id: 't-doc', parent: 'ph', kind: 'task', cat: 'doc', title: '部署说明', scope: ['docs/11-deployment.md'], acceptance: ['评审通过'] },
        { id: 't-deploy', parent: 'ph', kind: 'task', cat: 'doc', title: '本地部署脚本', scope: ['scripts/deploy-local.sh'], acceptance: ['bash scripts/deploy-local.sh --check'] },
      ],
      edges: [],
    },
  })
  assert.equal(submitted.ok, true, JSON.stringify(submitted))
  const risk = (await service.planSummary('p1')).summary.risk
  const contextOf = (nodeId) => (risk.reasons.find((item) => item.nodeId === nodeId) ?? {}).context
  assert.equal(contextOf('t-test'), 'test')
  assert.equal(contextOf('t-doc'), 'doc')
  assert.equal(contextOf('t-deploy'), 'prod', 'cat=doc 但写部署脚本，仍是生产动作')
  assert.deepEqual(risk.contextCounts, { prod: 1, test: 1, doc: 1 })
})

test('终审兄弟节点：复核进行中 running + 绑定审批员会话；通过 → done、驳回 → blocked', async () => {
  const { store, service } = await harness('删除旧接口并重写实现')
  const approvalGate = store.getNode('p1', 'sys:plan-approval-v1')
  const begun = await service.beginFinalReview({
    projectId: 'p1', sessionId: 'reviewer-b', parentSessionId: 'driver-1', sandboxPinned: true, reason: 'P-08 风险 high',
  })
  assert.equal(begun.ok, true, JSON.stringify(begun))
  const running = store.getNode('p1', 'sys:plan-final-review-v1')
  assert.equal(running.status, 'running')
  assert.equal(running.kind, 'gate')
  assert.equal(running.system, true)
  assert.equal(running.parentId, approvalGate.parentId, '终审必须是审批门的兄弟节点')
  assert.equal(running.chatSessionId, 'reviewer-b', '终审对话要绑审批员会话')
  assert.match(running.intent, /第二名独立审批员/)

  const done = await service.finishFinalReview({ projectId: 'p1', approved: true })
  assert.equal(done.ok, true)
  assert.equal(store.getNode('p1', 'sys:plan-final-review-v1').status, 'done')
  assert.equal(store.getNode('p1', 'sys:plan-final-review-v1').lastFail, '')
})

test('终审兄弟节点：复核驳回 → blocked + 理由（人工在计划审批门上处理）', async () => {
  const { store, service } = await harness('删除旧接口并重写实现')
  await service.beginFinalReview({ projectId: 'p1', sessionId: 'reviewer-b', parentSessionId: 'driver-1', reason: 'P-08' })
  const done = await service.finishFinalReview({ projectId: 'p1', approved: false, reason: '迁移缺少回滚脚本' })
  assert.equal(done.ok, true)
  const node = store.getNode('p1', 'sys:plan-final-review-v1')
  assert.equal(node.status, 'blocked')
  assert.match(node.lastFail, /^终审未通过：迁移缺少回滚脚本/)
  assert.equal(store.getProject('p1').status, 'awaiting-approval', '项目仍等人工在审批门上裁决')
})
