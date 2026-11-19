import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { planTick } from '../src/host/engine/scheduler.js'

// ---------------------------------------------------------------------------
// P5-04 200 节点压测（存储/调度/序列化；画布 DX perf 属真机项）：
// 阈值取宽松上界，防止 CI 抖动；记录实际耗时用于报告。
// ---------------------------------------------------------------------------

const NODE_COUNT = 200

function fakeDomain() {
  const tables = new Map()
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    const mutate = (apply) => new Promise((resolve) => {
      setTimeout(() => {
        apply()
        resolve()
      }, 0)
    })
    return {
      get: key => data.get(key),
      put: (key, value) => mutate(() => data.set(key, value)),
      delete: key => mutate(() => data.delete(key)),
      entries: () => data.entries(),
      keys: () => data.keys(),
    }
  }
  return { table, _tables: tables }
}

function treeOf(count) {
  // root → 8 phases → 每 phase 24 task（200 = 1 + 8 + 191）
  const nodes = [{ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '压测项目', status: 'ready' }]
  const phases = 8
  let remaining = count - 1 - phases
  for (let p = 0; p < phases; p += 1) {
    const phaseId = `ph${p}`
    nodes.push({ id: phaseId, projectId: 'p1', parentId: 'root', kind: 'phase', name: phaseId, status: 'ready' })
    const perPhase = p === phases - 1 ? remaining : Math.floor(remaining / (phases - p))
    remaining -= perPhase
    for (let index = 0; index < perPhase; index += 1) {
      const id = `t${p}-${index}`
      nodes.push({
        id, projectId: 'p1', parentId: phaseId, kind: 'task', cat: 'api', name: id,
        status: 'ready', scope: [`src/${id}/**`], acceptance: ['ok'],
      })
    }
  }
  const edges = []
  for (let p = 0; p < phases - 1; p += 1) {
    edges.push({ id: `e:ph${p + 1}>ph${p}`, projectId: 'p1', from: `ph${p + 1}`, to: `ph${p}`, type: 'depends' })
  }
  return { nodes, edges }
}

test('200 节点：写入/读取/调度/序列化在宽松阈值内，数据完整', async () => {
  const { nodes, edges } = treeOf(NODE_COUNT)
  assert.equal(nodes.length, NODE_COUNT)
  const store = createStore(fakeDomain())
  await store.openProject({
    id: 'p1', name: '压测项目', cwd: '/tmp/demo', status: 'running', planVersion: 1, approvedPlanVersion: 1, settings: {},
  })

  const writeStart = Date.now()
  for (const node of nodes) {
    const written = await store.putNode(node)
    assert.equal(written.ok, true, `${node.id}: ${written.code}`)
  }
  for (const edge of edges) {
    assert.equal((await store.putEdge(edge)).ok, true)
  }
  const writeMs = Date.now() - writeStart

  const listStart = Date.now()
  const listed = store.listNodes('p1')
  const listedEdges = store.listEdges('p1')
  const listMs = Date.now() - listStart

  const planStart = Date.now()
  const plan = planTick({
    project: store.getProject('p1'),
    nodes: listed,
    edges: listedEdges,
    driver: { sessionId: 'driver-1', live: true, expiresAt: Number.MAX_SAFE_INTEGER },
    now: 1000,
  })
  const planMs = Date.now() - planStart

  const serializeStart = Date.now()
  const payload = JSON.stringify({ project: store.getProject('p1'), nodes: listed, edges: listedEdges })
  const serializeMs = Date.now() - serializeStart

  // eslint-disable-next-line no-console
  console.log(`perf: write=${writeMs}ms list=${listMs}ms plan=${planMs}ms json=${serializeMs}ms bytes=${payload.length}`)
  assert.equal(listed.length, NODE_COUNT)
  assert.equal(listedEdges.length, edges.length)
  assert.equal(plan.ok, true)
  assert.equal(plan.summary.candidates > 0, true)
  assert.equal(payload.length < 1024 * 1024, true) // state 载荷 < 1MiB
  assert.equal(writeMs < 15_000, true)
  assert.equal(listMs < 500, true)
  assert.equal(planMs < 1000, true)
  assert.equal(serializeMs < 500, true)
})
