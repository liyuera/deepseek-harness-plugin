/**
 * P2 计划服务：`orch_scan` 的工作区画像 + `orch_plan` 的校验/落库/审批状态机。
 *
 * 纯逻辑边界：
 *   - `validatePlan()`（domain.js）不做 IO；
 *   - 本模块只通过注入的 store 读写，项目归属由调用方（tools/routes）校验；
 *   - 审批动作是 human-only（只能走带 bearer 的客户端通道），本模块不注册成 agent 工具。
 *
 * v0.5 契约：
 *   - 计划节点只接受 project/phase/task/review/gate/human + task.cat；
 *   - planVersion 每次提交 +1；提交后项目 `awaiting-approval`，生成
 *     `sys:plan-approval-v<version>` 门禁节点（awaiting-human，画布会强提醒）；
 *   - 批准后写 approvedPlanVersion、全部非系统叶子 `ready`、项目 `running`；
 *   - 驳回后门禁 `cancelled`、项目回 `planning`。
 */
import fs from 'node:fs'
import path from 'node:path'
import { NODE_SCHEMA, REQUIREMENT_SCHEMA, validatePlan } from './domain.js'
import { buildChangeset, markChangesetApplied, markChangesetClosed, subjectOfChangeset, taskTreeOf } from './engine/changeset.js'
import { checksHashOf, treeHashOf } from './engine/tree-version.js'
import { invalidateEvidenceFor } from './engine/evidence-invalidation.js'
import { consumeDecision, issueDecision, revokeDecision, subjectHashOf } from './engine/decision.js'
import { classifyRisk, evaluatePolicy, POLICY_ID, POLICY_VERSION, RISK_TAG_RULES } from './engine/policy.js'
import { budgetLimits } from './engine/budget.js'

export const PLAN_GATE_PREFIX = 'sys:plan-approval-v'
/**
 * 终审门禁（P6-19/审批 v2）：与顶层审批节点并列的**兄弟节点**，全局一个、跨版本复用。
 * 自动路径下审批通过后派发；人工最终裁决是唯一跳过终审的路径。
 */
export const PLAN_FINAL_REVIEW_ID = 'sys:plan-final-review'
/** 旧版按版本建的终审门禁前缀，只用于启动清理/兼容读取。 */
export const PLAN_FINAL_REVIEW_PREFIX = 'sys:plan-final-review-v'

const fail = (code, message, extra) => ({ ok: false, code, message, ...(extra === undefined ? {} : { extra }) })
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

const readTextFile = (file, max = 64 * 1024) => {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > max) return null
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

const listDir = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).slice(0, 80)
      .map(entry => ({ name: entry.name, dir: entry.isDirectory() }))
  } catch {
    return []
  }
}

/** 有界工作区画像（不跑子进程、不读凭据；只读 package/README/目录/`.git/HEAD`）。 */
export function scanWorkspace(cwd) {
  if (!nonEmpty(cwd)) return fail('invalid-workspace', '当前会话没有可用的工作区路径')
  let stat
  try {
    stat = fs.statSync(cwd)
  } catch {
    return fail('invalid-workspace', '工作区路径不存在或不可读')
  }
  if (!stat.isDirectory()) return fail('invalid-workspace', '工作区路径不是目录')
  const entries = listDir(cwd)
  const packageText = readTextFile(path.join(cwd, 'package.json'))
  let pkg = null
  if (packageText !== null) {
    try { pkg = JSON.parse(packageText) } catch { pkg = null }
  }
  const testFiles = []
  const walk = (dir, depth) => {
    if (depth > 1 || testFiles.length >= 12) return
    for (const entry of listDir(dir)) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue
      const full = path.join(dir, entry.name)
      if (!entry.dir) {
        if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name) || /(^|\/)(__tests__|test)$/.test(entry.name)) testFiles.push(path.relative(cwd, full))
      } else if (depth < 1) walk(full, depth + 1)
    }
  }
  walk(cwd, 0)
  const gitHead = readTextFile(path.join(cwd, '.git', 'HEAD'), 1024)
  const branch = gitHead === null ? null : (gitHead.startsWith('ref: refs/heads/') ? gitHead.slice('ref: refs/heads/'.length).trim() : 'detached')
  const dirs = entries.filter(entry => entry.dir && !entry.name.startsWith('.')).map(entry => entry.name).slice(0, 20)
  const rootFiles = entries.filter(entry => !entry.dir).map(entry => entry.name).slice(0, 40)
  const readme = ['README.md', 'README.MD', 'readme.md'].find(name => rootFiles.includes(name)) ?? null
  const agents = ['AGENTS.md', '.agents', 'CLAUDE.md'].filter(name => rootFiles.includes(name) || dirs.includes(name))
  const lockfiles = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lockb'].filter(name => rootFiles.includes(name))
  return {
    ok: true,
    workspace: {
      cwd,
      name: path.basename(cwd),
      packageName: typeof pkg?.name === 'string' ? pkg.name : null,
      packageManager: lockfiles[0] ?? (pkg === null ? null : 'npm'),
      scripts: pkg !== null && pkg.scripts !== null && typeof pkg.scripts === 'object' ? Object.keys(pkg.scripts).slice(0, 30) : [],
      dependencies: pkg !== null && pkg.dependencies !== null && typeof pkg.dependencies === 'object' ? Object.keys(pkg.dependencies).slice(0, 40) : [],
      devDependencies: pkg !== null && pkg.devDependencies !== null && typeof pkg.devDependencies === 'object' ? Object.keys(pkg.devDependencies).slice(0, 40) : [],
      dirs,
      rootFiles,
      readme,
      agents,
      git: { branch },
      testFiles,
    },
  }
}

/**
 * @param {{store: object}} deps
 * @returns {object} plan service
 */
export function createPlanService({ store } = {}) {
  if (store === null || store === undefined || typeof store.getProject !== 'function') {
    throw new TypeError('createPlanService({ store }) requires the opened project store')
  }

  const touchProject = async (projectId, patch) => {
    const result = await store.updateProject(projectId, patch)
    if (!result.ok) throw new Error(`project-update-failed:${result.code}`)
    return result.project
  }

  const planGateId = (version) => `${PLAN_GATE_PREFIX}${String(version)}`
  const finalReviewGateId = () => PLAN_FINAL_REVIEW_ID

  // v2/S1：任务树视图（排除系统门禁）与树版本绑定辅助。
  const taskTree = (projectId) => taskTreeOf(store.listNodes(projectId), store.listEdges(projectId))
  const leafCountOf = (nodes) => {
    const parents = new Set(nodes.filter((node) => node.parentId !== null && node.parentId !== undefined).map((node) => node.parentId))
    return nodes.filter((node) => node.system !== true && !parents.has(node.id)).length
  }
  const latestPendingChangeset = (projectId, planVersion) => store.listChangesets(projectId)
    .find((changeset) => changeset.toVersion === planVersion && changeset.status === 'pending-approval') ?? null

  /** 计划输入里边的 id 可省略：用稳定 hash-ish 字符串补。 */
  const normalizePlanInput = (input) => {
    if (input === null || typeof input !== 'object') return input
    const edges = Array.isArray(input.edges) ? input.edges.map((edge, index) => {
      if (edge === null || typeof edge !== 'object') return edge
      return {
        ...edge,
        id: nonEmpty(edge.id) ? edge.id : `e:${String(edge.from ?? '')}>${String(edge.to ?? '')}:${String(index)}`,
      }
    }) : []
    return { ...input, edges }
  }

  const listPlanNodes = (projectId) => store.listNodes(projectId)
  const listPlanEdges = (projectId) => store.listEdges(projectId)

  const summaryOf = (project, nodes, edges) => {
    const byId = new Map(nodes.map(node => [node.id, node]))
    const children = new Map()
    for (const node of nodes) {
      if (node.parentId === null || node.parentId === undefined) continue
      if (!children.has(node.parentId)) children.set(node.parentId, [])
      children.get(node.parentId).push(node)
    }
    const isLeaf = (node) => !children.has(node.id)
    const leaves = nodes.filter(node => node.system !== true && isLeaf(node))
    const status = project?.status ?? 'planning'
    // 只认顶层审批节点 `sys:plan-approval-v<N>`；子审批节点（-sub-）不是计划门禁本身。
    const gate = nodes.find(node => typeof node.id === 'string' && /^sys:plan-approval-v\d+$/.test(node.id) && node.status !== 'cancelled') ?? null
    const checks = []
    for (const node of leaves) {
      for (const check of Array.isArray(node.checks) ? node.checks : []) {
        checks.push({ nodeId: node.id, name: String(check.name ?? check.id ?? 'check'), command: String(check.command ?? check.cmd ?? ''), kind: String(check.kind ?? 'cmd') })
      }
    }
    const scopeUnion = [...new Set(leaves.flatMap(node => Array.isArray(node.scope) ? node.scope : []))].sort()
    const deps = new Map()
    for (const edge of edges) {
      if (edge.type !== 'depends') continue
      if (!deps.has(edge.from)) deps.set(edge.from, [])
      deps.get(edge.from).push(edge.to)
    }
    // 风险扫描与策略引擎同源（classifyRisk），保证「卡片上看到的风险」=「升级审批的那条规则」。
    // 每条命中都补上「这个任务实际会动什么 / 有没有兜底」，审批人才能判断要不要放行——
    // 只给「任务名 + 命中关键词」等于把判断原样退还给模型。
    const riskScan = classifyRisk({ nodes: leaves })
    const dependents = new Map()
    for (const edge of edges) {
      if (edge.type !== 'depends') continue
      if (!dependents.has(edge.to)) dependents.set(edge.to, [])
      dependents.get(edge.to).push(edge.from)
    }
    const COMMAND_RE = /^(?:node|npm|pnpm|npx|yarn|bash|sh|python3?|go|cargo|make|mvn|gradle|dotnet|deno|bun)\b/
    // 风险命中落在「测试任务 / 文档任务」还是「生产代码」：前者不改线上行为，
    // 但仍是可核验的证据；不区分的话测试用例会被当成生产安全风险，清单会失真。
    const TEST_PATH_RE = /^(?:test|tests|__tests__|spec|e2e|fixtures?|mocks?)\//i
    const DOC_PATH_RE = /^(?:docs?|documentation)\//i
    const SCRIPT_PATH_RE = /\.(?:sh|bash|zsh|ps1|bat|cmd|mjs|cjs|js|ts|tsx|jsx|py|rb|go|java|kt|sql)$|^(?:scripts?|bin|deploy|ops)\//i
    const textOf = (node) => `${typeof node?.name === 'string' ? node.name : ''} ${typeof node?.intent === 'string' ? node.intent : ''}`
    const scopeOf = (node) => (Array.isArray(node?.scope) ? node.scope.filter((item) => typeof item === 'string' && item !== '') : [])
    /**
     * 命中的「上下文」：prod = 会改生产代码/可执行脚本；test = 测试/e2e/夹具；doc = 纯文档。
     *
     * 判据不是节点标题，而是**写范围**：`cat:'doc'` 但写了 `scripts/deploy-local.sh` 的任务
     * 仍然是生产动作（会真去部署）；只写 `docs/*.md` 的才是文档任务。
     */
    const contextOf = (node) => {
      if (node === null || node === undefined) return 'prod'
      const scope = scopeOf(node)
      const writesScript = scope.some((item) => SCRIPT_PATH_RE.test(item) && !TEST_PATH_RE.test(item))
      const looksLikeTest = node.cat === 'test' || /测试|用例|\be2e\b|\bunit test\b/i.test(textOf(node))
      if (looksLikeTest && !writesScript && scope.every((item) => TEST_PATH_RE.test(item))) return 'test'
      if (!writesScript && scope.length > 0 && scope.every((item) => DOC_PATH_RE.test(item) || /\.(?:md|mdx|txt)$/i.test(item))) return 'doc'
      return 'prod'
    }
    const UNDO_RE = /回滚|回退|备份|恢复|rollback|backup|restore|migrat\w*\s+down|dry[- _]?run|safe[- _]?mode/i
    const riskDetails = riskScan.reasons.map((item) => {
      const node = item.nodeId === null || item.nodeId === undefined ? null : byId.get(item.nodeId) ?? null
      const checks = Array.isArray(node?.checks) ? node.checks : []
      const checkCommands = checks
        .map((check) => (typeof check?.command === 'string' && check.command !== '' ? check.command : (typeof check?.cmd === 'string' ? check.cmd : '')))
        .filter((command) => command !== '')
      const acceptance = Array.isArray(node?.acceptance) ? node.acceptance.filter((entry) => typeof entry === 'string') : []
      const commands = [...acceptance, ...checkCommands]
      return {
        tag: item.tag,
        level: item.level,
        nodeId: item.nodeId ?? null,
        nodeName: typeof node?.name === 'string' ? node.name : null,
        match: item.match,
        scope: Array.isArray(node?.scope) ? node.scope.slice(0, 8) : [],
        readOnly: node?.readOnly === true,
        checks: checks.length,
        checkCommands: checkCommands.slice(0, 3),
        acceptance: acceptance.length,
        acceptanceCommands: acceptance.filter((text) => COMMAND_RE.test(text.trim())).slice(0, 3),
        upstream: Array.isArray(deps.get(node?.id)) ? deps.get(node.id).length : 0,
        downstream: Array.isArray(dependents.get(node?.id)) ? dependents.get(node.id).length : 0,
        undoSignals: commands.filter((text) => UNDO_RE.test(text)).slice(0, 2),
        // prod = 改生产代码；test = 测试/e2e/夹具；doc = 纯文档。UI 据此把「真风险」和
        // 「可核验的测试覆盖」分开显示，人工不用再自己筛。
        context: contextOf(node),
      }
    })
    const risk = {
      class: riskScan.class,
      tags: riskScan.tags,
      // 标签语义（为什么会升级、人工该核验什么）来自规则库本身，避免 UI 再抄一份口径。
      tagMeta: RISK_TAG_RULES
        .filter((rule) => riskScan.tags.includes(rule.tag))
        .map((rule) => ({
          tag: rule.tag,
          level: rule.level,
          why: typeof rule.why === 'string' ? rule.why : '',
          verify: Array.isArray(rule.verify) ? rule.verify : [],
        })),
      reasons: riskDetails,
      // 全计划兜底水平：0 条节点级 checks = 合入门禁只能按状态判过，风险再高也没有机器验证。
      safeguards: {
        leaves: leaves.length,
        leavesWithChecks: leaves.filter((node) => Array.isArray(node.checks) && node.checks.length > 0).length,
        leafChecks: leaves.reduce((sum, node) => sum + (Array.isArray(node.checks) ? node.checks.length : 0), 0),
      },
      // 命中分布：生产代码几条、测试几条、文档几条——一眼能看出「真正会改线上行为的有几条」。
      contextCounts: {
        prod: riskDetails.filter((item) => item.context === 'prod').length,
        test: riskDetails.filter((item) => item.context === 'test').length,
        doc: riskDetails.filter((item) => item.context === 'doc').length,
      },
    }
    const firstWave = leaves
      .filter(node => (deps.get(node.id) ?? []).length === 0)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .slice(0, 5)
      .map(node => ({ id: node.id, title: node.name, kind: node.kind, cat: node.cat ?? null, estimateFiles: node.estimateFiles ?? null }))
    return {
      projectId: project?.id ?? null,
      planVersion: project?.planVersion ?? 0,
      approvedPlanVersion: project?.approvedPlanVersion ?? null,
      status,
      gateNodeId: gate === null ? null : gate.id,
      nodeCount: nodes.length,
      leafCount: leaves.length,
      checks,
      scopeUnion,
      firstWave,
      attemptsEstimate: leaves.length + Math.ceil(leaves.reduce((sum, node) => sum + (node.estimateFiles ?? 1), 0) / 12),
      tokenEstimate: leaves.reduce((sum, node) => sum + (node.estimateFiles ?? 1) * 1800, 0),
      // 风险明细（P-08 为什么把计划升级为人工裁决）：逐条给到「哪个节点、命中哪个标签、命中的原文」，
      // 人工审批时才有依据判断，而不是只看到一句「high 风险」。
      risk,
      risks: risk.reasons.map(item => `${item.nodeId ?? '项目'} · ${item.tag}：${item.match}`),
    }
  }

  const subApprovalGateId = (version, index) => `${planGateId(version)}-sub-${String(index)}`

  /**
   * 分片审批节点：真实子节点（system gate 挂在顶层审批节点下），一个分片一个会话。
   * 重试时复用同一 id，重置为 running 并换新会话，避免重复节点。
   */
  async function beginSubApproval({ projectId, expectedVersion, index, total, sessionId, parentSessionId, sandboxPinned, nodeIds = [] } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-approval') return fail('not-awaiting-approval', '项目不在等待审批状态')
    const expected = Number.isInteger(expectedVersion) ? expectedVersion : project.planVersion
    if (expected !== project.planVersion) return fail('stale-plan', '计划版本已变化，请刷新后重新审批')
    const gateId = planGateId(project.planVersion)
    const gate = store.getNode(projectId, gateId)
    if (gate === undefined) return fail('unknown-gate', '审批门禁节点不存在')
    const chunkIndex = Number.isInteger(index) && index > 0 ? index : 1
    const chunkTotal = Number.isInteger(total) && total > 0 ? total : 1
    const id = subApprovalGateId(project.planVersion, chunkIndex)
    const existing = store.getNode(projectId, id)
    const node = {
      id,
      projectId,
      parentId: gateId,
      kind: 'gate',
      cat: null,
      name: `计划审批 v${String(project.planVersion)} · 分片 ${String(chunkIndex)}/${String(chunkTotal)}`,
      status: 'running',
      intent: `审批计划 v${String(project.planVersion)} 的第 ${String(chunkIndex)}/${String(chunkTotal)} 片；覆盖节点：${nodeIds.slice(0, 40).map(String).join('、') || '（无）'}`,
      executor: 'agent',
      acceptance: [`分片 ${String(chunkIndex)}/${String(chunkTotal)} 审阅通过`],
      scope: [],
      readOnly: true,
      checks: [],
      targetNodeId: null,
      waitFor: `分片 ${String(chunkIndex)}/${String(chunkTotal)} 审批中`,
      estimateFiles: null,
      pinnedVersion: null,
      attempts: '',
      stalled: false,
      lastFail: '',
      gate: 'none',
      system: true,
      collapsed: false,
      order: chunkIndex,
      chatSessionId: nonEmpty(sessionId) ? sessionId : null,
      chatParentSessionId: nonEmpty(parentSessionId) ? parentSessionId : null,
      chatSandboxPinned: typeof sandboxPinned === 'boolean' ? sandboxPinned : null,
      createdAt: existing !== undefined && Number.isFinite(existing.createdAt) ? existing.createdAt : Date.now(),
      updatedAt: Date.now(),
    }
    const written = await store.putNode(node)
    if (written === null || typeof written !== 'object' || written.ok !== true) {
      return fail('storage-failed', `分片审批节点写入失败：${written?.code ?? ''}`)
    }
    return { ok: true, node: written.node ?? node, nodeId: id }
  }

  /** 分片审批收尾：done 或 blocked + 理由。 */
  async function finishSubApproval({ projectId, expectedVersion, index, approved, reason } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    const expected = Number.isInteger(expectedVersion) ? expectedVersion : project.planVersion
    if (expected !== project.planVersion) return fail('stale-plan', '计划版本已变化，请刷新后重新审批')
    const chunkIndex = Number.isInteger(index) && index > 0 ? index : 1
    const node = store.getNode(projectId, subApprovalGateId(project.planVersion, chunkIndex))
    if (node === undefined) return fail('unknown-gate', '分片审批节点不存在')
    const note = typeof reason === 'string' ? reason.trim().slice(0, 400) : ''
    const next = approved === true
      ? { status: 'done', waitFor: '', lastFail: '' }
      : { status: 'blocked', waitFor: '', lastFail: `分片驳回：${note === '' ? '未给出理由' : note}`.slice(0, 500) }
    const written = await store.putNode({ ...node, ...next, updatedAt: Date.now() })
    if (!written.ok) return fail('storage-failed', '分片审批收尾失败')
    return { ok: true, node: written.node ?? { ...node, ...next } }
  }

  /**
   * 终审派发：在自动审批通过后落一个**兄弟门禁节点**（全局一个，跨版本复用）。
   *
   * 为什么不是匿名会话：终审要跑 1–3 分钟，用户需要看到「谁在终审、审到哪一步」，
   * 事后还要能点开看它的推理。节点在终审开始时就写入（status running + 绑定终审会话），
   * 结论由 `finishFinalReview` 收尾。
   *
   * @param {{projectId: string, expectedVersion?: number, sessionId?: string, parentSessionId?: string, sandboxPinned?: boolean|null, reason?: string}} input
   */
  async function beginFinalReview({ projectId, expectedVersion, sessionId, parentSessionId, sandboxPinned, reason } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-final-review') return fail('not-awaiting-final-review', '项目不在等待终审状态')
    const expected = Number.isInteger(expectedVersion) ? expectedVersion : project.planVersion
    if (expected !== project.planVersion) return fail('stale-plan', '计划版本已变化，请刷新后重新审批')
    const version = project.planVersion
    const approvalGate = store.getNode(projectId, planGateId(version))
    if (approvalGate === undefined) return fail('unknown-gate', '审批门禁节点不存在')
    if (approvalGate.status !== 'done') return fail('approval-not-passed', '审批阶段尚未通过，不能派终审')
    const id = finalReviewGateId()
    const existing = store.getNode(projectId, id)
    const siblings = listPlanNodes(projectId).filter(node => node.parentId === approvalGate.parentId && node.id !== id)
    const note = typeof reason === 'string' && reason.trim() !== '' ? `审批意见：${reason.trim().slice(0, 160)}。` : ''
    const node = {
      id,
      projectId,
      parentId: approvalGate.parentId,
      kind: 'gate',
      cat: null,
      name: '计划终审',
      status: 'running',
      intent: `计划 v${String(version)} 已通过审批，正由独立终审审批员复核：通过则计划生效；驳回则回到规划。${note}`,
      executor: 'agent',
      acceptance: [`计划 v${String(version)} 通过独立终审`],
      scope: [],
      readOnly: true,
      checks: [],
      targetNodeId: approvalGate.id,
      waitFor: `终审计划 v${String(version)}（审批意见是否可执行）`,
      estimateFiles: null,
      pinnedVersion: null,
      attempts: '',
      stalled: false,
      lastFail: '',
      gate: 'none',
      system: true,
      collapsed: false,
      order: existing !== undefined && Number.isFinite(existing.order)
        ? existing.order
        : (siblings.length === 0 ? 0 : Math.max(...siblings.map(item => Number(item.order) || 0)) + 1),
      chatSessionId: nonEmpty(sessionId) ? sessionId : null,
      chatParentSessionId: nonEmpty(parentSessionId) ? parentSessionId : null,
      chatSandboxPinned: typeof sandboxPinned === 'boolean' ? sandboxPinned : null,
      createdAt: existing !== undefined && Number.isFinite(existing.createdAt) ? existing.createdAt : Date.now(),
      updatedAt: Date.now(),
    }
    const written = await store.putNode(node)
    if (written === null || typeof written !== 'object' || written.ok !== true) {
      return fail('storage-failed', '终审门禁写入失败')
    }
    return { ok: true, node: written.node ?? node, gateNodeId: id }
  }

  /** 终审收尾：不可用只阻塞；通过按自动/人工落库；驳回打回 planning。 */
  async function finishFinalReview({ projectId, expectedVersion, approved, reason, sessionId, by = 'agent', unavailable = false } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-final-review') return fail('not-awaiting-final-review', '项目不在等待终审状态')
    const expected = Number.isInteger(expectedVersion) ? expectedVersion : project.planVersion
    if (expected !== project.planVersion) return fail('stale-plan', '计划版本已变化，请刷新后重新审批')
    const node = store.getNode(projectId, finalReviewGateId())
    if (node === undefined) return fail('unknown-gate', '终审门禁节点不存在')
    const note = typeof reason === 'string' ? reason.trim().slice(0, 400) : ''
    if (unavailable === true) {
      const written = await store.putNode({
        ...node,
        status: 'blocked',
        waitFor: '',
        lastFail: `终审审批不可用：${note === '' ? '未给出原因' : note}`.slice(0, 500),
        updatedAt: Date.now(),
      })
      if (!written.ok) return fail('storage-failed', '终审门禁收尾失败')
      return { ok: true, unavailable: true, node: written.node ?? node }
    }
    if (approved === true) {
      const applied = by === 'user'
        ? await approvePlanFinal({
            projectId,
            expectedVersion: project.planVersion,
            by: 'user',
            approverSessionId: nonEmpty(sessionId) ? sessionId : 'human',
            finalReviewSessionId: nonEmpty(sessionId) ? sessionId : undefined,
            note: note === '' ? '人工终审批准' : note,
          })
        : await finalizeApproval({
            projectId,
            expectedVersion: project.planVersion,
            finalReviewSessionId: nonEmpty(sessionId) ? sessionId : undefined,
            note: note === '' ? '终审通过' : note,
          })
      if (applied.ok !== true) {
        await store.putNode({
          ...node,
          status: 'blocked',
          waitFor: '',
          lastFail: `终审通行失败：${String(applied.message ?? applied.code ?? '')}`.slice(0, 500),
          updatedAt: Date.now(),
        })
        return applied
      }
      const written = await store.putNode({ ...node, status: 'done', waitFor: '', lastFail: '', updatedAt: Date.now() })
      if (!written.ok) return fail('storage-failed', '终审门禁收尾失败')
      return { ...applied, ok: true, finalReviewNode: written.node ?? { ...node, status: 'done' } }
    }
    const returned = await returnForRevision({
      projectId,
      expectedVersion: project.planVersion,
      reason: note === '' ? '终审驳回（未给出理由）' : note,
      finalReviewSessionId: nonEmpty(sessionId) ? sessionId : undefined,
    })
    if (returned.ok !== true) return returned
    const written = await store.putNode({
      ...node,
      status: 'blocked',
      waitFor: '',
      lastFail: `终审驳回：${note === '' ? '未给出理由' : note}`.slice(0, 500),
      updatedAt: Date.now(),
    })
    if (!written.ok) return fail('storage-failed', '终审门禁收尾失败')
    return { ...returned, ok: true, finalReviewNode: written.node ?? { ...node, status: 'blocked' } }
  }

  async function submitPlan({ projectId, input } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    const existingNodes = listPlanNodes(projectId)
    const existingEdges = listPlanEdges(projectId)
    const normalizedInput = normalizePlanInput(input)
    const existingRequirements = typeof store.listRequirements === 'function' ? store.listRequirements(projectId) : []
    const checked = validatePlan({ project, input: normalizedInput, existingNodes, existingEdges, existingRequirements })
    if (!checked.ok) return { ok: false, code: checked.code, errors: checked.errors, warnings: checked.warnings, summary: checked.summary }
    const planVersion = (Number.isInteger(project.planVersion) ? project.planVersion : 0) + 1
    // v2/S1：计划输入可带需求项（先校验，失败不写任何节点）。
    const requirementInput = Array.isArray(input?.requirements) ? input.requirements : []
    const addedRequirements = []
    for (const [index, raw] of requirementInput.entries()) {
      const candidate = raw !== null && typeof raw === 'object' ? raw : {}
      const parsed = REQUIREMENT_SCHEMA.parse({
        requirementId: typeof candidate.requirementId === 'string' && candidate.requirementId !== ''
          ? candidate.requirementId
          : `req-${planVersion}-${index + 1}`,
        projectId,
        statement: candidate.statement,
        priority: candidate.priority,
        acceptance: candidate.acceptance,
        source: { kind: 'user', sessionId: project.plannerSessionId ?? null, messageId: null },
      })
      if (!parsed.ok) return fail('invalid-requirement', parsed.message)
      addedRequirements.push(parsed.value)
    }
    // 变更集：基线 = 当前任务树；目标 = 当前任务树 merge 本次计划节点/边。
    // 计划节点先过 NODE_SCHEMA（checks type 等归一化），否则 toHash 会与落库值漂移。
    const normalizedPlanNodes = []
    for (const node of checked.nodes) {
      if (node.system === true) continue
      const parsed = NODE_SCHEMA.parse({ ...node, projectId })
      if (!parsed.ok) return fail(parsed.code ?? 'invalid-node', parsed.message)
      normalizedPlanNodes.push(parsed.value)
    }
    const baseTree = taskTree(projectId)
    const nextNodeMap = new Map(baseTree.nodes.map((node) => [node.id, node]))
    for (const node of normalizedPlanNodes) nextNodeMap.set(node.id, node)
    const nextEdgeMap = new Map(baseTree.edges.map((edge) => [edge.id, edge]))
    for (const edge of checked.edges) {
      if (typeof edge.from !== 'string' || typeof edge.to !== 'string') continue
      nextEdgeMap.set(String(edge.id), { id: edge.id, from: edge.from, to: edge.to, type: edge.type ?? 'depends' })
    }
    const nextTree = { nodes: [...nextNodeMap.values()], edges: [...nextEdgeMap.values()] }
    // 合并后的整树汇总：merge 模式（计划修订）只提交少量节点，`checked.summary` 是
    // 「本次提交」的口径，直接拿来写门禁文案会得到「批准后 0 个首波节点进入 ready」。
    const mergedSummary = summaryOf(project, nextTree.nodes, nextTree.edges)
    const changeset = buildChangeset({
      projectId,
      baseVersion: planVersion - 1,
      baseTree,
      nextTree,
      kind: planVersion === 1 ? 'initial-plan' : 'plan-revision',
      requirementDelta: { added: addedRequirements },
      author: { kind: 'agent', id: project.plannerSessionId ?? 'planner' },
      now: Date.now(),
    })
    // 上一版仍 pending 的变更集先关闭：新版本提交后它不再可能被审批/应用（S1 已知泄漏）。
    for (const previous of store.listChangesets(projectId)) {
      if (previous.status !== 'pending-approval') continue
      const superseded = await store.putChangeset(markChangesetClosed(previous, {
        status: 'superseded',
        reason: `计划 v${String(planVersion)} 重新提交`,
        now: Date.now(),
      }))
      if (superseded.ok !== true) return fail(superseded.code ?? 'storage-failed', '旧变更集关闭失败')
    }
    // 旧审批门禁及其子审批节点置 cancelled；本次写入节点/边（merge：按 id upsert）。
    for (const node of existingNodes) {
      if (typeof node.id === 'string' && node.id.startsWith(PLAN_GATE_PREFIX) && node.status !== 'cancelled') {
        const cancelled = await store.putNode({ ...node, status: 'cancelled', waitFor: '' })
        if (!cancelled.ok) return fail('storage-failed', `旧审批门禁取消失败：${cancelled.code ?? ''}`)
      }
    }
    // 终审节点跨版本复用：新版本提交后先归位，等审批通过再派。
    const previousFinalReview = existingNodes.find(node => node.id === finalReviewGateId())
    if (previousFinalReview !== undefined) {
      const resetFinal = await store.putNode({
        ...previousFinalReview,
        status: 'awaiting-human',
        waitFor: `等待计划 v${String(planVersion)} 审批通过`,
        lastFail: '',
        chatSessionId: null,
        chatParentSessionId: null,
        chatSandboxPinned: null,
        updatedAt: Date.now(),
      })
      if (!resetFinal.ok) return fail('storage-failed', '终审门禁重置失败')
    }
    for (const node of normalizedPlanNodes) {
      const written = await store.putNode({ ...node, projectId })
      if (!written.ok) return fail(written.code ?? 'storage-failed', `节点写入失败：${node.id}`)
    }
    for (const edge of checked.edges) {
      const written = await store.putEdge({ ...edge, projectId })
      if (!written.ok) return fail(written.code ?? 'storage-failed', `边写入失败：${edge.id}`)
    }
    // 计划重提会把节点规格重置为 draft：旧证据全部失效（不变量：规格变了证据不可复用）。
    try {
      await invalidateEvidenceFor({
        store,
        projectId,
        nodeIds: normalizedPlanNodes.map((node) => node.id),
        code: 'plan-resubmit',
        message: `计划 v${String(planVersion)} 重新提交`,
      })
    } catch {
      // 证据失效失败不阻塞计划提交
    }
    for (const requirement of addedRequirements) {
      const written = await store.putRequirement(requirement)
      if (!written.ok) return fail(written.code ?? 'storage-failed', `需求写入失败：${requirement.requirementId}`)
    }
    // 变更集（pending-approval）+ 树版本（version = planVersion）——审批绑定这两个哈希。
    const storedChangeset = await store.putChangeset({ ...changeset, status: 'pending-approval' })
    if (!storedChangeset.ok) return fail(storedChangeset.code ?? 'storage-failed', '变更集写入失败')
    const storedTreeVersion = await store.putTreeVersion({
      version: planVersion,
      projectId,
      parentVersion: planVersion > 1 ? planVersion - 1 : null,
      changesetId: changeset.changesetId,
      hash: changeset.toHash,
      checksHash: checksHashOf(nextTree.nodes),
      nodeCount: nextTree.nodes.length,
      leafCount: leafCountOf(nextTree.nodes),
      snapshot: nextTree,
      approval: null,
      createdAt: Date.now(),
    })
    if (!storedTreeVersion.ok) return fail(storedTreeVersion.code ?? 'storage-failed', '树版本写入失败')
    const rootId = checked.summary.rootId
    const gateId = planGateId(planVersion)
    const root = existingNodes.find(node => node.id === rootId) ?? checked.nodes.find(node => node.id === rootId)
    const siblingOrders = listPlanNodes(projectId).filter(node => node.parentId === rootId).map(node => node.order ?? 0)
    const gateNode = {
      id: gateId,
      projectId,
      parentId: rootId,
      kind: 'gate',
      cat: null,
      name: `计划审批 v${String(planVersion)}`,
      status: 'awaiting-human',
      intent: `计划 v${String(planVersion)} 已通过校验，交给审批员子代理自动审：通过后进入终审，终审通过才让 ${String(mergedSummary.firstWave.length)} 个首波节点进入 ready；审批员不可用或策略无法自动放行时由人工最终裁决。`,
      executor: 'agent',
      acceptance: [`计划 v${String(planVersion)} 已审阅并通过`],
      scope: [],
      readOnly: true,
      checks: [],
      targetNodeId: null,
      waitFor: '审批计划 v' + String(planVersion) + '（checks / scope / 首波 / 预算）',
      estimateFiles: null,
      pinnedVersion: null,
      attempts: '',
      stalled: false,
      lastFail: '',
      gate: 'human',
      system: true,
      collapsed: false,
      order: siblingOrders.length === 0 ? 0 : Math.max(...siblingOrders) + 1,
      chatSessionId: null,
      chatParentSessionId: null,
      chatSandboxPinned: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    const gateWritten = await store.putNode(gateNode)
    if (!gateWritten.ok) return fail('storage-failed', `审批门禁写入失败：${gateWritten.code ?? ''}`)
    let updated
    try {
      updated = await touchProject(projectId, {
        planVersion,
        status: 'awaiting-approval',
        approvedPlanVersion: null,
        brief: typeof input?.project?.brief === 'string' ? input.project.brief : (project.brief ?? ''),
      })
    } catch (error) {
      return fail('storage-failed', String(error?.message ?? error))
    }
    return {
      ok: true,
      planVersion,
      status: 'awaiting-approval',
      gateNodeId: gateId,
      changesetId: changeset.changesetId,
      treeVersion: { version: planVersion, hash: changeset.toHash, checksHash: changeset.checksHash },
      subjectHash: subjectHashOf(subjectOfChangeset(changeset)),
      errors: [],
      warnings: checked.warnings,
      summary: {
        ...checked.summary,
        planVersion,
        gateNodeId: gateId,
        rootId: rootId ?? null,
        rootTitle: root?.name ?? null,
        changeset: {
          changesetId: changeset.changesetId,
          kind: changeset.kind,
          counts: changeset.counts,
          impact: changeset.impact,
          invalidation: changeset.invalidation,
        },
      },
      next: `等待审批「计划审批 v${String(planVersion)}」（变更集 ${changeset.changesetId}，树版本 ${planVersion}）`,
      project: updated,
    }
  }

  const approvalEscalationOf = (evaluation) => {
    const softFailures = Array.isArray(evaluation?.policy?.rules)
      ? evaluation.policy.rules.filter(item => item.severity === 'soft' && item.ok !== true)
      : []
    return {
      riskClass: evaluation?.risk?.class ?? 'low',
      riskOnly: softFailures.length === 1 && softFailures[0].id === 'P-08',
      reasons: Array.isArray(evaluation?.reasons) ? evaluation.reasons : [],
    }
  }

  /**
   * 自动审批通过：只把顶层审批门置 done、项目进入 awaiting-final-review。
   * 不写决策、不改 changeset/ready/running——那些要等终审通过。
   */
  async function passApproval({ projectId, expectedVersion, note, approverSessionId } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-approval') return fail('not-awaiting-approval', '项目不在等待审批状态')
    const expected = Number.isInteger(expectedVersion) ? expectedVersion : project.planVersion
    if (expected !== project.planVersion) return fail('stale-plan', '计划版本已变化，请刷新后重新审批')
    const gateId = planGateId(project.planVersion)
    const gate = store.getNode(projectId, gateId)
    if (gate === undefined) return fail('unknown-gate', '审批门禁节点不存在')
    if (gate.status !== 'awaiting-human') return fail('gate-not-open', '审批门禁已结束，请刷新')
    const boundTreeVersion = store.getTreeVersion(projectId, project.planVersion)
    if (boundTreeVersion !== undefined) {
      const liveHash = treeHashOf(taskTree(projectId))
      if (liveHash !== boundTreeVersion.hash) return fail('tree-changed', '计划树在审批期间发生变化，请重新提交计划后再审批')
    }
    const author = { kind: 'agent', id: project.plannerSessionId ?? 'planner' }
    const approverId = nonEmpty(approverSessionId) ? approverSessionId : 'plan-approver'
    const evaluation = evaluatePolicy({
      tree: taskTree(projectId),
      requirements: typeof store.listRequirements === 'function' ? store.listRequirements(projectId) : [],
      author,
      approverId,
      budget: { maxTokens: budgetLimits(project).tokens },
    })
    const escalation = approvalEscalationOf(evaluation)
    if (evaluation.verdict === 'reject') {
      return {
        ok: false,
        code: 'policy-reject',
        message: `策略拒绝计划：${evaluation.reasons.join('；') || '硬规则未通过'}`,
        policy: evaluation,
        escalation,
      }
    }
    if (evaluation.verdict === 'escalate' && !(escalation.riskOnly === true && escalation.riskClass === 'high')) {
      return {
        ok: false,
        code: 'needs-human',
        message: evaluation.reasons.join('；') || `风险 ${evaluation.risk.class}`,
        policy: evaluation,
        escalation,
      }
    }
    const gateDone = await store.putNode({ ...gate, status: 'done', waitFor: '', updatedAt: Date.now() })
    if (gateDone.ok !== true) return fail('storage-failed', '审批门禁落库失败')
    let updated
    try {
      updated = await touchProject(projectId, { status: 'awaiting-final-review' })
    } catch (error) {
      return fail('storage-failed', String(error?.message ?? error))
    }
    return {
      ok: true,
      pendingFinalReview: true,
      project: updated,
      planVersion: project.planVersion,
      gateNodeId: gateId,
      escalation,
      ...(typeof note === 'string' && note !== '' ? { note: note.slice(0, 500) } : {}),
    }
  }

  /**
   * 计划生效的唯一落库点：人工最终批准，或自动终审通过。
   * human=true 时 requiredApprovals=1、approver=human；自动时 requiredApprovals=2，
   * approvals 必须是审批阶段与终审阶段两个不同会话。
   */
  async function applyPlanApproval({ projectId, expectedVersion, note, by, approverSessionId, secondApproverSessionId, finalReview = false } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-approval' && project.status !== 'awaiting-final-review') {
      return fail('not-awaiting-approval', `项目状态 ${String(project.status)} 不在审批/终审`)
    }
    if (finalReview === true && project.status !== 'awaiting-final-review') {
      return fail('not-awaiting-final-review', '项目不在等待终审状态')
    }
    const expected = Number.isInteger(expectedVersion) ? expectedVersion : project.planVersion
    if (expected !== project.planVersion) return fail('stale-plan', '计划版本已变化，请刷新后重新审批')
    const gateId = planGateId(project.planVersion)
    const gate = store.getNode(projectId, gateId)
    if (gate === undefined) return fail('unknown-gate', '审批门禁节点不存在')
    const boundTreeVersion = store.getTreeVersion(projectId, project.planVersion)
    if (boundTreeVersion !== undefined) {
      const liveHash = treeHashOf(taskTree(projectId))
      if (liveHash !== boundTreeVersion.hash) return fail('tree-changed', '计划树在审批期间发生变化，请重新提交计划后再审批')
    }
    const pendingChangeset = latestPendingChangeset(projectId, project.planVersion)
    const human = by !== 'agent'
    const author = { kind: 'agent', id: project.plannerSessionId ?? 'planner' }
    const approverId = human ? (nonEmpty(approverSessionId) ? approverSessionId : 'human') : (nonEmpty(approverSessionId) ? approverSessionId : 'plan-approver')
    const evaluation = evaluatePolicy({
      tree: taskTree(projectId),
      requirements: typeof store.listRequirements === 'function' ? store.listRequirements(projectId) : [],
      author,
      approverId,
      budget: { maxTokens: budgetLimits(project).tokens },
    })
    if (evaluation.verdict === 'reject') {
      return {
        ok: false,
        code: 'policy-reject',
        message: `策略拒绝计划：${evaluation.reasons.join('；') || '硬规则未通过'}`,
        policy: evaluation,
      }
    }
    if (human !== true) {
      if (!nonEmpty(secondApproverSessionId) || secondApproverSessionId === approverId) {
        return { ok: false, code: 'approval-session-missing', message: '终审需要审批阶段与终审阶段两个不同会话' }
      }
      const escalation = approvalEscalationOf(evaluation)
      if (evaluation.verdict === 'escalate' && !(escalation.riskOnly === true && escalation.riskClass === 'high')) {
        return { ok: false, code: 'needs-human', message: `策略要求人工最终裁决：${evaluation.reasons.join('；') || '需人工'}`, policy: evaluation }
      }
    }
    let decisionRecord = null
    if (pendingChangeset !== null) {
      const decisionNow = Date.now()
      const approvals = human
        ? [{ approverId, kind: 'human', at: decisionNow }]
        : [
            { approverId, kind: 'agent', at: decisionNow },
            { approverId: secondApproverSessionId, kind: 'agent', at: decisionNow },
          ]
      const issued = issueDecision({
        projectId,
        kind: 'plan',
        subject: subjectOfChangeset(pendingChangeset),
        verdict: 'approve',
        risk: evaluation.risk,
        policy: evaluation.policy,
        approver: human
          ? { kind: 'human', id: approverId, label: '人工最终批准' }
          : { kind: 'agent', id: approverId, label: '计划审批员（终审）' },
        author,
        reason: typeof note === 'string' ? note.slice(0, 2000) : '',
        now: decisionNow,
        requiredApprovals: human ? 1 : 2,
        approvals,
      })
      if (!issued.ok) return fail(issued.code ?? 'decision-failed', issued.message ?? '审批决策生成失败')
      const savedDecision = await store.putDecision(issued.decision)
      if (!savedDecision.ok) return fail(savedDecision.code ?? 'storage-failed', '审批决策写入失败')
      decisionRecord = savedDecision.decision
      for (const old of store.listDecisions(projectId, { status: 'active' })) {
        if (old.kind !== 'plan' || old.verdict !== 'escalate') continue
        if (old.subjectHash !== decisionRecord.subjectHash) continue
        await store.putDecision(revokeDecision(old, { supersededBy: decisionRecord.decisionId }))
      }
    }
    const nodes = listPlanNodes(projectId)
    for (const node of nodes) {
      if (node.system === true) continue
      if (node.status !== 'draft') continue
      const written = await store.putNode({ ...node, status: 'ready' })
      if (!written.ok) return fail('storage-failed', `节点置 ready 失败：${node.id}`)
    }
    const gateDone = await store.putNode({ ...gate, status: 'done', waitFor: '', updatedAt: Date.now() })
    if (!gateDone.ok) return fail('storage-failed', '审批门禁落库失败')
    let subjectHash = null
    if (pendingChangeset !== null) {
      subjectHash = subjectHashOf(subjectOfChangeset(pendingChangeset))
      const applied = markChangesetApplied(pendingChangeset, {
        treeVersion: project.planVersion,
        effect: { treeVersion: project.planVersion, staleNodes: [], deferred: [], evidenceInvalidated: [], source: human ? 'human-final' : 'plan-final-review' },
        now: Date.now(),
      })
      const savedChangeset = await store.putChangeset({ ...applied, decisionId: decisionRecord?.decisionId ?? applied.decisionId })
      if (!savedChangeset.ok) return fail(savedChangeset.code ?? 'storage-failed', '变更集状态写入失败')
      if (boundTreeVersion !== undefined) {
        const bound = await store.putTreeVersion({
          ...boundTreeVersion,
          approval: { decisionId: decisionRecord?.decisionId ?? null, contentHash: subjectHash },
        })
        if (!bound.ok) return fail(bound.code ?? 'storage-failed', '树版本审批绑定写入失败')
      }
    }
    const approvalsLog = Array.isArray(project.planApprovals) ? project.planApprovals.slice(-19) : []
    approvalsLog.push({
      version: project.planVersion,
      at: Date.now(),
      by: human ? 'user' : 'agent',
      note: typeof note === 'string' ? note.slice(0, 500) : '',
      ...(subjectHash !== null ? { treeVersion: project.planVersion, subjectHash } : {}),
      ...(decisionRecord !== null ? { decisionId: decisionRecord.decisionId } : {}),
      approvers: human ? [approverId] : [approverId, secondApproverSessionId],
      review: human ? 'human-final' : 'final-review',
      ...(human ? {} : { finalReviewSessionId: secondApproverSessionId }),
    })
    let updated
    try {
      updated = await touchProject(projectId, {
        status: 'running',
        approvedPlanVersion: project.planVersion,
        planApprovals: approvalsLog,
      })
    } catch (error) {
      return fail('storage-failed', String(error?.message ?? error))
    }
    const freshNodes = listPlanNodes(projectId)
    return {
      ok: true,
      project: updated,
      planVersion: project.planVersion,
      approvedPlanVersion: project.planVersion,
      ...(pendingChangeset !== null ? { changesetId: pendingChangeset.changesetId, subjectHash } : {}),
      ...(decisionRecord !== null ? { decisionId: decisionRecord.decisionId, decision: decisionRecord } : {}),
      nodes: freshNodes,
      edges: listPlanEdges(projectId),
    }
  }

  /**
   * 人工最终裁决：审批阶段（critical/不可用）或终审阶段（终审员不可用）都能直接生效。
   * 不派终审：审批阶段人工批准时把已存在的终审节点置 cancelled；终审阶段人工批准时置 done。
   */
  async function approvePlanFinal({ projectId, expectedVersion, note, by = 'user', approverSessionId, finalReviewSessionId } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    const finalStage = project.status === 'awaiting-final-review'
    const applied = await applyPlanApproval({
      projectId,
      expectedVersion,
      note,
      by: by === 'agent' ? 'agent' : 'user',
      approverSessionId: nonEmpty(approverSessionId) ? approverSessionId : 'human',
      secondApproverSessionId: finalStage ? finalReviewSessionId : undefined,
      finalReview: finalStage,
    })
    if (applied.ok !== true) return applied
    const finalNode = store.getNode(projectId, finalReviewGateId())
    if (finalNode !== undefined) {
      if (finalStage) {
        await store.putNode({ ...finalNode, status: 'done', waitFor: '', lastFail: '', updatedAt: Date.now() })
      } else if (finalNode.status !== 'done' && finalNode.status !== 'cancelled') {
        await store.putNode({ ...finalNode, status: 'cancelled', waitFor: '', lastFail: '人工最终批准，未走自动终审', updatedAt: Date.now() })
      }
    }
    return { ...applied, review: 'human-final' }
  }

  /** 自动终审通过：两票落库（审批阶段审批员 + 终审审批员），要求两个不同会话。 */
  async function finalizeApproval({ projectId, expectedVersion, approverSessionId, finalReviewSessionId, note } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-final-review') return fail('not-awaiting-final-review', '项目不在等待终审状态')
    const gate = store.getNode(projectId, planGateId(project.planVersion))
    const first = nonEmpty(approverSessionId) ? approverSessionId : (typeof gate?.chatSessionId === 'string' ? gate.chatSessionId : '')
    if (!nonEmpty(first) || !nonEmpty(finalReviewSessionId) || first === finalReviewSessionId) {
      return fail('approval-session-missing', '终审需要审批阶段与终审阶段两个不同会话')
    }
    return applyPlanApproval({
      projectId,
      expectedVersion: Number.isInteger(expectedVersion) ? expectedVersion : project.planVersion,
      note,
      by: 'agent',
      approverSessionId: first,
      secondApproverSessionId: finalReviewSessionId,
      finalReview: true,
    })
  }

  /** 终审驳回：计划回 planning，保留已 done 的审批节点；审批阶段驳回仍走 rejectPlan。 */
  async function returnForRevision({ projectId, expectedVersion, reason, finalReviewSessionId } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-final-review') return fail('not-awaiting-final-review', '项目不在等待终审状态')
    const expected = Number.isInteger(expectedVersion) ? expectedVersion : project.planVersion
    if (expected !== project.planVersion) return fail('stale-plan', '计划版本已变化，请刷新后重新审批')
    const pendingChangeset = latestPendingChangeset(projectId, project.planVersion)
    if (pendingChangeset !== null) {
      const saved = await store.putChangeset(markChangesetClosed(pendingChangeset, {
        status: 'rejected',
        reason: typeof reason === 'string' && reason !== '' ? reason : '终审驳回',
        now: Date.now(),
      }))
      if (!saved.ok) return fail(saved.code ?? 'storage-failed', '变更集状态写入失败')
    }
    let updated
    try {
      updated = await touchProject(projectId, { status: 'planning', approvedPlanVersion: null })
    } catch (error) {
      return fail('storage-failed', String(error?.message ?? error))
    }
    return {
      ok: true,
      project: updated,
      planVersion: project.planVersion,
      ...(nonEmpty(finalReviewSessionId) ? { finalReviewSessionId } : {}),
    }
  }

  /** 兼容旧调用：human 走人工最终裁决，agent 走自动审批通过。 */
  async function approvePlan(input = {}) {
    return input.by === 'agent' ? passApproval(input) : approvePlanFinal(input)
  }

  async function rejectPlan({ projectId, expectedVersion, reason, by = 'user', approverSessionId } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-approval') return fail('not-awaiting-approval', '项目不在等待审批状态')
    const expected = Number.isInteger(expectedVersion) ? expectedVersion : project.planVersion
    if (expected !== project.planVersion) return fail('stale-plan', '计划版本已变化，请刷新后重新审批')
    const gateId = planGateId(project.planVersion)
    const gate = store.getNode(projectId, gateId)
    if (gate === undefined) return fail('unknown-gate', '审批门禁节点不存在')
    // S3：驳回也留一条可复核的 reject 决策（绑定同一 subject）。
    const pendingChangeset = latestPendingChangeset(projectId, project.planVersion)
    let decisionRecord = null
    if (pendingChangeset !== null) {
      const author = { kind: 'agent', id: project.plannerSessionId ?? 'planner' }
      const approverId = by === 'agent' ? (approverSessionId ?? 'plan-approver') : (approverSessionId ?? 'human')
      const evaluation = evaluatePolicy({
        tree: taskTree(projectId),
        requirements: typeof store.listRequirements === 'function' ? store.listRequirements(projectId) : [],
        author,
        approverId,
        budget: { maxTokens: budgetLimits(project).tokens },
      })
      const issued = issueDecision({
        projectId,
        kind: 'plan',
        subject: subjectOfChangeset(pendingChangeset),
        verdict: 'reject',
        risk: evaluation.risk,
        policy: evaluation.policy,
        approver: by === 'agent'
          ? { kind: 'agent', id: approverId, label: '计划审批员' }
          : { kind: 'human', id: approverId, label: '人工审批' },
        author,
        reason: typeof reason === 'string' ? reason.slice(0, 2000) : '',
        now: Date.now(),
      })
      if (!issued.ok) return fail(issued.code ?? 'decision-failed', issued.message ?? '驳回决策生成失败')
      const savedDecision = await store.putDecision(issued.decision)
      if (!savedDecision.ok) return fail(savedDecision.code ?? 'storage-failed', '驳回决策写入失败')
      const consumed = consumeDecision(savedDecision.decision, { by: 'plan-reject', now: Date.now() })
      if (consumed.ok) await store.putDecision(consumed.decision)
      decisionRecord = savedDecision.decision
    }
    const gateDone = await store.putNode({
      ...gate,
      status: 'cancelled',
      waitFor: '',
      lastFail: typeof reason === 'string' ? reason.slice(0, 500) : '计划被驳回',
      updatedAt: Date.now(),
    })
    if (!gateDone.ok) return fail('storage-failed', '审批门禁落库失败')
    if (pendingChangeset !== null) {
      const savedChangeset = await store.putChangeset(markChangesetClosed(pendingChangeset, {
        status: 'rejected',
        reason: typeof reason === 'string' && reason !== '' ? reason : '计划被驳回',
        now: Date.now(),
      }))
      if (!savedChangeset.ok) return fail(savedChangeset.code ?? 'storage-failed', '变更集状态写入失败')
    }
    let updated
    try {
      updated = await touchProject(projectId, { status: 'planning', approvedPlanVersion: null })
    } catch (error) {
      return fail('storage-failed', String(error?.message ?? error))
    }
    return {
      ok: true,
      project: updated,
      planVersion: project.planVersion,
      ...(decisionRecord !== null ? { decisionId: decisionRecord.decisionId, decision: decisionRecord } : {}),
    }
  }

  async function planSummary(projectId) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    return { ok: true, summary: summaryOf(project, listPlanNodes(projectId), listPlanEdges(projectId)) }
  }

  return {
    scanWorkspace,
    submitPlan,
    approvePlan,
    passApproval,
    approvePlanFinal,
    finalizeApproval,
    returnForRevision,
    rejectPlan,
    planSummary,
    summaryOf,
    beginFinalReview,
    finishFinalReview,
    beginSubApproval,
    finishSubApproval,
  }
}
