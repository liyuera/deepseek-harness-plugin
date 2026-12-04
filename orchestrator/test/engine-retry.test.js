import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../src/host/store.js'
import { createAttemptExecutor } from '../src/host/engine/attempt.js'
import {
  MAX_ATTEMPTS,
  classifyFailure,
  decideRetry,
} from '../src/host/engine/retry.js'
import { transitionTarget } from '../src/host/engine/state.js'

// ---------------------------------------------------------------------------
// P3-09 重试与 crash（spec §8.5 / §8.10.4）
//
// - 失败码分类（auto/manual/none + 是否计重试）；
// - 崩溃重试 = 初次 + 3 次（共 4 个 attempt），同会话优先，2 次后 retry-new-session；
// - 4 次仍失败 → failed(crash)；user-abort / 会话不可用不自动重试、不计重试。
// ---------------------------------------------------------------------------

const dirs = []
after(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), 'orch-retry-'))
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

const projectOf = (cwd) => ({
  id: 'p1', name: '演示', cwd, status: 'running', planVersion: 1, approvedPlanVersion: 1, settings: {},
})

async function seeded(cwd) {
  const store = createStore(fakeDomain())
  await store.openProject(projectOf(cwd))
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'api', name: '登录', status: 'queued',
    scope: ['src/**'], acceptance: ['ok'], checks: [], intent: '实现登录',
  })
  return store
}

function executorFor(store, overrides = {}) {
  let attemptSeq = 0
  return createAttemptExecutor({
    store,
    ensureSession: async () => ({ ok: true, sessionId: 'session-node-1', created: true }),
    sendTurn: async () => ({ claim: { status: 'done', summary: '完成' }, turnStart: 1, turnEnd: 2 }),
    createAttemptId: () => `attempt-${(attemptSeq += 1)}`,
    now: () => 1000,
    ...overrides,
  })
}

const errorWith = (code, message = code) => {
  const error = new Error(message)
  error.code = code
  return error
}

test('failures 分类：auto 计入重试，manual/none 不计', () => {
  for (const code of ['timeout', 'bad-output', 'session-error', 'crash', 'checks-failed']) {
    const policy = classifyFailure(code)
    assert.equal(policy.retryable, true, code)
    assert.equal(policy.consumesAttempt, true, code)
  }
  for (const code of ['user-abort', 'interrupted', 'correction-exhausted', 'session-unavailable', 'capacity', 'driver-offline']) {
    const policy = classifyFailure(code)
    assert.equal(policy.retryable, false, code)
    assert.equal(policy.consumesAttempt, false, code)
  }
  for (const code of ['scope-violation', 'foreign-change']) {
    const policy = classifyFailure(code)
    assert.equal(policy.retryable, false, code)
    assert.equal(policy.kind, 'none', code)
  }
  assert.equal(classifyFailure('unknown-code').retryable, false)
})

test('decideRetry：初次+3、同会话优先、2 次后 retry-new-session、耗尽 failed(crash)', () => {
  assert.equal(MAX_ATTEMPTS, 4)
  const failed = (code = 'timeout') => ({ failure: { code } })

  const first = decideRetry({ attempts: [], failure: { code: 'timeout' } })
  assert.equal(first.retry, true)
  assert.equal(first.trigger, 'retry')

  const second = decideRetry({ attempts: [failed()], failure: { code: 'timeout' } })
  assert.equal(second.retry, true)
  assert.equal(second.trigger, 'retry')

  // 已失败 2 次 → 换新会话重试（sessionReuse.maxAttemptsBeforeReset 默认 2）
  const third = decideRetry({ attempts: [failed(), failed()], failure: { code: 'bad-output' } })
  assert.equal(third.retry, true)
  assert.equal(third.trigger, 'retry-new-session')

  const exhausted = decideRetry({ attempts: [failed(), failed(), failed(), failed()], failure: { code: 'timeout' } })
  assert.equal(exhausted.retry, false)
  assert.equal(exhausted.action, 'failed')
  assert.equal(exhausted.code, 'crash')

  const aborted = decideRetry({ attempts: [], failure: { code: 'user-abort' } })
  assert.equal(aborted.retry, false)
  assert.equal(aborted.action, 'manual')

  // 历史里 non-retry attempt 不计入崩溃预算：user-abort 之后仍有 1 次崩溃预算
  const mixed = decideRetry({
    attempts: [{ failure: { code: 'user-abort' } }, failed(), failed(), failed()],
    failure: { code: 'timeout' },
  })
  assert.equal(mixed.retry, true)
  assert.equal(mixed.counted, 3)
  const full = decideRetry({
    attempts: [failed(), failed(), failed(), failed()],
    failure: { code: 'timeout' },
  })
  assert.equal(full.action, 'failed')
})

test('runWithRetry：timeout 后同会话重试成功，attempt trigger=retry', async () => {
  const cwd = await workspace()
  const store = await seeded(cwd)
  let turnNo = 0
  const sendTurn = async () => {
    turnNo += 1
    if (turnNo === 1) throw errorWith('timeout', 'turn 超时')
    return { claim: { status: 'done', summary: '第二次成功' }, turnStart: turnNo, turnEnd: turnNo }
  }
  const executor = executorFor(store, { sendTurn })

  const result = await executor.runWithRetry({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })

  assert.equal(result.ok, true)
  assert.equal(result.status, 'done')
  const attempts = store.listAttempts('p1', 't1')
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0].failure.code, 'timeout')
  assert.equal(attempts[1].trigger, 'retry')
  assert.equal(attempts[1].result.summary, '第二次成功')
  assert.equal(store.getNode('p1', 't1').lastAttemptId, 'attempt-2')
})

test('runWithRetry：连续崩溃 4 次 → failed(crash)', async () => {
  const cwd = await workspace()
  const store = await seeded(cwd)
  let turnNo = 0
  const sendTurn = async () => {
    turnNo += 1
    throw errorWith('timeout', `第 ${turnNo} 次超时`)
  }
  const executor = executorFor(store, { sendTurn })

  const result = await executor.runWithRetry({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })

  assert.equal(result.ok, false)
  assert.equal(result.status, 'failed')
  assert.equal(result.code, 'crash')
  assert.equal(turnNo, 4)
  assert.equal(store.listAttempts('p1', 't1').length, 4)
  assert.equal(store.getNode('p1', 't1').status, 'failed')
})

test('runWithRetry：2 次失败后 retry-new-session，清理旧会话绑定', async () => {
  const cwd = await workspace()
  const store = await seeded(cwd)
  await store.setNodeChat('p1', 't1', {
    chatSessionId: 'session-old', chatParentSessionId: 'driver-1', chatSandboxPinned: true,
  })
  const ensureCalls = []
  let turnNo = 0
  const executor = executorFor(store, {
    ensureSession: async (input) => {
      ensureCalls.push(input.forceNewSession === true)
      return { ok: true, sessionId: `session-${ensureCalls.length}`, created: ensureCalls.length > 1 }
    },
    sendTurn: async () => {
      turnNo += 1
      if (turnNo <= 2) throw errorWith('bad-output', '坏输出')
      return { claim: { status: 'done', summary: '成功' }, turnStart: turnNo, turnEnd: turnNo }
    },
  })

  const result = await executor.runWithRetry({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, true)
  assert.equal(turnNo, 3)
  assert.deepEqual(ensureCalls, [false, false, true])
  const attempts = store.listAttempts('p1', 't1')
  assert.equal(attempts.length, 3)
  assert.equal(attempts[2].trigger, 'retry-new-session')
  // retry-new-session 前清掉旧 chat 绑定（保证 sessions 服务真的新建会话，而不是复用旧的），
  // attempt 开始后再把**新会话**绑回去：节点对话始终指向最近一次真正执行的子智能体。
  assert.equal(store.getNode('p1', 't1').chatSessionId, 'session-3')
})

test('runWithRetry：user-abort / 会话不可用不自动重试、不计重试', async () => {
  const cwd = await workspace()
  const store = await seeded(cwd)
  const abortedError = new Error('aborted')
  abortedError.name = 'AbortError'
  const executor = executorFor(store, { sendTurn: async () => { throw abortedError } })
  const aborted = await executor.runWithRetry({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(aborted.code, 'user-abort')
  assert.equal(store.listAttempts('p1', 't1').length, 1)
  assert.equal(store.getNode('p1', 't1').status, 'blocked')

  const store2 = await seeded(await workspace())
  const executor2 = executorFor(store2, { ensureSession: async () => ({ ok: false, code: 'activation-failed' }) })
  const unavailable = await executor2.runWithRetry({
    project: projectOf((await workspace())), nodeId: 't1', driverSessionId: 'driver-1',
  })
  assert.equal(unavailable.code, 'session-unavailable')
  assert.equal(store2.listAttempts('p1', 't1').length, 0)
})

test('state machine：blocked --give-up--> failed', () => {
  assert.equal(transitionTarget('blocked', 'give-up'), 'failed')
})
