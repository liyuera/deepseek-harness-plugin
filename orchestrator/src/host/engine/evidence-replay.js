/**
 * 证据重放/复核（S2-②）：不重跑命令，先做「清单一致性」校验。
 *
 * 可复核项：
 *   - 记录完整性：recordHash 与不可变字段一致（防篡改/损坏）；
 *   - 内容寻址：inline 正文的 contentHash 与记录一致；
 *   - 生命周期：只有 valid 证据可重放（stale/rejected 说明已失效）；
 *   - 验收命令：当前节点 checks 的 commandHash 必须与证据一致（验收脚本变了，旧证据无效）；
 *   - 验收项：证据覆盖的 acceptanceIds 必须仍属于当前节点；
 *   - 环境：当前依赖锁哈希与证据 envLock.depsHash 一致（能读到锁文件时）。
 *
 * 完整「重跑命令比对输出」的重放器留下一步（需要沙箱与网络 mock）；本模块先保证
 * 证据在进入审批/合并前是自洽且与当前树/节点一致的。
 */
import { contentHashOf, evidenceIntegrity } from './evidence.js'
import { commandHashOf, depsHashOf } from './evidence-collector.js'
import { acceptanceItemsOf } from './traceability.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

/**
 * @param {object} input
 * @param {object} input.evidence 证据记录
 * @param {object|null} [input.node] 当前节点记录（用于校验命令/验收项/版本）
 * @param {string|null} [input.cwd] 工作区目录（校验依赖锁）；省略则跳过依赖锁检查
 * @returns {{ok:boolean, evidenceId:string|null, mismatches:Array<{field:string, expected?:any, actual?:any}>, checkedAt:number}}
 */
export function replayManifest({ evidence, node = null, cwd = null, now = Date.now } = {}) {
  const mismatches = []
  if (!isRecord(evidence)) {
    return { ok: false, evidenceId: null, mismatches: [{ field: 'evidence', expected: 'record', actual: null }], checkedAt: now }
  }
  const evidenceId = nonEmpty(evidence.evidenceId) ? evidence.evidenceId : null
  if (evidenceIntegrity(evidence) !== true) {
    mismatches.push({ field: 'recordHash', expected: 'record contents', actual: 'mismatch' })
  }
  if (typeof evidence.inline === 'string' && nonEmpty(evidence.contentHash)) {
    if (contentHashOf(evidence.inline) !== evidence.contentHash) {
      mismatches.push({ field: 'contentHash', expected: evidence.contentHash, actual: contentHashOf(evidence.inline) })
    }
  }
  if (evidence.status !== 'valid') {
    mismatches.push({ field: 'status', expected: 'valid', actual: evidence.status ?? null })
  }
  if (isRecord(node)) {
    const expectedCommandHash = commandHashOf(node.checks)
    if (evidence.commandHash !== expectedCommandHash) {
      mismatches.push({ field: 'commandHash', expected: evidence.commandHash ?? null, actual: expectedCommandHash })
    }
    if (Number.isInteger(evidence.nodeVersion) && Number.isInteger(node.version) && evidence.nodeVersion !== node.version) {
      mismatches.push({ field: 'nodeVersion', expected: evidence.nodeVersion, actual: node.version })
    }
    const acceptanceIds = new Set(acceptanceItemsOf(node).map((item) => item.id))
    for (const id of Array.isArray(evidence.acceptanceIds) ? evidence.acceptanceIds : []) {
      if (!acceptanceIds.has(id)) mismatches.push({ field: 'acceptanceIds', expected: id, actual: null })
    }
  }
  if (nonEmpty(cwd)) {
    const depsHash = depsHashOf(cwd)
    const expectedDeps = evidence.envLock?.depsHash ?? null
    if (depsHash !== null && expectedDeps !== null && depsHash !== expectedDeps) {
      mismatches.push({ field: 'depsHash', expected: expectedDeps, actual: depsHash })
    }
  }
  return {
    ok: mismatches.length === 0,
    evidenceId,
    mismatches,
    checkedAt: Number.isFinite(now) ? now : Date.now(),
  }
}
