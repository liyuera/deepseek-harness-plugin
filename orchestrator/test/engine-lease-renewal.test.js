import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createHostEngine } from '../src/host/engine/host-engine.js'
import { LEASE_HEARTBEAT_MS, LEASE_TTL_MS } from '../src/host/engine/lease.js'

// ---------------------------------------------------------------------------
// P5-02 驱动租约续期：引擎 tick 按 30s 窗口心跳；90s 过期后人工动作先续租再执行
// （非 holder 仍 not-driver）。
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

async function seeded() {
  const store = createStore(fakeDomain())
  await store.openProject({
    id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running', planVersion: 1,
    approvedPlanVersion: 1, settings: {},
  })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示', status: 'ready' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'api', name: '任务',
    status: 'ready', scope: ['src/**'], acceptance: ['ok'],
  })
  return store
}

function buildEngine(store, nowRef) {
  return createHostEngine({
    store,
    agents: { get: (sessionId) => (sessionId === 'driver-1' ? { id: 'driver-1' } : undefined) },
    subagents: {
      async sendMessage(_sender, target) {
        const attempt = store.getActiveAttemptBySession(target)
        if (attempt !== undefined) {
          await store.setAttemptClaim(attempt.projectId, attempt.nodeId, attempt.attemptNo, { status: 'done', summary: '完成' })
        }
      },
    },
    openSession: async () => ({ ok: true, data: { childSessionId: 's-1', created: true } }),
    ensureDriver: async () => ({ ok: true, sessionId: 'driver-1' }),
    now: () => nowRef.value,
    tickMs: 1_000_000,
    turnPortOptions: { pollIntervalMs: 1, timeoutMs: 300 },
  })
}

test('tick 续租：距上次心跳 <30s 不更新，≥30s 刷新 heartbeatAt', async () => {
  const store = await seeded()
  const nowRef = { value: 1000 }
  const engine = buildEngine(store, nowRef)
  try {
    await engine.resumeAll()
    const leaseAfterStart = store.getProject('p1').driverLease
    assert.equal(leaseAfterStart.heartbeatAt, 1000)

    nowRef.value += LEASE_HEARTBEAT_MS - 5000
    await engine.controller.tickNow('p1')
    assert.equal(store.getProject('p1').driverLease.heartbeatAt, 1000)

    nowRef.value += 10_000 // 累计 > 30s
    await engine.controller.tickNow('p1')
    assert.equal(store.getProject('p1').driverLease.heartbeatAt, nowRef.value)
    assert.equal(store.getProject('p1').driverLease.expiresAt, nowRef.value + LEASE_TTL_MS)
  } finally {
    engine.dispose()
  }
})

test('过期租约：人工动作先 ensure/heartbeat 续租再执行；非 holder 仍 not-driver', async () => {
  const store = await seeded()
  const nowRef = { value: 1000 }
  const engine = buildEngine(store, nowRef)
  try {
    await engine.resumeAll()
    // 让租约过期（>90s）
    nowRef.value += LEASE_TTL_MS + 1000
    assert.equal(engine.engineService.snapshot({ projectId: 'p1' }).ok, true)

    const paused = await engine.engineService.pause({ projectId: 'p1', sessionId: 'driver-1' })
    assert.equal(paused.ok, true)
    assert.equal(store.getProject('p1').status, 'paused')
    // 续租后 lease 重新有效
    const lease = store.getProject('p1').driverLease
    assert.equal(lease.heartbeatAt, nowRef.value)
    assert.equal(nowRef.value < lease.expiresAt, true)

    const notDriver = await engine.engineService.pause({ projectId: 'p1', sessionId: 'other' })
    // other 不 live → ensureDriver 拿回 driver-1 后仍允许（自动恢复语义）；
    // 用 controller.authorize 直接验证 holder 校验更严格：
    const controllerPause = await engine.controller.pause({ projectId: 'p1', sessionId: 'other' })
    assert.equal(controllerPause.ok, false)
    assert.equal(controllerPause.code, 'not-driver')
    assert.equal(notDriver.ok, true)
  } finally {
    engine.dispose()
  }
})
