/**
 * Worker 全局工具白名单的宿主侧执行器（token 压缩 P2）。
 *
 * 覆盖：agent/created 只处理 worker preset 会话、按 cwd 找回项目（含隔离副本）、
 * 能力组/模式生效、restrict 抛错时降级不阻断、热重载补扫 live agent。
 * 真实 restrict 语义（限制作用到 ancestor scope、scope 自身注册豁免）由 DSH tools
 * 服务保证，这里只验「我们对谁、用什么 deny 过滤器、在什么时机下发」。
 * 注意：过滤器必须是 deny（只 deny 全局工具），用 allow 会把 preset 自带的
 * bash/fs 工具（ancestor scope）一起 mask——真机踩过这个坑。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createWorkerToolGuard } from '../src/host/worker-tool-guard.js'

const GLOBAL_TOOLS = ['orch_submit_result', 'orch_status', 'chrome_tabs', 'chrome_read', 'cua', 'wx_mp_act', 'mr_status']

function fakeStore(projects = [], nodesByProject = {}) {
  return {
    listProjects: () => projects,
    listNodes: (projectId) => nodesByProject[projectId] ?? [],
  }
}

function fakeTools(names = GLOBAL_TOOLS) {
  return { definitions: () => names.map((name) => ({ name })) }
}

/** 有 agent 形状的假对象：记录 restrict 调用。 */
function fakeAgent(options = {}) {
  const preset = 'preset' in options ? options.preset : 'orchestrator-worker'
  const cwd = options.cwd ?? '/tmp/proj'
  const id = options.id ?? 'child-1'
  const failRestrict = options.failRestrict === true
  const restrictions = []
  const agent = {
    id,
    session: { header: { agentPreset: preset, cwd } },
    ctx: {
      tools: {
        restrict(filter) {
          if (failRestrict) throw new Error('unknown global tool')
          restrictions.push(filter)
          return () => {}
        },
      },
    },
  }
  return { agent, restrictions }
}

test('worker session（default）= 只放行 claim 工具', () => {
  const { agent, restrictions } = fakeAgent()
  const guard = createWorkerToolGuard({ store: fakeStore(), tools: fakeTools() })
  assert.equal(guard.handleAgentCreated({ agent }), true)
  assert.deepEqual(restrictions, [{ deny: ['chrome_read', 'chrome_tabs', 'cua', 'mr_status', 'orch_status', 'wx_mp_act'] }])
})

test('非 worker preset / 缺 header 的 agent 一律不动', () => {
  const guard = createWorkerToolGuard({ store: fakeStore(), tools: fakeTools() })
  for (const preset of ['liyu', 'standard', 'code-review', undefined]) {
    const { agent, restrictions } = fakeAgent({ preset })
    assert.equal(guard.handleAgentCreated({ agent }), false)
    assert.deepEqual(restrictions, [])
  }
  assert.equal(guard.handleAgentCreated(undefined), false)
  assert.equal(guard.handleAgentCreated({}), false)
})

test('按 session cwd 找项目（隔离副本也算项目内），能力组工具不再被 deny', () => {
  const projects = [{ id: 'p1', cwd: '/tmp/proj', settings: { workerTools: { groups: ['browser', 'gui'] } } }]
  const cwd = '/tmp/proj/.orchestrator/iso/t1-attempt-2'
  const { agent, restrictions } = fakeAgent({ cwd })
  const guard = createWorkerToolGuard({ store: fakeStore(projects), tools: fakeTools() })
  assert.equal(guard.handleAgentCreated({ agent }), true)
  assert.deepEqual(restrictions, [{ deny: ['mr_status', 'orch_status', 'wx_mp_act'] }])
})

test('多个项目根按最长匹配；项目 mode=inherit 时不下发', () => {
  const projects = [
    { id: 'outer', cwd: '/tmp', settings: { workerTools: { mode: 'inherit' } } },
    { id: 'inner', cwd: '/tmp/proj', settings: { workerTools: { allow: ['mr_status'] } } },
  ]
  const inner = fakeAgent({ cwd: '/tmp/proj/src' })
  const guard = createWorkerToolGuard({ store: fakeStore(projects), tools: fakeTools() })
  assert.equal(guard.handleAgentCreated({ agent: inner.agent }), true)
  assert.deepEqual(inner.restrictions, [{ deny: ['chrome_read', 'chrome_tabs', 'cua', 'orch_status', 'wx_mp_act'] }])

  const inheritProj = [{ id: 'p2', cwd: '/tmp/other', settings: { workerTools: { mode: 'inherit' } } }]
  const inheritAgent = fakeAgent({ cwd: '/tmp/other/src' })
  const inheritGuard = createWorkerToolGuard({ store: fakeStore(inheritProj), tools: fakeTools() })
  assert.equal(inheritGuard.handleAgentCreated({ agent: inheritAgent.agent }), false)
  assert.deepEqual(inheritAgent.restrictions, [])
})

test('restrict 抛错 / 工具清单不可用时降级为不收窄，不阻断执行', () => {
  const errors = []
  const failing = fakeAgent({ failRestrict: true })
  const guard = createWorkerToolGuard({
    store: fakeStore(),
    tools: fakeTools(),
    onError: (error) => errors.push(error.message),
  })
  assert.equal(guard.handleAgentCreated({ agent: failing.agent }), false)
  assert.deepEqual(errors, ['unknown global tool'])

  const brokenTools = { definitions() { throw new Error('tools unavailable') } }
  const { agent, restrictions } = fakeAgent()
  const degraded = createWorkerToolGuard({ store: fakeStore(), tools: brokenTools, onError: (error) => errors.push(error.message) })
  assert.equal(degraded.handleAgentCreated({ agent }), false)
  assert.deepEqual(restrictions, [])
  assert.ok(errors.includes('tools unavailable'))
})

test('applyLiveAgents（插件晚装载/热重载）只补扫 worker agent', () => {
  const worker = fakeAgent()
  const other = fakeAgent({ preset: 'liyu' })
  const guard = createWorkerToolGuard({ store: fakeStore(), tools: fakeTools() })
  const agents = { list: () => [worker.agent, other.agent] }
  assert.equal(guard.applyLiveAgents(agents), 1)
  assert.deepEqual(worker.restrictions, [{ deny: ['chrome_read', 'chrome_tabs', 'cua', 'mr_status', 'orch_status', 'wx_mp_act'] }])
  assert.deepEqual(other.restrictions, [])
  assert.equal(guard.applyLiveAgents({}), 0)
  assert.equal(guard.applyLiveAgents(undefined), 0)
})

test('planner preset：只保留 orch_* 全局工具，cua/chrome/wx/mr 全部 deny', () => {
  const { agent, restrictions } = fakeAgent({ preset: 'orchestrator-planner' })
  const guard = createWorkerToolGuard({ store: fakeStore(), tools: fakeTools() })
  assert.equal(guard.handleAgentCreated({ agent }), true)
  assert.deepEqual(restrictions, [{ deny: ['chrome_read', 'chrome_tabs', 'cua', 'mr_status', 'wx_mp_act'] }])
})

test('reviewer preset：全局工具全部 deny（审批/评审只用 preset 的只读工具）', () => {
  const { agent, restrictions } = fakeAgent({ preset: 'orchestrator-reviewer' })
  const guard = createWorkerToolGuard({ store: fakeStore(), tools: fakeTools() })
  assert.equal(guard.handleAgentCreated({ agent }), true)
  assert.deepEqual(restrictions, [{
    deny: ['chrome_read', 'chrome_tabs', 'cua', 'mr_status', 'orch_status', 'orch_submit_result', 'wx_mp_act'],
  }])
})

test('preset 回退的 planner（继承父 preset）也能按 plannerSessionId 识别并收窄', () => {
  const projects = [{ id: 'p1', cwd: '/tmp/proj', plannerSessionId: 'planner-1' }]
  const { agent, restrictions } = fakeAgent({ id: 'planner-1', preset: 'liyu' })
  const guard = createWorkerToolGuard({ store: fakeStore(projects), tools: fakeTools() })
  assert.equal(guard.handleAgentCreated({ agent }), true)
  assert.deepEqual(restrictions, [{ deny: ['chrome_read', 'chrome_tabs', 'cua', 'mr_status', 'wx_mp_act'] }])
})

test('视觉项目自动放行 browser 组：page 类节点命中时 chrome_* 不再 deny', () => {
  const projects = [{ id: 'p1', cwd: '/tmp/proj' }]
  const nodes = { p1: [{ cat: 'page', name: '登录页', acceptance: ['浏览器 file:// 打开可见登录界面'] }, { cat: 'task', name: '接口' }] }
  const { agent, restrictions } = fakeAgent()
  const guard = createWorkerToolGuard({ store: fakeStore(projects, nodes), tools: fakeTools() })
  assert.equal(guard.handleAgentCreated({ agent }), true)
  // claim + browser 组保留；其余全局工具照旧 deny。
  assert.deepEqual(restrictions, [{ deny: ['cua', 'mr_status', 'orch_status', 'wx_mp_act'] }])
})

test('显式 workerTools.groups=[] 时关闭自动放行；非视觉项目也不放行', () => {
  const explicit = [{ id: 'p1', cwd: '/tmp/proj', settings: { workerTools: { groups: [] } } }]
  const nodes = { p1: [{ cat: 'page', name: '登录页', acceptance: ['浏览器 file:// 打开可见登录界面'] }] }
  const first = fakeAgent()
  const guard = createWorkerToolGuard({ store: fakeStore(explicit, nodes), tools: fakeTools() })
  assert.equal(guard.handleAgentCreated({ agent: first.agent }), true)
  assert.deepEqual(first.restrictions, [{ deny: ['chrome_read', 'chrome_tabs', 'cua', 'mr_status', 'orch_status', 'wx_mp_act'] }])

  const plain = [{ id: 'p2', cwd: '/tmp/proj2' }]
  const plainNodes = { p2: [{ cat: 'task', name: '接口实现', acceptance: ['接口可用'] }] }
  const second = fakeAgent({ cwd: '/tmp/proj2' })
  const guard2 = createWorkerToolGuard({ store: fakeStore(plain, plainNodes), tools: fakeTools() })
  assert.equal(guard2.handleAgentCreated({ agent: second.agent }), true)
  assert.deepEqual(second.restrictions, [{ deny: ['chrome_read', 'chrome_tabs', 'cua', 'mr_status', 'orch_status', 'wx_mp_act'] }])
})
