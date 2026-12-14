/**
 * Planner 通知守卫（token 压缩 P3）。
 *
 * 真机项目 4 的主控会话里 97.9% 的 token 是「子代理完成通知 → planner 开一轮
 * 管理」造成的；引擎不依赖这条通知，所以守卫在回合开始前把它从 planner inbox
 * 撤掉。这里用假 agent 验证：只处理 planner 会话、只处理 subagent-settled、
 * 支持 keep 逃生阀、失败降级不影响会话。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlannerNoticeGuard } from '../src/host/planner-notice-guard.js'

function fakeStore(projects = []) {
  return { listProjects: () => projects }
}

function fakeAgent({ id = 'planner-1', fail = false } = {}) {
  const removed = []
  const agent = {
    id,
    inbox: {
      remove(messageId) {
        if (fail) throw new Error('inbox unavailable')
        removed.push(messageId)
        return true
      },
    },
  }
  return { agent, removed }
}

const settled = (id = 'm1') => ({
  id,
  source: { kind: 'subagent-settled', form: 'notice', senderSessionId: 'worker-1' },
})

test('默认策略：撤掉项目主控会话上的 worker 完成通知', () => {
  const projects = [{ id: 'p1', plannerSessionId: 'planner-1' }]
  const { agent, removed } = fakeAgent()
  const dropped = []
  const guard = createPlannerNoticeGuard({ store: fakeStore(projects), onDropped: (info) => dropped.push(info) })

  assert.equal(guard.handleInboxInserted({ agent, message: settled('m1') }), true)
  assert.deepEqual(removed, ['m1'])
  assert.deepEqual(dropped, [{ projectId: 'p1', sessionId: 'planner-1', messageId: 'm1' }])
})

test('settings.workerNotices=keep 时保留通知（旧行为），且不碰非 planner 会话', () => {
  const keepProjects = [{ id: 'p1', plannerSessionId: 'planner-1', settings: { workerNotices: 'keep' } }]
  const kept = fakeAgent()
  const keepGuard = createPlannerNoticeGuard({ store: fakeStore(keepProjects) })
  assert.equal(keepGuard.handleInboxInserted({ agent: kept.agent, message: settled() }), false)
  assert.deepEqual(kept.removed, [])

  const projects = [{ id: 'p1', plannerSessionId: 'planner-1' }]
  const other = fakeAgent({ id: 'user-session-9' })
  const guard = createPlannerNoticeGuard({ store: fakeStore(projects) })
  assert.equal(guard.handleInboxInserted({ agent: other.agent, message: settled() }), false)
  assert.deepEqual(other.removed, [])
})

test('只处理 subagent-settled：用户消息、时间上下文等一律不动', () => {
  const projects = [{ id: 'p1', plannerSessionId: 'planner-1' }]
  const { agent, removed } = fakeAgent()
  const guard = createPlannerNoticeGuard({ store: fakeStore(projects) })
  for (const source of [
    { kind: 'user' },
    { kind: 'time-context', form: 'snapshot' },
    { kind: 'runtime-context', form: 'snapshot' },
    { kind: 'subagent' },
    undefined,
  ]) {
    assert.equal(guard.handleInboxInserted({ agent, message: { id: 'm-' + String(source?.kind), source } }), false)
  }
  assert.deepEqual(removed, [])
})

test('payload 不完整 / inbox 不可用 / remove 抛错 → 降级返回 false，不抛异常', () => {
  const projects = [{ id: 'p1', plannerSessionId: 'planner-1' }]
  const guard = createPlannerNoticeGuard({ store: fakeStore(projects) })
  assert.equal(guard.handleInboxInserted(undefined), false)
  assert.equal(guard.handleInboxInserted({}), false)
  assert.equal(guard.handleInboxInserted({ agent: { id: 'planner-1' }, message: settled() }), false)

  const broken = fakeAgent({ fail: true })
  assert.equal(guard.handleInboxInserted({ agent: broken.agent, message: settled() }), false)

  const noStore = createPlannerNoticeGuard({ store: { listProjects() { throw new Error('store down') } } })
  assert.equal(noStore.handleInboxInserted({ agent: fakeAgent().agent, message: settled() }), false)
})
