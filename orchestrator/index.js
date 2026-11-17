/**
 * 编排台 host 半边。
 *
 * P0 Task 1 做 bundle 装配；Task 2 加**临时**探针工具 `orch_p0_probe`（D1：建会话 /
 * 二次 followup / 冷恢复）；Task 3 加**临时** dev 路由（D2：编排台面板内嵌子会话，
 * 浏览器经本机 HTTP 把「发消息 / 中止」交给 Task 2 探针执行——client 半边不能直接
 * 调 agent.followup，理由见 `spike/routes.js` 头注释与 findings）。
 * 探针与路由都不做调度/存储，P1 换正式画布 + `connection.fetch` 时整体删除。
 *
 * P0-3 另加 `spike/channel.js`：注册官方 `connection.fetch` ping 与自建 webServer
 * ping 各一条（只读对照），用来实测两条通道的鉴权边界；同样在 P1 删除。
 *
 * P0-4 在 `spike/probes.js` 增加 `probe:'sandbox'`：验证子会话的沙箱模式继承与
 * 环境变量白名单（写靶只有临时隔离仓库 + 两个专用探针文件，P1 删除）。
 *
 * P0-5 在 `spike/probes.js` 增加 `probe:'capacity'`：并发建 count 个子会话测
 * `maxActiveSubagents`，读 `tokenMeter.measure`（字段/样例，不含会话 id），并观测
 * code-review 是否会自动审查节点会话（P1 删除）。
 */
import { createProbes } from './spike/probes.js'
import { registerDevRoutes } from './spike/routes.js'
import { probeConnectionDispatch, registerChannelProbe } from './spike/channel.js'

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
    description: '编排台 P0 探针（临时工具）：验证节点会话创建 / 二次 followup / 冷恢复 / 沙箱继承与环境白名单 / 容量与成本。参数 probe=session-create|session-chat|session-resume|channel-dispatch|sandbox|capacity。',
    parameters: objectSchema({
      probe: {
        type: 'string',
        enum: ['session-create', 'session-chat', 'session-resume', 'channel-dispatch', 'sandbox', 'capacity'],
        description: '探针类型：session-create 建 continuable 子会话；session-chat 二次 followup；session-resume 冷恢复取证；channel-dispatch P0-3 进程内自证 /api/orchestrator/ping 已注册（不经 HTTP）；sandbox P0-4 子会话沙箱继承 + 环境变量白名单（隔离仓库取证，含一次显式 workspace-write override）；capacity P0-5 并发容量 / TokenMeter / code-review 干扰观测（只建子会话，不写文件）',
      },
      sessionId: { type: 'string', description: 'session-chat / session-resume 必填：session-create 返回的 sessionId' },
      text: { type: 'string', description: '可选：followup 文本（默认「第二轮：请回复 STILL-ALIVE」）' },
      count: { type: 'integer', minimum: 1, maximum: 32, description: 'capacity 可选：并发创建的子会话数（默认 4，上限 32）' },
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
      // P0-3：进程内用官方共享 fetch handler 以 owner peer 派发一次 exact route，
      // 证明路由真的注册成功（curl 401 只证明鉴权在派发之前，不证明路由存在）。
      if (args?.probe === 'channel-dispatch') return probeConnectionDispatch(ctx)
      // P0-4：子会话沙箱继承 + env 白名单（写靶只有临时仓库/两个专用探针文件）。
      if (args?.probe === 'sandbox') return probes.sandbox(caller)
      // P0-5：并发容量 / TokenMeter / code-review 干扰（只建子会话，不写文件）。
      if (args?.probe === 'capacity') return probes.capacity(caller, args)
      return { ok: false, code: 'invalid-arguments', message: `未知 probe：${String(args?.probe)}` }
    },
  }

  ctx.tools.register(probe)

  // P0 临时 dev 路由（D2）：只在本机 spike 用；P1 换成 connection.fetch + 鉴权。
  // registerDevRoutes 自己处理「webServer 不可用」与「部分注册失败」，不会把 apply
  // 拖挂；ctx.effect 负责在插件卸载时把路由摘掉（fiber 重载不残留）。
  ctx.effect(() => registerDevRoutes(ctx, probes), 'orchestrator: p0 dev routes')

  // P0-3 通道鉴权对照探针：A=官方 connection.fetch（/api/orchestrator/ping，只有认证
  // owner peer 能到）；B=自建 webServer（/orchestrator-p0/ping，无 carrier 鉴权）。
  // registerChannelProbe 内部已 catch 单条注册失败（只 warn），不拖挂 apply；
  // ctx.effect 负责 fiber 重载时把两条路由都摘掉。
  ctx.effect(() => registerChannelProbe(ctx), 'orchestrator: p0-3 channel probe')
}
