import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createWorkspaceIsolation } from '../src/host/engine/isolation.js'

// ---------------------------------------------------------------------------
// P6-16 隔离工作区：prepare（复制/跳过/链接）→ apply（scope 校验 + 冲突检测 + 回写）→ discard
// ---------------------------------------------------------------------------

const dirs = []
after(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'orch-iso-'))
  dirs.push(root)
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src', 'a.js'), 'export const a = 1\n')
  await writeFile(join(root, 'README.md'), '# demo\n')
  // 这些目录不应被复制
  await mkdir(join(root, '.git'), { recursive: true })
  await writeFile(join(root, '.git', 'config'), '[core]\n')
  await mkdir(join(root, 'node_modules', 'dep'), { recursive: true })
  await writeFile(join(root, 'node_modules', 'dep', 'index.js'), 'module.exports=1\n')
  await mkdir(join(root, '.orchestrator', 'iso', 'old'), { recursive: true })
  await writeFile(join(root, '.orchestrator', 'iso', 'old', 'stale.txt'), 'stale\n')
  return root
}

test('prepare：复制源码、跳过 .git/node_modules/.orchestrator，并链接 node_modules', async () => {
  const root = await workspace()
  const iso = createWorkspaceIsolation()
  const prepared = await iso.prepare({ projectId: 'p1', nodeId: 't1', attemptId: 'attempt-1', root })
  assert.equal(prepared.ok, true)
  // 主目录会被 realpath（macOS /var → /private/var），只断言相对结构。
  assert.match(prepared.dir, /\/\.orchestrator\/iso\/t1-attempt-1$/)
  assert.equal(await readFile(join(prepared.dir, 'src', 'a.js'), 'utf8'), 'export const a = 1\n')
  assert.equal(await readFile(join(prepared.dir, 'README.md'), 'utf8'), '# demo\n')
  // 不应复制的内容
  await assert.rejects(stat(join(prepared.dir, '.git')))
  await assert.rejects(stat(join(prepared.dir, '.orchestrator')))
  // node_modules 是符号链接（不复制）
  const linked = await lstat(join(prepared.dir, 'node_modules'))
  assert.equal(linked.isSymbolicLink(), true)
  // 主工作区清单可用于冲突检测
  assert.equal(prepared.files.get('src/a.js') !== undefined, true)
  await iso.discard({ prepared })
  await assert.rejects(stat(prepared.dir))
})

test('apply：把 scope 内新增/修改/删除回写主工作区', async () => {
  const root = await workspace()
  const iso = createWorkspaceIsolation()
  const prepared = await iso.prepare({ projectId: 'p1', nodeId: 't1', attemptId: 'a1', root })
  // 隔离副本里改：修改 a.js、新增 b.js、删除 README.md
  await writeFile(join(prepared.dir, 'src', 'a.js'), 'export const a = 2\n')
  await writeFile(join(prepared.dir, 'src', 'b.js'), 'export const b = 3\n')
  await rm(join(prepared.dir, 'README.md'))
  const applied = await iso.apply({
    prepared,
    scope: ['src/**', 'README.md'],
    changedFiles: ['src/a.js', 'src/b.js'],
    deletedFiles: ['README.md'],
  })
  assert.equal(applied.ok, true)
  assert.deepEqual(applied.files.sort(), ['src/a.js', 'src/b.js'])
  assert.deepEqual(applied.deleted, ['README.md'])
  assert.equal(await readFile(join(root, 'src', 'a.js'), 'utf8'), 'export const a = 2\n')
  assert.equal(await readFile(join(root, 'src', 'b.js'), 'utf8'), 'export const b = 3\n')
  await assert.rejects(stat(join(root, 'README.md')))
  await iso.discard({ prepared })
})

test('apply：回写前逐文件冲突检测（主工作区被别人改过 → merge-conflict，不覆盖）', async () => {
  const root = await workspace()
  const iso = createWorkspaceIsolation()
  const prepared = await iso.prepare({ projectId: 'p1', nodeId: 't1', attemptId: 'a1', root })
  await writeFile(join(prepared.dir, 'src', 'a.js'), 'export const a = 2\n')
  // 模拟「attempt 期间主工作区被人工/其它 worker 改了」
  await writeFile(join(root, 'src', 'a.js'), 'human edit\n')
  const applied = await iso.apply({ prepared, scope: ['src/**'], changedFiles: ['src/a.js'] })
  assert.equal(applied.ok, false)
  assert.equal(applied.code, 'merge-conflict')
  assert.deepEqual(applied.files, ['src/a.js'])
  assert.equal(await readFile(join(root, 'src', 'a.js'), 'utf8'), 'human edit\n', '冲突时不得覆盖')
  await iso.discard({ prepared })
})

test('apply：新文件在主工作区已存在 → 冲突；越界/越 scope 直接拒绝', async () => {
  const root = await workspace()
  const iso = createWorkspaceIsolation()
  const prepared = await iso.prepare({ projectId: 'p1', nodeId: 't1', attemptId: 'a1', root })
  await writeFile(join(prepared.dir, 'src', 'b.js'), 'export const b = 3\n')
  await writeFile(join(root, 'src', 'b.js'), 'someone else\n')
  const conflicted = await iso.apply({ prepared, scope: ['src/**'], changedFiles: ['src/b.js'] })
  assert.equal(conflicted.code, 'merge-conflict')
  await rm(join(root, 'src', 'b.js'))
  const outsideScope = await iso.apply({ prepared, scope: ['src/a.js'], changedFiles: ['src/b.js'] })
  assert.equal(outsideScope.code, 'scope-violation')
  const escaped = await iso.apply({ prepared, scope: ['src/**'], changedFiles: ['../outside.js'] })
  assert.equal(escaped.ok, false)
  await iso.discard({ prepared })
})
