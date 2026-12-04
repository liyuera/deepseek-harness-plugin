import test from 'node:test'
import assert from 'node:assert/strict'
import { makeToolDefinitions, makeToolHandlers, TOOL_PARAMETERS } from '../src/host/tools.js'
import { createStore } from '../src/host/store.js'

// 与 brief 相同的 FakeDomain（与真实 storageDomain 契约兼容：entries() 可被展开
// 成数组，put/delete 返回 Promise——store 会 await 它们）。
function fakeDomain() {
  const tables = new Map()
  return {
    table: (name) => {
      if (!tables.has(name)) tables.set(name, new Map())
      const data = tables.get(name)
      return {
        get: (k) => data.get(k),
        put: (k, v) => data.set(k, v),
        delete: (k) => data.delete(k),
        entries: () => [...data.entries()],
        keys: () => [...data.keys()],
      }
    },
  }
}

const workspace = { cwd: '/tmp/demo', sessionId: 'driver-1' }

function harness() {
  const store = createStore(fakeDomain())
  const handlers = makeToolHandlers({ store })
  return { store, handlers }
}

test('orch_project create/list/open', async () => {
  const { handlers } = harness()
  const created = await handlers.project({ action: 'create', name: '演示', cwd: '/tmp/demo' }, workspace)
  assert.equal(created.ok, true)
  assert.equal(created.data.project.name, '演示')
  assert.equal((await handlers.project({ action: 'list' }, workspace)).data.projects.length, 1)
  assert.equal((await handlers.project({ action: 'open', projectId: 'missing' }, workspace)).code, 'unknown-project')
})

test('orch_node create root then child; partial update; has-children; unauthorized workspace', async () => {
  const { handlers } = harness()
  await handlers.project({ action: 'create', name: '演示', cwd: '/tmp/demo' }, workspace)
  const projectId = (await handlers.project({ action: 'list' }, workspace)).data.projects[0].id
  const root = await handlers.node({
    action: 'create',
    projectId,
    node: { id: 'root', kind: 'project', name: '演示' },
  }, workspace)
  assert.equal(root.ok, true)
  const phase = await handlers.node({
    action: 'create',
    projectId,
    node: { id: 'ph', kind: 'phase', name: '阶段', parentId: 'root' },
  }, workspace)
  assert.equal(phase.ok, true)

  // update 是 merge 语义：只发改动字段（不重发 kind/name）也应成功并保留原值。
  const updated = await handlers.node({
    action: 'update',
    projectId,
    node: { id: 'ph', status: 'running', acceptance: ['验收一'] },
  }, workspace)
  assert.equal(updated.ok, true)
  assert.equal(updated.data.node.kind, 'phase')
  assert.equal(updated.data.node.name, '阶段')
  assert.equal(updated.data.node.status, 'running')
  assert.deepEqual(updated.data.node.acceptance, ['验收一'])

  assert.equal((await handlers.node({ action: 'delete', projectId, nodeId: 'root', cascade: false }, workspace)).code, 'has-children')

  // 归属校验：另一个工作区既看不到项目，也不能按 id 读写它。
  const other = { cwd: '/tmp/other', sessionId: 'driver-2' }
  assert.equal((await handlers.project({ action: 'list' }, other)).data.projects.length, 0)
  assert.equal((await handlers.status({ projectId }, other)).code, 'unknown-project')
  assert.equal((await handlers.node({ action: 'delete', projectId, nodeId: 'ph' }, other)).code, 'unknown-project')
})

test('orch_node create is strict: required fields, no upsert, update needs an existing node', async () => {
  const { handlers } = harness()
  await handlers.project({ action: 'create', name: '演示' }, workspace)
  const projectId = (await handlers.project({ action: 'list' }, workspace)).data.projects[0].id
  await handlers.node({ action: 'create', projectId, node: { id: 'root', kind: 'project', name: '演示' } }, workspace)
  await handlers.node({ action: 'create', projectId, node: { id: 'ph', kind: 'phase', name: '阶段', parentId: 'root' } }, workspace)

  // create 缺少 kind/name → invalid-node（JSON Schema 故意把两者留作可选，
  // 以便 update 只发改动字段；必填在这里由 handler 负责）。
  for (const node of [{ id: 'x', name: '缺 kind' }, { id: 'x', kind: 'phase' }]) {
    const created = await handlers.node({ action: 'create', projectId, node }, workspace)
    assert.equal(created.code, 'invalid-node')
  }

  // create 已存在 id → duplicate-id（不静默 upsert 覆盖原节点）。
  const duplicate = await handlers.node({
    action: 'create',
    projectId,
    node: { id: 'ph', kind: 'phase', name: '覆盖试试', parentId: 'root' },
  }, workspace)
  assert.equal(duplicate.code, 'duplicate-id')
  assert.equal((await handlers.node({ action: 'delete', projectId }, workspace)).code, 'invalid-arguments')
  const stored = await handlers.node({
    action: 'update',
    projectId,
    node: { id: 'ph' },
  }, workspace)
  assert.equal(stored.data.node.name, '阶段')

  // update 不存在的节点 → unknown-node。
  const missing = await handlers.node({
    action: 'update',
    projectId,
    node: { id: 'ghost', status: 'draft' },
  }, workspace)
  assert.equal(missing.code, 'unknown-node')
})

test('tool definitions resolve the workspace from exec.agent and reject unknown args', async () => {
  const store = createStore(fakeDomain())
  const definitions = makeToolDefinitions({
    store,
    workspaceOf: (exec) => {
      const agent = exec?.agent
      const cwd = agent?.session?.header?.cwd
      return typeof cwd === 'string' && cwd !== '' ? { cwd, sessionId: agent.id } : undefined
    },
  })
  assert.deepEqual(definitions.map((definition) => definition.name).sort(), ['orch_audit', 'orch_change', 'orch_effect', 'orch_evidence', 'orch_exception', 'orch_impact', 'orch_metrics', 'orch_node', 'orch_plan', 'orch_project', 'orch_propose', 'orch_quality', 'orch_require', 'orch_retry', 'orch_review', 'orch_scan', 'orch_security', 'orch_status', 'orch_submit_result'])
  for (const definition of definitions) {
    assert.equal(definition.parameters.additionalProperties, false)
    assert.equal(typeof definition.execute, 'function')
  }
  const nodeTool = definitions.find((definition) => definition.name === 'orch_node')
  // kind/name 不是 schema 必填（update 只发改动字段），由 handler 在 create 时校验。
  assert.equal(nodeTool.parameters.properties.node.required, undefined)

  const project = definitions.find((definition) => definition.name === 'orch_project')
  const exec = { agent: { id: 'driver-1', session: { header: { cwd: '/tmp/demo' } } } }
  assert.equal((await project.execute({ action: 'create', name: '演示' }, exec)).ok, true)
  assert.equal((await project.execute({ action: 'list' }, exec)).data.projects.length, 1)
  // 宿主普通注册不做参数预校验：execute 自己拒绝未知字段（含嵌套 node 字段）。
  assert.equal((await project.execute({ action: 'list', bogus: 1 }, exec)).code, 'invalid-arguments')
  assert.equal((await nodeTool.execute({ action: 'list', node: { bogus: 1 } }, exec)).code, 'invalid-arguments')
  // 没有调用方 agent（工具上下文缺失）时返回静态错误码，而不是抛。
  const missing = await project.execute({ action: 'list' }, {})
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'workspace-unavailable')
})


test('orch_node strips client-supplied chat session fields: create null, update preserves service-owned values', async () => {
  // 工具 schema 本身也不再暴露这三个字段（additionalProperties:false 的模型可见面）。
  for (const field of ['chatSessionId', 'chatParentSessionId', 'chatSandboxPinned']) {
    assert.equal(Object.hasOwn(TOOL_PARAMETERS.node.properties.node.properties, field), false, `${field} 不应出现在 orch_node 参数里`)
  }

  const { handlers, store } = harness()
  await handlers.project({ action: 'create', name: '演示', cwd: '/tmp/demo' }, workspace)
  const projectId = (await handlers.project({ action: 'list' }, workspace)).data.projects[0].id

  // create 带伪造的会话绑定字段：落库必须是 null（没有被 create 写入）。
  const forged = await handlers.node({
    action: 'create',
    projectId,
    node: {
      id: 'root',
      kind: 'project',
      name: '演示',
      chatSessionId: 'forged-child',
      chatParentSessionId: 'driver-1',
      chatSandboxPinned: true,
    },
  }, workspace)
  assert.equal(forged.ok, true)
  const created = store.getNode(projectId, 'root')
  assert.equal(created.chatSessionId, null)
  assert.equal(created.chatParentSessionId, null)
  assert.equal(created.chatSandboxPinned, null)

  // 模拟节点会话服务的合法写入，随后 update 的伪造值不能覆盖/清空它。
  await store.setNodeChat(projectId, 'root', {
    chatSessionId: 'real-child',
    chatParentSessionId: 'driver-1',
    chatSandboxPinned: true,
  })
  const updated = await handlers.node({
    action: 'update',
    projectId,
    node: {
      id: 'root',
      status: 'running',
      chatSessionId: 'forged-child-2',
      chatParentSessionId: 'driver-2',
      chatSandboxPinned: false,
    },
  }, workspace)
  assert.equal(updated.ok, true)
  const after = store.getNode(projectId, 'root')
  assert.equal(after.chatSessionId, 'real-child')
  assert.equal(after.chatParentSessionId, 'driver-1')
  assert.equal(after.chatSandboxPinned, true)
})

test('orch_scan: bounded workspace profile for the caller cwd', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-scan-'))
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'scan-demo', scripts: { test: 'node --test' }, dependencies: { zod: '^3.0.0' } }))
  fs.writeFileSync(path.join(root, 'README.md'), '# demo\n')
  fs.mkdirSync(path.join(root, 'src'))
  fs.mkdirSync(path.join(root, '.git'))
  fs.writeFileSync(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  const { store, handlers } = harness()
  const scanned = await handlers.scan({}, { cwd: root, sessionId: 'driver-1' })
  assert.equal(scanned.ok, true)
  assert.equal(scanned.data.name, path.basename(root))
  assert.equal(scanned.data.packageName, 'scan-demo')
  assert.deepEqual(scanned.data.scripts, ['test'])
  assert.ok(scanned.data.dirs.includes('src'))
  assert.equal(scanned.data.readme, 'README.md')
  assert.deepEqual(scanned.data.git, { branch: 'main' })
  const outside = await handlers.scan({ path: '../outside' }, { cwd: root })
  assert.equal(outside.code, 'invalid-path')
  fs.rmSync(root, { recursive: true, force: true })
})

test('orch_plan: valid v0.5 plan enters awaiting-approval; invalid plan writes nothing', async () => {
  const { handlers } = harness()
  await handlers.project({ action: 'create', name: 'P2 演示', cwd: '/tmp/demo' }, workspace)
  const projectId = (await handlers.project({ action: 'list' }, workspace)).data.projects[0].id
  const plan = {
    mode: 'merge',
    nodes: [
      { id: 'root', parent: null, kind: 'project', title: 'P2 演示' },
      { id: 'phase-1', parent: 'root', kind: 'phase', title: '阶段 1' },
      { id: 'task-1', parent: 'phase-1', kind: 'task', cat: 'api', title: '登录接口', acceptance: ['401 不泄露'], scope: ['src/auth/**'], estimate: { files: 3 } },
    ],
    edges: [],
  }
  const submitted = await handlers.plan({ projectId, ...plan }, workspace)
  assert.equal(submitted.ok, true)
  assert.equal(submitted.data.status, 'awaiting-approval')
  assert.equal(submitted.data.planVersion, 1)
  assert.equal(submitted.data.gateNodeId, 'sys:plan-approval-v1')
  const status = await handlers.status({ projectId }, workspace)
  assert.equal(status.data.project.status, 'awaiting-approval')
  assert.equal(status.data.nodes.find((node) => node.id === 'task-1').status, 'draft')

  // 旧 kind → V15；节点/边一个都不能写。
  const before = status.data.nodes.length
  const invalid = await handlers.plan({
    projectId,
    mode: 'merge',
    nodes: [{ ...plan.nodes[2], id: 'old-api', kind: 'api' }],
    edges: [],
  }, workspace)
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'invalid-plan')
  assert.ok(invalid.errors.some((error) => error.rule === 'V15'))
  const after = await handlers.status({ projectId }, workspace)
  assert.equal(after.data.nodes.length, before)
})

test('P6-08 orch_retry：blocked → ready（走状态机 unblock），非 blocked 拒绝', async () => {
  const store = createStore(fakeDomain())
  const workspace = { cwd: '/tmp/retry-demo' }
  const handlers = makeToolHandlers({ store })
  const project = await store.openProject({ id: 'p1', name: '重试', cwd: workspace.cwd, status: 'running', planVersion: 1, approvedPlanVersion: 1 })
  assert.equal(project.ok, true)
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '重试' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'api', name: '接口',
    status: 'blocked', scope: ['src/**'], acceptance: ['可用'],
    blockedReason: { code: 'scope-violation', message: '越界写入：docs/x.md' },
  })
  const blocked = await handlers.retry({ projectId: 'p1', nodeId: 't1', reason: '修好归属后重试' }, workspace)
  assert.equal(blocked.ok, true)
  assert.equal(blocked.data.node.status, 'ready')
  assert.deepEqual(blocked.data.previous.blockedReason, { code: 'scope-violation', message: '越界写入：docs/x.md' })
  assert.equal(store.getNode('p1', 't1').status, 'ready')

  // 非 blocked（已 ready）→ invalid-status，不改状态。
  const again = await handlers.retry({ projectId: 'p1', nodeId: 't1' }, workspace)
  assert.equal(again.ok, false)
  assert.equal(again.code, 'invalid-status')
  // 未知项目 → unknown-project（跨工作区不可探测）。
  const other = await handlers.retry({ projectId: 'p1', nodeId: 't1' }, { cwd: '/tmp/other' })
  assert.equal(other.code, 'unknown-project')
  // 缺 nodeId / 未知节点。
  assert.equal((await handlers.retry({ projectId: 'p1' }, workspace)).code, 'invalid-arguments')
  assert.equal((await handlers.retry({ projectId: 'p1', nodeId: 'ghost' }, workspace)).code, 'unknown-node')
})

test('P6-15 orch_project delete：级联删除项目（节点/边/执行记录），跨工作区不可探测', async () => {
  const store = createStore(fakeDomain())
  const workspace = { cwd: '/tmp/delete-demo' }
  const forgotten = []
  const handlers = makeToolHandlers({ store, forgetProject: (projectId) => forgotten.push(projectId) })
  const created = await handlers.project({ action: 'create', name: '待删项目' }, workspace)
  assert.equal(created.ok, true)
  const projectId = created.data.project.id
  await store.putNode({ id: 'root', projectId, parentId: null, kind: 'project', name: '待删项目' })
  await store.putNode({ id: 't1', projectId, parentId: 'root', kind: 'task', cat: 'api', name: '任务', status: 'ready', scope: ['src/**'], acceptance: ['ok'] })
  await store.putEdge({ id: 'e1', projectId, from: 't1', to: 'root', type: 'depends' })
  await store.putAttempt({ attemptId: 'a1', projectId, nodeId: 't1', attemptNo: 1, startedAt: 1 })

  const deleted = await handlers.project({ action: 'delete', projectId }, workspace)
  assert.equal(deleted.ok, true)
  assert.equal(deleted.data.deleted, true)
  assert.equal(deleted.data.project.id, projectId)
  assert.equal(store.getProject(projectId), undefined)
  assert.equal(store.listNodes(projectId).length, 0)
  assert.equal(store.listEdges(projectId).length, 0)
  assert.equal(store.listAttempts(projectId).length, 0)
  assert.deepEqual(forgotten, [projectId], '运行时收口回调应被调用')

  // 跨工作区：同 id 不可删（unknown-project），非本工作区无法探测。
  const cross = await handlers.project({ action: 'delete', projectId }, { cwd: '/tmp/other' })
  assert.equal(cross.code, 'unknown-project')
  // 缺 projectId。
  const missing = await handlers.project({ action: 'delete' }, workspace)
  assert.equal(missing.code, 'invalid-arguments')
})

test('P6-16 orch_project update：白名单设置 isolateWorktrees/maxWorkers，未知项/非法值拒绝', async () => {
  const store = createStore(fakeDomain())
  const workspace = { cwd: '/tmp/settings-demo' }
  const handlers = makeToolHandlers({ store })
  const created = await handlers.project({ action: 'create', name: '设置项目' }, workspace)
  const projectId = created.data.project.id

  const updated = await handlers.project({ action: 'update', projectId, settings: { isolateWorktrees: true, maxWorkers: 2 } }, workspace)
  assert.equal(updated.ok, true)
  assert.deepEqual(updated.data.project.settings, { isolateWorktrees: true, maxWorkers: 2 })

  const unknown = await handlers.project({ action: 'update', projectId, settings: { sandbox: 'copy' } }, workspace)
  assert.equal(unknown.code, 'invalid-arguments')
  assert.match(unknown.message, /未知设置项/)

  const badBool = await handlers.project({ action: 'update', projectId, settings: { isolateWorktrees: 'yes' } }, workspace)
  assert.equal(badBool.code, 'invalid-arguments')
  const badWorkers = await handlers.project({ action: 'update', projectId, settings: { maxWorkers: 101 } }, workspace)
  assert.equal(badWorkers.code, 'invalid-arguments')
  const noSettings = await handlers.project({ action: 'update', projectId }, workspace)
  assert.equal(noSettings.code, 'invalid-arguments')

  // 只改一个字段时其它设置保留（合并而非覆盖）
  const partial = await handlers.project({ action: 'update', projectId, settings: { maxWorkers: 1 } }, workspace)
  assert.equal(partial.ok, true)
  assert.deepEqual(partial.data.project.settings, { isolateWorktrees: true, maxWorkers: 1 })

  // create 也接受白名单 settings（UI/agent 同一校验入口）；质量阈值包含置信度键。
  const createdWithSettings = await handlers.project({
    action: 'create',
    name: '带配置项目',
    settings: {
      isolateWorktrees: true,
      mergeQueue: true,
      qualityGate: true,
      integrationChecks: ['if [ -f scripts/verify-project.mjs ]; then node scripts/verify-project.mjs; fi'],
      qualityThresholds: { minAutoAcceptanceConfidence: 0.9 },
    },
  }, workspace)
  assert.equal(createdWithSettings.ok, true)
  assert.equal(createdWithSettings.data.project.settings.mergeQueue, true)
  assert.equal(createdWithSettings.data.project.settings.qualityThresholds.minAutoAcceptanceConfidence, 0.9)

  const createdBadSettings = await handlers.project({ action: 'create', name: '坏配置', settings: { sandbox: 'copy' } }, workspace)
  assert.equal(createdBadSettings.code, 'invalid-arguments')
})

test('P6-17 orch_plan：提交后调用计划审批员，结果合并进响应；审批员缺席时保持原样', async () => {
  const store = createStore(fakeDomain())
  const workspace = { cwd: '/tmp/plan-approver-demo' }
  const project = await store.openProject({ id: 'p1', name: '演示', cwd: workspace.cwd, status: 'planning', planVersion: 0, settings: {} })
  assert.equal(project.ok, true)
  const planService = {
    async submitPlan({ projectId }) {
      return {
        ok: true,
        planVersion: 1,
        status: 'awaiting-approval',
        gateNodeId: 'sys:plan-approval-v1',
        summary: { planVersion: 1, nodeCount: 1, planNodeCount: 1 },
        next: '等待人工审批',
        project: store.getProject(projectId),
      }
    },
  }
  const calls = []
  const planApprover = {
    async reviewPlan({ projectId }) {
      calls.push(projectId)
      return { ok: true, approved: false, reason: '缺少测试任务', applied: true, planVersion: 1 }
    },
  }
  const handlers = makeToolHandlers({ store, planService, planApprover })
  const result = await handlers.plan({ projectId: 'p1', nodes: [{ id: 'root', kind: 'project', title: '演示' }] }, workspace)
  assert.equal(result.ok, true)
  assert.deepEqual(calls, ['p1'])
  assert.equal(result.data.approval.approved, false)
  assert.match(result.data.next, /审批员已驳回/)

  // 审批员不可用：返回 approval 错误 + 保留人工审批提示
  const failingApprover = { async reviewPlan() { return { ok: false, code: 'driver-unavailable', message: '无驱动' } } }
  const fallback = makeToolHandlers({ store, planService, planApprover: failingApprover })
  const fallbackResult = await fallback.plan({ projectId: 'p1', nodes: [] }, workspace)
  assert.equal(fallbackResult.ok, true)
  assert.equal(fallbackResult.data.approval.code, 'driver-unavailable')
  assert.match(fallbackResult.data.next, /审批员不可用/)

  // 不传 approver：行为与旧版一致（无 approval 字段）
  const legacy = makeToolHandlers({ store, planService })
  const legacyResult = await legacy.plan({ projectId: 'p1', nodes: [] }, workspace)
  assert.equal(legacyResult.ok, true)
  assert.equal('approval' in legacyResult.data, false)
})

test('orch_plan 返回里带 missing-checks 提示：规划代理当次就能补 checks，不必等审批驳回', async () => {
  const store = createStore(fakeDomain())
  const workspace = { cwd: '/tmp/plan-checks-hint' }
  await store.openProject({ id: 'p1', name: '演示', cwd: workspace.cwd, status: 'planning', planVersion: 0, settings: {} })
  const planService = {
    async submitPlan({ projectId }) {
      return {
        ok: true,
        planVersion: 1,
        status: 'awaiting-approval',
        gateNodeId: 'sys:plan-approval-v1',
        summary: { planVersion: 1, nodeCount: 2, planNodeCount: 2 },
        warnings: [
          { rule: 'V25', code: 'missing-checks', message: 'x', details: { nodeId: 't-auth' } },
          { rule: 'V25', code: 'missing-checks', message: 'y', details: { nodeId: 't-init' } },
        ],
        next: '等待审批「计划审批 v1」',
        project: store.getProject(projectId),
      }
    },
  }
  const handlers = makeToolHandlers({ store, planService })
  const result = await handlers.plan({ projectId: 'p1', nodes: [] }, workspace)
  assert.equal(result.ok, true)
  assert.match(result.data.next, /2 个叶子的 acceptance 有命令但 checks 为空/)
  assert.match(result.data.next, /t-auth/)
  assert.match(result.data.next, /重新提交/)
})
