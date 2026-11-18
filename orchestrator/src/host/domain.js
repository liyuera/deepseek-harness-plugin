/** 领域类型、图校验与写入 schema（纯逻辑；不 import @deepseek-ai/*）。 */

export const NODE_KINDS = [
  'project', 'phase', 'stream', 'module', 'feature', 'spec', 'contract', 'api', 'page',
  'component', 'style', 'data', 'migration', 'test', 'review', 'gate', 'integration',
  'deploy', 'doc', 'experiment', 'human', 'decision', 'bugfix', 'refactor', 'spike',
]
export const CONTAINER_KINDS = new Set(['project', 'phase', 'stream', 'module', 'feature', 'doc'])
export const NODE_STATUSES = new Set(['draft', 'ready', 'running', 'awaiting-human', 'blocked', 'done', 'failed', 'cancelled', 'stale'])

/**
 * 节点会话绑定字段：只能由节点会话服务（`sessions.js` → `store.setNodeChat`）写入。
 * 普通节点写入口（HTTP `node` / 工具 `orch_node`）必须剥掉，否则客户端可以伪造
 * `{chatSessionId, chatParentSessionId, chatSandboxPinned}`，让 session/open 直接
 * 复用别人的会话并谎报 pin 成功。
 */
export const CHAT_SESSION_FIELDS = Object.freeze(['chatSessionId', 'chatParentSessionId', 'chatSandboxPinned'])

/** 返回去掉会话绑定字段的浅拷贝（非对象原样返回）。 */
export function stripChatSessionFields(node) {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return node
  const next = { ...node }
  for (const key of CHAT_SESSION_FIELDS) delete next[key]
  return next
}
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/])/

const fail = (code, message, details) => ({ ok: false, code, message, ...(details === undefined ? {} : { details }) })
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const nonEmpty = v => typeof v === 'string' && v.trim() !== ''

export const PROJECT_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-project', 'project 必须是对象')
    if (!nonEmpty(value.id)) return fail('invalid-project', 'project.id 必填')
    if (!nonEmpty(value.name)) return fail('invalid-project', 'project.name 必填')
    if (!nonEmpty(value.cwd) || !ABSOLUTE.test(value.cwd)) return fail('invalid-project', 'project.cwd 必须是绝对路径')
    return {
      ok: true,
      value: {
        id: value.id, name: value.name.trim(), cwd: value.cwd,
        planVersion: Number.isInteger(value.planVersion) && value.planVersion > 0 ? value.planVersion : 0,
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
      },
    }
  },
}

export const NODE_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-node', 'node 必须是对象')
    if (!nonEmpty(value.id)) return fail('invalid-node', 'node.id 必填')
    if (!nonEmpty(value.projectId)) return fail('invalid-node', 'node.projectId 必填')
    if (!NODE_KINDS.includes(value.kind)) return fail('invalid-node', `未知节点类型：${String(value.kind)}`)
    if (!nonEmpty(value.name)) return fail('invalid-node', 'node.name 必填')
    const status = value.status === undefined ? 'draft' : value.status
    if (!NODE_STATUSES.has(status)) return fail('invalid-node', `未知状态：${String(status)}`)
    if (value.parentId !== null && value.parentId !== undefined && !nonEmpty(value.parentId)) {
      return fail('invalid-node', 'node.parentId 必须是 null 或非空字符串')
    }
    return {
      ok: true,
      value: {
        id: value.id, projectId: value.projectId, parentId: value.parentId ?? null,
        kind: value.kind, name: value.name.trim(), status,
        intent: typeof value.intent === 'string' ? value.intent : '',
        executor: typeof value.executor === 'string' ? value.executor : '',
        acceptance: Array.isArray(value.acceptance) ? value.acceptance.filter(nonEmpty) : [],
        scope: Array.isArray(value.scope) ? value.scope.filter(nonEmpty) : [],
        system: value.system === true,
        collapsed: value.collapsed === true,
        order: Number.isFinite(value.order) ? value.order : 0,
        chatSessionId: nonEmpty(value.chatSessionId) ? value.chatSessionId : null,
        chatParentSessionId: nonEmpty(value.chatParentSessionId) ? value.chatParentSessionId : null,
        // 节点会话的 sandbox 降权是否已写入：true/false 是实测结论，null = 未知（旧记录）。
        chatSandboxPinned: value.chatSandboxPinned === true ? true : value.chatSandboxPinned === false ? false : null,
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
        updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : Date.now(),
      },
    }
  },
}

export const EDGE_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-edge', 'edge 必须是对象')
    if (!nonEmpty(value.id) || !nonEmpty(value.projectId)) return fail('invalid-edge', 'edge.id/projectId 必填')
    if (!nonEmpty(value.from) || !nonEmpty(value.to)) return fail('invalid-edge', 'edge.from/to 必填')
    const type = value.type === undefined ? 'depends' : value.type
    if (!['depends', 'informs', 'blocks', 'verifies'].includes(type)) return fail('invalid-edge', `未知边类型：${String(type)}`)
    return { ok: true, value: { id: value.id, projectId: value.projectId, from: value.from, to: value.to, type } }
  },
}

function hasDependsCycle(edges) {
  const graph = new Map()
  for (const edge of edges) {
    if (edge.type !== 'depends') continue
    if (!graph.has(edge.from)) graph.set(edge.from, [])
    graph.get(edge.from).push(edge.to)
  }
  const state = new Map() // 0=未访问 1=栈中 2=完成
  const visit = (id) => {
    const mark = state.get(id) ?? 0
    if (mark === 1) return true
    if (mark === 2) return false
    state.set(id, 1)
    for (const next of graph.get(id) ?? []) if (visit(next)) return true
    state.set(id, 2)
    return false
  }
  for (const id of graph.keys()) if (visit(id)) return true
  return false
}

function hasParentCycle(nodes, byId) {
  for (const node of nodes) {
    const seen = new Set()
    let current = node
    while (current !== undefined && current.parentId !== null && current.parentId !== undefined) {
      if (seen.has(current.id)) return true
      seen.add(current.id)
      current = byId.get(current.parentId)
    }
  }
  return false
}

/** 整批校验一张图；返回第一条错误（P1 只做结构性规则，V1–V21 完整集在 P2）。 */
export function validateGraph({ nodes, edges }) {
  if (!Array.isArray(nodes) || !Array.isArray(edges)) return fail('invalid-graph', 'nodes/edges 必须是数组')
  const byId = new Map()
  for (const node of nodes) {
    if (!isObject(node)) return fail('invalid-graph', 'nodes 中必须都是对象')
    if (byId.has(node.id)) return fail('duplicate-id', `重复节点 id：${node.id}`)
    byId.set(node.id, node)
  }
  const roots = nodes.filter(node => node.parentId === null || node.parentId === undefined)
  if (roots.length !== 1) return fail('root-count', '项目必须有且只有一个根节点')
  if (roots[0].kind !== 'project') return fail('root-not-project', '根节点类型必须是 project')
  for (const node of nodes) {
    if (node === roots[0]) continue
    if (node.parentId === null || node.parentId === undefined) return fail('root-count', '除根节点外必须有 parentId')
    const parent = byId.get(node.parentId)
    if (parent === undefined) return fail('missing-parent', `父节点不存在：${node.parentId}`)
    if (!CONTAINER_KINDS.has(parent.kind)) return fail('parent-not-container', `父节点不是容器：${parent.id}`)
    if (parent.projectId !== node.projectId) return fail('cross-project', `节点与父节点跨项目：${node.id}`)
  }
  if (hasParentCycle(nodes, byId)) return fail('parent-cycle', '父子关系存在环')
  const edgeIds = new Set()
  for (const edge of edges) {
    if (edgeIds.has(edge.id)) return fail('duplicate-edge-id', `重复边 id：${edge.id}`)
    edgeIds.add(edge.id)
  }
  for (const edge of edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) return fail('missing-endpoint', `边端点不存在：${edge.from}→${edge.to}`)
    if (byId.get(edge.from).projectId !== edge.projectId || byId.get(edge.to).projectId !== edge.projectId) {
      return fail('cross-project', `边跨项目：${edge.id}`)
    }
  }
  if (hasDependsCycle(edges)) return fail('dependency-cycle', 'depends 边存在环')
  return { ok: true }
}
