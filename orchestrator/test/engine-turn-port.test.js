import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createSessionTurnPort } from '../src/host/engine/turn-port.js'

// ---------------------------------------------------------------------------
// P3-13 宿主 turn 端口：subagents.sendMessage + claim（attempt.claim/claimedAt）
// 作为一轮 turn 的完成信号；超时/中止折成带 code 的异常。
// ---------------------------------------------------------------------------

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

async function seeded({ sessionId = 's-1' } = {}) {
  const store = createStore(fakeDomain())
  await store.openProject({
    id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running', planVersion: 1, approvedPlanVersion: 1, settings: {},
  })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'api', name: '登录', status: 'running',
  })
  await store.putAttempt({
    attemptId: 'attempt-1', projectId: 'p1', nodeId: 't1', attemptNo: 1,
    trigger: 'initial', sessionId, startedAt: 1000,
  })
  return store
}

const driverAgent = { id: 'driver-1' }
const content = [{ type: 'text', text: '做一个登录' }]

function harness(store, { sleep, nowRef, childStatus = null, idleGraceMs } = {}) {
  const sent = []
  const interrupted = []
  let clock = 1000
  const now = nowRef ?? (() => clock)
  const child = childStatus === null ? undefined : { id: 's-1', status: childStatus }
  const port = createSessionTurnPort({
    store,
    agents: {
      get: (sessionId) => {
        if (sessionId === 'driver-1') return driverAgent
        if (child !== undefined && sessionId === 's-1') return child
        return undefined
      },
    },
    subagents: {
      async sendMessage(sender, target, body, options) {
        sent.push({ sender, target, body, options })
      },
      async interrupt(target, options) {
        interrupted.push({ target, options })
      },
    },
    now,
    pollIntervalMs: 50,
    timeoutMs: 100,
    ...(Number.isInteger(idleGraceMs) ? { idleGraceMs } : {}),
    sleep: sleep ?? (async (ms) => { clock += ms }),
  })
  return { port, sent, interrupted, child, advance: (ms) => { clock += ms } }
}

test('sendTurn：投递后轮询 claim，claimedAt 前进即返回', async () => {
  const store = await seeded()
  const { port, sent } = harness(store, {
    sleep: async () => {
      await store.setAttemptClaim('p1', 't1', 1, { status: 'done', summary: '完成' })
    },
  })
  const result = await port.sendTurn({
    sessionId: 's-1', driverSessionId: 'driver-1', content, attempt: { attemptId: 'attempt-1', attemptNo: 1 },
  })
  assert.equal(sent.length, 1)
  assert.equal(sent[0].sender, driverAgent)
  assert.equal(sent[0].target, 's-1')
  assert.deepEqual(sent[0].body, content)
  assert.equal(result.claim.summary, '完成')
  assert.ok(Number.isFinite(result.turnStart))
})

test('sendTurn：无 claim → timeout', async () => {
  const store = await seeded()
  const { port } = harness(store)
  await assert.rejects(
    port.sendTurn({ sessionId: 's-1', driverSessionId: 'driver-1', content, attempt: { attemptId: 'attempt-1' } }),
    (error) => {
      assert.equal(error.code, 'timeout')
      return true
    },
  )
})

test('sendTurn：signal 中止 → AbortError', async () => {
  const store = await seeded()
  const controller = new AbortController()
  const { port } = harness(store, {
    sleep: async () => { controller.abort() },
  })
  await assert.rejects(
    port.sendTurn({
      sessionId: 's-1', driverSessionId: 'driver-1', content, signal: controller.signal,
      attempt: { attemptId: 'attempt-1' },
    }),
    (error) => {
      assert.equal(error.name, 'AbortError')
      return true
    },
  )
})

test('sendTurn：驱动离线 / 无进行中 attempt 拒绝', async () => {
  const store = await seeded()
  const { port, sent } = harness(store)
  await assert.rejects(
    port.sendTurn({ sessionId: 's-1', driverSessionId: 'offline', content }),
    (error) => error.code === 'driver-offline',
  )
  assert.equal(sent.length, 0)
  await assert.rejects(
    port.sendTurn({ sessionId: 'other', driverSessionId: 'driver-1', content }),
    (error) => error.code === 'no-active-attempt',
  )
})

test('abort：走 subagents.interrupt（ancestor 授权）', async () => {
  const store = await seeded()
  const { port, interrupted } = harness(store)
  await port.abort({ sessionId: 's-1', driverSessionId: 'driver-1' })
  assert.equal(interrupted.length, 1)
  assert.equal(interrupted[0].target, 's-1')
  assert.equal(interrupted[0].options.kind, 'ancestor')
  assert.equal(interrupted[0].options.agent, driverAgent)
})

test('P6-12：子会话 running→idle 且未 claim → 立即 no-claim（不再等 10 分钟超时）', async () => {
  const store = await seeded()
  const { port, child } = harness(store, {
    childStatus: 'running',
    timeoutMs: 60_000,
    sleep: async () => {
      // 第一次轮询：子代理正常运行；第二次：turn 结束但没有 claim（模拟子代理崩溃）。
      child.status = 'idle'
    },
  })
  await assert.rejects(
    port.sendTurn({ sessionId: 's-1', driverSessionId: 'driver-1', content, attempt: { attemptId: 'attempt-1' } }),
    (error) => {
      assert.equal(error.code, 'no-claim')
      assert.match(error.message, /未提交 claim/)
      return true
    },
  )
})

test('P6-12：投递后宽限期内子会话一直 idle → no-claim（消息未被消费）', async () => {
  const store = await seeded()
  const { port } = harness(store, { childStatus: 'idle', idleGraceMs: 60, timeoutMs: 60_000 })
  await assert.rejects(
    port.sendTurn({ sessionId: 's-1', driverSessionId: 'driver-1', content, attempt: { attemptId: 'attempt-1' } }),
    (error) => {
      assert.equal(error.code, 'no-claim')
      assert.match(error.message, /仍未开始 turn/)
      return true
    },
  )
})

test('P6-12：子会话转 idle 的同一步 claim 已写入 → 仍按成功返回（不误杀）', async () => {
  const store = await seeded()
  const { port, child } = harness(store, {
    childStatus: 'running',
    timeoutMs: 60_000,
    sleep: async () => {
      child.status = 'idle'
      await store.setAttemptClaim('p1', 't1', 1, { status: 'done', summary: '完成' })
    },
  })
  const result = await port.sendTurn({
    sessionId: 's-1', driverSessionId: 'driver-1', content, attempt: { attemptId: 'attempt-1', attemptNo: 1 },
  })
  assert.equal(result.claim.summary, '完成')
})

test('P6-12b：拿不到 agent.status 时用 whenIdle() 判定 turn 结束（no-claim）', async () => {
  const store = await seeded()
  let idleResolve
  const idlePromise = new Promise((resolve) => { idleResolve = resolve })
  const child = { id: 's-1', whenIdle: () => idlePromise } // 没有 status 字段
  const port = createSessionTurnPort({
    store,
    agents: { get: (id) => (id === 'driver-1' ? driverAgent : id === 's-1' ? child : undefined) },
    subagents: { async sendMessage() { /* 永不 claim */ } },
    pollIntervalMs: 5,
    timeoutMs: 60_000,
    idleConfirmMs: 10,
    sleep: async (ms) => { await new Promise((resolve) => setTimeout(resolve, ms)) },
  })
  const pending = port.sendTurn({
    sessionId: 's-1', driverSessionId: 'driver-1', content, attempt: { attemptId: 'attempt-1' },
  })
  // 投递后一拍挂上 whenIdle，再让它兑现（模拟 turn 结束）
  setTimeout(() => { idleResolve() }, 30)
  await assert.rejects(pending, (error) => {
    assert.equal(error.code, 'no-claim')
    assert.match(error.message, /已停稳/)
    return true
  })
})

test('sendTurn（P7）：timeoutMs 可按 turn 覆盖，默认值不变', async () => {
  const store = await seeded()
  const { port } = harness(store)
  await assert.rejects(
    port.sendTurn({
      sessionId: 's-1', driverSessionId: 'driver-1', content, timeoutMs: 500,
      attempt: { attemptId: 'attempt-1' },
    }),
    (error) => {
      assert.equal(error.code, 'timeout')
      assert.match(error.message, /500ms/)
      return true
    },
  )
  await assert.rejects(
    port.sendTurn({ sessionId: 's-1', driverSessionId: 'driver-1', content, attempt: { attemptId: 'attempt-1' } }),
    (error) => {
      assert.equal(error.code, 'timeout')
      assert.match(error.message, /100ms/, '未传 timeoutMs 时沿用端口默认值')
      return true
    },
  )
})
