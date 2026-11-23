/**
 * 确定性状态机（spec §5.4 / §8.10.1）：纯逻辑，不 import `@deepseek-ai/*`。
 *
 * 第一原则：状态由引擎写，模型只能 claim。所有迁移：
 *   - 先查迁移表（from + event → to），非法迁移返回 `invalid-transition`；
 *   - 再做三键 CAS：`expectedStatus + expectedVersion + attemptId`；
 *   - 迟到事件（attemptId 与节点当前绑定不符）只回 `late`，绝不倒灌节点；
 *   - 同目标状态重复对账返回 `noop`（幂等，不产生写入）。
 *
 * `stalled` 不是持久状态：它是 `running` 上的健康标志（spec §8.10.1），
 * 由看门狗派生，不参与本迁移表。
 */

/** 持久节点状态全集（与 `domain.js` 的 `NODE_STATUSES` 保持一致）。 */
export const NODE_STATES = Object.freeze([
  'draft', 'ready', 'queued', 'running', 'verifying', 'awaiting-human',
  'blocked', 'done', 'failed', 'cancelled', 'stale',
])

/** 终态（不再进入调度；`done` 仍可被影响传播改 stale / 被 verifier 推翻）。 */
export const TERMINAL_STATES = Object.freeze(['done', 'failed', 'cancelled'])

/** 占用调度容量的状态。 */
export const ACTIVE_STATES = Object.freeze(['queued', 'running', 'verifying'])

/**
 * 迁移表：`from → event → to`。事件是引擎/宿主动作名，不是 UI 文案。
 *
 * 与 spec §5.4 的对应关系（显式补充迁移也在这里）：
 *   - `ready→done`（orchestrator 叶子直通）：`direct-done`
 *   - `done→stale` / `done→blocked`（影响传播 / verifier 推翻）：`stale` / `overturn`
 *   - `awaiting-human→blocked`（普通门禁驳回/超时）：`human-reject` / `gate-timeout`
 *   - `awaiting-human→cancelled`（计划门禁驳回）：`plan-reject`
 *   - `failed→ready`（人工/phase 显式重试，见 §8.10.4）：`manual-retry`
 *   - `blocked→failed`（崩溃重试 4 次耗尽，见 §8.10.4）：`give-up`
 */
export const TRANSITION_TABLE = Object.freeze({
  draft: Object.freeze({ 'plan-approve': 'ready', cancel: 'cancelled' }),
  ready: Object.freeze({
    dispatch: 'queued',
    // P4-04：影响门禁未决时受影响分支 blocked(gate-pending)。
    block: 'blocked',
    'await-human': 'awaiting-human',
    'direct-done': 'done',
    stale: 'stale',
    cancel: 'cancelled',
  }),
  queued: Object.freeze({ start: 'running', release: 'ready', cancel: 'cancelled' }),
  running: Object.freeze({ verify: 'verifying', 'direct-done': 'done', block: 'blocked' }),
  verifying: Object.freeze({
    pass: 'done',
    fail: 'blocked',
    retry: 'running',
    // P3-08：continuation 轮次耗尽 → 等人工（不自动 failed）。
    exhaust: 'awaiting-human',
    cancel: 'cancelled',
  }),
  'awaiting-human': Object.freeze({
    'human-approve': 'done',
    cancel: 'cancelled',
    'human-reject': 'blocked',
    'gate-timeout': 'blocked',
    'plan-reject': 'cancelled',
  }),
  // P3-09：崩溃重试耗尽 → failed(crash)，不再自动进调度。
  blocked: Object.freeze({ unblock: 'ready', 'give-up': 'failed', cancel: 'cancelled' }),
  done: Object.freeze({ stale: 'stale', overturn: 'blocked' }),
  stale: Object.freeze({ requeue: 'queued', block: 'blocked', cancel: 'cancelled' }),
  failed: Object.freeze({ 'manual-retry': 'ready', cancel: 'cancelled' }),
  cancelled: Object.freeze({}),
})

/** 迁移事件全集（按声明顺序去重；DX/测试/文档用）。 */
export const TRANSITION_EVENTS = Object.freeze([
  ...new Set(Object.values(TRANSITION_TABLE).flatMap(events => Object.keys(events))),
])

const fail = (code, message, details) => ({ ok: false, code, message, ...(details === undefined ? {} : { details }) })
const nonEmpty = value => typeof value === 'string' && value !== ''
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * 某个状态收到某事件后的目标状态；事件在该状态不可用返回 null。
 *
 * @param {string} from
 * @param {string} event
 * @returns {string|null}
 */
export function transitionTarget(from, event) {
  const events = TRANSITION_TABLE[from]
  if (events === undefined) return null
  return events[event] ?? null
}

/** @returns {boolean} */
export function canTransition(from, event) {
  return transitionTarget(from, event) !== null
}

/**
 * 校验一次迁移（不写库）。store 在写队列内调用它，然后才 `transitionNode` + 写节点。
 *
 * @param {object} args
 * @param {object} args.node 当前节点记录
 * @param {string} args.to 目标状态
 * @param {string} args.event 迁移事件
 * @param {string} [args.attemptId] 本次迁移绑定的 attempt
 * @param {string} [args.expectedStatus] CAS：期望的当前状态
 * @param {number} [args.expectedVersion] CAS：期望的节点 version
 * @param {boolean} [args.human] 人工动作（CAS 失败返回 `stale-view`）
 * @returns {{ok: true, from: string, to: string, late?: boolean, noop?: boolean}|{ok: false, code: string, message: string}}
 */
export function evaluateTransition({ node, to, event, attemptId, expectedStatus, expectedVersion, human } = {}) {
  if (!isRecord(node) || !NODE_STATES.includes(node.status)) {
    return fail('invalid-transition', `节点状态非法：${String(node?.status)}`)
  }
  const from = node.status
  if (!NODE_STATES.includes(to)) return fail('invalid-transition', `未知目标状态：${String(to)}`)
  if (!TRANSITION_EVENTS.includes(event)) {
    return fail('invalid-transition', `未知迁移事件：${String(event)}`, { from, event })
  }

  // 迟到事件优先于 CAS：只有在 attempt 进行中（running/verifying）才按绑定判迟到；
  // queued→running 的 start 是「新 attempt 接管旧绑定」的合法路径，不算迟到。
  const inFlight = from === 'running' || from === 'verifying'
  if (inFlight && nonEmpty(attemptId) && nonEmpty(node.lastAttemptId) && node.lastAttemptId !== attemptId) {
    return { ok: true, from, to, late: true }
  }
  // 重复对账：已经在目标状态，视为已应用（幂等，不写库）。
  if (to === from) return { ok: true, from, to, noop: true }

  const target = transitionTarget(from, event)
  if (target === null) {
    return fail('invalid-transition', `状态 ${from} 不接受事件 ${String(event)}`, { from, event })
  }

  if (target !== to) {
    return fail('invalid-transition', `状态 ${from} 的 ${String(event)} 只能到 ${target}，不能到 ${to}`, { from, to, event })
  }

  const statusMismatch = expectedStatus !== undefined && expectedStatus !== null && expectedStatus !== from
  const versionMismatch = expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== node.version
  if (statusMismatch || versionMismatch) {
    return fail(
      human === true ? 'stale-view' : 'stale-transition',
      statusMismatch
        ? `节点状态已变为 ${from}（期望 ${String(expectedStatus)}）`
        : `节点版本已变为 ${String(node.version)}（期望 ${String(expectedVersion)}）`,
      { from, expectedStatus, expectedVersion, version: node.version },
    )
  }

  return { ok: true, from, to: target }
}

/**
 * 生成迁移后的节点值（纯函数；store 再用 `NODE_SCHEMA` 归一化后落库）。
 *
 * - 传 `attemptId` 时写入 `lastAttemptId`（下次迁移的迟到判断依据）；
 * - 进入 `blocked` 写入 `blockedReason`，离开 `blocked` 清空原因。
 *
 * @param {object} node
 * @param {{to: string, attemptId?: string, reason?: {code?: string, message?: string}, at?: number}} change
 * @returns {object}
 */
export function transitionNode(node, { to, attemptId, reason, at = Date.now() } = {}) {
  const next = { ...node, status: to, updatedAt: at }
  if (nonEmpty(attemptId)) next.lastAttemptId = attemptId
  next.blockedReason = to === 'blocked' ? normalizeReason(reason, 'blocked') : null
  // v2/S1：失效标记（done/ready → stale）带原因，供进度/UI/重开判断；其它状态清空。
  next.staleReason = to === 'stale' ? normalizeReason(reason, 'stale') : null
  return next
}

function normalizeReason(reason, fallback = 'blocked') {
  if (!isRecord(reason)) return { code: fallback, message: '' }
  return {
    code: nonEmpty(reason.code) ? reason.code : fallback,
    message: typeof reason.message === 'string' ? reason.message : '',
  }
}
