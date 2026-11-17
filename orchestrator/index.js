/**
 * 编排台 host 半边。
 *
 * P0 Task 1 做 bundle 装配；Task 2 加**临时**探针工具 `orch_p0_probe`（D1：建会话 /
 * 二次 followup / 冷恢复）；Task 3 加**临时** dev 路由（D2：编排台面板内嵌子会话，
 * 浏览器经本机 HTTP 把「发消息 / 中止」交给 Task 2 探针执行——client 半边不能直接
 * 调 agent.followup，理由见 `spike/routes.js` 头注释与 findings）。
 * 探针与路由都不做调度/存储，P1 换正式画布 + `connection.fetch` 时整体删除。
 */
import { createProbes } from './spike/probes.js'
import { registerDevRoutes } from './spike/routes.js'

export const name = 'orchestrator'
export const inject = ['tools', 'connection', 'agents', 'subagents']

/** 普通注册定义不走宿主的参数预校验（同 mr-loop/src/host/tools.js），所以 unknown 参数要在这里真实拒绝。 */
const objectSchema = (properties, required = []) => ({
  type: 'object',
  properties,
  ...(required.length === 0 ? {} : { required }),
  additionalProperties: false,
})

const unknownArgument = (parameters, args) => {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return null
  const allowed = new Set(Object.keys(parameters?.properties ?? {}))
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) return key
  }
  return null
}

const text = (value) => [{
  type: 'text',
  text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
}]

export function apply(ctx) {
  ctx.logger?.info?.('[orchestrator] P0 spike host loaded')

  const probes = createProbes(ctx)

  const probe = {
    name: 'orch_p0_probe',
    description: '编排台 P0 探针（临时工具）：验证节点会话创建 / 二次 followup / 冷恢复。参数 probe=session-create|session-chat|session-resume。',
    parameters: objectSchema({
      probe: {
        type: 'string',
        enum: ['session-create', 'session-chat', 'session-resume'],
        description: '探针类型：session-create 建 continuable 子会话；session-chat 二次 followup；session-resume 冷恢复取证',
      },
      sessionId: { type: 'string', description: 'session-chat / session-resume 必填：session-create 返回的 sessionId' },
      text: { type: 'string', description: '可选：followup 文本（默认「第二轮：请回复 STILL-ALIVE」）' },
    }, ['probe']),
    output: { schema: {}, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const unknown = unknownArgument(probe.parameters, args)
      if (unknown !== null) return { ok: false, code: 'invalid-arguments', message: `未知参数：${unknown}` }
      const caller = exec?.agent
      if (caller === undefined || caller === null) {
        return { ok: false, code: 'no-agent', message: '探针必须在会话内调用' }
      }
      if (args?.probe === 'session-create') return probes.sessionCreate(caller)
      if (args?.probe === 'session-chat') return probes.sessionChat(caller, args)
      if (args?.probe === 'session-resume') return probes.sessionResume(caller, args)
      return { ok: false, code: 'invalid-arguments', message: `未知 probe：${String(args?.probe)}` }
    },
  }

  ctx.tools.register(probe)

  // P0 临时 dev 路由（D2）：只在本机 spike 用；P1 换成 connection.fetch + 鉴权。
  // registerDevRoutes 自己处理「webServer 不可用」与「部分注册失败」，不会把 apply
  // 拖挂；ctx.effect 负责在插件卸载时把路由摘掉（fiber 重载不残留）。
  ctx.effect(() => registerDevRoutes(ctx, probes), 'orchestrator: p0 dev routes')
}
