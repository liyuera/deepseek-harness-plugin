/**
 * attempt 执行器（P3-06，spec §8.3 / §8.4 / §8.10）。
 *
 * 一次 attempt = 节点会话上的一个 turn。端口全部注入（offline 可测）：
 *   - `ensureSession({projectId,nodeId,driverSessionId})` → `{ok, sessionId, created, measure?}`
 *     （宿主侧由 `sessions.js#openForNode` 的适配器提供：首次 startActivation + pin，
 *     之后复用同一 continuable 会话；`measure()` 读该会话累计 provider 用量）；
 *   - `sendTurn({sessionId,driverSessionId,content,signal,attempt,timeoutMs?})` → `{claim,turnStart,turnEnd,...}`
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
import { acceptanceMessage, claimMismatch, evaluateAcceptance, DEFAULT_THRESHOLD } from './acceptance.js'
import { baseline, compare, isNoisePath } from './baseline.js'
import { compileScope } from './glob.js'
import { runChecks } from './checks.js'
import { recordAttemptEvidence } from './evidence-collector.js'
import { assessNodeSecurity } from './security.js'
import { validateClaim } from './claim.js'
import { buildApprovalPrompt, buildAttemptPrompt, buildContinuationPrompt } from './prompt.js'
import {
  acceptanceShotsDirOf,
  buildAcceptanceReviewPrompt,
  validateAcceptanceReport,
} from './acceptance-review.js'
import { MAX_ATTEMPTS, decideRetry } from './retry.js'

/** spec §8.10.2：单节点验收 continuation 轮次上限（每轮 = 一个 continuation turn）。 */
export const DEFAULT_CORRECTION_ROUNDS = 5

/** 默认单轮超时（与 turn-port 的默认值保持一致；节点 expectedDuration 只向上覆盖）。 */
const DEFAULT_TURN_TIMEOUT_MS = 10 * 60 * 1000

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const errorMessage = (error) => (error instanceof Error ? error.message : String(error))
const fail = (code, message, extra) => ({ ok: false, code, message, ...extra })
/** 正整数（毫秒超时等）；非法/缺失返回 undefined，交给调用方回退默认值。 */
const positiveInt = (value) => (Number.isInteger(value) && value > 0 ? value : undefined)

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 orchestrator store
 * @param {(input: {projectId: string, nodeId: string, driverSessionId: string}) => Promise<object>} deps.ensureSession
 * @param {(input: {sessionId: string, driverSessionId: string, content: object[], signal?: AbortSignal, attempt: object}) => Promise<object>} deps.sendTurn
 * @param {Function} [deps.checks] 默认 `runChecks`
 * @param {Function} [deps.baselineSnapshot] 默认 `baseline`
 * @param {Function} [deps.compareSnapshot] 默认 `compare`
 * @param {{record: Function}} [deps.audit] 审计日志（审批结论写 agent.log；可选）
 * @param {{prepare: Function, apply: Function, discard: Function}} [deps.isolation]
 *   隔离工作区服务（P6-16）：项目 `settings.isolateWorktrees === true` 时，可写节点在
 *   `<项目>/.orchestrator/iso/...` 副本里执行，验收通过后按 scope 回写主工作区。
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
  isolation: isolationService,
  mergeService,
  acceptanceService,
  audit,
  now = Date.now,
  createAttemptId = () => `attempt-${randomUUID()}`,
  checkTimeoutMs,
  maxCorrectionRounds = DEFAULT_CORRECTION_ROUNDS,
  threshold = DEFAULT_THRESHOLD,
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
    /** 第三层验收：`acceptanceOf` 指向被验收任务；这类节点走独立评审 prompt/校验。 */
    const isAcceptanceReview = typeof node.acceptanceOf === 'string' && node.acceptanceOf !== ''

    const attemptNo = store.listAttempts(project.id, nodeId)
      .reduce((max, attempt) => Math.max(max, attempt.attemptNo), 0) + 1
    const attemptId = createAttemptId()
    const startedAt = now()

    // S7：安全边界——含危险命令的 checks 默认拒绝执行（blocked(unsafe-check)），
    // 避免把凭据读取/销毁/提权等命令交给 worker 执行。项目可显式 allowDangerousChecks 放行。
    const security = assessNodeSecurity({ project, node })
    if (security.ok !== true) {
      await store.transition(project.id, nodeId, { to: 'running', event: 'start', expectedStatus: 'queued' })
      await store.transition(project.id, nodeId, {
        to: 'blocked',
        event: 'block',
        reason: { code: 'unsafe-check', message: security.message },
      })
      if (typeof store.putNotification === 'function') {
        try {
          await store.putNotification({
            projectId: project.id,
            nodeId,
            kind: 'node-blocked',
            dedupeKey: `unsafe:${nodeId}`,
            message: `节点「${node.name ?? nodeId}」包含危险命令，已拒绝执行：${security.message}`,
          })
        } catch { /* ignore */ }
      }
      if (audit !== null && audit !== undefined && typeof audit.record === 'function') {
        try {
          await audit.record({
            source: 'engine',
            actor: { kind: 'engine', id: 'security-guard' },
            action: 'security:unsafe-check-blocked',
            projectId: project.id,
            target: { kind: 'node', nodeId },
            detail: { blocked: security.blocked, findings: security.findings },
          })
        } catch { /* ignore */ }
      }
      return {
        ok: false,
        status: 'blocked',
        code: 'unsafe-check',
        message: security.message,
        attemptId: null,
        attemptNo,
      }
    }

    // P6-16：可写节点在隔离副本里执行（settings.isolateWorktrees）。准备失败则降级为
    // 共享工作区执行（记录 isolationFallback 证据），不阻塞主流程。
    const settings = isRecord(project.settings) ? project.settings : {}
    // 验收评审必须在主工作区看真实产物；它只写 `.orchestrator/acceptance/**`，
    // 不参与隔离/合并（否则评审看到的是副本，文档也回写不了）。
    const wantsIsolation = isRecord(isolationService) && typeof isolationService.prepare === 'function'
      && settings.isolateWorktrees === true
      && isAcceptanceReview !== true
      && node.readOnly !== true
      && (node.kind === 'task' || node.kind === 'review')
    let isolation = null
    let isolationFallback = null
    if (wantsIsolation) {
      const prepared = await isolationService.prepare({
        projectId: project.id,
        nodeId,
        attemptId,
        root: project.cwd,
      })
      if (prepared.ok === true) isolation = prepared
      else isolationFallback = { code: prepared.code ?? 'isolation-failed', message: prepared.message ?? '' }
    }
    const workspaceCwd = isolation !== null ? isolation.dir : project.cwd
    // S4：延迟合并（先验收 → 入队 → 引擎合并 + 集成验证）。失败/异常路径仍立即清理隔离副本。
    let deferredMerge = false
    const isolationEvidence = () => ({
      ...(isolation !== null ? { isolation: { isolated: true, dir: isolation.rel } } : {}),
      ...(isolationFallback !== null ? { isolationFallback } : {}),
    })

    try {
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
      session = await ensureSession({
        projectId: project.id,
        nodeId,
        driverSessionId,
        forceNewSession: trigger === 'retry-new-session',
        ...(isolation !== null ? { cwd: isolation.dir } : {}),
      })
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
    // 节点 = 子智能体：执行就发生在这个会话里，人工点「对话」必须看到它。
    // 不绑定的话，面板会另建一个只回 READY 的空会话——用户看到的是「1 秒完成」，
    // 而真正跑了 8 分钟的那个子智能体完全不可见。
    //
    // 隔离会话**不绑定**：它的 cwd 是 `.orchestrator/iso/...`，副本回收后目录就没了；
    // 绑定会让下一次「共享工作区」attempt 复用这个空目录会话。回看仍可走
    // `session/open` 的「优先最近 attempt 会话」分支（不依赖这个绑定）。
    if (isolation === null && typeof store.setNodeChat === 'function') {
      await store.setNodeChat(project.id, nodeId, {
        chatSessionId: session.sessionId,
        chatParentSessionId: typeof session.parentSessionId === 'string' && session.parentSessionId !== ''
          ? session.parentSessionId
          : driverSessionId,
        chatSandboxPinned: typeof session.sandboxPinned === 'boolean' ? session.sandboxPinned : null,
      }).catch(() => undefined)
    }

    // 2. 基线（attempt 前快照；失败不阻断执行，证据记为 null baseline）
    let snapshot = null
    try {
      snapshot = await baselineSnapshot({ cwd: workspaceCwd })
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
      // 这次执行是谁派的（driver 会话）：节点对话/历史回看要用它做 SubagentAddress 的父，
      // 重启换了 driver 也不会把会话认错门。
      parentSessionId: typeof session.parentSessionId === 'string' ? session.parentSessionId : driverSessionId,
      turnStart: null,
      turnEnd: null,
      startedAt,
      cost: { tokensIn: 0, tokensOut: 0, ms: 0 },
      evidence: isolationEvidence(),
    }
    await store.putAttempt(attempt)

    // P7：token 计量。会话服务在创建/复用时捕获 Session 引用并注入 `session.measure`，
    // 它优先从 Session 日志累计**真实 provider 用量**（同 tokenUsage projection 口径；
    // 日志不可用时才退回 tokenMeter 的上下文压力口径）。这里按 attempt 累计增量写
    // attempt.cost，供预算结算与详情面板展示；拿不到 measure 时保持 0，不阻断执行。
    const measureUsage = typeof session.measure === 'function' ? session.measure : null
    const readUsage = () => {
      if (measureUsage === null) return null
      try {
        const value = measureUsage()
        if (!isRecord(value)) return null
        const count = (field) => (Number.isFinite(value[field]) && value[field] >= 0 ? value[field] : 0)
        return {
          inputTokens: count('inputTokens'),
          outputTokens: count('outputTokens'),
          cacheReadTokens: count('cacheReadTokens'),
          cacheWriteTokens: count('cacheWriteTokens'),
        }
      } catch {
        return null
      }
    }
    // 说明：measure 在 claim 返回后立即读，turn 收尾阶段的最后一小段 usage 可能尚未落账
    // （P0 的稳定口径是「turn 结算后 measure」）；因此 attempt.cost 是**略保守的下界**，
    // 用于预算与展示足够，且不会重复计费。
    const zeroUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
    // 新会话：把创建期 READY 预热也算进本 attempt（它就是这次执行的开销）；
    // 复用会话：以进入 attempt 前的累计用量为基线，只记增量，避免重复计费。
    // 复用会话但此刻还读不到基线（meter 未就绪）→ 先置空，下一次读数作为基线。
    let lastUsage = session.created === true ? zeroUsage : readUsage()
    /** 把「本次 attempt 开始以来新增的 provider 用量」累加进 attempt.cost（幂等：只累增量）。 */
    const recordUsage = () => {
      const current = readUsage()
      if (current === null) return
      if (lastUsage === null) {
        lastUsage = current
        return
      }
      const currentIn = current.inputTokens + current.cacheReadTokens + current.cacheWriteTokens
      const lastIn = lastUsage.inputTokens + lastUsage.cacheReadTokens + lastUsage.cacheWriteTokens
      attempt.cost.tokensIn += Math.max(0, currentIn - lastIn)
      attempt.cost.tokensOut += Math.max(0, current.outputTokens - lastUsage.outputTokens)
      lastUsage = current
    }

    if (signal?.aborted === true) {
      return finishBlocked({
        project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
        code: 'user-abort', stopReason: 'user-abort', reason: { code: 'user-abort', message: '用户中止' },
      })
    }

    // 4. prompt + turn
    // P6-17：gate/human 节点走审批 prompt（审批员不写文件，通过/驳回由 claim 回传）。
    const isApproval = node.kind === 'gate' || node.kind === 'human'
    let prompt
    if (isAcceptanceReview) {
      const targetTask = store.getNode(project.id, node.acceptanceOf)
      if (targetTask === undefined) {
        return finishBlocked({
          project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
          code: 'acceptance-target-missing', stopReason: 'completed',
          reason: { code: 'acceptance-target-missing', message: `被验收任务不存在：${node.acceptanceOf}` },
        })
      }
      prompt = buildAcceptanceReviewPrompt({
        project,
        task: targetTask,
        review: node,
        checklist: node.acceptanceChecklist,
        docPath: node.acceptanceDocPath,
        shotsDir: acceptanceShotsDirOf(node.acceptanceOf, node.acceptanceRound ?? 1),
      })
    } else {
      prompt = isApproval
        ? buildApprovalPrompt({ project, node, upstream })
        : buildAttemptPrompt({
          project,
          node,
          upstream,
          previousFailure,
          isolation: isolation !== null ? { isolated: true, dir: isolation.dir } : null,
        })
    }
    // P7：turn 超时可按节点/项目声明（默认 10 分钟不变）。expectedDuration 是节点的
    // 预计耗时（watchdog 同源），只在**超过默认 10 分钟**时抬高本 attempt 的 turn 超时，
    // 避免「预计 15 分钟的活被 10 分钟砍掉再整轮重跑」；短于 10 分钟的预计不会缩短超时
    // （缩短只会让普通任务更容易超时重跑，反而更烧 token）。项目 settings.turnTimeoutMs
    // 是显式配置，可双向覆盖。
    const configuredTimeoutMs = positiveInt(settings.turnTimeoutMs)
    const expectedTimeoutMs = positiveInt(node.expectedDuration)
    const turnTimeoutMs = configuredTimeoutMs
      ?? (expectedTimeoutMs === undefined ? undefined : Math.max(expectedTimeoutMs, DEFAULT_TURN_TIMEOUT_MS))
    let turn
    try {
      turn = await sendTurn({
        sessionId: session.sessionId,
        driverSessionId,
        content: [{ type: 'text', text: prompt.text }],
        signal,
        attempt: { attemptId, attemptNo },
        ...(turnTimeoutMs === undefined ? {} : { timeoutMs: turnTimeoutMs }),
      })
    } catch (error) {
      recordUsage()
      const aborted = signal?.aborted === true || error?.name === 'AbortError'
      const code = aborted ? 'user-abort' : classifyTurnError(error)
      const stopReason = aborted ? 'user-abort' : (code === 'timeout' ? 'timeout' : 'error')
      return finishBlocked({
        project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
        code, stopReason, reason: { code, message: errorMessage(error) }, extra: { error: errorMessage(error) },
      })
    }
    recordUsage()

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
    // P6-17：审批节点的结论写审计（agent.log，含审批员会话 id），便于回查「谁批的/理由」。
    const recordApproval = async (decided) => {
      if (!isApproval || audit === null || audit === undefined || typeof audit.record !== 'function') return
      try {
        await audit.record({
          source: 'agent',
          actor: { kind: 'agent', id: session.sessionId, label: '审批员' },
          action: decided.status === 'done' ? 'approval:node:approve' : 'approval:node:reject',
          projectId: project.id,
          target: { kind: 'node', nodeId },
          result: { ok: decided.status === 'done' },
          detail: {
            attemptId,
            attemptNo,
            sessionId: session.sessionId,
            status: decided.status,
            code: decided.code ?? null,
            summary: typeof decided.summary === 'string' ? decided.summary.slice(0, 800) : '',
          },
        })
      } catch {
        // 审计失败不影响审批
      }
    }
    if (claim.status === 'blocked') {
      // P6-17：审批员驳回统一落 gate-rejected（validateClaim 会把缺省 code 归一成 'blocked'，
      // 审批节点上把它提升成 gate-rejected，便于 UI/通知区分「审批驳回」与普通受阻）。
      const code = isApproval
        ? (claim.code === 'blocked' || claim.code === null || claim.code === undefined ? 'gate-rejected' : claim.code)
        : (claim.code ?? 'blocked')
      await recordApproval({ status: 'blocked', code, summary: claim.summary })
      return finishBlocked({
        project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
        code, stopReason: 'completed',
        reason: { code, message: claim.summary },
        turn, result: claim,
      })
    }

    // 6. 进入验收：基线比对 + checks（引擎持证据，不信模型自述）；不达标走 continuation
    const verifying = await store.transition(project.id, nodeId, {
      to: 'verifying',
      event: 'verify',
      attemptId,
      expectedStatus: 'running',
    })
    if (!verifying.ok) return fail(verifying.code, verifying.message ?? '无法进入 verifying', { attemptId, attemptNo })

    const checkList = normalizeChecks(node, project)
    let currentTurn = turn
    let currentClaim = claim
    let correctionRounds = 0
    // attempt 的 turn 区间 = 第一轮 turnStart .. 最后一轮 turnEnd（continuation 属于同一 attempt）。
    const attemptTurnStart = turnValues(turn).turnStart

    while (true) {
      const evidence = await collectEvidence({ cwd: workspaceCwd, project, node, snapshot, compareSnapshot })
      Object.assign(evidence, isolationEvidence())
      // 归属：别的在途节点 scope 内的改动算 foreignChange（只提示）；其余越界 = violation
      // （明确归属本节点 → blocked(scope-violation)，立即停派发，不进入 continuation）。
      // P6-07：归属窗口不只看「现在还在途的节点」，还看**与本 attempt 时间窗重叠的**其它
      // attempt —— 并发 worker 先收尾时节点已 done，按状态判断会把它的写入误判成本节点越界。
      const attribution = attributeOutOfScope({
        store,
        project,
        nodeId,
        outOfScope: evidence.outOfScope,
        attemptStart: Number.isFinite(attempt.startedAt) ? attempt.startedAt : null,
        attemptEnd: Number.isFinite(now()) ? now() : null,
      })
      // 系统噪声兜底：`.DS_Store` 这类目录元数据由 Finder 异步改写，不是节点写入。
      // baseline.walk 已在源头跳过（见 baseline.js 的 OS_METADATA_NAMES）；这里再兜一层——
      // 旧基线、includeIgnoredDirs 或其它遍历路径把噪声带进 outOfScope 时，只记 evidence.noise，
      // 不判越界、也不算进只读节点的改动面（否则验收评审会因系统刷元数据被 blocked）。
      const noiseChanges = attribution.violations.filter((path) => isNoisePath(path))
      if (noiseChanges.length > 0) {
        attribution.violations = attribution.violations.filter((path) => !isNoisePath(path))
      }
      // P6-09：claim 归属兜底。worker 在 claim.changedFiles 里声明了自己改的文件；
      // 越界文件若**没有被 claim 声明**，更可能是同工作区里别人（用户/规划会话/其它
      // worker）在 attempt 期间写的，记为 unclaimedChanges（只提示），不判越界。
      // 只有「claim 明确承认的越界」或「claim 完全没有 changedFiles 字段」才阻断。
      // 只有 claim **声明了具体文件**时才有归属意义：空数组/缺失视为「没有自述」，
      // 越界仍按 violation 处理（否则 worker 只要回传 [] 就能绕过越界判定）。
      const claimFiles = Array.isArray(currentClaim?.changedFiles)
        ? currentClaim.changedFiles.filter((path) => typeof path === 'string' && path !== '')
        : []
      const hasClaimFiles = claimFiles.length > 0
      const admittedViolations = attribution.violations
      let unclaimedChanges = []
      if (hasClaimFiles) {
        const admitted = []
        for (const path of attribution.violations) {
          if (claimFiles.includes(path)) admitted.push(path)
          else unclaimedChanges.push(path)
        }
        attribution.violations = admitted
        attribution.foreign = [...attribution.foreign, ...unclaimedChanges]
      }
      evidence.violations = attribution.violations
      evidence.noise = noiseChanges
      evidence.foreignChanges = attribution.foreign
      evidence.foreignFrom = attribution.foreignFrom
      evidence.unclaimedChanges = unclaimedChanges
      evidence.admittedOutOfScope = admittedViolations.filter((path) => attribution.violations.includes(path))
      // readOnly 节点：仍然执行，但产物不得包含任何文件改动。
      // 注意：只读节点 scope 为空，改动会落在 outOfScope 里（files 只含 scope 内文件）；
      // 并发 worker 的写入（foreignChanges）不算本节点改动。
      const readonlyChanges = [...evidence.files, ...attribution.violations]
      if (node.readOnly === true && readonlyChanges.length > 0) {
        return finishBlocked({
          project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
          code: 'readonly-violation', stopReason: 'completed',
          reason: {
            code: 'readonly-violation',
            message: `只读任务修改了文件：${readonlyChanges.slice(0, 3).join(', ')}${readonlyChanges.length > 3 ? ' 等' : ''}`,
          },
          turn: currentTurn, result: currentClaim, evidence, event: 'fail',
        })
      }
      if (attribution.violations.length > 0) {
        return finishBlocked({
          project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
          code: 'scope-violation', stopReason: 'completed',
          reason: {
            code: 'scope-violation',
            message: `越界写入：${attribution.violations.slice(0, 3).join(', ')}${attribution.violations.length > 3 ? ' 等' : ''}`,
          },
          turn: currentTurn, result: currentClaim, evidence, event: 'fail',
        })
      }
      const checkResult = await runNodeChecks(checkList, {
        cwd: workspaceCwd,
        changedFiles: evidence.files,
        timeoutMs: checkTimeoutMs,
      })
      evidence.checks = checkResult.results
      const acceptance = evaluateAcceptance({ checks: checkList, results: checkResult.results, threshold })
      const mismatch = claimMismatch(currentClaim, evidence)
      // S2 只读验收：checks.paths 声明的验收文件被开发侧改动 → 直接判失败。
      const acceptanceTamper = acceptanceTamperOf({ checks: checkList, evidence })
      if (acceptanceTamper !== null) evidence.acceptanceTamper = acceptanceTamper
      // 第三层验收：评审节点除了文档 file check，还要校验 claim.acceptance 的结构、
      // 核对项覆盖、文档/截图真实存在；任一不满足都走 continuation 让评审员重交。
      const acceptanceReport = isAcceptanceReview
        ? await validateAcceptanceReport({ review: node, claim: currentClaim, cwd: workspaceCwd })
        : null
      const reportFailed = isAcceptanceReview
        && (acceptanceReport === null || acceptanceReport.ok !== true)
      const passed = acceptance.ok && mismatch === null && acceptanceTamper === null && reportFailed === false
      const turnEnd = turnValues(currentTurn).turnEnd
      const turnStart = attemptTurnStart

      if (passed) {
        if (isApproval) await recordApproval({ status: 'done', code: null, summary: currentClaim.summary })
        // S4：项目开启 mergeQueue 时，验收通过只入队，节点保持 verifying，等合并+集成验证后落 done。
        if (isolation !== null && isRecord(project.settings) && project.settings.mergeQueue === true
          && typeof mergeService?.enqueue === 'function') {
          const queued = await mergeService.enqueue({
            projectId: project.id,
            nodeId,
            attemptId,
            attemptNo,
            prepared: isolation,
            scope: Array.isArray(node.scope) ? node.scope : [],
            changedFiles: evidence.files,
            deletedFiles: evidence.deleted,
            workspaceDir: project.cwd,
            nodeVersion: node.version,
            treeVersion: project.planVersion,
          })
          if (queued.ok !== true) {
            return finishBlocked({
              project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
              code: 'merge-queue-failed', stopReason: 'completed',
              reason: { code: 'merge-queue-failed', message: queued.message ?? '合并入队失败' },
              turn: currentTurn, result: currentClaim, evidence, event: 'fail',
            })
          }
          deferredMerge = true
          await store.putAttempt({
            ...attempt,
            turnStart,
            turnEnd,
            endedAt: now(),
            stopReason: 'completed',
            result: currentClaim,
            evidence,
            correctionRounds,
          })
          return {
            ok: true,
            status: 'merge-queued',
            code: null,
            attemptId,
            attemptNo,
            sessionId: session.sessionId,
            claim: currentClaim,
            evidence,
            checks: checkResult,
            acceptance,
            correctionRounds,
            turnStart,
            turnEnd,
            mergeId: queued.merge.mergeId,
          }
        }
        // P6-16：把隔离副本里 scope 内的改动回写主工作区（冲突 → merge-conflict）。
        if (isolation !== null && typeof isolationService.apply === 'function') {
          const merged = typeof mergeService?.applyIsolated === 'function'
            ? await mergeService.applyIsolated({
              projectId: project.id,
              nodeId,
              attemptId,
              isolationService,
              prepared: isolation,
              scope: Array.isArray(node.scope) ? node.scope : [],
              changedFiles: evidence.files,
              deletedFiles: evidence.deleted,
            })
            : await isolationService.apply({
              prepared: isolation,
              scope: Array.isArray(node.scope) ? node.scope : [],
              changedFiles: evidence.files,
              deletedFiles: evidence.deleted,
            })
          if (merged.ok !== true) {
            evidence.applyFailure = { code: merged.code ?? 'merge-conflict', files: merged.files ?? [] }
            return finishBlocked({
              project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
              code: merged.code === 'scope-violation' ? 'scope-violation' : 'merge-conflict',
              stopReason: 'completed',
              reason: { code: merged.code ?? 'merge-conflict', message: merged.message ?? '隔离副本回写失败' },
              turn: currentTurn, result: currentClaim, evidence, event: 'fail',
            })
          }
          evidence.applied = { files: merged.files, deleted: merged.deleted }
        }
        // 第三层验收：普通任务落 done 前先标 pending，堵住「done 但验收节点还没建」的
        // 完成判定窗口；验收子节点本身不参与。
        const shouldOpenAcceptance = isAcceptanceReview !== true
          && node.kind === 'task'
          && node.system !== true
          && typeof acceptanceService?.openForTask === 'function'
        if (shouldOpenAcceptance) {
          const current = store.getNode(project.id, nodeId) ?? node
          const marked = await store.putNode({
            ...current,
            acceptanceStatus: 'pending',
            acceptanceReviewId: null,
            acceptanceFeedback: null,
          })
          if (marked.ok !== true) {
            return finishBlocked({
              project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
              code: 'acceptance-state-failed', stopReason: 'completed',
              reason: { code: 'acceptance-state-failed', message: marked.message ?? '任务验收状态写入失败' },
              turn: currentTurn, result: currentClaim, evidence, event: 'fail',
            })
          }
        }
        const done = await store.transition(project.id, nodeId, {
          to: 'done',
          event: 'pass',
          attemptId,
          expectedStatus: 'verifying',
        })
        if (!done.ok) return fail(done.code, done.message ?? '无法落 done', { attemptId, attemptNo })
        // S2：验收通过 → 采集可复现证据（内容寻址 + 环境锁 + 命令哈希 + 哈希链）。
        // 采集失败不阻塞执行：进度会按状态兜底，但审计里能看出证据缺失。
        try {
          await recordAttemptEvidence({
            store,
            project,
            node,
            attempt: { attemptId, attemptNo },
            claim: currentClaim,
            checkResult,
            evidence,
            acceptance,
            cwd: workspaceCwd,
            sessionId: session.sessionId,
          })
        } catch {
          // best-effort
        }
        // S4：非隔离工作区也落一条合并记录（隔离路径已在 applyIsolated 里记）。
        // 验收评审只写 `.orchestrator/acceptance/**`（基线不采集），不需要合并记录。
        if (isAcceptanceReview !== true && isolation === null && typeof mergeService?.recordDirect === 'function') {
          try {
            await mergeService.recordDirect({
              projectId: project.id,
              nodeId,
              attemptId,
              files: evidence.files,
              deleted: evidence.deleted,
            })
          } catch {
            // 合并记录失败不阻塞 done
          }
        }
        // S4：验收后锁定 + 交叉漂移检测（把本次改动影响的其它 done 节点标 stale）。
        if (isAcceptanceReview !== true && typeof mergeService?.lockAcceptance === 'function') {
          try {
            await mergeService.lockAcceptance({
              projectId: project.id,
              node: store.getNode(project.id, nodeId) ?? node,
              attemptId,
              treeVersion: project.planVersion,
              cwd: project.cwd,
              files: Array.isArray(evidence.applied?.files) ? evidence.applied.files : evidence.files,
              deleted: Array.isArray(evidence.applied?.deleted) ? evidence.applied.deleted : evidence.deleted,
            })
          } catch {
            // 锁写失败不阻塞 done；下一次 sweep/attempt 重试
          }
        }
        // 第三层验收：
        // - 普通任务：两层机器验收通过 → 在任务下创建验收 review 子节点（失败由 sweep 补偿）；
        // - 验收子节点：把评审结论写回任务；reject 时任务 done→stale，调度器自动重跑。
        let acceptanceOpen = null
        let acceptanceCompletion = null
        if (isAcceptanceReview && typeof acceptanceService?.completeReview === 'function') {
          try {
            acceptanceCompletion = await acceptanceService.completeReview({
              projectId: project.id,
              reviewId: nodeId,
              claim: currentClaim,
            })
          } catch (error) {
            acceptanceCompletion = { ok: false, code: 'acceptance-complete-failed', message: errorMessage(error) }
          }
        } else if (shouldOpenAcceptance) {
          try {
            acceptanceOpen = await acceptanceService.openForTask({
              project,
              task: store.getNode(project.id, nodeId) ?? node,
              machine: {
                attemptId,
                nodeVersion: node.version,
                treeVersion: project.planVersion,
                files: Array.isArray(evidence.applied?.files) ? evidence.applied.files : evidence.files,
                deleted: Array.isArray(evidence.applied?.deleted) ? evidence.applied.deleted : evidence.deleted,
                checks: checkResult.results,
                layers: ['attempt'],
              },
            })
          } catch (error) {
            acceptanceOpen = { ok: false, code: 'acceptance-open-failed', message: errorMessage(error) }
          }
        }
        await store.putAttempt({
          ...attempt,
          turnStart,
          turnEnd,
          endedAt: now(),
          stopReason: 'completed',
          result: currentClaim,
          evidence,
          correctionRounds,
        })
        return {
          ok: true,
          status: 'done',
          code: null,
          attemptId,
          attemptNo,
          sessionId: session.sessionId,
          claim: currentClaim,
          evidence,
          checks: checkResult,
          acceptance,
          ...(acceptanceReport !== null
            ? { acceptanceReport: acceptanceReport.ok === true
              ? { ok: true, docPath: acceptanceReport.docPath, verdict: acceptanceReport.verdict, screenshots: acceptanceReport.screenshots.map((item) => item.path) }
              : acceptanceReport }
            : {}),
          ...(acceptanceOpen !== null ? { acceptanceOpen } : {}),
          ...(acceptanceCompletion !== null ? { acceptanceCompletion } : {}),
          correctionRounds,
          turnStart,
          turnEnd,
        }
      }

      const reason = reportFailed
        ? { code: acceptanceReport?.code ?? 'acceptance-report-invalid', message: acceptanceReport?.message ?? '验收报告不合法' }
        : (acceptanceTamper !== null
          ? { code: acceptanceTamper.code, message: acceptanceTamper.message }
          : (mismatch !== null && mismatch !== undefined
            ? mismatch
            : { code: 'checks-failed', message: acceptanceMessage(acceptance) }))

      // 审批节点：驳回 = 终态决定，不做 continuation（人工可在 UI 重新发起）。
      if (correctionRounds >= (isApproval ? 0 : maxCorrectionRounds)) {
        // 耗尽：等人工（不自动 failed），attempt 记 failure，写通知。
        await store.putAttempt({
          ...attempt,
          turnStart,
          turnEnd,
          endedAt: now(),
          stopReason: 'completed',
          result: currentClaim,
          evidence,
          correctionRounds,
          failure: { code: 'correction-exhausted', message: reason.message },
        })
        const exhausted = await store.transition(project.id, nodeId, {
          to: 'awaiting-human',
          event: 'exhaust',
          attemptId,
          expectedStatus: 'verifying',
        })
        if (!exhausted.ok) {
          return fail(exhausted.code, exhausted.message ?? '无法进入 awaiting-human', { attemptId, attemptNo })
        }
        await notifyAwaiting({ project, node, reason })
        return {
          ok: false,
          code: 'correction-exhausted',
          status: 'awaiting-human',
          attemptId,
          attemptNo,
          sessionId: session.sessionId,
          correctionRounds,
          reason,
          evidence,
          checks: checkResult,
          acceptance,
        }
      }

      // 同一会话发 continuation（同一个 attempt，不新增 attemptNo）
      correctionRounds += 1
      const continuation = buildContinuationPrompt({
        project,
        node,
        round: correctionRounds,
        claim: currentClaim,
        acceptance: { ...acceptance, mismatch },
        evidence,
        reason,
      })
      let nextTurn
      try {
        nextTurn = await sendTurn({
          sessionId: session.sessionId,
          driverSessionId,
          content: [{ type: 'text', text: continuation.text }],
          signal,
          attempt: { attemptId, attemptNo, correctionRound: correctionRounds },
          ...(turnTimeoutMs === undefined ? {} : { timeoutMs: turnTimeoutMs }),
        })
      } catch (error) {
        recordUsage()
        const aborted = signal?.aborted === true || error?.name === 'AbortError'
        const code = aborted ? 'user-abort' : classifyTurnError(error)
        const stopReason = aborted ? 'user-abort' : (code === 'timeout' ? 'timeout' : 'error')
        return finishBlocked({
          project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
          code, stopReason, reason: { code, message: errorMessage(error) },
          turn: { turnStart, turnEnd }, event: 'fail', correctionRounds,
        })
      }
      recordUsage()
      const verdictNext = validateClaim(isRecord(nextTurn) ? nextTurn.claim : undefined)
      if (!verdictNext.ok) {
        return finishBlocked({
          project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
          code: 'bad-output', stopReason: 'completed',
          reason: { code: 'bad-output', message: verdictNext.message },
          turn: { turnStart, turnEnd: turnValues(nextTurn).turnEnd }, event: 'fail', correctionRounds,
        })
      }
      currentClaim = verdictNext.claim
      if (currentClaim.status === 'blocked') {
        return finishBlocked({
          project, nodeId, attemptId, attemptNo, sessionId: session.sessionId, attempt,
          code: currentClaim.code ?? 'blocked', stopReason: 'completed',
          reason: { code: currentClaim.code ?? 'blocked', message: currentClaim.summary },
          turn: { turnStart, turnEnd: turnValues(nextTurn).turnEnd }, result: currentClaim, event: 'fail', correctionRounds,
        })
      }
      currentTurn = nextTurn
    }
    } finally {
      // 隔离副本无论成功/失败/中止都清理；延迟合并的副本留给合并 worker。
      if (isolation !== null && !deferredMerge && typeof isolationService.discard === 'function') {
        await isolationService.discard({ prepared: isolation }).catch(() => undefined)
      }
    }
  }

  /** 跑节点的确定性 checks；未配置 checks 直接通过。 */
  async function runNodeChecks(checkList, { cwd, changedFiles, timeoutMs }) {
    if (!Array.isArray(checkList) || checkList.length === 0) return { ok: true, results: [] }
    try {
      return await checks(checkList, {
        cwd,
        changedFiles,
        ...(Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
      })
    } catch (error) {
      return { ok: false, results: [], error: errorMessage(error) }
    }
  }

  /** awaiting-human 强提醒的 outbox 记录（P3-12 再做投递/去重限流）。 */
  async function notifyAwaiting({ project, node, reason }) {
    if (typeof store.putNotification !== 'function') return
    try {
      await store.putNotification({
        dedupeKey: `awaiting:${node.id}:correction-exhausted`,
        projectId: project.id,
        nodeId: node.id,
        kind: 'awaiting-human',
        message: `节点「${node.name}」验收未通过（${reason.code}），已耗尽 continuation 轮次，等待人工处理`,
      })
    } catch {
      // 通知失败不改变节点状态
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
    code, stopReason, reason, turn, result, evidence, extra, event = 'block', correctionRounds = 0,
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
      ...(correctionRounds > 0 ? { correctionRounds } : {}),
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
      ...(correctionRounds > 0 ? { correctionRounds } : {}),
      ...(extra === undefined ? {} : extra),
    })
  }

  /**
   * 带崩溃重试的执行入口（P3-09）：失败 → blocked，按失败码决定
   * - `auto`：同会话优先重试；连续失败达到 sessionReuse 阈值后 retry-new-session；
   * - 4 次仍失败 → `failed(crash)`（blocked --give-up--> failed）；
   * - `manual`/`none`：不自动重试，直接返回失败结果。
   *
   * @param {{project: object, nodeId: string, driverSessionId: string, signal?: AbortSignal, trigger?: string, maxAttempts?: number, sessionReuse?: object}} input
   * @returns {Promise<object>} `run()` 结果 + `retries`（实际重试次数）
   */
  async function runWithRetry({
    project,
    nodeId,
    driverSessionId,
    signal,
    trigger = 'initial',
    maxAttempts = MAX_ATTEMPTS,
    sessionReuse,
  } = {}) {
    let attemptTrigger = trigger
    let retries = 0
    for (;;) {
      const result = await run({ project, nodeId, driverSessionId, signal, trigger: attemptTrigger })
      if (result.ok || result.status !== 'blocked') return { ...result, retries }

      const attempts = store.listAttempts(project.id, nodeId)
      const decision = decideRetry({
        attempts,
        failure: { code: result.code },
        maxAttempts,
        sessionReuse: sessionReuse ?? (isRecord(project) && isRecord(project.settings) ? project.settings.sessionReuse : undefined),
      })

      if (!decision.retry) {
        if (decision.action === 'failed') {
          const failed = await store.transition(project.id, nodeId, {
            to: 'failed',
            event: 'give-up',
            expectedStatus: 'blocked',
          })
          if (!failed.ok) return { ...result, retries, retryError: failed.code }
          return {
            ...result,
            ok: false,
            status: 'failed',
            code: 'crash',
            retries,
            attempts: attempts.length,
          }
        }
        return { ...result, retries }
      }

      // 回到派发队列：blocked → ready → queued（下一轮 run 只接受 queued）。
      const ready = await store.transition(project.id, nodeId, {
        to: 'ready', event: 'unblock', expectedStatus: 'blocked',
      })
      if (!ready.ok) return { ...result, retries, retryError: ready.code }
      const queued = await store.transition(project.id, nodeId, {
        to: 'queued', event: 'dispatch', expectedStatus: 'ready',
      })
      if (!queued.ok) return { ...result, retries, retryError: queued.code }

      if (decision.trigger === 'retry-new-session' && typeof store.setNodeChat === 'function') {
        // 清旧 chat 绑定，让 sessions 服务在 forceNewSession 时新建会话。
        await store.setNodeChat(project.id, nodeId, {
          chatSessionId: null,
          chatParentSessionId: null,
          chatSandboxPinned: null,
        })
      }
      retries += 1
      attemptTrigger = decision.trigger
    }
  }

  return { run, runWithRetry }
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
  // 验收评审节点只跑自己的文档检查；不能回落到项目级 checks（会把整套项目验收重跑一遍）。
  if (typeof node.acceptanceOf === 'string' && node.acceptanceOf !== '') return []
  const settings = isRecord(project.settings) ? project.settings : {}
  return Array.isArray(settings.checks) ? settings.checks.filter((check) => isRecord(check)) : []
}

/** P6-12：turn 错误码归一到节点失败码（no-claim = 子代理 turn 结束但没有 claim）。 */
function classifyTurnError(error) {
  const code = isRecord(error) || error instanceof Error ? error?.code : undefined
  if (code === 'timeout' || code === 'ETIMEDOUT') return 'timeout'
  if (code === 'no-claim') return 'no-claim'
  return 'session-error'
}

/**
 * 归属三分（P3-06 收尾，P6-07 扩窗）：基线 diff 里 scope 之外的改动，落在**并发节点**
 * scope 内的记为 foreignChange（只提示）；其余视为本节点越界（violation）。
 *
 * 「并发」= 满足任一条：
 *   1. 节点状态仍为 queued/running/verifying（在途，写入可能尚未收尾）；
 *   2. 该节点有一次 attempt 的时间窗与本次 attempt 重叠（先收尾的并发 worker 已经
 *      done，只看状态会误判 —— 真机 P5-05 验收中 impl-note-model 就被并发的
 *      impl-ui-markup 写入误判成 scope-violation）。
 */
function attributeOutOfScope({ store, project, nodeId, outOfScope, attemptStart = null, attemptEnd = null }) {
  const list = Array.isArray(outOfScope) ? outOfScope.filter((path) => typeof path === 'string' && path !== '') : []
  if (list.length === 0) return { violations: [], foreign: [], foreignFrom: [] }
  let nodes = []
  try {
    nodes = store.listNodes(project.id)
  } catch {
    nodes = []
  }
  const scopeById = new Map(nodes.map((node) => [node.id, Array.isArray(node.scope) ? node.scope : []]))
  const concurrentIds = new Set()
  for (const node of nodes) {
    if (node.id === nodeId) continue
    if (['queued', 'running', 'verifying'].includes(node.status)) concurrentIds.add(node.id)
  }
  // 时间窗重叠：本次 attempt 运行期间别的节点也跑过 attempt（无论现在什么状态）。
  if (Number.isFinite(attemptStart)) {
    let attempts = []
    try {
      attempts = typeof store.listAttempts === 'function' ? store.listAttempts(project.id) : []
    } catch {
      attempts = []
    }
    const start = attemptStart
    const end = Number.isFinite(attemptEnd) ? attemptEnd : Number.POSITIVE_INFINITY
    for (const other of attempts) {
      if (other === null || typeof other !== 'object') continue
      if (other.nodeId === nodeId || typeof other.nodeId !== 'string') continue
      const otherStart = Number.isFinite(other.startedAt) ? other.startedAt : null
      if (otherStart === null) continue
      const otherEnd = Number.isFinite(other.endedAt) ? other.endedAt : Number.POSITIVE_INFINITY
      if (otherStart <= end && otherEnd >= start) concurrentIds.add(other.nodeId)
    }
  }
  const otherScopes = [...concurrentIds]
    .flatMap((id) => scopeById.get(id) ?? [])
    .filter((scope) => typeof scope === 'string' && scope !== '')
  const inOther = compileScope(otherScopes)
  const violations = []
  const foreign = []
  for (const path of list) {
    if (inOther(path)) foreign.push(path)
    else violations.push(path)
  }
  return { violations, foreign, foreignFrom: [...concurrentIds].sort() }
}

/**
 * 只读验收守卫（S2）：checks 里声明 `paths` 的验收脚本/夹具在 attempt 期间不得被开发侧改动。
 * 命中返回 `{code:'acceptance-tampered', message}`；否则 null。
 * `evidence` 为 collectEvidence 的 diff（files/deleted/outOfScope）。
 *
 * P7 修正：只有 **命令类 check** 的 `paths` 才是验收脚本/夹具；`glob`/`file` 类
 * check 的 `paths`/`path` 是**交付物**（plan-prompt 教的是「这次改动必须命中这些
 * 文件」）。旧实现把 glob 的交付物路径也当验收文件保护，导致写盘节点只要按验收
 * 命中交付物就必被判 acceptance-tampered（真机 P7：plan v1 的 34 个写盘节点全部
 * 带这一配置；t-01 因此连判 5 轮失败、盲改 22M tokens 后放弃）。
 */
export function acceptanceTamperOf({ checks, evidence } = {}) {
  const isCommandCheck = (check) => isRecord(check)
    && (check.type === 'cmd' || typeof check.cmd === 'string' || typeof check.command === 'string')
  const paths = (Array.isArray(checks) ? checks : [])
    .filter(isCommandCheck)
    .flatMap((check) => (Array.isArray(check?.paths) ? check.paths : []))
    .filter((glob) => typeof glob === 'string' && glob !== '')
  if (paths.length === 0) return null
  const matcher = compileScope(paths)
  // OS 元数据（.DS_Store 等）不是开发侧改动，不能拿它去判「验收文件被篡改」。
  const touched = [
    ...(Array.isArray(evidence?.files) ? evidence.files : []),
    ...(Array.isArray(evidence?.deleted) ? evidence.deleted : []),
    ...(Array.isArray(evidence?.outOfScope) ? evidence.outOfScope : []),
  ].filter((path) => typeof path === 'string' && !isNoisePath(path))
  const hit = [...new Set(touched.filter((path) => matcher(path)))]
  if (hit.length === 0) return null
  return {
    code: 'acceptance-tampered',
    message: `验收文件被修改：${hit.slice(0, 3).join(', ')}${hit.length > 3 ? ' 等' : ''}`,
    paths: hit,
  }
}

async function collectEvidence({ cwd, project, node, snapshot, compareSnapshot }) {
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
      cwd: cwd ?? project.cwd,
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
