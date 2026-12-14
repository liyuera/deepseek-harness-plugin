/**
 * Planner 通知守卫（token 压缩 P3）。
 *
 * 背景（真机项目 4 实测）：每个 worker 的 continuable 会话在冷恢复时被
 * `subagents.sendMessage` 续上，DSH 会给 parent（项目主控 planner）投一条
 * `subagent-settled` 通知；planner 收到就开一轮思考/工具调用去「看状态、重试」。
 * 拆账结果：项目主控会话 28,615,217 tokens 里 **28,019,875（97.9%）** 全是这种
 * 通知回合（28 轮、110 步、84 次工具调用，其中 bash 72 次），约占整个项目
 * 总消耗的 9–10%。而引擎根本不依赖这条通知：attempt 靠 `orch_submit_result`
 * 落库（claim）+ turn-port 轮询 + watchdog 判定，节点会话的结果已经绑定在节点
 * 「对话」里，planner 再自己对通知做一轮管理是重复劳动。
 *
 * 做法：在 `agent/inbox/inserted` 事件里识别「属于本项目主控会话」的
 * `subagent-settled` 通知，用宿主公开的 `agent.inbox.remove(id)` 在回合开始前
 * 撤掉。DSH 自己的 `dsh-goal-round-driver` / `dsh-tool-jobs` 也是用这个 API
 * 撤回排队消息，属于官方用法。
 *
 * 逃生阀：项目 `settings.workerNotices = 'keep'` 时原样保留（行为回到改造前）。
 *
 * 只处理 planner 会话（`project.plannerSessionId`），不碰用户自己的会话；
 * 审批员/盲评员的 startActivation 用的是 `delivery: 'caller'`，本来就不产生
 * 这类通知，所以「drop」不会误删它们的结果。
 */

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** 通知来源：dsh-subagent 在子代理 settle 时投给 parent 的 user message。 */
const SETTLED_SOURCE_KIND = 'subagent-settled'

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store（读取 `listProjects()` 判断 planner 身份/项目策略）
 * @param {(info: {projectId?: string, sessionId?: string, messageId?: string}) => void} [deps.onDropped]
 *   丢弃观测回调（宿主日志用；抛错不影响守卫）
 * @returns {{handleInboxInserted: (payload: {agent?: object, message?: object}) => boolean}}
 */
export function createPlannerNoticeGuard({ store, onDropped } = {}) {
  const report = (info) => {
    try {
      if (typeof onDropped === 'function') onDropped(info)
    } catch {
      // 观测回调失败不影响通知处理
    }
  }

  /** 按 plannerSessionId 找项目（项目数量少，通知频率也低，直接线性查）。 */
  const projectOfPlanner = (sessionId) => {
    if (typeof sessionId !== 'string' || sessionId === '' || typeof store?.listProjects !== 'function') return undefined
    let projects
    try {
      projects = store.listProjects()
    } catch {
      return undefined
    }
    for (const project of Array.isArray(projects) ? projects : []) {
      if (isPlainObject(project) && project.plannerSessionId === sessionId) return project
    }
    return undefined
  }

  return {
    /**
     * `agent/inbox/inserted` 监听：撤掉本项目主控会话上的 worker 完成通知。
     *
     * @returns {boolean} 是否真的撤掉了一条通知
     */
    handleInboxInserted(payload) {
      try {
        const agent = isPlainObject(payload) ? payload.agent : undefined
        const message = isPlainObject(payload) ? payload.message : undefined
        if (!isPlainObject(agent) || !isPlainObject(message)) return false
        if (!isPlainObject(message.source) || message.source.kind !== SETTLED_SOURCE_KIND) return false
        const sessionId = typeof agent.id === 'string' ? agent.id : ''
        const project = projectOfPlanner(sessionId)
        if (project === undefined) return false
        // 逃生阀：项目显式要求保留通知时不做任何事（旧行为）。
        if (project.settings?.workerNotices === 'keep') return false
        const remove = agent.inbox?.remove
        if (typeof remove !== 'function') return false
        if (typeof message.id !== 'string' || message.id === '') return false
        remove.call(agent.inbox, message.id)
        report({
          projectId: typeof project.id === 'string' ? project.id : undefined,
          sessionId,
          messageId: message.id,
        })
        return true
      } catch {
        // inbox API 缺失/竞态：保持旧行为，不影响会话
        return false
      }
    },
  }
}
