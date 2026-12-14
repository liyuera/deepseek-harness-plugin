/**
 * 计划审批 v2：自动路径「审批 → 终审」；人工最终裁决只在 needs-human/不可用时介入。
 *
 * 覆盖：
 *   - 所有计划自动路径都走终审；终审通过才落决策/生效；
 *   - 终审驳回回 planning，多版本复用同一个 sys:plan-final-review；
 *   - critical 由人工最终批准，直接 running，不再终审；
 *   - 终审需要一个与审批阶段不同的会话。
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

async function passAndBeginFinal({ service, store, sessionA = 'reviewer-a', sessionB = 'reviewer-b' }) {
  const passed = await service.passApproval({ projectId: 'p1', expectedVersion: 1, approverSessionId: sessionA })
  assert.equal(passed.ok, true, JSON.stringify(passed))
  assert.equal(passed.pendingFinalReview, true)
  assert.equal(store.getProject('p1').status, 'awaiting-final-review')
  await store.setNodeChat('p1', 'sys:plan-approval-v1', {
    chatSessionId: sessionA,
    chatParentSessionId: 'driver-1',
    chatSandboxPinned: true,
  })
  const begun = await service.beginFinalReview({
    projectId: 'p1', expectedVersion: 1, sessionId: sessionB, parentSessionId: 'driver-1', sandboxPinned: true, reason: '审批通过',
  })
  assert.equal(begun.ok, true, JSON.stringify(begun))
  return begun
}

test('所有计划自动路径：审批通过 → awaiting-final-review；终审通过才 running、决策两票', async () => {
  const { store, service } = await harness('普通会员资料读取接口')
  const begun = await passAndBeginFinal({ service, store })
  const approvalGate = store.getNode('p1', 'sys:plan-approval-v1')
  assert.equal(approvalGate.status, 'done')
  const running = store.getNode('p1', 'sys:plan-final-review')
  assert.equal(running.status, 'running')
  assert.equal(running.kind, 'gate')
  assert.equal(running.system, true)
  assert.equal(running.parentId, approvalGate.parentId, '终审必须是审批门的兄弟节点')
  assert.equal(running.targetNodeId, approvalGate.id, '终审要指向当前审批节点')
  assert.equal(running.chatSessionId, 'reviewer-b', '终审对话要绑审批员会话')
  assert.equal(begun.ok, true)

  const applied = await service.finishFinalReview({ projectId: 'p1', expectedVersion: 1, approved: true, reason: '可以执行', sessionId: 'reviewer-b' })
  assert.equal(applied.ok, true, JSON.stringify(applied))
  assert.equal(store.getProject('p1').status, 'running')
  assert.equal(store.getProject('p1').approvedPlanVersion, 1)
  assert.equal(store.getNode('p1', 'sys:plan-final-review').status, 'done')
  const decision = store.getDecision('p1', applied.decisionId)
  assert.equal(decision.requiredApprovals, 2)
  assert.deepEqual(decision.approvals.map((entry) => entry.approverId), ['reviewer-a', 'reviewer-b'])
  assert.equal(store.getProject('p1').planApprovals.at(-1).review, 'final-review')
  assert.deepEqual(store.getProject('p1').planApprovals.at(-1).approvers, ['reviewer-a', 'reviewer-b'])
})

test('终审驳回：回 planning、审批门保持 done、终审 blocked；重交 v2 复用同一个终审节点', async () => {
  const { store, service } = await harness('普通会员资料读取接口')
  await passAndBeginFinal({ service, store })
  const rejected = await service.finishFinalReview({ projectId: 'p1', expectedVersion: 1, approved: false, reason: '缺少回滚脚本', sessionId: 'reviewer-b' })
  assert.equal(rejected.ok, true, JSON.stringify(rejected))
  assert.equal(store.getProject('p1').status, 'planning')
  assert.equal(store.getNode('p1', 'sys:plan-approval-v1').status, 'done')
  const finalNode = store.getNode('p1', 'sys:plan-final-review')
  assert.equal(finalNode.status, 'blocked')
  assert.match(finalNode.lastFail, /缺少回滚脚本/)
  assert.equal(store.getProject('p1').planApprovals.length, 0)

  const resubmitted = await service.submitPlan({ projectId: 'p1', input: planWithIntent('普通会员资料读取接口') })
  assert.equal(resubmitted.ok, true, JSON.stringify(resubmitted))
  assert.equal(store.getNode('p1', 'sys:plan-approval-v1').status, 'cancelled')
  assert.equal(store.getNode('p1', 'sys:plan-final-review').status, 'awaiting-human')

  const passedV2 = await service.passApproval({ projectId: 'p1', expectedVersion: 2, approverSessionId: 'reviewer-c' })
  assert.equal(passedV2.ok, true, JSON.stringify(passedV2))
  await store.setNodeChat('p1', 'sys:plan-approval-v2', { chatSessionId: 'reviewer-c', chatParentSessionId: 'driver-1', chatSandboxPinned: true })
  const begunV2 = await service.beginFinalReview({ projectId: 'p1', expectedVersion: 2, sessionId: 'reviewer-d', parentSessionId: 'driver-1', reason: 'v2 审批通过' })
  assert.equal(begunV2.ok, true, JSON.stringify(begunV2))
  const sameNode = store.getNode('p1', 'sys:plan-final-review')
  assert.equal(sameNode.id, 'sys:plan-final-review')
  assert.equal(sameNode.status, 'running')
  assert.equal(sameNode.targetNodeId, 'sys:plan-approval-v2')
  const appliedV2 = await service.finishFinalReview({ projectId: 'p1', expectedVersion: 2, approved: true, reason: '可以执行', sessionId: 'reviewer-d' })
  assert.equal(appliedV2.ok, true, JSON.stringify(appliedV2))
  assert.equal(store.getProject('p1').status, 'running')
  assert.equal(store.listNodes('p1').filter((node) => node.id === 'sys:plan-final-review').length, 1)
  assert.deepEqual(store.getProject('p1').planApprovals.map((entry) => entry.version), [2])
})

test('终审必须由与审批阶段不同的会话完成（相同会话 → approval-session-missing）', async () => {
  const { store, service } = await harness('普通会员资料读取接口')
  const passed = await service.passApproval({ projectId: 'p1', expectedVersion: 1, approverSessionId: 'reviewer-a' })
  assert.equal(passed.ok, true)
  await store.setNodeChat('p1', 'sys:plan-approval-v1', { chatSessionId: 'reviewer-a', chatParentSessionId: 'driver-1', chatSandboxPinned: true })
  const begun = await service.beginFinalReview({ projectId: 'p1', expectedVersion: 1, sessionId: 'reviewer-a', parentSessionId: 'driver-1' })
  assert.equal(begun.ok, true)
  const failed = await service.finishFinalReview({ projectId: 'p1', expectedVersion: 1, approved: true, reason: '同会话', sessionId: 'reviewer-a' })
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'approval-session-missing')
  assert.equal(store.getProject('p1').status, 'awaiting-final-review')
})

test('critical：agent 审批 needs-human；人工最终批准直接 running，不再终审', async () => {
  const { store, service } = await harness('读取 .env 中的 private key 并轮换')
  const escalated = await service.passApproval({ projectId: 'p1', expectedVersion: 1, approverSessionId: 'reviewer-a' })
  assert.equal(escalated.ok, false)
  assert.equal(escalated.code, 'needs-human')
  assert.equal(escalated.escalation.riskClass, 'critical')
  assert.equal(store.getProject('p1').status, 'awaiting-approval')
  assert.equal(store.getNode('p1', 'sys:plan-approval-v1').status, 'awaiting-human')
  const human = await service.approvePlanFinal({ projectId: 'p1', expectedVersion: 1, by: 'user', approverSessionId: 'human-1', note: '人工确认轮换窗口' })
  assert.equal(human.ok, true, JSON.stringify(human))
  assert.equal(store.getProject('p1').status, 'running')
  assert.equal(store.getProject('p1').approvedPlanVersion, 1)
  assert.equal(store.getDecision('p1', human.decisionId).approver.kind, 'human')
  assert.equal(store.getProject('p1').planApprovals.at(-1).review, 'human-final')
  assert.equal(store.getNode('p1', 'sys:plan-final-review'), undefined)
})

test('终审审批员不可用：记录 blocked，人工终审批准后直接 running', async () => {
  const { store, service } = await harness('普通会员资料读取接口')
  await passAndBeginFinal({ service, store })
  const unavailable = await service.finishFinalReview({ projectId: 'p1', expectedVersion: 1, approved: false, unavailable: true, reason: '终审员超时', sessionId: null })
  assert.equal(unavailable.ok, true, JSON.stringify(unavailable))
  assert.equal(store.getProject('p1').status, 'awaiting-final-review')
  const finalNode = store.getNode('p1', 'sys:plan-final-review')
  assert.equal(finalNode.status, 'blocked')
  assert.match(finalNode.lastFail, /终审审批不可用/)

  const human = await service.finishFinalReview({ projectId: 'p1', expectedVersion: 1, approved: true, reason: '人工终审通过', sessionId: 'human-1', by: 'user' })
  assert.equal(human.ok, true, JSON.stringify(human))
  assert.equal(store.getProject('p1').status, 'running')
  assert.equal(store.getNode('p1', 'sys:plan-final-review').status, 'done')
  assert.equal(store.getProject('p1').planApprovals.at(-1).review, 'human-final')
})

test('planSummary：已取消的顶层审批门禁不会被 done 的子审批节点顶替', async () => {
  const { store, service } = await harness('普通会员资料读取接口')
  const begun = await service.beginSubApproval({ projectId: 'p1', expectedVersion: 1, index: 1, total: 2, nodeIds: ['t1'] })
  assert.equal(begun.ok, true, JSON.stringify(begun))
  const finished = await service.finishSubApproval({ projectId: 'p1', expectedVersion: 1, index: 1, approved: true, reason: '分片通过' })
  assert.equal(finished.ok, true, JSON.stringify(finished))
  const rejected = await service.rejectPlan({ projectId: 'p1', expectedVersion: 1, reason: '范围太大' })
  assert.equal(rejected.ok, true, JSON.stringify(rejected))
  assert.equal(store.getNode('p1', 'sys:plan-approval-v1').status, 'cancelled')
  assert.equal(store.getNode('p1', 'sys:plan-approval-v1-sub-1').status, 'done')
  const summary = await service.planSummary('p1')
  assert.equal(summary.ok, true)
  assert.equal(summary.summary.gateNodeId, null)
})
