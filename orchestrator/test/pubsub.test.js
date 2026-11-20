import test from 'node:test'
import assert from 'node:assert/strict'
import { createHub, withPubSub } from '../src/host/pubsub.js'
import { createStore } from '../src/host/store.js'
import { makeRouteHandlers } from '../src/host/routes.js'

const fakeDomain = () => {
  const tables = new Map()
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    const mutate = (apply) => new Promise((resolve) => { setTimeout(() => { apply(); resolve() }, 0) })
    return {
      get: key => data.get(key),
      put: (key, value) => mutate(() => data.set(key, value)),
      delete: key => mutate(() => data.delete(key)),
      entries: () => [...data.entries()],
      keys: () => [...data.keys()],
    }
  }
  return { table }
}

function collect() {
  const events = []
  const hub = createHub()
  const clientId = 'test-client'
  const attachment = hub.attach({ clientId, projectId: 'p1', send: (event) => events.push(event) })
  return { events, hub, clientId, attachment }
}

test('hub：项目过滤 + 全局广播 + 定向推送 + 解绑', () => {
  const { events, hub, clientId, attachment } = collect()
  const other = []
  hub.attach({ clientId: 'other', projectId: 'p2', send: (event) => other.push(event) })
  assert.equal(hub.size(), 2)

  hub.publishProject('p2')
  assert.deepEqual(other.map(e => e.type), ['project-dirty'])
  assert.deepEqual(events, [], '别的项目的 dirty 不应推给 p1 订阅者')

  hub.publishProject('p1')
  assert.deepEqual(events.map(e => e.type), ['project-dirty'])
  hub.publishProjects()
  assert.deepEqual(events.map(e => e.type), ['project-dirty', 'projects-dirty'])

  assert.equal(hub.sendTo(clientId, { type: 'command-result', commandId: 'c1', result: { ok: true } }), true)
  assert.equal(events.at(-1).commandId, 'c1')
  assert.equal(hub.sendTo('nobody', { type: 'ping' }), false)

  attachment.detach()
  hub.publishProject('p1')
  assert.equal(events.length, 3, '解绑后不再收到事件')
  assert.equal(hub.size(), 1)
})

test('hub：selectProject 改变过滤目标', () => {
  const { events, hub, clientId } = collect()
  assert.equal(hub.selectProject(clientId, 'p2'), true)
  hub.publishProject('p2')
  assert.deepEqual(events.map(e => e.type), ['project-dirty'])
})

test('withPubSub：写成功才发布，项目 id 从参数/结果推导', async () => {
  const hub = createHub()
  const events = []
  hub.attach({ clientId: 'c', projectId: 'p1', send: (event) => events.push(event) })
  const projectEvents = []
  hub.attach({ clientId: 'all', projectId: null, send: ({ type }) => projectEvents.push(type) })
  const store = withPubSub(createStore(fakeDomain()), hub)
  await store.openProject({ id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running' })
  assert.deepEqual(projectEvents, ['projects-dirty'])
  // 项目列表变更对全局广播（含带 projectId 的订阅者），随后是单项目 dirty。
  assert.deepEqual(events.map(e => e.type), ['projects-dirty', 'project-dirty'])

  await store.putNode({ id: 'n1', projectId: 'p1', parentId: null, kind: 'project', name: '根' })
  assert.deepEqual(events.map(e => e.type), ['projects-dirty', 'project-dirty', 'project-dirty'])

  // 失败不发布
  const before = events.length
  await store.putNode({ id: '', projectId: 'p1', parentId: null, kind: 'project', name: '坏' })
  assert.equal(events.length, before)
})

function streamReader(stream) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  return {
    async nextEvent(timeoutMs = 1000) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const index = buffer.indexOf('\n\n')
        if (index !== -1) {
          const frame = buffer.slice(0, index)
          buffer = buffer.slice(index + 2)
          const line = frame.split('\n').find(entry => entry.startsWith('data: '))
          if (line !== undefined) return JSON.parse(line.slice(6))
          continue
        }
        const chunk = await Promise.race([
          reader.read(),
          new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), Math.max(10, deadline - Date.now()))),
        ])
        if (chunk.timeout === true || chunk.done === true) return null
        buffer += decoder.decode(chunk.value, { stream: true })
      }
      return null
    },
  }
}

async function makeFixture() {
  const hub = createHub()
  const store = withPubSub(createStore(fakeDomain()), hub)
  await store.openProject({ id: 'p1', name: '演示', cwd: '/tmp/demo', status: 'running' })
  const handlers = makeRouteHandlers({ store, lookupWorkspace: () => undefined, pubsub: hub })
  return { hub, store, handlers }
}

test('subscribe：SSE 先 hello/projects/state，写操作后推送 state', async () => {
  const { store, handlers } = await makeFixture()
  const controller = new AbortController()
  const response = await handlers.subscribe({
    sessionId: undefined,
    url: new URL('http://x/api/orchestrator/subscribe?clientId=c1&projectId=p1'),
    request: { signal: controller.signal },
  })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
  const reader = streamReader(response.body)

  assert.equal((await reader.nextEvent()).type, 'hello')
  assert.equal((await reader.nextEvent()).type, 'projects')
  const state = await reader.nextEvent()
  assert.equal(state.type, 'state')
  assert.equal(state.project.id, 'p1')

  await store.putNode({ id: 'n1', projectId: 'p1', parentId: null, kind: 'project', name: '根' })
  const pushed = await reader.nextEvent(2000)
  assert.equal(pushed.type, 'state')
  assert.equal(pushed.nodes.length, 1)
  controller.abort()
})

test('command：执行写命令并通过订阅连接回传 command-result', async () => {
  const { handlers } = await makeFixture()
  const controller = new AbortController()
  const response = await handlers.subscribe({
    url: new URL('http://x/api/orchestrator/subscribe?clientId=c2&projectId=p1'),
    request: { signal: controller.signal },
  })
  const reader = streamReader(response.body)
  assert.equal((await reader.nextEvent()).type, 'hello')
  await reader.nextEvent() // projects
  await reader.nextEvent() // 初始 state

  const commandResponse = await handlers.command({
    body: { clientId: 'c2', commandId: 'cmd-1', type: 'project', payload: { action: 'list' } },
  })
  const accepted = await commandResponse.json()
  assert.equal(accepted.ok, true)
  assert.equal(accepted.data.delivered, true)

  const result = await reader.nextEvent(2000)
  assert.equal(result.type, 'command-result')
  assert.equal(result.commandId, 'cmd-1')
  assert.equal(result.result.ok, true)
  assert.equal(result.result.data.projects.length, 1)
  controller.abort()
})

test('command：无订阅者时降级为直接返回结果', async () => {
  const { handlers } = await makeFixture()
  const response = await handlers.command({
    body: { clientId: 'ghost', commandId: 'cmd-2', type: 'project', payload: { action: 'list' } },
  })
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.data.delivered, false)
  assert.equal(body.data.result.ok, true)
})
