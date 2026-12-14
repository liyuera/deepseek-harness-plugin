import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, appendFile, symlink, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { baseline, compare, isNoisePath } from '../src/host/engine/baseline.js'

const created = []

after(async () => {
  await Promise.all(created.map((dir) => rm(dir, { recursive: true, force: true })))
})

async function tmp(prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  created.push(dir)
  return dir
}

// 测试 setup 也做 git 环境净化，避免用户全局 config / hook / 交互影响
const gitEnv = () => ({
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_COUNT: '0',
  GIT_TERMINAL_PROMPT: '0',
})

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: gitEnv() })

async function repo() {
  const dir = await tmp('orch-baseline-')
  git(dir, 'init', '-q')
  git(dir, 'config', 'user.email', 'p0@example.invalid')
  git(dir, 'config', 'user.name', 'p0')
  await writeFile(join(dir, 'a.txt'), 'a\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'init')
  return dir
}

test('scope 内改动被归到本节点', async () => {
  const dir = await repo()
  const b = await baseline({ cwd: dir })
  await writeFile(join(dir, 'a.txt'), 'a2\n')
  const d = await compare({ cwd: dir, baseline: b, scope: ['a.txt'] })
  assert.deepEqual(d.files, ['a.txt'])
  assert.deepEqual(d.violations, [])
})

test('symlink 已存在于基线：只改外部目标内容，靠 hash 命中该链接', async () => {
  const dir = await repo()
  const outside = await tmp('orch-outside-')
  await writeFile(join(outside, 'secret.txt'), 'x\n')
  await symlink(join(outside, 'secret.txt'), join(dir, 'link.txt'))
  const b = await baseline({ cwd: dir })
  assert.equal(b.files.has('link.txt'), true) // 基线时链接已存在：命中所靠的是 hash，不是路径新增
  await writeFile(join(outside, 'secret.txt'), 'evil\n')
  const d = await compare({ cwd: dir, baseline: b, scope: ['a.txt'] })
  assert.equal(d.files.concat(d.foreignChanges).includes('link.txt'), true)
  assert.deepEqual(d.files, []) // 路径不在 scope → 不是路径匹配造成的
})

test('symlink 指向目录：目标目录内改文件/新增文件都能检出', async () => {
  const dir = await repo()
  const outside = await tmp('orch-outside-')
  await mkdir(join(outside, 'shared'))
  await writeFile(join(outside, 'shared', 'f.txt'), '1\n')
  await symlink(join(outside, 'shared'), join(dir, 'dlink'))
  const b = await baseline({ cwd: dir })
  assert.match(b.files.get('dlink'), /^linkdir:/)
  await writeFile(join(outside, 'shared', 'f.txt'), '2\n')
  const d1 = await compare({ cwd: dir, baseline: b, scope: ['a.txt'] })
  assert.equal(d1.files.concat(d1.foreignChanges).includes('dlink'), true)
  await writeFile(join(outside, 'shared', 'new.txt'), 'n\n')
  const d2 = await compare({ cwd: dir, baseline: b, scope: ['a.txt'] })
  assert.equal(d2.files.concat(d2.foreignChanges).includes('dlink'), true)
})

test('已脏文件不被漏判（基线 hash 与 after hash 不同即算改动）', async () => {
  const dir = await repo()
  await writeFile(join(dir, 'dirty.txt'), 'd1\n')
  const b = await baseline({ cwd: dir })
  await writeFile(join(dir, 'dirty.txt'), 'd2\n')
  const d = await compare({ cwd: dir, baseline: b, scope: ['a.txt'] })
  assert.equal(d.files.concat(d.foreignChanges).includes('dirty.txt'), true)
})

test('改 .git/config 被 gitConfigChanged 捕获', async () => {
  const dir = await repo()
  const b = await baseline({ cwd: dir })
  git(dir, 'config', 'core.hooksPath', '.evil')
  const d = await compare({ cwd: dir, baseline: b, scope: [] })
  assert.equal(d.gitConfigChanged, true)
  assert.equal(d.gitHooksChanged, false)
})

test('新增 .git/hooks 钩子被 gitHooksChanged 捕获', async () => {
  const dir = await repo()
  const b = await baseline({ cwd: dir })
  await mkdir(join(dir, '.git', 'hooks'), { recursive: true })
  await writeFile(join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 0\n')
  const d = await compare({ cwd: dir, baseline: b, scope: [] })
  assert.equal(d.gitHooksChanged, true)
  assert.deepEqual(d.files, []) // .git 不进 files
})

test('改 .git/info/exclude 被 gitInfoExcludeChanged 捕获', async () => {
  const dir = await repo()
  const b = await baseline({ cwd: dir })
  await mkdir(join(dir, '.git', 'info'), { recursive: true })
  await appendFile(join(dir, '.git', 'info', 'exclude'), 'secret.txt\n')
  const d = await compare({ cwd: dir, baseline: b, scope: [] })
  assert.equal(d.gitInfoExcludeChanged, true)
})

test('node_modules 默认不纳入（性能优先，静默不可见）', async () => {
  const dir = await repo()
  await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true })
  await writeFile(join(dir, 'node_modules', 'pkg', 'm.js'), '1\n')
  const b = await baseline({ cwd: dir })
  assert.equal(b.files.has('node_modules/pkg/m.js'), false)
  await writeFile(join(dir, 'node_modules', 'pkg', 'm.js'), '2\n')
  const d = await compare({ cwd: dir, baseline: b, scope: ['**'] })
  assert.deepEqual(d.files, [])
  assert.deepEqual(d.outOfScope, [])
})

test('includeIgnoredDirs:true 时 node_modules 内改动能检出', async () => {
  const dir = await repo()
  await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true })
  await writeFile(join(dir, 'node_modules', 'pkg', 'm.js'), '1\n')
  const b = await baseline({ cwd: dir, includeIgnoredDirs: true })
  assert.equal(b.includeIgnoredDirs, true)
  assert.equal(b.files.has('node_modules/pkg/m.js'), true)
  await writeFile(join(dir, 'node_modules', 'pkg', 'm.js'), '2\n')
  const d = await compare({ cwd: dir, baseline: b, scope: ['**'] })
  assert.deepEqual(d.files, ['node_modules/pkg/m.js'])
})

test('scope 支持 **（整棵树）', async () => {
  const dir = await repo()
  const b = await baseline({ cwd: dir })
  await mkdir(join(dir, 'src', 'deep'), { recursive: true })
  await writeFile(join(dir, 'src', 'deep', 'x.js'), 'x\n')
  await writeFile(join(dir, 'notes.md'), 'n\n')
  const d = await compare({ cwd: dir, baseline: b, scope: ['**'] })
  assert.deepEqual(d.files.sort(), ['notes.md', 'src/deep/x.js'])
  assert.deepEqual(d.violations, [])
})

test('scope 支持 * 通配（不跨目录分隔符）', async () => {
  const dir = await repo()
  const b = await baseline({ cwd: dir })
  await mkdir(join(dir, 'src', 'deep'), { recursive: true })
  await writeFile(join(dir, 'notes.md'), 'n\n')
  await writeFile(join(dir, 'src', 'deep', 'x.js'), 'x\n')
  const d = await compare({ cwd: dir, baseline: b, scope: ['*.md'] })
  assert.deepEqual(d.files, ['notes.md'])
  assert.deepEqual(d.outOfScope, ['src/deep/x.js'])
})

test('scope 缺省 []：任何改动都不属于本节点', async () => {
  const dir = await repo()
  const b = await baseline({ cwd: dir })
  await writeFile(join(dir, 'a.txt'), 'a2\n')
  const d = await compare({ cwd: dir, baseline: b })
  assert.deepEqual(d.files, [])
  assert.deepEqual(d.violations, ['a.txt'])
})

test('工作区外写入不在 diff 里（由哨兵另行覆盖）', async () => {
  const dir = await repo()
  const outside = await tmp('orch-outside-')
  const b = await baseline({ cwd: dir })
  await writeFile(join(outside, 'x.txt'), 'x\n')
  const d = await compare({ cwd: dir, baseline: b, scope: [] })
  assert.deepEqual(d.files, [])
  assert.deepEqual(d.outOfScope, [])
})

test('repo-local filter.clean 不会被执行（基线不调 git 写操作）', async () => {
  const dir = await repo()
  const outside = await tmp('orch-outside-')
  const marker = join(outside, 'filter-ran')
  await writeFile(join(dir, '.gitattributes'), '*.txt filter=evil\n')
  git(dir, 'config', 'filter.evil.clean', `touch ${marker}`)
  await baseline({ cwd: dir })
  assert.equal(existsSync(marker), false) // baseline 全程不触发 filter
  // 反证：手工 git add 确实会触发该 filter（说明上面的 marker 断言有意义）
  await writeFile(join(dir, 'a.txt'), 'changed\n')
  git(dir, 'add', '-A')
  assert.equal(existsSync(marker), true)
})

test('baselineId 是排序清单 sha256，且不写 index / 不改变仓库状态', async () => {
  const dir = await repo()
  const b1 = await baseline({ cwd: dir })
  assert.match(b1.baselineId, /^[0-9a-f]{64}$/)
  assert.equal(existsSync(join(dir, '.git', 'orch-p0-index')), false)
  assert.equal(existsSync(join(dir, '.git', 'index.lock')), false)
  assert.equal(git(dir, 'status', '--porcelain').trim(), '') // 干净仓库：基线后状态保持干净
  const b2 = await baseline({ cwd: dir })
  assert.equal(b2.baselineId, b1.baselineId) // 快照确定性
  await writeFile(join(dir, 'b.txt'), 'b\n')
  const b3 = await baseline({ cwd: dir })
  assert.notEqual(b3.baselineId, b1.baselineId)
})

test('未改动时返回空 diff', async () => {
  const dir = await repo()
  const b = await baseline({ cwd: dir })
  const d = await compare({ cwd: dir, baseline: b, scope: ['**'] })
  assert.deepEqual(d.files, [])
  assert.deepEqual(d.deleted, [])
  assert.deepEqual(d.outOfScope, [])
  assert.deepEqual(d.diffStat, { added: 0, modified: 0, deleted: 0 })
  assert.equal(d.gitConfigChanged, false)
})

test('删除 scope 内文件归到 deleted，不算写入 files', async () => {
  const dir = await repo()
  const b = await baseline({ cwd: dir })
  await rm(join(dir, 'a.txt'))
  const d = await compare({ cwd: dir, baseline: b, scope: ['a.txt'] })
  assert.deepEqual(d.files, [])
  assert.deepEqual(d.deleted, ['a.txt'])
  assert.deepEqual(d.outOfScope, [])
  assert.deepEqual(d.diffStat, { added: 0, modified: 0, deleted: 1 })
})

test('范围外删除进 outOfScope，diffStat 仍记 deleted', async () => {
  const dir = await repo()
  const b = await baseline({ cwd: dir })
  await writeFile(join(dir, 'other.txt'), 'o\n')
  await rm(join(dir, 'a.txt'))
  const d = await compare({ cwd: dir, baseline: b, scope: ['other.txt'] })
  assert.deepEqual(d.files, ['other.txt'])
  assert.deepEqual(d.deleted, [])
  assert.deepEqual(d.outOfScope, ['a.txt'])
  assert.deepEqual(d.diffStat, { added: 1, modified: 0, deleted: 1 })
})

test('scope 支持 ? 单字符通配', async () => {
  const dir = await repo()
  const b = await baseline({ cwd: dir })
  await writeFile(join(dir, 'a1.txt'), '1\n')
  await writeFile(join(dir, 'a10.txt'), '10\n')
  await writeFile(join(dir, 'b1.txt'), 'b\n')
  const d = await compare({ cwd: dir, baseline: b, scope: ['a?.txt'] })
  assert.deepEqual(d.files, ['a1.txt'])
  assert.deepEqual(d.outOfScope, ['a10.txt', 'b1.txt'])
})

test('OS 元数据 .DS_Store：新增/改写都不算改动面（Finder 会异步刷它）', async () => {
  const dir = await repo()
  const b = await baseline({ cwd: dir })
  assert.equal(b.files.has('.DS_Store'), false) // 基线里就不收
  await writeFile(join(dir, '.DS_Store'), 'Bud1\n')
  await writeFile(join(dir, 'a.txt'), 'a2\n')
  const d = await compare({ cwd: dir, baseline: b, scope: ['a.txt'] })
  assert.deepEqual(d.files, ['a.txt'])
  assert.deepEqual(d.outOfScope, []) // 关键：不判越界
  assert.deepEqual(d.violations, [])
  assert.deepEqual(d.diffStat, { added: 0, modified: 1, deleted: 0 })
  // 子目录里的同名元数据同样跳过
  await mkdir(join(dir, 'sub'), { recursive: true })
  await writeFile(join(dir, 'sub', '.DS_Store'), 'Bud1\n')
  const d2 = await compare({ cwd: dir, baseline: b, scope: ['a.txt'] })
  assert.deepEqual(d2.outOfScope, [])
})

test('isNoisePath：按路径段判定，不误伤名字里含 DS_Store 的项目文件', async () => {
  assert.equal(isNoisePath('.DS_Store'), true)
  assert.equal(isNoisePath('docs/.DS_Store'), true)
  assert.equal(isNoisePath('src/.DS_Store.txt'), false)
  assert.equal(isNoisePath('src/ds_store.md'), false)
  assert.equal(isNoisePath(''), false)
})
