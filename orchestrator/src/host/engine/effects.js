/**
 * 副作用 effect log（S4）：迁移/发布/外部调用等不可回滚步骤的幂等键记录。
 *
 * 用法：
 * - 引擎合并/集成检查自动记 `merge:<projectId>:<mergeKey>`；
 * - agent 通过 `orch_effect` 工具在执行外部副作用前先 `get(key)`，不存在才执行，
 *   执行后再 `record(done)`；同一 key 重复 record 只更新状态，不产生第二条。
 * - 冷恢复时先查 effect log，`done` 的副作用不重复执行。
 */
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store（putEffect/findEffect/getEffect/listEffects）
 * @param {() => number} [deps.now]
 */
export function createEffectLog({ store, now = Date.now } = {}) {
  if (store === null || typeof store !== 'object' || typeof store.putEffect !== 'function') {
    throw new TypeError('createEffectLog({ store }) requires the opened store')
  }
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())

  /**
   * 幂等记录：同 project+key 已存在则更新状态（不新增行）。
   *
   * @param {{projectId: string, key: string, nodeId?: string|null, attemptId?: string|null, kind?: string, status?: string, detail?: object|null}} input
   */
  async function record({ projectId, key, nodeId = null, attemptId = null, kind = 'other', status = 'done', detail = null } = {}) {
    if (!nonEmpty(projectId)) return { ok: false, code: 'invalid-arguments', message: 'projectId 必填' }
    if (!nonEmpty(key)) return { ok: false, code: 'invalid-arguments', message: 'effect key 必填' }
    const existing = typeof store.findEffect === 'function' ? store.findEffect(projectId, key) : undefined
    const saved = await store.putEffect({
      projectId,
      nodeId,
      attemptId,
      key,
      kind,
      status,
      detail: isRecord(detail) ? detail : null,
      createdAt: existing?.createdAt ?? timestamp(),
      updatedAt: timestamp(),
    })
    if (saved.ok !== true) return saved
    return { ok: true, effect: saved.effect, created: saved.created === true }
  }

  /** 按 key 查（副作用前检查）。 */
  function get({ projectId, key } = {}) {
    if (typeof store.findEffect !== 'function') return { ok: false, code: 'unsupported' }
    const effect = store.findEffect(projectId, key)
    return effect === undefined ? { ok: true, data: { exists: false, effect: null } } : { ok: true, data: { exists: true, effect } }
  }

  function list({ projectId, nodeId } = {}) {
    return store.listEffects(projectId, nodeId)
  }

  return { record, get, list }
}
