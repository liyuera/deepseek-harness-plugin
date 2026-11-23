import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'
import { makeEvidence } from '../src/host/engine/evidence.js'
import {
  DEFAULT_QUALITY_THRESHOLDS, completionReady, computeQualityReport, createQualityGate, qualityThresholdsOf,
} from '../src/host/engine/quality.js'

function fakeDomain() {
  const tables = new Map()
  return {
    table: (name) => {
      if (!tables.has(name)) tables.set(name, new Map())
      const data = tables.get(name)
      return {
        get: (key) => data.get(key),
        put: (key, value) => data.set(key, value),
        delete: (key) => data.delete(key),
        entries: () => [...data.entries()],
        keys: () => [...data.keys()],
      }
    },
  }
}

const projectOf = (over = {}) => ({
  id: 'p1', name: '质量演示', cwd: '/tmp/demo', status: 'running', planVersion: 1,
  settings: { qualityGate: true }, createdAt: 1000, ...over,
})

async function seeded({ stale = false, settings = { qualityGate: true } } = {}) {
  const store = createStore(fakeDomain())
  await store.openProject(projectOf({ settings }))
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '质量演示' })
  await store.putNode({ id: 'task-a', projectId: 'p1', parentId: 'root', kind: 'task', name: 'A', status: 'done', version: 1, acceptance: ['x'], scope: ['a'] })
  const evidence = makeEvidence({
    evidenceId: 'ev-1', projectId: 'p1', nodeId: 'task-a', kind: 'test', content: 'demo',
    nodeVersion: 1, treeVersion: 1, acceptanceIds: ['acc:task-a:0'],
  })
  assert.equal((await store.putEvidence({ ...evidence, status: stale ? 'stale' : 'valid' })).ok, true)
  return store
}

test('质量报告：证据覆盖/失效/误放/集成失败与默认阈值', async () => {
  const store = await seeded()
  const report = computeQualityReport({
    project: store.getProject('p1'),
    nodes: store.listNodes('p1'),
    evidence: store.listEvidence('p1'),
    decisions: [],
    changesets: [],
    merges: [],
  })
  assert.equal(report.metrics.leafTasks, 1)
  assert.equal(report.metrics.doneLeafTasks, 1)
  assert.equal(report.metrics.evidenceCoverage, 1)
  assert.equal(report.metrics.staleEvidenceRate, 0)
  assert.equal(report.metrics.integrationFailureRate, 0)
  assert.equal(report.ok, true)
  assert.deepEqual(report.thresholds, { ...DEFAULT_QUALITY_THRESHOLDS })
})

test('质量门禁：失效证据率超阈值 → 未通过', async () => {
  const store = await seeded({ stale: true })
  const report = computeQualityReport({
    project: store.getProject('p1'),
    nodes: store.listNodes('p1'),
    evidence: store.listEvidence('p1'),
    decisions: [],
    changesets: [],
    merges: [],
  })
  assert.equal(report.metrics.staleEvidenceRate, 1)
  assert.equal(report.ok, false)
  assert.ok(report.gates.filter((gate) => gate.ok !== true).map((gate) => gate.id).includes('stale-evidence-rate'))
})

test('qualityThresholdsOf：只接受 0–1 数字，其余忽略', () => {
  const thresholds = qualityThresholdsOf({
    settings: { qualityThresholds: { minEvidenceCoverage: 0.5, maxStaleEvidenceRate: 2, unknown: 0.1 } },
  })
  assert.equal(thresholds.minEvidenceCoverage, 0.5)
  assert.equal(thresholds.maxStaleEvidenceRate, DEFAULT_QUALITY_THRESHOLDS.maxStaleEvidenceRate)
  assert.equal(thresholds.unknown, undefined)
})

test('completionReady：叶子 done 且无在途/待合并', () => {
  const nodes = [
    { id: 'root', parentId: null, kind: 'project' },
    { id: 'task-a', parentId: 'root', kind: 'task', status: 'done' },
    { id: 'sys', parentId: 'root', kind: 'gate', status: 'done', system: true },
  ]
  assert.deepEqual(completionReady({ nodes, merges: [] }), { ready: true, reason: null })
  assert.equal(completionReady({ nodes: [...nodes, { id: 'b', parentId: 'root', kind: 'task', status: 'running' }], merges: [] }).reason, 'active-nodes')
  assert.equal(completionReady({ nodes: [...nodes, { id: 'b', parentId: 'root', kind: 'task', status: 'stale' }], merges: [] }).reason, 'leaves-not-done')
  assert.equal(completionReady({ nodes, merges: [{ status: 'queued' }] }).reason, 'pending-merges')
})

test('质量门禁引擎：通过 → 项目 done；失败 → paused(quality-gate-failed)', async () => {
  const store = await seeded()
  const audits = []
  const notices = []
  const gate = createQualityGate({
    store,
    audit: { record: async (input) => { audits.push(input) } },
    notifications: { notify: async (input) => { notices.push(input) } },
  })
  const passed = await gate.maybeComplete({ projectId: 'p1' })
  assert.equal(passed.action, 'done')
  assert.equal(store.getProject('p1').status, 'done')
  assert.equal(store.getProject('p1').statusReason.code, 'quality-gate-passed')
  assert.equal(audits[0].action, 'quality:gate-pass')
  assert.equal(notices[0].kind, 'quality-gate')

  const failing = await seeded({ stale: true })
  const failed = createQualityGate({ store: failing }).maybeComplete({ projectId: 'p1' })
  const result = await failed
  assert.equal(result.action, 'paused')
  assert.equal(failing.getProject('p1').status, 'paused')
  assert.equal(failing.getProject('p1').statusReason.code, 'quality-gate-failed')
  assert.ok(result.failedGates.includes('stale-evidence-rate'))
})

test('质量门禁引擎：未开启 qualityGate / 未达终态不动项目', async () => {
  const store = await seeded({ settings: {} })
  const gate = createQualityGate({ store })
  assert.equal((await gate.maybeComplete({ projectId: 'p1' })).action, 'none')
  assert.equal(store.getProject('p1').status, 'running')
})
