import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The durable record schemas live in `src/host/domain-schema.js` and are built
 * with the HOST's zod (bare `zod` is a peer dependency resolved by the running
 * DSH installation, which plain Node cannot resolve). `scripts/
 * verify-domain-schema.mjs` rebuilds the declaration under Electron-as-node with
 * the installed app.asar's zod/defineDomain and asserts the plain-value
 * contract (parse returns the record, invalid records throw). Same pattern as
 * `bug-workflow/test/domain-v2.test.js`; skips when the DSH install is absent.
 */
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
