import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  OUTPUT_TAIL_LINES,
  runCheck,
  runChecks,
  sanitizeEnv,
  tailLines,
} from '../src/host/engine/checks.js'

// ---------------------------------------------------------------------------
// P3-04 checks runner（spec §8.10.2 / §13.5）
//
// - cmd/glob/file 三类检查，结构化结果（id/type/ok/exitCode/timedOut/outputTail/ms）；
// - cmd 在 cwd 下用净化后的 env 执行，超时 SIGKILL，输出只保留末 200 行；
// - glob 对照本次 diff 的 changedFiles；file 只能读工作区内路径（防穿越）。
// 加权阈值/required 汇总属于 P3-08，这里只给逐项结果 + 简单 all-pass。
// ---------------------------------------------------------------------------

const created = []
after(async () => {
  await Promise.all(created.map((dir) => rm(dir, { recursive: true, force: true })))
})

async function tmp(prefix = 'orch-checks-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  created.push(dir)
  return dir
}

const nodeCmd = (source) => `node -e ${JSON.stringify(source)}`

test('tailLines 只保留末 N 行并归一化 CRLF', () => {
  assert.equal(OUTPUT_TAIL_LINES, 200)
  const text = Array.from({ length: 300 }, (_, index) => `line${index}`).join('\n')
  const tail = tailLines(text)
  const lines = tail.split('\n')
  assert.equal(lines.length, 200)
  assert.equal(lines[0], 'line100')
  assert.equal(lines[199], 'line299')
  assert.equal(tailLines(''), '')
  assert.equal(tailLines('a\r\nb\r\n').split('\n').join('|'), 'a|b')
})

test('sanitizeEnv 去掉 DSH/厂商密钥，保留普通变量', () => {
  const env = sanitizeEnv({
    PATH: '/usr/bin',
    HOME: '/tmp/home',
    SAFE_VAR: 'safe',
    DSH_HOME: '/secret/dsh',
    DSH_STORAGE_TOKEN: 't',
    DEEPSEEK_API_KEY: 'sk-deepseek',
    OPENAI_API_KEY: 'sk-openai',
    ANTHROPIC_API_KEY: 'sk-anthropic',
    GITHUB_TOKEN: 'ghp_x',
    MY_SERVICE_PASSWORD: 'pw',
    GOOGLE_APPLICATION_CREDENTIALS: '/secret/gcp.json',
  })
  assert.equal(env.PATH, '/usr/bin')
  assert.equal(env.HOME, '/tmp/home')
  assert.equal(env.SAFE_VAR, 'safe')
  for (const key of [
    'DSH_HOME', 'DSH_STORAGE_TOKEN', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'MY_SERVICE_PASSWORD', 'GOOGLE_APPLICATION_CREDENTIALS',
  ]) {
    assert.equal(Object.hasOwn(env, key), false, `${key} 不应泄漏给 checks`)
  }
})

test('cmd 通过/失败与 expectExit 覆盖', async () => {
  const dir = await tmp()
  const passed = await runCheck({ id: 'pass', type: 'cmd', cmd: nodeCmd('process.exit(0)') }, { cwd: dir })
  assert.equal(passed.ok, true)
  assert.equal(passed.id, 'pass')
  assert.equal(passed.type, 'cmd')
  assert.equal(passed.exitCode, 0)
  assert.equal(passed.timedOut, false)
  assert.ok(Number.isFinite(passed.ms))

  const failed = await runCheck({ id: 'fail', type: 'cmd', cmd: nodeCmd('process.exit(3)') }, { cwd: dir })
  assert.equal(failed.ok, false)
  assert.equal(failed.exitCode, 3)

  const expected = await runCheck(
    { id: 'expect3', type: 'cmd', cmd: nodeCmd('process.exit(3)'), expectExit: 3 },
    { cwd: dir },
  )
  assert.equal(expected.ok, true)
})

test('cmd 输出只留末 200 行（结构化结果）', async () => {
  const dir = await tmp()
  const result = await runCheck(
    { id: 'tail', type: 'cmd', cmd: nodeCmd('for (let i = 0; i < 300; i += 1) console.log("line" + i)') },
    { cwd: dir },
  )
  assert.equal(result.ok, true)
  const lines = result.outputTail.split('\n')
  assert.equal(lines.length, 200)
  assert.equal(lines[0], 'line100')
  assert.equal(lines[199], 'line299')
})

test('cmd 超时被 SIGKILL 并标记 timedOut', async () => {
  const dir = await tmp()
  const started = Date.now()
  const result = await runCheck(
    { id: 'slow', type: 'cmd', cmd: nodeCmd('setTimeout(() => {}, 5000)') },
    { cwd: dir, timeoutMs: 150 },
  )
  assert.equal(result.ok, false)
  assert.equal(result.timedOut, true)
  assert.ok(Date.now() - started < 4000)
})

test('cmd 在项目 cwd 下执行，且不泄漏 DSH/厂商密钥', async () => {
  const dir = await tmp()
  const realDir = await realpath(dir)
  // 单行源码：`node -e` 的源码里带字面换行会被 shell 的 JSON 引号转义成 `\n` 字面量。
  const source = 'console.log(["cwd=" + process.cwd(), "DSH_HOME=" + (process.env.DSH_HOME ?? "MISSING"), "DEEPSEEK_API_KEY=" + (process.env.DEEPSEEK_API_KEY ?? "MISSING"), "SAFE_VAR=" + (process.env.SAFE_VAR ?? "MISSING")].join("|"))'
  const result = await runCheck(
    { id: 'env', type: 'cmd', cmd: nodeCmd(source) },
    {
      cwd: dir,
      env: {
        ...process.env,
        DSH_HOME: '/secret/dsh',
        DEEPSEEK_API_KEY: 'sk-deepseek-secret',
        SAFE_VAR: 'safe',
      },
    },
  )
  assert.equal(result.ok, true)
  assert.equal(result.outputTail.includes(`cwd=${realDir}`), true)
  assert.equal(result.outputTail.includes('DSH_HOME=MISSING'), true)
  assert.equal(result.outputTail.includes('DEEPSEEK_API_KEY=MISSING'), true)
  assert.equal(result.outputTail.includes('SAFE_VAR=safe'), true)
  assert.equal(result.outputTail.includes('sk-deepseek-secret'), false)
})

test('glob 检查对照 changedFiles（any/all）', async () => {
  const changedFiles = ['src/a.js', 'docs/x.md']
  const any = await runCheck({ id: 'g1', type: 'glob', paths: ['src/**'] }, { changedFiles })
  assert.equal(any.ok, true)
  const miss = await runCheck({ id: 'g2', type: 'glob', paths: ['test/**'] }, { changedFiles })
  assert.equal(miss.ok, false)
  const all = await runCheck(
    { id: 'g3', type: 'glob', paths: ['src/**', 'docs/**'], mode: 'all' },
    { changedFiles },
  )
  assert.equal(all.ok, true)
  const partial = await runCheck(
    { id: 'g4', type: 'glob', paths: ['src/**', 'test/**'], mode: 'all' },
    { changedFiles },
  )
  assert.equal(partial.ok, false)
})

test('file 检查存在性/内容/非空，且禁止越出工作区', async () => {
  const dir = await tmp()
  await mkdir(join(dir, 'out'), { recursive: true })
  await writeFile(join(dir, 'out', 'result.json'), '{"ok":true}\n')

  const exists = await runCheck({ id: 'f1', type: 'file', path: 'out/result.json' }, { cwd: dir })
  assert.equal(exists.ok, true)
  const contains = await runCheck(
    { id: 'f2', type: 'file', path: 'out/result.json', contains: '"ok":true' },
    { cwd: dir },
  )
  assert.equal(contains.ok, true)
  const wrongContent = await runCheck(
    { id: 'f3', type: 'file', path: 'out/result.json', contains: 'missing' },
    { cwd: dir },
  )
  assert.equal(wrongContent.ok, false)
  const missing = await runCheck({ id: 'f4', type: 'file', path: 'out/nope.json' }, { cwd: dir })
  assert.equal(missing.ok, false)

  const escaped = await runCheck({ id: 'f5', type: 'file', path: '../outside.txt' }, { cwd: dir })
  assert.equal(escaped.ok, false)
  assert.match(escaped.message, /outside/)
})

test('未知检查类型/坏输入返回失败结果而不是抛错', async () => {
  const unknown = await runCheck({ id: 'u1', type: 'wat' }, {})
  assert.equal(unknown.ok, false)
  assert.equal(unknown.message, 'unknown-check-type')
  assert.equal(unknown.id, 'u1')
  const notObject = await runCheck(null, {})
  assert.equal(notObject.ok, false)
  const badCmd = await runCheck({ id: 'c1', type: 'cmd' }, {})
  assert.equal(badCmd.ok, false)
})

test('runChecks 汇总逐项结果（简单 all-pass）', async () => {
  const dir = await tmp()
  await writeFile(join(dir, 'a.txt'), 'a\n')
  const all = await runChecks([
    { id: 'ok', type: 'cmd', cmd: nodeCmd('process.exit(0)') },
    { id: 'file', type: 'file', path: 'a.txt' },
    { id: 'glob', type: 'glob', paths: ['a.txt'] },
  ], { cwd: dir, changedFiles: ['a.txt'] })
  assert.equal(all.ok, true)
  assert.equal(all.results.length, 3)
  assert.deepEqual(all.results.map((result) => result.id), ['ok', 'file', 'glob'])

  const mixed = await runChecks([
    { id: 'ok', type: 'cmd', cmd: nodeCmd('process.exit(0)') },
    { id: 'bad', type: 'cmd', cmd: nodeCmd('process.exit(2)') },
  ], { cwd: dir })
  assert.equal(mixed.ok, false)
  assert.deepEqual(mixed.results.map((result) => result.ok), [true, false])
})

test('check kind 兼容：kind:"command" / kind:"cmd" / type:"cmd" 都能执行', async () => {
  const { mkdtemp } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const cwd = await mkdtemp(join(tmpdir(), 'orch-checks-kind-'))
  for (const check of [
    { id: 'a', kind: 'command', command: 'node -e "process.exit(0)"' },
    { id: 'b', kind: 'cmd', cmd: 'node -e "process.exit(0)"' },
    { id: 'c', type: 'cmd', cmd: 'node -e "process.exit(0)"' },
    { id: 'd', kind: 'command', cmd: 'node -e "process.exit(1)"', expectExit: 0 },
  ]) {
    const result = await runCheck(check, { cwd })
    assert.equal(result.id, check.id)
    assert.equal(result.ok, check.id !== 'd', `${check.id} ok`)
  }
})

test('domain 归一化：kind:"command" 的 checks 写入后带 type:"cmd"', async () => {
  const { NODE_SCHEMA } = await import('../src/host/domain.js')
  const parsed = NODE_SCHEMA.parse({
    id: 'n1', projectId: 'p1', kind: 'task', name: 'n',
    checks: [{ id: 'c1', kind: 'command', command: 'true' }, { id: 'c2', type: 'file', path: 'x' }],
  })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.value.checks[0].type, 'cmd')
  assert.equal(parsed.value.checks[1].type, 'file')
})
