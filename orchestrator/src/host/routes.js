/**
 * Official `connection.fetch` read/write channel for the orchestrator.
 *
 * The orchestrator is a **global** surface: projects are not scoped to the
 * workspace of the browser's on-screen Session. The channel carrier already
 * enforces Host/Origin/cookie/peer admission; the payload checks below are
 * about project validity, static errors, and the one place where a Session is
 * structurally required (opening a node conversation).
 *
 * Two layers, both injectable and Node-testable:
 *
 *   makeRouteHandlers({ store, lookupWorkspace, openSession, planService,
 *                       listWorkspaces, ensureDriver })
 *     pure JSON-body handlers returning WHATWG `Response` objects. Exception
 *     text from host/storage never reaches a browser.
 *
 *   registerChannelRoutes(connection, handlers)
 *     registers the seven exact routes on the official `/api` channel and owns
 *     the request-level body contract: JSON object only (<= 64 KiB for write
 *     routes; `plan/draft` accepts base64 attachments up to 24 MiB), static
 *     `invalid-body` / `body-too-large` / `internal-error` responses.
 *
 * Routes:
 *
 *   GET  /api/orchestrator/projects                -> { ok, data:{projects,workspaces} }
 *   GET  /api/orchestrator/state?projectId=<id>    -> { ok, data:{project,nodes,edges,plan,context} }
 *        `sessionId` is optional; it only decides `context.inlineChat`.
 *   POST /api/orchestrator/project                 body { action, name?, cwd?, projectId?, sessionId?, settings? }
 *        action: create（可带 settings）| update-settings（projectId + settings 白名单）| open | delete | list
 *   POST /api/orchestrator/node                    body { action, projectId, node?, nodeId?, cascade? }
 *   POST /api/orchestrator/action                  body { action:'approve-plan'|'reject-plan', projectId, ... }
 *   POST /api/orchestrator/session/open            body { sessionId, projectId, nodeId }
 *   POST /api/orchestrator/session/ensure          body { projectId } -> { driverSessionId }
 *   POST /api/orchestrator/plan/draft              body { projectId, requirement, attachments? } -> { driverSessionId }
 *        attachments: 图片（mediaType + base64）与文件（base64）；经宿主 ctx.attachments
 *        规范化/持久化后，图片作为 ImageBlock、文件作为只读 FileBlock 随规划消息发送。
 *   GET  /api/orchestrator/snapshot?projectId=<id>  -> { project,nodes,edges,engine,stats }
 *   POST /api/orchestrator/engine                  body { action, projectId, sessionId }
 *   GET  /api/orchestrator/impact?projectId=&nodeId=[&changeClass=] 影响面预览 + 待确认提议
 *   POST /api/orchestrator/proposal                body { action:'approve'|'reject'|'snooze', proposalId, ... }
 *   POST /api/orchestrator/gate                    body { action:'approve'|'reject', projectId, gateId }
 *   POST /api/orchestrator/retry                   body { projectId, nodeId }（blocked→ready）
 *   GET  /api/orchestrator/acceptance?projectId=&reviewId=  验收子节点文档 + 截图（只读）
 *   GET  /api/orchestrator/file?path=&sessionId=|cwd=&line=   面板内文件预览：文本一页 / 图片（只读）
 *
 * `plan/draft` uses the injected `ensurePlanner` (a persisted project Session,
 * cwd=project directory, pinned workspace-write) and `promptSession`; it never
 * borrows the user's on-screen conversation.
 *
 * `session/open` delegates creation to the injected `openSession` (Task 4
 * `createNodeSessionService(...).openForNode`); `session/ensure` delegates to
 * `ensureDriver` (index.js: live conversation in the project cwd, or create
 * one through the ordinary session controller).
 */

import { stripHostManagedFields } from './domain.js'
import { canvasIsDeadlocked } from '../shared/canvas-run-state.js'
import { normalizeProjectSettings } from './project-settings.js'
import { CHANGE_CLASSES, computeImpact, decidePropagation } from './engine/impact.js'
import { changesetView, taskTreeOf } from './engine/changeset.js'
import { computeProgress } from './engine/traceability.js'
import { computeQualityReport } from './engine/quality.js'
import { computeAuditMetrics } from './engine/metrics.js'
import { replayManifest } from './engine/evidence-replay.js'
import { buildSecurityReport } from './engine/security.js'
import { createAcceptanceService } from './acceptance-service.js'

import { buildPlanDraftPrompt } from './plan-prompt.js'
import { scanWorkspace } from './plan.js'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { imageMimeOf } from '../shared/file-link.js'

const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
})

/** Maximum accepted request body (the host's buffered JSON cap is larger). */
export const MAX_BODY_BYTES = 64 * 1024

/**
 * 面板内文件预览的读取上限（`GET /api/orchestrator/file`）。
 *
 * 聊天里点到的文件可能是任意大小的日志；预览是「看一眼」而不是下载，所以按页截断：
 * 文本整文件上限 512 KiB、图片 4 MiB、一页最多 4000 行（超长文件以目标行附近开窗）。
 */
export const FILE_PREVIEW_MAX_BYTES = 512 * 1024
export const FILE_PREVIEW_MAX_IMAGE_BYTES = 4 * 1024 * 1024
export const FILE_PREVIEW_MAX_LINES = 4000

/**
 * `plan/draft` 接受图片/文件附件（base64）时的独立上限。宿主 HTTP carrier 默认
 * 允许 300 MiB；这里只给该路由放宽，其他写路由仍是 64 KiB。客户端限制
 * 8 个附件 / 单文件 8 MiB / 合计 12 MiB，base64 膨胀后仍留足 JSON 余量。
 */
export const PLAN_DRAFT_BODY_BYTES = 24 * 1024 * 1024
export const MAX_PLAN_ATTACHMENTS = 8
export const MAX_PLAN_ATTACHMENT_BYTES = 8 * 1024 * 1024
export const MAX_PLAN_ATTACHMENT_TOTAL_BYTES = 12 * 1024 * 1024
const PLAN_IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/** Suffix so two writes in the same millisecond cannot collide on one project id. */
const uniqueSuffix = () => Math.random().toString(36).slice(2, 8)

/** Bounded, static store-error text; unknown codes collapse to a generic message. */
const STORE_MESSAGES = Object.freeze({
  'unknown-project': '项目不存在',
  'unknown-node': '节点不存在',
  'has-children': '节点还有子节点，需要级联删除',
  'invalid-node': '节点数据不合法',
  'invalid-project': '项目数据不合法',
  'invalid-graph': '项目图不合法',
  'duplicate-id': '节点 id 重复',
  'duplicate-edge-id': '边 id 重复',
  'root-count': '项目必须有且只有一个根节点',
  'root-not-project': '根节点类型必须是 project',
  'missing-parent': '父节点不存在',
  'parent-not-container': '父节点不是容器类型',
  'parent-cycle': '父子关系存在环',
  'cross-project': '节点/边跨越了项目',
  'dependency-cycle': '依赖关系存在环',
  'storage-failed': '存储写入失败',
})

/**
 * Service error code -> [status, static message]. Exception text from the
 * session/agent/storage layers never reaches the browser.
 */
const SESSION_ERRORS = Object.freeze({
  'not-authorized': [403, '调用方会话未授权'],
  'invalid-arguments': [400, '无效的会话打开参数'],
  'unknown-node': [404, '节点不存在'],
  'invalid-node': [400, '节点数据不合法'],
  // 容量类是可重试的「当前状态冲突」；P1 用 409 让客户端区分 retry-later 与 fatal。
  'retry-later': [409, 'Lattice 容量不足，请稍后重试'],
  fatal: [500, '节点会话不可用'],
  'activation-failed': [500, '节点会话创建失败'],
  'storage-failed': [500, '存储写入失败'],
  'driver-unavailable': [503, '项目工作区暂时没有可用会话'],
  'driver-workspace-mismatch': [409, '当前会话不在项目工作区，请从项目工作区的会话打开'],
})

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
const ok = (data) => json(200, { ok: true, data })
const staticError = (status, code, message) => json(status, { ok: false, code, message })

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** P5-07：项目总览与画布共用运行态 —— projects 路由带上 engineRunning。 */
function engineRunningOf(engineService, projectId) {
  if (engineService === undefined || typeof engineService.snapshot !== 'function') return false
  try {
    const snapshot = engineService.snapshot({ projectId })
    return snapshot !== null && snapshot !== undefined && snapshot.ok === true
      && snapshot.data?.engine?.running === true
  } catch {
    return false
  }
}

/**
 * P4-05：项目待确认提议摘要（pending + snoozed），供画布/详情待办展示。
 */
function summarizeProposals(proposalService, projectId) {
  if (proposalService === undefined || typeof proposalService.summarize !== 'function') return { count: 0, pending: [] }
  try {
    const summary = proposalService.summarize({ projectId })
    if (summary === null || summary === undefined || summary.ok !== true) return { count: 0, pending: [] }
    return { count: summary.count, pending: summary.items }
  } catch {
    return { count: 0, pending: [] }
  }
}

/**
 * P3-14 执行面摘要：engine 运行时 + attempt 摘要 + 预算。失败时返回 null，
 * `state` 路由其余字段照常返回（引擎未装配/项目还没跑过都不影响画布）。
 */
function describeExecution(store, engineService, project) {
  let engine = null
  let stats = null
  if (engineService !== undefined && typeof engineService.snapshot === 'function') {
    try {
      const snapshot = engineService.snapshot({ projectId: project.id })
      if (snapshot !== null && snapshot !== undefined && snapshot.ok === true) {
        engine = snapshot.data.engine
        stats = snapshot.data.stats
      }
    } catch {
      engine = null
      stats = null
    }
  }
  let attempts = []
  try {
    attempts = store.listAttempts(project.id).map((attempt) => ({
      attemptId: attempt.attemptId,
      nodeId: attempt.nodeId,
      attemptNo: attempt.attemptNo,
      trigger: attempt.trigger ?? null,
      stopReason: attempt.stopReason ?? null,
      startedAt: Number.isFinite(attempt.startedAt) ? attempt.startedAt : null,
      endedAt: Number.isFinite(attempt.endedAt) ? attempt.endedAt : null,
      failure: isPlainObject(attempt.failure) ? attempt.failure : null,
      correctionRounds: Number.isInteger(attempt.correctionRounds) ? attempt.correctionRounds : 0,
      // P7：单 attempt 的 token 成本（输入含缓存命中）；没计量时为 null，UI 显示「—」。
      cost: isPlainObject(attempt.cost) && (attempt.cost.tokensIn > 0 || attempt.cost.tokensOut > 0)
        ? {
          tokensIn: Number.isFinite(attempt.cost.tokensIn) ? attempt.cost.tokensIn : 0,
          tokensOut: Number.isFinite(attempt.cost.tokensOut) ? attempt.cost.tokensOut : 0,
        }
        : null,
      resultSummary: isPlainObject(attempt.result) && typeof attempt.result.summary === 'string'
        ? attempt.result.summary.slice(0, 200)
        : null,
      evidence: isPlainObject(attempt.evidence) ? {
        baselineId: typeof attempt.evidence.baselineId === 'string' ? attempt.evidence.baselineId : null,
        files: Array.isArray(attempt.evidence.files) ? attempt.evidence.files.slice(0, 20) : [],
        deleted: Array.isArray(attempt.evidence.deleted) ? attempt.evidence.deleted.slice(0, 20) : [],
        outOfScope: Array.isArray(attempt.evidence.outOfScope) ? attempt.evidence.outOfScope.slice(0, 20) : [],
        diffStat: isPlainObject(attempt.evidence.diffStat) ? attempt.evidence.diffStat : null,
        checks: Array.isArray(attempt.evidence.checks) ? attempt.evidence.checks.map((check) => ({
          id: check.id ?? null,
          name: check.name ?? null,
          ok: check.ok === true,
          exitCode: check.exitCode ?? null,
          timedOut: check.timedOut === true,
          message: typeof check.message === 'string' ? check.message : null,
          outputTail: typeof check.outputTail === 'string' ? check.outputTail.split('\n').slice(-20).join('\n') : null,
        })) : [],
      } : null,
      retention: attempt.retention ?? null,
    }))
  } catch {
    attempts = []
  }
  return {
    engine,
    stats,
    budget: {
      used: isPlainObject(project.budgetUsed) ? project.budgetUsed : null,
      limits: isPlainObject(project.settings) && isPlainObject(project.settings.budget) ? project.settings.budget : null,
    },
    attempts,
  }
}
const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''
const storeError = (status, result) => staticError(status, result.code, STORE_MESSAGES[result.code] ?? '写入失败')

/** Decoded byte length of a base64 string (canonical form is still verified by admission). */
function base64Bytes(data) {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor(data.length * 3 / 4) - padding)
}

/**
 * 相对路径的工作区根：live 会话的工作区优先（节点会话可能跑在隔离副本里），
 * 其次才用客户端给的 `cwd`（普通会话的工作区）。
 *
 * @param {{sessionParam: string, cwdParam: string, lookupWorkspace: Function}} input
 * @returns {string | null} 工作区根
 */
function previewBaseOf({ sessionParam, cwdParam, lookupWorkspace }) {
  if (nonEmptyString(sessionParam)) {
    let workspace
    try {
      workspace = lookupWorkspace(sessionParam)
    } catch {
      workspace = undefined
    }
    if (workspace !== null && workspace !== undefined && nonEmptyString(workspace.cwd)) return workspace.cwd
  }
  return nonEmptyString(cwdParam) ? cwdParam : null
}

/**
 * 允许预览的根目录：所有编排台项目的工作区 + 本次解析出的根。
 *
 * 预览只服务「自己项目里的文件」：相对路径不能借 `../` 逃出工作区，绝对路径也
 * 必须落在某个项目工作区里（编排台没有权限读项目之外的文件）。
 *
 * @param {object} store 打开的 store
 * @param {string | null} base 相对路径的根
 * @returns {string[]} 允许的根目录
 */
function previewRootsOf(store, base) {
  const roots = []
  if (nonEmptyString(base)) roots.push(base)
  try {
    for (const project of store.listProjects()) {
      if (nonEmptyString(project?.cwd)) roots.push(project.cwd)
    }
  } catch {
    // 读项目列表失败时只用本次的根：宁可少预览，不放开限制。
  }
  return roots
}

/** 目标是否在根目录内（字符串包含判定；两者都先 resolve）。 */
function isInsidePath(root, target) {
  const rel = relative(resolve(root), target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * 文本分页：短文件整篇返回；超过一页时以目标行附近开窗，行号由 `offset` 决定。
 *
 * @param {string} text 完整文本
 * @param {number | null} line 调用方要看的行号
 * @returns {{text: string, lines: number, offset: number, totalLines: number, truncated: boolean, eof: boolean}}
 */
function previewPageOf(text, line) {
  const all = text === '' ? [] : text.split('\n')
  const totalLines = all.length
  if (totalLines <= FILE_PREVIEW_MAX_LINES) {
    return { text, lines: totalLines, offset: 1, totalLines, truncated: false, eof: true }
  }
  const maxStart = Math.max(1, totalLines - FILE_PREVIEW_MAX_LINES + 1)
  const start = line === null ? 1 : Math.min(maxStart, Math.max(1, line - 200))
  const page = all.slice(start - 1, start - 1 + FILE_PREVIEW_MAX_LINES)
  return {
    text: page.join('\n'),
    lines: page.length,
    offset: start,
    totalLines,
    truncated: true,
    eof: start - 1 + page.length >= totalLines,
  }
}

/**
 * Normalize the untrusted `attachments` field of a plan/draft request.
 * Count/size/shape are bounded here; canonical base64 and image limits stay in
 * the host attachment service. Returns a static error instead of throwing.
 *
 * @param {unknown} value wire value (`undefined` = no attachments)
 * @returns {{ok: true, list: Array<object>} | {ok: false, code: string, message: string}}
 */
export function normalizePlanAttachments(value) {
  if (value === undefined) return { ok: true, list: [] }
  if (!Array.isArray(value)) return { ok: false, code: 'invalid-attachment', message: '附件格式不合法' }
  if (value.length > MAX_PLAN_ATTACHMENTS) {
    return { ok: false, code: 'too-many-attachments', message: `最多附加 ${String(MAX_PLAN_ATTACHMENTS)} 个附件` }
  }
  const list = []
  let total = 0
  for (const item of value) {
    if (!isPlainObject(item)) return { ok: false, code: 'invalid-attachment', message: '附件格式不合法' }
    const kind = item.kind === 'image' ? 'image' : item.kind === 'file' ? 'file' : null
    if (kind === null) return { ok: false, code: 'invalid-attachment', message: '附件格式不合法' }
    const data = typeof item.data === 'string' ? item.data : ''
    if (data === '') return { ok: false, code: 'invalid-attachment', message: '附件内容为空' }
    const bytes = base64Bytes(data)
    if (bytes > MAX_PLAN_ATTACHMENT_BYTES) {
      return { ok: false, code: 'attachment-too-large', message: '单个附件超过 8 MB' }
    }
    total += bytes
    if (total > MAX_PLAN_ATTACHMENT_TOTAL_BYTES) {
      return { ok: false, code: 'attachments-too-large', message: '附件总大小超过 12 MB' }
    }
    const name = nonEmptyString(item.name) ? item.name.trim().slice(0, 255) : undefined
    if (kind === 'image') {
      const mediaType = typeof item.mediaType === 'string' ? item.mediaType.trim().toLowerCase() : ''
      if (!PLAN_IMAGE_MEDIA_TYPES.has(mediaType)) {
        return { ok: false, code: 'unsupported-image', message: '图片仅支持 PNG / JPEG / WebP / GIF' }
      }
      list.push({ kind, mediaType, data, ...(name === undefined ? {} : { name }) })
    } else {
      list.push({ kind, data, ...(name === undefined ? {} : { name }) })
    }
  }
  return { ok: true, list }
}

/** A short, deterministic prompt section describing the attachments in this plan request. */
function attachmentPromptNote(list) {
  if (!Array.isArray(list) || list.length === 0) return ''
  const images = list.filter(item => item.kind === 'image').length
  const files = list.length - images
  const parts = []
  if (images > 0) parts.push(`${String(images)} 张图片`)
  if (files > 0) parts.push(`${String(files)} 个文件`)
  return `\n\n## 附件\n用户随需求附带了 ${parts.join('、')}。图片已随本条消息提供；文件以只读路径附在消息末尾，规划前按需读取，并把这些附件纳入需求理解。`
}

/** Static response for an attachment-service failure; never leak paths or raw bytes. */
function attachmentFailure(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  if (code === 'ATTACHMENT_FILES_UNSUPPORTED' || code === 'ATTACHMENT_PROJECTION_UNSUPPORTED') {
    return staticError(503, 'attachments-unavailable', '当前宿主不支持该附件类型')
  }
  if (code === 'TOO_MANY_IMAGES' || code === 'IMAGES_TOO_LARGE') {
    return staticError(400, 'attachments-too-large', '图片数量或总大小超出限制')
  }
  if (code === 'IMAGE_TOO_LARGE' || code === 'IMAGE_TOO_MANY_PIXELS' || code === 'IMAGE_DIMENSION_TOO_LARGE') {
    return staticError(400, 'attachment-too-large', '图片超出大小或尺寸限制')
  }
  if (code === 'UNSUPPORTED_IMAGE_TYPE' || code === 'IMAGE_TYPE_MISMATCH') {
    return staticError(400, 'unsupported-image', '图片格式不支持或与内容不一致')
  }
  if (code === 'INVALID_IMAGE_BASE64' || code === 'INVALID_FILE_BASE64' || code === 'INVALID_IMAGE' || code === 'INVALID_ATTACHMENT_REF') {
    return staticError(400, 'invalid-attachment', '附件编码或内容无效')
  }
  if (code === 'ATTACHMENT_WRITE_FAILED' || code === 'ATTACHMENT_READ_FAILED' || code === 'ATTACHMENT_NOT_FOUND' || code === 'ATTACHMENT_CORRUPT') {
    return staticError(500, 'attachment-storage-failed', '附件保存失败')
  }
  return staticError(400, 'invalid-attachment', '附件不可用')
}

/**
 * Build the payload handlers.
 *
 * @param {object} deps
 * @param {object} deps.store the opened project store (`getNode`/`setNodeChat` …)
 * @param {(sessionId: string) => ({cwd: string}|undefined)} deps.lookupWorkspace
 *   resolves a LIVE session id to its workspace; `index.js` backs it with
 *   `agents.get(sessionId)` and the session header cwd.
 * @param {(input: {driverSessionId: string, projectId: string, nodeId: string}) => Promise<object>} [deps.openSession]
 *   Task 4 `createNodeSessionService(...).openForNode`. Optional so read/write
 *   routes keep working (and stay testable) without session support; the route
 *   then answers a static 500.
 * @param {object|(() => object|undefined)} [deps.attachments] host `ctx.attachments`
 *   (`dsh-attachment`) or a lazy getter (so a late-loaded service still resolves).
 *   Optional: when absent, text-only plan drafts still work and attachment requests
 *   answer `attachments-unavailable`; the image/file business is delegated to it.
 * @returns {{state: Function, project: Function, node: Function, sessionOpen: Function}}
 */
export function makeRouteHandlers({
  store,
  lookupWorkspace = () => undefined,
  openSession,
  planService,
  listWorkspaces = () => [],
  ensureDriver,
  ensurePlanner,
  promptSession,
  engineService,
  proposalService,
  propagationService,
  gateService,
  changesetService,
  auditReviewService,
  planApprover,
  pubsub,
  audit,
  acceptanceService,
  attachments,
} = {}) {
  if (store === null || store === undefined || typeof store.getProject !== 'function') {
    throw new TypeError('makeRouteHandlers({ store }) requires the opened project store')
  }
  if (typeof lookupWorkspace !== 'function') {
    throw new TypeError('makeRouteHandlers({ lookupWorkspace }) requires a live-session workspace resolver')
  }
  if (openSession !== undefined && typeof openSession !== 'function') {
    throw new TypeError('makeRouteHandlers({ openSession }) must be a function when provided')
  }

  /**
   * Payload authentication: a caller that cannot name a live session gets 401;
   * a live session without a resolvable workspace gets 403. Both texts are
   * static, so nothing about the host's agent registry leaks out.
   */
  const authorize = (sessionId) => {
    if (!nonEmptyString(sessionId)) {
      return { error: staticError(401, 'not-authenticated', '调用方会话未认证') }
    }
    let workspace
    try {
      workspace = lookupWorkspace(sessionId)
    } catch {
      workspace = undefined
    }
    if (workspace === null || workspace === undefined || !nonEmptyString(workspace.cwd)) {
      return { error: staticError(403, 'not-authorized', '调用方会话未授权') }
    }
    return { workspace }
  }

  /** Project lookup plus ownership; a cross-workspace id is indistinguishable from a missing one. */
  const ownedProject = (projectId, workspace) => {
    if (!nonEmptyString(projectId)) return { error: staticError(400, 'invalid-project-id', 'projectId 必填') }
    const project = store.getProject(projectId)
    if (project === undefined || project.cwd !== workspace.cwd) {
      return { error: staticError(404, 'unknown-project', '项目不存在') }
    }
    return { project }
  }

  /** Global project lookup (the orchestrator is a global surface; ids are not caller-scoped). */
  const globalProject = (projectId) => {
    if (!nonEmptyString(projectId)) return { error: staticError(400, 'invalid-project-id', 'projectId 必填') }
    const project = store.getProject(projectId)
    if (project === undefined) return { error: staticError(404, 'unknown-project', '项目不存在') }
    return { project }
  }

  /** sha256 前 12 位：计划/工作区指纹，用于「同输入同上下文」与可复现。 */
  const fingerprintOf = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 12)

  /**
   * L2：规划输入上下文（工作区画像 + 需求/工作区指纹 + 现有计划）。
   * 路由层注入后，同样的项目 + 同样的需求会得到同一份上下文；模型不需要重新
   * 从零猜测仓库结构与既有任务，任务 id 也能沿用（merge 是按 id upsert）。
   */
  const planDraftContext = (projectLike, requirement) => {
    const context = { revision: false, requirementHash: fingerprintOf(requirement), repoFingerprint: '', scan: null, existingPlan: null }
    let scanned = null
    try {
      scanned = scanWorkspace(typeof projectLike?.cwd === 'string' ? projectLike.cwd : '')
    } catch {
      scanned = null
    }
    if (scanned !== null && scanned.ok === true) {
      context.scan = scanned.workspace
      context.repoFingerprint = fingerprintOf(JSON.stringify(scanned.workspace))
    }
    let nodes = []
    try {
      nodes = store.listNodes(projectLike.id)
    } catch {
      nodes = []
    }
    const planNodes = (Array.isArray(nodes) ? nodes : [])
      .filter(node => node !== null && typeof node === 'object' && node.system !== true)
    if (planNodes.length > 0) {
      context.revision = true
      context.existingPlan = {
        planVersion: Number.isInteger(projectLike.planVersion) ? projectLike.planVersion : 0,
        rootId: planNodes.find(node => node.parentId === null || node.parentId === undefined)?.id ?? null,
        nodes: planNodes.slice(0, 120).map(node => ({
          id: node.id,
          kind: node.kind,
          cat: node.cat ?? null,
          name: node.name,
          parentId: node.parentId ?? null,
          readOnly: node.readOnly === true,
          scope: Array.isArray(node.scope) ? node.scope : [],
          acceptance: Array.isArray(node.acceptance) ? node.acceptance.slice(0, 2) : [],
          requirementIds: Array.isArray(node.requirementIds) ? node.requirementIds : [],
          status: node.status,
        })),
      }
    }
    return context
  }

  /** Known workspace paths; creation is limited to registered workspaces (the client picks one). */
  const knownWorkspaces = () => {
    let entries
    try {
      entries = listWorkspaces()
    } catch {
      entries = []
    }
    return (Array.isArray(entries) ? entries : [])
      .filter(entry => entry !== null && typeof entry === 'object' && nonEmptyString(entry.path))
      .map(entry => ({
        id: nonEmptyString(entry.id) ? entry.id : entry.path,
        path: entry.path,
        title: nonEmptyString(entry.title) ? entry.title : entry.path,
        sessionCount: Number.isInteger(entry.sessionCount) ? entry.sessionCount : 0,
      }))
  }

  /** 安全调用 store 的可选方法（兼容精简 store/旧测试替身）。 */
  const callStore = (method, ...args) => (
    typeof store?.[method] === 'function' ? store[method](...args) : undefined
  )

  /** v2/S1：项目进度（证据优先，无证据时按 done 状态兜底）。 */
  const projectProgressOf = (project) => {
    const nodes = Array.isArray(callStore('listNodes', project.id)) ? callStore('listNodes', project.id) : []
    const edges = Array.isArray(callStore('listEdges', project.id)) ? callStore('listEdges', project.id) : []
    const evidence = Array.isArray(callStore('listEvidence', project.id)) ? callStore('listEvidence', project.id) : []
    const progress = computeProgress({ nodes: taskTreeOf(nodes, edges).nodes, evidence })
    return {
      ratio: progress.ratio,
      validWeight: progress.validWeight,
      totalWeight: progress.totalWeight,
      legacy: progress.legacy === true,
      statusFallback: progress.statusFallback ?? 0,
      staleEvidence: progress.staleEvidence.length,
    }
  }

  /**
   * v2/S1：版本/变更集/决策/需求快照（有界；不含树快照，避免 state 载荷过大）。
   */
  const versionPayloadOf = (project) => {
    const projectId = project.id
    const nodes = Array.isArray(callStore('listNodes', projectId)) ? callStore('listNodes', projectId) : []
    const treeVersions = (callStore('listTreeVersions', projectId) ?? []).slice(-10).reverse().map((item) => ({
      version: item.version,
      hash: item.hash,
      parentVersion: item.parentVersion ?? null,
      changesetId: item.changesetId ?? null,
      approval: item.approval ?? null,
      nodeCount: item.nodeCount ?? null,
      leafCount: item.leafCount ?? null,
      nodes: (Array.isArray(item.snapshot?.nodes) ? item.snapshot.nodes : []).slice(0, 200).map((node) => ({
        id: node.id, name: node.name ?? '', kind: node.kind ?? null, status: node.status ?? null,
      })),
      createdAt: item.createdAt,
    }))
    const currentVersion = treeVersions.find((item) => item.version === project.planVersion) ?? treeVersions[0] ?? null
    const changesets = (callStore('listChangesets', projectId) ?? [])
      .slice(-10)
      .reverse()
      .map((item) => changesetView(item))
      .filter((item) => item !== null)
    const decisions = (callStore('listDecisions', projectId) ?? []).slice(-10).reverse().map((item) => ({
      decisionId: item.decisionId,
      kind: item.kind,
      verdict: item.verdict,
      status: item.status,
      risk: item.risk ?? { class: 'low', tags: [] },
      approver: item.approver ?? null,
      subjectHash: item.subjectHash ?? null,
      issuedAt: item.issuedAt,
      expiresAt: item.expiresAt,
      consumedBy: item.consumedBy ?? null,
      reason: typeof item.reason === 'string' ? item.reason : '',
      requiredApprovals: item.requiredApprovals ?? 1,
      approvals: Array.isArray(item.approvals) ? item.approvals : [],
      subjectHash: item.subjectHash ?? null,
    }))
    const evidence = (callStore('listEvidence', projectId) ?? []).slice(-20).reverse().map((item) => ({
      evidenceId: item.evidenceId,
      nodeId: item.nodeId,
      kind: item.kind,
      status: item.status,
      contentHash: item.contentHash,
      recordHash: item.recordHash ?? null,
      acceptanceIds: Array.isArray(item.acceptanceIds) ? item.acceptanceIds : [],
      nodeVersion: item.nodeVersion ?? null,
      treeVersion: item.treeVersion ?? null,
      commandHash: item.commandHash ?? null,
      capturedAt: item.capturedAt ?? null,
      producer: item.producer ?? null,
      staleReason: item.staleReason ?? null,
      envLock: item.envLock ?? null,
      trustLevel: item.envLock !== null && item.envLock !== undefined
        ? (item.envLock.depsHash !== undefined && item.envLock.depsHash !== null ? 'E3' : 'E2')
        : 'E1',
      replayable: true,
    }))
    // S4：合并记录与验收锁（最近记录；UI 只读展示）。
    const merges = (callStore('listMerges', projectId) ?? []).slice(-12).reverse().map((item) => ({
      mergeId: item.mergeId,
      nodeId: item.nodeId,
      status: item.status,
      files: Array.isArray(item.files) ? item.files : [],
      conflicts: Array.isArray(item.conflicts) ? item.conflicts : [],
      integration: item.integration ?? null,
      queuedAt: item.queuedAt ?? null,
      createdAt: item.createdAt,
      finishedAt: item.finishedAt ?? null,
    }))
    const locks = (callStore('listAcceptanceLocks', projectId) ?? []).map((item) => ({
      nodeId: item.nodeId,
      treeVersion: item.treeVersion ?? null,
      nodeVersion: item.nodeVersion ?? null,
      files: Array.isArray(item.files) ? item.files : [],
      updatedAt: item.updatedAt ?? item.createdAt,
    }))
    const allDecisions = callStore('listDecisions', projectId) ?? []
    const audit = computeAuditMetrics({ decisions: allDecisions })
    const auditReviews = allDecisions.filter((item) => item.kind === 'audit-review').slice(-10).reverse().map((item) => ({
      decisionId: item.decisionId,
      verdict: item.verdict,
      status: item.status,
      targetDecisionId: item.subject?.decisionId ?? null,
      reason: typeof item.reason === 'string' ? item.reason : '',
      createdAt: item.createdAt ?? null,
    }))
    const blindReviews = allDecisions.filter((item) => item.kind === 'blind-review').slice(-10).reverse().map((item) => ({
      decisionId: item.decisionId,
      verdict: item.verdict,
      status: item.status,
      nodeId: item.subject?.nodeId ?? null,
      reason: typeof item.reason === 'string' ? item.reason : '',
      createdAt: item.createdAt ?? null,
    }))
    const security = buildSecurityReport({
      project,
      nodes,
      attempts: callStore('listAttempts', projectId) ?? [],
      evidence: callStore('listEvidence', projectId) ?? [],
      merges: callStore('listMerges', projectId) ?? [],
      decisions: callStore('listDecisions', projectId) ?? [],
    })
    const quality = computeQualityReport({
      project,
      nodes,
      evidence: callStore('listEvidence', projectId) ?? [],
      decisions: callStore('listDecisions', projectId) ?? [],
      changesets: callStore('listChangesets', projectId) ?? [],
      merges: callStore('listMerges', projectId) ?? [],
    })
    const requirements = (callStore('listRequirements', projectId) ?? []).map((item) => ({
      requirementId: item.requirementId,
      statement: item.statement,
      status: item.status,
      priority: item.priority,
      acceptance: Array.isArray(item.acceptance) ? item.acceptance.map((entry) => ({ id: entry.id, text: entry.text, weight: entry.weight })) : [],
      nodes: nodes.filter((node) => node.system !== true && Array.isArray(node.requirementIds) && node.requirementIds.includes(item.requirementId))
        .map((node) => node.id),
    }))
    return {
      current: {
        planVersion: project.planVersion,
        approvedPlanVersion: project.approvedPlanVersion ?? null,
        treeVersion: currentVersion,
      },
      treeVersions,
      changesets,
      decisions,
      requirements,
      evidence,
      merges,
      locks,
      quality,
      audit,
      auditReviews,
      blindReviews,
      security,
      progress: projectProgressOf(project),
    }
  }

  /** Per-project node counts for the global project hub (small N; one scan per project). */
  const projectStats = (project, engineRunning = false) => {
    const nodes = store.listNodes(project.id)
    // 「引擎在跑但已经派不出活」与画布同口径（shared 纯函数，两边不各写一套）。
    const stalled = project.status === 'running' && engineRunning === true && canvasIsDeadlocked(nodes)
    const counts = { nodes: nodes.length, done: 0, running: 0, ready: 0, awaitingHuman: 0, blocked: 0 }
    for (const node of nodes) {
      if (node.status === 'done') counts.done += 1
      else if (node.status === 'running') counts.running += 1
      else if (node.status === 'ready') counts.ready += 1
      else if (node.status === 'awaiting-human') counts.awaitingHuman += 1
      else if (node.status === 'blocked' || node.status === 'failed' || node.status === 'stale') counts.blocked += 1
    }
    return {
      ...project,
      counts,
      progress: projectProgressOf(project),
      version: {
        planVersion: project.planVersion,
        approvedPlanVersion: project.approvedPlanVersion ?? null,
      },
      runtime: {
        engineRunning: engineRunning === true,
        stopped: project.status === 'paused' && project.statusReason?.code === 'stopped',
        // 全受阻：引擎在跑但没有任何可派发的活（总览卡据此显示「受阻」，不再显示绿色「运行中」）。
        stalled: stalled === true,
      },
    }
  }

  /** 项目总览快照（GET /projects 与 SSE `projects` 事件共用）。 */
  const projectsPayload = () => {
    const workspaces = knownWorkspaces()
    const projects = store.listProjects()
      .map((project) => projectStats(project, engineRunningOf(engineService, project.id)))
      .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
    const summary = { total: projects.length, running: 0, done: 0, paused: 0, planning: 0, awaitingHuman: 0, qualityFailed: 0 }
    for (const project of projects) {
      if (project.status === 'running') summary.running += 1
      else if (project.status === 'done') summary.done += 1
      else if (project.status === 'paused') summary.paused += 1
      else if (project.status === 'planning' || project.status === 'awaiting-approval' || project.status === 'awaiting-final-review') summary.planning += 1
      summary.awaitingHuman += project.counts?.awaitingHuman ?? 0
      if (project.status === 'paused' && project.statusReason?.code === 'quality-gate-failed') summary.qualityFailed += 1
    }
    return { projects, workspaces, summary }
  }

  /**
   * 单项目画布快照（GET /state 与 SSE `state` 事件共用）。
   * @returns {Promise<{data?: object, error?: Response}>}
   */
  /**
   * 计划审批进行中快照（P6-17）：审批员子代理在审时 UI 显示「自动审批中」，
   * 而不是让用户以为要手动点批准。没有审批员服务时 `available:false`。
   */
  const approvalOf = (project) => {
    const available = planApprover !== null && planApprover !== undefined && typeof planApprover.statusOf === 'function'
    if (available !== true) {
      return { available: false, inFlight: false, planVersion: null, sessionId: null, startedAt: null, label: null, elapsedMs: 0 }
    }
    let status = null
    try {
      status = planApprover.statusOf(project.id)
    } catch {
      status = null
    }
    const base = status !== null && typeof status === 'object' ? status : { inFlight: false }
    return { available: true, ...base }
  }

  /** Host capabilities the client gates on (old hosts omit the field → treated as false). */
  const attachmentCapability = () => {
    const service = typeof attachments === 'function' ? attachments() : attachments
    return {
      attachments: service !== null && service !== undefined
        && typeof service.admitPromptContent === 'function'
        && typeof service.admitEncodedFile === 'function',
    }
  }

  const statePayload = async (projectId, sessionId) => {
    const global = globalProject(projectId)
    if (global.error !== undefined) return { error: global.error }
    let driverCwd
    try {
      driverCwd = nonEmptyString(sessionId) ? lookupWorkspace(sessionId)?.cwd : undefined
    } catch {
      driverCwd = undefined
    }
    const inlineChat = nonEmptyString(driverCwd) && driverCwd === global.project.cwd
    const summary = planService !== undefined && typeof planService.planSummary === 'function'
      ? await planService.planSummary(global.project.id)
      : null
    return {
      data: {
        project: global.project,
        nodes: store.listNodes(global.project.id),
        edges: store.listEdges(global.project.id),
        plan: summary !== null && summary.ok === true ? summary.summary : null,
        approval: approvalOf(global.project),
        context: {
          driverSessionId: inlineChat ? sessionId : null,
          driverCwd: inlineChat ? driverCwd : null,
          inlineChat,
        },
        execution: describeExecution(store, engineService, global.project),
        proposals: summarizeProposals(proposalService, global.project.id),
        versions: versionPayloadOf(global.project),
        // 新客户端据此判断「粘贴附件」是否可用；旧客户端的响应没有该字段也不受影响。
        capabilities: attachmentCapability(),
      },
    }
  }

  /** P6-04：操作日志记录（永不抛出；失败不影响主流程）。 */
  const recordAudit = (input) => {
    if (audit === undefined || audit === null || typeof audit.record !== 'function') return
    try { void audit.record(input) } catch { /* 日志失败不影响路由 */ }
  }
  const actorOf = (sessionId) => ({
    kind: 'user',
    ...(nonEmptyString(sessionId) ? { id: `session:${String(sessionId).slice(0, 12)}` } : {}),
  })
  /** 请求体摘录：只保留操作相关字段，避免把大对象/敏感值写进日志。 */
  const summarizeBody = (body) => {
    if (!isPlainObject(body)) return null
    const pick = ['action', 'projectId', 'nodeId', 'gateId', 'proposalId', 'planVersion', 'requirement', 'reason', 'cwd', 'name']
    const out = {}
    for (const key of pick) {
      const value = body[key]
      if (value === undefined || value === null) continue
      out[key] = typeof value === 'string' ? value.slice(0, 200) : value
    }
    if (isPlainObject(body.node)) out.node = { id: body.node.id, kind: body.node.kind, name: text20(body.node.name) }
    return out
  }
  const text20 = (value) => (typeof value === 'string' && value !== '' ? value.slice(0, 80) : undefined)

  /** 安全读一次 store（读失败不影响打开会话，只是回落到懒创建）。 */
  function safeRead(read, fallback) {
    try {
      return read()
    } catch {
      return fallback
    }
  }

  /**
   * 计划门禁的审批员会话：从审批决策里取（`approver.kind === 'agent'` 时记了会话 id）。
   * 门禁节点自己的 chatSessionId 可能被「人工点对话」覆盖，决策里的才是审批现场。
   *
   * @param {string} projectId
   * @param {object} node
   * @returns {string} 审批员会话 id，没有则空串
   */
  function approverSessionOf(projectId, node) {
    if (typeof store?.listDecisions !== 'function') return ''
    const match = /^sys:plan-approval-v(\d+)$/.exec(String(node.id))
    if (match === null) return ''
    const version = Number(match[1])
    const decisions = safeRead(() => store.listDecisions(projectId), [])
    const rows = (Array.isArray(decisions) ? decisions : [])
      .filter((row) => row !== null && typeof row === 'object'
        && row.kind === 'plan'
        && row.subject !== null && typeof row.subject === 'object' && row.subject.treeVersion === version
        && row.approver !== null && typeof row.approver === 'object'
        && row.approver.kind === 'agent'
        && typeof row.approver.id === 'string' && row.approver.id !== '')
      .sort((left, right) => (Number(right.createdAt) || 0) - (Number(left.createdAt) || 0))
    return rows.length === 0 ? '' : rows[0].approver.id
  }

  /**
   * 「打开节点」应该落到哪个会话上（P6-18）。优先级：
   *
   * 1. **最近一次 attempt 的执行会话** —— 节点 = 子智能体，点「对话」要看的是真正跑过的那个；
   * 2. **计划门禁的审批员会话** —— 审批也是子智能体，决策里记了 approver 会话；
   * 3. **节点已绑定的会话** —— 只是查看，driver 换过也照样打开（不再另建只回 READY 的空会话）。
   *
   * 都没有才返回 null（交给 openSession 懒创建）。父会话优先用记录的派发者，
   * 这样重启换了 driver 也能打开历史会话（DSH 的 retain 用对象地址时不校验父子归属）。
   *
   * @param {string} projectId
   * @param {string} nodeId
   * @param {string} driverSessionId
   * @returns {object|null}
   */
  function preferredSessionOf(projectId, nodeId, driverSessionId) {
    if (typeof store?.getNode !== 'function') return null
    const node = safeRead(() => store.getNode(projectId, nodeId), undefined)
    if (node === null || node === undefined) return null
    const boundParent = typeof node.chatParentSessionId === 'string' && node.chatParentSessionId !== ''
      ? node.chatParentSessionId
      : driverSessionId
    const wrap = (childSessionId, mode, parentSessionId) => ({
      parentSessionId,
      childSessionId,
      mode,
      created: false,
      sandboxPinned: node.chatSandboxPinned === true,
    })

    // 1) 执行会话（最近一次 attempt）
    const attempts = safeRead(() => (typeof store.listAttempts === 'function' ? store.listAttempts(projectId, nodeId) : []), [])
    const rows = (Array.isArray(attempts) ? attempts : [])
      .filter((row) => row !== null && typeof row === 'object' && typeof row.sessionId === 'string' && row.sessionId !== '')
      .sort((left, right) => (Number(right.attemptNo) || 0) - (Number(left.attemptNo) || 0)
        || (Number(right.startedAt) || 0) - (Number(left.startedAt) || 0))
    if (rows.length > 0) {
      const recorded = typeof rows[0].parentSessionId === 'string' && rows[0].parentSessionId !== ''
        ? rows[0].parentSessionId
        : ''
      return wrap(rows[0].sessionId, 'execution', recorded !== '' ? recorded : boundParent)
    }

    // 2) 审批员会话（计划门禁）
    const approver = approverSessionOf(projectId, node)
    if (approver !== '') return wrap(approver, 'approval', boundParent)

    // 3) 已绑定会话（人工对话/历史执行）
    if (typeof node.chatSessionId === 'string' && node.chatSessionId !== '') {
      return wrap(node.chatSessionId, 'bound', boundParent)
    }
    return null
  }

  const api = {
    /** @param {{sessionId?: string, url: URL}} input */
    async projects() {
      return ok(projectsPayload())
    },

    /**
     * Global project state. A live `sessionId` is optional: when it resolves to
     * the project's own workspace the client can embed the node conversation in
     * the panel (`context.inlineChat`), otherwise the client opens the node
     * session as an ordinary conversation.
     *
     * @param {{sessionId?: string, url: URL}} input
     */
    async state({ sessionId, url } = {}) {
      const projectId = url?.searchParams?.get('projectId') ?? null
      const built = await statePayload(projectId, sessionId)
      if (built.error !== undefined) return built.error
      return ok(built.data)
    },

    /** @param {{sessionId?: string, body?: object}} input */
    async project({ sessionId, body } = {}) {
      const payload = isPlainObject(body) ? body : {}

      if (payload.action === 'list') {
        // Global list (kept for the agent-era channel contract; the client uses `/projects`).
        return ok({ projects: store.listProjects() })
      }
      if (payload.action === 'open') {
        const found = globalProject(payload.projectId)
        if (found.error !== undefined) return found.error
        return ok({
          project: found.project,
          nodes: store.listNodes(found.project.id),
          edges: store.listEdges(found.project.id),
        })
      }
      if (payload.action === 'delete') {
        const found = globalProject(payload.projectId)
        if (found.error !== undefined) return found.error
        // 先停该项目引擎（清计时器/abort 在途），再删存储行；顺序反了会在途 tick 读到半删状态。
        if (engineService !== undefined && typeof engineService.forgetProject === 'function') {
          try { await engineService.forgetProject({ projectId: found.project.id }) } catch { /* best effort */ }
        }
        const removed = await store.deleteProject(found.project.id)
        if (removed.ok !== true) return storeError(400, removed)
        return ok({ projectId: found.project.id, removed: removed.removed })
      }
      if (payload.action === 'update-settings') {
        const found = globalProject(payload.projectId)
        if (found.error !== undefined) return found.error
        if (!isPlainObject(payload.settings)) return staticError(400, 'invalid-settings', 'settings 必填')
        const normalized = normalizeProjectSettings(payload.settings)
        if (normalized.ok !== true) return staticError(400, 'invalid-settings', normalized.message)
        const updated = await store.updateProject(found.project.id, {
          settings: { ...found.project.settings, ...normalized.patch },
        })
        if (!updated.ok) return storeError(400, updated)
        return ok({ project: updated.project })
      }
      if (payload.action !== 'create') return staticError(400, 'invalid-action', '未知 action')

      // Create targets a registered workspace. The browser picks one explicitly;
      // a live caller session may supply the workspace implicitly (legacy path).
      const workspaces = knownWorkspaces()
      const byPath = new Map(workspaces.map(workspace => [workspace.path, workspace]))
      let cwd = nonEmptyString(payload.cwd) ? payload.cwd : undefined
      if (cwd === undefined) {
        const auth = authorize(sessionId)
        if (auth.error === undefined) cwd = auth.workspace.cwd
      }
      if (cwd === undefined) return staticError(400, 'invalid-project-cwd', 'cwd 必填')
      if (workspaces.length > 0 && !byPath.has(cwd)) {
        return staticError(400, 'unknown-workspace', '只能在工作区目录中创建编排项目')
      }
      const rawSettings = payload.settings === undefined ? {} : payload.settings
      const normalizedSettings = normalizeProjectSettings(rawSettings)
      if (normalizedSettings.ok !== true) return staticError(400, 'invalid-settings', normalizedSettings.message)
      const created = await store.openProject({
        id: `proj-${Date.now().toString(36)}-${uniqueSuffix()}`,
        name: nonEmptyString(payload.name) ? payload.name : '未命名项目',
        cwd,
        settings: normalizedSettings.patch,
      })
      if (!created.ok) return storeError(400, created)
      return ok({ project: created.project })
    },

    /**
     * Start planning for a project in its own workspace: ensure a live driver,
     * then queue a plan prompt to that conversation. The agent calls
     * `orch_scan`/`orch_plan`; approval remains the normal human gate.
     *
     * @param {{body?: object}} input
     */
    async planDraft({ body, sessionId } = {}) {
      const payload = isPlainObject(body) ? body : {}
      const found = globalProject(payload.projectId)
      if (found.error !== undefined) return found.error
      const normalizedAttachments = normalizePlanAttachments(payload.attachments)
      if (normalizedAttachments.ok !== true) {
        return staticError(400, normalizedAttachments.code, normalizedAttachments.message)
      }
      const attachmentList = normalizedAttachments.list
      // 允许传 service，也允许传惰性 getter：profile 里附件服务晚于本插件装载时，
      // 首次真正带附件规划仍然能拿到已经注册的 ctx.attachments。
      const attachmentStore = typeof attachments === 'function' ? attachments() : attachments
      const requirement = nonEmptyString(payload.requirement) ? payload.requirement.trim().slice(0, 4000) : ''
      if (requirement === '' && attachmentList.length === 0) {
        return staticError(400, 'invalid-requirement', 'requirement 或附件必填')
      }
      if (attachmentList.length > 0
        && (attachmentStore === null || attachmentStore === undefined
          || typeof attachmentStore.admitPromptContent !== 'function'
          || typeof attachmentStore.admitEncodedFile !== 'function')) {
        return staticError(503, 'attachments-unavailable', '宿主附件服务不可用')
      }
      if (typeof ensurePlanner !== 'function') {
        return staticError(500, 'planner-service-unavailable', '项目主控会话服务不可用')
      }
      if (typeof promptSession !== 'function') {
        return staticError(500, 'prompt-service-unavailable', '规划会话服务不可用')
      }
      // 先完成附件准入，再 ensurePlanner：非法图片/文件在创建规划会话之前就失败，
      // 不会留下一个空的主控会话。文件先落盘拿持久引用，图片交给 admitPromptContent
      // 统一校验/规范化；保持用户附件顺序。
      let admittedAttachments
      if (attachmentList.length > 0) {
        try {
          const parts = []
          for (const item of attachmentList) {
            if (item.kind === 'file') {
              const ref = await attachmentStore.admitEncodedFile({
                data: item.data,
                ...(item.name === undefined ? {} : { name: item.name }),
              })
              parts.push({ type: 'file', attachment: ref })
            } else {
              parts.push({
                type: 'image',
                mediaType: item.mediaType,
                data: item.data,
                ...(item.name === undefined ? {} : { name: item.name }),
              })
            }
          }
          admittedAttachments = await attachmentStore.admitPromptContent(parts)
        } catch (error) {
          return attachmentFailure(error)
        }
      }
      let ensured
      try {
        ensured = await ensurePlanner(found.project.id)
      } catch {
        return staticError(500, 'internal-error', 'Lattice 服务内部错误')
      }
      if (ensured === null || ensured === undefined || ensured.ok !== true) {
        const code = typeof ensured?.code === 'string' ? ensured.code : 'planner-unavailable'
        if (code === 'planner-sandbox-unpinned') {
          return staticError(503, code, '项目主控会话无法固定 workspace-write')
        }
        if (code === 'storage-failed') return staticError(500, code, '项目主控会话写入失败')
        return staticError(503, 'planner-unavailable', '项目主控会话暂时不可用')
      }
      const displayRequirement = requirement === '' ? '请根据附件内容制定执行计划。' : requirement
      const promptText = buildPlanDraftPrompt(
        found.project,
        displayRequirement,
        planDraftContext(found.project, displayRequirement),
      ) + attachmentPromptNote(attachmentList)
      const content = admittedAttachments === undefined
        ? undefined
        : [{ type: 'text', text: promptText }, ...admittedAttachments]
      let prompted
      try {
        prompted = await promptSession({
          sessionId: ensured.sessionId,
          text: promptText,
          ...(content === undefined ? {} : { content }),
        })
      } catch {
        return staticError(500, 'internal-error', 'Lattice 服务内部错误')
      }
      if (prompted === null || prompted === undefined || prompted.ok !== true) {
        const detail = typeof prompted?.detail === 'string' && prompted.detail !== '' ? prompted.detail : ''
        return staticError(503, 'prompt-failed', detail === '' ? '规划会话暂时不可用' : `规划会话暂时不可用（${detail}）`)
      }
      // 带附件走的是 route 直连（命令通道 64 KiB 不够），这里补一条与命令通道等价的
      // ui 审计；只记附件名/类型/字节数，不记 base64。
      if (attachmentList.length > 0) {
        recordAudit({
          actor: actorOf(sessionId),
          source: 'ui',
          action: 'plan:draft-attachments',
          projectId: found.project.id,
          detail: {
            requirement: requirement.slice(0, 200),
            attachments: attachmentList.map(item => ({
              kind: item.kind,
              name: item.name ?? null,
              bytes: base64Bytes(item.data),
            })),
          },
          result: { ok: true },
        })
      }
      return ok({ driverSessionId: ensured.sessionId })
    },

    /**
     * Human-only plan actions (approve/reject). Agent tools cannot call this:
     * it is reachable only through the authenticated client channel.
     *
     * @param {{sessionId?: string, body?: object}} input
     */
    async action({ sessionId, body } = {}) {
      const payload = isPlainObject(body) ? body : {}
      const owned = globalProject(payload.projectId)
      if (owned.error !== undefined) return owned.error
      if (planService === undefined || typeof planService.approvePlanFinal !== 'function' || typeof planService.finishFinalReview !== 'function') {
        return staticError(500, 'plan-service-unavailable', '计划服务不可用')
      }
      const expectedVersion = Number.isInteger(payload.expectedVersion) ? payload.expectedVersion : undefined
      const driverSessionId = typeof sessionId === 'string' && sessionId !== '' ? sessionId : undefined
      const approval = approvalOf(owned.project)
      let result
      if (payload.action === 'approve-plan' || payload.action === 'reject-plan') {
        if (owned.project.status !== 'awaiting-approval') return staticError(409, 'not-awaiting-approval', '项目不在等待审批状态')
        if (approval.inFlight === true) return staticError(409, 'auto-approval-in-progress', '自动审批进行中，不能人工介入')
        if (approval.available !== false && approval.needsHuman?.approval !== true) return staticError(409, 'auto-approval-in-progress', '正常自动审批路径不接受人工批准/驳回')
        result = payload.action === 'approve-plan'
          ? await planService.approvePlanFinal({
              projectId: owned.project.id,
              expectedVersion,
              note: typeof payload.note === 'string' ? payload.note : undefined,
              by: 'user',
              approverSessionId: driverSessionId ?? 'human',
            })
          : await planService.rejectPlan({
              projectId: owned.project.id,
              expectedVersion,
              reason: typeof payload.reason === 'string' ? payload.reason : undefined,
              by: 'user',
              approverSessionId: driverSessionId,
            })
      } else if (payload.action === 'approve-final-review' || payload.action === 'reject-final-review') {
        if (owned.project.status !== 'awaiting-final-review') return staticError(409, 'not-awaiting-final-review', '项目不在等待终审状态')
        if (approval.inFlight === true) return staticError(409, 'auto-approval-in-progress', '自动终审进行中，不能人工介入')
        if (approval.available !== false && approval.needsHuman?.finalReview !== true) return staticError(409, 'auto-approval-in-progress', '正常自动终审路径不接受人工批准/驳回')
        result = await planService.finishFinalReview({
          projectId: owned.project.id,
          expectedVersion,
          approved: payload.action === 'approve-final-review',
          reason: typeof payload.reason === 'string' ? payload.reason : undefined,
          by: 'user',
          sessionId: driverSessionId ?? 'human',
        })
      } else if (payload.action === 'retry-approval' || payload.action === 'retry-final-review') {
        const method = payload.action === 'retry-approval' ? 'retryApproval' : 'retryFinalReview'
        if (planApprover === null || planApprover === undefined || typeof planApprover[method] !== 'function') {
          return staticError(503, 'approver-unavailable', '审批服务不可用')
        }
        result = await planApprover[method]({ projectId: owned.project.id })
      } else {
        return staticError(400, 'invalid-action', '未知 action')
      }
      if (result === null || result === undefined || result.ok !== true) {
        const code = typeof result?.code === 'string' ? result.code : 'plan-action-failed'
        if (code === 'invalid-plan') return json(400, { ok: false, code, message: '计划校验未通过', errors: result.errors, warnings: result.warnings })
        if (code === 'not-awaiting-approval') return staticError(409, code, '项目不在等待审批状态')
        if (code === 'not-awaiting-final-review') return staticError(409, code, '项目不在等待终审状态')
        if (code === 'auto-approval-in-progress') return staticError(409, code, '自动审批进行中，不能人工介入')
        if (code === 'stale-plan') return staticError(409, code, '计划版本已变化，请刷新')
        if (code === 'unknown-gate') return staticError(409, code, '审批门禁不存在，请刷新')
        if (code === 'policy-reject') return staticError(409, code, '策略拒绝计划')
        return staticError(500, code, typeof result.message === 'string' ? result.message : '计划动作失败')
      }
      // 自动终审通过 / 人工最终批准后自动启动/续跑引擎。
      let engine = null
      if ((payload.action === 'approve-plan' || payload.action === 'approve-final-review')
        && result.project?.status === 'running'
        && engineService !== undefined && engineService !== null && typeof engineService.start === 'function') {
        try {
          engine = await engineService.start({
            projectId: owned.project.id,
            sessionId: driverSessionId,
          })
        } catch (error) {
          engine = { ok: false, code: 'engine-start-failed', message: error instanceof Error ? error.message : String(error) }
        }
      }
      const summary = typeof planService.planSummary === 'function' ? await planService.planSummary(owned.project.id) : null
      return ok({
        project: result.project,
        nodes: result.nodes ?? store.listNodes(owned.project.id),
        edges: result.edges ?? store.listEdges(owned.project.id),
        plan: summary !== null && summary.ok === true ? summary.summary : null,
        ...(result.decisionId !== undefined ? { decisionId: result.decisionId } : {}),
        ...(engine !== null ? { engine } : {}),
      })
    },

    /**
     * 变更集人工审批（S3）：decide approve 后自动 apply；reject 直接关闭变更集。
     * 仅客户端通道可用（带认证），agent 走 orch_change 工具。
     *
     * @param {{sessionId?: string, body?: object}} input
     */
    async changeset({ sessionId, body } = {}) {
      const payload = isPlainObject(body) ? body : {}
      const owned = globalProject(payload.projectId)
      if (owned.error !== undefined) return owned.error
      if (changesetService === undefined || changesetService === null || typeof changesetService.decide !== 'function') {
        return staticError(500, 'changeset-service-unavailable', '变更集服务不可用')
      }
      const changesetId = typeof payload.changesetId === 'string' && payload.changesetId !== '' ? payload.changesetId : ''
      if (changesetId === '') return staticError(400, 'invalid-arguments', 'changesetId 必填')
      const actor = { kind: 'user', id: typeof sessionId === 'string' && sessionId !== '' ? sessionId : 'ui' }
      const action = typeof payload.action === 'string' ? payload.action : 'apply'
      try {
        if (action === 'decide') {
          const verdict = payload.decision === 'reject' ? 'reject' : 'approve'
          const decided = await changesetService.decide({
            projectId: owned.project.id,
            changesetId,
            verdict,
            reason: typeof payload.reason === 'string' ? payload.reason : '',
            actor,
          })
          if (decided.ok !== true) return json(409, { ok: false, code: decided.code ?? 'decide-failed', message: decided.message ?? '审批失败' })
          if (verdict === 'reject' || decided.data?.needsSecondApproval === true) return ok({ ...decided.data })
          const applied = await changesetService.apply({
            projectId: owned.project.id,
            changesetId,
            decisionId: decided.data.decision.decisionId,
            actor,
          })
          if (applied.ok !== true) return json(409, { ok: false, code: applied.code ?? 'apply-failed', message: applied.message ?? '应用失败', policy: applied.policy })
          return ok({ ...applied.data, decision: decided.data.decision })
        }
        if (action === 'apply') {
          const applied = await changesetService.apply({
            projectId: owned.project.id,
            changesetId,
            decisionId: typeof payload.decisionId === 'string' ? payload.decisionId : undefined,
            actor,
          })
          if (applied.ok !== true) return json(409, { ok: false, code: applied.code ?? 'apply-failed', message: applied.message ?? '应用失败', policy: applied.policy })
          return ok(applied.data)
        }
        return staticError(400, 'invalid-action', '未知 action')
      } catch {
        return staticError(500, 'internal-error', '变更集动作失败')
      }
    },

    /**
     * 抽样审计复核（S5/S3）：POST { action:'review', projectId, decisionId, verdict, reason? }。
     *
     * @param {{sessionId?: string, body?: object}} input
     */
    async audit({ sessionId, body } = {}) {
      const payload = isPlainObject(body) ? body : {}
      const owned = globalProject(payload.projectId)
      if (owned.error !== undefined) return owned.error
      if (auditReviewService === undefined || auditReviewService === null || typeof auditReviewService.review !== 'function') {
        return staticError(500, 'audit-service-unavailable', '审计服务不可用')
      }
      const action = typeof payload.action === 'string' ? payload.action : 'review'
      if (action !== 'review') return staticError(400, 'invalid-action', '未知 action')
      const decisionId = typeof payload.decisionId === 'string' && payload.decisionId !== '' ? payload.decisionId : ''
      if (decisionId === '') return staticError(400, 'invalid-arguments', 'decisionId 必填')
      const verdict = payload.verdict === 'reject' ? 'reject' : 'approve'
      const actor = { kind: 'user', id: typeof sessionId === 'string' && sessionId !== '' ? sessionId : 'ui-auditor' }
      try {
        const reviewed = await auditReviewService.review({
          projectId: owned.project.id,
          decisionId,
          verdict,
          reason: typeof payload.reason === 'string' ? payload.reason : '',
          actor,
        })
        if (reviewed.ok !== true) return json(409, { ok: false, code: reviewed.code ?? 'review-failed', message: reviewed.message ?? '复核失败' })
        return ok(reviewed.data)
      } catch {
        return staticError(500, 'internal-error', '审计复核失败')
      }
    },

    /**
     * 证据只读操作（S2/S6）：POST { action:'replay', projectId, evidenceId }。
     *
     * @param {{body?: object}} input
     */
    async evidence({ body } = {}) {
      const payload = isPlainObject(body) ? body : {}
      const owned = globalProject(payload.projectId)
      if (owned.error !== undefined) return owned.error
      const action = typeof payload.action === 'string' ? payload.action : 'replay'
      if (action !== 'replay') return staticError(400, 'invalid-action', '未知 action')
      const evidenceId = typeof payload.evidenceId === 'string' && payload.evidenceId !== '' ? payload.evidenceId : ''
      if (evidenceId === '') return staticError(400, 'invalid-arguments', 'evidenceId 必填')
      const evidence = store.getEvidence(owned.project.id, evidenceId)
      if (evidence === undefined) return staticError(404, 'unknown-evidence', '证据不存在')
      const node = store.getNode(owned.project.id, evidence.nodeId)
      try {
        const replay = replayManifest({ evidence, node: node ?? null, cwd: owned.project.cwd })
        return ok({ replay, evidence: { evidenceId: evidence.evidenceId, nodeId: evidence.nodeId, status: evidence.status, contentHash: evidence.contentHash } })
      } catch {
        return staticError(500, 'internal-error', '证据重放失败')
      }
    },

    /**
     * 影响面预览 + 待确认提议（P4-03）：影响卡的只读数据面，不落库。
     *
     * @param {{url?: URL}} input
     */
    async impact({ url } = {}) {
      const projectId = url?.searchParams?.get('projectId') ?? ''
      const project = globalProject(projectId)
      if (project.error !== undefined) return project.error
      const nodeId = url?.searchParams?.get('nodeId') ?? ''
      if (!nonEmptyString(nodeId)) return staticError(400, 'invalid-arguments', 'nodeId 必填')
      const node = store.getNode(project.project.id, nodeId)
      if (node === undefined) return staticError(404, 'unknown-node', '节点不存在')
      const requestedClass = url?.searchParams?.get('changeClass') ?? ''
      const changeClass = CHANGE_CLASSES.includes(requestedClass) ? requestedClass : 'spec'
      const impact = computeImpact({
        nodes: store.listNodes(project.project.id),
        edges: store.listEdges(project.project.id),
        changedNodeId: nodeId,
        changeClass,
      })
      const runningAffected = impact.all.some((item) => {
        const target = store.getNode(project.project.id, item.nodeId)
        return target !== undefined && (target.status === 'running' || target.status === 'verifying')
      })
      const decision = decidePropagation({
        impact,
        settings: isPlainObject(project.project.settings) ? project.project.settings : {},
        changeClass,
        runningAffected,
      })
      let pending = { count: 0, items: [] }
      if (proposalService !== undefined && typeof proposalService.summarize === 'function') {
        const summary = proposalService.summarize({ projectId: project.project.id, nodeId })
        if (summary !== null && summary !== undefined && summary.ok === true) pending = { count: summary.count, items: summary.items }
      }
      return ok({
        nodeId,
        changeClass,
        impactCount: impact.impactCount,
        affectedCount: impact.all.length,
        samePhaseSubtree: impact.samePhaseSubtree,
        mode: decision.mode,
        reasons: decision.reasons,
        downstream: impact.downstream.slice(0, 100),
        upstream: impact.upstream.slice(0, 100),
        siblings: impact.siblings.slice(0, 100),
        nodes: impact.all.slice(0, 100).map((item) => {
          const target = store.getNode(project.project.id, item.nodeId)
          return {
            nodeId: item.nodeId,
            name: target !== undefined ? target.name : item.nodeId,
            status: target !== undefined ? target.status : null,
            distance: item.distance,
            reasons: item.reasons,
          }
        }),
        pending,
      })
    },

    /**
     * 人工重试（P5-06）：blocked(interrupted/stopped/checks-failed) → ready，交给引擎重新派发。
     * 不自动改项目状态；引擎未运行时由调用方提示用户先「启动引擎」。
     *
     * @param {{body?: object}} input
     */
    async retry({ body } = {}) {
      const payload = isPlainObject(body) ? body : {}
      const project = globalProject(payload.projectId)
      if (project.error !== undefined) return project.error
      if (!nonEmptyString(payload.nodeId)) return staticError(400, 'invalid-arguments', 'nodeId 必填')
      const node = store.getNode(project.project.id, payload.nodeId)
      if (node === undefined) return staticError(404, 'unknown-node', '节点不存在')
      if (node.status !== 'blocked') return staticError(409, 'invalid-status', `节点状态 ${node.status} 不能重试`)
      const transitioned = await store.transition(project.project.id, node.id, {
        to: 'ready',
        event: 'unblock',
        expectedStatus: 'blocked',
      })
      if (transitioned.ok !== true) {
        return staticError(409, typeof transitioned.code === 'string' ? transitioned.code : 'retry-failed', '重试失败')
      }
      return ok({ node: transitioned.node })
    },

    /**
     * 影响门禁决策（P4-05）：approve → 分支解阻并 stale 重排；reject → 门禁取消。
     *
     * @param {{body?: object}} input
     */
    async gate({ body } = {}) {
      const payload = isPlainObject(body) ? body : {}
      const project = globalProject(payload.projectId)
      if (project.error !== undefined) return project.error
      if (!nonEmptyString(payload.gateId)) return staticError(400, 'invalid-arguments', 'gateId 必填')
      const action = payload.action
      if (action !== 'approve' && action !== 'reject') return staticError(400, 'invalid-action', '未知 gate action')
      const service = gateService ?? propagationService
      if (service === undefined || typeof service.decideGate !== 'function') {
        return staticError(503, 'gate-service-unavailable', '影响门禁服务不可用')
      }
      let result
      try {
        result = await service.decideGate({ projectId: project.project.id, gateId: payload.gateId, action, by: nonEmptyString(payload.by) ? payload.by : 'user' })
      } catch {
        return staticError(500, 'gate-action-failed', '影响门禁动作失败')
      }
      if (result === null || result === undefined || result.ok !== true) {
        const code = typeof result?.code === 'string' ? result.code : 'gate-action-failed'
        if (code === 'unknown-gate' || code === 'unknown-proposal') return staticError(404, code, '门禁/提议不存在')
        if (code === 'invalid-status') return staticError(409, code, '门禁状态已变化，请刷新')
        return staticError(500, code, '影响门禁动作失败')
      }
      const { ok: _ok, ...data } = result
      return ok(data)
    },

    /**
     * 提议决策（P4-03）：approve/reject/snooze。批准后的传播执行属 P4-04。
     *
     * @param {{body?: object}} input
     */
    async proposal({ body } = {}) {
      const payload = isPlainObject(body) ? body : {}
      if (proposalService === undefined) return staticError(503, 'proposal-service-unavailable', '提议服务不可用')
      const proposalId = nonEmptyString(payload.proposalId) ? payload.proposalId : ''
      if (proposalId === '') return staticError(400, 'invalid-arguments', 'proposalId 必填')
      const action = payload.action
      let result
      if (action === 'approve' || action === 'reject') {
        if (typeof proposalService.decide !== 'function') return staticError(503, 'proposal-service-unavailable', '提议服务不可用')
        result = await proposalService.decide({
          proposalId,
          action,
          by: nonEmptyString(payload.by) ? payload.by : 'user',
          reason: typeof payload.reason === 'string' ? payload.reason : '',
          ...(Number.isInteger(payload.expectedVersion) ? { expectedVersion: payload.expectedVersion } : {}),
        })
      } else if (action === 'snooze') {
        if (typeof proposalService.snooze !== 'function') return staticError(503, 'proposal-service-unavailable', '提议服务不可用')
        result = await proposalService.snooze({
          proposalId,
          by: nonEmptyString(payload.by) ? payload.by : 'user',
          ...(Number.isFinite(payload.until) ? { until: payload.until } : {}),
        })
      } else {
        return staticError(400, 'invalid-action', '未知 proposal action')
      }
      if (result === null || result === undefined || result.ok !== true) {
        const code = typeof result?.code === 'string' ? result.code : 'proposal-action-failed'
        if (code === 'unknown-proposal') return staticError(404, code, '提议不存在')
        if (code === 'stale-view') return staticError(409, code, '快照已过期，请刷新后重试')
        if (code === 'invalid-status') return staticError(409, code, '提议状态已变化，请刷新')
        return staticError(500, code, '提议动作失败')
      }
      // P4-04：批准后立即执行传播（幂等；人工门禁时返回 gateId）。
      if (action === 'approve' && propagationService !== undefined && typeof propagationService.execute === 'function') {
        let propagation
        try {
          propagation = await propagationService.execute({ proposalId })
        } catch {
          return staticError(500, 'propagation-failed', '影响传播执行失败')
        }
        if (propagation === null || propagation === undefined || propagation.ok !== true) {
          const code = typeof propagation?.code === 'string' ? propagation.code : 'propagation-failed'
          return staticError(500, code, '影响传播执行失败')
        }
        return ok({ proposal: propagation.proposal ?? result.proposal, propagation })
      }
      return ok({ proposal: result.proposal })
    },

    /**
     * 面板内文件预览（只读）：把聊天里点到的文件读成一页文本或一张图片。
     *
     * 存在理由：编排台是 `main` 一级面板，面板占用主列时宿主认为「没有在屏会话」，
     * `ctx.sidebarRight.openResource()` 会抛 `sidebarRight: no session surface is mounted`，
     * 聊天里的文件链接直接弹「无法打开文件」。客户端桥（`src/shared/file-link.js`）
     * 只接管这一条错误，转到这里读文件，不再依赖只对「有在屏会话」成立的右侧栏链路。
     *
     * 读取范围：项目工作区（`store.listProjects()` 的 cwd）+ 本次解析出的根；
     * 相对路径按 live 会话的工作区（`sessionId`）或 `cwd` 参数解析。
     * 文本按页截断（{@link FILE_PREVIEW_MAX_LINES}），图片上限 {@link FILE_PREVIEW_MAX_IMAGE_BYTES}。
     *
     * @param {{url?: URL}} input
     */
    async filePreview({ url } = {}) {
      const rawPath = url?.searchParams?.get('path') ?? ''
      if (!nonEmptyString(rawPath)) return staticError(400, 'invalid-arguments', 'path 必填')
      if (rawPath.includes('\0')) return staticError(400, 'invalid-path', '路径不合法')
      const base = previewBaseOf({
        sessionParam: url?.searchParams?.get('sessionId') ?? '',
        cwdParam: url?.searchParams?.get('cwd') ?? '',
        lookupWorkspace,
      })
      if (!isAbsolute(rawPath) && base === null) {
        return staticError(400, 'invalid-path', '相对路径需要工作区根（sessionId 或 cwd）')
      }
      const target = isAbsolute(rawPath) ? resolve(rawPath) : resolve(base, rawPath)
      const roots = previewRootsOf(store, base)
      if (!roots.some(root => isInsidePath(root, target))) {
        return staticError(403, 'path-not-allowed', '只能预览项目工作区里的文件')
      }
      let info
      try {
        info = await stat(target)
      } catch {
        return staticError(404, 'file-missing', '文件不存在')
      }
      if (!info.isFile()) return staticError(400, 'not-a-file', '不是文件（目录不能预览）')
      const requestedLine = Number.parseInt(url?.searchParams?.get('line') ?? '', 10)
      const line = Number.isSafeInteger(requestedLine) && requestedLine > 0 ? requestedLine : null
      try {
        const mime = imageMimeOf(target)
        if (mime !== null) {
          if (info.size > FILE_PREVIEW_MAX_IMAGE_BYTES) {
            return staticError(413, 'file-too-large', '图片超过 4 MiB，无法预览')
          }
          const buffer = await readFile(target)
          return ok({
            kind: 'image',
            path: rawPath,
            absolutePath: target,
            bytes: buffer.byteLength,
            mime,
            base64: buffer.toString('base64'),
          })
        }
        if (info.size > FILE_PREVIEW_MAX_BYTES) {
          return staticError(413, 'file-too-large', '文本超过 512 KiB，无法预览')
        }
        const text = await readFile(target, 'utf8')
        // NUL 字节 = 二进制（与宿主 workspaceFiles.read 同一判据）。
        if (text.includes('\u0000')) return staticError(415, 'not-text', '二进制文件无法预览')
        return ok({ kind: 'text', path: rawPath, absolutePath: target, bytes: info.size, ...previewPageOf(text, line) })
      } catch {
        return staticError(500, 'read-failed', '文件读取失败')
      }
    },

    /**
     * 第三层验收文档（只读）：按验收节点登记的 docPath/截图读取，不接受任意路径。
     *
     * @param {{url?: URL}} input
     */
    async acceptanceDoc({ url } = {}) {
      const projectId = url?.searchParams?.get('projectId') ?? ''
      const project = globalProject(projectId)
      if (project.error !== undefined) return project.error
      const reviewId = url?.searchParams?.get('reviewId') ?? ''
      if (!nonEmptyString(reviewId)) return staticError(400, 'invalid-arguments', 'reviewId 必填')
      const acceptanceDocs = acceptanceService ?? createAcceptanceService({ store })
      const result = await acceptanceDocs.docForReview({ projectId: project.project.id, reviewId })
      if (result.ok !== true) {
        const code = typeof result.code === 'string' ? result.code : 'acceptance-doc-unavailable'
        const status = code === 'unknown-review' || code === 'doc-missing' ? 404 : 400
        return staticError(status, code, typeof result.message === 'string' ? result.message : '验收文档不可用')
      }
      return ok(result.data)
    },

    /**
     * 执行引擎快照（P3-13）：项目 + 节点/边 + 执行态 + 统计，P3-14 的轮询入口。
     *
     * @param {{url?: URL}} input
     */
    async snapshot({ url } = {}) {
      const projectId = url?.searchParams?.get('projectId') ?? ''
      const project = globalProject(projectId)
      if (project.error !== undefined) return project.error
      if (engineService === undefined || typeof engineService.snapshot !== 'function') {
        return staticError(503, 'engine-unavailable', '执行引擎未装配')
      }
      const result = engineService.snapshot({ projectId: project.project.id })
      if (result === null || result === undefined || result.ok !== true) {
        return staticError(500, 'snapshot-failed', '执行引擎快照失败')
      }
      return ok(result.data)
    },

    /**
     * 执行引擎控制（P3-13）：start/pause/resume/stop/step/continue。
     * 人工动作必须来自驱动租约持有者，引擎层返回 `not-driver` 时映射为 403。
     *
     * @param {{sessionId?: string, body?: object}} input
     */
    async engine({ body } = {}) {
      const payload = isPlainObject(body) ? body : {}
      const project = globalProject(payload.projectId)
      if (project.error !== undefined) return project.error
      if (engineService === undefined || typeof engineService.start !== 'function') {
        return staticError(503, 'engine-unavailable', '执行引擎未装配')
      }
      const actions = Object.freeze(['start', 'pause', 'resume', 'stop', 'step', 'continue'])
      const action = payload.action
      if (!actions.includes(action) || typeof engineService[action] !== 'function') {
        return staticError(400, 'invalid-action', '未知 engine action')
      }
      const sessionId = nonEmptyString(payload.sessionId) ? payload.sessionId : undefined
      let result
      try {
        result = await engineService[action]({ projectId: project.project.id, sessionId })
      } catch {
        return staticError(500, 'internal-error', '执行引擎内部错误')
      }
      if (result === null || result === undefined || result.ok !== true) {
        const code = typeof result?.code === 'string' ? result.code : 'engine-action-failed'
        if (code === 'not-driver') return staticError(403, code, '人工动作只能由驱动会话发起')
        if (code === 'project-not-running') return staticError(409, code, '项目不在运行态')
        if (code === 'not-ready') return staticError(409, code, '项目计划尚未批准，不能启动引擎')
        return staticError(500, code, '执行引擎动作失败')
      }
      const { ok: _ok, ...data } = result
      return ok({ projectId: project.project.id, action, ...data })
    },

    /** @param {{sessionId?: string, body?: object}} input */
    async node({ body } = {}) {
      const payload = isPlainObject(body) ? body : {}
      const owned = globalProject(payload.projectId)
      if (owned.error !== undefined) return owned.error
      const projectId = owned.project.id

      if (payload.action === 'delete') {
        if (!nonEmptyString(payload.nodeId)) {
          return staticError(400, 'invalid-arguments', 'delete 需要 nodeId')
        }
        const result = await store.deleteNode(projectId, payload.nodeId, { cascade: payload.cascade === true })
        return result.ok ? ok({ removed: result.removed }) : storeError(400, result)
      }
      if (payload.action !== 'create' && payload.action !== 'update') {
        return staticError(400, 'invalid-action', '未知 action')
      }
      if (!isPlainObject(payload.node)) return staticError(400, 'invalid-arguments', 'node 必须是对象')
      // 会话绑定字段只能由节点会话服务写：普通节点写入口一律剥离（create 落 null，
      // update 保留原记录值），避免伪造 chat ids 绕过 startActivation/sandbox pin。
      const nodeInput = stripHostManagedFields(payload.node)

      let input
      if (payload.action === 'update') {
        if (!nonEmptyString(nodeInput.id)) {
          return staticError(400, 'invalid-arguments', 'update 需要 node.id')
        }
        const existing = store.getNode(projectId, nodeInput.id)
        if (existing === undefined) return staticError(404, 'unknown-node', '节点不存在')
        input = { ...existing, ...nodeInput, projectId }
      } else {
        const id = nonEmptyString(nodeInput.id)
          ? nodeInput.id
          : `node-${Date.now().toString(36)}-${uniqueSuffix()}`
        // create never upserts: a client-supplied id that already exists is a
        // conflict, not a silent overwrite of another node's record.
        if (store.getNode(projectId, id) !== undefined) {
          return staticError(409, 'duplicate-id', '节点 id 已存在')
        }
        input = { ...nodeInput, projectId, id }
      }
      const result = await store.putNode(input)
      return result.ok ? ok({ node: result.node }) : storeError(400, result)
    },

    /**
     * Open (creating when needed) the continuable node session.
     *
     * `sessionId` in the body is the authenticated driver; the project must be
     * owned by that live session's workspace. The service is the only creator:
     * this handler maps its error codes to static HTTP responses.
     *
     * @param {{sessionId?: string, body?: object}} input
     */
    async sessionOpen({ sessionId, body } = {}) {
      const auth = authorize(sessionId)
      if (auth.error !== undefined) return auth.error
      const payload = isPlainObject(body) ? body : {}
      const owned = ownedProject(payload.projectId, auth.workspace)
      if (owned.error !== undefined) return owned.error
      if (!nonEmptyString(payload.nodeId)) {
        return staticError(400, 'invalid-arguments', 'nodeId 必填')
      }
      // 视图优先：节点跑过就直接打开**执行会话**（同一个子智能体）。
      // 否则面板会另建一个只回 READY 的空会话：用户看到「1 秒完成」，而真正跑了 8 分钟
      // 的那个子智能体（工具调用/思考/输出全在那里）完全不可见。
      const preferred = preferredSessionOf(owned.project.id, payload.nodeId, sessionId)
      if (preferred !== null) return ok(preferred)

      if (typeof openSession !== 'function') {
        return staticError(500, 'session-service-unavailable', '节点会话服务不可用')
      }

      let result
      try {
        result = await openSession({
          driverSessionId: sessionId,
          projectId: owned.project.id,
          nodeId: payload.nodeId,
        })
      } catch {
        return staticError(500, 'internal-error', 'Lattice 服务内部错误')
      }
      if (result === null || result === undefined || result.ok !== true) {
        const code = typeof result?.code === 'string' && result.code !== '' ? result.code : 'activation-failed'
        const mapped = SESSION_ERRORS[code] ?? [500, '节点会话创建失败']
        return staticError(mapped[0], code, mapped[1])
      }
      return ok(result.data)
    },

    /**
     * Resolve (or lazily create) an ordinary conversation in the project's
     * workspace that can act as the node-session driver. The global hub calls
     * this when no on-screen session belongs to the project workspace.
     *
     * @param {{body?: object}} input
     */
    async sessionEnsure({ body } = {}) {
      const payload = isPlainObject(body) ? body : {}
      const found = globalProject(payload.projectId)
      if (found.error !== undefined) return found.error
      if (typeof ensureDriver !== 'function') {
        return staticError(500, 'driver-service-unavailable', '驱动会话服务不可用')
      }
      let result
      try {
        result = await ensureDriver(found.project.cwd)
      } catch {
        return staticError(500, 'internal-error', 'Lattice 服务内部错误')
      }
      if (result === null || result === undefined || result.ok !== true) {
        const code = typeof result?.code === 'string' && result.code !== '' ? result.code : 'driver-unavailable'
        const mapped = SESSION_ERRORS[code] ?? [503, 'driver-unavailable', '项目工作区暂时没有可用会话']
        return staticError(mapped[0], code, mapped[1])
      }
      return ok({ driverSessionId: result.sessionId })
    },
  }

  // P6-04：HTTP 写路由统一记录操作日志（source=http）；命令通道用下面 raw 表避免重复。
  const AUDITED_ROUTES = ['project', 'node', 'sessionOpen', 'sessionEnsure', 'planDraft', 'action', 'engine', 'proposal', 'gate', 'retry']
  const raw = {}
  for (const name of AUDITED_ROUTES) {
    if (typeof api[name] !== 'function') continue
    raw[name] = api[name]
    api[name] = async (input = {}) => {
      const response = await raw[name](input)
      let parsed
      try { parsed = await response.clone().json() } catch { parsed = null }
      const body = isPlainObject(input?.body) ? input.body : {}
      recordAudit({
        actor: actorOf(input?.sessionId),
        source: 'http',
        action: `${name}:${typeof body.action === 'string' ? body.action : 'invoke'}`,
        projectId: typeof body.projectId === 'string' ? body.projectId : null,
        detail: summarizeBody(body),
        result: { ok: parsed?.ok === true, code: typeof parsed?.code === 'string' ? parsed.code : undefined },
      })
      return response
    }
  }

  /**
   * 统一命令通道（写操作）：客户端 POST `/command` 发布命令，结果通过订阅连接的
   * `command-result` 事件回传（响应只回 accepted，避免依赖请求-响应语义）。
   * 无订阅者时把命令结果直接放进 HTTP 响应，作为降级路径。
   */
  api.command = async ({ sessionId, body } = {}) => {
    if (pubsub === undefined || pubsub === null || typeof pubsub.sendTo !== 'function') {
      return staticError(503, 'pubsub-unavailable', '命令通道不可用')
    }
    if (!isPlainObject(body)) return staticError(400, 'invalid-body', '请求体必须是 JSON 对象')
    const clientId = typeof body.clientId === 'string' && body.clientId !== '' ? body.clientId : ''
    const commandId = typeof body.commandId === 'string' && body.commandId !== '' ? body.commandId : ''
    if (clientId === '' || commandId === '') return staticError(400, 'invalid-arguments', 'clientId/commandId 必填')
    const type = typeof body.type === 'string' ? body.type : ''
    const dispatchTable = {
      project: raw.project ?? api.project,
      node: raw.node ?? api.node,
      sessionOpen: raw.sessionOpen ?? api.sessionOpen,
      sessionEnsure: raw.sessionEnsure ?? api.sessionEnsure,
      planDraft: raw.planDraft ?? api.planDraft,
      action: raw.action ?? api.action,
      engine: raw.engine ?? api.engine,
      proposal: raw.proposal ?? api.proposal,
      gate: raw.gate ?? api.gate,
      retry: raw.retry ?? api.retry,
      changeset: raw.changeset ?? api.changeset,
      audit: raw.audit ?? api.audit,
      evidence: raw.evidence ?? api.evidence,
    }
    const payload = isPlainObject(body.payload) ? body.payload : {}
    // 画布人工按钮：只记日志（不改变宿主状态）。
    if (type === 'ui-action') {
      recordAudit({
        actor: actorOf(sessionId),
        source: 'ui',
        action: `ui:${typeof payload.action === 'string' && payload.action !== '' ? payload.action : 'unknown'}`,
        projectId: typeof payload.projectId === 'string' ? payload.projectId : null,
        target: isPlainObject(payload.target) ? payload.target : null,
        detail: isPlainObject(payload.detail) ? payload.detail : null,
        result: { ok: true },
      })
      return ok({ commandId, recorded: true })
    }
    const handler = dispatchTable[type]
    if (typeof handler !== 'function') return staticError(400, 'invalid-command', `未知命令类型：${type}`)
    let response
    try {
      response = await handler({ sessionId, body: payload })
    } catch {
      return staticError(500, 'internal-error', 'Lattice 服务内部错误')
    }
    let result
    try {
      result = await response.json()
    } catch {
      result = { ok: false, code: 'invalid-response', message: '命令结果不可解析' }
    }
    recordAudit({
      actor: actorOf(sessionId),
      source: 'command',
      action: `command:${type}:${typeof payload.action === 'string' ? payload.action : 'invoke'}`,
      projectId: typeof payload.projectId === 'string' ? payload.projectId : null,
      detail: summarizeBody(payload),
      result: { ok: result?.ok === true, code: typeof result?.code === 'string' ? result.code : undefined },
    })
    const delivered = pubsub.sendTo(clientId, { type: 'command-result', commandId, result })
    return ok({ commandId, delivered, ...(delivered ? {} : { result }) })
  }

  /**
   * SSE 订阅（读通道）：连接建立即推送 `hello` + `projects`（+ 指定项目 `state`），
   * 之后由 store 写操作触发的 `project-dirty` / `projects-dirty` 合并重建快照后推送。
   * 15s 心跳；客户端断开（request.signal abort 或流 cancel）时清理订阅。
   */
  api.subscribe = async ({ sessionId, url, request } = {}) => {
    if (pubsub === undefined || pubsub === null || typeof pubsub.attach !== 'function') {
      return staticError(503, 'pubsub-unavailable', '订阅通道不可用')
    }
    const clientId = url?.searchParams?.get('clientId') ?? ''
    if (clientId === '') return staticError(400, 'invalid-arguments', 'clientId 必填')
    const projectId = url?.searchParams?.get('projectId') ?? ''
    const encoder = new TextEncoder()
    let closed = false
    let heartbeat = null
    let projectTimer = null
    let projectsTimer = null
    let attachment = null
    const stream = new ReadableStream({
      start(controller) {
        const enqueue = (event) => {
          if (closed) return
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
          } catch {
            cleanup()
          }
        }
        const pushState = async (targetProjectId) => {
          if (closed) return
          const built = await statePayload(targetProjectId, sessionId)
          if (built.error !== undefined || closed) return
          enqueue({ type: 'state', projectId: targetProjectId, ...built.data })
        }
        const pushProjects = () => {
          if (closed) return
          enqueue({ type: 'projects', ...projectsPayload() })
        }
        const scheduleState = (targetProjectId) => {
          if (closed) return
          if (projectTimer !== null) clearTimeout(projectTimer)
          projectTimer = setTimeout(() => {
            projectTimer = null
            void pushState(targetProjectId)
          }, 120)
        }
        const send = (event) => {
          if (closed) return
          if (event?.type === 'project-dirty') {
            scheduleState(typeof event.projectId === 'string' && event.projectId !== '' ? event.projectId : projectId)
            return
          }
          if (event?.type === 'projects-dirty') {
            if (projectsTimer !== null) clearTimeout(projectsTimer)
            projectsTimer = setTimeout(() => {
              projectsTimer = null
              pushProjects()
            }, 120)
            return
          }
          enqueue(event)
        }
        attachment = pubsub.attach({ clientId, projectId, send })
        if (attachment === null) {
          closed = true
          try { controller.close() } catch { /* 已关闭 */ }
          return
        }
        const cleanup = () => {
          if (closed) return
          closed = true
          if (heartbeat !== null) clearInterval(heartbeat)
          if (projectTimer !== null) clearTimeout(projectTimer)
          if (projectsTimer !== null) clearTimeout(projectsTimer)
          attachment.detach()
          try { controller.close() } catch { /* 已关闭 */ }
        }
        if (request !== null && request !== undefined && typeof request.signal?.addEventListener === 'function') {
          if (request.signal.aborted) {
            cleanup()
            return
          }
          request.signal.addEventListener('abort', cleanup, { once: true })
        }
        enqueue({ type: 'hello', clientId })
        pushProjects()
        if (projectId !== '') void pushState(projectId)
        heartbeat = setInterval(() => enqueue({ type: 'ping', at: Date.now() }), 15000)
      },
      cancel() {
        closed = true
        if (heartbeat !== null) clearInterval(heartbeat)
        if (projectTimer !== null) clearTimeout(projectTimer)
        if (projectsTimer !== null) clearTimeout(projectsTimer)
        // 流被取消（未走 abort）时也要摘订阅，避免 hub 里留死连接。
        if (attachment !== null) attachment.detach()
      },
    })
    return new Response(stream, {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      },
    })
  }

  return api
}

/**
 * Read one JSON object body with our own 64 KiB gate. Returns `{ body }` or
 * `{ error }` (already a static Response).
 */
async function readJsonBody(request, maxBytes = MAX_BODY_BYTES) {
  let text
  try {
    text = await request.text()
  } catch {
    return { error: staticError(400, 'invalid-body', '请求体不可读') }
  }
  const bytes = new TextEncoder().encode(text).length
  if (bytes > maxBytes) return { error: staticError(413, 'body-too-large', '请求体过大') }
  if (text.trim() === '') return { error: staticError(400, 'invalid-body', '请求体必须是 JSON 对象') }
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return { error: staticError(400, 'invalid-body', '请求体必须是 JSON 对象') }
  }
  if (!isPlainObject(body)) return { error: staticError(400, 'invalid-body', '请求体必须是 JSON 对象') }
  return { body }
}

async function dispatch(handler, request, { withBody, maxBodyBytes = MAX_BODY_BYTES }) {
  try {
    const url = new URL(request.url)
    if (!withBody) return await handler({ sessionId: url.searchParams.get('sessionId') ?? undefined, url, request })
    const parsed = await readJsonBody(request, maxBodyBytes)
    if (parsed.error !== undefined) return parsed.error
    return await handler({ sessionId: parsed.body.sessionId, body: parsed.body, url, request })
  } catch {
    // Carrier/handler failure: answer with a static body, never the exception.
    return staticError(500, 'internal-error', 'Lattice 服务内部错误')
  }
}

/**
 * Register the exact routes on the official `connection.fetch` channel.
 *
 * @param {{fetch?: {register?: Function}}} connection the host connection service
 * @param {object} handlers result of {@link makeRouteHandlers}
 * @param {{log?: (message: string) => void}} [options] optional warn sink
 * @returns {() => void} idempotent disposer (each registration also binds to
 *   the reading fiber through the host's own `owner.effect`)
 */
export function registerChannelRoutes(connection, handlers, options = {}) {
  const register = connection?.fetch?.register
  if (typeof register !== 'function') {
    throw new TypeError('registerChannelRoutes requires ctx.connection.fetch.register')
  }
  const disposers = []
  const registerRoute = (path, methods, handlerName, bodyLimit = MAX_BODY_BYTES) => {
    const handler = handlers[handlerName]
    if (typeof handler !== 'function') {
      options.log?.(`[orchestrator] connection.fetch 路由 ${path} 缺少 handler ${handlerName}`)
      return false
    }
    const route = {
      path,
      methods,
      requestBody: 'buffered',
      fetch: (request) => dispatch(handler, request, {
        withBody: handlerName !== 'state' && handlerName !== 'projects' && handlerName !== 'snapshot' && handlerName !== 'impact' && handlerName !== 'subscribe' && handlerName !== 'acceptanceDoc' && handlerName !== 'filePreview',
        maxBodyBytes: bodyLimit,
      }),
    }
    try {
      disposers.push(register(route))
      return true
    } catch (error) {
      options.log?.(`[orchestrator] connection.fetch 路由 ${path} 注册失败（${error instanceof Error ? error.name : 'unknown'}）`)
      return false
    }
  }

  const routeSpecs = [
    ['/api/orchestrator/projects', ['GET'], 'projects'],
    ['/api/orchestrator/state', ['GET'], 'state'],
    ['/api/orchestrator/project', ['POST'], 'project'],
    ['/api/orchestrator/node', ['POST'], 'node'],
    ['/api/orchestrator/session/open', ['POST'], 'sessionOpen'],
    ['/api/orchestrator/session/ensure', ['POST'], 'sessionEnsure'],
    ['/api/orchestrator/plan/draft', ['POST'], 'planDraft', PLAN_DRAFT_BODY_BYTES],
    ['/api/orchestrator/action', ['POST'], 'action'],
    ['/api/orchestrator/snapshot', ['GET'], 'snapshot'],
    ['/api/orchestrator/acceptance', ['GET'], 'acceptanceDoc'],
    ['/api/orchestrator/file', ['GET'], 'filePreview'],
    ['/api/orchestrator/engine', ['POST'], 'engine'],
    ['/api/orchestrator/impact', ['GET'], 'impact'],
    ['/api/orchestrator/proposal', ['POST'], 'proposal'],
    ['/api/orchestrator/gate', ['POST'], 'gate'],
    ['/api/orchestrator/retry', ['POST'], 'retry'],
    ['/api/orchestrator/changeset', ['POST'], 'changeset'],
    ['/api/orchestrator/audit', ['POST'], 'audit'],
    ['/api/orchestrator/evidence', ['POST'], 'evidence'],
    ['/api/orchestrator/subscribe', ['GET'], 'subscribe'],
    ['/api/orchestrator/command', ['POST'], 'command'],
  ]
  const registered = routeSpecs
    .filter(([path, methods, handlerName, bodyLimit]) => registerRoute(path, methods, handlerName, bodyLimit))
    .length

  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    for (const disposable of disposers.splice(0)) {
      try {
        const result = disposable?.()
        if (result !== null && result !== undefined && typeof result.then === 'function') result.catch(() => {})
      } catch {
        // Teardown must never block the fiber unload.
      }
    }
  }
  if (registered !== routeSpecs.length) {
    options.log?.(`[orchestrator] connection.fetch 只注册成功 ${registered}/${routeSpecs.length} 条路由`)
  }
  return dispose
}
