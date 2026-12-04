import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeProjectSettings, PROJECT_SETTING_KEYS, QUALITY_THRESHOLD_KEYS } from '../src/host/project-settings.js'

test('normalizeProjectSettings：白名单字段原样通过，返回 patch', () => {
  const result = normalizeProjectSettings({
    isolateWorktrees: true,
    maxWorkers: 3,
    mergeQueue: true,
    integrationChecks: [' node scripts/verify-project.mjs ', 'node --test'],
    qualityGate: true,
    qualityThresholds: { minEvidenceCoverage: 1, minAutoAcceptanceConfidence: 0.9 },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.patch, {
    isolateWorktrees: true,
    maxWorkers: 3,
    mergeQueue: true,
    integrationChecks: ['node scripts/verify-project.mjs', 'node --test'],
    qualityGate: true,
    qualityThresholds: { minEvidenceCoverage: 1, minAutoAcceptanceConfidence: 0.9 },
  })
})

test('normalizeProjectSettings：空对象/部分字段合法（用于 update 合并）', () => {
  assert.deepEqual(normalizeProjectSettings({}), { ok: true, patch: {} })
  assert.deepEqual(normalizeProjectSettings({ maxWorkers: 1 }), { ok: true, patch: { maxWorkers: 1 } })
  assert.deepEqual(normalizeProjectSettings({ maxWorkers: 10 }), { ok: true, patch: { maxWorkers: 10 } })
  assert.deepEqual(normalizeProjectSettings({ maxWorkers: 100 }), { ok: true, patch: { maxWorkers: 100 } })
})

test('normalizeProjectSettings：未知项、非对象、类型错误全部拒绝', () => {
  for (const raw of [null, [], 'x', 3]) {
    const result = normalizeProjectSettings(raw)
    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid-settings')
  }
  assert.match(normalizeProjectSettings({ sandbox: 'copy' }).message, /未知设置项/)
  assert.equal(normalizeProjectSettings({ isolateWorktrees: 'yes' }).ok, false)
  assert.equal(normalizeProjectSettings({ maxWorkers: 101 }).ok, false)
  assert.equal(normalizeProjectSettings({ maxWorkers: 2.5 }).ok, false)
  assert.equal(normalizeProjectSettings({ mergeQueue: 'yes' }).ok, false)
  assert.equal(normalizeProjectSettings({ qualityGate: 'yes' }).ok, false)
  assert.equal(normalizeProjectSettings({ allowDangerousChecks: 'yes' }).ok, false)
  assert.equal(normalizeProjectSettings({ integrationChecks: 'node --test' }).ok, false)
  assert.equal(normalizeProjectSettings({ integrationChecks: [''] }).ok, false)
  assert.equal(normalizeProjectSettings({ integrationChecks: Array.from({ length: 11 }, () => 'true') }).ok, false)
  assert.equal(normalizeProjectSettings({ qualityThresholds: [] }).ok, false)
  assert.equal(normalizeProjectSettings({ qualityThresholds: { unknown: 0.5 } }).ok, false)
  assert.equal(normalizeProjectSettings({ qualityThresholds: { minEvidenceCoverage: 2 } }).ok, false)
})

test('normalizeProjectSettings：质量阈值键与 engine 默认口径一致', () => {
  assert.deepEqual([...QUALITY_THRESHOLD_KEYS], [
    'minEvidenceCoverage',
    'maxStaleEvidenceRate',
    'maxAuditRejectRate',
    'maxIntegrationFailureRate',
    'minAutoAcceptanceConfidence',
  ])
  assert.ok(PROJECT_SETTING_KEYS.includes('qualityThresholds'))
  assert.ok(PROJECT_SETTING_KEYS.includes('allowDangerousChecks'))
})
