/**
 * attempt 执行器（P3-06，spec §8.3 / §8.4 / §8.10）。
 *
 * 一次 attempt = 节点会话上的一个 turn。端口全部注入（offline 可测）：
 *   - `ensureSession({projectId,nodeId,driverSessionId})` → `{ok, sessionId, created}`
 *     （宿主侧由 `sessions.js#openForNode` 的适配器提供：首次 startActivation + pin，
 *     之后复用同一 continuable 会话）；
 *   - `sendTurn({sessionId,driverSessionId,content,signal,attempt})` → `{claim,turnStart,turnEnd,...}`
 *     （宿主侧 P3-07 用 `subagents.sendMessage` 投递实时成交互，claim 来自
 *     `orch_submit_result` 工具结果绑定）；
 *   - `checks`（默认 P3-04 的 `runChecks`）、`baselineSnapshot`/`compareSnapshot`（默认 P3-03）。
 *
 * 状态流转（模型只 claim，引擎写终态）：
 *
 *   queued --start--> running --claim done--> verifying --checks 全过--> done
 *                                      └--checks 失败--> blocked(checks-failed)
 *         └--claim 非法--> blocked(bad-output)
 *         └--claim blocked--> blocked(claim.code)
 *         └--会话不可用--> blocked(session-unavailable)（不记 attempt）
 *         └--turn 中止/报错--> blocked(user-abort / timeout / session-error)
 *
 * attempt 记录在 turn 真正投递前落 start（sessionId + startedAt），turn 结束后补
 * turnStart/turnEnd/stopReason/result/failure/evidence —— attempt 与节点会话、turn
 * 区间三绑定；节点侧写 `activeSessionId` + `lastAttemptId`。
 */
import { randomUUID } from 'node:crypto'
import { baseline, compare } from './baseline.js'
import { runChecks } from './checks.js'
import { validateClaim } from './claim.js'
import { buildAttemptPrompt } from './prompt.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const errorMessage = (error) => (error instanceof Error ? error.message : String(error))
const fail = (code, message, extra) => ({ ok: false, code, message, ...extra })

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 orchestrator store
 * @param {(input: {projectId: string, nodeId: string, driverSessionId: string}) => Promise<object>} deps.ensureSession
 * @param {(input: {sessionId: string, driverSessionId: string, content: object[], signal?: AbortSignal, attempt: object}) => Promise<object>} deps.sendTurn
 * @param {Function} [deps.checks] 默认 `runChecks`
 * @param {Function} [deps.baselineSnapshot] 默认 `baseline`
 * @param {Function} [deps.compareSnapshot] 默认 `compare`
 * @param {() => number} [deps.now]
 * @param {() => string} [deps.createAttemptId]
 * @param {number} [deps.checkTimeoutMs] 传给 checks 的默认超时
 * @returns {{run: (input: {project: object, nodeId: string, driverSessionId: string, signal?: AbortSignal, trigger?: string}) => Promise<object>}}
 */
export function createAttemptExecutor({
  store,
  ensureSession,
  sendTurn,
  checks = runChecks,
  baselineSnapshot = baseline,
  compareSnapshot = compare,
  now = Date.now,
  createAttemptId = () => `attempt-${randomUUID()}`,
  checkTimeoutMs,
} = {}) {
  if (store === null || typeof store !== 'object' || typeof store.getNode !== 'function') {
    throw new TypeError('createAttemptExecutor({ store }) requires the opened store')
  }
  if (typeof ensureSession !== 'function') throw new TypeError('createAttemptExecutor({ ensureSession }) requires a function')
  if (typeof sendTurn !== 'function') throw new TypeError('createAttemptExecutor({ sendTurn }) requires a function')
  if (typeof checks !== 'function') throw new TypeError('createAttemptExecutor({ checks }) must be a function')
  if (typeof baselineSnapshot !== 'function' || typeof compareSnapshot !== 'function') {
    throw new TypeError('createAttemptExecutor({ baselineSnapshot, compareSnapshot }) must be functions')
  }

  async function run({ project, nodeId, driverSessionId, signal, trigger = 'initial', upstream = [], previousFailure = null } = {}) {
    if (!isRecord(project) || typeof project.id !== 'string' || project.id === '') {
      return fail('invalid-project', 'project 必填')
    }
    if (project.status !== 'running') return fail('project-not-running', '项目不在运行态')
    const node = store.getNode(project.id, nodeId)
    if (node === undefined || node === null) return fail('unknown-node', '节点不存在')
    if (node.status !== 'queued') return fail('not-queued', `节点状态 ${String(node.status)} 不可执行`)

    const attemptNo = store.listAttempts(project.id, nodeId)
      .reduce((max, attempt) => Math.max(max, attempt.attemptNo), 0) + 1
    const attemptId = createAttemptId()
    const startedAt = now()

    const started = await store.transition(project.id, nodeId, {
      to: 'running',
      event: 'start',
      attemptId,
      expectedStatus: 'queued',
    })
    if (!started.ok) return fail(started.code, started.message ?? '无法进入 running')

    if (signal?.aborted === true) return blockQuietly({ project, nodeId, attemptId, code: 'user-abort' })

    // 1. 节点会话（首次创建 / 复用 continuable 会话）
    let session
    try {
      session = await ensureSession({ projectId: project.id, nodeId, driverSessionId })
    } catch (error) {
      session = { ok: false, code: 'session-error', message: errorMessage(error) }
    }
    if (!isRecord(session) || session.ok !== true || typeof session.sessionId !== 'string' || session.sessionId === '') {
      const message = isRecord(session) && typeof session.message === 'string' ? session.message : ''
      await store.transition(project.id, nodeId, {
        to: 'blocked',
        event: 'block',
        attemptId,
        reason: { code: 'session-unavailable', message },
      })
      return fail('session-unavailable', message, { status: 'blocked', attemptId, attemptNo })
    }
    await store.setNodeActiveSession(project.id, nodeId, session.sessionId)

    // 2. 基线（attempt 前快照；失败不阻断执行，证据记为 null baseline）
    let snapshot = null
    try {
      snapshot = await baselineSnapshot({ cwd: project.cwd })
    } catch {
      snapshot = null
    }

    // 3. attempt start（turn 投递前落 sessionId/startedAt；结束后补 turn 区间）
    const attempt = {
      attemptId,
      projectId: project.id,
      nodeId,
      attemptNo,
      trigger,
      nodeVersion: Number.isInteger(node.version) && node.version > 0 ? node.version : 1,
      sessionId: session.sessionId,
      turnStart: null,
      turnEnd: null,
      startedAt,
      cost: { tokensIn: 0, tokensOut: 0, ms: 0 },
    }
    await store.putAttempt(attempt)

    if (signal?.aborted === true) {
      return finishBlocked({
        project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
        code: 'user-abort', stopReason: 'user-abort', reason: { code: 'user-abort', message: '用户中止' },
      })
    }

    // 4. prompt + turn
    const prompt = buildAttemptPrompt({ project, node, upstream, previousFailure })
    let turn
    try {
      turn = await sendTurn({
        sessionId: session.sessionId,
        driverSessionId,
        content: [{ type: 'text', text: prompt.text }],
        signal,
        attempt: { attemptId, attemptNo },
      })
    } catch (error) {
      const aborted = signal?.aborted === true || error?.name === 'AbortError'
      const code = aborted ? 'user-abort' : (error?.code === 'timeout' || error?.code === 'ETIMEDOUT' ? 'timeout' : 'session-error')
      const stopReason = aborted ? 'user-abort' : (code === 'timeout' ? 'timeout' : 'error')
      return finishBlocked({
        project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
        code, stopReason, reason: { code, message: errorMessage(error) }, extra: { error: errorMessage(error) },
      })
    }

    // 5. claim 校验（模型只能声明）
    const verdict = validateClaim(isRecord(turn) ? turn.claim : undefined)
    if (!verdict.ok) {
      return finishBlocked({
        project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
        code: 'bad-output', stopReason: 'completed',
        reason: { code: 'bad-output', message: verdict.message },
        turn,
      })
    }
    const claim = verdict.claim
    if (claim.status === 'blocked') {
      return finishBlocked({
        project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
        code: claim.code ?? 'blocked', stopReason: 'completed',
        reason: { code: claim.code ?? 'blocked', message: claim.summary },
        turn, result: claim,
      })
    }

    // 6. 进入验收：基线比对 + checks（引擎持证据，不信模型自述）
    const verifying = await store.transition(project.id, nodeId, {
      to: 'verifying',
      event: 'verify',
      attemptId,
      expectedStatus: 'running',
    })
    if (!verifying.ok) return fail(verifying.code, verifying.message ?? '无法进入 verifying', { attemptId, attemptNo })

    const evidence = await collectEvidence({
      project, node, snapshot, compareSnapshot,
    })
    const checkList = normalizeChecks(node, project)
    let checkResult = { ok: true, results: [] }
    if (checkList.length > 0) {
      try {
        checkResult = await checks(checkList, {
          cwd: project.cwd,
          changedFiles: evidence.files,
          ...(Number.isFinite(checkTimeoutMs) ? { timeoutMs: checkTimeoutMs } : {}),
        })
      } catch (error) {
        checkResult = { ok: false, results: [], error: errorMessage(error) }
      }
    }
    evidence.checks = checkResult.results

    const { turnStart, turnEnd } = turnValues(turn)
    if (!checkResult.ok) {
      const first = Array.isArray(checkResult.results) ? checkResult.results.find((result) => result.ok !== true) : undefined
      return finishBlocked({
        project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
        code: 'checks-failed', stopReason: 'completed',
        reason: { code: 'checks-failed', message: first?.message ?? '验收检查未通过' },
        turn, result: claim, evidence, event: 'fail',
      })
    }

    const done = await store.transition(project.id, nodeId, {
      to: 'done',
      event: 'pass',
      attemptId,
      expectedStatus: 'verifying',
    })
    if (!done.ok) return fail(done.code, done.message ?? '无法落 done', { attemptId, attemptNo })

    await store.putAttempt({
      ...attempt,
      turnStart,
      turnEnd,
      endedAt: now(),
      stopReason: 'completed',
      result: claim,
      evidence,
    })
    return {
      ok: true,
      status: 'done',
      code: null,
      attemptId,
      attemptNo,
      sessionId: session.sessionId,
      claim,
      evidence,
      checks: checkResult,
      turnStart,
      turnEnd,
    }
  }

  /** 在无法确定会话前中止（queued→running 之后、会话建立之前）时收尾。 */
  async function blockQuietly({ project, nodeId, attemptId, code }) {
    await store.transition(project.id, nodeId, {
      to: 'blocked',
      event: 'block',
      attemptId,
      reason: { code, message: code === 'user-abort' ? '用户中止' : code },
    })
    return fail(code, '用户中止', { status: 'blocked', attemptId })
  }

  /** 统一的失败收尾：attempt 补 failure/stopReason（如果已落 start），节点转 blocked。 */
  async function finishBlocked({
    project, nodeId, attemptId, attemptNo, sessionId, attempt,
    code, stopReason, reason, turn, result, evidence, extra, event = 'block',
  }) {
    const { turnStart, turnEnd } = turnValues(turn)
    await store.putAttempt({
      ...attempt,
      turnStart,
      turnEnd,
      endedAt: now(),
      stopReason,
      ...(result === undefined ? {} : { result }),
      ...(evidence === undefined ? {} : { evidence }),
      failure: { code, message: reason.message ?? '' },
    })
    await store.transition(project.id, nodeId, {
      to: 'blocked',
      event,
      attemptId,
      reason,
    })
    return fail(code, reason.message ?? code, {
      status: 'blocked',
      attemptId,
      attemptNo,
      sessionId,
      ...(turnStart === null ? {} : { turnStart, turnEnd }),
      ...(evidence === undefined ? {} : { evidence }),
      ...(extra === undefined ? {} : extra),
    })
  }

  return { run }
}

function turnValues(turn) {
  const source = isRecord(turn) ? turn : {}
  return {
    turnStart: Number.isFinite(source.turnStart) ? source.turnStart : null,
    turnEnd: Number.isFinite(source.turnEnd) ? source.turnEnd : null,
  }
}

function normalizeChecks(node, project) {
  const nodeChecks = Array.isArray(node.checks) ? node.checks.filter((check) => isRecord(check)) : []
  if (nodeChecks.length > 0) return nodeChecks
  const settings = isRecord(project.settings) ? project.settings : {}
  return Array.isArray(settings.checks) ? settings.checks.filter((check) => isRecord(check)) : []
}

async function collectEvidence({ project, node, snapshot, compareSnapshot }) {
  const base = {
    baselineId: snapshot !== null ? snapshot.baselineId : null,
    files: [],
    deleted: [],
    outOfScope: [],
    diffStat: { added: 0, modified: 0, deleted: 0 },
    checks: [],
  }
  if (snapshot === null) return base
  try {
    const diff = await compareSnapshot({
      cwd: project.cwd,
      baseline: snapshot,
      scope: Array.isArray(node.scope) ? node.scope : [],
    })
    return {
      ...base,
      files: Array.isArray(diff.files) ? diff.files : [],
      deleted: Array.isArray(diff.deleted) ? diff.deleted : [],
      outOfScope: Array.isArray(diff.outOfScope) ? diff.outOfScope : [],
      diffStat: isRecord(diff.diffStat) ? diff.diffStat : base.diffStat,
    }
  } catch {
    return base
  }
}
