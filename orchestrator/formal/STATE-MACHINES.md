# 编排台隐式状态机全景（17 台）

> 目的：把「系统在不同指令下跳转的全部逻辑」从代码里还原成可检查、可建模的状态机。
> 逐状态迁移表、触发面全集与隐藏状态明细见 `formal/analysis/` 六份文档；
> 本文件是**主目录 + 关键迁移摘要 + TLA+ 变量映射**。

## 0. 判定口径

一个东西是不是状态机，不看它有没有叫 `status` 的字段，而看它是否满足：

1. 存在至少一个持久/内存变量，其取值决定后续允许的动作集合；
2. 存在多条「读当前值 → 校验 → 写新值」的路径（指令、tick、定时器、子代理事件、恢复）；
3. 存在并发交错点（两次写之间至少一个 `await`，或两个进程/两个 handler 各自持有旧快照）。

按此口径，项目里有 **17 台**：3 台显式枚举（节点/项目/合并记录），14 台隐式（用字段组合、队列、时间戳、内存 Map 表达）。状态机的权威迁移表只有 `src/host/engine/state.js:37-71` 这一张，其余全是分散的状态。

## 1. 指令面：谁在推动状态机

| 指令面 | 数量/频率 | 入口 | 会碰到的状态机 |
| --- | --- | --- | --- |
| HTTP 路由 | 19 条 exact route | `src/host/routes.js:1686-1706` | 项目/节点/计划/变更集/审批/引擎/质量/审计 |
| `orch_*` 工具 | 19 个 | `src/host/tools.js:1223-1262` | 同上 + 计划提交、节点写、变更集 apply、重试 |
| 客户端 `/command` | 13 类 action | `src/client/120-hub.js`、`100-panel.js` | 项目/节点/计划/审批/引擎/面板 |
| 引擎 tick | 2s（单飞） | `host-engine.js:onTick` | 调度、合并队列、漂移 sweep、质量门禁、看门狗、通知 |
| 租约心跳 | 30s / 90s 过期 | `lease.js`、`governance.heartbeat` | 驱动租约、人工动作授权 |
| 漂移 sweep | 5s 节流 | `merge.sweepProject` | 验收锁/证据/节点 stale |
| 看门狗 | 20min 窗口 | `watchdog.js` | `stalled` 派生、ping、升级通知 |
| 崩溃恢复 | 启动/resume | `recovery.reconcile`、`resumeAll` | attempt/节点/项目/merge |
| 子代理事件 | 每 turn | `turn-port`、`plan-approver`、`blind-reviewer` | attempt claim、审批决策、盲评 |
| 变更传播 | changeset apply / plan 重提 | `propagation.js`、`changeset-service.js` | 节点 stale/blocked、证据失效、门禁 |
| 定时器/后台队列 | 通知限速、审批子代理、隔离 GC | `notifications.js`、`plan-approver.js`、`isolation.js` | 通知 outbox、审批 inFlight、iso 目录 |

## 2. 17 台状态机

### M1 节点生命周期（显式，11 态）

- 状态：`draft ready queued running verifying awaiting-human blocked done failed cancelled stale`（`state.js:15`，`domain.js:16`）。
- 权威迁移表：`state.js:37-71`。关键边：
  - `draft --plan-approve--> ready`；`ready --dispatch--> queued`；`queued --start--> running`；
  - `running --verify--> verifying`；`verifying --pass--> done`；`verifying --fail--> blocked`；
  - `verifying --retry--> running`（声明但无生产者）；`verifying --exhaust--> awaiting-human`；
  - `awaiting-human --human-approve--> done` / `human-reject|gate-timeout--> blocked` / `plan-reject--> cancelled`；
  - `blocked --unblock--> ready`；`blocked --give-up--> failed`；`failed --manual-retry--> ready`；
  - `done --stale/overturn--> stale|blocked`；`stale --requeue--> queued`；任何非终态 `--cancel--> cancelled`。
- 绑定键：`lastAttemptId` + `expectedStatus`（+ 声称的 `expectedVersion`，但 version 从不递增，见 §5）。
- 迟到事件：`evaluateTransition` 返回 `{ok:true, late:true}` 且不写库（`state.js:126-131`）。
- 死边/死事件：`verifying→running`(retry)、`done→blocked`(overturn)、`ready→awaiting-human`、`ready→done`(direct-done) 等 8 个事件无生产者（见分析 F §1.18）。
- TLA+：`NodeLifecycle.tla` 的 `ns/attempt/failures/corrections/passed`。

### M2 attempt 生命周期（隐式：一行 attempt 记录没有 status）

- 状态由字段组合表达：`startedAt`/`endedAt`（open/closed）、`turnStart/turnEnd`、`stopReason`、`failure.code`、`result(claim)`、`correctionRounds`、`evidence`、`cost`。
- 事件：`putAttempt(start)`（turn 投递前）、turn 结束、checks、continuation（同一 attempt 多轮）、`merge-queued`（endedAt 但节点 verifying）、`finishBlocked`、`interrupted`（recovery）。
- 隐藏态：`attemptNo`（每节点递增，无上限）、`trigger`（initial/retry/retry-new-session/resume/repair/manual）、`nodeVersion`（只记录不校验）、`parentSessionId`。
- TLA+：`NodeLifecycle` 用 `dispatching/view/failures/corrections` 抽象；`MergeQueue` 用 `merge` 状态覆盖 merge-queued 分支。

### M3 引擎运行时（隐式，纯内存）

- 状态：`engines: Map<projectId, {running, timer, ticking, dispatching: Map<nodeId, AbortController>, lastTick, driverSessionId}>`（`controller.js:104-110`）。
- 事件：start/pause/resume/stop/step/forget/dispose、`setInterval` tick、dispatch 完成。
- 无持久化 → 重启即丢；与 `project.status` 是**双真相**：一个可 `running=true` 而另一个 `paused`（见 `Node_Pause`、分析 A BUG-ENG-10）。
- 单飞：`ticking` 只防同 controller 重入；多实例/多项目共享宿主容量时无全局单飞。

### M4 重载对账 recovery（隐式）

- 输入：open attempts（`endedAt=null`）+ 当前 `running/verifying` 节点。
- 分支：`alive → reconnected`（不改节点）、`dead → attempt interrupted + 节点 blocked(interrupted)`、`orphan attempt → 只通知`、`孤儿节点 → blocked`。
- 默认 `autoRetryOnLoad=false`，不自动重试；`blocked→ready→queued` 只在开关打开时发生。
- 盲区：`queued`、`awaiting-human`、merge queued、changeset 半应用都不在对账范围（见 TLA-01/07/09）。

### M5 看门狗 stalled（派生状态，不持久）

- `stalled = (node.status=running) ∧ (now - max(attempt 活动, progressAt, checkpointAt, 文件 mtime) >= window)`；`window = node.expectedDuration || 20min`（`watchdog.js:62-97`）。
- 升级链：派生 stalled → ping 一次 → 再一个窗口仍静默 → 通知升级；**永不自动 failed**。
- 隐藏状态：进程内 `marks: Map<key, {lastActivityAt, pingedAt, escalatedAt}>`；`store.setNodeStalled` 是持久标志但只在「仍 running 且恢复活动」时清除 → 离开 running 后可能永真。

### M6 项目生命周期（显式，5 态）

- `planning / awaiting-approval / running / paused / done`（`domain.js:14`）。
- 写者：plan.submit/approve/reject、controller.start/pause/resume/stop、governance.pause(budget/breaker)、quality.maybeComplete(done/paused)、route action、changeset apply（改版本并 startEngine）。
- 无 CAS、无版本 → 六个写者 last-write-wins；`controller.resume` 还接受一个不在枚举里的 `awaiting-continue`（死分支）。
- 语义缺口：`done` 依赖 opt-in `qualityGate`；`done` 后 tick 不停、仍可 merge/sweep。

### M7 计划门禁 + 审批员（隐式，节点 + 子代理 + 决策）

- 门禁节点 `sys:plan-approval-vN` 自身是 M1 节点，但状态由 plan 服务 `putNode` 直写（`plan.js:681` done、`:781` cancelled），经常绕过迁移表。
- 审批员状态机：`idle → running(inFlight) → approve/reject/timeout`，`inFlight` 只在内存（`plan-approver.js:109-118`）。
- 决策状态机：见 M9；门禁 `awaiting-human` 是提示语义，不代表真的等人工。
- 关键缺口：`approvePlan` 的 version/hash 检查与写入非原子（TLA-04/05）。

### M8 变更集 + 树版本（显式 5 态 + 只增账本）

- changeset：`draft --submit/decide--> pending-approval --apply--> applied | --reject--> rejected`；被新版本取代 → `superseded`（`changeset.js:23`）。
- 树版本：`tree_versions` 只增（version=planVersion、hash、checksHash、snapshot、`approval` 绑定）；写入前校验 immutable，但 putTreeVersion 与节点写入不是一个事务。
- 应用序列：`status/hash 校验 → policy/decision → 写 requirements → 写 nodes/edges → 失效证据 → 新 tree version → project.planVersion → changeset=applied`（`changeset-service.js:373-721`）。
- TLA+：`ChangesetApply.tla` 的 `cs/csBase/csTo/treeRev/planV/approvedV/decision`。

### M9 决策 decision（显式 4 态）

- `active → consumed | expired | revoked`（`decision.js:18`）。
- 绑定：`subjectHash = sha256(normalizeSubject({target,treeVersion,treeHash,checksHash,nodeId,nodeVersion,planVersion}))`；`contentHash` 绑定 verdict/policy/approver/nonce/issuedAt/expiresAt/requiredApprovals/approvals。
- 校验：`verifyDecision` 检查 status/expiry/subjectHash/contentHash/self-approval/policyVersion/风险可批性/双票覆盖；`consumeDecision` 只接受 active。
- **单次消费不是 CAS**：`get → verify → consume → put` 四步之间可交错（TLA-10）；`expireDecisions` 无生产调用点。

### M10 提议 + 影响传播门禁（隐式 6 态）

- `proposal.status`：`pending / approved / rejected / expired / snoozed / superseded`（`domain.js:275`）。
- 事件：人工 approve/reject、snooze、TTL 过期（定时器未接线）、新提议 supersede、影响门禁的 block/release。
- 版本绑定：`expectedVersion` 与 `proposal.baseNodeVersion` 同源比较（自证），节点 version 又不随 status 变 → stale-view 永不触发。
- 影响传播：`propagation.execute` 直接 `{...node,...patch}`，无 policy/风险/双人复核，也不推进 planVersion/treeVersion。

### M11 合并队列 + 验收锁 + 漂移（显式多子机）

- `merges.status`：`queued → merging → applied | conflict | failed | skipped`；`started` 只存在于 effect log。
- `acceptance_locks`：done 时锁文件哈希；sweep/交叉合并发现哈希变化 → 节点 `done→stale(merged-drift)` + 证据 stale + 通知。
- 关键竞态：`processQueued` 不入项目 `serialize` 队列；`isolation.apply` 边检查边写、非幂等；`apply` 与 `transition(done)` 非原子；锁在 done/evidence 之后写。
- TLA+：`MergeQueue.tla` 的 `merge/applied/lock/main/pstatus`。

### M12 证据链（显式 4 态，2 个不可达）

- `EVIDENCE_STATUSES = valid / stale / superseded / rejected`（`evidence.js:24`）；实际只写 valid/stale，superseded/rejected 无写者。
- 内容寻址：`contentHash` + `prevHash` 链 + `envLock` + `commandHash` + `acceptance`；失效只改 `staleReason/status`，不改内容。
- 竞态：`invalidateEvidenceFor` 先 `list` 再逐条 `put`，窗口内新 append 的证据逃逸失效。

### M13 通知 outbox（隐式）

- 通知行：`createdAt/deliveredAt/ackedAt`；`dedupeKey` 唯一化；flush 限速 2/min；保留策略会淘汰 pending。
- 状态：pending → delivered → acked；`putNotification` 保留旧时间戳但覆盖文案；失败重试没有退避/上限。

### M14 预算 / 租约 / 熔断（隐式）

- 预算：`budgetUsed{attemptsBudgetCounted, attemptsRecorded, attemptsRetryCounted, tokensIn, tokensOut, activeMs, dayTokensUsed, reservedTokens}`；`reserveAttempt` 用 `mutateProject` 原子，但 `settleAttempt`/`recordResult` 是队列外读改写 → 并发丢更新。
- 租约：`{sessionId, heartbeatAt, expiresAt}`，30s 心跳 / 90s TTL；`authorize` 要求未过期且 holder 匹配。
- 熔断：`consecutiveFailures >= threshold(默认3)` → `paused(breaker)`；成功清零；计数同样有丢更新。

### M15 节点会话绑定（隐式）

- 字段：`chatSessionId / chatParentSessionId / chatSandboxPinned / activeSessionId / lastAttemptId`。
- 事件：首次 attempt 创建/复用会话、retry-new-session 清绑定、隔离路径不绑定 chat、不同 driver 并发 open 同一节点。
- 无「一个节点只有一个活跃子会话」的 CAS/锁 → 双 child/绑定覆盖（分析 E E-13）。

### M16 异常队列 / effect log（隐式）

- exception：`open → resolved`；同 node+code 只保留一条 open；`REPAIR_LIMITS` 只声明不执行；`merge-conflict` 被映射成 limit=0 的 `scope-conflict`。
- effect：`started → done | failed | skipped`；按 `(projectId,key)` 幂等；状态可回退，无租约/超时，冷恢复不查。

### M17 存储写队列（所有状态机的公共底座）

- `withWrite` 串行化单次异步写；`transition` 在队列内做迁移校验 + `expectedStatus` CAS（`store.js:1104-1124`）。
- **边界**：只保证「单次写」原子，不保证「读→判定→多写」事务；`putNode` 等写无 expectedVersion；`recomputeContainers`/部分审计绕过写队列。

## 3. 隐藏状态（不叫 status 但等效）

| 类别 | 隐藏状态 | 生效点 |
| --- | --- | --- |
| 代际/版本 | `planVersion / approvedPlanVersion / treeVersions.version / node.version / attempt.nodeVersion / merge.treeVersion` | 审批绑定、CAS、调度闸门；多处只写不验 |
| attempt 绑定 | `lastAttemptId / activeSessionId / attemptNo / turnStart/End / trigger / claim.claimedAt` | 迟到事件判定、claim 归属 |
| 队列/owner | `queued` 节点、`runtime.dispatching`、`merge.status=queued/merging`、`effect=started` | 是否还有机会被推进 |
| 时间派生 | 租约 expiresAt、watchdog stalled/quietMs、sweep 5s 节流、通知 2/min、审批 180s、decision TTL 24h | 准入与失效 |
| 内存单飞 | `ticking`、`inFlight`（watchdog/plan-approver）、`dispatching`、`queues: Map`（merge serialize） | 防重入；重启即丢 |
| 去重/幂等 | 通知 dedupeKey、effect (projectId,key)、mergeId、changeset contentHash、decision nonce、lockId | 重复执行/重放 |
| 审批票 | `decision.approvals[] / requiredApprovals / approver.kind / author.id` | 双人复核、身份分离 |
| 证据绑定 | `evidence.status/staleReason/prevHash/envLock/commandHash/acceptance` | 是否可用于进度/质量门禁 |
| 失败预算 | `failures(decideRetry counted) / corrections / consecutiveFailures / retry trigger` | 自动重试与 give-up |
| 会话/沙箱 | `chatSessionId / chatSandboxPinned / parentSessionId` | 会话复用、越界写 |

## 4. 状态机之间的耦合（写入所有权）

| 共享对象 | 写者 | 读者 | 风险 |
| --- | --- | --- | --- |
| `project.status` | plan / controller / governance / quality / changeset.apply(startEngine) | scheduler、所有动作 | 无 CAS，last-write-wins |
| `project.planVersion/approvedPlanVersion` | plan.submit/approve/reject、changeset.apply、ensureBaseline | scheduler、审批、UI | 双生产者；approve 用旧快照 |
| `node.status` | store.transition（引擎）、plan.submit（draft 覆盖）、orch_node/HTTP（直写）、propagation（stale/blocked） | scheduler、merge、quality、UI | 多写者绕过迁移表 |
| `attempt` | attempt executor、recovery、merge（证据绑定） | retry、UI、merge | 同一 attempt 可被并发收尾/迟到 claim |
| `merges.status` | merge.processQueued、attempt.applyIsolated | quality、UI、sweep | 多入口、无 CAS/owner |
| `evidence.status` | collector、invalidation、replay、changeset/merge | traceability、quality、UI | list→put 竞态 |
| `decision.status` | policy/approver/apply/audit | apply、approve、UI | 消费非 CAS |

## 5. 已知缺口（状态机层面的「表里不一」）

1. **迁移表 ↔ 真实发射点不一致**：至少 8 个事件无生产者、2 个状态无产品出口（`awaiting-human`、`failed` 靠未接线 UI 才可离开）；`done→overturn`、`verifying→retry` 是死边。
2. **显式状态机只在 `store.transition` 生效，但大量写入口直接 `putNode`**（plan/changeset/propagation/HTTP/tool），绕过迁移表与 CAS。
3. **版本键无效**：`expectedVersion` 无引擎调用点，`transitionNode` 不递增 version；所谓「三键 CAS」实际只有 `expectedStatus`。
4. **没有「孤儿/补偿」状态**：queued、merge queued、changeset 半应用、deferred 失效都没有对应恢复动作；崩溃恢复只覆盖 attempt/部分节点。
5. **状态机边界与业务边界不一致**：node 完成 ≠ plan 批准 ≠ tree 版本一致 ≠ evidence 有效 ≠ 锁有效；质量门禁只看其中一部分。
