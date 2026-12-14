/**
 * 第三层验收的宿主服务：创建验收 review 子节点、回写任务、读取验收文档。
 *
 * 与 `engine/acceptance-review.js` 的分工：
 *   - `acceptance-review.js`：纯逻辑（核对项、prompt、文档/claim 校验）；
 *   - 本文件：接 store 的落地（验收节点、任务 acceptanceStatus、打回、证据、通知）。
 *
 * 生命周期：
 *   两层机器验收通过 → `openForTask` 在任务下创建 `kind=review` 子节点
 *   → 子节点走普通 attempt（独立会话、主工作区执行、只写验收文档目录）
 *   → `completeReview` 校验通过/打回 → 打回时任务 done→stale，调度器自动重跑。
 */
import { mkdir, readFile, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  ACCEPTANCE_ROOT,
  acceptanceDocPathOf,
  buildAcceptanceReviewNode,
  validateAcceptanceReport,
} from './engine/acceptance-review.js'
import { makeEvidence } from './engine/evidence.js'
import { sha256 } from './engine/tree-version.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''
const posix = (value) => String(value).split(sep).join('/')
const ACTIVE_REVIEW_STATUSES = new Set(['ready', 'queued', 'running', 'verifying'])

/** 截图/文档读取上限：防止一次详情请求把宿主内存打满。 */
export const ACCEPTANCE_DOC_MAX_BYTES = 256 * 1024
export const ACCEPTANCE_IMAGE_MAX_BYTES = 4 * 1024 * 1024
export const ACCEPTANCE_IMAGE_TOTAL_MAX_BYTES = 8 * 1024 * 1024
export const ACCEPTANCE_IMAGE_MAX_COUNT = 6

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store
 * @param {{record: Function}} [deps.audit] 审计
 * @param {{notify: Function}} [deps.notifications] 通知
 * @param {() => number} [deps.now]
 */
export function createAcceptanceService({ store, audit, notifications, now = Date.now } = {}) {
  if (store === null || typeof store !== 'object' || typeof store.getNode !== 'function' || typeof store.listNodes !== 'function') {
    throw new TypeError('createAcceptanceService({ store }) requires the opened store')
  }
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())
  /** 同任务开验收的单飞：attempt/merge/sweep 可能同时到达，避免重复建子节点。 */
  const opening = new Map()
  /** 同一验收节点的结论落盘单飞：sweep 与 attempt 可能同时补写，避免重复写证据/任务。 */
  const completing = new Map()
  const recordAudit = async (input) => {
    if (audit === null || audit === undefined || typeof audit.record !== 'function') return
    try { await audit.record(input) } catch { /* ignore */ }
  }
  const notify = async (input) => {
    if (notifications === null || notifications === undefined || typeof notifications.notify !== 'function') return
    try { await notifications.notify(input) } catch { /* ignore */ }
  }

  /** 验收子节点（同一任务的全部轮次）。 */
  const reviewsOf = (projectId, taskId) => store.listNodes(projectId)
    .filter((node) => node.acceptanceOf === taskId)
    .sort((a, b) => (a.acceptanceRound ?? 0) - (b.acceptanceRound ?? 0))

  /** 机器验收摘要（写进验收子节点，评审 prompt/详情可复用）。 */
  function machineOf({ attemptId, nodeVersion, treeVersion, files, deleted, checks, integration, layers }) {
    return {
      attemptId: nonEmpty(attemptId) ? String(attemptId) : null,
      nodeVersion: Number.isInteger(nodeVersion) ? nodeVersion : null,
      treeVersion: Number.isInteger(treeVersion) ? treeVersion : null,
      files: Array.isArray(files) ? files.filter(nonEmpty).slice(0, 200) : [],
      deleted: Array.isArray(deleted) ? deleted.filter(nonEmpty).slice(0, 200) : [],
      checks: (Array.isArray(checks) ? checks : []).filter(isRecord).map((check) => ({
        id: String(check.id ?? check.name ?? ''),
        ok: check.ok === true,
        exitCode: Number.isInteger(check.exitCode) ? check.exitCode : null,
        message: typeof check.message === 'string' ? check.message.slice(0, 500) : '',
      })).filter((check) => check.id !== '').slice(0, 80),
      integration: (Array.isArray(integration) ? integration : []).filter(isRecord).map((check) => ({
        id: String(check.id ?? check.name ?? ''),
        ok: check.ok === true,
        exitCode: Number.isInteger(check.exitCode) ? check.exitCode : null,
        message: typeof check.message === 'string' ? check.message.slice(0, 500) : '',
      })).filter((check) => check.id !== '').slice(0, 80),
      layers: (Array.isArray(layers) ? layers : []).filter((layer) => layer === 'attempt' || layer === 'merge').slice(0, 4),
    }
  }

  /**
   * 两层机器验收通过后调用：给任务挂第 N 轮验收子节点。
   *
   * @param {{project: object, task: object, machine?: object}} input
   * @returns {Promise<{ok: boolean, code?: string, message?: string, reviewId?: string, round?: number, skipped?: string}>}
   */
  async function openForTask(input = {}) {
    const project = input?.project
    const taskId = taskKeyOf(input?.task)
    if (taskId === null) return openForTaskInner(input)
    if (opening.has(taskId)) return opening.get(taskId)
    const running = openForTaskInner(input)
    opening.set(taskId, running)
    try {
      return await running
    } finally {
      opening.delete(taskId)
    }
  }

  async function openForTaskInner({ project, task, machine = null } = {}) {
    if (!isRecord(project) || !nonEmpty(project.id)) return { ok: false, code: 'invalid-project', message: 'project 必填' }
    if (!isRecord(task) || !nonEmpty(task.id)) return { ok: false, code: 'invalid-node', message: 'task 必填' }
    if (task.kind !== 'task' || task.system === true) return { ok: true, skipped: 'not-task' }
    // 任务只有 done 后才做第三层验收；打回重跑期间不重复开评审。
    const currentTask = store.getNode(project.id, task.id) ?? task
    if (currentTask.status !== 'done') return { ok: true, skipped: 'task-not-done' }
    task = currentTask
    const existing = reviewsOf(project.id, task.id)
    const active = existing.find((review) => ACTIVE_REVIEW_STATUSES.has(review.status))
    if (active !== undefined) return { ok: true, skipped: 'active-review', reviewId: active.id, round: active.acceptanceRound }
    // 评审节点自身耗尽/受阻（文档反复不合法等）时不要自动开下一轮：等人工重试评审节点。
    const latest = existing.length > 0 ? existing[existing.length - 1] : null
    if (latest !== null && ['awaiting-human', 'blocked', 'failed'].includes(latest.status)) {
      return { ok: true, skipped: 'review-needs-human', reviewId: latest.id, round: latest.acceptanceRound }
    }
    // 评审节点已 done、但 acceptanceVerdict 还没落盘：completeReview 正在写证据/回写任务。
    // 这是完成窗口，不是“上一轮已结束”，此时再开一轮会产生同一 attempt 的两份通过报告。
    const latestTargetsCurrentAttempt = latest === null
      || !nonEmpty(latest.acceptanceTargetAttemptId)
      || latest.acceptanceTargetAttemptId === task.lastAttemptId
    if (latest !== null && latest.status === 'done' && latestTargetsCurrentAttempt
      && (latest.acceptanceVerdict === null || latest.acceptanceVerdict === undefined)) {
      return { ok: true, skipped: 'review-completing', reviewId: latest.id, round: latest.acceptanceRound }
    }
    // 已经通过或本 attempt 已有一轮通过的评审：不重复创建。
    if (task.acceptanceStatus === 'passed') return { ok: true, skipped: 'already-passed' }

    const round = existing.reduce((max, review) => Math.max(max, Number.isInteger(review.acceptanceRound) ? review.acceptanceRound : 0), 0) + 1
    const built = buildAcceptanceReviewNode({ project, task, round, machine })
    const reviewId = built.node.id
    // 预建验收文档/截图目录：评审 worker 只写文件，不应因父目录不存在而反复失败。
    if (typeof project.cwd === 'string' && project.cwd !== '') {
      const docDir = built.docPath.slice(0, built.docPath.lastIndexOf('/'))
      await mkdir(join(project.cwd, docDir), { recursive: true }).catch(() => undefined)
      await mkdir(join(project.cwd, built.shotsDir), { recursive: true }).catch(() => undefined)
    }
    // 先把任务标成 pending，避免「任务已 done、验收节点还没建」的窗口被项目完成判定放过。
    const taskMarked = await store.putNode({
      ...task,
      acceptanceStatus: 'pending',
      acceptanceRound: round,
      acceptanceReviewId: reviewId,
      acceptanceFeedback: null,
    })
    if (taskMarked.ok !== true) return { ok: false, code: taskMarked.code ?? 'task-update-failed', message: taskMarked.message ?? '任务验收状态写入失败' }

    const created = await store.putNode(built.node)
    if (created.ok !== true) return { ok: false, code: created.code ?? 'review-create-failed', message: created.message ?? '验收节点创建失败' }
    await recordAudit({
      actor: { kind: 'engine', id: 'acceptance-service' },
      action: 'acceptance:opened',
      source: 'engine',
      projectId: project.id,
      target: { kind: 'node', nodeId: reviewId },
      detail: { taskId: task.id, round, docPath: built.docPath, checklist: built.node.acceptanceChecklist.length },
    })
    return { ok: true, reviewId, round, docPath: built.docPath }
  }

  /** 评审节点 done 后调用：校验结论并写回任务；reject 时打回任务。 */
  async function completeReview(input = {}) {
    const reviewId = typeof input?.reviewId === 'string' ? input.reviewId : ''
    if (reviewId === '') return completeReviewInner(input)
    if (completing.has(reviewId)) return completing.get(reviewId)
    const running = completeReviewInner(input)
    completing.set(reviewId, running)
    try {
      return await running
    } finally {
      completing.delete(reviewId)
    }
  }

  async function completeReviewInner({ projectId, reviewId, claim } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return { ok: false, code: 'unknown-project', message: '项目不存在' }
    const review = store.getNode(projectId, reviewId)
    if (review === undefined) return { ok: false, code: 'unknown-node', message: '验收节点不存在' }
    if (!nonEmpty(review.acceptanceOf)) return { ok: false, code: 'not-acceptance-review', message: '不是验收子节点' }
    const taskId = review.acceptanceOf
    let task = store.getNode(projectId, taskId)
    if (task === undefined) return { ok: false, code: 'unknown-task', message: '被验收任务不存在' }
    // 目标 attempt 已经变化（任务被漂移/其它 attempt 重跑）：本轮结论作历史，不写回。
    // 先判目标再校验文档：目标已变的旧评审不应该因为文档缺失把评审节点卡住。
    const targetChanged = task.status !== 'done'
      || (nonEmpty(review.acceptanceTargetAttemptId) && task.lastAttemptId !== review.acceptanceTargetAttemptId)
    if (targetChanged) {
      await store.putNode({
        ...review,
        acceptanceVerdict: null,
        acceptanceIssues: ['目标任务的 attempt/状态已变化，本轮验收结论作废'],
        acceptanceReviewedAt: timestamp(),
      })
      await recordAudit({
        actor: { kind: 'engine', id: 'acceptance-service' },
        action: 'acceptance:superseded',
        source: 'engine',
        projectId,
        target: { kind: 'node', nodeId: reviewId },
        detail: { taskId, expectedAttemptId: review.acceptanceTargetAttemptId ?? null, actualAttemptId: task.lastAttemptId ?? null },
      })
      return { ok: true, verdict: 'superseded', reviewId, taskId }
    }

    const validated = await validateAcceptanceReport({ review, claim, cwd: project.cwd })
    if (validated.ok !== true) return validated
    // 文档校验期间任务可能被漂移/重跑；写回前再对一次目标 attempt，避免把旧结论贴到新任务上。
    const currentTask = store.getNode(projectId, taskId)
    if (currentTask === undefined) return { ok: false, code: 'unknown-task', message: '被验收任务不存在' }
    task = currentTask
    if (task.status !== 'done'
      || (nonEmpty(review.acceptanceTargetAttemptId) && task.lastAttemptId !== review.acceptanceTargetAttemptId)) {
      return { ok: true, verdict: 'superseded', reviewId, taskId }
    }
    await recordAcceptanceEvidence({ project, review, validated })
    const reviewedAt = timestamp()
    const reviewWritten = await store.putNode({
      ...review,
      acceptanceVerdict: validated.verdict,
      acceptanceDocPath: validated.docPath,
      acceptanceScreenshots: validated.screenshots.map((item) => item.path),
      acceptanceIssues: validated.issues,
      acceptanceResults: validated.checklist,
      acceptanceReviewedAt: reviewedAt,
    })
    if (reviewWritten.ok !== true) return { ok: false, code: reviewWritten.code ?? 'review-update-failed', message: reviewWritten.message ?? '验收结论写入失败' }

    if (validated.verdict === 'pass') {
      const taskWritten = await store.putNode({
        ...task,
        acceptanceStatus: 'passed',
        acceptanceRound: review.acceptanceRound ?? task.acceptanceRound ?? null,
        acceptanceReviewId: review.id,
        acceptanceFeedback: null,
      })
      if (taskWritten.ok !== true) return { ok: false, code: taskWritten.code ?? 'task-update-failed', message: taskWritten.message ?? '任务验收状态写入失败' }
      await recordAudit({
        actor: { kind: 'engine', id: 'acceptance-service' },
        action: 'acceptance:passed',
        source: 'engine',
        projectId,
        target: { kind: 'node', nodeId: taskId },
        detail: { reviewId: review.id, round: review.acceptanceRound ?? null, docPath: validated.docPath },
      })
      return { ok: true, verdict: 'pass', reviewId: review.id, taskId, docPath: validated.docPath }
    }

    // reject：保留评审节点（历史轮次），把任务打回 stale，调度器会用同一 worker 会话重跑。
    const feedback = {
      reviewId: review.id,
      round: review.acceptanceRound ?? null,
      docPath: validated.docPath,
      summary: String(claim?.summary ?? '').slice(0, 4000),
      issues: validated.issues,
      checklist: validated.checklist,
      at: reviewedAt,
    }
    const taskWritten = await store.putNode({
      ...task,
      acceptanceStatus: 'rejected',
      acceptanceRound: review.acceptanceRound ?? task.acceptanceRound ?? null,
      acceptanceReviewId: review.id,
      acceptanceFeedback: feedback,
    })
    if (taskWritten.ok !== true) return { ok: false, code: taskWritten.code ?? 'task-update-failed', message: taskWritten.message ?? '任务验收反馈写入失败' }
    const reopened = await store.transition(projectId, taskId, {
      to: 'stale',
      event: 'stale',
      reason: {
        code: 'acceptance-rejected',
        message: `第 ${String(review.acceptanceRound ?? '?')} 轮验收未通过：${validated.issues.slice(0, 2).join('；')}`,
      },
    })
    if (reopened.ok !== true) return { ok: false, code: reopened.code ?? 'reopen-failed', message: reopened.message ?? '任务打回失败' }
    await notify({
      projectId,
      nodeId: taskId,
      kind: 'node-rework',
      dedupeKey: `acceptance:${taskId}:${String(review.acceptanceRound ?? '?')}`,
      message: `任务「${String(task.name ?? taskId)}」第 ${String(review.acceptanceRound ?? '?')} 轮验收未通过，已打回同一 worker 会话继续完善。验收文档：${validated.docPath}`,
    })
    await recordAudit({
      actor: { kind: 'engine', id: 'acceptance-service' },
      action: 'acceptance:rejected',
      source: 'engine',
      projectId,
      target: { kind: 'node', nodeId: taskId },
      detail: { reviewId: review.id, round: review.acceptanceRound ?? null, docPath: validated.docPath, issues: validated.issues.slice(0, 10) },
    })
    return { ok: true, verdict: 'reject', reviewId: review.id, taskId, docPath: validated.docPath, reopened: true }
  }

  /** 把验收文档/截图作为证据追加进证据链（失败不阻塞验收结论）。 */
  async function recordAcceptanceEvidence({ project, review, validated }) {
    if (typeof store.putEvidence !== 'function') return
    const base = {
      projectId: project.id,
      nodeId: review.id,
      attemptId: review.lastAttemptId ?? undefined,
      producer: { kind: 'agent', sessionId: review.chatSessionId ?? null, label: '验收评审员' },
      nodeVersion: Number.isInteger(review.version) ? review.version : null,
      treeVersion: Number.isInteger(project.planVersion) ? project.planVersion : null,
      acceptanceIds: (review.acceptanceChecklist ?? []).map((item) => item.id),
    }
    try {
      const doc = makeEvidence({
        ...base,
        evidenceId: `ev-acc-${String(review.id).replace(/[^A-Za-z0-9._-]/g, '_')}-doc`,
        kind: 'doc',
        content: validated.doc,
        path: validated.docPath,
        mime: 'text/markdown',
        status: 'valid',
      })
      await store.putEvidence(doc)
      for (const shot of validated.screenshots) {
        const buffer = await readFile(join(project.cwd, shot.path))
        const evidence = makeEvidence({
          ...base,
          evidenceId: `ev-acc-${String(review.id).replace(/[^A-Za-z0-9._-]/g, '_')}-${sha256(buffer).slice(0, 12)}`,
          kind: 'screenshot',
          contentHash: sha256(buffer),
          size: buffer.byteLength,
          path: shot.path,
          mime: mimeOf(shot.path),
          status: 'valid',
        })
        await store.putEvidence(evidence)
      }
    } catch {
      // 证据写失败不影响任务验收结论；审计仍记录 docPath。
    }
  }

  /** 启动/恢复补偿：done+pending 但还没有激活评审的任务，补开一轮。 */
  async function sweepProject({ projectId } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return { ok: false, code: 'unknown-project' }
    const opened = []
    for (const task of store.listNodes(projectId)) {
      if (task.kind !== 'task' || task.system === true) continue
      if (task.status !== 'done' || task.acceptanceStatus !== 'pending') continue
      const existing = reviewsOf(projectId, task.id)
      if (existing.some((review) => ACTIVE_REVIEW_STATUSES.has(review.status))) continue
      // 恢复窗口：验收节点已完成但任务状态还没回写（进程在 completeReview 中间退出）。
      const latest = existing.length > 0 ? existing[existing.length - 1] : null
      const latestTargetsCurrentAttempt = latest === null
        || !nonEmpty(latest.acceptanceTargetAttemptId)
        || latest.acceptanceTargetAttemptId === task.lastAttemptId
      const attempts = typeof store.listAttempts === 'function' ? store.listAttempts(projectId, task.id) : []
      const last = attempts.slice().sort((a, b) => (b.attemptNo ?? 0) - (a.attemptNo ?? 0))[0]
      if (latest !== null && latest.status === 'done' && latestTargetsCurrentAttempt) {
        if (latest.acceptanceVerdict === 'pass') {
          await store.putNode({
            ...task,
            acceptanceStatus: 'passed',
            acceptanceRound: latest.acceptanceRound ?? task.acceptanceRound ?? null,
            acceptanceReviewId: latest.id,
            acceptanceFeedback: null,
          })
          continue
        }
        if (latest.acceptanceVerdict === 'reject') {
          const feedback = {
            reviewId: latest.id,
            round: latest.acceptanceRound ?? null,
            docPath: latest.acceptanceDocPath ?? null,
            summary: '',
            issues: Array.isArray(latest.acceptanceIssues) ? latest.acceptanceIssues : [],
            checklist: Array.isArray(latest.acceptanceResults) ? latest.acceptanceResults : [],
            at: latest.acceptanceReviewedAt ?? timestamp(),
          }
          await store.putNode({
            ...task,
            acceptanceStatus: 'rejected',
            acceptanceRound: latest.acceptanceRound ?? task.acceptanceRound ?? null,
            acceptanceReviewId: latest.id,
            acceptanceFeedback: feedback,
          })
          await store.transition(projectId, task.id, {
            to: 'stale',
            event: 'stale',
            reason: {
              code: 'acceptance-rejected',
              message: `第 ${String(latest.acceptanceRound ?? '?')} 轮验收未通过：${feedback.issues.slice(0, 2).join('；')}`,
            },
          })
          continue
        }
        // done 但结论未落盘：优先当作 completeReview 正在收尾；若进程已重启，
        // 用评审 attempt 的 claim 重放一次结论（单飞，不会与在途 completeReview 双写）。
        const reviewAttempt = typeof store.listAttempts === 'function'
          ? store.listAttempts(projectId, latest.id).sort((a, b) => (b.attemptNo ?? 0) - (a.attemptNo ?? 0))[0]
          : undefined
        const claim = isRecord(reviewAttempt?.claim) ? reviewAttempt.claim : reviewAttempt?.result
        if (isRecord(claim)) {
          await completeReview({ projectId, reviewId: latest.id, claim })
        }
        continue
      }
      const machine = machineOf({
        attemptId: task.lastAttemptId ?? last?.attemptId,
        nodeVersion: task.version,
        treeVersion: project.planVersion,
        files: Array.isArray(last?.evidence?.files) ? last.evidence.files : [],
        deleted: Array.isArray(last?.evidence?.deleted) ? last.evidence.deleted : [],
        checks: Array.isArray(last?.evidence?.checks) ? last.evidence.checks : [],
        layers: ['attempt'],
      })
      const result = await openForTask({ project, task: store.getNode(projectId, task.id) ?? task, machine })
      if (result.ok === true && result.skipped === undefined && nonEmpty(result.reviewId)) {
        opened.push({ taskId: task.id, reviewId: result.reviewId })
      }
    }
    return { ok: true, opened }
  }

  /**
   * 详情读取：只按验收节点的登记路径读文档/截图（不接受任意路径）。
   *
   * @param {{projectId: string, reviewId: string}} input
   */
  async function docForReview({ projectId, reviewId } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return { ok: false, code: 'unknown-project', message: '项目不存在' }
    const review = store.getNode(projectId, reviewId)
    if (review === undefined || !nonEmpty(review.acceptanceOf)) return { ok: false, code: 'unknown-review', message: '验收节点不存在' }
    const docPath = nonEmpty(review.acceptanceDocPath) ? review.acceptanceDocPath : acceptanceDocPathOf(review.acceptanceOf, review.acceptanceRound ?? 1)
    if (!isAcceptancePath(project.cwd, docPath)) return { ok: false, code: 'invalid-path', message: '验收文档路径不合法' }
    let doc = ''
    let docSize = 0
    try {
      const info = await stat(join(project.cwd, docPath))
      docSize = info.size
      if (!info.isFile() || docSize > ACCEPTANCE_DOC_MAX_BYTES) {
        return { ok: false, code: 'doc-too-large', message: '验收文档不存在或过大' }
      }
      doc = await readFile(join(project.cwd, docPath), 'utf8')
    } catch {
      return { ok: false, code: 'doc-missing', message: '验收文档尚未生成' }
    }
    const screenshots = []
    let total = 0
    for (const relativePath of (Array.isArray(review.acceptanceScreenshots) ? review.acceptanceScreenshots : []).slice(0, ACCEPTANCE_IMAGE_MAX_COUNT)) {
      if (!isAcceptancePath(project.cwd, relativePath) || !/\.(png|jpe?g|webp|gif)$/i.test(relativePath)) continue
      try {
        const buffer = await readFile(join(project.cwd, relativePath))
        if (buffer.byteLength > ACCEPTANCE_IMAGE_MAX_BYTES) continue
        total += buffer.byteLength
        if (total > ACCEPTANCE_IMAGE_TOTAL_MAX_BYTES) break
        screenshots.push({ path: relativePath, mime: mimeOf(relativePath), size: buffer.byteLength, base64: buffer.toString('base64') })
      } catch {
        // 单张截图缺失不阻塞文档查看
      }
    }
    return {
      ok: true,
      data: {
        reviewId: review.id,
        taskId: review.acceptanceOf,
        round: review.acceptanceRound ?? null,
        verdict: review.acceptanceVerdict ?? null,
        docPath,
        doc,
        docSize,
        checklist: Array.isArray(review.acceptanceChecklist) ? review.acceptanceChecklist : [],
        results: Array.isArray(review.acceptanceResults) ? review.acceptanceResults : [],
        issues: Array.isArray(review.acceptanceIssues) ? review.acceptanceIssues : [],
        screenshots,
      },
    }
  }

  return { openForTask, completeReview, sweepProject, docForReview, reviewsOf }
}

function taskKeyOf(task) {
  if (task === null || typeof task !== 'object' || typeof task.id !== 'string' || task.id === '') return null
  if (task.kind !== 'task') return null
  return `${String(task.projectId ?? '')}/${task.id}`
}

/** 相对路径必须落在项目 `.orchestrator/acceptance/` 下，且不能逃出项目。 */
function isAcceptancePath(cwd, relativePath) {
  if (typeof cwd !== 'string' || cwd === '' || typeof relativePath !== 'string' || relativePath === '' || isAbsolute(relativePath)) return false
  const normalized = posix(relativePath)
  if (!normalized.startsWith(`${ACCEPTANCE_ROOT}/`)) return false
  const absolute = resolve(cwd, normalized)
  const rel = posix(relative(cwd, absolute))
  return rel === normalized && !rel.startsWith('..') && !rel.includes('\0')
}

function mimeOf(relativePath) {
  const ext = extname(relativePath).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.md') return 'text/markdown'
  return 'application/octet-stream'
}
