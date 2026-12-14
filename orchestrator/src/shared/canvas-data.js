/**
 * 画布数据适配（P1 Task 6b）：把 host `GET /api/orchestrator/state` 的节点/边映射成
 * 原型 v0.4 画布消费的节点形状（`docs/superpowers/mocks/orchestrator-ui.html` 的 `NODES`）：
 *
 *   { id, parent, kind, title, status, statusText, intent, exec, level, system,
 *     collapsed, disabled, deps, acc, files, badges }
 *
 * 映射规则：
 *   - `title` ← `node.name`，`parent` ← `node.parentId`（父节点不存在的孤儿降级为根）；
 *   - `status` 用原型视觉档位（draft/ready/running/blocked/stale/done），`statusText` 保留
 *     真实中文状态（例如 `awaiting-human` → 视觉 `stale`，文案仍是「待人工」）；
 *   - `deps` ← `edges` 中 `type === 'depends'` 且 `edge.to === node.id` 的 `edge.from`
 *     （即上游依赖；原型用它画虚线并计入「上游 / 下游」指标）；
 *   - `acc` ← `acceptance.length`，`files` ← `scope.length`（原型卡片指标）；
 *   - `badges` 只由真实字段派生：`gate`/`human` 节点类型、`awaiting-human` 状态、
 *     `done` 的 `contract`（契约冻结）、`draft` 但依赖未完成的节点（依赖未就绪）；
 *   - `exec` ← `executor`（空字符串显示「未指定」，绝不伪造成 worker）。
 *
 * `client.js` 是构建产物：构建时本模块去掉 `export` 内联进产物
 * （manifest `{ "shared": "canvas-data" }`）；改完跑 `npm run build:client`，
 * `test/client-build.test.js` 校验产物最新，`test/client-drift.test.js` 继续做行为层比对。
 */

/**
 * host 状态 → 原型视觉档位（原型只有 draft/ready/running/blocked/stale/done 六档）。
 *
 * @param {string|null|undefined} status host `NODE_STATUSES` 之一
 * @returns {'draft'|'ready'|'running'|'blocked'|'stale'|'done'}
 */
export function canvasStatusOf(status) {
  switch (status) {
    case 'ready': return 'ready'
    case 'queued': return 'ready'
    case 'running': return 'running'
    case 'verifying': return 'running'
    case 'blocked': return 'blocked'
    case 'failed': return 'blocked'
    case 'awaiting-human': return 'stale'
    case 'stale': return 'stale'
    case 'done': return 'done'
    case 'draft': return 'draft'
    case 'cancelled': return 'draft'
    default: return 'draft'
  }
}

/**
 * host 状态的用户可读文案（画布卡片 meta / aria-label 用真实文案，不用视觉档位顶替）。
 *
 * @param {string|null|undefined} status host `NODE_STATUSES` 之一
 * @returns {string}
 */
export function canvasStatusText(status) {
  switch (status) {
    case 'ready': return '就绪'
    case 'queued': return '排队中'
    case 'running': return '运行中'
    case 'verifying': return '验收中'
    case 'blocked': return '受阻'
    case 'failed': return '失败'
    case 'awaiting-human': return '待人工'
    case 'stale': return '过期'
    case 'done': return '完成'
    case 'draft': return '草稿'
    case 'cancelled': return '已取消'
    default: return '未知'
  }
}

/**
 * 执行者展示文案：host `executor` 是自由文本，空字符串不伪造成 worker。
 *
 * @param {unknown} executor
 * @returns {string}
 */
export function canvasExecutorLabel(executor) {
  if (typeof executor !== 'string') return '未指定'
  const trimmed = executor.trim()
  return trimmed === '' ? '未指定' : trimmed
}

/**
 * 原型卡片的 class / data-* / 动作行映射（原型 `nodeHTML` 的 `disabled`/`loading` 分支）。
 *
 * 原型只有 `disabled` / `loading` 两个演示态与六个视觉档位：禁用节点渲染
 * `class="node s-disabled is-disabled"` + `data-status="disabled"` + `data-state="disabled"`，
 * 加载节点渲染 `s-loading is-loading` + `data-state="loading"`，两者都不出动作行；其余状态
 * 直接透传视觉档位。host 侧 `cancelled` 映射成视觉 `draft` + `disabled:true`，因此渲染时必须
 * 走这里而不能直接拼 `s-${status}`（否则禁用卡片会多出草稿的虚线边框）。
 *
 * @param {{status?: string, disabled?: boolean, loading?: boolean}|null|undefined} node 原型节点形状
 * @returns {{statusClass: string, dataStatus: string, dataState: string,
 *   isDisabled: boolean, isLoading: boolean, showActions: boolean}}
 */
export function canvasCardPresentation(node) {
  const source = node === null || typeof node !== 'object' ? {} : node
  const disabled = source.disabled === true
  const loading = source.loading === true
  const status = typeof source.status === 'string' && source.status !== '' ? source.status : 'draft'
  const visual = disabled ? 'disabled' : loading ? 'loading' : status
  return {
    statusClass: visual,
    dataStatus: visual,
    dataState: disabled ? 'disabled' : loading ? 'loading' : 'default',
    isDisabled: disabled,
    isLoading: loading,
    showActions: !disabled && !loading,
  }
}

/**
 * 原型叶子卡片指标项（原型 `leafMetrics`；顺序 = 渲染顺序）。
 *
 * - 验收：`acc !== undefined`；
 * - 文件：`files > 0`；
 * - 上游：依赖数 `> 0`；
 * - 尝试：`attempts` 非空字符串，非 `0` 开头时用 `warn` 档（原型 `startsWith('0')` 判据）。
 *
 * @param {{acc?: number, files?: number, attempts?: string}|null|undefined} node 原型节点形状
 * @param {number} upstreamCount 上游依赖数
 * @returns {Array<{label: string, value: string|number, tone: string}>} 指标项
 */
export function canvasLeafMetricItems(node, upstreamCount) {
  const source = node === null || typeof node !== 'object' ? {} : node
  const count = Number.isFinite(upstreamCount) ? upstreamCount : 0
  const items = []
  if (source.acc !== undefined) items.push({ label: '验收', value: source.acc, tone: '' })
  if (source.files !== undefined && source.files > 0) items.push({ label: '文件', value: source.files, tone: '' })
  if (count > 0) items.push({ label: '上游', value: count, tone: '' })
  if (typeof source.attempts === 'string' && source.attempts !== '') {
    items.push({ label: '尝试', value: source.attempts, tone: source.attempts.startsWith('0') ? '' : 'warn' })
  }
  if (source.stalled === true) items.push({ label: '停滞', value: '20m', tone: 'warn' })
  if (typeof source.lastFail === 'string' && source.lastFail !== '') items.push({ label: '上次', value: source.lastFail, tone: 'err' })
  return items
}

/**
 * 原型卡片徽章，只由真实字段派生（顺序 = 渲染顺序）。
 *
 * @param {{kind?: string, status?: string}} node host 节点
 * @param {string|undefined} statusCanvas 已映射的视觉档位
 * @param {string[]} deps 该节点的上游依赖 id
 * @param {Map<string, object>} byId nodeId → host 节点
 * @returns {string[]} `frozen` / `gate` / `human` / `wait` 子集
 */
export function canvasBadgesFor(node, statusCanvas, deps, byId) {
  const badges = []
  const status = statusCanvas === undefined ? node.status : statusCanvas
  if (node.kind === 'gate' || node.status === 'awaiting-human') badges.push('gate')
  if (node.kind === 'human') badges.push('human')
  if (node.kind === 'contract' && node.status === 'done') badges.push('frozen')
  // 第三层验收：任务 done 但验收未完成时，卡片上必须能看出来。
  if (node.acceptanceStatus === 'pending') badges.push('accepting')
  if (node.acceptanceStatus === 'rejected') badges.push('accept-rejected')
  if (status === 'draft' && deps.length > 0) {
    const waiting = deps.some((dep) => {
      const target = byId.get(dep)
      return target === undefined || target.status !== 'done'
    })
    if (waiting) badges.push('wait')
  }
  return badges
}

/**
 * 审批进行中的计划门禁节点 id（`sys:plan-approval-v<planVersion>`）。
 *
 * 为什么需要它：门禁节点在自动审批期间仍然是 `awaiting-human`（审批员出结论才翻状态），
 * 只按 host 状态渲染会让用户以为「要自己点批准」。UI 用这个 id 把卡片/详情切成
 * 「自动审批中」。没有审批员服务或没在审时返回 null。
 *
 * @param {{inFlight?: boolean, planVersion?: number|null}|null|undefined} approval
 *   state 路由的 `approval` 字段
 * @returns {string|null}
 */
export function approvingGateIdOf(approval) {
  if (approval === null || typeof approval !== 'object') return null
  if (approval.inFlight !== true) return null
  // 审批 v2：终审阶段的高亮节点是终审节点，不是审批门。
  if (approval.stage === 'final-review') return 'sys:plan-final-review'
  if (!Number.isInteger(approval.planVersion)) return null
  return `sys:plan-approval-v${String(approval.planVersion)}`
}

/**
 * 把 host 节点/边适配成原型画布节点数组（保持 `order` 稳定排序，子节点顺序可复现）。
 *
 * @param {{nodes?: Array<object>, edges?: Array<object>, approval?: object|null}} graph
 *   host `state` 数据（`approval` 用 `approvingGateIdOf` 判定审批进行中）
 * @returns {Array<object>} 原型节点形状
 */
export function adaptCanvasNodes({ nodes, edges, approval } = {}) {
  const list = Array.isArray(nodes) ? nodes : []
  const edgeList = Array.isArray(edges) ? edges : []
  const approvingGateId = approvingGateIdOf(approval)
  const depsOf = new Map()
  for (const edge of edgeList) {
    if (edge === null || typeof edge !== 'object' || edge.type !== 'depends') continue
    if (typeof edge.from !== 'string' || typeof edge.to !== 'string') continue
    if (!depsOf.has(edge.to)) depsOf.set(edge.to, [])
    depsOf.get(edge.to).push(edge.from)
  }
  const sorted = list
    .filter((node) => node !== null && typeof node === 'object' && typeof node.id === 'string' && node.id !== '')
    .sort((a, b) => {
      const orderA = Number.isFinite(a.order) ? a.order : 0
      const orderB = Number.isFinite(b.order) ? b.order : 0
      if (orderA !== orderB) return orderA - orderB
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
  const byId = new Map(sorted.map((node) => [node.id, node]))
  const ids = new Set(sorted.map((node) => node.id))
  const levelOf = (id) => {
    let level = 1
    let current = byId.get(id)
    const seen = new Set()
    while (current !== undefined && current.parentId !== null && current.parentId !== undefined) {
      if (seen.has(current.id)) break
      seen.add(current.id)
      const parent = byId.get(current.parentId)
      if (parent === undefined) break
      current = parent
      level += 1
    }
    return level
  }
  return sorted.map((node) => {
    const deps = (depsOf.get(node.id) ?? [])
      .filter((dep) => ids.has(dep) && dep !== node.id)
      .sort()
    const parent = typeof node.parentId === 'string' && ids.has(node.parentId) && node.parentId !== node.id
      ? node.parentId
      : null
    // P6-17+：自动审批进行中——门禁 node.status 仍是 awaiting-human，但对外语义是「审批中」。
    const approving = approvingGateId !== null && node.id === approvingGateId
    return {
      id: node.id,
      parent,
      kind: typeof node.kind === 'string' ? node.kind : 'api',
      title: typeof node.name === 'string' ? node.name : node.id,
      status: canvasStatusOf(node.status),
      statusText: approving ? '自动审批中' : canvasStatusText(node.status),
      cat: typeof node.cat === 'string' && node.cat !== '' ? node.cat : null,
      // v0.5：保留 host 真实状态，供 awaiting-human 强提醒与卡片专属样式使用（视觉档位仍走 status）。
      hostStatus: approving ? 'approving' : (typeof node.status === 'string' ? node.status : 'draft'),
      ...(approving ? { approving: true } : {}),
      ...(typeof node.attempts === 'string' ? { attempts: node.attempts } : {}),
      ...(node.stalled === true ? { stalled: true } : {}),
      ...(typeof node.lastFail === 'string' ? { lastFail: node.lastFail } : {}),
      intent: typeof node.intent === 'string' ? node.intent : '',
      // 第三层验收：验收子节点要可见/可点，但项目卡统计不能把它当成交付叶子。
      ...(typeof node.acceptanceOf === 'string' && node.acceptanceOf !== '' ? { acceptanceOf: node.acceptanceOf } : {}),
      ...(typeof node.acceptanceStatus === 'string' && node.acceptanceStatus !== '' ? { acceptanceStatus: node.acceptanceStatus } : {}),
      ...(Number.isInteger(node.acceptanceRound) ? { acceptanceRound: node.acceptanceRound } : {}),
      ...(typeof node.acceptanceVerdict === 'string' && node.acceptanceVerdict !== '' ? { acceptanceVerdict: node.acceptanceVerdict } : {}),
      exec: canvasExecutorLabel(node.executor),
      level: levelOf(node.id),
      system: node.system === true,
      collapsed: node.collapsed === true,
      disabled: node.status === 'cancelled',
      deps,
      acc: Array.isArray(node.acceptance) ? node.acceptance.length : 0,
      files: Array.isArray(node.scope) ? node.scope.length : 0,
      badges: canvasBadgesFor(node, canvasStatusOf(node.status), deps, byId),
    }
  })
}

/** 节点真实状态：适配后的节点把 host 状态放在 `hostStatus`（`status` 是原型视觉档位）。 */
const nodeHostStatus = (node) => (typeof node.hostStatus === 'string' && node.hostStatus !== '' ? node.hostStatus : node.status)

/**
 * 项目卡统计（完成 / 运行中 / 受阻 / 待审批）：只统计叶子（无子节点的节点），
 * 待审批 = 带 gate/human 徽章且仍在草稿/过期档的节点。
 *
 * 第三层验收要对得上真实状态：叶子任务 done 但验收子节点受阻时，不能算「完成」，
 * 也不能算「运行中」（旧实现按 acceptanceStatus=pending 一律计入运行中，于是全受阻的
 * 项目卡还会显示「2 运行中」），而是计入「受阻」——那才是用户需要动手的地方。
 *
 * @param {Array<object>} nodes 已适配的原型节点（也接受 host 节点，字段同名即可）
 * @returns {{total: number, leaves: number, done: number, running: number, blocked: number, gates: number}}
 */
export function canvasProjectSummary(nodes) {
  const list = Array.isArray(nodes) ? nodes : []
  const parents = new Set()
  // 验收子节点按被验收任务归组：判断验收是「在跑」还是「卡住」。
  const reviewsByTask = new Map()
  for (const node of list) {
    if (node === null || typeof node !== 'object') continue
    // 验收 review 子节点不参与“父/叶”统计：任务本身才是交付叶子。
    if (typeof node.acceptanceOf === 'string' && node.acceptanceOf !== '') {
      const bucket = reviewsByTask.get(node.acceptanceOf)
      if (bucket === undefined) reviewsByTask.set(node.acceptanceOf, [node])
      else bucket.push(node)
      continue
    }
    if (node.parent !== null && node.parent !== undefined) parents.add(node.parent)
  }
  /** 某任务最新一轮验收子节点（轮次最大；没有轮次时按数组顺序取最后一条）。 */
  const latestReviewOf = (taskId) => {
    const reviews = reviewsByTask.get(taskId)
    if (reviews === undefined || reviews.length === 0) return null
    let latest = reviews[0]
    for (const review of reviews) {
      const round = Number.isInteger(review.acceptanceRound) ? review.acceptanceRound : -1
      const best = Number.isInteger(latest.acceptanceRound) ? latest.acceptanceRound : -1
      if (round > best) latest = review
    }
    return latest
  }
  let leaves = 0
  let done = 0
  let running = 0
  let blocked = 0
  let gates = 0
  for (const node of list) {
    if (node === null || typeof node !== 'object') continue
    // 已取消节点（旧版计划门禁等）既不算未完成叶子，也不算待审批。
    if (node.disabled === true) continue
    // 验收 review 子节点单独展示，不计入交付叶子。
    if (typeof node.acceptanceOf === 'string' && node.acceptanceOf !== '') continue
    if (!parents.has(node.id)) {
      leaves += 1
      const status = nodeHostStatus(node)
      const acceptanceOpen = node.acceptanceStatus === 'pending' || node.acceptanceStatus === 'rejected'
      const review = acceptanceOpen ? latestReviewOf(node.id) : null
      const reviewStatus = review === null ? null : nodeHostStatus(review)
      // 验收子节点自己受阻/失败 → 任务实质上卡在验收，等人工重试评审，不是「运行中」。
      const acceptanceBlocked = reviewStatus === 'blocked' || reviewStatus === 'failed'
      if (status === 'done' && !acceptanceOpen) done += 1
      if (status === 'queued' || status === 'running' || status === 'verifying') running += 1
      // 验收没跑完但评审还活着（或还没建出来）时，任务卡在验收阶段 = 有活。
      else if (acceptanceOpen && !acceptanceBlocked) running += 1
      if (status === 'blocked' || status === 'failed' || (acceptanceOpen && acceptanceBlocked)) blocked += 1
    }
    const badges = Array.isArray(node.badges) ? node.badges : []
    if ((badges.includes('gate') || badges.includes('human')) && (node.status === 'draft' || node.status === 'stale')) gates += 1
  }
  return { total: list.length, leaves, done, running, blocked, gates }
}

/**
 * 一次性适配 project + 节点（画布引擎的 `data` 入参）。
 *
 * @param {{project?: {id?: string, name?: string}|null, nodes?: Array<object>, edges?: Array<object>,
 *   execution?: object|null, approval?: object|null}} graph
 * @returns {{project: {id: string, name: string}|null, nodes: Array<object>, summary: object}}
 */
export function adaptCanvasGraph({ project, nodes, edges, execution, approval } = {}) {
  const adaptedNodes = adaptCanvasNodes({ nodes, edges, approval })
  const adaptedProject = project === null || project === undefined
    ? null
    : {
      id: typeof project.id === 'string' ? project.id : '',
      name: typeof project.name === 'string' ? project.name : '',
      // P3-14 修复：画布运行态需要 project.status/statusReason（暂停/停止 chip）。
      status: typeof project.status === 'string' ? project.status : null,
      statusReason: project.statusReason !== null && typeof project.statusReason === 'object' ? project.statusReason : null,
    }
  return {
    project: adaptedProject,
    nodes: adaptedNodes,
    summary: canvasProjectSummary(adaptedNodes),
    // P3-14 修复：执行面（engine.running）驱动「启动/继续/引擎运行中」按钮。
    execution: execution !== null && typeof execution === 'object' ? execution : null,
  }
}
