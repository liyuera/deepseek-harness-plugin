/** storageDomain 适配 + 写队列 + 项目/节点/边 CRUD（唯一 writer；不 import @deepseek-ai/*）。 */
import { EDGE_SCHEMA, NODE_SCHEMA, PROJECT_SCHEMA, validateGraph } from './domain.js'

const nodeKey = (projectId, nodeId) => `${projectId}/${nodeId}`
const edgeKey = (projectId, edgeId) => `${projectId}/${edgeId}`
const fail = (code, message) => ({ ok: false, code, message })

export function createStore(domain) {
  if (domain === undefined || domain === null || typeof domain.table !== 'function') {
    throw new TypeError('createStore(domain) requires an opened storage domain')
  }

  // 唯一 writer：所有 mutating 方法的「校验 + 写」都在同一队列里串行执行，
  // 避免并发调用各自基于旧快照校验后一起落库。读路径不排队。
  let queue = Promise.resolve()
  const withWrite = (operation) => {
    const run = queue.then(operation)
    queue = run.then(() => undefined, () => undefined)
    return run
  }

  const projects = domain.table('projects')
  const nodes = domain.table('nodes')
  const edges = domain.table('edges')
  const meta = domain.table('meta')
  const openedAt = Date.now()

  const listProjects = () => projects.entries().map(([, value]) => value)
  const getProject = (id) => projects.get(id)
  const listNodes = (projectId) => nodes.entries()
    .map(([, value]) => value)
    .filter(node => node.projectId === projectId)
  const getNode = (projectId, nodeId) => nodes.get(nodeKey(projectId, nodeId))
  const listEdges = (projectId) => edges.entries()
    .map(([, value]) => value)
    .filter(edge => edge.projectId === projectId)

  const bumpWriteSeq = () => {
    const next = (meta.get('write:seq') ?? 0) + 1
    meta.put('write:seq', next)
    return next
  }

  // 整图校验：以已落库的节点/边为基线，叠加本次待写节点（同 id 覆盖）。
  const validateProjectGraph = (nextNode) => {
    const map = new Map(listNodes(nextNode.projectId).map(node => [node.id, node]))
    map.set(nextNode.id, nextNode)
    return validateGraph({ nodes: [...map.values()], edges: listEdges(nextNode.projectId) })
  }

  async function openProject(input) {
    const parsed = PROJECT_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(() => {
      projects.put(parsed.value.id, parsed.value)
      bumpWriteSeq()
      return { ok: true, project: parsed.value }
    })
  }

  async function putNode(input) {
    const parsed = NODE_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(() => {
      const existing = getNode(parsed.value.projectId, parsed.value.id)
      const value = { ...parsed.value, updatedAt: Date.now() }
      if (existing !== undefined) value.createdAt = existing.createdAt
      const check = validateProjectGraph(value)
      if (!check.ok) return check
      nodes.put(nodeKey(value.projectId, value.id), value)
      bumpWriteSeq()
      return { ok: true, node: value }
    })
  }

  async function putEdge(input) {
    const parsed = EDGE_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(() => {
      const others = listEdges(parsed.value.projectId).filter(edge => edge.id !== parsed.value.id)
      const check = validateGraph({ nodes: listNodes(parsed.value.projectId), edges: [...others, parsed.value] })
      if (!check.ok) return check
      edges.put(edgeKey(parsed.value.projectId, parsed.value.id), parsed.value)
      bumpWriteSeq()
      return { ok: true, edge: parsed.value }
    })
  }

  async function deleteNode(projectId, nodeId, { cascade = false } = {}) {
    return withWrite(() => {
      if (getNode(projectId, nodeId) === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
      const all = listNodes(projectId)
      // 一轮 BFS 收集 nodeId 及其全部后代。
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
      for (const id of removed) nodes.delete(nodeKey(projectId, id))
      for (const edge of listEdges(projectId)) {
        if (removedSet.has(edge.from) || removedSet.has(edge.to)) {
          edges.delete(edgeKey(projectId, edge.id))
        }
      }
      bumpWriteSeq()
      return { ok: true, removed }
    })
  }

  async function setNodeCollapsed(projectId, nodeId, collapsed) {
    const node = getNode(projectId, nodeId)
    if (node === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
    return putNode({ ...node, collapsed: collapsed === true })
  }

  async function setNodeChat(projectId, nodeId, chat) {
    const node = getNode(projectId, nodeId)
    if (node === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
    return putNode({
      ...node,
      chatSessionId: chat.chatSessionId ?? null,
      chatParentSessionId: chat.chatParentSessionId ?? null,
    })
  }

  return {
    openProject, listProjects, getProject,
    putNode, getNode, listNodes, deleteNode,
    putEdge, listEdges, setNodeCollapsed, setNodeChat,
    health: () => ({ openedAt, projects: listProjects().length, nodes: nodes.entries().length }),
  }
}
