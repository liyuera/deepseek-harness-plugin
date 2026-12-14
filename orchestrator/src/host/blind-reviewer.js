/**
 * 盲评审查者（S2/S3 遗留）：用一个一次性子代理审查「节点契约 + 改动面 + checks + 证据」，
 * 不把开发 agent 的自述交给它（见 engine/blind-review.js），结论落 `blind-review` 决策。
 *
 * 生命周期：startActivation（delivery caller、cwd=项目目录、outputSchema）→ await →
 * dispose；不绑定节点会话、不参与调度，属于只读审计。
 */
import {
  BLIND_REVIEW_OUTPUT_SCHEMA, buildBlindReviewInput, buildBlindReviewPrompt, parseBlindReviewOutput,
} from './engine/blind-review.js'
import { issueDecision } from './engine/decision.js'
import { REVIEWER_PRESET_ID, startActivationWithPreset } from './agent-presets.js'

export const BLIND_REVIEWER_PROVIDER = 'spawn'
export const BLIND_REVIEWER_LABEL = 'Lattice 盲评审查者'
const DEFAULT_TIMEOUT_MS = 180_000

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const fail = (code, message, extra) => ({ ok: false, code, message, ...(extra === undefined ? {} : { extra }) })
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store
 * @param {{get: Function}} deps.agents
 * @param {{startActivation: Function}} deps.subagents
 * @param {(cwd: string) => Promise<{ok:boolean, sessionId?:string}>} [deps.ensureDriver]
 * @param {{record: Function}} [deps.audit]
 * @param {() => number} [deps.now]
 * @param {number} [deps.timeoutMs]
 * @param {string} [deps.provider]
 * @param {string} [deps.label]
 * @param {Function} [deps.buildInput]
 * @param {Function} [deps.buildPrompt]
 * @param {object} [deps.outputSchema]
 */
export function createBlindReviewer({
  store,
  agents,
  subagents,
  ensureDriver,
  audit,
  now = Date.now,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  provider = BLIND_REVIEWER_PROVIDER,
  label = BLIND_REVIEWER_LABEL,
  buildInput = buildBlindReviewInput,
  buildPrompt = buildBlindReviewPrompt,
  outputSchema = BLIND_REVIEW_OUTPUT_SCHEMA,
  onPresetFallback,
} = {}) {
  if (store === null || typeof store !== 'object' || typeof store.getProject !== 'function') {
    throw new TypeError('createBlindReviewer({ store }) requires the opened store')
  }
  if (agents === null || typeof agents !== 'object' || typeof agents.get !== 'function') {
    throw new TypeError('createBlindReviewer({ agents }) requires agents.get')
  }
  if (subagents === null || typeof subagents !== 'object' || typeof subagents.startActivation !== 'function') {
    throw new TypeError('createBlindReviewer({ subagents }) requires startActivation')
  }
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())
  const limit = Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
  const agentOf = (sessionId) => {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    try {
      const agent = agents.get(sessionId)
      return isRecord(agent) ? agent : undefined
    } catch {
      return undefined
    }
  }
  const recordAudit = async (input) => {
    if (audit === null || audit === undefined || typeof audit.record !== 'function') return
    try { await audit.record(input) } catch { /* ignore */ }
  }

  async function resolveDriver(project) {
    const lease = isRecord(project?.driverLease) ? project.driverLease : null
    const leased = agentOf(typeof lease?.sessionId === 'string' ? lease.sessionId : '')
    // cwd 已知且不匹配的租约不当作父会话（旧版本可能写入过跨工作区驱动）。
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

  /**
   * 对某节点最近一次 attempt 做盲评，结论落决策。
   *
   * @param {{projectId: string, nodeId: string}} input
   */
  async function review({ projectId, nodeId } = {}) {
    if (!nonEmpty(projectId)) return fail('invalid-arguments', 'projectId 必填')
    if (!nonEmpty(nodeId)) return fail('invalid-arguments', 'nodeId 必填')
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
    const node = store.getNode(projectId, nodeId)
    if (node === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
    const attempts = typeof store.listAttempts === 'function' ? store.listAttempts(projectId, nodeId) : []
    const attempt = attempts.length > 0 ? attempts[attempts.length - 1] : null
    if (attempt === null) return fail('no-attempt', '该节点还没有 attempt，无法盲评')
    const driver = await resolveDriver(project)
    if (driver === undefined) return fail('driver-unavailable', '驱动会话不可用，无法启动盲评审查者')
    const evidence = typeof store.listEvidence === 'function' ? store.listEvidence(projectId, nodeId) : []
    const input = buildInput({ project, node, attempt, evidence })
    const prompt = buildPrompt(input)
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(limit)
      : undefined
    let activation
    try {
      // P4 token 压缩：盲评审查者跑只读窄 preset；preset 不可用时自动回退继承父 preset。
      activation = await startActivationWithPreset(subagents, {
        provider,
        label,
        parent: driver,
        cwd: project.cwd,
        prompt: [{ type: 'text', text: prompt }],
        delivery: 'caller',
        signal,
        outputSchema,
      }, REVIEWER_PRESET_ID, onPresetFallback)
    } catch (error) {
      return fail('review-unavailable', `盲评审查者启动失败：${error instanceof Error ? error.message : String(error)}`)
    }
    if (!isRecord(activation) || activation.result === undefined) {
      return fail('review-unavailable', '盲评审查者未返回结果')
    }
    activation.result.catch(() => undefined)
    const childSessionId = typeof activation.childId === 'string' ? activation.childId : null
    let result
    try {
      result = await activation.result
    } catch (error) {
      return fail('review-unavailable', `盲评执行失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      if (typeof activation.dispose === 'function') {
        try { await activation.dispose() } catch { /* ignore */ }
      }
    }
    let verdict = isRecord(result) && isRecord(result.structured) ? result.structured : null
    if (verdict === null || !['approve', 'reject', 'escalate'].includes(verdict.verdict)) {
      const output = isRecord(result) && Array.isArray(result.output)
        ? result.output.map((block) => (isRecord(block) && typeof block.text === 'string' ? block.text : '')).join('\n')
        : ''
      verdict = parseBlindReviewOutput(output)
    }
    if (verdict === null || !['approve', 'reject', 'escalate'].includes(verdict.verdict)) {
      return fail('review-unparsed', '盲评输出无法解析为 {verdict, issues, reason}')
    }
    const issues = Array.isArray(verdict.issues) ? verdict.issues.filter((item) => typeof item === 'string').slice(0, 20) : []
    const reason = nonEmpty(verdict.reason) ? verdict.reason.trim().slice(0, 2000) : ''
    const issued = issueDecision({
      projectId,
      kind: 'blind-review',
      subject: { target: 'node', nodeId, nodeVersion: node.version ?? null, treeVersion: project.planVersion ?? null },
      verdict: verdict.verdict,
      risk: { class: 'low', tags: [] },
      policy: { id: 'blind-review', version: 1, rulesHash: 'blind-review' },
      approver: { kind: 'agent', id: childSessionId ?? `blind-reviewer-${timestamp()}`, label: '盲评审查者' },
      author: { kind: 'agent', id: attempt.sessionId ?? 'executor' },
      reason: issues.length === 0 ? reason : `${reason}${reason === '' ? '' : '；'}${issues.join('；')}`.slice(0, 2000),
      now: timestamp(),
    })
    if (issued.ok !== true) return fail(issued.code ?? 'decision-failed', issued.message ?? '盲评决策生成失败')
    const saved = await store.putDecision(issued.decision)
    if (saved.ok !== true) return fail(saved.code ?? 'storage-failed', '盲评决策写入失败')
    await recordAudit({
      source: 'agent',
      actor: { kind: 'agent', id: childSessionId ?? undefined, label: '盲评审查者' },
      action: `review:blind:${verdict.verdict}`,
      projectId,
      target: { kind: 'node', nodeId },
      detail: { decisionId: saved.decision.decisionId, attemptId: attempt.attemptId ?? null, issues, reason },
    })
    return {
      ok: true,
      data: {
        verdict: verdict.verdict,
        issues,
        reason,
        decisionId: saved.decision.decisionId,
        nodeId,
        attemptId: attempt.attemptId ?? null,
        sessionId: childSessionId,
        blindInput: { changedFiles: input.attempt.files.length, checks: input.attempt.checks.length, evidence: input.evidence.length },
      },
    }
  }

  /** 已记录的盲评决策（新→旧）。 */
  function list({ projectId } = {}) {
    if (!nonEmpty(projectId)) return fail('invalid-arguments', 'projectId 必填')
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
    const decisions = (typeof store.listDecisions === 'function' ? store.listDecisions(projectId) : [])
      .filter((decision) => decision.kind === 'blind-review')
      .slice(-20)
      .reverse()
      .map((decision) => ({
        decisionId: decision.decisionId,
        verdict: decision.verdict,
        status: decision.status,
        nodeId: decision.subject?.nodeId ?? null,
        approver: decision.approver ?? null,
        reason: decision.reason ?? '',
        createdAt: decision.createdAt ?? null,
      }))
    return { ok: true, data: { decisions } }
  }

  return { review, list }
}
