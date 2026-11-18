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
 * The domain declaration needs the host's `zod` and
 * `@deepseek-ai/dsh-storage-domain` (both are declared as peer dependencies).
 * They are imported LAZILY (`hostDomainDeclaration()`), never at module load:
 * plain Node cannot resolve those bare specifiers, and a static import would
 * make this module — and its single-flight/retry/close logic — untestable under
 * `node --test`. Tests inject a sentinel `spec` instead (see
 * `openDomain(storageCtx, options)`), while `index.js` passes nothing and gets
 * the real host declaration on the first open.
 *
 * The schema declarations themselves live in the dependency-free
 * `domain-schema.js`, so the Electron-as-node verifier rebuilds the exact same
 * spec with the installed app.asar's own zod/defineDomain.
 */
import {
  DOMAIN_NAME,
  DOMAIN_VERSION,
  TABLE_NAMES,
  buildDomainSpec,
  buildValueSchemas,
} from './domain-schema.js'

export { DOMAIN_NAME, DOMAIN_VERSION, TABLE_NAMES }

/** Default `already-open` retry budget for a fiber racing its predecessor's close. */
export const OPEN_ATTEMPTS = 10
export const OPEN_RETRY_MS = 100

/** Per-caller open state; `pending` caches both a success and a failure. */
const openStates = new WeakMap()
/** Reverse handle -> caller mapping used by `closeDomain` to drop the cache. */
const handleOwners = new WeakMap()
/** Handles already closed through this module; repeat closes are no-ops. */
const closedHandles = new WeakSet()

let hostDeclarationPromise
let hostDeclaration

/**
 * Lazily import the host's peer dependencies and build the domain declaration
 * once per module instance. A rejection is cached: a broken host import will
 * not be retried on every open.
 *
 * @returns {Promise<{z: object, defineDomain: Function, schemas: object, spec: object}>}
 */
export function hostDomainDeclaration() {
  if (hostDeclaration !== undefined) return Promise.resolve(hostDeclaration)
  hostDeclarationPromise ??= (async () => {
    const [zodModule, domainModule] = await Promise.all([
      import('zod'),
      import('@deepseek-ai/dsh-storage-domain'),
    ])
    hostDeclaration = makeDomainDeclaration({
      z: zodModule.z,
      defineDomain: domainModule.defineDomain,
    })
    return hostDeclaration
  })()
  return hostDeclarationPromise
}

/**
 * Build one declaration from an injected dependency pair (host imports, or a
 * test's zod/defineDomain doubles).
 *
 * @param {{z: object, defineDomain: Function}} deps
 * @returns {{schemas: object, spec: object}}
 */
export function makeDomainDeclaration({ z, defineDomain } = {}) {
  if (typeof defineDomain !== 'function') {
    throw new TypeError('makeDomainDeclaration({ defineDomain }) requires the storage-domain defineDomain helper')
  }
  const schemas = buildValueSchemas({ z })
  const spec = buildDomainSpec({ z, defineDomain, schemas })
  return { schemas, spec }
}

/**
 * Open the `orchestrator` domain once per plugin fiber.
 *
 * @param {object} storageCtx context that carries `storageDomain` (the
 *   `ctx.inject(['storageDomain', ...])` child context), or the facility itself
 * @param {object} [options] test seams; `index.js` passes nothing
 * @param {object} [options.spec] prebuilt domain spec (skips the host import)
 * @param {object} [options.z] zod namespace + `options.defineDomain` to build a spec
 * @param {number} [options.openAttempts] retry budget override
 * @param {number} [options.openRetryMs] retry delay override
 * @param {(ms: number) => Promise<void>} [options.delay] delay override
 * @returns {Promise<{domain: object, openedAt: number}>} the opened domain handle
 */
export function openDomain(storageCtx, options = {}) {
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
    const declaration = await resolveDeclaration(options)
    const domain = await openWithRetry(facility, declaration.spec, options)
    const handle = { domain, openedAt: Date.now() }
    handleOwners.set(handle, storageCtx)
    return handle
  })()

  return state.pending
}

/**
 * Close a handle returned by {@link openDomain}. Idempotent: a second close of
 * the same handle is a no-op, and a fresh fiber is free to open the domain
 * again.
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

async function resolveDeclaration(options) {
  if (options !== null && options !== undefined && typeof options === 'object') {
    if (options.spec !== undefined) return { spec: options.spec }
    if (options.z !== undefined && options.defineDomain !== undefined) {
      return makeDomainDeclaration(options)
    }
  }
  return hostDomainDeclaration()
}

function retryOptions(options) {
  const attempts = Number.isInteger(options?.openAttempts) && options.openAttempts > 0
    ? options.openAttempts
    : OPEN_ATTEMPTS
  const retryMs = Number.isFinite(options?.openRetryMs) && options.openRetryMs >= 0
    ? options.openRetryMs
    : OPEN_RETRY_MS
  const delayFn = typeof options?.delay === 'function' ? options.delay : delay
  return { attempts, retryMs, delayFn }
}

async function openWithRetry(facility, spec, options) {
  const { attempts, retryMs, delayFn } = retryOptions(options)
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await facility.open(spec)
    } catch (error) {
      lastError = error
      if (error?.code !== 'already-open' || attempt === attempts) break
      await delayFn(retryMs)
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
