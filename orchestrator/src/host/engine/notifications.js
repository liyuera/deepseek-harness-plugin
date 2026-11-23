/**
 * 通知 outbox（P3-12，spec §8.8）：`notifications` 表 + dedupeKey 去重 +
 * 每项目每分钟最多 2 次 followup 唤醒限流（超出留 pending，下个窗口再投）。
 *
 * `notify` 只写 outbox（同一 dedupeKey 更新，不重复建）；`flush` 负责实际唤醒：
 * 按 pending createdAt 顺序投递，标记 deliveredAt；投递失败不标记（下次重试）。
 * 宿主侧（P3-13）把 `followup` 接到 `agent.followup` / `subagents.sendMessage`。
 */

import { redactSecrets } from './security.js'

/** 每项目每分钟 followup 上限（spec §8.8）。 */
export const FOLLOWUP_RATE_PER_MINUTE = 2
const MINUTE_MS = 60_000

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const redact = (text) => {
  if (typeof text !== 'string' || text === '') return text
  try {
    // 延迟 require 避免循环依赖（security.js 不依赖 notifications）。
    return redactSecrets(text)
  } catch {
    return text
  }
}

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store（`putNotification`/`listNotifications`/`getNotification`）
 * @param {() => number} [deps.now]
 * @param {(input: object) => Promise<void>} [deps.followup] 实际唤醒（默认 no-op，测试/宿主注入）
 * @param {number} [deps.ratePerMinute]
 * @returns {{notify: Function, flush: Function}}
 */
export function createNotificationService({ store, now = Date.now, followup, ratePerMinute = FOLLOWUP_RATE_PER_MINUTE } = {}) {
  if (store === null || typeof store !== 'object'
    || typeof store.putNotification !== 'function' || typeof store.listNotifications !== 'function') {
    throw new TypeError('createNotificationService({ store }) requires the opened store')
  }
  const followupFn = typeof followup === 'function' ? followup : async () => {}
  const limit = Number.isInteger(ratePerMinute) && ratePerMinute > 0 ? ratePerMinute : FOLLOWUP_RATE_PER_MINUTE
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())
  /** `${projectId}:${minuteIndex}` → 已投递次数 */
  const buckets = new Map()

  return {
    /**
     * 写/更新 outbox。同 dedupeKey 重复调用不会产生第二行（store.putNotification 语义），
     * 返回值 `duplicate` 标记是否命中已有通知（P3-12 验收：通知不重复）。
     */
    async notify({ projectId, nodeId, kind, message, dedupeKey } = {}) {
      if (typeof projectId !== 'string' || projectId === '') return { ok: false, code: 'invalid-argument', message: 'projectId 必填' }
      if (typeof dedupeKey !== 'string' || dedupeKey === '') return { ok: false, code: 'invalid-argument', message: 'dedupeKey 必填' }
      const existing = typeof store.getNotification === 'function'
        ? store.getNotification(projectId, dedupeKey)
        : undefined
      const saved = await store.putNotification({ projectId, nodeId, kind, message: redact(message), dedupeKey })
      if (saved.ok !== true) return saved
      return { ok: true, notification: saved.notification, duplicate: existing !== undefined }
    },

    /**
     * 投递 pending 通知（每分钟限流）。超出限流的留在 pending。
     *
     * @param {{projectId?: string}} input
     * @returns {Promise<{ok: boolean, delivered: number, pending: number, code?: string}>}
     */
    async flush({ projectId } = {}) {
      if (store.getProject(projectId) === undefined) {
        return { ok: false, code: 'unknown-project', delivered: 0, pending: 0 }
      }
      const currentTime = timestamp()
      const minuteIndex = Math.floor(currentTime / MINUTE_MS)
      const bucketKey = `${projectId}:${minuteIndex}`
      const used = buckets.get(bucketKey) ?? 0
      const budget = Math.max(0, limit - used)
      const pending = store.listNotifications(projectId)
        .filter((notice) => notice.deliveredAt === null || notice.deliveredAt === undefined)
      const delivery = budget > 0 ? pending.slice(0, budget) : []
      let delivered = 0
      for (const notice of delivery) {
        await followupFn({
          projectId,
          nodeId: isRecord(notice) && typeof notice.nodeId === 'string' ? notice.nodeId : null,
          kind: notice.kind,
          dedupeKey: notice.dedupeKey,
          message: notice.message,
        })
        await store.putNotification({ ...notice, deliveredAt: currentTime })
        delivered += 1
      }
      if (delivered > 0) buckets.set(bucketKey, used + delivered)
      // 清掉过期窗口，避免长驻进程内存无界
      for (const key of buckets.keys()) {
        const minute = Number(key.slice(key.lastIndexOf(':') + 1))
        if (Number.isFinite(minute) && minuteIndex - minute > 5) buckets.delete(key)
      }
      return { ok: true, delivered, pending: pending.length - delivered }
    },
  }
}
