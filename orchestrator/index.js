/**
 * 编排台 host 半边。
 *
 * P0 Task 1 只做 bundle 装配；Task 2 加一个**临时**探针工具 `orch_p0_probe`，
 * 用来验证 D1 的关键证据：节点会话能建、能二次 followup、能冷恢复，以及会话列表可见性。
 * 探针不做任何调度/存储，正式画布与路由按计划在后续 task 实现。
 */
import { createProbes } from './spike/probes.js'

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
}
