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
import { buildPlanApprovalPrompt, PLAN_APPROVAL_OUTPUT_SCHEMA } from './plan-prompt.js'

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
  buildPrompt = buildPlanApprovalPrompt,
  outputSchema = PLAN_APPROVAL_OUTPUT_SCHEMA,
  reasoningEffort = DEFAULT_REASONING_EFFORT,
  escalationReasoningEffort = DEFAULT_ESCALATION_REASONING_EFFORT,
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
    /**
     * 转人工时把「为什么等你」写到门禁节点（`lastFail`，卡片显示成「上次 …」）。
     *
     * 重启会丢掉 in-flight 审批（子会话已经没了），门禁就只剩一个 `awaiting-human`；
     * 没有这行说明，用户只看到「待人工」却不知道为什么两个审批员都没放行。
     */
    const annotateNeedsHuman = async (message) => {
      if (typeof store.getNode !== 'function' || typeof store.putNode !== 'function') return false
      try {
        const gate = store.getNode(projectId, gateNodeId)
        if (gate === undefined || gate === null || typeof gate !== 'object') return false
        if (gate.status !== 'awaiting-human') return false
        if (typeof gate.lastFail === 'string' && gate.lastFail !== '') return false
        const written = await store.putNode({
          ...gate,
          lastFail: `自动审批未通过：${String(message)}`.slice(0, 500),
          updatedAt: Date.now(),
        })
        return written !== null && typeof written === 'object' && written.ok === true
      } catch {
        return false
      }
    }

    /**
     * provider 是否接受 `agentOptions`（目前只有 in-process spawn 声明支持）。
     * 明确声明不支持时省略选项；未知 provider 交给 startActivation 自己报错，再由调用方退回重试。
     */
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

    /**
     * 跑一次审批员子会话：startActivation（cwd=项目）→ 等 live → pin →
     * await result → 解析 {approved, reason}。不写 planService、不绑节点。
     *
     * @param {{label: string, escalation?: object}} input
     * @returns {Promise<{ok:true, decision:object, childSessionId:string, sandboxPinned:boolean, activation:object} | {ok:false, code:string, message:string, sessionId?:string}>}
     */
    async function spawnReviewer({ label: reviewerLabel, escalation, onSpawn }) {
      const promptText = escalation === undefined
        ? buildPrompt({ project, summary, nodes, now }).text
        : buildPrompt({ project, summary, nodes, now, escalation }).text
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
      const effort = escalation === undefined ? reasoningEffort : escalationReasoningEffort
      const spec = typeof effort === 'string' && effort !== '' && supportsAgentOptions(provider)
        ? { ...baseSpec, agentOptions: { reasoningEffort: effort } }
        : baseSpec
      let activation
      try {
        activation = await subagents.startActivation(spec)
      } catch (error) {
        if (spec === baseSpec) {
          return { ok: false, code: 'approval-unavailable', message: `审批员启动失败：${error instanceof Error ? error.message : String(error)}` }
        }
        // provider 不支持 agentOptions / 该模型没有这个档位：去掉选项再试一次。
        // 性能优化不能把审批直接打成 fallback，退回默认档仍能出结论（只是可能慢一点）。
        try {
          activation = await subagents.startActivation(baseSpec)
        } catch {
          return { ok: false, code: 'approval-unavailable', message: `审批员启动失败：${error instanceof Error ? error.message : String(error)}` }
        }
      }
      if (activation === null || typeof activation !== 'object' || typeof activation.result === 'undefined') {
        return { ok: false, code: 'approval-unavailable', message: '审批员未返回执行结果' }
      }
      const resultPromise = activation.result
      // 先挂兜底 catch：下面等 live agent/pin 沙箱的这段时间里 result 可能已经 reject，
      // 晚 attach 会变成 unhandledRejection（真实运行时也不会因此中断审批）。
      resultPromise.catch(() => undefined)
      const childSessionId = typeof activation.childId === 'string' ? activation.childId : ''
      if (childSessionId !== '') {
        // 审批员会话一建好就对外可见（state 路由的 `approval`）：UI 立即从「待人工」切到
        // 「自动审批中」，否则用户在审批进行中会误以为需要自己点批准。
        inflight.set(projectId, {
          planVersion: Number.isInteger(project.planVersion) ? project.planVersion : null,
          sessionId: childSessionId,
          startedAt: now(),
          label: reviewerLabel,
        })
      }
      let sandboxPinned = false
      if (childSessionId !== '') {
        const childAgent = await waitLiveAgent(childSessionId)
        sandboxPinned = childAgent === undefined ? false : pinSandbox(childAgent)
      }
      // 会话一建好就通知调用方（终审节点要在复核**进行中**就可见、可点开）。
      if (typeof onSpawn === 'function' && childSessionId !== '') {
        try {
          await onSpawn({ childSessionId, parentSessionId: driver.id, sandboxPinned })
        } catch {
          // 节点写入失败不影响复核本身
        }
      }
      let result = null
      try {
        // 真超时：`signal` 只取消审批员**当次模型调用**，子会话可能继续跑几十步
        // （实测卡在「把驳回理由压到 200 字」的循环里 6 分钟）。这里自己掐表，
        // 超时就释放会话、交回人工审批，绝不让 orch_plan 无限挂着。
        result = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => { resolve(TIMEOUT) }, limit)
          resultPromise.then(
            (value) => { clearTimeout(timer); resolve(value) },
            (error) => { clearTimeout(timer); reject(error) },
          )
        })
      } catch (error) {
        inflight.delete(projectId)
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
      inflight.delete(projectId)
      if (result === TIMEOUT) {
        if (typeof activation.dispose === 'function') {
          try { await activation.dispose() } catch { /* ignore */ }
        }
        return {
          ok: false,
          code: 'approval-timeout',
          message: `审批员 ${String(Math.round(limit / 1000))}s 未给出结论，已转人工审批`,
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
        return { ok: false, code: 'approval-unparsed', message: '审批员输出无法解析为 {approved, reason}，保留人工审批', sessionId: childSessionId }
      }
      return { ok: true, decision, childSessionId, sandboxPinned, activation }
    }

    const first = await spawnReviewer({ label })
    if (first.ok !== true) {
      await recordAudit({ action: 'approval:plan:fallback', projectId, gateNodeId, result: { ok: false, code: first.code }, detail: { reason: first.message, sessionId: first.sessionId ?? null } })
      // 超时/不可用/解析失败也要说清楚「为什么这次没自动通过」：否则门禁只剩一个
      // awaiting-human，用户点开对话只看到 READY 引导会话，根本不知道审批员跑过没有。
      await annotateNeedsHuman(first.message)
      return fail(first.code, first.message)
    }
    const { decision, childSessionId, sandboxPinned, activation } = first
    // 理由软上限 200 字（与 prompt 一致）：审批员不必精确计数，超出的在这里截断。
    const reason = nonEmpty(decision.reason) ? decision.reason.trim().slice(0, 200) : ''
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
        : {
            reason: reason === '' ? '审批员驳回（未给出理由）' : reason,
            // 记录审批员会话（与 approve 对称）：门禁「对话」靠它找回审批现场。
            by: 'agent',
            approverSessionId: childSessionId,
          }),
    }
    let applied
    let secondSessionId = ''
    let secondReview = null
    try {
      if (decision.approved !== true) {
        applied = await planService.rejectPlan(decisionInput)
      } else {
        applied = await planService.approvePlan(decisionInput)
        const escalation = isRecord(applied) && isRecord(applied.escalation) ? applied.escalation : null
        // 双人复核：只有「唯一软失败 = P-08 且 high 风险」才再派一名独立审批员；
        // critical、其它软失败、复核驳回/不可用都保留人工审批。
        const needsSecondReview = isRecord(applied) && applied.ok !== true && applied.code === 'needs-human'
          && escalation !== null && escalation.riskOnly === true && escalation.riskClass === 'high'
        if (needsSecondReview) {
          // 终审是**兄弟门禁节点**：在复核进行中就落库（running + 绑定审批员会话），
          // 画布、子智能体列表、对话都能看到这次终审；结束再收尾成 done/blocked。
          const second = await spawnReviewer({
            label: `${label}（复核）`,
            escalation,
            onSpawn: async ({ childSessionId, parentSessionId, sandboxPinned }) => {
              if (typeof planService.beginFinalReview !== 'function') return
              await planService.beginFinalReview({
                projectId,
                sessionId: childSessionId,
                parentSessionId,
                sandboxPinned,
                reason: Array.isArray(escalation.reasons) ? escalation.reasons.join('；') : '',
              })
            },
          })
          secondSessionId = second.ok === true ? second.childSessionId : ''
          if (typeof planService.finishFinalReview === 'function') {
            try {
              await planService.finishFinalReview({
                projectId,
                approved: second.ok === true && second.decision.approved === true,
                reason: second.ok === true ? second.decision.reason : second.message,
              })
            } catch {
              // 收尾失败不改变已定的审批结论（节点停在 running 会被启动修复收敛）
            }
          }
          if (second.ok === true) {
            if (typeof second.activation.dispose === 'function') {
              try { await second.activation.dispose() } catch { /* ignore */ }
            }
            secondReview = {
              approved: second.decision.approved === true,
              reason: nonEmpty(second.decision.reason) ? second.decision.reason.trim().slice(0, 2000) : '',
              sessionId: second.childSessionId,
            }
            applied = secondReview.approved
              ? await planService.approvePlan({
                  projectId,
                  expectedVersion,
                  note: `agent-approver(two-agent): ${reason} / review: ${secondReview.reason}`.slice(0, 2000),
                  by: 'agent',
                  approverSessionId: childSessionId,
                  secondApproverSessionId: second.childSessionId,
                })
              : {
                  ok: false,
                  code: 'needs-human',
                  message: `复核审批员未通过：${secondReview.reason === '' ? '未给出理由' : secondReview.reason}`,
                  escalation,
                }
          } else {
            applied = { ok: false, code: 'needs-human', message: `复核审批员不可用：${second.message}`, escalation }
          }
        }
      }
    } catch (error) {
      await recordAudit({ action: decision.approved ? 'approval:plan:approve' : 'approval:plan:reject', projectId, gateNodeId, result: { ok: false, code: 'approval-apply-failed' }, detail: { reason, sessionId: childSessionId, secondSessionId: secondSessionId === '' ? null : secondSessionId, decisionApplied: false } })
      return fail('approval-apply-failed', `写入审批决定失败：${error instanceof Error ? error.message : String(error)}`, { approved: decision.approved, reason })
    }
    if (applied === null || typeof applied !== 'object' || applied.ok !== true) {
      // 转人工（策略升级 / 复核驳回 / 门禁状态变化）：把理由落到门禁上，重启后也能解释。
      if (isRecord(applied) && applied.code === 'needs-human') {
        await annotateNeedsHuman(typeof applied.message === 'string' && applied.message !== '' ? applied.message : '需要人工裁决')
      }
      await recordAudit({
        action: decision.approved ? 'approval:plan:approve' : 'approval:plan:reject',
        projectId,
        gateNodeId,
        result: { ok: false, code: isRecord(applied) && typeof applied.code === 'string' ? applied.code : 'approval-apply-failed' },
        detail: { reason, sessionId: childSessionId, secondSessionId: secondSessionId === '' ? null : secondSessionId, secondReview, decisionApplied: false },
      })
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
      detail: {
        reason,
        sessionId: childSessionId,
        secondSessionId: secondSessionId === '' ? null : secondSessionId,
        secondReview,
        decisionApplied: true,
        chatBound,
        review: secondReview === null ? 'single-agent' : 'two-agent',
      },
    })
    return {
      ok: true,
      approved: decision.approved,
      reason,
      applied: true,
      project: applied.project ?? store.getProject(projectId),
      planVersion: expectedVersion,
      sessionId: childSessionId,
      ...(secondSessionId === '' ? {} : { secondSessionId }),
      review: secondReview === null ? 'single-agent' : 'two-agent',
      chatBound,
    }
  }

  /**
   * 审批进行中快照（只读）。UI 用它把 `sys:plan-approval-vN` 门禁从「待人工处理」
   * 切成「自动审批中」，并展示审批员会话 / 已耗时。
   *
   * @param {string} projectId
   * @returns {{inFlight: boolean, planVersion: number|null, sessionId: string|null,
   *   startedAt: number|null, label: string|null, elapsedMs: number}}
   */
  function statusOf(projectId) {
    const record = typeof projectId === 'string' ? inflight.get(projectId) : undefined
    if (record === undefined) {
      return { inFlight: false, planVersion: null, sessionId: null, startedAt: null, label: null, elapsedMs: 0 }
    }
    const startedAt = Number.isFinite(record.startedAt) ? record.startedAt : null
    return {
      inFlight: true,
      planVersion: Number.isInteger(record.planVersion) ? record.planVersion : null,
      sessionId: typeof record.sessionId === 'string' && record.sessionId !== '' ? record.sessionId : null,
      startedAt,
      label: typeof record.label === 'string' ? record.label : null,
      elapsedMs: startedAt === null ? 0 : Math.max(0, now() - startedAt),
    }
  }

  return { reviewPlan, statusOf }
}
