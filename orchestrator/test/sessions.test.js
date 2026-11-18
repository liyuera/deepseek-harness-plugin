import test from 'node:test'
import assert from 'node:assert/strict'
import { createNodeSessionService } from '../src/host/sessions.js'

// 异步 store 契约（Task 2）：getNode 同步、setNodeChat 返回 Promise。
function fakeStore(seed = []) {
  const nodes = new Map(seed.map((node) => [`${node.projectId}/${node.id}`, { ...node }]))
  return {
    nodes,
    getNode(projectId, nodeId) { return nodes.get(`${projectId}/${nodeId}`) },
    async setNodeChat(projectId, nodeId, chat) {
      const node = nodes.get(`${projectId}/${nodeId}`)
      if (node === undefined) return { ok: false, code: 'unknown-node', message: '节点不存在' }
      nodes.set(`${projectId}/${nodeId}`, { ...node, ...chat })
      return { ok: true, node: nodes.get(`${projectId}/${nodeId}`) }
    },
  }
}

const NODE = { id: 'node1', projectId: 'p1', kind: 'feature', name: 'x', chatSessionId: null, chatParentSessionId: null }

/**
 * fake subagents：`startActivation` 同步返回 activation（真实实现也是 await 一个
 * 已 publish 的 child），`result` 由测试控制何时 settle——这是断言「pin 在 await
 * result 之前」的关键。
 */
function fakeSubagents({ reject = false, code } = {}) {
  const created = []
  let settleResult
  const result = new Promise((resolve) => { settleResult = resolve })
  const settle = (value = { settled: true, stopReason: 'completed', output: 'READY' }) => {
    settleResult(value)
  }
  return {
    created,
    settle,
    startActivation(spec) {
      if (reject) {
        const error = new Error(`activation failed: ${String(code)}`)
        if (code !== undefined) error.code = code
        return Promise.reject(error)
      }
      created.push(spec)
      return Promise.resolve({
        childId: `child-${created.length}`,
        result,
        dispose: async () => {},
        messageId: 'm1',
      })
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

test('creates a continuable child, pins sandbox before awaiting result, persists chat ids', async () => {
  const events = []
  const subagents = fakeSubagents()
  const child = fakeChild('child-1', events)
  const agents = {
    get: (id) => (id === 'driver-1' ? driver : id === 'child-1' ? child : undefined),
  }
  const store = fakeStore([NODE])
  const service = createNodeSessionService({ store, subagents, agents })

  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  // 让 startActivation 的微任务先跑完：pin 必须已经发生，而 result 尚未 settle。
  await tick()
  assert.deepEqual(events, [{ at: 'append', type: 'sandbox/mode', value: { mode: 'workspace-write' } }])
  assert.equal(store.getNode('p1', 'node1').chatSessionId, null, 'result 未 settle 前不得落库')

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
})

test('reuses the existing child session for the same driver without starting a new activation', async () => {
  const events = []
  const subagents = fakeSubagents()
  const agents = { get: (id) => (id === 'driver-1' ? driver : undefined) }
  const store = fakeStore([{ ...NODE, chatSessionId: 'child-9', chatParentSessionId: 'driver-1' }])
  const service = createNodeSessionService({ store, subagents, agents })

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
  for (const [failCode, expected] of cases) {
    const subagents = fakeSubagents({ reject: true, code: failCode })
    const service = createNodeSessionService({ store, subagents, agents })
    const result = await service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
    assert.equal(result.ok, false, `${String(failCode)} 应失败`)
    assert.equal(result.code, expected, `${String(failCode)} 应映射为 ${expected}`)
    assert.equal(store.getNode('p1', 'node1').chatSessionId, null, '失败不得落库')
  }
})

test('reports sandboxPinned:false when the child is not obtainable yet, without failing the open', async () => {
  const subagents = fakeSubagents()
  // 驱动会话 live，但子会话此刻在 registry 里还不可得（竞态窗口）。
  const agents = { get: (id) => (id === 'driver-1' ? driver : undefined) }
  const store = fakeStore([NODE])
  const service = createNodeSessionService({ store, subagents, agents })

  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  subagents.settle()
  const result = await pending
  assert.equal(result.ok, true)
  assert.equal(result.data.created, true)
  assert.equal(result.data.sandboxPinned, false)
  // 失败也要落库：否则下一次 open 会再建一个子会话，泄漏持久会话。
  assert.equal(store.getNode('p1', 'node1').chatSessionId, 'child-1')
})

test('propagates store failure codes and does not report success', async () => {
  const subagents = fakeSubagents()
  const agents = { get: (id) => (id === 'driver-1' ? driver : id === 'child-1' ? fakeChild('child-1', []) : undefined) }
  const store = fakeStore([NODE])
  store.setNodeChat = async () => ({ ok: false, code: 'storage-failed', message: '存储写入失败' })
  const service = createNodeSessionService({ store, subagents, agents })

  const pending = service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  await tick()
  subagents.settle()
  const result = await pending
  assert.equal(result.ok, false)
  assert.equal(result.code, 'storage-failed')
})
