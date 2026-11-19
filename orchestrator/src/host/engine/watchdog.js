/**
 * 停滞与看门狗（P3-10，spec §8.10.3）。
 *
 * - `stalled` 是 **running 上的健康标志**，不是持久终态：默认 20 分钟无活动派生；
 * - 升级路径：派生 stalled → 向节点会话发自检 ping → 再一个窗口仍无活动 → 通知升级
 *   （phase/人工强提醒）；**任何情况下都不自动 failed**（墙钟超时不构成 failed 理由）；
 * - 心跳来源：attempt/turn 活动、显式 progress/checkpoint、工作区文件 mtime；
 * - `expectedDuration` 声明后按声明值监控，不按固定 20 分钟；
 * - tick 单飞：上一次未结束时新 tick 直接跳过。
 *
 * 本模块不碰 store：`loadState`/`ping`/`notify`/`markStalled` 全部注入，
 * 宿主侧（P3-13）负责把它们接到 store、`sendTurn` 与通知 outbox。
 */

/** 默认停滯窗口：20 分钟（spec §8.10.3）。 */
export const STALL_WINDOW_MS = 20 * 60 * 1000

const MINUTE = 60 * 1000
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * 汇总一次 attempt 的全部心跳来源，取最大值。
 *
 * @param {{attempt?: object|null, node?: object|null, progressAt?: number, checkpointAt?: number, fileMtimes?: number[]}} input
 * @returns {number|null}
 */
export function lastActivityAt({ attempt, node, progressAt, checkpointAt, fileMtimes } = {}) {
  const candidates = []
  const push = (value) => { if (Number.isFinite(value)) candidates.push(value) }
  if (isRecord(attempt)) {
    push(attempt.startedAt)
    push(attempt.turnStart)
    push(attempt.turnEnd)
    push(attempt.updatedAt)
  }
  void node
  push(progressAt)
  push(checkpointAt)
  for (const mtime of Array.isArray(fileMtimes) ? fileMtimes : []) push(mtime)
  return candidates.length === 0 ? null : Math.max(...candidates)
}

/**
 * 该节点的停滞窗口：`expectedDuration` 声明优先。
 *
 * @param {{expectedDuration?: number}|null} node
 * @param {number} [stallWindowMs]
 * @returns {number}
 */
export function stallWindowFor(node, stallWindowMs = STALL_WINDOW_MS) {
  const fallback = Number.isFinite(stallWindowMs) && stallWindowMs > 0 ? stallWindowMs : STALL_WINDOW_MS
  if (isRecord(node) && Number.isFinite(node.expectedDuration) && node.expectedDuration > 0) return node.expectedDuration
  return fallback
}

/**
 * 判定一次停滞（纯计算，不写库）。
 *
 * @param {{node?: object|null, attempt?: object|null, now?: number, stallWindowMs?: number, progressAt?: number, checkpointAt?: number, fileMtimes?: number[]}} input
 * @returns {{stalled: boolean, silentMs: number, windowMs: number, lastActivityAt: number|null}}
 */
export function evaluateStall({
  node,
  attempt,
  now,
  stallWindowMs = STALL_WINDOW_MS,
  progressAt,
  checkpointAt,
  fileMtimes,
} = {}) {
  const currentTime = Number.isFinite(now) ? now : Date.now()
  const windowMs = stallWindowFor(node, stallWindowMs)
  if (!isRecord(node) || node.status !== 'running') {
    return { stalled: false, silentMs: 0, windowMs, lastActivityAt: null }
  }
  const activity = lastActivityAt({ attempt, node, progressAt, checkpointAt, fileMtimes })
  const silentMs = activity === null ? 0 : Math.max(0, currentTime - activity)
  return {
    stalled: activity !== null && silentMs >= windowMs,
    silentMs,
    windowMs,
    lastActivityAt: activity,
  }
}

/**
 * 创建看门狗（单飞 tick）。
 *
 * @param {object} deps
 * @param {() => (Array<object>|{items: object[]}|Promise<Array<object>|{items: object[]}>)} deps.loadState
 *   返回 `[{projectId, node, attempt, progressAt?, checkpointAt?, fileMtimes?}]`
 * @param {(input: object) => Promise<void>} [deps.ping] 向节点会话发自检 ping
 * @param {(input: object) => Promise<void>} [deps.notify] 升级通知（写 outbox）
 * @param {(input: {projectId: string, nodeId: string, stalled: boolean}) => Promise<void>} [deps.markStalled]
 * @param {() => number} [deps.now]
 * @param {number} [deps.stallWindowMs]
 * @returns {{tick: () => Promise<object>}}
 */
export function createWatchdog({
  loadState,
  ping,
  notify,
  markStalled,
  now = Date.now,
  stallWindowMs = STALL_WINDOW_MS,
} = {}) {
  if (typeof loadState !== 'function') throw new TypeError('createWatchdog({ loadState }) requires a function')
  const pingFn = typeof ping === 'function' ? ping : async () => {}
  const notifyFn = typeof notify === 'function' ? notify : async () => {}
  const markFn = typeof markStalled === 'function' ? markStalled : async () => {}

  /** key = projectId/nodeId/attemptId → {lastActivityAt, pingedAt, escalatedAt} */
  const marks = new Map()
  let inFlight = false

  return {
    async tick() {
      if (inFlight) {
        return { skipped: true, reason: 'tick-in-flight', stalled: [], pinged: [], escalated: [], failed: [] }
      }
      inFlight = true
      try {
        const state = await loadState()
        const items = Array.isArray(state) ? state : (isRecord(state) && Array.isArray(state.items) ? state.items : [])
        const currentTime = Number.isFinite(now()) ? now() : Date.now()
        const stalled = []
        const pinged = []
        const escalated = []
        const seen = new Set()

        for (const item of items) {
          if (!isRecord(item) || typeof item.projectId !== 'string' || !isRecord(item.node)) continue
          const { projectId, node } = item
          const attempt = isRecord(item.attempt) ? item.attempt : null
          const attemptId = attempt !== null && typeof attempt.attemptId === 'string' ? attempt.attemptId : null
          const key = `${projectId}/${node.id}/${attemptId ?? 'none'}`
          const verdict = evaluateStall({
            node,
            attempt,
            now: currentTime,
            stallWindowMs,
            progressAt: item.progressAt,
            checkpointAt: item.checkpointAt,
            fileMtimes: item.fileMtimes,
          })

          if (!verdict.stalled) {
            if (marks.has(key)) {
              marks.delete(key)
              await markFn({ projectId, nodeId: node.id, stalled: false })
            }
            continue
          }

          seen.add(key)
          stalled.push({
            projectId,
            nodeId: node.id,
            attemptId,
            silentMs: verdict.silentMs,
            windowMs: verdict.windowMs,
          })

          let mark = marks.get(key)
          if (mark === undefined) {
            mark = { lastActivityAt: verdict.lastActivityAt, pingedAt: null, escalatedAt: null }
            marks.set(key, mark)
            await markFn({ projectId, nodeId: node.id, stalled: true })
          } else if (verdict.lastActivityAt !== null
            && (mark.lastActivityAt === null || verdict.lastActivityAt > mark.lastActivityAt)) {
            // 活动中断过停滞：清掉 ping/升级标记，重新计时
            mark.lastActivityAt = verdict.lastActivityAt
            mark.pingedAt = null
            mark.escalatedAt = null
          }

          if (mark.pingedAt === null) {
            await pingFn({
              projectId,
              nodeId: node.id,
              attemptId,
              sessionId: attempt !== null && typeof attempt.sessionId === 'string' ? attempt.sessionId : null,
              silentMs: verdict.silentMs,
            })
            mark.pingedAt = currentTime
            pinged.push({ projectId, nodeId: node.id, attemptId })
            continue
          }

          if (mark.escalatedAt === null && currentTime - mark.pingedAt >= verdict.windowMs) {
            const dedupeKey = `stalled:${node.id}`
            const minutes = Math.round(verdict.silentMs / MINUTE)
            await notifyFn({
              projectId,
              nodeId: node.id,
              attemptId,
              kind: 'stalled',
              dedupeKey,
              message: `节点「${typeof node.name === 'string' ? node.name : node.id}」已 ${minutes} 分钟无活动，等待人工处理`,
            })
            mark.escalatedAt = currentTime
            escalated.push({ projectId, nodeId: node.id, attemptId, dedupeKey })
          }
        }

        for (const key of [...marks.keys()]) if (!seen.has(key)) marks.delete(key)
        return { skipped: false, stalled, pinged, escalated, failed: [] }
      } finally {
        inFlight = false
      }
    },
  }
}
