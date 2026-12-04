/**
 * 盲评审查（S2/S3）：审查者只看「节点契约 + 改动面 + checks + 证据清单」，不看开发 agent
 * 的自述（claim.summary/deviations/自我解释），避免“开发说什么就是什么”。
 *
 * 本模块是纯逻辑：构造盲评输入、prompt 与输出 schema；执行子代理在 host/blind-reviewer.js。
 */
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

/** 盲评输出 schema（structured output / 文本 JSON 兜底共用）。 */
export const BLIND_REVIEW_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['approve', 'reject', 'escalate'] },
    issues: { type: 'array', items: { type: 'string' } },
    reason: { type: 'string' },
  },
  required: ['verdict', 'reason'],
  additionalProperties: false,
})

/**
 * 构造盲评输入：**刻意排除** claim.summary/deviations/failedChecks 等开发自述字段。
 *
 * @param {{project?: object, node: object, attempt: object, evidence?: object[]}} input
 */
export function buildBlindReviewInput({ project = null, node, attempt, evidence } = {}) {
  if (!isRecord(node)) throw new TypeError('buildBlindReviewInput: node 必填')
  if (!isRecord(attempt)) throw new TypeError('buildBlindReviewInput: attempt 必填')
  const attemptEvidence = isRecord(attempt.evidence) ? attempt.evidence : {}
  const files = Array.isArray(attemptEvidence.files) ? attemptEvidence.files : []
  const deleted = Array.isArray(attemptEvidence.deleted) ? attemptEvidence.deleted : []
  const checks = Array.isArray(attemptEvidence.checks) ? attemptEvidence.checks : []
  const evidenceList = (Array.isArray(evidence) ? evidence : []).filter(isRecord)
  return {
    project: isRecord(project) ? { name: project.name ?? null, planVersion: project.planVersion ?? null } : null,
    node: {
      id: node.id ?? null,
      kind: node.kind ?? null,
      cat: node.cat ?? null,
      name: node.name ?? '',
      intent: node.intent ?? '',
      acceptance: Array.isArray(node.acceptance) ? node.acceptance : [],
      scope: Array.isArray(node.scope) ? node.scope : [],
      checks: (Array.isArray(node.checks) ? node.checks : []).map((check) => ({
        id: check?.id ?? null,
        name: check?.name ?? '',
        command: check?.command ?? check?.cmd ?? '',
        kind: check?.kind ?? check?.type ?? '',
      })),
      readOnly: node.readOnly === true,
    },
    attempt: {
      attemptNo: Number.isInteger(attempt.attemptNo) ? attempt.attemptNo : null,
      stopReason: attempt.stopReason ?? null,
      trigger: attempt.trigger ?? null,
      endedAt: attempt.endedAt ?? null,
      files,
      deleted,
      diffStat: isRecord(attemptEvidence.diffStat) ? attemptEvidence.diffStat : null,
      checks: checks.map((check) => ({
        id: check?.id ?? check?.name ?? null,
        ok: check?.ok === true,
        exitCode: Number.isFinite(check?.exitCode) ? check.exitCode : null,
        timedOut: check?.timedOut === true,
      })),
      // 明确不包含：claim.summary / deviations / failedChecks / 开发 agent 的自我解释。
    },
    evidence: evidenceList.slice(-20).map((item) => ({
      evidenceId: item.evidenceId ?? null,
      kind: item.kind ?? null,
      status: item.status ?? null,
      contentHash: item.contentHash ?? null,
      nodeVersion: item.nodeVersion ?? null,
      treeVersion: item.treeVersion ?? null,
      acceptanceIds: Array.isArray(item.acceptanceIds) ? item.acceptanceIds : [],
      envLock: isRecord(item.envLock) ? { os: item.envLock.os ?? null, depsHash: item.envLock.depsHash ?? null } : null,
    })),
  }
}

/**
 * 盲评 prompt：要求审查者只依据输入做判断，禁止参考开发自述；输出严格 JSON。
 */
export function buildBlindReviewPrompt(input) {
  const payload = JSON.stringify(input, null, 2)
  return [
    '你是 Lattice 的独立盲评审查者。你的任务：仅依据下面的「节点契约 + 改动面 + checks + 证据清单」',
    '判断这次执行是否满足任务的验收标准。',
    '',
    '硬规则：',
    '1. 输入中不包含开发 agent 的自我解释/摘要；不要臆测未给出的自述内容。',
    '2. 只读审查：不要修改任何文件，不要执行 git 写操作，不要联网。',
    '3. 证据清单里的 status=stale/rejected 不能当作有效验收依据。',
    '4. 若 acceptance 无法由给出的 checks/证据支撑，返回 escalate（需人工）。',
    '5. 输出必须是一个 JSON 对象：{"verdict":"approve|reject|escalate","issues":["..."],"reason":"..."}。',
    '',
    '输入：',
    payload,
  ].join('\n')
}

/** 从子代理输出里抠出第一个 verdict JSON（文本兜底）。 */
export function parseBlindReviewOutput(text) {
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
          if (!isRecord(parsed) || !['approve', 'reject', 'escalate'].includes(parsed.verdict)) return null
          return {
            verdict: parsed.verdict,
            issues: Array.isArray(parsed.issues) ? parsed.issues.filter((item) => typeof item === 'string').slice(0, 20) : [],
            reason: typeof parsed.reason === 'string' ? parsed.reason.slice(0, 2000) : '',
          }
        } catch {
          return null
        }
      }
    }
  }
  return null
}

export { nonEmpty }
