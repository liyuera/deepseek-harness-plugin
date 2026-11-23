/**
 * P6-04 操作日志文件层：`<root>/<项目>/<YYYY-MM-DD>/<类型>.log`。
 *
 * - 项目目录：`<项目名安全化>-<projectId 前 12 位>`；无项目事件进 `_global/`。
 * - 日期：主机本地时区（与用户阅读一致），格式 YYYY-MM-DD。
 * - 类型：engine（自动执行）/ human（人工审核）/ ui（画布按钮）/ agent（agent 工具）/ system（其余）。
 * - 每行一条 JSON（ts/actor/action/target/result/detail），append-only。
 *
 * 目录按需创建；写入失败返回 `{ok:false}`，绝不抛出（日志不能影响主流程）。
 */
import { createHash } from 'node:crypto'
import { promises as defaultFs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 审计哈希链：payload 字段顺序固定，prevHash 串上一条记录 hash。 */
export function auditChainPayload(entry) {
  return JSON.stringify({
    ts: entry.ts,
    actor: entry.actor,
    action: entry.action,
    source: entry.source,
    projectId: entry.projectId,
    target: entry.target,
    result: entry.result,
    detail: entry.detail,
  })
}

export function auditChainHash(prevHash, entry) {
  return createHash('sha256').update(`${prevHash === null || prevHash === undefined ? '' : prevHash}\n${auditChainPayload(entry)}`).digest('hex')
}

export const DEFAULT_AUDIT_ROOT = join(homedir() || '.', '.dsh', 'orchestrator', 'logs')

/** 项目名 → 安全目录名（保留中英文/数字，其它替换为 -），附 projectId 前缀避免重名。 */
export function projectFolderOf(projectId, projectName) {
  if (typeof projectId !== 'string' || projectId === '') return '_global'
  const raw = typeof projectName === 'string' && projectName !== '' ? projectName : projectId
  const safe = raw
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  const shortId = projectId.replace(/^proj-/, '').slice(0, 12)
  return `${safe === '' ? 'project' : safe}-${shortId}`
}

/** 日志类型（按 actor/source/action 归类）。 */
export function logTypeOf(record) {
  const source = record?.source
  const action = typeof record?.action === 'string' ? record.action : ''
  const actorKind = record?.actor?.kind
  if (source === 'engine') return 'engine'
  if (source === 'tool') return 'agent'
  if (source === 'ui' || action.startsWith('ui:')) return 'ui'
  if (actorKind === 'user') return 'human'
  return 'system'
}

/** 主机本地日期 YYYY-MM-DD。 */
export function dateOf(at) {
  const date = new Date(Number.isFinite(at) ? at : Date.now())
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * @param {{root?: string, fs?: object, projectNameOf?: (projectId: string) => string|undefined}} [deps]
 */
export function createFileAudit({ root = DEFAULT_AUDIT_ROOT, fs = defaultFs, projectNameOf = () => undefined } = {}) {
  const base = typeof root === 'string' && root !== '' ? root : DEFAULT_AUDIT_ROOT
  const writes = { count: 0, failures: 0, lastPath: null }
  /** 每文件最后一条 hash（懒加载，进程内串行）。 */
  const lastHashes = new Map()
  let writeQueue = Promise.resolve()
  /** 读取文件最后一条记录的 hash（新进程/跨天恢复链）。 */
  async function lastHashOf(path) {
    if (lastHashes.has(path)) return lastHashes.get(path)
    let hash = null
    if (typeof fs.readFile === 'function') {
      try {
        const text = await fs.readFile(path, 'utf8')
        const lines = text.split('\n').filter((line) => line.trim() !== '')
        const last = lines.length > 0 ? JSON.parse(lines[lines.length - 1]) : null
        if (last !== null && typeof last.hash === 'string') hash = last.hash
      } catch {
        hash = null
      }
    }
    lastHashes.set(path, hash)
    return hash
  }

  /**
   * 追加一条记录到对应文件；返回 `{ok, path}`。
   * @param {object} record audit 记录（含 projectId/at/actor/action/source/target/detail/result）
   */
  async function append(record) {
    if (record === null || typeof record !== 'object') return { ok: false, code: 'invalid-record' }
    let projectName
    try {
      projectName = record.projectId === null || record.projectId === undefined
        ? undefined
        : projectNameOf(record.projectId)
    } catch {
      projectName = undefined
    }
    const folder = projectFolderOf(record.projectId ?? '', projectName)
    const path = join(base, folder, dateOf(record.at), `${logTypeOf(record)}.log`)
    const entry = {
      ts: new Date(Number.isFinite(record.at) ? record.at : Date.now()).toISOString(),
      actor: record.actor,
      action: record.action,
      source: record.source,
      projectId: record.projectId ?? null,
      target: record.target ?? null,
      result: record.result ?? null,
      detail: record.detail ?? null,
    }
    const run = async () => {
      const prevHash = await lastHashOf(path)
      const hash = auditChainHash(prevHash, entry)
      const line = `${JSON.stringify({ ...entry, prevHash: prevHash ?? '', hash })}\n`
      try {
        await fs.mkdir(join(base, folder, dateOf(record.at)), { recursive: true })
        await fs.appendFile(path, line, 'utf8')
        lastHashes.set(path, hash)
        writes.count += 1
        writes.lastPath = path
        return { ok: true, path, hash }
      } catch {
        writes.failures += 1
        return { ok: false, code: 'write-failed', path }
      }
    }
    writeQueue = writeQueue.then(run, run)
    return writeQueue
  }

  return { append, root: base, stats: () => ({ ...writes }) }
}

/**
 * 离线校验审计链：扫描 root 下所有 *.log，按行校验 prevHash/hash 串接。
 *
 * @param {{root?: string, fs?: object}} [deps]
 * @returns {Promise<{ok:boolean, files:number, lines:number, broken:Array<{path:string,line:number,reason:string}>}>}
 */
export async function verifyAuditChain({ root = DEFAULT_AUDIT_ROOT, fs = defaultFs } = {}) {
  const base = typeof root === 'string' && root !== '' ? root : DEFAULT_AUDIT_ROOT
  const broken = []
  let files = 0
  let lines = 0
  let legacy = 0
  async function walk(dir) {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.name.endsWith('.log')) {
        files += 1
        let text = ''
        try {
          text = await fs.readFile(path, 'utf8')
        } catch {
          broken.push({ path, line: 0, reason: 'read-failed' })
          continue
        }
        let prev = ''
        let chainStarted = false
        const rows = text.split('\n').filter((line) => line.trim() !== '')
        for (let index = 0; index < rows.length; index += 1) {
          lines += 1
          let parsed
          try {
            parsed = JSON.parse(rows[index])
          } catch {
            broken.push({ path, line: index + 1, reason: 'invalid-json' })
            break
          }
          if (typeof parsed.hash !== 'string' || typeof parsed.prevHash !== 'string') {
            // 兼容历史日志：链启用前的记录作为 legacy 前缀跳过，不判断链。
            if (chainStarted === false) {
              legacy += 1
              continue
            }
            broken.push({ path, line: index + 1, reason: 'missing-chain-fields' })
            break
          }
          chainStarted = true
          if (parsed.prevHash !== prev) {
            broken.push({ path, line: index + 1, reason: 'prevHash-mismatch' })
            break
          }
          const expected = auditChainHash(parsed.prevHash, parsed)
          if (expected !== parsed.hash) {
            broken.push({ path, line: index + 1, reason: 'hash-mismatch' })
            break
          }
          prev = parsed.hash
        }
      }
    }
  }
  await walk(base)
  return { ok: broken.length === 0, files, lines, legacy, broken }
}
