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
import { validatePlan } from './domain.js'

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
    const checked = validatePlan({ project, input: normalizedInput, existingNodes, existingEdges })
    if (!checked.ok) return { ok: false, code: checked.code, errors: checked.errors, warnings: checked.warnings, summary: checked.summary }
    const planVersion = (Number.isInteger(project.planVersion) ? project.planVersion : 0) + 1
    // 旧审批门禁置 superseded；本次写入节点/边（merge：按 id upsert）。
    for (const node of existingNodes) {
      if (typeof node.id === 'string' && node.id.startsWith(PLAN_GATE_PREFIX) && node.status !== 'cancelled') {
        const cancelled = await store.putNode({ ...node, status: 'cancelled', waitFor: '' })
        if (!cancelled.ok) return fail('storage-failed', `旧审批门禁取消失败：${cancelled.code ?? ''}`)
      }
    }
    for (const node of checked.nodes) {
      const written = await store.putNode({ ...node, projectId })
      if (!written.ok) return fail(written.code ?? 'storage-failed', `节点写入失败：${node.id}`)
    }
    for (const edge of checked.edges) {
      const written = await store.putEdge({ ...edge, projectId })
      if (!written.ok) return fail(written.code ?? 'storage-failed', `边写入失败：${edge.id}`)
    }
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
      errors: [],
      warnings: checked.warnings,
      summary: { ...checked.summary, planVersion, gateNodeId: gateId, rootId: rootId ?? null, rootTitle: root?.name ?? null },
      next: `等待人工在编排台选中「计划审批 v${String(planVersion)}」并在详情页批准/驳回`,
      project: updated,
    }
  }

  async function approvePlan({ projectId, expectedVersion, note } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-approval') return fail('not-awaiting-approval', '项目不在等待审批状态')
    const expected = Number.isInteger(expectedVersion) ? expectedVersion : project.planVersion
    if (expected !== project.planVersion) return fail('stale-plan', '计划版本已变化，请刷新后重新审批')
    const gateId = planGateId(project.planVersion)
    const gate = store.getNode(projectId, gateId)
    if (gate === undefined) return fail('unknown-gate', '审批门禁节点不存在')
    const nodes = listPlanNodes(projectId)
    const childCount = new Map()
    for (const node of nodes) {
      if (node.parentId === null || node.parentId === undefined) continue
      childCount.set(node.parentId, (childCount.get(node.parentId) ?? 0) + 1)
    }
    for (const node of nodes) {
      if (node.system === true) continue
      if (node.status !== 'draft') continue
      if ((childCount.get(node.id) ?? 0) > 0) continue
      const written = await store.putNode({ ...node, status: 'ready' })
      if (!written.ok) return fail('storage-failed', `叶子置 ready 失败：${node.id}`)
    }
    const gateDone = await store.putNode({ ...gate, status: 'done', waitFor: '', updatedAt: Date.now() })
    if (!gateDone.ok) return fail('storage-failed', '审批门禁落库失败')
    const approvals = Array.isArray(project.planApprovals) ? project.planApprovals.slice(-19) : []
    approvals.push({ version: project.planVersion, at: Date.now(), by: 'user', note: typeof note === 'string' ? note.slice(0, 500) : '' })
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
    return { ok: true, project: updated, planVersion: project.planVersion, approvedPlanVersion: project.planVersion, nodes: freshNodes, edges: listPlanEdges(projectId) }
  }

  async function rejectPlan({ projectId, expectedVersion, reason } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    if (project.status !== 'awaiting-approval') return fail('not-awaiting-approval', '项目不在等待审批状态')
    const expected = Number.isInteger(expectedVersion) ? expectedVersion : project.planVersion
    if (expected !== project.planVersion) return fail('stale-plan', '计划版本已变化，请刷新后重新审批')
    const gateId = planGateId(project.planVersion)
    const gate = store.getNode(projectId, gateId)
    if (gate === undefined) return fail('unknown-gate', '审批门禁节点不存在')
    const gateDone = await store.putNode({
      ...gate,
      status: 'cancelled',
      waitFor: '',
      lastFail: typeof reason === 'string' ? reason.slice(0, 500) : '计划被驳回',
      updatedAt: Date.now(),
    })
    if (!gateDone.ok) return fail('storage-failed', '审批门禁落库失败')
    let updated
    try {
      updated = await touchProject(projectId, { status: 'planning', approvedPlanVersion: null })
    } catch (error) {
      return fail('storage-failed', String(error?.message ?? error))
    }
    return { ok: true, project: updated, planVersion: project.planVersion }
  }

  async function planSummary(projectId) {
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', '项目不存在')
    return { ok: true, summary: summaryOf(project, listPlanNodes(projectId), listPlanEdges(projectId)) }
  }

  return { scanWorkspace, submitPlan, approvePlan, rejectPlan, planSummary, summaryOf }
}
