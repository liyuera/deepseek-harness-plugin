/**
 * 项目治理（P3-11）：把预算 / 熔断 / 驱动租约接到 store。
 *
 * - `reserveAttempt`：预算不足 → 项目 `paused(budget-exhausted)`（**不 failed**）；
 * - `settleAttempt`：按 attempt.cost / activeMs 结算 `budgetUsed`；
 * - `recordResult`：成功清零；失败累计 consecutiveFailures，达到 breaker 阈值 →
 *   项目 `paused(breaker)` + 通知；
 * - `heartbeat` / `authorize`：驱动租约 30s 心跳、90s 过期；非 lease holder →
 *   `not-driver`（过期同样按 not-driver 拒绝，需重新心跳）。
 *
 * 宿主侧（P3-13）在 tick/执行 attempt 前后调用这些方法；本模块不 import 宿主包。
 */
import { breakerTripped, reserveBudget, settleBudget } from './budget.js'
import { createLease, driverAuthorization } from './lease.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const fail = (code, message) => ({ ok: false, code, message })

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store（`getProject`/`updateProject`）
 * @param {() => number} [deps.now]
 * @param {(input: object) => Promise<void>} [deps.notify] 通知 outbox（P3-12 接线）
 * @returns {object} governor
 */
export function createGovernor({ store, now = Date.now, notify } = {}) {
  if (store === null || typeof store !== 'object' || typeof store.getProject !== 'function' || typeof store.updateProject !== 'function') {
    throw new TypeError('createGovernor({ store }) requires the opened store')
  }
  const notifyFn = typeof notify === 'function' ? notify : async () => {}
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())

  /** 项目暂停（系统原因）；节点状态不动。 */
  async function pause({ projectId, code, message }) {
    return store.updateProject(projectId, {
      status: 'paused',
      statusReason: { code, message, at: timestamp(), by: 'system' },
    })
  }

  return {
    /** 驱动会话心跳：写/刷新 `driverLease`。 */
    async heartbeat({ projectId, sessionId } = {}) {
      if (typeof sessionId !== 'string' || sessionId === '') return fail('not-driver', '缺少驱动会话身份')
      if (store.getProject(projectId) === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
      const lease = createLease({ sessionId, now: timestamp() })
      const updated = await store.updateProject(projectId, { driverLease: lease })
      return updated.ok ? { ok: true, lease: updated.project.driverLease } : updated
    },

    /** 人工动作授权：必须是未过期租约的持有者。 */
    authorize({ projectId, sessionId } = {}) {
      const project = store.getProject(projectId)
      if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
      return driverAuthorization({ lease: project.driverLease, sessionId, now: timestamp() })
    },

    /**
     * attempt 前预留预算；不足 → 暂停项目并返回 `budget-exhausted`。
     */
    async reserveAttempt({ projectId, estimateTokens = 0 } = {}) {
      if (typeof store.mutateProject !== 'function') {
        const project = store.getProject(projectId)
        if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
        const reserved = reserveBudget({ project, estimateTokens })
        if (!reserved.ok) {
          const paused = await pause({ projectId, code: 'budget-exhausted', message: `预算不足：${reserved.reasons.join(', ')}` })
          return { ok: false, code: 'budget-exhausted', reasons: reserved.reasons, paused: paused.ok === true }
        }
        const updated = await store.updateProject(projectId, { budgetUsed: reserved.budgetUsed })
        return updated.ok ? { ok: true, budgetUsed: updated.project.budgetUsed } : updated
      }
      const result = await store.mutateProject(projectId, (project) => {
        const reserved = reserveBudget({ project, estimateTokens })
        if (!reserved.ok) return { budgetExhausted: true, reasons: reserved.reasons }
        return { budgetUsed: reserved.budgetUsed }
      })
      if (result.ok !== true) return result
      if (result.project === undefined) return result
      const marker = isRecord(result.patch) ? result.patch : {}
      if (marker.budgetExhausted === true) {
        const paused = await pause({
          projectId,
          code: 'budget-exhausted',
          message: `预算不足：${(marker.reasons ?? []).join(', ')}`,
        })
        return { ok: false, code: 'budget-exhausted', reasons: marker.reasons, paused: paused.ok === true }
      }
      return { ok: true, budgetUsed: result.project.budgetUsed }
    },

    /** attempt 结束结算（tokens/activeMs/dayTokens + 释放预留）。 */
    async settleAttempt({
      projectId,
      cost = {},
      activeMs = 0,
      reservedTokens = 0,
      retry = false,
      recorded = true,
    } = {}) {
      const project = store.getProject(projectId)
      if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
      const settled = settleBudget({ project, cost, activeMs, reservedTokens, retry, recorded })
      const updated = await store.updateProject(projectId, { budgetUsed: settled.budgetUsed })
      return updated.ok ? { ok: true, budgetUsed: updated.project.budgetUsed } : updated
    },

    /**
     * 记录一次 attempt 结果：成功清零连续失败；失败累计到熔断阈值 → paused(breaker) + 通知。
     */
    async recordResult({ projectId, ok, failureCode } = {}) {
      const project = store.getProject(projectId)
      if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
      const previous = Number.isInteger(project.consecutiveFailures) && project.consecutiveFailures >= 0
        ? project.consecutiveFailures
        : 0
      const consecutiveFailures = ok === true ? 0 : previous + 1
      const updated = await store.updateProject(projectId, { consecutiveFailures })
      if (updated.ok !== true) return updated
      if (ok === true || !breakerTripped({ project: updated.project, consecutiveFailures })) {
        return { ok: true, consecutiveFailures }
      }
      const paused = await pause({
        projectId,
        code: 'breaker',
        message: `连续失败 ${consecutiveFailures} 次（${typeof failureCode === 'string' ? failureCode : 'unknown'}）`,
      })
      const name = isRecord(updated.project) && typeof updated.project.name === 'string' ? updated.project.name : projectId
      await notifyFn({
        projectId,
        kind: 'state',
        dedupeKey: `state:${projectId}:paused:breaker`,
        message: `项目「${name}」连续失败 ${consecutiveFailures} 次，已暂停`,
      })
      return { ok: false, code: 'breaker', paused: paused.ok === true, consecutiveFailures }
    },
  }
}
