import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createBlindReviewer } from '../src/host/blind-reviewer.js'
import {
  BLIND_REVIEW_OUTPUT_SCHEMA, buildBlindReviewInput, buildBlindReviewPrompt, parseBlindReviewOutput,
} from '../src/host/engine/blind-review.js'

function fakeDomain() {
  const tables = new Map()
  return {
    table: (name) => {
      if (!tables.has(name)) tables.set(name, new Map())
      const data = tables.get(name)
      return {
        get: (key) => data.get(key),
        put: (key, value) => data.set(key, value),
        delete: (key) => data.delete(key),
        entries: () => [...data.entries()],
        keys: () => [...data.keys()],
      }
    },
  }
}

const project = () => ({ id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running', planVersion: 2, createdAt: 1000 })
const node = (over = {}) => ({
  id: 'task-a', projectId: 'p1', parentId: 'phase', kind: 'task', cat: 'api',
  name: '接口', intent: '实现分页', version: 2, acceptance: ['返回 200', '分页完整'],
  scope: ['src/a.js'], checks: [{ id: 'c1', command: 'node --test', kind: 'cmd' }],
  ...over,
})
const attempt = (over = {}) => ({
  attemptId: 'attempt-1', projectId: 'p1', nodeId: 'task-a', attemptNo: 1,
  trigger: 'initial', startedAt: 1000, endedAt: 2000, stopReason: 'completed', retention: 'full',
  sessionId: 'sess-worker',
  claim: { status: 'done', summary: '我自己觉得做得很好（开发自述，不应进入盲评）' },
  evidence: {
    files: ['src/a.js'], deleted: [], diffStat: { added: 1, modified: 1, deleted: 0 },
    checks: [{ id: 'c1', ok: true, exitCode: 0, timedOut: false }],
  },
  ...over,
})

test('盲评输入排除开发自述；保留契约/改动/checks/证据', () => {
  const input = buildBlindReviewInput({
    project: project(), node: node(), attempt: attempt(),
    evidence: [{ evidenceId: 'ev-1', kind: 'test', status: 'valid', contentHash: 'h', acceptanceIds: ['acc:task-a:0'] }],
  })
  const serialized = JSON.stringify(input)
  assert.equal(serialized.includes('我自己觉得做得很好'), false)
  assert.equal(serialized.includes('deviations'), false)
  assert.deepEqual(input.node.acceptance, ['返回 200', '分页完整'])
  assert.deepEqual(input.attempt.files, ['src/a.js'])
  assert.equal(input.attempt.checks[0].exitCode, 0)
  assert.equal(input.evidence.length, 1)
  const prompt = buildBlindReviewPrompt(input)
  assert.match(prompt, /不包含开发 agent 的自我解释/)
  assert.match(prompt, /"verdict"/)
  assert.equal(BLIND_REVIEW_OUTPUT_SCHEMA.required.includes('verdict'), true)
})

test('盲评输出解析：structured 优先/文本 JSON 兜底/非法拒绝', () => {
  assert.equal(parseBlindReviewOutput('{"verdict":"approve","issues":[],"reason":"ok"}').verdict, 'approve')
  assert.equal(parseBlindReviewOutput('前缀 {"verdict":"escalate","reason":"不确定"} 后缀').verdict, 'escalate')
  assert.equal(parseBlindReviewOutput('{"verdict":"wat"}'), null)
  assert.equal(parseBlindReviewOutput('not json'), null)
})

test('盲评审查者：只把盲评输入交给子代理，结论落 blind-review 决策', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project())
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  const putNode = await store.putNode({ id: 'task-a', projectId: 'p1', parentId: 'root', kind: 'task', name: '接口', version: 2, acceptance: ['x'], scope: ['src/a.js'] })
  assert.equal(putNode.ok, true, putNode.code)
  const put = await store.putAttempt(attempt())
  assert.equal(put.ok, true, put.code)

  let activationArgs = null
  let disposed = false
  const audits = []
  const reviewer = createBlindReviewer({
    store,
    agents: { get: (id) => (id === 'driver-1' ? { id, session: { append() {} } } : undefined) },
    subagents: {
      startActivation: async (args) => {
        activationArgs = args
        return {
          childId: 'child-blind',
          result: Promise.resolve({ structured: { verdict: 'reject', issues: ['验收项未覆盖分页'], reason: '证据不足' } }),
          dispose: async () => { disposed = true },
        }
      },
    },
    audit: { record: async (input) => { audits.push(input) } },
  })
  const projectRecord = store.getProject('p1')
  assert.equal(projectRecord.status, 'running')
  // 没有 driverLease：走 ensureDriver
  const reviewer2 = createBlindReviewer({
    store,
    agents: { get: (id) => (id === 'driver-2' ? { id, session: { append() {} } } : undefined) },
    subagents: {
      startActivation: async (args) => {
        activationArgs = args
        return {
          childId: 'child-blind',
          result: Promise.resolve({ structured: { verdict: 'reject', issues: ['验收项未覆盖分页'], reason: '证据不足' } }),
          dispose: async () => { disposed = true },
        }
      },
    },
    ensureDriver: async () => ({ ok: true, sessionId: 'driver-2' }),
    audit: { record: async (input) => { audits.push(input) } },
  })
  const reviewed = await reviewer2.review({ projectId: 'p1', nodeId: 'task-a' })
  assert.equal(reviewed.ok, true, reviewed.message)
  assert.equal(reviewed.data.verdict, 'reject')
  assert.equal(reviewed.data.issues[0], '验收项未覆盖分页')
  assert.equal(reviewed.data.sessionId, 'child-blind')
  assert.equal(disposed, true)
  assert.ok(activationArgs !== null)
  assert.equal(JSON.stringify(activationArgs.prompt).includes('我自己觉得做得很好'), false)
  assert.equal(activationArgs.outputSchema, BLIND_REVIEW_OUTPUT_SCHEMA)
  assert.equal(activationArgs.agentPreset, 'orchestrator-reviewer', '盲评审查者应使用只读窄 preset')
  const decision = store.getDecision('p1', reviewed.data.decisionId)
  assert.equal(decision.kind, 'blind-review')
  assert.equal(decision.verdict, 'reject')
  assert.equal(decision.approver.id, 'child-blind')
  assert.equal(audits[0].action, 'review:blind:reject')

  const listed = reviewer2.list({ projectId: 'p1' })
  assert.equal(listed.ok, true)
  assert.equal(listed.data.decisions[0].decisionId, reviewed.data.decisionId)

  // 没有 attempt 的节点 → no-attempt
  const noAttempt = await reviewer2.review({ projectId: 'p1', nodeId: 'task-a' })
  assert.equal(noAttempt.ok, true) // 已有 attempt，仍可再盲评（append-only）
})
