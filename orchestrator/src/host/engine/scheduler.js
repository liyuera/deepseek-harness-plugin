/**
 * 调度骨架（P3-05，spec §8.1 / §8.2）：只写 `queued`，不执行 attempt。
 *
 * `planTick(state)` 是纯函数：输入项目/节点/边/驱动租约，输出**确定的派发计划**；
 * `createScheduler({loadState, transition}).tick()` 负责单飞 + 逐条 CAS 落库。
 *
 * 派发前门控（§8.1 的可离线判定子集）：
 *   1. 项目 `running` 且计划已批准；
 *   2. 驱动会话 live 且租约未过期（§8.9；租约续期在 P3-11）；
 *   3. 叶子状态 ∈ {ready, stale}，依赖（depends/consumes/verifies）全部 done，
 *      祖先链上没有 draft/cancelled、祖先 gate 未决；
 *   4. executor ∈ {worker, verifier, system} 才占 worker 队列；orchestrator 叶子
 *      gate/human 只进 skipped 说明；**所有 task 都会派发**（P6-03：设计/调研类也一样，
 *      readOnly 只限制写文件，不改变是否执行）；
 *   5. 容量 `min(设置值, maxActiveSubagents-2)`，active = queued+running+verifying；
 *   6. 写范围冲突与 running/queued/verifying 及同批候选串行（保守：可能重叠即冲突）。
 *
 * 预算预留（§8.6）与租约心跳（§8.9）分别由 P3-11 / P3-11 接入；合同冻结与 pin 校验
 * 属 P4 影响/契约面。`stalled` 不是持久状态，不参与排序。
 */
import { globToRegExp } from './glob.js'

/** 未配置时的默认并发（保持历史行为 3）；项目可配到 MAX_WORKERS，实际还受宿主 maxActiveSubagents 限制。 */
export const DEFAULT_MAX_WORKERS = 3
/** maxWorkers 配置上限（UI 默认 10；调度仍会被 capacity-2 截断）。 */
export const MAX_WORKERS = 100
/** 占用调度容量的状态（§8.2：容量按 queued+running 计数，verifying 同样占名额）。 */
export const ACTIVE_STATUSES = Object.freeze(['queued', 'running', 'verifying'])
/** 叶子 kind（容器不派发）。 */
const LEAF_KINDS = Object.freeze(['task', 'review', 'gate', 'human'])
/** 依赖类边：目标必须先 done（§5.3）。 */
const DEPENDENCY_EDGE_TYPES = Object.freeze(['depends', 'consumes', 'verifies'])

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const asArray = (value) => (Array.isArray(value) ? value : [])

/**
 * 节点的执行者类别：worker / verifier / system / driver(orchestrator 叶子) / human / none。
 *
 * @param {object|null|undefined} node
 * @returns {'worker'|'verifier'|'system'|'approver'|'human'|'none'}
 */
export function executorOf(node) {
  if (!isRecord(node)) return 'none'
  // P6-17：普通 gate/human 节点由**审批员子代理**审批（approver）；系统门禁
  // （sys:plan-approval-v* 等 system=true）仍由计划审批服务/人工处理，不进派发队列。
  if (node.kind === 'gate' || node.kind === 'human') return node.system === true ? 'human' : 'approver'
  if (node.kind === 'review') return 'verifier'
  if (node.kind !== 'task') return 'none'
  // P6-03：所有 task 都必须被执行（设计/调研/契约类也一样）；
  // readOnly / cat 只决定写权限与验收方式，不决定「是否执行」。
  if (node.cat === 'test') return 'system'
  return 'worker'
}

/**
 * 依赖 DAG 的拓扑深度（波次）。根 = 1；环（计划校验已拒绝）兜底为 1。
 *
 * @param {{nodes?: object[], edges?: object[]}} graph
 * @returns {Map<string, number>}
 */
export function computeWaves({ nodes, edges } = {}) {
  const list = asArray(nodes)
  const byId = new Map(list.map((node) => [node.id, node]))
  const preds = new Map(list.map((node) => [node.id, []]))
  for (const edge of asArray(edges)) {
    if (!DEPENDENCY_EDGE_TYPES.includes(edge.type)) continue
    if (preds.has(edge.from) && byId.has(edge.to)) preds.get(edge.from).push(edge.to)
  }
  const waves = new Map()
  const visiting = new Set()
  const depthOf = (id) => {
    if (waves.has(id)) return waves.get(id)
    if (visiting.has(id)) return 1
    visiting.add(id)
    let depth = 1
    for (const pred of preds.get(id) ?? []) depth = Math.max(depth, depthOf(pred) + 1)
    visiting.delete(id)
    waves.set(id, depth)
    return depth
  }
  for (const node of list) depthOf(node.id)
  return waves
}

/** @returns {number} 最长依赖链（波次最大值）；空图返回 0。 */
export function criticalPath(graph = {}) {
  let longest = 0
  for (const wave of computeWaves(graph).values()) longest = Math.max(longest, wave)
  return longest
}

/**
 * 两个 scope（glob 数组）是否可能写同一片路径。
 * 保守策略：可能重叠就返回 true（串行比并发写坏安全）。
 *
 * @param {string[]} a
 * @param {string[]} b
 * @returns {boolean}
 */
export function scopesOverlap(a, b) {
  for (const left of asArray(a)) {
    if (typeof left !== 'string' || left === '') continue
    for (const right of asArray(b)) {
      if (typeof right !== 'string' || right === '') continue
      if (patternsMayOverlap(left, right)) return true
    }
  }
  return false
}

function patternsMayOverlap(a, b) {
  if (a === b) return true
  const wildA = /[*?]/.test(a)
  const wildB = /[*?]/.test(b)
  if (!wildA && !wildB) return false // 两个不同字面路径不重叠
  if (!wildA) return globToRegExp(b).test(a)
  if (!wildB) return globToRegExp(a).test(b)
  const dirA = literalDir(a)
  const dirB = literalDir(b)
  if (dirA === '' || dirB === '') return true // 根部通配（如 **）
  return dirA === dirB || dirA.startsWith(dirB) || dirB.startsWith(dirA)
}

/** glob 第一个通配符之前的目录前缀（含尾 `/`；无目录返回 ''）。 */
function literalDir(pattern) {
  const cut = pattern.search(/[*?]/)
  const head = cut === -1 ? pattern : pattern.slice(0, cut)
  const slash = head.lastIndexOf('/')
  return slash === -1 ? '' : head.slice(0, slash + 1)
}

/**
 * 生成一次派发计划（纯函数、不写库）。
 *
 * @param {object} state
 * @param {object} [state.project]
 * @param {object[]} [state.nodes]
 * @param {object[]} [state.edges]
 * @param {{sessionId?: string, live?: boolean, expiresAt?: number}|null} [state.driver]
 * @param {number} [state.capacity] 运行实例 maxActiveSubagents（可选）
 * @param {number} [state.now]
 * @returns {{ok: boolean, reason: string|null, queued: object[], skipped: object[], summary: object}}
 */
export function planTick(state = {}) {
  const input = isRecord(state) ? state : {}
  const nodes = asArray(input.nodes)
  const edges = asArray(input.edges)
  const now = Number.isFinite(input.now) ? input.now : Date.now()

  const gated = gateOf(input.project, input.driver, now)
  if (gated !== null) {
    return { ok: false, reason: gated, queued: [], skipped: [], summary: emptySummary() }
  }

  const byId = new Map(nodes.map((node) => [node.id, node]))
  const waves = computeWaves({ nodes, edges })
  // P6-05 后容器也会被聚合成 running/queued；容器不派发，绝不能占 worker 名额
  // （否则根 + 两个阶段 running 就把 slots 吃完，叶子永远 free=0）。
  const active = nodes.filter((node) => LEAF_KINDS.includes(node.kind) && ACTIVE_STATUSES.includes(node.status))
  const slots = resolveSlots(input.project, input.capacity)
  const free = Math.max(0, slots - active.length)
  const candidates = nodes
    .filter((node) => LEAF_KINDS.includes(node.kind) && (node.status === 'ready' || node.status === 'stale'))
    .sort((a, b) => (waves.get(a.id) ?? 1) - (waves.get(b.id) ?? 1)
      || (Number.isFinite(a.order) ? a.order : 0) - (Number.isFinite(b.order) ? b.order : 0)
      || String(a.id).localeCompare(String(b.id)))

  const skipped = []
  const dispatchable = []
  for (const node of candidates) {
    const executor = executorOf(node)
    if (executor === 'human') { skipped.push({ nodeId: node.id, reason: 'human-gate' }); continue }
    if (executor === 'none') { skipped.push({ nodeId: node.id, reason: 'not-dispatchable' }); continue }
    // 第三层验收：验收 review 子节点只能在被验收任务 done 后派发（不建依赖边，
    // 避免污染画布依赖方向；单任务同时一个由 acceptance service 保证）。
    if (typeof node.acceptanceOf === 'string' && node.acceptanceOf !== '') {
      const target = byId.get(node.acceptanceOf)
      if (target === undefined) { skipped.push({ nodeId: node.id, reason: 'acceptance-target-missing' }); continue }
      if (target.status !== 'done') { skipped.push({ nodeId: node.id, reason: 'acceptance-target-not-done' }); continue }
    }
    const dependency = dependencyIssue(node, byId, edges)
    if (dependency !== null) { skipped.push({ nodeId: node.id, reason: dependency }); continue }
    const ancestor = ancestorIssue(node, byId)
    if (ancestor !== null) { skipped.push({ nodeId: node.id, reason: ancestor }); continue }
    dispatchable.push({ node, executor })
  }

  const queued = []
  const claimed = active
    .filter((node) => asArray(node.scope).length > 0)
    .map((node) => ({ nodeId: node.id, scope: asArray(node.scope) }))
  for (const { node, executor } of dispatchable) {
    if (queued.length >= free) { skipped.push({ nodeId: node.id, reason: 'capacity' }); continue }
    const scope = asArray(node.scope)
    if (scope.length > 0 && claimed.some((item) => scopesOverlap(scope, item.scope))) {
      skipped.push({ nodeId: node.id, reason: 'scope-conflict' })
      continue
    }
    queued.push({ nodeId: node.id, from: node.status, executor, wave: waves.get(node.id) ?? 1 })
    if (scope.length > 0) claimed.push({ nodeId: node.id, scope })
  }

  return {
    ok: true,
    reason: null,
    queued,
    skipped,
    summary: {
      criticalPath: criticalPath({ nodes, edges }),
      slots,
      active: active.length,
      free,
      candidates: candidates.length,
    },
  }
}

/**
 * 创建单飞调度器：`tick()` 内串行执行上一次派发，未结束时新 tick 直接跳过（§8.2）。
 *
 * @param {object} deps
 * @param {() => (object|Promise<object>)} deps.loadState 读取 {project,nodes,edges,driver,capacity,now}
 * @param {(nodeId: string, transition: object) => Promise<object>} deps.transition 通常是 store.transition 的包装
 * @returns {{tick: () => Promise<object>}}
 */
export function createScheduler({ loadState, transition } = {}) {
  if (typeof loadState !== 'function') throw new TypeError('createScheduler({ loadState }) requires a loadState function')
  if (typeof transition !== 'function') throw new TypeError('createScheduler({ transition }) requires a transition function')
  let inFlight = false
  return {
    async tick() {
      if (inFlight) return { ok: false, skipped: true, reason: 'tick-in-flight', queued: [], applied: [] }
      inFlight = true
      try {
        const state = await loadState()
        const plan = planTick(state)
        const applied = []
        for (const candidate of plan.queued) {
          const result = await transition(candidate.nodeId, {
            to: 'queued',
            event: candidate.from === 'stale' ? 'requeue' : 'dispatch',
            expectedStatus: candidate.from,
          })
          applied.push({ nodeId: candidate.nodeId, ...result })
        }
        return { ok: plan.ok, reason: plan.reason, plan, applied }
      } finally {
        inFlight = false
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function gateOf(project, driver, now) {
  if (!isRecord(project) || project.status !== 'running') return 'project-not-running'
  if (!(Number.isInteger(project.approvedPlanVersion) && project.approvedPlanVersion > 0)) return 'plan-not-approved'
  if (!isRecord(driver) || driver.live !== true) return 'driver-offline'
  if (Number.isFinite(driver.expiresAt) && driver.expiresAt <= now) return 'lease-expired'
  return null
}

function resolveSlots(project, capacity) {
  const configuredRaw = isRecord(project) && isRecord(project.settings) ? project.settings.maxWorkers : undefined
  const configured = Number.isInteger(configuredRaw) && configuredRaw > 0
    ? Math.min(MAX_WORKERS, configuredRaw)
    : DEFAULT_MAX_WORKERS
  // 项目设置是「上限」；没有宿主容量信息时直接用它（旧行为），有容量再与
  // maxActiveSubagents-2 取小，给其它会话至少留 2 个名额。
  if (!(Number.isInteger(capacity) && capacity > 0)) return configured
  return Math.max(0, Math.min(configured, capacity - 2))
}

function dependencyIssue(node, byId, edges) {
  for (const edge of edges) {
    if (edge.from !== node.id || !DEPENDENCY_EDGE_TYPES.includes(edge.type)) continue
    const target = byId.get(edge.to)
    if (target === undefined) return 'missing-dependency'
    if (target.status === 'done') continue
    if (['blocked', 'failed', 'cancelled'].includes(target.status)) return 'dependency-blocked'
    return 'dependency-not-done'
  }
  return null
}

function ancestorIssue(node, byId) {
  const seen = new Set()
  let current = node.parentId === null || node.parentId === undefined ? undefined : byId.get(node.parentId)
  while (current !== undefined) {
    if (seen.has(current.id)) break
    seen.add(current.id)
    if (current.kind === 'gate' && current.status !== 'done') return 'gate-pending'
    if (current.status === 'draft') return 'ancestor-draft'
    if (current.status === 'cancelled') return 'ancestor-cancelled'
    current = current.parentId === null || current.parentId === undefined ? undefined : byId.get(current.parentId)
  }
  return null
}

function emptySummary() {
  return { criticalPath: 0, slots: 0, active: 0, free: 0, candidates: 0 }
}
