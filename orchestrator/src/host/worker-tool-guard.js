/**
 * Worker 全局工具白名单的宿主侧执行器（token 压缩 P2）。
 *
 * 为什么用 `agent/created` 而不是在 `sessions.js` 建会话时顺手 restrict：
 * `tools.restrict` 是**运行时层**，不随会话持久化；continuable 节点会话在每次
 * attempt 之间会被释放，下一次 `subagents.sendMessage` 唤醒时由宿主内部 resume，
 * 我们的会话服务看不到那次创建。`agent/created` 在宿主「新建 + 冷恢复」两条
 * 路径都会触发（DSH 内置的 goal / permission-presets 也在这里做 per-agent 初始化），
 * 且监听器先于排队工作执行，正好在首轮请求前把工具面收窄。
 *
 * 只处理 `session.header.agentPreset === 'orchestrator-worker'` 的会话：
 * 那是本插件 `sessions.js` 创建 worker 时显式指定的 preset。preset 回退（旧宿主）
 * 的会话 header 没有这个值，保持旧行为，不会被误伤。
 */

import {
  PLANNER_PRESET_ID,
  REVIEWER_PRESET_ID,
  WORKER_PRESET_ID,
  hasExplicitWorkerGroups,
  projectNeedsBrowserTools,
  roleToolRestriction,
} from './worker-tools.js'

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** 去掉结尾分隔符（macOS/Linux 都只用到 '/'，但配置里可能带尾斜杠）。 */
function trimSlash(path) {
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
}

/** cwd 是否落在 projectRoot 内（项目根自身或其子目录，含 .orchestrator/iso 副本）。 */
function isWithin(cwd, projectRoot) {
  const root = trimSlash(projectRoot)
  if (root === '') return false
  return cwd === root || cwd.startsWith(root.endsWith('/') ? root : `${root}/`)
}

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store（只用到 `listProjects()`；缺失时按无项目处理）
 * @param {object} deps.tools 宿主 tools 服务（只用到 `definitions()` 取全局工具名）
 * @param {string} [deps.workerPreset] worker preset id（测试可覆盖；默认 orchestrator-worker）
 * @param {(error: unknown) => void} [deps.onError] 收窄失败观测回调（失败不阻断执行）
 * @returns {{handleAgentCreated: (payload: {agent?: object}) => boolean, applyLiveAgents: (agents?: object) => number}}
 */
export function createWorkerToolGuard({ store, tools, workerPreset = WORKER_PRESET_ID, onError } = {}) {
  const report = (error) => {
    try {
      if (typeof onError === 'function') onError(error)
    } catch {
      // 观测回调失败不影响执行
    }
  }

  /** 按 cwd 找项目：隔离副本在项目根之下，取最长匹配根。 */
  const projectForCwd = (cwd) => {
    if (typeof cwd !== 'string' || cwd === '' || typeof store?.listProjects !== 'function') return undefined
    let projects
    try {
      projects = store.listProjects()
    } catch (error) {
      report(error)
      return undefined
    }
    let matched
    for (const project of Array.isArray(projects) ? projects : []) {
      const root = typeof project?.cwd === 'string' ? project.cwd : ''
      if (root === '' || !isWithin(cwd, root)) continue
      if (matched === undefined || trimSlash(root).length > trimSlash(matched.cwd).length) matched = project
    }
    return matched
  }

  /**
   * worker 的「有效项目配置」：项目没显式配置 workerTools.groups 时，自动探测
   * 是否需要浏览器能力（页面节点/视觉验收），需要则自动放行 `browser` 能力组，
   * 让 worker 用 chrome_* 做视觉验收，而不是用 bash 自拼 headless Chrome 反复截图
   * （真机测试3：worker 自拼截图循环单节点烧到 43 万 tokens）。
   * 用户显式配置 groups（包括空数组）时完全尊重配置，不再自动加。
   */
  const effectiveWorkerProject = (project) => {
    if (!isPlainObject(project) || hasExplicitWorkerGroups(project)) return project
    try {
      if (typeof store?.listNodes !== 'function') return project
      const nodes = store.listNodes(project.id)
      if (!projectNeedsBrowserTools(nodes)) return project
      const settings = isPlainObject(project.settings) ? project.settings : {}
      const workerTools = isPlainObject(settings.workerTools) ? settings.workerTools : {}
      const groups = Array.isArray(workerTools.groups) ? [...workerTools.groups] : []
      if (!groups.includes('browser')) groups.push('browser')
      return { ...project, settings: { ...settings, workerTools: { ...workerTools, groups } } }
    } catch (error) {
      report(error)
      return project
    }
  }

  /** 当前宿主的全局工具名（restrict 只接受这些名字，未知名字会抛错）。 */
  const availableGlobalTools = () => {
    try {
      const definitions = tools?.definitions?.()
      if (!Array.isArray(definitions)) return []
      return definitions.map((definition) => (isPlainObject(definition) ? definition.name : undefined)).filter((name) => typeof name === 'string' && name !== '')
    } catch (error) {
      report(error)
      return []
    }
  }

  /** 按会话角色判断要收窄的工具面；不认识的会话返回 undefined（不动）。 */
  const roleOf = (agent, header) => {
    if (header.agentPreset === workerPreset) return 'worker'
    if (header.agentPreset === PLANNER_PRESET_ID) return 'planner'
    if (header.agentPreset === REVIEWER_PRESET_ID) return 'reviewer'
    // preset 回退的旧 planner（仍继承父 preset）：按项目登记的 plannerSessionId 识别，
    // 保证回退时至少也能拿到全局工具收窄（读写/规划工具来自继承的父 preset）。
    const project = projectForCwd(header.cwd)
    if (typeof agent?.id === 'string' && project?.plannerSessionId === agent.id) return 'planner'
    return undefined
  }

  /** 对单个已 live 的 agent 应用白名单；返回是否真的下发了 restrict。 */
  const apply = (agent) => {
    try {
      const header = agent?.session?.header
      if (!isPlainObject(header)) return false
      const role = roleOf(agent, header)
      if (role === undefined) return false
      const restrict = agent?.ctx?.tools?.restrict
      if (typeof restrict !== 'function') return false
      const project = projectForCwd(header.cwd)
      const restriction = roleToolRestriction({
        role,
        project: role === 'worker' ? effectiveWorkerProject(project) : project,
        availableTools: availableGlobalTools(),
      })
      if (restriction === null) return false
      restrict.call(agent.ctx.tools, restriction)
      return true
    } catch (error) {
      // restrict 抛错（工具清单竞态/宿主版本差异）时保持旧行为，不影响建会话。
      report(error)
      return false
    }
  }

  return {
    /** `agent/created` 监听：新建与冷恢复都会走这里。 */
    handleAgentCreated(payload) {
      return apply(isPlainObject(payload) ? payload.agent : undefined)
    },
    /**
     * 插件热重载/晚装载时的补扫：对已经 live 的 worker agent 补一次 restrict。
     * @returns {number} 实际下发的数量
     */
    applyLiveAgents(agents) {
      try {
        const list = typeof agents?.list === 'function' ? agents.list() : []
        let applied = 0
        for (const agent of Array.isArray(list) ? list : []) if (apply(agent)) applied += 1
        return applied
      } catch (error) {
        report(error)
        return 0
      }
    },
  }
}
