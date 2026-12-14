/**
 * 会话 token 用量累计器（P7 计量修复 v2）。
 *
 * 关键场景：continuable 子会话冷恢复后创建期 Session 引用读不到工作轮 usage；
 * tracker 按 session id 监听 session/event，跨 resume 连续。这里验证与宿主
 * tokenUsage projection 同口径的折账规则（替换/重试/流式兜底）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionUsageTracker } from '../src/host/session-usage-tracker.js'

const message = (turn, step, usage) => ({ type: 'assistant/message', data: { turn, step, usage } })

test('按 session id 累计 usage；没见过的会话返回 undefined', () => {
  const tracker = createSessionUsageTracker()
  assert.equal(tracker.measure('s1'), undefined)
  tracker.record('s1', message(1, 1, { inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000 }))
  tracker.record('s2', message(1, 1, { inputTokens: 7, outputTokens: 1 }))
  assert.deepEqual(tracker.measure('s1'), { inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000, cacheWriteTokens: 0 })
  assert.deepEqual(tracker.measure('s2'), { inputTokens: 7, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 })
})

test('同 turn/step 的再次结算替换旧值（不是累加）；不同 turn/step 累加', () => {
  const tracker = createSessionUsageTracker()
  tracker.record('s1', message(1, 1, { inputTokens: 100, outputTokens: 10, cacheWriteTokens: 5 }))
  tracker.record('s1', message(2, 1, { inputTokens: 50, outputTokens: 5 }))
  // 流替换：turn2/step1 覆盖 turn2/step1
  tracker.record('s1', message(2, 1, { inputTokens: 60, outputTokens: 6 }))
  assert.deepEqual(tracker.measure('s1'), { inputTokens: 160, outputTokens: 16, cacheReadTokens: 0, cacheWriteTokens: 5 })
})

test('llm/retry-started 清空槽位，重试结算追加（与 tokenUsage projection 同口径）', () => {
  const tracker = createSessionUsageTracker()
  tracker.record('s1', message(1, 1, { inputTokens: 100, outputTokens: 10 }))
  tracker.record('s1', { type: 'llm/retry-started', data: { turn: 2, step: 1 } })
  tracker.record('s1', message(2, 1, { inputTokens: 60, outputTokens: 6 }))
  tracker.record('s1', { type: 'llm/retry-started', data: { turn: 2, step: 1 } })
  tracker.record('s1', message(2, 1, { inputTokens: 70, outputTokens: 7 }))
  assert.deepEqual(tracker.measure('s1'), { inputTokens: 230, outputTokens: 23, cacheReadTokens: 0, cacheWriteTokens: 0 })
})

test('assistant/attempt 的流式 usage 兜底；无关事件忽略', () => {
  const tracker = createSessionUsageTracker()
  tracker.record('s1', { type: 'turn/start', data: { turn: 1 } })
  tracker.record('s1', {
    type: 'assistant/attempt',
    data: {
      turn: 1,
      step: 1,
      stream: [
        { type: 'chunk', chunk: { type: 'text', text: 'x' } },
        { type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 11, outputTokens: 2 } } },
      ],
    },
  })
  assert.deepEqual(tracker.measure('s1'), { inputTokens: 11, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 })
})

test('上限淘汰最旧会话、forget 释放状态', () => {
  const tracker = createSessionUsageTracker({ maxSessions: 2 })
  tracker.record('s1', message(1, 1, { inputTokens: 1, outputTokens: 1 }))
  tracker.record('s2', message(1, 1, { inputTokens: 2, outputTokens: 2 }))
  tracker.record('s3', message(1, 1, { inputTokens: 3, outputTokens: 3 }))
  assert.equal(tracker.size(), 2)
  assert.equal(tracker.measure('s1'), undefined)
  assert.deepEqual(tracker.measure('s3'), { inputTokens: 3, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 })
  tracker.forget('s3')
  assert.equal(tracker.measure('s3'), undefined)
})
