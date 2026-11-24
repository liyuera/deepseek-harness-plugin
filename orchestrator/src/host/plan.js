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
import { evaluatePolicy, POLICY_ID, POLICY_VERSION } from './engine/policy.js'
import { budgetLimits } from './engine/budget.js'

export const PLAN_GATE_PREFIX = 'sys:plan-approval-v'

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
    const gate = nodes.find(node => typeof node.id === 'string' && node.id.startsWith(PLAN_GATE_PREFIX) && node.status !== 'cancelled') ?? null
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
      risks: [],
    }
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
    // 旧审批门禁置 superseded；本次写入节点/边（merge：按 id upsert）。
    for (const node of existingNodes) {
      if (typeof node.id === 'string' && node.id.startsWith(PLAN_GATE_PREFIX) && node.status !== 'cancelled') {
        const cancelled = await store.putNode({ ...node, status: 'cancelled', waitFor: '' })
        if (!cancelled.ok) return fail('storage-failed', `旧审批门禁取消失败：${cancelled.code ?? ''}`)
      }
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
      intent: `计划 v${String(planVersion)} 已通过校验，等待人工审批。批准后 ${String(checked.summary.firstWave.length)} 个首波节点进入 ready。`,
      executor: 'human',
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

  async function approvePlan({ projectId, expectedVersion, note, by, approverSessionId } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-approval') return fail('not-awaiting-approval', '项目不在等待审批状态')
    const expected = Number.isInteger(expectedVersion) ? expectedVersion : project.planVersion
    if (expected !== project.planVersion) return fail('stale-plan', '计划版本已变化，请刷新后重新审批')
    const gateId = planGateId(project.planVersion)
    const gate = store.getNode(projectId, gateId)
    if (gate === undefined) return fail('unknown-gate', '审批门禁节点不存在')
    // v2/S1：审批前复核树版本——审批期间树被改动过（手工编辑/另一路变更集）则要求重新提交。
    const boundTreeVersion = store.getTreeVersion(projectId, project.planVersion)
    if (boundTreeVersion !== undefined) {
      const liveHash = treeHashOf(taskTree(projectId))
      if (liveHash !== boundTreeVersion.hash) {
        return fail('tree-changed', '计划树在审批期间发生变化，请重新提交计划后再审批')
      }
    }
    const pendingChangeset = latestPendingChangeset(projectId, project.planVersion)
    // S3：策略引擎先判；agent 审批员只能批准 approve 的计划，escalate 必须升级人工。
    const author = { kind: 'agent', id: project.plannerSessionId ?? 'planner' }
    const approverId = by === 'agent' ? (approverSessionId ?? 'plan-approver') : (approverSessionId ?? 'human')
    const approvalTree = taskTree(projectId)
    const approvalRequirements = typeof store.listRequirements === 'function' ? store.listRequirements(projectId) : []
    const evaluation = evaluatePolicy({
      tree: approvalTree,
      requirements: approvalRequirements,
      author,
      approverId,
      budget: { maxTokens: budgetLimits(project).tokens },
    })
    if (evaluation.verdict === 'reject') {
      return fail('policy-reject', `策略拒绝计划：${evaluation.reasons.join('；') || '硬规则未通过'}`, { policy: evaluation })
    }
    if (by === 'agent' && evaluation.verdict === 'escalate') {
      // 记录一条 escalate 决策（审计/过期），等人工在 UI/审批通道裁决。
      let escalationDecision = null
      if (pendingChangeset !== null) {
        const issued = issueDecision({
          projectId,
          kind: 'plan',
          subject: subjectOfChangeset(pendingChangeset),
          verdict: 'escalate',
          risk: evaluation.risk,
          policy: evaluation.policy,
          approver: { kind: 'policy', id: 'orchestrator-policy-engine', label: '策略引擎' },
          author,
          reason: evaluation.reasons.join('；') || `风险等级 ${evaluation.risk.class}`,
          now: Date.now(),
        })
        if (issued.ok) {
          const saved = await store.putDecision(issued.decision)
          if (saved.ok) escalationDecision = saved.decision
        }
      }
      return {
        ok: false,
        code: 'needs-human',
        message: `策略判定需人工审批：${evaluation.reasons.join('；') || `风险 ${evaluation.risk.class}`}`,
        policy: evaluation,
        ...(escalationDecision !== null ? { decisionId: escalationDecision.decisionId } : {}),
      }
    }
    // 审批决策绑定 subjectHash（树版本/变更集/checks），执行前可复核。
    let decisionRecord = null
    if (pendingChangeset !== null) {
      const issued = issueDecision({
        projectId,
        kind: 'plan',
        subject: subjectOfChangeset(pendingChangeset),
        verdict: 'approve',
        risk: evaluation.risk,
        policy: evaluation.policy,
        approver: by === 'agent'
          ? { kind: 'agent', id: approverId, label: '计划审批员' }
          : { kind: 'human', id: approverId, label: '人工审批' },
        author,
        reason: typeof note === 'string' ? note.slice(0, 2000) : '',
        now: Date.now(),
      })
      if (!issued.ok) return fail(issued.code ?? 'decision-failed', issued.message ?? '审批决策生成失败')
      const savedDecision = await store.putDecision(issued.decision)
      if (!savedDecision.ok) return fail(savedDecision.code ?? 'storage-failed', '审批决策写入失败')
      decisionRecord = savedDecision.decision
      // 人工/agent 已给出结论：撤销同一 subject 的旧 escalate 决策。
      for (const old of store.listDecisions(projectId, { status: 'active' })) {
        if (old.kind !== 'plan' || old.verdict !== 'escalate') continue
        if (old.subjectHash !== decisionRecord.subjectHash) continue
        await store.putDecision(revokeDecision(old, { supersededBy: decisionRecord.decisionId }))
      }
    }
    const nodes = listPlanNodes(projectId)
    // 批准后整张已批准树的 draft 都置 ready：容器也必须是 ready，否则 §8.1 的
    // 「祖先链没有 draft」会挡住全部叶子（引擎只对叶子派发，容器 ready 不派发）。
    for (const node of nodes) {
      if (node.system === true) continue
      if (node.status !== 'draft') continue
      const written = await store.putNode({ ...node, status: 'ready' })
      if (!written.ok) return fail('storage-failed', `节点置 ready 失败：${node.id}`)
    }
    const gateDone = await store.putNode({ ...gate, status: 'done', waitFor: '', updatedAt: Date.now() })
    if (!gateDone.ok) return fail('storage-failed', '审批门禁落库失败')
    // 绑定：变更集 applied + 树版本 approval.contentHash（= 被审 subject 哈希）。
    let subjectHash = null
    if (pendingChangeset !== null) {
      subjectHash = subjectHashOf(subjectOfChangeset(pendingChangeset))
      const applied = markChangesetApplied(pendingChangeset, {
        treeVersion: project.planVersion,
        effect: { treeVersion: project.planVersion, staleNodes: [], deferred: [], evidenceInvalidated: [], source: 'plan-approval' },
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
    const approvals = Array.isArray(project.planApprovals) ? project.planApprovals.slice(-19) : []
    const approvedBy = by === 'agent' ? 'agent' : 'user'
    approvals.push({
      version: project.planVersion,
      at: Date.now(),
      by: approvedBy,
      note: typeof note === 'string' ? note.slice(0, 500) : '',
      ...(subjectHash !== null ? { treeVersion: project.planVersion, subjectHash } : {}),
      ...(decisionRecord !== null ? { decisionId: decisionRecord.decisionId } : {}),
    })
    let updated
    try {
      updated = await touchProject(projectId, {
        status: 'running',
        approvedPlanVersion: project.planVersion,
        planApprovals: approvals,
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

  return { scanWorkspace, submitPlan, approvePlan, rejectPlan, planSummary, summaryOf }
}
