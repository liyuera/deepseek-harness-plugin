/**
 * P7：tokenMeter → attempt.cost → 预算结算 的宿主接线回归。
 *
 * 之前 attempt.cost 恒为 {0,0}，settleAttempt 也不传 cost，导致 budgetUsed 的
 * tokensIn/tokensOut/dayTokensUsed 永远是 0、token 预算从未生效。这里用假
 * tokenMeter 锁住：attempt 记录真实用量 + 项目 budgetUsed 按用量累计 + 未配置
 * token 上限的项目不会被默认 5M/8M 暂停。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createHostEngine } from '../src/host/engine/host-engine.js'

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
  return { table }
}

async function addProject(store, id, { settings = {}, tasks = 1 } = {}) {
  await store.openProject({
    id, name: id, cwd: '/tmp/' + id, status: 'running', planVersion: 1, approvedPlanVersion: 1, settings,
  })
  await store.putNode({ id: id + '-root', projectId: id, parentId: null, kind: 'project', name: id, status: 'ready' })
  for (let index = 1; index <= tasks; index += 1) {
    await store.putNode({
      id: id + '-t' + index, projectId: id, parentId: id + '-root', kind: 'task', cat: 'api',
      name: id + '-任务' + index, status: 'ready', scope: ['src/t' + index + '/**'], acceptance: ['ok'],
    })
  }
}

/** 每个 turn 的假 provider 用量：input 100 + cacheRead 1000 + output 20。 */
function usageOfTurn(turn) {
  return {
    inputTokens: 100 * turn,
    outputTokens: 20 * turn,
    cacheReadTokens: 1000 * turn,
    cacheWriteTokens: 0,
  }
}

function buildEngine(store, { usage, sessionUsage } = {}) {
  return createHostEngine({
    store,
    agents: { get: (sessionId) => (sessionId === 'driver-1' ? { id: 'driver-1' } : undefined) },
    subagents: {
      async sendMessage(_sender, target) {
        const attempt = store.getActiveAttemptBySession(target)
        if (attempt === undefined) return
        if (usage !== undefined) usage.turn += 1
        await store.setAttemptClaim(attempt.projectId, attempt.nodeId, attempt.attemptNo, { status: 'done', summary: '完成' })
      },
    },
    openSession: async ({ nodeId }) => ({
      ok: true,
      data: {
        childSessionId: 's-' + nodeId,
        created: true,
        ...(sessionUsage === undefined ? {} : { measure: () => sessionUsage() }),
      },
    }),
    ensureDriver: async () => ({ ok: true, sessionId: 'driver-1' }),
    now: () => 1000,
    tickMs: 1000000,
    turnPortOptions: { pollIntervalMs: 1, timeoutMs: 500 },
    capacity: 4,
  })
}

async function waitFor(store, projectId, nodeId, status = 'done', maxMs = 10_000) {
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    const node = store.getNode(projectId, nodeId)
    if (node !== undefined && node.status === status) return true
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return store.getNode(projectId, nodeId)?.status === status
}

test('tokenMeter 用量写入 attempt.cost，并结算进项目 budgetUsed（P7）', async () => {
  const store = createStore(fakeDomain())
  await addProject(store, 'p1')
  const usage = { turn: 0 }
  const engine = buildEngine(store, { usage, sessionUsage: () => usageOfTurn(usage.turn) })
  try {
    await engine.resumeAll()
    assert.equal(await waitFor(store, 'p1', 'p1-t1'), true)
    // 节点 done 先落库、attempt 最终记录（含 cost）随后写入：等 endedAt 落定再读。
    let attempt = store.getAttempt('p1', 'p1-t1', 1)
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && !(attempt !== null && attempt !== undefined && attempt.endedAt !== null)) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      attempt = store.getAttempt('p1', 'p1-t1', 1)
    }
    assert.equal(attempt.cost.tokensIn, 1100, 'tokensIn = input + cacheRead')
    assert.equal(attempt.cost.tokensOut, 20)
    // 结算发生在 runNode 的 finally（attempt 落库之后）：等 budgetUsed 落定再断言。
    let budget = store.getProject('p1').budgetUsed
    const budgetDeadline = Date.now() + 10_000
    while (Date.now() < budgetDeadline && !(budget.tokensIn >= 1100)) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      budget = store.getProject('p1').budgetUsed
    }
    assert.equal(budget.tokensIn, 1100)
    assert.equal(budget.tokensOut, 20)
    assert.equal(budget.dayTokensUsed, 1120)
    // 未显式配置 token 上限：默认 5M/8M 不生效，项目不会被暂停（既有行为）。
    assert.equal(store.getProject('p1').status, 'running')
  } finally {
    engine.dispose()
  }
})

test('没有 tokenMeter 时 attempt.cost 保持 0，不阻断执行（P7 降级）', async () => {
  const store = createStore(fakeDomain())
  await addProject(store, 'p1')
  const engine = buildEngine(store)
  try {
    await engine.resumeAll()
    assert.equal(await waitFor(store, 'p1', 'p1-t1'), true)
    const attempt = store.getAttempt('p1', 'p1-t1', 1)
    assert.equal(attempt.cost.tokensIn, 0)
    assert.equal(attempt.cost.tokensOut, 0)
    assert.equal(store.getNode('p1', 'p1-t1').status, 'done')
  } finally {
    engine.dispose()
  }
})
