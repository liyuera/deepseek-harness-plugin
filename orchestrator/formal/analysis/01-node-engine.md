
# 01 · 节点生命周期与执行引擎（Node Engine）——隐式状态机与漏洞分析

> 子系统范围：`src/host/engine/{state,attempt,scheduler,controller,recovery,watchdog,lease,retry,budget,governance,exceptions,claim,turn-port,checks,acceptance}.js` 与 `src/host/engine/host-engine.js` 的 tick 编排；另含与项目 5 状态、`src/host/{plan,plan-approver,store,tools,routes,quality}.js` 的交叉面。
>
> 阅读方式：`read`/`grep`/`glob` 工具通读上述文件与相关测试；未修改任何源码。
>
> 本地复核（只跑单文件与临时脚本，不跑全量 npm test）：
> - `node --test test/engine-state.test.js test/engine-governance.test.js` → 26 tests / 26 pass；
> - 临时脚本 /tmp/check-late.mjs：验证 `store.transition` 对迟到事件返回 `{ok:true, late:true, applied:false}`，而 attempt/merge/recovery 多数调用点只判 `.ok`；
> - 临时脚本 /tmp/check-race.mjs：验证 `governor` 的 `settleAttempt`/`recordResult` 并发读-改-写丢更新（期望 tokensIn=3000，实际 2000；三并发失败后 `consecutiveFailures=1`）。
>
> 引用格式：`相对路径:行号`，行号以当前工作树为准。所有漏洞条目均标注「待 TLC 验证」，表示结论来自代码路径推演 + 最小实验，需要形式化模型穷举交错才能确认/排除。

---

## 1) 状态机清单

本子系统实际包含 **9 个相互耦合的状态机**：

| 编号 | 状态机 | 状态载体 | 核心文件 |
| --- | --- | --- | --- |
| N | 节点生命周期（11 状态） | `nodes[].status` | `engine/state.js`、`engine/attempt.js` |
| A | attempt 生命周期（派生状态） | `attempts[]`（`endedAt/claim/turnStart/stopReason/failure/retention`） | `engine/attempt.js`、`store.js` |
| P | 项目生命周期（5 状态） | `projects[].status` | `engine/controller.js`、`governance.js`、`plan.js`、`engine/quality.js` |
| S | 调度/派发 | 内存 `runtime.{running,ticking,dispatching}` + `scheduler.inFlight` | `engine/scheduler.js`、`engine/controller.js` |
| L | 驱动租约 | `projects[].driverLease{heartbeatAt,expiresAt,sessionId}` | `engine/lease.js`、`engine/governance.js` |
| W | 停滞看门狗（派生） | 内存 `marks` + 持久 `nodes[].stalled` | `engine/watchdog.js` |
| B | 预算/熔断 | `projects[].budgetUsed`、`consecutiveFailures` | `engine/budget.js`、`engine/governance.js` |
| R | 重载/重启对账 | `attempts[].endedAt`、`nodes[].status` | `engine/recovery.js`、`plan.js`、`index.js` |
| M | 延迟合并子状态（接口方） | `merges[].status` + 节点 `verifying` | `engine/merge.js`（本子系统只消费） |

### 1.1 触发面全集（指令/事件 → 谁改状态）

| 触发源 | 指令/事件 | 入口代码 | 可触达的迁移 |
| --- | --- | --- | --- |
| HTTP route | `POST /api/orchestrator/engine {action:start\|pause\|resume\|stop\|step\|continue}` | `routes.js:1259-1287` → `host-engine.js:382-391` → `controller.js` | P（running↔paused）、S（计时器/单次 tick）、N（stop: running→blocked / verifying→blocked） |
| HTTP route | `POST /api/orchestrator/retry {projectId,nodeId}` | `routes.js:1128-1145` | N：blocked→ready（`event:'unblock'`） |
| HTTP route | `POST /api/orchestrator/node {action:create\|update\|delete}` | `routes.js:1290-1332` | **绕过迁移表**：`putNode` 可把 status 写成任意合法状态（终态也可，路由层未拦） |
| HTTP route | `POST /api/orchestrator/action {action:approve-plan\|reject-plan}` | `routes.js:892-948` → `plan.js` | P：awaiting-approval→running/planning；N：计划门禁 putNode、draft 节点批量→ready；批准后自动 `engineService.start` |
| HTTP route | `POST /api/orchestrator/gate {approve\|reject}` | `routes.js:1152-1177` → `engine/propagation.js` | N：awaiting-human→done/cancelled（系统门禁）、blocked→ready→stale、ready/stale→blocked |
| HTTP route | `GET /api/orchestrator/snapshot`、`/state` | `routes.js:1239-1251` | 只读（但会暴露内存态） |
| orch_* tool | `orch_plan` | `tools.js:1105-1157` → `plan.js:373-555` | **P：任意状态→awaiting-approval（无守卫）**；N：计划节点全部 putNode 成 `draft`（绕过迁移表） |
| orch_* tool | `orch_node` | `tools.js:502-554` | 绕过迁移表；只拦 `done/failed/cancelled`（`tools.js:55,523-525`） |
| orch_* tool | `orch_retry` | `tools.js:600-630` | N：blocked→ready + 关闭异常队列 |
| orch_* tool | `orch_submit_result` | `tools.js:660-686` → `store.setAttemptClaim` | **不改节点**，只写 `attempt.claim/claimedAt`（A 状态机输入） |
| orch_* tool | `orch_project {create\|update\|delete}` | `tools.js:438-496` | P：创建（planning）/删项目；settings 变更 |
| UI action | 画布「启动/暂停/停止/继续」、详情「重试」、计划卡「批准/驳回」、影响卡「批准/驳回」 | `src/client/100-panel.js:715-723,938`、`120-hub.js` | 等价于上述 HTTP route；重试按钮只在 `status==='blocked'` 时渲染（`100-panel.js:715`） |
| engine tick | 2s 定时器 / `step` 单次 | `controller.js:19,100-106,140-172` | S：`scheduler.tick()` 把 ready/stale→queued；对 applied 节点调 `dispatch→runNode`；onTick 串行做心跳/合并/sweep/质量门禁/watchdog/通知 flush（`host-engine.js:318-355`） |
| 定时器/时钟 | 租约 30s 心跳、90s 过期；turn 10min 默认超时；stall 20min | `lease.js:9-11`、`host-engine.js:319-330`、`turn-port.js:61-66,158`、`watchdog.js:16` | L：续租/过期；A：turn timeout→blocked；W：派生 stalled |
| 崩溃恢复 | 插件启动/重载：`resumeAll`、`reconcile`；容器重算；终审门禁修复 | `host-engine.js:398-429`、`recovery.js:52-162`、`index.js:81-97` | A：unfinished→interrupted；N：running/verifying→blocked（含孤儿）；P：ensureDriver+heartbeat+start→running |
| 外部会话/子代理事件 | 子会话 `agents.get(sessionId)` 存活/销毁；子 agent `status: idle\|running`；`whenIdle()`；claim 工具写入；`subagents.sendMessage` 失败/中断 | `turn-port.js:68-88,91-161`、`host-engine.js:68-76` | A：turn 完成/超时/`no-claim`/abort；N：随 attempt 结果落 blocked/done；L：驱动会话不在→driver-offline |
| 其它子系统 | merge 队列（tick 内）、影响传播、变更集 apply、质量门禁 | `merge.js:331-490`、`propagation.js:73-220`、`changeset-service.js:548-610`、`quality.js:172-231` | N：verifying→done/blocked、done/ready→stale、queued→ready→stale、blocked→ready、系统门禁 done/cancelled；P：done/paused |
| 运维/存储直改 | 直接编辑 `~/.dsh/storages/orchestrator.json`、旧版本脏数据 | 不受控 | 任意状态（TLA+ 建模时视为环境变量/初始条件） |

### 1.2 节点状态机 N（11 状态）

状态全集（`state.js:15-18`，与 `domain.js:16` 一致）：
`draft, ready, queued, running, verifying, awaiting-human, blocked, done, failed, cancelled, stale`。
终态集合 `TERMINAL_STATES={done,failed,cancelled}`（`state.js:21`，但 `done` 仍可被影响传播改 `stale`），占容量集合 `ACTIVE_STATES={queued,running,verifying}`（`state.js:24`、`scheduler.js:28`）。

迁移表（`state.js:37-71`；「**死**」表示表中存在但全仓库无发射点；「**旁路**」表示不经 `store.transition` 而由 `putNode` 直写）：

| from | 触发/命令（事件） | guard | to | 副作用/持久化写入 | 代码位置 |
| --- | --- | --- | --- | --- | --- |
| draft | `plan-approve`（**死**） | 迁移表允许 | ready | 无（批准实际走 putNode 批量 draft→ready） | `state.js:38`、`plan.js:672-680` |
| draft | `cancel`（**死**） | — | cancelled | 无 | `state.js:38` |
| draft | **旁路** `putNode` | 无状态校验（NODE_SCHEMA 只校验集合成员） | 任意 | `writeNode→rollupAncestors` | `store.js:281-299,357-368` |
| ready | `dispatch` | 项目 running、计划已批、驱动 live 且租约未过期、依赖全 done、祖先无 draft/cancelled/未决 gate、容量、scope 不冲突 | queued | 节点 status/updatedAt；容器 rollup；写 `write:seq` | `scheduler.js:145-210,232-239`、`store.js:1104-1124` |
| ready | `block` | 影响门禁未决 | blocked(gate-pending) | blockedReason | `propagation.js:132-138` |
| ready | `stale` | 上游变更 | stale | staleReason | `propagation.js:84-90`、`changeset-service.js:591-607` |
| ready | `await-human`（**死**） | — | awaiting-human | — | `state.js:43` |
| ready | `direct-done`（**死**） | — | done | — | `state.js:44` |
| ready | `cancel`（**死**） | — | cancelled | — | `state.js:46` |
| queued | `start` | attempt 入口：节点必须 queued、项目 running；`expectedStatus:'queued'` | running | `lastAttemptId=attemptId`（迟到判定锚点） | `attempt.js:99,177-183` |
| queued | `release` | 影响传播/门禁需要打断排队 | ready | 清 staleReason（由 transitionNode 统一置 null） | `propagation.js:91-96,139-148`、`changeset-service.js:591` |
| queued | `cancel`（**死**） | — | cancelled | — | `state.js:48` |
| running | `verify` | claim 合法；`expectedStatus:'running'`；迟到规则 | verifying | lastAttemptId 保持 | `attempt.js:400-406` |
| running | `block` | 会话不可用/坏输出/claim blocked/scope/readonly/abort/stop/recovery | blocked(code) | blockedReason、attempt.failure | `attempt.js:113,202-208,384-397,471-481,801-808,812-844`、`controller.js:295-303`、`recovery.js:100-107` |
| running | `direct-done`（**死**） | — | done | — | `state.js:49` |
| verifying | `pass` | checks 全过 + 无 claim mismatch + 无 acceptance tamper（+ 可选隔离回写/merge 入队成功） | done | attempt 终稿、证据、验收锁、（合并记录） | `attempt.js:497-661`、`merge.js:425-436` |
| verifying | `fail` | 越界/只读违规/checks 失败耗尽/隔离回写冲突/合并失败/stop | blocked(code) | blockedReason、attempt.failure、异常队列、通知 | `attempt.js:459-481,671-707,812-844`、`merge.js:374-423` |
| verifying | `exhaust` | continuation 轮次耗尽 | awaiting-human | attempt.failure(correction-exhausted)、通知 `awaiting:<nodeId>:correction-exhausted` | `attempt.js:671-707,785-798` |
| verifying | `retry`（**死**） | — | running | — | `state.js:53` |
| verifying | `cancel`（**死**） | — | cancelled | — | `state.js:56` |
| awaiting-human | `human-approve` | 仅系统影响门禁（`sys:gate-*`）的 `decideGate` | done | 门禁解阻：被门禁 blocked 的分支→ready→stale | `propagation.js:193-207` |
| awaiting-human | `human-reject`（**死**） | — | blocked | — | `state.js:61` |
| awaiting-human | `gate-timeout`（**死**） | — | blocked | — | `state.js:62` |
| awaiting-human | `plan-reject`（**死**；计划驳回实际是 putNode 直写 gate cancelled） | — | cancelled | — | `state.js:63`、`plan.js:779-786` |
| awaiting-human | `cancel`（**死**） | — | cancelled | — | `state.js:60` |
| blocked | `unblock` | 人工重试（HTTP/orch_retry）、runWithRetry 自动重试、recovery autoRetryOnLoad、影响门禁批准 | ready | blockedReason 清空 | `routes.js:1136-1140`、`tools.js:612-620`、`attempt.js:898-902`、`recovery.js:116-124`、`propagation.js:199` |
| blocked | `give-up` | `decideRetry` 判定 counted>=MAX_ATTEMPTS | failed | attempt 已先落 failure；节点 failed | `attempt.js:878-895`、`retry.js:82-84` |
| blocked | `cancel`（**死**） | — | cancelled | — | `state.js:66` |
| done | `stale` | 上游/影响传播、合并后漂移 sweep | stale | staleReason、证据失效 | `propagation.js:84-97`、`merge.js:87`、`changeset-service.js:606` |
| done | `overturn`（**死**） | — | blocked | — | `state.js:67` |
| stale | `requeue` | 调度器把 stale 叶子重新排队 | queued | 清 staleReason | `scheduler.js:235` |
| stale | `block` | 影响门禁未决 | blocked(gate-pending) | — | `propagation.js:132-138` |
| stale | `cancel`（**死**） | — | cancelled | — | `state.js:68` |
| failed | `manual-retry`（**死**） | — | ready | — | `state.js:69` |
| failed | `cancel`（**死**） | — | cancelled | — | `state.js:69` |
| cancelled | —（无出边） | — | — | — | `state.js:70` |

**迁移合法性判定**（`evaluateTransition`，`state.js:113-154`）：

1. 节点存在且 `status∈NODE_STATES`，否则 `invalid-transition`；
2. 目标状态合法、事件名在 `TRANSITION_EVENTS` 中；
3. **迟到优先于一切**：仅当 `from∈{running,verifying}` 且 `attemptId` 与 `node.lastAttemptId` 均非空且不等 → `{ok:true, late:true}`（**不写库、也不报错**，`state.js:123-128`）；
4. 目标=当前 → `{ok:true, noop:true}`（幂等，不写库，`state.js:129-130`）；
5. 事件在该 from 不可用 → `invalid-transition`；事件目标≠to → `invalid-transition`；
6. CAS：`expectedStatus` 与 `expectedVersion` 任一不符 → `stale-transition`（人工动作 `human:true` 时为 `stale-view`）。
7. 通过后 `store.transition` 在同一 `withWrite` 队列里做「读→校验→写」+ `NODE_SCHEMA` 归一化 + `writeNode` + 容器 rollup（`store.js:66-71,1104-1124`）。

**幂等/迟到/CAS 的既有测试语义**：`test/engine-state.test.js:255-330`（noop 不改 `updatedAt`；非法迁移不写库；late 不写节点；`expectedVersion` 不符被拒）。注意测试是**手工 putNode 改 version** 来模拟版本变化——生产引擎迁移路径从不会递增 version（见 BUG-ENG-16）。

**引擎主链路**（attempt 执行器，`attempt.js:13-24` 注释即规格）：

`queued --start--> running --claim done--> verifying --checks 全过--> done`；
`verifying --continuation 轮次耗尽--> awaiting-human`；
`running/verifying --任一步失败--> blocked(...)`；
`blocked --unblock--> ready --dispatch--> queued`（自动重试/人工重试）；
连续 4 次可重试失败 → `blocked --give-up--> failed(crash)`（`retry.js:17,82-84`、`attempt.js:878-895`）。

### 1.3 attempt 生命周期 A（派生状态，无独立 status 字段）

attempt 的「状态」由字段组合派生：`endedAt` 是否为空、`claim/claimedAt` 是否写入、`turnStart/turnEnd`、`stopReason/failure`、`retention`。主键 `${projectId}/${nodeId}/${attemptNo}`，`attemptNo = max(该节点历史 attemptNo)+1`（`attempt.js:101-103`）——注意**在写队列之外计算**。

| 派生状态 | 判定 | 可达性 | 说明 |
| --- | --- | --- | --- |
| A0 不存在 | 无行 | 初始 | — |
| A1 已开始、无 claim | `endedAt=null ∧ claim=null` | `attempt.js:237-254`（start 行落库） | turn 投递前后窗口；崩溃时成为 unfinished |
| A2 已 claim、引擎未消费 | `endedAt=null ∧ claim≠null` | `tools.js:660-686`→`store.setAttemptClaim`（`store.js:645-660`） | `claimedAt` 是 turn-port 的完成信号水位 |
| A3 验收中 | `endedAt=null ∧ node.status∈{running,verifying}` | `attempt.js:400-406` | continuation 轮次也在此态（不新增 attemptNo） |
| A4 已终结 | `endedAt≠null ∧ stopReason∈ATTEMPT_STOP_REASONS` | `finishBlocked`/done/exhaust/merge-queued/recovery | `stopReason` 枚举见 `domain.js:61-63` |
| A5 悬挂（崩溃窗口/写失败） | `endedAt=null` 但无人推进 | verify/done transition 失败早退、崩溃、`putAttempt` 结果被忽略时 | 只能被 recovery 或下次启动收口 |
| A6 摘要化 | `retention='summary'` | `store.js:553-583`（每节点仅最近 5 次完整证据） | 证据/结果被截断，回放可能失效 |

attempt 迁移事件表：

| from | 事件 | guard | to | 副作用 | 代码 |
| --- | --- | --- | --- | --- | --- |
| A0 | `putAttempt(start)` | 节点 queued→running 成功；`attemptNo` 未被其它 attemptId 占用 | A1 | 写 sessionId/trigger/nodeVersion/startedAt/cost=0 | `attempt.js:177-183,237-254`、`store.js:589-628` |
| A1 | `setAttemptClaim` | 该 session 有未结束 attempt；节点 kind∈{task,review} 或非系统 gate/human | A2 | claim/claimedAt（`Date.now()`） | `tools.js:665-677`、`store.js:645-660` |
| A2 | turn-port 观察 claim 前进 | `claimedAt > baseline` | A3 | 返回 claim，进入验收 | `turn-port.js:124-130,131-160` |
| A1/A2 | `no-claim`（子会话 running→idle 未 claim / 宽限期内未 running / whenIdle） | 见 `turn-port.js:136-157` | 抛错 | 执行器归 `no-claim`→blocked | `turn-port.js:146-157`、`attempt.js:337-346,940-945` |
| A1/A2 | turn timeout | `now-turnStart>=limit`（默认 10min，可被 project.settings.turnTimeoutMs 或 node.expectedDuration 抬高） | 抛错 timeout | →blocked(timeout) | `turn-port.js:158`、`attempt.js:323-326` |
| A1/A2 | abort/session-error | signal aborted / 子代理异常/驱动消失 | 抛错 | →blocked(user-abort/session-error) | `turn-port.js:96-105,132`、`attempt.js:337-346` |
| A3 | 验收通过且无 mergeQueue | checks/acceptance 判定 + 无越界/tamper | A4(done) | 节点 verifying→done；证据/验收锁；attempt 终稿 | `attempt.js:582-661` |
| A3 | 验收通过且 `settings.mergeQueue` | 隔离副本 + `mergeService.enqueue` 成功 | A4(merge-queued) | **attempt 先终结**，节点保持 verifying；隔离副本交给合并 worker | `attempt.js:497-549` |
| A3 | 验收失败且 continuation 未耗尽 | `correctionRounds < maxCorrectionRounds`（默认 5；审批节点为 0） | A3（新一轮 turn） | `correctionRounds+1`；不新增 attemptNo | `attempt.js:664-761`、`attempt.js:38` |
| A3 | 验收失败且轮次耗尽 | 同上取反 | A4(exhaust) + 节点 awaiting-human | 通知 `awaiting:<nodeId>:correction-exhausted` | `attempt.js:671-707,785-798` |
| A1/A2/A3 | 崩溃（进程死） | — | A5 | 无写入；重启后由 R 处理 | `recovery.js:56-58` |
| A4 | 保留策略压缩 | 同节点 attempt>5 | A6 | 结果/证据摘要化 | `store.js:570-583,619-624` |

补充：`trigger∈{initial,retry,retry-new-session,resume,repair,manual}`（`domain.js:59`）。`runWithRetry` 只用 `initial/retry/retry-new-session`；`resume/repair/manual` 在代码里没有任何写入点（死枚举）。`retry-new-session` 前会清空节点 chat 绑定（`attempt.js:908-915`），让 `sessions.openForNode` 新建会话。

### 1.4 项目状态机 P（5 状态）

状态全集：`planning, awaiting-approval, running, paused, done`（`domain.js:14`）。
隐含遗留状态：`awaiting-continue` —— controller.resume 的守卫允许它（`controller.js:263`），但它不在 `PROJECT_STATUSES` 里，任何写入都会被 `PROJECT_SCHEMA` 归一成 `planning`（`domain.js:164`），属死分支。

| from | 触发/命令 | guard | to | 副作用/持久化写入 | 代码位置 |
| --- | --- | --- | --- | --- | --- |
| （无） | `orch_project create` / HTTP project create | 无 | planning | `openProject`（status 缺省→planning） | `tools.js:487-495`、`routes.js:809-834`、`store.js:343-355` |
| **任意** | `orch_plan` / 任何 submitPlan 调用 | **只有计划校验，没有项目状态守卫** | awaiting-approval | planVersion+1、approvedPlanVersion=null、写全部计划节点为 draft、取消旧门禁、写 changeset/treeVersion、写新门禁 awaiting-human、证据失效 | `plan.js:373-555`（写入点 433-445、门禁 484-516、状态 519-524） |
| awaiting-approval | 人工/agent `approvePlan` | status=awaiting-approval ∧ expectedVersion==planVersion ∧ 树 hash 未变 ∧ 策略非 reject、非 escalate（或双人复核） | running | gate done、所有非系统 draft 节点→ready（putNode）、计划审批记录、changeset applied、treeVersion approval 绑定、决策 | `plan.js:557-734` |
| awaiting-approval | 人工/agent `rejectPlan` | 同上（expectedVersion 一致） | planning | gate cancelled、changeset rejected、reject 决策 | `plan.js:736-807` |
| running | controller.pause | 授权通过 | paused(paused) | 停计时器（内存） | `controller.js:242-255` |
| running | controller.stop | 授权通过 | paused(stopped) | abort 在途、节点 blocked(stopped)、孤儿 running/verifying 收口 | `controller.js:279-325` |
| running | governor.reserveAttempt 预算不足 | 显式配置 token/attempts 超限 | paused(budget-exhausted) | 节点状态不动（不 failed） | `governance.js:61-90`（pause 34-39） |
| running | governor.recordResult 连续失败达阈值 | `consecutiveFailures>=threshold`（默认 3，可 settings.breaker 覆盖） | paused(breaker) | 通知 outbox | `governance.js:111-136`、`budget.js:137-148` |
| running | 质量门禁失败 | `settings.qualityGate===true` ∧ 完成条件成立 ∧ 报告有 gate 不过 | paused(quality-gate-failed) | 审计、通知、statusReason.report | `quality.js:172-231` |
| running | 质量门禁通过 | 同上且 report.ok | done | 审计、通知 | `quality.js:189-210` |
| paused / awaiting-continue / running | controller.resume/continue | 授权；status∈{paused,awaiting-continue,running} | running | 先 reconcile，再启计时器 + tick | `controller.js:257-276` |
| 任意 | HTTP project delete / orch_project delete | 无 | （删除） | `forgetProject`（内存）→`deleteProject` | `routes.js:786-796`、`tools.js:466-476`、`store.js:413-465` |

关键观察：
- **P 没有 CAS**：所有项目状态写入都是 `updateProject(projectId,{status})` 的整对象 last-write-wins（`store.js:325-341`），`mutateProject` 只被预算 reserve 使用（`governance.js:73-77`）。审批的 `expectedVersion` 比较发生在读取之后、写入之前，不是原子 CAS（`plan.js:560-562,715-719`）。
- **P 的「引擎运行」有两份真相**：`runtime.running`（内存，只由 controller 维护，`controller.js:84-91`）与 `project.status`。governor/quality 暂停项目时不改 `runtime.running`（BUG-ENG-10）。
- 「start 成功」不校验 `approvedPlanVersion`：controller.start 只要求 status=running（`controller.js:230`）；未批准时 start 返回 ok 但每 tick 被 gateOf 拦（`scheduler.js:252-258`），路由映射的 `not-ready`（`routes.js:1282`）永远不会出现。

### 1.5 调度/派发状态机 S

- 状态：`idle --tick--> ticking --plan--> dispatching(subset of nodeId) --runNode settle--> idle`。
- 单飞实现是**双份**的：controller 的 `runtime.ticking`（`controller.js:140-172`）与 scheduler 的闭包 `inFlight`（`scheduler.js:220-246`）。宿主每 tick 都 `createScheduler(...)` 新建实例（`host-engine.js:213-220`），因此 scheduler 的 `inFlight` **永远为 false**，真正生效的只有 controller 内存标志。
- 派发流程：`planTick` 只输出候选（纯函数，`scheduler.js:145-210`）→ `scheduler.tick` 对每条候选做 `ready/stale --dispatch/requeue--> queued` CAS（`scheduler.js:232-239`）→ controller 只对**本次 `applied` 成功**的节点调 `dispatch`（`controller.js:149-154`）→ `runtime.dispatching` 去重（`controller.js:122-137`）。
- 门禁：项目 running、approvedPlanVersion>0、driver.live=true、租约未过期（`scheduler.js:252-258`）；容量 `min(settings.maxWorkers(默认3,≤100), host maxActiveSubagents-2)`，active=**叶子**的 `queued+running+verifying`（`scheduler.js:160-162,260-269`）；依赖边 `depends/consumes/verifies` 目标必须 done；祖先链无 draft/cancelled、gate 祖先必须 done；写范围保守重叠即串行（`scheduler.js:101-131,271-295`）。
- 内存态 `runtime.{running,timer,dispatching,lastTick,driverSessionId}`（`controller.js:87`）不持久化；崩溃/重载全部丢失，靠 R 与持久状态重建。

### 1.6 驱动租约 L

| from | 事件 | guard | to | 代码 |
| --- | --- | --- | --- | --- |
| 无 | `heartbeat(sessionId)` | 项目存在、sessionId 非空 | 有效（expiresAt=now+90s） | `governance.js:43-49`、`lease.js:20-28` |
| 有效 | controller onTick 心跳 | `now-lastBeat>=30_000` 且 lease.sessionId 仍 live | 续期（有效期刷新 90s） | `host-engine.js:319-330`、`lease.js:37-39` |
| 有效 | `now>=expiresAt` | — | 过期（`leaseValid=false`） | `lease.js:46-49` |
| 任意 | `authorize({projectId,sessionId})` | sessionId 非空 = holder∧未过期 | `{ok:true}` / `not-driver(expired)` | `governance.js:52-56`、`lease.js:57-63` |
| 任意（HTTP/服务层） | `engineService.start/pause/...` | **先 `ensureDriver+heartbeat` 再 `authorize`** | 租约被调用方/新驱动接管后立即通过 | `host-engine.js:362-380` |

- 心跳由 engine tick 自动续（只要有 live driver），所以「租约过期」实际只在驱动会话被销毁后出现；租约不是「用户活跃度」租约，也不是互斥锁（BUG-ENG-15）。
- 调度门禁用的是 `driver.live && expiresAt>now`（`scheduler.js:255-256`），而授权门禁用的是 holder 相等（`lease.js:57-63`）——两套语义。

### 1.7 停滞看门狗 W（派生状态）

- 输入：attempt.startedAt/turnStart/turnEnd/updatedAt、显式 progress/checkpoint、工作区文件 mtime，取最大值作为 lastActivityAt（`watchdog.js:27-41`）。
- 窗口：`node.expectedDuration` 优先，否则 20min（`watchdog.js:50-54,16`）；只对 `status==='running'` 派生（`watchdog.js:73-80`）。
- 每个 `projectId/nodeId/attemptId` 的 marks：`{lastActivityAt,pingedAt,escalatedAt}`（内存，`watchdog.js:112-116`）：
  `未停滞 --observed--> 停滞(首次:mark stalled=true+ping,pingedAt=now) --> 再一个窗口无活动:notify+escalatedAt --> 期间活动前进:重置 pinged/escalated`。
- 持久副作用只有 `nodes[].stalled`（`store.setNodeStalled`→`writeNode`→容器 rollup，`store.js:631-639`）。**任何情况下不 failed**（规格，`watchdog.js:3-9`）。

### 1.8 预算/熔断 B

- `budgetUsed` 8 个计数器（`domain.js:54-57`）：reserve 增 `attemptsBudgetCounted` 与 `reservedTokens`（`budget.js:90-101`）；settle 增 `attemptsRecorded/tokensIn/tokensOut/activeMs/dayTokensUsed` 并释放 `reservedTokens`（`budget.js:110-134`）。
- token/dayTokens 上限只对显式配置生效（`budget.js:36-39,69-82`，P7 注释）；attempts 默认 200、activeHours 24。
- 熔断：`consecutiveFailures` 项目级计数，成功清零、失败 +1，达阈值 → `paused(breaker)`（`governance.js:111-136`）。
- 两种系统暂停都**不 failed 节点**（规格：墙钟/token/费用只暂停等决策）。

### 1.9 重载/重启对账 R

| 输入事实 | 判定 | 动作 | 代码 |
| --- | --- | --- | --- |
| unfinished attempt（`endedAt==null`）且 `sessionAlive=true` | 重连监控 | 不改进程/节点；attempt 保持 A5 | `recovery.js:74-83` |
| unfinished attempt 且 session 已死 | 上一进程在途 | attempt 写 `endedAt/stopReason:'interrupted'/failure`；节点 running→blocked(block)、verifying→blocked(fail)；通知 | `recovery.js:36-43,85-125` |
| attempt 的节点不存在 / 节点不在执行态 | 孤儿 attempt | attempt 仍标 interrupted，节点不动，门禁通知 `recovery:<node>:missing\|unknown` | `recovery.js:60-72,86-98` |
| 叶子 running/verifying 但没有任何 unfinished attempt | 孤儿节点 | blocked(interrupted)（不 failed），通知；可选 autoRetry：blocked→ready→queued | `recovery.js:127-160` |
| `autoRetryOnLoad=true` | 自动恢复 | blocked→ready→queued（与调度器可能竞争） | `recovery.js:116-125` |
| 插件启动 | 终审门禁 `sys:plan-final-review-*` 停在 running | putNode 直写 blocked（进程内服务，重启无人收尾） | `index.js:86-92` |
| 插件启动 | 容器状态历史脏数据 | `recomputeContainers` 按子树重算 project/phase | `store.js:1136-1146`、`index.js:81-85` |
| 插件启动 | running+已批准项目 | ensureDriver→heartbeat→reconcile→controller.start | `host-engine.js:398-429` |

**R 的隐含假设**：`sessionAlive`（宿主实现为 `agents.get(sessionId)!==undefined`，`host-engine.js:76,153`）能区分「上一进程的遗留会话」与「本进程仍在跑 turn 的会话」。后者若为 true 则一律「重连」，但代码**没有重连动作**——只是跳过，不重新挂 claim 轮询（BUG-ENG-07）。

---

## 2) 隐藏状态

「不叫 status 但等效状态」的清单。TLA+ 建模时必须显式变量化，否则会漏掉交错。

| # | 隐藏状态 | 载体/类型 | 如何派生语义 | 读点 | 写点 |
| --- | --- | --- | --- | --- | --- |
| H01 | attempt 活跃性 | `attempts[].endedAt===null` | 活跃 = 有未结束 attempt | `turn-port.js:92`、`recovery.js:56-58`、`host-engine.js:164-166,307-309` | `attempt.js:254`（null）、`attempt.js:637-646,817-827`+recovery 写值 |
| H02 | claim 水位 | `attempt.claimedAt`（ms 时间戳） | turn 完成的唯一信号；`>baseline` 才算新一轮 | `turn-port.js:123-129` | `store.setAttemptClaim`（Date.now） |
| H03 | 节点→attempt 绑定 | `node.lastAttemptId` | 迟到事件判定锚点；只在 running/verifying 生效 | `state.js:123-128` | `transitionNode`（传 attemptId 时） |
| H04 | 节点→会话绑定 | `node.activeSessionId` | 当前/最近执行会话 | 面板、`abortNode` 间接 | `attempt.js:210`；`store.js:538-546` |
| H05 | 节点对话绑定三元组 | `chatSessionId/chatParentSessionId/chatSandboxPinned` | 会话复用条件（parent==driver 才复用）；隔离 attempt 不绑定 | `sessions.js:8,496-510` | `attempt.js:218-226`、`store.js:518-532`；工具/路由剥离 |
| H06 | 节点规格版本 | `node.version` | 规格 CAS 的版本键；**状态迁移不递增** | `state.js:142`、`proposals.js:111-113`、`evidence-replay.js:51-52` | `propagation.js:64`（spec 变更 +1）、`changeset-service.js:217,548` |
| H07 | 节点冻结状态 | `freezeState∈{none,pending,frozen}`+frozenVersion | 契约变更传播用；调度器不检查 | `domain.js:245-246`、security/metrics | `propagation.js:65-68` |
| H08 | 停滞标志 | `node.stalled:boolean` | running 健康标志；持久化后**离开 running 不清除** | UI/`dx.js:93-106` | `watchdog.js:150,168`→`store.setNodeStalled` |
| H09 | 阻塞/失效原因 | `node.blockedReason/staleReason` | 失败语义（code 决定异常分类/重试策略）；离开 blocked/stale 自动清空 | UI、`exceptions.exceptionClassOf` | `state.js:166-173` |
| H10 | 等待文案 | `node.waitFor/lastFail/attempts:string` | UI 强提醒/门禁状态；系统门禁语义（`waitFor=proposalId`） | `propagation.js:177-180`、client | `plan.js`、`propagation.js`、merge 等 putNode |
| H11 | 计划版本对 | `project.planVersion` vs `approvedPlanVersion` | 调度门禁只看 approved>0，不比较两者 | `scheduler.js:254` | `plan.js:520-523,715-719,797` |
| H12 | 项目运行真相 | `runtime.running`（内存）vs `project.status` | 两份状态可发散（系统暂停不改内存） | `controller.js:208`（snapshot）、`controller.js:232`（start already 判断） | `controller.start/pause/resume/stop/dispose` |
| H13 | 派发单飞集 | `runtime.dispatching:Map<nodeId,{controller,startedAt}>` | 同节点不重复 runNode；进程内有效 | `controller.js:122-137,210,288` | 同上 |
| H14 | tick 单飞 | `runtime.ticking:boolean`、`scheduler.inFlight`（死） | 并发 tick 跳过 | `controller.js:142`、`scheduler.js:226` | 同上 |
| H15 | 计时器句柄 | `runtime.timer`（Node Timeout，不持久） | 是否周期性 tick | `controller.js:100-106` | `startTimer/stopTimer` |
| H16 | 看门狗 marks | 内存 Map（pingedAt/escalatedAt/lastActivityAt） | 三阶段升级状态 | `watchdog.js:112-116,164-203` | 同上；崩溃全丢 |
| H17 | 合并 sweep 节流 | 内存 Map `mergeSweepAt` | 5s 内不重复 sweep | `host-engine.js:119-120,339-347` | 同上；进程死重置 |
| H18 | 预算预留 | `budgetUsed.reservedTokens` | 在途 attempt 的 token 预留；宿主恒传 0 | `budget.js:78`、`budget.js:131` | `governance.js:61-90,93-106` |
| H19 | 熔断计数 | `project.consecutiveFailures` | 项目级连续失败；与节点无关 | `governance.js:114-120` | `governance.js:117-118` |
| H20 | 暂停原因 | `project.statusReason{code,message,at,by,report?}` | 区分 paused/stopped/budget/breaker/quality；`resume` 置 null | UI、审计 | `controller.js:252,266,321-323`、`governance.js:34-39`、`quality.js:190-214` |
| H21 | 计划审批累计 | `project.planApprovals[]` | 审批历史（最近 20 条），带 subjectHash/decisionId/approvers | 版本/审计路由 | `plan.js:702-713` |
| H22 | 规划会话 | `project.plannerSessionId/plannerSandboxPinned` | 通知 followup 的收件人 | `host-engine.js:95-105` | `project-agent.js` |
| H23 | 合并记录状态 | `merges[].status∈{queued,merging,applied,failed,conflict,skipped}` | 节点 verifying 的「外部子状态」：merge 队列成员资格 | `merge.js:341-345`、`quality.js:142` | `merge.js`（另一子系统） |
| H24 | 验收锁 | `acceptance_locks`（node→内容哈希/文件清单） | done 的跨节点漂移基线 | `merge.js:lockAcceptance`、`traceability` | merge/attempt done 路径 |
| H25 | 证据绑定 | `evidence[].nodeVersion/treeVersion/contentHash` | 规格/树变更后证据失效（traceability 计算） | `traceability.js:90-100`、`evidence-replay.js:51-52` | `evidence-collector.js:137`（用 attempt 启动时的 stale node 快照！） |
| H26 | 通知去重键 | `notifications.dedupeKey`（每项目唯一） | 「同一原因只提醒一次」的去重集合 = 事件已发生标记 | `store.js:1033-1064`、`notifications.js` | 各写入方 |
| H27 | 异常队列开项 | `exceptions[].status='open'` 按 `node+code` 唯一 | 节点「在异常队列」的布尔等价位 | UI/metrics | `exceptions.js:61-89,92-106`；`tools.retry` 关闭 |
| H28 | 副作用幂等键 | `effects[].key`（`merge:<proj>:<node>:<attemptId>`） | 合并/外部副作用是否已执行（at-most-once 标记） | `effects.js`、`merge.js:366` | merge 子系统 |
| H29 | 会话注册表 | `agents.get(sessionId)` 是否存在、`childAgent.status∈idle/running` | 「会话 live」「turn 是否在跑」的外部真相 | `turn-port.js:68-88`、`host-engine.js:68-76` | 宿主（另一子系统） |
| H30 | 存储写序号 | `meta['write:seq']`（观测用） | 外部订阅者判断变化的单调计数器 | `store.js:198-205` | 每次写 +1（失败忽略） |

---

## 3) 并发与异步交错点

JavaScript 单线程保证「单条语句原子」，但以下每个 `await` 前后都是可交错窗口；TLA+ 建模时把每个 await 边界当作一个可抢占点。**「时序假设」列是代码隐含假设**，最后一列是违反后的后果（编号对应 §5 漏洞）。

| # | 交错点 | 窗口（await 前/后） | 代码隐含的时序假设 | 后果 |
| --- | --- | --- | --- | --- |
| C01 | controller.tickNow 计划与派发 | `await scheduler.tick()` 之后、`dispatch` 之前可被 pause/stop/系统暂停插入 | 计划产生时 project 仍 running、节点仍 queued | runNode 早退，节点永远 queued（BUG-ENG-04） |
| C02 | pause/stop 与在途 tick | `pause()` 只置 `runtime.running=false`，不取消正在 await 的 tick | tick 完成后不会再派发 | 实际会继续派发（tick 不检查 running） |
| C03 | stop 与 attempt 收尾 | stop abort→await abortFn→读节点→transition；另侧 attempt 也在 finishBlocked | 双方串行、失败方可放弃 | 双方都写 blocked；attempt 行可能悬挂（BUG-ENG-19 相关） |
| C04 | 自动重试 requeue 与 scheduler tick | `blocked→ready` 与 `ready→queued` 是两次独立写；两次 await 之间可插入 tick | 没有第三方同时消费 ready | tick 抢先 → runWithRetry 的 CAS 失败早退，dispatch 因 dispatching 已占位被跳过 → 永久 queued（BUG-ENG-04） |
| C05 | governor.settleAttempt 读改写 | `getProject()` 与 `updateProject(patch)` 不在同一队列 | 期间无其它 budgetUsed 写者 | 并发 settle 丢更新（实测 tokensIn 3000→2000，BUG-ENG-03） |
| C06 | governor.recordResult 读改写 | 同上 | 期间无其它 consecutiveFailures 写者 | 并发失败只记 1 次，熔断不触发（实测，BUG-ENG-03） |
| C07 | reserve 与 settle 交错 | reserve 在 `mutateProject` 队列内；settle 的读在队列外 | settle 读到的 base 不落后于并发 reserve | settle 覆盖 reserve 的 attemptsBudgetCounted → 预算计数倒退 |
| C08 | 多项目容量 | 每项目独立 `slots=min(maxWorkers,hostCap-2)`；controller 每项目独立 runtime | 宿主并发上限按项目隔离 | N 个项目总并发可达 N×(cap-2)，超宿主 maxActiveSubagents |
| C09 | 多 controller/多进程 | host-engine 每插件 fiber 一份；scheduler 实例每次新建 | 同一 store 只有一个 host engine 在跑 | 双份 controller：同节点可能双 dispatch；attemptNo 计算冲突（BUG-ENG-18） |
| C10 | recovery 与在途 runNode | start/resume 先 reconcile 再 tick；但系统暂停后 timer 仍在跑时 resume 会对在途 attempt reconcile | 同进程 unfinished attempt 一定是上个进程遗留 | 若 session 暂时不可见（agent 未注册）会把真正的在途 attempt 标 interrupted，节点 blocked，而 turn 仍在继续（后果由后续 transition 失败收口） |
| C11 | 崩溃窗口：attempt start 前后 | 节点 running 已落库、attempt 未落库 | 崩溃后靠孤儿节点 sweep | 已覆盖（recovery.js:127-160），但 attempt 记录丢失 |
| C12 | 崩溃窗口：done 前后 | verifying→done 先写节点，再写证据/验收锁/attempt 终稿 | done 之后进程继续 | done 节点无证据或 attempt 悬挂；质量门禁覆盖率掉 → paused |
| C13 | 崩溃窗口：claim 后、verify 前 | attempt 已 claim（A2），节点仍 running | 重启后 alive 则「重连」会继续 | 不继续：无人推进 verify（BUG-ENG-07） |
| C14 | 崩溃窗口：deferred merge | attempt 已终结 stopReason=completed，节点 verifying，merge 行 queued；隔离副本仍在磁盘 | 重启后 merge 会继续处理 | recovery 先把节点 blocked(interrupted)，merge 随后 skipped + discard → 已验收工作丢失（BUG-ENG-08） |
| C15 | claim 与 attempt 代际 | claim 工具只按 session 找「最新未结束 attempt」 | 同一 session 的旧 turn 不会再写 claim | 旧 turn 的迟到 claim 被记到同会话新 attempt；continuation 轮次 claim 串轮（BUG-ENG-06） |
| C16 | late 事件的消费 | `store.transition` 对 late 返回 ok:true | 调用方区分 applied/late | verify/done/merge/recovery 只判 ok → 把迟到当成功（BUG-ENG-02） |
| C17 | 计划重提与在途 attempt | submitPlan 连续 await 写 N 个节点；attempt 同时在跑 turn | 重提交只发生在项目未运行 | running/done 节点被写回 draft、项目转 awaiting-approval，在途 attempt 的 verify/done 全部 invalid-transition（BUG-ENG-01） |
| C18 | 项目状态双写者 | controller 改 status 与 runtime；governor/quality 只改 status | 两处一致 | `engine.running=true` 而项目 paused；`start` 返回 already 但不 tick（BUG-ENG-10） |
| C19 | 审批 TOCTOU | approvePlan 读 project.status/planVersion 后 await 多个 store 写，最后才 updateProject | 期间没有第二个审批/重提交 | 双审批重复追加 planApprovals、双决策、最后写者覆盖；重提交后旧审批把旧版本写成 running（BUG-ENG-11） |
| C20 | watchdog 与 attempt 结束 | watchdog 的 loadState 只在 tick 时快照 running 节点 | 节点在两次 tick 之间离开 running 后无需清理 | stalled 永不清（BUG-ENG-13）；verifying/无 attempt 的 running 失明（BUG-ENG-07） |
| C21 | deleteProject 与在途 runNode | forgetProject abort 后 deleteProject 删表；runNode 可能仍 await sendTurn/checks | abort 在下一个轮询点生效 | 删除后 runNode 的写全部 storage-failed；工作区文件可能已写 |
| C22 | dispose 与在途写入 | dispose 只 abort 不 await | store 关闭前在途写完 | 插件卸载时写失败/半写 |

---

## 4) 隐含不变量（应成立的安全性/活性）

来源：源码注释（`state.js:4-11`、`attempt.js:13-24`、`scheduler.js:4-19`、`controller.js:1-15`、`recovery.js:1-12`、`watchdog.js:1-9`）、测试断言（见每条引用）、README/DETAIL 验收描述。全部写成可翻译成 TLA+ 的谓词（`[]` 为 always，`<>` 为 eventually，变量名见 §6）。

| ID | 不变量（自然语言） | TLA+ 谓词草案 | 依据 | 现状 |
| --- | --- | --- | --- | --- |
| INV-01 | 状态只经迁移表变化 | `[]((status'≠status) ⇒ ∃e∈Events: Transition(status,e)=status')` | `state.js:4-8`、`DETAIL.md:121` | **违反**（BUG-ENG-01/17：plan/orch_node/HTTP 直写） |
| INV-02 | 终态吸收（仅 done 可被 stale/overturn） | `[](s∈{failed,cancelled} ⇒ []s'=s) ∧ [](s=done ⇒ s'∈{done,stale,blocked})` | `state.js:20-21,67-70` | 形式成立（但 failed→ready 事件不可达） |
| INV-03 | 同一节点最多一个活跃 attempt | `[](∀n: Cardinality({a∈attempts: a.node=n ∧ a.endedAt=null}) ≤ 1)` | attempt 三绑定注释、`getActiveAttemptBySession` | 单进程靠 `dispatching` 成立；多实例/多 controller 可破 |
| INV-04 | 节点 running/verifying ⇒ 存在活跃 attempt 或以 merge 队列为外部子状态 | `[](node.status∈{running,verifying} ⇒ ∃a: a.node=node ∧ (a.endedAt=null ∨ mergeQueued(node)))` | `attempt.js:22-24`、`attempt.js:497-549` | **可被违反**（BUG-ENG-07/08 窗口；running 无 attempt） |
| INV-05 | 迟到的 attempt 事件不改节点 | `[](LateEvent(a,n) ⇒ status'=status)` | `state.js:123-128`、`test/engine-state.test.js:276-290` | 成立（但调用方误把 late 当成功：BUG-ENG-02） |
| INV-06 | 重复对账幂等、不回写 | `[](ReconcileAgain ⇒ state'=state)` | `recovery.js:9`、`test/engine-recovery.test.js:179-205` | 成立（attempt 已终结则跳过） |
| INV-07 | 容量上限：活跃叶子 ≤ slots | `[]((#{n∈leaves: status∈{queued,running,verifying}}) ≤ slots)` | `scheduler.js:15,160-162,260-269`、`test/engine-scheduler.test.js:137-175` | 单项目成立；多项目合计可超宿主上限（BUG-ENG-18） |
| INV-08 | 写范围互斥：并发执行节点 scope 两两不重叠 | `[](∀n1≠n2: Concurrent(n1)∧Concurrent(n2)∧scope≠∅ ⇒ ¬Overlap(scope1,scope2))` | `scheduler.js:16-18,101-131,182-195`、`attempt.js:415-481` | 对调度集合成立；**旁路写入口（orch_node 改 scope/status）可破** |
| INV-09 | 项目 paused ⇒ 不开始新 attempt | `[](project.status=paused ⇒ ¬(∃a: a开始事件))` | controller 注释、`scheduler.js:252-258` | 调度成立；已派发未 start 的 runNode 可越过（BUG-ENG-04） |
| INV-10 | 项目 done ⇒ 所有 task 叶子 done ∧ 无活跃节点 ∧ 无待合并 | `[](project.status=done ⇒ (∀l∈taskLeaves: l.status=done) ∧ ¬∃active ∧ pendingMerges=∅)` | `quality.js:134-145,172-193`、README:42 | 成立；但只覆盖 task 叶子（gate/human 可未决） |
| INV-11 | 预算预留守恒 | `[]reservedTokens = Σ_{in-flight attempt} reserve(a) ∧ ≥0` | `budget.js:78,90-101,131`、`test/engine-governance.test.js:101-142,171-189` | 宿主编排恒传 estimate=0 ⇒ 退化为 0（BUG-ENG-09） |
| INV-12 | 预算计数单调 | `[](tokensIn'≥tokensIn ∧ activeMs'≥activeMs ∧ attemptsRecorded'∈{attemptsRecorded,attemptsRecorded+1})` | 预算语义 | **违反**（并发 settle 丢更新，BUG-ENG-03） |
| INV-13 | 熔断：连续失败达阈值 ⇒ 项目暂停 | `[](consecutiveFailures≥threshold ⇒ project.status=paused)` | `governance.js:111-136`、`test/engine-governance.test.js:191-214` | **违反**（并发 recordResult 丢计数，BUG-ENG-03） |
| INV-14 | 租约授权：控制面动作来自未过期 holder | `[](Accepted(ControlAction(s)) ⇒ lease.holder=s ∧ now<lease.expiresAt)` | `lease.js:57-63`、`routes.js:1259-1287`、`governance.js:52-56`、`test/engine-lease-renewal.test.js:90-118` | **服务层被绕过**（withDriver 先续租，BUG-ENG-15） |
| INV-15 | 节点 stalled 只在 running 上为真 | `[](node.stalled ⇒ node.status=running)` | `watchdog.js:3-9,73-80`、`state.js:10` | **违反**（离开 running 不清除，BUG-ENG-13） |
| INV-16 | awaiting-human 有出口（活性） | `[](node.status=awaiting-human ⇒ <>(status∈{done,cancelled,blocked}))` | `state.js:58-64`、UI 文案「处理后才继续」 | **违反**（任务节点无命令出口，BUG-ENG-05） |
| INV-17 | 无 claim 的 turn 终将被发现（活性） | `[](a∈Active ∧ childAgent.status=idle ⇒ <>(a.endedAt≠null))` | `turn-port.js:10-13,136-157` | 成立（no-claim/timeout 保底，但有误判窗口） |
| INV-18 | 崩溃后不判 failed、只 interrupted/blocked | `[](Crash ⇒ []node.status≠failed)` | `recovery.js:1-12`、`test/engine-recovery.test.js:136-163` | 成立（除非重试预算耗尽 give-up） |
| INV-19 | 重启后 running 项目自动恢复且中途任务重新派发 | `[](Restart ∧ project.status=running ⇒ <>∃attempt)` | README:135 | **违反**（recovery 只 blocked 等人工；`autoRetryOnLoad` 默认 false，`host-engine.js:150-155`） |
| INV-20 | 每次 attempt 的规格版本必须等于节点当前版本 | `[](a结束时 a.nodeVersion=node.version)` | `attempt.js:243`（记录）但无校验 | **违反/未实现**（BUG-ENG-16） |
| INV-21 | 已 claim 的 attempt 必有后继推进（活性） | `[](a.claim≠null ∧ a.endedAt=null ⇒ <>(a.endedAt≠null ∨ 节点状态推进))` | turn-port 完成信号语义 | 崩溃后 alive 重连不推进（BUG-ENG-07） |
| INV-22 | 项目状态机无非法迁移（审批/重提交/暂停一致） | `[]PTransition ∈ ProjectTable` | 无显式表；由各处守卫拼成 | **违反**（submitPlan 无守卫，BUG-ENG-01；并发审批 TOCTOU，BUG-ENG-11） |


## 5) 可疑漏洞

> 每条含：严重度（S1 致命 / S2 高 / S3 中 / S4 低）、代码位置、触发前置、交错轨迹、后果、与真实代码对应。**全部标注「待 TLC 验证」**。

### [BUG-ENG-01] S1 · 计划重提绕过节点状态机：running/done 节点被直写回 draft，在途 attempt 与工作区写入失去验收归属 【待 TLC 验证】

- 位置：`src/host/plan.js:373-555`（入口无项目状态守卫；节点直写 439-446）、`src/host/domain.js:477-510`（`normalizePlanNode` 恒 `status:'draft'`）、`src/host/tools.js:1105-1112`（`orch_plan` 无守卫）、`src/host/engine/state.js:37-71`（迁移表里没有 `*→draft`）。
- 前置：项目 `running`（甚至 `done`）且已有在途 attempt；任一 agent 在项目工作区调用 `orch_plan`（模型完全可调用；工具白名单里 `orch_*` 对规划/普通会话默认放行）。
- 交错：`submitPlan` 校验后（不查 project.status）→ 依次 `putNode({...node,status:'draft'})`（439-442）→ 项目 `status='awaiting-approval',approvedPlanVersion=null`（519-524）。与此同时节点会话里的 attempt 仍在跑：它会在 turn 结束后对节点做 `running→verifying`——此时节点已是 draft，`transitionTarget('draft','verify')=null` → `invalid-transition`，runner 直接 `return fail`（`attempt.js:400-406`），attempt 行停留 active（`endedAt=null`）；worker 的写入若在共享工作区（`isolateWorktrees` 默认关闭，agent 用 `orch_project create` 创建的项目 settings={}）已直接落盘，却没有任何验收/证据归属。
- 后果：①节点状态机被外部写入口绕过（INV-01 破）；②在途 attempt 变成悬挂 A5，恢复对账只会把 attempt 标 interrupted/孤儿通知；③已落盘改动无 done/证据，后续同一 scope 的节点会把它当「外部改动」归到 foreign/unclaimed；④`approvedPlanVersion=null` 使调度立即停摆，但 controller 计时器/在途 turn 不停止。计划修订本应「先暂停/等空闲」，代码没有任何互锁。
- 实证依据：`normalizePlanNode` 恒 draft + `submitPlan` 无 status 检查 + `attempt.js:406` 直接 fail。
- TLC 应能给出：SubmitPlan 动作只要求节点集合合法、不要求 `project.status∈{planning,awaiting-approval,paused}`，与 AttemptVerify 交错后出现 `node.status'=draft ∧ attempt.endedAt=null`。

### [BUG-ENG-02] S2 · late=true 被当作成功：verify/done/merge/recovery 只判 .ok 【待 TLC 验证】

- 位置：`state.js:123-128`（late 返回 `{ok:true,late:true}`）与消费方：`attempt.js:400-406`（verifying）、`attempt.js:582-588`（done）、`merge.js:425-436`（done）、`recovery.js:100-107,136-142`（blocked.ok===true 计入结果）。
- 前置：同一节点出现「旧 attempt 仍在推进 + 节点 `lastAttemptId` 已换成新 attempt」。可达路径：stop 把 running 节点置 blocked(stopped)（旧 attempt 只被 abort，不等待收尾）→ 人工重试/自动重试把节点 ready→queued→新 attempt running（`lastAttemptId=新`）→ 旧 attempt 的收尾代码（`finishBlocked`/`verify`）这时才执行；或双 controller 实例（插件重载窗口）各跑一个 attempt。
- 交错：旧 attempt 调 `transition(to:'verifying',attemptId:old)` → 节点 `lastAttemptId=new` → `evaluateTransition` 命中 late → `{ok:true,applied:false}` → `attempt.js:406` 判 `if(!verifying.ok)` 为假，继续 `runChecks`；若 checks 过，则 `transition(to:'done',attemptId:old)` 同样 late→`ok:true`，旧 attempt 返回 `{ok:true,status:'done'}`，写证据/验收锁/attempt 终稿（`attempt.js:589-661`），**节点实际仍在新 attempt 的 running/verifying**。实测 /tmp/check-late.mjs：lateVerify/lateDone 均 `{ok:true,applied:false,late:true}`。
- 后果：①旧 attempt 的 done 假成功：证据/验收锁把「节点未 done」的产物登记为 done 证据；②旧 attempt 可触发隔离回写 `isolationService.apply`（`attempt.js:551-581`）覆盖主工作区，与新 attempt 的写入竞争（跨 attempt 写写竞争）；③recovery 会把「未真正 blocked 的节点」报告为已收口，掩盖真状态。
- 修复方向（供 TLA+ 建模参考）：区分 `applied:true` 与 `late/noop`，所有写后动作都要求 `applied===true`。

### [BUG-ENG-03] S2 · governor 的预算/熔断读-改-写丢更新（并发 settle 少记、并发失败不熔断） 【待 TLC 验证】

- 位置：`src/host/engine/governance.js:93-106`（settle：`getProject` 在队列外 → `updateProject` 整对象覆盖）、`governance.js:111-136`（recordResult 同型）；对照 `governance.js:61-90`（reserve 用 `mutateProject` 队列内读改写）、`store.js:305-323,325-341`。
- 前置：同一项目两个节点并行结束（`runNode` 的 finally 并发调用 settle/recordResult；多项目时更多）。
- 交错：A、B 都先 `getProject()` 读到 `used=0`；A 的 `updateProject({budgetUsed:usedA})` 入队写 1000；B 的 `updateProject({budgetUsed:usedB})` 以 base=0 覆盖成 2000 → 1000 丢失。recordResult 同理：A/B 都读到 0，都写 1。
- 后果：token/activeMs 预算长期少记 → 项目超支运行；`consecutiveFailures` 并发下永远到不了阈值 → 熔断失效。实测 /tmp/check-race.mjs：两次并发 settle 期望 `tokensIn=3000/tokensOut=300/activeMs=12`，实际 `2000/200/7`；三次并发 recordResult 后 `consecutiveFailures=1`、项目仍 running。
- 注：`attemptsRecorded` 也会因丢更新少记；`reserveAttempt`（mutateProject）与 settle（updateProject）交错时同样会互相覆盖。

### [BUG-ENG-04] S2 · queued 节点可永久卡死并占满调度容量 【待 TLC 验证】

- 位置：`controller.js:149-154`（只派发本 tick `applied` 的节点）、`scheduler.js:163-167`（候选只有 ready/stale）、`host-engine.js:223-228`（runNode 在 `project-not-running` / 预算不足时直接返回，不把节点退回）、`controller.js:279-325`（stop 只收口 running/verifying，不收口 queued）、`attempt.js:898-906`（runWithRetry 的两次 requeue 写）。
- 前置：tick 把节点 ready→queued 之后、runNode 真正开始时项目被暂停（用户 pause、governor 预算/熔断、quality 暂停），或 runWithRetry 的 requeue 与下一 tick 的 `ready→queued` CAS 竞争。
- 交错 A（暂停窗口）：`scheduler.tick` 返回 applied=[n] → controller 同步 `dispatch` 把 n 加入 dispatching → runNode 异步开始 → `governor.reserveAttempt` 触发预算不足把项目 paused，或用户 pause → `executor.run` 首行 `project.status!=='running'` → `fail('project-not-running')` → 节点留在 queued。此后任何 tick：`planTick` 的候选不含 queued，controller 也不会再派发非 applied 节点 → 永久 queued。
- 交错 B（requeue 竞争）：runWithRetry 失败后 `blocked→ready`（899-902）→ 此时 tick 的 scheduler 抢先 `ready→queued` 并 applied → controller `dispatch` 因 `runtime.dispatching` 仍含该 nodeId 而返回 false（`controller.js:125`）→ runWithRetry 自己的 `ready→queued` CAS 失败 → 提前返回（`attempt.js:903-906`）→ 节点 queued 无人派发。
- 后果：queued 占 `ACTIVE_STATUSES` 容量（`scheduler.js:28,160`），数量累积后 `free=0`，整个项目停摆；`stop`/`pause`/`resume` 都不修复 queued；UI 显示「排队中」但永不执行（INV-09/16 相关活性破）。

### [BUG-ENG-05] S2 · awaiting-human 是任务节点的吸收态（无任何命令出口） 【待 TLC 验证】

- 位置：`state.js:58-64`（出边事件 human-approve/human-reject/gate-timeout/plan-reject 全仓库仅 `propagation.js:206` 对系统门禁发射 human-approve）；`attempt.js:671-707`（任务节点 continuation 耗尽→awaiting-human）；`routes.js:1128-1145` 与 `tools.js:600-630`（重试只接受 `blocked`）；`src/client/100-panel.js:715-723`（重试按钮只在 blocked 渲染）、`100-panel.js:807-808`（文案却承诺「处理后才继续」）。
- 前置：`settings.checks` / 节点 `checks` 持续不过，continuation 5 轮耗尽；或验收 tamper/claim mismatch 反复出现。
- 交错：不依赖并发——只要到达 `verifying→awaiting-human`，就再无合法入边：`store.transition(awaiting-human, 任意事件)` 要么无目标（state.js:58-64）要么事件从未被发射。人工只能在「计划重提」时把节点覆盖回 draft（这会触发 BUG-ENG-01 的另一半风险），或删除项目。
- 后果：活性破（INV-16）：节点永久待人工，不占调度容量但阻塞依赖它的下游（`dependencyIssue`：目标状态非 done 且非 blocked/failed/cancelled → `dependency-not-done`，`scheduler.js:271-281`），整个下游波次永久不派发；质量门禁 `completionReady` 也会因 leaves-not-done 永不完成。
- 备注：系统计划门禁/影响门禁的 awaiting-human 有出口（审批 route/decideGate），与本条无关；本条是**普通 task 节点**。

### [BUG-ENG-06] S2 · claim 无 turn 代际关联：迟到/重复 claim 会绑定到同会话的新 attempt 【待 TLC 验证】

- 位置：`tools.js:660-686`（按 `sessionId` 找最新未结束 attempt）、`store.js:121-128,645-660`（`getActiveAttemptBySession` + `setAttemptClaim` 只按 session）、`turn-port.js:92-94,123-130`（baseline 只比较 `claimedAt` 水位）、`attempt.js:908-915`（同一 session 跨 attempt 复用，只清 chat 绑定不换 sessionId）。
- 前置：continuable 会话复用（默认路径）；模型在一轮 turn 内 **claim 之后继续调用工具/再次 `orch_submit_result`**（真实 agent 常见），或旧 turn 在引擎已判完/已开新 attempt 后仍存活并写 claim。
- 交错 1（同 attempt continuation 串轮）：第 N 轮 continuation 已读取到 claim 水位 t0；第 N 轮模型在 t1 又写一次 claim（或重复调用）→ 引擎第 N+1 轮 `sendTurn` 立即看到 `claimedAt=t1>baseline` → 把**上一轮的 claim** 当作本轮结果，跳过真正的修复轮。
- 交错 2（跨 attempt）：attempt#1 在 claim 后进入 verifying/失败重试序列；attempt#2 同 session 启动；旧 turn 迟到的 `orch_submit_result` 命中 `getActiveAttemptBySession` 返回的 attempt#2 → attempt#2 的 `sendTurn` 立刻以旧 claim 返回 → 未消费新 turn 就做验收/落 done（若 claims 恰好 pass）。
- 后果：验收对象与被验收的 turn 脱钩（声称的修复并未发生），可能把未执行的工作记成 done；继续轮次被吞（INV-17 的对应假设破）。代码无 turnId/nonce 关联——prompt 里的 DATA-nonce 只做数据隔离，未进 claim 通道（`prompt.js:22-93`）。

### [BUG-ENG-07] S2 · 对账盲区：已 claim/已 verifying 的 attempt 重连后不推进；watchdog 对 verifying 与「running 但无 attempt」失明 【待 TLC 验证】

- 位置：`recovery.js:74-83`（alive→`reconnected`，仅 `continue`，不做任何推进）、`recovery.js:127-141`（孤儿节点收口只覆盖 running/verifying 且**没有** unfinished attempt 的节点——有 attempt 时走 74-83 分支不处理）、`watchdog.js:73-80`（`activity===null ⇒ stalled=false`；`status!=running` 直接不监控）、`host-engine.js:157-171`（attempt 可以 undefined）、`attempt.js:400-406,582-588`（transition 失败早退，不写 attempt 终态）。
- 前置：进程在「claim 已写入（A2）」或「verifying 已进入、checks/证据未完成（A3）」时崩溃；重启后子会话 agent 仍然 live（DSH 冷恢复会重建会话，`agents.get` 可能返回对象；或崩溃其实是插件热重载而宿主会话活着）。
- 交错：reconcile → attempt.endedAt=null + sessionAlive=true → `reconnected.push` 后 `continue`。节点仍是 running/verifying（孤儿 sweep 因 `liveAttemptNodeIds` 含该节点而跳过，`recovery.js:130-135`）。没有任何组件重新挂 claim 轮询、重跑 checks 或推进状态；watchdog 对 verifying 不监控；对 running+attempt 存在但 attempt 时间戳陈旧 → 只 ping/升级通知（永不 failed、也不推进）。
- 后果：节点永久 running/verifying（活性破 INV-04/21），占容量、阻塞下游、项目永不完成；与 BUG-ENG-08 叠加时更糟（merge 记录仍在 queued，但节点已被别的路径收口）。同类：attempt 早退路径（`attempt.js:406,588`）留下 A5 悬挂 attempt，重启后同样可能被误判 interrupted。

### [BUG-ENG-08] S2 · deferred merge 崩溃窗口：attempt 已 completed、节点 verifying；重启后节点被 blocked、merge 被 skipped，已验收工作丢失 【待 TLC 验证】

- 位置：`attempt.js:497-549`（mergeQueue：先写 attempt 终稿 `endedAt/stopReason:'completed'`，节点保持 verifying，隔离副本留给 merge worker）、`recovery.js:127-160`（重启把无 unfinished attempt 的 verifying 节点 blocked(interrupted)）、`merge.js:346-364`（`node.status!=='verifying'` → merge 标 skipped 并 discard 隔离副本）。
- 前置：项目 `settings.mergeQueue=true`（客户端默认与 `isolateWorktrees` 联动开启，README:77），attempt 验收通过入队后、merge worker 处理前进程崩溃/重启。
- 交错：attempt#1 通过 checks → enqueue 成功 → attempt 行 `endedAt=now,stopReason='completed'` → 进程崩溃。重启：resumeAll → reconcile → 节点 verifying 无 unfinished attempt → 被当作孤儿节点 blocked(interrupted)（`recovery.js:136-141`）→ 下一 tick `mergeService.processQueued` 看到 `node.status='blocked'` → `status='skipped'` + `discard()`（`merge.js:360-364`）。隔离副本（已验收通过的全部产物）被删除。
- 后果：已通过验收的完整工作丢失，节点 blocked，用户需人工重跑整轮；证据/attempt 记录仍说 completed，造成「证据说成功、节点说失败、合并说 skipped」三方不一致（审计/质量指标污染）。若 merge 在 `apply` 半途崩溃，还可能留下部分回写的半成品（`merging` 行重启后被重试，覆盖语义依赖 `isolationService.apply` 幂等性——本子系统未验证）。

### [BUG-ENG-09] S2 · 预算 token 预留形同虚设 + settle 只在 runNode 末尾：并发可超支，attempts 计数口径是 dispatch 【待 TLC 验证】

- 位置：`host-engine.js:226`（`governor.reserveAttempt({projectId, estimateTokens:0})`）、`host-engine.js:252-259`（runWithRetry 整体结束后才 settle，`reservedTokens:0`）、`budget.js:78,90-101,110-134`、`governance.js:93-106`。
- 前置：显式配置 `settings.budget.tokens` / `dayTokens`；多节点并行（maxWorkers 默认 3+）；长 turn（默认 10min，可到 1h）。
- 交错：tick 派发 3 个节点 → 3 个 runNode 并发 reserve（各 estimate=0，`reservedTokens` 恒 0）→ 三个 turn 各消耗 2M token 同时进行 → 期间预算检查永远看到旧 `tokensIn/tokensOut`（未 settle）→ 全部放行；结束 settle 时才累计（若并发 settle 还会丢更新，BUG-ENG-03）。另外 `attemptsBudgetCounted` 每 runNode +1，而一次 runNode 内部 `runWithRetry` 可跑 ≤4 个 attempt（`host-engine.js:234-240`），所以 attempts 预算计数 = 派发次数 ≠ attempt 次数；`attemptsRecorded` 也只 +1（`settleBudget` 的 `recorded` 布尔）。
- 后果：token/dayTokens 硬上限可被并发 N 倍突破（INV-11 破）；预算面板 attempts 口径与 attempt 列表/重试策略口径不一致，审计对不上。

### [BUG-ENG-10] S2 · 项目「引擎在跑」双真相：runtime.running 与 project.status 可发散；系统暂停后 snapshot 仍报 running，start 返回 already 但不恢复计时器/对账 【待 TLC 验证】

- 位置：`controller.js:84-91`（runtime 内存态）、`controller.js:208-211`（snapshot 用 runtime.running）、`controller.js:230-232`（start：`runtime.running` → already:true，**不 reconcile**）、`governance.js:34-39,61-90,123-127`（系统暂停只写 project.status）、`quality.js:190-214`（同）、`host-engine.js:318-330`（onTick 仍会心跳/合并/质量门禁）。
- 前置：任何系统原因暂停（预算/熔断/质量门禁），或插件重载后 `runtime` 清空但项目 status 仍 running。
- 交错：governor 预算不足 → `updateProject(status:'paused')`；controller 的 `runtime.running` 仍 true、timer 仍在跑（系统暂停没停 timer）→ `GET /snapshot` 报 `engine.running=true,project.status=paused`；UI 依据 engine.running 展示运行中。用户再点「启动引擎」→ `controller.start` 因 `runtime.running===true` 直接返回 already，跳过 reconcile（在途 attempt/孤儿节点不收口），且不重新 tick。
- 后果：状态机观测面不一致（审计/UI 误判）；系统暂停期间的 in-flight attempt 没人收口；恢复路径依赖用户点「继续」而不是「启动」，行为因入口不同而异。

### [BUG-ENG-11] S3 · 项目状态机无 CAS：审批/暂停/继续/系统暂停全部 last-write-wins，双审批可重复追加决策 【待 TLC 验证】

- 位置：`store.js:325-341`（updateProject 无条件覆盖）、`plan.js:557-734`（approvePlan：读 status/planVersion → 一连串 await 写 → 最后 updateProject running）、`plan.js:736-807`（rejectPlan 同型）、`controller.js:242-276,279-325`、`routes.js:892-948`（人工审批）与 `plan-approver.js:407-471`（agent 审批）可并发。
- 前置：审批员子代理自动审批（`orch_plan` 内同步等待）与人工在 UI 同时点批准；或审批期间用户暂停/系统预算暂停。
- 交错：两个 approvePlan 都读到 `status=awaiting-approval,planVersion=1` → 都通过守卫 → 各自 putNode gate done / 节点 ready / 追加 planApprovals（`plan.js:702-713`）→ 最后写者把项目置 running。第二个审批的 `expectedVersion` 比较在写入前早已过期，无法拦截。
- 后果：重复审批记录/重复 decision（审计计数虚高，`maxAuditRejectRate` 等指标漂移）；审批与暂停竞态可出现「用户刚暂停，审批把它拉回 running」；`planVersion` 与 gate 节点状态可能来自不同版本（重提交后旧审批覆盖），与 BUG-ENG-01 叠加。

### [BUG-ENG-12] S3 · turn 错误分类丢失：driver-offline / no-active-attempt / capacity 被归成 session-error，自动重试 4 次后 failed(crash) 【待 TLC 验证】

- 位置：`turn-port.js:93,101`（抛 `no-active-attempt`/`driver-offline`）、`attempt.js:940-945`（`classifyTurnError` 只映射 timeout/no-claim，其余一律 `session-error`）、`retry.js:26-44`（`driver-offline` 分类为 manual、`session-error` 为 auto+consumesAttempt）。
- 前置：驱动会话在执行中被关闭/替换（用户关会话、插件重载）；或 attempt 行恰好缺失/已被对账终结（`getActiveAttemptBySession` undefined）。
- 交错：sendTurn 抛 driver-offline → 执行器 `classifyTurnError` → session-error → `finishBlocked` → `decideRetry` 判 auto → `retry` 同会话再跑 3 次（每次立即 driver-offline）→ counted=4 → `give-up` → failed(crash)。期间预算/熔断计数被消耗（recordResult 记失败）。
- 后果：本应「等人工/等驱动恢复」的失败被升级成节点 failed（规格 §8.5 的 manual 语义被绕过）；4 次即时重试无退避（`backoffMs` 恒 0），日志/通知噪音；预算 attempts 被烧。

### [BUG-ENG-13] S3 · 停滞标志泄漏：node.stalled 只在「仍然 running 且恢复活动」时清除，离开 running 后永久为 true 【待 TLC 验证】

- 位置：`watchdog.js:143-153,206`（`!verdict.stalled` 才 mark false；marks 清理只删内存，不写 store）、`host-engine.js:157-171`（loadState 只收 status=running 的节点；离开 running 的节点下一 tick 不在 items 里）、`watchdog.js:73-80`（非 running 直接返回 stalled:false，但 markFn 不会被调）、`store.js:631-639`（setNodeStalled 只被上面调用）、`src/shared/dx.js:93-106`、`src/client/100-panel.js:1733-1744,2061-2070`（UI 用它计数/红点）。
- 前置：节点先被派生 stalled=true（20min 或 expectedDuration 无活动），随后 turn 结束／被 stop／被 recovery 收口 → 节点离开 running。
- 交错：tick t1：stalled=true 写库；t2：节点 done/blocked；watchdog 的 items 不含它 → 不调用 markFn(false) → 库内 stalled=true；之后节点即使重新 running→done 也不会清（只有「再次被判停滞又恢复」时才清）。
- 后果：INV-15 破；UI 长期把 done/blocked 节点标「停滞」并计入统计（画布横幅/项目卡），运维误判；`node.stalled` 的 writeNode 还会触发容器 rollup，把 done 节点的 updatedAt/容器状态扰动的副作用放大。

### [BUG-ENG-14] S3 · 人工重试不重置/不计崩溃预算的说法与实现不符（第 4 次失败即 give-up） 【待 TLC 验证】

- 位置：`retry.js:63-90`（counted 统计**全部历史** `consumesAttempt` 失败，忽略 `attempt.trigger`）、`recovery.js:8`（注释：「人工重试不计 maxAttempts」）、`tools.js:600-630` / `routes.js:1128-1145`（人工重试只做 blocked→ready，不带任何预算重置标记）、`attempt.js:867`（重试 attempt 的 trigger 只有 `retry`/`retry-new-session`/`initial`）。
- 前置：节点已有 3 次 auto 失败（blocked）→ 人工修复后重试 → 再失败一次。
- 交错：人工 retry 不增加任何「计时清零」字段；runWithRetry 读 listAttempts，counted=4 → `action:'failed'` → give-up failed(crash)。
- 后果：与规格/注释承诺不符：人工重试后没有新的 4 次预算，只有「再失败一次即 failed」；「手动重试不计入 maxAttempts」的防误杀设计没有代码承载（无 `trigger==='manual'` 的过滤）。若产品语义是「预算跨人工干预累计」，则注释/规格需改；无论哪种，是文档与实现的不变量冲突。

### [BUG-ENG-15] S3 · 驱动租约不是授权边界：withDriver 先续租再 authorize，任何同 cwd 的 live 会话都能夺租并控制引擎 【待 TLC 验证】

- 位置：`host-engine.js:362-380`（withDriver：`caller live && driverFitsProject` → 直接 heartbeat(caller) → 再调 controller（其内部 authorize 检查的是**刚被续租给自己**的 lease））、`host-engine.js:84-88`（`driverFitsProject` 只比较 session.header.cwd）、`routes.js:1259-1287`（engine 路由用 `globalProject`，不限定调用者 workspace）、`test/engine-lease-renewal.test.js:108-114`（测试明确记录：非 holder 走 engineService.pause 也会成功）。
- 前置：同一工作区有两个 live 会话（多窗口、agent 会话、规划会话）；或任意会话可调 `/engine` 路由（orchestrator 是全局面）。
- 交错：会话 B 调 `engineService.pause({projectId,sessionId:B})` → withDriver 判 B live 且 cwd 匹配 → `heartbeat(B)` 把 lease 改成 B → `controller.pause` 的 `authorize({sessionId:B})` 通过 → 项目被暂停；真正的 driver A 下次动作时 lease 已易主（但 A 仍可通过同样方式夺回）。
- 后果：INV-14 在服务层不成立：租约只防「驱动会话被销毁/过期后的陈旧动作」，不防同工作区并发控制；审计上「谁暂停的」可能记成 B（by:human）；与 BUG-ENG-10 的暂停语义叠加。

### [BUG-ENG-16] S3 · 「三键 CAS」的 version 键在引擎迁移路径上失效；attempt.nodeVersion 只记录不校验 【待 TLC 验证】

- 位置：`state.js:6-8,141-151`（宣称 expectedVersion 三键 CAS）、`state.js:166-173`（transitionNode 不递增 version）、`store.js:1104-1124`（transition 不 bump version）、`attempt.js:243`（attempt.nodeVersion 记录）、`attempt.js:92-768`（全文无 `expectedVersion`/nodeVersion 校验）、`test/engine-state.test.js:316-330`（只有手工 putNode 才能制造 version 变化）。
- 前置：任何引擎迁移（start/verify/pass/block/...）都只带 `expectedStatus+attemptId`；version 只有 proposal/changeset 传播会 +1（`propagation.js:64`、`changeset-service.js:217,548`）。
- 交错：attempt 在跑（nodeVersion=v1），期间某 proposal 被批准 → 传播把节点 version 提到 v2 并可能改 scope/checks（`propagation.js:56-70`）→ attempt 仍用启动时的旧 node 快照做验收（`attempt.js:97` 只读一次）、done transition 不校验版本 → 用旧规格判 done；证据 collector 用旧 node 快照写 `evidence.nodeVersion=v1`（`attempt.js:592-603` + `evidence-collector.js:137`），事后 traceability 判其 stale（`traceability.js:90-100`）。
- 后果：INV-20 破；三键 CAS 名不副实（version 键对引擎恒等于当前值，永远命中）；规格变更期间在途 attempt 的验收/证据归属错误；TLA+ 若照抄注释会错误建模一个不存在的版本并发保护。

### [BUG-ENG-17] S3 · 普通写入口绕过迁移表：orch_node / HTTP node 可把节点写成 queued/running/verifying/awaiting-human/stale 【待 TLC 验证】

- 位置：`tools.js:502-554`（只拦 `done/failed/cancelled`；`ENGINE_TERMINAL_STATUSES` 见 `tools.js:55`）、`routes.js:1290-1332`（HTTP node update 连终态都没拦）、`store.js:357-368`→`NODE_SCHEMA`（`domain.js:190-272` 只校验状态集合成员）、`domain.js:25-43`（`HOST_MANAGED_FIELDS` 只剥 chat/activeSessionId/lastAttemptId，不剥 status）。
- 前置：任意 agent 在自己工作区的项目里调 `orch_node update {status:'running'}`（或被提示注入/误用）；HTTP 路由同理（客户端/第三方通道）。
- 交错：agent 把 blocked 节点直写 running/queued/awaiting-human → 调度器看到 running（占容量、needs verify 完成）或被 attempt 认作 pending 状态 → `run()` 只接受 queued（`attempt.js:99`），若写成 queued 则可被 dispatch（scheduler 只写 ready/stale→queued，但该节点已 queued，不会被再次调度——若它不在 dispatching 中则永远没人跑，并入 BUG-ENG-04）；写成 running 则永久占容量且无 attempt（BUG-ENG-07 的盲区）；写成 awaiting-human 则吸收态（BUG-ENG-05）。
- 后果：INV-01 从「命令面」被破坏；状态机分析的可达状态集必须把该旁路算进去，否则 TLA+ 会漏掉大量非法组合；同时也是逃逸「终态只能引擎写」防护的边界（终态在 orch_node 被拦，但 HTTP node 路由没拦——两入口不一致）。

### [BUG-ENG-18] S3 · 调度单飞在宿主装配下失效；容量按项目独立计算可超宿主上限；宿主 cap≤2 时永久 0 槽 【待 TLC 验证】

- 位置：`host-engine.js:213-220`（每 tick 新建 scheduler，`inFlight` 永远 false）、`scheduler.js:220-246`（单飞逻辑）、`controller.js:140-172`（真正单飞是 controller 内存标志）、`scheduler.js:260-269`（slots=min(maxWorkers, hostCap-2)，按项目）、`host-engine.js:205-212`（capacityOf 读宿主 volatile 配置）、`controller.js:82-91`（runtime 按 projectId 隔离）。
- 前置：多项目同时运行（文档明确支持「多个项目各自独立引擎并发」README:137-138）；或宿主 `maxActiveSubagents` 配成 1/2。
- 交错：N 个项目各自 tick → 每个都按 `min(maxWorkers,cap-2)` 算 free，互不知情 → 总活跃子代理 N×(cap-2) 可能远超宿主 cap；宿主 maxActiveSubagents=2 时 `slots=0`，所有项目 `free=0` → 永远不派发且无任何错误提示（引擎显示 running、快照 summary.free=0）。
- 后果：资源不变量（INV-07）在多项目维度破；单飞形同虚设（如果存在第二个 controller 实例，同 tick 可并发进入 plan）；cap 较小时项目静默停摆（S4 级配置雷，但根因是容量语义）。

### [BUG-ENG-19] S4 · 完成/恢复语义与文档不一致：项目 done 依赖 opt-in 质量门禁；README 声称重启后中途任务会重新派发 【待 TLC 验证】

- 位置：`quality.js:172-193`（`settings.qualityGate!==true` 直接 `action:'none'`；项目 done 仅此一处）、`tools.js:487-495`（agent 创建项目 settings 默认 `{}`，不含 qualityGate）、`src/client/120-hub.js:93-95`（UI 创建默认 qualityGate=true）、`recovery.js:23,116-125` + `host-engine.js:150-155`（`autoRetryOnLoad` 默认 false 且宿主不传）、README:135（「重启后…停在中途的任务会重新派发」）、README:42（「全部任务完成 → 质量门禁评估 → 项目完成」）。
- 前置：项目经 `orch_project create`（agent 路线）创建，或升级前旧项目 settings 无 qualityGate；进程重启时有在途任务。
- 交错：全部叶子 done → `qualityGate.maybeComplete` 直接返回 `action:'none'` → 项目永远 running（引擎空转）；重启：recovery 把 interrupted 节点置 blocked，`autoRetryOnLoad=false` → 不重新排队，需人工逐个重试（README 的「重新派发」只在 `autoRetryOnLoad=true` 时成立，而宿主从未开启）。
- 后果：活性/文档不变量（INV-19）冲突；用户按 README 预期「重启自动续跑」，实际必须手点每个节点重试；agent 创建的项目可能永远显示「运行中」。

### [BUG-ENG-20] S4 · 死迁移/死失败码/死枚举堆积，状态机文档与真实可达图不一致 【待 TLC 验证】

- 位置：`state.js:37-71` 中 **11 个事件**全仓库无发射点：`plan-approve, await-human, direct-done, human-reject, gate-timeout, plan-reject, retry(verifying→running), overturn, manual-retry, cancel(除计划门禁 putNode 外), awaiting-human 的 cancel`；`domain.js:59-60` 的 `resume/repair/manual` trigger 无写入点；`retry.js:37-43` 的 `driver-offline/capacity/not-queued` 策略无产出点；`routes.js:1282` 的 `not-ready` 映射不会出现；`controller.js:263` 的 `awaiting-continue` 不在状态集。
- 前置：无（静态事实）。
- 交错：无；影响是分析/验证对象。
- 后果：若 TLA+ 直接按 `TRANSITION_TABLE` 建模会**高估**可达状态（引入不存在的人工出口，从而误判 INV-16/INV-02 成立）；必须区分「表事件」与「真实发射点」两套集合（本文 §1.2 已标注「死」）。

---

## 6) TLA+ 建模建议

建议模块 `NodeEngine.tla`（与本子系统同名），外加 `NodeEngineRefined.tla` 用于放「读-改-写不原子」的细粒度变体。不要照抄注释——按本文 §1/§2 的真实可达集建模。

### 6.1 变量

```tla
CONSTANTS Nodes, Projects, Sessions, Workers,
          MaxAttempts, MaxCorrectionRounds, Capacity, LeaseTTL, StallWindow

VARIABLES
  now,                                  (* 逻辑时钟（tick 递增；不用墙钟） *)
  projectStatus, planVersion, approvedPlanVersion,
  nodeStatus,                           (* [Nodes -> Status] *)
  nodeVersion, lastAttemptId, nodeStalled, blockedCode, staleCode,
  attempts,                             (* 集合，记录 {id,node,no,phase,claim,claimedAt,nodeVersion,session} *)
  sessions,                             (* [Sessions -> {live, status}] *)
  driverLease,                          (* [holder, expiresAt] 或 None *)
  budget, breaker,                      (* 计数器元组 *)
  runtimeRunning, ticking, dispatching, (* 内存态（Crash 时重置） *)
  timerOn, schedQueued,                 (* 本次 tick 的 applied 集合 *)
  wdMarks,                              (* [node]->{pingedAt,escalatedAt,lastActivityAt} *)
  merges,                               (* [node -> {status}] *)
  crashed
```

建模要点：
- 时间只用一个单调 `now` 变量 + `Tick` 动作推进（一次性把「2s tick/30s 心跳/90s 租约/10min turn/20min stall」映射成相对 tick 数常量），避免真实时间导致无限状态。
- `attempts` 用「每个 node 至多 MaxAttempts+1 条的注入式 id」+ 对称化简；`dispatching` 用 `SUBSET Nodes`。
- `Crash`＝把所有「内存状态」变量重置（`timerOn=FALSE, dispatching={}, ticking=FALSE, wdMarks={}, schedQueued={}`、`runtimeRunning=FALSE`），持久变量不变；`Restart`＝`Crash` 后自动 `Reconcile`（或把 Reconcile 建模成重启后的第一条动作）。
- 把 BUG-ENG-03/06 的「非原子读改写」显式拆成两个动作：`SettleRead`（读快照入局部寄存器）与 `SettleWrite`（用寄存器覆盖）；TLC 会自然找到两个 settle 交错的轨迹。

### 6.2 动作名

- 计划/审批：`SubmitPlan`（故意**不**加项目状态守卫的「缺陷变体」+ 加守卫的「修正变体」两个版本）、`ApprovePlan`、`RejectPlan`、`AgentApprovePlan`、`ApprovePlanTOCTOU`（读→写之间插入 `Pause`/`SubmitPlan`）。
- 控制面：`StartEngine`、`PauseEngine`、`StopEngine`、`ResumeEngine`、`StepTick`、`SystemPause(reason)`、`Dispose`。
- 调度：`Tick`、`Plan`、`ApplyQueue(n)`、`Dispatch(n)`、`ScopeConflictSkip(n)`、`CapacitySkip(n)`。
- attempt：`AttemptStart(n)`、`EnsureSession`、`SendTurn`、`ClaimWrite(a)`、`TurnReturn(a,claim)`、`TurnTimeout(a)`、`TurnNoClaim(a)`、`TurnAbort(a)`、`EnterVerifying`、`RunChecks`、`AcceptancePass`、`AcceptanceFail`、`ContinuationRound`、`Exhaust`、`AttemptFinish(reason)`。
- 失败/重试：`BlockNode(code)`、`DecideRetry`、`Requeue`、`GiveUp`、`ManualRetry`、`LateEventDrop`、`LateEventMisused`（缺陷变体，模拟只判 ok 的消费方）。
- 外部：`MergeDequeue`、`MergeApply`、`MergeConflict`、`MergeSkip`、`PropagationStale`、`PropagationRelease`、`GateBlock`、`GateDecide`、`RawNodeWrite(status)`（orch_node/HTTP 旁路）。
- 看门狗/租约：`WatchdogTick`、`MarkStalled`、`Ping`、`Escalate`、`ClearStalled`、`Heartbeat(holder)`、`ExpireLease`、`Authorize`、`TakeoverLease`。
- 预算/质量：`Reserve`、`SettleRead`、`SettleWrite`、`RecordFail`、`ResetFail`、`TripBreaker`、`QualityPass`、`QualityFail`。
- 崩溃：`Crash`、`Restart`、`ReconcileAlive`、`ReconcileDead`、`ReconcileOrphanAttempt`、`ReconcileOrphanNode`、`AutoRetryOnLoad`。

### 6.3 关键 Invariant / 活性属性

安全性（`[]`）：
- `TypeOK`：状态/阶段/计数器取值域（含 `attempt.endedAt` 的 None 表示）。
- `TransitionFromTable`：INV-01；跑「修正变体」应在 `RawNodeWrite` 关闭时成立，打开时给出 BUG-ENG-01/17 轨迹。
- `SingleActiveAttempt`（INV-03）、`RunningHasAttemptOrMerge`（INV-04）。
- `LateNoEffect`（INV-05）＋变体 `LateMisusedAsSuccess`（预期反例＝BUG-ENG-02）。
- `CapacityBound`（INV-07，先单项目，再加 `Projects=2` 的 `GlobalCapacityBound`）。
- `ScopeSerial`（INV-08）。
- `PausedNoNewAttempt`（INV-09）、`PausedNoDispatch`。
- `DoneSoundness`（INV-10：done∧无 stale 证据/合并），`DoneHasFinalAttempt`。
- `BudgetMonotone`（INV-12）＋`ReservedSound`（INV-11）——用细粒度 SettleRead/Write 变体应产生 BUG-ENG-03 反例。
- `BreakerSound`（INV-13，同上）。
- `LeaseAuthority`（INV-14，修正变体：ControllerAction 前必须 `holder=caller ∧ now<expiresAt` 且不允许 withDriver 先续租；缺陷变体保留 BUG-ENG-15）。
- `StalledOnlyRunning`（INV-15）。
- `ClaimTaggedToTurn`（BUG-ENG-06 的新不变量：claim 必须携带与当前 turn 匹配的 turnId/attemptId，且写入时 attempt.endedAt=null 且该 attempt 是发送该 turn 的那个）。
- `AttemptNodeVersionBound`（INV-20）。
- `CrashNoFailed`（INV-18）、`RecoveryIdempotent`（INV-06）。

活性（`<>` / `[]<>`，需 fairness）：
- `QueuedProgress`：`[](nodeStatus[n]=queued ⇒ <>(nodeStatus[n]∈{running,ready,blocked}))` —— 预期反例：BUG-ENG-04。
- `AwaitingHumanProgress`：`[](nodeStatus[n]=awaiting-human ⇒ <>(nodeStatus[n]∈{done,blocked,cancelled}))` —— 预期反例：BUG-ENG-05。
- `AttemptProgress`：`[](attempt.phase∈{started,claimed} ⇒ <>(attempt.phase=finished ∨ crash))`。
- `ClaimedAttemptProgress`（INV-21）：预期反例：BUG-ENG-07。
- `RestartResumes`：`[](crash ∧ projectStatus=running ⇒ <>(∃activeAttempt))` —— 预期反例：BUG-ENG-19（autoRetryOnLoad=false 的缺陷变体）。
- `StallNotified`：`[](nodeStalled[n] ⇒ <>(ping ∨ escalate))`。
- `EventuallyDoneOrPaused`：在「无新输入/无失败」的受限变体里 `<>(projectStatus∈{done,paused})`。

### 6.4 建议常量规模（先小后大）

| 场景 | 常量 | 目的 |
| --- | --- | --- |
| 基本链路 + late | `Nodes={n1}, Sessions={s1}, MaxAttempts=2, MaxCorrectionRounds=1, Capacity=1, LeaseTTL=2, StallWindow=3` | 1 分钟级状态空间；抓 INV-01/02/03/09/16 |
| 并发/预算 | `Nodes={n1,n2}, Workers=2, Capacity=2, Projects=1` | 抓 BUG-ENG-03/04/06/07 |
| 多项目容量 | `Projects={p1,p2}, Nodes={n1,n2}, Capacity=2, hostCap 作为常量=3` | 抓 BUG-ENG-18 |
| 重提/审批竞态 | `Nodes={n1,n2}, MaxAttempts=1, MaxCorrectionRounds=0` + 打开 `RawNodeWrite`/`SubmitPlan`（无守卫变体） | 抓 BUG-ENG-01/11/17 |
| 崩溃/恢复 | 上一组 + 打开 `Crash`/`Restart`，`mergeQueued=true` 常量 | 抓 BUG-ENG-07/08/19 |
| 全量（跑不动就砍） | `Nodes=3, MaxAttempts=4, MaxCorrectionRounds=2, Projects=2` | 端到端复核，预计状态数指数增长，需 sym 或分层 |

建议用两个 cfg：`NodeEngine.cfg`（期望通过）与 `NodeEngineBugs.cfg`（打开缺陷变体，逐条用 `INVARIANT`/`PROPERTY` 抓反例并导出 trace 给报告）。

---

## 7) 与其它子系统的接口

### 7.1 调用关系（谁调用谁）

| 上游（调用方） | 调用点 | 本子系统被调用的入口 | 契约 |
| --- | --- | --- | --- |
| `index.js`（插件装配） | `index.js:276-303` | `createHostEngine`→`resumeAll/dispose`、`engineService` | 注入 store/agents/subagents/openSession/ensureDriver/audit/capacity |
| `routes.js`（HTTP 通道） | `routes.js:1128-1145,1239-1287,1290-1332` | controller 控制面 / attempt 状态读取 / 节点写 | engine 动作需 driver（实际可夺租）；retry 只做 blocked→ready |
| `tools.js`（agent 工具面） | `tools.js:502-686,1105-1157` | `store.setAttemptClaim`（claim 唯一入口）、`store.transition`（orch_retry）、`planService.submitPlan` | claim 只写 attempt；节点终态拒绝；plan 无项目状态守卫 |
| `plan.js`/`plan-approver.js` | `plan.js:373-807`、`plan-approver.js:407-471` | 项目状态、计划门禁节点、节点批量 draft/ready | 需与 N 的迁移表对齐（当前不一致：putNode 直写） |
| `engine/propagation.js` | `propagation.js:73-220` | `store.transition`（stale/release/block/unblock/human-approve/cancel） | 需要状态机的 stale/block/unblock 边；系统门禁 awaiting-human 出口 |
| `engine/merge.js` | `merge.js:331-490` | verifying→done/blocked、done 节点证据/锁 | 节点 verifying 是「合并前挂起」的隐式子状态；attempt 已终结 |
| `engine/changeset-service.js` | `changeset-service.js:548-610` | 节点 patch/version+1、stale、release、`startEngine` | 版本语义（BUG-ENG-16 的版本键来源） |
| `engine/quality.js` | `quality.js:172-231`（由 host-engine onTick 调） | 项目 done/paused | 依赖节点/合并/证据状态，需 leaves 全 done |
| `engine/governance.js` + `budget.js`/`lease.js` | `host-engine.js:109-113,226-262,318-330` | 预算 reserve/settle、熔断 recordResult、租约 heartbeat/authorize | 项目 budgetUsed/consecutiveFailures 的**唯一**系统性写入；并发不原子 |
| `engine/watchdog.js` + 通知/异常队列 | `host-engine.js:157-189,318-355` | 停滞派生/标记/通知 | 只写 node.stalled；异常队列由 `exceptions.js` 记录 blocked |
| `sessions.js` | 由 `host-engine.js:126-146` 适配进 attempt 的 `ensureSession` | 节点会话创建/复用/pin/measure | 复用条件 `chatSessionId+chatParentSessionId===driver`；并发同 driver+node 有 in-flight map |
| `subagents`/`agents`（宿主服务） | `turn-port.js`、`host-engine.js:68-76` | sendMessage/interrupt/存活判定/子 agent status | turn 完成信号＝claim 水位；无事件式 turn 结束通知 |

### 7.2 共享持久化字段/表（跨子系统冲突点）

| 表 | 本子系统读写字段 | 其它写入方 | 冲突风险 |
| --- | --- | --- | --- |
| `projects` | `status/statusReason/approvedPlanVersion/planVersion/driverLease/consecutiveFailures/budgetUsed/planApprovals/planner*` | plan.js（版本/审批）、controller、governor、quality、project-settings | 无 CAS，多写者（BUG-ENG-11/10） |
| `nodes` | `status/version/lastAttemptId/activeSessionId/chat*/blockedReason/staleReason/stalled` + 所有业务字段 | plan.js（整节点重写）、orch_node/HTTP（任意字段）、propagation（version/freezeState/status）、merge（status）、index 启动修复 | 写入口过多；`putNode` 不做迁移校验（BUG-ENG-01/17） |
| `attempts` | 全字段（start/finish/claim） | 仅本子系统 + claim 工具 | `putAttempt` 的 attemptNo 冲突（`store.js:601-603`）被调用方忽略 |
| `edges` | 只读（调度依赖） | plan.js | 计划重提与在途调度读图不一致 |
| `merges` | 只读（quality/completionReady） | merge.js | 节点 verifying 与 merge 状态需联合建模（H23） |
| `evidence` | 只读（traceability/quality） | evidence-collector（attempt done）、evidence-invalidation、merge | 证据 nodeVersion 用 attempt 启动快照（BUG-ENG-16） |
| `acceptance_locks` | 只在 done 路径写（经 merge service） | merge、changeset-service | 漂移检测 |
| `notifications` | 多 kind（node-blocked/awaiting/stalled/state/quality） | 各子系统 | dedupeKey 是事件已发标记（H26） |
| `exceptions` | `open` 项（recordBlocked/resolve） | host-engine runNode 收尾、tools.retry | 与 blocked 状态非原子（可能先 blocked 后异常写失败） |
| `effects` | 只读 | merge.js | at-most-once 合并副作用 |
| `tree_versions/changesets/decisions` | 只读（planVersion/审批绑定） | plan.js、changeset-service、decision | 审批/重提交竞态（BUG-ENG-11） |
| `meta['write:seq']` | 只写 | 所有 store 写 | 仅观测；meta 缺失时跳过 |

### 7.3 建模边界建议

- 本子系统需要**吸收为环境动作**的外部状态机：merge（verifying 的外部子状态）、propagation（stale/release/block/gate）、plan 审批（P 的入口）、evidence 失效（done→stale 的语义）。建议在 `NodeEngine.tla` 里把它们建成本子系统动作的**非确定性环境动作**（只保证其真实约束），把细节留给对应子系统的 TLA+ 模块，最后用 refinement（`INSTANCE`/`REFINES`）合成。
- 与「计划/审批」子系统共享的接口变量：`planVersion, approvedPlanVersion, projectStatus`；与「合并」子系统共享：`merges[node].status, nodeStatus[node]=verifying`；与「证据/可追溯」子系统共享：`evidence.nodeVersion/treeVersion/contentHash`；与「通知」子系统共享：`dedupeKey` 集合（把「已通知」建模为布尔集，否则活性属性会被重复通知误导）。
- 本子系统**不应**吸收的：checks 进程执行细节（用 `ChecksPass/ChecksFail` 非确定动作代替）、隔离回写的文件级语义（用 `ApplyOk/ApplyConflict`）、session 创建/复用的 sandbox pin 细节（用 `SessionLive/SessionDead` 抽象）。
