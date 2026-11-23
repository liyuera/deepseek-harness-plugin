/**
 * 树版本（S1-03）：spec 投影、稳定序列化、树哈希/checks 哈希、两棵树之间的 diff。
 *
 * 纯逻辑，不 import 宿主包。哈希只覆盖「规格」字段（节点/边的结构与契约），
 * 不含 status/会话/attempt/时间戳/估算这类运行时字段——否则每次状态流转都会
 * 让树哈希变化，审批绑定与「版本没变」判定都会失真。
 *
 * 稳定序列化规则（`canonicalJson`）：对象按键名排序，数组按值序列化后排序
 * （调用方先按语义排序），`undefined` 字段省略，其余按 JSON 编码。
 * 因此同样的规格拼装顺序不会产生不同的哈希。
 */
import { createHash } from 'node:crypto'

/** 参与树哈希的节点字段（spec 投影）。 */
export const TREE_NODE_FIELDS = Object.freeze([
  'id', 'parentId', 'kind', 'cat', 'name', 'intent',
  'acceptance', 'acceptanceItems', 'scope', 'readOnly', 'checks',
  'targetNodeId', 'requirementIds', 'order', 'contract', 'artifact',
])

/** 参与 checks 哈希的 check 字段（审批冻结 checks 用）。 */
export const TREE_CHECK_FIELDS = Object.freeze([
  'id', 'name', 'command', 'cmd', 'kind', 'type',
  'expectedExit', 'expectExit', 'timeoutMs', 'required', 'weight', 'paths',
])

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * 稳定 JSON：对象键排序、数组按序列化值排序、跳过 undefined。
 * 非有限数字（NaN/Infinity）编码为 null，避免 JSON.stringify 产生非法输出。
 */
export function canonicalJson(value) {
  if (value === undefined) return undefined
  if (value === null || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') return JSON.stringify(Number.isFinite(value) ? value : null)
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    const items = value
      .filter((item) => item !== undefined)
      .map((item) => canonicalJson(item))
      .sort()
    return `[${items.join(',')}]`
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort()
    const pairs = keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    return `{${pairs.join(',')}}`
  }
  return undefined
}

/** sha256(canonicalJson(value))；value 为 Buffer/string 时直接哈希原始字节。 */
export function sha256(value) {
  const hash = createHash('sha256')
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) hash.update(value)
  else if (typeof value === 'string') hash.update(value)
  else hash.update(canonicalJson(value) ?? 'null')
  return hash.digest('hex')
}

/** 规范 check：只保留可执行相关字段，数组/对象按稳定顺序。 */
export function checkProjection(check) {
  if (!isRecord(check)) return null
  const projected = {}
  for (const field of TREE_CHECK_FIELDS) {
    if (check[field] === undefined) continue
    projected[field] = check[field]
  }
  if (Array.isArray(projected.paths)) projected.paths = [...projected.paths].map(String).sort()
  return projected
}

/** 数组字段在投影里始终存在（缺省 = 空数组）：避免“写入后归一化补 []”改变树哈希。 */
const PROJECTION_ARRAY_FIELDS = new Set(['acceptance', 'acceptanceItems', 'scope', 'checks', 'requirementIds'])

/** 节点 spec 投影（不含运行时字段）；`acceptanceItems` 按 id 排序，checks 按稳定键排序。 */
export function specProjectionOf(node) {
  if (!isRecord(node)) return null
  const projected = {}
  for (const field of TREE_NODE_FIELDS) {
    if (node[field] === undefined && !PROJECTION_ARRAY_FIELDS.has(field)) continue
    const value = node[field]
    if (field === 'checks') {
      projected.checks = (Array.isArray(value) ? value : [])
        .map(checkProjection)
        .filter((check) => check !== null)
        .sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)))
      continue
    }
    if (field === 'acceptanceItems') {
      projected.acceptanceItems = (Array.isArray(value) ? value : [])
        .filter(isRecord)
        .map((item) => ({
          id: String(item.id ?? ''),
          text: String(item.text ?? ''),
          weight: Number.isFinite(item.weight) && item.weight > 0 ? item.weight : 1,
          ...(item.requirementId === undefined ? {} : { requirementId: String(item.requirementId) }),
        }))
        .sort((a, b) => a.id.localeCompare(b.id))
      continue
    }
    if (field === 'requirementIds') {
      projected.requirementIds = (Array.isArray(value) ? value : []).map(String).sort()
      continue
    }
    if (field === 'scope' || field === 'acceptance') {
      projected[field] = (Array.isArray(value) ? value : []).map(String)
      if (field === 'scope') projected.scope = [...projected.scope].sort()
      continue
    }
    projected[field] = value
  }
  return projected
}

/** 规范树：节点按 id 排序、边按 (id,from,to,type) 排序；只含 spec 投影。 */
export function canonicalTree({ nodes, edges } = {}) {
  const nodeList = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => isRecord(node) && typeof node.id === 'string' && node.id !== '')
    .map((node) => specProjectionOf(node))
    .sort((a, b) => a.id.localeCompare(b.id))
  const edgeList = (Array.isArray(edges) ? edges : [])
    .filter((edge) => isRecord(edge) && typeof edge.id === 'string')
    .map((edge) => ({ id: edge.id, from: String(edge.from ?? ''), to: String(edge.to ?? ''), type: String(edge.type ?? '') }))
    .sort((a, b) => a.id.localeCompare(b.id) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
  return { nodes: nodeList, edges: edgeList }
}

/**
 * 树哈希：spec 投影的 sha256。
 * `canonicalTree` 对已是投影的输入是幂等的，所以调用方传原始节点/边或规范树都得到同一哈希。
 */
export function treeHashOf(tree) {
  return sha256(canonicalTree(tree))
}

/** checks 哈希：所有节点 checks 的投影（含 nodeId），审批冻结用。 */
export function checksHashOf(nodes) {
  const entries = (Array.isArray(nodes) ? nodes : [])
    .filter((node) => isRecord(node) && typeof node.id === 'string')
    .map((node) => ({
      nodeId: node.id,
      checks: (Array.isArray(node.checks) ? node.checks : [])
        .map(checkProjection)
        .filter((check) => check !== null)
        .sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b))),
    }))
    .filter((entry) => entry.checks.length > 0)
    .sort((a, b) => a.nodeId.localeCompare(b.nodeId))
  return sha256(entries)
}

const same = (a, b) => canonicalJson(a) === canonicalJson(b)

const EDGE_FIELDS = ['from', 'to', 'type']

/**
 * 两棵树之间的变更：
 *   ops = add-node / remove-node / update-node(fields) / add-edge / remove-edge / update-edge(fields)
 *   counts = {added, updated, removed, edgesAdded, edgesRemoved, edgesUpdated}
 *   changeClass 取敏感度最高的字段类别（contract > structure > scope > impl > evidence > spec）。
 *
 * `before/after` 只带发生变化的字段值，避免把整棵树塞进变更集。
 */
export function diffTrees(before, after) {
  const beforeTree = canonicalTree(before)
  const afterTree = canonicalTree(after)
  const beforeNodes = new Map(beforeTree.nodes.map((node) => [node.id, node]))
  const afterNodes = new Map(afterTree.nodes.map((node) => [node.id, node]))
  const beforeEdges = new Map(beforeTree.edges.map((edge) => [edge.id, edge]))
  const afterEdges = new Map(afterTree.edges.map((edge) => [edge.id, edge]))
  const ops = []
  let added = 0
  let updated = 0
  let removed = 0
  for (const [id, node] of afterNodes) {
    if (!beforeNodes.has(id)) {
      ops.push({ op: 'add-node', nodeId: id, after: node })
      added += 1
    }
  }
  for (const [id, node] of beforeNodes) {
    if (!afterNodes.has(id)) {
      ops.push({ op: 'remove-node', nodeId: id, before: node })
      removed += 1
      continue
    }
    const next = afterNodes.get(id)
    const fields = TREE_NODE_FIELDS.filter((field) => !same(node[field], next[field]))
    if (fields.length === 0) continue
    const beforeFields = {}
    const afterFields = {}
    for (const field of fields) {
      if (node[field] !== undefined) beforeFields[field] = node[field]
      if (next[field] !== undefined) afterFields[field] = next[field]
    }
    ops.push({ op: 'update-node', nodeId: id, fields, before: beforeFields, after: afterFields })
    updated += 1
  }
  let edgesAdded = 0
  let edgesUpdated = 0
  let edgesRemoved = 0
  for (const [id, edge] of afterEdges) {
    if (!beforeEdges.has(id)) {
      ops.push({ op: 'add-edge', edgeId: id, after: edge })
      edgesAdded += 1
      continue
    }
    const prev = beforeEdges.get(id)
    const fields = EDGE_FIELDS.filter((field) => prev[field] !== edge[field])
    if (fields.length === 0) continue
    const beforeFields = {}
    const afterFields = {}
    for (const field of fields) {
      beforeFields[field] = prev[field]
      afterFields[field] = edge[field]
    }
    ops.push({ op: 'update-edge', edgeId: id, fields, before: beforeFields, after: afterFields })
    edgesUpdated += 1
  }
  for (const id of beforeEdges.keys()) {
    if (afterEdges.has(id)) continue
    ops.push({ op: 'remove-edge', edgeId: id, before: beforeEdges.get(id) })
    edgesRemoved += 1
  }
  return {
    ops,
    counts: { added, updated, removed, edgesAdded, edgesUpdated, edgesRemoved },
    changedNodeIds: [
      ...new Set(ops.filter((op) => op.op === 'update-node').map((op) => op.nodeId)),
    ].sort(),
    changeClass: classifyFields(
      ops.filter((op) => op.op === 'update-node').flatMap((op) => op.fields),
      ops.some((op) => op.op === 'add-node' || op.op === 'remove-node'
        || op.op === 'add-edge' || op.op === 'remove-edge' || op.op === 'update-edge'),
    ),
  }
}

/** 字段 → 类别（沿用影响传播的敏感度顺序；新增字段归类）。 */
const FIELD_CLASS = Object.freeze({
  freezeState: 'contract', frozenVersion: 'contract', contract: 'contract', artifact: 'contract',
  parentId: 'structure', checks: 'structure', readOnly: 'structure', targetNodeId: 'structure', order: 'structure',
  scope: 'scope', requirementIds: 'scope',
  acceptance: 'spec', acceptanceItems: 'spec', intent: 'spec', name: 'spec', cat: 'spec',
})
const CLASS_PRIORITY = Object.freeze(['contract', 'structure', 'scope', 'impl', 'evidence', 'spec'])

/** 一组字段的变更类别；`structural` 为真时至少是 structure。 */
export function classifyFields(fields, structural = false) {
  let best = null
  for (const field of Array.isArray(fields) ? fields : []) {
    const found = FIELD_CLASS[field]
    if (found === undefined) continue
    if (best === null || CLASS_PRIORITY.indexOf(found) < CLASS_PRIORITY.indexOf(best)) best = found
  }
  if (best !== null) return best
  return structural ? 'structure' : 'spec'
}
