/**
 * 详情 tab 的只读数据模型（P1 Task 7，无 DOM）。
 *
 * `orchestrator/client.js` 是构建产物：构建时本模块去掉 `export` 内联进产物
 * （manifest `{ "shared": "detail" }`）。改规则后跑 `npm run build:client`；
 * `test/ax-contract.test.js` 继续覆盖生成后的行为与内联块。
 *
 * spec §11.10 的 P1 子集：概览（名称/类型/状态/执行者/层级/系统节点/创建时间）、
 * 意图、验收标准、写范围、依赖（depends 边的 from/to，上游/下游）、会话信息
 * （`chatSessionId` 完整 id + 是否 pinned sandbox；tag 宽度可容纳展示）、最近执行
 * （attempt 列表 + 证据）、唯一审批面占位。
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
 * 「关联需求」tag 的定位目标。
 *
 * tag 就挂在当前节点的详情里，点击它的目的是看**其它**承载该需求的节点；因此优先返回
 * 当前节点之外的第一个承载节点；只有当前节点承载时返回自身；没有承载节点返回 null。
 *
 * @param {Array<object>} nodes 画布可见节点
 * @param {string} requirementId 需求 id（如 R14）
 * @param {string} currentId 当前详情节点 id
 * @returns {string|null}
 */
export function locateRequirementTarget(nodes, requirementId, currentId) {
  const wanted = textOfDetail(requirementId)
  if (wanted === '') return null
  const carriers = (Array.isArray(nodes) ? nodes : []).filter(entry =>
    entry !== null && typeof entry === 'object' && typeof entry.id === 'string'
    && Array.isArray(entry.requirementIds) && entry.requirementIds.includes(wanted))
  if (carriers.length === 0) return null
  const other = carriers.find(entry => entry.id !== currentId)
  return (other === undefined ? carriers[0] : other).id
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
  const execution = opts.execution !== null && typeof opts.execution === 'object' ? opts.execution : null
  const nodeAttempts = execution !== null && Array.isArray(execution.attempts)
    ? execution.attempts
      .filter(attempt => attempt !== null && typeof attempt === 'object' && attempt.nodeId === node.id)
      .sort((a, b) => (Number.isFinite(b.attemptNo) ? b.attemptNo : 0) - (Number.isFinite(a.attemptNo) ? a.attemptNo : 0))
    : []
  // 最近执行按 attempt 分组展示：每个 attempt 的失败/摘要完整保留（UI 不再只渲染 latest）。
  const attemptItems = nodeAttempts.map(attempt => ({
    attemptNo: Number.isFinite(attempt.attemptNo) ? attempt.attemptNo : null,
    trigger: textOfDetail(attempt.trigger),
    stopReason: textOfDetail(attempt.stopReason),
    failure: attempt.failure !== null && attempt.failure !== undefined && typeof attempt.failure === 'object'
      ? { code: textOfDetail(attempt.failure.code), message: textOfDetail(attempt.failure.message) }
      : null,
    resultSummary: textOfDetail(attempt.resultSummary),
    correctionRounds: Number.isInteger(attempt.correctionRounds) ? attempt.correctionRounds : 0,
    endedAt: Number.isFinite(attempt.endedAt) ? attempt.endedAt : null,
  }))
  const latestEvidence = nodeAttempts.length > 0
    && nodeAttempts[0].evidence !== null && nodeAttempts[0].evidence !== undefined && typeof nodeAttempts[0].evidence === 'object'
    ? nodeAttempts[0].evidence
    : null
  const nodeSession = textOfDetail(node.chatSessionId)
  const parentSession = textOfDetail(node.chatParentSessionId)
  const driverSession = textOfDetail(opts.driverId)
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
      node: nodeSession === '' ? null : nodeSession,
      parent: parentSession === '' ? null : parentSession,
      driver: driverSession === '' ? null : driverSession,
      sandboxPinned: node.chatSandboxPinned === true,
      hasSession: nodeSession !== '',
    },
    // P3-14：真实 attempt/证据（来自 state 路由的 execution；无引擎数据时保持占位形状）。
    attempts: {
      available: attemptItems.length > 0,
      count: attemptItems.length,
      latest: attemptItems.length > 0 ? attemptItems[0] : null,
      items: attemptItems,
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

/**
 * 顶栏「子智能体」运行监控模型（用户 2026-12-03）。
 *
 * 编排台里每个节点会话就是宿主的一个子智能体：引擎跑节点 = 子智能体 turn。
 * - 运行中：节点状态 `running` / `verifying`（引擎正在执行这个节点）；
 * - 历史：开过会话（`chatSessionId`）或跑过 attempt、但当前没在执行的节点。
 *
 * 时长取最近一次 attempt 的 `startedAt/endedAt`：运行中且还没 ended 的行标
 * `live:true`，UI 用本地时钟每秒重算；已经 ended 的行用固定时长（不随 hover 变化）。
 *
 * @param {Array<object>} nodes 画布节点（state 路由）
 * @param {{attempts?: Array<object>}|null} execution state 路由的 execution 摘要
 * @param {{now?: number}} [options] 时钟（测试 seam）
 * @returns {{total: number, running: Array<object>, history: Array<object>}}
 */
export function buildSubagentMonitor(nodes, execution, options) {
  const list = Array.isArray(nodes) ? nodes : []
  const attemptsList = execution !== null && typeof execution === 'object'
    && Array.isArray(execution.attempts)
    ? execution.attempts
    : []
  const opts = options !== null && typeof options === 'object' ? options : {}
  const now = Number.isFinite(opts.now) ? opts.now : Date.now()
  const byNode = new Map()
  for (const attempt of attemptsList) {
    if (attempt === null || typeof attempt !== 'object' || typeof attempt.nodeId !== 'string') continue
    const bucket = byNode.get(attempt.nodeId)
    if (bucket === undefined) byNode.set(attempt.nodeId, [attempt])
    else bucket.push(attempt)
  }
  const rows = []
  for (const node of list) {
    if (node === null || typeof node !== 'object' || typeof node.id !== 'string' || node.id === '') continue
    // 项目主控节点直接跑在主控会话里，不是子智能体。
    if (node.kind === 'project') continue
    // 计划审批门 = 审批员子智能体（P6-17）：审批员跑过（绑定了会话）才列；
    // 其余系统节点（同步占位等）不列。
    const gate = node.system === true && node.kind === 'gate' && /^sys:plan-approval-v\d+$/.test(String(node.id))
    if (node.system === true && !gate) continue
    if (gate && textOfDetail(node.chatSessionId) === '') continue
    const attempts = byNode.get(node.id) ?? []
    attempts.sort((left, right) => {
      const leftNo = Number.isFinite(left.attemptNo) ? left.attemptNo : 0
      const rightNo = Number.isFinite(right.attemptNo) ? right.attemptNo : 0
      if (leftNo !== rightNo) return rightNo - leftNo
      return (Number.isFinite(right.startedAt) ? right.startedAt : 0)
        - (Number.isFinite(left.startedAt) ? left.startedAt : 0)
    })
    const latest = attempts.length > 0 ? attempts[0] : null
    const status = textOfDetail(node.status) === '' ? 'draft' : textOfDetail(node.status)
    const running = status === 'running' || status === 'verifying'
    const chatSession = textOfDetail(node.chatSessionId)
    const activeSession = textOfDetail(node.activeSessionId)
    const sessionId = chatSession !== '' ? chatSession : activeSession
    // 既没在跑、也没会话/历史 attempt 的节点从未作为子智能体出现过。
    if (!running && sessionId === '' && attempts.length === 0) continue
    // 门禁没有 attempt，也没有可靠的审批起止（updatedAt 会被后续绑定会话改写）：
    // 时长留空（UI 显示「—」），不用一个会骗人的数字。
    const startedAt = latest !== null && Number.isFinite(latest.startedAt) ? latest.startedAt : null
    const endedAt = latest !== null && Number.isFinite(latest.endedAt) ? latest.endedAt : null
    const live = running && startedAt !== null && endedAt === null
    const durationMs = startedAt === null
      ? null
      : endedAt !== null
        ? Math.max(0, endedAt - startedAt)
        : running ? Math.max(0, now - startedAt) : null
    const cost = latest !== null && latest.cost !== null && typeof latest.cost === 'object' ? latest.cost : null
    const tokensIn = cost !== null && Number.isFinite(cost.tokensIn) ? cost.tokensIn : 0
    const tokensOut = cost !== null && Number.isFinite(cost.tokensOut) ? cost.tokensOut : 0
    rows.push({
      id: node.id,
      name: textOfDetail(node.name) === '' ? node.id : textOfDetail(node.name),
      kind: textOfDetail(node.kind) === '' ? 'node' : textOfDetail(node.kind),
      status,
      running,
      live,
      sessionId: sessionId === '' ? null : sessionId,
      attempts: attempts.length,
      startedAt,
      endedAt,
      durationMs,
      tokens: tokensIn + tokensOut > 0 ? tokensIn + tokensOut : null,
    })
  }
  const running = rows.filter(row => row.running).sort((left, right) => {
    const leftAt = left.startedAt === null ? Number.POSITIVE_INFINITY : left.startedAt
    const rightAt = right.startedAt === null ? Number.POSITIVE_INFINITY : right.startedAt
    return leftAt - rightAt || left.name.localeCompare(right.name)
  })
  const history = rows.filter(row => !row.running).sort((left, right) => {
    const leftAt = left.endedAt ?? left.startedAt ?? 0
    const rightAt = right.endedAt ?? right.startedAt ?? 0
    return rightAt - leftAt || left.name.localeCompare(right.name)
  })
  return { total: rows.length, running, history }
}

/**
 * 子智能体时长文案：`42 秒` / `1 分 02 秒` / `1 时 05 分`；非法值返回空串
 * （UI 用「—」占位，绝不把 null 渲染成 0 秒）。
 *
 * @param {number|null|undefined} ms
 * @returns {string}
 */
export function formatSubagentDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return ''
  const totalSeconds = Math.round(ms / 1000)
  if (totalSeconds < 60) return String(totalSeconds) + ' 秒'
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return String(minutes) + ' 分 ' + String(seconds).padStart(2, '0') + ' 秒'
  const hours = Math.floor(minutes / 60)
  return String(hours) + ' 时 ' + String(minutes % 60).padStart(2, '0') + ' 分'
}
