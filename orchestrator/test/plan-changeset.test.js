import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createPlanService } from '../src/host/plan.js'
import { subjectHashOf } from '../src/host/engine/decision.js'
import { taskTreeOf } from '../src/host/engine/changeset.js'
import { treeHashOf } from '../src/host/engine/tree-version.js'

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

const fixture = (acceptance = ['字段一致', '单测通过']) => ({
  mode: 'merge',
  project: { brief: '会员体系二期' },
  nodes: [
    { id: 'root', parent: null, kind: 'project', title: '会员中心' },
    { id: 'phase-1', parent: 'root', kind: 'phase', title: '阶段 1' },
    {
      id: 'api-profile', parent: 'phase-1', kind: 'task', cat: 'api', title: '会员资料接口',
      acceptance, scope: ['src/server/member/**'], estimate: { files: 3 },
      requirementIds: ['req-1'],
      checks: [{ id: 'c1', name: '单测', command: 'node --test', kind: 'cmd', expectExit: 0 }],
    },
  ],
  edges: [],
})

async function harness() {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  const service = createPlanService({ store })
  return { store, service }
}

const liveTreeHash = (store) => treeHashOf(taskTreeOf(store.listNodes('p1'), store.listEdges('p1')))

test('submitPlan 生成变更集+树版本，toHash 与实际落库树一致', async () => {
  const { store, service } = await harness()
  const result = await service.submitPlan({ projectId: 'p1', input: fixture() })
  assert.equal(result.ok, true, result.code)
  assert.ok(result.changesetId)
  assert.equal(result.treeVersion.version, 1)
  const changeset = store.getChangeset('p1', result.changesetId)
  assert.equal(changeset.kind, 'initial-plan')
  assert.equal(changeset.status, 'pending-approval')
  assert.equal(changeset.baseVersion, 0)
  assert.equal(changeset.toVersion, 1)
  const treeVersion = store.getTreeVersion('p1', 1)
  assert.equal(treeVersion.hash, changeset.toHash)
  assert.equal(liveTreeHash(store), treeVersion.hash)
  assert.equal(result.subjectHash, subjectHashOf(changeset ? {
    target: 'changeset',
    changesetId: changeset.changesetId,
    treeVersion: changeset.toVersion,
    treeHash: changeset.toHash,
    checksHash: changeset.checksHash,
  } : {}))
})

test('approvePlan 绑定 subjectHash 到 planApprovals 与树版本；变更集 applied', async () => {
  const { store, service } = await harness()
  const submitted = await service.submitPlan({ projectId: 'p1', input: fixture() })
  assert.equal(submitted.ok, true)
  const approved = await service.approvePlan({ projectId: 'p1', expectedVersion: 1, note: '通过' })
  assert.equal(approved.ok, true, approved.code)
  const projectRow = store.getProject('p1')
  assert.equal(projectRow.status, 'running')
  const approval = projectRow.planApprovals.at(-1)
  assert.equal(approval.treeVersion, 1)
  assert.equal(approval.subjectHash, submitted.subjectHash)
  const treeVersion = store.getTreeVersion('p1', 1)
  assert.equal(treeVersion.approval.contentHash, submitted.subjectHash)
  assert.equal(store.getChangeset('p1', submitted.changesetId).status, 'applied')
  assert.equal(store.getNode('p1', 'api-profile').status, 'ready')
})

test('审批期间树被改动 → approvePlan 拒绝（tree-changed）', async () => {
  const { store, service } = await harness()
  const submitted = await service.submitPlan({ projectId: 'p1', input: fixture() })
  assert.equal(submitted.ok, true)
  const node = store.getNode('p1', 'api-profile')
  assert.equal((await store.putNode({ ...node, acceptance: ['被改了'] })).ok, true)
  const approved = await service.approvePlan({ projectId: 'p1', expectedVersion: 1 })
  assert.equal(approved.ok, false)
  assert.equal(approved.code, 'tree-changed')
})

test('rejectPlan 把变更集标记 rejected', async () => {
  const { store, service } = await harness()
  const submitted = await service.submitPlan({ projectId: 'p1', input: fixture() })
  const rejected = await service.rejectPlan({ projectId: 'p1', expectedVersion: 1, reason: '范围太大' })
  assert.equal(rejected.ok, true)
  assert.equal(store.getChangeset('p1', submitted.changesetId).status, 'rejected')
  assert.equal(store.getProject('p1').status, 'planning')
})

test('第二次提交：plan-revision 变更集基于已批准树（v1→v2）', async () => {
  const { store, service } = await harness()
  const first = await service.submitPlan({ projectId: 'p1', input: fixture() })
  assert.equal((await service.approvePlan({ projectId: 'p1', expectedVersion: 1 })).ok, true)
  const second = await service.submitPlan({ projectId: 'p1', input: fixture(['字段一致', '单测通过', '限流保护']) })
  assert.equal(second.ok, true, second.code)
  const changeset = store.getChangeset('p1', second.changesetId)
  assert.equal(changeset.kind, 'plan-revision')
  assert.equal(changeset.baseVersion, 1)
  assert.equal(changeset.toVersion, 2)
  assert.ok(changeset.ops.some((op) => op.op === 'update-node' && op.nodeId === 'api-profile'))
  const treeVersion = store.getTreeVersion('p1', 2)
  assert.equal(treeVersion.parentVersion, 1)
  assert.equal(treeVersion.hash, liveTreeHash(store))
  assert.equal((await service.approvePlan({ projectId: 'p1', expectedVersion: 2 })).ok, true)
  assert.equal(store.getTreeVersion('p1', 2).approval.contentHash, second.subjectHash)
})

test('agent 审批生成 plan 决策并绑定到 treeVersion/planApprovals', async () => {
  const { store, service } = await harness()
  const submitted = await service.submitPlan({ projectId: 'p1', input: fixture() })
  assert.equal(submitted.ok, true)
  const approved = await service.approvePlan({ projectId: 'p1', expectedVersion: 1, by: 'agent', approverSessionId: 'session-approver', note: 'agent-approver: ok' })
  assert.equal(approved.ok, true, approved.code)
  const decision = store.getDecision('p1', approved.decisionId)
  assert.equal(decision.kind, 'plan')
  assert.equal(decision.verdict, 'approve')
  assert.equal(decision.approver.kind, 'agent')
  assert.equal(decision.approver.id, 'session-approver')
  assert.equal(store.getTreeVersion('p1', 1).approval.decisionId, approved.decisionId)
  assert.equal(store.getProject('p1').planApprovals.at(-1).decisionId, approved.decisionId)
})

test('高风险计划（deploy）agent 审批升级人工；human 批准可落决策', async () => {
  const { store, service } = await harness()
  const input = fixture()
  input.nodes.push({
    id: 'prod-deploy', parent: 'phase-1', kind: 'task', cat: 'doc', title: '部署到生产',
    acceptance: ['部署成功'], scope: ['deploy/README.md'], checks: [],
  })
  const submitted = await service.submitPlan({ projectId: 'p1', input })
  assert.equal(submitted.ok, true, submitted.code)
  const escalated = await service.approvePlan({ projectId: 'p1', expectedVersion: 1, by: 'agent', approverSessionId: 'session-approver' })
  assert.equal(escalated.ok, false)
  assert.equal(escalated.code, 'needs-human')
  assert.ok(escalated.decisionId)
  assert.equal(store.getDecision('p1', escalated.decisionId).verdict, 'escalate')
  assert.equal(store.getProject('p1').status, 'awaiting-approval')
  const human = await service.approvePlan({ projectId: 'p1', expectedVersion: 1, by: 'user', note: '人工确认部署窗口' })
  assert.equal(human.ok, true, human.code)
  assert.equal(store.getDecision('p1', human.decisionId).approver.kind, 'human')
  assert.equal(store.getDecision('p1', escalated.decisionId).status, 'revoked')
  assert.equal(store.getProject('p1').status, 'running')
})

test('计划可登记需求项并写入变更集 requirementDelta', async () => {
  const { store, service } = await harness()
  const input = {
    ...fixture(),
    requirements: [{ requirementId: 'req-1', statement: '会员资料可查', priority: 'must', acceptance: ['字段一致'] }],
  }
  const result = await service.submitPlan({ projectId: 'p1', input })
  assert.equal(result.ok, true, result.code)
  assert.equal(store.getRequirement('p1', 'req-1').statement, '会员资料可查')
  const changeset = store.getChangeset('p1', result.changesetId)
  assert.deepEqual(changeset.requirementDelta.added.map((item) => item.requirementId), ['req-1'])
  assert.equal(result.summary.changeset.counts.added, 3)
})
