/**
 * 策略引擎（S1 地基 / S3 接入）：确定性规则 + 风险分级 + 判定。
 *
 * 纯逻辑，不 import 宿主包，也不调用模型——「策略即代码」：同一棵树、同一版本
 * 的规则必然得到同一判定，便于单测、审计与离线复核。模型的评审意见（plan-approver）
 * 只能作为额外证据/软规则输入，不能替代这里的 hard 规则。
 *
 * 判定：
 *   reject   —— 任一 hard 规则失败（计划不可执行/不可安全执行）；
 *   escalate —— 无 hard 失败，但有 soft 失败、或风险等级为 high/critical；
 *   approve  —— 其余（低/中风险、规则全过、审批者≠作者）。
 */
import { canonicalJson, sha256 } from './tree-version.js'
import { acceptanceItemsOf, PLACEHOLDER_ACCEPTANCE } from './traceability.js'
import { isContainerKind } from '../../shared/kind-contract.js'

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

export const POLICY_ID = 'orchestrator-policy'
/**
 * 规则集版本：改规则/阈值必须 bump，旧 decision 会因版本不一致被要求重审。
 * 从 0.1.0 起（与插件版本同起点）；比较用严格相等，不要求整数。
 */
export const POLICY_VERSION = '0.1.0'

export const RISK_CLASSES = Object.freeze(['low', 'medium', 'high', 'critical'])
const RISK_ORDER = Object.freeze({ low: 0, medium: 1, high: 2, critical: 3 })

/** 写范围禁用前缀（与计划校验 V 规则一致）。 */
const BANNED_SCOPE = [/^\.git(?:\/|$)/, /^\.dsh(?:\/|$)/, /^node_modules(?:\/|$)/, /^\.orchestrator\/(?:storages|iso)(?:\/|$)/]

/** 需要写范围的非只读叶子 kind（task 必须声明写范围；review/gate 等只读节点除外）。 */
const WRITING_LEAF_KINDS = new Set(['task', 'bugfix', 'refactor', 'integration', 'migration', 'deploy', 'page', 'component', 'api', 'style', 'data'])

/**
 * 风险标签库：按命中文本升级风险等级。
 *
 * 每个标签除了「怎么命中」还带「命中意味着什么」（`why`）和「人工该核验什么」（`verify`）：
 * 审批人看到的不能只是任务名 + 关键词，否则等于让模型替人做判断。`verify` 是通用的核验清单，
 * 不针对具体项目。
 */
export const RISK_TAG_RULES = Object.freeze([
  {
    tag: 'secrets', level: 'critical',
    pattern: /(?:^|[^a-z])(?:private[ _-]?key|api[ _-]?key|\.env(?:\b|$)|secret[ _-]?key|credential file)(?:[^a-z]|$)|密钥|私钥|凭证文件/i,
    why: '会接触密钥/凭证：一旦被写入代码、日志或提交历史，泄露不可撤回，只能轮换。',
    verify: ['确认密钥来自环境变量/密钥管理，不落库、不进日志', '确认 .env / 私钥路径不在写范围内'],
  },
  {
    tag: 'security', level: 'high',
    pattern: /\bauth(?:entication|orization)?\b|\boauth\b|\bjwt\b|\btoken\b|\bsecret\b|\bpassword\b|\bcredential\b|\bcrypto\b|\bencrypt|认证|鉴权|授权|令牌|密码|加密|解密|凭证/i,
    // 「设计令牌 / design token」是前端设计变量，误判会把纯 UI 任务标成安全风险，
    // 人工审批时看到假阳性反而更难判断。
    negate: /设计令牌|设计变量|design[ _-]?tokens?|spacing[ _-]?tokens?/i,
    why: '会改认证/鉴权/会话逻辑：配错通常是「全站登不上」或「越权访问」，且上线后才发现。',
    verify: ['确认有未登录 401 / 越权 403 / 登录退出的可执行用例', '确认密码、令牌不写日志、不进响应'],
  },
  {
    tag: 'data-migration', level: 'high',
    pattern: /\bmigrat(?:e|ion|ing)\b|\bbackfill\b|\bschema[ _-]?(?:upgrade|change)\b|迁移|回填|数据升级/i,
    why: '会改表结构或批量改数据：脚本不幂等或失败中断时，数据可能处于半迁移状态，回滚成本最高。',
    verify: ['确认迁移脚本幂等、可重复执行', '确认失败能回滚或有备份/校验命令'],
  },
  {
    tag: 'destructive', level: 'high',
    pattern: /\b(?:delete|drop|truncate|purge|wipe|destroy)\b|\brm[ _-]?rf\b|删除|清空|销毁|截断/i,
    why: '包含删除/清空一类不可逆操作：误执行（缺 where、路径算错）会直接丢数据。',
    verify: ['确认删除有精确条件或白名单，不是整表/整目录', '确认有 dry-run、备份或事务保护'],
  },
  {
    tag: 'external-side-effect', level: 'high',
    pattern: /\b(?:deploy|publish|release|webhook|payment|stripe|email|sms|notify)\b|部署|发布|上线|支付|邮件|短信/i,
    why: '会触发部署/发布/支付/通知等对外动作：失败不是回滚一行代码，而是已经作用到真实环境或用户。',
    verify: ['确认先在本地/测试环境执行，不直连生产', '确认失败可重试、有回滚或确认步骤'],
  },
  {
    tag: 'permission', level: 'high',
    pattern: /\b(?:permission|rbac|acl|role[ _-]?based)\b|权限|角色/i,
    why: '会改权限/角色模型：配错要么越权（安全事故），要么正常用户被挡在门外。',
    verify: ['确认每种角色都有允许/禁止两条路径的用例', '确认权限变更可回滚（默认拒绝优于默认放行）'],
  },
])

/** 规则清单（顺序即报告顺序）。 */
export const POLICY_RULES = Object.freeze([
  { id: 'P-01', severity: 'hard', title: '依赖/父子无环且节点可达' },
  { id: 'P-02', severity: 'hard', title: '容器非空、无孤儿节点' },
  { id: 'P-03', severity: 'soft', title: '并行叶子写范围不重叠' },
  { id: 'P-04', severity: 'hard', title: '验收项/检查可执行且非占位' },
  { id: 'P-05', severity: 'soft', title: '需求覆盖矩阵完整' },
  { id: 'P-06', severity: 'hard', title: '预算估算合理' },
  { id: 'P-07', severity: 'hard', title: '审批者≠拆树作者' },
  { id: 'P-08', severity: 'soft', title: '高风险操作升级复核' },
  { id: 'P-09', severity: 'hard', title: '写范围安全（cwd 内、非禁用路径）' },
  { id: 'P-10', severity: 'soft', title: '检查可执行性（命令/超时）' },
  { id: 'P-12', severity: 'hard', title: '节点数/深度上限' },
])

export const POLICY_LIMITS = Object.freeze({ maxNodes: 200, maxDepth: 6 })

const rule = (id, ok, detail = '') => ({
  id,
  severity: POLICY_RULES.find((item) => item.id === id)?.severity ?? 'soft',
  ok: ok === true,
  detail: typeof detail === 'string' ? detail : '',
})

const childrenMap = (nodes) => {
  const children = new Map()
  for (const node of nodes) {
    if (!isRecord(node) || !nonEmpty(node.id)) continue
    if (node.parentId === null || node.parentId === undefined) continue
    if (!children.has(node.parentId)) children.set(node.parentId, [])
    children.get(node.parentId).push(node)
  }
  return children
}

const leavesList = (nodes) => {
  const children = childrenMap(nodes)
  return nodes.filter((node) => isRecord(node) && !children.has(node.id))
}

/** P-01：depends 环 / parent 环。 */
function ruleAcyclic(nodes, edges) {
  const graph = new Map(nodes.map((node) => [node.id, []]))
  for (const edge of edges) {
    if (!isRecord(edge) || edge.type !== 'depends') continue
    if (!graph.has(edge.from)) continue
    graph.get(edge.from).push(edge.to)
  }
  const state = new Map()
  const visit = (id) => {
    const mark = state.get(id) ?? 0
    if (mark === 1) return true
    if (mark === 2) return false
    state.set(id, 1)
    for (const next of graph.get(id) ?? []) if (visit(next)) return true
    state.set(id, 2)
    return false
  }
  for (const id of graph.keys()) if (visit(id)) return rule('P-01', false, '存在 depends 环')
  const byId = new Map(nodes.map((node) => [node.id, node]))
  for (const node of nodes) {
    const seen = new Set([node.id])
    let current = node
    while (current !== undefined && current.parentId !== null && current.parentId !== undefined) {
      if (!byId.has(current.parentId)) return rule('P-01', false, `父节点不存在：${current.id} → ${current.parentId}`)
      if (seen.has(current.parentId)) return rule('P-01', false, `父子环：${current.parentId}`)
      seen.add(current.parentId)
      current = byId.get(current.parentId)
    }
  }
  return rule('P-01', true)
}

/** P-02：容器必须有子节点；除根外每个节点必须挂在存在的父节点上。 */
function ruleContainers(nodes) {
  const children = childrenMap(nodes)
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const problems = []
  for (const node of nodes) {
    if (node.parentId !== null && node.parentId !== undefined && !byId.has(node.parentId)) {
      problems.push(`孤儿节点：${node.id}`)
      continue
    }
    if (isContainerKind(node.kind) && !children.has(node.id)) problems.push(`空容器：${node.id}`)
    if (node.kind === 'project' && !children.has(node.id)) problems.push('项目根无子节点')
  }
  return problems.length === 0
    ? rule('P-02', true)
    : rule('P-02', false, problems.slice(0, 5).join('；'))
}

/** 写范围两两是否相交（支持 `*` 段与目录前缀；`**` 视为其后缀任意）。 */
export function scopesOverlap(left, right) {
  const a = Array.isArray(left) ? left.filter(nonEmpty) : []
  const b = Array.isArray(right) ? right.filter(nonEmpty) : []
  const segments = (scope) => scope.replace(/\/+$/, '').split('/')
  const matchSegments = (x, y) => {
    const leftSeg = segments(x)
    const rightSeg = segments(y)
    const length = Math.min(leftSeg.length, rightSeg.length)
    for (let index = 0; index < length; index += 1) {
      const l = leftSeg[index]
      const r = rightSeg[index]
      if (l === '**' || r === '**') return true
      if (l === '*' || r === '*') continue
      if (l !== r) return false
    }
    return true
  }
  for (const x of a) {
    for (const y of b) {
      if (matchSegments(x, y)) return true
    }
  }
  return false
}

/** P-03：互不依赖、互不包含的并行叶子写范围重叠（需要契约/顺序，否则升级）。 */
function ruleScopeOverlap(nodes, edges) {
  const leaves = leavesList(nodes)
  const depends = new Map()
  for (const edge of edges) {
    if (!isRecord(edge) || edge.type !== 'depends') continue
    if (!depends.has(edge.from)) depends.set(edge.from, new Set())
    depends.get(edge.from).add(edge.to)
  }
  const ancestorSet = new Map()
  const ancestors = (nodeId) => {
    if (ancestorSet.has(nodeId)) return ancestorSet.get(nodeId)
    const byId = new Map(nodes.map((node) => [node.id, node]))
    const set = new Set()
    let current = byId.get(nodeId)
    while (current !== undefined && current.parentId !== null && current.parentId !== undefined) {
      set.add(current.parentId)
      current = byId.get(current.parentId)
    }
    ancestorSet.set(nodeId, set)
    return set
  }
  const related = (a, b) => ancestors(a.id).has(b.id) || ancestors(b.id).has(a.id)
    || depends.get(a.id)?.has(b.id) === true || depends.get(b.id)?.has(a.id) === true
  const conflicts = []
  for (let i = 0; i < leaves.length; i += 1) {
    for (let j = i + 1; j < leaves.length; j += 1) {
      const a = leaves[i]
      const b = leaves[j]
      if (related(a, b)) continue
      if (!scopesOverlap(a.scope, b.scope)) continue
      const shared = (Array.isArray(a.scope) ? a.scope : []).filter((scope) => scopesOverlap([scope], b.scope))
      conflicts.push(`${a.id}↔${b.id}（${shared.slice(0, 2).join(',')}）`)
    }
  }
  return conflicts.length === 0
    ? rule('P-03', true)
    : rule('P-03', false, `写范围重叠：${conflicts.slice(0, 3).join('；')}`)
}

/** P-04：叶子验收项 ≥1、非占位；checks 有 command。 */
function ruleAcceptance(nodes) {
  const leaves = leavesList(nodes).filter((node) => node.system !== true)
  const problems = []
  for (const leaf of leaves) {
    const items = acceptanceItemsOf(leaf)
    if (items.length === 0) {
      problems.push(`${leaf.id} 无验收项`)
      continue
    }
    const placeholder = items.find((item) => !nonEmpty(item.text) || PLACEHOLDER_ACCEPTANCE.test(item.text.trim()))
    if (placeholder !== undefined) problems.push(`${leaf.id} 验收项占位/为空`)
    const badCheck = (Array.isArray(leaf.checks) ? leaf.checks : []).find((check) => {
      if (!isRecord(check)) return true
      const isCommand = check.kind === 'cmd' || check.kind === 'command' || check.type === 'cmd' || check.type === 'command'
      return isCommand && !nonEmpty(check.command) && !nonEmpty(check.cmd)
    })
    if (badCheck !== undefined) problems.push(`${leaf.id} 检查缺命令`)
  }
  return problems.length === 0
    ? rule('P-04', true)
    : rule('P-04', false, problems.slice(0, 5).join('；'))
}

/** P-05：active 需求至少一个节点；有需求时叶子应挂需求。 */
function ruleRequirementCoverage(nodes, requirements) {
  const active = (Array.isArray(requirements) ? requirements : [])
    .filter((requirement) => isRecord(requirement) && requirement.status !== 'dropped' && requirement.status !== 'superseded')
  if (active.length === 0) return rule('P-05', true, '未登记需求，跳过覆盖检查')
  const problems = []
  const linked = new Set()
  for (const node of nodes) {
    for (const id of Array.isArray(node.requirementIds) ? node.requirementIds : []) linked.add(id)
    for (const item of acceptanceItemsOf(node)) if (nonEmpty(item.requirementId)) linked.add(item.requirementId)
  }
  for (const requirement of active) {
    if (!linked.has(requirement.requirementId)) problems.push(`需求无节点：${requirement.requirementId}`)
  }
  // 只有可写任务需要挂需求；gate/human/review 是审批/核验节点，不承载需求。
  const leaves = leavesList(nodes).filter((node) => node.system !== true && node.kind === 'task')
  const unlinked = leaves.filter((leaf) => {
    const ids = Array.isArray(leaf.requirementIds) ? leaf.requirementIds : []
    const itemIds = acceptanceItemsOf(leaf).map((item) => item.requirementId).filter(nonEmpty)
    return ids.length === 0 && itemIds.length === 0
  })
  if (unlinked.length > 0) problems.push(`${unlinked.length} 个叶子未挂需求`)
  return problems.length === 0
    ? rule('P-05', true)
    : rule('P-05', false, problems.slice(0, 4).join('；'))
}

/** P-06：估算（叶子 estimate.tokens / estimateFiles）总和不超过预算上限。 */
function ruleBudget(nodes, budget) {
  if (!isRecord(budget)) return rule('P-06', true, '未提供预算')
  const leaves = leavesList(nodes).filter((node) => node.system !== true)
  const estimatedTokens = leaves.reduce((sum, leaf) => {
    const tokens = leaf.estimate?.tokens
    if (Number.isFinite(tokens) && tokens > 0) return sum + tokens
    const files = Number.isFinite(leaf.estimateFiles) ? leaf.estimateFiles : 0
    return sum + files * 1800
  }, 0)
  if (Number.isFinite(budget.maxTokens) && budget.maxTokens > 0 && estimatedTokens > budget.maxTokens) {
    return rule('P-06', false, `估算 ${estimatedTokens} tokens > 预算 ${budget.maxTokens}`)
  }
  if (Number.isFinite(budget.remainingTokens) && budget.remainingTokens > 0 && estimatedTokens > budget.remainingTokens) {
    return rule('P-06', false, `估算 ${estimatedTokens} tokens > 剩余预算 ${budget.remainingTokens}`)
  }
  return rule('P-06', true)
}

/** P-07：审批者不能是拆树作者（同一身份不得自证）。 */
function ruleAuthorSeparation(author, approverId) {
  if (!nonEmpty(approverId) || !isRecord(author) || !nonEmpty(author.id)) return rule('P-07', true, '未提供审批者')
  if (author.id === approverId) return rule('P-07', false, `审批者与作者同一身份：${approverId}`)
  return rule('P-07', true)
}

/** P-09：写范围不能绝对路径/越界，不能含禁用目录；写叶子必须有 scope。 */
function ruleScopeSafety(nodes) {
  const problems = []
  for (const node of nodes) {
    const scope = Array.isArray(node.scope) ? node.scope : []
    for (const entry of scope) {
      if (!nonEmpty(entry)) continue
      if (/^(?:\/|[A-Za-z]:[\\/])/.test(entry)) problems.push(`${node.id} 绝对路径：${entry}`)
      if (entry.split('/').includes('..')) problems.push(`${node.id} 含 ..：${entry}`)
      if (BANNED_SCOPE.some((pattern) => pattern.test(entry))) problems.push(`${node.id} 禁用路径：${entry}`)
    }
    if (WRITING_LEAF_KINDS.has(node.kind) && node.readOnly !== true && scope.length === 0) {
      problems.push(`${node.id} 缺写范围`)
    }
  }
  return problems.length === 0
    ? rule('P-09', true)
    : rule('P-09', false, problems.slice(0, 5).join('；'))
}

/** P-10：检查命令/超时/重复 id 的可执行性提示（软）。 */
function ruleCheckQuality(nodes) {
  const problems = []
  for (const node of nodes) {
    const checks = Array.isArray(node.checks) ? node.checks : []
    const ids = new Set()
    for (const check of checks) {
      if (!isRecord(check)) {
        problems.push(`${node.id} 检查形状非法`)
        continue
      }
      const id = String(check.id ?? check.name ?? '')
      if (id !== '' && ids.has(id)) problems.push(`${node.id} 检查 id 重复：${id}`)
      ids.add(id)
      const isCommand = check.kind === 'cmd' || check.kind === 'command' || check.type === 'cmd' || check.type === 'command'
      if (isCommand && Number.isFinite(check.timeoutMs) && check.timeoutMs <= 0) {
        problems.push(`${node.id} 检查超时非法`)
      }
      if (isCommand && !Number.isInteger(check.expectedExit) && !Number.isInteger(check.expectExit)) {
        problems.push(`${node.id} 未声明期望退出码（提示）`)
      }
    }
  }
  return problems.length === 0 ? rule('P-10', true) : rule('P-10', false, problems.slice(0, 4).join('；'))
}

/** P-12：节点数 / 深度上限。 */
function ruleLimits(nodes) {
  if (nodes.length > POLICY_LIMITS.maxNodes) return rule('P-12', false, `节点数 ${nodes.length} > ${POLICY_LIMITS.maxNodes}`)
  const byId = new Map(nodes.map((node) => [node.id, node]))
  let maxDepth = 0
  for (const node of nodes) {
    let depth = 0
    let current = node
    const seen = new Set()
    while (current !== undefined && current.parentId !== null && current.parentId !== undefined) {
      if (seen.has(current.id)) break
      seen.add(current.id)
      depth += 1
      current = byId.get(current.parentId)
    }
    maxDepth = Math.max(maxDepth, depth)
  }
  return maxDepth > POLICY_LIMITS.maxDepth
    ? rule('P-12', false, `深度 ${maxDepth} > ${POLICY_LIMITS.maxDepth}`)
    : rule('P-12', true)
}

/** 参与风险扫描的节点（可执行工作；审批/核验/容器不产生副作用，不按名字升级风险）。 */
const RISK_NODE_KINDS = new Set(['task', 'bugfix', 'refactor', 'integration', 'migration', 'deploy', 'api', 'page', 'component', 'style', 'data'])

/**
 * 风险分级：扫描节点文本（name/intent/scope/checks）与 kind/cat。
 * 返回最高等级 + 命中标签 + 原因（含 nodeId）。
 */
export function classifyRisk({ nodes = [], extraText = [] } = {}) {
  const nodeList = Array.isArray(nodes) ? nodes.filter(isRecord) : []
  const tags = new Set()
  const reasons = []
  let level = 'low'
  // 同一节点 + 同一标签只记一次（文本命中与 kind/cat 命中会给同一条任务重复加噪）。
  const seen = new Set()
  const bump = (tag, nodeId, matched, ruleLevel) => {
    const key = `${tag}|${nodeId ?? ''}`
    if (seen.has(key)) return
    seen.add(key)
    tags.add(tag)
    if (RISK_ORDER[ruleLevel] > RISK_ORDER[level]) level = ruleLevel
    reasons.push({ tag, nodeId, match: String(matched).slice(0, 80), level: ruleLevel })
  }
  for (const node of nodeList) {
    if (!RISK_NODE_KINDS.has(node.kind)) continue
    const texts = [
      node.name, node.intent,
      ...(Array.isArray(node.scope) ? node.scope : []),
      ...(Array.isArray(node.checks) ? node.checks.map((check) => `${check?.command ?? ''} ${check?.cmd ?? ''}`) : []),
    ].filter(nonEmpty)
    for (const entry of RISK_TAG_RULES) {
      const match = texts.find((text) => entry.pattern.test(text) && !(entry.negate !== undefined && entry.negate.test(text)))
      if (match !== undefined) bump(entry.tag, node.id, match, entry.level)
    }
    if (node.kind === 'deploy') bump('external-side-effect', node.id, 'kind=deploy', 'high')
    if (node.kind === 'migration' || node.cat === 'migration') bump('data-migration', node.id, 'kind/cat=migration', 'high')
  }
  for (const text of Array.isArray(extraText) ? extraText : []) {
    if (!nonEmpty(text)) continue
    for (const entry of RISK_TAG_RULES) {
      if (entry.pattern.test(text)) bump(entry.tag, null, text, entry.level)
    }
  }
  return { class: level, tags: [...tags].sort(), reasons: reasons.slice(0, 20) }
}

/**
 * 评估一张计划树/变更集的审批判定。
 *
 * @param {object} input
 * @param {{nodes?: object[], edges?: object[]}} input.tree
 * @param {object[]} [input.requirements]
 * @param {{id?: string, kind?: string}|null} [input.author] 拆树/提案作者身份
 * @param {string|null} [input.approverId] 审批者身份（检查分离）
 * @param {{maxTokens?: number, remainingTokens?: number}|null} [input.budget]
 * @returns {{ok:boolean, verdict:'approve'|'reject'|'escalate', risk:object, policy:object, reasons:string[]}}
 */
export function evaluatePolicy({ tree, requirements, author, approverId, budget } = {}) {
  const nodeList = (Array.isArray(tree?.nodes) ? tree.nodes : []).filter(isRecord)
  const edgeList = (Array.isArray(tree?.edges) ? tree.edges : []).filter(isRecord)
  const rules = [
    ruleAcyclic(nodeList, edgeList),
    ruleContainers(nodeList),
    ruleScopeOverlap(nodeList, edgeList),
    ruleAcceptance(nodeList),
    ruleRequirementCoverage(nodeList, requirements),
    ruleBudget(nodeList, budget),
    ruleAuthorSeparation(author, approverId),
    ruleScopeSafety(nodeList),
    ruleCheckQuality(nodeList),
    ruleLimits(nodeList),
  ]
  const risk = classifyRisk({ nodes: nodeList })
  // P-08：风险升级作为一条软规则，保持「规则报告」完整。
  const riskOk = RISK_ORDER[risk.class] <= RISK_ORDER.medium
  rules.splice(7, 0, {
    id: 'P-08',
    severity: 'soft',
    ok: riskOk,
    detail: riskOk ? '' : `风险等级 ${risk.class}：${risk.tags.join(',')}`,
  })
  rules.sort((a, b) => a.id.localeCompare(b.id))
  const hardFailures = rules.filter((item) => item.severity === 'hard' && !item.ok)
  const softFailures = rules.filter((item) => item.severity === 'soft' && !item.ok)
  let verdict = 'approve'
  if (hardFailures.length > 0) verdict = 'reject'
  else if (softFailures.length > 0) verdict = 'escalate'
  const policy = {
    id: POLICY_ID,
    version: POLICY_VERSION,
    rulesHash: sha256(canonicalJson(rules.map((item) => ({ id: item.id, severity: item.severity, ok: item.ok })))),
    rules,
  }
  const reasons = [
    ...hardFailures.map((item) => `${item.id} ${item.detail}`),
    ...softFailures.map((item) => `${item.id} ${item.detail}`),
  ].filter(nonEmpty)
  return { ok: true, verdict, risk, policy, reasons }
}

/** 判定是否允许自动批准（不需要人工/独立审批者）。 */
export function canAutoApprove(evaluation) {
  return evaluation?.ok === true && evaluation.verdict === 'approve'
    && RISK_ORDER[evaluation.risk?.class] <= RISK_ORDER.medium
}
