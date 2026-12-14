/**
 * claim（结构化结果）校验（spec §8.10.2）：模型只能 claim，不能写终态。
 *
 * `orch_submit_result` 工具（P3-07）与 attempt 执行器共用这里的归一化：
 * 基础字段 `{status:'done'|'blocked', summary}`，可选 `changedFiles/deviations/
 * failedChecks/evidence`；第三层验收评审节点另带 `acceptance`（verdict/checklist/
 * docPath/screenshots/issues）。其余字段有界过滤；非法输入返回 `bad-output`，
 * 由引擎把 attempt 判成 `blocked(bad-output)`。
 */

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''
const fail = (message) => ({ ok: false, code: 'bad-output', message })
const strings = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item !== '') : [])

/** 第三层验收：评审 claim 里附带的结构化结论（有界归一化，不信任模型输入）。 */
function normalizeAcceptance(value) {
  if (!isRecord(value)) return null
  const verdict = value.verdict === 'pass' || value.verdict === 'reject' ? value.verdict : null
  const checklist = (Array.isArray(value.checklist) ? value.checklist : [])
    .filter(isRecord)
    .map((item) => ({
      id: nonEmpty(item.id) ? String(item.id).slice(0, 200) : '',
      ok: item.ok === true,
      note: typeof item.note === 'string' ? item.note.slice(0, 2000) : '',
      evidence: typeof item.evidence === 'string' ? item.evidence.slice(0, 2000) : '',
    }))
    .filter((item) => item.id !== '')
    .slice(0, CLAIM_LIST_MAX)
  return {
    verdict,
    checklist,
    issues: strings(value.issues).map((item) => item.slice(0, 2000)).slice(0, 100),
    docPath: nonEmpty(value.docPath) ? value.docPath.trim().slice(0, 1000) : null,
    screenshots: strings(value.screenshots).map((item) => item.slice(0, 1000)).slice(0, 40),
  }
}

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
      // 第三层验收：只有验收评审节点消费这些字段；普通 worker 带了也不影响验收。
      acceptance: normalizeAcceptance(value.acceptance),
      // blocked claim 的原因码由引擎写进 blockedReason；done claim 不带 code。
      code: status === 'blocked' ? (nonEmpty(value.code) ? value.code : 'blocked') : null,
    },
  }
}
