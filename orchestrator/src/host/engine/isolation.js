/**
 * 隔离工作区（P6-16，spec §6.4「worktree 沙箱」的 MVP）：
 * 每个 attempt 在项目目录下的 `.orchestrator/iso/<node>-<attempt>` 里跑一份**独立副本**，
 * 子代理 cwd 指向副本；验收通过后再把「本节点 scope 内的改动」按文件回写到主工作区，
 * 并且在回写前逐文件校验「主工作区该文件自 attempt 开始没有被别人改过」，冲突则判
 * `merge-conflict` 而不是覆盖——从根上消除并发 worker 互相污染证据 / 互相覆盖的问题。
 *
 * 为什么是「副本」而不是 `git worktree`：非 git 工作区也要能隔离；副本不需要 branch/ref
 * 记账，回写规则（scope 内文件）与现有证据模型（baseline diff）完全一致。`.git`、
 * `node_modules`、`.orchestrator` 不复制（后两者会链接/排除），因此 200 节点项目的复制
 * 成本只与源码体积有关。
 *
 * 全部副作用通过注入的 `fs`（默认 node:fs/promises）与 `crypto`（默认 node:crypto）完成，
 * 离线可测。
 */
import { createHash as nodeCreateHash } from 'node:crypto'
import { copyFile, lstat, mkdir, readFile, readdir, readlink, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

import { baseline } from './baseline.js'
import { compileScope } from './glob.js'

/** 复制/基线时永远跳过的顶层目录名（出现在任意深度都跳过）。 */
export const ISOLATION_IGNORED_SEGMENTS = Object.freeze(['.git', 'node_modules', '.orchestrator'])

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const posix = (path) => path.split(sep).join('/')
const fail = (code, message, extra) => ({ ok: false, code, message, ...extra })

const safeSegment = (value) => String(value).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)

/** 相对路径安全检查：必须是工作区内的相对路径，且不能落在 `.orchestrator` 里。 */
function relInside(root, absolute) {
  const rel = posix(relative(root, absolute))
  if (rel === '' || rel.startsWith('..') || rel.includes('\0')) return null
  const segments = rel.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null
  if (segments[0] === '.orchestrator') return null
  return rel
}

/**
 * @param {object} [deps]
 * @param {() => number} [deps.now]
 * @param {string} [deps.isoRootName] 隔离根目录名（默认 `.orchestrator`）
 * @param {{baseline?: Function}} [deps.hooks] 测试 seam
 * @returns {{prepare: Function, apply: Function, discard: Function}}
 */
export function createWorkspaceIsolation({ now = Date.now, isoRootName = '.orchestrator' } = {}) {
  if (typeof isoRootName !== 'string' || isoRootName === '' || isoRootName.includes('/')) {
    throw new TypeError('createWorkspaceIsolation({ isoRootName }) must be a single directory name')
  }
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())
  const sha256 = (value) => nodeCreateHash('sha256').update(value).digest('hex')

  /** 主工作区某文件当前 hash；不存在返回 null；读失败视为冲突（返回 undefined）。 */
  async function hashAt(root, rel) {
    const path = join(root, rel)
    try {
      const stat = await lstat(path)
      if (stat.isSymbolicLink()) return `link:${await readlink(path)}`
      if (!stat.isFile()) return undefined
      return sha256(await readFile(path))
    } catch (error) {
      if (error !== null && typeof error === 'object' && error.code === 'ENOENT') return null
      return undefined
    }
  }

  /** 递归复制目录（跳过忽略目录；符号链接按原样复制，不跟随）。 */
  async function copyTree(sourceDir, targetDir) {
    await mkdir(targetDir, { recursive: true })
    const entries = await readdir(sourceDir, { withFileTypes: true })
    for (const entry of entries) {
      if (ISOLATION_IGNORED_SEGMENTS.includes(entry.name)) continue
      const source = join(sourceDir, entry.name)
      const target = join(targetDir, entry.name)
      const info = await lstat(source)
      if (info.isSymbolicLink()) {
        await symlink(await readlink(source), target).catch(() => undefined)
      } else if (info.isDirectory()) {
        await copyTree(source, target)
      } else if (info.isFile()) {
        await copyFile(source, target)
      }
    }
  }

  /**
   * 准备隔离副本。
   *
   * @param {{projectId: string, nodeId: string, attemptId: string, root: string}} input
   * @returns {Promise<{ok: true, dir: string, rel: string, root: string, files: Map<string,string>} | {ok: false, code: string, message: string}>}
   */
  async function prepare({ projectId, nodeId, attemptId, root } = {}) {
    if (typeof root !== 'string' || root === '') return fail('invalid-arguments', 'root 必填')
    if (typeof nodeId !== 'string' || nodeId === '') return fail('invalid-arguments', 'nodeId 必填')
    let realRoot
    try {
      realRoot = await realpath(root)
    } catch (error) {
      return fail('workspace-unavailable', `项目工作区不可用：${error instanceof Error ? error.message : String(error)}`)
    }

    const rel = `${isoRootName}/iso/${safeSegment(nodeId)}-${safeSegment(attemptId ?? timestamp())}`
    const dir = join(realRoot, rel)
    try {
      await rm(dir, { recursive: true, force: true })
      await mkdir(dirname(dir), { recursive: true })
      // 不能用 fs.cp：目标目录在源目录里（cp 拒绝 self-subdirectory）。逐项复制，
      // 跳过忽略目录、保留符号链接原样。
      await copyTree(realRoot, dir)
    } catch (error) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      return fail('isolation-failed', `创建隔离副本失败：${error instanceof Error ? error.message : String(error)}`)
    }

    // node_modules 用符号链接挂进来：worker 跑测试要能 resolve 依赖，但不要复制一份。
    try {
      const stat = await lstat(join(realRoot, 'node_modules'))
      if (stat.isDirectory()) await symlink(join(realRoot, 'node_modules'), join(dir, 'node_modules'), 'dir')
    } catch {
      // 没有 node_modules 或链接失败都不阻断（纯前端/零依赖项目不需要）。
    }

    // 主工作区的 attempt 前清单：回写时用它检测「别人是否动过这个文件」。
    let snapshot
    try {
      snapshot = await baseline({ cwd: realRoot })
    } catch (error) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      return fail('isolation-failed', `主工作区基线失败：${error instanceof Error ? error.message : String(error)}`)
    }
    return { ok: true, dir, rel, root: realRoot, files: snapshot.files }
  }

  /**
   * 把隔离副本里的「scope 内改动」回写到主工作区；逐文件做冲突检测。
   *
   * @param {{prepared: object, scope?: string[], changedFiles?: string[], deletedFiles?: string[]}} input
   * @returns {Promise<{ok: true, files: string[], deleted: string[]} | {ok: false, code: string, message: string, files?: string[]}>}
   */
  async function apply({ prepared, scope = [], changedFiles = [], deletedFiles = [] } = {}) {
    if (!isRecord(prepared) || typeof prepared.dir !== 'string' || typeof prepared.root !== 'string') {
      return fail('invalid-arguments', 'prepared 必填')
    }
    const inScope = compileScope(Array.isArray(scope) ? scope : [])
    const paths = [...new Set([...(Array.isArray(changedFiles) ? changedFiles : []), ...(Array.isArray(deletedFiles) ? deletedFiles : [])])]
      .filter((path) => typeof path === 'string' && path !== '')
      .sort()
    const conflicts = []
    const applied = []
    const removed = []
    const deletes = new Set(Array.isArray(deletedFiles) ? deletedFiles : [])
    for (const path of paths) {
      const rel = relInside(prepared.root, resolve(prepared.root, path))
      if (rel === null) return fail('invalid-path', `回写路径越界：${path}`)
      if (!inScope(rel)) return fail('scope-violation', `回写路径不在节点写范围：${rel}`)
      const before = prepared.files instanceof Map ? prepared.files.get(rel) : undefined
      const current = await hashAt(prepared.root, rel)
      if (current === undefined) return fail('merge-conflict', `主工作区文件不可读：${rel}`, { files: [rel] })
      const existedBefore = before !== undefined
      if (existedBefore && current !== before) { conflicts.push(rel); continue }
      if (!existedBefore && current !== null) { conflicts.push(rel); continue }
      const isoPath = join(prepared.dir, rel)
      try {
        if (deletes.has(path)) {
          if (current !== null) await unlink(join(prepared.root, rel))
          removed.push(rel)
        } else {
          const content = await readFile(isoPath)
          await mkdir(dirname(join(prepared.root, rel)), { recursive: true })
          await writeFile(join(prepared.root, rel), content)
          applied.push(rel)
        }
      } catch (error) {
        return fail('apply-failed', `回写失败：${rel}：${error instanceof Error ? error.message : String(error)}`, { files: [rel] })
      }
    }
    if (conflicts.length > 0) {
      return fail('merge-conflict', `主工作区已被改动，回写冲突：${conflicts.slice(0, 3).join(', ')}${conflicts.length > 3 ? ' 等' : ''}`, { files: conflicts })
    }
    return { ok: true, files: applied, deleted: removed }
  }

  /** 删除隔离副本（幂等；失败不抛）。 */
  async function discard({ prepared } = {}) {
    const dir = isRecord(prepared) && typeof prepared.dir === 'string' ? prepared.dir : null
    if (dir === null) return { ok: true, discarded: false }
    try {
      await rm(dir, { recursive: true, force: true })
      return { ok: true, discarded: true }
    } catch {
      return { ok: true, discarded: false }
    }
  }

  return { prepare, apply, discard }
}
