/**
 * Per-project planner/driver Agent.
 *
 * A project gets one ordinary Session whose `cwd` is the project workspace; the
 * session is either attached to that workspace (when the paths match) or
 * created cwd-only. `session.header.cwd` is the workspace-write boundary, so
 * this agent cannot write outside the project directory once pinned.
 *
 * The planner is persisted on the project (`plannerSessionId` +
 * `plannerSandboxPinned`) instead of borrowing a random live conversation.
 * Node sessions will use this agent as their parent (P3), and plan prompts are
 * queued to it directly.
 *
 * Safety: a newly created session inherits the deployment/permission default,
 * which may be `danger-full-access`. The service therefore appends
 * `sandbox/mode = workspace-write` before returning success. If the pin fails,
 * it returns an error and callers must not prompt the agent.
 */

import { PLANNER_PRESET_ID, createSessionWithPresetFallback } from './agent-presets.js'

const DEFAULT_WAIT = Object.freeze({ attempts: 20, intervalMs: 100 })
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
const fail = (code, message) => ({ ok: false, code, message })

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * @param {object} deps
 * @param {object} deps.store orchestrator store (`getProject`/`updateProject`)
 * @param {{get?: Function, list?: Function}} deps.agents host agents service
 * @param {{create?: Function, resolveAgent?: Function}} deps.sessionController
 * @param {{resolveByPath?: Function}} [deps.workspaceRegistry]
 * @param {string} [deps.sandboxMode] pinned mode (default workspace-write)
 * @param {{attempts?: number, intervalMs?: number}} [deps.wait]
 * @param {(ms: number) => Promise<void>} [deps.delay] test seam
 * @returns {{ensureProjectAgent: (projectId: string) => Promise<object>}}
 */
export function createProjectAgentService({
  store,
  agents,
  sessionController,
  workspaceRegistry,
  sandboxMode = 'workspace-write',
  wait,
  delay = sleep,
  onPresetFallback,
} = {}) {
  if (store === null || store === undefined || typeof store.getProject !== 'function') {
    throw new TypeError('createProjectAgentService({ store }) requires the orchestrator store')
  }
  if (agents === null || agents === undefined || typeof agents.get !== 'function') {
    throw new TypeError('createProjectAgentService({ agents }) requires agents.get')
  }
  if (typeof sandboxMode !== 'string' || sandboxMode === '') {
    throw new TypeError('createProjectAgentService({ sandboxMode }) must be a non-empty string')
  }
  const poll = {
    attempts: Number.isInteger(wait?.attempts) && wait.attempts > 0 ? wait.attempts : DEFAULT_WAIT.attempts,
    intervalMs: Number.isFinite(wait?.intervalMs) && wait.intervalMs >= 0 ? wait.intervalMs : DEFAULT_WAIT.intervalMs,
  }
  const inflight = new Map()

  const liveAgent = (sessionId) => {
    let agent
    try {
      agent = agents.get(sessionId)
    } catch {
      agent = undefined
    }
    return agent !== null && agent !== undefined && agent.session !== undefined ? agent : undefined
  }

  const waitForLive = async (sessionId) => {
    for (let attempt = 0; attempt < poll.attempts; attempt += 1) {
      const agent = liveAgent(sessionId)
      if (agent !== undefined) return agent
      if (attempt < poll.attempts - 1) await delay(poll.intervalMs)
    }
    return undefined
  }

  /** Prefer a live Agent; otherwise ask the session controller to resolve/resume it. */
  const resolveAgent = async (sessionId) => {
    const live = liveAgent(sessionId)
    if (live !== undefined) return live
    if (typeof sessionController?.resolveAgent !== 'function') return undefined
    try {
      const result = await sessionController.resolveAgent(sessionId)
      if (isObject(result) && result.agent !== undefined && result.agent.session !== undefined) return result.agent
    } catch {
      /* not found/busy: caller may create a fresh planner */
    }
    return undefined
  }

  const pinSandbox = (agent) => {
    const append = agent?.session?.append
    if (typeof append !== 'function') return false
    try {
      append.call(agent.session, 'sandbox/mode', { mode: sandboxMode })
      return true
    } catch {
      return false
    }
  }

  const persist = async (projectId, patch) => {
    if (typeof store.updateProject !== 'function') return false
    let result
    try {
      result = await store.updateProject(projectId, patch)
    } catch {
      return false
    }
    return result !== null && result !== undefined && result.ok === true
  }

  /**
   * The project planner is intentionally workspace-less: it is a project agent,
   * not a member of the workspace session list. Its cwd is the write boundary,
   * and the orchestrator opens it by id. Detach an older planner if a previous
   * build attached it to a workspace.
   */
  const detachFromWorkspaces = async (sessionId) => {
    let list
    try {
      list = typeof workspaceRegistry?.list === 'function' ? workspaceRegistry.list() : []
    } catch {
      list = []
    }
    for (const workspace of Array.isArray(list) ? list : []) {
      if (!Array.isArray(workspace?.sessionIds) || !workspace.sessionIds.includes(sessionId)) continue
      if (typeof workspace.detachSession !== 'function') continue
      try {
        await workspace.detachSession(sessionId)
      } catch {
        /* best effort: a stale workspace membership must not break planning */
      }
    }
  }

  const renamePlanner = async (sessionId, project) => {
    if (typeof sessionController?.rename !== 'function') return
    try {
      await sessionController.rename({ sessionId, title: `[编排] ${project.name}` })
    } catch {
      /* title is cosmetic; the project still stores the authoritative id */
    }
  }

  const createPlanner = async (project) => {
    if (typeof sessionController?.create !== 'function') return fail('planner-unavailable', '项目主控会话服务不可用')
    // Always cwd-only: never attach the project agent to the workspace's
    // conversation list. `cwd` remains the sandbox boundary.
    let created
    try {
      // P4 token 压缩：planner 用窄 preset（只读探索 + orch_* 规划工具）；preset
      // 不可用时回退默认 preset 建会话，保证旧宿主/未装 preset 的环境照常规划。
      created = await createSessionWithPresetFallback(sessionController, { cwd: project.cwd }, PLANNER_PRESET_ID, onPresetFallback)
    } catch {
      return fail('planner-unavailable', '项目主控会话创建失败')
    }
    const sessionId = typeof created?.sessionId === 'string' ? created.sessionId : ''
    if (sessionId === '') return fail('planner-unavailable', '项目主控会话创建失败')
    const agent = await waitForLive(sessionId)
    if (agent === undefined) {
      await persist(project.id, { plannerSessionId: sessionId, plannerSandboxPinned: false })
      return fail('planner-unavailable', '项目主控会话未就绪')
    }
    const pinned = pinSandbox(agent)
    if (!pinned) {
      await persist(project.id, { plannerSessionId: sessionId, plannerSandboxPinned: false })
      return fail('planner-sandbox-unpinned', '项目主控会话无法固定 workspace-write')
    }
    await detachFromWorkspaces(sessionId)
    await renamePlanner(sessionId, project)
    const written = await persist(project.id, { plannerSessionId: sessionId, plannerSandboxPinned: true })
    if (!written) return fail('storage-failed', '项目主控会话写入失败')
    return { ok: true, sessionId, created: true, sandboxPinned: true }
  }

  return {
    /** Best-effort startup/upgrade repair: detach/title persisted planners without prompting them. */
    async reconcilePlanners() {
      if (typeof store.listProjects !== 'function') return
      let projects
      try {
        projects = store.listProjects()
      } catch {
        return
      }
      for (const project of Array.isArray(projects) ? projects : []) {
        if (typeof project?.plannerSessionId !== 'string' || project.plannerSessionId === '') continue
        await detachFromWorkspaces(project.plannerSessionId)
        await renamePlanner(project.plannerSessionId, project)
      }
    },

    /**
     * Return the live project planner, creating it lazily. Reuses persisted id
     * when it can be resolved; always ensures the sandbox pin on the live agent.
     *
     * @param {string} projectId
     * @returns {Promise<{ok: true, sessionId: string, created: boolean, sandboxPinned: true} | {ok: false, code: string, message?: string}>}
     */
    async ensureProjectAgent(projectId) {
      if (typeof projectId !== 'string' || projectId === '') return fail('unknown-project', '项目不存在')
      const project = store.getProject(projectId)
      if (project === undefined || project === null) return fail('unknown-project', '项目不存在')
      const running = inflight.get(projectId)
      if (running !== undefined) return running

      const promise = (async () => {
        if (typeof project.plannerSessionId === 'string' && project.plannerSessionId !== '') {
          const existing = await resolveAgent(project.plannerSessionId)
          if (existing !== undefined) {
            const pinned = pinSandbox(existing)
            if (!pinned) return fail('planner-sandbox-unpinned', '项目主控会话无法固定 workspace-write')
            await detachFromWorkspaces(project.plannerSessionId)
            await renamePlanner(project.plannerSessionId, project)
            if (project.plannerSandboxPinned !== true) {
              await persist(projectId, { plannerSessionId: project.plannerSessionId, plannerSandboxPinned: true })
            }
            return { ok: true, sessionId: project.plannerSessionId, created: false, sandboxPinned: true }
          }
        }
        return createPlanner(project)
      })().finally(() => { inflight.delete(projectId) })
      inflight.set(projectId, promise)
      return promise
    },
  }
}
