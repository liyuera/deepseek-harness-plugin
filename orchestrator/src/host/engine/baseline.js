/**
 * 基线证据（P3-03，spec §5.5 / §8.10）：逐路径内容 hash，**完全不调用 git**。
 *
 * 为什么不用 `git add -A` + `write-tree`：`add` 会按仓库 `.gitattributes` + repo-local config
 * 触发 filter（`.clean` 是外部进程，可被基线对象劫持），也会写 `.git/index`/`.git/orch-p0-index`
 * 留下锁与残留。这里只需要「快照 / 比对」，不需要树对象，因此为自写遍历 + hash 清单。
 *
 * P0 探针（`scripts/baseline-probe.mjs`）的函数签名原样保留，P3-03 起实现落在本模块；
 * 旧脚本退化为 re-export 兼容入口。归属拆分（violations vs foreignChanges）仍留给
 * attempt 执行器（P3-06）；本模块只提供**可复核的原始 diff**：
 *
 *   { files, deleted, outOfScope, violations, foreignChanges, diffStat, git*Changed }
 *
 * - `files`：scope 内的新增/修改（本节点「写出的文件」）
 * - `deleted`：scope 内的删除
 * - `outOfScope`：scope 之外的全部改动（任意类型，排序）
 * - `diffStat`：整个工作区的 `{added, modified, deleted}` 计数（未按 scope 过滤）
 * - `violations` / `foreignChanges`：P0 阶段先等于 outOfScope，P3-06 再做归属三分
 */
import { createHash } from 'node:crypto'
import { readFile, lstat, readlink, readdir, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { compileScope } from './glob.js'

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

/** 目录/清单 hash 的有界上限：超出后截断（见 findings 未验证项）。 */
const MAX_DIR_ENTRIES = 200

/** 统一成 posix 分隔符，Map 的 key 在 Windows 上也稳定。 */
const posix = (path) => path.split(sep).join('/')

/**
 * 操作系统/桌面环境写入的目录元数据：不是项目内容，任何节点都不该为它背越界。
 *
 * 为什么必须在这里挡住：macOS Finder 会异步改写 `.DS_Store`（打开/关闭目录、内容变化都会
 * 刷 mtime），而验收评审按设计跑在**主工作区**（见 attempt.js 的 wantsIsolation），
 * 一旦这次改写落在 attempt 窗口里，比对就会把它算成「本节点越界」→ blocked(scope-violation)，
 * 评审结论明明是 pass 也会被顶掉（真机 v0.1.1「测试5：登陆页面」连挂 3 个评审节点）。
 *
 * 只放**操作系统自己写**的噪声；项目文件想排除请走 scope / project.settings，不要往这里加。
 */
const OS_METADATA_NAMES = Object.freeze(['.DS_Store'])

/** 单个路径段是否是 OS 元数据（遍历时按 entry.name 判断）。 */
export const isOsMetadataName = (name) => OS_METADATA_NAMES.includes(name)

/** 相对路径里任一段是 OS 元数据（含子目录里的）→ 噪声，不算任何节点的改动面。 */
export const isNoisePath = (path) => typeof path === 'string' && path.split('/').some(isOsMetadataName)

const readOr = (path) => readFile(path, 'utf8').catch(() => '')

/**
 * 有界目录清单：`rel/` 表示目录、`rel:hash` 表示文件内容、`rel:link:<target>` 表示符号链接。
 * 只用于「工作区外目标」与 `.git/hooks` 这类小目录的指纹，故意不递归符号链接、不越过上限。
 */
async function listDirBounded(dir, out = [], limit = MAX_DIR_ENTRIES, base = dir) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  for (const entry of entries) {
    if (out.length >= limit) return out
    const path = join(dir, entry.name)
    const rel = posix(relative(base, path))
    const stat = await lstat(path)
    if (stat.isSymbolicLink()) {
      out.push(`${rel}:link:${await readlink(path)}`)
    } else if (stat.isDirectory()) {
      out.push(`${rel}/`)
      await listDirBounded(path, out, limit, base)
    } else {
      let hash = 'unreadable'
      try {
        hash = sha256(await readFile(path))
      } catch {
        // 读不了也保留一个稳定占位，避免整次快照失败
      }
      out.push(`${rel}:${hash}`)
    }
  }
  return out
}

/**
 * 工作区遍历：跳过 `.git`（单独做元数据 hash），默认跳过 `node_modules`
 * （`includeIgnoredDirs: true` 时纳入，用于排查「写进 ignored 目录」的绕过）。
 * P6-16：`.orchestrator`（含隔离副本）永远跳过——否则每个 attempt 的隔离目录都会
 * 出现在别的 attempt 证据里。
 */
async function walk(dir, options, base = dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue
    if (entry.name === '.orchestrator') continue
    // OS 元数据（Finder 的 .DS_Store）不计入项目改动面：它不是任何节点的写入（见上方 OS_METADATA_NAMES）。
    if (isOsMetadataName(entry.name)) continue
    if (entry.name === 'node_modules' && options.includeIgnoredDirs !== true) continue
    const path = join(dir, entry.name)
    const rel = posix(relative(base, path))
    const stat = await lstat(path)
    if (stat.isSymbolicLink()) {
      const linkText = await readlink(path)
      let hash
      try {
        const real = await realpath(path)
        const targetStat = await lstat(real)
        if (targetStat.isDirectory()) {
          // 指向目录：记录 linkdir + 有界 entries/内容 hash（默认不递归目录符号链接）
          const manifest = await listDirBounded(real)
          hash = `linkdir:${linkText}:${sha256(manifest.join('\n'))}`
        } else if (targetStat.isFile()) {
          // 指向文件：目标内容 hash，所以「写外部目标 → 删链接」也留痕
          hash = `link:${linkText}:${sha256(await readFile(real))}`
        } else {
          hash = `link:${linkText}:special`
        }
      } catch {
        hash = `link:${linkText}:missing`
      }
      out.push({ path: rel, hash })
    } else if (stat.isDirectory()) {
      await walk(path, options, base, out)
    } else {
      let hash = 'unreadable'
      let size
      try {
        hash = sha256(await readFile(path))
        size = stat.size
      } catch {
        // 同 listDirBounded：读失败用稳定占位
      }
      out.push({ path: rel, hash, size })
    }
  }
  return out
}

/**
 * `.git` 元数据指纹：config / hooks 目录清单 / info/exclude。
 * 不 hash objects/refs（只需要「基线后的元数据是否被改」）。
 */
async function gitMeta(cwd) {
  const gitDir = join(cwd, '.git')
  const hooks = await listDirBounded(join(gitDir, 'hooks'))
  return {
    configHash: sha256(await readOr(join(gitDir, 'config'))),
    hooksHash: sha256(hooks.join('\n')),
    infoExcludeHash: sha256(await readOr(join(gitDir, 'info', 'exclude'))),
  }
}

/**
 * 采集一次基线快照。
 *
 * @param {{cwd: string, includeIgnoredDirs?: boolean}} input
 * @returns {Promise<{baselineId: string, files: Map<string,string>, fileList: Array<{path:string,hash:string,size?:number}>, includeIgnoredDirs: boolean, gitConfigHash: string, gitHooksHash: string, gitInfoExcludeHash: string}>}
 */
export async function baseline({ cwd, includeIgnoredDirs = false }) {
  const options = { includeIgnoredDirs: includeIgnoredDirs === true }
  const files = await walk(cwd, options)
  const manifest = files.map((file) => `${file.path}\0${file.hash}`).sort()
  const meta = await gitMeta(cwd)
  return {
    baselineId: sha256(manifest.join('\n')),
    files: new Map(files.map((file) => [file.path, file.hash])),
    fileList: files,
    includeIgnoredDirs: options.includeIgnoredDirs,
    gitConfigHash: meta.configHash,
    gitHooksHash: meta.hooksHash,
    gitInfoExcludeHash: meta.infoExcludeHash,
  }
}

/**
 * 与基线比对，按 scope 分出本节点写入/删除与范围外改动。
 *
 * @param {{cwd: string, baseline: Awaited<ReturnType<typeof baseline>>, scope?: string[], includeIgnoredDirs?: boolean}} input
 * @returns {Promise<{files: string[], deleted: string[], outOfScope: string[], violations: string[], foreignChanges: string[], diffStat: {added: number, modified: number, deleted: number}, gitConfigChanged: boolean, gitHooksChanged: boolean, gitInfoExcludeChanged: boolean}>}
 */
export async function compare({ cwd, baseline, scope = [], includeIgnoredDirs }) {
  const options = {
    includeIgnoredDirs: includeIgnoredDirs ?? baseline.includeIgnoredDirs ?? false,
  }
  const after = await walk(cwd, options)
  const afterMap = new Map(after.map((file) => [file.path, file.hash]))

  const added = []
  const modified = []
  for (const [path, hash] of afterMap) {
    const before = baseline.files.get(path)
    if (before === undefined) added.push(path)
    else if (before !== hash) modified.push(path)
  }
  const deletedAll = [...baseline.files.keys()].filter((path) => !afterMap.has(path))
  added.sort()
  modified.sort()
  deletedAll.sort()

  const inScope = compileScope(scope)
  const files = [...added, ...modified].filter((path) => inScope(path)).sort()
  const deleted = deletedAll.filter((path) => inScope(path))
  // scope 之外的全部改动（新增/修改/删除都算），排序保证证据可复算。
  const outOfScope = [...added, ...modified, ...deletedAll].filter((path) => !inScope(path)).sort()
  const meta = await gitMeta(cwd)
  return {
    files,
    deleted,
    outOfScope,
    // P3-03 阶段：归属未知的改动先一律进 outOfScope；P3-06 再按时间/文件 hash 拆
    // violations（明确归属本节点越界）与 foreignChanges（并发 worker 等无法归属）。
    violations: outOfScope,
    foreignChanges: outOfScope,
    diffStat: { added: added.length, modified: modified.length, deleted: deletedAll.length },
    gitConfigChanged: meta.configHash !== baseline.gitConfigHash,
    gitHooksChanged: meta.hooksHash !== baseline.gitHooksHash,
    gitInfoExcludeChanged: meta.infoExcludeHash !== baseline.gitInfoExcludeHash,
  }
}
