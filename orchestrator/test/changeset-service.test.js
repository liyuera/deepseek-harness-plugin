import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createChangesetService } from '../src/host/engine/changeset-service.js'
import { makeEvidence } from '../src/host/engine/evidence.js'
import { subjectOfChangeset } from '../src/host/engine/changeset.js'
import { evaluatePolicy } from '../src/host/engine/policy.js'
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

const projectOf = (over = {}) => ({
  id: 'p1', name: '演示', cwd: '/tmp/p1', status: 'running',
  planVersion: 1, approvedPlanVersion: 1, createdAt: 1000, ...over,
})

async function seeded({ status = 'running', nodes, evidence = [], requirement } = {}) {
  const store = createStore(fakeDomain())
  assert.equal((await store.openProject(projectOf({ status }))).ok, true)
  const baseNodes = nodes ?? [
    { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示', status: 'done' },
    { id: 'phase', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段', status: 'done' },
    {
      id: 'task-a', projectId: 'p1', parentId: 'phase', kind: 'task', cat: 'api', name: '实现接口',
      status: 'done', version: 1, acceptance: ['返回 200'], scope: ['src/a.js'], requirementIds: [],
    },
  ]
  for (const node of baseNodes) {
    const written = await store.putNode(node)
    assert.equal(written.ok, true)
  }
  if (requirement !== undefined) assert.equal((await store.putRequirement(requirement)).ok, true)
  for (const item of evidence) assert.equal((await store.putEvidence(item)).ok, true)
  const service = createChangesetService({ store })
  return { store, service }
}

const previewUpdate = (service, over = {}) => service.preview({
  projectId: 'p1',
  changes: {
    nodes: [{
      op: 'update',
      nodeId: 'task-a',
      patch: { acceptance: ['返回 200', '分页字段完整'], requirementIds: ['req-1'] },
    }],
    requirements: { added: [{ requirementId: 'req-1', statement: '列表分页', acceptance: ['分页可用'] }] },
    ...over,
  },
  author: { kind: 'agent', id: 'sess-planner' },
})

test('preview → apply：需求+验收变更自动批准、节点 stale、树版本/决策落库', async () => {
  const { store, service } = await seeded()
  const preview = await previewUpdate(service)
  assert.equal(preview.ok, true, preview.message)
  assert.equal(preview.data.policy.verdict, 'approve')
  assert.equal(preview.data.changeset.status, 'draft')
  assert.equal(preview.data.changeset.baseVersion, 1)
  assert.equal(preview.data.changeset.toVersion, 2)
  const stale = preview.data.changeset.invalidation.stale
  assert.equal(stale.find((item) => item.nodeId === 'task-a').mode, 'rework')
  // 遗留项目（无证据）按 done 兜底：预览后失效 → 完成量下降
  assert.equal(preview.data.progress.before.ratio, 1)
  assert.equal(preview.data.progress.after.ratio, 0)

  const apply = await service.apply({ projectId: 'p1', changesetId: preview.data.changeset.changesetId, actor: { kind: 'agent', id: 'sess-worker' } })
  assert.equal(apply.ok, true, apply.message)
  const task = store.getNode('p1', 'task-a')
  assert.equal(task.status, 'stale')
  assert.equal(task.staleReason.code, 'spec-changed')
  assert.equal(task.version, 2)
  assert.deepEqual(task.requirementIds, ['req-1'])
  const requirement = store.getRequirement('p1', 'req-1')
  assert.equal(requirement.statement, '列表分页')

  const project = store.getProject('p1')
  assert.equal(project.planVersion, 2)
  assert.equal(project.approvedPlanVersion, 2)
  const treeVersion = store.getTreeVersion('p1', 2)
  assert.equal(treeVersion.hash, apply.data.treeVersion.hash)
  assert.equal(treeVersion.parentVersion, 1)
  assert.equal(treeVersion.approval.decisionId, apply.data.decision.decisionId)
  const decision = store.getDecision('p1', apply.data.decision.decisionId)
  assert.equal(decision.kind, 'changeset')
  assert.equal(decision.verdict, 'approve')
  assert.equal(decision.approver.kind, 'policy')
  assert.equal(decision.status, 'consumed')
  assert.equal(store.getChangeset('p1', preview.data.changeset.changesetId).status, 'applied')
  assert.equal(apply.data.progress.after.ratio, 0)
})

test('证据失效：应用变更集把已绑定证据标 stale，且不改内容哈希', async () => {
  const evidence = makeEvidence({
    evidenceId: 'ev-1', projectId: 'p1', nodeId: 'task-a', kind: 'test',
    content: 'ok 1 passing', nodeVersion: 1, acceptanceIds: ['acc:task-a:0'],
  })
  const { store, service } = await seeded({ evidence: [evidence] })
  const beforeHash = store.getEvidence('p1', 'ev-1').recordHash
  const preview = await previewUpdate(service)
  assert.equal(preview.data.progress.before.ratio, 1)
  const apply = await service.apply({ projectId: 'p1', changesetId: preview.data.changeset.changesetId })
  assert.equal(apply.ok, true, apply.message)
  assert.deepEqual(apply.data.evidenceInvalidated, ['ev-1'])
  const stale = store.getEvidence('p1', 'ev-1')
  assert.equal(stale.status, 'stale')
  assert.equal(stale.staleReason.code, 'changeset')
  assert.equal(stale.recordHash, beforeHash)
  assert.equal(apply.data.progress.after.ratio, 0)
})

test('策略硬规则失败 → preview 判定 reject，apply 拒绝并标记变更集 rejected', async () => {
  const { store, service } = await seeded()
  const preview = await service.preview({
    projectId: 'p1',
    changes: { nodes: [{ op: 'update', nodeId: 'task-a', patch: { acceptance: [] } }] },
    author: { kind: 'agent', id: 'sess-planner' },
  })
  assert.equal(preview.ok, true, preview.message)
  assert.equal(preview.data.policy.verdict, 'reject')
  const apply = await service.apply({ projectId: 'p1', changesetId: preview.data.changeset.changesetId })
  assert.equal(apply.ok, false)
  assert.equal(apply.code, 'policy-reject')
  assert.equal(store.getChangeset('p1', preview.data.changeset.changesetId).status, 'rejected')
})

test('高风险（迁移）→ escalate；人工决策后可用 decisionId 应用', async () => {
  const { store, service } = await seeded()
  const preview = await service.preview({
    projectId: 'p1',
    changes: { nodes: [{ op: 'update', nodeId: 'task-a', patch: { intent: '执行数据库迁移' } }] },
    author: { kind: 'agent', id: 'sess-planner' },
  })
  assert.equal(preview.data.policy.verdict, 'escalate')
  const changeset = store.getChangeset('p1', preview.data.changeset.changesetId)
  const apply = await service.apply({ projectId: 'p1', changesetId: changeset.changesetId })
  assert.equal(apply.ok, false)
  assert.equal(apply.code, 'needs-approval')
  assert.equal(store.getChangeset('p1', changeset.changesetId).status, 'pending-approval')

  // 人工审批（human 可批准 high 风险）
  const evaluation = evaluatePolicy({ tree: { nodes: [], edges: [] } })
  const issued = issueDecision({
    projectId: 'p1',
    kind: 'changeset',
    subject: subjectOfChangeset(changeset),
    verdict: 'approve',
    risk: { class: 'high', tags: ['data-migration'] },
    policy: evaluation.policy,
    approver: { kind: 'human', id: 'session-user', label: '人工' },
    author: changeset.author,
    reason: '已确认迁移方案',
  })
  assert.equal(issued.ok, true, issued.code)
  assert.equal((await store.putDecision(issued.decision)).ok, true)
  const applied = await service.apply({ projectId: 'p1', changesetId: changeset.changesetId, decisionId: issued.decision.decisionId })
  assert.equal(applied.ok, true, applied.message)
  assert.equal(store.getNode('p1', 'task-a').status, 'stale')
})

test('escalate → decide approve → apply：human 决策应用、旧 escalate 决策 revoke', async () => {
  const { store, service } = await seeded()
  const preview = await service.preview({
    projectId: 'p1',
    changes: { nodes: [{ op: 'update', nodeId: 'task-a', patch: { intent: '执行数据库迁移' } }] },
    author: { kind: 'agent', id: 'sess-planner' },
  })
  assert.equal(preview.data.policy.verdict, 'escalate')
  const escalated = await service.apply({ projectId: 'p1', changesetId: preview.data.changeset.changesetId })
  assert.equal(escalated.ok, false)
  assert.equal(escalated.code, 'needs-approval')
  const escalationDecisionId = escalated.decision.decisionId
  assert.ok(escalationDecisionId)
  assert.equal(store.getDecision('p1', escalationDecisionId).verdict, 'escalate')

  const decided = await service.decide({
    projectId: 'p1', changesetId: preview.data.changeset.changesetId,
    verdict: 'approve', reason: '已人工确认迁移方案', actor: { kind: 'agent', id: 'sess-human' },
  })
  assert.equal(decided.ok, true, decided.message)
  const humanDecisionId = decided.data.decision.decisionId
  assert.equal(store.getDecision('p1', humanDecisionId).approver.kind, 'human')
  assert.equal(store.getDecision('p1', escalationDecisionId).status, 'revoked')

  const applied = await service.apply({ projectId: 'p1', changesetId: preview.data.changeset.changesetId, decisionId: humanDecisionId })
  assert.equal(applied.ok, true, applied.message)
  assert.equal(store.getDecision('p1', humanDecisionId).status, 'consumed')
  assert.equal(store.getChangeset('p1', preview.data.changeset.changesetId).status, 'applied')
})

test('decide reject：生成 reject 决策并标记变更集 rejected', async () => {
  const { store, service } = await seeded()
  const preview = await service.preview({
    projectId: 'p1',
    changes: { nodes: [{ op: 'update', nodeId: 'task-a', patch: { intent: '执行数据库迁移' } }] },
    author: { kind: 'agent', id: 'sess-planner' },
  })
  await service.apply({ projectId: 'p1', changesetId: preview.data.changeset.changesetId })
  const rejected = await service.decide({
    projectId: 'p1', changesetId: preview.data.changeset.changesetId,
    verdict: 'reject', reason: '迁移风险太高', actor: { kind: 'agent', id: 'sess-human' },
  })
  assert.equal(rejected.ok, true, rejected.message)
  assert.equal(store.getChangeset('p1', preview.data.changeset.changesetId).status, 'rejected')
  const decision = store.getDecision('p1', rejected.data.decision.decisionId)
  assert.equal(decision.verdict, 'reject')
  assert.equal(decision.status, 'consumed')
})

test('新增节点 + 依赖边：应用后节点 ready、树哈希与快照一致', async () => {
  const { store, service } = await seeded()
  const preview = await service.preview({
    projectId: 'p1',
    changes: {
      nodes: [{
        op: 'add',
        node: {
          id: 'task-c', parentId: 'phase', kind: 'task', name: 'C 任务',
          acceptance: ['C 完成'], scope: ['src/c.js'],
        },
      }],
      edges: [{ op: 'add', edge: { from: 'task-c', to: 'task-a', type: 'depends' } }],
    },
    author: { kind: 'agent', id: 'sess-planner' },
  })
  assert.equal(preview.ok, true, preview.message)
  assert.equal(preview.data.policy.verdict, 'approve')
  const apply = await service.apply({ projectId: 'p1', changesetId: preview.data.changeset.changesetId })
  assert.equal(apply.ok, true, apply.message)
  const created = store.getNode('p1', 'task-c')
  assert.equal(created.status, 'ready')
  assert.equal(store.listEdges('p1').some((edge) => edge.from === 'task-c' && edge.to === 'task-a'), true)
  const treeVersion = store.getTreeVersion('p1', 2)
  assert.equal(treeVersion.hash, apply.data.treeVersion.hash)
  assert.deepEqual(treeVersion.snapshot.nodes.map((node) => node.id).sort(), ['phase', 'root', 'task-a', 'task-c'])
})

test('基线漂移：预览后树被改动 → apply 返回 changeset-stale', async () => {
  const { store, service } = await seeded()
  const preview = await previewUpdate(service)
  const task = store.getNode('p1', 'task-a')
  assert.equal((await store.putNode({ ...task, name: '被别人改了' })).ok, true)
  const apply = await service.apply({ projectId: 'p1', changesetId: preview.data.changeset.changesetId })
  assert.equal(apply.ok, false)
  assert.equal(apply.code, 'changeset-stale')
})

test('需求废弃 → 关联节点 rework；需求表标记 dropped', async () => {
  const requirement = {
    requirementId: 'req-1', projectId: 'p1', statement: '列表分页', status: 'active', priority: 'must',
  }
  const { store, service } = await seeded({
    requirement,
    nodes: [
      { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示', status: 'done' },
      { id: 'phase', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段', status: 'done' },
      {
        id: 'task-a', projectId: 'p1', parentId: 'phase', kind: 'task', cat: 'api', name: '实现接口',
        status: 'done', version: 1, acceptance: ['返回 200'], scope: ['src/a.js'], requirementIds: ['req-1'],
      },
    ],
  })
  const preview = await service.preview({
    projectId: 'p1',
    changes: { requirements: { removed: [{ requirementId: 'req-1', reason: '需求取消' }] } },
    author: { kind: 'agent', id: 'sess-planner' },
  })
  assert.equal(preview.ok, true, preview.message)
  assert.equal(preview.data.changeset.invalidation.stale.find((item) => item.nodeId === 'task-a').reason, 'requirement-changed')
  const apply = await service.apply({ projectId: 'p1', changesetId: preview.data.changeset.changesetId })
  assert.equal(apply.ok, true, apply.message)
  assert.equal(store.getRequirement('p1', 'req-1').status, 'dropped')
  assert.equal(store.getNode('p1', 'task-a').status, 'stale')
})

test('apply 成功后触发 startEngine 回调（低人工续跑）', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(projectOf())
  for (const node of [
    { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示', status: 'done' },
    { id: 'phase', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段', status: 'done' },
    {
      id: 'task-a', projectId: 'p1', parentId: 'phase', kind: 'task', cat: 'api', name: '接口',
      status: 'done', version: 1, acceptance: ['返回 200'], scope: ['src/a.js'],
    },
  ]) assert.equal((await store.putNode(node)).ok, true)
  const started = []
  const service = createChangesetService({
    store,
    startEngine: async (input) => {
      started.push(input)
      return { ok: true, already: false }
    },
  })
  const preview = await service.preview({
    projectId: 'p1',
    changes: { nodes: [{ op: 'update', nodeId: 'task-a', patch: { acceptance: ['返回 200', '分页'] } }] },
    author: { kind: 'agent', id: 'sess-1' },
  })
  const applied = await service.apply({ projectId: 'p1', changesetId: preview.data.changeset.changesetId, actor: { kind: 'agent', id: 'sess-2' } })
  assert.equal(applied.ok, true, applied.message)
  assert.equal(started.length, 1)
  assert.equal(started[0].projectId, 'p1')
  assert.deepEqual(applied.data.engine, { ok: true, already: false })
})

test('需求工具：create/list/update/drop', async () => {
  const { store, service } = await seeded()
  const created = await service.require({
    projectId: 'p1', action: 'create',
    requirement: { statement: '用户能搜索', priority: 'must', acceptance: ['输入关键字有结果'] },
    author: { kind: 'agent', id: 'sess-1' },
  })
  assert.equal(created.ok, true, created.message)
  const requirementId = created.data.requirement.requirementId
  assert.equal(created.data.requirement.status, 'active')
  assert.equal(created.data.requirement.acceptance[0].text, '输入关键字有结果')

  const listed = await service.require({ projectId: 'p1', action: 'list' })
  assert.equal(listed.data.total, 1)
  assert.deepEqual(listed.data.requirements[0].nodes, [])

  const updated = await service.require({
    projectId: 'p1', action: 'update',
    requirement: { requirementId, patch: { priority: 'could' } },
  })
  assert.equal(updated.ok, true, updated.message)
  assert.equal(store.getRequirement('p1', requirementId).priority, 'could')

  const dropped = await service.require({
    projectId: 'p1', action: 'drop',
    requirement: { requirementId, reason: '优先级下掉' },
  })
  assert.equal(dropped.ok, true, dropped.message)
  assert.equal(store.getRequirement('p1', requirementId).status, 'dropped')
})


test('critical 风险：需两名独立审批者（第一票 partial，第二票后 applied）', async () => {
  const { store, service } = await seeded()
  const preview = await service.preview({
    projectId: 'p1',
    changes: { nodes: [{ op: 'update', nodeId: 'task-a', patch: { intent: '读取 .env 私钥并轮换' } }] },
    author: { kind: 'agent', id: 'sess-planner' },
  })
  assert.equal(preview.data.policy.verdict, 'escalate')
  assert.equal(preview.data.policy.risk.class, 'critical')
  const escalated = await service.apply({ projectId: 'p1', changesetId: preview.data.changeset.changesetId })
  assert.equal(escalated.code, 'needs-approval')

  const first = await service.decide({
    projectId: 'p1', changesetId: preview.data.changeset.changesetId,
    verdict: 'approve', reason: '第一票', actor: { kind: 'agent', id: 'sess-human-a' },
  })
  assert.equal(first.ok, true, first.message)
  assert.equal(first.data.needsSecondApproval, true)
  assert.equal(first.data.requiredApprovals, 2)
  assert.equal(store.getChangeset('p1', preview.data.changeset.changesetId).status, 'pending-approval')
  // 同一人重复批准仍只是第一票（去重）
  const again = await service.decide({
    projectId: 'p1', changesetId: preview.data.changeset.changesetId,
    verdict: 'approve', reason: '重复', actor: { kind: 'agent', id: 'sess-human-a' },
  })
  assert.equal(again.data.needsSecondApproval, true)

  const second = await service.decide({
    projectId: 'p1', changesetId: preview.data.changeset.changesetId,
    verdict: 'approve', reason: '第二票', actor: { kind: 'agent', id: 'sess-human-b' },
  })
  assert.equal(second.ok, true, second.message)
  assert.equal(second.data.needsSecondApproval, undefined)
  const decisionId = second.data.decision.decisionId
  const applied = await service.apply({ projectId: 'p1', changesetId: preview.data.changeset.changesetId, decisionId })
  assert.equal(applied.ok, true, applied.message)
  assert.equal(store.getChangeset('p1', preview.data.changeset.changesetId).status, 'applied')
  assert.equal(store.getDecision('p1', decisionId).requiredApprovals, 2)
})
