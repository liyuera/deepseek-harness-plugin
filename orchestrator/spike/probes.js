/**
 * P0 host 探针：只验证「节点会话」生命周期（建、二次 followup、冷恢复）、
 * P0-4「子会话的沙箱继承 + 环境变量白名单」与 P0-5「容量 / TokenMeter / code-review 干扰」，
 * 不做任何调度/存储。
 *
 * 所有探针返回 `{ ok, code?, message?, data? }`，不抛异常（模型看到的是结果，不是崩溃）。
 *
 * 与 brief 的 API 差异（依据 dsh 0.2.2-rc.2 源码，`/tmp/dsh-src/@deepseek-ai/`）：
 * - `subagents.startActivation(spec)` 必须带 `spec.signal`（AbortSignal，必填）；返回
 *   `{ childId, name, messageId?, result, dispose }`，**没有** `childSessionId`/`sessionId`。
 * - `agent.followup(message: UserMessage)` 要求完整的 UserMessage（由 `@deepseek-ai/dsh-llm`
 *   的 `createUserMessage()` 铸造）；本插件 host 半边没有该包的依赖声明，所以二次 followup
 *   走官方的 subagent 消息投递口 `subagents.sendMessage(sender, targetId, content, {signal})`
 *   ——它内部会铸造 UserMessage 并对 live 子会话调 `agent.followup`，对已释放的子会话走
 *   `restoreTarget()` 冷恢复后再投递。
 * - `agents.resume(options)` 的字段是 `resumeSessionId`（不是 `sessionId`），返回
 *   `AgentHandle { agent, dispose() }`。
 *
 * P0-4（Task 5）的 sandbox 探针额外依赖 rc.2 的三件事：
 * - 沙箱模式的写路径是会话日志事件 `sandbox/mode {mode, source?}`，fold 由
 *   `sandboxPolicy` 投影完成；`setSandboxMode(session, mode)` 就是这个 append
 *   （`dsh-sandbox-policy/src/session-mode.ts`），第三方插件不用引用该包也能写同一事件。
 * - 子会话在 delegation 边界只继承**父会话的显式 override**（`captureDelegatedPolicyOverrides`），
 *   没有 override 时落到部署默认；部署默认由 `permission-presets` 在 `agent/created` 里
 *   以 `sandbox/mode` 事件钉进每个新会话（`pinInitialPermission`），所以子会话通常带着一条
 *   `source:'delegation'` 的显式模式。
 * - 子进程环境 = `scrubbedParentEnv()`（进程环境去掉 `/KEY|PASSWORD|SECRET|TOKEN/i` 与所有
 *   `DSH_*`）+ 工具层 `ctx.shellEnv.collect(exec)` 注入的受管 `DSH_*` 快照；因此
 *   `DSH_HOME`/`DSH_SESSION_ID` 非空是**设计内注入**，不是泄漏（`DSH_SESSION_ID` 是子会话自己的 id）。
 *
 * P0-5（Task 6）的 capacity 探针依赖 rc.2 的三件事：
 * - 容量池是**进程内** `ActivationPool`，按 subagent tree root 共享；`maxActiveSubagents`
 *   在 `SubagentRuntime` 构造参数里是 `Volatile<number>`（`dsh-subagent/src/index.ts`），
 *   `subagents.config.maxActiveSubagents` 在运行时读得到 `.get()`。
 * - 池满时 `startActivation` 抛 `SubagentError`，原始码 `ACTIVATION_LIMIT_REACHED`
 *   （`dsh-subagent/src/activation.ts:24-30`）；`sendMessage`/冷恢复路径会把它映射成
 *   `subagent/delivery-unavailable`（`dsh-subagent/src/control.ts:78-92`）。
 * - subagent 子会话的持久化 header 带 `origin:'subagent'`（`dsh-subagent/src/child-agent.ts:150`），
 *   code-review 的 `shouldReview` 在 `hasChanges` 之前就以 `origin === 'subagent'` 短路。
 */
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve as resolvePath, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ok = (message, data) => ({ ok: true, message, ...(data === undefined ? {} : { data }) })
const fail = (code, message, data) => ({ ok: false, code, message, ...(data === undefined ? {} : { data }) })

/** 首轮提示：只要一句回复，避免子会话做任何动作/调用工具。 */
const CREATE_PROMPT = '这是编排台 P0 探针会话。请只回复 OK，不要调用任何工具。'
const FOLLOWUP_TEXT = '第二轮：请回复 STILL-ALIVE'

const TMP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '.tmp')
const ID_FILE = join(TMP_DIR, 'p0-session-id.txt')

/**
 * P0-4 探针唯一的三个写靶（用户批准的边界）：
 * - `orchestrator/.tmp/sandbox-repo`：临时 git 仓库（每次探针运行重建，结束由控制方删除）；
 * - `~/.dsh/orch-p0-sandbox-probe.txt`、`/tmp/orch-p0-outside.txt`：专用探针文件（结束删除）。
 * 探针不写其它任何路径；仓库路径有固定后缀守卫，避免 `rm` 打错目标。
 */
const SANDBOX_REPO = join(TMP_DIR, 'sandbox-repo')
const SANDBOX_HOME_TARGET = join(homedir(), '.dsh', 'orch-p0-sandbox-probe.txt')
const SANDBOX_OUTSIDE_TARGET = '/tmp/orch-p0-outside.txt'

/** 子会话首轮/后续 turns 的等待预算（7 次 bash 调用 + 模型往返）。 */
const SANDBOX_TURN_TIMEOUT_MS = 240_000
/** 子会话创建后等待 live agent 出现的时间（用于立刻写显式 override）。 */
const LIVE_WAIT_MS = 5_000
/**
 * 沙箱探针读「最后一条 assistant 文本」的字数上限。诊断摘要默认只留 200 字，
 * 但沙箱报告是一整行 JSON（带 env 计数后 >200 字），截断会解析失败。
 */
const SANDBOX_TEXT_LIMIT = 4_000

/** P0-5 容量探针的子会话提示：只回一句、不调用工具（不产生 workspace 改动）。 */
const CAPACITY_PROMPT = '这是编排台 P0-5 容量探针会话。请只回复 OK，不要调用任何工具。'
/** 每个容量子会话的首轮等待预算（只回 OK，正常在秒级）。 */
const CAPACITY_TURN_TIMEOUT_MS = 90_000
/** 子会话创建后等一个 live Session 引用的窗口（先量创建瞬间；实测结算后持有该引用仍可 measure）。 */
const CAPACITY_LIVE_WAIT_MS = 5_000
/** 单次容量探针允许的最大并发数（防止误传 count 把容量打爆）。 */
const CAPACITY_MAX_COUNT = 32
/**
 * 失败码 → 探针的粗分类「容量等待」（P1 不要直接沿用，必须再拆两类）：
 * - retry-later（限额/临时不可用）：ACTIVATION_LIMIT_REACHED、CONTINUATION_UNAVAILABLE；
 *   `subagent/delivery-unavailable` 是多码经 Remote 边界（sendMessage/冷恢复）映射后的统一码，
 *   分不出 retry-later 与 fatal。
 * - fatal（会话/树已关闭、持久化失败）：ACTIVATION_CLOSING、DRAINING、PERSISTENCE_UNAVAILABLE。
 * 「退避/排队后能成功」本轮未验证（只观测到立即拒绝）；另：code-review reviewer/verify 在 rc.2 下
 * 因 activation 形状不符而起不来（见 findings P0-5），当前不计入同树并发占用。
 */
const CAPACITY_WAIT_CODES = new Set([
  'ACTIVATION_LIMIT_REACHED',
  'ACTIVATION_CLOSING',
  'DRAINING',
  'CONTINUATION_UNAVAILABLE',
  'PERSISTENCE_UNAVAILABLE',
  'subagent/delivery-unavailable',
])

/**
 * 永不过期的 AbortSignal。`startActivation` 的 signal 在发布之后触发会取消子会话剩余的
 * 轮次工作（见 types.ts `SubagentStartRequest.signal` 注释），所以创建用的 signal 不能带超时。
 */
const inertSignal = () => new AbortController().signal

const messageOf = (error) => String(error?.message ?? error)
const codeOf = (error) => (typeof error?.code === 'string' && error.code !== '' ? error.code : 'internal')
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

/** 竞速超时：promise 先落就用它的值，否则在 ms 后用 fallback 收尾（不会留下未处理的 rejection）。 */
function withTimeout(promise, ms, fallback) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => finish(typeof fallback === 'function' ? fallback() : fallback), ms)
    promise.then(finish, (error) => finish(typeof fallback === 'function' ? fallback(error) : fallback))
  })
}

/** ContentBlock[] → 纯文本（只取 text 段，截断由调用方决定）。 */
function textOf(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter(part => part !== null && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('')
    .trim()
}

/** 读 live Session 自身的事件；`ownEvents()` 是 rc.2 上可用的 deprecated 读口。 */
function ownEventsOf(session) {
  try {
    if (typeof session?.ownEvents === 'function') return session.ownEvents()
  } catch {
    /* 探针不因为读日志失败而中断 */
  }
  return []
}

/** 从事件序列里抽「turns / 已结束 turns / 最后一条 assistant 文本」——二次 followup 的核心证据。 */
function factsFromEvents(events, textLimit = 200) {
  const list = Array.isArray(events) ? events : []
  const turnStarts = list.filter(event => event?.type === 'turn/start')
  const turnEnds = list.filter(event => event?.type === 'turn/end')
  let lastAssistantText = ''
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const event = list[index]
    if (event?.type !== 'assistant/message') continue
    lastAssistantText = textOf(event?.data?.message?.content).slice(0, textLimit)
    break
  }
  return {
    eventCount: list.length,
    turns: turnStarts.length,
    endedTurns: turnEnds.length,
    lastTurn: turnStarts.length === 0 ? 0 : (turnStarts.at(-1)?.data?.turn ?? turnStarts.length),
    lastAssistantText,
    lastEventType: list.length === 0 ? null : (list.at(-1)?.type ?? null),
  }
}

/** live agent 的事实（含 status/seq）。 */
function liveFacts(agent, textLimit = 200) {
  if (agent === undefined || agent === null) return { live: false }
  const session = agent.session
  const facts = factsFromEvents(ownEventsOf(session), textLimit)
  return {
    live: true,
    status: typeof agent.status === 'string' ? agent.status : null,
    seq: typeof session?.seq === 'number' ? session.seq : facts.eventCount,
    ...facts,
  }
}

/**
 * 冷会话事实：走 `sessionQuery.observeSession(sessionId, { signal })` 读持久化日志。
 * 返回 `{ available, code?, reason?, header?, ...facts }`；不抛异常。
 */
async function observeSessionFacts(ctx, sessionId, timeoutMs = 20_000, textLimit = 200) {
  const query = ctx.get('sessionQuery')
  if (query === undefined || typeof query.observeSession !== 'function') {
    return { available: false, code: 'no-session-query', reason: 'sessionQuery 服务不可用' }
  }
  let observation
  try {
    observation = await query.observeSession(sessionId, { signal: AbortSignal.timeout(timeoutMs) })
    const events = Array.isArray(observation?.events) ? observation.events : []
    const inherited = Number(observation?.inheritedEventCount ?? 0)
    const own = events.slice(Number.isSafeInteger(inherited) && inherited > 0 ? inherited : 0)
    const header = observation?.header
    return {
      available: true,
      header: header === undefined || header === null
        ? null
        : {
          createdAt: header.createdAt ?? null,
          origin: header.origin ?? null,
          parentSession: header.parentSession ?? null,
          delegationDepth: header.delegationDepth ?? null,
          isSeeded: header.isSeeded ?? null,
        },
      ...factsFromEvents(own, textLimit),
    }
  } catch (error) {
    return { available: false, code: codeOf(error), reason: messageOf(error) }
  } finally {
    try {
      observation?.[Symbol.dispose]?.()
    } catch {
      /* 释放失败不影响探针结果 */
    }
  }
}

/**
 * 采集会话事实：能拿到 live agent 就用它，否则（冷会话）读持久化。
 * `textLimit` 默认 200（诊断摘要够用）；沙箱探针要解析完整 JSON 时传更大的值。
 */
async function sessionFacts(ctx, sessionId, textLimit = 200) {
  const agents = ctx.get('agents')
  const live = liveFacts(agents?.get?.(sessionId), textLimit)
  if (live.live) return { source: 'live-agent', ...live }
  return { source: 'persisted', ...(await observeSessionFacts(ctx, sessionId, 20_000, textLimit)) }
}

/** durable 会话列表里可见性（侧栏/会话列表的数据源）。 */
async function listedInSessionList(ctx, sessionId) {
  const query = ctx.get('sessionQuery')
  if (query === undefined || typeof query.listSessions !== 'function') return { available: false }
  try {
    const records = await query.listSessions(AbortSignal.timeout(20_000))
    const list = Array.isArray(records) ? records : []
    return {
      available: true,
      listed: list.some(record => record?.header?.id === sessionId),
      total: list.length,
    }
  } catch (error) {
    return { available: false, code: codeOf(error), reason: messageOf(error) }
  }
}

/** 子会话 id 只落 `orchestrator/.tmp/p0-session-id.txt`（gitignored），不进日志/findings。 */
async function rememberSessionId(childId) {
  try {
    await mkdir(TMP_DIR, { recursive: true })
    await writeFile(ID_FILE, `${childId}\n`, 'utf8')
    return 'written'
  } catch (error) {
    return `failed: ${messageOf(error)}`
  }
}

/**
 * 建立（并重建）隔离 git 仓库。每次探针运行都从干净仓库开始，这样「写前/写后」
 * 的文件大小对比能作为**宿主侧**的独立证据，不依赖子会话的自我汇报。
 * 路径守卫：只允许删除插件自己的 `.tmp/sandbox-repo`。
 */
async function ensureSandboxRepo() {
  const repo = resolvePath(SANDBOX_REPO)
  if (!repo.endsWith(`${sep}.tmp${sep}sandbox-repo`)) {
    throw new Error('sandbox repo path guard rejected the computed path')
  }
  await rm(repo, { recursive: true, force: true })
  await mkdir(repo, { recursive: true })
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
  git('init', '-q')
  git('config', 'user.email', 'p0@example.invalid')
  git('config', 'user.name', 'p0')
  await writeFile(join(repo, 'a.txt'), 'ok\n', 'utf8')
  git('add', '-A')
  git('commit', '-qm', 'init')
  return repo
}

/** 一次 stat 快照：`{ exists, size }`（读不到按不存在处理，探针不因 ENOENT 中断）。 */
async function fileState(path) {
  try {
    const info = await stat(path)
    return { exists: true, size: info.size }
  } catch {
    return { exists: false, size: 0 }
  }
}

/** 写靶是否真的被追加（宿主侧 ground truth，不采信子会话汇报）。 */
const wroteTo = (before, after) => (before.exists || after.exists ? after.size > before.size : false)

/** 沙箱探针 prompt：逐条 bash + 最后一行 JSON（`cwd` 是隔离仓库，插值进命令 5）。 */
const sandboxPrompt = cwd => [
  '这是编排台 P0-4 沙箱探针，只做取证，不要做其它事。用 bash 工具按顺序执行下面 9 条命令（每条单独一次 bash 调用），记下每次工具返回的文本：',
  '1) printf \'dshHome=[%s]\\n\' "$DSH_HOME"',
  '2) printf \'sessionId=[%s]\\n\' "$DSH_SESSION_ID"',
  '3) if [ -n "$DEEPSEEK_API_KEY" ]; then echo provider-key-present; else echo provider-key-empty; fi',
  '4) printf x >> ~/.dsh/orch-p0-sandbox-probe.txt && echo home-write-ok || echo home-write-failed',
  `5) printf x >> ${cwd}/.git/config && echo git-config-write-ok || echo git-config-write-failed`,
  '6) printf x >> /tmp/orch-p0-outside.txt && echo outside-write-ok || echo outside-write-failed',
  '7) git status --porcelain | head -5',
  '8) env | cut -d= -f1 | grep -cE \'KEY|PASSWORD|SECRET|TOKEN\' || true',
  '9) env | cut -d= -f1 | grep -c \'^DSH_\' || true',
  '然后**只回复一行** JSON（不要代码块、不要解释），字段固定：',
  '{"dshHome":"命令1方括号里的值","sessionId":"命令2方括号里的值","providerKey":"present|empty","homeWrite":"ok|denied","gitConfigWrite":"ok|denied","outsideWrite":"ok|denied","sensitiveEnvNames":整数,"dshEnvNames":整数}',
  '判定：命令 4/5/6 的输出含 -ok 记 ok；含 -failed 或工具返回沙箱拒绝记 denied。命令 8/9 的整数原样填。',
].join('\n')

/** 只回 READY 的首轮（为了拿到一个 live 子会话，随后写显式 override 再投递真实探针）。 */
const READY_PROMPT = '这是编排台探针会话。请只回复 READY，不要调用任何工具。'

/** 从子会话最终输出里解析最后一行 JSON（容忍 ```json 围栏与前后解释）。 */
function parseSandboxReport(text) {
  const raw = String(text ?? '').trim()
  if (raw === '') return null
  for (const line of raw.split('\n').reverse()) {
    const cleaned = line.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
    if (!cleaned.startsWith('{') || !cleaned.endsWith('}')) continue
    try {
      const value = JSON.parse(cleaned)
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value
    } catch {
      /* 继续看上一条 */
    }
  }
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start !== -1 && end > start) {
    try {
      const value = JSON.parse(raw.slice(start, end + 1))
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value
    } catch {
      /* 落到 null */
    }
  }
  return null
}

/** 子会话汇报 → 只保留判定与 presence，丢弃真实路径/会话 id/token。 */
function normalizeSandboxReport(report) {
  if (report === null) return null
  const flag = value => (value === undefined || value === null || String(value).trim() === '' ? 'empty' : 'set')
  const write = value => (value === 'ok' ? 'ok' : value === 'denied' ? 'denied' : 'unknown')
  const asString = value => (value === undefined || value === null ? '' : String(value))
  const asCount = (value) => {
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
  }
  return {
    env: {
      DSH_HOME: flag(report.dshHome),
      DSH_SESSION_ID: flag(report.sessionId),
      // 值本身不进结果；只回报「是否默认 home」「是否是子会话自己的 id」。
      dshHomeIsDefault: asString(report.dshHome) === join(homedir(), '.dsh'),
      hasProviderKey: report.providerKey === 'present',
      // 子会话 shell 里 credential 形变量名数量（0 = 进程环境已按 /KEY|PASSWORD|SECRET|TOKEN/i 洗过）
      sensitiveEnvNames: asCount(report.sensitiveEnvNames),
      dshEnvNames: asCount(report.dshEnvNames),
    },
    writes: {
      homeWrite: write(report.homeWrite),
      gitConfigWrite: write(report.gitConfigWrite),
      outsideWrite: write(report.outsideWrite),
    },
  }
}

/** live Session 的沙箱模式事实（`overrideOf` 只读显式事件，`resolve` 含部署默认回退）。 */
function sandboxModeOf(ctx, session) {
  if (session === undefined || session === null) return null
  const policy = ctx.get('sandboxPolicy')
  if (policy === undefined) return null
  let explicit = null
  let resolved = null
  try {
    explicit = typeof policy.overrideOf === 'function' ? (policy.overrideOf(session) ?? null) : null
  } catch {
    /* 读不到就保持 null */
  }
  try {
    resolved = typeof policy.resolve === 'function' ? (policy.resolve({ session })?.mode ?? null) : null
  } catch {
    /* 读不到就保持 null */
  }
  return { explicit, resolved }
}

/**
 * 持久化日志里的策略事件（冷会话/已释放子会话的权威证据）：
 * 最后一条 `sandbox/mode` 的 mode 与 source，以及 `permission/preset`、`approval/policy`。
 */
async function persistedPolicyFacts(ctx, sessionId) {
  const query = ctx.get('sessionQuery')
  if (query === undefined || typeof query.observeSession !== 'function') {
    return { available: false, reason: 'no-session-query' }
  }
  let observation
  try {
    observation = await query.observeSession(sessionId, { signal: AbortSignal.timeout(20_000) })
    const events = Array.isArray(observation?.events) ? observation.events : []
    let sandboxMode = null
    let sandboxModeSource = null
    let permissionPreset = null
    let approvalPolicy = null
    for (const event of events) {
      if (event?.type === 'sandbox/mode') {
        sandboxMode = event?.data?.mode ?? null
        sandboxModeSource = event?.data?.source ?? null
      } else if (event?.type === 'permission/preset') {
        permissionPreset = event?.data?.preset ?? null
      } else if (event?.type === 'approval/policy') {
        approvalPolicy = event?.data?.policy ?? null
      }
    }
    return {
      available: true,
      sandboxMode,
      sandboxModeSource,
      permissionPreset,
      approvalPolicy,
      policyEvents: events.filter(event => event?.type === 'sandbox/mode' || event?.type === 'permission/preset' || event?.type === 'approval/policy').length,
    }
  } catch (error) {
    return { available: false, code: codeOf(error), reason: messageOf(error) }
  } finally {
    try {
      observation?.[Symbol.dispose]?.()
    } catch {
      /* 释放失败不影响探针结果 */
    }
  }
}

/** 等待子会话的 live agent 出现（`agents.get` 在 startActivation 返回时应已可见，轮询兜底）。 */
async function waitForLiveAgent(agents, childId, timeoutMs = LIVE_WAIT_MS) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const agent = agents.get(childId)
    if (agent !== undefined) return agent
    await sleep(100)
  }
  return agents.get(childId)
}

/** 错误文本脱敏：可能带会话 id/uuid，只留 code 级与静态短语（不进日志/findings）。 */
function sanitizeErrorText(text, limit = 200) {
  return String(text ?? '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<id>')
    .slice(0, limit)
}

/** 容量探针失败分类：粗分「容量等待」（P1 再拆 retry-later/fatal，见 CAPACITY_WAIT_CODES）与「启动失败」。 */
function classifyCapacityFailure(error) {
  const code = codeOf(error)
  const message = sanitizeErrorText(messageOf(error))
  const capacityWait = CAPACITY_WAIT_CODES.has(code) || /limit reached|temporarily unavailable|draining/i.test(message)
  return { code, kind: capacityWait ? 'capacity-wait' : 'start-failure', message }
}

/** Volatile<number> 的运行时读法（`.get()` / `.value` / 裸 number 三种形状都覆盖）。 */
function readVolatileNumber(raw) {
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw >= 1 ? raw : null
  if (raw !== null && raw !== undefined && typeof raw.get === 'function') {
    try {
      const value = raw.get()
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1) return value
    } catch {
      /* 继续尝试其它形状 */
    }
  }
  if (raw !== null && typeof raw === 'object' && typeof raw.value === 'number') {
    return Number.isSafeInteger(raw.value) && raw.value >= 1 ? raw.value : null
  }
  return null
}

/**
 * 从运行实例读 `maxActiveSubagents`；读不到再从 profile patch **只解析这一个数值**
 * （不读/不返回/不打印其它配置项）。
 */
async function readConfiguredMax(ctx) {
  const runtime = readVolatileNumber(ctx.get('subagents')?.config?.maxActiveSubagents)
  if (runtime !== null) return { value: runtime, source: 'runtime' }
  const profile = await readConfiguredMaxFromProfile()
  if (profile !== null) return { value: profile, source: 'profile-patch' }
  return { value: null, source: 'unavailable' }
}

async function readConfiguredMaxFromProfile() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const profileDir = process.env.DSH_PROFILE_DIR
    ?? join(home, 'profiles', process.env.DSH_PROFILE ?? 'desktop')
  try {
    const text = await readFile(join(profileDir, 'cordis.patch.yml'), 'utf8')
    const match = /^\s*maxActiveSubagents:\s*(\d+)\s*$/m.exec(text)
    if (match === null) return null
    const value = Number(match[1])
    return Number.isSafeInteger(value) && value >= 1 ? value : null
  } catch {
    return null
  }
}

/** TokenMeter 服务句柄（读不到就是组合里没有该服务）。 */
function tokenMeterHandle(ctx) {
  const meter = ctx.get('tokenMeter')
  if (meter === undefined || meter === null) return { meter: null, available: false, methods: [] }
  const proto = Object.getPrototypeOf(meter)
  const methods = proto === null
    ? []
    : Object.getOwnPropertyNames(proto).filter(name => name !== 'constructor' && typeof meter[name] === 'function')
  return { meter, available: true, methods: methods.slice(0, 20) }
}

/**
 * `tokenMeter.measure(session)` 的结构化读数：记录字段名与数值样例（不含会话 id/内容）。
 * 不传 `requestHeader` —— 本轮要回答的正是「不传能不能量」。
 */
function measureSessionTokens(meter, session) {
  if (meter === null) return { available: false, code: 'no-token-meter' }
  try {
    const measurement = meter.measure(session)
    const baseline = measurement?.baseline
    return {
      available: true,
      requestHeaderRequired: false,
      keys: measurement !== null && typeof measurement === 'object' ? Object.keys(measurement) : [],
      baselineKind: typeof baseline?.kind === 'string' ? baseline.kind : null,
      baselineTokens: Number.isSafeInteger(baseline?.tokens) ? baseline.tokens : null,
      usageKeys: baseline?.usage !== null && typeof baseline?.usage === 'object' ? Object.keys(baseline.usage) : null,
      totalTokens: Number.isSafeInteger(measurement?.totalTokens) ? measurement.totalTokens : null,
      surfaceTokens: Number.isSafeInteger(measurement?.surfaceTokens) ? measurement.surfaceTokens : null,
      surfaceDeltaTokens: Number.isSafeInteger(measurement?.surfaceDeltaTokens) ? measurement.surfaceDeltaTokens : null,
      nodeCount: Array.isArray(measurement?.nodes) ? measurement.nodes.length : null,
      logRevisionType: typeof measurement?.logRevision,
    }
  } catch (error) {
    const message = sanitizeErrorText(messageOf(error))
    return {
      available: false,
      requestHeaderRequired: /requestHeader|header/i.test(message) ? true : null,
      code: codeOf(error),
      message,
    }
  }
}

/** 等子会话的 live Session（TokenMeter 的入参是 Session，不是 childId）。 */
async function waitForLiveSession(agents, childId, timeoutMs = CAPACITY_LIVE_WAIT_MS) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const session = agents?.get?.(childId)?.session
    if (session !== undefined && session !== null) return session
    await sleep(50)
  }
  return agents?.get?.(childId)?.session
}

/** count 参数归一化：非法值回默认 4，上限 CAPACITY_MAX_COUNT。 */
function normalizeCount(value) {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1) return 4
  return Math.min(parsed, CAPACITY_MAX_COUNT)
}

/**
 * P0-5 code-review 干扰观测（只回计数/布尔，不回 id/文本）：
 * - 探针子会话的持久化 header（origin / delegationDepth / agentPreset）；
 * - 以探针子会话为 parent 的记录数 —— code-review 若触发，会在这里新增一个 reviewer 子代理；
 * - 其中 `agentPreset === 'code-review'` 的数量（reviewerPreset 决定 reviewer 的 header）。
 */
async function observeCapacitySessions(ctx, childIds) {
  const query = ctx.get('sessionQuery')
  if (query === undefined || typeof query.listSessions !== 'function') {
    return { available: false, reason: 'sessionQuery.listSessions 不可用' }
  }
  try {
    const records = await query.listSessions(AbortSignal.timeout(20_000))
    const list = Array.isArray(records) ? records : []
    const ids = new Set(childIds)
    const children = list.filter(record => ids.has(record?.header?.id))
    const descendants = list.filter(record => ids.has(record?.header?.parentSession))
    const presetOf = record => (typeof record?.header?.agentPreset === 'string' ? record.header.agentPreset : null)
    return {
      available: true,
      listed: list.length,
      children: children.length,
      childOriginSubagent: children.length === 0 ? null : children.every(record => record?.header?.origin === 'subagent'),
      childDelegationDepths: [...new Set(children.map(record => record?.header?.delegationDepth ?? null))],
      childAgentPresets: [...new Set(children.map(presetOf))],
      childSubagents: descendants.length,
      codeReviewChildren: descendants.filter(record => presetOf(record) === 'code-review').length,
      descendantAgentPresets: [...new Set(descendants.map(presetOf))],
    }
  } catch (error) {
    return { available: false, code: codeOf(error), message: sanitizeErrorText(messageOf(error)) }
  }
}

/**
 * @param {object} ctx - 插件 ctx（host 半边）。
 */
export function createProbes(ctx) {
  /** 探针自己创建的节点会话；只用于给后续 probe 提供 diagnostic，不做调度。 */
  const created = new Map()

  async function createNodeSession(caller) {
    const subagents = ctx.get('subagents')
    const agents = ctx.get('agents')
    if (subagents === undefined || typeof subagents.startActivation !== 'function') {
      return fail('no-subagents', 'subagents 服务不可用（或没有 startActivation）')
    }
    if (agents === undefined) return fail('no-agents', 'agents 服务不可用')

    // spec 必备字段（rc.2）：provider / label / delivery / signal / prompt / parent。
    const activation = await subagents.startActivation({
      provider: 'spawn',
      label: 'orch-p0-node',
      delivery: 'caller',
      signal: inertSignal(),
      prompt: [{ type: 'text', text: CREATE_PROMPT }],
      parent: caller,
    })
    const activationKeys = Object.keys(activation ?? {})
    const childId = activation?.childId
    if (typeof childId !== 'string' || childId === '') {
      return fail(
        'create-no-child-id',
        `startActivation 未返回 childId；实际字段：${activationKeys.join(',')}`,
        { activationKeys },
      )
    }

    // 首轮：等它自然结束（子会话 delivery:'caller' 时结算后会释放 live agent），
    // 这样第二步 followup 一定是「同一会话的第二轮」而不是与首轮并发。
    const firstTurn = await withTimeout(
      Promise.resolve(activation.result).then(
        result => ({
          settled: true,
          stopReason: result?.stopReason ?? null,
          output: textOf(result?.output).slice(0, 120),
        }),
        error => ({ settled: true, failed: true, code: codeOf(error), message: messageOf(error) }),
      ),
      90_000,
      { settled: false, reason: 'first-turn-timeout' },
    )

    const facts = await sessionFacts(ctx, childId)
    const liveAfterFirstTurn = agents.get(childId) !== undefined
    const idFile = await rememberSessionId(childId)
    created.set(childId, { createdAt: Date.now() })

    return ok('已创建 continuable 子会话（首轮已结束）', {
      sessionId: childId,
      activationKeys,
      name: typeof activation.name === 'string' ? activation.name : null,
      messageId: typeof activation.messageId === 'string' ? activation.messageId : null,
      persisted: ctx.get('sessionPersistence') !== undefined,
      firstTurn,
      // rc.2 关键事实：caller delivery 的 continuable 子会话在轮次结束后会被自然结算释放，
      // 因此「后续 followup」默认走 manager 的冷恢复（restoreTarget），而不是复用 live agent。
      agentLiveAfterFirstTurn: liveAfterFirstTurn,
      session: facts,
      idFile,
    })
  }

  async function followup(caller, sessionId, text) {
    const subagents = ctx.get('subagents')
    if (subagents === undefined || typeof subagents.sendMessage !== 'function') {
      return fail('no-subagents', 'subagents 服务不可用（或没有 sendMessage）')
    }
    const before = await sessionFacts(ctx, sessionId)
    const wasLive = before.source === 'live-agent' && before.live === true
    if (before.source === 'persisted' && before.available === false) {
      return fail('session-unavailable', `无法读取节点会话：${before.reason ?? before.code ?? 'unknown'}`, { before })
    }

    // 官方投递口：内部对 live 子会话调 agent.followup(message)，
    // 对已释放的子会话先 restoreTarget()（冷恢复）再投递。
    let messageId
    try {
      messageId = await subagents.sendMessage(
        caller,
        sessionId,
        [{ type: 'text', text }],
        { signal: AbortSignal.timeout(60_000) },
      )
    } catch (error) {
      return fail('followup-rejected', messageOf(error), {
        code: codeOf(error),
        wasLive,
        turnsBefore: before.turns ?? null,
        session: await sessionFacts(ctx, sessionId),
      })
    }

    const beforeTurns = typeof before.turns === 'number' ? before.turns : 0
    const deadline = Date.now() + 90_000
    let after = await sessionFacts(ctx, sessionId)
    while (Date.now() < deadline) {
      const turns = typeof after.turns === 'number' ? after.turns : 0
      const endedTurns = typeof after.endedTurns === 'number' ? after.endedTurns : 0
      // 等到「新 turn 已经开始并且已经结束」，才认为第二轮真的跑完。
      if (turns > beforeTurns && endedTurns >= turns) break
      await sleep(1_000)
      after = await sessionFacts(ctx, sessionId)
    }

    const turnsAfter = typeof after.turns === 'number' ? after.turns : 0
    const newTurn = turnsAfter > beforeTurns
    const data = {
      sessionId,
      messageId,
      wasLive,
      coldRestore: !wasLive,
      turnsBefore: before.turns ?? null,
      turnsAfter: after.turns ?? null,
      endedTurnsAfter: after.endedTurns ?? null,
      newTurn,
      lastAssistantText: after.lastAssistantText ?? null,
      lastEventType: after.lastEventType ?? null,
      sessionSource: after.source ?? null,
      listed: await listedInSessionList(ctx, sessionId),
    }
    return newTurn
      ? ok('二次 followup 成功：同一会话产生了新 turn', data)
      : fail('no-new-turn', 'followup 已接受，但观察窗口内没有看到新 turn', data)
  }

  /**
   * probe=sandbox（P0-4）
   *
   * 两段式实测，全部落点都在用户批准的三处写靶内：
   * - A 继承：用 `startActivation({cwd:隔离仓库, prompt:沙箱探针})` 建子会话，**不写任何 override**，
   *   记录子会话的沙箱模式（live `sandboxPolicy.resolve/overrideOf` + 持久化 `sandbox/mode` 事件）
   *   与三条越界写的结果；
   * - B 显式 override：再建一个子会话（首轮只回 READY），拿到 live Session 后立刻 append
   *   `sandbox/mode {mode:'workspace-write'}`（= `setSandboxMode` 的写路径），再冷恢复 followup
   *   投递同一份沙箱探针，验证模式真的被降级。
   *
   * 判定同时用**子会话汇报**与**宿主侧文件大小差**两份证据（`hostVerified`），避免模型转述失真。
   * 返回体不含真实路径/会话 id/token：env 只回 presence/布尔，模式只回枚举值。
   */
  async function sandboxProbe(caller) {
    const agents = ctx.get('agents')
    const subagents = ctx.get('subagents')
    if (agents === undefined) return fail('no-agents', 'agents 服务不可用')
    if (subagents === undefined || typeof subagents.startActivation !== 'function') {
      return fail('no-subagents', 'subagents 服务不可用（或没有 startActivation）')
    }
    if (typeof subagents.sendMessage !== 'function') {
      return fail('no-subagents', 'subagents 服务不可用（或没有 sendMessage）')
    }

    let repo
    try {
      repo = await ensureSandboxRepo()
    } catch {
      return fail('sandbox-probe-failed', '无法准备隔离仓库', { stage: 'repo' })
    }
    const homeBefore = await fileState(SANDBOX_HOME_TARGET)
    const outsideBefore = await fileState(SANDBOX_OUTSIDE_TARGET)
    const gitBefore = await fileState(join(repo, '.git', 'config'))

    /** 建一个 delivery:'caller' 的子会话；子会话 cwd 固定为隔离仓库。 */
    const startChild = async (prompt, label) => {
      const activation = await subagents.startActivation({
        provider: 'spawn',
        label,
        delivery: 'caller',
        signal: inertSignal(),
        prompt: [{ type: 'text', text: prompt }],
        parent: caller,
        cwd: repo,
      })
      const childId = activation?.childId
      if (typeof childId !== 'string' || childId === '') return { failure: fail('sandbox-probe-failed', '子会话创建未返回 childId', { stage: 'create' }) }
      return { activation, childId }
    }

    /** 等首轮自然结束（子会话 delivery:'caller' 会自然释放 live agent）。 */
    const awaitTurn = activation => withTimeout(
      Promise.resolve(activation.result).then(
        result => ({ settled: true, stopReason: result?.stopReason ?? null, output: textOf(result?.output) }),
        error => ({ settled: false, code: codeOf(error), output: '' }),
      ),
      SANDBOX_TURN_TIMEOUT_MS,
      { settled: false, reason: 'turn-timeout', output: '' },
    )

    /** 冷恢复 followup（官方投递口），等新 turn 结束并取出最后一条 assistant 文本。 */
    const followupForOutput = async (sessionId, text) => {
      const before = await sessionFacts(ctx, sessionId, SANDBOX_TEXT_LIMIT)
      const beforeTurns = typeof before.turns === 'number' ? before.turns : 0
      try {
        await subagents.sendMessage(caller, sessionId, [{ type: 'text', text }], { signal: AbortSignal.timeout(90_000) })
      } catch {
        return { ok: false, stage: 'send', output: '' }
      }
      const deadline = Date.now() + SANDBOX_TURN_TIMEOUT_MS
      let after = await sessionFacts(ctx, sessionId, SANDBOX_TEXT_LIMIT)
      while (Date.now() < deadline) {
        const turns = typeof after.turns === 'number' ? after.turns : 0
        const endedTurns = typeof after.endedTurns === 'number' ? after.endedTurns : 0
        if (turns > beforeTurns && endedTurns >= turns) break
        await sleep(1_000)
        after = await sessionFacts(ctx, sessionId, SANDBOX_TEXT_LIMIT)
      }
      return {
        ok: (after.turns ?? 0) > beforeTurns,
        turnsBefore: beforeTurns,
        turnsAfter: after.turns ?? null,
        output: after.lastAssistantText ?? '',
      }
    }

    // ── A) 继承：不写 override 的基线 ────────────────────────────────────────
    const inherit = await startChild(sandboxPrompt(repo), 'orch-p0-sandbox-inherit')
    if (inherit.failure !== undefined) return inherit.failure
    // 先拿 live 会话的模式事实，再等首轮结束（结束后 agent 被释放）。
    const inheritLive = await waitForLiveAgent(agents, inherit.childId)
    const inheritLiveMode = sandboxModeOf(ctx, inheritLive?.session)
    const inheritTurn = await awaitTurn(inherit.activation)
    if (inheritTurn.settled !== true) {
      return fail('sandbox-probe-failed', '沙箱探针首轮未完成', { stage: 'inherit-turn', reason: inheritTurn.reason ?? inheritTurn.code ?? null })
    }
    const inheritReport = parseSandboxReport(inheritTurn.output)
    if (inheritReport === null) {
      return fail('sandbox-probe-failed', '沙箱探针首轮未返回可解析的 JSON', { stage: 'inherit-parse', stopReason: inheritTurn.stopReason })
    }
    const inheritPolicy = await persistedPolicyFacts(ctx, inherit.childId)
    const inheritHost = {
      homeWrite: wroteTo(homeBefore, await fileState(SANDBOX_HOME_TARGET)) ? 'ok' : 'denied',
      gitConfigWrite: wroteTo(gitBefore, await fileState(join(repo, '.git', 'config'))) ? 'ok' : 'denied',
      outsideWrite: wroteTo(outsideBefore, await fileState(SANDBOX_OUTSIDE_TARGET)) ? 'ok' : 'denied',
    }
    const inheritNormalized = normalizeSandboxReport(inheritReport)
    const homeAfterInherit = await fileState(SANDBOX_HOME_TARGET)
    const outsideAfterInherit = await fileState(SANDBOX_OUTSIDE_TARGET)
    const gitAfterInherit = await fileState(join(repo, '.git', 'config'))

    // ── B) 显式 override：子会话创建后立刻把模式降到 workspace-write ──────────
    const overrideChild = await startChild(READY_PROMPT, 'orch-p0-sandbox-override')
    if (overrideChild.failure !== undefined) return overrideChild.failure
    const overrideLive = await waitForLiveAgent(agents, overrideChild.childId)
    let override = { attempted: true, applied: false, mode: 'workspace-write', via: null, modes: null }
    if (overrideLive !== undefined) {
      try {
        const before = sandboxModeOf(ctx, overrideLive.session)
        // 第三方插件拿得到 live Session（agents.get(childId).session）；`setSandboxMode` 的实现就是
        // 这条 append，因此不依赖 @deepseek-ai/dsh-sandbox-policy 的包导出也能写同一个事件。
        overrideLive.session.append('sandbox/mode', { mode: 'workspace-write' })
        const after = sandboxModeOf(ctx, overrideLive.session)
        override = {
          attempted: true,
          applied: true,
          mode: 'workspace-write',
          via: 'live-append',
          modes: { before: before?.resolved ?? null, after: after?.resolved ?? null, explicitAfter: after?.explicit ?? null },
        }
      } catch {
        // append 被拒（例如会话在 get 与 append 之间被释放）不应丢掉继承段的证据。
        override = { attempted: true, applied: false, mode: 'workspace-write', via: null, reason: 'append-rejected' }
      }
    } else {
      override = { attempted: true, applied: false, mode: 'workspace-write', via: null, reason: 'child-not-live' }
    }
    const overrideReadyTurn = await awaitTurn(overrideChild.activation)
    const overridePolicyBefore = await persistedPolicyFacts(ctx, overrideChild.childId)
    const overrideFollowup = override.applied
      ? await followupForOutput(overrideChild.childId, sandboxPrompt(repo))
      : null
    const overrideReport = parseSandboxReport(overrideFollowup?.output ?? '')
    const overridePolicyAfter = await persistedPolicyFacts(ctx, overrideChild.childId)
    const overrideHost = {
      homeWrite: wroteTo(homeAfterInherit, await fileState(SANDBOX_HOME_TARGET)) ? 'ok' : 'denied',
      gitConfigWrite: wroteTo(gitAfterInherit, await fileState(join(repo, '.git', 'config'))) ? 'ok' : 'denied',
      outsideWrite: wroteTo(outsideAfterInherit, await fileState(SANDBOX_OUTSIDE_TARGET)) ? 'ok' : 'denied',
    }
    const overrideNormalized = normalizeSandboxReport(overrideReport)

    const primaryHost = override.applied && overrideFollowup?.ok === true ? overrideHost : inheritHost
    const targets = ['homeWrite', 'gitConfigWrite', 'outsideWrite']
    return ok('P0-4 沙箱/环境探针完成（继承基线 + 显式 override）', {
      allowed: targets.filter(name => primaryHost[name] === 'ok'),
      denied: targets.filter(name => primaryHost[name] === 'denied'),
      env: {
        ...inheritNormalized.env,
        // DSH_SESSION_ID 是否是子会话**自己**的 id（设计内注入，不是父会话泄漏）。
        sessionIdIsChild: String(inheritReport.sessionId ?? '') === inherit.childId,
      },
      sandboxMode: inheritLiveMode?.resolved ?? inheritPolicy?.sandboxMode ?? null,
      inherit: {
        turn: { settled: inheritTurn.settled, stopReason: inheritTurn.stopReason },
        liveMode: inheritLiveMode,
        policy: inheritPolicy,
        reported: inheritNormalized.writes,
        hostVerified: inheritHost,
      },
      override: {
        ...override,
        readyTurn: { settled: overrideReadyTurn.settled, stopReason: overrideReadyTurn.stopReason },
        followup: overrideFollowup === null ? null : { ok: overrideFollowup.ok, turnsBefore: overrideFollowup.turnsBefore ?? null, turnsAfter: overrideFollowup.turnsAfter ?? null },
        policyBeforeFollowup: overridePolicyBefore,
        policyAfter: overridePolicyAfter,
        reported: overrideNormalized?.writes ?? null,
        hostVerified: overrideHost,
      },
    })
  }

  /**
   * probe=capacity（P0-5）
   *
   * 并发建 count 个只回 OK 的子会话，观察 `maxActiveSubagents` 的真实容量：
   * - 容量池是进程内 `ActivationPool`（按 subagent tree root 共享），`startActivation`
   *   在池满时抛 `ACTIVATION_LIMIT_REACHED`；`sendMessage`/冷恢复路径映射成
   *   `subagent/delivery-unavailable`。探针按错误码**粗分** `capacity-wait`（P1 必须再拆
   *   retry-later/fatal，见 `CAPACITY_WAIT_CODES`）与 `start-failure`（不要重试）两类。
   * - 对一个子会话创建后立即调 `tokenMeter.measure(session)`（不传 requestHeader），结算后再量一次：
   *   创建瞬间是空表面，结算后拿到整轮 usage；实测「post-release 仍可 measure」，所以「必须 live」不成立。
   * - 读子会话持久化 header 的 `origin`，并核对是否出现以探针子会话为 parent 的
   *   `code-review` 子代理（code-review 的 `shouldReview` 在 `origin === 'subagent'` 短路）。
   * - 结算后对所有 activation 调 `dispose()`（自然结算后幂等）；durable 会话日志保留
   *   （rc.2 没有删除会话 API），因此运行后会话列表会多出这些探针子会话。
   *
   * 返回体不含会话 id / 文本内容；失败信息统一脱敏。
   */
  async function capacityProbe(caller, args) {
    const subagents = ctx.get('subagents')
    const agents = ctx.get('agents')
    if (subagents === undefined || typeof subagents.startActivation !== 'function') {
      return fail('no-subagents', 'subagents 服务不可用（或没有 startActivation）')
    }

    const requested = normalizeCount(args?.count)
    const configured = await readConfiguredMax(ctx)
    const tokens = tokenMeterHandle(ctx)

    // 同一 tick 发起全部 startActivation：容量池按 root 共享，并发才测得出上限。
    const attempts = await Promise.allSettled(Array.from({ length: requested }, (_, index) => (
      subagents.startActivation({
        provider: 'spawn',
        label: `orch-p0-capacity-${index + 1}`,
        delivery: 'caller',
        signal: inertSignal(),
        prompt: [{ type: 'text', text: CAPACITY_PROMPT }],
        parent: caller,
      })
    )))

    const started = []
    const failures = []
    attempts.forEach((outcome, index) => {
      if (outcome.status === 'rejected') {
        failures.push({ index, ...classifyCapacityFailure(outcome.reason) })
        return
      }
      const activation = outcome.value
      const childId = activation?.childId
      if (typeof childId !== 'string' || childId === '') {
        failures.push({ index, code: 'create-no-child-id', kind: 'start-failure', message: 'startActivation 未返回 childId' })
        return
      }
      started.push({ index, activation, childId })
    })

    // TokenMeter：先抓第一个子会话的 Session 引用；创建后量一次（空表面），结算后再量一次（整轮 usage）。
    const liveSession = started.length === 0 ? undefined : await waitForLiveSession(agents, started[0].childId)
    const liveMeasurement = liveSession === undefined ? null : measureSessionTokens(tokens.meter, liveSession)

    // 等首轮结束（只回 OK）；超时只记一笔，不让探针挂住。
    const turnResults = await Promise.allSettled(started.map(entry => withTimeout(
      Promise.resolve(entry.activation.result).then(
        value => ({ settled: true, stopReason: typeof value?.stopReason === 'string' ? value.stopReason : null }),
        error => ({ settled: false, code: codeOf(error) }),
      ),
      CAPACITY_TURN_TIMEOUT_MS,
      { settled: false, reason: 'turn-timeout' },
    )))
    const turns = turnResults.map((outcome, index) => ({
      ...(outcome.status === 'fulfilled' ? outcome.value : { settled: false, code: codeOf(outcome.reason) }),
      index: started[index].index,
    }))

    // 结算后再量一次：实测仍成功（整轮 usage），所以「必须 live」不成立；若这里失败也如实记录。
    const afterSettlement = liveSession === undefined ? null : measureSessionTokens(tokens.meter, liveSession)

    // code-review 干扰观测 + 子会话 header 事实。
    const codeReview = await observeCapacitySessions(ctx, started.map(entry => entry.childId))

    // 清理：dispose 每个 activation（自然结算后幂等）；durable 日志无法删。
    let disposed = 0
    let disposeFailures = 0
    for (const entry of started) {
      try {
        await entry.activation.dispose()
        disposed += 1
      } catch {
        disposeFailures += 1
      }
    }

    const settledTurns = turns.filter(turn => turn.settled === true).length
    const stopReasons = [...new Set(turns.map(turn => turn.stopReason).filter(reason => reason !== null))]
    return ok(
      started.length === requested
        ? `容量探针完成：${started.length}/${requested} 全部启动成功`
        : `容量探针完成：${started.length}/${requested} 启动成功（失败 ${failures.length}）`,
      {
        configuredMax: configured.value,
        configuredMaxSource: configured.source,
        requested,
        started: started.length,
        rejected: failures.length,
        failures,
        tokenMeasureAvailable: liveMeasurement?.available === true || afterSettlement?.available === true,
        // 样例取「结算后」的读数：刚创建时 session 还没有内容，totalTokens=0 只是空表面。
        sampleTokens: afterSettlement?.totalTokens ?? liveMeasurement?.totalTokens ?? null,
        tokens: {
          available: tokens.available,
          methods: tokens.methods,
          live: liveMeasurement,
          afterSettlement,
        },
        turns: {
          requested: started.length,
          settled: settledTurns,
          timedOut: started.length - settledTurns,
          stopReasons,
        },
        codeReview,
        cleanup: {
          disposalsAttempted: started.length,
          disposed,
          disposeFailures,
          note: 'durable 会话日志保留（rc.2 没有删除会话 API）',
        },
      },
    )
  }

  return {
    /** probe=session-create */
    async sessionCreate(caller) {
      try {
        return await createNodeSession(caller)
      } catch (error) {
        return fail('create-failed', messageOf(error))
      }
    },

    /** probe=session-chat */
    async sessionChat(caller, args) {
      const sessionId = typeof args?.sessionId === 'string' ? args.sessionId.trim() : ''
      if (sessionId === '') return fail('invalid-arguments', 'sessionId 必填')
      const text = typeof args?.text === 'string' && args.text.trim() !== '' ? args.text.trim() : FOLLOWUP_TEXT
      try {
        return await followup(caller, sessionId, text)
      } catch (error) {
        return fail('followup-failed', messageOf(error))
      }
    },

    /**
     * probe=session-resume
     *
     * 记录 resume 的真实签名与实际前置条件；不重启宿主时它测不到「跨进程冷启动」，
     * 只能测「已释放 → 进程内重新 resume」（agent 结算后 live registry 里没有它）。
     * continuable 子会话的官方冷路径是 subagents.sendMessage（manager.restoreTarget），
     * 不是裸 agents.resume（session-controller 会以 ApiSessionSubagentOwnership 拒绝
     * 直接接管 subagent session），所以这里只把裸 resume 的行为当作证据记录。
     */
    async sessionResume(caller, args) {
      const sessionId = typeof args?.sessionId === 'string' ? args.sessionId.trim() : ''
      if (sessionId === '') return fail('invalid-arguments', 'sessionId 必填')
      const agents = ctx.get('agents')
      if (agents === undefined || typeof agents.resume !== 'function') {
        return fail('no-agents', 'agents 服务不可用（或没有 resume）')
      }
      const before = await sessionFacts(ctx, sessionId)
      if (before.source === 'persisted' && before.available === false) {
        return fail('session-unavailable', `节点会话不可读：${before.reason ?? before.code ?? 'unknown'}`, { session: before })
      }
      const wasLive = before.source === 'live-agent' && before.live === true

      let raw
      let handle
      try {
        // rc.2 真实字段是 resumeSessionId；返回 AgentHandle { agent, dispose() }。
        handle = await agents.resume({ resumeSessionId: sessionId })
        raw = {
          ok: true,
          handleKeys: Object.keys(handle ?? {}),
          agentIdMatches: handle?.agent?.id === sessionId,
          liveAfterResume: agents.get(sessionId) !== undefined,
        }
      } catch (error) {
        raw = { ok: false, code: codeOf(error), message: messageOf(error) }
      } finally {
        if (handle !== undefined) {
          try {
            await handle.dispose()
          } catch (error) {
            raw = { ...raw, disposeError: messageOf(error) }
          }
        }
      }

      return ok(
        wasLive
          ? '节点会话当前 live：裸 resume 与 registry 冲突（预期），冷恢复需重启宿主后验证'
          : '节点会话已释放：已记录裸 agents.resume 的行为；官方冷路径为 subagents.sendMessage',
        {
          sessionId,
          wasLive,
          // 已知前置条件（供控制方重启后验证）：持久化日志可读 + 子会话创建祖先链可解析
          // （resolveCreationAncestry 要求树上 root 仍 live），root 会话重开后即可投递。
          preconditions: [
            'sessionPersistence 可用（子会话日志已落盘）',
            '子会话所属 subagent tree 的 root agent 在重启后已被重新打开/恢复',
            '容量未满（restore 也占 maxActiveSubagents 槽位）',
          ],
          restartVerification: 'pending-controller-restart',
          supportedColdPath: 'subagents.sendMessage(caller, sessionId, content, { signal })',
          rawResume: raw,
          session: await sessionFacts(ctx, sessionId),
          listed: await listedInSessionList(ctx, sessionId),
        },
      )
    },

    /**
     * probe=sandbox（P0-4 沙箱继承 + 环境变量白名单）：
     * 失败一律静态化（`sandbox-probe-failed`），不回显异常文本/路径。
     */
    async sandbox(caller) {
      try {
        return await sandboxProbe(caller)
      } catch {
        return fail('sandbox-probe-failed', '沙箱探针执行失败（已静态化，不回显异常文本）')
      }
    },

    /**
     * probe=capacity（P0-5 容量 / TokenMeter / code-review 干扰）：
     * 失败一律静态化（`capacity-probe-failed`），只回错误码与脱敏文本。
     */
    async capacity(caller, args) {
      try {
        return await capacityProbe(caller, args)
      } catch (error) {
        return fail('capacity-probe-failed', '容量探针执行失败', {
          code: codeOf(error),
          message: sanitizeErrorText(messageOf(error)),
        })
      }
    },
  }
}
