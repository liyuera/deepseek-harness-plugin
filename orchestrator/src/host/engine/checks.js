/**
 * checks runner（P3-04，spec §8.10.2 / §13.5）：确定性验收检查的**执行器**。
 *
 * 三类检查（节点 `checks[]` 随计划审批冻结）：
 *   - `cmd`  ：在项目 cwd 下用净化后的 env 跑命令，超时不武断 failed（返回 timedOut）；
 *   - `glob` ：对照本次 diff 的 `changedFiles`，要求有改动命中 glob（`mode:'any'|'all'`）；
 *   - `file` ：检查工作区内文件存在/非空/包含子串；路径越出工作区直接判失败（防穿越）。
 *
 * 边界：
 *   - 本模块只返回**逐项结构化结果**；加权完成率、`required` 全过、threshold 与
 *     continuation 判定属于验收器（P3-08），不在这里做。
 *   - `cmd` 用 `shell:true`（项目命令通常是 `npm run build` 这类 shell 行）；
 *     env 从调用方传入的基 env（默认 `process.env`）里**删除** DSH/厂商密钥；
 *     命令输出在内存里按 1MiB 截断、只保留末 200 行入库。
 */
import { spawn } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { globToRegExp } from './glob.js'

/** 结构化结果里保留的输出行数（spec §5.5：命令末 200 行）。 */
export const OUTPUT_TAIL_LINES = 200
/** 命令输出的内存上限（超出保留尾部），防止长输出撑爆 host。 */
export const OUTPUT_MAX_CHARS = 1024 * 1024
/** 默认单条命令超时（spec §5.7：nodeTimeoutMs = 1_200_000）。 */
export const DEFAULT_TIMEOUT_MS = 1_200_000

/** 不传给 checks 的 env 前缀（DSH 内部与常见厂商凭据）。 */
export const ENV_DENY_PREFIXES = Object.freeze([
  'DSH_',
  'DEEPSEEK_',
  'ANTHROPIC_',
  'OPENAI_',
  'GOOGLE_GENERATIVEAI_',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'AWS_',
  'AZURE_',
  'GITHUB_',
  'GITLAB_',
  'VERCEL_',
  'SSH_AUTH_SOCK',
  'GPG_AGENT_INFO',
])

/** 不传给 checks 的 env 后缀（token/secret/password/credentials 一类）。 */
export const ENV_DENY_SUFFIX = /(_API_KEY|_TOKEN|_SECRET|_PASSWORD|_PASSWD|_CREDENTIALS)$/i

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const positiveInt = (value) => Number.isInteger(value) && value > 0

/**
 * 从基 env 里去掉 DSH 内部变量与凭据；返回新对象。
 *
 * @param {Record<string, string|undefined>} [env]
 * @returns {Record<string, string>}
 */
export function sanitizeEnv(env = process.env) {
  const source = isRecord(env) ? env : {}
  const next = {}
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue
    if (ENV_DENY_PREFIXES.some((prefix) => key.startsWith(prefix))) continue
    if (ENV_DENY_SUFFIX.test(key)) continue
    next[key] = value
  }
  return next
}

/**
 * 只保留文本末 `limit` 行；CRLF 归一化成 LF，去掉末尾空行。
 *
 * @param {string} text
 * @param {number} [limit]
 * @returns {string}
 */
export function tailLines(text, limit = OUTPUT_TAIL_LINES) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const size = Number.isInteger(limit) && limit > 0 ? limit : OUTPUT_TAIL_LINES
  return lines.slice(-size).join('\n')
}

/**
 * 执行一条检查。永不抛错：坏输入/未知类型都折成 `{ok:false, message}`。
 *
 * @param {object} check 节点 checks 的一项
 * @param {object} [options]
 * @param {string} [options.cwd] 项目工作区（cmd 的 cwd / file 的根）
 * @param {string[]} [options.changedFiles] 本次 diff 的改动路径（glob 检查用）
 * @param {Record<string, string|undefined>} [options.env] cmd 的基 env（默认 process.env）
 * @param {number} [options.timeoutMs] cmd 默认超时（单项 `check.timeoutMs` 优先）
 * @returns {Promise<{id: string, type: string|null, ok: boolean, ms: number, message?: string, exitCode?: number|null, signal?: string|null, timedOut?: boolean, outputTail?: string}>}
 */
export async function runCheck(check, options = {}) {
  const started = Date.now()
  const opts = isRecord(options) ? options : {}
  const source = isRecord(check) ? check : {}
  const base = {
    id: typeof source.id === 'string' && source.id !== '' ? source.id : 'check',
    type: typeof source.type === 'string' ? source.type : null,
    ok: false,
    ms: 0,
  }
  for (const key of ['name', 'weight', 'required']) {
    if (source[key] !== undefined) base[key] = source[key]
  }

  if (!isRecord(check)) return { ...base, message: 'invalid-check' }
  // 容忍两种写法：`type`（spec 规范）与 `kind`（计划工具/模型常写 kind:'command'）。
  const declared = typeof source.type === 'string'
    ? source.type
    : (typeof source.kind === 'string' ? source.kind : null)
  const normalized = declared === 'command' ? 'cmd' : declared
  let result
  if (normalized === 'cmd') result = await runCmdCheck(source, opts)
  else if (normalized === 'glob') result = runGlobCheck(source, opts)
  else if (normalized === 'file') result = await runFileCheck(source, opts)
  else result = { ok: false, message: 'unknown-check-type' }

  return { ...base, ...result, ms: Date.now() - started }
}

async function runCmdCheck(check, options) {
  // 兼容 plan 工具/模型写的 `command` 字段。
  const cmd = typeof check.cmd === 'string' ? check.cmd : (typeof check.command === 'string' ? check.command : '')
  if (cmd.trim() === '') return { ok: false, message: 'invalid-cmd' }
  const cwd = typeof options.cwd === 'string' && options.cwd !== '' ? options.cwd : process.cwd()
  const env = sanitizeEnv(options.env ?? process.env)
  const timeoutMs = positiveInt(check.timeoutMs)
    ? check.timeoutMs
    : positiveInt(options.timeoutMs)
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS
  const outcome = await runCommand(cmd, { cwd, env, timeoutMs })
  const expectExit = Number.isInteger(check.expectExit) ? check.expectExit : 0
  const ok = outcome.spawnError === undefined
    && outcome.timedOut !== true
    && outcome.exitCode === expectExit
  const result = {
    ok,
    exitCode: outcome.exitCode,
    signal: outcome.signal,
    timedOut: outcome.timedOut === true,
    outputTail: tailLines(outcome.output),
  }
  if (outcome.spawnError !== undefined) result.message = `spawn-failed: ${outcome.spawnError}`
  else if (outcome.timedOut === true) result.message = `timeout after ${timeoutMs}ms`
  else if (outcome.exitCode !== expectExit) result.message = `exit ${String(outcome.exitCode)} != ${expectExit}`
  return result
}

function runGlobCheck(check, options) {
  const paths = Array.isArray(check.paths) ? check.paths.filter((path) => typeof path === 'string' && path !== '') : []
  if (paths.length === 0) return { ok: false, message: 'invalid-glob' }
  const changed = Array.isArray(options.changedFiles) ? options.changedFiles.filter((path) => typeof path === 'string') : []
  const matchers = paths.map(globToRegExp)
  const hits = matchers.map((matcher) => changed.filter((path) => matcher.test(path)))
  const mode = check.mode === 'all' ? 'all' : 'any'
  const ok = mode === 'all'
    ? hits.every((matched) => matched.length > 0)
    : hits.some((matched) => matched.length > 0)
  return ok ? { ok } : { ok: false, message: `no changed file matches ${paths.join(' | ')}` }
}

async function runFileCheck(check, options) {
  if (typeof check.path !== 'string' || check.path === '') return { ok: false, message: 'invalid-file' }
  const root = resolve(typeof options.cwd === 'string' && options.cwd !== '' ? options.cwd : process.cwd())
  const target = resolve(root, check.path)
  if (target !== root && !target.startsWith(root + sep)) {
    return { ok: false, message: `file check outside workspace: ${check.path}` }
  }
  const expectPresent = check.exists !== false
  let info
  try {
    info = await stat(target)
  } catch {
    info = undefined
  }
  if (!expectPresent) return info === undefined ? { ok: true } : { ok: false, message: `file should not exist: ${check.path}` }
  if (info === undefined) return { ok: false, message: `file missing: ${check.path}` }
  if (!info.isFile()) return { ok: false, message: `not a file: ${check.path}` }
  if (check.nonEmpty === true && info.size === 0) return { ok: false, message: `file empty: ${check.path}` }
  if (typeof check.contains === 'string' && check.contains !== '') {
    let text = ''
    try {
      text = await readFile(target, 'utf8')
    } catch (error) {
      return { ok: false, message: `file unreadable: ${error instanceof Error ? error.message : String(error)}` }
    }
    if (!text.includes(check.contains)) return { ok: false, message: `content not found in ${check.path}` }
  }
  return { ok: true }
}

/**
 * 批量执行 checks；`ok` 只是「所有项都通过」的简单汇总。
 * 加权完成率 / required / threshold 判定放到 P3-08 的验收器里。
 *
 * @param {object[]} checks
 * @param {object} [options] 同 {@link runCheck}
 * @returns {Promise<{ok: boolean, results: object[]}>}
 */
export async function runChecks(checks, options = {}) {
  const list = Array.isArray(checks) ? checks : []
  const results = []
  for (const check of list) results.push(await runCheck(check, options))
  return { ok: results.every((result) => result.ok), results }
}

/**
 * spawn 一条 shell 命令：收集 stdout+stderr、超时 SIGKILL、错误折成返回值。
 *
 * @param {string} command
 * @param {{cwd: string, env: Record<string,string>, timeoutMs: number}} options
 * @returns {Promise<{exitCode: number|null, signal: string|null, timedOut: boolean, spawnError?: string, output: string}>}
 */
function runCommand(command, { cwd, env, timeoutMs }) {
  return new Promise((resolvePromise) => {
    let child
    try {
      // detached + 杀进程组：`shell: true` 时 child 是 shell，SIGKILL 只杀 shell，
      // 它拉起的真正命令（node/测试进程）会继续跑并占着 stdout 管道，`close` 要等它自己退出
      // （Node 24 上实测 5s 超时命令要等满 5s）。独立进程组才能一次杀干净。
      child = spawn(command, {
        cwd,
        env,
        shell: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      })
    } catch (error) {
      resolvePromise({
        exitCode: null,
        signal: null,
        timedOut: false,
        spawnError: error instanceof Error ? error.message : String(error),
        output: '',
      })
      return
    }

    let output = ''
    let timedOut = false
    let settled = false
    const collect = (chunk) => {
      output += chunk.toString('utf8')
      if (output.length > OUTPUT_MAX_CHARS) output = output.slice(-OUTPUT_MAX_CHARS)
    }
    const timer = setTimeout(() => {
      timedOut = true
      try {
        // POSIX：杀整个进程组（含 shell 拉起的子命令）；Windows：没有进程组语义，退化为 kill。
        if (process.platform !== 'win32' && Number.isInteger(child.pid)) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        try {
          child.kill('SIGKILL')
        } catch {
          // 进程可能已经退出；close 事件会照常收尾
        }
      }
    }, timeoutMs)
    const finish = (exitCode, signal, spawnError) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({
        exitCode: exitCode ?? null,
        signal: signal ?? null,
        timedOut,
        ...(spawnError === undefined ? {} : { spawnError }),
        output,
      })
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    child.on('error', (error) => finish(null, null, error instanceof Error ? error.message : String(error)))
    child.on('close', (code, signal) => finish(code, signal))
  })
}
