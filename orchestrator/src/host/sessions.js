/**
 * 节点会话创建/唤醒（D1）：`startActivation` + sandbox pin + `chatSessionId` 落库。
 *
 * 唯一创建路径（spec §10 / P0-1 实测）：
 *
 *   1. driver 必须是 live agent（`agents.get(driverSessionId)` 返回的**同一个对象**
 *      再交给 `startActivation`，宿主会做身份校验）；
 *   2. 节点已有 `chatSessionId` 且 `chatParentSessionId === driverSessionId` → 复用；
 *   3. 否则 `subagents.startActivation(...)`：
 *      - 形状照 P0 实测（`docs/superpowers/spikes/2026-11-17-orchestrator-p0-findings.md`；rc.2 必填
 *        `provider`/`label`/`delivery`/`signal`/`prompt`/`parent`），返回值里
 *        子会话 id 字段是 **`activation.childId`**（没有 `childSessionId`）；
 *      - 请求带 `agentPreset: 'orchestrator-worker'`（P1 token 压缩：worker 不继承
 *        用户预设的整套工具/skills/流程人格）；preset 未注册或宿主没有 agent-presets
 *        服务时（`agent-preset/not-found` / `PRESET_UNAVAILABLE`）自动回退为不带
 *        preset 再建一次，行为与改造前一致；
 *      - signal 必须**永不过期**：发布后再 abort 会取消子会话剩余轮次；
 *   4. **拿到 activation 后立即（不等 `activation.result`）**用有限轮询
 *      （默认 20×250ms ≈ 5s，P0-4 实测的 live 窗口）等 `agents.get(childId)` 可用，
 *      再 `session.append('sandbox/mode', {mode})`。P0-4：desktop profile 默认把
 *      子会话钉成 `danger-full-access`，必须在第一轮 confined call 之前降权；结果
 *      以 `chatSandboxPinned` forever 落库（`true/false`，旧记录是 `null`）。
 *      child 轮询 5s 仍不可得 → `sandboxPinned:false` + 落库 `false`，**不阻断**
 *      建会话（否则会泄漏一个已创建的持久会话）；
 *   5. `await activation.result`（首轮 READY 结束；caller delivery 的子会话随后被
 *      自然结算释放，后续 followup 走 `subagents.sendMessage` 冷恢复）；
 *   6. `store.setNodeChat(...)` 落库两个 id + pin 状态（async store，失败传播 code）。
 *
 * 复用分支**绝不硬编码 `sandboxPinned:true`**：只有节点记录里 `chatSandboxPinned`
 * 为 `true` 才直接返回；`false`/`null` 先对现有 child 做短轮询补 pin，成功则回写
 * `true`，仍失败则回 `false`（记录为 `false`）或 `null`（记录为未知）。
 *
 * 同一 driver 对同一 `projectId/nodeId` 的并发 open 由 in-flight promise map 串行化：
 * 第二个调用 await 第一个的结果，保证一次 open 最多建一个子会话（无论成败都会清理
 * map）。key 里带 driverSessionId，是因为「不同 driver 各自建会话」是既定语义（复用
 * 判据要求 chatParentSessionId === driverSessionId）：不同 driver 并发 open 同一节点
 * 不能互相拿到对方的 child。
 *
 * 本模块不 import 宿主包：`store`/`subagents`/`agents` 全部注入，plain Node 可测。
 */

import { startActivationWithPreset, WORKER_PRESET_ID } from './agent-presets.js'

/** 容量类：立即可重试（P0-5 错误码拆分）。 */
const CAPACITY_CODES = new Set(['ACTIVATION_LIMIT_REACHED', 'CONTINUATION_UNAVAILABLE'])
/** 结构性失败：会话/树已关闭、持久化不可用，不要重试。 */
const FATAL_CODES = new Set(['ACTIVATION_CLOSING', 'DRAINING', 'PERSISTENCE_UNAVAILABLE'])

/** 首轮只回 READY：给 sandbox pin 留出「首轮 confined call 之前」的窗口。 */
const READY_PROMPT = Object.freeze([{ type: 'text', text: '请只回复 READY。' }])

/**
 * 节点 worker 专用 preset（由本包 `presets/orchestrator-worker.patch.yml` 注册）。
 * 节点会话原来继承用户预设（standard/liyu），固定前缀里的工具 schema、官方 skills
 * 目录与流程人格是实测的 token 大头；worker preset 只留「读写 + bash + 提交 claim」。
 * 未注册 / 宿主没有 agent-presets 服务时自动回退继承父 preset，不影响建会话。
 */
export const DEFAULT_WORKER_PRESET = WORKER_PRESET_ID

const DEFAULT_SANDBOX_MODE = 'workspace-write'
/** 子会话提供方（P0 实测：in-process 子代理 backend 的注册名）。 */
const SUBAGENT_PROVIDER = 'spawn'
/** 持久化会话目录里显示的短标签（P0 用的是 orch-p0-node）。 */
const SUBAGENT_LABEL = 'orch-node'

/** 创建时等 child 进 live registry：P0-4 实测 ≤5s（20 × 250ms）。 */
const DEFAULT_AGENT_WAIT = Object.freeze({ attempts: 20, intervalMs: 250 })
/** 复用补 pin 的短轮询（会话通常已释放，1s 内拿不到就不再阻塞请求）。 */
const DEFAULT_REUSE_AGENT_WAIT = Object.freeze({ attempts: 4, intervalMs: 250 })

const fail = (code, message) => ({ ok: false, code, message })
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

function codeOf(error) {
  return typeof error?.code === 'string' && error.code !== '' ? error.code : 'unknown'
}

/** 永不过期的 signal：创建阶段取消会连带取消已发布子会话的剩余轮次。 */
const inertSignal = () => new AbortController().signal

/** startActivation 失败 → P1 可区分的错误类别（retry-later / fatal / activation-failed）。 */
function mapActivationError(error) {
  const code = codeOf(error)
  if (CAPACITY_CODES.has(code)) {
    return fail('retry-later', `Lattice 容量不足（${code}），请稍后重试`)
  }
  if (FATAL_CODES.has(code)) {
    return fail('fatal', `节点会话不可用（${code}）`)
  }
  return fail('activation-failed', `创建节点会话失败（${code}）`)
}

/** best-effort 释放一个已发布但首轮 capture 失败的 activation；返回的 result 拒绝时用。 */
async function disposeQuietly(activation) {
  try {
    await activation?.dispose?.()
  } catch {
    // teardown 失败不改变已经决定的错误分类
  }
}

function normalizeWait(wait, fallback) {
  const attempts = Number.isSafeInteger(wait?.attempts) && wait.attempts > 0 ? wait.attempts : fallback.attempts
  const intervalMs = Number.isFinite(wait?.intervalMs) && wait.intervalMs >= 0 ? wait.intervalMs : fallback.intervalMs
  return { attempts, intervalMs }
}

/** provider 用量归一（TokenUsage 的四个计数；缺失按 0）。 */
function normalizeUsage(value) {
  if (value === null || value === undefined || typeof value !== 'object') return undefined
  const count = (field) => (Number.isFinite(value[field]) && value[field] >= 0 ? value[field] : 0)
  return {
    inputTokens: count('inputTokens'),
    outputTokens: count('outputTokens'),
    cacheReadTokens: count('cacheReadTokens'),
    cacheWriteTokens: count('cacheWriteTokens'),
  }
}

/** 一次 assistant 结算携带的 provider 用量（与 dsh-token-meter 的 usageOf 同口径）。 */
function usageOfAssistantEvent(event) {
  if (event === null || typeof event !== 'object') return undefined
  if (event.type === 'assistant/message' && event.data?.usage !== undefined) return event.data.usage
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return undefined
  const stream = event.data?.stream
  if (!Array.isArray(stream)) return undefined
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const chunk = stream[index]?.chunk
    if (chunk !== null && typeof chunk === 'object' && chunk.usage !== null && typeof chunk.usage === 'object') return chunk.usage
  }
  return undefined
}

const sameBuckets = (left, right) => left.inputTokens === right.inputTokens
  && left.outputTokens === right.outputTokens
  && left.cacheReadTokens === right.cacheReadTokens
  && left.cacheWriteTokens === right.cacheWriteTokens

/**
 * 从**会话日志累计** provider 已报用量（P7 计量修复）。
 *
 * 为什么不用 `tokenMeter.measure()`：那个 API 返回的是「当前请求压力 / 最近一次
 * 调用的上下文快照」，不是累计账单——attempt.cost 曾经因此只记到 READY 轮的
 * 2.6k tokens（真机项目：worker 实际 ~50k）。这里按宿主 tokenUsage projection
 * 的同一口径折账：每个 turn/step 的 assistant 结算记一次，同 turn/step 的替换
 * 覆盖旧值，`llm/retry-started` 清掉重试槽位。
 *
 * @param {object|undefined} session 会话（需要 `session.log` 事件数组）
 * @returns {{inputTokens: number, outputTokens: number, cacheReadTokens: number, cacheWriteTokens: number}|undefined}
 */
function cumulativeUsageOfSession(session) {
  const log = session?.log
  if (!Array.isArray(log) || log.length === 0) return undefined
  const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  let last = null
  let sawUsage = false
  for (const event of log) {
    if (event?.type === 'llm/retry-started') {
      if (last !== null && last.turn === event.data?.turn && last.step === event.data?.step) last = null
      continue
    }
    const raw = usageOfAssistantEvent(event)
    if (raw === undefined) continue
    const count = (field) => (Number.isFinite(raw[field]) && raw[field] >= 0 ? raw[field] : 0)
    const buckets = {
      inputTokens: count('inputTokens'),
      outputTokens: count('outputTokens'),
      cacheReadTokens: count('cacheReadTokens'),
      cacheWriteTokens: count('cacheWriteTokens'),
    }
    const turn = event.data?.turn
    const step = event.data?.step
    const previous = last !== null && last.turn === turn && last.step === step ? last.buckets : undefined
    sawUsage = true
    if (previous !== undefined && sameBuckets(previous, buckets)) continue
    if (previous !== undefined) {
      totals.inputTokens -= previous.inputTokens
      totals.outputTokens -= previous.outputTokens
      totals.cacheReadTokens -= previous.cacheReadTokens
      totals.cacheWriteTokens -= previous.cacheWriteTokens
    }
    totals.inputTokens += buckets.inputTokens
    totals.outputTokens += buckets.outputTokens
    totals.cacheReadTokens += buckets.cacheReadTokens
    totals.cacheWriteTokens += buckets.cacheWriteTokens
    last = { turn, step, buckets }
  }
  return sawUsage ? totals : undefined
}

/**
 * 会话用量读数器：持有创建/复用时的 Session 引用，优先从 **Session 日志累计**
 * provider 用量（真实账单口径）；日志不可读时退回 `tokenMeter.measure()`（上下文
 * 压力口径，只作降级）。measure 失败/不可用返回 undefined，不影响执行
 * （attempt 的 token 成本退化为 0，只是预算不计数）。
 *
 * @param {() => ({measure?: Function}|undefined)} resolveMeter 懒解析 tokenMeter
 * @param {object|undefined} session 创建期 Session 引用（兜底：日志累计）
 * @param {string} [sessionId] 会话 id（tracker 的键，跨冷恢复连续）
 * @param {{measure?: Function}|undefined} [usageTracker] 全局 session/event 用量累计器
 * @returns {(() => object|undefined)|undefined}
 */
function measureOfSession(resolveMeter, session, sessionId, usageTracker) {
  return () => {
    // 首选全局 tracker：continuable 会话冷恢复后是新的 Session 对象，旧引用读不到
    // 工作轮的 usage；tracker 按 session id 累计，跨 resume 连续。
    try {
      const fromTracker = typeof usageTracker?.measure === 'function' ? usageTracker.measure(sessionId) : undefined
      if (fromTracker !== undefined) return fromTracker
    } catch {
      // tracker 异常继续走本地兜底
    }
    if (session === null || session === undefined) return undefined
    try {
      const fromLog = cumulativeUsageOfSession(session)
      if (fromLog !== undefined) return fromLog
    } catch {
      // 日志结构异常时继续走 meter 降级
    }
    try {
      const tokenMeter = resolveMeter()
      if (tokenMeter === null || tokenMeter === undefined || typeof tokenMeter.measure !== 'function') return undefined
      const measurement = tokenMeter.measure(session)
      if (measurement === null || measurement === undefined || typeof measurement !== 'object') return undefined
      const usage = normalizeUsage(measurement.baseline?.usage)
      if (usage !== undefined) return usage
      // 没有 provider usage 时退回 totalTokens（P0-5：该口径是累计量、非当前上下文）。
      const total = measurement.totalTokens
      return Number.isFinite(total) && total >= 0
        ? { inputTokens: total, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
        : undefined
    } catch {
      return undefined
    }
  }
}

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 orchestrator store（`getNode`/`setNodeChat`）
 * @param {{startActivation: Function}} deps.subagents 宿主 subagents 服务
 * @param {{get: (sessionId: string) => (object|undefined)}} deps.agents 宿主 agents 服务
 * @param {string} [deps.sandboxMode] 要 pin 的沙箱模式（P1 固定 workspace-write）
 * @param {{attempts?: number, intervalMs?: number}} [deps.agentWait] 创建时等 live child
 * @param {{attempts?: number, intervalMs?: number}} [deps.reuseAgentWait] 复用时补 pin 轮询
 * @param {(ms: number) => Promise<void>} [deps.delay] 测试 seam（默认 setTimeout）
 * @param {string|false|null} [deps.agentPreset] 节点 worker preset id（默认
 *   `orchestrator-worker`；传 `false`/`null` 关闭，节点会话继承父 preset）
 * @param {{measure?: (sessionId: string) => object|undefined}} [deps.usageTracker]
 *   全局 `session/event` 用量累计器（index.js 装配）：按 session id 累计 provider 用量，
 *   跨冷恢复连续；缺失时退回 Session 日志/ tokenMeter 降级。
 * @param {(preset: string, code: string) => void} [deps.onPresetFallback] preset 不可用、
 *   回退继承父 preset 时的观测回调（只用于日志；抛错不影响建会话）
 * @param {{measure?: Function}|(() => {measure?: Function}|undefined)} [deps.tokenMeter]
 *   宿主 tokenMeter（可选；可传对象或**懒解析函数**——可选服务可能在插件 fiber 之后才激活）。
 *   创建/复用时捕获 Session 引用，返回 `measure()` 供 attempt 在执行后读取本会话
 *   provider 用量（P0-5 实测：turn 结束后用创建期 Session 引用 measure 仍可读整轮 usage）
 * @returns {{openForNode: (input: {driverSessionId: string, projectId: string, nodeId: string}) => Promise<object>}}
 */
export function createNodeSessionService({
  store,
  subagents,
  agents,
  tokenMeter,
  usageTracker,
  agentPreset = DEFAULT_WORKER_PRESET,
  onPresetFallback,
  sandboxMode = DEFAULT_SANDBOX_MODE,
  agentWait,
  reuseAgentWait,
  delay = sleep,
} = {}) {
  if (store === null || store === undefined || typeof store.getNode !== 'function' || typeof store.setNodeChat !== 'function') {
    throw new TypeError('createNodeSessionService({ store }) requires the opened project store')
  }
  if (subagents === null || subagents === undefined || typeof subagents.startActivation !== 'function') {
    throw new TypeError('createNodeSessionService({ subagents }) requires subagents.startActivation')
  }
  if (agents === null || agents === undefined || typeof agents.get !== 'function') {
    throw new TypeError('createNodeSessionService({ agents }) requires agents.get')
  }
  if (typeof sandboxMode !== 'string' || sandboxMode === '') {
    throw new TypeError('createNodeSessionService({ sandboxMode }) must be a non-empty string')
  }
  if (typeof delay !== 'function') {
    throw new TypeError('createNodeSessionService({ delay }) must be a function')
  }

  const createWait = normalizeWait(agentWait, DEFAULT_AGENT_WAIT)
  const reuseWait = normalizeWait(reuseAgentWait, DEFAULT_REUSE_AGENT_WAIT)
  /** tokenMeter 可能是懒解析函数（可选服务晚于本插件 fiber 激活）。 */
  const resolveMeter = () => (typeof tokenMeter === 'function' ? tokenMeter() : tokenMeter)
  /**
   * 是否「配置了」meter：传了对象或懒解析函数才算。没配置时不产生 measure 字段，
   * 保持既有返回形状（路由/测试都依赖按需出现）。
   */
  const meterConfigured = () => typeof tokenMeter === 'function' || (tokenMeter !== null && tokenMeter !== undefined)
  /**
   * 有 Session 日志就能从日志累计真实用量（不依赖 tokenMeter）；日志不可用时
   * 才要求 meter 已配置（降级口径）。两者都没有就不发 measure，attempt 成本保持 0。
   */
  const hasUsageLog = (session) => Array.isArray(session?.log) && session.log.length > 0
  const measureFor = (session, sessionId) => {
    const trackerUsable = typeof usageTracker?.measure === 'function'
    if (!trackerUsable && !hasUsageLog(session) && !meterConfigured()) return undefined
    return measureOfSession(resolveMeter, session, sessionId, usageTracker)
  }
  /** 归一后的 worker preset：非空字符串才启用；false/null/'' 表示继承父 preset。 */
  const workerPreset = typeof agentPreset === 'string' && agentPreset !== '' ? agentPreset : undefined

  /** 同一 driver + 节点的 in-flight open：并发调用只建一个 child，第二个 await 第一个结果。 */
  const inflight = new Map()

  /**
   * 有限轮询等 child 进入 live registry 且 session 可用（P0-4 的 5s 窗口）。
   * 立刻检查一次，之后每 `intervalMs` 检查一次，最多 `attempts` 次。
   */
  const waitForLiveAgent = async (childId, wait) => {
    for (let attempt = 0; attempt < wait.attempts; attempt += 1) {
      let agent
      try {
        agent = agents.get(childId)
      } catch {
        agent = undefined
      }
      if (agent !== null && agent !== undefined && agent.session !== null && agent.session !== undefined) {
        return agent
      }
      if (attempt < wait.attempts - 1) await delay(wait.intervalMs)
    }
    return undefined
  }

  /** 对 live child append `sandbox/mode`；返回是否真的写入。 */
  const pinSandbox = (agent) => {
    const append = agent?.session?.append
    if (typeof append !== 'function') return false
    try {
      append.call(agent.session, 'sandbox/mode', { mode: sandboxMode })
      return true
    } catch {
      return false
    }
  }

  /**
   * 新会话创建：startActivation → 有限轮询 child → pin sandbox（不等 result）
   * → 等首轮 → 落库 id + pin 状态。
   *
   * @param {object} driver live driver agent（`agents.get` 的同一个对象）
   * @param {string} projectId
   * @param {string} nodeId
   * @param {string} [cwd] 项目 cwd：显式传给子会话，杜绝「继承错的工作区」
   */
  async function createForNode(driver, projectId, nodeId, cwd) {
    let activation
    try {
      activation = await startActivationWithPreset(subagents, {
        provider: SUBAGENT_PROVIDER,
        label: SUBAGENT_LABEL,
        parent: driver,
        ...(typeof cwd === 'string' && cwd !== '' ? { cwd } : {}),
        prompt: READY_PROMPT.map((block) => ({ ...block })),
        delivery: 'caller',
        signal: inertSignal(),
      }, workerPreset, onPresetFallback)
    } catch (error) {
      return mapActivationError(error)
    }

    const childId = activation?.childId
    if (typeof childId !== 'string' || childId === '') {
      // 没有会话身份就没有可落库的对象：释放 activation 并如实失败。
      await disposeQuietly(activation)
      return fail('activation-failed', '创建节点会话失败（startActivation 未返回 childId）')
    }

    // 关键顺序：pin 在 await result 之前。首轮只回 READY，所以这条事件先于任何
    // 受沙箱约束的执行落地；它也会随持久化日志在冷恢复时重放。
    const childAgent = await waitForLiveAgent(childId, createWait)
    const sandboxPinned = childAgent === undefined ? false : pinSandbox(childAgent)
    // P7：在激活阶段先拿 Session 引用；tracker 按 session id 累计用量，跨冷恢复连续。
    const measure = measureFor(childAgent?.session, childId)

    try {
      await activation.result
    } catch (error) {
      // 首轮 capture 失败：会话不可用，释放 activation，不把半成品 id 写进节点。
      await disposeQuietly(activation)
      return mapActivationError(error)
    }

    const written = await store.setNodeChat(projectId, nodeId, {
      chatSessionId: childId,
      chatParentSessionId: driver.id,
      // pin 失败也必须落库（false），这样复用分支能重试补 pin；不阻断建会话。
      chatSandboxPinned: sandboxPinned,
    })
    if (written?.ok !== true) {
      // storage 失败传播 code，不伪装成成功（node 未绑定，下次 open 会重试创建）。
      return fail(
        typeof written?.code === 'string' ? written.code : 'storage-failed',
        typeof written?.message === 'string' ? written.message : '节点会话写入失败',
      )
    }

    return {
      ok: true,
      data: {
        parentSessionId: driver.id,
        childSessionId: childId,
        mode: 'continuable',
        created: true,
        sandboxPinned,
        ...(measure === undefined ? {} : { measure }),
      },
    }
  }

  /**
   * P6-16：为一次隔离 attempt 建**一次性**子会话（cwd=隔离副本），**服务层**不写
   * node.chat* 绑定（这是人工点「对话」以外的旁路，不应替调用方决定节点对话）。
   * 由执行器绑定的规则：`engine/attempt.js` 在 attempt 开始后把该会话写成节点的对话
   * 会话（节点 = 子智能体，执行过程要能在「对话」里回看），副本回收后会话仍可读。
   *
   * @param {object} driver live driver agent
   * @param {{projectId: string, nodeId: string, cwd: string}} input
   */
  async function createIsolatedForNode(driver, { projectId, nodeId, cwd }) {
    let activation
    try {
      activation = await startActivationWithPreset(subagents, {
        provider: SUBAGENT_PROVIDER,
        label: SUBAGENT_LABEL,
        parent: driver,
        cwd,
        prompt: READY_PROMPT.map((block) => ({ ...block })),
        delivery: 'caller',
        signal: inertSignal(),
      }, workerPreset, onPresetFallback)
    } catch (error) {
      return mapActivationError(error)
    }
    const childId = activation?.childId
    if (typeof childId !== 'string' || childId === '') {
      await disposeQuietly(activation)
      return fail('activation-failed', '创建隔离节点会话失败（startActivation 未返回 childId）')
    }
    const childAgent = await waitForLiveAgent(childId, createWait)
    const sandboxPinned = childAgent === undefined ? false : pinSandbox(childAgent)
    const measure = measureFor(childAgent?.session, childId)
    try {
      await activation.result
    } catch (error) {
      await disposeQuietly(activation)
      return mapActivationError(error)
    }
    return {
      ok: true,
      data: {
        parentSessionId: driver.id,
        childSessionId: childId,
        mode: 'isolated',
        created: true,
        sandboxPinned,
        ...(measure === undefined ? {} : { measure }),
      },
    }
  }

  /**
   * 复用已有 child。记录里 `chatSandboxPinned === true` 才直接返回 true；
   * `false`/`null` 先短轮询现有 child 补 pin，成功则回写 true。
   * 补 pin 失败：原记录 false → 回 false；原记录 null → 回 null（未知）。
   */
  async function reuseForNode(projectId, node) {
    const durable = node.chatSandboxPinned
    /** 尽量拿 live child 的 Session 引用（拿不到就不计量，不影响复用/补 pin）。 */
    const liveChildOf = () => {
      try {
        return agents.get(node.chatSessionId)
      } catch {
        return undefined
      }
    }
    if (durable === true) {
      const measure = measureFor(liveChildOf()?.session, node.chatSessionId)
      return {
        ok: true,
        data: {
          parentSessionId: node.chatParentSessionId,
          childSessionId: node.chatSessionId,
          mode: 'continuable',
          created: false,
          sandboxPinned: true,
          ...(measure === undefined ? {} : { measure }),
        },
      }
    }

    const childAgent = await waitForLiveAgent(node.chatSessionId, reuseWait)
    const pinned = childAgent === undefined ? false : pinSandbox(childAgent)
    const measure = measureFor(childAgent?.session, node.chatSessionId)
    if (pinned) {
      // 回写失败不改变本次事实：pin 已生效，下次复用会重试回写。
      await store.setNodeChat(projectId, node.id, { chatSandboxPinned: true })
    }

    return {
      ok: true,
      data: {
        parentSessionId: node.chatParentSessionId,
        childSessionId: node.chatSessionId,
        mode: 'continuable',
        created: false,
        // 补 pin 失败且历史记录本来就是未知 → 保持 null；明确 false 则回 false。
        sandboxPinned: pinned ? true : (durable === false ? false : null),
        ...(measure === undefined ? {} : { measure }),
      },
    }
  }

  /**
   * 无并发保护的核心实现（校验 → 复用 / 创建）。
   */
  async function openForNodeUnlocked({ driverSessionId, projectId, nodeId, cwd } = {}) {
    if (typeof driverSessionId !== 'string' || driverSessionId === '') {
      return fail('not-authorized', '驱动会话未认证')
    }
    let driver
    try {
      driver = agents.get(driverSessionId)
    } catch {
      driver = undefined
    }
    if (driver === null || driver === undefined) {
      return fail('not-authorized', '驱动会话未授权')
    }
    if (typeof projectId !== 'string' || projectId === '' || typeof nodeId !== 'string' || nodeId === '') {
      return fail('invalid-arguments', 'projectId 和 nodeId 必填')
    }
    const node = store.getNode(projectId, nodeId)
    if (node === null || node === undefined) {
      return fail('unknown-node', '节点不存在')
    }
    const project = typeof store.getProject === 'function' ? store.getProject(projectId) : undefined
    const projectCwd = typeof project?.cwd === 'string' ? project.cwd : ''
    // 驱动会话必须属于项目工作区；已知 cwd 不匹配时拒绝建会话。
    // （会话 header 没有 cwd 的旧/测试场景按未知处理，不阻断。）
    const driverCwd = typeof driver.session?.header?.cwd === 'string' ? driver.session.header.cwd : ''
    if (projectCwd !== '' && driverCwd !== '' && driverCwd !== projectCwd) {
      return fail('driver-workspace-mismatch', '驱动会话不在项目工作区，拒绝创建节点会话')
    }

    // P6-16：带 cwd 的一次性隔离会话（不复用、不写 chat 绑定）。
    if (typeof cwd === 'string' && cwd !== '') {
      return createIsolatedForNode(driver, { projectId, nodeId, cwd })
    }

    // 复用判据照 spec：同一 driver 创建的会话才能复用；换了 driver 就新建，
    // 避免把另一个驱动会话的子会话交给当前调用方。
    if (typeof node.chatSessionId === 'string' && node.chatSessionId !== '' && node.chatParentSessionId === driverSessionId) {
      return reuseForNode(projectId, node)
    }

    return createForNode(driver, projectId, nodeId, projectCwd)
  }

  return {
    /**
     * 打开（必要时创建）一个节点的 continuable 会话。
     * 同一 projectId/nodeId 的并发调用共享一个 in-flight promise。
     *
     * @param {{driverSessionId?: string, projectId?: string, nodeId?: string, cwd?: string}} input
     *   `cwd` 存在时为一次性隔离会话（P6-16）：在该目录新建子会话，且不改 chat 绑定。
     */
    async openForNode(input = {}) {
      const { driverSessionId, projectId, nodeId, cwd } = input
      // 参数不完整时不进入互斥 map（交给核心实现返回 invalid-arguments）。
      if (typeof driverSessionId !== 'string' || driverSessionId === ''
        || typeof projectId !== 'string' || projectId === ''
        || typeof nodeId !== 'string' || nodeId === '') {
        return openForNodeUnlocked(input)
      }
      // key 带 driver：不同 driver 各自建会话（复用判据就是 parent === driver），
      // 不能让 B 并发时拿到 A 的 child。
      const key = `${driverSessionId}:${projectId}/${nodeId}${typeof cwd === 'string' && cwd !== '' ? `@${cwd}` : ''}`
      const running = inflight.get(key)
      if (running !== undefined) return running

      const run = openForNodeUnlocked(input).finally(() => {
        // 无论成败都清理；只清自己（理论上 key 只会指向 run）。
        if (inflight.get(key) === run) inflight.delete(key)
      })
      inflight.set(key, run)
      return run
    },
  }
}
