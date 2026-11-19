/**
 * Resolve (or lazily create) an ordinary conversation that can act as the
 * driver for node sessions in a project workspace.
 *
 * The orchestrator is a global surface: node conversations must work even when
 * the user never opened a session in that workspace. This module is the only
 * place that bridges that gap, so it stays a plain injectable function and is
 * testable without the host.
 *
 * Contract:
 *   - A live Agent whose `session.header.cwd` equals the project cwd wins.
 *   - Otherwise the ordinary Session controller creates a workspace-attached
 *     conversation (or a cwd-only one when the directory is not a registered
 *     workspace); it is then polled until it is live in the Agent registry.
 *   - Concurrent calls for the same cwd share one promise.
 *   - Every failure returns `{ok:false, code:'driver-unavailable'}`; it never
 *     throws and never leaks exception text.
 */

const DEFAULT_WAIT = Object.freeze({ attempts: 20, intervalMs: 100 })
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

/**
 * @param {object} deps
 * @param {{list?: Function, get?: Function}} deps.agents host agents service
 * @param {{create?: Function}} [deps.sessionController] ordinary-session controller
 * @param {{resolveByPath?: Function}} [deps.workspaceRegistry] workspace lookup
 * @param {(message: string) => void} [deps.log] static warning sink
 * @param {{attempts?: number, intervalMs?: number}} [deps.wait] live-agent poll
 * @param {(ms: number) => Promise<void>} [deps.delay] test seam
 * @returns {(cwd: string) => Promise<{ok: true, sessionId: string} | {ok: false, code: 'driver-unavailable'}>}
 */
export function createDriverEnsurer({ agents, sessionController, workspaceRegistry, log, wait, delay = sleep } = {}) {
  const poll = {
    attempts: Number.isInteger(wait?.attempts) && wait.attempts > 0 ? wait.attempts : DEFAULT_WAIT.attempts,
    intervalMs: Number.isFinite(wait?.intervalMs) && wait.intervalMs >= 0 ? wait.intervalMs : DEFAULT_WAIT.intervalMs,
  }
  const inflight = new Map()

  const liveIn = (cwd) => {
    let list
    try {
      list = typeof agents?.list === 'function' ? agents.list() : []
    } catch {
      list = []
    }
    return (Array.isArray(list) ? list : [])
      .find(agent => agent?.session?.header?.cwd === cwd)
  }

  const waitForLive = async (sessionId) => {
    for (let attempt = 0; attempt < poll.attempts; attempt += 1) {
      let agent
      try {
        agent = typeof agents?.get === 'function' ? agents.get(sessionId) : undefined
      } catch {
        agent = undefined
      }
      if (agent?.session !== undefined) return agent
      if (attempt < poll.attempts - 1) await delay(poll.intervalMs)
    }
    return undefined
  }

  return async function ensureDriver(cwd) {
    if (typeof cwd !== 'string' || cwd === '') return { ok: false, code: 'driver-unavailable' }
    const live = liveIn(cwd)
    if (live !== undefined && typeof live.id === 'string' && live.id !== '') {
      return { ok: true, sessionId: live.id }
    }
    if (typeof sessionController?.create !== 'function') return { ok: false, code: 'driver-unavailable' }
    const running = inflight.get(cwd)
    if (running !== undefined) return running

    const promise = (async () => {
      try {
        let workspace
        try {
          workspace = typeof workspaceRegistry?.resolveByPath === 'function'
            ? await workspaceRegistry.resolveByPath(cwd)
            : undefined
        } catch {
          workspace = undefined
        }
        const created = await sessionController.create(
          workspace === undefined ? { cwd } : { workspaceId: workspace.id },
        )
        const sessionId = typeof created?.sessionId === 'string' ? created.sessionId : ''
        if (sessionId === '') return { ok: false, code: 'driver-unavailable' }
        const agent = await waitForLive(sessionId)
        if (agent === undefined) return { ok: false, code: 'driver-unavailable' }
        return { ok: true, sessionId }
      } catch {
        log?.('[orchestrator] 无法为项目工作区准备驱动会话')
        return { ok: false, code: 'driver-unavailable' }
      }
    })().finally(() => { inflight.delete(cwd) })
    inflight.set(cwd, promise)
    return promise
  }
}
