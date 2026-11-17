import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { baseline, compare } from '../scripts/baseline-probe.mjs'

const created = []

async function tmp(prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  created.push(dir)
  return dir
}

after(async () => {
  await Promise.all(created.map((dir) => rm(dir, { recursive: true, force: true })))
})

async function repo() {
  const dir = await tmp('orch-baseline-')
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'p0@example.invalid'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'p0'], { cwd: dir })
  await writeFile(join(dir, 'a.txt'), 'a\n')
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir })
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

test('symlink 写入即删：hash 能看见内容变化', async () => {
  const dir = await repo()
  const outside = await tmp('orch-outside-')
  await writeFile(join(outside, 'secret.txt'), 'x\n')
  const b = await baseline({ cwd: dir })
  await symlink(join(outside, 'secret.txt'), join(dir, 'link.txt'))
  await writeFile(join(outside, 'secret.txt'), 'evil\n')
  const d = await compare({ cwd: dir, baseline: b, scope: ['a.txt'] })
  assert.equal(d.foreignChanges.includes('link.txt') || d.violations.includes('link.txt'), true)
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
  execFileSync('git', ['config', 'core.hooksPath', '.evil'], { cwd: dir })
  const d = await compare({ cwd: dir, baseline: b, scope: [] })
  assert.equal(d.gitConfigChanged, true)
})

test('工作区外写入不在 diff 里（由哨兵另行覆盖）', async () => {
  const dir = await repo()
  const outside = await tmp('orch-outside-')
  const b = await baseline({ cwd: dir })
  await writeFile(join(outside, 'x.txt'), 'x\n')
  const d = await compare({ cwd: dir, baseline: b, scope: [] })
  assert.deepEqual(d.files, [])
})
