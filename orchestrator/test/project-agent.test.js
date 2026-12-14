import test from 'node:test'
import assert from 'node:assert/strict'
import { createProjectAgentService } from '../src/host/project-agent.js'

function fixture({ project, workspace, resolveByPath, liveAgents = new Map(), createResult = 's-new', resolveAgentResult, presetUnavailable = false } = {}) {
  const projects = new Map([[project.id, { ...project }]])
  const store = {
    getProject: (id) => projects.get(id),
    listProjects: () => [...projects.values()],
    updateProject: async (id, patch) => {
      const current = projects.get(id)
      if (current === undefined) return { ok: false, code: 'unknown-project' }
      const next = { ...current, ...patch }
      projects.set(id, next)
      return { ok: true, project: next }
    },
  }
  const created = []
  const renamed = []
  const sessionController = {
    async create (request) {
      if (presetUnavailable === true && request.agentPreset !== undefined) {
        const error = new Error('unknown agent preset')
        error.code = 'agent-preset/not-found'
        throw error
      }
      created.push(request)
      return { sessionId: createResult }
    },
    async resolveAgent (sessionId) { return resolveAgentResult === undefined ? undefined : resolveAgentResult(sessionId) },
    async rename (request) { renamed.push(request); return { title: request.title, seq: 0 } },
  }
  const agents = {
    get: (id) => liveAgents.get(id),
    list: () => [...liveAgents.values()],
  }
  const workspaces = workspace === undefined ? [] : [workspace]
  const workspaceRegistry = {
    resolveByPath: async (path) => (resolveByPath === undefined ? undefined : resolveByPath(path, workspace)),
    list: () => workspaces,
  }
  const service = createProjectAgentService({
    store, agents, sessionController, workspaceRegistry,
    wait: { attempts: 2, intervalMs: 0 },
    delay: async () => {},
  })
  return { service, store, projects, created, renamed, liveAgents, sessionController }
}

const agent = (id, appends) => ({
  id,
  session: {
    header: { cwd: '/tmp/demo' },
    append (type, value) { appends.push({ type, value }) },
  },
})

test('project agent: creates a cwd-only planner and pins workspace-write', async () => {
  const appends = []
  const liveAgents = new Map([['s-new', agent('s-new', appends)]])
  const { service, projects, created } = fixture({
    project: { id: 'p1', name: 'Demo', cwd: '/tmp/demo' },
    liveAgents,
    createResult: 's-new',
  })
  const result = await service.ensureProjectAgent('p1')
  assert.deepEqual(result, { ok: true, sessionId: 's-new', created: true, sandboxPinned: true })
  assert.deepEqual(created, [{ cwd: '/tmp/demo', agentPreset: 'orchestrator-planner' }])
  assert.deepEqual(appends, [{ type: 'sandbox/mode', value: { mode: 'workspace-write' } }])
  assert.equal(projects.get('p1').plannerSessionId, 's-new')
  assert.equal(projects.get('p1').plannerSandboxPinned, true)
})

test('project agent: planner preset 不可用时回退默认 preset 建会话', async () => {
  const appends = []
  const liveAgents = new Map([['s-new', agent('s-new', appends)]])
  const { service, created } = fixture({
    project: { id: 'p1', name: 'Demo', cwd: '/tmp/demo' },
    liveAgents,
    createResult: 's-new',
    presetUnavailable: true,
  })
  const result = await service.ensureProjectAgent('p1')
  assert.deepEqual(result, { ok: true, sessionId: 's-new', created: true, sandboxPinned: true })
  // 第一次带 preset 被拒（未注册），回退为不带 preset 的默认会话。
  assert.deepEqual(created, [{ cwd: '/tmp/demo' }])
})

test('project agent: stays cwd-only even when the directory is a workspace (no workspace session list)', async () => {
  const appends = []
  const liveAgents = new Map([['s-new', agent('s-new', appends)]])
  const { service, created } = fixture({
    project: { id: 'p2', name: 'Demo', cwd: '/tmp/demo' },
    workspace: { id: 'ws-1', path: '/tmp/demo', sessionIds: [] },
    resolveByPath: () => ({ id: 'ws-1', path: '/tmp/demo' }),
    liveAgents,
    createResult: 's-new',
  })
  const result = await service.ensureProjectAgent('p2')
  assert.equal(result.ok, true)
  assert.deepEqual(created, [{ cwd: '/tmp/demo', agentPreset: 'orchestrator-planner' }])
})

test('project agent: reuses a persisted live planner and re-pins it', async () => {
  const appends = []
  const liveAgents = new Map([['s-old', agent('s-old', appends)]])
  const { service, projects, created } = fixture({
    project: { id: 'p3', name: 'Demo', cwd: '/tmp/demo', plannerSessionId: 's-old', plannerSandboxPinned: false },
    liveAgents,
  })
  const result = await service.ensureProjectAgent('p3')
  assert.deepEqual(result, { ok: true, sessionId: 's-old', created: false, sandboxPinned: true })
  assert.deepEqual(created, [])
  assert.equal(appends.length, 1)
  assert.equal(projects.get('p3').plannerSandboxPinned, true)
})

test('project agent: resolves a cold planner through sessionController', async () => {
  const appends = []
  const cold = agent('s-cold', appends)
  const { service, created } = fixture({
    project: { id: 'p4', name: 'Demo', cwd: '/tmp/demo', plannerSessionId: 's-cold', plannerSandboxPinned: true },
    resolveAgentResult: (id) => id === 's-cold' ? { agent: cold } : undefined,
  })
  const result = await service.ensureProjectAgent('p4')
  assert.equal(result.ok, true)
  assert.equal(result.created, false)
  assert.deepEqual(created, [])
  assert.deepEqual(appends, [{ type: 'sandbox/mode', value: { mode: 'workspace-write' } }])
})

test('project agent: pin failure is fatal and persisted as false', async () => {
  const bad = { id: 's-bad', session: { header: { cwd: '/tmp/demo' }, append () { throw new Error('denied') } } }
  const liveAgents = new Map([['s-bad', bad]])
  const { service, projects } = fixture({
    project: { id: 'p5', name: 'Demo', cwd: '/tmp/demo' },
    liveAgents,
    createResult: 's-bad',
  })
  const result = await service.ensureProjectAgent('p5')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'planner-sandbox-unpinned')
  assert.equal(projects.get('p5').plannerSessionId, 's-bad')
  assert.equal(projects.get('p5').plannerSandboxPinned, false)
})

test('project agent: concurrent ensure calls create once', async () => {
  const appends = []
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const liveAgents = new Map([['s-new', agent('s-new', appends)]])
  const projects = new Map([['p6', { id: 'p6', name: 'Demo', cwd: '/tmp/demo' }]])
  let creates = 0
  const service = createProjectAgentService({
    store: {
      getProject: (id) => projects.get(id),
      updateProject: async (id, patch) => { projects.set(id, { ...projects.get(id), ...patch }); return { ok: true } },
    },
    agents: { get: (id) => liveAgents.get(id) },
    sessionController: {
      async create () { creates += 1; await gate; return { sessionId: 's-new' } },
      async resolveAgent () { return undefined },
    },
    workspaceRegistry: { resolveByPath: async () => undefined },
    wait: { attempts: 1, intervalMs: 0 },
    delay: async () => {},
  })
  const first = service.ensureProjectAgent('p6')
  const second = service.ensureProjectAgent('p6')
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.ok, true)
  assert.deepEqual(b, a)
  assert.equal(creates, 1)
})

test('project agent: unknown project', async () => {
  const { service } = fixture({ project: { id: 'p7', name: 'Demo', cwd: '/tmp/demo' } })
  const result = await service.ensureProjectAgent('nope')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'unknown-project')
})


test('project agent: detaches a persisted planner from a workspace session list', async () => {
  const appends = []
  const workspace = {
    id: 'ws-1',
    path: '/tmp/demo',
    sessionIds: ['s-old'],
    detachCalls: 0,
    async detachSession (sessionId) {
      this.detachCalls += 1
      this.sessionIds = this.sessionIds.filter(id => id !== sessionId)
    },
  }
  const liveAgents = new Map([['s-old', agent('s-old', appends)]])
  const { service, created } = fixture({
    project: { id: 'p8', name: 'Demo', cwd: '/tmp/demo', plannerSessionId: 's-old', plannerSandboxPinned: true },
    workspace,
    liveAgents,
  })
  const result = await service.ensureProjectAgent('p8')
  assert.equal(result.ok, true)
  assert.deepEqual(created, [])
  assert.equal(workspace.detachCalls, 1)
  assert.deepEqual(workspace.sessionIds, [])
})


test('project agent: startup reconciliation detaches/titles persisted planners without creating', async () => {
  const appends = []
  const workspace = {
    id: 'ws-1', path: '/tmp/demo', sessionIds: ['s-old'],
    detachCalls: 0,
    async detachSession (sessionId) { this.detachCalls += 1; this.sessionIds = this.sessionIds.filter(id => id !== sessionId) },
  }
  const liveAgents = new Map([['s-old', agent('s-old', appends)]])
  const { service, created, renamed } = fixture({
    project: { id: 'p9', name: 'Demo', cwd: '/tmp/demo', plannerSessionId: 's-old', plannerSandboxPinned: true },
    workspace,
    liveAgents,
  })
  await service.reconcilePlanners()
  assert.equal(workspace.detachCalls, 1)
  assert.deepEqual(workspace.sessionIds, [])
  assert.deepEqual(created, [])
  assert.deepEqual(renamed, [{ sessionId: 's-old', title: '[编排] Demo' }])
})
