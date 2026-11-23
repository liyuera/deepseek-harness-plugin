import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { makeToolHandlers } from '../src/host/tools.js'
import { makeEvidence } from '../src/host/engine/evidence.js'
import { commandHashOf } from '../src/host/engine/evidence-collector.js'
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

async function seeded() {
  const store = createStore(fakeDomain())
  await store.openProject({ id: 'p1', name: '演示', cwd: '/tmp/ws', status: 'running', planVersion: 1, approvedPlanVersion: 1 })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示', status: 'done' })
  await store.putNode({ id: 'phase', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段', status: 'done' })
  await store.putNode({
    id: 'task-a', projectId: 'p1', parentId: 'phase', kind: 'task', cat: 'api', name: '接口',
    status: 'done', version: 1, acceptance: ['返回 200'], scope: ['src/a.js'],
  })
  return store
}

const workspace = { cwd: '/tmp/ws', sessionId: 'sess-1' }

test('orch_require 工具：create/list/update/drop 经 handlers', async () => {
  const store = await seeded()
  const handlers = makeToolHandlers({ store })
  const created = await handlers.require({
    action: 'create', projectId: 'p1',
    requirement: { statement: '用户能搜索', priority: 'must', acceptance: ['搜到结果'] },
  }, workspace)
  assert.equal(created.ok, true, created.message)
  const requirementId = created.data.requirement.requirementId
  const listed = await handlers.require({ action: 'list', projectId: 'p1' }, workspace)
  assert.equal(listed.data.total, 1)
  const updated = await handlers.require({
    action: 'update', projectId: 'p1',
    requirement: { requirementId, patch: { acceptance: ['搜到结果', '清空后恢复'] } },
  }, workspace)
  assert.equal(updated.ok, true, updated.message)
  const dropped = await handlers.require({
    action: 'drop', projectId: 'p1', requirement: { requirementId, reason: '不做了' },
  }, workspace)
  assert.equal(dropped.ok, true, dropped.message)
  assert.equal(dropped.data.requirement.status, 'dropped')
})

test('orch_change 工具：preview 返回策略判定，apply 应用并推进版本', async () => {
  const store = await seeded()
  const handlers = makeToolHandlers({ store })
  const preview = await handlers.change({
    action: 'preview',
    projectId: 'p1',
    changes: {
      nodes: [{ op: 'update', nodeId: 'task-a', patch: { acceptance: ['返回 200', '分页完整'], requirementIds: ['req-1'] } }],
      requirements: { added: [{ requirementId: 'req-1', statement: '分页', acceptance: ['分页可用'] }] },
    },
  }, workspace)
  assert.equal(preview.ok, true, preview.message)
  assert.equal(preview.data.policy.verdict, 'approve')
  const applied = await handlers.change({
    action: 'apply',
    projectId: 'p1',
    changesetId: preview.data.changeset.changesetId,
  }, workspace)
  assert.equal(applied.ok, true, applied.message)
  assert.equal(applied.data.project.planVersion, 2)
  assert.equal(store.getNode('p1', 'task-a').status, 'stale')
  const listed = await handlers.change({ action: 'list', projectId: 'p1' }, workspace)
  assert.equal(listed.data.changesets[0].status, 'applied')
  const single = await handlers.change({ action: 'get', projectId: 'p1', changesetId: preview.data.changeset.changesetId }, workspace)
  assert.equal(single.data.changeset.toVersion, 2)
})

test('orch_change decide：escalate 变更集人工批准后再 apply', async () => {
  const store = await seeded()
  const handlers = makeToolHandlers({ store })
  const preview = await handlers.change({
    action: 'preview', projectId: 'p1',
    changes: { nodes: [{ op: 'update', nodeId: 'task-a', patch: { intent: '执行数据库迁移' } }] },
  }, workspace)
  assert.equal(preview.data.policy.verdict, 'escalate')
  const escalated = await handlers.change({ action: 'apply', projectId: 'p1', changesetId: preview.data.changeset.changesetId }, workspace)
  assert.equal(escalated.ok, false)
  assert.equal(escalated.code, 'needs-approval')
  // 审批者必须是另一个身份（同一会话自批会被 P-07 硬规则拒绝）。
  const decided = await handlers.change({
    action: 'decide', projectId: 'p1', changesetId: preview.data.changeset.changesetId,
    decision: 'approve', reason: '人工确认迁移方案',
  }, { ...workspace, sessionId: 'sess-human' })
  assert.equal(decided.ok, true, decided.message)
  const decisionId = decided.data.decision.decisionId
  const applied = await handlers.change({
    action: 'apply', projectId: 'p1', changesetId: preview.data.changeset.changesetId, decisionId,
  }, workspace)
  assert.equal(applied.ok, true, applied.message)
  assert.equal(store.getChangeset('p1', preview.data.changeset.changesetId).status, 'applied')
})

test('orch_evidence 工具：list 返回证据+链校验，verify 只校验链', async () => {
  const store = await seeded()
  const handlers = makeToolHandlers({ store })
  const empty = await handlers.evidence({ action: 'list', projectId: 'p1' }, workspace)
  assert.equal(empty.ok, true)
  assert.equal(empty.data.count, 0)
  assert.equal(empty.data.chain.ok, true)

  const saved = await store.putEvidence(makeEvidence({
    evidenceId: 'ev-1', projectId: 'p1', nodeId: 'task-a', kind: 'test',
    content: 'ok', nodeVersion: 1, treeVersion: 1, acceptanceIds: ['acc:task-a:0'],
  }))
  assert.equal(saved.ok, true)
  const listed = await handlers.evidence({ action: 'list', projectId: 'p1' }, workspace)
  assert.equal(listed.data.count, 1)
  assert.equal(listed.data.evidence[0].evidenceId, 'ev-1')
  assert.equal(listed.data.chain.ok, true)
  const verified = await handlers.evidence({ action: 'verify', projectId: 'p1' }, workspace)
  assert.equal(verified.data.chain.ok, true)
  assert.equal(verified.data.count, 1)

  // replay：与当前节点/环境一致才 ok。先造一条 commandHash 匹配的证据。
  await store.putEvidence(makeEvidence({
    evidenceId: 'ev-2', projectId: 'p1', nodeId: 'task-a', kind: 'test', content: 'ok-2',
    nodeVersion: 1, treeVersion: 1, commandHash: commandHashOf([]),
  }))
  const replayed = await handlers.evidence({ action: 'replay', projectId: 'p1', evidenceId: 'ev-2' }, workspace)
  assert.equal(replayed.ok, true, replayed.message)
  assert.equal(replayed.data.replay.ok, true)
  assert.deepEqual(replayed.data.replay.mismatches, [])
  const missing = await handlers.evidence({ action: 'replay', projectId: 'p1', evidenceId: 'ev-nope' }, workspace)
  assert.equal(missing.code, 'unknown-evidence')
})

test('orch_project update：mergeQueue/integrationChecks 校验与落库', async () => {
  const store = await seeded()
  const handlers = makeToolHandlers({ store })
  const updated = await handlers.project({
    action: 'update', projectId: 'p1',
    settings: { mergeQueue: true, integrationChecks: ['node -e "process.exit(0)"'] },
  }, workspace)
  assert.equal(updated.ok, true, updated.message)
  assert.equal(store.getProject('p1').settings.mergeQueue, true)
  assert.deepEqual(store.getProject('p1').settings.integrationChecks, ['node -e "process.exit(0)"'])
  const badQueue = await handlers.project({ action: 'update', projectId: 'p1', settings: { mergeQueue: 'yes' } }, workspace)
  assert.equal(badQueue.code, 'invalid-arguments')
  const badChecks = await handlers.project({ action: 'update', projectId: 'p1', settings: { integrationChecks: [''] } }, workspace)
  assert.equal(badChecks.code, 'invalid-arguments')
})

test('orch_review 工具：blind/list 经注入的盲评服务', async () => {
  const store = await seeded()
  const calls = []
  const blindReviewer = {
    review: async (input) => {
      calls.push(['review', input])
      return { ok: true, data: { verdict: 'approve', issues: [], reason: 'ok', decisionId: 'dec-b1' } }
    },
    list: async (input) => {
      calls.push(['list', input])
      return { ok: true, data: { decisions: [] } }
    },
  }
  const handlers = makeToolHandlers({ store, blindReviewer })
  const blind = await handlers.review({ action: 'blind', projectId: 'p1', nodeId: 'task-a' }, workspace)
  assert.equal(blind.ok, true, blind.message)
  assert.deepEqual(calls[0], ['review', { projectId: 'p1', nodeId: 'task-a' }])
  const listed = await handlers.review({ action: 'list', projectId: 'p1' }, workspace)
  assert.equal(listed.ok, true)
  assert.deepEqual(calls[1], ['list', { projectId: 'p1' }])
  const unavailable = await makeToolHandlers({ store }).review({ action: 'blind', projectId: 'p1', nodeId: 'task-a' }, workspace)
  assert.equal(unavailable.code, 'review-service-unavailable')
})

test('orch_audit 工具：list 抽样队列 + review 记录复核', async () => {
  const store = await seeded()
  const issued = issueDecision({
    projectId: 'p1',
    kind: 'changeset',
    subject: { target: 'changeset', changesetId: 'cs-x', treeVersion: 1, treeHash: 'a'.repeat(64) },
    verdict: 'approve',
    risk: { class: 'critical', tags: ['secrets'] },
    policy: { id: 'orchestrator-policy', version: 1, rulesHash: 'r' },
    approver: { kind: 'human', id: 'policy-human' },
    author: { kind: 'agent', id: 'sess-planner' },
    nonce: 'n1',
  })
  assert.equal((await store.putDecision(issued.decision)).ok, true)
  const handlers = makeToolHandlers({ store })
  const listed = await handlers.audit({ action: 'list', projectId: 'p1' }, workspace)
  assert.equal(listed.ok, true, listed.message)
  assert.equal(listed.data.audit.sampled, 1)
  assert.equal(listed.data.audit.pending, 1)
  const reviewed = await handlers.audit({
    action: 'review', projectId: 'p1', decisionId: issued.decision.decisionId, verdict: 'approve', reason: '抽样复核通过',
  }, workspace)
  assert.equal(reviewed.ok, true, reviewed.message)
  assert.equal(reviewed.data.audit.pending, 0)
  assert.equal(reviewed.data.audit.reviewed, 1)
})

test('orch_security 返回安全报告（危险命令/scope/开关）', async () => {
  const store = await seeded()
  const handlers = makeToolHandlers({ store })
  const report = await handlers.security({ projectId: 'p1' }, workspace)
  assert.equal(report.ok, true, report.message)
  assert.equal(report.data.projectId, 'p1')
  assert.equal(typeof report.data.riskLevel, 'string')
  assert.equal(typeof report.data.scopeCoverage, 'number')
  assert.equal(Array.isArray(report.data.unsafeChecks), true)
  assert.equal(typeof report.data.settings.isolateWorktrees, 'boolean')
})

test('orch_quality 返回质量报告与门禁结果', async () => {
  const store = await seeded()
  const handlers = makeToolHandlers({ store })
  const report = await handlers.quality({ projectId: 'p1' }, workspace)
  assert.equal(report.ok, true, report.message)
  assert.equal(report.data.projectId, 'p1')
  assert.equal(typeof report.data.metrics.evidenceCoverage, 'number')
  assert.equal(Array.isArray(report.data.gates), true)
  assert.equal(report.data.gates.length, 4)
  assert.equal(typeof report.data.ok, 'boolean')
})

test('orch_metrics 返回决策/变更集/证据统计与抽样结构', async () => {
  const store = await seeded()
  const handlers = makeToolHandlers({ store })
  const metrics = await handlers.metrics({ projectId: 'p1' }, workspace)
  assert.equal(metrics.ok, true, metrics.message)
  assert.equal(metrics.data.projectId, 'p1')
  assert.equal(metrics.data.decisions.total, 0)
  assert.equal(metrics.data.decisions.byApproverKind.human, 0)
  assert.deepEqual(metrics.data.decisions.sampled, [])
  assert.equal(metrics.data.changesets.total, 0)
  assert.equal(metrics.data.evidence.total, 0)
  assert.equal(typeof metrics.data.decisions.autoApprovalRate, 'number')
})

test('orch_status 返回加权完成量（遗留项目按状态兜底）', async () => {
  const store = await seeded()
  const handlers = makeToolHandlers({ store })
  const status = await handlers.status({ projectId: 'p1' }, workspace)
  assert.equal(status.ok, true)
  assert.equal(status.data.progress.ratio, 1)
  assert.equal(status.data.progress.legacy, true)
  assert.equal(status.data.progress.staleEvidence, 0)
})
