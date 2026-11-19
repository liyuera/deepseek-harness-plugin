/**
 * 详情 tab 的只读数据模型（P1 Task 7，无 DOM）。
 *
 * `orchestrator/client.js` 里有逐字内联副本；测试跑这份 shared 模块
 * （`test/ax-contract.test.js` 同时做防漂移比对）。改规则时先改这里再同步 client。
 *
 * spec §11.10 的 P1 子集：概览（名称/类型/状态/执行者/层级/系统节点/创建时间）、
 * 意图、验收标准、写范围、依赖（depends 边的 from/to，上游/下游）、会话信息
 * （`chatSessionId` 前缀 + 是否 pinned sandbox，不泄漏完整 id）、最近执行/证据占位
 * （P1 无执行引擎 → 「暂无执行记录」）、唯一审批面占位。
 */

/** 去掉首尾空白的字符串；非字符串 → 空串。 */
function textOfDetail(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** 字符串数组（过滤空项 / 非字符串）。 */
function listOfDetail(value) {
  return Array.isArray(value)
    ? value.map(textOfDetail).filter(item => item !== '')
    : []
}

/**
 * 会话 id 只暴露前缀：完整 id 是宿主的会话标识，不写进详情/DOM。
 * 10 个字符以内原样返回（短 id 不可能是完整 session id），否则截断 + 省略号。
 *
 * @param {unknown} value 会话 id
 * @returns {string|null} 前缀，空值 → null
 */
export function sessionIdPrefixOf(value) {
  const text = textOfDetail(value)
  if (text === '') return null
  return text.length <= 10 ? text : `${text.slice(0, 10)}…`
}

/** 节点在树里的层级（根 = 1）；父链缺失/成环时截断，保证不挂死。 */
function detailLevelOf(nodes, node) {
  if (node === null || node === undefined) return 1
  const byId = new Map((Array.isArray(nodes) ? nodes : [])
    .filter(entry => entry !== null && typeof entry === 'object' && typeof entry.id === 'string')
    .map(entry => [entry.id, entry]))
  let level = 1
  let current = node
  const seen = new Set()
  while (current !== null && current !== undefined
    && current.parentId !== null && current.parentId !== undefined) {
    if (seen.has(current.id)) break
    seen.add(current.id)
    const parent = byId.get(current.parentId)
    if (parent === undefined) break
    current = parent
    level += 1
  }
  return level
}

/** 依赖节点的展示名：有 name 用 name，否则用 id。 */
function dependencyNameOf(byId, id) {
  const target = byId.get(id)
  const name = target === undefined ? '' : textOfDetail(target.name)
  return name === '' ? id : name
}

/**
 * depends 边 → 上游/下游列表（含 from/to）。
 *
 * - 上游 = `edge.to === node.id`（别的节点依赖我）；
 * - 下游 = `edge.from === node.id`（我依赖别的节点，视觉上从上游指向下游）。
 *
 * @param {object} node 节点
 * @param {Array<object>} nodes 同项目节点（查展示名）
 * @param {Array<object>} edges 边
 * @returns {{upstream: Array<{id: string, name: string}>, downstream: Array<{id: string, name: string}>}}
 */
export function dependencyEdgesOf(node, nodes, edges) {
  const self = node === null || typeof node !== 'object' ? {} : node
  const list = (Array.isArray(edges) ? edges : []).filter(edge => edge !== null
    && typeof edge === 'object'
    && edge.type === 'depends'
    && typeof edge.from === 'string'
    && typeof edge.to === 'string')
  const byId = new Map((Array.isArray(nodes) ? nodes : [])
    .filter(entry => entry !== null && typeof entry === 'object' && typeof entry.id === 'string')
    .map(entry => [entry.id, entry]))
  return {
    upstream: list
      .filter(edge => edge.to === self.id)
      .map(edge => ({ id: edge.from, name: dependencyNameOf(byId, edge.from) })),
    downstream: list
      .filter(edge => edge.from === self.id)
      .map(edge => ({ id: edge.to, name: dependencyNameOf(byId, edge.to) })),
  }
}

/**
 * 详情 tab 的只读模型。语言无关：值/枚举原样，字段标题由 UI 用 `t()` 渲染。
 *
 * @param {object|null} node host 节点记录（含 acceptance/scope/chatSessionId/createdAt/system）
 * @param {{nodes?: Array<object>, edges?: Array<object>, driverId?: string|null}} [options]
 * @returns {object|null} null = 没有选中节点
 */
export function buildDetailModel(node, options) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  const opts = options === null || typeof options !== 'object' ? {} : options
  const nodes = Array.isArray(opts.nodes) ? opts.nodes : []
  const edges = Array.isArray(opts.edges) ? opts.edges : []
  const nodeSession = sessionIdPrefixOf(node.chatSessionId)
  const execution = opts.execution !== null && typeof opts.execution === 'object' ? opts.execution : null
  const nodeAttempts = execution !== null && Array.isArray(execution.attempts)
    ? execution.attempts
      .filter(attempt => attempt !== null && typeof attempt === 'object' && attempt.nodeId === node.id)
      .sort((a, b) => (Number.isFinite(b.attemptNo) ? b.attemptNo : 0) - (Number.isFinite(a.attemptNo) ? a.attemptNo : 0))
    : []
  const latestAttempt = nodeAttempts.length > 0 ? nodeAttempts[0] : null
  const latestEvidence = latestAttempt !== null && latestAttempt.evidence !== null && typeof latestAttempt.evidence === 'object'
    ? latestAttempt.evidence
    : null
  const budget = execution !== null && execution.budget !== null && typeof execution.budget === 'object'
    ? execution.budget
    : null
  return {
    id: textOfDetail(node.id),
    name: textOfDetail(node.name) === '' ? textOfDetail(node.id) : textOfDetail(node.name),
    kind: textOfDetail(node.kind) === '' ? 'node' : textOfDetail(node.kind),
    status: textOfDetail(node.status) === '' ? 'draft' : textOfDetail(node.status),
    executor: textOfDetail(node.executor),
    level: detailLevelOf(nodes, node),
    system: node.system === true,
    createdAt: Number.isFinite(node.createdAt) ? node.createdAt : null,
    intent: textOfDetail(node.intent),
    acceptance: listOfDetail(node.acceptance).map(text => ({ text, done: false })),
    scope: listOfDetail(node.scope),
    dependencies: dependencyEdgesOf(node, nodes, edges),
    session: {
      node: nodeSession,
      parent: sessionIdPrefixOf(node.chatParentSessionId),
      driver: sessionIdPrefixOf(opts.driverId),
      sandboxPinned: node.chatSandboxPinned === true,
      hasSession: nodeSession !== null,
    },
    // P3-14：真实 attempt/证据（来自 state 路由的 execution；无引擎数据时保持占位形状）。
    attempts: {
      available: nodeAttempts.length > 0,
      count: nodeAttempts.length,
      latest: latestAttempt === null ? null : {
        attemptNo: Number.isFinite(latestAttempt.attemptNo) ? latestAttempt.attemptNo : null,
        trigger: textOfDetail(latestAttempt.trigger),
        stopReason: textOfDetail(latestAttempt.stopReason),
        failure: latestAttempt.failure !== null && latestAttempt.failure !== undefined && typeof latestAttempt.failure === 'object'
          ? { code: textOfDetail(latestAttempt.failure.code), message: textOfDetail(latestAttempt.failure.message) }
          : null,
        resultSummary: textOfDetail(latestAttempt.resultSummary),
        correctionRounds: Number.isInteger(latestAttempt.correctionRounds) ? latestAttempt.correctionRounds : 0,
        endedAt: Number.isFinite(latestAttempt.endedAt) ? latestAttempt.endedAt : null,
      },
    },
    evidence: {
      available: latestEvidence !== null,
      count: latestEvidence === null
        ? 0
        : (Array.isArray(latestEvidence.files) ? latestEvidence.files.length : 0)
          + (Array.isArray(latestEvidence.checks) ? latestEvidence.checks.length : 0),
      latest: latestEvidence,
    },
    budget,
    // 唯一审批面（P2 接 sys:plan-approval-v*）：P1 只读占位。
    approval: { placeholder: true, disabled: true },
  }
}
