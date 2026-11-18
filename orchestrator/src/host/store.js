/** storageDomain 适配 + 写队列 + 项目/节点/边 CRUD（唯一 writer；不 import @deepseek-ai/*）。 */
import { EDGE_SCHEMA, NODE_SCHEMA, PROJECT_SCHEMA, validateGraph } from './domain.js'

const nodeKey = (projectId, nodeId) => `${projectId}/${nodeId}`
const edgeKey = (projectId, edgeId) => `${projectId}/${edgeId}`
const fail = (code, message) => ({ ok: false, code, message })
const storageFailed = (error) => fail(
  'storage-failed',
  `存储写入失败：${error instanceof Error ? error.message : String(error)}`,
)

export function createStore(domain) {
  if (domain === undefined || domain === null || typeof domain.table !== 'function') {
    throw new TypeError('createStore(domain) requires an opened storage domain')
  }

  // 真实 storageDomain 契约（dsh-storage-domain@0.2.2-rc.2）：
  //  - get/entries/keys 同步，但 entries() 返回「单次迭代器」（消费一次即尽，不是数组）；
  //  - put/delete 返回 Promise，await 之后表内数据才可见；
  //  - 未注册的表 key 调 table() 会 throw。
  // 因此：读一律立刻物化成数组，写一律 await，且「读→校验→写」整体留在 withWrite 队列里，
  // 否则并发写会各自基于旧快照校验后一起落库，唯一的 writer 就名不副实。
  let queue = Promise.resolve()
  const withWrite = (operation) => {
    const run = queue.then(operation)
    queue = run.then(() => undefined, () => undefined)
    return run
  }

  const projects = domain.table('projects')
  const nodes = domain.table('nodes')
  const edges = domain.table('edges')
  // meta 表在真实 storageDomain 里可能尚未注册（table('meta') 会 throw）。
  // write:seq 只是观测用序号：meta 不可用则整体跳过，store 其余功能不受影响。
  let meta = null
  try { meta = domain.table('meta') } catch { meta = null }
  const openedAt = Date.now()

  // entries() 是单次迭代器：所有读路径必须立刻物化，不能留到后面再遍历。
  const rows = (table) => [...table.entries()]

  const listProjects = () => rows(projects).map(([, value]) => value)
  const getProject = (id) => projects.get(id)
  const listNodes = (projectId) => rows(nodes)
    .map(([, value]) => value)
    .filter(node => node.projectId === projectId)
  const getNode = (projectId, nodeId) => nodes.get(nodeKey(projectId, nodeId))
  const listEdges = (projectId) => rows(edges)
    .map(([, value]) => value)
    .filter(edge => edge.projectId === projectId)

  const bumpWriteSeq = async () => {
    if (meta === null) return
    try {
      await meta.put('write:seq', (meta.get('write:seq') ?? 0) + 1)
    } catch {
      // 序号写失败不影响已成功的业务写入
    }
  }

  // 整图校验：以已落库节点/边为基线，叠加本次待写节点（同 id 覆盖）。
  const validateProjectGraph = (nextNode) => {
    const map = new Map(listNodes(nextNode.projectId).map(node => [node.id, node]))
    map.set(nextNode.id, nextNode)
    return validateGraph({ nodes: [...map.values()], edges: listEdges(nextNode.projectId) })
  }

  // 调用方负责已在 withWrite 队列内、且 value 已过 NODE_SCHEMA。
  const writeNode = async (value) => {
    const existing = getNode(value.projectId, value.id)
    const next = { ...value, updatedAt: Date.now() }
    if (existing !== undefined) next.createdAt = existing.createdAt
    const check = validateProjectGraph(next)
    if (!check.ok) return check
    try {
      await nodes.put(nodeKey(next.projectId, next.id), next)
    } catch (error) {
      return storageFailed(error)
    }
    await bumpWriteSeq()
    return { ok: true, node: next }
  }

  async function updateProject(projectId, patch) {
    if (typeof projectId !== 'string' || projectId === '') return fail('unknown-project', '项目不存在')
    return withWrite(async () => {
      const existing = getProject(projectId)
      if (existing === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
      const parsed = PROJECT_SCHEMA.parse({ ...existing, ...(patch !== null && typeof patch === 'object' ? patch : {}) })
      if (!parsed.ok) return parsed
      const next = { ...parsed.value, updatedAt: Date.now(), createdAt: existing.createdAt }
      try {
        await projects.put(projectId, next)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, project: next }
    })
  }

  async function openProject(input) {
    const parsed = PROJECT_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      try {
        await projects.put(parsed.value.id, parsed.value)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, project: parsed.value }
    })
  }

  async function putNode(input) {
    const parsed = NODE_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      return writeNode(parsed.value)
    })
  }

  async function putEdge(input) {
    const parsed = EDGE_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      const others = listEdges(parsed.value.projectId).filter(edge => edge.id !== parsed.value.id)
      const check = validateGraph({
        nodes: listNodes(parsed.value.projectId),
        edges: [...others, parsed.value],
      })
      if (!check.ok) return check
      try {
        await edges.put(edgeKey(parsed.value.projectId, parsed.value.id), parsed.value)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, edge: parsed.value }
    })
  }

  async function deleteNode(projectId, nodeId, { cascade = false } = {}) {
    return withWrite(async () => {
      if (getNode(projectId, nodeId) === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
      // 单次物化，BFS 全程复用同一数组（entries() 只能迭代一次）。
      const all = listNodes(projectId)
      const descendants = []
      const pending = [nodeId]
      while (pending.length > 0) {
        const current = pending.shift()
        for (const node of all) {
          if (node.parentId === current) {
            descendants.push(node.id)
            pending.push(node.id)
          }
        }
      }
      if (descendants.length > 0 && !cascade) {
        return fail('has-children', `节点还有 ${descendants.length} 个子节点`)
      }
      const removed = [nodeId, ...descendants]
      const removedSet = new Set(removed)
      try {
        for (const id of removed) await nodes.delete(nodeKey(projectId, id))
        for (const edge of listEdges(projectId)) {
          if (removedSet.has(edge.from) || removedSet.has(edge.to)) {
            await edges.delete(edgeKey(projectId, edge.id))
          }
        }
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, removed }
    })
  }

  async function setNodeCollapsed(projectId, nodeId, collapsed) {
    // 读也进队列：否则并发的 collapse/chat 会各自读旧快照、互相覆盖字段。
    return withWrite(async () => {
      const node = getNode(projectId, nodeId)
      if (node === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
      const parsed = NODE_SCHEMA.parse({ ...node, collapsed: collapsed === true })
      if (!parsed.ok) return parsed
      return writeNode(parsed.value)
    })
  }

  /**
   * 更新节点会话绑定。三个 chat 字段彼此独立：未传的字段保留旧值（复用分支只补写
   * `chatSandboxPinned`），显式传 null 才清空。
   */
  async function setNodeChat(projectId, nodeId, chat) {
    return withWrite(async () => {
      const node = getNode(projectId, nodeId)
      if (node === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
      const pinned = chat.chatSandboxPinned
      const parsed = NODE_SCHEMA.parse({
        ...node,
        chatSessionId: chat.chatSessionId === undefined ? (node.chatSessionId ?? null) : (chat.chatSessionId ?? null),
        chatParentSessionId: chat.chatParentSessionId === undefined ? (node.chatParentSessionId ?? null) : (chat.chatParentSessionId ?? null),
        chatSandboxPinned: pinned === undefined ? (node.chatSandboxPinned ?? null) : pinned,
      })
      if (!parsed.ok) return parsed
      return writeNode(parsed.value)
    })
  }

  return {
    openProject, updateProject, listProjects, getProject,
    putNode, getNode, listNodes, deleteNode,
    putEdge, listEdges, setNodeCollapsed, setNodeChat,
    health: () => ({ openedAt, projects: rows(projects).length, nodes: rows(nodes).length }),
  }
}
