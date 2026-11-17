/**
 * P0 基线快照：私有 git index + 逐路径 hash，覆盖 git status 差分看不见的改动。
 * P1 会移到 src/host/evidence/，函数签名保持不变。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, lstat, readlink, readdir, realpath, rm } from 'node:fs/promises'
import { join, relative } from 'node:path'

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

const gitEnv = () => ({
  ...process.env,
  GIT_CONFIG_COUNT: '0',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
})

const git = (cwd, args, env = {}) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...gitEnv(), ...env } })

async function walk(dir, base = dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue
    const path = join(dir, entry.name)
    const rel = relative(base, path)
    const stat = await lstat(path)
    if (stat.isSymbolicLink()) {
      let targetHash = 'missing'
      try {
        const real = await realpath(path)
        const targetStat = await lstat(real)
        if (targetStat.isFile()) targetHash = sha256(await readFile(real))
      } catch {
        // 悬空链接保留 'missing' 作为可比较状态
      }
      out.push({ path: rel, hash: `link:${await readlink(path)}:${targetHash}` })
    } else if (stat.isDirectory()) {
      await walk(path, base, out)
    } else {
      out.push({ path: rel, hash: sha256(await readFile(path)), size: stat.size })
    }
  }
  return out
}

export async function baseline({ cwd }) {
  const indexFile = join(cwd, '.git', 'orch-p0-index')
  await rm(indexFile, { force: true })
  git(cwd, ['add', '-A'], { GIT_INDEX_FILE: indexFile, GIT_WORK_TREE: cwd })
  const tree = git(cwd, ['write-tree'], { GIT_INDEX_FILE: indexFile, GIT_WORK_TREE: cwd }).trim()
  const files = await walk(cwd)
  const gitConfig = await readFile(join(cwd, '.git', 'config'), 'utf8').catch(() => '')
  return {
    baselineId: tree,
    tree,
    files: new Map(files.map((f) => [f.path, f.hash])),
    fileList: files,
    gitConfigHash: sha256(gitConfig),
  }
}

export async function compare({ cwd, baseline, scope }) {
  const after = await walk(cwd)
  const afterMap = new Map(after.map((f) => [f.path, f.hash]))
  const changed = []
  for (const [path, hash] of afterMap) {
    if (baseline.files.get(path) !== hash) changed.push(path)
  }
  for (const path of baseline.files.keys()) {
    if (!afterMap.has(path)) changed.push(path)
  }
  const inScope = (path) =>
    scope.some((glob) => path === glob || (glob.endsWith('/**') && path.startsWith(glob.slice(0, -2))))
  const outOfScope = changed.filter((path) => inScope(path) === false)
  const gitConfig = await readFile(join(cwd, '.git', 'config'), 'utf8').catch(() => '')
  // P0 阶段：归属未知的改动先一律进 outOfScope；P1 再按时间/文件 hash 拆 violations 与 foreignChanges。
  return {
    files: changed.filter(inScope),
    outOfScope,
    violations: outOfScope,
    foreignChanges: outOfScope,
    gitConfigChanged: sha256(gitConfig) !== baseline.gitConfigHash,
  }
}
