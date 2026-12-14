import test from 'node:test'
import assert from 'node:assert/strict'
import { createNodeSessionService } from '../src/host/sessions.js'

const NODE = {
  id: 'node1',
  projectId: 'p1',
  kind: 'feature',
  name: 'x',
  chatSessionId: null,
  chatParentSessionId: null,
  chatSandboxPinned: null,
}

/** 异步 store 契约（Task 2）：getNode 同步、setNodeChat 返回 Promise；未传字段保留旧值。 */
function fakeStore(seed = [], project = null) {
  const nodes = new Map(seed.map((node) => [`${node.projectId}/${node.id}`, { ...node }]))
  return {
    nodes,
    getNode(projectId, nodeId) { return nodes.get(`${projectId}/${nodeId}`) },
    getProject(projectId) { return project !== null && project.id === projectId ? project : undefined },
    async setNodeChat(projectId, nodeId, chat) {
      const key = `${projectId}/${nodeId}`
      const node = nodes.get(key)
      if (node === undefined) return { ok: false, code: 'unknown-node', message: '节点不存在' }
      const next = { ...node }
      if (chat.chatSessionId !== undefined) next.chatSessionId = chat.chatSessionId ?? null
      if (chat.chatParentSessionId !== undefined) next.chatParentSessionId = chat.chatParentSessionId ?? null
      if (chat.chatSandboxPinned !== undefined) next.chatSandboxPinned = chat.chatSandboxPinned
      nodes.set(key, next)
      return { ok: true, node: next }
    },
  }
}

/**
 * fake subagents：`startActivation` 同步返回 activation（真实实现也是 await 一个
 * 已 publish 的 child），`result` 由测试控制何时 settle / reject——这是断言
 * 「pin 在 await result 之前」与「result 拒绝 → dispose」的关键。
 */
function fakeSubagents({ reject = false, code, omitChildId = false } = {}) {
  const created = []
  const disposed = []
  let settleResult
  let rejectResultFn
  const result = new Promise((resolve, reject) => {
    settleResult = resolve
    rejectResultFn = reject
  })
  // 测试若从不 settle，不让 Node 报 unhandled rejection（服务端仍能 await 到拒绝）。
  result.catch(() => {})
  return {
    created,
    disposed,
    settle(value = { settled: true, stopReason: 'completed', output: 'READY' }) { settleResult(value) },
    failResult(error = Object.assign(new Error('first turn failed'), { code: 'PROVIDER_ERROR' })) { rejectResultFn(error) },
    startActivation(spec) {
      if (reject) {
        const error = new Error(`activation failed: ${String(code)}`)
        if (code !== undefined) error.code = code
        return Promise.reject(error)
      }
      created.push(spec)
      const activation = {
        result,
        dispose: async () => { disposed.push('dispose') },
        messageId: 'm1',
      }
      if (!omitChildId) activation.childId = `child-${created.length}`
      return Promise.resolve(activation)
    },
  }
}

const driver = {
  id: 'driver-1',
  session: { header: { cwd: '/tmp/demo' }, append() {} },
  ctx: { tools: { restrict() {} } },
}

/** 子会话 live 时的 append 靶；events 记录 append 发生的时间点。 */
function fakeChild(id, events) {
  return {
    id,
    session: {
      header: { cwd: '/tmp/demo', parentSession: 'driver-1' },
      append(type, value) { events.push({ at: 'append', type, value }) },
    },
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
/** 测试里把轮询延迟压到 0：不真等。 */
const fastDelay = async () => {}
const fastWait = { attempts: 3, intervalMs: 0 }

/** 默认服务：driver live，child 一查即得（不触发任何轮询等待）。 */
function makeService({ store, subagents, agents, ...rest }) {
  return createNodeSessionService({
    store,
    subagents,
    agents,
    delay: fastDelay,
    agentWait: fastWait,
    reuseAgentWait: fastWait,
    ...rest,
  })
}

test('creates a continuable child, pins sandbox before awaiting result, persists chat ids and pin state', async () => {
  const events = []
  const subagents = fakeSubagents()
  const child = fakeChild('child-1', events)
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-1' ? child : undefined) }
  const store = fakeStore([NODE])
  const service = makeService({ store, subagents, agents })

  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  // 让 startActivation / pin 的微任务先跑完：pin 必须已经发生，而 result 尚未 settle。
  await tick()
  assert.deepEqual(events, [{ at: 'append', type: 'sandbox/mode', value: { mode: 'workspace-write' } }])
  assert.equal(store.getNode('p1', 'node1').chatSessionId, null, 'result 未 settle 前不得落库')
  assert.equal(store.getNode('p1', 'node1').chatSandboxPinned, null)

  subagents.settle()
  const result = await pending
  assert.equal(result.ok, true)
  assert.deepEqual(result.data, {
    parentSessionId: 'driver-1',
    childSessionId: 'child-1',
    mode: 'continuable',
    created: true,
    sandboxPinned: true,
  })
  assert.equal(subagents.created.length, 1)

  // P0 实测的 startActivation 形状（provider/label/delivery/signal/prompt/parent）。
  const spec = subagents.created[0]
  assert.equal(spec.provider, 'spawn')
  assert.equal(typeof spec.label, 'string')
  assert.equal(spec.delivery, 'caller')
  assert.equal(spec.parent, driver)
  assert.deepEqual(spec.prompt, [{ type: 'text', text: '请只回复 READY。' }])
  assert.equal(spec.signal instanceof AbortSignal, true)
  assert.equal(spec.signal.aborted, false)

  const node = store.getNode('p1', 'node1')
  assert.equal(node.chatSessionId, 'child-1')
  assert.equal(node.chatParentSessionId, 'driver-1')
  assert.equal(node.chatSandboxPinned, true)
})

test('tokenMeter：会话服务返回 measure()，读到该会话累计 provider 用量（P7）', async () => {
  const events = []
  const subagents = fakeSubagents()
  const child = fakeChild('child-1', events)
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-1' ? child : undefined) }
  const store = fakeStore([NODE])
  const measured = []
  const tokenMeter = {
    measure(session) {
      measured.push(session)
      return {
        baseline: {
          kind: 'usage',
          tokens: 1120,
          usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 1000, cacheWriteTokens: 0, totalTokens: 1120 },
        },
        totalTokens: 1120,
      }
    },
  }
  const service = makeService({ store, subagents, agents, tokenMeter })

  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  subagents.settle()
  const result = await pending
  assert.equal(result.ok, true)
  assert.equal(typeof result.data.measure, 'function')
  assert.deepEqual(result.data.measure(), { inputTokens: 100, outputTokens: 20, cacheReadTokens: 1000, cacheWriteTokens: 0 })
  assert.equal(measured[0], child.session, 'measure 必须持创建期 Session 引用')
})

test('tokenMeter：没有 provider usage 时退回 totalTokens；没有 tokenMeter 时不给 measure', async () => {
  const events = []
  const subagents = fakeSubagents()
  const child = fakeChild('child-1', events)
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-1' ? child : undefined) }
  const store = fakeStore([NODE])
  const service = makeService({
    store,
    subagents,
    agents,
    tokenMeter: { measure: () => ({ baseline: { kind: 'estimated', tokens: 5000 }, totalTokens: 5000 }) },
  })
  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  subagents.settle()
  const result = await pending
  assert.deepEqual(result.data.measure(), { inputTokens: 5000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })

  // 没有 tokenMeter：不返回 measure（attempt 成本保持 0，不阻断执行）。
  const subagents2 = fakeSubagents()
  const child2 = fakeChild('child-2', [])
  const agents2 = { get: (id) => (id === 'driver-1' ? driver : id === 'child-2' ? child2 : undefined) }
  const plain = makeService({ store: fakeStore([NODE]), subagents: subagents2, agents: agents2 })
  const pending3 = plain.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  subagents2.settle()
  const result3 = await pending3
  assert.equal(result3.ok, true)
  assert.equal('measure' in result3.data, false)
})

test('P7 计量修复：measure 优先从 Session 日志累计真实 provider 用量（含重试替换）', async () => {
  const log = [
    { type: 'assistant/message', data: { turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000, cacheWriteTokens: 0 } } },
    // 同 turn/step 的第二次结算覆盖第一次（流替换，不是累加）
    { type: 'assistant/message', data: { turn: 2, step: 1, usage: { inputTokens: 50, outputTokens: 5, cacheReadTokens: 2000, cacheWriteTokens: 0 } } },
    // 重试：旧槽位作废后重试结算**追加**（两次调用都已计费，和宿主 tokenUsage projection 同口径）
    { type: 'llm/retry-started', data: { turn: 2, step: 1 } },
    { type: 'assistant/message', data: { turn: 2, step: 1, usage: { inputTokens: 60, outputTokens: 6, cacheReadTokens: 2100, cacheWriteTokens: 0 } } },
  ]
  const child = {
    id: 'child-1',
    session: { header: { cwd: '/tmp/demo', parentSession: 'driver-1' }, append() {}, log },
  }
  const subagents = fakeSubagents()
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-1' ? child : undefined) }
  // 不配置 tokenMeter：有日志也必须能计量。
  const service = makeService({ store: fakeStore([NODE]), subagents, agents })
  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  subagents.settle()
  const result = await pending
  assert.equal(result.ok, true)
  assert.deepEqual(result.data.measure(), { inputTokens: 210, outputTokens: 21, cacheReadTokens: 5100, cacheWriteTokens: 0 })
})

test('P7 计量修复 v2：usageTracker 按 session id 跨冷恢复累计（优先于旧 Session 引用）', async () => {
  const events = []
  const subagents = fakeSubagents()
  const child = fakeChild('child-1', events)
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-1' ? child : undefined) }
  // 模拟「旧 Session 引用读不到工作轮 usage」：创建期 session 无 log；tracker 才是真源。
  const measuredIds = []
  const usageTracker = {
    measure(sessionId) {
      measuredIds.push(sessionId)
      return sessionId === 'child-1'
        ? { inputTokens: 900, outputTokens: 90, cacheReadTokens: 4000, cacheWriteTokens: 0 }
        : undefined
    },
  }
  const service = makeService({ store: fakeStore([NODE]), subagents, agents, usageTracker })
  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  subagents.settle()
  const result = await pending
  assert.equal(result.ok, true)
  assert.deepEqual(result.data.measure(), { inputTokens: 900, outputTokens: 90, cacheReadTokens: 4000, cacheWriteTokens: 0 })
  assert.deepEqual(measuredIds, ['child-1'])
})

test('reuses a pinned session without any activation or extra polling', async () => {
  const events = []
  const subagents = fakeSubagents()
  const agents = { get: (id) => (id === 'driver-1' ? driver : undefined) }
  const store = fakeStore([{ ...NODE, chatSessionId: 'child-9', chatParentSessionId: 'driver-1', chatSandboxPinned: true }])
  const service = makeService({ store, subagents, agents })

  const result = await service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.data, {
    parentSessionId: 'driver-1',
    childSessionId: 'child-9',
    mode: 'continuable',
    created: false,
    sandboxPinned: true,
  })
  assert.equal(subagents.created.length, 0)
  assert.deepEqual(events, [])
})

test('reuse recovers an unpinned session: live child gets pinned again and the node is updated', async () => {
  const events = []
  const subagents = fakeSubagents()
  const child = fakeChild('child-9', events)
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-9' ? child : undefined) }
  const store = fakeStore([{ ...NODE, chatSessionId: 'child-9', chatParentSessionId: 'driver-1', chatSandboxPinned: false }])
  const service = makeService({ store, subagents, agents })

  const result = await service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  assert.equal(result.ok, true)
  assert.equal(result.data.created, false)
  assert.equal(result.data.sandboxPinned, true)
  assert.equal(subagents.created.length, 0)
  assert.deepEqual(events, [{ at: 'append', type: 'sandbox/mode', value: { mode: 'workspace-write' } }])
  assert.equal(store.getNode('p1', 'node1').chatSandboxPinned, true)
})

test('reuse failure is honest: false stays false, unknown stays null, no hardcoded true', async () => {
  const subagents = fakeSubagents()
  // child 已释放（正常状态：caller delivery 首轮结束后 live agent 被回收）。
  const agents = { get: (id) => (id === 'driver-1' ? driver : undefined) }

  for (const [durable, expected] of [[false, false], [null, null]]) {
    const store = fakeStore([{ ...NODE, chatSessionId: 'child-9', chatParentSessionId: 'driver-1', chatSandboxPinned: durable }])
    const service = makeService({ store, subagents, agents })
    const result = await service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
    assert.equal(result.ok, true)
    assert.equal(result.data.created, false)
    assert.equal(result.data.sandboxPinned, expected, `durable=${String(durable)}`)
    assert.equal(store.getNode('p1', 'node1').chatSandboxPinned, durable, '失败不得谎报/覆盖记录')
    assert.equal(subagents.created.length, 0)
  }
})

test('maps activation failures: capacity -> retry-later, closing/draining/persistence -> fatal, else activation-failed', async () => {
  const store = fakeStore([NODE])
  const agents = { get: (id) => (id === 'driver-1' ? driver : undefined) }
  const cases = [
    ['ACTIVATION_LIMIT_REACHED', 'retry-later'],
    ['CONTINUATION_UNAVAILABLE', 'retry-later'],
    ['ACTIVATION_CLOSING', 'fatal'],
    ['DRAINING', 'fatal'],
    ['PERSISTENCE_UNAVAILABLE', 'fatal'],
    ['PROVIDER_ERROR', 'activation-failed'],
    [undefined, 'activation-failed'],
  ]
  for (const [code, expected] of cases) {
    const subagents = fakeSubagents({ reject: true, code })
    const service = makeService({ store, subagents, agents })
    const result = await service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
    assert.equal(result.ok, false, `${String(code)} 应失败`)
    assert.equal(result.code, expected, `${String(code)} 应映射为 ${expected}`)
    assert.equal(store.getNode('p1', 'node1').chatSessionId, null, '失败不得落库')
  }
})

test('first-turn result rejection disposes the activation and persists nothing', async () => {
  const subagents = fakeSubagents()
  const child = fakeChild('child-1', [])
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-1' ? child : undefined) }
  const store = fakeStore([NODE])
  const service = makeService({ store, subagents, agents })

  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  subagents.failResult()
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.code, 'activation-failed')
  assert.deepEqual(subagents.disposed, ['dispose'])
  const node = store.getNode('p1', 'node1')
  assert.equal(node.chatSessionId, null)
  assert.equal(node.chatSandboxPinned, null)
})

test('a missing childId fails loudly instead of persisting a phantom session', async () => {
  const subagents = fakeSubagents({ omitChildId: true })
  const agents = { get: (id) => (id === 'driver-1' ? driver : undefined) }
  const store = fakeStore([NODE])
  const service = makeService({ store, subagents, agents })

  const result = await service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'activation-failed')
  assert.deepEqual(subagents.disposed, ['dispose'])
  assert.equal(store.getNode('p1', 'node1').chatSessionId, null)
  assert.equal(store.getNode('p1', 'node1').chatSandboxPinned, null)
})

test('reports sandboxPinned:false and persists false when the child never enters the live registry', async () => {
  const subagents = fakeSubagents()
  const agents = { get: (id) => (id === 'driver-1' ? driver : undefined) }
  const store = fakeStore([NODE])
  let polls = 0
  const countingAgents = { get: (id) => { if (id !== 'driver-1') polls += 1; return agents.get(id) } }
  const service = makeService({ store, subagents, agents: countingAgents })

  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  subagents.settle()
  const result = await pending
  assert.equal(result.ok, true)
  assert.equal(result.data.created, true)
  assert.equal(result.data.sandboxPinned, false)
  // 有限轮询：恰好 agentWait.attempts 次（本例 3），不是无限等。
  assert.equal(polls, fastWait.attempts)
  const node = store.getNode('p1', 'node1')
  assert.equal(node.chatSessionId, 'child-1')
  assert.equal(node.chatParentSessionId, 'driver-1')
  assert.equal(node.chatSandboxPinned, false, 'pin 失败必须 durable 记录，便于下次复用补救')
})

test('serializes concurrent opens of the same node: one activation, one shared result', async () => {
  const events = []
  const subagents = fakeSubagents()
  const child = fakeChild('child-1', events)
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-1' ? child : undefined) }
  const store = fakeStore([NODE])
  const service = makeService({ store, subagents, agents })

  const first = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  const second = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  assert.equal(subagents.created.length, 1, '并发 open 只能建一个 child')
  subagents.settle()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(a.data.childSessionId, 'child-1')
  assert.equal(b.data.childSessionId, 'child-1')
  assert.equal(subagents.created.length, 1)
  assert.deepEqual(events, [{ at: 'append', type: 'sandbox/mode', value: { mode: 'workspace-write' } }])

  // in-flight map 已清理：另一个节点可以继续正常创建。
  store.nodes.set('p1/node2', { ...NODE, id: 'node2' })
  const otherChild = fakeChild('child-2', [])
  agents.get = (id) => (id === 'driver-1' ? driver : id === 'child-1' ? child : id === 'child-2' ? otherChild : undefined)
  const third = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node2' })
  await tick()
  subagents.settle()
  const c = await third
  assert.equal(c.ok, true)
  assert.equal(c.data.childSessionId, 'child-2')
  assert.equal(subagents.created.length, 2)
})

test('propagates store failure codes and does not report success', async () => {
  const subagents = fakeSubagents()
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-1' ? fakeChild('child-1', []) : undefined) }
  const store = fakeStore([NODE])
  store.setNodeChat = async () => ({ ok: false, code: 'storage-failed', message: '存储写入失败' })
  const service = makeService({ store, subagents, agents })

  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  subagents.settle()
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.code, 'storage-failed')
})


test('different drivers opening the same node concurrently do not share a child', async () => {
  const driver2 = { id: 'driver-2', session: { header: { cwd: '/tmp/demo' }, append() {} } }
  const child1 = fakeChild('child-1', [])
  const child2 = fakeChild('child-2', [])
  const subagents = fakeSubagents()
  const agents = {
    get: (id) => (id === 'driver-1' ? driver
      : id === 'driver-2' ? driver2
        : id === 'child-1' ? child1
          : id === 'child-2' ? child2
            : undefined),
  }
  const store = fakeStore([NODE])
  const service = makeService({ store, subagents, agents })

  const first = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  const second = service.openForNode({ driverSessionId: 'driver-2', projectId: 'p1', nodeId: 'node1' })
  await tick()
  // inflight key 带 driver：两个 driver 各自建会话，不会让 B 拿到 A 的 child。
  assert.equal(subagents.created.length, 2)
  subagents.settle()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(a.data.parentSessionId, 'driver-1')
  assert.equal(b.data.parentSessionId, 'driver-2')
  assert.equal(a.data.childSessionId, 'child-1')
  assert.equal(b.data.childSessionId, 'child-2')
})

test('P6-16：带 cwd 打开 → 一次性隔离会话（cwd 透传、不写 chat 绑定、mode=isolated）', async () => {
  const events = []
  const subagents = fakeSubagents()
  const child = fakeChild('child-1', events)
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-1' ? child : undefined) }
  const store = fakeStore([NODE])
  const service = makeService({ store, subagents, agents })
  const isoCwd = '/Users/liyu/Documents/www/.orchestrator/iso/node1-attempt-1'

  const pending = service.openForNode({
    driverSessionId: 'driver-1',
    projectId: 'p1',
    nodeId: 'node1',
    cwd: isoCwd,
  })
  await tick()
  assert.deepEqual(events, [{ at: 'append', type: 'sandbox/mode', value: { mode: 'workspace-write' } }])
  subagents.settle()
  const result = await pending
  assert.equal(result.ok, true)
  assert.equal(result.data.mode, 'isolated')
  assert.equal(result.data.childSessionId, 'child-1')
  assert.equal(result.data.sandboxPinned, true)
  // cwd 透传给 startActivation
  assert.equal(subagents.created[0].cwd, isoCwd)
  // 不写人工对话绑定：chatSessionId 仍为空
  const node = store.getNode('p1', 'node1')
  assert.equal(node.chatSessionId, null)
  assert.equal(node.chatParentSessionId, null)
  assert.equal(node.chatSandboxPinned, null)
})

test('P6-16：带 cwd 的隔离会话不与人工会话共享 in-flight（各自建 child）', async () => {
  const subagents = fakeSubagents()
  const child1 = fakeChild('child-1', [])
  const child2 = fakeChild('child-2', [])
  const agents = {
    get: (id) => (id === 'driver-1' ? driver : id === 'child-1' ? child1 : id === 'child-2' ? child2 : undefined),
  }
  const store = fakeStore([NODE])
  const service = makeService({ store, subagents, agents })
  const shared = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  const isolated = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1', cwd: '/tmp/iso/node1' })
  await tick()
  assert.equal(subagents.created.length, 2)
  subagents.settle()
  const [a, b] = await Promise.all([shared, isolated])
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(a.data.mode, 'continuable')
  assert.equal(b.data.mode, 'isolated')
  assert.equal(store.getNode('p1', 'node1').chatSessionId, 'child-1')
})

test('rejects a driver whose session cwd belongs to another workspace', async () => {
  const subagents = fakeSubagents()
  const agents = { get: (id) => (id === 'driver-1' ? driver : undefined) }
  const store = fakeStore([NODE], { id: 'p1', cwd: '/tmp/other' })
  const service = makeService({ store, subagents, agents })

  const result = await service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  assert.deepEqual(result, { ok: false, code: 'driver-workspace-mismatch', message: '驱动会话不在项目工作区，拒绝创建节点会话' })
  assert.equal(subagents.created.length, 0, 'cwd 不匹配时不得创建子会话')
})

test('passes the project cwd explicitly to the child activation (no cwd inheritance)', async () => {
  const subagents = fakeSubagents()
  const child = fakeChild('child-1', [])
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-1' ? child : undefined) }
  const store = fakeStore([NODE], { id: 'p1', cwd: '/tmp/demo' })
  const service = makeService({ store, subagents, agents })

  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  assert.equal(subagents.created[0].cwd, '/tmp/demo', '子会话必须显式 cwd=项目目录')
  subagents.settle()
  const result = await pending
  assert.equal(result.ok, true)
})

// ── worker preset（token 压缩 P1）────────────────────────────────────────────

/**
 * preset 感知的 fake：带 agentPreset 的请求按 presetErrorCode 拒绝，不带 preset 的
 * 请求正常发布 child。attempts 记录全部请求，用来断言「回退重试了一次」。
 */
function presetAwareSubagents({ presetErrorCode } = {}) {
  const attempts = []
  const created = []
  let settleResult
  const result = new Promise((resolve) => { settleResult = resolve })
  return {
    attempts,
    created,
    settle(value = { settled: true, stopReason: 'completed', output: 'READY' }) { settleResult(value) },
    startActivation(spec) {
      attempts.push(spec)
      if (spec.agentPreset !== undefined && presetErrorCode !== undefined) {
        const error = new Error('unknown agent preset: ' + spec.agentPreset)
        error.code = presetErrorCode
        return Promise.reject(error)
      }
      created.push(spec)
      return Promise.resolve({
        result,
        childId: 'child-preset-' + created.length,
        dispose: async () => {},
      })
    },
  }
}

test('worker preset：新建节点会话带 agentPreset=orchestrator-worker', async () => {
  const subagents = presetAwareSubagents()
  const child = fakeChild('child-preset-1', [])
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-preset-1' ? child : undefined) }
  const store = fakeStore([NODE])
  const service = makeService({ store, subagents, agents })

  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  assert.equal(subagents.attempts.length, 1)
  assert.equal(subagents.attempts[0].agentPreset, 'orchestrator-worker')
  subagents.settle()
  const result = await pending
  assert.equal(result.ok, true)
  assert.equal(result.data.childSessionId, 'child-preset-1')
})

test('worker preset：隔离会话（一次性 attempt）同样带 preset', async () => {
  const subagents = presetAwareSubagents()
  const child = fakeChild('child-preset-1', [])
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-preset-1' ? child : undefined) }
  const store = fakeStore([NODE])
  const service = makeService({ store, subagents, agents })

  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1', cwd: '/tmp/iso/node1' })
  await tick()
  assert.equal(subagents.attempts[0].agentPreset, 'orchestrator-worker')
  assert.equal(subagents.attempts[0].cwd, '/tmp/iso/node1')
  subagents.settle()
  const result = await pending
  assert.equal(result.ok, true)
  assert.equal(result.data.mode, 'isolated')
})

test('worker preset 未注册（agent-preset/not-found）→ 回退继承父 preset 重试一次', async () => {
  const subagents = presetAwareSubagents({ presetErrorCode: 'agent-preset/not-found' })
  const child = fakeChild('child-preset-1', [])
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-preset-1' ? child : undefined) }
  const store = fakeStore([NODE])
  const fallbacks = []
  const service = makeService({
    store,
    subagents,
    agents,
    onPresetFallback: (preset, code) => fallbacks.push([preset, code]),
  })

  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  assert.equal(subagents.attempts.length, 2, 'preset 不可用时应不带 preset 重试一次')
  assert.equal(subagents.attempts[0].agentPreset, 'orchestrator-worker')
  assert.equal(subagents.attempts[1].agentPreset, undefined)
  assert.deepEqual(fallbacks, [['orchestrator-worker', 'agent-preset/not-found']])
  subagents.settle()
  const result = await pending
  assert.equal(result.ok, true)
  assert.equal(store.getNode('p1', 'node1').chatSessionId, 'child-preset-1')
})

test('worker preset：宿主缺 agent-presets 服务时同样回退', async () => {
  for (const presetErrorCode of ['PRESET_UNAVAILABLE']) {
    const subagents = presetAwareSubagents({ presetErrorCode })
    const child = fakeChild('child-preset-1', [])
    const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-preset-1' ? child : undefined) }
    const store = fakeStore([NODE])
    const service = makeService({ store, subagents, agents })

    const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
    await tick()
    assert.equal(subagents.attempts.length, 2, presetErrorCode + ' 应回退重试一次')
    assert.equal(subagents.attempts[1].agentPreset, undefined)
    subagents.settle()
    const result = await pending
    assert.equal(result.ok, true)
  }
})

test('worker preset：其他 activation 错误不回退（只调用一次）', async () => {
  const subagents = presetAwareSubagents({ presetErrorCode: 'PROVIDER_ERROR' })
  const agents = { get: (id) => (id === 'driver-1' ? driver : undefined) }
  const store = fakeStore([NODE])
  const service = makeService({ store, subagents, agents })

  const result = await service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'activation-failed')
  assert.equal(subagents.attempts.length, 1)
})

test('worker preset 可关闭：agentPreset=false 时不带 preset（继承父 preset）', async () => {
  const subagents = presetAwareSubagents()
  const child = fakeChild('child-preset-1', [])
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-preset-1' ? child : undefined) }
  const store = fakeStore([NODE])
  const service = makeService({ store, subagents, agents, agentPreset: false })

  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  assert.equal(subagents.attempts.length, 1)
  assert.equal(subagents.attempts[0].agentPreset, undefined)
  subagents.settle()
  const result = await pending
  assert.equal(result.ok, true)
})
