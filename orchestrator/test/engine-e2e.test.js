import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../src/host/store.js'
import { createScheduler } from '../src/host/engine/scheduler.js'
import { createAttemptExecutor } from '../src/host/engine/attempt.js'
import { createEngineController } from '../src/host/engine/controller.js'
import { createGovernor } from '../src/host/engine/governance.js'
import { createRecovery } from '../src/host/engine/recovery.js'

// ---------------------------------------------------------------------------
// P3-15 端到端验收（离线集成）：真实 store/scheduler/executor/controller/governor/
// recovery 串起来，用脚本化 sendTurn 代替模型。覆盖 spec §15.2 P3 验收：
//   3 波跑完、验收不达标 continuation、崩溃 4 attempt 后 failed、越界被拦、
//   预算超限停下（不 failed）、重载恢复不判 failed。
// ---------------------------------------------------------------------------

const dirs = []
after(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), 'orch-e2e-'))
  dirs.push(dir)
  return dir
}

function fakeDomain() {
  const tables = new Map()
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    const mutate = (apply) => new Promise((resolve) => {
      setTimeout(() => {
        apply()
        resolve()
      }, 0)
    })
    return {
      get: key => data.get(key),
      put: (key, value) => mutate(() => data.set(key, value)),
      delete: key => mutate(() => data.delete(key)),
      entries: () => data.entries(),
      keys: () => data.keys(),
    }
  }
  return { table, _tables: tables }
}

async function demoProject({ tasks, settings = {}, budgetUsed } = {}) {
  const cwd = await workspace()
  const store = createStore(fakeDomain())
  await store.openProject({
    id: 'p1', name: '验收 demo', cwd, status: 'running', planVersion: 1, approvedPlanVersion: 1,
    settings,
    ...(budgetUsed === undefined ? {} : { budgetUsed }),
  })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '验收 demo', status: 'ready' })
  await store.putNode({ id: 'ph', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段一', status: 'running' })
  for (const task of tasks) {
    await store.putNode({
      id: task.id,
      projectId: 'p1',
      parentId: 'ph',
      kind: 'task',
      cat: 'api',
      name: task.id,
      status: task.status ?? 'ready',
      scope: task.scope ?? ['src/**'],
      acceptance: ['ok'],
      checks: task.checks ?? [],
      intent: `实现 ${task.id}`,
    })
  }
  for (const [from, to] of tasks.map((task) => [task.id, task.dependsOn]).filter(([, dep]) => typeof dep === 'string')) {
    await store.putEdge({ id: `e:${from}>${to}`, projectId: 'p1', from, to, type: 'depends' })
  }
  return { store, cwd }
}

function buildEngine(store, { sendTurn, authorize } = {}) {
  let sequence = 0
  const sendCalls = []
  const executor = createAttemptExecutor({
    store,
    ensureSession: async () => ({ ok: true, sessionId: 'session-node-1', created: true }),
    sendTurn: async (input) => {
      sendCalls.push(input)
      return sendTurn(input)
    },
    createAttemptId: () => `attempt-${(sequence += 1)}`,
    now: () => 1000,
  })
  const governor = createGovernor({ store, now: () => 1000 })
  const runNode = async ({ projectId, nodeId, driverSessionId, signal }) => {
    const project = store.getProject(projectId)
    const reserved = await governor.reserveAttempt({ projectId, estimateTokens: 0 })
    if (reserved.ok !== true) return { ok: false, status: 'paused', code: reserved.code }
    const result = await executor.runWithRetry({
      project, nodeId, driverSessionId, signal, sessionReuse: project?.settings?.sessionReuse,
    })
    await governor.settleAttempt({ projectId, activeMs: 10, recorded: true, retry: (result.retries ?? 0) > 0 })
    await governor.recordResult({ projectId, ok: result.ok === true, failureCode: result.code })
    return result
  }
  const schedulerOf = (projectId) => createScheduler({
    loadState: () => ({
      project: store.getProject(projectId),
      nodes: store.listNodes(projectId),
      edges: store.listEdges(projectId),
      driver: { sessionId: 'driver-1', live: true, expiresAt: Number.MAX_SAFE_INTEGER },
      now: 1000,
    }),
    transition: (nodeId, change) => store.transition(projectId, nodeId, change),
  })
  let tickFn = null
  const controller = createEngineController({
    store,
    schedulerOf,
    runNode,
    authorize: authorize ?? (() => ({ ok: true })),
    now: () => 1000,
    tickMs: 2000,
    setIntervalFn: (fn) => { tickFn = fn; return { fn } },
    clearIntervalFn: () => { tickFn = null },
  })
  return {
    controller,
    sendCalls,
    tick: async () => { if (tickFn !== null) tickFn() },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

async function settle(store, projectId, engine, predicate, { maxTicks = 60 } = {}) {
  for (let index = 0; index < maxTicks; index += 1) {
    await engine.tick()
    await flush()
    await flush()
    if (predicate(store.listNodes(projectId))) return true
  }
  return predicate(store.listNodes(projectId))
}

const statusOf = (nodes, id) => nodes.find((node) => node.id === id)?.status

/** attempt 的 finish 写可能在节点终态之后一拍落库：断言前等 attempt 收尾。 */
async function settleAttempts(store, projectId, engine) {
  await settle(store, projectId, engine, () => store.listAttempts(projectId).every((attempt) => attempt.endedAt !== null), { maxTicks: 20 })
}

test('验收 1：3 波依赖链自动跑完，attempt/证据可追溯', async () => {
  const { store, cwd } = await demoProject({
    tasks: [
      { id: 't1' },
      { id: 't2', dependsOn: 't1' },
      { id: 't3', dependsOn: 't2' },
    ],
  })
  const engine = buildEngine(store, {
    sendTurn: async (input) => {
      const attempt = store.listAttempts('p1').find((row) => row.attemptId === input.attempt?.attemptId)
      const nodeId = attempt?.nodeId
      if (typeof nodeId === 'string') {
        await mkdir(join(cwd, 'src'), { recursive: true })
        await writeFile(join(cwd, 'src', `${nodeId}.js`), 'ok\n')
      }
      return {
        claim: { status: 'done', summary: '完成', changedFiles: typeof nodeId === 'string' ? [`src/${nodeId}.js`] : [] },
        turnStart: 10,
        turnEnd: 11,
      }
    },
  })
  // 每个 task 写自己的文件（scope 内），并用 file check 验收
  const nodes = store.listNodes('p1')
  for (const node of nodes.filter((item) => item.kind === 'task')) {
    await store.putNode({ ...node, checks: [{ id: 'file', type: 'file', path: `src/${node.id}.js` }] })
  }
  const started = await engine.controller.start({ projectId: 'p1', sessionId: 'driver-1' })
  assert.equal(started.ok, true)
  const done = await settle(store, 'p1', engine, (list) => ['t1', 't2', 't3'].every((id) => statusOf(list, id) === 'done'))
  assert.equal(done, true, `未全部 done：${JSON.stringify(store.listNodes('p1').map((n) => [n.id, n.status]))}`)
  await settleAttempts(store, 'p1', engine)
  assert.equal(store.listAttempts('p1').length, 3)
  for (const attempt of store.listAttempts('p1')) {
    assert.equal(attempt.stopReason, 'completed')
    assert.ok(attempt.sessionId)
    assert.ok(attempt.evidence !== null)
    assert.equal(attempt.evidence.checks[0].ok, true)
  }
  engine.controller.dispose()
})

test('验收 2：验收不达标 → 同会话 continuation，修复后 done（不新增 attempt）', async () => {
  const { store, cwd } = await demoProject({
    tasks: [{ id: 't1', checks: [{ id: 'file', type: 'file', path: 'src/t1.js' }] }],
  })
  let turn = 0
  const engine = buildEngine(store, {
    sendTurn: async () => {
      turn += 1
      if (turn === 1) return { claim: { status: 'done', summary: '第一轮' }, turnStart: 1, turnEnd: 2 }
      await mkdir(join(cwd, 'src'), { recursive: true })
      await writeFile(join(cwd, 'src', 't1.js'), 'ok\n')
      return { claim: { status: 'done', summary: '第二轮', changedFiles: ['src/t1.js'] }, turnStart: 3, turnEnd: 4 }
    },
  })
  await engine.controller.start({ projectId: 'p1', sessionId: 'driver-1' })
  const done = await settle(store, 'p1', engine, (list) => statusOf(list, 't1') === 'done')
  assert.equal(done, true)
  await settleAttempts(store, 'p1', engine)
  assert.equal(turn, 2)
  assert.equal(store.listAttempts('p1').length, 1)
  assert.equal(store.getAttempt('p1', 't1', 1).correctionRounds, 1)
  engine.controller.dispose()
})

test('验收 3：连续崩溃 4 attempt → failed(crash)', async () => {
  const { store } = await demoProject({ tasks: [{ id: 't1' }] })
  const engine = buildEngine(store, {
    sendTurn: async () => { const error = new Error('timeout'); error.code = 'timeout'; throw error },
  })
  await engine.controller.start({ projectId: 'p1', sessionId: 'driver-1' })
  const failed = await settle(store, 'p1', engine, (list) => statusOf(list, 't1') === 'failed')
  assert.equal(failed, true)
  assert.equal(store.listAttempts('p1', 't1').length, 4)
  assert.equal(store.getNode('p1', 't1').status, 'failed')
  engine.controller.dispose()
})

test('验收 4：越界写被拦（blocked scope-violation），不进入 continuation', async () => {
  const { store, cwd } = await demoProject({ tasks: [{ id: 't1' }] })
  const engine = buildEngine(store, {
    sendTurn: async () => {
      await mkdir(join(cwd, 'docs'), { recursive: true })
      await writeFile(join(cwd, 'docs', 'x.md'), 'x\n')
      return { claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }
    },
  })
  await engine.controller.start({ projectId: 'p1', sessionId: 'driver-1' })
  const blocked = await settle(store, 'p1', engine, (list) => statusOf(list, 't1') === 'blocked')
  assert.equal(blocked, true)
  const node = store.getNode('p1', 't1')
  assert.equal(node.blockedReason.code, 'scope-violation')
  assert.deepEqual(store.getAttempt('p1', 't1', 1).evidence.violations, ['docs/x.md'])
  engine.controller.dispose()
})

test('验收 5：预算耗尽 → 项目 paused(budget-exhausted)，节点不 failed', async () => {
  const { store } = await demoProject({
    tasks: [{ id: 't1' }, { id: 't2' }],
    settings: { budget: { attempts: 1, tokens: 5_000_000, activeHours: 24, dayTokens: 8_000_000 } },
  })
  const engine = buildEngine(store, {
    sendTurn: async () => ({ claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }),
  })
  await engine.controller.start({ projectId: 'p1', sessionId: 'driver-1' })
  const paused = await settle(store, 'p1', engine, () => store.getProject('p1').status === 'paused')
  assert.equal(paused, true)
  const project = store.getProject('p1')
  assert.equal(project.statusReason.code, 'budget-exhausted')
  assert.equal(store.listNodes('p1').some((node) => node.status === 'failed'), false)
  engine.controller.dispose()
})

test('验收 6：重载对账 → interrupted/blocked，不 failed；重复对账幂等', async () => {
  const { store } = await demoProject({ tasks: [{ id: 't1', status: 'running' }] })
  await store.putAttempt({
    attemptId: 'attempt-1', projectId: 'p1', nodeId: 't1', attemptNo: 1,
    trigger: 'initial', sessionId: 'session-1', startedAt: 1000,
  })
  const recovery = createRecovery({ store, now: () => 5000, sessionAlive: () => false, notify: async () => {} })
  const first = await recovery.reconcile({ projectId: 'p1' })
  assert.equal(first.ok, true)
  assert.equal(first.interrupted.length, 1)
  assert.equal(store.getNode('p1', 't1').status, 'blocked')
  assert.notEqual(store.getNode('p1', 't1').status, 'failed')
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.equal(attempt.failure.code, 'interrupted')

  const second = await recovery.reconcile({ projectId: 'p1' })
  assert.equal(second.interrupted.length, 0)
  assert.deepEqual(store.getAttempt('p1', 't1', 1), attempt)
})
