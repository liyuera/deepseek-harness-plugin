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
import { promises as defaultFs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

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
    const line = `${JSON.stringify({
      ts: new Date(Number.isFinite(record.at) ? record.at : Date.now()).toISOString(),
      actor: record.actor,
      action: record.action,
      source: record.source,
      projectId: record.projectId ?? null,
      target: record.target ?? null,
      result: record.result ?? null,
      detail: record.detail ?? null,
    })}\n`
    try {
      await fs.mkdir(join(base, folder, dateOf(record.at)), { recursive: true })
      await fs.appendFile(path, line, 'utf8')
      writes.count += 1
      writes.lastPath = path
      return { ok: true, path }
    } catch {
      writes.failures += 1
      return { ok: false, code: 'write-failed', path }
    }
  }

  return { append, root: base, stats: () => ({ ...writes }) }
}
