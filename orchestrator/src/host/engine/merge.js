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
export function createMergeService({ store, audit, notifications, now = Date.now } = {}) {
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

  return { applyIsolated, recordDirect, lockAcceptance, reconcile, sweepProject, hashFileOf }
}
