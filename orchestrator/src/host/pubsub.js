/**
 * 编排台 pub-sub hub（P6-01）。
 *
 * 客户端通过 `GET /subscribe`（SSE）订阅：
 *   - `projects`：项目总览/工作区快照（项目创建/删除时推送）；
 *   - `state`：单个项目的完整画布状态（节点/边/计划/执行面/提议）；
 *   - `command-result`：命令通道执行结果（写到对应 clientId 的连接）。
 *
 * 写入侧（store 封装 `withPubSub`）只发布「脏」事件，由订阅端合并重建快照，
 * 避免每个写操作都序列化大对象。没有订阅者时发布是 no-op。
 */

export function createHub({ log } = {}) {
  /** clientId → { projectId, send, closed } */
  const subscribers = new Map()
  let revision = 0
  let publishes = 0

  const warn = (message) => {
    if (typeof log === 'function') log(message)
  }

  function attach({ clientId, projectId = null, send } = {}) {
    if (typeof clientId !== 'string' || clientId === '') return null
    if (typeof send !== 'function') return null
    const entry = { projectId: typeof projectId === 'string' && projectId !== '' ? projectId : null, send, closed: false }
    subscribers.set(clientId, entry)
    return {
      clientId,
      detach: () => {
        const current = subscribers.get(clientId)
        if (current === entry) subscribers.delete(clientId)
      },
    }
  }

  /** 订阅端切换项目（筛选 `state` 事件）；同一连接内不需要重连。 */
  function selectProject(clientId, projectId) {
    const entry = subscribers.get(clientId)
    if (entry === undefined) return false
    entry.projectId = typeof projectId === 'string' && projectId !== '' ? projectId : null
    return true
  }

  function detach(clientId) {
    const entry = subscribers.get(clientId)
    if (entry === undefined) return false
    subscribers.delete(clientId)
    return true
  }

  function sendTo(clientId, event) {
    const entry = subscribers.get(clientId)
    if (entry === undefined || entry.closed) return false
    try {
      entry.send(event)
      return true
    } catch (error) {
      entry.closed = true
      subscribers.delete(clientId)
      warn(`[orchestrator] pubsub 推送失败：${error instanceof Error ? error.name : 'unknown'}`)
      return false
    }
  }

  function publishProjects() {
    revision += 1
    publishes += 1
    let delivered = 0
    for (const [clientId, entry] of [...subscribers.entries()]) {
      if (sendTo(clientId, { type: 'projects-dirty', revision })) delivered += 1
    }
    return delivered
  }

  function publishProject(projectId) {
    if (typeof projectId !== 'string' || projectId === '') return 0
    revision += 1
    publishes += 1
    let delivered = 0
    for (const [clientId, entry] of [...subscribers.entries()]) {
      if (entry.projectId !== projectId) continue
      if (sendTo(clientId, { type: 'project-dirty', projectId, revision })) delivered += 1
    }
    return delivered
  }

  return {
    attach,
    detach,
    selectProject,
    sendTo,
    publishProjects,
    publishProject,
    size: () => subscribers.size,
    revision: () => revision,
    stats: () => ({ subscribers: subscribers.size, revision, publishes }),
  }
}

/** 会修改存储的 store 方法（写后需要通知订阅者）。 */
const MUTATING = Object.freeze([
  'openProject', 'updateProject', 'mutateProject',
  'putNode', 'deleteNode', 'putEdge',
  'setNodeCollapsed', 'setNodeChat', 'setNodeActiveSession', 'setNodeStalled',
  'putAttempt', 'setAttemptClaim', 'putNotification', 'ackNotification',
  'putProposal', 'deleteProject', 'transition',
])

const PROJECT_ID_ARG = Object.freeze([
  'updateProject', 'mutateProject', 'deleteProject', 'setNodeCollapsed', 'setNodeChat',
  'setNodeActiveSession', 'setNodeStalled', 'transition',
])

/**
 * 用 pub-sub 发布器包装 store：只包装写方法，读方法原样透传。
 *
 * 发布语义：
 *   - openProject / deleteProject → `projects-dirty` + `project-dirty`（有 projectId 时）；
 *   - 其余写方法 → `project-dirty`；
 *   - 失败结果（ok !== true）不发布。
 *
 * @param {object} store createStore 返回对象
 * @param {ReturnType<typeof createHub>} hub
 */
export function withPubSub(store, hub) {
  if (store === null || typeof store !== 'object') throw new TypeError('withPubSub requires the opened store')
  if (hub === null || hub === undefined || typeof hub.publishProject !== 'function') {
    throw new TypeError('withPubSub requires a pub-sub hub')
  }
  const wrapped = { ...store }
  for (const name of MUTATING) {
    const original = store[name]
    if (typeof original !== 'function') continue
    wrapped[name] = async (...args) => {
      const result = await original.apply(store, args)
      if (result === null || typeof result !== 'object' || result.ok !== true) return result
      const projectId = projectIdOf(name, args, result)
      if (name === 'openProject' || name === 'deleteProject') hub.publishProjects()
      if (projectId !== null) hub.publishProject(projectId)
      return result
    }
  }
  return wrapped
}

function projectIdOf(name, args, result) {
  const first = args[0]
  if (typeof first === 'string' && first !== '') return first
  const input = first !== null && typeof first === 'object' ? first : {}
  if (typeof input.projectId === 'string' && input.projectId !== '') return input.projectId
  const candidates = [result.project, result.node, result.data?.project, result.data?.node]
  for (const candidate of candidates) {
    if (candidate !== null && typeof candidate === 'object' && typeof candidate.projectId === 'string') return candidate.projectId
    if (candidate !== null && typeof candidate === 'object' && typeof candidate.id === 'string' && name === 'openProject') return candidate.id
  }
  return null
}
