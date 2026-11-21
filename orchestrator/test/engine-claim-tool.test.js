import test from 'node:test'
import assert from 'node:assert/strict'
import { makeToolDefinitions, makeToolHandlers } from '../src/host/tools.js'
import { createSessionTurnPort } from '../src/host/engine/turn-port.js'
import { createStore } from '../src/host/store.js'

// ---------------------------------------------------------------------------
// P3-07 claim 工具（spec §8.10.2 / §13.1）
//
// - `orch_submit_result` 只在「有进行中 attempt 的 task/review 节点会话」里可用；
//   它把 claim 绑定到当前 attempt 落库，**不写节点终态**（验收由引擎跑）。
// - `orch_node` 拒绝 agent 写终态（done/failed/called）——引擎独占。
// ---------------------------------------------------------------------------

// 与 tools.test.js 相同的 FakeDomain（put 同步，store 会 await 非 Promise，OK）。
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

const workspaceOf = (sessionId = 'child-1') => ({ cwd: '/tmp/demo', sessionId })

async function seeded() {
  const store = createStore(fakeDomain())
  const handlers = makeToolHandlers({ store })
  await store.openProject({
    id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running', planVersion: 1, approvedPlanVersion: 1,
  })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'api', name: '登录', status: 'ready',
  })
  return { store, handlers }
}

/** 模拟一次已开跑的 attempt：queued→running + activeSessionId + attempt start 记录。 */
async function startAttempt(store, {
  nodeId = 't1',
  sessionId = 'child-1',
  attemptId = 'attempt-1',
  attemptNo = 1,
} = {}) {
  const node = store.getNode('p1', nodeId)
  if (node.status !== 'queued') {
    await store.transition('p1', nodeId, { to: 'queued', event: 'dispatch' })
  }
  await store.transition('p1', nodeId, { to: 'running', event: 'start', attemptId, expectedStatus: 'queued' })
  await store.setNodeActiveSession('p1', nodeId, sessionId)
  await store.putAttempt({
    attemptId,
    projectId: 'p1',
    nodeId,
    attemptNo,
    trigger: 'initial',
    sessionId,
    startedAt: 1000,
  })
}

test('无进行中 attempt 的会话不能 claim（普通对话/驱动会话被拒）', async () => {
  const { handlers } = await seeded()
  const result = await handlers.submitResult({ status: 'done', summary: '完成' }, workspaceOf('driver-1'))
  assert.equal(result.ok, false)
  assert.equal(result.code, 'no-active-attempt')
})

test('claim 绑定当前 attempt 落库；不写节点终态', async () => {
  const { store, handlers } = await seeded()
  await startAttempt(store)

  const result = await handlers.submitResult({
    status: 'done',
    summary: '完成登录',
    changedFiles: ['src/login.js'],
    deviations: ['未加日志'],
  }, workspaceOf('child-1'))

  assert.equal(result.ok, true)
  assert.equal(result.data.attemptId, 'attempt-1')
  assert.equal(result.data.nodeId, 't1')
  assert.equal(result.data.status, 'accepted')
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.equal(attempt.claim.status, 'done')
  assert.equal(attempt.claim.summary, '完成登录')
  assert.deepEqual(attempt.claim.changedFiles, ['src/login.js'])
  assert.ok(Number.isFinite(attempt.claimedAt))
  // claim 只写 attempt，节点仍是 running（验收由引擎跑）
  assert.equal(store.getNode('p1', 't1').status, 'running')
})

test('claim 可回放：attempt 结束落库时保留 claim 与 claimedAt', async () => {
  const { store, handlers } = await seeded()
  await startAttempt(store)
  await handlers.submitResult({ status: 'done', summary: '完成' }, workspaceOf('child-1'))
  const before = store.getAttempt('p1', 't1', 1)

  // 执行器收尾会再 putAttempt 一次（不带 claim）；claim 必须保留。
  await store.putAttempt({
    attemptId: 'attempt-1',
    projectId: 'p1',
    nodeId: 't1',
    attemptNo: 1,
    trigger: 'initial',
    sessionId: 'child-1',
    startedAt: 1000,
    endedAt: 2000,
    stopReason: 'completed',
  })
  const after = store.getAttempt('p1', 't1', 1)
  assert.equal(after.endedAt, 2000)
  assert.equal(after.claim.summary, '完成')
  assert.equal(after.claimedAt, before.claimedAt)
})

test('非法 claim（缺 summary/未知 status）被拒为 bad-output，不落库', async () => {
  const { store, handlers } = await seeded()
  await startAttempt(store)

  const missing = await handlers.submitResult({ status: 'done' }, workspaceOf('child-1'))
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'bad-output')
  const unknown = await handlers.submitResult({ status: 'nope', summary: 'x' }, workspaceOf('child-1'))
  assert.equal(unknown.code, 'bad-output')
  assert.equal(store.getAttempt('p1', 't1', 1).claim, undefined)
})

test('P6-17：普通 gate/human 审批会话可以 claim；系统门禁仍拒绝', async () => {
  const { store, handlers } = await seeded()
  await store.putNode({
    id: 'g1', projectId: 'p1', parentId: 'root', kind: 'gate', name: '门禁', status: 'ready',
  })
  await startAttempt(store, { nodeId: 'g1', sessionId: 'child-g' })
  const gate = await handlers.submitResult({ status: 'done', summary: '审批通过' }, workspaceOf('child-g'))
  assert.equal(gate.ok, true)
  assert.equal(store.getAttempt('p1', 'g1', 1).claim.summary, '审批通过')

  await store.putNode({
    id: 'h1', projectId: 'p1', parentId: 'root', kind: 'human', name: '确认', status: 'ready',
  })
  await startAttempt(store, { nodeId: 'h1', sessionId: 'child-h', attemptNo: 1 })
  const human = await handlers.submitResult({ status: 'blocked', code: 'gate-rejected', summary: '不通过' }, workspaceOf('child-h'))
  assert.equal(human.ok, true)
  assert.equal(store.getAttempt('p1', 'h1', 1).claim.code, 'gate-rejected')

  // 系统门禁（sys:plan-approval-v*）不走 claim：由 plan-approver/人工处理
  await store.putNode({
    id: 'sys:gate', projectId: 'p1', parentId: 'root', kind: 'gate', name: '计划审批', status: 'ready', system: true,
  })
  await startAttempt(store, { nodeId: 'sys:gate', sessionId: 'child-sys' })
  const system = await handlers.submitResult({ status: 'done', summary: '完成' }, workspaceOf('child-sys'))
  assert.equal(system.ok, false)
  assert.equal(system.code, 'not-claimable-node')
})

test('review 节点会话可以 claim（verifier 产物）', async () => {
  const { store, handlers } = await seeded()
  await store.putNode({
    id: 'r1', projectId: 'p1', parentId: 'root', kind: 'review', name: '评审', status: 'ready',
  })
  await startAttempt(store, { nodeId: 'r1', sessionId: 'child-r' })
  const result = await handlers.submitResult({ status: 'done', summary: '评审通过' }, workspaceOf('child-r'))
  assert.equal(result.ok, true)
  assert.equal(store.getAttempt('p1', 'r1', 1).claim.summary, '评审通过')
})

test('缺少会话身份的调用被拒', async () => {
  const { handlers } = await seeded()
  const result = await handlers.submitResult({ status: 'done', summary: '完成' }, { cwd: '/tmp/demo' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'not-authorized')
})

test('orch_node 拒绝 agent 直接写终态（引擎独占）', async () => {
  const { store, handlers } = await seeded()
  for (const status of ['done', 'failed', 'cancelled']) {
    const result = await handlers.node({
      action: 'update',
      projectId: 'p1',
      node: { id: 't1', status },
    }, workspaceOf('driver-1'))
    assert.equal(result.ok, false, `${status} 应被拒绝`)
    assert.equal(result.code, 'needs-engine')
  }
  assert.equal(store.getNode('p1', 't1').status, 'ready')
  // 非终态仍可由工具写（计划/整理场景）
  const draft = await handlers.node({
    action: 'update',
    projectId: 'p1',
    node: { id: 't1', status: 'blocked', acceptance: ['ok'] },
  }, workspaceOf('driver-1'))
  assert.equal(draft.ok, true)
  assert.equal(draft.data.node.status, 'blocked')
})

test('orch_submit_result 注册进工具定义且参数拒绝未知字段', async () => {
  const { store } = await seeded()
  const definitions = makeToolDefinitions({
    store,
    workspaceOf: () => workspaceOf('child-1'),
  })
  const submit = definitions.find((definition) => definition.name === 'orch_submit_result')
  assert.notEqual(submit, undefined)
  const bad = await submit.execute({ status: 'done', summary: 'x', extra: 1 }, {})
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'invalid-arguments')
})


test('P6-17 集成：审批 claim 经真实 handler 落库 → turn 端口放行（不再卡 no-claim）', async () => {
  const { store, handlers } = await seeded()
  await store.putNode({
    id: 'g2', projectId: 'p1', parentId: 'root', kind: 'gate', name: '验收门禁', status: 'ready',
  })
  await startAttempt(store, { nodeId: 'g2', sessionId: 'child-g2' })
  const driver = { id: 'driver-1' }
  const port = createSessionTurnPort({
    store,
    agents: { get: (id) => (id === 'driver-1' ? driver : undefined) },
    subagents: {
      async sendMessage() {
        // 审批员走真实工具提交 claim
        const submitted = await handlers.submitResult({ status: 'done', summary: '通过：产物齐全' }, workspaceOf('child-g2'))
        assert.equal(submitted.ok, true)
      },
    },
    pollIntervalMs: 1,
    timeoutMs: 1000,
  })
  const result = await port.sendTurn({
    sessionId: 'child-g2',
    driverSessionId: 'driver-1',
    content: [{ type: 'text', text: '审批' }],
    attempt: { attemptId: 'attempt-1', attemptNo: 1 },
  })
  assert.equal(result.claim.summary, '通过：产物齐全')
})
