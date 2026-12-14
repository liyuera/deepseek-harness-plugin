/**
 * 宿主侧 turn 端口（P3-13）：把 attempt 执行器的 `sendTurn` 接到
 * `subagents.sendMessage` + claim 工具写入（`attempt.claim/claimedAt`）。
 *
 * 一轮 turn 的完成信号 = 该 attempt 的 `claimedAt` 在投递后前进（模型调用
 * `orch_submit_result` 落库）；没有会话事件可用时这是最小可靠闭环。
 * 超时/中止都折成带 code 的异常，由 attempt 执行器归类。
 *
 * P6-12：子代理 turn 失败（异常退出/空转）时 claim 永远不会来；只靠 10 分钟超时会让
 * 节点空转很久（真机 P5-05 实测一次 7 分钟）。这里同时读子会话 agent 的 `status`
 * （`idle` | `running`）：投递后见过 `running` 又回到 `idle`、且 claim 未前进，判
 * `no-claim` 立即失败；投递后 grace 期内从未 running（消息没被消费）同样判 `no-claim`。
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
 * @param {number} [deps.idleGraceMs] 投递后允许子会话保持 idle 的宽限期（默认 5000ms）
 * @param {number} [deps.idleConfirmMs] `whenIdle()` 兑现后等待 claim 的确认窗口（默认 1500ms）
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
  idleGraceMs = 5000,
  idleConfirmMs = 1500,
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
  const defaultLimit = Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : 10 * 60 * 1000
  /** 单次 turn 的超时：调用方（attempt 执行器）可按节点 expectedDuration / 项目设置覆盖。 */
  const turnLimit = (value) => (Number.isInteger(value) && value > 0 ? value : defaultLimit)
  const idleGrace = Number.isInteger(idleGraceMs) && idleGraceMs >= 0 ? idleGraceMs : 5000
  const idleConfirm = Number.isInteger(idleConfirmMs) && idleConfirmMs >= 0 ? idleConfirmMs : 1500
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())

  /** 取子会话 agent 对象（拿不到返回 undefined）。 */
  const childAgentOf = (sessionId) => {
    try {
      const agent = agents.get(sessionId)
      return agent !== null && typeof agent === 'object' ? agent : undefined
    } catch {
      return undefined
    }
  }

  /** 子会话 agent 的实时状态；拿不到（会话已销毁/字段缺失）返回 undefined。 */
  const sessionStatusOf = (sessionId) => {
    try {
      const agent = agents.get(sessionId)
      return agent !== null && typeof agent === 'object' && (agent.status === 'idle' || agent.status === 'running')
        ? agent.status
        : undefined
    } catch {
      return undefined
    }
  }

  /** 投递一轮并等待 claim（模型调用 orch_submit_result 后 claimedAt 前进）。 */
  async function sendTurn({ sessionId, driverSessionId, content, signal, attempt, timeoutMs: turnTimeoutMs } = {}) {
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

    const limit = turnLimit(turnTimeoutMs)
    await subagents.sendMessage(driver, sessionId, content, { signal })
    const turnStart = timestamp()
    let sawRunning = false
    let idleSince = null
    // P6-12 补充：有些运行时拿不到 `agent.status`，`whenIdle()` 仍能告诉我们「子会话整个
    // 停稳了」。投递后等一拍再挂监听，避免把「投递前就已经 idle」误判成 turn 结束。
    let idleResolvedAt = null
    const childAgent = childAgentOf(sessionId)
    if (childAgent !== undefined && typeof childAgent.whenIdle === 'function') {
      await sleep(Math.min(interval, 200))
      const statusAfterSend = sessionStatusOf(sessionId)
      if (statusAfterSend !== 'running') {
        Promise.resolve()
          .then(() => childAgent.whenIdle())
          .then(() => { idleResolvedAt = timestamp() })
          .catch(() => undefined)
      }
    }
    /** claim 是否已前进（no-claim 判定前再确认一次，避开「claim 刚写入」的竞态）。 */
    const claimed = () => {
      const row = store.getAttempt(active.projectId, active.nodeId, active.attemptNo)
      return isRecord(row) && isRecord(row.claim)
        && (Number.isFinite(row.claimedAt) ? row.claimedAt : 0) > baselineClaimedAt
        ? row
        : null
    }
    for (;;) {
      if (signal?.aborted === true) throw abortError()
      const row = claimed()
      if (row !== null) return { claim: row.claim, turnStart, turnEnd: timestamp() }
      const status = sessionStatusOf(sessionId)
      if (status === 'running') {
        sawRunning = true
        idleSince = null
      } else if (status === 'idle') {
        if (idleSince === null) idleSince = timestamp()
        if (sawRunning || timestamp() - idleSince >= idleGrace) {
          // 给 claim 落库最后一小段时间，然后按「turn 结束未 claim」快速失败。
          await sleep(interval)
          const late = claimed()
          if (late !== null) return { claim: late.claim, turnStart, turnEnd: timestamp() }
          throw codedError('no-claim', sawRunning
            ? '子代理 turn 已结束但未提交 claim（可能失败/空转）'
            : `子代理 ${String(idleGrace)}ms 内仍未开始 turn（消息未被消费）`)
        }
      } else {
        idleSince = null
      }
      if (idleResolvedAt !== null && timestamp() - idleResolvedAt >= idleConfirm) {
        const late = claimed()
        if (late !== null) return { claim: late.claim, turnStart, turnEnd: timestamp() }
        throw codedError('no-claim', '子代理已停稳但未提交 claim（可能失败/空转）')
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
