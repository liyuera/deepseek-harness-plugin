/** storageDomain 适配 + 写队列 + 项目/节点/边/attempt/通知 CRUD（唯一 writer；不 import @deepseek-ai/*）。 */
import {
  ACCEPTANCE_LOCK_SCHEMA,
  ATTEMPT_SCHEMA,
  CHANGESET_SCHEMA,
  DECISION_SCHEMA,
  EDGE_SCHEMA,
  EFFECT_SCHEMA,
  EVIDENCE_SCHEMA,
  EXCEPTION_SCHEMA,
  MERGE_SCHEMA,
  NODE_SCHEMA,
  NOTIFICATION_SCHEMA,
  PROPOSAL_SCHEMA,
  PROJECT_SCHEMA,
  REQUIREMENT_SCHEMA,
  TREE_VERSION_SCHEMA,
  validateGraph,
} from './domain.js'
import { evaluateTransition, transitionNode } from './engine/state.js'
import { evidenceIntegrity, evidenceRecordHash } from './engine/evidence.js'

/** 每节点保留完整证据的 attempt 条数（spec §5.5：最近 5 次完整，更早只留摘要）。 */
export const ATTEMPT_FULL_KEEP = 5
/** 每项目保留的通知条数（spec §12.1）。 */
export const NOTIFICATION_LIMIT = 2000
/** 每项目保留的终态提议条数（spec §12.1；pending/snoozed 不淘汰）。 */
export const PROPOSAL_TERMINAL_KEEP = 500
/** 摘要化后 result.summary 的最大字符数（spec §5.5：结果摘要 ≤4000 字）。 */
export const RESULT_SUMMARY_MAX = 4000
/** 摘要化后 result.changedFiles 的最大条数（有界保留，避免摘要仍无界）。 */
export const RESULT_FILES_MAX = 200

const nodeKey = (projectId, nodeId) => `${projectId}/${nodeId}`
const edgeKey = (projectId, edgeId) => `${projectId}/${edgeId}`
const attemptKey = (projectId, nodeId, attemptNo) => `${projectId}/${nodeId}/${attemptNo}`
const notificationKey = (projectId, dedupeKey) => `${projectId}/${dedupeKey}`
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const fail = (code, message) => ({ ok: false, code, message })
const storageFailed = (error) => fail(
  'storage-failed',
  `存储写入失败：${error instanceof Error ? error.message : String(error)}`,
)

export function createStore(domain, options = {}) {
  if (domain === undefined || domain === null || typeof domain.table !== 'function') {
    throw new TypeError('createStore(domain) requires an opened storage domain')
  }
  // 保留上限默认取 spec 值；测试注入更小的值以免写 2000+ 条。
  const attemptFullKeep = Number.isInteger(options?.attemptFullKeep) && options.attemptFullKeep > 0
    ? options.attemptFullKeep
    : ATTEMPT_FULL_KEEP
  const notificationLimit = Number.isInteger(options?.notificationLimit) && options.notificationLimit > 0
    ? options.notificationLimit
    : NOTIFICATION_LIMIT
  const proposalTerminalKeep = Number.isInteger(options?.proposalTerminalKeep) && options.proposalTerminalKeep > 0
    ? options.proposalTerminalKeep
    : PROPOSAL_TERMINAL_KEEP

  // 真实 storageDomain 契约（dsh-storage-domain@0.2.2-rc.2）：
  //  - get/entries/keys 同步，但 entries() 返回「单次迭代器」（消费一次即尽，不是数组）；
  //  - put/delete 返回 Promise，await 之后表内数据才可见；
  //  - 未注册的表 key 调 table() 会 throw。
  // 因此：读一律立刻物化成数组，写一律 await，且「读→校验→写」整体留在 withWrite 队列里，
  // 否则并发写会各自基于旧快照校验后一起落库，唯一的 writer 就名不副实。
  let queue = Promise.resolve()
  const withWrite = (operation) => {
    const run = queue.then(operation)
    queue = run.then(() => undefined, () => undefined)
    return run
  }

  const projects = domain.table('projects')
  const nodes = domain.table('nodes')
  const edges = domain.table('edges')
  // P3-01：v2 新表。v1 文件打开时 backend 已把它们初始化为空表。
  const attempts = domain.table('attempts')
  const notifications = domain.table('notifications')
  const proposals = domain.table('proposals')
  // v4/S1：需求/变更集/树版本/证据/决策。v1–v3 文件打开时 backend 初始化为空表。
  const requirements = domain.table('requirements')
  const changesets = domain.table('changesets')
  const treeVersions = domain.table('tree_versions')
  const evidenceTable = domain.table('evidence')
  const decisions = domain.table('decisions')
  // v5/S4：验收锁与合并记录。
  const acceptanceLocks = domain.table('acceptance_locks')
  const merges = domain.table('merges')
  // v6/S4：副作用日志与异常队列。
  const effects = domain.table('effects')
  const exceptions = domain.table('exceptions')
  // meta 表在真实 storageDomain 里可能尚未注册（table('meta') 会 throw）。
  // write:seq 只是观测用序号：meta 不可用则整体跳过，store 其余功能不受影响。
  let meta = null
  try { meta = domain.table('meta') } catch { meta = null }
  const openedAt = Date.now()

  // entries() 是单次迭代器：所有读路径必须立刻物化，不能留到后面再遍历。
  const rows = (table) => [...table.entries()]

  const listProjects = () => rows(projects).map(([, value]) => value)
  const getProject = (id) => projects.get(id)
  const listNodes = (projectId) => rows(nodes)
    .map(([, value]) => value)
    .filter(node => node.projectId === projectId)
  const getNode = (projectId, nodeId) => nodes.get(nodeKey(projectId, nodeId))
  const listEdges = (projectId) => rows(edges)
    .map(([, value]) => value)
    .filter(edge => edge.projectId === projectId)

  // attempt/通知的读路径同样立即物化；attempt 按 nodeId+attemptNo 稳定排序。
  const listAttempts = (projectId, nodeId) => rows(attempts)
    .map(([, value]) => value)
    .filter(attempt => attempt.projectId === projectId
      && (nodeId === undefined || nodeId === null || attempt.nodeId === nodeId))
    .sort((a, b) => a.nodeId.localeCompare(b.nodeId) || a.attemptNo - b.attemptNo)
  const getAttempt = (projectId, nodeId, attemptNo) => attempts.get(attemptKey(projectId, nodeId, attemptNo))
  /**
   * 按会话查进行中的 attempt（claim 工具绑定用）：同会话已结束的 attempt 不算。
   */
  const getActiveAttemptBySession = (sessionId) => {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    return rows(attempts)
      .map(([, value]) => value)
      .filter((attempt) => attempt.sessionId === sessionId
        && (attempt.endedAt === null || attempt.endedAt === undefined))
      .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0]
  }
  const listNotifications = (projectId) => rows(notifications)
    .map(([, value]) => value)
    .filter(notice => notice.projectId === projectId)
    .sort((a, b) => a.createdAt - b.createdAt || a.dedupeKey.localeCompare(b.dedupeKey))
  const getNotification = (projectId, dedupeKey) => notifications.get(notificationKey(projectId, dedupeKey))
  // P4-02：proposals 读路径（pending/snoozed 与终态同一表；按 createdAt 稳定排序）。
  const listProposals = (projectId, filter = {}) => rows(proposals)
    .map(([, value]) => value)
    .filter((proposal) => proposal.projectId === projectId
      && (filter?.status === undefined || proposal.status === filter.status))
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.proposalId.localeCompare(b.proposalId))
  const getProposal = (proposalId) => proposals.get(proposalId)

  // v4/S1：五张新表的读路径（全部立即物化）。证据/变更集按写入顺序排序，
  // 树版本按 version 升序；需求按 createdAt。
  const listRequirements = (projectId) => rows(requirements)
    .map(([, value]) => value)
    .filter((record) => record.projectId === projectId)
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.requirementId.localeCompare(b.requirementId))
  const getRequirement = (projectId, requirementId) => requirements.get(nodeKey(projectId, requirementId))
  const listChangesets = (projectId) => rows(changesets)
    .map(([, value]) => value)
    .filter((record) => record.projectId === projectId)
    .sort((a, b) => (a.toVersion ?? 0) - (b.toVersion ?? 0) || a.changesetId.localeCompare(b.changesetId))
  const getChangeset = (projectId, changesetId) => changesets.get(nodeKey(projectId, changesetId))
  const listTreeVersions = (projectId) => rows(treeVersions)
    .map(([, value]) => value)
    .filter((record) => record.projectId === projectId)
    .sort((a, b) => a.version - b.version)
  const getTreeVersion = (projectId, version) => treeVersions.get(nodeKey(projectId, String(version)))
  const listEvidence = (projectId, nodeId) => rows(evidenceTable)
    .map(([, value]) => value)
    .filter((record) => record.projectId === projectId
      && (nodeId === undefined || nodeId === null || record.nodeId === nodeId))
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || String(a.evidenceId).localeCompare(String(b.evidenceId)))
  const getEvidence = (projectId, evidenceId) => evidenceTable.get(nodeKey(projectId, evidenceId))
  const listDecisions = (projectId, filter = {}) => rows(decisions)
    .map(([, value]) => value)
    .filter((record) => record.projectId === projectId
      && (filter?.kind === undefined || record.kind === filter.kind)
      && (filter?.status === undefined || record.status === filter.status))
    .sort((a, b) => (a.issuedAt ?? 0) - (b.issuedAt ?? 0) || a.decisionId.localeCompare(b.decisionId))
  const getDecision = (projectId, decisionId) => decisions.get(nodeKey(projectId, decisionId))
  const listAcceptanceLocks = (projectId) => rows(acceptanceLocks)
    .map(([, value]) => value)
    .filter((record) => record.projectId === projectId)
    .sort((a, b) => String(a.nodeId).localeCompare(String(b.nodeId)))
  const getAcceptanceLock = (projectId, nodeId) => acceptanceLocks.get(nodeKey(projectId, nodeId))
  const listMerges = (projectId) => rows(merges)
    .map(([, value]) => value)
    .filter((record) => record.projectId === projectId)
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.mergeId.localeCompare(b.mergeId))
  const getMerge = (projectId, mergeId) => merges.get(nodeKey(projectId, mergeId))
  const listEffects = (projectId, nodeId) => rows(effects)
    .map(([, value]) => value)
    .filter((record) => record.projectId === projectId && (nodeId === undefined || nodeId === null || record.nodeId === nodeId))
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  const getEffect = (projectId, effectId) => effects.get(nodeKey(projectId, effectId))
  const findEffect = (projectId, key) => listEffects(projectId).find((record) => record.key === key)
  const listExceptions = (projectId, filter = {}) => rows(exceptions)
    .map(([, value]) => value)
    .filter((record) => record.projectId === projectId
      && (filter.status === undefined || record.status === filter.status)
      && (filter.nodeId === undefined || record.nodeId === filter.nodeId))
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  const getException = (projectId, exceptionId) => exceptions.get(nodeKey(projectId, exceptionId))
  const findOpenException = (projectId, nodeId, code) => listExceptions(projectId, { status: 'open' })
    .find((record) => record.nodeId === nodeId && record.code === code)

  const bumpWriteSeq = async () => {
    if (meta === null) return
    try {
      await meta.put('write:seq', (meta.get('write:seq') ?? 0) + 1)
    } catch {
      // 序号写失败不影响已成功的业务写入
    }
  }

  // 整图校验：以已落库节点/边为基线，叠加本次待写节点（同 id 覆盖）。
  const validateProjectGraph = (nextNode) => {
    const map = new Map(listNodes(nextNode.projectId).map(node => [node.id, node]))
    map.set(nextNode.id, nextNode)
    return validateGraph({ nodes: [...map.values()], edges: listEdges(nextNode.projectId) })
  }

  // 调用方负责已在 withWrite 队列内、且 value 已过 NODE_SCHEMA。
  // P6-05：容器状态聚合（spec §306）：任一 blocked > stale > running/verifying >
  // awaiting-human > 全部 done → done；全部 draft → draft；其余 ready。
  const CONTAINER_KINDS = new Set(['project', 'phase'])
  const isTerminalDone = (status) => status === 'done' || status === 'cancelled'
  const statusOfAll = (projectId) => rows(nodes).filter(([, value]) => value.projectId === projectId).map(([, value]) => value)

  async function rollupAncestors(projectId, nodeId) {
    // 规划中（未批准）容器保持 draft，不聚合（否则 reject 后容器会被写成 ready）。
    const project = getProject(projectId)
    if (project === undefined || project.status === 'planning') return
    let current = getNode(projectId, nodeId)
    if (current === undefined) return
    let parentId = current.parentId
    const seen = new Set()
    while (typeof parentId === 'string' && parentId !== '' && !seen.has(parentId)) {
      seen.add(parentId)
      const parent = getNode(projectId, parentId)
      if (parent === undefined) break
      if (CONTAINER_KINDS.has(parent.kind) && parent.status !== 'cancelled') {
        const all = statusOfAll(projectId)
        const byParent = new Map()
        for (const node of all) {
          if (typeof node.parentId !== 'string') continue
          if (!byParent.has(node.parentId)) byParent.set(node.parentId, [])
          byParent.get(node.parentId).push(node)
        }
        const descendants = []
        const pending = [parent.id]
        const visited = new Set()
        while (pending.length > 0) {
          const id = pending.shift()
          if (visited.has(id)) continue
          visited.add(id)
          for (const child of byParent.get(id) ?? []) {
            // 系统节点（`sys:plan-approval-v*` 计划门禁、`sys:gate-*` 影响门禁）是编排产物，
            // 不是交付物：它们 awaiting-human 只说明「审批在等人/在审」，不能把项目/阶段
            // 容器也翻成 awaiting-human（否则画布会多出一条「墨卷图书馆借阅预约系统 待人工」）。
            if (child.system === true) continue
            descendants.push(child)
            pending.push(child.id)
          }
        }
        if (descendants.length > 0) {
          const statuses = descendants.map((node) => node.status)
          const has = (set) => statuses.some((status) => set.includes(status))
          let next
          if (has(['blocked', 'failed'])) next = 'blocked'
          else if (has(['stale'])) next = 'stale'
          else if (has(['running', 'verifying', 'queued'])) next = 'running'
          else if (has(['awaiting-human'])) next = 'awaiting-human'
          else if (statuses.every((status) => isTerminalDone(status))) next = 'done'
          else if (statuses.every((status) => status === 'draft')) next = 'draft'
          else if (statuses.every((status) => status === 'ready')) next = 'ready'
          // 有已完成也有未开始（混合）→ 容器视为进行中。
          else next = 'running'
          if (next !== parent.status) {
            const written = await writeNode({ ...parent, status: next })
            if (written.ok !== true) return
          }
        }
      }
      parentId = parent.parentId
    }
  }

  let rollingUp = false
  const writeNode = async (value) => {
    const existing = getNode(value.projectId, value.id)
    const next = { ...value, updatedAt: Date.now() }
    if (existing !== undefined) next.createdAt = existing.createdAt
    const check = validateProjectGraph(next)
    if (!check.ok) return check
    try {
      await nodes.put(nodeKey(next.projectId, next.id), next)
    } catch (error) {
      return storageFailed(error)
    }
    await bumpWriteSeq()
    // P6-05：任何节点写入（状态/chat/collapsed/…）后都向上聚合容器状态；重入保护。
    if (!rollingUp) {
      rollingUp = true
      try { await rollupAncestors(next.projectId, next.id) } finally { rollingUp = false }
    }
    return { ok: true, node: next }
  }

  /**
   * 项目级读-改-写在写队列内完成（P5-03 多项目/并发 reserve 竞态）：`apply(existing)`
   * 返回 patch 对象（或 null = 不改）；返回归一化后的项目。
   */
  async function mutateProject(projectId, apply) {
    if (typeof apply !== 'function') return fail('invalid-arguments', 'apply 必须是函数')
    return withWrite(async () => {
      const existing = getProject(projectId)
      if (existing === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
      const patch = apply(existing)
      if (patch === null || patch === undefined) return { ok: true, project: existing, unchanged: true, patch: null }
      const parsed = PROJECT_SCHEMA.parse({ ...existing, ...patch })
      if (!parsed.ok) return parsed
      const next = { ...parsed.value, updatedAt: Date.now(), createdAt: existing.createdAt }
      try {
        await projects.put(projectId, next)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, project: next, patch }
    })
  }

  async function updateProject(projectId, patch) {
    if (typeof projectId !== 'string' || projectId === '') return fail('unknown-project', '项目不存在')
    return withWrite(async () => {
      const existing = getProject(projectId)
      if (existing === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
      const parsed = PROJECT_SCHEMA.parse({ ...existing, ...(patch !== null && typeof patch === 'object' ? patch : {}) })
      if (!parsed.ok) return parsed
      const next = { ...parsed.value, updatedAt: Date.now(), createdAt: existing.createdAt }
      try {
        await projects.put(projectId, next)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, project: next, patch }
    })
  }

  async function openProject(input) {
    const parsed = PROJECT_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      try {
        await projects.put(parsed.value.id, parsed.value)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, project: parsed.value }
    })
  }

  async function putNode(input) {
    const parsed = NODE_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      return writeNode(parsed.value)
    })
  }

  async function putEdge(input) {
    const parsed = EDGE_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      const others = listEdges(parsed.value.projectId).filter(edge => edge.id !== parsed.value.id)
      const check = validateGraph({
        nodes: listNodes(parsed.value.projectId),
        edges: [...others, parsed.value],
      })
      if (!check.ok) return check
      try {
        await edges.put(edgeKey(parsed.value.projectId, parsed.value.id), parsed.value)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, edge: parsed.value }
    })
  }

  /** 删除一条边（v2/S1 变更集用；节点删除时由 deleteNode 自动清理关联边）。 */
  async function deleteEdge(projectId, edgeId) {
    if (typeof projectId !== 'string' || projectId === '' || typeof edgeId !== 'string' || edgeId === '') {
      return fail('invalid-arguments', 'projectId/edgeId 必填')
    }
    return withWrite(async () => {
      const existing = listEdges(projectId).find((edge) => edge.id === edgeId)
      if (existing === undefined) return fail('unknown-edge', `边不存在：${edgeId}`)
      try {
        await edges.delete(edgeKey(projectId, edgeId))
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, edge: existing }
    })
  }

  /**
   * 删除项目及其全部派生数据（节点/边/attempt/通知/提议），写队列内原子执行。
   * 调用方负责先停止该项目引擎（controller.forgetProject）。
   */
  async function deleteProject(projectId) {
    if (typeof projectId !== 'string' || projectId === '') return fail('invalid-arguments', 'projectId 必填')
    return withWrite(async () => {
      if (getProject(projectId) === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
      const nodeKeys = [...nodes.entries()].filter(([, value]) => value.projectId === projectId).map(([key]) => key)
      const edgeKeys = [...edges.entries()].filter(([, value]) => value.projectId === projectId).map(([key]) => key)
      const attemptKeys = [...attempts.entries()].filter(([, value]) => value.projectId === projectId).map(([key]) => key)
      const notificationKeys = [...notifications.keys()].filter((key) => String(key).startsWith(`${projectId}/`))
      const proposalKeys = [...proposals.entries()].filter(([, value]) => value.projectId === projectId).map(([key]) => key)
      const projectRecordKeys = (table) => [...table.entries()]
        .filter(([, value]) => value.projectId === projectId)
        .map(([key]) => key)
      const requirementKeys = projectRecordKeys(requirements)
      const changesetKeys = projectRecordKeys(changesets)
      const treeVersionKeys = projectRecordKeys(treeVersions)
      const evidenceKeys = projectRecordKeys(evidenceTable)
      const decisionKeys = projectRecordKeys(decisions)
      const lockKeys = projectRecordKeys(acceptanceLocks)
      const mergeKeys = projectRecordKeys(merges)
      const effectKeys = projectRecordKeys(effects)
      const exceptionKeys = projectRecordKeys(exceptions)
      try {
        for (const key of nodeKeys) await nodes.delete(key)
        for (const key of edgeKeys) await edges.delete(key)
        for (const key of attemptKeys) await attempts.delete(key)
        for (const key of notificationKeys) await notifications.delete(key)
        for (const key of proposalKeys) await proposals.delete(key)
        for (const key of requirementKeys) await requirements.delete(key)
        for (const key of changesetKeys) await changesets.delete(key)
        for (const key of treeVersionKeys) await treeVersions.delete(key)
        for (const key of evidenceKeys) await evidenceTable.delete(key)
        for (const key of decisionKeys) await decisions.delete(key)
        for (const key of lockKeys) await acceptanceLocks.delete(key)
        for (const key of mergeKeys) await merges.delete(key)
        for (const key of effectKeys) await effects.delete(key)
        for (const key of exceptionKeys) await exceptions.delete(key)
        await projects.delete(projectId)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return {
        ok: true,
        removed: {
          nodes: nodeKeys.length,
          edges: edgeKeys.length,
          attempts: attemptKeys.length,
          notifications: notificationKeys.length,
          proposals: proposalKeys.length,
        },
      }
    })
  }

  async function deleteNode(projectId, nodeId, { cascade = false } = {}) {
    return withWrite(async () => {
      if (getNode(projectId, nodeId) === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
      // 单次物化，BFS 全程复用同一数组（entries() 只能迭代一次）。
      const all = listNodes(projectId)
      const descendants = []
      const pending = [nodeId]
      while (pending.length > 0) {
        const current = pending.shift()
        for (const node of all) {
          if (node.parentId === current) {
            descendants.push(node.id)
            pending.push(node.id)
          }
        }
      }
      // 第三层验收 review 子节点是任务的编排产物，不是结构子节点：删除任务时随任务一起
      // 清理，不要求调用方显式 cascade；其它子节点仍按原规则要求 cascade。
      const byId = new Map(all.map((node) => [node.id, node]))
      const blocking = descendants.filter((id) => byId.get(id)?.acceptanceOf !== nodeId)
      if (blocking.length > 0 && !cascade) {
        return fail('has-children', `节点还有 ${blocking.length} 个子节点`)
      }
      const removed = [nodeId, ...descendants]
      const removedSet = new Set(removed)
      try {
        for (const id of removed) await nodes.delete(nodeKey(projectId, id))
        for (const edge of listEdges(projectId)) {
          if (removedSet.has(edge.from) || removedSet.has(edge.to)) {
            await edges.delete(edgeKey(projectId, edge.id))
          }
        }
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, removed }
    })
  }

  async function setNodeCollapsed(projectId, nodeId, collapsed) {
    // 读也进队列：否则并发的 collapse/chat 会各自读旧快照、互相覆盖字段。
    return withWrite(async () => {
      const node = getNode(projectId, nodeId)
      if (node === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
      const parsed = NODE_SCHEMA.parse({ ...node, collapsed: collapsed === true })
      if (!parsed.ok) return parsed
      return writeNode(parsed.value)
    })
  }

  /**
   * 更新节点会话绑定。三个 chat 字段彼此独立：未传的字段保留旧值（复用分支只补写
   * `chatSandboxPinned`），显式传 null 才清空。
   */
  async function setNodeChat(projectId, nodeId, chat) {
    return withWrite(async () => {
      const node = getNode(projectId, nodeId)
      if (node === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
      const pinned = chat.chatSandboxPinned
      const parsed = NODE_SCHEMA.parse({
        ...node,
        chatSessionId: chat.chatSessionId === undefined ? (node.chatSessionId ?? null) : (chat.chatSessionId ?? null),
        chatParentSessionId: chat.chatParentSessionId === undefined ? (node.chatParentSessionId ?? null) : (chat.chatParentSessionId ?? null),
        chatSandboxPinned: pinned === undefined ? (node.chatSandboxPinned ?? null) : pinned,
      })
      if (!parsed.ok) return parsed
      return writeNode(parsed.value)
    })
  }

  /**
   * 记录节点当前执行会话（P3-06：attempt 与节点会话绑定）。
   * `activeSessionId` 是引擎字段，不在 agent 节点写入口（已由 stripHostManagedFields 剥离）。
   */
  async function setNodeActiveSession(projectId, nodeId, sessionId) {
    return withWrite(async () => {
      const node = getNode(projectId, nodeId)
      if (node === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
      const next = typeof sessionId === 'string' && sessionId !== '' ? sessionId : null
      const parsed = NODE_SCHEMA.parse({ ...node, activeSessionId: next })
      if (!parsed.ok) return parsed
      return writeNode(parsed.value)
    })
  }

  // -------------------------------------------------------------------------
  // P3-01：attempts（每节点最近 N 次完整证据，更早的摘要化）
  // -------------------------------------------------------------------------

  /** 把一次完整 attempt 压成摘要：丢掉文件清单/checks/大段 result。 */
  const summarizeAttempt = (attempt) => ({
    ...attempt,
    retention: 'summary',
    result: isRecord(attempt.result) ? {
      status: typeof attempt.result.status === 'string' ? attempt.result.status : null,
      summary: typeof attempt.result.summary === 'string' ? attempt.result.summary.slice(0, RESULT_SUMMARY_MAX) : '',
      changedFiles: Array.isArray(attempt.result.changedFiles)
        ? attempt.result.changedFiles.slice(0, RESULT_FILES_MAX)
        : [],
    } : attempt.result,
    evidence: isRecord(attempt.evidence)
      ? { baselineId: typeof attempt.evidence.baselineId === 'string' ? attempt.evidence.baselineId : null, summary: true }
      : attempt.evidence,
    updatedAt: Date.now(),
  })

  const retainAttempts = async (projectId, nodeId) => {
    const all = listAttempts(projectId, nodeId)
    let over = all.length - attemptFullKeep
    if (over <= 0) return 0
    let summarized = 0
    for (const attempt of all) {
      if (over <= 0) break
      over -= 1
      if (attempt.retention === 'summary') continue
      await attempts.put(attemptKey(projectId, nodeId, attempt.attemptNo), summarizeAttempt(attempt))
      summarized += 1
    }
    return summarized
  }

  /**
   * 记录一次 attempt。同一 (nodeId, attemptNo) 允许用同一 attemptId 更新
   * （开始时先落 record，结束时补 turn/结果），换成别的 attemptId 视为冲突。
   */
  async function putAttempt(input) {
    const parsed = ATTEMPT_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      if (getNode(parsed.value.projectId, parsed.value.nodeId) === undefined) {
        return fail('unknown-node', `节点不存在：${parsed.value.nodeId}`)
      }
      const key = attemptKey(parsed.value.projectId, parsed.value.nodeId, parsed.value.attemptNo)
      const existing = attempts.get(key)
      if (existing !== undefined && existing.attemptId !== parsed.value.attemptId) {
        return fail('attempt-conflict', `attemptNo ${parsed.value.attemptNo} 已绑定 attempt ${existing.attemptId}`)
      }
      // claim 由工具单独写入；收尾 putAttempt 不带 claim 时必须保留旧值（回放绑定）。
      const claim = parsed.value.claim ?? existing?.claim
      const claimedAt = parsed.value.claimedAt ?? existing?.claimedAt
      const next = {
        ...parsed.value,
        ...(claim === undefined ? {} : { claim }),
        ...(claimedAt === undefined ? {} : { claimedAt }),
        createdAt: existing === undefined ? parsed.value.createdAt : existing.createdAt,
        updatedAt: Date.now(),
      }
      try {
        await attempts.put(key, next)
      } catch (error) {
        return storageFailed(error)
      }
      let summarized = 0
      try {
        summarized = await retainAttempts(parsed.value.projectId, parsed.value.nodeId)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, attempt: next, summarized }
    })
  }

  /** 看门狗派生的 `stalled` 健康标志（P3-10：不是持久终态，只是 running 上的提示位）。 */
  async function setNodeStalled(projectId, nodeId, stalled) {
    return withWrite(async () => {
      const node = getNode(projectId, nodeId)
      if (node === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
      const parsed = NODE_SCHEMA.parse({ ...node, stalled: stalled === true })
      if (!parsed.ok) return parsed
      return writeNode(parsed.value)
    })
  }

  /**
   * claim 工具写入口（P3-07）：只更新 attempt 的 claim/claimedAt，不动节点状态。
   * 验收仍由引擎在 turn 结束后跑（claim 不是 done）。
   */
  async function setAttemptClaim(projectId, nodeId, attemptNo, claim) {
    return withWrite(async () => {
      const key = attemptKey(projectId, nodeId, attemptNo)
      const existing = attempts.get(key)
      if (existing === undefined) return fail('unknown-attempt', `attempt 不存在：${nodeId}/${attemptNo}`)
      const parsed = ATTEMPT_SCHEMA.parse({ ...existing, claim, claimedAt: Date.now() })
      if (!parsed.ok) return parsed
      try {
        await attempts.put(key, parsed.value)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, attempt: parsed.value }
    })
  }

  // -------------------------------------------------------------------------
  // P4-02：proposals（pending/snoozed 不淘汰；终态每项目有界保留）
  // -------------------------------------------------------------------------

  /** 终态提议按 decidedAt/updatedAt 新→旧保留 N 条，pening/snoozed 永不淘汰。 */
  const retainProposals = async (projectId) => {
    const terminal = listProposals(projectId)
      .filter((proposal) => proposal.status !== 'pending' && proposal.status !== 'snoozed')
      .sort((a, b) => (b.decidedAt ?? b.updatedAt ?? b.createdAt ?? 0) - (a.decidedAt ?? a.updatedAt ?? a.createdAt ?? 0)
        || b.proposalId.localeCompare(a.proposalId))
    let evicted = 0
    for (const proposal of terminal.slice(proposalTerminalKeep)) {
      await proposals.delete(proposal.proposalId)
      evicted += 1
    }
    return evicted
  }

  /**
   * 写/更新一条提议（P4-02）。同 proposalId 更新保留 createdAt；未知项目/节点拒绝。
   */
  async function putProposal(input) {
    const parsed = PROPOSAL_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      if (getNode(parsed.value.projectId, parsed.value.nodeId) === undefined) {
        return fail('unknown-node', `节点不存在：${parsed.value.nodeId}`)
      }
      const existing = getProposal(parsed.value.proposalId)
      const next = {
        ...parsed.value,
        createdAt: existing === undefined ? parsed.value.createdAt : existing.createdAt,
        updatedAt: Date.now(),
      }
      try {
        await proposals.put(next.proposalId, next)
      } catch (error) {
        return storageFailed(error)
      }
      let evicted = 0
      try {
        evicted = await retainProposals(next.projectId)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, proposal: next, evicted }
    })
  }

  // -------------------------------------------------------------------------
  // v4/S1：需求 / 变更集 / 树版本 / 证据 / 决策
  //
  // 写入边界：需求/变更集可更新（需求改文本、变更集走状态机）；树版本与证据/决策
  // 只追加——树版本同 version 不同 hash 拒绝；证据/决策同 id 只允许生命周期字段变化，
  // 内容哈希不同即拒绝。证据追加时自动补 prevHash 与单调 createdAt，保证链顺序可校验。
  // -------------------------------------------------------------------------

  async function putEffect(input) {
    const parsed = EFFECT_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      const key = nodeKey(parsed.value.projectId, parsed.value.effectId)
      const existing = effects.get(key)
      const next = existing === undefined
        ? parsed.value
        : { ...existing, ...parsed.value, createdAt: existing.createdAt, updatedAt: Date.now() }
      try {
        await effects.put(key, next)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, effect: next, created: existing === undefined }
    })
  }

  async function putException(input) {
    const parsed = EXCEPTION_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      const key = nodeKey(parsed.value.projectId, parsed.value.exceptionId)
      const existing = exceptions.get(key)
      const next = existing === undefined
        ? parsed.value
        : {
          ...existing,
          ...parsed.value,
          createdAt: existing.createdAt,
          attempts: Math.max(existing.attempts ?? 0, parsed.value.attempts ?? 0),
          resolvedAt: parsed.value.resolvedAt ?? existing.resolvedAt,
          resolution: parsed.value.resolution ?? existing.resolution,
        }
      try {
        await exceptions.put(key, next)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, exception: next, created: existing === undefined }
    })
  }

  async function putAcceptanceLock(input) {
    const parsed = ACCEPTANCE_LOCK_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      const key = nodeKey(parsed.value.projectId, parsed.value.nodeId)
      const existing = acceptanceLocks.get(key)
      const next = {
        ...parsed.value,
        createdAt: existing === undefined ? parsed.value.createdAt : existing.createdAt,
        updatedAt: Date.now(),
      }
      try {
        await acceptanceLocks.put(key, next)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, lock: next }
    })
  }

  async function putMerge(input) {
    const parsed = MERGE_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      const key = nodeKey(parsed.value.projectId, parsed.value.mergeId)
      const existing = merges.get(key)
      if (existing !== undefined) {
        // 合并记录允许推进状态机/补集成结论（queued→merging→applied/failed），其余字段保留。
        const next = {
          ...existing,
          status: parsed.value.status,
          conflicts: parsed.value.conflicts.length > 0 ? parsed.value.conflicts : existing.conflicts,
          integration: parsed.value.integration ?? existing.integration,
          startedAt: parsed.value.startedAt ?? existing.startedAt,
          finishedAt: parsed.value.finishedAt ?? existing.finishedAt,
        }
        try {
          await merges.put(key, next)
        } catch (error) {
          return storageFailed(error)
        }
        return { ok: true, merge: next, created: false }
      }
      try {
        await merges.put(key, parsed.value)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, merge: parsed.value, created: true }
    })
  }

  async function putRequirement(input) {
    const parsed = REQUIREMENT_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      const key = nodeKey(parsed.value.projectId, parsed.value.requirementId)
      const existing = requirements.get(key)
      const next = {
        ...parsed.value,
        createdAt: existing === undefined ? parsed.value.createdAt : existing.createdAt,
        updatedAt: Date.now(),
      }
      try {
        await requirements.put(key, next)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, requirement: next, created: existing === undefined }
    })
  }

  async function putChangeset(input) {
    const parsed = CHANGESET_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      const key = nodeKey(parsed.value.projectId, parsed.value.changesetId)
      const existing = changesets.get(key)
      if (existing !== undefined) {
        if (existing.contentHash !== parsed.value.contentHash) {
          return fail('changeset-immutable', `变更集内容不可改写：${parsed.value.changesetId}`)
        }
        if (existing.status === 'applied' && parsed.value.status !== 'applied') {
          return fail('changeset-applied-immutable', `已应用的变更集不可回退状态：${parsed.value.changesetId}`)
        }
      }
      const next = {
        ...parsed.value,
        createdAt: existing === undefined ? parsed.value.createdAt : existing.createdAt,
        updatedAt: Date.now(),
      }
      try {
        await changesets.put(key, next)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, changeset: next, created: existing === undefined }
    })
  }

  async function putTreeVersion(input) {
    const parsed = TREE_VERSION_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      const key = nodeKey(parsed.value.projectId, String(parsed.value.version))
      const existing = treeVersions.get(key)
      if (existing !== undefined && existing.hash !== parsed.value.hash) {
        return fail('tree-version-immutable', `树版本不可改写：v${String(parsed.value.version)}`)
      }
      // 同 version 同 hash 只允许补 approval（审批绑定），快照/哈希不可变。
      const next = existing === undefined
        ? parsed.value
        : { ...existing, ...(parsed.value.approval !== null ? { approval: parsed.value.approval } : {}) }
      try {
        await treeVersions.put(key, next)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, treeVersion: next, created: existing === undefined }
    })
  }

  async function putEvidence(input) {
    const parsed = EVIDENCE_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    if (!evidenceIntegrity(parsed.value)) return fail('evidence-corrupt', '证据记录哈希与内容不一致')
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      const key = nodeKey(parsed.value.projectId, parsed.value.evidenceId)
      const existing = evidenceTable.get(key)
      if (existing !== undefined) {
        if (existing.recordHash !== parsed.value.recordHash) {
          return fail('evidence-immutable', `证据内容不可改写：${parsed.value.evidenceId}`)
        }
        const next = {
          ...existing,
          status: parsed.value.status,
          staleReason: parsed.value.staleReason,
          updatedAt: Date.now(),
        }
        try {
          await evidenceTable.put(key, next)
        } catch (error) {
          return storageFailed(error)
        }
        await bumpWriteSeq()
        return { ok: true, evidence: next, updated: true }
      }
      const all = listEvidence(parsed.value.projectId)
      const last = all.length > 0 ? all[all.length - 1] : null
      const prevHash = parsed.value.prevHash ?? last?.recordHash ?? null
      if (last !== null && parsed.value.prevHash !== null && parsed.value.prevHash !== last.recordHash) {
        return fail('evidence-chain-mismatch', `prevHash 与本项目最新证据不一致：${last.evidenceId}`)
      }
      const next = {
        ...parsed.value,
        prevHash,
        createdAt: Math.max(Date.now(), (last?.createdAt ?? 0) + 1),
      }
      // prevHash 被自动补全时记录哈希必须重算（prevHash 参与哈希）。
      if (prevHash !== parsed.value.prevHash) next.recordHash = evidenceRecordHash(next)
      try {
        await evidenceTable.put(key, next)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, evidence: next, appended: true }
    })
  }

  async function putDecision(input) {
    const parsed = DECISION_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      const key = nodeKey(parsed.value.projectId, parsed.value.decisionId)
      const existing = decisions.get(key)
      if (existing !== undefined && existing.contentHash !== parsed.value.contentHash) {
        return fail('decision-immutable', `决策内容不可改写：${parsed.value.decisionId}`)
      }
      const next = {
        ...parsed.value,
        createdAt: existing === undefined ? parsed.value.createdAt : existing.createdAt,
        updatedAt: Date.now(),
      }
      try {
        await decisions.put(key, next)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, decision: next, created: existing === undefined }
    })
  }

  // -------------------------------------------------------------------------
  // P3-01：notifications outbox（同 dedupeKey 去重；每项目有界保留）
  // -------------------------------------------------------------------------

  /**
   * 超出上限时先淘汰最旧的已 ack，再淘汰最旧的已投递，最后才淘汰 pending，
   * 避免把还没送出去的通知静默丢掉。
   */
  const retainNotifications = async (projectId) => {
    const all = listNotifications(projectId)
    let over = all.length - notificationLimit
    if (over <= 0) return 0
    const doomed = new Set()
    const passes = [
      notice => notice.ackedAt !== null && notice.ackedAt !== undefined,
      notice => notice.deliveredAt !== null && notice.deliveredAt !== undefined,
      () => true,
    ]
    for (const pass of passes) {
      for (const notice of all) {
        if (over <= 0) break
        if (doomed.has(notice.dedupeKey) || !pass(notice)) continue
        doomed.add(notice.dedupeKey)
        over -= 1
      }
      if (over <= 0) break
    }
    let evicted = 0
    for (const dedupeKey of doomed) {
      await notifications.delete(notificationKey(projectId, dedupeKey))
      evicted += 1
    }
    return evicted
  }

  /**
   * 写/更新一条通知。未传 `deliveredAt`/`ackedAt` 时保留旧值（重复提醒只更新文案），
   * 首次 createdAt 不被覆盖。
   */
  async function putNotification(input) {
    const raw = isRecord(input) ? input : {}
    const parsed = NOTIFICATION_SCHEMA.parse(raw)
    if (!parsed.ok) return parsed
    return withWrite(async () => {
      if (getProject(parsed.value.projectId) === undefined) {
        return fail('unknown-project', `项目不存在：${parsed.value.projectId}`)
      }
      const key = notificationKey(parsed.value.projectId, parsed.value.dedupeKey)
      const existing = notifications.get(key)
      const next = {
        ...parsed.value,
        createdAt: existing === undefined ? parsed.value.createdAt : existing.createdAt,
        deliveredAt: raw.deliveredAt !== undefined ? parsed.value.deliveredAt : (existing?.deliveredAt ?? null),
        ackedAt: raw.ackedAt !== undefined ? parsed.value.ackedAt : (existing?.ackedAt ?? null),
        updatedAt: Date.now(),
      }
      try {
        await notifications.put(key, next)
      } catch (error) {
        return storageFailed(error)
      }
      let evicted = 0
      try {
        evicted = await retainNotifications(parsed.value.projectId)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, notification: next, evicted }
    })
  }

  /** 标记通知已读；ack 隐含已投递。重复 ack 幂等（保留首次时间）。 */
  async function ackNotification(projectId, dedupeKey, at = Date.now()) {
    if (typeof projectId !== 'string' || projectId === '' || typeof dedupeKey !== 'string' || dedupeKey === '') {
      return fail('unknown-notification', '通知不存在')
    }
    return withWrite(async () => {
      const key = notificationKey(projectId, dedupeKey)
      const existing = notifications.get(key)
      if (existing === undefined) return fail('unknown-notification', `通知不存在：${dedupeKey}`)
      const next = {
        ...existing,
        deliveredAt: existing.deliveredAt ?? at,
        ackedAt: existing.ackedAt ?? at,
        updatedAt: Date.now(),
      }
      try {
        await notifications.put(key, next)
      } catch (error) {
        return storageFailed(error)
      }
      await bumpWriteSeq()
      return { ok: true, notification: next }
    })
  }

  /**
   * 状态迁移（P3-02）：在写队列内做迁移表校验 + 三键 CAS，之后才写节点。
   *
   * 返回：
   *   `{ok:true, applied:true, node}`              已落库
   *   `{ok:true, applied:false, noop:true, node}`  重复对账（同目标状态，幂等）
   *   `{ok:true, applied:false, late:true, node}`  迟到事件（attempt 绑定不符，不写节点）
   *   `{ok:false, code}`                           invalid-transition / stale-transition / stale-view / unknown-node
   *
   * @param {string} projectId
   * @param {string} nodeId
   * @param {{to:string,event:string,attemptId?:string,expectedStatus?:string,expectedVersion?:number,human?:boolean,reason?:{code?:string,message?:string}}} input
   */
  async function transition(projectId, nodeId, input = {}) {
    const change = input !== null && typeof input === 'object' ? input : {}
    return withWrite(async () => {
      const node = getNode(projectId, nodeId)
      if (node === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
      const verdict = evaluateTransition({ ...change, node })
      if (!verdict.ok) return verdict
      if (verdict.late === true) return { ok: true, applied: false, late: true, node }
      if (verdict.noop === true) return { ok: true, applied: false, noop: true, node }
      const parsed = NODE_SCHEMA.parse(transitionNode(node, {
        to: change.to,
        attemptId: change.attemptId,
        reason: change.reason,
      }))
      if (!parsed.ok) return parsed
      const written = await writeNode(parsed.value)
      if (!written.ok) return written
      const refreshed = getNode(projectId, nodeId)
      return { ok: true, applied: true, node: refreshed ?? written.node }
    })
  }

  /**
   * 启动修复：按当前子树重算所有容器（project/phase）状态。
   *
   * 旧版本的聚合把系统门禁（`sys:plan-approval-v*`）也算进去，计划审批一 awaiting-human
   * 就把项目根也写成 awaiting-human；升级后这条脏状态不会自己消失（要等下一次写节点）。
   * 这里复用 `rollupAncestors` 的同一套规则重算一遍，规划中的项目跳过。
   *
   * @param {string} projectId
   * @returns {Promise<{ok: boolean, code?: string}>}
   */
  async function recomputeContainers(projectId) {
    const project = getProject(projectId)
    if (project === undefined) return { ok: false, code: 'unknown-project' }
    if (project.status === 'planning') return { ok: true }
    const all = rows(nodes).filter(([, value]) => value.projectId === projectId).map(([, value]) => value)
    for (const node of all) {
      if (typeof node.id !== 'string' || node.id === '') continue
      await rollupAncestors(projectId, node.id)
    }
    return { ok: true }
  }

  return {
    openProject, updateProject, mutateProject, listProjects, getProject,
    recomputeContainers,
    putNode, getNode, listNodes, deleteNode,
    putEdge, deleteEdge, listEdges, setNodeCollapsed, setNodeChat, setNodeActiveSession, setNodeStalled,
    putAttempt, getAttempt, listAttempts, getActiveAttemptBySession, setAttemptClaim,
    putNotification, getNotification, listNotifications, ackNotification,
    putProposal, getProposal, listProposals, deleteProject,
    // v4/S1
    putRequirement, getRequirement, listRequirements,
    putChangeset, getChangeset, listChangesets,
    putTreeVersion, getTreeVersion, listTreeVersions,
    putEvidence, getEvidence, listEvidence,
    putDecision, getDecision, listDecisions,
    putAcceptanceLock, getAcceptanceLock, listAcceptanceLocks,
    putMerge, getMerge, listMerges,
    putEffect, getEffect, listEffects, findEffect,
    putException, getException, listExceptions, findOpenException,
    transition,
    health: () => ({
      openedAt,
      projects: rows(projects).length,
      nodes: rows(nodes).length,
      attempts: rows(attempts).length,
      notifications: rows(notifications).length,
      proposals: rows(proposals).length,
      requirements: rows(requirements).length,
      changesets: rows(changesets).length,
      treeVersions: rows(treeVersions).length,
      evidence: rows(evidenceTable).length,
      decisions: rows(decisions).length,
      acceptanceLocks: rows(acceptanceLocks).length,
      merges: rows(merges).length,
      effects: rows(effects).length,
      exceptions: rows(exceptions).length,
    }),
  }
}
