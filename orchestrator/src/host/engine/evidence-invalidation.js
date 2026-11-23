/**
 * 证据失效统一入口（S2）：变更集 apply / 影响传播 / 计划重提 都走这里。
 *
 * 语义：只改证据生命周期字段（status=stale + staleReason），不改内容、contentHash、recordHash；
 * 已经 stale/superseded/rejected 的证据跳过（幂等）。返回本次新失效的 evidenceId 列表。
 *
 * 纯编排（store 注入），不 import 宿主包。
 */
import { markEvidenceStale } from './evidence.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store（listEvidence/putEvidence）
 * @param {string} deps.projectId
 * @param {Iterable<string>|string[]} deps.nodeIds 受影响节点
 * @param {string} [deps.code] staleReason.code（默认 evidence-stale）
 * @param {string} [deps.message]
 * @param {() => number} [deps.now]
 * @returns {Promise<string[]>} 新失效的 evidenceId
 */
export async function invalidateEvidenceFor({ store, projectId, nodeIds, code = 'evidence-stale', message = '', now = Date.now } = {}) {
  if (store === null || typeof store !== 'object' || typeof store.listEvidence !== 'function' || typeof store.putEvidence !== 'function') {
    return []
  }
  if (!nonEmpty(projectId)) return []
  const affected = new Set(
    (nodeIds === null || nodeIds === undefined ? [] : [...nodeIds]).filter(nonEmpty),
  )
  if (affected.size === 0) return []
  const at = typeof now === 'function' ? now() : Date.now()
  const invalidated = []
  for (const evidence of store.listEvidence(projectId)) {
    if (!isRecord(evidence) || !affected.has(evidence.nodeId)) continue
    if (evidence.status !== 'valid') continue
    const saved = await store.putEvidence(markEvidenceStale(evidence, {
      code: nonEmpty(code) ? code : 'evidence-stale',
      message: typeof message === 'string' ? message : '',
      at: Number.isFinite(at) ? at : Date.now(),
    }))
    if (saved?.ok === true) invalidated.push(evidence.evidenceId)
  }
  return invalidated
}
