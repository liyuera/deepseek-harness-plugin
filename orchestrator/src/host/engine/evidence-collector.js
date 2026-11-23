/**
 * 证据采集器（S2）：attempt 验收通过后，把「可复现的执行证据」写入 evidence 表。
 *
 * 一条证据 = 内容寻址 + 环境锁 + 命令哈希 + 哈希链（prevHash 由 store 追加时补齐）：
 *   - content：attemptId/摘要/改动文件/每个 check 的退出码与输出哈希（输出原文不进证据，
 *     只存哈希，避免把日志/凭据写成永久记录）；
 *   - envLock：os/node/依赖锁哈希（package-lock/pnpm-lock/...）；
 *   - commandHash：节点 checks 的命令投影哈希（验收脚本变了 → 证据不可复用）；
 *   - nodeVersion/treeVersion：绑定到规格版本与树版本；
 *   - acceptanceIds：本次 attempt 覆盖的验收项（验收通过时覆盖节点的全部验收项）。
 *
 * 只依赖进程能力（fs/os）与纯证据模块；store 由调用方注入。
 */
import fs from 'node:fs'
import path from 'node:path'
import { acceptanceItemsOf } from './traceability.js'
import { evidenceEnvLock, makeEvidence } from './evidence.js'
import { sha256 } from './tree-version.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

/** 依赖锁文件候选（按优先级；只读前 4MiB）。 */
export const LOCK_FILES = Object.freeze([
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb',
  'go.sum', 'Cargo.lock', 'poetry.lock', 'Gemfile.lock',
])
/** 证据摘要里的改动文件上限。 */
export const EVIDENCE_FILES_MAX = 50

/** 依赖锁哈希：找不到锁文件返回 null（不伪造）。 */
export function depsHashOf(cwd) {
  if (!nonEmpty(cwd)) return null
  for (const name of LOCK_FILES) {
    try {
      const file = path.join(cwd, name)
      const stat = fs.statSync(file)
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024) continue
      return sha256(fs.readFileSync(file))
    } catch {
      // 下一个候选
    }
  }
  return null
}

/** 环境锁：os/node/依赖锁哈希。 */
export function envLockOf(cwd) {
  return evidenceEnvLock({
    os: process.platform,
    node: process.version,
    depsHash: depsHashOf(cwd),
  })
}

/** 验收命令投影哈希：命令/类型/超时/期望退出码变化都会改变它。 */
export function commandHashOf(checks) {
  const projection = (Array.isArray(checks) ? checks : [])
    .filter(isRecord)
    .map((check) => ({
      id: String(check.id ?? check.name ?? ''),
      command: String(check.command ?? check.cmd ?? ''),
      kind: String(check.kind ?? check.type ?? ''),
      timeoutMs: Number.isFinite(check.timeoutMs) ? check.timeoutMs : null,
      expectedExit: Number.isInteger(check.expectedExit) ? check.expectedExit
        : (Number.isInteger(check.expectExit) ? check.expectExit : null),
    }))
    .sort((left, right) => left.id.localeCompare(right.id))
  return sha256(projection)
}

/** check 结果摘要：只保留退出码/超时/输出哈希（输出原文不落证据）。 */
export function summarizeChecks(results) {
  return (Array.isArray(results) ? results : []).map((result) => ({
    id: String(result?.id ?? result?.name ?? ''),
    ok: result?.ok === true,
    exitCode: Number.isFinite(result?.exitCode) ? result.exitCode : null,
    timedOut: result?.timedOut === true,
    outputHash: sha256(typeof result?.outputTail === 'string'
      ? result.outputTail
      : (typeof result?.output === 'string' ? result.output : '')),
  }))
}

/**
 * 生成 attempt 证据记录（纯函数，不写库；便于单测）。
 *
 * @param {object} input
 * @param {object} input.project
 * @param {object} input.node
 * @param {object} input.attempt { attemptId, attemptNo }
 * @param {object} input.claim 节点 claim（status/summary/changedFiles…）
 * @param {{results?: object[], ok?: boolean}} [input.checkResult]
 * @param {object|null} [input.evidence] attempt 的证据（files/isolation/applied）
 * @param {object|null} [input.acceptance]
 * @param {string} [input.cwd] 执行目录（envLock/依赖锁）
 * @param {string} [input.sessionId]
 * @param {number} [input.now]
 * @returns {object} evidence record（含 contentHash/recordHash）
 */
export function makeAttemptEvidence({
  project, node, attempt, claim, checkResult, evidence, acceptance, cwd, sessionId, now = Date.now(),
}) {
  if (!isRecord(project) || !nonEmpty(project.id)) throw new TypeError('makeAttemptEvidence: project.id 必填')
  if (!isRecord(node) || !nonEmpty(node.id)) throw new TypeError('makeAttemptEvidence: node.id 必填')
  if (!isRecord(attempt) || !nonEmpty(attempt.attemptId)) throw new TypeError('makeAttemptEvidence: attemptId 必填')
  const files = Array.isArray(evidence?.files) ? evidence.files.slice(0, EVIDENCE_FILES_MAX) : []
  const content = JSON.stringify({
    attemptId: attempt.attemptId,
    attemptNo: Number.isInteger(attempt.attemptNo) ? attempt.attemptNo : null,
    nodeId: node.id,
    status: typeof claim?.status === 'string' ? claim.status : null,
    summary: typeof claim?.summary === 'string' ? claim.summary.slice(0, 500) : '',
    changedFiles: files,
    deleted: Array.isArray(evidence?.deleted) ? evidence.deleted.slice(0, EVIDENCE_FILES_MAX) : [],
    applied: isRecord(evidence?.applied) ? { files: evidence.applied.files ?? [], deleted: evidence.applied.deleted ?? [] } : null,
    isolationFallback: evidence?.isolationFallback === true,
    checks: summarizeChecks(checkResult?.results),
    acceptanceOk: acceptance?.ok === true,
    acceptanceWeight: Number.isFinite(acceptance?.weight) ? acceptance.weight : null,
  })
  const items = acceptanceItemsOf(node)
  return makeEvidence({
    evidenceId: `ev-${attempt.attemptId}`,
    projectId: project.id,
    nodeId: node.id,
    attemptId: attempt.attemptId,
    acceptanceIds: acceptance?.ok === true ? items.map((item) => item.id) : [],
    kind: node.kind === 'gate' || node.kind === 'human' ? 'review' : 'test',
    content,
    mime: 'application/json',
    producer: {
      kind: 'engine',
      sessionId: nonEmpty(sessionId) ? sessionId : null,
      label: `attempt#${String(attempt.attemptNo ?? '?')}`,
    },
    nodeVersion: Number.isInteger(node.version) ? node.version : 1,
    treeVersion: Number.isInteger(project.planVersion) ? project.planVersion : 0,
    envLock: envLockOf(cwd),
    commandHash: commandHashOf(node.checks),
    capturedAt: Number.isFinite(now) ? now : Date.now(),
  })
}

/**
 * 采集并写库（best-effort）：失败返回 `{ok:false, code}`，由调用方决定是否忽略。
 *
 * @param {object} deps
 * @param {object} deps.store 打开的 store（含 putEvidence）
 * @returns {Promise<{ok:boolean, evidence?:object, code?:string, message?:string}>}
 */
export async function recordAttemptEvidence(deps) {
  const { store } = deps
  if (store === null || typeof store !== 'object' || typeof store.putEvidence !== 'function') {
    return { ok: false, code: 'evidence-store-unavailable' }
  }
  try {
    const record = makeAttemptEvidence(deps)
    const saved = await store.putEvidence(record)
    if (saved?.ok !== true) return { ok: false, code: saved?.code ?? 'evidence-write-failed', message: saved?.message }
    return { ok: true, evidence: saved.evidence ?? record }
  } catch (error) {
    return { ok: false, code: 'evidence-build-failed', message: error instanceof Error ? error.message : String(error) }
  }
}
