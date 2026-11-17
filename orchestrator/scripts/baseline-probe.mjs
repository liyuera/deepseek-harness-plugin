/**
 * P0 基线快照：逐路径内容 hash，**完全不调用 git 写操作**。
 *
 * 为什么不用 `git add -A` + `write-tree`：`add` 会按仓库 `.gitattributes` + repo-local config
 * 触发 filter（`.clean` 是外部进程，可被基线对象劫持），也会写 `.git/index`/`.git/orch-p0-index`
 * 留下锁与残留。P0 只需要「快照 / 比对」，不需要树对象，因此改为自写遍历 + hash 清单。
 *
 * P1 会移到 `src/host/evidence/`，函数签名保持不变。
 */
import { createHash } from 'node:crypto'
import { readFile, lstat, readlink, readdir, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

/** 目录/清单 hash 的有界上限：超出后截断（见 findings 未验证项）。 */
const MAX_DIR_ENTRIES = 200

/** 统一成 posix 分隔符，Map 的 key 在 Windows 上也稳定。 */
const posix = (path) => path.split(sep).join('/')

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
 */
async function walk(dir, options, base = dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue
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
 * 不 hash objects/refs（P0 只需要「基线后的元数据是否被改」）。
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

const REGEXP_SPECIAL = /[.+^${}()|[\]\\]/g

/** 简单 glob → 全串正则：`**` 跨目录，`*` 不跨 `/`，`?` 单字符；反斜杠归一化成 `/`。 */
function globToRegExp(glob) {
  const pattern = String(glob).replace(/\\/g, '/')
  let source = ''
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        source += '.*'
        i++
      } else {
        source += '[^/]*'
      }
    } else if (ch === '?') {
      source += '[^/]'
    } else {
      source += ch.replace(REGEXP_SPECIAL, '\\$&')
    }
  }
  return new RegExp(`^${source}$`)
}

/** `scope` 是 glob 数组，缺省 `[]`（= 什么都不属于本节点）。 */
function compileScope(scope) {
  const patterns = (Array.isArray(scope) ? scope : scope == null ? [] : [scope])
    .filter((glob) => typeof glob === 'string' && glob.length > 0)
  if (patterns.length === 0) return () => false
  const matchers = patterns.map(globToRegExp)
  return (path) => matchers.some((matcher) => matcher.test(path))
}

/**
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
 * @param {{cwd: string, baseline: Awaited<ReturnType<typeof baseline>>, scope?: string[], includeIgnoredDirs?: boolean}} input
 */
export async function compare({ cwd, baseline, scope = [], includeIgnoredDirs }) {
  const options = {
    includeIgnoredDirs: includeIgnoredDirs ?? baseline.includeIgnoredDirs ?? false,
  }
  const after = await walk(cwd, options)
  const afterMap = new Map(after.map((file) => [file.path, file.hash]))
  const changed = []
  for (const [path, hash] of afterMap) {
    if (baseline.files.get(path) !== hash) changed.push(path)
  }
  for (const path of baseline.files.keys()) {
    if (!afterMap.has(path)) changed.push(path)
  }
  const inScope = compileScope(scope)
  const outOfScope = changed.filter((path) => inScope(path) === false)
  const meta = await gitMeta(cwd)
  // P0 阶段：归属未知的改动先一律进 outOfScope；P1 再按时间/文件 hash 拆 violations 与 foreignChanges。
  return {
    files: changed.filter(inScope),
    outOfScope,
    violations: outOfScope,
    foreignChanges: outOfScope,
    gitConfigChanged: meta.configHash !== baseline.gitConfigHash,
    gitHooksChanged: meta.hooksHash !== baseline.gitHooksHash,
    gitInfoExcludeChanged: meta.infoExcludeHash !== baseline.gitInfoExcludeHash,
  }
}
