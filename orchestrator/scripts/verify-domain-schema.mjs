#!/usr/bin/env node
/**
 * Durable-record schema verifier for the `orchestrator` storage domain.
 *
 * `src/host/domain-open.js` imports `zod` and `@deepseek-ai/dsh-storage-domain`
 * as bare peer dependencies, which plain Node cannot resolve. This script runs
 * on Electron's bundled Node (it can read the installed `app.asar`), imports the
 * EXACT zod/domain instances the host uses and rebuilds the domain declaration
 * from the dependency-free `src/host/domain-schema.js`:
 *
 *   ELECTRON_RUN_AS_NODE=1 \
 *     "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
 *     orchestrator/scripts/verify-domain-schema.mjs
 *
 * Override the app payload with `DSH_ASAR_DIR` (defaults to the macOS install).
 * Prints one PASS line per contract check and exits non-zero on any failure.
 *
 * Why this matters: the storage-domain facility parses every stored record with
 * `tables.<name>.valueSchema.parse(raw)` at OPEN and treats the RETURN VALUE as
 * the record. The domain-level validators in `domain.js` return `{ok,value}`
 * envelopes, so using them here would persist/read envelopes instead of plain
 * records and make the domain unopenable after the first write. These checks
 * pin the plain-value contract with the host's real zod.
 *
 * `test/domain-open.test.js` spawns this script and skips when the DSH install
 * is unavailable (same pattern as `bug-workflow/scripts/verify-domain-v2.mjs`).
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const DEFAULT_ASAR_DIR = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh'
const ASAR_DIR = process.env.DSH_ASAR_DIR || DEFAULT_ASAR_DIR

let z
let defineDomain
let buildDomainSpec
let buildValueSchemas
let schemas

try {
  const zodPath = path.join(ASAR_DIR, 'node_modules/zod/index.js')
  const domainPackagePath = path.join(ASAR_DIR, 'node_modules/@deepseek-ai/dsh-storage-domain/lib/index.js')
  if (!existsSync(zodPath)) throw new Error(`zod entry not found: ${zodPath} (set DSH_ASAR_DIR)`)
  if (!existsSync(domainPackagePath)) throw new Error(`storage-domain entry not found: ${domainPackagePath} (set DSH_ASAR_DIR)`)
  ;({ z } = await import(pathToFileURL(zodPath).href))
  ;({ defineDomain } = await import(pathToFileURL(domainPackagePath).href))
  ;({ buildDomainSpec, buildValueSchemas } = await import(new URL('../src/host/domain-schema.js', import.meta.url).href))
  schemas = buildValueSchemas({ z })
} catch (error) {
  console.error(`FAIL runtime: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

if (z === undefined || typeof z.looseObject !== 'function') {
  console.error('FAIL runtime: imported zod namespace is unusable')
  process.exit(1)
}
if (typeof defineDomain !== 'function') {
  console.error('FAIL runtime: imported defineDomain is not a function')
  process.exit(1)
}

let checks = 0
let failures = 0

function check(label, fn) {
  checks += 1
  try {
    fn()
    console.log(`PASS ${label}`)
  } catch (error) {
    failures += 1
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error)
    console.error(`FAIL ${label}${detail === '' ? '' : `: ${detail}`}`)
  }
}

/** A project record exactly as `store.openProject()` writes it. */
const projectRecord = {
  id: 'proj-ab12-1',
  name: '演示',
  cwd: '/tmp/demo',
  planVersion: 0,
  createdAt: 1793994000000,
}

/** A node record exactly as `store.putNode()` writes it (root project node). */
const rootRecord = {
  id: 'root',
  projectId: 'proj-ab12-1',
  parentId: null,
  kind: 'project',
  name: '演示',
  status: 'draft',
  intent: '',
  executor: '',
  acceptance: [],
  scope: [],
  system: false,
  collapsed: false,
  order: 0,
  chatSessionId: null,
  chatParentSessionId: null,
  chatSandboxPinned: null,
  createdAt: 1793994000000,
  updatedAt: 1793994000000,
}

/** A phase node record exactly as `store.putNode()` writes it. */
const phaseRecord = {
  ...rootRecord,
  id: 'ph',
  parentId: 'root',
  kind: 'phase',
  name: '阶段一',
  chatSessionId: 'session-1',
  chatParentSessionId: 'session-0',
}

/** An edge record exactly as `store.putEdge()` writes it. */
const edgeRecord = {
  id: 'edge-1',
  projectId: 'proj-ab12-1',
  from: 'root',
  to: 'ph',
  type: 'depends',
}

/** P3-01：带执行字段的 project（v1 记录不带这些字段，上面的 projectRecord 即 v1 形态）。 */
const projectV2Record = {
  ...projectRecord,
  status: 'paused',
  statusReason: { code: 'budget-exhausted', message: '预算耗尽', at: 1793994000000, by: 'human' },
  budgetUsed: {
    attemptsRecorded: 3,
    attemptsRetryCounted: 1,
    attemptsBudgetCounted: 2,
    tokensIn: 100,
    tokensOut: 20,
    activeMs: 1000,
    reservedTokens: 0,
    dayTokensUsed: 120,
  },
  // P3-11
  driverLease: { sessionId: 'session-driver', heartbeatAt: 1793994000000, expiresAt: 1793994090000 },
  consecutiveFailures: 2,
}

/** P3-01：带执行字段的节点。 */
const nodeV2Record = {
  ...rootRecord,
  version: 2,
  blockedReason: null,
  activeSessionId: 'session-1',
  lastAttemptId: 'attempt-1',
  estimate: { files: 2, minutes: 10, tokens: 1800 },
  retryPolicy: { kind: 'auto', consumesAttempt: true, backoffMs: 0, maxAttempts: null },
  expectedDuration: 60000,
}

/** P3-01：attempt 记录（键 `${projectId}/${nodeId}/${attemptNo}`）。 */
const attemptRecord = {
  attemptId: 'attempt-1',
  projectId: 'proj-ab12-1',
  nodeId: 'root',
  attemptNo: 1,
  trigger: 'initial',
  startedAt: 1793994000000,
  retention: 'full',
}

/** P4-02：影响提议记录（键 proposalId）。 */
const proposalRecord = {
  proposalId: 'prop-1',
  projectId: 'proj-ab12-1',
  nodeId: 'root',
  changeClass: 'contract',
  patch: { freezeState: 'pending' },
  rationale: '接口加字段',
  status: 'pending',
  createdAt: 1793994000000,
  updatedAt: 1793994000000,
}

/** P3-01：通知 outbox 记录（键 `${projectId}/${dedupeKey}`）。 */
const notificationRecord = {
  dedupeKey: 'awaiting:root:gate',
  projectId: 'proj-ab12-1',
  nodeId: 'root',
  kind: 'awaiting-human',
  message: '节点等待人工处理',
  createdAt: 1793994000000,
  deliveredAt: null,
  ackedAt: null,
}

/** v4/S1：需求项。 */
const requirementRecord = {
  requirementId: 'req-1',
  projectId: 'proj-ab12-1',
  statement: '用户能创建速记并看到列表',
  status: 'active',
  priority: 'must',
  acceptance: [{ id: 'ra:req-1:0', text: '创建后列表出现该条', weight: 1 }],
  source: { kind: 'user', sessionId: null, messageId: null },
  supersededBy: null,
  droppedReason: '',
  createdAt: 1793994000000,
  updatedAt: 1793994000000,
}

/** v4/S1：变更集（最小外壳即可解析）。 */
const changesetRecord = {
  changesetId: 'cs-2-abc123',
  projectId: 'proj-ab12-1',
  kind: 'plan-revision',
  status: 'applied',
  baseVersion: 1,
  toVersion: 2,
  baseHash: 'a'.repeat(64),
  toHash: 'b'.repeat(64),
  checksHash: 'c'.repeat(64),
  ops: [{ op: 'update-node', nodeId: 'root', fields: ['scope'], before: {}, after: {} }],
  counts: { added: 0, updated: 1, removed: 0 },
  changeClass: 'scope',
  requirementDelta: { added: [], updated: [], removed: [] },
  impact: { direct: ['root'], scopeConflict: [], downstream: [], containers: [], counts: {} },
  risk: { class: 'low', tags: [], reasons: [] },
  invalidation: { stale: [], containers: [], affected: [] },
  contentHash: 'd'.repeat(64),
  author: { kind: 'agent', id: 'sess-1' },
  decisionId: null,
  appliedAt: null,
  effect: null,
  createdAt: 1793994000000,
  updatedAt: 1793994000000,
}

/** v4/S1：树版本（快照只校验外壳）。 */
const treeVersionRecord = {
  version: 2,
  projectId: 'proj-ab12-1',
  parentVersion: 1,
  changesetId: 'cs-2-abc123',
  hash: 'e'.repeat(64),
  checksHash: 'f'.repeat(64),
  nodeCount: 1,
  leafCount: 1,
  snapshot: { nodes: [], edges: [] },
  approval: null,
  createdAt: 1793994000000,
}

/** v4/S1：证据记录。 */
const evidenceRecord = {
  evidenceId: 'ev-1',
  projectId: 'proj-ab12-1',
  nodeId: 'root',
  attemptId: null,
  acceptanceIds: ['acc:root:0'],
  kind: 'test',
  contentHash: '1'.repeat(64),
  size: 12,
  mime: 'text/plain',
  inline: 'hello world\n',
  path: null,
  producer: { kind: 'engine', sessionId: null, model: null, label: '' },
  nodeVersion: 1,
  treeVersion: 2,
  envLock: {},
  commandHash: null,
  seed: null,
  capturedAt: 1793994000000,
  status: 'valid',
  staleReason: null,
  supersedes: null,
  prevHash: null,
  recordHash: '2'.repeat(64),
  createdAt: 1793994000000,
}

/** v4/S1：审批决策。 */
const decisionRecord = {
  decisionId: 'dec-1',
  projectId: 'proj-ab12-1',
  kind: 'changeset',
  subject: { target: 'changeset', changesetId: 'cs-2-abc123' },
  subjectHash: '3'.repeat(64),
  policy: { id: 'orchestrator-policy', version: 1, rulesHash: '4'.repeat(64), rules: [] },
  risk: { class: 'low', tags: [] },
  verdict: 'approve',
  approver: { kind: 'policy', id: 'policy-engine', sessionId: null, model: null, label: '' },
  author: { kind: 'agent', id: 'sess-1' },
  nonce: 'nonce-1',
  issuedAt: 1793994000000,
  expiresAt: 1793994060000,
  status: 'active',
  contentHash: '5'.repeat(64),
  consumedAt: null,
  consumedBy: null,
  supersededBy: null,
  reason: '',
  createdAt: 1793994000000,
}

/** v5/S4：验收锁。 */
const acceptanceLockRecord = {
  lockId: 'lock-root',
  projectId: 'proj-ab12-1',
  nodeId: 'root',
  treeVersion: 2,
  nodeVersion: 1,
  scope: ['src/**'],
  files: [{ path: 'src/a.js', hash: 'a'.repeat(64) }],
  createdAt: 1793994000000,
  updatedAt: 1793994000000,
}

/** v5/S4：合并记录。 */
const mergeRecord = {
  mergeId: 'merge-root-attempt-1',
  projectId: 'proj-ab12-1',
  nodeId: 'root',
  attemptId: 'attempt-1',
  status: 'applied',
  files: ['src/a.js'],
  deleted: [],
  conflicts: [],
  integration: { driftedNodes: [] },
  createdAt: 1793994000000,
}

/** v6/S4：副作用 effect log。 */
const effectRecord = {
  effectId: 'eff-1',
  projectId: 'proj-ab12-1',
  nodeId: 'root',
  attemptId: null,
  key: 'deploy:release-1',
  kind: 'deploy',
  status: 'done',
  detail: { ledger: 'L1' },
  createdAt: 1793994000000,
  updatedAt: 1793994000000,
}

/** v6/S4：异常队列。 */
const exceptionRecord = {
  exceptionId: 'exc-root-merge-conflict',
  projectId: 'proj-ab12-1',
  nodeId: 'root',
  attemptId: 'attempt-1',
  class: 'scope-conflict',
  code: 'merge-conflict',
  status: 'open',
  message: '合并冲突',
  attempts: 1,
  createdAt: 1793994000000,
  resolvedAt: null,
  resolution: null,
}

function expectRejected(schema, value, label) {
  const result = schema.safeParse(value)
  assert.equal(result.success, false, `${label} must be rejected`)
}

// ---------------------------------------------------------------------------
// Domain declaration
// ---------------------------------------------------------------------------

const spec = buildDomainSpec({ z, defineDomain, schemas })

check('domain spec: name/version/tables', () => {
  assert.equal(spec.name, 'orchestrator')
  assert.equal(spec.version, 6)
  assert.deepEqual(Object.keys(spec.tables).sort(), [
    'acceptance_locks', 'attempts', 'changesets', 'decisions', 'edges', 'effects',
    'evidence', 'exceptions', 'merges', 'meta', 'nodes', 'notifications', 'projects',
    'proposals', 'requirements', 'tree_versions',
  ])
  for (const name of Object.keys(spec.tables)) {
    assert.equal(typeof spec.tables[name].valueSchema?.parse, 'function', `${name}.valueSchema.parse must exist`)
  }
})

check('domain spec accepts v1–v5 files (compatibleVersions)', () => {
  assert.deepEqual([...(spec.compatibleVersions ?? [])], [1, 2, 3, 4, 5])
})

check('defineDomain accepts the spec', () => {
  assert.equal(defineDomain(spec), spec)
})

// ---------------------------------------------------------------------------
// Plain-value record contract (the `{ok,value}` trap)
// ---------------------------------------------------------------------------

check('project record parses to the plain record', () => {
  const parsed = spec.tables.projects.valueSchema.parse(projectRecord)
  assert.deepEqual(parsed, projectRecord)
  assert.equal(Object.hasOwn(parsed, 'ok'), false)
})

check('project schema rejects a missing id', () => {
  const { id, ...withoutId } = projectRecord
  void id
  expectRejected(spec.tables.projects.valueSchema, withoutId, 'project without id')
})

check('node record parses to the plain record (nullable chat ids)', () => {
  const parsed = spec.tables.nodes.valueSchema.parse(rootRecord)
  assert.deepEqual(parsed, rootRecord)
  const phase = spec.tables.nodes.valueSchema.parse(phaseRecord)
  assert.deepEqual(phase, phaseRecord)
  assert.equal(Object.hasOwn(parsed, 'ok'), false)
})

check('node schema accepts chatSandboxPinned states and legacy records without it', () => {
  const node = spec.tables.nodes.valueSchema
  for (const value of [true, false, null]) {
    assert.equal(node.parse({ ...rootRecord, chatSandboxPinned: value }).chatSandboxPinned, value)
  }
  // 修复轮之前落库的节点没有该字段：必须保持可选，否则 domain 打开即 invalid-record。
  const { chatSandboxPinned, ...legacy } = rootRecord
  void chatSandboxPinned
  const parsed = node.parse(legacy)
  assert.equal(Object.hasOwn(parsed, 'chatSandboxPinned'), false)
})

check('legacy v1 project/node records still open (P3 fields optional)', () => {
  const project = spec.tables.projects.valueSchema.parse(projectRecord)
  const node = spec.tables.nodes.valueSchema.parse(rootRecord)
  for (const field of ['statusReason', 'budgetUsed', 'driverLease', 'consecutiveFailures']) {
    assert.equal(Object.hasOwn(project, field), false, `v1 project must not gain ${field}`)
  }
  for (const field of ['version', 'blockedReason', 'activeSessionId', 'lastAttemptId', 'estimate', 'retryPolicy', 'expectedDuration']) {
    assert.equal(Object.hasOwn(node, field), false, `v1 node must not gain ${field}`)
  }
})

check('P3 project fields parse (statusReason/budgetUsed/driverLease)', () => {
  const project = spec.tables.projects.valueSchema
  assert.deepEqual(project.parse(projectV2Record), projectV2Record)
  expectRejected(project, { ...projectV2Record, statusReason: { message: '缺少 code' } }, 'statusReason without code')
  expectRejected(project, { ...projectV2Record, budgetUsed: { tokensIn: -1 } }, 'negative budget counter')
  expectRejected(project, { ...projectV2Record, driverLease: { heartbeatAt: 1, expiresAt: 2 } }, 'lease without sessionId')
  expectRejected(project, { ...projectV2Record, consecutiveFailures: -1 }, 'negative failure counter')
})

check('P3 node fields parse (status/version/blockedReason + engine fields)', () => {
  const node = spec.tables.nodes.valueSchema
  assert.deepEqual(node.parse(nodeV2Record), nodeV2Record)
  for (const status of ['queued', 'verifying']) {
    assert.equal(node.parse({ ...nodeV2Record, status }).status, status)
  }
  assert.deepEqual(
    node.parse({ ...nodeV2Record, blockedReason: { code: 'stopped', message: '用户停止' } }).blockedReason,
    { code: 'stopped', message: '用户停止' },
  )
  expectRejected(node, { ...nodeV2Record, expectedDuration: -1 }, 'negative expectedDuration')
  expectRejected(node, { ...nodeV2Record, activeSessionId: '' }, 'empty activeSessionId')
  expectRejected(node, { ...nodeV2Record, version: 0 }, 'non-positive version')
  expectRejected(node, { ...nodeV2Record, blockedReason: { message: '缺少 code' } }, 'blockedReason without code')
})

check('node schema rejects unknown kind / missing projectId / envelope', () => {
  const node = spec.tables.nodes.valueSchema
  expectRejected(node, { ...rootRecord, kind: 'not-a-kind' }, 'unknown node kind')
  const { projectId, ...withoutProject } = rootRecord
  void projectId
  expectRejected(node, withoutProject, 'node without projectId')
  // The domain validators' envelope must never be a stored record.
  expectRejected(node, { ok: true, value: rootRecord }, 'result envelope as record')
})

check('v4 requirement record parses; missing statement/unknown status rejected', () => {
  const schema = spec.tables.requirements.valueSchema
  assert.deepEqual(schema.parse(requirementRecord), requirementRecord)
  const { statement, ...withoutStatement } = requirementRecord
  void statement
  expectRejected(schema, withoutStatement, 'requirement without statement')
  expectRejected(schema, { ...requirementRecord, status: 'wat' }, 'requirement unknown status')
  expectRejected(schema, { ...requirementRecord, requirementId: '' }, 'requirement empty id')
})

check('v4 changeset record parses; bad versions/kind rejected', () => {
  const schema = spec.tables.changesets.valueSchema
  assert.deepEqual(schema.parse(changesetRecord), changesetRecord)
  expectRejected(schema, { ...changesetRecord, toVersion: 0 }, 'changeset toVersion 0')
  expectRejected(schema, { ...changesetRecord, kind: 'wat' }, 'changeset unknown kind')
})

check('v4 tree version record parses; missing hash/snapshot shape rejected', () => {
  const schema = spec.tables.tree_versions.valueSchema
  assert.deepEqual(schema.parse(treeVersionRecord), treeVersionRecord)
  expectRejected(schema, { ...treeVersionRecord, hash: '' }, 'tree version without hash')
  expectRejected(schema, { ...treeVersionRecord, version: -1 }, 'tree version -1')
})

check('v4 evidence record parses; missing recordHash/contentHash rejected', () => {
  const schema = spec.tables.evidence.valueSchema
  assert.deepEqual(schema.parse(evidenceRecord), evidenceRecord)
  expectRejected(schema, { ...evidenceRecord, recordHash: '' }, 'evidence without recordHash')
  expectRejected(schema, { ...evidenceRecord, contentHash: '' }, 'evidence without contentHash')
  expectRejected(schema, { ...evidenceRecord, kind: 'wat' }, 'evidence unknown kind')
})

check('v4 decision record parses; missing binding fields rejected', () => {
  const schema = spec.tables.decisions.valueSchema
  assert.deepEqual(schema.parse(decisionRecord), decisionRecord)
  expectRejected(schema, { ...decisionRecord, subjectHash: '' }, 'decision without subjectHash')
  expectRejected(schema, { ...decisionRecord, nonce: '' }, 'decision without nonce')
  expectRejected(schema, { ...decisionRecord, approver: {} }, 'decision without approver id')
})

check('edge record parses and rejects unknown type', () => {
  const edge = spec.tables.edges.valueSchema
  assert.deepEqual(edge.parse(edgeRecord), edgeRecord)
  expectRejected(edge, { ...edgeRecord, type: 'wat' }, 'unknown edge type')
})

check('attempt record parses and rejects a broken key/shape', () => {
  const attempt = spec.tables.attempts.valueSchema
  assert.deepEqual(attempt.parse(attemptRecord), attemptRecord)
  const { attemptNo, ...withoutNo } = attemptRecord
  void attemptNo
  expectRejected(attempt, withoutNo, 'attempt without attemptNo')
  expectRejected(attempt, { ...attemptRecord, attemptNo: 0 }, 'attemptNo 0')
  expectRejected(attempt, { ...attemptRecord, retention: 'weird' }, 'unknown retention')
  // store 的摘要化记录也必须可打开
  assert.deepEqual(attempt.parse({ ...attemptRecord, retention: 'summary' }), { ...attemptRecord, retention: 'summary' })
  // P3-07：claim 工具写入的 claim/claimedAt
  const claimed = attempt.parse({ ...attemptRecord, claim: { status: 'done', summary: '完成' }, claimedAt: 1793994000000 })
  assert.equal(claimed.claim.summary, '完成')
  assert.equal(claimed.claimedAt, 1793994000000)
  assert.equal(attempt.parse({ ...attemptRecord, correctionRounds: 2 }).correctionRounds, 2)
  expectRejected(attempt, { ...attemptRecord, correctionRounds: -1 }, 'negative correctionRounds')
})

check('notification record parses and rejects a broken key', () => {
  const notification = spec.tables.notifications.valueSchema
  assert.deepEqual(notification.parse(notificationRecord), notificationRecord)
  const { dedupeKey, ...withoutKey } = notificationRecord
  void dedupeKey
  expectRejected(notification, withoutKey, 'notification without dedupeKey')
  expectRejected(notification, { ...notificationRecord, kind: '' }, 'empty notification kind')
})

check('proposal record parses and rejects a broken shape', () => {
  const proposal = spec.tables.proposals.valueSchema
  assert.deepEqual(proposal.parse(proposalRecord), proposalRecord)
  const { proposalId, ...withoutId } = proposalRecord
  void proposalId
  expectRejected(proposal, withoutId, 'proposal without proposalId')
  expectRejected(proposal, { ...proposalRecord, changeClass: '' }, 'empty changeClass')
  expectRejected(proposal, { ...proposalRecord, status: '' }, 'empty status')
  assert.equal(proposal.parse({ ...proposalRecord, status: 'snoozed' }).status, 'snoozed')
  // P4-04：传播执行结果（effect/appliedAt）
  const applied = proposal.parse({ ...proposalRecord, appliedAt: 1793994000000, effect: { mode: 'auto', markedStale: ['root'] } })
  assert.equal(applied.effect.mode, 'auto')
  assert.equal(applied.appliedAt, 1793994000000)
})

check('v5 acceptance lock parses; missing files shape rejected', () => {
  const schema = spec.tables.acceptance_locks.valueSchema
  assert.deepEqual(schema.parse(acceptanceLockRecord), acceptanceLockRecord)
  expectRejected(schema, { ...acceptanceLockRecord, files: [{ hash: 'x' }] }, 'lock file without path')
  expectRejected(schema, { ...acceptanceLockRecord, nodeId: '' }, 'lock without nodeId')
})

check('v6 effect record parses; missing key rejected', () => {
  const schema = spec.tables.effects.valueSchema
  assert.deepEqual(schema.parse(effectRecord), effectRecord)
  expectRejected(schema, { ...effectRecord, key: '' }, 'effect without key')
  expectRejected(schema, { ...effectRecord, projectId: '' }, 'effect without projectId')
})

check('v6 exception record parses; bad status rejected', () => {
  const schema = spec.tables.exceptions.valueSchema
  assert.deepEqual(schema.parse(exceptionRecord), exceptionRecord)
  expectRejected(schema, { ...exceptionRecord, status: 'wat' }, 'exception bad status')
  expectRejected(schema, { ...exceptionRecord, nodeId: '' }, 'exception without nodeId')
})

check('v5 merge record parses; bad status rejected', () => {
  const schema = spec.tables.merges.valueSchema
  assert.deepEqual(schema.parse(mergeRecord), mergeRecord)
  expectRejected(schema, { ...mergeRecord, status: 'wat' }, 'merge bad status')
  expectRejected(schema, { ...mergeRecord, nodeId: '' }, 'merge without nodeId')
})

check('meta schema accepts the store write sequence', () => {
  const meta = spec.tables.meta.valueSchema
  // `store.js` writes a BARE NUMBER (`meta.put('write:seq', n + 1)`).
  assert.equal(meta.parse(7), 7)
  assert.deepEqual(meta.parse({ seq: 7 }), { seq: 7 })
  expectRejected(meta, 'seven', 'string write sequence')
  expectRejected(meta, -1, 'negative write sequence')
})

check('unknown record keys survive (looseObject)', () => {
  const extra = { ...projectRecord, futureField: { nested: true } }
  assert.deepEqual(spec.tables.projects.valueSchema.parse(extra), extra)
})

console.log(`RESULT checks=${checks} failures=${failures}`)
if (failures > 0) process.exit(1)
