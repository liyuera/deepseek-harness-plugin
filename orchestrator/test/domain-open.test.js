import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  OPEN_ATTEMPTS,
  OPEN_RETRY_MS,
  closeDomain,
  openDomain,
} from '../src/host/domain-open.js'

// ---------------------------------------------------------------------------
// Injectable-dependency lifecycle tests (plain Node, no host services).
//
// `domain-open.js` imports `zod`/`@deepseek-ai/dsh-storage-domain` lazily and
// accepts a sentinel `spec` through `openDomain(ctx, options)`, so the
// single-flight / already-open retry / idempotent close / missing-service paths
// are all testable here with a fake facility. None of these tests touches a
// real storage backend or waits the production 10 x 100ms budget.
// ---------------------------------------------------------------------------

/** Sentinel declaration: the lifecycle only forwards it to `facility.open()`. */
const SPEC = Object.freeze({ name: 'orchestrator', version: 1, tables: Object.freeze({}) })

function fakeDomain() {
  const state = { closed: 0 }
  return {
    state,
    async close() { state.closed += 1 },
  }
}

/** Fake DomainFacility: records every `open(spec)` call and can emit `already-open`. */
function fakeFacility({ failures = 0 } = {}) {
  const calls = []
  let remaining = failures
  return {
    calls,
    async open(spec) {
      calls.push(spec)
      if (remaining > 0) {
        remaining -= 1
        const error = new Error(`domain 'orchestrator' is already open`)
        error.code = 'already-open'
        throw error
      }
      return fakeDomain()
    },
  }
}

/** A child-context double: the lifecycle reads `storageCtx.storageDomain`. */
const contextOf = (facility) => ({ storageDomain: facility })

test('concurrent openDomain calls on one context open the facility once', async () => {
  const facility = fakeFacility()
  const ctx = contextOf(facility)
  const [first, second] = await Promise.all([
    openDomain(ctx, { spec: SPEC }),
    openDomain(ctx, { spec: SPEC }),
  ])

  assert.equal(facility.calls.length, 1)
  assert.equal(facility.calls[0], SPEC)
  assert.equal(first, second)
  assert.equal(typeof first.domain.close, 'function')
  assert.equal(typeof first.openedAt, 'number')
  await closeDomain(first)
})

test('openDomain retries already-open then succeeds; exhausts the budget otherwise', async () => {
  // Two transient already-open rejections, then success: no real waiting.
  const facility = fakeFacility({ failures: 2 })
  const ctx = contextOf(facility)
  const delays = []
  const handle = await openDomain(ctx, {
    spec: SPEC,
    openAttempts: 5,
    openRetryMs: 0,
    delay: async (ms) => { delays.push(ms) },
  })

  assert.equal(facility.calls.length, 3)
  assert.deepEqual(delays, [0, 0])
  assert.equal(typeof handle.domain.close, 'function')
  await closeDomain(handle)

  // Persistent already-open: the budget is spent, then open-domain fails loud
  // with the last domain code and no extra attempt.
  const stuck = fakeFacility({ failures: 99 })
  const stuckCtx = contextOf(stuck)
  const stuckDelays = []
  await assert.rejects(
    openDomain(stuckCtx, {
      spec: SPEC,
      openAttempts: 3,
      openRetryMs: 0,
      delay: async (ms) => { stuckDelays.push(ms) },
    }),
    (error) => {
      assert.equal(error.name, 'OrchestratorDomainError')
      assert.equal(error.stage, 'open-domain')
      assert.equal(error.code, 'already-open')
      return true
    },
  )
  assert.equal(stuck.calls.length, 3)
  assert.equal(stuckDelays.length, 2)
})

test('closeDomain is idempotent and frees the context for a reopen', async () => {
  const facility = fakeFacility()
  const ctx = contextOf(facility)
  const first = await openDomain(ctx, { spec: SPEC })
  const firstDomain = first.domain

  await closeDomain(first)
  await closeDomain(first) // repeat close: no-op
  await closeDomain(undefined)
  assert.equal(firstDomain.state.closed, 1)

  // The same fiber context can open again after close (a reloaded fiber, or a
  // retry after a failed wiring step).
  const second = await openDomain(ctx, { spec: SPEC })
  assert.notEqual(second, first)
  assert.equal(facility.calls.length, 2)
  await closeDomain(second)
  assert.equal(second.domain.state.closed, 1)
})

test('openDomain rejects with stage storage-service when the service is absent', async () => {
  await assert.rejects(openDomain({}), (error) => {
    assert.equal(error.name, 'OrchestratorDomainError')
    assert.equal(error.stage, 'storage-service')
    return true
  })
})

// ---------------------------------------------------------------------------
// Durable-record schema verifier (needs the real host zod).
//
// The durable record schemas live in `src/host/domain-schema.js` and are built
// with the HOST's zod (bare `zod` is a peer dependency resolved by the running
// DSH installation, which plain Node cannot resolve). `scripts/
// verify-domain-schema.mjs` rebuilds the declaration under Electron-as-node with
// the installed app.asar's zod/defineDomain and asserts the plain-value
// contract (parse returns the record, invalid records throw). Same pattern as
// `bug-workflow/test/domain-v2.test.js`; skips when the DSH install is absent.
// ---------------------------------------------------------------------------

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))
const VERIFIER = path.resolve(TEST_DIR, '..', 'scripts', 'verify-domain-schema.mjs')
const APP_BINARY = process.env.DSH_APP_BINARY
  ?? '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'

test('domain value schemas parse stored records with the host zod', (t) => {
  if (!existsSync(APP_BINARY)) {
    t.skip('DSH app binary not found; the schema verifier needs the host runtime')
    return
  }
  const result = spawnSync(APP_BINARY, [VERIFIER], {
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  assert.equal(result.error, undefined, `无法启动 Electron-as-node：${result.error?.message ?? ''}`)
  assert.equal(result.status, 0, `schema verifier 失败：\n${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /^PASS domain spec: name\/version\/tables$/m)
  assert.match(result.stdout, /^PASS project record parses to the plain record$/m)
  assert.match(result.stdout, /RESULT checks=\d+ failures=0/)
})

// Keep the production defaults pinned: the retry budget is part of the reload
// race contract (10 x 100ms), and the lifecycle tests above override it.
test('production retry budget stays 10 attempts x 100ms', () => {
  assert.equal(OPEN_ATTEMPTS, 10)
  assert.equal(OPEN_RETRY_MS, 100)
})
