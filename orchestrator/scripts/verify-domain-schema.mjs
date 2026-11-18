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
  assert.equal(spec.version, 1)
  assert.deepEqual(Object.keys(spec.tables).sort(), ['edges', 'meta', 'nodes', 'projects'])
  for (const name of Object.keys(spec.tables)) {
    assert.equal(typeof spec.tables[name].valueSchema?.parse, 'function', `${name}.valueSchema.parse must exist`)
  }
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

check('node schema rejects unknown kind / missing projectId / envelope', () => {
  const node = spec.tables.nodes.valueSchema
  expectRejected(node, { ...rootRecord, kind: 'not-a-kind' }, 'unknown node kind')
  const { projectId, ...withoutProject } = rootRecord
  void projectId
  expectRejected(node, withoutProject, 'node without projectId')
  // The domain validators' envelope must never be a stored record.
  expectRejected(node, { ok: true, value: rootRecord }, 'result envelope as record')
})

check('edge record parses and rejects unknown type', () => {
  const edge = spec.tables.edges.valueSchema
  assert.deepEqual(edge.parse(edgeRecord), edgeRecord)
  expectRejected(edge, { ...edgeRecord, type: 'wat' }, 'unknown edge type')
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
