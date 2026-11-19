/**
 * 驱动租约（P3-11，spec §8.9）：驱动会话心跳 30s、90s 过期。
 *
 * 人工动作（审批/暂停/继续/重试）必须来自 lease holder；否则返回 `not-driver`
 * （过期后需重新心跳续租，续租由宿主在驱动会话注册/活动时触发）。
 */

/** 心跳间隔（spec §8.9）。 */
export const LEASE_HEARTBEAT_MS = 30_000
/** 租约有效期（spec §8.9）。 */
export const LEASE_TTL_MS = 90_000

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value !== ''

/**
 * @param {{sessionId?: string, now?: number, ttlMs?: number}} input
 * @returns {{sessionId: string, heartbeatAt: number, expiresAt: number}}
 */
export function createLease({ sessionId, now = Date.now(), ttlMs = LEASE_TTL_MS } = {}) {
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : LEASE_TTL_MS
  const at = Number.isFinite(now) ? now : Date.now()
  return {
    sessionId: nonEmpty(sessionId) ? sessionId : '',
    heartbeatAt: at,
    expiresAt: at + ttl,
  }
}

/**
 * 续期（保留 sessionId，刷新时间窗）。
 *
 * @param {{sessionId?: string}|null|undefined} lease
 * @param {number} [now]
 * @returns {{sessionId: string, heartbeatAt: number, expiresAt: number}}
 */
export function heartbeatLease(lease, now = Date.now()) {
  return createLease({ sessionId: isRecord(lease) ? lease.sessionId : '', now })
}

/**
 * @param {{sessionId?: string, expiresAt?: number}|null|undefined} lease
 * @param {number} [now]
 * @returns {boolean}
 */
export function leaseValid(lease, now = Date.now()) {
  if (!isRecord(lease) || !nonEmpty(lease.sessionId) || !Number.isFinite(lease.expiresAt)) return false
  return (Number.isFinite(now) ? now : Date.now()) < lease.expiresAt
}

/**
 * 人工动作授权：必须是未过期租约的持有者。
 *
 * @param {{lease?: object|null, sessionId?: string, now?: number}} input
 * @returns {{ok: true}|{ok: false, code: 'not-driver', expired: boolean}}
 */
export function driverAuthorization({ lease, sessionId, now = Date.now() } = {}) {
  if (!isRecord(lease) || !nonEmpty(lease.sessionId)) return { ok: false, code: 'not-driver', expired: false }
  if (nonEmpty(sessionId) && sessionId !== lease.sessionId) return { ok: false, code: 'not-driver', expired: false }
  if (!nonEmpty(sessionId)) return { ok: false, code: 'not-driver', expired: false }
  if (!leaseValid(lease, now)) return { ok: false, code: 'not-driver', expired: true }
  return { ok: true }
}
