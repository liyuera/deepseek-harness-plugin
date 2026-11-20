/**
 * P6-04 操作日志（append-only audit）。
 *
 * 记录所有会改变项目/节点/执行状态的操作 + 画布人工按钮：
 *   - actor: user（UI 命令 / 画布按钮）/ agent（orch_* 工具）/ engine（自动执行）/ system；
 *   - action: 稳定动词串（`command:approve-plan`、`tool:orch_plan`、`engine:transition`、`ui:open-chat` …）；
 *   - source: `http` / `command` / `tool` / `engine` / `ui` / `recovery`；
 *   - detail: 有界 JSON（序列化后 ≤2000 字符），不落凭据/完整会话 id。
 *
 * 写入失败绝不抛出：日志不能影响主流程。
 */

/** detail 序列化上限（字符）。 */
export const AUDIT_DETAIL_MAX = 2000

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** 有界序列化：错误/循环引用/超大对象都降级成字符串或截断 JSON。 */
export function boundedDetail(value, max = AUDIT_DETAIL_MAX) {
  if (value === undefined || value === null) return null
  let text
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value)
  } catch {
    text = String(value)
  }
  if (typeof text !== 'string') return null
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

/**
 * @param {{store: object, now?: () => number}} deps
 */
export function createAuditLog({ store, now = Date.now, fileLog = null, projectNameOf = null } = {}) {
  if (store === null || typeof store !== 'object' || typeof store.appendAudit !== 'function') {
    throw new TypeError('createAuditLog({ store }) requires the opened store')
  }
  let seq = 0
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())

  /**
   * 追加一条日志（永不抛出）。
   * @param {{actor?: object, action?: string, source?: string, projectId?: string|null, target?: unknown, detail?: unknown, result?: {ok?: boolean, code?: string}}} input
   */
  async function record(input) {
    const source = typeof input?.source === 'string' && input.source !== '' ? input.source : 'system'
    const action = typeof input?.action === 'string' && input.action !== '' ? input.action : `${source}:unknown`
    const actor = isRecord(input?.actor) && typeof input.actor.kind === 'string' ? input.actor : { kind: 'system' }
    try {
      const written = await store.appendAudit({
        id: `audit-${timestamp().toString(36)}-${(seq += 1)}`,
        at: timestamp(),
        actor: {
          kind: ['user', 'agent', 'engine', 'system'].includes(actor.kind) ? actor.kind : 'system',
          ...(typeof actor.id === 'string' && actor.id !== '' ? { id: actor.id.slice(0, 200) } : {}),
          ...(typeof actor.label === 'string' && actor.label !== '' ? { label: actor.label.slice(0, 200) } : {}),
        },
        action,
        source,
        projectId: typeof input?.projectId === 'string' && input.projectId !== '' ? input.projectId : null,
        target: input?.target === undefined ? null : input.target,
        detail: boundedDetail(input?.detail),
        result: isRecord(input?.result)
          ? { ok: input.result.ok === true, ...(typeof input.result.code === 'string' && input.result.code !== '' ? { code: input.result.code.slice(0, 100) } : {}) }
          : { ok: true },
      })
      return written
    } catch {
      return { ok: false, code: 'audit-failed' }
    } finally {
      // 文件层（`项目/日期/类型.log`）独立写；存储失败也尽量落盘。
      if (fileLog !== null && typeof fileLog.append === 'function') {
        try {
          void fileLog.append({
            at: timestamp(),
            actor,
            action,
            source,
            projectId: typeof input?.projectId === 'string' && input.projectId !== '' ? input.projectId : null,
            target: input?.target ?? null,
            detail: boundedDetail(input?.detail),
            result: isRecord(input?.result) ? { ok: input.result.ok === true, ...(input.result.code === undefined ? {} : { code: input.result.code }) } : { ok: true },
          })
        } catch {
          /* 文件日志写失败不影响主流程 */
        }
      }
    }
  }

  /** 最近日志（项目/全局）；给 GET /audit 用。 */
  function list(projectId, options = {}) {
    return store.listAudit(projectId, options)
  }

  return { record, list, detailOf: boundedDetail }
}

/** 派生 projectId/nodeId（包装 store 写方法时用）。 */
export function auditTargetOf(method, args, result) {
  const first = args[0]
  const input = isRecord(first) ? first : {}
  const projectId = typeof first === 'string' && first !== ''
    ? first
    : (typeof input.projectId === 'string' && input.projectId !== '' ? input.projectId : (result?.project?.id ?? result?.node?.projectId ?? null))
  const nodeId = typeof args[1] === 'string' && args[1] !== ''
    ? args[1]
    : (typeof input.nodeId === 'string' ? input.nodeId : (result?.node?.id ?? null))
  return {
    projectId: typeof projectId === 'string' && projectId !== '' ? projectId : null,
    target: nodeId !== null && nodeId !== undefined ? { kind: 'node', nodeId } : null,
  }
}

/** 会写库的 store 方法（与 pubsub 的写集合一致）。 */
const MUTATING = Object.freeze([
  'openProject', 'updateProject', 'mutateProject',
  'putNode', 'deleteNode', 'putEdge',
  'setNodeCollapsed', 'setNodeChat', 'setNodeActiveSession', 'setNodeStalled',
  'putAttempt', 'setAttemptClaim', 'putNotification', 'ackNotification',
  'putProposal', 'deleteProject', 'transition',
])

/**
 * 包装 store：每次写库自动记一条 audit（actor/source 由包装方指定）。
 *
 * @param {object} store
 * @param {ReturnType<typeof createAuditLog>} audit
 * @param {{actor: object, source: string}} options
 */
export function withAuditStore(store, audit, { actor = { kind: 'system' }, source = 'store' } = {}) {
  if (store === null || typeof store !== 'object') throw new TypeError('withAuditStore requires the opened store')
  if (audit === null || typeof audit.record !== 'function') throw new TypeError('withAuditStore requires an audit log')
  const wrapped = { ...store }
  for (const method of MUTATING) {
    const original = store[method]
    if (typeof original !== 'function') continue
    wrapped[method] = async (...args) => {
      const result = await original.apply(store, args)
      const { projectId, target } = auditTargetOf(method, args, result)
      void audit.record({
        actor,
        source,
        action: `${source}:${method}`,
        projectId,
        target,
        detail: { args: summarizeArgs(args), result: result?.ok === true ? { ok: true, code: result.code } : { ok: false, code: result?.code } },
        result: { ok: result?.ok === true, code: typeof result?.code === 'string' ? result.code : undefined },
      })
      return result
    }
  }
  return wrapped
}

/** 参数摘录：只留原语/短数组，避免把整棵树写进日志。 */
function summarizeArgs(args) {
  const first = args[0]
  if (typeof first === 'string') return { projectId: first, second: typeof args[1] === 'string' ? args[1] : undefined }
  if (isRecord(first)) {
    return {
      id: typeof first.id === 'string' ? first.id : undefined,
      projectId: typeof first.projectId === 'string' ? first.projectId : undefined,
      nodeId: typeof first.nodeId === 'string' ? first.nodeId : undefined,
      kind: typeof first.kind === 'string' ? first.kind : undefined,
      status: typeof first.status === 'string' ? first.status : undefined,
      to: typeof first.to === 'string' ? first.to : undefined,
      action: typeof first.action === 'string' ? first.action : undefined,
    }
  }
  return undefined
}
