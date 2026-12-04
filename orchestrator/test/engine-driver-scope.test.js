/**
 * 驱动会话必须属于项目工作区（生产事故回归）。
 *
 * 事故链：UI 在另一个工作区的会话里点「启动引擎」→ `withDriver` 只检查会话
 * live、不检查 cwd → 驱动租约写成别的仓库的会话 → 节点子会话继承错误的 cwd →
 * 所有目标文件都在沙箱外，任务全部 blocked。这里锁住两层防线：
 *   - `withDriver`：调用方会话 cwd 不匹配时，改用项目 cwd 重解析驱动；
 *   - `resumeAll`：租约里的会话 cwd 不匹配时，同样重解析，不沿错误租约恢复。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { createHostEngine } from '../src/host/engine/host-engine.js'

function fakeDomain() {
  const tables = new Map()
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    return {
      get: key => data.get(key),
      put: (key, value) => { data.set(key, value) },
      delete: key => data.delete(key),
      entries: () => data.entries(),
      keys: () => data.keys(),
    }
  }
  return { table }
}

async function seeded({ lease = null } = {}) {
  const store = createStore(fakeDomain())
  await store.openProject({
    id: 'p1', name: '演示', cwd: '/tmp/project',
    status: 'running', planVersion: 1, approvedPlanVersion: 1,
    settings: {}, ...(lease === null ? {} : { driverLease: lease }),
  })
  return store
}

const sessionAgent = (id, cwd) => ({ id, session: { header: { cwd }, append () {} } })

function buildEngine(store, { agents, ensureDriver }) {
  return createHostEngine({
    store,
    agents,
    subagents: { async sendMessage () {} },
    openSession: async () => ({ ok: true, data: { childSessionId: 'child-1', created: true } }),
    ensureDriver,
    now: () => 1000,
    tickMs: 1_000_000,
  })
}

test('withDriver: 调用方会话在别的 cwd → 改用项目 cwd 的驱动并刷新租约', async () => {
  const store = await seeded()
  const ensured = []
  const agents = {
    get: (id) => {
      if (id === 'foreign') return sessionAgent('foreign', '/tmp/other')
      if (id === 'project-driver') return sessionAgent('project-driver', '/tmp/project')
      return undefined
    },
    list: () => [],
  }
  const engine = buildEngine(store, {
    agents,
    ensureDriver: async (cwd) => { ensured.push(cwd); return { ok: true, sessionId: 'project-driver' } },
  })
  try {
    const result = await engine.engineService.pause({ projectId: 'p1', sessionId: 'foreign' })
    assert.equal(result.ok, true)
    assert.deepEqual(ensured, ['/tmp/project'], '必须按项目 cwd 重新解析驱动')
    assert.equal(store.getProject('p1').driverLease.sessionId, 'project-driver')
  } finally {
    engine.dispose()
  }
})

test('withDriver: 调用方会话 cwd 匹配 → 直接复用，不创建新驱动', async () => {
  const store = await seeded()
  const ensured = []
  const agents = {
    get: (id) => (id === 'project-driver' ? sessionAgent('project-driver', '/tmp/project') : undefined),
    list: () => [],
  }
  const engine = buildEngine(store, {
    agents,
    ensureDriver: async (cwd) => { ensured.push(cwd); return { ok: true, sessionId: 'new-driver' } },
  })
  try {
    const result = await engine.engineService.pause({ projectId: 'p1', sessionId: 'project-driver' })
    assert.equal(result.ok, true)
    assert.deepEqual(ensured, [], '匹配的会话不应触发 ensureDriver')
    assert.equal(store.getProject('p1').driverLease.sessionId, 'project-driver')
  } finally {
    engine.dispose()
  }
})

test('resumeAll: 租约会话 cwd 不匹配 → 不沿错误租约恢复', async () => {
  const store = await seeded({ lease: { sessionId: 'foreign', heartbeatAt: 1, expiresAt: 9e12 } })
  const ensured = []
  const agents = {
    get: (id) => {
      if (id === 'foreign') return sessionAgent('foreign', '/tmp/other')
      if (id === 'project-driver') return sessionAgent('project-driver', '/tmp/project')
      return undefined
    },
    list: () => [],
  }
  const engine = buildEngine(store, {
    agents,
    ensureDriver: async (cwd) => { ensured.push(cwd); return { ok: true, sessionId: 'project-driver' } },
  })
  try {
    const result = await engine.resumeAll()
    assert.equal(result.results.length, 1)
    assert.equal(result.results[0].ok, true)
    assert.deepEqual(ensured, ['/tmp/project'])
    assert.equal(store.getProject('p1').driverLease.sessionId, 'project-driver')
  } finally {
    engine.dispose()
  }
})
