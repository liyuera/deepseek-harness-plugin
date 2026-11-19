import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { PLAN_GATE_PREFIX, createPlanService, scanWorkspace } from '../src/host/plan.js'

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

function fixture() {
  return {
    mode: 'merge',
    project: { brief: '会员体系二期' },
    nodes: [
      { id: 'root', parent: null, kind: 'project', title: '会员中心' },
      { id: 'phase-1', parent: 'root', kind: 'phase', title: '阶段 1 · 契约' },
      { id: 'contract', parent: 'phase-1', kind: 'task', cat: 'contract', title: '会员契约', acceptance: ['字段冻结'], readOnly: true },
      { id: 'api-profile', parent: 'phase-1', kind: 'task', cat: 'api', title: '会员资料接口', acceptance: ['字段一致', '单测通过'], scope: ['src/server/member/**'], estimate: { files: 3 } },
      { id: 'test-profile', parent: 'phase-1', kind: 'task', cat: 'test', title: '会员接口测试', acceptance: ['契约字段覆盖'], scope: ['test/member/**'], estimate: { files: 2 } },
    ],
    edges: [
      { from: 'api-profile', to: 'contract', type: 'consumes' },
      { from: 'test-profile', to: 'api-profile', type: 'depends' },
    ],
  }
}

async function harness() {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  const service = createPlanService({ store })
  return { store, service }
}

test('submitPlan: v0.5 plan validates, bumps planVersion, creates a human gate; nothing is ready', async () => {
  const { store, service } = await harness()
  const result = await service.submitPlan({ projectId: project.id, input: fixture() })
  assert.equal(result.ok, true)
  assert.equal(result.planVersion, 1)
  assert.equal(result.status, 'awaiting-approval')
  assert.equal(result.gateNodeId, `${PLAN_GATE_PREFIX}1`)
  assert.ok(result.summary.checks.length >= 0)
  assert.deepEqual(result.summary.firstWave.map((node) => node.id).sort(), ['api-profile', 'contract'])
  const projectRow = store.getProject(project.id)
  assert.equal(projectRow.status, 'awaiting-approval')
  assert.equal(projectRow.planVersion, 1)
  assert.equal(projectRow.approvedPlanVersion, null)
  assert.equal(projectRow.brief, '会员体系二期')
  const gate = store.getNode(project.id, result.gateNodeId)
  assert.equal(gate.kind, 'gate')
  assert.equal(gate.system, true)
  assert.equal(gate.status, 'awaiting-human')
  assert.equal(gate.parentId, 'root')
  // 计划节点全部 draft，等待人工批准后叶子才 ready。
  assert.equal(store.getNode(project.id, 'api-profile').status, 'draft')
  assert.equal(store.listNodes(project.id).filter((node) => node.status === 'ready').length, 0)
})

test('invalid v0.5 plan writes nothing and reports structured rule errors', async () => {
  const { store, service } = await harness()
  const cases = [
    [{ ...fixture(), nodes: [...fixture().nodes.slice(0, 2), { id: 'old-api', parent: 'phase-1', kind: 'api', title: '旧类型', acceptance: ['x'], scope: ['src/**'] }] }, 'V15'],
    [{ ...fixture(), nodes: [...fixture().nodes.slice(0, 2), { id: 'no-scope', parent: 'phase-1', kind: 'task', cat: 'api', title: '没范围', acceptance: ['x'] }] }, 'V8'],
    [{ ...fixture(), nodes: [...fixture().nodes, { id: 'sys:evil', parent: 'phase-1', kind: 'task', cat: 'api', title: '伪造系统节点', acceptance: ['x'], scope: ['src/**'] }] }, 'V18'],
  ]
  for (const [input, rule] of cases) {
    const before = store.listNodes(project.id).length
    const result = await service.submitPlan({ projectId: project.id, input })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid-plan')
    assert.ok(result.errors.some((error) => error.rule === rule), `expected ${rule}, got ${JSON.stringify(result.errors)}`)
    assert.equal(store.listNodes(project.id).length, before, '校验失败不得写入节点')
  }
  const cycle = fixture()
  cycle.nodes.push({ id: 'cycle-a', parent: 'phase-1', kind: 'task', cat: 'api', title: 'A', acceptance: ['x'], scope: ['src/a/**'] })
  cycle.edges.push({ from: 'cycle-a', to: 'api-profile', type: 'depends' }, { from: 'api-profile', to: 'cycle-a', type: 'depends' })
  const cycleResult = await service.submitPlan({ projectId: project.id, input: cycle })
  assert.equal(cycleResult.ok, false)
  assert.ok(cycleResult.errors.some((error) => error.rule === 'V5'))
})

test('approvePlan: gate done, leaves ready, project running, approvedPlanVersion recorded', async () => {
  const { store, service } = await harness()
  const submitted = await service.submitPlan({ projectId: project.id, input: fixture() })
  const approved = await service.approvePlan({ projectId: project.id, expectedVersion: 1, note: '计划审阅通过' })
  assert.equal(approved.ok, true)
  assert.equal(approved.approvedPlanVersion, 1)
  const projectRow = store.getProject(project.id)
  assert.equal(projectRow.status, 'running')
  assert.equal(projectRow.approvedPlanVersion, 1)
  assert.equal(projectRow.planApprovals.length, 1)
  assert.equal(projectRow.planApprovals[0].version, 1)
  assert.equal(store.getNode(project.id, submitted.gateNodeId).status, 'done')
  for (const id of ['contract', 'api-profile', 'test-profile']) {
    assert.equal(store.getNode(project.id, id).status, 'ready', `${id} should be ready`)
  }
  // P3-15：批准后容器也 ready（否则 §8.1 的「祖先链没有 draft」会挡住叶子派发）。
  assert.equal(store.getNode(project.id, 'phase-1').status, 'ready')
  // 陈旧版本被拒绝。
  const stale = await service.approvePlan({ projectId: project.id, expectedVersion: 0 })
  assert.equal(stale.code, 'not-awaiting-approval')
})

test('rejectPlan: gate cancelled, project back to planning, no ready leaves', async () => {
  const { store, service } = await harness()
  const submitted = await service.submitPlan({ projectId: project.id, input: fixture() })
  const rejected = await service.rejectPlan({ projectId: project.id, expectedVersion: 1, reason: '首波范围太大' })
  assert.equal(rejected.ok, true)
  assert.equal(store.getProject(project.id).status, 'planning')
  assert.equal(store.getProject(project.id).approvedPlanVersion, null)
  const gate = store.getNode(project.id, submitted.gateNodeId)
  assert.equal(gate.status, 'cancelled')
  assert.equal(gate.lastFail, '首波范围太大')
  assert.equal(store.listNodes(project.id).filter((node) => node.status === 'ready').length, 0)
})

test('replan after approval: planVersion+1, old gate superseded, approval invalidated', async () => {
  const { store, service } = await harness()
  const first = await service.submitPlan({ projectId: project.id, input: fixture() })
  await service.approvePlan({ projectId: project.id, expectedVersion: 1 })
  const second = await service.submitPlan({ projectId: project.id, input: fixture() })
  assert.equal(second.ok, true)
  assert.equal(second.planVersion, 2)
  assert.equal(store.getProject(project.id).status, 'awaiting-approval')
  assert.equal(store.getProject(project.id).approvedPlanVersion, null)
  assert.equal(store.getNode(project.id, first.gateNodeId).status, 'cancelled')
  assert.equal(store.getNode(project.id, second.gateNodeId).status, 'awaiting-human')
  // 旧 ready 叶子在新计划里回到 draft，等待新审批。
  assert.equal(store.getNode(project.id, 'api-profile').status, 'draft')
})

test('scanWorkspace: bounded profile, no throw on missing cwd', () => {
  const missing = scanWorkspace('/tmp/definitely-not-a-real-workspace-xyz')
  assert.equal(missing.ok, false)
  const profile = scanWorkspace(process.cwd())
  assert.equal(profile.ok, true)
  assert.equal(profile.workspace.cwd, process.cwd())
  assert.equal(typeof profile.workspace.name, 'string')
  assert.ok(Array.isArray(profile.workspace.rootFiles))
})
