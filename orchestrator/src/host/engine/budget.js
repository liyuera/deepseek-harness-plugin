/**
 * 三层预算（P3-11，spec §8.6）：attempts / tokens / activeHours + 日级 dayTokens。
 *
 * attempt 前 `reserve`（检查 + 预留 token、占用 attempts 名额），结束后 `settle`
 * （按 TokenMeter/attempt.cost 实测结算）。超限只返回 `budget-exhausted`，由 governor
 * 把项目置 `paused`——**不 failed**（spec §8.10.3：墙钟/token/费用预算耗尽只暂停等决策）。
 */
import { BUDGET_USED_FIELDS } from '../domain.js'

/** spec §5.7 默认预算。 */
export const DEFAULT_BUDGET = Object.freeze({
  attempts: 200,
  tokens: 5_000_000,
  activeHours: 24,
  dayTokens: 8_000_000,
})

/** spec §5.7 默认熔断阈值。 */
export const DEFAULT_BREAKER_THRESHOLD = 3

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const positive = (value) => (Number.isFinite(value) && value > 0 ? value : undefined)
const nonNegative = (value) => (Number.isFinite(value) && value >= 0 ? value : 0)

function settingsOf(project) {
  return isRecord(project) && isRecord(project.settings) ? project.settings : {}
}

/**
 * P7：token 上限只对**显式配置**的项目生效（`settings.budget.tokens` /
 * `settings.budget.dayTokens` 为正数时）。原因：`attempt.cost` 长期写死 0，
 * 默认 5M/8M 从未被真正计量过；接上真实计量后如果沿默认值执行，既有项目会在
 * 5M 处被暂停（真机一次文档节点就 69M）——那是行为回归，不是修复。未配置预算
 * 的项目保持既有行为（无法自动暂停），配了才拦截。
 */
function configuredBudget(project) {
  const budget = settingsOf(project).budget
  return isRecord(budget) ? budget : {}
}

/**
 * @param {object} [project]
 * @returns {{attempts: number, tokens: number, activeHours: number, dayTokens: number}}
 */
export function budgetLimits(project) {
  const budget = isRecord(settingsOf(project).budget) ? settingsOf(project).budget : {}
  return {
    attempts: positive(budget.attempts) ?? DEFAULT_BUDGET.attempts,
    tokens: positive(budget.tokens) ?? DEFAULT_BUDGET.tokens,
    activeHours: positive(budget.activeHours) ?? DEFAULT_BUDGET.activeHours,
    dayTokens: positive(budget.dayTokens) ?? DEFAULT_BUDGET.dayTokens,
  }
}

/** @param {object} [project] @returns {object} 规范化后的 budgetUsed（新对象） */
export function usedBudget(project) {
  const source = isRecord(project) && isRecord(project.budgetUsed) ? project.budgetUsed : {}
  const used = {}
  for (const field of BUDGET_USED_FIELDS) used[field] = nonNegative(source[field])
  return used
}

/**
 * 能否为「下一次 attempt」预留预算。
 *
 * @param {{project?: object, estimateTokens?: number}} input
 * @returns {{ok: boolean, reasons: string[], limits: object, used: object}}
 */
export function evaluateBudget({ project, estimateTokens = 0 } = {}) {
  const limits = budgetLimits(project)
  const used = usedBudget(project)
  const estimate = nonNegative(estimateTokens)
  const reasons = []
  const configured = configuredBudget(project)
  const tokenCapConfigured = positive(configured.tokens) !== undefined
  const dayCapConfigured = positive(configured.dayTokens) !== undefined
  if (used.attemptsBudgetCounted + 1 > limits.attempts) reasons.push('attempts')
  if (tokenCapConfigured && used.tokensIn + used.tokensOut + used.reservedTokens + estimate > limits.tokens) reasons.push('tokens')
  if (used.activeMs > limits.activeHours * 3_600_000) reasons.push('active-hours')
  if (dayCapConfigured && used.dayTokensUsed + estimate > limits.dayTokens) reasons.push('day-tokens')
  return { ok: reasons.length === 0, reasons, limits, used }
}

/**
 * 预留一次 attempt：占 attempts 名额（`attemptsBudgetCounted+1`）并预留 token。
 *
 * @param {{project?: object, estimateTokens?: number}} input
 * @returns {{ok: true, budgetUsed: object}|{ok: false, code: 'budget-exhausted', reasons: string[]}}
 */
export function reserveBudget({ project, estimateTokens = 0 } = {}) {
  const verdict = evaluateBudget({ project, estimateTokens })
  if (!verdict.ok) return { ok: false, code: 'budget-exhausted', reasons: verdict.reasons }
  return {
    ok: true,
    budgetUsed: {
      ...verdict.used,
      attemptsBudgetCounted: verdict.used.attemptsBudgetCounted + 1,
      reservedTokens: verdict.used.reservedTokens + nonNegative(estimateTokens),
    },
  }
}

/**
 * 结算一次 attempt：累计 tokens/activeMs/dayTokens，释放 token 预留，记 attempts。
 * （attemptsBudgetCounted 在 reserve 时已经占用，避免重复计数。）
 *
 * @param {{project?: object, cost?: {tokensIn?: number, tokensOut?: number}, activeMs?: number, reservedTokens?: number, retry?: boolean, recorded?: boolean, budgetCounted?: boolean}} input
 * @returns {{ok: true, budgetUsed: object}}
 */
export function settleBudget({
  project,
  cost = {},
  activeMs = 0,
  reservedTokens = 0,
  retry = false,
  recorded = true,
} = {}) {
  const used = usedBudget(project)
  const tokensIn = nonNegative(cost.tokensIn)
  const tokensOut = nonNegative(cost.tokensOut)
  return {
    ok: true,
    budgetUsed: {
      ...used,
      attemptsRecorded: used.attemptsRecorded + (recorded === false ? 0 : 1),
      attemptsRetryCounted: used.attemptsRetryCounted + (retry === true ? 1 : 0),
      tokensIn: used.tokensIn + tokensIn,
      tokensOut: used.tokensOut + tokensOut,
      activeMs: used.activeMs + nonNegative(activeMs),
      dayTokensUsed: used.dayTokensUsed + tokensIn + tokensOut,
      reservedTokens: Math.max(0, used.reservedTokens - nonNegative(reservedTokens)),
    },
  }
}

/** @returns {number} 连续失败熔断阈值（settings.breaker.consecutiveFailures，默认 3）。 */
export function breakerThreshold(project) {
  const breaker = isRecord(settingsOf(project).breaker) ? settingsOf(project).breaker : {}
  return positive(breaker.consecutiveFailures) ?? DEFAULT_BREAKER_THRESHOLD
}

/**
 * @param {{project?: object, consecutiveFailures?: number}} input
 * @returns {boolean}
 */
export function breakerTripped({ project, consecutiveFailures = 0 } = {}) {
  return nonNegative(consecutiveFailures) >= breakerThreshold(project)
}
