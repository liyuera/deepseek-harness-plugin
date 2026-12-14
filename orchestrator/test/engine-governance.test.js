import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import {
  DEFAULT_BUDGET,
  breakerThreshold,
  budgetLimits,
  evaluateBudget,
  reserveBudget,
  settleBudget,
} from '../src/host/engine/budget.js'
import {
  LEASE_HEARTBEAT_MS,
  LEASE_TTL_MS,
  createLease,
  driverAuthorization,
  heartbeatLease,
  leaseValid,
} from '../src/host/engine/lease.js'
import { createGovernor } from '../src/host/engine/governance.js'

// ---------------------------------------------------------------------------
// P3-11 预算 / 熔断 / 租约（spec §8.6 / §8.9）
//
// - 三层预算 attempts/tokens/activeHours + dayTokens；attempt 前 reserve、结束 settle；
//   超预算 → 项目 paused(budget-exhausted)，**不 failed**；
// - 驱动租约 30s 心跳 / 90s 过期；人工动作不是 lease holder → not-driver；
// - 连续失败 ≥ breaker.consecutiveFailures（默认 3）→ paused + 通知。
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

const projectOf = (patch = {}) => ({
  id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running', planVersion: 1, approvedPlanVersion: 1,
  settings: {}, ...patch,
})

async function seededProject(patch = {}) {
  const store = createStore(fakeDomain())
  await store.openProject(projectOf(patch))
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'api', name: '登录', status: 'running',
  })
  return store
}

test('lease：30s 心跳 / 90s 过期 / 心跳续期', () => {
  assert.equal(LEASE_HEARTBEAT_MS, 30_000)
  assert.equal(LEASE_TTL_MS, 90_000)
  const lease = createLease({ sessionId: 'session-1', now: 1000 })
  assert.equal(lease.sessionId, 'session-1')
  assert.equal(lease.expiresAt, 1000 + LEASE_TTL_MS)
  assert.equal(leaseValid(lease, 1000 + LEASE_TTL_MS - 1), true)
  assert.equal(leaseValid(lease, 1000 + LEASE_TTL_MS), false)
  const renewed = heartbeatLease(lease, 2000)
  assert.equal(renewed.sessionId, 'session-1')
  assert.equal(renewed.expiresAt, 2000 + LEASE_TTL_MS)
  assert.equal(leaseValid(undefined, 1000), false)
})

test('driverAuthorization：过期/非 lease holder 都是 not-driver', () => {
  const lease = createLease({ sessionId: 'session-1', now: 1000 })
  assert.deepEqual(driverAuthorization({ lease, sessionId: 'session-1', now: 1001 }), { ok: true })
  const wrong = driverAuthorization({ lease, sessionId: 'other', now: 1001 })
  assert.equal(wrong.ok, false)
  assert.equal(wrong.code, 'not-driver')
  const expired = driverAuthorization({ lease, sessionId: 'session-1', now: 1000 + LEASE_TTL_MS })
  assert.equal(expired.ok, false)
  assert.equal(expired.code, 'not-driver')
  assert.equal(expired.expired, true)
  assert.equal(driverAuthorization({ lease: null, sessionId: 'session-1', now: 1000 }).code, 'not-driver')
})

test('budget：默认限额与 settings.budget 覆盖', () => {
  assert.deepEqual(budgetLimits(projectOf()), DEFAULT_BUDGET)
  const limits = budgetLimits(projectOf({ settings: { budget: { attempts: 5, tokens: 1000, activeHours: 2, dayTokens: 500 } } }))
  assert.deepEqual(limits, { attempts: 5, tokens: 1000, activeHours: 2, dayTokens: 500 })
})

test('budget：reserve 检查 attempts/tokens/dayTokens，settle 累计并释放预留', () => {
  const project = projectOf({
    budgetUsed: {
      attemptsRecorded: 0, attemptsRetryCounted: 0, attemptsBudgetCounted: 1,
      tokensIn: 100, tokensOut: 50, activeMs: 0, reservedTokens: 0, dayTokensUsed: 150,
    },
    settings: { budget: { attempts: 2, tokens: 1000, activeHours: 24, dayTokens: 800 } },
  })
  const first = reserveBudget({ project, estimateTokens: 200 })
  assert.equal(first.ok, true)
  assert.equal(first.budgetUsed.reservedTokens, 200)

  const settled = settleBudget({
    project: { ...project, budgetUsed: first.budgetUsed },
    cost: { tokensIn: 30, tokensOut: 10 },
    activeMs: 5000,
    reservedTokens: 200,
    retry: false,
  })
  assert.equal(settled.budgetUsed.attemptsRecorded, 1)
  assert.equal(settled.budgetUsed.attemptsBudgetCounted, 2) // reserve 已占名额，settle 不重复计数
  assert.equal(settled.budgetUsed.tokensIn, 130)
  assert.equal(settled.budgetUsed.tokensOut, 60)
  assert.equal(settled.budgetUsed.dayTokensUsed, 190)
  assert.equal(settled.budgetUsed.activeMs, 5000)
  assert.equal(settled.budgetUsed.reservedTokens, 0)

  // attempts 超限：attemptsBudgetCounted(1)+1 > attempts(2) 不超；再 +1 就超
  const exhausted = evaluateBudget({
    project: { ...project, budgetUsed: { ...first.budgetUsed, attemptsBudgetCounted: 2 } },
  })
  assert.equal(exhausted.ok, false)
  assert.deepEqual(exhausted.reasons, ['attempts'])

  // 日 token 超限
  const dayTokens = evaluateBudget({
    project: { ...project, budgetUsed: { ...first.budgetUsed, attemptsBudgetCounted: 0, dayTokensUsed: 700 } },
    estimateTokens: 200,
  })
  assert.equal(dayTokens.ok, false)
  assert.deepEqual(dayTokens.reasons, ['day-tokens'])
})

test('breakerThreshold：默认 3，可由 settings.breaker 覆盖', () => {
  assert.equal(breakerThreshold(projectOf()), 3)
  assert.equal(breakerThreshold(projectOf({ settings: { breaker: { consecutiveFailures: 2 } } })), 2)
})

// ---------------------------------------------------------------------------
// Governor：把预算/熔断/租约接到 store
// ---------------------------------------------------------------------------

test('governor：预算耗尽 → 项目 paused(budget-exhausted)，节点不 failed', async () => {
  const store = await seededProject({ settings: { budget: { attempts: 1, tokens: 1_000_000, activeHours: 24, dayTokens: 8_000_000 } } })
  const governor = createGovernor({ store, now: () => 1000 })

  const reserved = await governor.reserveAttempt({ projectId: 'p1', estimateTokens: 100 })
  assert.equal(reserved.ok, true)
  assert.equal(store.getProject('p1').budgetUsed.reservedTokens, 100)

  // 第二个 attempt 超 attempts 预算 → pause
  const blocked = await governor.reserveAttempt({ projectId: 'p1', estimateTokens: 100 })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'budget-exhausted')
  const project = store.getProject('p1')
  assert.equal(project.status, 'paused')
  assert.equal(project.statusReason.code, 'budget-exhausted')
  assert.equal(store.getNode('p1', 't1').status, 'running') // 不 failed
})

test('governor：settle 累计 tokens/activeMs/dayTokens', async () => {
  const store = await seededProject()
  const governor = createGovernor({ store, now: () => 1000 })
  await governor.reserveAttempt({ projectId: 'p1', estimateTokens: 50 })
  const settled = await governor.settleAttempt({
    projectId: 'p1',
    cost: { tokensIn: 40, tokensOut: 10 },
    activeMs: 9000,
    reservedTokens: 50,
  })
  assert.equal(settled.ok, true)
  const budget = store.getProject('p1').budgetUsed
  assert.equal(budget.tokensIn, 40)
  assert.equal(budget.tokensOut, 10)
  assert.equal(budget.dayTokensUsed, 50)
  assert.equal(budget.activeMs, 9000)
  assert.equal(budget.reservedTokens, 0)
  assert.equal(budget.attemptsRecorded, 1)
})

test('governor：连续失败 3 次熔断 → paused(breaker) + 通知；成功重置计数', async () => {
  const store = await seededProject()
  const notices = []
  const governor = createGovernor({
    store,
    now: () => 1000,
    notify: async (input) => { notices.push(input) },
  })

  assert.equal((await governor.recordResult({ projectId: 'p1', ok: false, failureCode: 'timeout' })).consecutiveFailures, 1)
  assert.equal((await governor.recordResult({ projectId: 'p1', ok: true })).consecutiveFailures, 0)
  assert.equal((await governor.recordResult({ projectId: 'p1', ok: false, failureCode: 'timeout' })).consecutiveFailures, 1)
  assert.equal((await governor.recordResult({ projectId: 'p1', ok: false, failureCode: 'session-error' })).consecutiveFailures, 2)
  const tripped = await governor.recordResult({ projectId: 'p1', ok: false, failureCode: 'timeout' })
  assert.equal(tripped.ok, false)
  assert.equal(tripped.paused, true)
  const project = store.getProject('p1')
  assert.equal(project.status, 'paused')
  assert.equal(project.statusReason.code, 'breaker')
  assert.equal(notices.length, 1)
  assert.equal(notices[0].kind, 'state')
  assert.match(notices[0].dedupeKey, /^state:p1:paused:breaker/)
  assert.equal(store.getNode('p1', 't1').status, 'running')
})

test('governor：心跳续租与 not-driver 授权', async () => {
  const store = await seededProject()
  let nowValue = 1000
  const governor = createGovernor({ store, now: () => nowValue })

  await governor.heartbeat({ projectId: 'p1', sessionId: 'driver-1' })
  const lease = store.getProject('p1').driverLease
  assert.equal(lease.sessionId, 'driver-1')
  assert.equal(lease.expiresAt, 1000 + LEASE_TTL_MS)

  assert.deepEqual(governor.authorize({ projectId: 'p1', sessionId: 'driver-1' }), { ok: true })
  assert.equal(governor.authorize({ projectId: 'p1', sessionId: 'driver-2' }).code, 'not-driver')

  nowValue = 1000 + LEASE_TTL_MS
  assert.equal(governor.authorize({ projectId: 'p1', sessionId: 'driver-1' }).code, 'not-driver')
  assert.equal(governor.authorize({ projectId: 'p1', sessionId: 'driver-1' }).expired, true)

  await governor.heartbeat({ projectId: 'p1', sessionId: 'driver-1' })
  assert.deepEqual(governor.authorize({ projectId: 'p1', sessionId: 'driver-1' }), { ok: true })
})

test('budget（P7）：token 上限只对显式配置生效，未配置项目不会被默认 5M/8M 暂停', () => {
  const used = {
    attemptsRecorded: 0, attemptsRetryCounted: 0, attemptsBudgetCounted: 1,
    tokensIn: 90_000_000, tokensOut: 10_000_000, activeMs: 0, reservedTokens: 0, dayTokensUsed: 100_000_000,
  }
  // 未配置 budget：attempts/activeHours 默认仍生效，token/dayTokens 不拦截（保持既有行为）。
  const plain = projectOf({ budgetUsed: used })
  assert.deepEqual(evaluateBudget({ project: plain }).reasons, [])
  assert.deepEqual(budgetLimits(plain), DEFAULT_BUDGET)

  // 显式配置后才按配置值拦截（tokens 超 → tokens；dayTokens 超 → day-tokens）。
  const configured = projectOf({
    budgetUsed: used,
    settings: { budget: { tokens: 5_000_000, dayTokens: 8_000_000 } },
  })
  assert.deepEqual(evaluateBudget({ project: configured }).reasons, ['tokens', 'day-tokens'])

  // 只配 tokens：dayTokens 未配置不额外拦截，tokens 仍拦截。
  const onlyTokens = projectOf({
    budgetUsed: used,
    settings: { budget: { tokens: 5_000_000 } },
  })
  assert.deepEqual(evaluateBudget({ project: onlyTokens }).reasons, ['tokens'])
})
