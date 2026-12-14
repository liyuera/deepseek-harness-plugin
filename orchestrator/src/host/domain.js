/** 领域类型、图校验与写入 schema（纯逻辑；不 import @deepseek-ai/*）。 */
import { KIND_CONTRACT, ORCH_KINDS, TASK_CATS, canContain, isContainerKind, isOrchKind, mapLegacyKind } from '../shared/kind-contract.js'
// v2/S1：变更集/证据/决策的枚举以 engine 纯模块为单一来源（它们不 import 宿主包）。
import { CHANGESET_KINDS, CHANGESET_STATUSES } from './engine/changeset.js'
import { DECISION_KINDS, DECISION_STATUSES, DECISION_VERDICTS } from './engine/decision.js'
import { EVIDENCE_KINDS, EVIDENCE_STATUSES } from './engine/evidence.js'

export const NODE_KINDS = [
  'project', 'phase', 'stream', 'module', 'feature', 'spec', 'contract', 'api', 'page',
  'component', 'style', 'data', 'migration', 'test', 'review', 'gate', 'integration',
  'deploy', 'doc', 'experiment', 'human', 'decision', 'bugfix', 'refactor', 'spike', 'task',
]
export const CONTAINER_KINDS = new Set(['project', 'phase', 'stream', 'module', 'feature', 'doc'])
export const PROJECT_STATUSES = new Set(['planning', 'awaiting-approval', 'awaiting-final-review', 'running', 'paused', 'done'])
export { ORCH_KINDS, TASK_CATS, canContain, isContainerKind, isOrchKind }
export const NODE_STATUSES = new Set(['draft', 'ready', 'queued', 'running', 'verifying', 'awaiting-human', 'blocked', 'done', 'failed', 'cancelled', 'stale'])

/**
 * 节点会话绑定字段：由节点会话服务（`sessions.js` → `store.setNodeChat`）与
 * attempt 执行器（`engine/attempt.js`：把**执行会话**绑成节点对话）写入。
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

/**
 * 第三层验收字段（引擎维护，agent/HTTP 写入口必须剥掉）：
 * - 任务节点：`acceptanceStatus/acceptanceRound/acceptanceReviewId/acceptanceFeedback`；
 * - 验收子节点：`acceptanceOf/...` 与评审结论，全部只能由引擎写。
 */
export const ACCEPTANCE_FIELDS = Object.freeze([
  'acceptanceStatus', 'acceptanceRound', 'acceptanceReviewId', 'acceptanceFeedback',
  'acceptanceOf', 'acceptanceTargetAttemptId', 'acceptanceChecklist', 'acceptanceMachine', 'acceptanceVerdict',
  'acceptanceDocPath', 'acceptanceScreenshots', 'acceptanceIssues', 'acceptanceResults',
  'acceptanceReviewedAt',
])

/** 所有由宿主侧服务（而不是 agent 节点写入）维护的节点字段。 */
export const HOST_MANAGED_FIELDS = Object.freeze([...CHAT_SESSION_FIELDS, ...ENGINE_SESSION_FIELDS, ...ACCEPTANCE_FIELDS])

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

/** 失效原因（status=stale 时）：`{code,message,at}`；无原因时 null。 */
function normalizeStaleReason(value) {
  if (!isObject(value) || !nonEmpty(value.code)) return null
  return {
    code: value.code,
    message: typeof value.message === 'string' ? value.message : '',
    at: Number.isFinite(value.at) ? value.at : null,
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

const ACCEPTANCE_STATUSES = Object.freeze(['pending', 'passed', 'rejected'])
const ACCEPTANCE_VERDICTS = Object.freeze(['pass', 'reject'])

/** 验收状态：非法/缺失 → null（null 表示历史任务，不做第三层验收）。 */
function normalizeAcceptanceStatus(value) {
  return ACCEPTANCE_STATUSES.includes(value) ? value : null
}

/** 验收核对项（有界）：id/text/verify/required/visual/source。 */
function normalizeAcceptanceChecklist(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter(isObject)
    .map((item, index) => ({
      id: nonEmpty(item.id) ? String(item.id).slice(0, 200) : `acc-check-${index}`,
      text: typeof item.text === 'string' ? item.text.slice(0, 2000) : '',
      verify: typeof item.verify === 'string' ? item.verify.slice(0, 1000) : '',
      required: item.required !== false,
      visual: item.visual === true,
      source: item.source === 'check' ? 'check' : (item.source === 'acceptance' ? 'acceptance' : 'task'),
    }))
    .slice(0, 120)
}

/** 裁判/评审结果项：id/ok/note/evidence。 */
function normalizeAcceptanceResults(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter(isObject)
    .map((item) => ({
      id: nonEmpty(item.id) ? String(item.id).slice(0, 200) : '',
      ok: item.ok === true,
      note: typeof item.note === 'string' ? item.note.slice(0, 2000) : '',
      evidence: typeof item.evidence === 'string' ? item.evidence.slice(0, 2000) : '',
    }))
    .filter((item) => item.id !== '')
    .slice(0, 120)
}

/** 两层机器验收结果的摘要（验收评审 prompt/详情用，有界）。 */
function normalizeAcceptanceMachine(value) {
  const source = isObject(value) ? value : {}
  const checks = Array.isArray(source.checks) ? source.checks.filter(isObject).map((item) => ({
    id: nonEmpty(item.id) ? String(item.id).slice(0, 200) : '',
    ok: item.ok === true,
    exitCode: Number.isInteger(item.exitCode) ? item.exitCode : null,
    message: typeof item.message === 'string' ? item.message.slice(0, 500) : '',
  })).filter((item) => item.id !== '').slice(0, 80) : []
  const integration = Array.isArray(source.integration) ? source.integration.filter(isObject).map((item) => ({
    id: nonEmpty(item.id) ? String(item.id).slice(0, 200) : '',
    ok: item.ok === true,
    exitCode: Number.isInteger(item.exitCode) ? item.exitCode : null,
    message: typeof item.message === 'string' ? item.message.slice(0, 500) : '',
  })).filter((item) => item.id !== '').slice(0, 80) : []
  return {
    attemptId: nonEmpty(source.attemptId) ? String(source.attemptId).slice(0, 200) : null,
    nodeVersion: Number.isInteger(source.nodeVersion) ? source.nodeVersion : null,
    treeVersion: Number.isInteger(source.treeVersion) ? source.treeVersion : null,
    files: Array.isArray(source.files) ? source.files.filter(nonEmpty).map((item) => String(item).slice(0, 1000)).slice(0, 200) : [],
    deleted: Array.isArray(source.deleted) ? source.deleted.filter(nonEmpty).map((item) => String(item).slice(0, 1000)).slice(0, 200) : [],
    checks,
    integration,
    layers: Array.isArray(source.layers) ? source.layers.filter((item) => item === 'attempt' || item === 'merge').slice(0, 4) : [],
  }
}

function normalizeAcceptanceFeedback(value) {
  if (!isObject(value)) return null
  return {
    reviewId: nonEmpty(value.reviewId) ? String(value.reviewId).slice(0, 200) : null,
    round: Number.isInteger(value.round) && value.round > 0 ? value.round : null,
    docPath: nonEmpty(value.docPath) ? String(value.docPath).slice(0, 1000) : null,
    summary: typeof value.summary === 'string' ? value.summary.slice(0, 4000) : '',
    issues: Array.isArray(value.issues) ? value.issues.filter(nonEmpty).map((item) => String(item).slice(0, 2000)).slice(0, 100) : [],
    checklist: normalizeAcceptanceResults(value.checklist),
    at: Number.isFinite(value.at) ? value.at : null,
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
        // v2/S1：需求追踪与验收项（稳定 id + 权重）；旧记录缺失时为空数组。
        requirementIds: Array.isArray(value.requirementIds)
          ? [...new Set(value.requirementIds.filter(nonEmpty))]
          : [],
        acceptanceItems: Array.isArray(value.acceptanceItems)
          ? value.acceptanceItems.filter(isObject).map((item, index) => {
            const id = nonEmpty(item.id) ? item.id : `acc:${value.id}:${index}`
            return {
              id,
              text: typeof item.text === 'string' ? item.text : '',
              weight: Number.isFinite(item.weight) && item.weight > 0 ? item.weight : 1,
              ...(nonEmpty(item.requirementId) ? { requirementId: item.requirementId } : {}),
            }
          })
          : [],
        // 第三层验收：任务侧状态 / 验收子节点契约与结论（全部由引擎写）。
        acceptanceStatus: normalizeAcceptanceStatus(value.acceptanceStatus),
        acceptanceRound: Number.isInteger(value.acceptanceRound) && value.acceptanceRound > 0 ? value.acceptanceRound : null,
        acceptanceReviewId: nonEmpty(value.acceptanceReviewId) ? value.acceptanceReviewId : null,
        acceptanceFeedback: normalizeAcceptanceFeedback(value.acceptanceFeedback),
        acceptanceOf: nonEmpty(value.acceptanceOf) ? value.acceptanceOf : null,
        acceptanceTargetAttemptId: nonEmpty(value.acceptanceTargetAttemptId) ? value.acceptanceTargetAttemptId : null,
        acceptanceChecklist: normalizeAcceptanceChecklist(value.acceptanceChecklist),
        acceptanceMachine: isObject(value.acceptanceMachine) ? normalizeAcceptanceMachine(value.acceptanceMachine) : null,
        acceptanceVerdict: ACCEPTANCE_VERDICTS.includes(value.acceptanceVerdict) ? value.acceptanceVerdict : null,
        acceptanceDocPath: nonEmpty(value.acceptanceDocPath) ? value.acceptanceDocPath : null,
        acceptanceScreenshots: Array.isArray(value.acceptanceScreenshots)
          ? value.acceptanceScreenshots.filter(nonEmpty).map((item) => String(item)).slice(0, 40)
          : [],
        acceptanceIssues: Array.isArray(value.acceptanceIssues)
          ? value.acceptanceIssues.filter(nonEmpty).map((item) => String(item).slice(0, 2000)).slice(0, 100)
          : [],
        acceptanceResults: normalizeAcceptanceResults(value.acceptanceResults),
        acceptanceReviewedAt: Number.isFinite(value.acceptanceReviewedAt) ? value.acceptanceReviewedAt : null,
        // v2/S1：证据/上游失效原因（status=stale 时写）。
        staleReason: normalizeStaleReason(value.staleReason),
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
        // 派发这次 attempt 的 driver 会话：节点对话/历史回看用它做 SubagentAddress 的父，
        // 重启换了 driver 也能把历史执行记录打开（而不是认错门/新建空会话）。
        parentSessionId: nonEmpty(value.parentSessionId) ? value.parentSessionId : null,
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
/** 计划里承担验收的叶子 kind（V22 需求覆盖只要求叶子声明 requirementIds）。 */
export const PLAN_LEAF_KINDS = Object.freeze(['task', 'review', 'gate', 'human'])
/** 稳定 id 的推荐前缀（V23 仅告警，不阻塞旧计划）。 */
const STABLE_ID_PATTERN = /^(p|t|r|h|g)-[a-z0-9][a-z0-9-]{0,38}$/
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
    acceptanceItems: Array.isArray(source.acceptanceItems) ? source.acceptanceItems.filter(isObject) : [],
    requirementIds: Array.isArray(source.requirementIds) ? source.requirementIds.filter(nonEmpty) : [],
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
export function validatePlan({ project, input, existingNodes = [], existingEdges = [], existingRequirements = [], now = Date.now() } = {}) {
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
    if (!isOrchKind(raw.kind)) errors.push(planFail('V15', 'legacy-kind', `计划只接受这些 kind（project/phase/task/review/gate/human），收到：${String(raw.kind)}`, { nodeId: id }))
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

  // V22/V23/V24：需求覆盖 + 稳定 id + 写范围冲突。
  // 仅当本次计划登记了 requirements 时启用「覆盖」硬校验（新规划协议）；
  // 旧链路（不带 requirements）保持原行为，避免历史计划/手工提交被追溯拦截。
  const existingRequirementIds = new Set(
    (Array.isArray(existingRequirements) ? existingRequirements : [])
      .map(requirement => (isObject(requirement) && nonEmpty(requirement.requirementId) ? requirement.requirementId : null))
      .filter(item => item !== null),
  )
  const declaredRequirements = Array.isArray(plan.requirements) ? plan.requirements.filter(isObject) : []
  const declaredRequirementIds = new Set()
  for (const declared of declaredRequirements) {
    const requirementId = nonEmpty(declared.requirementId) ? declared.requirementId.trim() : ''
    if (requirementId === '') {
      errors.push(planFail('V22', 'missing-requirement-id', '需求项必须带 requirementId'))
      continue
    }
    if (declaredRequirementIds.has(requirementId)) {
      errors.push(planFail('V22', 'duplicate-requirement-id', `需求项重复登记：${requirementId}`))
      continue
    }
    declaredRequirementIds.add(requirementId)
  }
  if (declaredRequirementIds.size > 0) {
    const knownRequirementIds = new Set([...existingRequirementIds, ...declaredRequirementIds])
    const planLeaves = normalized.filter(node => PLAN_LEAF_KINDS.includes(node.kind))
    for (const node of planLeaves) {
      if (node.requirementIds.length === 0) {
        errors.push(planFail('V22', 'missing-requirement', `叶子必须声明 requirementIds（本次计划登记了 requirements）：${node.id}`, { nodeId: node.id }))
      }
      for (const requirementId of node.requirementIds) {
        if (!knownRequirementIds.has(requirementId)) {
          errors.push(planFail('V22', 'unknown-requirement', `引用了未登记的需求：${requirementId}`, { nodeId: node.id }))
        }
      }
    }
    const covered = new Set()
    for (const node of mergedNodes) {
      if (!PLAN_LEAF_KINDS.includes(node.kind)) continue
      const ids = Array.isArray(node.requirementIds) ? node.requirementIds : []
      for (const requirementId of ids) covered.add(requirementId)
    }
    for (const requirementId of declaredRequirementIds) {
      if (!covered.has(requirementId)) {
        errors.push(planFail('V22', 'uncovered-requirement', `需求没有被任何叶子覆盖：${requirementId}`))
      }
    }
    // V23：新增节点的 id 建议按语义前缀（p-/t-/r-/h-/g-），仅告警，
    // 已有节点沿用历史 id 不报（修订模式必须复用旧 id，不能强改成新规则）。
    const existingIds = new Set(existing.map(node => node.id))
    for (const node of normalized) {
      if (node.parentId === null && node.kind === 'project') continue
      if (existingIds.has(node.id)) continue
      if (!STABLE_ID_PATTERN.test(node.id)) {
        warnings.push(planFail('V23', 'unstable-id', `建议用语义前缀 p-/t-/r-/h-/g-（跨版本复用更稳）：${node.id}`, { nodeId: node.id }))
      }
    }
  }
  // V24：同一路径出现在多个写盘叶子里 → 写冲突风险（告警，不阻塞；由审批人判断）。
  const scopeOwners = new Map()
  for (const node of normalized) {
    if (node.kind !== 'task' || !WRITING_CATS.includes(node.cat)) continue
    for (const scope of node.scope) {
      if (!scopeOwners.has(scope)) scopeOwners.set(scope, [])
      scopeOwners.get(scope).push(node.id)
    }
  }
  for (const [scope, owners] of scopeOwners) {
    if (owners.length > 1) {
      warnings.push(planFail('V24', 'scope-duplicate', `同一路径被多个任务写入：${scope}（${owners.join('、')}）`, { scope, nodeIds: owners }))
    }
  }

  // V25（告警）：acceptance 里写了可执行命令，却没登记成 checks —— 引擎没有东西可跑，
  // 这条叶子等于没有机器验收（审批阶段会被驳回，但更该在规划时就提示规划代理补）。
  // 只读/设计叶子不受影响；已有节点也检查（修订模式正好补）。
  const EXECUTABLE_ACCEPTANCE = /^(?:node|npm|pnpm|npx|yarn|bash|sh|python3?|go|cargo|make|mvn|gradle|dotnet|deno|bun|curl|sqlite3)\s/i
  for (const node of mergedNodes) {
    if (!PLAN_LEAF_KINDS.includes(node.kind)) continue
    const checks = Array.isArray(node.checks) ? node.checks : []
    if (checks.length > 0) continue
    const acceptance = Array.isArray(node.acceptance) ? node.acceptance : []
    const command = acceptance.find(item => EXECUTABLE_ACCEPTANCE.test(String(item).trim()))
    if (command === undefined) continue
    warnings.push(planFail('V25', 'missing-checks', `acceptance 里有可执行命令但 checks 为空（引擎不会执行，等于没有机器验收）：${node.id}`, { nodeId: node.id, acceptance: String(command).slice(0, 120) }))
  }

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
      const acceptanceChild = parent.kind === 'task' && node.kind === 'review' && node.acceptanceOf === parent.id
      if (!isContainerV05(parent.kind) && !acceptanceChild) {
        errors.push(planFail('V4', 'parent-not-container', `父节点不是容器：${parent.id}`, { nodeId: node.id }))
      }
      const parentKind = mapLegacyKind(parent.kind)?.kind ?? parent.kind
      const mapped = mapLegacyKind(node.kind)
      if (mapped !== null && parentKind !== node.kind && !canContain(parentKind, node.kind)) {
        errors.push(planFail('V4', 'child-kind-not-allowed', `${node.kind} 不能挂在 ${parent.kind} 下：${node.id}`, { nodeId: node.id }))
      }
      // 第三层验收：task 只允许引擎创建的验收 review 子节点（acceptanceOf 指回父任务）；
      // 计划里的 task 仍是叶子，plan 节点不携带 acceptanceOf，因此计划不能塞 task 子节点。
      if (parent.kind === 'task' && !acceptanceChild) {
        errors.push(planFail('V4', 'task-child-not-allowed', `task 下只允许引擎创建的验收 review 子节点：${node.id}`, { nodeId: node.id }))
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
    const acceptanceChild = parent.kind === 'task' && node.kind === 'review' && node.acceptanceOf === parent.id
    // 计划审批的分片：系统 gate 节点下挂系统子审批节点。只放开「系统 gate 挂系统节点」，
    // 普通计划里的 gate 仍是叶子（计划校验 V4 还会再挡一次）。
    const systemApprovalChild = parent.kind === 'gate' && parent.system === true && node.system === true
    if (!CONTAINER_KINDS.has(parent.kind) && !acceptanceChild && !systemApprovalChild) return fail('parent-not-container', `父节点不是容器：${parent.id}`)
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


// ===========================================================================
// v2/S1：需求—任务—证据—审批四层模型（领域 v4）
// ===========================================================================

/** 需求项状态。 */
export const REQUIREMENT_STATUSES = Object.freeze(['active', 'dropped', 'superseded'])
/** 需求优先级。 */
export const REQUIREMENT_PRIORITIES = Object.freeze(['must', 'should', 'could'])

/** 需求项（v2 设计 §2.2）。键 `${projectId}/${requirementId}`，由 store 负责。 */
export const REQUIREMENT_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-requirement', 'requirement 必须是对象')
    if (!nonEmpty(value.requirementId)) return fail('invalid-requirement', 'requirementId 必填')
    if (!nonEmpty(value.projectId)) return fail('invalid-requirement', 'projectId 必填')
    if (!nonEmpty(value.statement)) return fail('invalid-requirement', 'statement 必填')
    const status = value.status === undefined ? 'active' : value.status
    if (!REQUIREMENT_STATUSES.includes(status)) return fail('invalid-requirement', `未知需求状态：${String(status)}`)
    const priority = value.priority === undefined ? 'should' : value.priority
    if (!REQUIREMENT_PRIORITIES.includes(priority)) return fail('invalid-requirement', `未知优先级：${String(priority)}`)
    const acceptance = Array.isArray(value.acceptance)
      ? value.acceptance
        .map((item, index) => (typeof item === 'string'
          ? { id: `ra:${value.requirementId}:${index}`, text: item, weight: 1 }
          : (isObject(item)
            ? {
              id: nonEmpty(item.id) ? item.id : `ra:${value.requirementId}:${index}`,
              text: typeof item.text === 'string' ? item.text : '',
              weight: Number.isFinite(item.weight) && item.weight > 0 ? item.weight : 1,
            }
            : null)))
        .filter((item) => item !== null)
      : []
    const source = isObject(value.source) ? value.source : {}
    const sourceKind = ['user', 'agent'].includes(source.kind) ? source.kind : 'agent'
    const now = Date.now()
    return {
      ok: true,
      value: {
        requirementId: value.requirementId,
        projectId: value.projectId,
        statement: value.statement.trim(),
        status,
        priority,
        acceptance,
        source: {
          kind: sourceKind,
          sessionId: nonEmpty(source.sessionId) ? source.sessionId : null,
          messageId: nonEmpty(source.messageId) ? source.messageId : null,
        },
        supersededBy: nonEmpty(value.supersededBy) ? value.supersededBy : null,
        droppedReason: typeof value.droppedReason === 'string' ? value.droppedReason.slice(0, 500) : '',
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : now,
        updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : now,
      },
    }
  },
}

/** 变更集状态（v2 设计 §2.4）。 */
export { CHANGESET_KINDS, CHANGESET_STATUSES }
/** 证据类型/状态（v2 设计 §2.5）。 */
export { EVIDENCE_KINDS, EVIDENCE_STATUSES }
/** 审批决策枚举（v2 设计 §2.6）。 */
export { DECISION_KINDS, DECISION_STATUSES, DECISION_VERDICTS }

const CHANGE_CLASS_NAMES = Object.freeze(['spec', 'contract', 'structure', 'scope', 'impl', 'evidence'])

/** 变更集（v2 设计 §2.4）。键 `${projectId}/${changesetId}`，由 store 负责。 */
export const CHANGESET_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-changeset', 'changeset 必须是对象')
    if (!nonEmpty(value.changesetId)) return fail('invalid-changeset', 'changesetId 必填')
    if (!nonEmpty(value.projectId)) return fail('invalid-changeset', 'projectId 必填')
    if (!CHANGESET_KINDS.includes(value.kind)) return fail('invalid-changeset', `未知变更集类型：${String(value.kind)}`)
    const status = value.status === undefined ? 'draft' : value.status
    if (!CHANGESET_STATUSES.includes(status)) return fail('invalid-changeset', `未知变更集状态：${String(status)}`)
    if (!Number.isInteger(value.baseVersion) || value.baseVersion < 0) {
      return fail('invalid-changeset', 'baseVersion 必须是非负整数')
    }
    if (!Number.isInteger(value.toVersion) || value.toVersion < 1) {
      return fail('invalid-changeset', 'toVersion 必须是正整数')
    }
    if (!Array.isArray(value.ops)) return fail('invalid-changeset', 'ops 必须是数组')
    if (value.ops.length > 5000) return fail('invalid-changeset', 'ops 超过上限 5000')
    const now = Date.now()
    return {
      ok: true,
      value: {
        changesetId: value.changesetId,
        projectId: value.projectId,
        kind: value.kind,
        baseVersion: value.baseVersion,
        toVersion: value.toVersion,
        baseHash: nonEmpty(value.baseHash) ? value.baseHash : null,
        toHash: nonEmpty(value.toHash) ? value.toHash : null,
        checksHash: nonEmpty(value.checksHash) ? value.checksHash : null,
        status,
        ops: value.ops.filter(isObject),
        counts: isObject(value.counts) ? value.counts : {},
        changeClass: CHANGE_CLASS_NAMES.includes(value.changeClass) ? value.changeClass : 'spec',
        requirementDelta: isObject(value.requirementDelta)
          ? {
            added: Array.isArray(value.requirementDelta.added) ? value.requirementDelta.added.filter(isObject) : [],
            updated: Array.isArray(value.requirementDelta.updated) ? value.requirementDelta.updated.filter(isObject) : [],
            removed: Array.isArray(value.requirementDelta.removed) ? value.requirementDelta.removed.filter(isObject) : [],
          }
          : { added: [], updated: [], removed: [] },
        impact: isObject(value.impact) ? value.impact : {},
        risk: isObject(value.risk) ? value.risk : { class: 'low', tags: [], reasons: [] },
        invalidation: isObject(value.invalidation) ? value.invalidation : { stale: [], containers: [], affected: [] },
        contentHash: nonEmpty(value.contentHash) ? value.contentHash : null,
        subjectHash: nonEmpty(value.subjectHash) ? value.subjectHash : null,
        author: isObject(value.author) ? { kind: value.author.kind ?? null, id: value.author.id ?? null } : null,
        decisionId: nonEmpty(value.decisionId) ? value.decisionId : null,
        appliedAt: Number.isFinite(value.appliedAt) ? value.appliedAt : null,
        effect: isObject(value.effect) ? value.effect : null,
        rejectedReason: typeof value.rejectedReason === 'string' ? value.rejectedReason : '',
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : now,
        updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : now,
      },
    }
  },
}

/** 树版本（v2 设计 §2.3）。键 `${projectId}/${version}`，由 store 负责；只增不改。 */
export const TREE_VERSION_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-tree-version', 'treeVersion 必须是对象')
    if (!nonEmpty(value.projectId)) return fail('invalid-tree-version', 'projectId 必填')
    if (!Number.isInteger(value.version) || value.version < 0) {
      return fail('invalid-tree-version', 'version 必须是非负整数（0 = 初始基线）')
    }
    if (!nonEmpty(value.hash)) return fail('invalid-tree-version', 'hash 必填')
    const snapshot = isObject(value.snapshot) ? value.snapshot : {}
    return {
      ok: true,
      value: {
        version: value.version,
        projectId: value.projectId,
        parentVersion: Number.isInteger(value.parentVersion) && value.parentVersion >= 0 ? value.parentVersion : null,
        changesetId: nonEmpty(value.changesetId) ? value.changesetId : null,
        hash: value.hash,
        checksHash: nonEmpty(value.checksHash) ? value.checksHash : null,
        nodeCount: Number.isInteger(value.nodeCount) && value.nodeCount >= 0 ? value.nodeCount : (Array.isArray(snapshot.nodes) ? snapshot.nodes.length : 0),
        leafCount: Number.isInteger(value.leafCount) && value.leafCount >= 0 ? value.leafCount : null,
        snapshot: {
          nodes: Array.isArray(snapshot.nodes) ? snapshot.nodes.filter(isObject) : [],
          edges: Array.isArray(snapshot.edges) ? snapshot.edges.filter(isObject) : [],
        },
        approval: isObject(value.approval)
          ? { decisionId: value.approval.decisionId ?? null, contentHash: value.approval.contentHash ?? null }
          : null,
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
      },
    }
  },
}

/** 证据记录（v2 设计 §2.5）。键 `${projectId}/${evidenceId}`，由 store 负责；只增不改。 */
export const EVIDENCE_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-evidence', 'evidence 必须是对象')
    if (!nonEmpty(value.evidenceId)) return fail('invalid-evidence', 'evidenceId 必填')
    if (!nonEmpty(value.projectId)) return fail('invalid-evidence', 'projectId 必填')
    if (!nonEmpty(value.nodeId)) return fail('invalid-evidence', 'nodeId 必填')
    if (!EVIDENCE_KINDS.includes(value.kind)) return fail('invalid-evidence', `未知证据类型：${String(value.kind)}`)
    if (!nonEmpty(value.contentHash)) return fail('invalid-evidence', 'contentHash 必填')
    if (!nonEmpty(value.recordHash)) return fail('invalid-evidence', 'recordHash 必填')
    const status = value.status === undefined ? 'valid' : value.status
    if (!EVIDENCE_STATUSES.includes(status)) return fail('invalid-evidence', `未知证据状态：${String(status)}`)
    const producer = isObject(value.producer) ? value.producer : {}
    return {
      ok: true,
      value: {
        evidenceId: value.evidenceId,
        projectId: value.projectId,
        nodeId: value.nodeId,
        attemptId: nonEmpty(value.attemptId) ? value.attemptId : null,
        acceptanceIds: Array.isArray(value.acceptanceIds) ? [...new Set(value.acceptanceIds.filter(nonEmpty))] : [],
        kind: value.kind,
        contentHash: value.contentHash,
        size: Number.isFinite(value.size) ? value.size : null,
        mime: typeof value.mime === 'string' ? value.mime : 'application/octet-stream',
        inline: typeof value.inline === 'string' ? value.inline : null,
        path: nonEmpty(value.path) ? value.path : null,
        producer: {
          kind: ['agent', 'engine', 'human'].includes(producer.kind) ? producer.kind : 'agent',
          sessionId: nonEmpty(producer.sessionId) ? producer.sessionId : null,
          model: nonEmpty(producer.model) ? producer.model : null,
          label: typeof producer.label === 'string' ? producer.label : '',
        },
        nodeVersion: Number.isInteger(value.nodeVersion) && value.nodeVersion > 0 ? value.nodeVersion : null,
        treeVersion: Number.isInteger(value.treeVersion) && value.treeVersion >= 0 ? value.treeVersion : null,
        envLock: isObject(value.envLock) ? value.envLock : {},
        commandHash: nonEmpty(value.commandHash) ? value.commandHash : null,
        seed: Number.isFinite(value.seed) ? value.seed : null,
        capturedAt: Number.isFinite(value.capturedAt) ? value.capturedAt : Date.now(),
        status,
        staleReason: normalizeStaleReason(value.staleReason),
        supersedes: nonEmpty(value.supersedes) ? value.supersedes : null,
        prevHash: nonEmpty(value.prevHash) ? value.prevHash : null,
        recordHash: value.recordHash,
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
      },
    }
  },
}

/** 审批决策（v2 设计 §2.6）。键 `${projectId}/${decisionId}`，由 store 负责；只增不改。 */
export const DECISION_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-decision', 'decision 必须是对象')
    if (!nonEmpty(value.decisionId)) return fail('invalid-decision', 'decisionId 必填')
    if (!nonEmpty(value.projectId)) return fail('invalid-decision', 'projectId 必填')
    if (!DECISION_KINDS.includes(value.kind)) return fail('invalid-decision', `未知决策类型：${String(value.kind)}`)
    if (!DECISION_VERDICTS.includes(value.verdict)) return fail('invalid-decision', `未知判定：${String(value.verdict)}`)
    const status = value.status === undefined ? 'active' : value.status
    if (!DECISION_STATUSES.includes(status)) return fail('invalid-decision', `未知决策状态：${String(status)}`)
    if (!nonEmpty(value.subjectHash) || !nonEmpty(value.contentHash) || !nonEmpty(value.nonce)) {
      return fail('invalid-decision', 'subjectHash/contentHash/nonce 必填')
    }
    const approver = isObject(value.approver) ? value.approver : {}
    if (!nonEmpty(approver.id)) return fail('invalid-decision', 'approver.id 必填')
    if (!Number.isFinite(value.issuedAt) || !Number.isFinite(value.expiresAt)) {
      return fail('invalid-decision', 'issuedAt/expiresAt 必填')
    }
    const policy = isObject(value.policy) ? value.policy : {}
    return {
      ok: true,
      value: {
        decisionId: value.decisionId,
        projectId: value.projectId,
        kind: value.kind,
        subject: isObject(value.subject) ? value.subject : {},
        subjectHash: value.subjectHash,
        policy: {
          id: nonEmpty(policy.id) ? policy.id : null,
          // 版本号允许语义版本字符串（0.1.0）：决策内容哈希必须原样回放，归一化会判成篡改。
          version: Number.isInteger(policy.version) || (typeof policy.version === 'string' && policy.version !== '')
            ? policy.version
            : null,
          rulesHash: nonEmpty(policy.rulesHash) ? policy.rulesHash : null,
          rules: Array.isArray(policy.rules) ? policy.rules.filter(isObject) : [],
        },
        risk: isObject(value.risk)
          ? { class: value.risk.class ?? 'low', tags: Array.isArray(value.risk.tags) ? value.risk.tags : [] }
          : { class: 'low', tags: [] },
        verdict: value.verdict,
        approver: {
          kind: ['policy', 'agent', 'human'].includes(approver.kind) ? approver.kind : 'agent',
          id: approver.id,
          sessionId: nonEmpty(approver.sessionId) ? approver.sessionId : null,
          model: nonEmpty(approver.model) ? approver.model : null,
          label: typeof approver.label === 'string' ? approver.label : '',
        },
        author: isObject(value.author) ? { kind: value.author.kind ?? null, id: value.author.id ?? null } : null,
        // S3：双人复核（critical 风险要求 ≥2 名独立审批者）。
        requiredApprovals: Number.isInteger(value.requiredApprovals) && value.requiredApprovals > 0 ? value.requiredApprovals : 1,
        approvals: Array.isArray(value.approvals)
          ? value.approvals.filter(isObject).map((entry) => ({
            approverId: nonEmpty(entry.approverId) ? entry.approverId : null,
            kind: ['policy', 'agent', 'human'].includes(entry.kind) ? entry.kind : 'human',
            at: Number.isFinite(entry.at) ? entry.at : null,
          }))
          : [],
        nonce: value.nonce,
        issuedAt: value.issuedAt,
        expiresAt: value.expiresAt,
        status,
        contentHash: value.contentHash,
        consumedAt: Number.isFinite(value.consumedAt) ? value.consumedAt : null,
        consumedBy: nonEmpty(value.consumedBy) ? value.consumedBy : null,
        supersededBy: nonEmpty(value.supersededBy) ? value.supersededBy : null,
        reason: typeof value.reason === 'string' ? value.reason.slice(0, 2000) : '',
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
      },
    }
  },
}

// ===========================================================================
// v5/S4：验收后锁定（文件哈希）与合并记录
// ===========================================================================

/** 验收锁：节点 done 时锁定 scope 内改动文件的哈希；漂移由 merge sweep 检出。 */
export const ACCEPTANCE_LOCK_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-acceptance-lock', 'acceptance lock 必须是对象')
    if (!nonEmpty(value.projectId)) return fail('invalid-acceptance-lock', 'projectId 必填')
    if (!nonEmpty(value.nodeId)) return fail('invalid-acceptance-lock', 'nodeId 必填')
    const files = Array.isArray(value.files)
      ? value.files.filter(isObject).map((entry) => ({
        path: nonEmpty(entry.path) ? entry.path : '',
        hash: nonEmpty(entry.hash) ? entry.hash : 'missing',
      })).filter((entry) => entry.path !== '')
      : []
    const now = Date.now()
    return {
      ok: true,
      value: {
        lockId: nonEmpty(value.lockId) ? value.lockId : `lock-${value.nodeId}`,
        projectId: value.projectId,
        nodeId: value.nodeId,
        treeVersion: Number.isInteger(value.treeVersion) ? value.treeVersion : null,
        nodeVersion: Number.isInteger(value.nodeVersion) ? value.nodeVersion : null,
        scope: Array.isArray(value.scope) ? value.scope.filter(nonEmpty) : [],
        files,
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : now,
        updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : now,
      },
    }
  },
}

/** 合并记录：一次回写（含冲突/集成漂移结果），供审计/合并队列 UI。 */
export const MERGE_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-merge', 'merge 必须是对象')
    if (!nonEmpty(value.projectId)) return fail('invalid-merge', 'projectId 必填')
    if (!nonEmpty(value.nodeId)) return fail('invalid-merge', 'nodeId 必填')
    return {
      ok: true,
      value: {
        mergeId: nonEmpty(value.mergeId) ? value.mergeId : `merge-${value.nodeId}`,
        projectId: value.projectId,
        nodeId: value.nodeId,
        attemptId: nonEmpty(value.attemptId) ? value.attemptId : null,
        status: ['queued', 'merging', 'applied', 'conflict', 'failed', 'skipped'].includes(value.status) ? value.status : 'applied',
        files: Array.isArray(value.files) ? value.files.filter(nonEmpty) : [],
        deleted: Array.isArray(value.deleted) ? value.deleted.filter(nonEmpty) : [],
        conflicts: Array.isArray(value.conflicts) ? value.conflicts.filter(nonEmpty) : [],
        integration: isObject(value.integration) ? value.integration : null,
        // 延迟合并队列所需的现场（隔离副本/基线哈希/attempt 绑定）。
        attemptId: nonEmpty(value.attemptId) ? value.attemptId : null,
        attemptNo: Number.isInteger(value.attemptNo) && value.attemptNo > 0 ? value.attemptNo : null,
        nodeVersion: Number.isInteger(value.nodeVersion) ? value.nodeVersion : null,
        treeVersion: Number.isInteger(value.treeVersion) ? value.treeVersion : null,
        scope: Array.isArray(value.scope) ? value.scope.filter(nonEmpty) : [],
        preparedDir: nonEmpty(value.preparedDir) ? value.preparedDir : null,
        workspaceDir: nonEmpty(value.workspaceDir) ? value.workspaceDir : null,
        before: isObject(value.before) ? value.before : null,
        queuedAt: Number.isFinite(value.queuedAt) ? value.queuedAt : null,
        startedAt: Number.isFinite(value.startedAt) ? value.startedAt : null,
        finishedAt: Number.isFinite(value.finishedAt) ? value.finishedAt : null,
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
      },
    }
  },
}

// ===========================================================================
// v6/S4-S7：副作用 effect log（幂等键）与异常队列
// ===========================================================================

/** 副作用日志：迁移/发布/外部调用等不可回滚步骤，按 key 幂等。 */
export const EFFECT_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-effect', 'effect 必须是对象')
    if (!nonEmpty(value.projectId)) return fail('invalid-effect', 'projectId 必填')
    if (!nonEmpty(value.key)) return fail('invalid-effect', 'effect key 必填')
    return {
      ok: true,
      value: {
        effectId: nonEmpty(value.effectId) ? value.effectId : `eff-${sha256Fallback(`${value.projectId}:${value.key}`)}`,
        projectId: value.projectId,
        nodeId: nonEmpty(value.nodeId) ? value.nodeId : null,
        attemptId: nonEmpty(value.attemptId) ? value.attemptId : null,
        key: value.key,
        kind: ['merge', 'integration', 'migration', 'deploy', 'external', 'other'].includes(value.kind) ? value.kind : 'other',
        status: ['started', 'done', 'failed', 'skipped'].includes(value.status) ? value.status : 'started',
        detail: isObject(value.detail) ? value.detail : null,
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
        updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : Date.now(),
      },
    }
  },
}

/** 异常队列：失败/受阻节点按类聚合，人工可批量处理；不卡调度、不烧预算。 */
export const EXCEPTION_CLASSES = Object.freeze(['env', 'dependency', 'acceptance', 'ambiguity', 'scope-conflict', 'budget', 'merge-conflict', 'integration-failed', 'unsafe-check', 'other'])
export const EXCEPTION_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-exception', 'exception 必须是对象')
    if (!nonEmpty(value.projectId)) return fail('invalid-exception', 'projectId 必填')
    if (!nonEmpty(value.nodeId)) return fail('invalid-exception', 'nodeId 必填')
    if (!nonEmpty(value.code)) return fail('invalid-exception', 'code 必填')
    const code = value.code
    const klass = EXCEPTION_CLASSES.includes(value.class)
      ? value.class
      : (['scope-violation', 'merge-conflict'].includes(code) ? 'scope-conflict'
        : (['checks-failed', 'acceptance-tampered', 'bad-output'].includes(code) ? 'acceptance'
          : (['budget-exhausted'].includes(code) ? 'budget'
            : (['unsafe-check'].includes(code) ? 'unsafe-check'
              : (['integration-failed'].includes(code) ? 'integration-failed' : 'other')))))
    return {
      ok: true,
      value: {
        exceptionId: nonEmpty(value.exceptionId) ? value.exceptionId : `exc-${value.nodeId}-${code}`,
        projectId: value.projectId,
        nodeId: value.nodeId,
        attemptId: nonEmpty(value.attemptId) ? value.attemptId : null,
        class: klass,
        code,
        status: ['open', 'resolved', 'dismissed'].includes(value.status) ? value.status : 'open',
        message: typeof value.message === 'string' ? value.message.slice(0, 2000) : '',
        attempts: Number.isInteger(value.attempts) && value.attempts >= 0 ? value.attempts : 0,
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
        resolvedAt: Number.isFinite(value.resolvedAt) ? value.resolvedAt : null,
        resolution: nonEmpty(value.resolution) ? value.resolution : null,
      },
    }
  },
}

/** effect 键兜底哈希（domain.js 无 crypto 依赖，用简单稳定散列；仅用于默认 id）。 */
function sha256Fallback(input) {
  let hash = 0
  for (let index = 0; index < input.length; index += 1) {
    hash = ((hash << 5) - hash + input.charCodeAt(index)) | 0
  }
  return Math.abs(hash).toString(16).padStart(8, '0')
}

