/**
 * v0.5 节点契约（纯逻辑，不 import @deepseek-ai/*）。
 *
 * 设计来源：`docs/superpowers/specs/2026-11-17-orchestrator-design.md` §6。
 * 原则：**深度只是结构，kind 才是职能**。kind 决定会话角色、默认能力、子节点约束、
 * 进度来源、重试语义；交付物类别降级为 `task.cat`，不参与行为分派。
 *
 * P1 的 domain 仍保留旧的 25 种 kind（兼容已存数据）；本模块给 P2 拆解/执行引擎提供
 * 唯一契约，并提供 `mapLegacyKind` 供展示层把旧节点映射成 `kind[·cat]`。
 */

/** v0.5 六种 kind（顺序 = UI 展示顺序）。 */
export const ORCH_KINDS = Object.freeze(['project', 'phase', 'task', 'review', 'gate', 'human'])

/** 仅 task 可用的交付物类别（旧 kind 的「类型」降级到这里）。 */
export const TASK_CATS = Object.freeze([
  'spec', 'decision', 'contract', 'api', 'page', 'component', 'migration',
  'integration', 'test', 'doc', 'bugfix',
])

/**
 * kind 契约表。
 *
 * - `children`: 允许的子节点 kind；`null` = 叶子（不能有子节点）。
 * - `defaultCapabilities`: kind 自带、无需授予即生效的能力。
 * - `grantableCapabilities`: 可由祖先/运行期授予、但默认没有的能力。
 * - `progress`: 进度来源（`children` 聚合 / `self` 自身状态机）。
 * - `retry`: 重试语义（`subtree-notify` / `attempt` / `none`）。
 */
export const KIND_CONTRACT = Object.freeze({
  project: Object.freeze({
    label: '项目',
    sessionRole: '主控：目标、拆解、整体重试',
    children: Object.freeze(['phase', 'task']),
    defaultCapabilities: Object.freeze(['project.restart', 'node.create', 'node.assign', 'env.allocate']),
    grantableCapabilities: Object.freeze([]),
    progress: 'children',
    retry: 'project-restart',
    terminalWrite: 'engine',
  }),
  phase: Object.freeze({
    label: '阶段',
    sessionRole: '管理：汇总、派发、子树重试、环境分配；人工介入入口',
    children: Object.freeze(['phase', 'task', 'review', 'gate', 'human']),
    defaultCapabilities: Object.freeze(['node.create', 'node.assign', 'phase.retry_subtree', 'progress.aggregate']),
    grantableCapabilities: Object.freeze(['env.allocate', 'git.branch.create']),
    progress: 'children',
    retry: 'subtree-notify',
    terminalWrite: 'engine',
  }),
  task: Object.freeze({
    label: '任务',
    sessionRole: '执行：干活、报进度、接收验收反馈',
    // task 仍是叶子（children:null）：否则计划策略/完成量会把 task 当容器。
    // 第三层验收的 review 子节点是引擎产物，由 `canContain` 的 task→review 特例放行，
    // 计划节点因缺少 acceptanceOf 仍会被 domain.validateGraph 拒绝。
    children: null,
    defaultCapabilities: Object.freeze(['task.run', 'task.retry', 'session.restart', 'code.write', 'evidence.report']),
    grantableCapabilities: Object.freeze(['env.request', 'git.commit']),
    progress: 'self',
    retry: 'attempt',
    terminalWrite: 'engine',
  }),
  review: Object.freeze({
    label: '评审',
    sessionRole: '独立评审：只读、结构化 findings',
    children: null,
    defaultCapabilities: Object.freeze(['review.reject', 'evidence.read']),
    grantableCapabilities: Object.freeze([]),
    progress: 'self',
    retry: 'attempt',
    terminalWrite: 'engine',
  }),
  gate: Object.freeze({
    label: '门禁',
    sessionRole: '校验/审批：引擎 checks 或人工确认',
    children: null,
    defaultCapabilities: Object.freeze(['gate.verify', 'evidence.read']),
    grantableCapabilities: Object.freeze([]),
    progress: 'self',
    retry: 'checks',
    terminalWrite: 'engine',
  }),
  human: Object.freeze({
    label: '人工',
    sessionRole: '等待人工输入/决策',
    children: null,
    defaultCapabilities: Object.freeze(['human.decide']),
    grantableCapabilities: Object.freeze([]),
    progress: 'self',
    retry: 'none',
    terminalWrite: 'engine',
  }),
})

/**
 * 能力定义。`delegable:false` 表示结构性不可下沉（例如 `project.restart` 永远拿不到
 * task 上）；`scope` 是缺省作用域，运行时可由授权者收窄。
 */
export const CAPABILITIES = Object.freeze({
  'project.restart': Object.freeze({ label: '整个项目重开', delegable: false, scope: 'project' }),
  'node.create': Object.freeze({ label: '创建子节点', delegable: true, scope: 'subtree' }),
  'node.assign': Object.freeze({ label: '派发/改执行者', delegable: true, scope: 'subtree' }),
  'phase.retry_subtree': Object.freeze({ label: '重试 failed 子树', delegable: true, scope: 'subtree' }),
  'phase.retry_all': Object.freeze({ label: '重试整段', delegable: true, scope: 'subtree' }),
  'progress.aggregate': Object.freeze({ label: '聚合进度', delegable: true, scope: 'subtree' }),
  'task.run': Object.freeze({ label: '启动 attempt', delegable: true, scope: 'node' }),
  'task.retry': Object.freeze({ label: '重开 attempt', delegable: true, scope: 'node' }),
  'session.restart': Object.freeze({ label: '重开会话', delegable: true, scope: 'session' }),
  'code.write': Object.freeze({ label: '写代码', delegable: true, scope: 'worktree' }),
  'git.commit': Object.freeze({ label: '提交', delegable: true, scope: 'branch' }),
  'git.branch.create': Object.freeze({ label: '建分支', delegable: true, scope: 'branch-prefix' }),
  'env.allocate': Object.freeze({ label: '分配分支/worktree', delegable: true, scope: 'repo+branch-prefix' }),
  'env.request': Object.freeze({ label: '申请环境', delegable: true, scope: 'node' }),
  'evidence.report': Object.freeze({ label: '提交证据/声明', delegable: true, scope: 'node' }),
  'evidence.read': Object.freeze({ label: '读取证据', delegable: true, scope: 'node' }),
  'gate.verify': Object.freeze({ label: '验收判定', delegable: false, scope: 'target-node' }),
  'review.reject': Object.freeze({ label: '评审驳回', delegable: true, scope: 'target-node' }),
  'human.decide': Object.freeze({ label: '人工决定', delegable: false, scope: 'node' }),
})

/** task.cat 展示名。 */
export const CAT_LABELS = Object.freeze({
  spec: '规格',
  decision: '决策',
  contract: '契约',
  api: '接口',
  page: '页面',
  component: '组件',
  migration: '迁移',
  integration: '联调',
  test: '测试',
  doc: '文档',
  bugfix: '修复',
})

/** 旧 25 种 kind → v0.5 `{kind, cat?}`（P1 展示兼容；P2 写入口只接受 v0.5 组合）。 */
export const LEGACY_KIND_MAP = Object.freeze({
  project: Object.freeze({ kind: 'project' }),
  phase: Object.freeze({ kind: 'phase' }),
  stream: Object.freeze({ kind: 'phase' }),
  module: Object.freeze({ kind: 'phase' }),
  feature: Object.freeze({ kind: 'phase' }),
  spec: Object.freeze({ kind: 'task', cat: 'spec' }),
  decision: Object.freeze({ kind: 'task', cat: 'decision' }),
  contract: Object.freeze({ kind: 'task', cat: 'contract' }),
  research: Object.freeze({ kind: 'task', cat: 'spec' }),
  api: Object.freeze({ kind: 'task', cat: 'api' }),
  service: Object.freeze({ kind: 'task', cat: 'api' }),
  migration: Object.freeze({ kind: 'task', cat: 'migration' }),
  page: Object.freeze({ kind: 'task', cat: 'page' }),
  section: Object.freeze({ kind: 'task', cat: 'page' }),
  component: Object.freeze({ kind: 'task', cat: 'component' }),
  logic: Object.freeze({ kind: 'task', cat: 'component' }),
  integration: Object.freeze({ kind: 'task', cat: 'integration' }),
  test: Object.freeze({ kind: 'task', cat: 'test' }),
  acceptance: Object.freeze({ kind: 'task', cat: 'test' }),
  audit: Object.freeze({ kind: 'review' }),
  review: Object.freeze({ kind: 'review' }),
  gate: Object.freeze({ kind: 'gate' }),
  release: Object.freeze({ kind: 'gate' }),
  human: Object.freeze({ kind: 'human' }),
  bugfix: Object.freeze({ kind: 'task', cat: 'bugfix' }),
  refactor: Object.freeze({ kind: 'task', cat: 'bugfix' }),
  doc: Object.freeze({ kind: 'task', cat: 'doc' }),
  experiment: Object.freeze({ kind: 'task', cat: 'spec' }),
  spike: Object.freeze({ kind: 'task', cat: 'spec' }),
  data: Object.freeze({ kind: 'task', cat: 'migration' }),
  style: Object.freeze({ kind: 'task', cat: 'component' }),
  deploy: Object.freeze({ kind: 'gate' }),
})

/** @param {unknown} kind */
export function isOrchKind(kind) {
  return typeof kind === 'string' && Object.hasOwn(KIND_CONTRACT, kind)
}

/** 该 kind 能否作为容器（`children !== null`）。 */
export function isContainerKind(kind) {
  return isOrchKind(kind) && KIND_CONTRACT[kind].children !== null
}

/**
 * 父子合法性：父 kind 的 `children` 是否包含子 kind。
 *
 * @param {string} parentKind
 * @param {string} childKind
 */
export function canContain(parentKind, childKind) {
  if (!isOrchKind(parentKind) || !isOrchKind(childKind)) return false
  // 第三层验收：任务完成后引擎在任务下挂 review 验收子节点。计划里的 task 仍是叶子
  // （domain.validateGraph 要求子节点 acceptanceOf === 父 task.id，计划节点不带该字段）。
  if (parentKind === 'task' && childKind === 'review') return true
  const children = KIND_CONTRACT[parentKind].children
  return children !== null && children.includes(childKind)
}

/**
 * 有效能力 = (kind 默认 ∪ 显式授予) ∩ 父节点有效能力。
 *
 * - `parentEffective` 为 `null`/`undefined` 表示根节点：默认能力全部生效，且显式授予不能
 *   超过 kind 自身默认 + grantable（根只能通过 `grantableCapabilities` 扩，或由人/宿主配置）。
 * - 非根：只能拿到父节点也有的能力；这是「向下只能收窄」的硬约束。
 *
 * @param {string} kind
 * @param {string[]|null} [parentEffective]
 * @param {string[]} [grants] 祖先/运行期显式授予（必须 ∈ 默认 ∪ grantable）
 * @returns {string[]}
 */
export function effectiveCapabilities(kind, parentEffective = null, grants = []) {
  if (!isOrchKind(kind)) return []
  const contract = KIND_CONTRACT[kind]
  const allowed = new Set([...contract.defaultCapabilities, ...contract.grantableCapabilities])
  const own = new Set(contract.defaultCapabilities)
  for (const grant of Array.isArray(grants) ? grants : []) {
    if (allowed.has(grant)) own.add(grant)
  }
  if (parentEffective === null || parentEffective === undefined) return [...own].sort()
  const parent = new Set(Array.isArray(parentEffective) ? parentEffective : [])
  return [...own].filter((cap) => parent.has(cap)).sort()
}

/**
 * 可继续委托的能力：有效能力中 `delegable:true` 的子集。
 *
 * @param {string[]} effective
 * @returns {string[]}
 */
export function delegableCapabilities(effective) {
  return (Array.isArray(effective) ? effective : [])
    .filter((cap) => CAPABILITIES[cap] !== undefined && CAPABILITIES[cap].delegable === true)
    .sort()
}

/**
 * 旧 kind → v0.5 映射；未知 kind 返回 `null`（调用方决定降级/拒绝）。
 *
 * @param {unknown} kind
 * @returns {{kind: string, cat?: string}|null}
 */
export function mapLegacyKind(kind) {
  if (typeof kind !== 'string') return null
  if (isOrchKind(kind)) {
    const own = KIND_CONTRACT[kind]
    return own === undefined ? null : { kind }
  }
  const mapped = LEGACY_KIND_MAP[kind]
  return mapped === undefined ? null : { ...mapped }
}

/** `kind[· cat]` 展示文案（旧 kind 也能显示）。 */
export function displayKindLabel(kind, cat) {
  const mapped = mapLegacyKind(kind)
  if (mapped === null) return '节点'
  const base = KIND_CONTRACT[mapped.kind].label
  const effectiveCat = mapped.cat !== undefined ? mapped.cat : cat
  return effectiveCat !== undefined && CAT_LABELS[effectiveCat] !== undefined
    ? `${base} · ${CAT_LABELS[effectiveCat]}`
    : base
}
