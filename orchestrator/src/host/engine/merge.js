/**
 * 合并与验收后锁定（S4）：
 *
 * - 回写串行化：同一项目的 isolation.apply 通过内存队列串行执行（跨 attempt 的合并顺序）；
 * - 合并记录：每次回写落一条 merges 记录（applied/conflict + 冲突文件）；
 * - 验收锁：节点 done 时锁定本次改动文件的哈希（acceptance_locks）；
 * - 漂移检测：后续合并/定时 sweep 发现锁内文件哈希变化 → 该节点 `stale(merged-drift)`
 *   + 证据失效 + 通知；调度器会把 stale 节点重新派发（集成重验）。
 *
 * 纯编排（store 注入）；文件哈希用 sha256。
 */
import fs from 'node:fs'
import path from 'node:path'
import { sha256 } from './tree-version.js'
import { invalidateEvidenceFor } from './evidence-invalidation.js'
import { evaluateAcceptance, DEFAULT_THRESHOLD } from './acceptance.js'
import { runChecks } from './checks.js'
import { computeWaves } from './scheduler.js'
import { scanChecks } from './security.js'
import { recordAttemptEvidence } from './evidence-collector.js'

const MAX_FILE_BYTES = 8 * 1024 * 1024
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

/** 文件哈希：读不到/不是文件 → 'missing'（删除也算漂移）。 */
export function hashFileOf(cwd, relativePath) {
  try {
    const file = path.join(cwd, relativePath)
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return 'missing'
    return sha256(fs.readFileSync(file))
  } catch {
    return 'missing'
  }
}

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store
 * @param {{record: Function}} [deps.audit]
 * @param {{notify: Function}} [deps.notifications]
 * @param {() => number} [deps.now]
 */
export function createMergeService({ store, audit, notifications, effectLog, exceptions, acceptanceService, now = Date.now } = {}) {
  if (store === null || typeof store !== 'object' || typeof store.getProject !== 'function') {
    throw new TypeError('createMergeService({ store }) requires the opened store')
  }
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())
  /** 每项目一条串行队列：合并/锁写/漂移检测按到达顺序执行。 */
  const queues = new Map()
  const serialize = (projectId, operation) => {
    const previous = queues.get(projectId) ?? Promise.resolve()
    const run = previous.then(operation, operation)
    queues.set(projectId, run.then(() => undefined, () => undefined))
    return run
  }
  const recordAudit = async (input) => {
    if (audit === null || audit === undefined || typeof audit.record !== 'function') return
    try { await audit.record(input) } catch { /* ignore */ }
  }
  const notify = async (input) => {
    if (notifications === null || notifications === undefined || typeof notifications.notify !== 'function') return
    try { await notifications.notify(input) } catch { /* ignore */ }
  }
  /** S4-②：副作用 effect log（按 mergeId 幂等）。 */
  const recordEffect = async (input) => {
    if (effectLog === null || effectLog === undefined || typeof effectLog.record !== 'function') return null
    try {
      const saved = await effectLog.record(input)
      return saved.ok === true ? saved.effect : null
    } catch {
      return null
    }
  }
  /** S4-③：合并失败进异常队列。 */
  const recordException = async (input) => {
    if (exceptions === null || exceptions === undefined || typeof exceptions.recordBlocked !== 'function') return null
    try { return await exceptions.recordBlocked(input) } catch { return null }
  }

  /** 标记节点 stale(merged-drift) + 证据失效 + 通知；只处理 done 节点。 */
  async function markDrift({ project, node, paths }) {
    if (node === undefined || node.status !== 'done') return false
    const transitioned = await store.transition(project.id, node.id, {
      to: 'stale',
      event: 'stale',
      reason: { code: 'merged-drift', message: `验收后文件变化：${paths.slice(0, 3).join(', ')}` },
    })
    if (transitioned.ok !== true) return false
    const invalidated = await invalidateEvidenceFor({
      store,
      projectId: project.id,
      nodeIds: [node.id],
      code: 'merged-drift',
      message: `验收后文件变化：${paths.slice(0, 3).join(', ')}`,
    })
    await notify({
      projectId: project.id,
      nodeId: node.id,
      kind: 'node-drift',
      dedupeKey: `drift:${node.id}`,
      message: `节点「${node.name ?? node.id}」验收后文件发生变化（${paths.slice(0, 3).join(', ')}），已标 stale 并触发集成重验。`,
    })
    await recordAudit({
      actor: { kind: 'engine', id: 'merge-sweep' },
      action: 'merge:drift',
      source: 'engine',
      projectId: project.id,
      target: { kind: 'node', nodeId: node.id },
      detail: { paths: paths.slice(0, 20), evidenceInvalidated: invalidated.length },
    })
    return true
  }

  /** 与其他节点锁的交叉漂移：拿到本次改动路径后，只比对路径相交的锁。 */
  async function reconcile({ projectId, cwd, changedPaths, excludeNodeId }) {
    const project = store.getProject(projectId)
    if (project === undefined) return []
    const changed = new Set(changedPaths)
    const drifted = []
    for (const lock of store.listAcceptanceLocks(projectId)) {
      if (lock.nodeId === excludeNodeId) continue
      const node = store.getNode(projectId, lock.nodeId)
      if (node === undefined || node.status !== 'done') continue
      const touched = (lock.files ?? []).filter((entry) => changed.has(entry.path))
      if (touched.length === 0) continue
      const mismatched = touched.filter((entry) => hashFileOf(cwd, entry.path) !== entry.hash)
      if (mismatched.length === 0) continue
      const marked = await markDrift({ project, node, paths: mismatched.map((entry) => entry.path) })
      if (marked) drifted.push(node.id)
    }
    return drifted
  }

  /**
   * 隔离副本回写（串行）。返回 `{ok, merged, merge}`；冲突时落 conflict 记录。
   */
  async function applyIsolated({ projectId, nodeId, attemptId, isolationService, prepared, scope, changedFiles, deletedFiles }) {
    return serialize(projectId, async () => {
      await recordEffect({
        projectId,
        key: `merge:${projectId}:${nodeId}:${attemptId ?? 'direct'}`,
        nodeId,
        attemptId: attemptId ?? null,
        kind: 'merge',
        status: 'started',
      })
      const merged = await isolationService.apply({ prepared, scope, changedFiles, deletedFiles })
      const conflicts = merged.ok === true ? [] : (Array.isArray(merged.files) ? merged.files : [])
      const saved = await store.putMerge({
        mergeId: `merge-${nodeId}-${attemptId ?? timestamp().toString(36)}`,
        projectId,
        nodeId,
        attemptId: attemptId ?? null,
        status: merged.ok === true ? 'applied' : 'conflict',
        files: Array.isArray(merged.files) ? merged.files : (Array.isArray(changedFiles) ? changedFiles : []),
        deleted: Array.isArray(merged.deleted) ? merged.deleted : (Array.isArray(deletedFiles) ? deletedFiles : []),
        conflicts,
        integration: null,
        createdAt: timestamp(),
      })
      await recordAudit({
        actor: { kind: 'engine', id: 'merge-queue' },
        action: merged.ok === true ? 'merge:applied' : 'merge:conflict',
        source: 'engine',
        projectId,
        target: { kind: 'node', nodeId },
        detail: { mergeId: saved.ok === true ? saved.merge.mergeId : null, conflicts: conflicts.slice(0, 20) },
      })
      await recordEffect({
        projectId,
        key: `merge:${projectId}:${nodeId}:${attemptId ?? 'direct'}`,
        nodeId,
        attemptId: attemptId ?? null,
        kind: 'merge',
        status: merged.ok === true ? 'done' : 'failed',
        detail: { conflict: merged.ok !== true, files: Array.isArray(merged.files) ? merged.files.slice(0, 20) : [] },
      })
      return { ...merged, merge: saved.ok === true ? saved.merge : null }
    })
  }

  /** 非隔离工作区：直接写盘也落一条合并记录（审计/UI 的合并视图）。 */
  async function recordDirect({ projectId, nodeId, attemptId, files, deleted }) {
    return serialize(projectId, async () => {
      const saved = await store.putMerge({
        mergeId: `merge-${nodeId}-${attemptId ?? timestamp().toString(36)}`,
        projectId,
        nodeId,
        attemptId: attemptId ?? null,
        status: 'applied',
        files: Array.isArray(files) ? files : [],
        deleted: Array.isArray(deleted) ? deleted : [],
        conflicts: [],
        integration: null,
        createdAt: timestamp(),
      })
      await recordAudit({
        actor: { kind: 'engine', id: 'merge-queue' },
        action: 'merge:applied',
        source: 'engine',
        projectId,
        target: { kind: 'node', nodeId },
        detail: { mergeId: saved.ok === true ? saved.merge.mergeId : null, direct: true },
      })
      return saved.ok === true ? saved.merge : null
    })
  }

  /**
   * 验收锁 + 交叉漂移 + 更新合并记录的集成结论（串行）。
   *
   * @returns {Promise<{lock: object|null, drifted: string[]}>}
   */
  async function lockAcceptance({ projectId, node, attemptId, treeVersion, cwd, files, deleted }) {
    return serialize(projectId, async () => {
      const project = store.getProject(projectId)
      if (project === undefined) return { lock: null, drifted: [] }
      const changedPaths = [...new Set([...(Array.isArray(files) ? files : []), ...(Array.isArray(deleted) ? deleted : [])])]
      const entries = changedPaths.map((relativePath) => ({
        path: relativePath,
        hash: (Array.isArray(deleted) && deleted.includes(relativePath)) ? 'deleted' : hashFileOf(cwd, relativePath),
      }))
      const saved = entries.length === 0
        ? null
        : await store.putAcceptanceLock({
          lockId: `lock-${node.id}`,
          projectId,
          nodeId: node.id,
          treeVersion: Number.isInteger(treeVersion) ? treeVersion : null,
          nodeVersion: Number.isInteger(node.version) ? node.version : null,
          scope: Array.isArray(node.scope) ? node.scope : [],
          files: entries,
          createdAt: timestamp(),
        })
      const drifted = await reconcile({ projectId, cwd, changedPaths, excludeNodeId: node.id })
      if (attemptId !== undefined && attemptId !== null) {
        const mergeIdPrefix = `merge-${node.id}-`
        const merge = store.listMerges(projectId).find((item) => item.mergeId.startsWith(mergeIdPrefix)
          && (item.attemptId ?? null) === (attemptId ?? null) && item.integration === null)
        if (merge !== undefined) {
          await store.putMerge({ ...merge, integration: { driftedNodes: drifted } })
        }
      }
      return { lock: saved !== null && saved.ok === true ? saved.lock : null, drifted }
    })
  }

  /**
   * 定时漂移 sweep：对 done 节点的锁逐文件核对当前主工作区哈希。
   * 外部手工改动/其他工具改动也能被发现。
   */
  async function sweepProject({ projectId } = {}) {
    return serialize(projectId, async () => {
      const project = store.getProject(projectId)
      if (project === undefined) return { ok: false, code: 'unknown-project', drifted: [] }
      const drifted = []
      for (const lock of store.listAcceptanceLocks(projectId)) {
        const node = store.getNode(projectId, lock.nodeId)
        if (node === undefined || node.status !== 'done') continue
        const mismatched = (lock.files ?? []).filter((entry) => hashFileOf(project.cwd, entry.path) !== entry.hash)
        if (mismatched.length === 0) continue
        const marked = await markDrift({ project, node, paths: mismatched.map((entry) => entry.path) })
        if (marked) drifted.push(node.id)
      }
      return { ok: true, drifted }
    })
  }

  /**
   * 延迟合并入队：attempt 验收通过后不立即回写，把隔离副本与基线哈希存进 merges(status=queued)。
   * 由 `processQueued` 在引擎 tick 里按入队顺序串行合并。
   */
  async function enqueue({ projectId, nodeId, attemptId, attemptNo, prepared, scope, changedFiles, deletedFiles, workspaceDir, nodeVersion, treeVersion }) {
    return serialize(projectId, async () => {
      const before = {}
      if (prepared?.files instanceof Map) {
        for (const relativePath of [...new Set([...(changedFiles ?? []), ...(deletedFiles ?? [])])]) {
          before[relativePath] = prepared.files.get(relativePath) ?? null
        }
      }
      const saved = await store.putMerge({
        mergeId: `merge-${nodeId}-${attemptId}`,
        projectId,
        nodeId,
        attemptId: attemptId ?? null,
        attemptNo: Number.isInteger(attemptNo) ? attemptNo : null,
        nodeVersion: Number.isInteger(nodeVersion) ? nodeVersion : null,
        treeVersion: Number.isInteger(treeVersion) ? treeVersion : null,
        status: 'queued',
        files: Array.isArray(changedFiles) ? changedFiles : [],
        deleted: Array.isArray(deletedFiles) ? deletedFiles : [],
        conflicts: [],
        integration: null,
        scope: Array.isArray(scope) ? scope : [],
        preparedDir: typeof prepared?.dir === 'string' ? prepared.dir : null,
        workspaceDir: typeof workspaceDir === 'string' ? workspaceDir : null,
        before,
        queuedAt: timestamp(),
        createdAt: timestamp(),
      })
      if (saved.ok !== true) return saved
      await recordAudit({
        actor: { kind: 'engine', id: 'merge-queue' },
        action: 'merge:queued',
        source: 'engine',
        projectId,
        target: { kind: 'node', nodeId },
        detail: { mergeId: saved.merge.mergeId, files: (changedFiles ?? []).length },
      })
      return { ok: true, merge: saved.merge }
    })
  }

  /** 项目级集成检查：settings.integrationChecks（命令字符串/对象）。 */
  function integrationChecksOf(project) {
    const settings = isRecord(project?.settings) ? project.settings : {}
    const raw = Array.isArray(settings.integrationChecks) ? settings.integrationChecks : []
    return raw
      .map((entry, index) => {
        if (typeof entry === 'string') return { id: `integration-${index + 1}`, name: `集成检查 ${index + 1}`, command: entry, kind: 'cmd', expectedExit: 0 }
        if (isRecord(entry) && typeof entry.command === 'string' && entry.command !== '') {
          return { id: nonEmpty(entry.id) ? entry.id : `integration-${index + 1}`, name: String(entry.name ?? `集成检查 ${index + 1}`), command: entry.command, kind: 'cmd', expectedExit: Number.isInteger(entry.expectedExit) ? entry.expectedExit : 0, ...(Number.isFinite(entry.timeoutMs) ? { timeoutMs: entry.timeoutMs } : {}) }
        }
        return null
      })
      .filter((entry) => entry !== null)
  }

  /** 处理 queued 合并（引擎 tick 调用）：串行合并 → 节点 checks + 项目集成 checks → done/blocked。 */
  async function processQueued({ projectId, isolationService, limit = 5 } = {}) {
    const project = store.getProject(projectId)
    if (project === undefined) return { ok: false, code: 'unknown-project', processed: 0 }
    const results = []
    // S4：按依赖拓扑排序（依赖方后合并），同深度按入队时间。
    const waves = computeWaves({
      nodes: typeof store.listNodes === 'function' ? store.listNodes(projectId) : [],
      edges: typeof store.listEdges === 'function' ? store.listEdges(projectId) : [],
    })
    const queued = store.listMerges(projectId)
      .filter((merge) => merge.status === 'queued' || merge.status === 'merging')
      .sort((a, b) => (waves.get(a.nodeId) ?? 99) - (waves.get(b.nodeId) ?? 99)
        || (a.queuedAt ?? a.createdAt) - (b.queuedAt ?? b.createdAt))
      .slice(0, limit)
    for (const merge of queued) {
      const running = await store.putMerge({ ...merge, status: 'merging', startedAt: timestamp() })
      const item = running.ok === true ? running.merge : merge
      const node = store.getNode(projectId, item.nodeId)
      const prepared = {
        dir: item.preparedDir,
        root: item.workspaceDir,
        files: new Map(Object.entries(isRecord(item.before) ? item.before : {})),
      }
      const discard = async () => {
        if (isolationService && typeof isolationService.discard === 'function' && typeof item.preparedDir === 'string') {
          try { await isolationService.discard({ prepared }) } catch { /* ignore */ }
        }
      }
      if (node === undefined || node.status !== 'verifying' || typeof isolationService?.apply !== 'function') {
        await store.putMerge({ ...item, status: 'skipped', finishedAt: timestamp() })
        await discard()
        results.push({ mergeId: item.mergeId, nodeId: item.nodeId, status: 'skipped', reason: 'node-not-verifying' })
        continue
      }
      const mergeKey = `merge:${projectId}:${item.nodeId}:${item.attemptId ?? item.mergeId}`
      await recordEffect({ projectId, key: mergeKey, nodeId: item.nodeId, attemptId: item.attemptId ?? null, kind: 'merge', status: 'started' })
      const merged = await isolationService.apply({
        prepared,
        scope: Array.isArray(item.scope) ? item.scope : [],
        changedFiles: Array.isArray(item.files) ? item.files : [],
        deletedFiles: Array.isArray(item.deleted) ? item.deleted : [],
      })
      if (merged.ok !== true) {
        await store.transition(projectId, node.id, { to: 'blocked', event: 'fail', reason: { code: 'merge-conflict', message: merged.message ?? '合并冲突' } })
        await recordEffect({ projectId, key: mergeKey, nodeId: item.nodeId, attemptId: item.attemptId ?? null, kind: 'merge', status: 'failed', detail: { code: 'merge-conflict' } })
        await recordException({ projectId, nodeId: item.nodeId, attemptId: item.attemptId ?? null, code: 'merge-conflict', message: merged.message ?? '合并冲突', attempts: item.attemptNo ?? 0 })
        await store.putMerge({ ...item, status: 'conflict', conflicts: Array.isArray(merged.files) ? merged.files : [], finishedAt: timestamp() })
        await notify({ projectId, nodeId: node.id, kind: 'node-blocked', dedupeKey: `blocked:${node.id}`, message: `节点「${node.name ?? node.id}」合并冲突：${merged.message ?? ''}` })
        await discard()
        results.push({ mergeId: item.mergeId, nodeId: node.id, status: 'conflict' })
        continue
      }
      // 合并后：节点 checks（主工作区）+ 项目级集成 checks
      const nodeChecks = Array.isArray(node.checks) ? node.checks : []
      const threshold = Number.isFinite(project.settings?.checksThreshold) && project.settings.checksThreshold > 0
        ? project.settings.checksThreshold
        : DEFAULT_THRESHOLD
      const checkResult = await runChecks(nodeChecks, { cwd: project.cwd, changedFiles: merged.files })
      const acceptance = evaluateAcceptance({ checks: nodeChecks, results: checkResult.results, threshold })
      const integrationList = integrationChecksOf(project)
      // S7：项目级集成检查同样过安全扫描（危险命令拒绝执行）。
      const integrationScan = scanChecks(integrationList, {
        allowDangerous: isRecord(project.settings) && project.settings.allowDangerousChecks === true,
      })
      if (integrationScan.ok !== true) {
        const message = `集成检查包含危险命令，拒绝执行：${integrationScan.blocked.slice(0, 3).join(', ')}`
        await store.transition(projectId, node.id, { to: 'blocked', event: 'fail', reason: { code: 'unsafe-check', message } })
        await store.putMerge({ ...item, status: 'failed', integration: { code: 'unsafe-check', projectChecks: integrationList.length }, finishedAt: timestamp() })
        await notify({ projectId, nodeId: node.id, kind: 'node-blocked', dedupeKey: `blocked:${node.id}`, message: `节点「${node.name ?? node.id}」${message}` })
        await recordEffect({ projectId, key: mergeKey, nodeId: item.nodeId, attemptId: item.attemptId ?? null, kind: 'merge', status: 'failed', detail: { code: 'unsafe-check' } })
        await recordException({ projectId, nodeId: node.id, attemptId: item.attemptId ?? null, code: 'unsafe-check', message, attempts: item.attemptNo ?? 0 })
        await discard()
        results.push({ mergeId: item.mergeId, nodeId: node.id, status: 'failed', code: 'unsafe-check' })
        continue
      }
      const integrationResult = await runChecks(integrationList, { cwd: project.cwd, changedFiles: merged.files })
      if (acceptance.ok !== true || integrationResult.ok !== true) {
        const code = integrationResult.ok !== true ? 'integration-failed' : 'checks-failed'
        const detail = integrationResult.ok !== true ? '项目级集成检查未通过' : '合并后节点验收未通过'
        await store.transition(projectId, node.id, { to: 'blocked', event: 'fail', reason: { code, message: detail } })
        await store.putMerge({
          ...item,
          status: 'failed',
          integration: { nodeChecks: checkResult.results.length, projectChecks: integrationList.length, code },
          finishedAt: timestamp(),
        })
        await notify({ projectId, nodeId: node.id, kind: 'node-blocked', dedupeKey: `blocked:${node.id}`, message: `节点「${node.name ?? node.id}」${detail}（${code}）` })
        await recordEffect({ projectId, key: mergeKey, nodeId: item.nodeId, attemptId: item.attemptId ?? null, kind: 'merge', status: 'failed', detail: { code } })
        await recordException({ projectId, nodeId: node.id, attemptId: item.attemptId ?? null, code, message: detail, attempts: item.attemptNo ?? 0 })
        await discard()
        results.push({ mergeId: item.mergeId, nodeId: node.id, status: 'failed', code })
        continue
      }
      // 第三层验收：第二层（合并后节点 checks + 集成 checks）通过、落 done 前先标 pending，
      // 避免项目完成判定在验收子节点创建前收口。
      const shouldOpenAcceptance = node.kind === 'task'
        && node.system !== true
        && typeof acceptanceService?.openForTask === 'function'
      if (shouldOpenAcceptance) {
        const current = store.getNode(projectId, node.id) ?? node
        const marked = await store.putNode({
          ...current,
          acceptanceStatus: 'pending',
          acceptanceReviewId: null,
          acceptanceFeedback: null,
        })
        if (marked.ok !== true) {
          await store.transition(projectId, node.id, { to: 'blocked', event: 'fail', reason: { code: 'acceptance-state-failed', message: marked.message ?? '任务验收状态写入失败' } })
          await store.putMerge({ ...item, status: 'failed', integration: { code: 'acceptance-state-failed' }, finishedAt: timestamp() })
          await notify({ projectId, nodeId: node.id, kind: 'node-blocked', dedupeKey: `blocked:${node.id}`, message: `节点「${node.name ?? node.id}」验收状态写入失败` })
          await discard()
          results.push({ mergeId: item.mergeId, nodeId: node.id, status: 'failed', code: 'acceptance-state-failed' })
          continue
        }
      }
      const done = await store.transition(projectId, node.id, {
        to: 'done',
        event: 'pass',
        attemptId: item.attemptId ?? undefined,
        expectedStatus: 'verifying',
      })
      if (done.ok !== true) {
        await store.putMerge({ ...item, status: 'failed', integration: { code: done.code ?? 'transition-failed' }, finishedAt: timestamp() })
        await discard()
        results.push({ mergeId: item.mergeId, nodeId: node.id, status: 'failed', code: done.code })
        continue
      }
      const doneNode = store.getNode(projectId, node.id)
      const attempt = typeof store.listAttempts === 'function'
        ? store.listAttempts(projectId, node.id).find((entry) => entry.attemptId === item.attemptId)
        : undefined
      try {
        await recordAttemptEvidence({
          store,
          project,
          node: doneNode ?? node,
          attempt: { attemptId: item.attemptId ?? `merge-${item.mergeId}`, attemptNo: item.attemptNo ?? 1 },
          claim: attempt?.claim ?? attempt?.result ?? { status: 'done', summary: '合并队列完成' },
          checkResult,
          evidence: { files: merged.files, deleted: merged.deleted, applied: { files: merged.files, deleted: merged.deleted } },
          acceptance,
          cwd: project.cwd,
          sessionId: attempt?.sessionId,
        })
      } catch {
        // 证据采集失败不阻塞 done
      }
      const locked = await lockAcceptance({
        projectId,
        node: doneNode ?? node,
        attemptId: item.attemptId,
        treeVersion: item.treeVersion ?? project.planVersion,
        cwd: project.cwd,
        files: merged.files,
        deleted: merged.deleted,
      })
      let acceptanceOpened = null
      if (shouldOpenAcceptance) {
        try {
          acceptanceOpened = await acceptanceService.openForTask({
            project,
            task: store.getNode(projectId, node.id) ?? doneNode ?? node,
            machine: {
              attemptId: item.attemptId ?? null,
              nodeVersion: doneNode?.version ?? node.version,
              treeVersion: item.treeVersion ?? project.planVersion,
              files: merged.files,
              deleted: merged.deleted,
              checks: checkResult.results,
              integration: integrationResult.results,
              layers: ['attempt', 'merge'],
            },
          })
        } catch (error) {
          acceptanceOpened = { ok: false, code: 'acceptance-open-failed', message: error instanceof Error ? error.message : String(error) }
        }
      }
      await store.putMerge({
        ...item,
        status: 'applied',
        integration: {
          nodeChecks: checkResult.results.length,
          projectChecks: integrationList.length,
          driftedNodes: locked?.drifted ?? [],
          ...(acceptanceOpened === null ? {} : { acceptance: { ok: acceptanceOpened.ok === true, reviewId: acceptanceOpened.reviewId ?? null, round: acceptanceOpened.round ?? null, code: acceptanceOpened.code ?? null } }),
        },
        finishedAt: timestamp(),
      })
      await recordEffect({
        projectId,
        key: mergeKey,
        nodeId: item.nodeId,
        attemptId: item.attemptId ?? null,
        kind: 'merge',
        status: 'done',
        detail: { projectChecks: integrationList.length, drifted: locked?.drifted ?? [] },
      })
      await recordAudit({
        actor: { kind: 'engine', id: 'merge-queue' },
        action: 'merge:integrated',
        source: 'engine',
        projectId,
        target: { kind: 'node', nodeId: node.id },
        detail: { mergeId: item.mergeId, projectChecks: integrationList.length, drifted: locked?.drifted ?? [] },
      })
      await discard()
      results.push({ mergeId: item.mergeId, nodeId: node.id, status: 'applied', drifted: locked?.drifted ?? [] })
    }
    return { ok: true, processed: results.length, results }
  }

  return { applyIsolated, recordDirect, enqueue, processQueued, lockAcceptance, reconcile, sweepProject, hashFileOf, integrationChecksOf }
}
