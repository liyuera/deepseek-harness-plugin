/**
 * 项目执行配置的白名单校验（host 唯一入口）。
 *
 * 为什么单独成模块：`orch_project` 工具和画布 HTTP 路由（create / update-settings）
 * 都允许写 `project.settings`，两边如果各写一份校验，字段和错误文案必然漂移。
 * 这里只做纯校验、不碰存储，返回可直接合并的 patch。
 *
 * 允许的键与语义（见 spec）：
 *   isolateWorktrees   布尔：可写节点在 `.orchestrator/iso` 副本执行
 *   maxWorkers         1–100 整数：并发 worker 上限（UI 默认 10、最小 5；实际受宿主 maxActiveSubagents 限制）
 *   mergeQueue         布尔：验收通过先入队，合并 + 集成检查后才 done
 *   integrationChecks  ≤10 条非空命令字符串（每条 ≤500 字）
 *   qualityGate        布尔：叶子完成后评估质量门禁
 *   qualityThresholds  0–1 数字；未知阈值键拒绝
 *   allowDangerousChecks 布尔：危险 checks 逃生阀（UI 不暴露，只给 agent/运维）
 *   turnTimeoutMs      60000–3600000 整数毫秒：单轮 turn 超时（默认 10 分钟；节点 expectedDuration 优先）
 *   budget             预算是对象：attempts / tokens / activeHours / dayTokens 为正数；
 *                      tokens/dayTokens 未配置时不做运行时上限（保持既有行为）
 *   workerTools        worker 全局工具白名单（token 压缩 P2）：mode minimal/inherit、
 *                      groups（browser/gui/miniprogram）、allow/deny（精确工具名）；
 *                      deny 不能排除 claim 工具 orch_submit_result
 *   workerNotices      worker 完成通知策略（token 压缩 P3）：'drop'（默认，撤掉主控
 *                      planner 上的 subagent-settled 通知，避免无谓的管理回合）/
 *                      'keep'（保留通知，旧行为）
 */

import { CLAIM_TOOL_NAME, WORKER_TOOL_GROUP_KEYS } from './worker-tools.js'

export const PROJECT_SETTING_KEYS = Object.freeze([
  'isolateWorktrees',
  'maxWorkers',
  'mergeQueue',
  'integrationChecks',
  'qualityGate',
  'qualityThresholds',
  'allowDangerousChecks',
  'turnTimeoutMs',
  'budget',
  'workerTools',
  'workerNotices',
])

export const BUDGET_KEYS = Object.freeze(['attempts', 'tokens', 'activeHours', 'dayTokens'])

export const QUALITY_THRESHOLD_KEYS = Object.freeze([
  'minEvidenceCoverage',
  'maxStaleEvidenceRate',
  'maxAuditRejectRate',
  'maxIntegrationFailureRate',
  'minAutoAcceptanceConfidence',
])

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const invalid = (message) => ({ ok: false, code: 'invalid-settings', message })

/**
 * 校验 settings 白名单并返回 patch（不读工程/不写存储）。
 *
 * @param {object} raw 调用方/浏览器提交的 settings
 * @returns {{ok: true, patch: object} | {ok: false, code: 'invalid-settings', message: string}}
 */
export function normalizeProjectSettings(raw) {
  if (!isPlainObject(raw)) return invalid('settings 必须是对象')
  const patch = {}
  const unknown = Object.keys(raw).filter((key) => !PROJECT_SETTING_KEYS.includes(key))
  if (unknown.length > 0) return invalid(`未知设置项：${unknown.join(', ')}`)

  if (raw.isolateWorktrees !== undefined) {
    if (typeof raw.isolateWorktrees !== 'boolean') return invalid('isolateWorktrees 必须是布尔值')
    patch.isolateWorktrees = raw.isolateWorktrees
  }
  if (raw.maxWorkers !== undefined) {
    if (!Number.isInteger(raw.maxWorkers) || raw.maxWorkers < 1 || raw.maxWorkers > 100) {
      return invalid('maxWorkers 必须是 1–100 的整数')
    }
    patch.maxWorkers = raw.maxWorkers
  }
  if (raw.mergeQueue !== undefined) {
    if (typeof raw.mergeQueue !== 'boolean') return invalid('mergeQueue 必须是布尔值')
    patch.mergeQueue = raw.mergeQueue
  }
  if (raw.integrationChecks !== undefined) {
    if (!Array.isArray(raw.integrationChecks) || raw.integrationChecks.length > 10) {
      return invalid('integrationChecks 必须是最多 10 条命令的数组')
    }
    if (raw.integrationChecks.some((item) => typeof item !== 'string' || item.trim() === '' || item.length > 500)) {
      return invalid('integrationChecks 每条必须是非空字符串（≤500 字）')
    }
    patch.integrationChecks = raw.integrationChecks.map((item) => item.trim())
  }
  if (raw.allowDangerousChecks !== undefined) {
    if (typeof raw.allowDangerousChecks !== 'boolean') return invalid('allowDangerousChecks 必须是布尔值')
    patch.allowDangerousChecks = raw.allowDangerousChecks
  }
  if (raw.qualityGate !== undefined) {
    if (typeof raw.qualityGate !== 'boolean') return invalid('qualityGate 必须是布尔值')
    patch.qualityGate = raw.qualityGate
  }
  if (raw.turnTimeoutMs !== undefined) {
    if (!Number.isInteger(raw.turnTimeoutMs) || raw.turnTimeoutMs < 60_000 || raw.turnTimeoutMs > 3_600_000) {
      return invalid('turnTimeoutMs 必须是 60000–3600000 的整数毫秒')
    }
    patch.turnTimeoutMs = raw.turnTimeoutMs
  }
  if (raw.budget !== undefined) {
    if (!isPlainObject(raw.budget)) return invalid('budget 必须是对象')
    const badKey = Object.keys(raw.budget).find((key) => !BUDGET_KEYS.includes(key))
    if (badKey !== undefined) return invalid(`未知预算项：${badKey}`)
    const budget = {}
    for (const [key, value] of Object.entries(raw.budget)) {
      if (key === 'attempts') {
        if (!Number.isInteger(value) || value < 1 || value > 1000) return invalid('budget.attempts 必须是 1–1000 的整数')
      } else if (key === 'tokens' || key === 'dayTokens') {
        if (!Number.isInteger(value) || value < 1) return invalid(`budget.${key} 必须是正整数`)
      } else if (!Number.isFinite(value) || value <= 0 || value > 8760) {
        return invalid('budget.activeHours 必须是 0–8760 的正数')
      }
      budget[key] = value
    }
    patch.budget = budget
  }
  if (raw.workerNotices !== undefined) {
    if (raw.workerNotices !== 'drop' && raw.workerNotices !== 'keep') {
      return invalid("workerNotices 必须是 'drop' 或 'keep'")
    }
    patch.workerNotices = raw.workerNotices
  }
  if (raw.workerTools !== undefined) {
    if (!isPlainObject(raw.workerTools)) return invalid('workerTools 必须是对象')
    const allowedKeys = ['mode', 'groups', 'allow', 'deny']
    const badKey = Object.keys(raw.workerTools).find((key) => !allowedKeys.includes(key))
    if (badKey !== undefined) return invalid(`未知 workerTools 项：${badKey}`)
    const workerTools = {}
    if (raw.workerTools.mode !== undefined) {
      if (raw.workerTools.mode !== 'minimal' && raw.workerTools.mode !== 'inherit') {
        return invalid('workerTools.mode 必须是 minimal 或 inherit')
      }
      workerTools.mode = raw.workerTools.mode
    }
    if (raw.workerTools.groups !== undefined) {
      if (!Array.isArray(raw.workerTools.groups) || raw.workerTools.groups.length > WORKER_TOOL_GROUP_KEYS.length) {
        return invalid('workerTools.groups 必须是能力组数组')
      }
      const groups = []
      for (const group of raw.workerTools.groups) {
        if (typeof group !== 'string' || !WORKER_TOOL_GROUP_KEYS.includes(group)) {
          return invalid(`未知 workerTools 能力组：${String(group)}`)
        }
        if (!groups.includes(group)) groups.push(group)
      }
      workerTools.groups = groups
    }
    for (const key of ['allow', 'deny']) {
      if (raw.workerTools[key] === undefined) continue
      if (!Array.isArray(raw.workerTools[key]) || raw.workerTools[key].length > 50) {
        return invalid(`workerTools.${key} 必须是最多 50 个工具名的数组`)
      }
      const names = []
      for (const name of raw.workerTools[key]) {
        if (typeof name !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(name)) {
          return invalid(`workerTools.${key} 的工具名必须是小写标识符`)
        }
        if (key === 'deny' && name === CLAIM_TOOL_NAME) {
          return invalid(`workerTools.deny 不能包含 ${CLAIM_TOOL_NAME}（节点 claim 需要）`)
        }
        if (!names.includes(name)) names.push(name)
      }
      workerTools[key] = names
    }
    patch.workerTools = workerTools
  }
  if (raw.qualityThresholds !== undefined) {
    if (!isPlainObject(raw.qualityThresholds)) return invalid('qualityThresholds 必须是对象')
    const badKey = Object.keys(raw.qualityThresholds).find((key) => !QUALITY_THRESHOLD_KEYS.includes(key))
    if (badKey !== undefined) return invalid(`未知质量阈值：${badKey}`)
    for (const [key, value] of Object.entries(raw.qualityThresholds)) {
      if (!Number.isFinite(value) || value < 0 || value > 1) {
        return invalid(`质量阈值 ${key} 必须是 0–1 的数字`)
      }
    }
    patch.qualityThresholds = { ...raw.qualityThresholds }
  }
  return { ok: true, patch }
}
