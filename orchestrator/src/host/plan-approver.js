/**
 * 计划审批员（P6-17）：把 `sys:plan-approval-v*` 的「人工审批」交给一个**子代理审批员**。
 *
 * 为什么不是「引擎自动批准」：自动批准等于没审；审批员子代理会读计划摘要/节点清单/风险，
 * 给出 `{approved, reason}`，驳回理由回传给规划代理修改计划。人工审批入口仍然保留：
 * 审批员不可用（驱动不在/输出解析失败/超时）时，计划停在 `awaiting-approval`，UI 卡片可手动批。
 *
 * 生命周期：直接 `subagents.startActivation` 一个一次性子会话（`delivery:'caller'`，cwd=项目目录，
 * 带 `outputSchema` 请求结构化结论），await 结果后 dispose；不落 node.chat 绑定、不占调度容量。
 */
import { buildPlanApprovalPrompt, PLAN_APPROVAL_OUTPUT_SCHEMA } from './plan-prompt.js'

export const PLAN_APPROVER_PROVIDER = 'spawn'
export const PLAN_APPROVER_LABEL = '编排台计划审批员'
const DEFAULT_TIMEOUT_MS = 180_000

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const fail = (code, message, extra) => ({ ok: false, code, message, ...extra })
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

/** 从子代理输出里抠出第一个 JSON 对象（文本兜底解析）。 */
function parseDecision(text) {
  const source = typeof text === 'string' ? text : ''
  const start = source.indexOf('{')
  if (start === -1) return null
  let depth = 0
  for (let index = start; index < source.length; index += 1) {
    const char = source[index]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          const parsed = JSON.parse(source.slice(start, index + 1))
          return isRecord(parsed) && typeof parsed.approved === 'boolean' ? parsed : null
        } catch {
          return null
        }
      }
    }
  }
  return null
}

/**
 * @param {object} deps
 * @param {object} deps.planService `createPlanService` 的服务（approvePlan/rejectPlan/planSummary）
 * @param {object} deps.store 打开的 store（读 project/nodes）
 * @param {(cwd: string) => Promise<{ok: boolean, sessionId?: string}>} [deps.ensureDriver]
 *   没有 live driver 时用它创建（新项目首次出计划时 driver 还没起来）。
 * @param {{get: Function}} deps.agents agents 服务（找 live driver）
 * @param {{startActivation: Function}} deps.subagents subagents 服务
 * @param {{record: Function}} [deps.audit] 审计日志（审批结论与审批员会话 id；可选）
 * @param {{attempts?: number, intervalMs?: number}} [deps.childWait] 等审批员会话 live 的参数（测试用）
 * @param {() => number} [deps.now]
 * @param {number} [deps.timeoutMs] 审批超时（默认 180s）
 * @param {string} [deps.provider]
 * @param {string} [deps.label]
 * @param {Function} [deps.buildPrompt] 测试 seam
 * @param {object} [deps.outputSchema] 测试 seam
 * @returns {{reviewPlan: Function}}
 */
export function createPlanApprover({
  planService,
  store,
  agents,
  subagents,
  ensureDriver,
  audit,
  childWait,
  now = Date.now,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  provider = PLAN_APPROVER_PROVIDER,
  label = PLAN_APPROVER_LABEL,
  buildPrompt = buildPlanApprovalPrompt,
  outputSchema = PLAN_APPROVAL_OUTPUT_SCHEMA,
} = {}) {
  if (planService === null || typeof planService !== 'object' || typeof planService.approvePlan !== 'function' || typeof planService.rejectPlan !== 'function') {
    throw new TypeError('createPlanApprover({ planService }) requires approvePlan/rejectPlan')
  }
  if (store === null || typeof store !== 'object' || typeof store.getProject !== 'function') {
    throw new TypeError('createPlanApprover({ store }) requires the opened store')
  }
  if (agents === null || typeof agents !== 'object' || typeof agents.get !== 'function') {
    throw new TypeError('createPlanApprover({ agents }) requires agents.get')
  }
  if (subagents === null || typeof subagents !== 'object' || typeof subagents.startActivation !== 'function') {
    throw new TypeError('createPlanApprover({ subagents }) requires startActivation')
  }
  const limit = Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
  const wait = {
    attempts: Number.isInteger(childWait?.attempts) && childWait.attempts > 0 ? childWait.attempts : 10,
    intervalMs: Number.isFinite(childWait?.intervalMs) && childWait.intervalMs >= 0 ? childWait.intervalMs : 100,
  }

  function agentOf(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    try {
      const agent = agents.get(sessionId)
      return agent !== null && typeof agent === 'object' ? agent : undefined
    } catch {
      return undefined
    }
  }

  /** 取 live driver；没有就（可选）ensureDriver 建一个——新项目首次出计划也能自动审。 */
  async function resolveDriver(project) {
    const lease = isRecord(project?.driverLease) ? project.driverLease : null
    const leased = agentOf(lease !== null && typeof lease.sessionId === 'string' ? lease.sessionId : '')
    if (leased !== undefined) return leased
    if (typeof ensureDriver !== 'function') return undefined
    try {
      const ensured = await ensureDriver(project.cwd)
      if (ensured === null || typeof ensured !== 'object' || ensured.ok !== true) return undefined
      return agentOf(ensured.sessionId)
    } catch {
      return undefined
    }
  }

  /** 等子会话进入 live registry（P0-4 的短窗口），最多 ~1s。 */
  async function waitLiveAgent(childId) {
    for (let attempt = 0; attempt < wait.attempts; attempt += 1) {
      const agent = agentOf(childId)
      if (agent !== undefined && agent.session !== null && agent.session !== undefined) return agent
      await new Promise((resolve) => setTimeout(resolve, wait.intervalMs))
    }
    return undefined
  }

  /** 给审批员会话 pin `workspace-write`（与节点会话同款），返回是否成功。 */
  function pinSandbox(agent) {
    const append = agent?.session?.append
    if (typeof append !== 'function') return false
    try {
      append.call(agent.session, 'sandbox/mode', { mode: 'workspace-write' })
      return true
    } catch {
      return false
    }
  }

  /** 一次审批运行：startActivation → await result → 解析结论 → 落审批决定。 */
  async function reviewPlan({ projectId } = {}) {
    if (typeof projectId !== 'string' || projectId === '') return fail('invalid-arguments', 'projectId 必填')
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-approval') {
      return fail('not-awaiting-approval', `项目状态 ${String(project.status)} 不在待审批`)
    }
    const driver = await resolveDriver(project)
    if (driver === undefined) return fail('driver-unavailable', '驱动会话不可用，保留人工审批')

    let summary = null
    if (typeof planService.planSummary === 'function') {
      try {
        const resolved = await planService.planSummary(projectId)
        if (resolved !== null && typeof resolved === 'object' && resolved.ok === true) summary = resolved.summary ?? null
      } catch {
        summary = null
      }
    }
    const nodes = typeof store.listNodes === 'function' ? store.listNodes(projectId) : []
    const gateNodeId = `sys:plan-approval-v${String(Number.isInteger(project.planVersion) ? project.planVersion : 1)}`
    /** 写一条审批审计（agent.log：谁批的/结论/理由/会话 id）。 */
    const recordAudit = async ({ action, projectId: pid, gateNodeId: gid, result: verdict, detail }) => {
      if (audit === null || audit === undefined || typeof audit.record !== 'function') return
      try {
        await audit.record({
          source: 'agent',
          actor: { kind: 'agent', id: detail?.sessionId ?? undefined, label: '计划审批员' },
          action,
          projectId: pid,
          target: gid === '' ? null : { kind: 'node', nodeId: gid },
          result: verdict,
          detail: { ...detail, gateNodeId: gid, planVersion: project.planVersion },
        })
      } catch {
        // 审计失败不影响审批
      }
    }
    const { text } = buildPrompt({ project, summary, nodes, now })
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(limit)
      : undefined

    let activation
    let childSessionId = ''
    try {
      activation = await subagents.startActivation({
        provider,
        label,
        parent: driver,
        cwd: project.cwd,
        prompt: [{ type: 'text', text }],
        delivery: 'caller',
        signal,
        outputSchema,
      })
    } catch (error) {
      return fail('approval-unavailable', `审批员启动失败：${error instanceof Error ? error.message : String(error)}`)
    }
    if (activation === null || typeof activation !== 'object' || typeof activation.result === 'undefined') {
      return fail('approval-unavailable', '审批员未返回执行结果')
    }
    const resultPromise = activation.result
    // 先挂兜底 catch：下面等 live agent/pin 沙箱的这段时间里 result 可能已经 reject，
    // 晚 attach 会变成 unhandledRejection（真实运行时也不会因此中断审批）。
    resultPromise.catch(() => undefined)
    childSessionId = typeof activation.childId === 'string' ? activation.childId : ''
    let sandboxPinned = false
    if (childSessionId !== '') {
      const childAgent = await waitLiveAgent(childSessionId)
      sandboxPinned = childAgent === undefined ? false : pinSandbox(childAgent)
    }

    let result = null
    try {
      result = await resultPromise
    } catch (error) {
      if (typeof activation.dispose === 'function') {
        try { await activation.dispose() } catch { /* ignore */ }
      }
      await recordAudit({ action: 'approval:plan:fallback', projectId, gateNodeId, result: { ok: false, code: 'approval-unavailable' }, detail: { reason: error instanceof Error ? error.message : String(error), sessionId: null } })
      return fail('approval-unavailable', `审批员执行失败：${error instanceof Error ? error.message : String(error)}`)
    }

    let decision = isRecord(result) && isRecord(result.structured) ? result.structured : null
    if (decision === null || typeof decision.approved !== 'boolean') {
      const output = isRecord(result) && Array.isArray(result.output)
        ? result.output.map((block) => (isRecord(block) && typeof block.text === 'string' ? block.text : '')).join('\n')
        : ''
      decision = parseDecision(output)
    }
    if (decision === null || typeof decision.approved !== 'boolean') {
      if (typeof activation.dispose === 'function') {
        try { await activation.dispose() } catch { /* ignore */ }
      }
      await recordAudit({ action: 'approval:plan:fallback', projectId, gateNodeId, result: { ok: false, code: 'approval-unparsed' }, detail: { reason: '审批员输出无法解析', sessionId: childSessionId } })
      return fail('approval-unparsed', '审批员输出无法解析为 {approved, reason}，保留人工审批')
    }
    const reason = nonEmpty(decision.reason) ? decision.reason.trim().slice(0, 2000) : ''
    const expectedVersion = project.planVersion
    // 把审批员会话绑到计划门禁节点：UI 打开该节点「对话」即可看到完整审批思考过程；
    // 绑定后不 dispose（会话成为节点的可追问对话），绑不上才释放。
    let chatBound = false
    if (gateNodeId !== '' && typeof store.setNodeChat === 'function') {
      try {
        const bound = await store.setNodeChat(projectId, gateNodeId, {
          chatSessionId: childSessionId,
          chatParentSessionId: driver.id,
          chatSandboxPinned: sandboxPinned,
        })
        chatBound = bound !== null && typeof bound === 'object' && bound.ok === true
      } catch {
        chatBound = false
      }
    }
    if (!chatBound && typeof activation.dispose === 'function') {
      try { await activation.dispose() } catch { /* ignore */ }
    }
    const decisionInput = {
      projectId,
      expectedVersion,
      ...(decision.approved
        ? { note: `agent-approver: ${reason}`.slice(0, 2000), by: 'agent', approverSessionId: childSessionId }
        : { reason: reason === '' ? '审批员驳回（未给出理由）' : reason }),
    }
    let applied
    try {
      applied = decision.approved
        ? await planService.approvePlan(decisionInput)
        : await planService.rejectPlan(decisionInput)
    } catch (error) {
      await recordAudit({ action: decision.approved ? 'approval:plan:approve' : 'approval:plan:reject', projectId, gateNodeId, result: { ok: false, code: 'approval-apply-failed' }, detail: { reason, sessionId: childSessionId, decisionApplied: false } })
      return fail('approval-apply-failed', `写入审批决定失败：${error instanceof Error ? error.message : String(error)}`, { approved: decision.approved, reason })
    }
    if (applied === null || typeof applied !== 'object' || applied.ok !== true) {
      await recordAudit({ action: decision.approved ? 'approval:plan:approve' : 'approval:plan:reject', projectId, gateNodeId, result: { ok: false, code: isRecord(applied) && typeof applied.code === 'string' ? applied.code : 'approval-apply-failed' }, detail: { reason, sessionId: childSessionId, decisionApplied: false } })
      return fail(
        isRecord(applied) && typeof applied.code === 'string' ? applied.code : 'approval-apply-failed',
        isRecord(applied) && typeof applied.message === 'string' ? applied.message : '写入审批决定失败',
        { approved: decision.approved, reason },
      )
    }
    await recordAudit({
      action: decision.approved ? 'approval:plan:approve' : 'approval:plan:reject',
      projectId,
      gateNodeId,
      result: { ok: true },
      detail: { reason, sessionId: childSessionId, decisionApplied: true, chatBound },
    })
    return {
      ok: true,
      approved: decision.approved,
      reason,
      applied: true,
      project: applied.project ?? store.getProject(projectId),
      planVersion: expectedVersion,
      sessionId: childSessionId,
      chatBound,
    }
  }

  return { reviewPlan }
}
