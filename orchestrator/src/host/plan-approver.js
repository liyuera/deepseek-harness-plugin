/**
 * 计划审批员（P6-17）：把 `sys:plan-approval-v*` 的「人工审批」交给一个**子代理审批员**。
 *
 * 为什么不是「引擎自动批准」：自动批准等于没审；审批员子代理会读计划摘要/节点清单/风险，
 * 给出 `{approved, reason}`，驳回理由回传给规划代理修改计划。人工审批入口仍然保留：
 * 审批员不可用（驱动不在/输出解析失败/超时）时，计划停在 `awaiting-approval`，UI 卡片可手动批。
 *
 * 高风险双人复核：策略把计划判为 `high` 且唯一软失败是 P-08 时，第一名审批员通过后
 * 再派一名**独立子会话**盲审；两票通过才自动生效。`critical`、复核驳回/不可用时仍转人工。
 *
 * 生命周期：直接 `subagents.startActivation` 一个一次性子会话（`delivery:'caller'`，cwd=项目目录，
 * 带 `outputSchema` 请求结构化结论），await 结果后 dispose；第一名审批员的会话绑定到门禁节点
 * 供 UI 回看，复核会话审完即释放；不占调度容量。
 */
import { buildPlanApprovalPrompt, partitionApprovalChunks, PLAN_APPROVAL_OUTPUT_SCHEMA } from './plan-prompt.js'
import { REVIEWER_PRESET_ID, startActivationWithPreset } from './agent-presets.js'

export const PLAN_APPROVER_PROVIDER = 'spawn'
export const PLAN_APPROVER_LABEL = 'Lattice 计划审批员'
const DEFAULT_TIMEOUT_MS = 180_000
/**
 * 审批是**限时判断题**，不是全文审稿：实测跟随会话的 `reasoningEffort: max` 会让审批员
 * 把 180s 全花在推理里逐条穷举「计划里缺少什么」（单步 128k 字符推理、一句结论都没输出），
 * 最后超时转人工。降到 low 档后（配合 plan-prompt 的限时/禁止穷举约束）才能在时限内出结论。
 * 高风险的第二名复核看的东西更多，留 high 档。
 */
const DEFAULT_REASONING_EFFORT = 'low'
const DEFAULT_ESCALATION_REASONING_EFFORT = 'high'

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
  onPresetFallback,
  buildPrompt = buildPlanApprovalPrompt,
  outputSchema = PLAN_APPROVAL_OUTPUT_SCHEMA,
  reasoningEffort = DEFAULT_REASONING_EFFORT,
  escalationReasoningEffort = DEFAULT_ESCALATION_REASONING_EFFORT,
} = {}) {
  if (planService === null || typeof planService !== 'object'
    || typeof planService.passApproval !== 'function'
    || typeof planService.rejectPlan !== 'function'
    || typeof planService.beginFinalReview !== 'function'
    || typeof planService.finishFinalReview !== 'function'
    || typeof planService.beginSubApproval !== 'function'
    || typeof planService.finishSubApproval !== 'function') {
    throw new TypeError('createPlanApprover({ planService }) requires passApproval/rejectPlan/beginFinalReview/finishFinalReview/beginSubApproval/finishSubApproval')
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
  /**
   * 审批进行中快照（projectId → { planVersion, sessionId, startedAt, label }）。
   *
   * 为什么放在内存里：这是「审批员子会话正在跑」的瞬时事实，进程重启时审批本身也一起
   * 消失了（门禁仍在 awaiting-human，等下一次 orch_plan 或人工），没有持久化价值。
   * UI 靠 `statusOf()` 把门禁节点渲染成「自动审批中」，而不是「待人工处理」。
   */
  const inflight = new Map()
  /** 审批等待的结果哨兵：与真实子会话结果（对象）区分开。 */
  const TIMEOUT = Symbol('plan-approver-timeout')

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
    // 租约可能来自旧版本的跨工作区会话：cwd 已知且不匹配时不要拿它当父会话。
    const leasedCwd = typeof leased?.session?.header?.cwd === 'string' ? leased.session.header.cwd : ''
    if (leased !== undefined && (leasedCwd === '' || leasedCwd === project.cwd)) return leased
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

  function supportsAgentOptions(name) {
    if (typeof subagents.getProvider !== 'function') return true
    try {
      const found = subagents.getProvider(name)
      if (found === null || found === undefined || typeof found !== 'object') return true
      const capabilities = found.capabilities
      if (capabilities === null || capabilities === undefined || typeof capabilities !== 'object') return true
      return capabilities.agentOptions !== false
    } catch {
      return true
    }
  }

  function makeAudit(projectId, gateNodeId, planVersion) {
    return async ({ action, result, detail }) => {
      if (audit === null || audit === undefined || typeof audit.record !== 'function') return
      try {
        await audit.record({
          source: 'agent',
          actor: { kind: 'agent', id: detail?.sessionId ?? undefined, label: '计划审批员' },
          action,
          projectId,
          target: gateNodeId === '' ? null : { kind: 'node', nodeId: gateNodeId },
          result,
          detail: { ...detail, gateNodeId, planVersion },
        })
      } catch {
        // 审计失败不影响审批
      }
    }
  }

  async function annotateNeedsHuman(projectId, gateNodeId, message, prefix = '自动审批未通过') {
    if (typeof store.getNode !== 'function' || typeof store.putNode !== 'function') return false
    try {
      const gate = store.getNode(projectId, gateNodeId)
      if (gate === undefined || gate === null || typeof gate !== 'object') return false
      if (gate.status !== 'awaiting-human') return false
      if (typeof gate.lastFail === 'string' && gate.lastFail !== '') return false
      const written = await store.putNode({
        ...gate,
        lastFail: `${prefix}：${String(message)}`.slice(0, 500),
        updatedAt: Date.now(),
      })
      return written !== null && typeof written === 'object' && written.ok === true
    } catch {
      return false
    }
  }

  /**
   * 跑一次审批员子会话：startActivation（cwd=项目）→ 等 live → pin →
   * await result → 解析 {approved, reason}。不写 planService、不绑节点。
   */
  async function spawnReviewerOnce({ project, projectId, driver, label: reviewerLabel, promptText, effort, onSpawn }) {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(limit)
      : undefined
    const baseSpec = {
      provider,
      label: reviewerLabel,
      parent: driver,
      cwd: project.cwd,
      prompt: [{ type: 'text', text: promptText }],
      delivery: 'caller',
      signal,
      outputSchema,
    }
    const spec = typeof effort === 'string' && effort !== '' && supportsAgentOptions(provider)
      ? { ...baseSpec, agentOptions: { reasoningEffort: effort } }
      : baseSpec
    let activation
    try {
      activation = await startActivationWithPreset(subagents, spec, REVIEWER_PRESET_ID, onPresetFallback)
    } catch (error) {
      if (spec === baseSpec) {
        return { ok: false, code: 'approval-unavailable', message: `审批员启动失败：${error instanceof Error ? error.message : String(error)}` }
      }
      try {
        activation = await startActivationWithPreset(subagents, baseSpec, REVIEWER_PRESET_ID, onPresetFallback)
      } catch {
        return { ok: false, code: 'approval-unavailable', message: `审批员启动失败：${error instanceof Error ? error.message : String(error)}` }
      }
    }
    if (activation === null || typeof activation !== 'object' || typeof activation.result === 'undefined') {
      return { ok: false, code: 'approval-unavailable', message: '审批员未返回执行结果' }
    }
    const resultPromise = activation.result
    resultPromise.catch(() => undefined)
    const childSessionId = typeof activation.childId === 'string' ? activation.childId : ''
    const current = inflight.get(projectId)
    if (current !== undefined && childSessionId !== '') {
      current.sessionId = childSessionId
      current.label = reviewerLabel
    }
    let sandboxPinned = false
    if (childSessionId !== '') {
      const childAgent = await waitLiveAgent(childSessionId)
      sandboxPinned = childAgent === undefined ? false : pinSandbox(childAgent)
    }
    if (typeof onSpawn === 'function' && childSessionId !== '') {
      try {
        await onSpawn({ childSessionId, parentSessionId: driver.id, sandboxPinned })
      } catch {
        // 节点写入失败不影响复核本身
      }
    }
    let result = null
    try {
      result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { resolve(TIMEOUT) }, limit)
        resultPromise.then(
          (value) => { clearTimeout(timer); resolve(value) },
          (error) => { clearTimeout(timer); reject(error) },
        )
      })
    } catch (error) {
      if (typeof activation.dispose === 'function') {
        try { await activation.dispose() } catch { /* ignore */ }
      }
      return {
        ok: false,
        code: 'approval-unavailable',
        message: `审批员执行失败：${error instanceof Error ? error.message : String(error)}`,
        sessionId: childSessionId,
      }
    }
    if (result === TIMEOUT) {
      if (typeof activation.dispose === 'function') {
        try { await activation.dispose() } catch { /* ignore */ }
      }
      return {
        ok: false,
        code: 'approval-timeout',
        message: `审批员 ${String(Math.round(limit / 1000))}s 未给出结论`,
        sessionId: childSessionId,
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
      if (typeof activation.dispose === 'function') {
        try { await activation.dispose() } catch { /* ignore */ }
      }
      return { ok: false, code: 'approval-unparsed', message: '审批员输出无法解析为 {approved, reason}', sessionId: childSessionId }
    }
    return { ok: true, decision, childSessionId, sandboxPinned, activation }
  }

  /** 基础设施失败（超时/不可用/解析失败）换新会话重试一次；审批结论不重试。 */
  async function spawnReviewer(input) {
    const first = await spawnReviewerOnce(input)
    if (first.ok !== false) return first
    if (!['approval-timeout', 'approval-unavailable', 'approval-unparsed'].includes(first.code)) return first
    return spawnReviewerOnce(input)
  }

  const aggregateReason = (leadReason, chunkResults) => {
    const parts = []
    if (typeof leadReason === 'string' && leadReason.trim() !== '') parts.push(leadReason.trim())
    for (const item of chunkResults) {
      if (item.approved === true) continue
      const note = typeof item.reason === 'string' && item.reason.trim() !== '' ? item.reason.trim() : '未给出理由'
      parts.push(`[分片 ${String(item.index)}/${String(item.total)}] ${note}`)
    }
    return parts.join('；').slice(0, 2000)
  }

  async function runFinalStage({ projectId, project, run, driver, summary, nodes, approval }) {
    run.stage = 'final-review'
    const promptText = buildPrompt({
      project,
      summary,
      nodes,
      now,
      mode: 'final',
      approval: { approved: true, reason: approval.reason },
    }).text
    const spawned = await spawnReviewer({
      project,
      projectId,
      driver,
      label: `${label}（终审）`,
      promptText,
      effort: escalationReasoningEffort,
      onSpawn: async ({ childSessionId, parentSessionId, sandboxPinned }) => {
        await planService.beginFinalReview({
          projectId,
          expectedVersion: run.planVersion,
          sessionId: childSessionId,
          parentSessionId,
          sandboxPinned,
          reason: approval.reason,
        })
      },
    })
    run.finalReview = { sessionId: spawned.ok === true ? spawned.childSessionId : null }
    if (spawned.ok !== true) {
      await planService.finishFinalReview({
        projectId,
        expectedVersion: run.planVersion,
        approved: false,
        unavailable: true,
        reason: spawned.message,
        sessionId: null,
      })
      return { ok: false, code: 'final-review-unavailable', message: spawned.message }
    }
    const finished = await planService.finishFinalReview({
      projectId,
      expectedVersion: run.planVersion,
      approved: spawned.decision.approved === true,
      reason: spawned.decision.reason,
      sessionId: spawned.childSessionId,
      by: 'agent',
    })
    if (finished.ok !== true) return finished
    return {
      ...finished,
      approved: spawned.decision.approved === true,
      review: 'final-review',
      finalReviewSessionId: spawned.childSessionId,
      reason: typeof spawned.decision.reason === 'string' ? spawned.decision.reason : '',
    }
  }

  async function runApproval({ projectId, project, run }) {
    const gateNodeId = `sys:plan-approval-v${String(run.planVersion)}`
    const recordAudit = makeAudit(projectId, gateNodeId, run.planVersion)
    const annotate = async (message, prefix) => {
      await annotateNeedsHuman(projectId, gateNodeId, message, prefix)
    }

    const driver = await resolveDriver(project)
    if (driver === undefined) {
      await annotate('驱动会话不可用', '自动审批未启动')
      return { ok: false, code: 'driver-unavailable', message: '驱动会话不可用，保留人工最终裁决' }
    }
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
    const partition = partitionApprovalChunks(nodes)
    const chunkResults = []

    if (partition.needsSplit === true) {
      const results = await Promise.all(partition.chunks.map(async (chunk) => {
        const created = await planService.beginSubApproval({
          projectId,
          expectedVersion: run.planVersion,
          index: chunk.index,
          total: chunk.total,
          nodeIds: chunk.nodeIds,
        })
        if (created.ok !== true) {
          return { ok: false, code: 'storage-failed', message: created.message ?? '分片节点写入失败', index: chunk.index, total: chunk.total, nodeIds: chunk.nodeIds }
        }
        const promptText = buildPrompt({
          project,
          summary,
          nodes: chunk.nodes,
          now,
          mode: 'chunk',
          chunk: { index: chunk.index, total: chunk.total },
        }).text
        const spawned = await spawnReviewer({
          project,
          projectId,
          driver,
          label: `${label}（分片 ${String(chunk.index)}/${String(chunk.total)}）`,
          promptText,
          effort: reasoningEffort,
          onSpawn: async ({ childSessionId, parentSessionId, sandboxPinned }) => {
            await planService.beginSubApproval({
              projectId,
              expectedVersion: run.planVersion,
              index: chunk.index,
              total: chunk.total,
              sessionId: childSessionId,
              parentSessionId,
              sandboxPinned,
              nodeIds: chunk.nodeIds,
            })
          },
        })
        const approved = spawned.ok === true && spawned.decision.approved === true
        const reason = spawned.ok === true
          ? (typeof spawned.decision.reason === 'string' ? spawned.decision.reason : '')
          : spawned.message
        await planService.finishSubApproval({
          projectId,
          expectedVersion: run.planVersion,
          index: chunk.index,
          approved,
          reason,
        })
        if (spawned.ok === true && spawned.childSessionId !== '') {
          run.chunks.push({
            index: chunk.index,
            total: chunk.total,
            nodeId: `sys:plan-approval-v${String(run.planVersion)}-sub-${String(chunk.index)}`,
            sessionId: spawned.childSessionId,
            label: `分片 ${String(chunk.index)}/${String(chunk.total)}`,
          })
        }
        if (spawned.ok !== true) {
          return { ok: false, code: spawned.code, message: spawned.message, index: chunk.index, total: chunk.total, nodeIds: chunk.nodeIds }
        }
        return {
          ok: true,
          index: chunk.index,
          total: chunk.total,
          approved,
          reason,
          nodeIds: chunk.nodeIds,
          sessionId: spawned.childSessionId,
        }
      }))
      chunkResults.push(...results)
      const failed = results.find((item) => item.ok !== true)
      if (failed !== undefined) {
        await annotate(`分片 ${String(failed.index)}/${String(failed.total)} 不可用：${String(failed.message)}`, '自动审批不可用')
        await recordAudit({ action: 'approval:plan:fallback', result: { ok: false, code: failed.code ?? 'approval-unavailable' }, detail: { reason: failed.message } })
        return { ok: false, code: 'approval-unavailable', message: `分片 ${String(failed.index)}/${String(failed.total)} 不可用：${String(failed.message)}` }
      }
    }

    const chunkSummaries = chunkResults.map((item) => ({
      index: item.index,
      total: item.total,
      approved: item.approved === true,
      reason: item.reason,
      nodeIds: item.nodeIds,
    }))
    const leadPrompt = buildPrompt({
      project,
      summary,
      nodes,
      now,
      mode: chunkSummaries.length > 0 ? 'lead' : 'single',
      chunks: chunkSummaries,
    }).text
    const lead = await spawnReviewer({
      project,
      projectId,
      driver,
      label,
      promptText: leadPrompt,
      effort: reasoningEffort,
      onSpawn: async ({ childSessionId, parentSessionId, sandboxPinned }) => {
        if (gateNodeId === '' || typeof store.setNodeChat !== 'function') return
        await store.setNodeChat(projectId, gateNodeId, {
          chatSessionId: childSessionId,
          chatParentSessionId: parentSessionId,
          chatSandboxPinned: sandboxPinned,
        })
      },
    })
    if (lead.ok !== true) {
      await annotate(lead.message, '自动审批不可用')
      await recordAudit({ action: 'approval:plan:fallback', result: { ok: false, code: lead.code }, detail: { reason: lead.message, sessionId: lead.sessionId ?? null } })
      return { ok: false, code: lead.code, message: lead.message }
    }
    const chunkRejected = chunkResults.some((item) => item.ok !== true || item.approved !== true)
    const approved = lead.decision.approved === true && chunkRejected !== true
    const reason = aggregateReason(lead.decision.reason, chunkSummaries)
    const base = {
      planVersion: run.planVersion,
      sessionId: lead.childSessionId,
      reason,
      ...(chunkSummaries.length > 0 ? { chunks: chunkSummaries } : {}),
    }

    if (approved !== true) {
      const rejected = await planService.rejectPlan({
        projectId,
        expectedVersion: run.planVersion,
        reason: reason === '' ? '审批员驳回（未给出理由）' : reason,
        by: 'agent',
        approverSessionId: lead.childSessionId,
      })
      await recordAudit({
        action: 'approval:plan:reject',
        result: { ok: rejected.ok === true },
        detail: { reason, sessionId: lead.childSessionId, chunks: chunkSummaries },
      })
      return {
        ok: rejected.ok === true,
        approved: false,
        applied: rejected.ok === true,
        review: chunkSummaries.length > 0 ? 'chunked' : 'single-agent',
        ...base,
        ...(rejected.ok === true ? { project: rejected.project } : { message: rejected.message, code: rejected.code }),
      }
    }

    const passed = await planService.passApproval({
      projectId,
      expectedVersion: run.planVersion,
      note: reason,
      approverSessionId: lead.childSessionId,
    })
    if (passed.ok !== true) {
      if (passed.code === 'needs-human') {
        await annotate(typeof passed.message === 'string' ? passed.message : '策略要求人工最终裁决', '策略要求人工审批')
        await recordAudit({ action: 'approval:plan:needs-human', result: { ok: false, code: 'needs-human' }, detail: { reason: passed.message, sessionId: lead.childSessionId } })
        return { ok: false, code: 'needs-human', message: typeof passed.message === 'string' ? passed.message : '策略要求人工最终裁决' }
      }
      if (passed.code === 'policy-reject') {
        const rejected = await planService.rejectPlan({
          projectId,
          expectedVersion: run.planVersion,
          reason: typeof passed.message === 'string' ? passed.message : '策略拒绝计划',
          by: 'agent',
          approverSessionId: lead.childSessionId,
        })
        await recordAudit({ action: 'approval:plan:reject', result: { ok: rejected.ok === true }, detail: { reason: passed.message, sessionId: lead.childSessionId, policy: true } })
        return {
          ok: rejected.ok === true,
          approved: false,
          applied: rejected.ok === true,
          policyRejected: true,
          review: chunkSummaries.length > 0 ? 'chunked' : 'single-agent',
          ...base,
        }
      }
      await annotate(typeof passed.message === 'string' ? passed.message : '审批阶段落库失败', '自动审批不可用')
      return { ok: false, code: passed.code ?? 'approval-failed', message: typeof passed.message === 'string' ? passed.message : '审批阶段落库失败' }
    }

    await recordAudit({
      action: 'approval:plan:passed',
      result: { ok: true },
      detail: { reason, sessionId: lead.childSessionId, chunks: chunkSummaries },
    })
    const final = await runFinalStage({ projectId, project, run, driver, summary, nodes, approval: { reason } })
    return {
      ...base,
      ...final,
      applied: final.ok === true,
    }
  }

  /**
   * 一次审批运行：审批阶段（分片并行 → 汇总）→ 自动通过 → 终审。
   * 只有一个 inflight；失败/需要人时不自动驳回（策略 reject 除外）。
   */
  async function reviewPlan({ projectId } = {}) {
    if (typeof projectId !== 'string' || projectId === '') return fail('invalid-arguments', 'projectId 必填')
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-approval') {
      return fail('not-awaiting-approval', `项目状态 ${String(project.status)} 不在待审批`)
    }
    if (inflight.has(projectId)) return fail('approval-in-flight', '审批已在进行中')
    const run = {
      planVersion: project.planVersion,
      stage: 'approval',
      sessionId: null,
      label: null,
      startedAt: now(),
      chunks: [],
      finalReview: null,
    }
    inflight.set(projectId, run)
    try {
      return await runApproval({ projectId, project, run })
    } catch (error) {
      return fail('approval-failed', `审批流程异常：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      if (inflight.get(projectId) === run) inflight.delete(projectId)
    }
  }

  /** 重试审批：复用同一版本与同一批子节点，换新会话重跑。 */
  async function retryApproval({ projectId } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-approval') return fail('not-awaiting-approval', '项目不在等待审批状态')
    if (inflight.has(projectId)) return fail('approval-in-flight', '审批已在进行中')
    const gateNodeId = `sys:plan-approval-v${String(project.planVersion)}`
    const gate = store.getNode(projectId, gateNodeId)
    if (gate === undefined || gate.status !== 'awaiting-human') return fail('gate-not-open', '审批门禁不在等待状态')
    if (typeof gate.lastFail === 'string' && gate.lastFail !== '') {
      await store.putNode({ ...gate, lastFail: '', updatedAt: Date.now() })
    }
    return reviewPlan({ projectId })
  }

  /** 重试终审：终审员不可用后重新派一个终审会话；人工批准仍走 planService.finishFinalReview(by:'user')。 */
  async function retryFinalReview({ projectId } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-final-review') return fail('not-awaiting-final-review', '项目不在等待终审状态')
    if (inflight.has(projectId)) return fail('approval-in-flight', '审批/终审已在进行中')
    const driver = await resolveDriver(project)
    if (driver === undefined) return fail('driver-unavailable', '驱动会话不可用，保留人工最终裁决')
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
    const run = {
      planVersion: project.planVersion,
      stage: 'final-review',
      sessionId: null,
      label: null,
      startedAt: now(),
      chunks: [],
      finalReview: null,
    }
    inflight.set(projectId, run)
    try {
      return await runFinalStage({ projectId, project, run, driver, summary, nodes, approval: { reason: '人工重试终审' } })
    } finally {
      if (inflight.get(projectId) === run) inflight.delete(projectId)
    }
  }

  /**
   * 审批/终审状态快照（只读）。UI 用它把门禁渲染成「自动审批中 / 需要人工 / 终审中」。
   */
  function statusOf(projectId) {
    const record = typeof projectId === 'string' ? inflight.get(projectId) : undefined
    const project = typeof projectId === 'string' ? store.getProject(projectId) : undefined
    const planVersion = project !== undefined && Number.isInteger(project.planVersion) ? project.planVersion : null
    const gateNodeId = planVersion === null ? '' : `sys:plan-approval-v${String(planVersion)}`
    const gate = project !== undefined && gateNodeId !== '' ? store.getNode(projectId, gateNodeId) : undefined
    const finalNode = project !== undefined ? store.getNode(projectId, 'sys:plan-final-review') : undefined
    const needsHumanApproval = record === undefined
      && project?.status === 'awaiting-approval'
      && gate !== undefined
      && gate.status === 'awaiting-human'
      && typeof gate.lastFail === 'string'
      && gate.lastFail !== ''
    const needsHumanFinal = record === undefined
      && project?.status === 'awaiting-final-review'
      && finalNode !== undefined
      && ['blocked', 'awaiting-human'].includes(finalNode.status)
    const finalReview = record?.finalReview !== undefined && record.finalReview !== null
      ? record.finalReview
      : (finalNode !== undefined ? { nodeId: finalNode.id, sessionId: finalNode.chatSessionId ?? null } : null)
    if (record === undefined) {
      return {
        inFlight: false,
        stage: null,
        planVersion,
        sessionId: null,
        label: null,
        startedAt: null,
        elapsedMs: 0,
        chunks: [],
        finalReview,
        needsHuman: { approval: needsHumanApproval, finalReview: needsHumanFinal },
      }
    }
    const startedAt = Number.isFinite(record.startedAt) ? record.startedAt : null
    return {
      inFlight: true,
      stage: record.stage ?? 'approval',
      planVersion: Number.isInteger(record.planVersion) ? record.planVersion : null,
      sessionId: typeof record.sessionId === 'string' && record.sessionId !== '' ? record.sessionId : null,
      label: typeof record.label === 'string' ? record.label : null,
      startedAt,
      elapsedMs: startedAt === null ? 0 : Math.max(0, now() - startedAt),
      chunks: Array.isArray(record.chunks) ? record.chunks.slice() : [],
      finalReview,
      needsHuman: { approval: false, finalReview: false },
    }
  }

  return { reviewPlan, retryApproval, retryFinalReview, statusOf }
}
