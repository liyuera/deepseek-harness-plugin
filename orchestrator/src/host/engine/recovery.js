/**
 * 重载 / 重启对账（P3-12，spec §8.10.4）。
 *
 * 引擎重启后，持久化里仍是「未结束」的 attempt 代表上一进程的在途 turn：
 * - 会话还活着（`sessionAlive` 为 true）→ 重连监控，任务继续，不改节点；
 * - 会话已死 → attempt 标 `interrupted`，节点 `running→blocked` / `verifying→blocked`；
 *   默认**不自动重试**（`autoRetryOnLoad=false`，等人工恢复；人工重试不计 maxAttempts），
 *   打开开关时自动 `blocked→ready→queued`；
 * - **不因重启判 failed**；重复对账幂等（已结束的 attempt 不再处理，不重复扣预算/写通知）；
 * - 孤儿 attempt（节点不在执行态/不存在）→ 门禁通知 `recovery-<nodeId>`，不动节点。
 *
 * 不 import 宿主包：`sessionAlive`/`notify` 注入。
 */

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * @param {object} deps
 * @param {object} deps.store 打开的 store
 * @param {() => number} [deps.now]
 * @param {(input: {projectId: string, nodeId: string, sessionId: string|null, attemptId: string}) => (boolean|Promise<boolean>)} [deps.sessionAlive] 默认 false
 * @param {(input: object) => Promise<void>} [deps.notify] 通知 outbox
 * @param {boolean} [deps.autoRetryOnLoad] 默认 false（spec §5.7 autoRetryOnLoad）
 * @returns {{reconcile: Function}}
 */
export function createRecovery({ store, now = Date.now, sessionAlive, notify, autoRetryOnLoad = false } = {}) {
  if (store === null || typeof store !== 'object'
    || typeof store.listAttempts !== 'function' || typeof store.getNode !== 'function'
    || typeof store.transition !== 'function' || typeof store.putAttempt !== 'function') {
    throw new TypeError('createRecovery({ store }) requires the opened store')
  }
  const aliveFn = typeof sessionAlive === 'function' ? sessionAlive : () => false
  const notifyFn = typeof notify === 'function' ? notify : async () => {}
  const timestamp = () => (Number.isFinite(now()) ? now() : Date.now())

  async function finishInterrupted(attempt) {
    return store.putAttempt({
      ...attempt,
      endedAt: timestamp(),
      stopReason: 'interrupted',
      failure: { code: 'interrupted', message: '引擎重载/重启，turn 被中断' },
    })
  }

  return {
    /**
     * 对账一个项目的全部在途 attempt。
     *
     * @param {{projectId: string}} input
     * @returns {Promise<{ok: boolean, interrupted: object[], reconnected: object[], orphans: object[], code?: string}>}
     */
    async reconcile({ projectId } = {}) {
      if (store.getProject(projectId) === undefined) {
        return { ok: false, code: 'unknown-project', message: `项目不存在：${String(projectId)}`, interrupted: [], reconnected: [], orphans: [] }
      }
      const attempts = store.listAttempts(projectId)
        .filter((attempt) => attempt.endedAt === null || attempt.endedAt === undefined)
      const result = { ok: true, interrupted: [], reconnected: [], orphans: [] }

      for (const attempt of attempts) {
        const node = store.getNode(projectId, attempt.nodeId)
        if (node === undefined) {
          result.orphans.push({ attemptId: attempt.attemptId, nodeId: attempt.nodeId, reason: 'missing-node' })
          await notifyFn({
            projectId,
            nodeId: attempt.nodeId,
            kind: 'gate',
            dedupeKey: `recovery:${attempt.nodeId}:missing`,
            message: `孤儿 attempt（节点不存在）：${attempt.attemptId}`,
          })
          continue
        }

        const alive = await aliveFn({
          projectId,
          nodeId: node.id,
          sessionId: typeof attempt.sessionId === 'string' ? attempt.sessionId : null,
          attemptId: attempt.attemptId,
        })
        if (alive === true) {
          result.reconnected.push({ attemptId: attempt.attemptId, nodeId: node.id })
          continue
        }

        await finishInterrupted(attempt)

        const active = node.status === 'running' || node.status === 'verifying'
        if (!active) {
          result.orphans.push({ attemptId: attempt.attemptId, nodeId: node.id, reason: `node-${node.status}` })
          await notifyFn({
            projectId,
            nodeId: node.id,
            kind: 'gate',
            dedupeKey: `recovery:${node.id}:unknown`,
            message: `孤儿 attempt（节点状态 ${node.status}）：${attempt.attemptId}`,
          })
          continue
        }

        const event = node.status === 'running' ? 'block' : 'fail'
        const blocked = await store.transition(projectId, node.id, {
          to: 'blocked',
          event,
          attemptId: attempt.attemptId,
          reason: { code: 'interrupted', message: '引擎重载/重启' },
        })
        result.interrupted.push({ attemptId: attempt.attemptId, nodeId: node.id, blocked: blocked.ok === true })
        await notifyFn({
          projectId,
          nodeId: node.id,
          kind: 'blocked',
          dedupeKey: `blocked:${node.id}:interrupted`,
          message: `节点「${isRecord(node) && typeof node.name === 'string' ? node.name : node.id}」在引擎重启时中断，等待人工恢复`,
        })

        if (autoRetryOnLoad === true) {
          const ready = await store.transition(projectId, node.id, {
            to: 'ready', event: 'unblock', expectedStatus: 'blocked',
          })
          if (ready.ok) {
            await store.transition(projectId, node.id, {
              to: 'queued', event: 'dispatch', expectedStatus: 'ready',
            })
          }
        }
      }
      // P5-06：孤儿节点对账 —— 节点停在 running/verifying，但没有任何未结束 attempt
      // （进程在 attempt 落库前死亡、或存储写入丢失）。持久化里会永远“运行中”，
      // 必须按 interrupted 收口，人工重试后才可恢复（不判 failed）。
      const liveAttemptNodeIds = new Set(attempts.map((attempt) => attempt.nodeId))
      for (const node of store.listNodes(projectId)) {
        // 只有叶子执行节点会跑 attempt；phase/project 容器的 running 是进度态，不是孤儿。
        if (node.kind !== 'task' && node.kind !== 'review') continue
        if (node.status !== 'running' && node.status !== 'verifying') continue
        if (liveAttemptNodeIds.has(node.id)) continue
        const event = node.status === 'running' ? 'block' : 'fail'
        const blocked = await store.transition(projectId, node.id, {
          to: 'blocked',
          event,
          reason: { code: 'interrupted', message: '引擎重载/重启（无在途 attempt 记录）' },
        })
        result.interrupted.push({ attemptId: null, nodeId: node.id, blocked: blocked.ok === true, orphanNode: true })
        await notifyFn({
          projectId,
          nodeId: node.id,
          kind: 'blocked',
          dedupeKey: `blocked:${node.id}:interrupted-orphan`,
          message: `节点「${typeof node.name === 'string' ? node.name : node.id}」在引擎重启时中断（无 attempt 记录），等待人工重试`,
        })
        if (autoRetryOnLoad === true) {
          const ready = await store.transition(projectId, node.id, {
            to: 'ready', event: 'unblock', expectedStatus: 'blocked',
          })
          if (ready.ok) {
            await store.transition(projectId, node.id, {
              to: 'queued', event: 'dispatch', expectedStatus: 'ready',
            })
          }
        }
      }
      return result
    },
  }
}
