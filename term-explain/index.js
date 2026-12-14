/**
 * term-explain host half — 「AI 名词解释」的解释后端。
 *
 * 浏览器半边只在右键划词时调用本文件注册的同源路由；真正干活的是**当前会话自己的
 * live agent 派生出的一个 subagent**：
 *
 *   POST /api/term-explain { sessionId, term, sentence, context, locale }
 *     → ctx.agents.get(sessionId)                    取会话的 live Agent 作 parent
 *     → ctx.subagents.startActivation({provider:'spawn', delivery:'caller', outputSchema})
 *     → await activation.result.structured           结构化释义
 *     → { ok: true, item }
 *
 * 为什么用 subagent 而不是直接调模型：解释要能看上下文、要结构化、失败不能污染主对话流。
 * `delivery: 'caller'` 让结果只回到这里，不往父会话发完成通知；父会话只会多一条
 * `subagent/catalog` 记录（不进对话流）。
 *
 * 服务全部按需 `ctx.get()`：本插件在 web 组合里只硬依赖 webServer，其余缺失时路由返回
 * 明确的错误码，而不是让整行插件加载失败。
 * @module @liyuera/dsh-term-explain
 */

/** Host plugin name. */
export const name = 'term-explain'

/** 只有 web 组合才有这条路由；没有 webServer 的组合里本插件保持 inert。 */
export const inject = ['webServer']

/** 浏览器半边调用的同源路由。 */
const ROUTE = '/api/term-explain'

/** 一次解释的最长等待时间；超时按 504 返回，不拖住浏览器请求。 */
const TIMEOUT_MS = 180_000

/** 术语长度上限（客户端也会截断，这里再挡一次）。 */
const MAX_TERM = 200
/** 所在句子长度上限。 */
const MAX_SENTENCE = 600
/** 上下文长度上限。 */
const MAX_CONTEXT = 6000

/** subagent 的结构化输出契约（`structured` 就是按它校验后的值）。 */
const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['term', 'kind', 'definition', 'explanation', 'context'],
  properties: {
    term: { type: 'string', description: '被解释的术语原文' },
    kind: {
      type: 'string',
      enum: ['concept', 'acronym', 'code', 'product', 'person', 'other'],
      description: '术语类别',
    },
    definition: { type: 'string', description: '一句话定义，不超过 60 字' },
    explanation: { type: 'string', description: '结合上下文的 3–6 句展开说明' },
    context: { type: 'string', description: '它在本段对话里的角色，不超过 80 字' },
    aliases: {
      type: 'array',
      items: { type: 'string' },
      description: '同义写法／缩写全称，便于高亮命中',
    },
  },
}

/**
 * 拼给子代理的任务文本。子代理有自己的系统提示与工具，这里只给任务与证据。
 * @param {string} term - 被选中的术语。
 * @param {string} sentence - 术语所在的句子。
 * @param {string} context - 所在消息的正文。
 * @param {string} locale - 客户端语言（`zh` 或其它）。
 * @returns {string} 用户消息正文。
 */
function buildPrompt(term, sentence, context, locale) {
  const chinese = locale !== 'en'
  const sections = [
    '你在为一个正在看对话的用户解释一个术语。',
    '',
    `【术语】${term}`,
    sentence === '' ? '' : `【所在句子】${sentence}`,
    context === '' ? '' : `【所在消息全文】\n${context}`,
    '',
    '要求：',
    '1. 先判断这个术语在**本段上下文**里具体指什么，再解释；不要写成词典条目，也不要罗列所有义项。',
    '2. definition 一句话说清它是什么。',
    '3. explanation 展开 3–6 句：它在本对话中起什么作用、和前后文什么关系；上下文不足时说明你的推断依据。',
    '4. context 写它在本段对话里的角色。',
    '5. 术语若是代码标识符，按它在代码里的职责解释，不要按自然语言猜。',
    chinese ? '6. 用简体中文回答。' : '6. Answer in English.',
    '7. 只输出结构化结果，不要寒暄。',
  ]
  return sections.filter(line => line !== null).join('\n')
}

/**
 * 把请求体读成 JSON；空体或坏 JSON 返回 undefined，由调用方按 400 处理。
 * @param {import('node:http').IncomingMessage} req - 请求。
 * @returns {Promise<unknown>} 解析结果。
 */
async function readJsonBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf-8').trim()
  if (raw === '') return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

/**
 * 写一条 JSON 响应。
 * @param {import('node:http').ServerResponse} res - 响应。
 * @param {number} status - HTTP 状态码。
 * @param {unknown} value - 响应体。
 */
function writeJson(res, status, value) {
  if (res.writableEnded) return
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}

/**
 * 把子代理结果收敛成客户端要的形状。
 *
 * 优先用 `structured`（outputSchema 已校验）；子代理没按契约收尾时退回到它最后一条
 * 助手文本，只有 `completed` 的文本兜底才算可用——否则报告失败而不是给半句话。
 * @param {import('@deepseek-ai/dsh-subagent').SubagentResult} result - 子代理结果。
 * @param {string} term - 原术语，用于兜底。
 * @returns {object | null} 归一化后的释义，或 null。
 */
function normalizeResult(result, term) {
  const structured = result?.structured
  if (structured !== null && typeof structured === 'object') {
    const definition = typeof structured.definition === 'string' ? structured.definition.trim() : ''
    if (definition !== '') {
      return {
        term: typeof structured.term === 'string' && structured.term.trim() !== '' ? structured.term.trim() : term,
        kind: typeof structured.kind === 'string' ? structured.kind : 'other',
        definition,
        explanation: typeof structured.explanation === 'string' ? structured.explanation.trim() : '',
        context: typeof structured.context === 'string' ? structured.context.trim() : '',
        aliases: Array.isArray(structured.aliases)
          ? structured.aliases.filter(alias => typeof alias === 'string' && alias.trim() !== '')
          : [],
      }
    }
  }
  if (result?.stopReason !== 'completed') return null
  const text = (Array.isArray(result.output) ? result.output : [])
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text')
    .map(block => block.text)
    .join('\n')
    .trim()
  if (text === '') return null
  return { term, kind: 'other', definition: text.slice(0, 80), explanation: text, context: '', aliases: [] }
}

/**
 * 挂上同源路由。解释是懒加载的：每次请求才去拿 agents/subagents，避免组合里服务顺序
 * 差异让插件整行加载失败。
 * @param {import('@deepseek-ai/cordis').Context} ctx - host 上下文（至少含 webServer）。
 */
export function apply(ctx) {
  const webServer = ctx.get('webServer')
  if (webServer === undefined) return

  /**
   * 处理一次解释请求。
   * @param {import('node:http').IncomingMessage} req - 请求。
   * @param {import('node:http').ServerResponse} res - 响应。
   */
  async function handleExplain(req, res) {
    if (req.method !== 'POST') {
      writeJson(res, 405, { ok: false, error: 'method-not-allowed' })
      return
    }
    const body = await readJsonBody(req)
    if (body === null || typeof body !== 'object') {
      writeJson(res, 400, { ok: false, error: 'invalid-body' })
      return
    }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
    const term = typeof body.term === 'string' ? body.term.trim().slice(0, MAX_TERM) : ''
    if (sessionId === '' || term === '') {
      writeJson(res, 400, { ok: false, error: 'invalid-body' })
      return
    }
    const sentence = typeof body.sentence === 'string' ? body.sentence.trim().slice(0, MAX_SENTENCE) : ''
    const context = typeof body.context === 'string' ? body.context.trim().slice(0, MAX_CONTEXT) : ''
    const locale = typeof body.locale === 'string' ? body.locale : 'zh'

    const agents = ctx.get('agents')
    const subagents = ctx.get('subagents')
    if (agents === undefined || subagents === undefined) {
      writeJson(res, 503, { ok: false, error: 'services-unavailable' })
      return
    }
    const parent = agents.get(sessionId)
    if (parent === undefined) {
      writeJson(res, 409, { ok: false, error: 'session-not-running' })
      return
    }
    if (subagents.getProvider('spawn') === undefined) {
      writeJson(res, 503, { ok: false, error: 'provider-unavailable' })
      return
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    let settled = false
    res.on('close', () => {
      if (!settled) controller.abort()
    })

    let activation
    try {
      activation = await subagents.startActivation({
        provider: 'spawn',
        label: `term-explain: ${term.slice(0, 40)}`,
        prompt: [{ type: 'text', text: buildPrompt(term, sentence, context, locale) }],
        parent,
        signal: controller.signal,
        delivery: 'caller',
        outputSchema: OUTPUT_SCHEMA,
      })
      const result = await activation.result
      const item = normalizeResult(result, term)
      if (item === null) {
        writeJson(res, 502, {
          ok: false,
          error: 'unusable-result',
          detail: typeof result?.diagnostic === 'string' ? result.diagnostic : String(result?.stopReason ?? ''),
        })
        return
      }
      writeJson(res, 200, { ok: true, item })
    } catch (error) {
      const aborted = controller.signal.aborted
      writeJson(res, aborted ? 504 : 500, {
        ok: false,
        error: aborted ? 'timeout' : 'explain-failed',
        detail: error instanceof Error ? error.message : String(error),
      })
    } finally {
      settled = true
      clearTimeout(timer)
      if (activation !== undefined) {
        try {
          await activation.dispose()
        } catch {
          // 释放失败不影响已经发出的响应。
        }
      }
    }
  }

  ctx.effect(() => webServer.register({ kind: 'exact', path: ROUTE, handler: handleExplain }), 'term-explain: route')
}
