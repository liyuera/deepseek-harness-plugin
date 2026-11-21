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
    const { text } = buildPrompt({ project, summary, nodes, now })
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(limit)
      : undefined

    let activation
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

    let result = null
    try {
      result = await activation.result
    } catch (error) {
      return fail('approval-unavailable', `审批员执行失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      if (typeof activation.dispose === 'function') {
        try { await activation.dispose() } catch { /* 释放失败不影响审批结论 */ }
      }
    }

    let decision = isRecord(result) && isRecord(result.structured) ? result.structured : null
    if (decision === null || typeof decision.approved !== 'boolean') {
      const output = isRecord(result) && Array.isArray(result.output)
        ? result.output.map((block) => (isRecord(block) && typeof block.text === 'string' ? block.text : '')).join('\n')
        : ''
      decision = parseDecision(output)
    }
    if (decision === null || typeof decision.approved !== 'boolean') {
      return fail('approval-unparsed', '审批员输出无法解析为 {approved, reason}，保留人工审批')
    }
    const reason = nonEmpty(decision.reason) ? decision.reason.trim().slice(0, 2000) : ''
    const expectedVersion = project.planVersion
    const decisionInput = {
      projectId,
      expectedVersion,
      ...(decision.approved ? { note: `agent-approver: ${reason}`.slice(0, 2000) } : { reason: reason === '' ? '审批员驳回（未给出理由）' : reason }),
    }
    let applied
    try {
      applied = decision.approved
        ? await planService.approvePlan(decisionInput)
        : await planService.rejectPlan(decisionInput)
    } catch (error) {
      return fail('approval-apply-failed', `写入审批决定失败：${error instanceof Error ? error.message : String(error)}`, { approved: decision.approved, reason })
    }
    if (applied === null || typeof applied !== 'object' || applied.ok !== true) {
      return fail(
        isRecord(applied) && typeof applied.code === 'string' ? applied.code : 'approval-apply-failed',
        isRecord(applied) && typeof applied.message === 'string' ? applied.message : '写入审批决定失败',
        { approved: decision.approved, reason },
      )
    }
    return {
      ok: true,
      approved: decision.approved,
      reason,
      applied: true,
      project: applied.project ?? store.getProject(projectId),
      planVersion: expectedVersion,
    }
  }

  return { reviewPlan }
}
