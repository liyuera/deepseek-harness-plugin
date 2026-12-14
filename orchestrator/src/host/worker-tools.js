/**
 * Worker 全局工具白名单（token 压缩 P2）。
 *
 * 背景（按上次项目 4 的请求头拆账）：节点 worker 继承的 profile 会注册一大批
 * **全局**工具（profile bundle 级，preset 管不到）：`cua`、`chrome_*`、`wx_mp_*`、
 * `orch_*` 管理面、`mr_*`、`plugin_manager`、MCP 资源工具……实测单请求约
 * 74k 字符（≈18k tokens）的 schema 对节点 worker 没有用。它们不能靠 preset 去掉，
 * 只能在 agent 作用域用 `agent.ctx.tools.restrict({ allow })` 收窄；restrict 是
 * **运行时层**（不落库、重启丢失），所以要覆盖「新建」和「冷恢复」两条路径
 * （见 `worker-tool-guard.js` 的 `agent/created` 监听）。
 *
 * 默认只放行 `orch_submit_result`（claim 是节点执行闭环的唯一必要全局工具）。
 * 需要浏览器 / GUI / 小程序能力的项目，在项目 `settings.workerTools` 里声明能力组：
 *
 *   workerTools: {
 *     mode: 'minimal',                 // 'minimal'（默认）| 'inherit'（不收窄，旧行为）
 *     groups: ['browser', 'gui'],      // 能力组：browser/gui/miniprogram
 *     allow: ['chrome_tabs'],          // 追加精确工具名（仍受 available 过滤）
 *     deny: ['some_tool'],             // 从默认集里再排除（不能排除 claim 工具）
 *   }
 *
 * 本模块是纯逻辑：不读 store、不碰 ctx，方便离线测试；实际下发出
 * `worker-tool-guard.js` 完成（读项目配置 + 取可用全局工具名 + 调 restrict）。
 */

import { PLANNER_PRESET_ID, REVIEWER_PRESET_ID, WORKER_PRESET_ID } from './agent-presets.js'

/** 三个角色的 preset id（与 `presets/orchestrator-worker.patch.yml` 的 config.id 一致）。 */
export { PLANNER_PRESET_ID, REVIEWER_PRESET_ID, WORKER_PRESET_ID }

/** 节点闭环必须保留的全局工具：没有它 worker 无法 claim，引擎会一直等到超时。 */
export const CLAIM_TOOL_NAME = 'orch_submit_result'

/** 默认放行的全局工具（只有 claim）。 */
export const DEFAULT_WORKER_GLOBAL_TOOLS = Object.freeze([CLAIM_TOOL_NAME])

/**
 * 能力组：按前缀/精确名从「当前可用的全局工具」里展开。
 * 分组只表达能力面，不写死具体工具名——插件升级增删工具时自动跟随。
 */
export const WORKER_TOOL_GROUPS = Object.freeze({
  browser: Object.freeze({ prefixes: Object.freeze(['chrome_']) }),
  gui: Object.freeze({ prefixes: Object.freeze([]), names: Object.freeze(['cua']) }),
  miniprogram: Object.freeze({ prefixes: Object.freeze(['wx_mp_']) }),
})

export const WORKER_TOOL_GROUP_KEYS = Object.freeze(Object.keys(WORKER_TOOL_GROUPS))

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const stringArray = (value) => (Array.isArray(value)
  ? value.filter((item) => typeof item === 'string').map((item) => item.trim()).filter((item) => item !== '')
  : [])

/**
 * 归一项目 settings.workerTools（项目配置可能来自旧记录/手工 JSON，不能盲信）。
 *
 * @param {object|undefined} project 项目记录
 * @returns {{mode: 'minimal'|'inherit', groups: string[], allow: string[], deny: string[]}}
 */
export function workerToolPolicy(project) {
  const raw = isPlainObject(project) && isPlainObject(project.settings) ? project.settings.workerTools : undefined
  if (!isPlainObject(raw)) return { mode: 'minimal', groups: [], allow: [], deny: [] }
  const groups = stringArray(raw.groups).filter((group) => WORKER_TOOL_GROUP_KEYS.includes(group))
  return {
    mode: raw.mode === 'inherit' ? 'inherit' : 'minimal',
    groups,
    allow: stringArray(raw.allow),
    deny: stringArray(raw.deny).filter((name) => name !== CLAIM_TOOL_NAME),
  }
}

/**
 * Worker preset 自带的工具名（ancestor / preset scope 里的工具）。
 *
 * 这些名字永远不会写进 restrict 的 deny 列表：`tools.restrict` 的限制会作用到
 * **所有 ancestor scope**（global + preset 生成的作用域），用 allow 白名单会把
 * preset 的 bash/fs 工具一起挡掉（真机踩过：worker 只剩 orch_submit_result，
 * 节点直接 TOOLING_UNAVAILABLE）。deny 只针对 profile 全局工具，preset 工具保持可见。
 */
export const WORKER_PRESET_TOOL_NAMES = Object.freeze([
  'bash',
  'pwsh',
  'read',
  'read_image',
  'write',
  'edit',
  'apply_patch',
  'glob',
  'grep',
])

/**
 * 计算 restrict 过滤器：用 **deny 列表**实现白名单——deny 掉「当前 profile 全局
 * 工具」里不需要的部分，preset 自带的祖先作用域工具永不进 deny。
 *
 * 不能改用 `allow`：`tools.restrict` 的限制会作用到 scope 链上的所有层
 * （global + preset 生成的作用域），allow 会把 preset 的 bash/fs 工具一起 mask。
 *
 * available 为空（宿主拿不到全局工具清单）或没有可 deny 的工具时返回 `null`
 * （不收窄，保持旧行为）。
 *
 * @param {Iterable<string>} available 当前宿主的全局工具名
 * @param {Set<string>} keep 要保留的全局工具名（其余全部 deny）
 * @returns {{deny: string[]} | null}
 */
function composeDenyRestriction(available, keep) {
  const presetTools = new Set(WORKER_PRESET_TOOL_NAMES)
  const deny = []
  for (const name of available) {
    if (keep.has(name) || presetTools.has(name)) continue
    deny.push(name)
  }
  if (deny.length === 0) return null
  return { deny: deny.sort() }
}

/**
 * 计算 worker 的 restrict 过滤器（P2）。
 *
 * 返回 `null` 表示「不收窄」（项目选择 inherit，或当前宿主拿不到全局工具清单、
 * 或 claim 工具不在全局清单里——此时宁可保持旧行为，也不能把 claim 一起挡掉）。
 *
 * @param {{project?: object, availableTools?: string[]}} input
 *   availableTools：当前宿主的全局工具名（来自 tools.definitions()，调用方负责取）
 * @returns {{deny: string[]} | null}
 */
export function workerToolRestriction({ project, availableTools } = {}) {
  const policy = workerToolPolicy(project)
  if (policy.mode === 'inherit') return null
  const available = new Set(stringArray(availableTools))
  // claim 工具缺失（插件未装/宿主服务未就绪）时不收窄：restrict 会连 claim 一起挡掉。
  if (!available.has(CLAIM_TOOL_NAME)) return null

  const userDeny = new Set(policy.deny)
  const keep = new Set()
  for (const name of DEFAULT_WORKER_GLOBAL_TOOLS) {
    if (available.has(name) && !userDeny.has(name)) keep.add(name)
  }
  // deny 不能挡住 claim：claim 是执行闭环的硬依赖（settings 校验也会拒绝，这里再兜一次）。
  keep.add(CLAIM_TOOL_NAME)
  for (const group of policy.groups) {
    const definition = WORKER_TOOL_GROUPS[group]
    if (definition === undefined) continue
    for (const name of available) {
      if (keep.has(name)) continue
      const matched = (definition.names ?? []).includes(name)
        || (definition.prefixes ?? []).some((prefix) => name.startsWith(prefix))
      if (matched && !userDeny.has(name)) keep.add(name)
    }
  }
  for (const name of policy.allow) {
    if (available.has(name) && !userDeny.has(name)) keep.add(name)
  }
  return composeDenyRestriction(available, keep)
}

/** planner 保留的全局工具前缀：项目规划/状态面（orch_*）。 */
export const PLANNER_GLOBAL_TOOL_PREFIXES = Object.freeze(['orch_'])

/**
 * 「需要视觉核对/浏览器能力」的信号：UI 交付物（page/component），或验收/目标/
 * checks 里明确要求浏览器打开、视觉核对、截图、渲染还原、样式/布局等。
 *
 * 设计原则：**保证工程质量的 token 该花就花**——页面/组件类项目默认给 worker
 * 浏览器能力，让它真正看效果、多轮迭代视觉质量；这里不做"只准一轮"之类的限制。
 * 显式 `workerTools.groups` 配置永远优先（可加可减）。
 */
const VISUAL_NODE_PATTERN = /视觉|截图|screenshot|visual|渲染还原|样式还原|像素|响应式布局|responsive|playwright|puppeteer|浏览器|browser|页面|界面|样式|布局|UI/i

/**
 * 项目是否需要 worker 具备浏览器（chrome_*）能力。
 *
 * 触发条件（任一）：
 *   - 有 page/component 类交付节点（UI 效果只能靠浏览器看）；
 *   - 节点名称/目标/验收/checks 出现视觉核对、浏览器打开、样式/布局等明确要求。
 * 用户显式配置 `workerTools.groups` 时以配置为准（见 hasExplicitWorkerGroups）。
 *
 * @param {Array<object>} nodes 项目节点
 * @returns {boolean}
 */
export function projectNeedsBrowserTools(nodes) {
  if (!Array.isArray(nodes)) return false
  for (const node of nodes) {
    if (node === null || typeof node !== 'object') continue
    if (node.cat === 'page' || node.cat === 'component' || node.kind === 'page') return true
    const texts = [node.name, node.intent, ...(Array.isArray(node.acceptance) ? node.acceptance : [])]
    for (const text of texts) {
      if (typeof text === 'string' && VISUAL_NODE_PATTERN.test(text)) return true
    }
    const checks = Array.isArray(node.checks) ? node.checks : []
    for (const check of checks) {
      if (check === null || typeof check !== 'object') continue
      for (const field of [check.name, check.command]) {
        if (typeof field === 'string' && VISUAL_NODE_PATTERN.test(field)) return true
      }
    }
  }
  return false
}

/**
 * 项目 settings 里是否**显式**配置了 workerTools.groups（显式配置优先，不再自动探测）。
 * @param {object|undefined} project
 * @returns {boolean}
 */
export function hasExplicitWorkerGroups(project) {
  const raw = isPlainObject(project) && isPlainObject(project.settings) ? project.settings.workerTools : undefined
  return isPlainObject(raw) && Array.isArray(raw.groups)
}

/**
 * 按角色计算 restrict 过滤器（P4：planner / reviewer 也用窄工具面）。
 *
 *   - `worker`：走项目 `settings.workerTools`（claim + 能力组 + allow/deny）；
 *   - `planner`：只保留 `orch_*` 全局工具（规划/状态/门禁），其余全局工具 deny——
 *     planner 的读写/搜索由 preset 自带工具提供，cua/chrome/wx/mr 等都没必要；
 *   - `reviewer`：审批/评审只需要 preset 的只读工具，全局工具全部 deny。
 *
 * @param {{role?: 'worker'|'planner'|'reviewer', project?: object, availableTools?: string[]}} input
 * @returns {{deny: string[]} | null}
 */
export function roleToolRestriction({ role = 'worker', project, availableTools } = {}) {
  if (role !== 'planner' && role !== 'reviewer') return workerToolRestriction({ project, availableTools })
  const available = new Set(stringArray(availableTools))
  if (role === 'reviewer') return composeDenyRestriction(available, new Set())
  const keep = new Set()
  for (const name of available) {
    if (PLANNER_GLOBAL_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix))) keep.add(name)
  }
  return composeDenyRestriction(available, keep)
}
