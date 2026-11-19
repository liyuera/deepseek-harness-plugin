import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../src/host/store.js'
import { createAttemptExecutor } from '../src/host/engine/attempt.js'
import { claimMismatch, evaluateAcceptance } from '../src/host/engine/acceptance.js'

// ---------------------------------------------------------------------------
// P3-08 验收 / continuation（spec §8.10.2）
//
// - checks 加权完成率 + required 全过 + threshold 才算 done；
// - 不达标 → 同一会话发 continuation（同一个 attempt，不新增 attemptNo），最多 5 轮；
// - 耗尽 → awaiting-human + 通知（不自动 failed）；
// - 谎报 claim（changedFiles 与基线证据不符）同样触发 continuation。
// ---------------------------------------------------------------------------

const dirs = []
after(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), 'orch-acceptance-'))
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

async function seeded({ cwd, checks = [], scope = ['src/**'] }) {
  const store = createStore(fakeDomain())
  await store.openProject(projectOf(cwd))
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'api', name: '登录', status: 'queued',
    scope, acceptance: ['ok'], checks, intent: '实现登录',
  })
  return store
}

function executorFor(store, overrides = {}) {
  let attemptSeq = 0
  return createAttemptExecutor({
    store,
    ensureSession: async () => ({ ok: true, sessionId: 'session-node-1', created: true }),
    createAttemptId: () => `attempt-${(attemptSeq += 1)}`,
    now: () => 1000,
    ...overrides,
  })
}

const fileCheck = (path, extra = {}) => ({ id: 'file', type: 'file', path, ...extra })

test('evaluateAcceptance：加权完成率 + required 全过 + threshold', () => {
  // 全过
  const allPass = evaluateAcceptance({
    checks: [{ id: 'a', weight: 2 }, { id: 'b', weight: 1 }],
    results: [{ id: 'a', ok: true }, { id: 'b', ok: true }],
  })
  assert.equal(allPass.ok, true)
  assert.equal(allPass.rate, 1)

  // required 失败：完成率虽高也不通过
  const requiredFail = evaluateAcceptance({
    checks: [{ id: 'a', weight: 1, required: true }, { id: 'b', weight: 9 }],
    results: [{ id: 'a', ok: false, message: 'build 失败' }, { id: 'b', ok: true }],
    threshold: 0.5,
  })
  assert.equal(requiredFail.ok, false)
  assert.equal(requiredFail.rate, 0.9)
  assert.deepEqual(requiredFail.requiredFailed.map((entry) => entry.id), ['a'])

  // 非 required 加权部分通过：threshold 0.5 时 0.5 算通过
  const partial = evaluateAcceptance({
    checks: [{ id: 'a', weight: 1 }, { id: 'b', weight: 1 }],
    results: [{ id: 'a', ok: false }, { id: 'b', ok: true }],
    threshold: 0.5,
  })
  assert.equal(partial.ok, true)
  assert.equal(partial.rate, 0.5)

  // 缺结果 = 未通过；空 checks = 直接通过
  assert.equal(evaluateAcceptance({ checks: [{ id: 'a' }], results: [] }).ok, false)
  assert.equal(evaluateAcceptance({ checks: [], results: [] }).ok, true)
})

test('claimMismatch：claim 声称改了文件但证据无改动 → 拆穿', () => {
  assert.equal(claimMismatch({ status: 'done', changedFiles: [] }, { files: [] }), null)
  const mismatch = claimMismatch(
    { status: 'done', changedFiles: ['src/a.js'] },
    { files: [], outOfScope: [], deleted: [] },
  )
  assert.equal(mismatch.code, 'claim-mismatch')
  const matched = claimMismatch(
    { status: 'done', changedFiles: ['src/a.js'] },
    { files: ['src/a.js'], outOfScope: [], deleted: [] },
  )
  assert.equal(matched, null)
})

test('checks 失败 → 同会话 continuation 修复后 done（同一个 attempt）', async () => {
  const cwd = await workspace()
  const store = await seeded({ cwd, checks: [fileCheck('src/a.js')] })
  let turnNo = 0
  const sendTurn = async ({ content }) => {
    turnNo += 1
    if (turnNo === 1) {
      assert.equal(content[0].text.includes('orch_submit_result'), true)
      return { claim: { status: 'done', summary: '第一轮' }, turnStart: 10, turnEnd: 11 }
    }
    await mkdir(join(cwd, 'src'), { recursive: true })
    await writeFile(join(cwd, 'src', 'a.js'), 'a\n')
    assert.equal(content[0].text.includes('验收未通过'), true)
    assert.equal(content[0].text.includes('file'), true)
    return { claim: { status: 'done', summary: '第二轮', changedFiles: ['src/a.js'] }, turnStart: 20, turnEnd: 21 }
  }
  const { executor } = { executor: executorFor(store, { sendTurn }) }

  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })

  assert.equal(result.ok, true)
  assert.equal(result.status, 'done')
  assert.equal(result.attemptNo, 1)
  assert.equal(turnNo, 2) // 初次 + 1 轮 continuation
  assert.equal(store.listAttempts('p1', 't1').length, 1) // 不新增 attempt
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.equal(attempt.correctionRounds, 1)
  assert.equal(attempt.result.summary, '第二轮')
  assert.equal(attempt.turnStart, 10)
  assert.equal(attempt.turnEnd, 21)
  assert.equal(store.getNode('p1', 't1').status, 'done')
})

test('continuation 耗尽 → awaiting-human + 通知，不自动 failed', async () => {
  const cwd = await workspace()
  const store = await seeded({ cwd, checks: [fileCheck('src/missing.js')] })
  let turnNo = 0
  const sendTurn = async () => {
    turnNo += 1
    return { claim: { status: 'done', summary: `第 ${turnNo} 轮` }, turnStart: turnNo, turnEnd: turnNo }
  }
  const executor = executorFor(store, { sendTurn, maxCorrectionRounds: 2 })

  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })

  assert.equal(result.ok, false)
  assert.equal(result.code, 'correction-exhausted')
  assert.equal(result.status, 'awaiting-human')
  assert.equal(turnNo, 3) // 初次 + 2 轮 continuation
  const attempt = store.getAttempt('p1', 't1', 1)
  assert.equal(store.listAttempts('p1', 't1').length, 1)
  assert.equal(attempt.correctionRounds, 2)
  assert.equal(attempt.failure.code, 'correction-exhausted')
  const node = store.getNode('p1', 't1')
  assert.equal(node.status, 'awaiting-human')
  const notifications = store.listNotifications('p1')
  assert.equal(notifications.length, 1)
  assert.match(notifications[0].dedupeKey, /^awaiting:t1:/)
  assert.equal(notifications[0].kind, 'awaiting-human')
})

test('谎报 claim（changedFiles 与证据不符）被拆穿并进入 continuation', async () => {
  const cwd = await workspace()
  const store = await seeded({ cwd, checks: [] })
  let turnNo = 0
  const sendTurn = async () => {
    turnNo += 1
    if (turnNo === 1) {
      return { claim: { status: 'done', summary: '改了', changedFiles: ['src/a.js'] }, turnStart: 1, turnEnd: 2 }
    }
    await mkdir(join(cwd, 'src'), { recursive: true })
    await writeFile(join(cwd, 'src', 'a.js'), 'a\n')
    return { claim: { status: 'done', summary: '真的改了', changedFiles: ['src/a.js'] }, turnStart: 3, turnEnd: 4 }
  }
  const executor = executorFor(store, { sendTurn })

  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, true)
  assert.equal(turnNo, 2)
  assert.equal(store.getAttempt('p1', 't1', 1).correctionRounds, 1)
})

test('continuation 中模型报 blocked → 节点 blocked（不无限重试）', async () => {
  const cwd = await workspace()
  const store = await seeded({ cwd, checks: [fileCheck('src/missing.js')] })
  let turnNo = 0
  const sendTurn = async () => {
    turnNo += 1
    if (turnNo === 1) return { claim: { status: 'done', summary: '第一轮' }, turnStart: 1, turnEnd: 2 }
    return { claim: { status: 'blocked', summary: '修不动了', code: 'gave-up' }, turnStart: 3, turnEnd: 4 }
  }
  const executor = executorFor(store, { sendTurn })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'gave-up')
  assert.equal(store.getNode('p1', 't1').status, 'blocked')
  assert.equal(store.getAttempt('p1', 't1', 1).failure.code, 'gave-up')
})

test('threshold < 1：加权部分通过即可 done', async () => {
  const cwd = await workspace()
  await mkdir(join(cwd, 'src'), { recursive: true })
  await writeFile(join(cwd, 'src', 'a.js'), 'a\n')
  const store = await seeded({
    cwd,
    checks: [
      { id: 'a', type: 'file', path: 'src/a.js', weight: 1 },
      { id: 'b', type: 'file', path: 'src/missing.js', weight: 1 },
    ],
  })
  const sendTurn = async () => ({
    claim: { status: 'done', summary: '完成' },
    turnStart: 1,
    turnEnd: 2,
  })
  const executor = executorFor(store, { sendTurn, threshold: 0.5 })
  const result = await executor.run({ project: projectOf(cwd), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(result.ok, true)
  assert.equal(result.status, 'done')
  assert.equal(store.getAttempt('p1', 't1', 1).correctionRounds, 0)
})
