/**
 * Lattice 角色的 agent preset 约定与「preset 不可用自动回退」（token 压缩 P4）。
 *
 * 三个角色各用一个窄预设（构建产物：`presets/orchestrator-worker.patch.yml`）：
 *   - worker：执行单个节点，读写 + bash + claim；
 *   - planner：项目主控，只读探索 + orch_* 规划工具；
 *   - reviewer：计划审批/盲评，只读材料 + 结构化结论。
 *
 * 宿主不一定有这些 preset（旧版本、未装 `agent-presets` 服务、profile 未加载本插件
 * 的 preset 文件）。此时**必须回退到继承父 preset 的旧行为**，不能把建会话/审批
 * 打成失败。回退只认这几类错误码，而且都发生在子会话发布之前，重试不会泄漏会话。
 */

/** 节点执行 worker 的 preset id。 */
export const WORKER_PRESET_ID = 'orchestrator-worker'
/** 项目主控 planner 的 preset id。 */
export const PLANNER_PRESET_ID = 'orchestrator-planner'
/** 计划审批员 / 盲评审查者的 preset id。 */
export const REVIEWER_PRESET_ID = 'orchestrator-reviewer'

/**
 * preset 不可用：未注册（agent-preset/not-found）、宿主缺 agentPresets 服务
 * （PRESET_UNAVAILABLE），或 preset 挂载失败（agent-preset/invalid）。
 *
 * 注意：不能把 UNSUPPORTED_CAPABILITY 也算进来——它同样被 provider 用来表示
 * 「不支持 agentOptions」，算进来会让审批员的 reasoningEffort 回退路径多试一次。
 */
export const PRESET_FALLBACK_CODES = new Set([
  'agent-preset/not-found',
  'PRESET_UNAVAILABLE',
  'agent-preset/invalid',
])

const codeOf = (error) => (typeof error?.code === 'string' && error.code !== '' ? error.code : 'unknown')

/** 该错误是否属于「preset 不可用，可回退继承父 preset」。 */
export function isPresetUnavailable(error) {
  return PRESET_FALLBACK_CODES.has(codeOf(error))
}

/**
 * 发起一次 activation；request 里不带 `agentPreset`，由本函数按需附加并处理回退。
 *
 * @param {{startActivation: Function}} subagents 宿主 subagents 服务
 * @param {object} request startActivation 请求（不含 `agentPreset`）
 * @param {string|undefined} agentPreset preset id；undefined 表示继承父 preset
 * @param {((preset: string, code: string) => void)|undefined} onFallback 回退观测回调
 * @returns {Promise<object>} activation
 */
export async function startActivationWithPreset(subagents, request, agentPreset, onFallback) {
  if (typeof agentPreset !== 'string' || agentPreset === '') return subagents.startActivation(request)
  try {
    return await subagents.startActivation({ ...request, agentPreset })
  } catch (error) {
    if (!isPresetUnavailable(error)) throw error
    try {
      if (typeof onFallback === 'function') onFallback(agentPreset, codeOf(error))
    } catch {
      // 观测回调失败不改变回退结果
    }
    return subagents.startActivation(request)
  }
}

/**
 * 用指定 preset 建一个普通会话；preset 不可用时回退为默认 preset 再建一次。
 *
 * @param {{create: Function}} sessionController 宿主会话控制器
 * @param {object} request 会话请求（不含 `agentPreset`）
 * @param {string} [agentPreset] preset id
 * @param {((preset: string, code: string) => void)|undefined} [onFallback]
 * @returns {Promise<object>} create 结果（`{ sessionId, agentPreset? }`）
 */
export async function createSessionWithPresetFallback(sessionController, request, agentPreset, onFallback) {
  if (typeof agentPreset !== 'string' || agentPreset === '') return sessionController.create(request)
  try {
    return await sessionController.create({ ...request, agentPreset })
  } catch (error) {
    if (!isPresetUnavailable(error)) throw error
    try {
      if (typeof onFallback === 'function') onFallback(agentPreset, codeOf(error))
    } catch {
      // 观测回调失败不改变回退结果
    }
    return sessionController.create(request)
  }
}
