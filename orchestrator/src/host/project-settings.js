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
 */

export const PROJECT_SETTING_KEYS = Object.freeze([
  'isolateWorktrees',
  'maxWorkers',
  'mergeQueue',
  'integrationChecks',
  'qualityGate',
  'qualityThresholds',
  'allowDangerousChecks',
])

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
