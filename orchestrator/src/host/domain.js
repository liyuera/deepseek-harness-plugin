/** 领域类型、图校验与写入 schema（纯逻辑；不 import @deepseek-ai/*）。 */
import { KIND_CONTRACT, ORCH_KINDS, TASK_CATS, canContain, isContainerKind, isOrchKind, mapLegacyKind } from '../shared/kind-contract.js'

export const NODE_KINDS = [
  'project', 'phase', 'stream', 'module', 'feature', 'spec', 'contract', 'api', 'page',
  'component', 'style', 'data', 'migration', 'test', 'review', 'gate', 'integration',
  'deploy', 'doc', 'experiment', 'human', 'decision', 'bugfix', 'refactor', 'spike', 'task',
]
export const CONTAINER_KINDS = new Set(['project', 'phase', 'stream', 'module', 'feature', 'doc'])
export const PROJECT_STATUSES = new Set(['planning', 'awaiting-approval', 'running', 'paused', 'done'])
export { ORCH_KINDS, TASK_CATS, canContain, isContainerKind, isOrchKind }
export const NODE_STATUSES = new Set(['draft', 'ready', 'queued', 'running', 'verifying', 'awaiting-human', 'blocked', 'done', 'failed', 'cancelled', 'stale'])

/**
 * 节点会话绑定字段：只能由节点会话服务（`sessions.js` → `store.setNodeChat`）写入。
 * 普通节点写入口（HTTP `node` / 工具 `orch_node`）必须剥掉，否则客户端可以伪造
 * `{chatSessionId, chatParentSessionId, chatSandboxPinned}`，让 session/open 直接
 * 复用别人的会话并谎报 pin 成功。
 */
export const CHAT_SESSION_FIELDS = Object.freeze(['chatSessionId', 'chatParentSessionId', 'chatSandboxPinned'])

/**
 * 执行引擎绑定字段（P3）：`activeSessionId` / `lastAttemptId` 由 attempt 执行器
 * 与状态机写入。和 chat 字段一样不能由 agent 节点写入口伪造，否则可以谎报
 * 会话/attempt 绑定、绕过引擎的截图与证据校验。
 */
export const ENGINE_SESSION_FIELDS = Object.freeze(['activeSessionId', 'lastAttemptId'])

/** 所有由宿主侧服务（而不是 agent 节点写入）维护的节点字段。 */
export const HOST_MANAGED_FIELDS = Object.freeze([...CHAT_SESSION_FIELDS, ...ENGINE_SESSION_FIELDS])

/** 返回去掉宿主管理字段的浅拷贝（非对象原样返回）。 */
export function stripHostManagedFields(node) {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return node
  const next = { ...node }
  for (const key of HOST_MANAGED_FIELDS) delete next[key]
  return next
}

/** @deprecated 使用 {@link stripHostManagedFields}；保留旧名供既有调用方过渡。 */
export const stripChatSessionFields = stripHostManagedFields
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/])/

const fail = (code, message, details) => ({ ok: false, code, message, ...(details === undefined ? {} : { details }) })
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const nonEmpty = v => typeof v === 'string' && v.trim() !== ''

/** P3-01：项目预算计数（spec §5.1 / §5.5 三个计数口径）。 */
export const BUDGET_USED_FIELDS = Object.freeze([
  'attemptsRecorded', 'attemptsRetryCounted', 'attemptsBudgetCounted',
  'tokensIn', 'tokensOut', 'activeMs', 'reservedTokens', 'dayTokensUsed',
])
/** attempt 触发来源（spec §5.5）。 */
export const ATTEMPT_TRIGGERS = Object.freeze(['initial', 'retry', 'retry-new-session', 'resume', 'repair', 'manual'])
/** attempt 结束原因（spec §5.5）。 */
export const ATTEMPT_STOP_REASONS = Object.freeze([
  'completed', 'aborted', 'error', 'max-tokens', 'timeout', 'user-abort', 'interrupted',
])
/** 节点级重试策略（spec §5.7 / §8.5；具体分类由 P3-09 消费）。 */
export const RETRY_POLICY_KINDS = Object.freeze(['auto', 'manual', 'none'])

const nonNegative = v => (Number.isFinite(v) && v >= 0 ? v : 0)

/** 预算计数：只保留已知字段，非法/缺失按 0；返回新对象（可安全被引擎累加）。 */
export function emptyBudgetUsed() {
  const budget = {}
  for (const field of BUDGET_USED_FIELDS) budget[field] = 0
  return budget
}

function normalizeBudgetUsed(value) {
  const source = isObject(value) ? value : {}
  const budget = {}
  for (const field of BUDGET_USED_FIELDS) budget[field] = nonNegative(source[field])
  return budget
}

/** `{code,message,at,by}`；缺 code 视为没有原因（paused/blocked 的必填校验在状态机）。 */
function normalizeStatusReason(value) {
  if (!isObject(value) || !nonEmpty(value.code)) return null
  return {
    code: value.code,
    message: typeof value.message === 'string' ? value.message : '',
    at: Number.isFinite(value.at) ? value.at : null,
    by: nonEmpty(value.by) ? value.by : null,
  }
}

/** 节点受阻原因 `{code,message}`；无原因时 null。 */
function normalizeBlockedReason(value) {
  if (!isObject(value) || !nonEmpty(value.code)) return null
  return {
    code: value.code,
    message: typeof value.message === 'string' ? value.message : '',
  }
}

/** 节点估算：新 `estimate` 对象优先，旧 `estimateFiles` 作为 files 的回退。 */
function normalizeEstimate(value, fallbackFiles) {
  const source = isObject(value) ? value : {}
  const files = source.files !== undefined ? source.files : fallbackFiles
  return {
    files: Number.isFinite(files) && files >= 0 ? files : null,
    minutes: Number.isFinite(source.minutes) && source.minutes > 0 ? source.minutes : null,
    tokens: Number.isFinite(source.tokens) && source.tokens >= 0 ? Math.round(source.tokens) : null,
  }
}

/** 驱动租约 `{sessionId,heartbeatAt,expiresAt}`（spec §5.1 / §8.9）；无租约时 null。 */
function normalizeDriverLease(value) {
  if (!isObject(value) || !nonEmpty(value.sessionId)) return null
  return {
    sessionId: value.sessionId,
    heartbeatAt: Number.isFinite(value.heartbeatAt) ? value.heartbeatAt : 0,
    expiresAt: Number.isFinite(value.expiresAt) ? value.expiresAt : 0,
  }
}

function normalizeRetryPolicy(value) {
  if (!isObject(value)) return null
  return {
    kind: RETRY_POLICY_KINDS.includes(value.kind) ? value.kind : 'auto',
    consumesAttempt: value.consumesAttempt === false ? false : true,
    backoffMs: nonNegative(value.backoffMs),
    maxAttempts: Number.isInteger(value.maxAttempts) && value.maxAttempts > 0 ? value.maxAttempts : null,
  }
}

function normalizeCost(value) {
  const source = isObject(value) ? value : {}
  return {
    tokensIn: nonNegative(source.tokensIn),
    tokensOut: nonNegative(source.tokensOut),
    ms: nonNegative(source.ms),
  }
}

export const PROJECT_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-project', 'project 必须是对象')
    if (!nonEmpty(value.id)) return fail('invalid-project', 'project.id 必填')
    if (!nonEmpty(value.name)) return fail('invalid-project', 'project.name 必填')
    if (!nonEmpty(value.cwd) || !ABSOLUTE.test(value.cwd)) return fail('invalid-project', 'project.cwd 必须是绝对路径')
    return {
      ok: true,
      value: {
        id: value.id, name: value.name.trim(), cwd: value.cwd,
        brief: typeof value.brief === 'string' ? value.brief : '',
        status: PROJECT_STATUSES.has(value.status) ? value.status : 'planning',
        planVersion: Number.isInteger(value.planVersion) && value.planVersion > 0 ? value.planVersion : 0,
        approvedPlanVersion: Number.isInteger(value.approvedPlanVersion) && value.approvedPlanVersion > 0
          ? value.approvedPlanVersion
          : null,
        planApprovals: Array.isArray(value.planApprovals) ? value.planApprovals.filter(isObject) : [],
        plannerSessionId: typeof value.plannerSessionId === 'string' && value.plannerSessionId !== ''
          ? value.plannerSessionId
          : null,
        plannerSandboxPinned: typeof value.plannerSandboxPinned === 'boolean' ? value.plannerSandboxPinned : null,
        // P3：暂停/阻塞原因与预算累计；v1 记录缺失时归一为空值。
        statusReason: normalizeStatusReason(value.statusReason),
        budgetUsed: normalizeBudgetUsed(value.budgetUsed),
        // P3-11：驱动租约与连续失败计数（熔断用）。
        driverLease: normalizeDriverLease(value.driverLease),
        consecutiveFailures: Number.isInteger(value.consecutiveFailures) && value.consecutiveFailures >= 0
          ? value.consecutiveFailures
          : 0,
        settings: isObject(value.settings) ? value.settings : {},
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
        updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : Date.now(),
      },
    }
  },
}

export const NODE_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-node', 'node 必须是对象')
    if (!nonEmpty(value.id)) return fail('invalid-node', 'node.id 必填')
    if (!nonEmpty(value.projectId)) return fail('invalid-node', 'node.projectId 必填')
    if (!NODE_KINDS.includes(value.kind)) return fail('invalid-node', `未知节点类型：${String(value.kind)}`)
    if (!nonEmpty(value.name)) return fail('invalid-node', 'node.name 必填')
    const status = value.status === undefined ? 'draft' : value.status
    if (!NODE_STATUSES.has(status)) return fail('invalid-node', `未知状态：${String(status)}`)
    if (value.parentId !== null && value.parentId !== undefined && !nonEmpty(value.parentId)) {
      return fail('invalid-node', 'node.parentId 必须是 null 或非空字符串')
    }
    return {
      ok: true,
      value: {
        id: value.id, projectId: value.projectId, parentId: value.parentId ?? null,
        kind: value.kind, name: value.name.trim(), status,
        // P3-02：规格版本（CAS expectedVersion 的依据；v1 记录缺失时按 1）。
        version: Number.isInteger(value.version) && value.version > 0 ? value.version : 1,
        blockedReason: normalizeBlockedReason(value.blockedReason),
        // v0.5：task 的交付物类别；其它 kind 保持 null（旧 kind 数据也为 null）。
        cat: nonEmpty(value.cat) && TASK_CATS.includes(value.cat) ? value.cat : null,
        readOnly: value.readOnly === true,
        checks: Array.isArray(value.checks)
          ? value.checks.filter(isObject).map((check) => {
            if (typeof check.type === 'string' && check.type !== '') return check
            const kind = typeof check.kind === 'string' ? check.kind : ''
            const type = kind === 'command' ? 'cmd' : kind
            return type === '' ? check : { ...check, type }
          })
          : [],
        targetNodeId: nonEmpty(value.targetNodeId) ? value.targetNodeId : null,
        waitFor: typeof value.waitFor === 'string' ? value.waitFor : '',
        estimateFiles: Number.isFinite(value.estimateFiles) && value.estimateFiles >= 0 ? value.estimateFiles : null,
        pinnedVersion: Number.isInteger(value.pinnedVersion) && value.pinnedVersion > 0 ? value.pinnedVersion : null,
        attempts: typeof value.attempts === 'string' ? value.attempts : '',
        stalled: value.stalled === true,
        lastFail: typeof value.lastFail === 'string' ? value.lastFail : '',
        intent: typeof value.intent === 'string' ? value.intent : '',
        executor: typeof value.executor === 'string' ? value.executor : '',
        acceptance: Array.isArray(value.acceptance) ? value.acceptance.filter(nonEmpty) : [],
        scope: Array.isArray(value.scope) ? value.scope.filter(nonEmpty) : [],
        system: value.system === true,
        collapsed: value.collapsed === true,
        order: Number.isFinite(value.order) ? value.order : 0,
        chatSessionId: nonEmpty(value.chatSessionId) ? value.chatSessionId : null,
        chatParentSessionId: nonEmpty(value.chatParentSessionId) ? value.chatParentSessionId : null,
        // 节点会话的 sandbox 降权是否已写入：true/false 是实测结论，null = 未知（旧记录）。
        chatSandboxPinned: value.chatSandboxPinned === true ? true : value.chatSandboxPinned === false ? false : null,
        // P3：执行引擎字段；v1 记录缺失时归一为空值。
        activeSessionId: nonEmpty(value.activeSessionId) ? value.activeSessionId : null,
        lastAttemptId: nonEmpty(value.lastAttemptId) ? value.lastAttemptId : null,
        estimate: normalizeEstimate(value.estimate, value.estimateFiles),
        retryPolicy: normalizeRetryPolicy(value.retryPolicy),
        // P4-04：契约冻结状态（contract 变更传播时 pending + frozenVersion+1）。
        freezeState: ['none', 'pending', 'frozen'].includes(value.freezeState) ? value.freezeState : 'none',
        frozenVersion: Number.isInteger(value.frozenVersion) && value.frozenVersion > 0 ? value.frozenVersion : null,
        expectedDuration: Number.isFinite(value.expectedDuration) && value.expectedDuration > 0
          ? value.expectedDuration
          : null,
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
        updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : Date.now(),
      },
    }
  },
}

/** 提议状态（spec §9.5）。snoozed 仍属于「未决」，过期清理不淘汰。 */
export const PROPOSAL_STATUSES = Object.freeze(['pending', 'approved', 'rejected', 'expired', 'snoozed', 'superseded'])
/** 提议可表达的变更类别（spec §9.1）。 */
export const PROPOSAL_CHANGE_CLASSES = Object.freeze(['spec', 'contract', 'structure', 'scope', 'impl', 'evidence'])
/** 提议默认有效期：24h（spec §9.4）。 */
export const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000

/**
 * 提议记录（spec §9.5）。`pending/snoozed` 不淘汰；终态每项目有界保留。
 * patch 大小上限由工具层（P4-03）限制，这里只保证形状。
 */
/** P6-04：操作日志（只追加；detail 由 audit.js 截断为有界 JSON）。 */
export const AUDIT_ACTOR_KINDS = Object.freeze(['user', 'agent', 'engine', 'system'])
export const AUDIT_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-audit', 'audit 必须是对象')
    if (!nonEmpty(value.id)) return fail('invalid-audit', 'audit.id 必填')
    if (!nonEmpty(value.action)) return fail('invalid-audit', 'audit.action 必填')
    if (!nonEmpty(value.source)) return fail('invalid-audit', 'audit.source 必填')
    const actor = isObject(value.actor) ? value.actor : null
    if (actor === null || !AUDIT_ACTOR_KINDS.includes(actor.kind)) {
      return fail('invalid-audit', `audit.actor.kind 必须是 ${AUDIT_ACTOR_KINDS.join('/')}`)
    }
    return {
      ok: true,
      value: {
        id: value.id,
        at: Number.isFinite(value.at) ? value.at : Date.now(),
        actor: {
          kind: actor.kind,
          ...(nonEmpty(actor.id) ? { id: String(actor.id).slice(0, 200) } : {}),
          ...(nonEmpty(actor.label) ? { label: String(actor.label).slice(0, 200) } : {}),
        },
        action: String(value.action).slice(0, 200),
        source: String(value.source).slice(0, 100),
        projectId: nonEmpty(value.projectId) ? value.projectId : null,
        target: value.target === undefined ? null : value.target,
        detail: value.detail === undefined ? null : value.detail,
        result: isObject(value.result) && typeof value.result.ok === 'boolean'
          ? { ok: value.result.ok, ...(nonEmpty(value.result.code) ? { code: String(value.result.code).slice(0, 100) } : {}) }
          : { ok: true },
      },
    }
  },
}

export const PROPOSAL_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-proposal', 'proposal 必须是对象')
    if (!nonEmpty(value.proposalId)) return fail('invalid-proposal', 'proposal.proposalId 必填')
    if (!nonEmpty(value.projectId)) return fail('invalid-proposal', 'proposal.projectId 必填')
    if (!nonEmpty(value.nodeId)) return fail('invalid-proposal', 'proposal.nodeId 必填')
    if (!PROPOSAL_CHANGE_CLASSES.includes(value.changeClass)) {
      return fail('invalid-proposal', `未知 changeClass：${String(value.changeClass)}`)
    }
    const status = value.status === undefined ? 'pending' : value.status
    if (!PROPOSAL_STATUSES.includes(status)) return fail('invalid-proposal', `未知 proposal.status：${String(status)}`)
    const createdAt = Number.isFinite(value.createdAt) ? value.createdAt : Date.now()
    return {
      ok: true,
      value: {
        proposalId: value.proposalId,
        projectId: value.projectId,
        nodeId: value.nodeId,
        changeClass: value.changeClass,
        patch: isObject(value.patch) ? value.patch : null,
        rationale: typeof value.rationale === 'string' ? value.rationale.slice(0, 2000) : '',
        baseNodeVersion: Number.isInteger(value.baseNodeVersion) && value.baseNodeVersion > 0 ? value.baseNodeVersion : null,
        basePlanVersion: Number.isInteger(value.basePlanVersion) && value.basePlanVersion > 0 ? value.basePlanVersion : null,
        origin: typeof value.origin === 'string' ? value.origin.slice(0, 40) : 'agent',
        status,
        snoozedUntil: Number.isFinite(value.snoozedUntil) ? value.snoozedUntil : null,
        decidedBy: nonEmpty(value.decidedBy) ? value.decidedBy : null,
        decidedAt: Number.isFinite(value.decidedAt) ? value.decidedAt : null,
        decisionNote: typeof value.decisionNote === 'string' ? value.decisionNote.slice(0, 2000) : '',
        expiresAt: Number.isFinite(value.expiresAt) ? value.expiresAt : createdAt + PROPOSAL_TTL_MS,
        // P4-04：传播执行结果（幂等标记 + 影响摘要；有界）。
        appliedAt: Number.isFinite(value.appliedAt) ? value.appliedAt : null,
        effect: isObject(value.effect) ? value.effect : null,
        createdAt,
        updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : createdAt,
      },
    }
  },
}

export const EDGE_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-edge', 'edge 必须是对象')
    if (!nonEmpty(value.id) || !nonEmpty(value.projectId)) return fail('invalid-edge', 'edge.id/projectId 必填')
    if (!nonEmpty(value.from) || !nonEmpty(value.to)) return fail('invalid-edge', 'edge.from/to 必填')
    const type = value.type === undefined ? 'depends' : value.type
    if (!['depends', 'informs', 'blocks', 'verifies', 'consumes'].includes(type)) return fail('invalid-edge', `未知边类型：${String(type)}`)
    return { ok: true, value: { id: value.id, projectId: value.projectId, from: value.from, to: value.to, type } }
  },
}

/**
 * attempt 记录（spec §5.5）。主键 `${projectId}/${nodeId}/${attemptNo}`，由 store 负责；
 * 这里只做写入边界归一化：必填三键 + attemptNo，其余字段缺失给安全默认。
 * `retention` 由 store 的保留策略改写（full → summary），写入方一般不需要传。
 */
export const ATTEMPT_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-attempt', 'attempt 必须是对象')
    if (!nonEmpty(value.attemptId)) return fail('invalid-attempt', 'attempt.attemptId 必填')
    if (!nonEmpty(value.projectId)) return fail('invalid-attempt', 'attempt.projectId 必填')
    if (!nonEmpty(value.nodeId)) return fail('invalid-attempt', 'attempt.nodeId 必填')
    if (!Number.isInteger(value.attemptNo) || value.attemptNo < 1) {
      return fail('invalid-attempt', 'attempt.attemptNo 必须是正整数')
    }
    const trigger = value.trigger === undefined ? 'initial' : value.trigger
    if (!ATTEMPT_TRIGGERS.includes(trigger)) return fail('invalid-attempt', `未知 attempt.trigger：${String(trigger)}`)
    const stopReason = value.stopReason === undefined || value.stopReason === null ? null : value.stopReason
    if (stopReason !== null && !ATTEMPT_STOP_REASONS.includes(stopReason)) {
      return fail('invalid-attempt', `未知 attempt.stopReason：${String(stopReason)}`)
    }
    const now = Date.now()
    return {
      ok: true,
      value: {
        attemptId: value.attemptId,
        projectId: value.projectId,
        nodeId: value.nodeId,
        attemptNo: value.attemptNo,
        trigger,
        nodeVersion: Number.isInteger(value.nodeVersion) && value.nodeVersion > 0 ? value.nodeVersion : null,
        sessionId: nonEmpty(value.sessionId) ? value.sessionId : null,
        turnStart: Number.isFinite(value.turnStart) ? value.turnStart : null,
        turnEnd: Number.isFinite(value.turnEnd) ? value.turnEnd : null,
        startedAt: Number.isFinite(value.startedAt) ? value.startedAt : now,
        endedAt: Number.isFinite(value.endedAt) ? value.endedAt : null,
        stopReason,
        result: isObject(value.result) ? value.result : null,
        failure: isObject(value.failure) ? value.failure : null,
        cost: normalizeCost(value.cost),
        evidence: isObject(value.evidence) ? value.evidence : null,
        // P3-07：claim 工具写入的结构化结果（attempt 收尾时保留，供回放绑定）。
        ...(isObject(value.claim) ? { claim: value.claim } : {}),
        ...(Number.isFinite(value.claimedAt) ? { claimedAt: value.claimedAt } : {}),
        ...(Number.isInteger(value.correctionRounds) && value.correctionRounds >= 0
          ? { correctionRounds: value.correctionRounds }
          : {}),
        retention: value.retention === 'summary' ? 'summary' : 'full',
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : now,
        updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : now,
      },
    }
  },
}

/**
 * 通知 outbox（spec §8.8 / §12.1）。主键 `${projectId}/${dedupeKey}`，由 store 负责；
 * 同一 dedupeKey 重复写入是更新（保留首次 createdAt），用于「同一原因只提醒一次」。
 */
export const NOTIFICATION_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-notification', 'notification 必须是对象')
    if (!nonEmpty(value.dedupeKey)) return fail('invalid-notification', 'notification.dedupeKey 必填')
    if (!nonEmpty(value.projectId)) return fail('invalid-notification', 'notification.projectId 必填')
    if (!nonEmpty(value.kind)) return fail('invalid-notification', 'notification.kind 必填')
    const now = Date.now()
    return {
      ok: true,
      value: {
        dedupeKey: value.dedupeKey,
        projectId: value.projectId,
        nodeId: nonEmpty(value.nodeId) ? value.nodeId : null,
        kind: value.kind,
        message: typeof value.message === 'string' ? value.message : '',
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : now,
        deliveredAt: Number.isFinite(value.deliveredAt) ? value.deliveredAt : null,
        ackedAt: Number.isFinite(value.ackedAt) ? value.ackedAt : null,
        updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : now,
      },
    }
  },
}

function hasDependsCycle(edges) {
  const graph = new Map()
  for (const edge of edges) {
    if (edge.type !== 'depends') continue
    if (!graph.has(edge.from)) graph.set(edge.from, [])
    graph.get(edge.from).push(edge.to)
  }
  const state = new Map() // 0=未访问 1=栈中 2=完成
  const visit = (id) => {
    const mark = state.get(id) ?? 0
    if (mark === 1) return true
    if (mark === 2) return false
    state.set(id, 1)
    for (const next of graph.get(id) ?? []) if (visit(next)) return true
    state.set(id, 2)
    return false
  }
  for (const id of graph.keys()) if (visit(id)) return true
  return false
}

function hasParentCycle(nodes, byId) {
  for (const node of nodes) {
    const seen = new Set()
    let current = node
    while (current !== undefined && current.parentId !== null && current.parentId !== undefined) {
      if (seen.has(current.id)) return true
      seen.add(current.id)
      current = byId.get(current.parentId)
    }
  }
  return false
}


/** 计划里允许出现的 v0.5 kind（旧 kind 一律拒绝，V15）。 */
export const PLAN_NODE_KINDS = Object.freeze([...ORCH_KINDS])
export const PLAN_MODES = Object.freeze(['merge', 'replace-subtree'])
export const WRITING_CATS = Object.freeze(['api', 'page', 'component', 'migration', 'integration', 'test', 'doc', 'bugfix'])
export const READONLY_CATS = Object.freeze(['spec', 'decision', 'contract'])
export const PLAN_LIMITS = Object.freeze({ maxNodes: 200, maxDepth: 6, patchLimit: 80 })
const PLAN_ID = /^[a-z][a-z0-9-]{1,40}$/
const SCOPE_BANNED = [/^\.git(?:\/|$)/, /^\.dsh(?:\/|$)/, /^node_modules(?:\/|$)/, /^\.orchestrator\/storages(?:\/|$)/]

const planFail = (rule, code, message, details) => ({ rule, code, message, ...(details === undefined ? {} : { details }) })
const isContainerV05 = (kind) => {
  const mapped = mapLegacyKind(kind)
  if (mapped === null) return isContainerKind(kind)
  return mapped.kind === 'project' || mapped.kind === 'phase' || isContainerKind(mapped.kind)
}

/** 规范化计划节点：接受 `title` 或 `name`；`parent` 或 `parentId`；未知字段忽略。 */
export function normalizePlanNode(raw, projectId) {
  const source = isObject(raw) ? raw : {}
  const parent = source.parentId !== undefined ? source.parentId : source.parent
  const estimate = isObject(source.estimate) ? source.estimate : {}
  return {
    id: source.id,
    projectId,
    parentId: parent ?? null,
    kind: source.kind,
    cat: source.cat ?? null,
    name: typeof source.title === 'string' ? source.title : (typeof source.name === 'string' ? source.name : ''),
    status: 'draft',
    intent: typeof source.intent === 'string' ? source.intent : '',
    executor: typeof source.executor === 'string' ? source.executor : '',
    acceptance: Array.isArray(source.acceptance) ? source.acceptance.filter(nonEmpty) : [],
    scope: Array.isArray(source.scope) ? source.scope.filter(nonEmpty) : [],
    readOnly: source.readOnly === true,
    checks: Array.isArray(source.checks) ? source.checks.filter(isObject) : [],
    targetNodeId: nonEmpty(source.targetNodeId) ? source.targetNodeId : null,
    waitFor: typeof source.waitFor === 'string' ? source.waitFor : '',
    estimateFiles: Number.isFinite(estimate.files) ? estimate.files : null,
    gate: source.gate === 'human' ? 'human' : 'none',
    system: false,
    collapsed: false,
    order: Number.isFinite(source.order) ? source.order : 0,
    chatSessionId: null,
    chatParentSessionId: null,
    chatSandboxPinned: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
}

/**
 * v0.5 计划校验（V1–V21 的 P2 子集）：纯函数，返回 errors/warnings/normalized。
 *
 * 输入是「已落库图 + 本次计划」的合并图；不写任何存储。
 * 返回 `{ok, errors, warnings, nodes, edges, summary}`，错误带 `rule`（V1…）供 UI 展示。
 *
 * @param {{project: object, input: object, existingNodes?: Array<object>, existingEdges?: Array<object>, now?: number}} args
 */
export function validatePlan({ project, input, existingNodes = [], existingEdges = [], now = Date.now() } = {}) {
  const errors = []
  const warnings = []
  const plan = isObject(input) ? input : {}
  const mode = plan.mode === undefined ? 'merge' : plan.mode
  const existing = Array.isArray(existingNodes) ? existingNodes : []
  const oldEdges = Array.isArray(existingEdges) ? existingEdges : []
  const rawNodes = Array.isArray(plan.nodes) ? plan.nodes : []
  if (!PLAN_MODES.includes(mode)) errors.push(planFail('V0', 'invalid-mode', `未知计划模式：${String(mode)}`))
  if (mode === 'replace-subtree') errors.push(planFail('V0', 'unsupported-mode', 'P2 仅支持 merge 模式；replace-subtree 留给后续版本'))
  if (rawNodes.length === 0) errors.push(planFail('V1', 'empty-plan', '计划至少需要一个节点'))
  const settings = isObject(project?.settings) ? project.settings : {}
  const maxNodes = Number.isInteger(settings.maxPlanNodes) && settings.maxPlanNodes > 0 ? settings.maxPlanNodes : PLAN_LIMITS.maxNodes
  if (rawNodes.length > maxNodes) errors.push(planFail('V11', 'plan-too-large', `计划节点数 ${rawNodes.length} 超过上限 ${maxNodes}`))

  // V10/V15：id 与 kind/cat
  const planIds = new Set()
  const normalized = []
  for (const raw of rawNodes) {
    if (!isObject(raw)) { errors.push(planFail('V10', 'invalid-node', '计划节点必须是对象')); continue }
    const id = typeof raw.id === 'string' ? raw.id : ''
    if (!PLAN_ID.test(id)) errors.push(planFail('V10', 'invalid-id', `节点 id 不合法：${String(raw.id)}`, { nodeId: id }))
    if (id.startsWith('sys:')) errors.push(planFail('V18', 'reserved-id', `计划节点不得使用保留前缀：${id}`, { nodeId: id }))
    if (planIds.has(id)) errors.push(planFail('V10', 'duplicate-plan-id', `计划内节点 id 重复：${id}`, { nodeId: id }))
    planIds.add(id)
    if (!isOrchKind(raw.kind)) errors.push(planFail('V15', 'legacy-kind', `计划只接受 v0.5 kind（project/phase/task/review/gate/human），收到：${String(raw.kind)}`, { nodeId: id }))
    if (raw.cat !== undefined && raw.cat !== null) {
      if (raw.kind !== 'task') errors.push(planFail('V15', 'cat-only-task', `只有 task 可以带 cat：${id}`, { nodeId: id }))
      else if (!TASK_CATS.includes(raw.cat)) errors.push(planFail('V15', 'unknown-cat', `未知 task.cat：${String(raw.cat)}`, { nodeId: id }))
    }
    const node = normalizePlanNode(raw, project?.id)
    if (!nonEmpty(node.name)) errors.push(planFail('V7', 'missing-title', `节点缺少标题：${id}`, { nodeId: id }))
    // V8/V16：scope 与 readOnly
    const writing = node.kind === 'task' && WRITING_CATS.includes(node.cat)
    const readonlyCat = node.kind === 'task' && READONLY_CATS.includes(node.cat)
    const structural = node.kind === 'project' || node.kind === 'phase'
    const gateLike = node.kind === 'review' || node.kind === 'gate' || node.kind === 'human'
    if (writing && node.scope.length === 0) errors.push(planFail('V8', 'missing-scope', `写代码的 task 必须有 scope：${id}`, { nodeId: id }))
    if ((structural || gateLike || readonlyCat) && node.scope.length > 0) errors.push(planFail('V8', 'unexpected-scope', `该节点不应有写范围：${id}`, { nodeId: id }))
    if (node.scope.some(scope => scope.startsWith('/') || scope.startsWith('~') || scope.includes('..'))) {
      errors.push(planFail('V9', 'scope-outside', `写范围必须是工作区相对路径且不得包含 ..：${id}`, { nodeId: id }))
    }
    if (node.scope.some(scope => SCOPE_BANNED.some(pattern => pattern.test(scope)))) {
      errors.push(planFail('V9', 'scope-banned', `写范围命中禁止目录：${id}`, { nodeId: id }))
    }
    // V13：估算粒度
    if (node.estimateFiles !== null && node.estimateFiles > 12) warnings.push(planFail('V13', 'estimate-large', `${node.name} 预计 ${node.estimateFiles} 个文件，建议拆分`, { nodeId: id }))
    if (node.estimateFiles !== null && node.estimateFiles < 1) warnings.push(planFail('V13', 'estimate-small', `${node.name} 预计不足 1 个文件，建议合并`, { nodeId: id }))
    // V7：叶子验收
    const leaf = node.kind === 'task' || node.kind === 'review' || node.kind === 'gate' || node.kind === 'human'
    if (leaf && node.acceptance.length === 0) errors.push(planFail('V7', 'missing-acceptance', `叶子节点必须有至少 1 条验收：${id}`, { nodeId: id }))
    // V14：人工确认
    if (node.gate === 'human' && node.kind !== 'gate' && node.kind !== 'human') {
      errors.push(planFail('V14', 'human-gate-placement', `人工确认必须落在 gate/human 节点：${id}`, { nodeId: id }))
    }
    // 风险项：** 范围
    if (node.scope.some(scope => scope.includes('**'))) warnings.push(planFail('RISK', 'wide-scope', `${node.name} 使用 ** 宽范围，审批时需逐条确认`, { nodeId: id }))
    normalized.push(node)
  }

  // 合并图（计划覆盖同 id 的已存在节点）
  const merged = new Map(existing.map(node => [node.id, node]))
  for (const node of normalized) merged.set(node.id, node)
  const mergedNodes = [...merged.values()]
  const byId = new Map(mergedNodes.map(node => [node.id, node]))

  // V1/V2/V3/V4/V16
  const roots = mergedNodes.filter(node => node.parentId === null || node.parentId === undefined)
  if (roots.length !== 1) errors.push(planFail('V1', 'root-count', `计划合并后必须有且只有一个 project 根，实际 ${roots.length}`))
  if (roots.length === 1 && roots[0].kind !== 'project') errors.push(planFail('V1', 'root-not-project', '根节点 kind 必须是 project'))
  for (const node of normalized) {
    const parent = node.parentId === null ? null : byId.get(node.parentId)
    if (node.parentId !== null && parent === undefined) {
      errors.push(planFail('V2', 'missing-parent', `父节点不存在：${node.parentId}`, { nodeId: node.id }))
    } else if (node.parentId === null && mergedNodes.length > 1 && node.id !== roots[0]?.id) {
      errors.push(planFail('V1', 'extra-root', `除根节点外必须有 parent：${node.id}`, { nodeId: node.id }))
    } else if (parent !== undefined && parent !== null) {
      if (!isContainerV05(parent.kind)) errors.push(planFail('V4', 'parent-not-container', `父节点不是容器：${parent.id}`, { nodeId: node.id }))
      const parentKind = mapLegacyKind(parent.kind)?.kind ?? parent.kind
      const mapped = mapLegacyKind(node.kind)
      if (mapped !== null && parentKind !== node.kind && !canContain(parentKind, node.kind)) {
        errors.push(planFail('V4', 'child-kind-not-allowed', `${node.kind} 不能挂在 ${parent.kind} 下：${node.id}`, { nodeId: node.id }))
      }
    }
    if (isContainerKind(node.kind)) {
      const kids = mergedNodes.filter(child => child.parentId === node.id)
      if (kids.length === 0) warnings.push(planFail('V3', 'empty-container', `容器没有子节点（审批时仍需补齐）：${node.name}`, { nodeId: node.id }))
    }
    if (node.scope.length > 0 && (node.kind === 'project' || node.kind === 'phase')) {
      errors.push(planFail('V16', 'container-scope', `容器不得有写范围：${node.id}`, { nodeId: node.id }))
    }
  }

  // 深度（V11）：只有计划内节点需要检查
  const depthOf = (node) => {
    let depth = 1
    let current = node
    const seen = new Set()
    while (current !== undefined && current.parentId !== null && current.parentId !== undefined) {
      if (seen.has(current.id)) return Infinity
      seen.add(current.id)
      current = byId.get(current.parentId)
      depth += 1
    }
    return depth
  }
  for (const node of normalized) {
    const depth = depthOf(node)
    if (depth > (Number.isInteger(settings.maxPlanDepth) ? settings.maxPlanDepth : PLAN_LIMITS.maxDepth)) {
      errors.push(planFail('V11', 'plan-too-deep', `节点深度 ${depth} 超过上限：${node.id}`, { nodeId: node.id }))
    }
  }

  // V5/V6/V17/V19：边
  const mergedEdges = new Map(oldEdges.map(edge => [edge.id, edge]))
  const rawEdges = Array.isArray(plan.edges) ? plan.edges : []
  for (const raw of rawEdges) {
    if (!isObject(raw)) { errors.push(planFail('V5', 'invalid-edge', '计划边必须是对象')); continue }
    const type = raw.type === undefined ? 'depends' : raw.type
    const edge = { id: raw.id, projectId: project?.id, from: raw.from, to: raw.to, type }
    if (!['depends', 'informs', 'blocks', 'verifies', 'consumes'].includes(type)) errors.push(planFail('V5', 'unknown-edge-type', `未知边类型：${String(type)}`))
    if (typeof edge.id !== 'string' || edge.id === '') errors.push(planFail('V5', 'invalid-edge-id', '计划边缺少 id'))
    if (!byId.has(edge.from) || !byId.has(edge.to)) errors.push(planFail('V5', 'missing-endpoint', `边端点不存在：${String(edge.from)}→${String(edge.to)}`, { edgeId: edge.id }))
    if (type === 'consumes') {
      const target = byId.get(edge.to)
      const targetKind = target === undefined ? null : mapLegacyKind(target.kind)?.kind ?? target.kind
      const targetCat = target?.cat
      if (targetKind === 'task' && !['contract', 'component', 'api'].includes(targetCat)) {
        errors.push(planFail('V6', 'bad-consumes-target', `consumes 目标必须是 task(contract/component/api)：${edge.to}`, { edgeId: edge.id }))
      }
    }
    mergedEdges.set(edge.id, edge)
  }
  const mergedEdgesList = [...mergedEdges.values()]
  if (hasDependsCycle(mergedEdgesList)) errors.push(planFail('V5', 'dependency-cycle', 'depends 边存在环'))
  for (const edge of mergedEdgesList) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) {
      errors.push(planFail('V5', 'missing-endpoint', `已存在边端点不存在：${edge.id}`, { edgeId: edge.id }))
    }
  }

  // 汇总（审批页用）
  const planNodeIds = new Set(normalized.map(node => node.id))
  const checks = []
  for (const node of normalized) {
    const source = node.checks.length > 0 ? node.checks : (node.cat === 'test' ? [] : [])
    for (const check of source) checks.push({ nodeId: node.id, name: String(check.name ?? check.id ?? 'check'), command: String(check.command ?? check.cmd ?? ''), kind: String(check.kind ?? 'cmd') })
  }
  const scopeUnion = [...new Set(normalized.flatMap(node => node.scope))].sort()
  const firstWave = normalized
    .filter(node => ['task', 'review', 'gate', 'human'].includes(node.kind))
    // 首波 = 当前没有任何 depends 前置的叶子（依赖方向：edge.from 依赖 edge.to）。
    .filter(node => !mergedEdgesList.some(edge => edge.type === 'depends' && edge.from === node.id))
    .slice(0, 5)
    .map(node => ({ id: node.id, title: node.name, kind: node.kind, cat: node.cat, estimateFiles: node.estimateFiles }))
  const summary = {
    planVersion: Number.isInteger(project?.planVersion) ? project.planVersion + 1 : 1,
    nodeCount: mergedNodes.length,
    planNodeCount: normalized.length,
    rootId: roots[0]?.id ?? null,
    checks,
    scopeUnion,
    firstWave,
    attemptsEstimate: normalized.length + Math.ceil(normalized.reduce((sum, node) => sum + (node.estimateFiles ?? 1), 0) / 12),
    tokenEstimate: normalized.reduce((sum, node) => sum + (node.estimateFiles ?? 1) * 1800, 0),
    risks: warnings.filter(item => item.rule === 'RISK').map(item => item.message),
  }

  if (errors.length > 0) return { ok: false, code: 'invalid-plan', errors, warnings, nodes: normalized, edges: rawEdges, summary }
  return { ok: true, errors, warnings, nodes: normalized, edges: rawEdges, summary }
}

/** 整批校验一张图；返回第一条错误（P1 只做结构性规则，V1–V21 完整集在 P2）。 */
export function validateGraph({ nodes, edges }) {
  if (!Array.isArray(nodes) || !Array.isArray(edges)) return fail('invalid-graph', 'nodes/edges 必须是数组')
  const byId = new Map()
  for (const node of nodes) {
    if (!isObject(node)) return fail('invalid-graph', 'nodes 中必须都是对象')
    if (byId.has(node.id)) return fail('duplicate-id', `重复节点 id：${node.id}`)
    byId.set(node.id, node)
  }
  const roots = nodes.filter(node => node.parentId === null || node.parentId === undefined)
  if (roots.length !== 1) return fail('root-count', '项目必须有且只有一个根节点')
  if (roots[0].kind !== 'project') return fail('root-not-project', '根节点类型必须是 project')
  for (const node of nodes) {
    if (node === roots[0]) continue
    if (node.parentId === null || node.parentId === undefined) return fail('root-count', '除根节点外必须有 parentId')
    const parent = byId.get(node.parentId)
    if (parent === undefined) return fail('missing-parent', `父节点不存在：${node.parentId}`)
    if (!CONTAINER_KINDS.has(parent.kind)) return fail('parent-not-container', `父节点不是容器：${parent.id}`)
    if (parent.projectId !== node.projectId) return fail('cross-project', `节点与父节点跨项目：${node.id}`)
  }
  if (hasParentCycle(nodes, byId)) return fail('parent-cycle', '父子关系存在环')
  const edgeIds = new Set()
  for (const edge of edges) {
    if (edgeIds.has(edge.id)) return fail('duplicate-edge-id', `重复边 id：${edge.id}`)
    edgeIds.add(edge.id)
  }
  for (const edge of edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) return fail('missing-endpoint', `边端点不存在：${edge.from}→${edge.to}`)
    if (byId.get(edge.from).projectId !== edge.projectId || byId.get(edge.to).projectId !== edge.projectId) {
      return fail('cross-project', `边跨项目：${edge.id}`)
    }
  }
  if (hasDependsCycle(edges)) return fail('dependency-cycle', 'depends 边存在环')
  return { ok: true }
}
