/**
 * 验收判定（P3-08，spec §8.10.2）：引擎持有验收，不靠模型自觉。
 *
 * - `evaluateAcceptance`：按 checks 的 `weight`/`required` 计算加权完成率，
 *   `required` 必须全过且完成率 ≥ `threshold`（默认 1.0）才算通过；
 * - `claimMismatch`：把 claim.changedFiles 与基线证据对照，谎报（声称改了但证据
 *   没有任何改动 / 声称的文件都不在 diff 里）会被拆穿并进入同一套 continuation。
 *
 * 只做纯计算；continuation 调度与 awaiting-human 由 attempt 执行器负责。
 */

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value !== ''

/** spec §5.7：完成率阈值默认 1.0。 */
export const DEFAULT_THRESHOLD = 1
/** 未声明 weight 的 check 权重。 */
export const DEFAULT_WEIGHT = 1

/**
 * 计算一次验收结果。
 *
 * @param {object} input
 * @param {Array<{id?: string, weight?: number, required?: boolean}>} [input.checks]
 * @param {Array<{id?: string, ok?: boolean, message?: string, outputTail?: string}>} [input.results]
 * @param {number} [input.threshold]
 * @returns {{ok: boolean, rate: number, threshold: number, entries: object[], failed: object[], requiredFailed: object[]}}
 */
export function evaluateAcceptance({ checks = [], results = [], threshold = DEFAULT_THRESHOLD } = {}) {
  const list = Array.isArray(checks) ? checks : []
  const resultList = Array.isArray(results) ? results : []
  const byId = new Map(resultList.map((result) => [result.id, result]))
  const limit = Number.isFinite(threshold) && threshold >= 0 ? threshold : DEFAULT_THRESHOLD

  const entries = list.map((check, index) => {
    const id = nonEmpty(check.id) ? check.id : `check-${index}`
    const result = byId.get(id) ?? resultList[index]
    const weight = Number.isFinite(check.weight) && check.weight > 0 ? check.weight : DEFAULT_WEIGHT
    const required = check.required === true
    const passed = isRecord(result) && result.ok === true
    return {
      id,
      weight,
      required,
      passed,
      ...(isRecord(result) && typeof result.message === 'string' ? { message: result.message } : {}),
      ...(isRecord(result) && typeof result.outputTail === 'string' ? { outputTail: result.outputTail } : {}),
    }
  })

  const total = entries.reduce((sum, entry) => sum + entry.weight, 0)
  const earned = entries.filter((entry) => entry.passed).reduce((sum, entry) => sum + entry.weight, 0)
  const rate = total === 0 ? 1 : earned / total
  const failed = entries.filter((entry) => entry.passed !== true)
  const requiredFailed = failed.filter((entry) => entry.required)
  return {
    ok: requiredFailed.length === 0 && rate >= limit,
    rate,
    threshold: limit,
    entries,
    failed,
    requiredFailed,
  }
}

/**
 * claim 自述与证据的交叉检查（谎报拆穿）。只检查 done claim 的 changedFiles。
 *
 * @param {object|null} claim
 * @param {{files?: string[], deleted?: string[], outOfScope?: string[]}|null} evidence
 * @returns {{code: string, message: string}|null}
 */
export function claimMismatch(claim, evidence) {
  if (!isRecord(claim) || claim.status !== 'done') return null
  const claimed = Array.isArray(claim.changedFiles) ? claim.changedFiles.filter(nonEmpty) : []
  if (claimed.length === 0) return null
  const diff = new Set([
    ...(Array.isArray(evidence?.files) ? evidence.files : []),
    ...(Array.isArray(evidence?.deleted) ? evidence.deleted : []),
    ...(Array.isArray(evidence?.outOfScope) ? evidence.outOfScope : []),
  ])
  if (diff.size === 0) {
    return { code: 'claim-mismatch', message: 'claim 声称改了文件，但基线比对没有任何改动' }
  }
  const hit = claimed.some((path) => diff.has(path))
  return hit ? null : {
    code: 'claim-mismatch',
    message: `claim.changedFiles 与证据不符：${claimed.slice(0, 5).join(', ')}`,
  }
}

/**
 * 给 continuation / 失败原因用的静态文案。
 *
 * @param {object} acceptance `evaluateAcceptance` 结果
 * @param {{code: string, message: string}|null} [mismatch]
 * @returns {string}
 */
export function acceptanceMessage(acceptance, mismatch = null) {
  if (mismatch !== null && mismatch !== undefined) return mismatch.message
  if (acceptance.requiredFailed.length > 0) {
    return `必过项未通过：${acceptance.requiredFailed.map((entry) => entry.id).join(', ')}`
  }
  const failed = acceptance.failed.map((entry) => entry.id).join(', ')
  return `完成率 ${acceptance.rate.toFixed(2)} < ${acceptance.threshold}${failed === '' ? '' : `（未过：${failed}）`}`
}
