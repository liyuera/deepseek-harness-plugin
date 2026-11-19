/**
 * claim（结构化结果）校验（spec §8.10.2）：模型只能 claim，不能写终态。
 *
 * `orch_submit_result` 工具（P3-07）与 attempt 执行器共用这里的归一化：
 * 只接受 `{status:'done'|'blocked', summary}`，其余字段有界过滤；非法输入返回
 * `bad-output`，由引擎把 attempt 判成 `blocked(bad-output)`。
 */

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''
const fail = (message) => ({ ok: false, code: 'bad-output', message })
const strings = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item !== '') : [])

/** claim.summary 的入库上限（spec §5.5：结果摘要 ≤4000 字）。 */
export const CLAIM_SUMMARY_MAX = 4000
/** claim 里各清单的条数上限（有界入库）。 */
export const CLAIM_LIST_MAX = 500

/**
 * 校验并归一化一个 claim。
 *
 * @param {unknown} value
 * @returns {{ok: true, claim: object}|{ok: false, code: 'bad-output', message: string}}
 */
export function validateClaim(value) {
  if (!isRecord(value)) return fail('claim 必须是对象')
  const status = value.status
  if (status !== 'done' && status !== 'blocked') return fail('claim.status 必须是 done 或 blocked')
  const summary = nonEmpty(value.summary) ? value.summary.trim() : ''
  if (summary === '') return fail('claim.summary 必填且不能为空')
  return {
    ok: true,
    claim: {
      status,
      summary: summary.slice(0, CLAIM_SUMMARY_MAX),
      changedFiles: strings(value.changedFiles).slice(0, CLAIM_LIST_MAX),
      deviations: strings(value.deviations).slice(0, CLAIM_LIST_MAX),
      failedChecks: strings(value.failedChecks).slice(0, CLAIM_LIST_MAX),
      evidence: isRecord(value.evidence) ? value.evidence : (nonEmpty(value.evidence) ? { notes: value.evidence } : null),
      // blocked claim 的原因码由引擎写进 blockedReason；done claim 不带 code。
      code: status === 'blocked' ? (nonEmpty(value.code) ? value.code : 'blocked') : null,
    },
  }
}
