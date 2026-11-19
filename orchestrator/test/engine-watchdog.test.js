import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../src/host/store.js'
import {
  STALL_WINDOW_MS,
  createWatchdog,
  evaluateStall,
  lastActivityAt,
  stallWindowFor,
} from '../src/host/engine/watchdog.js'

// ---------------------------------------------------------------------------
// P3-10 停滞与看门狗（spec §8.10.3）
//
// - `stalled` 是 running 上的健康标志（非持久终态），默认 20min 无活动派生；
// - 先向会话发自检 ping，仍无活动 → 通知升级（phase/人工），**永不自动 failed**；
// - 心跳来源：attempt/turn 活动、progress/checkpoint、工作区文件 mtime；
// - `expectedDuration` 声明后按声明值监控。
// ---------------------------------------------------------------------------

const MINUTE = 60 * 1000
const BASE = 1_800_000_000_000 // 固定时间戳，测试可完全控制 now

const dirs = []
after(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), 'orch-watchdog-'))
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

test('lastActivityAt 取所有心跳来源的最大值', () => {
  const value = lastActivityAt({
    attempt: { startedAt: BASE + 100, turnStart: BASE + 200, turnEnd: BASE + 300 },
    progressAt: BASE + 400,
    checkpointAt: BASE + 500,
    fileMtimes: [BASE + 600, BASE + 700],
  })
  assert.equal(value, BASE + 700)
  assert.equal(lastActivityAt({}), null)
  assert.equal(lastActivityAt({ attempt: { startedAt: BASE + 1 }, fileMtimes: [BASE + 2] }), BASE + 2)
})

test('stallWindowFor：expectedDuration 覆盖默认 20min', () => {
  assert.equal(STALL_WINDOW_MS, 20 * MINUTE)
  assert.equal(stallWindowFor({}), STALL_WINDOW_MS)
  assert.equal(stallWindowFor({ expectedDuration: 2 * 60 * MINUTE }), 2 * 60 * MINUTE)
  assert.equal(stallWindowFor({ expectedDuration: -1 }), STALL_WINDOW_MS)
})

test('evaluateStall：只在 running 上派生，活动刷新即解除', () => {
  const running = { status: 'running' }
  const stale = evaluateStall({
    node: running,
    attempt: { startedAt: BASE - 21 * MINUTE },
    now: BASE,
  })
  assert.equal(stale.stalled, true)
  assert.equal(stale.silentMs, 21 * MINUTE)
  assert.equal(stale.windowMs, STALL_WINDOW_MS)

  const fresh = evaluateStall({
    node: running,
    attempt: { startedAt: BASE - 5 * MINUTE },
    now: BASE,
  })
  assert.equal(fresh.stalled, false)

  const active = evaluateStall({
    node: running,
    attempt: { startedAt: BASE - 21 * MINUTE },
    now: BASE,
    progressAt: BASE - 1 * MINUTE,
  })
  assert.equal(active.stalled, false)

  // 非 running（blocked/verifying）不派生 stalled
  assert.equal(evaluateStall({ node: { status: 'blocked' }, attempt: { startedAt: BASE - 60 * MINUTE }, now: BASE }).stalled, false)
  assert.equal(evaluateStall({ node: { status: 'verifying' }, attempt: { startedAt: BASE - 60 * MINUTE }, now: BASE }).stalled, false)
  // 没有可判定的活动时间 → 不武断判停滞
  assert.equal(evaluateStall({ node: running, attempt: null, now: BASE }).stalled, false)
  // expectedDuration 声明后按声明值监控
  assert.equal(evaluateStall({
    node: { status: 'running', expectedDuration: 2 * 60 * MINUTE },
    attempt: { startedAt: BASE - 30 * MINUTE },
    now: BASE,
  }).stalled, false)
})

// ---------------------------------------------------------------------------
// Watchdog tick：ping → 升级通知；活动刷新；单飞；永不 failed
// ---------------------------------------------------------------------------

async function seeded() {
  const cwd = await workspace()
  const store = createStore(fakeDomain())
  await store.openProject({
    id: 'p1', name: '演示', cwd, status: 'running', planVersion: 1, approvedPlanVersion: 1, settings: {},
  })
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'api', name: '登录', status: 'running',
  })
  await store.putAttempt({
    attemptId: 'attempt-1',
    projectId: 'p1',
    nodeId: 't1',
    attemptNo: 1,
    trigger: 'initial',
    sessionId: 'session-1',
    startedAt: BASE - 21 * MINUTE,
  })
  return store
}

function loadStateFrom(store, extras = {}) {
  return () => {
    const items = []
    for (const project of store.listProjects()) {
      for (const node of store.listNodes(project.id)) {
        if (node.status !== 'running') continue
        const attempt = store.listAttempts(project.id, node.id)
          .filter((item) => item.endedAt === null || item.endedAt === undefined)
          .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0]
        items.push({ projectId: project.id, node, attempt, ...(extras[node.id] ?? {}) })
      }
    }
    return { items }
  }
}

function harness(store, { nowRef, stallWindowMs = STALL_WINDOW_MS, extras = {}, pingImpl } = {}) {
  const calls = { ping: [], notify: [], stalled: [] }
  const watchdog = createWatchdog({
    loadState: loadStateFrom(store, extras),
    now: () => nowRef.value,
    stallWindowMs,
    ping: async (input) => {
      calls.ping.push(input)
      if (pingImpl !== undefined) await pingImpl(input)
    },
    notify: async (input) => {
      calls.notify.push(input)
      await store.putNotification({
        dedupeKey: input.dedupeKey,
        projectId: input.projectId,
        nodeId: input.nodeId,
        kind: input.kind ?? 'stalled',
        message: input.message ?? 'stalled',
      })
    },
    markStalled: async (input) => {
      calls.stalled.push(input)
      await store.setNodeStalled(input.projectId, input.nodeId, input.stalled)
    },
  })
  return { watchdog, calls }
}

test('watchdog：先 ping，第二个窗口后升级通知，不自动 failed', async () => {
  const store = await seeded()
  const nowRef = { value: BASE }
  const extras = { t1: { progressAt: BASE - 21 * MINUTE } }
  const { watchdog, calls } = harness(store, { nowRef, extras })

  const first = await watchdog.tick()
  assert.equal(first.skipped, false)
  assert.equal(first.stalled.length, 1)
  assert.equal(first.pinged.length, 1)
  assert.equal(calls.ping.length, 1)
  assert.equal(calls.ping[0].sessionId, 'session-1')
  assert.equal(calls.ping[0].attemptId, 'attempt-1')
  assert.equal(calls.notify.length, 0)
  assert.deepEqual(first.failed, [])
  assert.equal(store.getNode('p1', 't1').status, 'running') // 不自动 failed
  assert.equal(store.getNode('p1', 't1').stalled, true)

  // 同一窗口内不重复 ping / 不升级
  const second = await watchdog.tick()
  assert.equal(calls.ping.length, 1)
  assert.equal(calls.notify.length, 0)
  assert.equal(second.escalated.length, 0)

  // 再过一个窗口仍无活动 → 通知升级（只一次）
  nowRef.value = BASE + STALL_WINDOW_MS + 1
  const third = await watchdog.tick()
  assert.equal(third.escalated.length, 1)
  assert.equal(calls.notify.length, 1)
  assert.match(calls.notify[0].dedupeKey, /^stalled:t1/)
  const notifications = store.listNotifications('p1')
  assert.equal(notifications.length, 1)
  assert.equal(store.getNode('p1', 't1').status, 'running')

  nowRef.value += STALL_WINDOW_MS + 1
  const fourth = await watchdog.tick()
  assert.equal(fourth.escalated.length, 0)
  assert.equal(store.listNotifications('p1').length, 1)
})

test('watchdog：活动刷新后解除 stalled；再次停滞重新 ping', async () => {
  const store = await seeded()
  const nowRef = { value: BASE }
  const extras = { t1: { progressAt: BASE - 21 * MINUTE } }
  const { watchdog, calls } = harness(store, { nowRef, extras })

  await watchdog.tick()
  assert.equal(store.getNode('p1', 't1').stalled, true)

  // 心跳前进：progress 更新到当前 → 解除 stalled，并清掉提醒标记
  extras.t1.progressAt = BASE
  nowRef.value = BASE + MINUTE
  const refreshed = await watchdog.tick()
  assert.equal(refreshed.stalled.length, 0)
  assert.equal(store.getNode('p1', 't1').stalled, false)

  // 再静默一个窗口 → 重新 ping（不是沿用旧标记）
  nowRef.value += 21 * MINUTE
  const again = await watchdog.tick()
  assert.equal(again.pinged.length, 1)
  assert.equal(calls.ping.length, 2)
})

test('watchdog：tick 单飞，未结束时的新 tick 直接跳过', async () => {
  const store = await seeded()
  const nowRef = { value: BASE }
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const { watchdog } = harness(store, { nowRef, pingImpl: async () => { await gate } })
  const first = watchdog.tick()
  const second = await watchdog.tick()
  assert.equal(second.skipped, true)
  assert.equal(second.reason, 'tick-in-flight')
  release()
  const done = await first
  assert.equal(done.skipped, false)
})
