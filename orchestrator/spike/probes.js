/**
 * P0 host 探针：只验证「节点会话」生命周期（建、二次 followup、冷恢复），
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
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ok = (message, data) => ({ ok: true, message, ...(data === undefined ? {} : { data }) })
const fail = (code, message, data) => ({ ok: false, code, message, ...(data === undefined ? {} : { data }) })

/** 首轮提示：只要一句回复，避免子会话做任何动作/调用工具。 */
const CREATE_PROMPT = '这是编排台 P0 探针会话。请只回复 OK，不要调用任何工具。'
const FOLLOWUP_TEXT = '第二轮：请回复 STILL-ALIVE'

const TMP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '.tmp')
const ID_FILE = join(TMP_DIR, 'p0-session-id.txt')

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
function factsFromEvents(events) {
  const list = Array.isArray(events) ? events : []
  const turnStarts = list.filter(event => event?.type === 'turn/start')
  const turnEnds = list.filter(event => event?.type === 'turn/end')
  let lastAssistantText = ''
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const event = list[index]
    if (event?.type !== 'assistant/message') continue
    lastAssistantText = textOf(event?.data?.message?.content).slice(0, 200)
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
function liveFacts(agent) {
  if (agent === undefined || agent === null) return { live: false }
  const session = agent.session
  const facts = factsFromEvents(ownEventsOf(session))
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
async function observeSessionFacts(ctx, sessionId, timeoutMs = 20_000) {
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
      ...factsFromEvents(own),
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

/** 采集会话事实：能拿到 live agent 就用它，否则（冷会话）读持久化。 */
async function sessionFacts(ctx, sessionId) {
  const agents = ctx.get('agents')
  const live = liveFacts(agents?.get?.(sessionId))
  if (live.live) return { source: 'live-agent', ...live }
  return { source: 'persisted', ...(await observeSessionFacts(ctx, sessionId)) }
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
  }
}
