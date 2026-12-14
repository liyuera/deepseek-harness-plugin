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

test('normalizeProjectSettings（P7）：turnTimeoutMs 与 budget 可配置（预算默认不设 token 上限）', () => {
  const result = normalizeProjectSettings({
    turnTimeoutMs: 900_000,
    budget: { attempts: 100, tokens: 50_000_000, activeHours: 12, dayTokens: 100_000_000 },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.patch, {
    turnTimeoutMs: 900_000,
    budget: { attempts: 100, tokens: 50_000_000, activeHours: 12, dayTokens: 100_000_000 },
  })
  // 只配一部分预算合法（浅合并由调用方处理）
  assert.deepEqual(normalizeProjectSettings({ budget: { tokens: 1 } }).patch, { budget: { tokens: 1 } })
  // 非法值拒绝
  assert.equal(normalizeProjectSettings({ turnTimeoutMs: 59_999 }).ok, false)
  assert.equal(normalizeProjectSettings({ turnTimeoutMs: 3_600_001 }).ok, false)
  assert.equal(normalizeProjectSettings({ turnTimeoutMs: 1.5 }).ok, false)
  assert.equal(normalizeProjectSettings({ budget: [] }).ok, false)
  assert.equal(normalizeProjectSettings({ budget: { unknown: 1 } }).ok, false)
  assert.equal(normalizeProjectSettings({ budget: { attempts: 0 } }).ok, false)
  assert.equal(normalizeProjectSettings({ budget: { tokens: -1 } }).ok, false)
  assert.equal(normalizeProjectSettings({ budget: { activeHours: 0 } }).ok, false)
  assert.ok(PROJECT_SETTING_KEYS.includes('turnTimeoutMs'))
  assert.ok(PROJECT_SETTING_KEYS.includes('budget'))
})

test('normalizeProjectSettings（P2）：workerTools 白名单（mode/能力组/精确 allow/deny）', () => {
  const result = normalizeProjectSettings({
    workerTools: {
      mode: 'minimal',
      groups: ['browser', 'gui', 'browser'],
      allow: ['chrome_tabs', 'cua'],
      deny: ['mr_status'],
    },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.patch, {
    workerTools: {
      mode: 'minimal',
      groups: ['browser', 'gui'],
      allow: ['chrome_tabs', 'cua'],
      deny: ['mr_status'],
    },
  })
  // 只配一部分合法（浅合并由调用方处理）；inherit 也合法。
  assert.deepEqual(normalizeProjectSettings({ workerTools: { mode: 'inherit' } }).patch, { workerTools: { mode: 'inherit' } })
  assert.deepEqual(normalizeProjectSettings({ workerTools: {} }).patch, { workerTools: {} })
  assert.ok(PROJECT_SETTING_KEYS.includes('workerTools'))

  // 非法值全部拒绝。
  for (const raw of [
    [],
    { mode: 'all' },
    { unknown: true },
    { groups: 'browser' },
    { groups: ['desktop'] },
    { allow: 'chrome_tabs' },
    { allow: ['Chrome Tabs'] },
    { allow: Array.from({ length: 51 }, () => 'x_tool') },
    { deny: ['orch_submit_result'] },
  ]) {
    const normalized = normalizeProjectSettings({ workerTools: raw })
    assert.equal(normalized.ok, false, JSON.stringify(raw))
    assert.equal(normalized.code, 'invalid-settings')
  }
})

test('normalizeProjectSettings（P3）：workerNotices 只有 drop / keep', () => {
  assert.deepEqual(normalizeProjectSettings({ workerNotices: 'drop' }).patch, { workerNotices: 'drop' })
  assert.deepEqual(normalizeProjectSettings({ workerNotices: 'keep' }).patch, { workerNotices: 'keep' })
  assert.ok(PROJECT_SETTING_KEYS.includes('workerNotices'))
  for (const raw of ['silent', true, 1, null]) {
    assert.equal(normalizeProjectSettings({ workerNotices: raw }).ok, false, JSON.stringify(raw))
  }
})
