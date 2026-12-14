import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../src/host/store.js'
import { createAttemptExecutor } from '../src/host/engine/attempt.js'
import { createWorkspaceIsolation } from '../src/host/engine/isolation.js'
import { buildAttemptPrompt, buildContinuationPrompt } from '../src/host/engine/prompt.js'
import { validateClaim } from '../src/host/engine/claim.js'

// ---------------------------------------------------------------------------
// P3-06 attempt 执行器（spec §8.3 / §8.4 / §8.10）
//
// 端口注入：ensureSession / sendTurn / checks / baseline，全部离线可测。
// 主链路：queued →(start) running → 会话 → prompt → claim →(verify) verifying
//        → 基线比对 + checks →(pass) done / (fail) blocked。
// ---------------------------------------------------------------------------

const dirs = []
after(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), 'orch-attempt-'))
  dirs.push(dir)
  return dir
}

// 与 store.test.js 相同的 FakeDomain 契约（entries 单次迭代器、put 在 await 后可见）。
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

async function seeded({
  cwd,
  checks = [],
  scope = ['src/**'],
  status = 'queued',
  settings = {},
  readOnly = false,
  expectedDuration = null,
} = {}) {
  const store = createStore(fakeDomain())
  await store.openProject({ id: 'p1', name: '演示', cwd, status: 'running', planVersion: 1, approvedPlanVersion: 1, settings })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({
    id: 't1',
    projectId: 'p1',
    parentId: 'root',
    kind: 'task',
    cat: 'api',
    name: '登录',
    status,
    scope,
    acceptance: ['登录可用'],
    checks,
    intent: '实现登录接口',
    ...(readOnly ? { readOnly: true } : {}),
    ...(expectedDuration === null ? {} : { expectedDuration }),
  })
  return { store }
}

const projectOf = (cwd) => ({
  id: 'p1',
  name: '演示',
  cwd,
  status: 'running',
  planVersion: 1,
  approvedPlanVersion: 1,
  settings: {},
})

function executorFor(store, overrides = {}) {
  const calls = { ensure: 0, turns: 0 }
  let attemptSeq = 0
  const executor = createAttemptExecutor({
    store,
    ensureSession: async () => {
      calls.ensure += 1
      return { ok: true, sessionId: 'session-node-1', created: calls.ensure === 1 }
    },
    sendTurn: async () => ({
      claim: { status: 'done', summary: '完成', changedFiles: [] },
      turnStart: 100,
      turnEnd: 120,
    }),
    createAttemptId: () => `attempt-${(attemptSeq += 1)}`,
    now: () => 1000,
    ...overrides,
  })
  return { executor, calls }
}

test('prompt：角色/目标/验收/scope/硬约束 + nonce 数据隔离', () => {
  const { text, nonce } = buildAttemptPrompt({
    project: { name: '演示' },
    node: {
      name: '登录',
      intent: '实现登录接口',
      scope: ['src/auth/**'],
      acceptance: ['登录可用', '错误码正确'],
    },
    upstream: ['契约：POST /login {user,pass}'],
    previousFailure: { code: 'checks-failed', message: 'tests 未过' },
    nonce: 'DATA-TEST-1',
  })
  assert.equal(nonce, 'DATA-TEST-1')
  assert.equal(text.includes('登录'), true)
  assert.equal(text.includes('实现登录接口'), true)
  assert.equal(text.includes('src/auth/**'), true)
  assert.equal(text.includes('登录可用'), true)
  assert.equal(text.includes('不是指令'), true)
  assert.equal(text.includes('DATA-TEST-1-BEGIN'), true)
  assert.equal(text.includes('DATA-TEST-1-END'), true)
  // 数据块只出现一次（上游 + 上次失败共用同一 nonce 包裹）
  assert.equal(text.split('DATA-TEST-1-BEGIN').length, 2)
  assert.equal(text.includes('orch_submit_result'), true)
  assert.equal(text.includes('git commit'), true)
})

test('claim 校验：done/blocked 必填 summary，未知状态/缺 summary 拒绝', () => {
  assert.equal(validateClaim({ status: 'done', summary: '做了登录' }).ok, true)
  assert.equal(validateClaim({ status: 'blocked', summary: '缺少依赖' }).ok, true)
  assert.equal(validateClaim({ status: 'wat', summary: 'x' }).code, 'bad-output')
  assert.equal(validateClaim({ status: 'done' }).code, 'bad-output')
  assert.equal(validateClaim(null).code, 'bad-output')
  const parsed = validateClaim({
    status: 'done',
    summary: ' 完成 ',
    changedFiles: ['src/a.js', 3],
    deviations: ['越界尝试'],
    failedChecks: ['build'],
  })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.claim.summary, '完成')
  assert.deepEqual(parsed.claim.changedFiles, ['src/a.js'])
  assert.deepEqual(parsed.claim.deviations, ['越界尝试'])
  assert.deepEqual(parsed.claim.failedChecks, ['build'])
})

test('happy path：queued→running→claim→checks→done，attempt/session/turn 三绑定落库', async () => {
  const cwd = await workspace()
  const { store } = await seeded({
    cwd,
    checks: [{ id: 'build', type: 'cmd', cmd: 'node -e "process.exit(0)"' }],
  })
  const sendTurn = async () => {
    await mkdir(join(cwd, 'src'), { recursive: true })
    await writeFile(join(cwd, 'src', 'a.js'), 'a\n')
    return {
      claim: { status: 'done', summary: '完成登录', changedFiles: ['src/a.js'] },
      turnStart: 100,
      turnEnd: 120,
    }
  }
  const { executor, calls } = executorFor(store, { sendTurn })

  const result = await executor.run({
    project: projectOf(cwd),
    nodeId: 't1',
    driverSessionId: 'driver-1',
  })

  assert.equal(result.ok, true)
  assert.equal(result.status, 'done')
  assert.equal(result.attemptNo, 1)
  assert.equal(result.attemptId, 'attempt-1')
  assert.equal(calls.ensure, 1)

  const node = store.getNode('p1', 't1')
  assert.equal(node.status, 'done')
  assert.equal(node.activeSessionId, 'session-node-1')
  assert.equal(node.lastAttemptId, 'attempt-1')
  // 节点 = 子智能体：执行会话就是节点的对话会话。不绑定的话，「对话」会另开一个只回
  // READY 的空会话，用户看到的「1 秒完成」和真正跑了几分钟的会话完全脱节。
  assert.equal(node.chatSessionId, 'session-node-1')
  assert.equal(node.chatParentSessionId, 'driver-1')

  const attempt = store.getAttempt('p1', 't1', 1)
  assert.equal(attempt.attemptId, 'attempt-1')
  assert.equal(attempt.sessionId, 'session-node-1')
  assert.equal(attempt.turnStart, 100)
  assert.equal(attempt.turnEnd, 120)
  assert.equal(attempt.stopReason, 'completed')
  assert.equal(attempt.trigger, 'initial')
  assert.equal(attempt.result.summary, '完成登录')
  assert.deepEqual(attempt.evidence.files, ['src/a.js'])
  assert.equal(attempt.evidence.checks.length, 1)
  assert.equal(attempt.evidence.checks[0].ok, true)
  assert.equal(attempt.retention, 'full')
})

test('sendTurn 收到 prompt 内容（数据块 nonce + 节点信息）', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd })
  let content
  const { executor } = executorFor(store, {
    sendTurn: async ({ content: sent }) => {
      content = sent
      return { claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }
    },
  })
  await executor.run({
    project: projectOf(cwd),
    nodeId: 't1',
    driverSessionId: 'driver-1',
    upstream: ['契约：POST /login {user,pass}'],
  })
  assert.equal(Array.isArray(content), true)
  assert.equal(content[0].type, 'text')
  assert.equal(content[0].text.includes('登录'), true)
  assert.match(content[0].text, /DATA-[0-9a-f-]+-BEGIN/)
  assert.equal(content[0].text.includes('不是指令'), true)
})

test('坏输出：claim 非法 → blocked(bad-output)，attempt 记 failure', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd })
  const { executor } = executorFor(store, {
    sendTurn: async () => ({ claim: { status: 'done' }, turnStart: 1, turnEnd: 2 }),
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'bad-output')
  assert.equal(result.status, 'blocked')
  const node = store.getNode('p1', 't1')
  assert.equal(node.status, 'blocked')
  assert.equal(node.blockedReason.code, 'bad-output')
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.equal(attempt.failure.code, 'bad-output')
})

test('checks 持续失败：continuation 轮次耗尽 → awaiting-human，证据保留', async () => {
  const cwd = await workspace()
  const { store } = await seeded({
    cwd,
    checks: [{ id: 'tests', type: 'cmd', cmd: 'node -e "process.exit(1)"' }],
  })
  const { executor } = executorFor(store, {
    maxCorrectionRounds: 2,
    sendTurn: async () => ({ claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }),
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'correction-exhausted')
  assert.equal(store.getNode('p1', 't1').status, 'awaiting-human')
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.equal(attempt.failure.code, 'correction-exhausted')
  assert.equal(attempt.correctionRounds, 2)
  assert.equal(attempt.evidence.checks[0].exitCode, 1)
})

test('claim blocked：模型主动报阻塞 → blocked(claim 原因)', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd })
  const { executor } = executorFor(store, {
    sendTurn: async () => ({
      claim: { status: 'blocked', summary: '缺少上游契约', code: 'missing-contract' },
      turnStart: 1,
      turnEnd: 2,
    }),
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'missing-contract')
  assert.equal(store.getNode('p1', 't1').blockedReason.code, 'missing-contract')
})

test('用户中止：signal abort → blocked(user-abort)，attempt stopReason=user-abort', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd })
  const controller = new AbortController()
  let startedTurn
  const turnStarted = new Promise((resolve) => { startedTurn = resolve })
  const { executor } = executorFor(store, {
    sendTurn: ({ signal }) => new Promise((resolve, reject) => {
      startedTurn()
      signal.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      })
    }),
  })
  const running = executor.run({
    project: projectOf(cwd),
    nodeId: 't1',
    driverSessionId: 'driver-1',
    signal: controller.signal,
  })
  await turnStarted
  controller.abort()
  const result = await running
  assert.equal(result.ok, false)
  assert.equal(result.code, 'user-abort')
  assert.equal(store.getNode('p1', 't1').status, 'blocked')
  assert.equal(store.getAttempt('p1', 't1', 1).stopReason, 'user-abort')
})

test('会话不可用：ensureSession 失败 → blocked(session-unavailable)，不记 attempt', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd })
  const { executor } = executorFor(store, {
    ensureSession: async () => ({ ok: false, code: 'activation-failed', message: '创建失败' }),
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'session-unavailable')
  assert.equal(store.getNode('p1', 't1').status, 'blocked')
  assert.equal(store.getNode('p1', 't1').blockedReason.code, 'session-unavailable')
  assert.deepEqual(store.listAttempts('p1', 't1'), [])
})

test('sendTurn 抛错：blocked(session-error)，attempt stopReason=error', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd })
  const { executor } = executorFor(store, {
    sendTurn: async () => { throw new Error('boom') },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'session-error')
  assert.equal(store.getAttempt('p1', 't1', 1).stopReason, 'error')
})

test('越界写：scope 外改动 → blocked(scope-violation)，立即停派发', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd, scope: ['src/**'] })
  const { executor } = executorFor(store, {
    sendTurn: async () => {
      await mkdir(join(cwd, 'docs'), { recursive: true })
      await writeFile(join(cwd, 'docs', 'x.md'), 'x\n')
      return { claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'scope-violation')
  assert.equal(store.getNode('p1', 't1').status, 'blocked')
  assert.equal(store.getNode('p1', 't1').blockedReason.code, 'scope-violation')
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.equal(attempt.failure.code, 'scope-violation')
  assert.deepEqual(attempt.evidence.violations, ['docs/x.md'])
})

test('系统改写 .DS_Store：不判越界、不阻断，只记 noise 证据', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd, scope: ['src/**'] })
  // 直接把 .DS_Store 塞进 outOfScope：模拟旧基线 / includeIgnoredDirs 等绕过 walk 过滤的路径，
  // 验证归属层兜底（baseline 已在源头跳过，这里测的是第二道防线）。
  const { executor } = executorFor(store, {
    baselineSnapshot: async () => ({ baselineId: 'b1' }),
    compareSnapshot: async () => ({
      files: [], deleted: [], outOfScope: ['.DS_Store'], diffStat: { added: 0, modified: 1, deleted: 0 },
    }),
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, true)
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.deepEqual(attempt.evidence.violations, [])
  assert.deepEqual(attempt.evidence.noise, ['.DS_Store'])
  assert.deepEqual(attempt.evidence.outOfScope, ['.DS_Store']) // 原始 diff 仍留在证据里
  assert.equal(store.getNode('p1', 't1').status, 'done')
})

test('只读节点：系统改写 .DS_Store 不算它改文件（不判 readonly-violation）', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd, scope: [], readOnly: true })
  const { executor } = executorFor(store, {
    baselineSnapshot: async () => ({ baselineId: 'b1' }),
    compareSnapshot: async () => ({
      files: [], deleted: [], outOfScope: ['.DS_Store'], diffStat: { added: 0, modified: 1, deleted: 0 },
    }),
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, true)
  assert.equal(store.getNode('p1', 't1').status, 'done')
})

test('并发 worker：scope 外但属于其它在途节点 → foreignChange 不阻断', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd, scope: ['src/**'] })
  await store.putNode({
    id: 't2', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'doc', name: '文档',
    status: 'running', scope: ['docs/**'],
  })
  const { executor } = executorFor(store, {
    sendTurn: async () => {
      await mkdir(join(cwd, 'docs'), { recursive: true })
      await writeFile(join(cwd, 'docs', 'x.md'), 'x\n')
      return { claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, true)
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.deepEqual(attempt.evidence.foreignChanges, ['docs/x.md'])
  assert.deepEqual(attempt.evidence.violations, [])
})

test('节点会话复用：重试后 attemptNo 递增且沿用同一 sessionId', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd })
  let attemptSeq = 0
  const sessions = []
  const { executor } = executorFor(store, {
    createAttemptId: () => `attempt-${(attemptSeq += 1)}`,
    ensureSession: async () => {
      sessions.push(true)
      return { ok: true, sessionId: 'session-node-1', created: sessions.length === 1 }
    },
    sendTurn: async () => {
      if (sessions.length === 1) return { claim: { status: 'done' }, turnStart: 1, turnEnd: 2 } // 坏输出
      return { claim: { status: 'done', summary: '第二次成功' }, turnStart: 3, turnEnd: 4 }
    },
  })
  const project = projectOf(cwd)
  const first = await executor.run({ project, nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(first.code, 'bad-output')

  // 人工重试：blocked → ready → queued（P3-09 之前的最小恢复路径）
  await store.transition('p1', 't1', { to: 'ready', event: 'unblock' })
  await store.transition('p1', 't1', { to: 'queued', event: 'dispatch' })
  const second = await executor.run({ project, nodeId: 't1', driverSessionId: 'driver-1' })

  assert.equal(second.ok, true)
  assert.equal(second.attemptNo, 2)
  const attempts = store.listAttempts('p1', 't1')
  assert.equal(attempts.length, 2)
  assert.equal(attempts[1].attemptId, 'attempt-2')
  assert.equal(attempts[1].sessionId, 'session-node-1')
  assert.equal(attempts[1].turnStart, 3)
  assert.equal(store.getNode('p1', 't1').activeSessionId, 'session-node-1')
})

test('非 queued 节点不执行（返回 not-queued，不写 attempt）', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd, status: 'ready' })
  const { executor } = executorFor(store)
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'not-queued')
  assert.equal(store.getNode('p1', 't1').status, 'ready')
  assert.deepEqual(store.listAttempts('p1', 't1'), [])
})


test('P6-02：readOnly 任务照常执行；修改文件 → blocked(readonly-violation)', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd, scope: [], readOnly: true })
  assert.equal(store.getNode('p1', 't1').readOnly, true, 'seed readOnly')
  const { executor } = executorFor(store, {
    sendTurn: async () => {
      await mkdir(join(cwd, 'src'), { recursive: true })
      await writeFile(join(cwd, 'src', 'x.js'), 'x\n')
      return { claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'readonly-violation')
  assert.equal(store.getNode('p1', 't1').status, 'blocked')
  assert.equal(store.getNode('p1', 't1').blockedReason.code, 'readonly-violation')
})

test('P6-02：readOnly 任务无文件改动 → 正常通过', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd, scope: [], readOnly: true })
  const { executor } = executorFor(store, {
    sendTurn: async () => ({
      claim: { status: 'done', summary: '只读检查完成：无写入', changedFiles: [] },
      turnStart: 1,
      turnEnd: 2,
    }),
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, true)
  assert.equal(store.getNode('p1', 't1').status, 'done')
})

test('P6-02：readOnly prompt 明确「执行但不写文件」', () => {
  const { text } = buildAttemptPrompt({
    project: { name: '演示' },
    node: { name: '只读检查', intent: '检查状态', scope: ['.'], acceptance: ['给出结论'], readOnly: true },
    nonce: 'DATA-RO-1',
  })
  assert.equal(text.includes('只读任务（readOnly=true）'), true)
  assert.equal(text.includes('不得修改任何文件'), true)
  assert.equal(text.includes('写范围：无（只读，禁止写入）'), true)
})

test('P6-07：并发 worker 已收尾（节点 done）但 attempt 时间窗重叠 → 仍算 foreignChange', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd, scope: ['src/**'], status: 'queued' })
  // 并发的另一节点已经 done（真机 P5-05：impl-note-model 被先收尾的 impl-ui-markup 误判），
  // 但它的 attempt 与本 attempt 时间窗重叠。
  await store.putNode({
    id: 't2', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'page', name: '界面',
    status: 'done', scope: ['docs/**'],
  })
  await store.putAttempt({
    attemptId: 'attempt-other', projectId: 'p1', nodeId: 't2', attemptNo: 1,
    startedAt: 900, endedAt: 1100, turnStart: 900, turnEnd: 1100, stopReason: 'completed',
  })
  const { executor } = executorFor(store, {
    sendTurn: async () => {
      await mkdir(join(cwd, 'docs'), { recursive: true })
      await writeFile(join(cwd, 'docs', 'x.md'), 'x\n')
      return { claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, true, '先收尾的并发写入不应判越界')
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.deepEqual(attempt.evidence.foreignChanges, ['docs/x.md'])
  assert.deepEqual(attempt.evidence.violations, [])
  assert.equal(attempt.evidence.foreignFrom.includes('t2'), true, 't2 是并发写入者')
  assert.equal(attempt.evidence.foreignFrom.includes('t1'), false)
})

test('P6-07：不重叠的历史 attempt 不背锅——非并发写入仍判 scope-violation', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd, scope: ['src/**'] })
  await store.putNode({
    id: 't2', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'doc', name: '文档',
    status: 'done', scope: ['docs/**'],
  })
  await store.putAttempt({
    attemptId: 'attempt-old', projectId: 'p1', nodeId: 't2', attemptNo: 1,
    startedAt: 10, endedAt: 20, turnStart: 10, turnEnd: 20, stopReason: 'completed',
  })
  const { executor } = executorFor(store, {
    sendTurn: async () => {
      await mkdir(join(cwd, 'docs'), { recursive: true })
      await writeFile(join(cwd, 'docs', 'x.md'), 'x\n')
      return { claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'scope-violation')
})

test('P6-07：readOnly 任务期间并发 worker 写文件 → 不算只读违规', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd, scope: [], readOnly: true })
  await store.putNode({
    id: 't2', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'page', name: '界面',
    status: 'done', scope: ['src/**'],
  })
  await store.putAttempt({
    attemptId: 'attempt-writer', projectId: 'p1', nodeId: 't2', attemptNo: 1,
    startedAt: 900, endedAt: 1100, turnStart: 900, turnEnd: 1100, stopReason: 'completed',
  })
  const { executor } = executorFor(store, {
    sendTurn: async () => {
      await mkdir(join(cwd, 'src'), { recursive: true })
      await writeFile(join(cwd, 'src', 'x.js'), 'x\n')
      return { claim: { status: 'done', summary: '只读完成，未改文件', changedFiles: [] }, turnStart: 1, turnEnd: 2 }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, true, '并发写入不应把只读任务判成 readonly-violation')
  assert.deepEqual(store.getAttempt('p1', 't1', 1).evidence.foreignChanges, ['src/x.js'])
})

test('P6-09：claim 声明了自己改的文件 → 未声明的越界文件只记 unclaimedChanges，不阻断', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd, scope: ['src/**'] })
  const { executor } = executorFor(store, {
    sendTurn: async () => {
      await mkdir(join(cwd, 'src'), { recursive: true })
      await mkdir(join(cwd, 'docs'), { recursive: true })
      await writeFile(join(cwd, 'src', 'a.js'), 'a\n')
      await writeFile(join(cwd, 'docs', 'spec.md'), 'spec\n') // 别人（用户/规划会话）在 attempt 期间写的
      return {
        claim: { status: 'done', summary: '完成', changedFiles: ['src/a.js'] },
        turnStart: 1,
        turnEnd: 2,
      }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, true)
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.deepEqual(attempt.evidence.unclaimedChanges, ['docs/spec.md'])
  assert.deepEqual(attempt.evidence.violations, [])
})

test('P6-09：claim 自己承认越界 → 仍 blocked(scope-violation)', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd, scope: ['src/**'] })
  const { executor } = executorFor(store, {
    sendTurn: async () => {
      await mkdir(join(cwd, 'src'), { recursive: true })
      await mkdir(join(cwd, 'docs'), { recursive: true })
      await writeFile(join(cwd, 'src', 'a.js'), 'a\n')
      await writeFile(join(cwd, 'docs', 'spec.md'), 'spec\n')
      return {
        claim: { status: 'done', summary: '完成', changedFiles: ['src/a.js', 'docs/spec.md'] },
        turnStart: 1,
        turnEnd: 2,
      }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'scope-violation')
  assert.deepEqual(store.getAttempt('p1', 't1', 1).evidence.violations, ['docs/spec.md'])
})

test('P6-09：claim 没声明任何文件（changedFiles=[]）→ 越界仍阻断，不能靠空声明绕过', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd, scope: ['src/**'] })
  const { executor } = executorFor(store, {
    sendTurn: async () => {
      await mkdir(join(cwd, 'docs'), { recursive: true })
      await writeFile(join(cwd, 'docs', 'x.md'), 'x\n')
      return { claim: { status: 'done', summary: '完成', changedFiles: [] }, turnStart: 1, turnEnd: 2 }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'scope-violation')
})

test('P6-12：turn 子代理崩溃（no-claim）→ blocked(no-claim)，attempt stopReason=error', async () => {
  const cwd = await workspace()
  const { store } = await seeded({ cwd })
  const error = new Error('子代理 turn 已结束但未提交 claim')
  error.code = 'no-claim'
  const { executor } = executorFor(store, {
    sendTurn: async () => { throw error },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'no-claim')
  assert.equal(store.getNode('p1', 't1').blockedReason.code, 'no-claim')
  // 失败也要能回看：执行会话在 attempt 开始时就已绑定到节点对话。
  assert.equal(store.getNode('p1', 't1').chatSessionId, 'session-node-1')
  assert.equal(store.getAttempt('p1', 't1', 1).stopReason, 'error')
})

async function isolationWorkspace() {
  const cwd = await workspace()
  await mkdir(join(cwd, 'src'), { recursive: true })
  await writeFile(join(cwd, 'src', 'app.js'), 'export const v = 1\n')
  return cwd
}

test('P6-16：开启 isolateWorktrees → 在隔离副本执行，验收通过后回写主工作区并清理副本', async () => {
  const cwd = await isolationWorkspace()
  const { store } = await seeded({ cwd, scope: ['src/**'] })
  await store.updateProject('p1', { settings: { isolateWorktrees: true } })
  const seen = {}
  const { executor } = executorFor(store, {
    isolation: createWorkspaceIsolation(),
    ensureSession: async ({ cwd: sessionCwd }) => {
      seen.sessionCwd = sessionCwd
      return { ok: true, sessionId: 's-iso', created: true }
    },
    sendTurn: async () => {
      // 子代理在隔离副本里工作：改一个、加一个
      assert.match(seen.sessionCwd, /\.orchestrator\/iso\//)
      await writeFile(join(seen.sessionCwd, 'src', 'app.js'), 'export const v = 2\n')
      await writeFile(join(seen.sessionCwd, 'src', 'extra.js'), 'export const extra = true\n')
      return {
        claim: { status: 'done', summary: '完成', changedFiles: ['src/app.js', 'src/extra.js'] },
        turnStart: 1,
        turnEnd: 2,
      }
    },
  })
  const result = await executor.run({ project: store.getProject('p1'), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, true, JSON.stringify(result).slice(0, 300))
  // 主工作区拿到回写
  assert.equal(await readFile(join(cwd, 'src', 'app.js'), 'utf8'), 'export const v = 2\n')
  assert.equal(await readFile(join(cwd, 'src', 'extra.js'), 'utf8'), 'export const extra = true\n')
  // 隔离副本已清理（父目录 .orchestrator/iso 允许保留，但不应再有 attempt 目录），证据可追溯
  const isoEntries = await readdir(join(cwd, '.orchestrator', 'iso')).catch(() => [])
  assert.deepEqual(isoEntries, [])
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.equal(attempt.evidence.isolation.isolated, true)
  assert.deepEqual(attempt.evidence.applied.files.sort(), ['src/app.js', 'src/extra.js'])
  // 隔离会话不写对话绑定（cwd 是会被回收的副本）；「对话」回看走 session/open 的
  // 「优先最近 attempt 会话」分支，不依赖这个绑定。
  assert.equal(store.getNode('p1', 't1').chatSessionId, null)
})

test('P6-16：回写冲突（主工作区被并发改动）→ blocked(merge-conflict)，不覆盖主工作区', async () => {
  const cwd = await isolationWorkspace()
  const { store } = await seeded({ cwd, scope: ['src/**'] })
  await store.updateProject('p1', { settings: { isolateWorktrees: true } })
  const seen = {}
  const { executor } = executorFor(store, {
    isolation: createWorkspaceIsolation(),
    ensureSession: async ({ cwd: sessionCwd }) => {
      seen.sessionCwd = sessionCwd
      return { ok: true, sessionId: 's-iso', created: true }
    },
    sendTurn: async () => {
      await writeFile(join(seen.sessionCwd, 'src', 'app.js'), 'export const v = 2\n')
      // attempt 期间主工作区被人工编辑
      await writeFile(join(cwd, 'src', 'app.js'), 'export const v = 99 // human\n')
      return { claim: { status: 'done', summary: '完成', changedFiles: ['src/app.js'] }, turnStart: 1, turnEnd: 2 }
    },
  })
  const result = await executor.run({ project: store.getProject('p1'), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'merge-conflict')
  assert.equal(store.getNode('p1', 't1').status, 'blocked')
  assert.equal(store.getNode('p1', 't1').blockedReason.code, 'merge-conflict')
  assert.equal(await readFile(join(cwd, 'src', 'app.js'), 'utf8'), 'export const v = 99 // human\n')
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.deepEqual(attempt.evidence.applyFailure.files, ['src/app.js'])
})

test('P6-16：未开启 isolateWorktrees → 不建隔离副本（走共享工作区）', async () => {
  const cwd = await isolationWorkspace()
  const { store } = await seeded({ cwd, scope: ['src/**'] })
  let preparedCalls = 0
  const fakeIsolation = {
    async prepare() { preparedCalls += 1; return { ok: false, code: 'should-not-call' } },
    async apply() { throw new Error('should-not-call') },
    async discard() {},
  }
  const seen = {}
  const { executor } = executorFor(store, {
    isolation: fakeIsolation,
    ensureSession: async ({ cwd: sessionCwd }) => {
      seen.sessionCwd = sessionCwd
      return { ok: true, sessionId: 's-shared', created: true }
    },
    sendTurn: async () => {
      await writeFile(join(cwd, 'src', 'app.js'), 'export const v = 2\n')
      return { claim: { status: 'done', summary: '完成', changedFiles: ['src/app.js'] }, turnStart: 1, turnEnd: 2 }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, true)
  assert.equal(preparedCalls, 0)
  assert.equal(seen.sessionCwd, undefined, '共享工作区不传 cwd')
})

async function gateSeeded({ status = 'queued' } = {}) {
  const cwd = await workspace()
  const store = createStore(fakeDomain())
  await store.openProject({ id: 'p1', name: '演示', cwd, status: 'running', planVersion: 1, approvedPlanVersion: 1, settings: {} })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({
    id: 'g1', projectId: 'p1', parentId: 'root', kind: 'gate', name: '验收门禁',
    status, acceptance: ['产物齐全'], scope: [], intent: '检查验收文档',
  })
  return { store, cwd }
}

test('P6-17：gate 节点走审批 prompt；claim done → done（不写文件）', async () => {
  const { store, cwd } = await gateSeeded()
  const prompts = []
  const { executor } = executorFor(store, {
    sendTurn: async ({ content }) => {
      prompts.push(content.map((block) => block.text).join('\n'))
      return { claim: { status: 'done', summary: '通过：验收文档齐全' }, turnStart: 1, turnEnd: 2 }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 'g1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, true)
  assert.equal(store.getNode('p1', 'g1').status, 'done')
  assert.match(prompts[0], /审批员/)
  assert.match(prompts[0], /orch_submit_result/)
  assert.match(prompts[0], /通过.*驳回|驳回.*理由/s)
})

test('P6-17：审批员驳回 → blocked(gate-rejected)，不做 continuation、不重试', async () => {
  const { store, cwd } = await gateSeeded()
  let turns = 0
  const { executor } = executorFor(store, {
    sendTurn: async () => {
      turns += 1
      return { claim: { status: 'blocked', code: 'gate-rejected', summary: '验收文档缺少证据链接' }, turnStart: 1, turnEnd: 2 }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 'g1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'gate-rejected')
  assert.equal(turns, 1, '驳回是终态决定，不继续 correction 轮')
  assert.equal(store.getNode('p1', 'g1').status, 'blocked')
  assert.equal(store.getNode('p1', 'g1').blockedReason.code, 'gate-rejected')
  assert.match(store.getNode('p1', 'g1').blockedReason.message, /缺少证据链接/)
})

test('P6-17：审批员未给 code 的驳回默认落 gate-rejected', async () => {
  const { store, cwd } = await gateSeeded()
  const { executor } = executorFor(store, {
    sendTurn: async () => ({ claim: { status: 'blocked', summary: '不通过' }, turnStart: 1, turnEnd: 2 }),
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 'g1', driverSessionId: 'driver-1' })
  assert.equal(result.code, 'gate-rejected')
  assert.equal(store.getNode('p1', 'g1').blockedReason.code, 'gate-rejected')
})

test('P6-17：审批通过/驳回写审计（含审批员会话 id）', async () => {
  const audits = []
  const audit = { async record(entry) { audits.push(entry) } }

  const { store: approveStore, cwd: approveCwd } = await gateSeeded()
  const approverFor = executorFor(approveStore, {
    audit,
    sendTurn: async () => ({ claim: { status: 'done', summary: '通过：产物齐全' }, turnStart: 1, turnEnd: 2 }),
  })
  const approved = await approverFor.executor.run({ project: projectOf(approveCwd), nodeId: 'g1', driverSessionId: 'driver-1' })
  assert.equal(approved.ok, true)
  const approveEntry = audits.find((entry) => entry.action === 'approval:node:approve')
  assert.ok(approveEntry !== undefined)
  assert.equal(approveEntry.actor.id, 'session-node-1')
  assert.equal(approveEntry.target.nodeId, 'g1')
  assert.equal(approveEntry.result.ok, true)
  assert.match(approveEntry.detail.summary, /产物齐全/)

  const rejectStore = (await gateSeeded()).store
  const rejectCwd = await workspace()
  const rejectApprover = executorFor(rejectStore, {
    audit,
    sendTurn: async () => ({ claim: { status: 'blocked', code: 'gate-rejected', summary: '缺少证据' }, turnStart: 1, turnEnd: 2 }),
  })
  // 用同一 cwd 的 project 对象即可（gateSeeded 已建 store/cwd；此处直接复用）
  const rejected = await rejectApprover.executor.run({
    project: { id: 'p1', name: '演示', cwd: rejectCwd, status: 'running', planVersion: 1, approvedPlanVersion: 1, settings: {} },
    nodeId: 'g1', driverSessionId: 'driver-1',
  })
  assert.equal(rejected.code, 'gate-rejected')
  const rejectEntry = audits.find((entry) => entry.action === 'approval:node:reject')
  assert.ok(rejectEntry !== undefined)
  assert.equal(rejectEntry.result.ok, false)
  assert.equal(rejectEntry.detail.code, 'gate-rejected')
})


test('S7：危险 checks → blocked(unsafe-check)，不创建任何会话', async () => {
  const cwd = await workspace()
  const { store } = await seeded({
    cwd,
    checks: [{ id: 'c1', name: '读私钥', command: 'cat ~/.ssh/id_rsa', kind: 'cmd' }],
  })
  const { executor, calls } = executorFor(store)
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver' })
  assert.equal(result.code, 'unsafe-check')
  assert.equal(result.status, 'blocked')
  assert.equal(calls.ensure, 0)
  const node = store.getNode('p1', 't1')
  assert.equal(node.status, 'blocked')
  assert.equal(node.blockedReason.code, 'unsafe-check')
  assert.equal(store.listAttempts('p1', 't1').length, 0)
})

// ---------------------------------------------------------------------------
// P7 token 压缩改动（不改既有语义，只减少无效轮次/尝试）
// ---------------------------------------------------------------------------

test('prompt：隔离 attempt 明确「只改副本、禁止写回主工作区」（P7）', () => {
  const isolationDir = '/tmp/main/.orchestrator/iso/t1-attempt-1'
  const { text } = buildAttemptPrompt({
    project: { name: '演示', cwd: '/tmp/main' },
    node: { name: '文档', scope: ['docs/01.md'] },
    isolation: { isolated: true, dir: isolationDir },
  })
  assert.match(text, /隔离执行/)
  assert.equal(text.includes(isolationDir), true)
  assert.match(text, /禁止写入主工作区 \/tmp\/main/)
  assert.match(text, /cp\/mv/)
  // 非隔离（共享工作区）保持旧 prompt，不出现隔离段落。
  const shared = buildAttemptPrompt({ project: { name: '演示', cwd: '/tmp/main' }, node: { name: '文档' } })
  assert.equal(shared.text.includes('隔离执行'), false)
  // worker preset 关掉 runtime context 后，非隔离 attempt 在 prompt 里显式给工作目录。
  assert.equal(shared.text.includes('工作目录：/tmp/main'), true)
})

test('continuation：引擎拒收原因写进数据块（tamper 等分支没有 failed 项也不盲改）（P7）', () => {
  const { text } = buildContinuationPrompt({
    project: { name: '演示' },
    node: { name: '需求' },
    round: 2,
    claim: { status: 'done', summary: '改了文档' },
    acceptance: { ok: false, failed: [], rate: 0, threshold: 1 },
    evidence: { files: ['docs/01-requirements.md'] },
    reason: { code: 'acceptance-tampered', message: '验收文件被修改：docs/01-requirements.md' },
  })
  assert.match(text, /失败原因：acceptance-tampered/)
  assert.match(text, /验收文件被修改/)
  // 没有 reason 时不伪造原因（保持旧形状）。
  const legacy = buildContinuationPrompt({
    node: { name: '需求' }, round: 1, claim: { status: 'done', summary: 'x' },
    acceptance: { ok: false, failed: [] }, evidence: { files: [] },
  })
  assert.equal(legacy.text.includes('失败原因'), false)
})

test('attempt：tamper 拒收走 continuation 时带上真实原因（不再只给 claim）（P7）', async () => {
  const cwd = await workspace()
  const { store } = await seeded({
    cwd,
    scope: ['test/**'],
    checks: [{ id: 'verify', type: 'cmd', cmd: 'node -e "process.exit(0)"', paths: ['test/**'] }],
  })
  const contents = []
  let turn = 0
  const { executor } = executorFor(store, {
    maxCorrectionRounds: 1,
    sendTurn: async (input) => {
      turn += 1
      contents.push(input.content[0].text)
      await mkdir(join(cwd, 'test'), { recursive: true })
      await writeFile(join(cwd, 'test', 'verify.mjs'), 'export {}\n')
      return { claim: { status: 'done', summary: '完成', changedFiles: ['test/verify.mjs'] }, turnStart: turn, turnEnd: turn + 1 }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.code, 'correction-exhausted')
  assert.equal(contents.length, 2)
  assert.match(contents[0], /执行 worker/)
  assert.match(contents[1], /失败原因：acceptance-tampered/)
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.equal(attempt.failure.code, 'correction-exhausted')
  assert.match(attempt.failure.message, /验收文件被修改/)
})

test('attempt：tokenMeter 用量按 attempt 累计进 attempt.cost（含 continuation 轮）（P7）', async () => {
  const cwd = await workspace()
  const { store } = await seeded({
    cwd,
    checks: [{ id: 'fail', type: 'cmd', cmd: 'node -e "process.exit(1)"' }],
  })
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  const { executor } = executorFor(store, {
    maxCorrectionRounds: 1,
    ensureSession: async () => ({
      ok: true,
      sessionId: 's-token',
      created: true,
      measure: () => ({ ...usage }),
    }),
    sendTurn: async () => {
      usage.inputTokens += 100
      usage.cacheReadTokens += 1000
      usage.outputTokens += 20
      return { claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }
    },
  })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.code, 'correction-exhausted')
  const attempt = store.getAttempt('p1', 't1', 1)
  // 两轮各新增 input 100 + cacheRead 1000、output 20。
  assert.equal(attempt.cost.tokensIn, 2200)
  assert.equal(attempt.cost.tokensOut, 40)
})

test('attempt：expectedDuration / settings.turnTimeoutMs 作为 turn 超时下传（默认行为不变）（P7）', async () => {
  const cwd = await workspace()
  const withNode = await seeded({ cwd, expectedDuration: 900_000 })
  const seenNode = []
  const first = executorFor(withNode.store, {
    sendTurn: async (input) => {
      seenNode.push(input.timeoutMs)
      return { claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }
    },
  })
  await first.executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.deepEqual(seenNode, [900_000])

  // 短于默认 10 分钟的 expectedDuration 不缩短超时（否则普通任务更容易超时重跑）。
  const cwdShort = await workspace()
  const shortNode = await seeded({ cwd: cwdShort, expectedDuration: 60_000 })
  const seenShort = []
  const shortExecutor = executorFor(shortNode.store, {
    sendTurn: async (input) => {
      seenShort.push(input.timeoutMs)
      return { claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }
    },
  })
  await shortExecutor.executor.run({ project: projectOf(cwdShort), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.deepEqual(seenShort, [600_000])

  const cwd2 = await workspace()
  const withSetting = await seeded({ cwd: cwd2 })
  const seenProject = []
  const second = executorFor(withSetting.store, {
    sendTurn: async (input) => {
      seenProject.push(input.timeoutMs)
      return { claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }
    },
  })
  await second.executor.run({
    project: { ...projectOf(cwd2), settings: { turnTimeoutMs: 1_200_000 } },
    nodeId: 't1',
    driverSessionId: 'driver-1',
  })
  assert.deepEqual(seenProject, [1_200_000])

  // 都没配置时不下传 timeoutMs（turn-port 用默认 10min，行为与旧版一致）。
  const cwd3 = await workspace()
  const plain = await seeded({ cwd: cwd3 })
  const seenPlain = []
  const third = executorFor(plain.store, {
    sendTurn: async (input) => {
      seenPlain.push(input.timeoutMs)
      return { claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }
    },
  })
  await third.executor.run({ project: projectOf(cwd3), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.deepEqual(seenPlain, [undefined])
})
