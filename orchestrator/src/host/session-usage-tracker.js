/**
 * 会话 token 用量累计器（P7 计量修复 v2）。
 *
 * 为什么不能直接读 Session 对象的日志：continuable 子会话在 turn 之间会被释放，
 * 下一次 attempt 由宿主冷恢复成**新的 Session 对象**——创建期捕获的旧引用日志停在
 * READY 轮，真实工作轮的 usage 读不到（真机：attempt.cost 只记到 2.6k，实际 ~50k）。
 * 这里改为全局监听 `session/event`：事件带着 session id，**跨 resume 连续**，
 * 按 tokenUsage projection 的同口径折账（同 turn/step 替换、retry 追加）。
 */

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** 一次 assistant 结算携带的 provider 用量（与 dsh-token-meter 的 usageOf 同口径）。 */
function usageOfEvent(event) {
  if (!isPlainObject(event)) return undefined
  if (event.type === 'assistant/message' && event.data?.usage !== undefined) return event.data.usage
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return undefined
  const stream = event.data?.stream
  if (!Array.isArray(stream)) return undefined
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const chunk = stream[index]?.chunk
    if (isPlainObject(chunk) && isPlainObject(chunk.usage)) return chunk.usage
  }
  return undefined
}

const sameBuckets = (left, right) => left.inputTokens === right.inputTokens
  && left.outputTokens === right.outputTokens
  && left.cacheReadTokens === right.cacheReadTokens
  && left.cacheWriteTokens === right.cacheWriteTokens

/**
 * @param {{maxSessions?: number}} [options] maxSessions：状态表上限（按插入顺序淘汰最旧）
 * @returns {{record: (sessionId: string, event: object) => void, measure: (sessionId: string) => object|undefined, forget: (sessionId: string) => void, size: () => number}}
 */
export function createSessionUsageTracker({ maxSessions = 2000 } = {}) {
  const limit = Number.isInteger(maxSessions) && maxSessions > 0 ? maxSessions : 2000
  /** sessionId -> { totals, last, sawUsage } */
  const states = new Map()

  const stateOf = (sessionId) => {
    let state = states.get(sessionId)
    if (state !== undefined) return state
    if (states.size >= limit) {
      const oldest = states.keys().next()
      if (!oldest.done) states.delete(oldest.value)
    }
    state = {
      totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      last: null,
      sawUsage: false,
    }
    states.set(sessionId, state)
    return state
  }

  return {
    /** 折一条会话事件；非 usage 事件直接忽略。 */
    record(sessionId, event) {
      if (typeof sessionId !== 'string' || sessionId === '' || !isPlainObject(event)) return
      if (event.type === 'llm/retry-started') {
        const state = states.get(sessionId)
        const turn = event.data?.turn
        const step = event.data?.step
        if (state?.last !== null && state !== undefined && state.last?.turn === turn && state.last.step === step) state.last = null
        return
      }
      const raw = usageOfEvent(event)
      if (raw === undefined) return
      const count = (field) => (Number.isFinite(raw[field]) && raw[field] >= 0 ? raw[field] : 0)
      const buckets = {
        inputTokens: count('inputTokens'),
        outputTokens: count('outputTokens'),
        cacheReadTokens: count('cacheReadTokens'),
        cacheWriteTokens: count('cacheWriteTokens'),
      }
      const state = stateOf(sessionId)
      const turn = event.data?.turn
      const step = event.data?.step
      const previous = state.last !== null && state.last.turn === turn && state.last.step === step ? state.last.buckets : undefined
      state.sawUsage = true
      if (previous !== undefined && sameBuckets(previous, buckets)) return
      if (previous !== undefined) {
        state.totals.inputTokens -= previous.inputTokens
        state.totals.outputTokens -= previous.outputTokens
        state.totals.cacheReadTokens -= previous.cacheReadTokens
        state.totals.cacheWriteTokens -= previous.cacheWriteTokens
      }
      state.totals.inputTokens += buckets.inputTokens
      state.totals.outputTokens += buckets.outputTokens
      state.totals.cacheReadTokens += buckets.cacheReadTokens
      state.totals.cacheWriteTokens += buckets.cacheWriteTokens
      state.last = { turn, step, buckets }
    },
    /** 该会话累计 provider 用量；还没见过 usage 时返回 undefined。 */
    measure(sessionId) {
      const state = states.get(sessionId)
      if (state === undefined || state.sawUsage !== true) return undefined
      return { ...state.totals }
    },
    /** 项目/节点删除后释放状态（可选）。 */
    forget(sessionId) {
      states.delete(sessionId)
    },
    size() {
      return states.size
    },
  }
}
