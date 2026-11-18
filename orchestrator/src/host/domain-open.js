/**
 * Lifecycle of the `orchestrator` storage domain.
 *
 * `domain.open()` is a single-open-per-name facility: two fibers (an old one
 * draining its teardown and the reloaded one) can briefly overlap, so the
 * open retries the transient `already-open` rejection (10 x 100ms) instead of
 * failing the whole plugin on a reload race. The returned handle owns the
 * domain and the caller closes it from its fiber disposer; `closeDomain` is
 * idempotent so a double close (fiber disposed while a late open settles) is a
 * no-op.
 *
 * Per-fiber caches are keyed by the object the caller passes (the
 * `ctx.inject(['storageDomain'], ...)` child context), never by the facility:
 * this module's ESM instance survives host-half reloads, while the child
 * context is fresh per fiber, so a failed open is cached only for the fiber
 * that produced it.
 *
 * Two bare specifiers are imported here and declared in the bundle's
 * `peerDependencies`: `zod` (durable record validation) and
 * `@deepseek-ai/dsh-storage-domain` (`defineDomain`). The running DSH host
 * resolves both from its own installation, which is what keeps error identity
 * and schema behavior on the host copy. The schema declarations themselves live
 * in the dependency-free `domain-schema.js`, so the Electron-as-node verifier
 * can rebuild the exact same spec (see `scripts/verify-domain-schema.mjs`).
 */
import { defineDomain } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'

import {
  DOMAIN_NAME,
  DOMAIN_VERSION,
  TABLE_NAMES,
  buildDomainSpec,
  buildValueSchemas,
} from './domain-schema.js'

export { DOMAIN_NAME, DOMAIN_VERSION, TABLE_NAMES }

/** `already-open` retry budget for a fiber racing its predecessor's close. */
const OPEN_ATTEMPTS = 10
const OPEN_RETRY_MS = 100

/** The exact schemas the domain declaration uses (exported for diagnostics/tests). */
export const domainSchemas = buildValueSchemas({ z })

/** The single declaration instance shared by every open of this domain. */
export const domainSpec = buildDomainSpec({ z, defineDomain, schemas: domainSchemas })

/** Per-caller open state; `pending` caches both a success and a failure. */
const openStates = new WeakMap()
/** Reverse handle -> caller mapping used by `closeDomain` to drop the cache. */
const handleOwners = new WeakMap()
/** Handles already closed through this module; repeat closes are no-ops. */
const closedHandles = new WeakSet()

/**
 * Open the `orchestrator` domain once per plugin fiber.
 *
 * @param {object} storageCtx context that carries `storageDomain` (the
 *   `ctx.inject(['storageDomain', ...])` child context), or the facility itself
 * @returns {Promise<{domain: object, openedAt: number}>} the opened domain handle
 */
export function openDomain(storageCtx) {
  const facility = facilityOf(storageCtx)
  if (facility === undefined) {
    return Promise.reject(domainFailure('storage-service', 'ctx.storageDomain 服务不可用'))
  }

  const cached = openStates.get(storageCtx)
  if (cached !== undefined && cached.pending !== undefined) return cached.pending

  const state = { pending: undefined }
  openStates.set(storageCtx, state)

  // `pending` stays assigned on failure, so the rejection is cached for this
  // fiber and later requests do not retry a broken medium.
  state.pending = (async () => {
    const domain = await openWithRetry(facility)
    const handle = { domain, openedAt: Date.now() }
    handleOwners.set(handle, storageCtx)
    return handle
  })()

  return state.pending
}

/**
 * Close a handle returned by {@link openDomain}. Idempotent: a second close of
 * the same handle (or a handle whose close already failed and was retried) is a
 * no-op, and a fresh fiber is free to open the domain again.
 *
 * @param {object|undefined} handle result of `openDomain()`
 * @returns {Promise<void>}
 */
export async function closeDomain(handle) {
  const domain = handle?.domain
  if (domain === undefined || domain === null) return
  if (closedHandles.has(handle)) return
  closedHandles.add(handle)

  const owner = handleOwners.get(handle)
  try {
    if (typeof domain.close === 'function') await domain.close()
  } finally {
    handleOwners.delete(handle)
    if (owner !== undefined) openStates.delete(owner)
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Accept either the injected child context or the facility handle itself.
 *
 * Cordis throws on an un-injected service property (`cannot get property "x"
 * without inject`), so probing `storageCtx.open` on a plain context must stay
 * inside try/catch: the injected `storageDomain` property is the supported
 * path, and the direct-facility form exists for tests/tools only.
 */
function facilityOf(storageCtx) {
  if (storageCtx === null || storageCtx === undefined) return undefined
  let facility
  try {
    facility = storageCtx.storageDomain
  } catch {
    facility = undefined
  }
  if (facility !== null && facility !== undefined && typeof facility.open === 'function') return facility
  try {
    return typeof storageCtx.open === 'function' ? storageCtx : undefined
  } catch {
    return undefined
  }
}

async function openWithRetry(facility) {
  let lastError
  for (let attempt = 1; attempt <= OPEN_ATTEMPTS; attempt += 1) {
    try {
      return await facility.open(domainSpec)
    } catch (error) {
      lastError = error
      if (error?.code !== 'already-open' || attempt === OPEN_ATTEMPTS) break
      await delay(OPEN_RETRY_MS)
    }
  }

  throw domainFailure(
    'open-domain',
    `storage domain '${DOMAIN_NAME}' v${DOMAIN_VERSION} 打开失败：${errorMessage(lastError)}`,
    { code: typeof lastError?.code === 'string' ? lastError.code : undefined, cause: lastError },
  )
}

function domainFailure(stage, message, options = {}) {
  const error = new Error(message, options.cause === undefined ? undefined : { cause: options.cause })
  error.name = 'OrchestratorDomainError'
  error.stage = stage
  if (options.code !== undefined) error.code = options.code
  return error
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}
