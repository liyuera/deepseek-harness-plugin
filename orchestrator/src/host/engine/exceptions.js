/**
 * 异常队列（S4）：节点受阻/失败时按类入队，人工可批量重试或裁决；
 * 不卡调度、不再烧预算；同类同节点只保留一条 open 记录（更新 attempts/message）。
 *
 * 每类修复上限（供 UI/策略参考；实际重试仍受 retry-policy 约束）：
 * env=1, dependency=2, acceptance=3, ambiguity=0, scope-conflict=0, budget=0,
 * merge-conflict=2, integration-failed=2, unsafe-check=0, other=1。
 */
import { EXCEPTION_CLASSES } from '../domain.js'

export const REPAIR_LIMITS = Object.freeze({
  env: 1,
  dependency: 2,
  acceptance: 3,
  ambiguity: 0,
  'scope-conflict': 0,
  budget: 0,
  'merge-conflict': 2,
  'integration-failed': 2,
  'unsafe-check': 0,
  other: 1,
})

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

/** 失败码 → 异常类。 */
export function exceptionClassOf(code) {
  const value = String(code ?? '')
  if (['scope-violation', 'merge-conflict', 'scope-conflict'].includes(value)) return 'scope-conflict'
  if (['checks-failed', 'acceptance-tampered', 'bad-output', 'readonly-violation'].includes(value)) return 'acceptance'
  if (['integration-failed'].includes(value)) return 'integration-failed'
  if (['budget-exhausted', 'budget'].includes(value)) return 'budget'
  if (['unsafe-check'].includes(value)) return 'unsafe-check'
  if (['session-unavailable', 'session-error', 'isolation-failed', 'env-denied'].includes(value)) return 'env'
  if (['dependency'].includes(value)) return 'dependency'
  if (['stalled', 'no-claim', 'crash', 'timeout', 'interrupted', 'user-abort'].includes(value)) return 'ambiguity'
  return EXCEPTION_CLASSES.includes(value) ? value : 'other'
}

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store
 * @param {{notify: Function}} [deps.notifications]
 * @param {() => number} [deps.now]
 */
export function createExceptionQueue({ store, notifications, now = Date.now } = {}) {
  if (store === null || typeof store !== 'object' || typeof store.putException !== 'function') {
    throw new TypeError('createExceptionQueue({ store }) requires the opened store')
  }
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())
  const limits = REPAIR_LIMITS
  const notify = async (input) => {
    if (notifications === null || notifications === undefined || typeof notifications.notify !== 'function') return
    try { await notifications.notify(input) } catch { /* ignore */ }
  }

  /**
   * 记录一次受阻/失败。同 node+code 已有 open 记录 → 更新 attempts/message，不重复建。
   */
  async function recordBlocked({ projectId, nodeId, attemptId = null, code, message = '', attempts = 0 } = {}) {
    if (!nonEmpty(projectId) || !nonEmpty(nodeId)) return { ok: false, code: 'invalid-arguments', message: 'projectId/nodeId 必填' }
    if (!nonEmpty(code)) return { ok: false, code: 'invalid-arguments', message: 'code 必填' }
    const klass = exceptionClassOf(code)
    const existing = typeof store.findOpenException === 'function' ? store.findOpenException(projectId, nodeId, code) : undefined
    const saved = await store.putException({
      exceptionId: existing?.exceptionId ?? `exc-${nodeId}-${code}`,
      projectId,
      nodeId,
      attemptId,
      class: klass,
      code,
      status: 'open',
      message,
      attempts: Math.max(existing?.attempts ?? 0, attempts),
      createdAt: existing?.createdAt ?? timestamp(),
    })
    if (saved.ok !== true) return saved
    if (saved.created === true) {
      await notify({
        projectId,
        nodeId,
        kind: 'exception-open',
        dedupeKey: `exception:${nodeId}:${code}`,
        message: `节点 ${nodeId} 进入异常队列（${klass}/${code}）：${message}`.slice(0, 1000),
      })
    }
    return { ok: true, exception: saved.exception, created: saved.created === true, limit: limits[klass] ?? 0 }
  }

  /** 重试/人工处理后关闭该节点所有 open 异常。 */
  async function resolve({ projectId, nodeId, resolution = 'retried' } = {}) {
    if (!nonEmpty(projectId) || !nonEmpty(nodeId)) return { ok: false, code: 'invalid-arguments' }
    const open = typeof store.listExceptions === 'function' ? store.listExceptions(projectId, { status: 'open', nodeId }) : []
    const resolved = []
    for (const item of open) {
      const saved = await store.putException({
        ...item,
        status: 'resolved',
        resolvedAt: timestamp(),
        resolution,
      })
      if (saved.ok === true) resolved.push(saved.exception.exceptionId)
    }
    return { ok: true, resolved }
  }

  function list({ projectId, status, nodeId } = {}) {
    if (!nonEmpty(projectId)) return { ok: false, code: 'invalid-arguments' }
    const filter = {}
    if (nonEmpty(status)) filter.status = status
    if (nonEmpty(nodeId)) filter.nodeId = nodeId
    const items = store.listExceptions(projectId, filter).map((item) => ({
      ...item,
      classLimit: limits[item.class] ?? 0,
    }))
    return {
      ok: true,
      data: {
        items,
        open: items.filter((item) => item.status === 'open').length,
        byClass: items.reduce((acc, item) => {
          acc[item.class] = (acc[item.class] ?? 0) + 1
          return acc
        }, {}),
      },
    }
  }

  return { recordBlocked, resolve, list, REPAIR_LIMITS: limits }
}
