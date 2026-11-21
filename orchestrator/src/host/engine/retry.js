/**
 * 失败分类与重试决策（P3-09，spec §8.5 / §8.10.4）。
 *
 * 三层语义：
 *   - `auto`：可自动重试（timeout / no-claim / bad-output / session-error / crash；checks-failed
 *     由 continuation 承载，但按「计重试」口径分类）；
 *   - `manual`：不自动重试，等人工处理（user-abort / interrupted / 会话不可用 / 容量 /
 *     驱动离线 / continuation 耗尽）；
 *   - `none`：明确不修（scope-violation / foreign-change），立即升级人工门禁。
 *
 * 崩溃重试预算：`maxAttempts = 4` = 初次 + 3 次重试；只有 `consumesAttempt` 的失败计入。
 * 同会话优先；连续失败达到 `sessionReuse.maxAttemptsBeforeReset`（默认 2）后改用
 * `retry-new-session`（清旧 chat 绑定，由会话服务新建）。
 */

/** 崩溃重试总预算：初次 + 3 次重试（spec §8.10.4）。 */
export const MAX_ATTEMPTS = 4
/** 默认多少次尝试后改用新会话（spec §5.7 sessionReuse）。 */
export const DEFAULT_MAX_ATTEMPTS_BEFORE_RESET = 2
/** 新会话重试的 attempt.trigger。 */
export const RETRY_NEW_SESSION_TRIGGER = 'retry-new-session'

const policy = (kind, consumesAttempt, backoffMs = 0) => Object.freeze({ kind, consumesAttempt, backoffMs })

/** 失败码 → 重试策略。 */
export const FAILURE_POLICIES = Object.freeze({
  timeout: policy('auto', true),
  // P6-12：子代理 turn 结束但没有 claim（崩溃/空转）——和 timeout 一样可自动重试。
  'no-claim': policy('auto', true),
  'bad-output': policy('auto', true),
  'session-error': policy('auto', true),
  crash: policy('auto', true),
  // checks-failed 的实际修复由 P3-08 continuation 承载；这里保留「计重试」口径。
  'checks-failed': policy('auto', true),
  'correction-exhausted': policy('manual', false),
  'user-abort': policy('manual', false),
  interrupted: policy('manual', false),
  'session-unavailable': policy('manual', false),
  capacity: policy('manual', false),
  'driver-offline': policy('manual', false),
  'not-queued': policy('manual', false),
  'scope-violation': policy('none', false),
  'foreign-change': policy('none', false),
})

/**
 * @param {string} code
 * @returns {{code: string, kind: 'auto'|'manual'|'none', consumesAttempt: boolean, backoffMs: number, retryable: boolean}}
 */
export function classifyFailure(code) {
  const key = typeof code === 'string' && code !== '' ? code : 'unknown'
  const found = FAILURE_POLICIES[key]
  if (found !== undefined) return { code: key, ...found, retryable: found.kind === 'auto' }
  return { code: key, kind: 'manual', consumesAttempt: false, backoffMs: 0, retryable: false }
}

/**
 * 根据「已记录 attempt（含当前失败）」与失败码决定下一步。
 *
 * @param {{attempts?: object[], failure?: {code?: string}, maxAttempts?: number, sessionReuse?: object}} input
 * @returns {{retry: boolean, action: 'retry'|'failed'|'manual'|'block', code?: string, trigger?: string, policy: object, counted: number, maxAttempts: number}}
 */
export function decideRetry({ attempts, failure, maxAttempts = MAX_ATTEMPTS, sessionReuse } = {}) {
  const list = Array.isArray(attempts) ? attempts : []
  const failurePolicy = classifyFailure(failure?.code)
  const counted = list.filter((attempt) => (
    attempt !== null && typeof attempt === 'object'
    && attempt.failure !== null && typeof attempt.failure === 'object'
    && classifyFailure(attempt.failure.code).consumesAttempt
  )).length
  const limit = Number.isInteger(maxAttempts) && maxAttempts > 0 ? maxAttempts : MAX_ATTEMPTS

  if (failurePolicy.retryable !== true) {
    return {
      retry: false,
      action: failurePolicy.kind === 'none' ? 'block' : 'manual',
      policy: failurePolicy,
      counted,
      maxAttempts: limit,
    }
  }
  if (counted >= limit) {
    return { retry: false, action: 'failed', code: 'crash', policy: failurePolicy, counted, maxAttempts: limit }
  }
  const beforeReset = Number.isInteger(sessionReuse?.maxAttemptsBeforeReset) && sessionReuse.maxAttemptsBeforeReset > 0
    ? sessionReuse.maxAttemptsBeforeReset
    : DEFAULT_MAX_ATTEMPTS_BEFORE_RESET
  const trigger = counted >= beforeReset ? RETRY_NEW_SESSION_TRIGGER : 'retry'
  return { retry: true, action: 'retry', trigger, policy: failurePolicy, counted, maxAttempts: limit }
}
