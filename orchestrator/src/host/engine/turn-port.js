/**
 * 宿主侧 turn 端口（P3-13）：把 attempt 执行器的 `sendTurn` 接到
 * `subagents.sendMessage` + claim 工具写入（`attempt.claim/claimedAt`）。
 *
 * 一轮 turn 的完成信号 = 该 attempt 的 `claimedAt` 在投递后前进（模型调用
 * `orch_submit_result` 落库）；没有会话事件可用时这是最小可靠闭环。
 * 超时/中止都折成带 code 的异常，由 attempt 执行器归类。
 */
const pollDefault = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
const codedError = (code, message = code) => {
  const error = new Error(message)
  error.code = code
  return error
}
const abortError = () => {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store
 * @param {{get: (id: string) => object|undefined}} deps.agents
 * @param {{sendMessage: Function, interrupt?: Function}} deps.subagents
 * @param {() => number} [deps.now]
 * @param {number} [deps.pollIntervalMs]
 * @param {number} [deps.timeoutMs]
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 * @returns {{sendTurn: Function, abort: Function}}
 */
export function createSessionTurnPort({
  store,
  agents,
  subagents,
  now = Date.now,
  pollIntervalMs = 500,
  timeoutMs = 10 * 60 * 1000,
  sleep = pollDefault,
} = {}) {
  if (store === null || typeof store !== 'object' || typeof store.getActiveAttemptBySession !== 'function') {
    throw new TypeError('createSessionTurnPort({ store }) requires the opened store')
  }
  if (agents === null || typeof agents !== 'object' || typeof agents.get !== 'function') {
    throw new TypeError('createSessionTurnPort({ agents }) requires agents.get')
  }
  if (subagents === null || typeof subagents !== 'object' || typeof subagents.sendMessage !== 'function') {
    throw new TypeError('createSessionTurnPort({ subagents }) requires subagents.sendMessage')
  }
  const interval = Number.isInteger(pollIntervalMs) && pollIntervalMs >= 0 ? pollIntervalMs : 500
  const limit = Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : 10 * 60 * 1000
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())

  /** 投递一轮并等待 claim（模型调用 orch_submit_result 后 claimedAt 前进）。 */
  async function sendTurn({ sessionId, driverSessionId, content, signal, attempt } = {}) {
    const active = store.getActiveAttemptBySession(sessionId)
    if (active === undefined) throw codedError('no-active-attempt')
    const baselineClaimedAt = Number.isFinite(active.claimedAt) ? active.claimedAt : 0
    let driver
    try {
      driver = agents.get(driverSessionId)
    } catch {
      driver = undefined
    }
    if (driver === null || driver === undefined) throw codedError('driver-offline')
    if (signal?.aborted === true) throw abortError()

    await subagents.sendMessage(driver, sessionId, content, { signal })
    const turnStart = timestamp()
    for (;;) {
      if (signal?.aborted === true) throw abortError()
      const row = store.getAttempt(active.projectId, active.nodeId, active.attemptNo)
      if (isRecord(row) && isRecord(row.claim) && (Number.isFinite(row.claimedAt) ? row.claimedAt : 0) > baselineClaimedAt) {
        return { claim: row.claim, turnStart, turnEnd: timestamp() }
      }
      if (timestamp() - turnStart >= limit) throw codedError('timeout', `turn 超时（${limit}ms）未收到 claim`)
      await sleep(interval)
    }
  }

  /** 中止一个节点会话的当前 turn（不销毁会话；best-effort 走 subagents.interrupt）。 */
  async function abort({ sessionId, driverSessionId } = {}) {
    let driver
    try {
      driver = driverSessionId !== undefined && driverSessionId !== null ? agents.get(driverSessionId) : undefined
    } catch {
      driver = undefined
    }
    if (typeof subagents.interrupt === 'function') {
      try {
        await subagents.interrupt(sessionId, { kind: 'ancestor', agent: driver })
      } catch {
        // 中止失败交给执行器的 signal/超时兜底
      }
    }
  }

  return { sendTurn, abort }
}
