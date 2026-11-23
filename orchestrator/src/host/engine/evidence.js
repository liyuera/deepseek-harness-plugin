/**
 * 证据记录（S1-07）：内容寻址、逐条哈希链、环境锁与失效标记。
 *
 * 纯逻辑，不 import 宿主包。证据只增不改：
 *   - `contentHash` = 内容字节的 sha256（内容寻址）；
 *   - `recordHash` = 记录（去掉 recordHash）的 sha256，`prevHash` = 同项目上一条
 *     `recordHash`，形成可离线校验的追加链；
 *   - 失效用 `status='stale'` + `staleReason` 标注，不改写内容/哈希。
 *
 * 环境锁记录「在什么环境里产生」：os/node/依赖锁/镜像/种子/网络 mock/必要环境变量，
 * 供 S2 的重放器在隔离副本重跑并比对 contentHash。
 */
import { canonicalJson, sha256 } from './tree-version.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

/** 证据类型。 */
export const EVIDENCE_KINDS = Object.freeze([
  'test', 'coverage', 'diff', 'screenshot', 'doc', 'log', 'build', 'schema', 'review', 'command',
])

/** 证据状态。 */
export const EVIDENCE_STATUSES = Object.freeze(['valid', 'stale', 'superseded', 'rejected'])

/** inline 内容上限（超过则只存哈希/路径，正文按需从 path 读）。 */
export const EVIDENCE_INLINE_MAX_BYTES = 64 * 1024

/** 证据产生者：开发 agent / 宿主引擎 / 人工。 */
export function normalizeProducer(producer) {
  const source = isRecord(producer) ? producer : {}
  const kind = ['agent', 'engine', 'human'].includes(source.kind) ? source.kind : 'agent'
  return {
    kind,
    sessionId: nonEmpty(source.sessionId) ? source.sessionId : null,
    model: nonEmpty(source.model) ? source.model : null,
    label: typeof source.label === 'string' ? source.label : '',
  }
}

/** 环境锁：产生证据时的可复现条件（缺省字段为 null，不伪造）。 */
export function evidenceEnvLock(input = {}) {
  const source = isRecord(input) ? input : {}
  const envAllow = isRecord(source.envAllow)
    ? Object.fromEntries(Object.entries(source.envAllow).map(([key, value]) => [String(key), String(value)]).sort())
    : {}
  return {
    os: nonEmpty(source.os) ? source.os : null,
    node: nonEmpty(source.node) ? source.node : null,
    depsHash: nonEmpty(source.depsHash) ? source.depsHash : null,
    image: nonEmpty(source.image) ? source.image : null,
    seed: Number.isFinite(source.seed) ? source.seed : null,
    networkMock: nonEmpty(source.networkMock) ? source.networkMock : null,
    envAllow,
  }
}

/** 内容哈希：Buffer/Uint8Array 直接哈希字节；string 按 UTF-8；对象按稳定 JSON。 */
export function contentHashOf(content) {
  if (content === undefined || content === null) return null
  if (Buffer.isBuffer(content) || content instanceof Uint8Array) return sha256(content)
  if (typeof content === 'string') return sha256(Buffer.from(content, 'utf8'))
  return sha256(content)
}

/**
 * 记录哈希覆盖的不可变字段。`status`/`staleReason` 是可变的生命周期标记：
 * 证据失效只改状态、不改记录哈希，因此哈希只覆盖「内容 + 来源 + 环境锁 + 链指针」。
 */
export const EVIDENCE_HASH_FIELDS = Object.freeze([
  'evidenceId', 'projectId', 'nodeId', 'attemptId', 'acceptanceIds', 'kind',
  'contentHash', 'size', 'mime', 'inline', 'path', 'producer', 'nodeVersion',
  'treeVersion', 'envLock', 'commandHash', 'seed', 'capturedAt', 'supersedes', 'prevHash',
])

/** 记录哈希：不可变字段投影的稳定哈希（失效标记不改变它）。 */
export function evidenceRecordHash(record) {
  if (!isRecord(record)) throw new TypeError('evidenceRecordHash(record) requires an object')
  const projected = {}
  for (const field of EVIDENCE_HASH_FIELDS) {
    if (record[field] !== undefined) projected[field] = record[field]
  }
  return sha256(projected)
}

/**
 * 构造一条证据记录。
 *
 * @param {object} input
 * @param {string} input.projectId
 * @param {string} input.nodeId
 * @param {string} input.kind EVIDENCE_KINDS 之一
 * @param {string|Buffer|Uint8Array|object} [input.content] 正文（用于内容哈希/inline）
 * @param {string|null} [input.contentHash] 已由调用方算好（content 省略时必填）
 * @param {string|null} [input.path] 大文件路径（正文不 inline）
 * @param {string|null} [input.prevHash] 同项目上一条 recordHash
 * @returns {object} 完整证据记录（含 contentHash/recordHash）
 */
export function makeEvidence(input = {}) {
  const source = isRecord(input) ? input : {}
  if (!nonEmpty(source.projectId)) throw new TypeError('makeEvidence: projectId 必填')
  if (!nonEmpty(source.nodeId)) throw new TypeError('makeEvidence: nodeId 必填')
  if (!nonEmpty(source.kind) || !EVIDENCE_KINDS.includes(source.kind)) {
    throw new TypeError(`makeEvidence: 未知证据类型 ${String(source.kind)}`)
  }
  const contentHash = nonEmpty(source.contentHash) ? source.contentHash : contentHashOf(source.content)
  if (!nonEmpty(contentHash)) throw new TypeError('makeEvidence: content/contentHash 至少提供一个')
  const content = source.content
  const bytes = typeof content === 'string'
    ? Buffer.byteLength(content, 'utf8')
    : (Buffer.isBuffer(content) || content instanceof Uint8Array ? content.byteLength : null)
  const inline = typeof content === 'string' && Buffer.byteLength(content, 'utf8') <= EVIDENCE_INLINE_MAX_BYTES
    ? content
    : null
  const now = Number.isFinite(source.capturedAt) ? source.capturedAt : Date.now()
  const acceptanceIds = Array.isArray(source.acceptanceIds)
    ? [...new Set(source.acceptanceIds.filter(nonEmpty))]
    : []
  const record = {
    evidenceId: nonEmpty(source.evidenceId)
      ? source.evidenceId
      : `ev-${now.toString(36)}-${String(Math.random()).slice(2, 8)}`,
    projectId: source.projectId,
    nodeId: source.nodeId,
    attemptId: nonEmpty(source.attemptId) ? source.attemptId : null,
    acceptanceIds,
    kind: source.kind,
    contentHash,
    size: Number.isFinite(source.size) ? source.size : bytes,
    mime: nonEmpty(source.mime) ? source.mime : 'application/octet-stream',
    inline,
    path: nonEmpty(source.path) ? source.path : null,
    producer: normalizeProducer(source.producer),
    nodeVersion: Number.isInteger(source.nodeVersion) && source.nodeVersion > 0 ? source.nodeVersion : null,
    treeVersion: Number.isInteger(source.treeVersion) && source.treeVersion >= 0 ? source.treeVersion : null,
    envLock: evidenceEnvLock(source.envLock),
    commandHash: nonEmpty(source.commandHash) ? source.commandHash : null,
    seed: Number.isFinite(source.seed) ? source.seed : null,
    capturedAt: now,
    status: EVIDENCE_STATUSES.includes(source.status) ? source.status : 'valid',
    staleReason: isRecord(source.staleReason) && nonEmpty(source.staleReason.code)
      ? {
        code: source.staleReason.code,
        message: typeof source.staleReason.message === 'string' ? source.staleReason.message : '',
        at: Number.isFinite(source.staleReason.at) ? source.staleReason.at : now,
      }
      : null,
    supersedes: nonEmpty(source.supersedes) ? source.supersedes : null,
    prevHash: nonEmpty(source.prevHash) ? source.prevHash : null,
  }
  return { ...record, recordHash: evidenceRecordHash(record) }
}

/** 记录自校验：recordHash 是否与内容匹配。 */
export function evidenceIntegrity(record) {
  if (!isRecord(record) || !nonEmpty(record.recordHash)) return false
  try {
    return evidenceRecordHash(record) === record.recordHash
  } catch {
    return false
  }
}

/**
 * 校验追加链（records 必须按写入顺序传入）。
 *
 * @returns {{ok:boolean, checked:number, brokenAt:number|null, tampered:number|null, code:string|null}}
 */
export function verifyEvidenceChain(records) {
  const list = (Array.isArray(records) ? records : []).filter(isRecord)
  let previous = null
  for (let index = 0; index < list.length; index += 1) {
    const record = list[index]
    if (!evidenceIntegrity(record)) {
      return { ok: false, checked: index + 1, brokenAt: index, tampered: index, code: 'record-tampered' }
    }
    const prevHash = nonEmpty(record.prevHash) ? record.prevHash : null
    const expectedPrev = previous === null ? null : previous.recordHash
    if (prevHash !== expectedPrev) {
      return { ok: false, checked: index + 1, brokenAt: index, tampered: null, code: 'chain-broken' }
    }
    previous = record
  }
  return { ok: true, checked: list.length, brokenAt: null, tampered: null, code: null }
}

/** 标记失效（返回新记录，不改原记录；recordHash 不变——哈希只覆盖内容）。 */
export function markEvidenceStale(record, { code = 'evidence-stale', message = '', at = Date.now() } = {}) {
  if (!isRecord(record)) throw new TypeError('markEvidenceStale(record) requires a record')
  if (record.status === 'stale') return { ...record }
  return {
    ...record,
    status: 'stale',
    staleReason: {
      code: nonEmpty(code) ? code : 'evidence-stale',
      message: typeof message === 'string' ? message : '',
      at: Number.isFinite(at) ? at : Date.now(),
    },
  }
}

/** 证据链的稳定摘要（写审计/决策 contentHash 用）。 */
export function evidenceChainDigest(records) {
  return sha256((Array.isArray(records) ? records : []).map((record) => ({
    evidenceId: record?.evidenceId ?? null,
    recordHash: record?.recordHash ?? null,
    status: record?.status ?? null,
  })))
}

export { canonicalJson }
