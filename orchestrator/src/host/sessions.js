/**
 * 节点会话创建/唤醒（D1）：`startActivation` + sandbox pin + `chatSessionId` 落库。
 *
 * 唯一创建路径（spec §10 / P0-1 实测）：
 *
 *   1. driver 必须是 live agent（`agents.get(driverSessionId)` 返回的**同一个对象**
 *      再交给 `startActivation`，宿主会做身份校验）；
 *   2. 节点已有 `chatSessionId` 且 `chatParentSessionId === driverSessionId` → 复用；
 *   3. 否则 `subagents.startActivation(...)`：
 *      - 形状照 P0 `spike/probes.js#createNodeSession`（rc.2 必填
 *        `provider`/`label`/`delivery`/`signal`/`prompt`/`parent`），返回值里
 *        子会话 id 字段是 **`activation.childId`**（没有 `childSessionId`）；
 *      - signal 必须**永不过期**：发布后再 abort 会取消子会话剩余轮次；
 *   4. **拿到 activation 后立即、在 `await activation.result` 之前**对 live child
 *      调 `session.append('sandbox/mode', {mode})`。P0-4：desktop profile 默认把
 *      子会话钉成 `danger-full-access`，必须在第一轮 confined call 之前降权；首轮
 *      prompt 只要求回 `READY`，pin 落在首轮结算前即可生效，并且随持久化日志在
 *      冷恢复时重放。child 此刻不可得（竞态窗口）就如实回报 `sandboxPinned:false`，
 *      不静默、也不失败；
 *   5. `await activation.result`（首轮 READY 结束；caller delivery 的子会话随后被
 *      自然结算释放，后续 followup 走 `subagents.sendMessage` 冷恢复）；
 *   6. `store.setNodeChat(...)` 落库两个 id（async store，失败传播 code）。
 *
 * 本模块不 import 宿主包：`store`/`subagents`/`agents` 全部注入，plain Node 可测。
 */

/** 容量类：立即可重试（P0-5 错误码拆分）。 */
const CAPACITY_CODES = new Set(['ACTIVATION_LIMIT_REACHED', 'CONTINUATION_UNAVAILABLE'])
/** 结构性失败：会话/树已关闭、持久化不可用，不要重试。 */
const FATAL_CODES = new Set(['ACTIVATION_CLOSING', 'DRAINING', 'PERSISTENCE_UNAVAILABLE'])

/** 首轮只回 READY：给 sandbox pin 留出「首轮 confined call 之前」的窗口。 */
const READY_PROMPT = Object.freeze([{ type: 'text', text: '请只回复 READY。' }])

const DEFAULT_SANDBOX_MODE = 'workspace-write'
/** 子会话提供方（P0 实测：in-process 子代理 backend 的注册名）。 */
const SUBAGENT_PROVIDER = 'spawn'
/** 持久化会话目录里显示的短标签（P0 用的是 orch-p0-node）。 */
const SUBAGENT_LABEL = 'orch-node'

const fail = (code, message) => ({ ok: false, code, message })

function codeOf(error) {
  return typeof error?.code === 'string' && error.code !== '' ? error.code : 'unknown'
}

/** 永不过期的 signal：创建阶段取消会连带取消已发布子会话的剩余轮次。 */
const inertSignal = () => new AbortController().signal

/** startActivation 失败 → P1 可区分的错误类别（retry-later / fatal / activation-failed）。 */
function mapActivationError(error) {
  const code = codeOf(error)
  if (CAPACITY_CODES.has(code)) {
    return fail('retry-later', `编排台容量不足（${code}），请稍后重试`)
  }
  if (FATAL_CODES.has(code)) {
    return fail('fatal', `节点会话不可用（${code}）`)
  }
  return fail('activation-failed', `创建节点会话失败（${code}）`)
}

/** best-effort 释放一个已发布但首轮 capture 失败的 activation；返回的 result 拒绝时用。 */
async function disposeQuietly(activation) {
  try {
    await activation?.dispose?.()
  } catch {
    // teardown 失败不改变已经决定的错误分类
  }
}

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 orchestrator store（`getNode`/`setNodeChat`）
 * @param {{startActivation: Function}} deps.subagents 宿主 subagents 服务
 * @param {{get: (sessionId: string) => (object|undefined)}} deps.agents 宿主 agents 服务
 * @param {string} [deps.sandboxMode] 要 pin 的沙箱模式（P1 固定 workspace-write）
 * @returns {{openForNode: (input: {driverSessionId: string, projectId: string, nodeId: string}) => Promise<object>}}
 */
export function createNodeSessionService({ store, subagents, agents, sandboxMode = DEFAULT_SANDBOX_MODE } = {}) {
  if (store === null || store === undefined || typeof store.getNode !== 'function' || typeof store.setNodeChat !== 'function') {
    throw new TypeError('createNodeSessionService({ store }) requires the opened project store')
  }
  if (subagents === null || subagents === undefined || typeof subagents.startActivation !== 'function') {
    throw new TypeError('createNodeSessionService({ subagents }) requires subagents.startActivation')
  }
  if (agents === null || agents === undefined || typeof agents.get !== 'function') {
    throw new TypeError('createNodeSessionService({ agents }) requires agents.get')
  }
  if (typeof sandboxMode !== 'string' || sandboxMode === '') {
    throw new TypeError('createNodeSessionService({ sandboxMode }) must be a non-empty string')
  }

  /**
   * 在 `await activation.result` 之前 pin sandbox（P0-4 两段式的第一段）。
   * 返回是否真的 append 成功；child 暂时不可得或 append 抛错都如实返回 false。
   */
  const pinSandbox = (childId) => {
    let childAgent
    try {
      childAgent = agents.get(childId)
    } catch {
      return false
    }
    const append = childAgent?.session?.append
    if (typeof append !== 'function') return false
    try {
      append.call(childAgent.session, 'sandbox/mode', { mode: sandboxMode })
      return true
    } catch {
      return false
    }
  }

  /**
   * 新会话创建：startActivation → sandbox pin（不等 result）→ 等首轮 → 落库。
   *
   * @param {object} driver live driver agent（`agents.get` 的同一个对象）
   * @param {string} projectId
   * @param {string} nodeId
   */
  async function createForNode(driver, projectId, nodeId) {
    let activation
    try {
      activation = await subagents.startActivation({
        provider: SUBAGENT_PROVIDER,
        label: SUBAGENT_LABEL,
        parent: driver,
        prompt: READY_PROMPT.map((block) => ({ ...block })),
        delivery: 'caller',
        signal: inertSignal(),
      })
    } catch (error) {
      return mapActivationError(error)
    }

    const childId = activation?.childId
    if (typeof childId !== 'string' || childId === '') {
      await disposeQuietly(activation)
      return fail('activation-failed', '创建节点会话失败（startActivation 未返回 childId）')
    }

    // 关键顺序：pin 在 await result 之前。首轮只回 READY，所以这条事件先于任何
    // 受沙箱约束的执行落地；它也会随持久化日志在冷恢复时重放。
    const sandboxPinned = pinSandbox(childId)

    try {
      await activation.result
    } catch (error) {
      // 首轮 capture 失败：会话不可用，释放 activation，不把半成品 id 写进节点。
      await disposeQuietly(activation)
      return mapActivationError(error)
    }

    const written = await store.setNodeChat(projectId, nodeId, {
      chatSessionId: childId,
      chatParentSessionId: driver.id,
    })
    if (written?.ok !== true) {
      // storage 失败传播 code，不伪装成成功（node 未绑定，下次 open 会重试创建）。
      return fail(
        typeof written?.code === 'string' ? written.code : 'storage-failed',
        typeof written?.message === 'string' ? written.message : '节点会话写入失败',
      )
    }

    return {
      ok: true,
      data: {
        parentSessionId: driver.id,
        childSessionId: childId,
        mode: 'continuable',
        created: true,
        sandboxPinned,
      },
    }
  }

  return {
    /**
     * 打开（必要时创建）一个节点的 continuable 会话。
     *
     * @param {{driverSessionId?: string, projectId?: string, nodeId?: string}} input
     */
    async openForNode({ driverSessionId, projectId, nodeId } = {}) {
      if (typeof driverSessionId !== 'string' || driverSessionId === '') {
        return fail('not-authorized', '驱动会话未认证')
      }
      let driver
      try {
        driver = agents.get(driverSessionId)
      } catch {
        driver = undefined
      }
      if (driver === null || driver === undefined) {
        return fail('not-authorized', '驱动会话未授权')
      }
      if (typeof projectId !== 'string' || projectId === '' || typeof nodeId !== 'string' || nodeId === '') {
        return fail('invalid-arguments', 'projectId 和 nodeId 必填')
      }
      const node = store.getNode(projectId, nodeId)
      if (node === null || node === undefined) {
        return fail('unknown-node', '节点不存在')
      }

      // 复用判据照 spec：同一 driver 创建的会话才能复用；换了 driver 就新建，
      // 避免把另一个驱动会话的子会话交给当前调用方。
      if (typeof node.chatSessionId === 'string' && node.chatSessionId !== '' && node.chatParentSessionId === driverSessionId) {
        return {
          ok: true,
          data: {
            parentSessionId: driverSessionId,
            childSessionId: node.chatSessionId,
            mode: 'continuable',
            created: false,
            // 不重复 append：创建路径已把 `sandbox/mode` 写进该会话的持久化日志，
            // 冷恢复会重放；这里只是如实转述创建路径的契约（并非重新验证）。
            sandboxPinned: true,
          },
        }
      }

      return createForNode(driver, projectId, nodeId)
    },
  }
}
