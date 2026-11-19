import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ATTEMPT_SCHEMA,
  NODE_SCHEMA,
  NOTIFICATION_SCHEMA,
  PROJECT_SCHEMA,
  stripHostManagedFields,
} from '../src/host/domain.js'

// ---------------------------------------------------------------------------
// P3-01 存储 v2：project/node 新增执行字段 + attempts/notifications 记录。
//
// v1 已落库的记录没有新增字段，写入路径（PROJECT_SCHEMA / NODE_SCHEMA）
// 必须把它们归一化成默认值，读路径（storage 域 schema）保持 optional 以兼容打开。
// ---------------------------------------------------------------------------

/** 与 storage v1 里现有记录同形的 project（没有 P3 新增字段）。 */
const legacyProject = {
  id: 'p1',
  name: '演示',
  cwd: '/tmp/demo',
  brief: '',
  status: 'planning',
  planVersion: 1,
  approvedPlanVersion: null,
  planApprovals: [],
  plannerSessionId: null,
  plannerSandboxPinned: null,
  settings: {},
  createdAt: 1793994000000,
  updatedAt: 1793994000001,
}

/** 与 storage v1 里现有记录同形的节点。 */
const legacyNode = {
  id: 'root',
  projectId: 'p1',
  parentId: null,
  kind: 'project',
  name: '演示',
  status: 'draft',
  intent: '',
  executor: '',
  acceptance: [],
  scope: [],
  system: false,
  collapsed: false,
  order: 0,
  chatSessionId: null,
  chatParentSessionId: null,
  chatSandboxPinned: null,
  createdAt: 1793994000000,
  updatedAt: 1793994000001,
}

test('PROJECT_SCHEMA 给 v1 记录补出 statusReason/budgetUsed 默认值', () => {
  const parsed = PROJECT_SCHEMA.parse(legacyProject)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.value.statusReason, null)
  assert.deepEqual(parsed.value.budgetUsed, {
    attemptsRecorded: 0,
    attemptsRetryCounted: 0,
    attemptsBudgetCounted: 0,
    tokensIn: 0,
    tokensOut: 0,
    activeMs: 0,
    reservedTokens: 0,
    dayTokensUsed: 0,
  })
})

test('PROJECT_SCHEMA 归一化 statusReason/budgetUsed 并忽略非法值', () => {
  const parsed = PROJECT_SCHEMA.parse({
    ...legacyProject,
    status: 'paused',
    statusReason: { code: 'budget-exhausted', message: '预算耗尽', at: 123, by: 'human' },
    budgetUsed: { tokensIn: 12, attemptsRecorded: 3, tokensOut: -1, unknown: 7 },
  })
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value.statusReason, {
    code: 'budget-exhausted',
    message: '预算耗尽',
    at: 123,
    by: 'human',
  })
  assert.equal(parsed.value.budgetUsed.tokensIn, 12)
  assert.equal(parsed.value.budgetUsed.attemptsRecorded, 3)
  assert.equal(parsed.value.budgetUsed.tokensOut, 0) // 负数按 0 处理
  assert.equal(Object.hasOwn(parsed.value.budgetUsed, 'unknown'), false)

  // 非对象/缺 code 的 statusReason 归一为 null（状态机才是 paused/blocked 的必填校验处）
  assert.equal(PROJECT_SCHEMA.parse({ ...legacyProject, statusReason: 'x' }).value.statusReason, null)
  assert.equal(PROJECT_SCHEMA.parse({ ...legacyProject, statusReason: { message: 'x' } }).value.statusReason, null)
})

test('NODE_SCHEMA 给 v1 节点补出执行字段', () => {
  const parsed = NODE_SCHEMA.parse({ ...legacyNode, estimateFiles: 4 })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.value.activeSessionId, null)
  assert.equal(parsed.value.lastAttemptId, null)
  assert.deepEqual(parsed.value.estimate, { files: 4, minutes: null, tokens: null })
  assert.equal(parsed.value.retryPolicy, null)
  assert.equal(parsed.value.expectedDuration, null)
  assert.deepEqual(parsed.value.checks, [])
})

test('NODE_SCHEMA 归一化 activeSessionId/lastAttemptId/estimate/retryPolicy/expectedDuration', () => {
  const parsed = NODE_SCHEMA.parse({
    ...legacyNode,
    activeSessionId: 'session-1',
    lastAttemptId: 'attempt-1',
    estimate: { files: 3, minutes: 20, tokens: 9000 },
    retryPolicy: { kind: 'manual', consumesAttempt: false, backoffMs: 500 },
    expectedDuration: 600000,
    checks: [{ id: 'build', type: 'cmd', cmd: 'npm run build', required: true }],
  })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.value.activeSessionId, 'session-1')
  assert.equal(parsed.value.lastAttemptId, 'attempt-1')
  assert.deepEqual(parsed.value.estimate, { files: 3, minutes: 20, tokens: 9000 })
  // kind 合法则保留；显式 false 的 consumesAttempt 不被默认值覆盖
  assert.deepEqual(parsed.value.retryPolicy, {
    kind: 'manual',
    consumesAttempt: false,
    backoffMs: 500,
    maxAttempts: null,
  })
  assert.equal(parsed.value.expectedDuration, 600000)
  assert.equal(parsed.value.checks.length, 1)

  // 非法值归一到安全的默认（存储边界不因脏数据假死）
  const dirty = NODE_SCHEMA.parse({
    ...legacyNode,
    retryPolicy: { kind: 'nope', backoffMs: -1 },
    expectedDuration: -5,
    estimate: { files: -1, minutes: 'soon', tokens: 12.6 },
  })
  assert.equal(dirty.ok, true)
  assert.equal(dirty.value.retryPolicy.kind, 'auto')
  assert.equal(dirty.value.retryPolicy.backoffMs, 0)
  assert.equal(dirty.value.expectedDuration, null)
  assert.deepEqual(dirty.value.estimate, { files: null, minutes: null, tokens: 13 })
})

test('agent 写入边界剥掉 host 管理的会话/attempt 字段', () => {
  const stripped = stripHostManagedFields({
    id: 'n1',
    name: '登录',
    activeSessionId: 'session-x',
    lastAttemptId: 'attempt-x',
    chatSessionId: 'session-y',
    chatParentSessionId: 'driver-z',
    chatSandboxPinned: true,
  })
  assert.deepEqual(stripped, { id: 'n1', name: '登录' })
  // 非对象原样返回
  assert.equal(stripHostManagedFields(null), null)
  assert.equal(stripHostManagedFields('x'), 'x')
})

test('ATTEMPT_SCHEMA 归一化 attempt 默认值', () => {
  const parsed = ATTEMPT_SCHEMA.parse({ attemptId: 'a1', projectId: 'p1', nodeId: 't1', attemptNo: 1 })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.value.trigger, 'initial')
  assert.equal(parsed.value.retention, 'full')
  assert.deepEqual(parsed.value.cost, { tokensIn: 0, tokensOut: 0, ms: 0 })
  assert.equal(parsed.value.nodeVersion, null)
  assert.equal(parsed.value.sessionId, null)
  assert.equal(parsed.value.turnStart, null)
  assert.equal(parsed.value.turnEnd, null)
  assert.equal(parsed.value.endedAt, null)
  assert.equal(parsed.value.stopReason, null)
  assert.equal(parsed.value.result, null)
  assert.equal(parsed.value.failure, null)
  assert.equal(parsed.value.evidence, null)
  assert.ok(Number.isFinite(parsed.value.startedAt))
})

test('ATTEMPT_SCHEMA 拒绝非法 attempt 输入', () => {
  const base = { attemptId: 'a1', projectId: 'p1', nodeId: 't1', attemptNo: 1 }
  assert.equal(ATTEMPT_SCHEMA.parse(null).ok, false)
  assert.equal(ATTEMPT_SCHEMA.parse({ projectId: 'p1', nodeId: 't1', attemptNo: 1 }).ok, false)
  assert.equal(ATTEMPT_SCHEMA.parse({ ...base, nodeId: '' }).ok, false)
  assert.equal(ATTEMPT_SCHEMA.parse({ ...base, attemptNo: 0 }).ok, false)
  assert.equal(ATTEMPT_SCHEMA.parse({ ...base, attemptNo: 1.5 }).ok, false)
  assert.equal(ATTEMPT_SCHEMA.parse({ ...base, trigger: 'wat' }).ok, false)
  assert.equal(ATTEMPT_SCHEMA.parse({ ...base, stopReason: 'wat' }).ok, false)
})

test('ATTEMPT_SCHEMA 保留证据/结果/成本等结构化字段', () => {
  const parsed = ATTEMPT_SCHEMA.parse({
    attemptId: 'a2',
    projectId: 'p1',
    nodeId: 't1',
    attemptNo: 2,
    trigger: 'retry',
    nodeVersion: 3,
    sessionId: 'session-1',
    turnStart: 10,
    turnEnd: 20,
    startedAt: 5,
    endedAt: 21,
    stopReason: 'completed',
    result: { status: 'done', summary: '完成', changedFiles: ['src/a.js'] },
    failure: { code: 'checks-failed', message: 'tests 未过' },
    cost: { tokensIn: 123, tokensOut: 45, ms: 678 },
    evidence: { baselineId: 'b1', files: ['src/a.js'] },
    retention: 'summary',
  })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.value.trigger, 'retry')
  assert.equal(parsed.value.nodeVersion, 3)
  assert.equal(parsed.value.sessionId, 'session-1')
  assert.deepEqual(parsed.value.result, { status: 'done', summary: '完成', changedFiles: ['src/a.js'] })
  assert.deepEqual(parsed.value.failure, { code: 'checks-failed', message: 'tests 未过' })
  assert.deepEqual(parsed.value.cost, { tokensIn: 123, tokensOut: 45, ms: 678 })
  assert.deepEqual(parsed.value.evidence, { baselineId: 'b1', files: ['src/a.js'] })
  assert.equal(parsed.value.retention, 'summary')
})

test('NOTIFICATION_SCHEMA 归一化通知并拒绝缺主键/缺类型的输入', () => {
  const parsed = NOTIFICATION_SCHEMA.parse({
    dedupeKey: 'awaiting:t1:gate',
    projectId: 'p1',
    kind: 'awaiting-human',
    message: '节点等待人工处理',
  })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.value.nodeId, null)
  assert.equal(parsed.value.deliveredAt, null)
  assert.equal(parsed.value.ackedAt, null)
  assert.ok(Number.isFinite(parsed.value.createdAt))

  assert.equal(NOTIFICATION_SCHEMA.parse(null).ok, false)
  assert.equal(NOTIFICATION_SCHEMA.parse({ projectId: 'p1', kind: 'x', message: 'm' }).ok, false)
  assert.equal(NOTIFICATION_SCHEMA.parse({ dedupeKey: 'k', projectId: 'p1', message: 'm' }).ok, false)
  assert.equal(NOTIFICATION_SCHEMA.parse({ dedupeKey: 'k', projectId: '', kind: 'x', message: 'm' }).ok, false)
})
