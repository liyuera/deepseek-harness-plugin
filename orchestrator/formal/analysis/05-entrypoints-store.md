# 05 · 外部指令入口与持久化子系统（隐式状态机分析）

> **子系统范围**：`src/host/routes.js`、`src/host/tools.js`、`src/host/store.js`、`src/host/domain.js`、
> `src/host/domain-schema.js`、`src/host/domain-open.js`、`src/host/sessions.js`、
> `src/host/project-agent.js`、`src/host/driver.js`、`src/host/pubsub.js`、`src/host/audit.js`、
> `index.js`，以及客户端指令源 `src/client/100-panel.js`、`src/client/120-hub.js`、`src/client/20-pubsub.js`、
> `src/client/70-request.js`。为说明「同一迁移的其他入口」，引用了 `src/host/engine/*` 与 `src/host/plan.js`
> 中真正执行写入的调用点，但不重复分析引擎内部算法（由其它子系统交付覆盖）。
>
> **读法约定**：所有引用形如 `相对路径:行号`；`store.*` 指 `createStore(domain)` 返回对象的方法；
> 「写队列」指 `src/host/store.js:66-71` 的 `withWrite` promise 链（进程内唯一 writer 串行化）。
> 标注「待 TLC 验证」的条目是**有代码依据的候选不变式违反**，需要 TLA+ 模型穷举确认是否可达。
>
> **方法**：逐入口读代码 + 交叉比对调用点 + 用仓库测试标题/断言核对设计意图（未跑全量测试）。

---

## 1. 状态机清单

### 1.1 指令全集总表（HTTP route → 前置校验 → 触发的状态机/写入）

19 条 exact route 在 `src/host/routes.js:1686-1706` 注册（测试断言 19：`test/routes.test.js:245-249`）。
所有写路由实际还有一条统一命令通道 `POST /command`（`src/host/routes.js:1437-1499`），按 `body.type`
分派到同一批 handler（`src/host/routes.js:1446-1460`），因此**同一 action 至少两个入口**，且 /command 的
鉴权/审计语义与直接 POST 不同（见 §1.6）。

| # | 路由 | 动作/参数 | 前置校验 | 触发的状态机 / 写入 | 代码位置 |
|---|---|---|---|---|---|
| 1 | GET /projects | — | 无鉴权（全局面） | 只读：projects/nodes 聚合 + engine.snapshot 读运行时 | routes.js:750-752, 564-579 |
| 2 | GET /state | projectId, sessionId? | `globalProject` 存在 | 只读：全项目快照 + versions/quality/security/audit 现算 | routes.js:762-767, 604-634 |
| 3 | POST /project | action=create | cwd 必须是已注册 workspace（或 live session cwd） | project 新建（`planning` 默认）；openProject upsert | routes.js:811-834, store.js:343-355 |
| 3 | POST /project | action=open/list | 全局存在性 | 只读 | routes.js:773-785 |
| 3 | POST /project | action=delete | globalProject + engineService.forgetProject | project 删除级联（15 张表，非事务）→ engine 运行时清理 | routes.js:786-796, store.js:413-465 |
| 3 | POST /project | action=update-settings | settings 白名单 normalizeProjectSettings | project.settings 合并写（读旧 settings 后合并） | routes.js:797-808, project-settings.js:59-175 |
| 4 | POST /node | action=create/update | globalProject；create 需 kind/name；id 已存在→409 | node upsert（putNode）→ 图校验 → 容器 rollup | routes.js:1290-1332, store.js:357-366 |
| 4 | POST /node | action=delete | cascade 语义 | node(+子孙) 删除 + 关联边删除；**不清理 attempts/evidence/locks** | routes.js:1296-1302, store.js:467-501 |
| 5 | POST /action | approve-plan / reject-plan | 全局 project；planService 状态/版本检查 | project 状态机 + 门禁节点 + 决策 + 变更集/树版本绑定 +（批准后）engine.start | routes.js:892-948, plan.js:557-807 |
| 6 | POST /session/open | projectId+nodeId+sessionId | authorize（live session→cwd）+ ownedProject（cwd 相等） | 优先复用执行/审批会话；否则建 child 会话并写 node.chat* | routes.js:1343-1378, sessions.js:460-531 |
| 7 | POST /session/ensure | projectId | 全局 project + ensureDriver | 复用/创建 cwd-only 普通会话（不动存储） | routes.js:1387-1406, driver.js:66-94 |
| 8 | POST /plan/draft | projectId+requirement | 全局 project；ensurePlanner+promptSession | project.plannerSessionId 持久化；向 planner 投递 prompt | routes.js:844-884, project-agent.js:204-229 |
| 9 | GET /snapshot | projectId | 全局 project + engineService | 只读运行时快照 | routes.js:1239-1251, controller.js:193-222 |
| 10 | POST /engine | start/pause/resume/stop/step/continue | 全局 project；withDriver→心跳续租→controller 授权 | project 状态机（paused/running）+ 内存 runtime（timer/dispatching）+ 节点 blocked | routes.js:1259-1287, host-engine.js:362-391, controller.js:225-337 |
| 11 | GET /impact | projectId+nodeId | 全局 project/node | 只读影响面 + propagate 判定（不落库） | routes.js:1066-1119 |
| 12 | POST /proposal | approve/reject/snooze | proposalService+expectedVersion | proposal 状态机；approve 后立即 propagation.execute（写 node/version/gate） | routes.js:1184-1232, proposals.js:103-124, propagation.js:237-321 |
| 13 | POST /gate | approve/reject | gateService=propagationService | 影响门禁：gate done/cancelled + 受影响节点 unblock→stale | routes.js:1152-1177, propagation.js:169-228 |
| 14 | POST /retry | projectId+nodeId | node 存在且 status==='blocked' | node blocked→ready（transition unblock） | routes.js:1128-1145 |
| 15 | POST /changeset | decide(approve/reject)+apply | 全局 project；changesetService | changeset 状态机 + 决策 + 树版本 + 节点/边/需求 + stale/失效 + project.planVersion | routes.js:956-1002, changeset-service.js:373-870 |
| 16 | POST /audit | review | 全局 project；auditReviewService | 写 audit-review 决策（append-only） | routes.js:1009-1035, audit-review.js |
| 17 | POST /evidence | replay | 全局 project；evidence 存在 | 只读重放校验 | routes.js:1042-1059 |
| 18 | GET /subscribe | clientId,projectId | pubsub 装配 | 内存订阅表 + SSE 定时器（120ms 合并 / 15s 心跳） | routes.js:1506-1608, pubsub.js:23-86 |
| 19 | POST /command | clientId+commandId+type+payload | 同各 handler；额外校验 clientId/commandId | 分派到 13 类写 handler + ui-action 审计 | routes.js:1437-1499 |

**非路由的事件源/定时器/恢复入口**

| 事件源 | 触发 | 影响的持久状态 | 代码位置 |
|---|---|---|---|
| engine tick（2s） | setInterval → tickNow：scheduler.tick → dispatch queued → onTick | node queued/running；project.driverLease 心跳；merge 队列；drift sweep（每 5s）；quality gate | controller.js:100-106, 140-172；host-engine.js:318-356 |
| attempt 生命周期 | runNode→runWithRetry→run | node 状态迁移、attempt 行、node.activeSessionId/chat*、证据/锁/合并记录 | attempt.js:92-919, host-engine.js:223-299 |
| watchdog tick | 每次 onTick | node.stalled（健康位，非状态） | watchdog.js:117-212 |
| 通知 flush | 每次 onTick | notification.deliveredAt | notifications.js:68-99 |
| 启动修复 | index.js 内 fire-and-forget | 容器状态重算；sys:plan-final-review-v* running→blocked | index.js:81-97, store.js:1136-1146 |
| 引擎自动恢复 | resumeAll（fire-and-forget） | driverLease、recovery 对账、controller.start | host-engine.js:398-429 |
| planner 升级修复 | reconcilePlanners（fire-and-forget） | 从 workspace 会话列表 detach + rename（不动持久字段） | project-agent.js:182-195 |
| 崩溃恢复对账 | controller.start / resume → recovery.reconcile | attempt interrupted、node running/verifying→blocked | recovery.js:52-161 |
| 外部子代理/会话事件 | agent/created → worker 工具白名单；activation child 轮询；subagent 结果 | 内存 restrict 规则、会话 live 判定 | index.js:115-126, sessions.js:251-265 |
| 进程卸载 | storageCtx.effect 顺序：摘路由 → 停引擎 → 关 domain | 内存运行时清理 | index.js:395-431 |

### 1.2 节点状态机（持久状态机，唯一显式迁移表）

状态全集：`draft ready queued running verifying awaiting-human blocked done failed cancelled stale`
（`src/host/engine/state.js:15-18`，与 `src/host/domain.js:16` 同源；测试 `test/engine-state.test.js:38`）。
迁移表在 `src/host/engine/state.js:37-71`；落库执行在 `src/host/store.js:1104-1124`：
**写队列内 → 迁移表校验 → 三键 CAS（expectedStatus/expectedVersion/attemptId）→ NODE_SCHEMA → writeNode → 容器 rollup**。

| from | 触发/命令（event） | guard | to | 副作用 / 持久化写入 | 代码位置 |
|---|---|---|---|---|---|
| draft | plan-approve | 项目 awaiting-approval + planVersion 匹配 | ready | 节点写；随后项目 running | plan.js:672-680, 713-722（**直接 putNode，不走 transition**） |
| draft | cancel | — | cancelled | 节点写 | state.js:38（无调用点，模型保留） |
| ready | dispatch | scheduler：项目 running + 已批计划 + driver live + 租约未过期 + 依赖 done + 祖先非 draft/gate 未决 + 容量/scope | queued | 节点写 + updatedAt；容量占位 | scheduler.js:145-246, 252-258 |
| ready | block | 影响门禁/变更集失效 | blocked | 写 blockedReason | propagation.js:133-148, changeset-service.js:604-608 |
| ready | await-human | — | awaiting-human | 写 waitFor（门禁） | state.js:44（实际门禁由 plan.js putNode 直接写） |
| ready | direct-done | 编排叶子直通 | done | 节点写 | state.js:44 |
| ready | stale | 变更集/漂移 | stale | 写 staleReason + 证据失效 | changeset-service.js:604-611, merge.js:83-114 |
| ready | cancel | — | cancelled | 节点写 | state.js:46（无引擎调用点） |
| queued | start | attempt 绑定 attemptId | running | 写 lastAttemptId；attempt 行；node.activeSessionId/chat* | attempt.js:177-182, 210-226, 254 |
| queued | release | 变更集/门禁回退 | ready | 节点写 | propagation.js:92-96, changeset-service.js:591 |
| queued | cancel | — | cancelled | 节点写 | state.js:48 |
| running | verify | claim.status==='done' → 基线比对+checks | verifying | attempt.evidence 收集 | attempt.js:400-406 |
| running | direct-done | 无（未使用） | done | — | state.js:49 |
| running | block | 会话不可用 / turn 异常 / 中止 / 越界 / 合并失败 | blocked | 写 blockedReason；attempt.failure/endedAt | attempt.js:202-208, 812-844；host-engine.js:266-296 |
| verifying | pass | 验收通过 | done | **先 transition done，再**写证据/接受锁/直接合并记录/attempt 收尾（非原子） | attempt.js:582-661 |
| verifying | fail | 验收失败且 continuation 耗尽/驳回/失败 | blocked | attempt.failure + 通知 + 异常队列 | attempt.js:664-707, 812-844 |
| verifying | retry | — | running | 节点写 | state.js:53（无调用点） |
| verifying | exhaust | continuation 轮次耗尽 | awaiting-human | 通知 awaiting | attempt.js:671-707 |
| verifying | cancel | — | cancelled | 节点写 | state.js:56 |
| awaiting-human | human-approve | 普通门禁审批通过 | done | 节点写 | propagation.js:206（仅 gate 节点） |
| awaiting-human | human-reject/gate-timeout | — | blocked | 写 blockedReason | state.js:58-64（部分无调用点） |
| awaiting-human | plan-reject | 计划门禁驳回 | cancelled | plan.rejectPlan 直接 putNode | plan.js:779-786（**直接 putNode**） |
| awaiting-human | cancel | — | cancelled | 节点写 | state.js:60 |
| blocked | unblock | 人工 retry / autoRetryOnLoad | ready | 清 blockedReason；工具同时 resolve 异常 | routes.js:1136-1144, tools.js:612-630, recovery.js:117-125 |
| blocked | give-up | 崩溃重试 4 次耗尽 | failed | 节点写 + 尝试结果 | attempt.js:880-894 |
| blocked | cancel | — | cancelled | 节点写 | state.js:66 |
| done | stale | 影响传播 / 合并漂移 / 变更集 | stale | staleReason + 证据失效 | propagation.js:85-99, merge.js:83-114, changeset-service.js:604 |
| done | overturn | verifier 推翻（P4 预留） | blocked | — | state.js:67（无调用点） |
| stale | requeue | scheduler | queued | 节点写 | scheduler.js:233-238 |
| stale | block | 人工/影响门禁 | blocked | blockedReason | state.js:68 |
| failed | manual-retry | — | ready | 节点写 | state.js:69（无调用点） |
| cancelled | — | 终态 | — | — | state.js:70 |

**非法迁移**：迁移表外的 (from,event) 返回 `invalid-transition` 且**不写库**（`state.js:132-139`；
测试 `test/engine-state.test.js:96-102, 292-300`）。
**幂等**：`to === from` 返回 `{applied:false,noop:true}` 且不写库（`state.js:129-130`；测试 `engine-state.test.js:129-134, 255-264`）。
**迟到事件**：仅 `running/verifying` 且 `attemptId ≠ node.lastAttemptId` 返回 `late`，不写节点
（`state.js:123-128`；测试 `engine-state.test.js:149-168, 276-290`）。
**CAS/version 的真实强度**：`expectedStatus` 有效；`attemptId` 只做迟到判定；`expectedVersion`
**全仓没有引擎/宿主调用点传入**（grep `expectedVersion`：只有 `state.js` 定义与 proposal/plan 的另外两套语义），
且 `transitionNode` 不改 `version`（`state.js:166-173`），`version` 只在 `changeset-service.js:217,548` 与
`propagation.js:64` 的「规格字段改动」时 +1。因此迁移 CAS 实际只有 `expectedStatus`，且完全依赖
**单进程写队列**；跨进程/热重载双实例无保护。

**迁移表之外的状态写入口（真正的隐式状态机漏洞面）**

| 写入者 | 可写 node.status | 走迁移表？ | CAS？ | 代码位置 |
|---|---|---|---|---|
| store.transition | 按表 | 是 | expectedStatus(+attemptId) | store.js:1104-1124 |
| store.putNode（HTTP /node） | **任意合法状态**（含 done/failed/cancelled） | 否 | 否 | routes.js:1309-1331 |
| tools.orch_node create/update | 任意**非终态**（拒绝 done/failed/cancelled） | 否 | 否 | tools.js:518-551（拦截 ENGINE_TERMINAL_STATUSES，tools.js:55, 523-525） |
| plan.submitPlan | 计划节点一律 draft；旧门禁 cancelled | 否（绕） | 否 | plan.js:433-442, 484-516 |
| plan.approvePlan | draft→ready；门禁 done | 否 | 否（用 planVersion 前置检查） | plan.js:672-682 |
| plan.rejectPlan | 门禁 cancelled | 否 | 否 | plan.js:779-786 |
| plan.beginFinalReview/finishFinalReview | running / done / blocked | 否 | 否 | plan.js:300-371 |
| changeset-service.apply | add-node→ready/draft；update-node 内容（保留 status）；remove | 否（deleteNode） | 否 | changeset-service.js:525-576 |
| propagation.applyPatch | 保留 status（BLOCKED_PATCH_KEYS 防改） | 否 | 否 | propagation.js:53-71 |
| index.js 启动修复 | running→blocked（final-review 门禁） | 否 | 否 | index.js:86-92 |
| sessions.js/attempt.js | 写 chat*/activeSessionId（不动 status） | — | — | sessions.js:327-332, attempt.js:210-226 |
| store.setNodeStalled | stalled 位（不动 status） | — | — | store.js:631-639 |

### 1.3 项目状态机

状态全集：`planning awaiting-approval running paused done`（`domain.js:14`）。
**没有任何集中的迁移表**：每次都是 `store.updateProject`/`touchProject` 直接写（`store.js:325-341`），
前置检查散落在 `plan.js`/`controller.js`/`quality.js`/`governance.js`。

| from | 触发 | guard | to | 副作用/写入 | 代码位置 |
|---|---|---|---|---|---|
| planning | orch_plan | validatePlan V1–V25 通过 | awaiting-approval | planVersion+1、节点/边、变更集、树版本、门禁节点、需求 | plan.js:373-555（终写 517-527） |
| awaiting-approval | 人工 POST /action approve-plan | status/planVersion/门禁存在/树 hash 未漂移/策略非 reject | running | 决策、节点 ready、门禁 done、变更集 applied、树审批绑定、planApprovals、approvedPlanVersion | plan.js:557-734 |
| awaiting-approval | 审批员子代理（tools.orch_plan 内） | 同上 + 策略双人复核分支 | running / 保持 awaiting（needs-human） | 同上（by=agent） | tools.js:1116-1132, plan-approver.js:170-537 |
| awaiting-approval | reject-plan（人工/审批员） | 同上 | planning | 门禁 cancelled、reject 决策、变更集 rejected | plan.js:736-807 |
| running | engine pause | controller 授权（lease holder） | paused(paused) | 停 timer；不动节点 | controller.js:242-255 |
| running/paused | engine stop | 授权 | paused(stopped) | abort 在途；running/verifying→blocked(stopped)；孤儿收口 | controller.js:279-325 |
| paused | engine resume/continue | 授权；status ∈ paused/awaiting-continue/running | running | 对账 + 启动 timer + 立即 tick | controller.js:258-276 |
| running | 质量门禁（tick 内） | settings.qualityGate && 全部叶子 done && 无在途/待合并 | done 或 paused(quality-gate-failed) | 项目写 + 通知 + 审计 | quality.js:172-231（190-214） |
| running | 预算耗尽/熔断 | reserveAttempt / recordResult | paused(budget-exhausted/breaker) | 项目写 + 通知 | governance.js:34-39, 61-90, 111-136 |
| 任意 | 删除项目 | 路由（先停引擎）/工具（先删后停！） | （记录删除） | 15 表级联删除 | routes.js:786-796, tools.js:466-475, store.js:413-465 |
| 任意 | orch_change preview 的隐藏写 | 树 hash ≠ 当前 treeVersion | 状态不变但 **planVersion+1 / approvedPlanVersion 可能被提升** | 新 treeVersion（approval=null）+ 项目版本写 | changeset-service.js:68-104（88-96） |

**隐含不变量「running ⟹ approvedPlanVersion>0 ∧ 对应树版本已被人工/审批员批准」被上表最后一行破坏**（见 E-08）。
同时 `controller.start` 只要求 `project.status==='running'`（`controller.js:230`），`scheduler.gateOf` 只要求
`approvedPlanVersion>0`（`scheduler.js:252-258`）——两者都不复核批准绑定。

### 1.4 attempt / 会话 / 引擎运行时（内存）状态机

| 状态机 | 状态全集 | 迁移/触发 | 持久化 | 代码位置 |
|---|---|---|---|---|
| attempt | started → ended（endedAt=null 表示在途） | run 落行 → turn → claim → 收尾（completed/aborted/error/timeout/user-abort/interrupted） | attempts 行；attemptNo 单调 | attempt.js:237-254, 637-661, 817-833；domain.js:341-391 |
| attempt 重试 | blocked→ready→queued（同一 runNode 循环） | decideRetry：auto/manual/none；4 次→failed(crash) | 新 attemptNo；可清 chat 绑定 | attempt.js:855-919 |
| 节点会话 | 无 → child（created）→ 复用（pinned/unpinned）→ 泄漏/隔离一次性 | session/open、attempt ensureSession | node.chatSessionId/chatParentSessionId/chatSandboxPinned | sessions.js:288-531；store.js:518-532 |
| driver/planner | live / 冷 / 创建中（inflight promise） | ensureDriver / ensureProjectAgent | project.plannerSessionId/plannerSandboxPinned | driver.js:66-94；project-agent.js:204-229 |
| 引擎 runtime（**纯内存**） | running/ticking/dispatching/timer/lastTick/driverSessionId | start/pause/resume/stop/step/forget/dispose | 不持久化（重启丢失，"运行中"靠 project.status 重建） | controller.js:82-91, 225-352 |
| 调度 single-flight | inFlight | tick 重入 | 内存 | scheduler.js:220-246 |
| watchdog | marks: key→{lastActivityAt,pingedAt,escalatedAt} | 停滞→ping→升级；活动恢复清标记 | 仅 node.stalled 落库 | watchdog.js:112-212 |
| 通知限流 | buckets: project:minute→count | flush | notification.deliveredAt | notifications.js:43-44, 68-99 |
| merge 队列 | queued→merging→applied/conflict/failed/skipped | enqueue（attempt 完成）/processQueued（tick，limit=5）/sweep | merges 行 | merge.js:275-332, 332-495；domain.js:1131-1164 |

### 1.5 计划/审批/变更集/提议/门禁/证据子状态机

| 实体 | 状态全集 | 迁移触发 | 代码位置 |
|---|---|---|---|
| 计划门禁节点 sys:plan-approval-vN | awaiting-human → done / cancelled | approvePlan / rejectPlan；重提时旧门禁 cancelled | plan.js:433-438, 484-516, 681-682, 779-786 |
| 终审门禁 sys:plan-final-review-vN | running → done / blocked | beginFinalReview/finishFinalReview/启动修复 | plan.js:300-371, index.js:86-92 |
| decision | active → consumed / expired / revoked | issue→verify→consume；revoke（新结论/新 escalate） | decision.js:117-277；store.js:967-992（内容哈希不可改写） |
| changeset | draft → pending-approval → applied / rejected / superseded / closed | preview/apply/decide；ensureBaseline 会把旧 draft superseded | domain.js:884-938；changeset-service.js:284-870 |
| proposal | pending/snoozed → approved/rejected/expired/superseded | submit/decide/snooze/wake/expire；传播写 appliedAt/effect | proposals.js:54-176 |
| 影响门禁 sys:gate-proposalId | awaiting-human → done / cancelled | propagation.execute（human 模式）/decideGate | propagation.js:103-152, 169-228 |
| 树版本 | 追加；同 version 只允许补 approval | submitPlan/apply/ensureBaseline | store.js:890-914；plan.js:466-479, 694-700 |
| 证据 | valid → stale（生命周期字段可改，内容哈希不可改） | 计划重提/变更集/漂移/门禁批准 → invalidateEvidenceFor | store.js:916-965；evidence-invalidation.js |
| acceptance lock | 无→存在（node done 时写；sweep 检漂移→node stale） | merge.lockAcceptance / reconcile | merge.js:216-252, 117-134；store.js:774-796 |
| effect（幂等副作用日志） | started → done/failed/skipped | merge/propagation/attempt 记录；按 key 幂等 | store.js:723-743；effects.js |
| exception | open → resolved/dismissed | 失败记录；人工 retry/工具 resolve 关闭 | store.js:745-772；exceptions.js |
| notification outbox | pending（deliveredAt=null）→ delivered → acked | notify/flush/ack；dedupeKey 去重 | store.js:1033-1089；notifications.js |

### 1.6 同一动作的多入口一致性矩阵（本子系统重点）

| 动作 | HTTP 入口 | agent 工具入口 | UI 自动/编排入口 | 一致性差异（有代码依据） |
|---|---|---|---|---|
| 建项目 | POST /project action=create（cwd 必须在注册 workspace 里；routes.js:813-826） | orch_project create（cwd 必须等于调用者 cwd；tools.js:479-495） | 120-hub createProject（src/client/120-hub.js:1076-1111） | HTTP 可指定任意已注册工作区；工具只能用自己会话 cwd；两者都无幂等键（重试=重复建项目） |
| 改项目设置 | POST /project update-settings（routes.js:797-808） | orch_project update（tools.js:453-465） | hub runSaveProjectSettings（120-hub.js:1050-1073） | 两处都是「读旧 settings → 浅合并 → 全量写」，并发丢更新；校验函数共用 project-settings.js |
| 删项目 | 路由：**先 forgetProject 再 delete**（routes.js:789-795） | 工具：**先 delete 再 forgetProject**（tools.js:466-475） | hub runDeleteProject（120-hub.js:1024-1042，deleteBusy 防双击） | 工具顺序与路由注释（"顺序反了会在途 tick 读到半删状态"）相反 → 在途写窗口更大（E-03） |
| 删节点 | POST /node delete（cascade） | orch_node delete（cascade） | 无 UI 入口 | 两处都不校验删除后图不变量（可删根）；都不清理 attempts/evidence/locks（E-04） |
| 写节点状态 | POST /node update：**任意状态可写，含终态**（routes.js:1309-1331） | orch_node update：终态拒绝、HUMAN_ONLY_FIELDS 拒绝、version 不可传（tools.js:50, 523-536） | 无 | 同一存储写入口两套校验；HTTP 可伪造 version（CAS 依据）与 human-only 字段（E-01/E-10） |
| 计划提交 | 无 HTTP 提交路由（只有 plan/draft 投 prompt） | orch_plan（tools.js:1105-1157） | planner 会话内 agent 调工具；审批员子代理跟进 | 提交后可选自动审批+自动启动引擎（tools.plan）；HTTP 只有 approve/reject |
| 计划审批 | POST /action approve-plan（routes.js:892-948，身体 expectedVersion） | **无工具**（注释 human-only） | hub runPlanAction（120-hub.js:1606-1628，approvalBusy）；审批员子代理直接调 planService（plan-approver.js:405-486） | 两条批准路径（人工/子代理）共享 planService 的 status+planVersion 前置检查，但**写阶段无 CAS**（E-02）；人工审批在存储审计里记成 agent/tool（E-17） |
| 变更集 | POST /changeset decide/apply（routes.js:956-1002） | orch_change decide/apply（tools.js:791-839） | hub runChangesetAction（120-hub.js:1534-1556） | 路由 decide=approve 时自动 apply；工具 decide 后需再 apply；重复/并发 apply 无事务（E-07） |
| 重试节点 | POST /retry（routes.js:1128-1145） | orch_retry（tools.js:600-631） | hub runRetryNode（120-hub.js:1521-1531） | 工具额外 exceptionQueue.resolve（tools.js:621-623）；路由不 resolve → 异常队列残留 open |
| 引擎控制 | POST /engine（routes.js:1259-1287，session 取 body.sessionId） | 无 | hub runEngineAction（120-hub.js:1461-1492）；plan approve / changeset apply 自动 startEngine | 自动 start 绕过租约授权检查（host-engine.withDriver 会 ensureDriver+心跳，等于自授权，host-engine.js:362-380）；HTTP 若只传顶层 sessionId 会 403（身份管道不一致） |
| 提议 | POST /proposal（routes.js:1184-1232，expectedVersion） | orch_propose 只提交（tools.js:720-763） | hub runProposalAction（120-hub.js:1495-1518，expectedVersion=baseNodeVersion） | expectedVersion 是自证值（E-05）；批准后立即 execute，无幂等键 |
| 画布人工操作 | POST /command type=ui-action | 无 | reportUiAction（20-pubsub.js:193-218） | 只写审计，不校验 sessionId 是否 live（routes.js:1463-1474） |

### 1.7 store 写队列 / CAS / 写入边界总表

写队列语义：所有写方法把「读→校验→写」整体放进 `withWrite`（`store.js:66-71`），因此**单实例内**不存在
"两个写各自基于旧快照校验后一起落库"。但：① 队列是 promise 链，不跨进程；② 一次业务动作由多个 store
方法组成时，队列只保证每个方法原子，不保证组合原子；③ 少数路径绕过队列（`recomputeContainers`、
`rollupAncestors` 的非 writeNode 调用）。

| store 方法 | 入写队列 | 读-改-写在同一临界区 | 额外校验 | 跨表/级联 | 失败语义 | 代码 |
|---|---|---|---|---|---|---|
| openProject | 是 | —（upsert） | PROJECT_SCHEMA | 否 | storage-failed | 343-355 |
| updateProject | 是 | 是（在队列内读 existing 再 merge patch） | PROJECT_SCHEMA（**非法 status 静默归一 planning**） | 否 | storage-failed | 325-341 |
| mutateProject | 是 | 是（apply(existing) 在队列内） | PROJECT_SCHEMA | 否 | 同 | 305-323 |
| putNode | 是 | 是 | NODE_SCHEMA + 整图 validateGraph + rollup | 否（rollup 写祖先） | 首个图错误 | 357-366, 280-299 |
| putEdge | 是 | 是 | EDGE_SCHEMA + validateGraph（含 depends 环） | 否 | 同 | 368-389 |
| deleteEdge | 是 | 是 | 存在性 | 否 | unknown-edge | 392-407 |
| deleteNode | 是 | 是（BFS 物化一次） | has-children（非 cascade） | 节点+边；**不含 attempts/证据/锁/通知** | storage-failed / has-children | 467-501 |
| deleteProject | 是 | 是（键先物化再逐个删） | 存在性 | 15 表；**无回滚** | storage-failed（可能半删） | 413-465 |
| setNodeCollapsed/Chat/ActiveSession/Stalled | 是 | 是 | NODE_SCHEMA | 否（chat 三字段独立保留） | unknown-node | 503-547, 631-639 |
| putAttempt | 是 | 是 | ATTEMPT_SCHEMA + (nodeId,attemptNo) 绑定冲突 | 否；触发 retainAttempts 摘要化 | attempt-conflict | 589-628 |
| setAttemptClaim | 是 | 是 | ATTEMPT_SCHEMA；**不校验 attempt 是否已结束** | 否 | unknown-attempt | 645-660 |
| putProposal | 是 | 是 | PROPOSAL_SCHEMA + project/node 存在 | retainProposals 淘汰终态 | storage-failed | 683-713 |
| putNotification | 是 | 是（保留 deliveredAt/ackedAt） | NOTIFICATION_SCHEMA | retainNotifications 淘汰 | storage-failed | 1033-1064 |
| ackNotification | 是 | 是 | 存在性；幂等（保留首时间） | 否 | unknown-notification | 1067-1089 |
| putRequirement | 是 | 是 | REQUIREMENT_SCHEMA | 否 | storage-failed | 834-856 |
| putChangeset | 是 | 是 | contentHash 不可改写；applied 不可回退 | 否 | changeset-immutable | 858-888 |
| putTreeVersion | 是 | 是 | 同 version 不同 hash 拒绝；只允许补 approval | 否 | tree-version-immutable | 890-914 |
| putEvidence | 是 | 是 | 内容哈希不可改；prevHash 链 + createdAt 单调 | 否 | evidence-immutable/chain-mismatch | 916-965 |
| putDecision | 是 | 是 | contentHash 不可改写 | 否 | decision-immutable | 967-992 |
| putAcceptanceLock / putMerge / putEffect / putException | 是 | 是 | SCHEMA | 否 | storage-failed；**putMerge 更新分支不 bump seq** | 774-832, 723-772 |
| transition | 是 | 是（读 node → 迁移表 → CAS → 写） | 迁移表 + CAS + NODE_SCHEMA + 图 + rollup | 否 | invalid-transition/stale-transition/late/noop | 1104-1124 |
| recomputeContainers | **否**（直接调 rollupAncestors） | 读→写不在同一临界区 | 无 | 批量写容器 | 无返回细节 | 1136-1146 |

**write:seq**：`meta.put('write:seq', get+1)`（`store.js:198-205`）在写队列内执行，单实例近似单调；
但它是"观测用序号"，**不参与任何一致性判断**，多实例/热重载并存时彼此覆盖，不能当版本用（E-25）。

---

## 2. 隐藏状态（不叫 status 但等效状态的东西）

1. **node.version**：规格版本，不是状态版本；只在 changeset apply / propagation 改规格字段时 +1
   （`changeset-service.js:217,548`；`propagation.js:64`）。迁移不改它（`state.js:166-173`），
   所以 `expectedVersion` CAS 在状态路径上恒等，**实际失效**。
2. **node.lastAttemptId**：迟到事件判定的唯一依据（`state.js:126-128`），也是"当前 attempt 归属"隐藏字段。
3. **node.activeSessionId**：当前执行会话；引擎字段，被 strip 禁止外部写（`domain.js:32-43`），
   UI 用它判断"节点又跑了一次"（120-hub.js:1327-1328）。
4. **node.chatSessionId / chatParentSessionId / chatSandboxPinned（三态 true/false/null）**：会话复用与
   sandbox 降权事实；null=未知，复用分支会"补 pin"（`sessions.js:410-455`；store.js:518-532）。
5. **node.stalled**：看门狗派生的健康位，不是持久状态（`store.js:630-639`；`watchdog.js:112-206`）；
   但 `marks` Map 是内存单飞状态，重启丢失 → 重启后 stalled 可能永久为 true（无 attempt 触发清除）。
6. **node.blockedReason / staleReason / lastFail / waitFor / freezeState+frozenVersion / pinnedVersion**：
   都是"状态伴随字段"，是判读状态的第二数据源；`blockedReason` 非空 ⟺ blocked 的隐含约束可被
   `putNode` 绕过（写 blocked 不写 reason）。
7. **project.planVersion / approvedPlanVersion / planApprovals[]**：版本隐藏状态机；`approvedPlanVersion`
   是"已批准"标记，但 `changeset-service.ensureBaseline` 会在无审批时提升它（`changeset-service.js:88-96`）。
8. **project.driverLease {sessionId,heartbeatAt,expiresAt}**：时间派生状态（30s 心跳 / 90s 过期，
   `lease.js:9-11`）。"谁是人"由它决定；心跳由 tick 每 30s 续（`host-engine.js:318-331`），
   而 start/pause 前会先心跳（`host-engine.js:362-380`）——即人工动作会**自证**租约。
9. **project.consecutiveFailures**：熔断计数（`governance.js:111-136`），读改写丢更新风险（E-06）。
10. **project.budgetUsed.***：预算累计（`domain.js:54-57`），`reserveAttempt` 在队列内算（`governance.js:73-90`），
    `settleAttempt/recordResult` 在队列外算（`governance.js:93-136`）→ 两套一致性。
11. **project.statusReason.code**：paused 的原因（paused/stopped/quality-gate-failed/budget-exhausted/breaker）；
    UI 用 `status==='paused' && code==='stopped'` 派生"已停止"（`routes.js:556-560`；120-hub.js:1461-1492）。
12. **attempt.endedAt / stopReason / failure / claim / claimedAt / correctionRounds / retention**：
    在途判定（endedAt null）、结果来源、claim 是否被采纳、摘要化程度；`retention='summary'` 后字段被裁剪（E-22）。
13. **attempt.sessionId / parentSessionId**：派发/执行会话绑定；`session/open` 的"优先打开执行会话"就靠它
    （`routes.js:709-746`）。
14. **decision.nonce / subjectHash / contentHash / status / expiresAt / consumedAt/consumedBy / requiredApprovals/approvals**：
    可重放性、绑定、过期、单次消费、双人票数（`decision.js:117-262`）。
15. **changeset.baseHash / toHash / contentHash / status / decisionId / appliedAt**：内容寻址 + 基线漂移检测
    （`changeset-service.js:383-395`）；`appliedAt` 是 apply 的幂等标记。
16. **treeVersion.approval {decisionId, contentHash}**：审批与树内容的绑定；`plan.approvePlan` 用它复核
    "审批期间树没变"（`plan.js:566-573`；写绑定 694-700）。
17. **proposal.baseNodeVersion / basePlanVersion / appliedAt / effect / snoozedUntil / expiresAt**：
    快照版本（自证，E-05）、幂等标记、snooze 定时状态。
18. **evidence.prevHash / recordHash / createdAt 单调 / status / staleReason / supersedes**：
    哈希链 + 失效传播；`createdAt = max(now, last+1)`（`store.js:950-957`）是"同毫秒内保序"的隐藏约束。
19. **acceptance_locks.files[].hash**：验收后文件哈希锁；与 workspace 真实文件漂移比较（`merge.js:117-134`）。
20. **merge.status + preparedDir/workspaceDir/before**：延迟合并现场；tick 里 `processQueued` 消费（merge.js:275-495）。
21. **effect.key**：幂等键（`domain.js:1171-1192`）；`findEffect` 查询（`store.js:187`）。
22. **notification.deliveredAt / ackedAt / dedupeKey**：投递/已读状态 + 去重键；`retainNotifications` 三趟淘汰
    （ack→delivered→pending）在超限且前两趟不足时会淘汰 pending（`store.js:1002-1027`）。
23. **内存单飞/去重集合**：store 写队列（queue）、`rollingUp` 重入位（`store.js:280-298`）、
    controller `engines` Map（running/ticking/dispatching/timer/lastTick/driverSessionId，`controller.js:82-91`）、
    scheduler `inFlight`（`scheduler.js:220-246`）、watchdog `marks`、notify `buckets`、
    merge `queues`（`merge.js:50-57`）、`mergeSweepAt`（`host-engine.js:120,338-347`）、
    plan-approver `inflight`+TIMEOUT（`plan-approver.js:109-118`）、sessions/driver/project-agent 的 inflight Map、
    pubsub `subscribers`+revision（`pubsub.js:14-17`）、routes subscribe 的 projectTimer/projectsTimer/heartbeat、
    客户端 `pending` Map + clientId（`src/client/20-pubsub.js:35-47, 151-188`）。
24. **进程生命周期位**：`disposed`（index.js:64）、`openStates`/`handleOwners`/`closedHandles` WeakMap/WeakSet
    （`domain-open.js:45-50`）、`hostDeclarationPromise`（domain-open.js:52-76）——热重载窗口的实际状态机。
25. **clientId / sessionId / driverSessionId 的关系**：SSE 订阅键（clientId）、认证身份（body.sessionId）、
    引擎驱动（project.driverLease.sessionId）是三套 id，混用见 §3/E-20。

---

## 3. 并发与异步交错点

> 每条给出代码隐含的时序假设。标 ⚠ 的是该假设在代码里**没有**机制保证。

1. **单写队列 ≠ 业务事务**：`withWrite` 只串行单个 store 调用（`store.js:66-71`）。计划提交（`plan.js:433-527`，
   9 段写）、批准（`plan.js:672-722`，7 段写）、变更集应用（`changeset-service.js:504-672`，多段写）、
   尝试收官（`attempt.js:582-661`，5 段写）都是多段。⚠ 假设：崩溃/并发只发生在段间也不破坏不变量；实际半应用。
2. **读-校验-写跨 await 后仍用旧值**：`plan.approvePlan` 开头读 project（557-565），写 project 在 713-722，
   中间只有"树 hash 复核"（566-573）没有版本 CAS。⚠ 假设：审批期间没有并发 plan 提交/变更集应用。
3. **同一动作的两次调用**（HTTP 重试、按钮双击、人工+子代理同时批）都在**检查之后、写之前**通过同一检查：
   ⚠ 假设 store 队列会挡住第二份写；实际第二份写只是"合法地再写一次"（重复决策/重复版本+1）。
4. **engine tick 与人工命令**：tick 在 `controller.tickNow` 单飞（`controller.js:140-143`），但 pause/stop
   不等待 in-flight tick（pause 只置 runtime.running=false+停表，242-255；stop abort 但不 await runNode，
   279-325）。⚠ 假设 tick 内各写看到一致 project.status；实际 tick 可能读到旧 status 继续派发/质量门禁。
5. **onTick 内多旁路并发**：`mergeService.processQueued` → `qualityGate.maybeComplete` → `watchdog.tick` →
   `notifications.flush` 顺序 await（`host-engine.js:332-356`），但 project.status 的写与外部 pause/stop 无互锁（E-12）。
6. **dispatch 后的 runNode 生命周期长于 tick**：`controller.dispatch` 不 await runNode（122-137），
   stop/forget 只能 abort（signal）不能同步等写完成。⚠ 假设 abort 立即停止所有 store 写；实际
   收尾/证据/锁写仍可能落地（E-03）。
7. **attempt 收尾顺序**：`transition(done)` 先于 `putAttempt(endedAt)`/证据/接受锁/合并记录
   （`attempt.js:582-661`）。⚠ 假设任何读者看到 done 时 attempt 已收尾；实际上 tick/watchdog/恢复可能看到
   done + open attempt（watchdog 以 attempt 判在途，watchdog.js:158-171）。
8. **恢复对账与启动修复并发**：`index.js` 的启动修复 IIFE（81-97）、`resumeAll`（host-engine.js:398-429）、
   `reconcilePlanners`（project-agent.js:181）、路由注册（index.js:384-398）全部 fire-and-forget。
   ⚠ 假设四者不互相覆盖；实际启动修复的 `recomputeContainers` 绕过写队列（E-14）。
9. **会话创建与绑定**：`sessions.createForNode` 先 startActivation，再等 child live、pin、await result，
   最后 `setNodeChat`（288-352）。⚠ 假设 store 写成功；失败时 child 已创建 → 泄漏（注释承认 333-339）。
   并发 open：同 driver 同 node 单飞（511-531），**不同 driver 不互斥**（测试 `sessions.test.js:397`）→ 双 child。
10. **session/open 的"优先执行会话"**：`preferredSessionOf` 读最近 attempt（`routes.js:709-746`），
    与 attempt 收尾无锁。⚠ 假设读到的 sessionId 仍可打开；可能是已 dispose 的隔离会话
    （隔离 attempt 不写 chat 绑定，但 attempt.sessionId 仍指向它；副本已删）。
11. **pubsub 脏事件在写之后异步发布**（`pubsub.js:126-145`）：`publishProject` 只对 projectId 过滤的订阅者发；
    SSE 侧 120ms debounce（`routes.js:1539-1546`）。⚠ 假设"最后一次写总能触发一次 state"；中间态可被合并掉，
    且多张表（changesets/evidence/decisions/merges/requirements/effects/exceptions/acceptance_locks）根本不发事件（E-16）。
12. **命令通道的请求-响应分离**：`/command` 先执行再回 accepted（`routes.js:1479-1498`），结果靠 SSE 回传；
    `psSendCommand` 超时删 pending（`src/client/20-pubsub.js:165-172`）但服务端已执行。⚠ 假设超时=未执行；不成立（E-11）。
13. **租约时间窗**：心跳 30s/过期 90s（`lease.js:9-11`）；tick 每 2s 检查"距上次心跳 ≥30s 则续"（`host-engine.js:319-330`）；
    人工动作前 `withDriver` 先 ensureDriver + heartbeat（362-380）。⚠ 假设租约过期后旧 driver 不能操作；
    实际谁都能通过 withDriver 变成 driver。
14. **事件循环内的"读时即快照"**：所有 store 读都立即物化（`store.js:99` 的 `rows()`），避免迭代器一次性问题；
    ⚠ 但物化后的多表读之间仍可被其它写插入（例如 plan 审批的 listPlanNodes → 写 ready 的循环，
    `plan.js:672-680` 每次 putNode 触发 rollup，rollup 又基于新的 listNodes）。
15. **域打开/关闭竞态**：`openDomain` 单飞 + already-open 10×100ms 重试（`domain-open.js:107-130, 204-222`），
    坏声明缓存不重试（52-76）。⚠ 假设卸载 effect 先摘路由再关 domain（index.js:395-431 顺序正确）；
    但 `openPending.catch` 只 warn，host 失败后插件不重试（419-421），"半装配"状态无状态机表达。
16. **多项目共享单引擎/单 hub/单 store**：`controller.engines` 按 projectId 分槽（controller.js:82-91），
    但 store 队列、pubsub revision、watchdog marks、merge queues 都是全局/按项目混用。⚠ 假设项目间无干扰；
    `governance.settleAttempt` 的丢更新只影响单项目，但 `recomputeContainers` 一次遍历所有项目（index.js:83-93）。

---

## 4. 隐含不变量（可 TLA+ 表达）

来源列：注释（C）／测试（T）／验收文档（A：ACCEPTANCE-S1-S7.md、DETAIL.md）。

| ID | 谓词（TLA+ 形） | 来源 | 代码/测试依据 |
|---|---|---|---|
| I-01 | `status="done" ⇒ ∃ attempt: attempt.result.status="done" ∧ attempt.endedAt≠null`（done 只能由验收写出） | C/T | state.js:1-12；tools.js:54-55；engine-state/attempt 测试 |
| I-02 | `status="blocked" ⇒ blockedReason≠null` 且 `status≠"blocked" ⇒ blockedReason=null` | C | state.js:166-172；但 putNode 可绕过 |
| I-03 | `status="stale" ⇔ staleReason≠null` | C | 同上 |
| I-04 | 迁移只走迁移表：`status'≠status ⇒ (status,event)∈TRANSITION_TABLE` | C/T | state.js:37-71；⚠ 被 putNode 入口破坏 |
| I-05 | 迟到事件不改变节点：`attemptId≠lastAttemptId ∧ status∈{running,verifying} ⇒ status'=status` | C/T | state.js:123-128；engine-state.test.js:149-168 |
| I-06 | 重复对账幂等：`to=status ⇒ unchanged` | C/T | state.js:129-130；engine-state.test.js:129-134 |
| I-07 | 同节点同 attemptNo 绑定同一 attemptId | C/T | store.js:599-603 |
| I-08 | 项目图始终合法：单根/根为 project/父为容器/无父子环/无 depends 环 | C/T | domain.js:779-812；store.test.js:54-62,130-144 |
| I-09 | 容器状态 = 子孙聚合派生（排除 system 节点） | C | store.js:221-278；store-rollup.test.js |
| I-10 | `project.status="running" ⇒ approvedPlanVersion>0 ∧ treeVersion[approvedPlanVersion] 已绑定 approval` | C/A | plan.js:681-733, 694-700；⚠ E-08 破坏 |
| I-11 | 计划批准绑定内容：`treeVersion[planVersion].hash=treeHash(liveTree)` 且 `approval.contentHash=subjectHash` | C/A | plan.js:566-573, 694-700；changeset-service.js:383-395 |
| I-12 | planVersion 单调 +1；approvedPlanVersion ≤ planVersion；planApprovals 记录被批准版本 | C | plan.js:382, 702-719；domain.js:165-169 |
| I-13 | 树版本不可改写（同 version 同 hash）；证据/决策内容哈希不可改写 | C/T | store.js:890-914, 916-992；store-v4/evidence 测试 |
| I-14 | 证据链：`evidence[i].prevHash=evidence[i-1].recordHash` 且 createdAt 严格递增 | C/T | store.js:944-957；evidence.test |
| I-15 | 决策单次消费：`status="active" ∧ now<expiresAt ∧ subjectHash 匹配` 才能 apply | C/T | decision.js:205-262；changeset-service.js:408-423 |
| I-16 | 高风险非人工审批必须双票：`risk≥high ∧ approver.kind≠human ⇒ approvals≥required` | C/T | decision.js:144-150, 235-244 |
| I-17 | 预算非负且 tokens 结算单调（不因并发少计） | C/T | domain.js:76-81；budget.js；⚠ E-06 |
| I-18 | 终态只能由引擎写：agent 工具不能把节点写成 done/failed/cancelled | C | tools.js:54-55, 523-525；⚠ HTTP /node 破坏（E-01） |
| I-19 | 宿主字段不可被外部写：chat*/activeSessionId/lastAttemptId 只能由服务写 | C/T | domain.js:18-43；routes.test.js:542-627；tools.test.js:151 |
| I-20 | 会话复用条件：`chatParentSessionId=driverSessionId` 才复用；sandboxPinned 只信持久值 true | C/T | sessions.js:405-455, 496-498；sessions.test.js:216-269 |
| I-21 | 人工动作只能由驱动租约持有者发起 | C/T | lease.js:57-63；controller.js:108-114；engine-lease-renewal.test.js |
| I-22 | 同一时刻只有一个 tick；同一节点只派发一次 | C/T | controller.js:140-143, 122-137；engine-controller.test.js:187-206 |
| I-23 | 项目删除后无任何残留行；节点删除后无 open attempt | C | routes.js:789 注释；⚠ E-03/E-04 破坏 |
| I-24 | 通知同一 dedupeKey 只有一行，重复 notify 不重复投递 | C/T | store.js:1033-1064；engine-recovery.test.js:76-100 |
| I-25 | 写队列是唯一 writer：所有 store 写串行 | C | store.js:60-71；store.test.js:130-144 |
| I-26 | 项目 running 才能派发：`scheduler.gateOf≠null ⇒ 不写 queued` | C/T | scheduler.js:252-258；engine-scheduler.test.js |
| I-27 | stalled 不参与调度，也不构成 failed 理由 | C/T | state.js:8-11；watchdog.js:1-13 |
| I-28 | 审批期间树变化必须拒绝批准（tree-changed） | C | plan.js:566-573 |
| I-29 | 回放/审计可复现：evidence.recordHash/commandHash/envLock 与当前节点/环境一致 | C/A | evidence-replay.js:1-72 |
| I-30 | 外部会话/子代理事件不改变项目（agent/created 只下发白名单） | C | index.js:114-126；worker-tool-guard |

---

## 5. 可疑漏洞（只报告有代码依据的；全部「待 TLC 验证」）

> 严重度：S1 致命（数据/安全/不可恢复不一致）、S2 高（可达的状态机违反/资源泄漏）、S3 中、S4 低。
> 每条格式：严重度 · 代码位置 · 触发前置条件 · 交错轨迹 · 后果 · 待 TLC 验证。

**[E-01] 节点状态可绕过迁移表直接写入（含终态与 version 伪造） · S1 · routes.js:1290-1331；tools.js:518-551；store.js:357-366；state.js:37-71**
- 前置：可访问客户端通道（HTTP/command）或持有 orch_node 的 agent。
- 轨迹：① `POST /node {action:'update', node:{id:'t1', status:'done'}}`：stripHostManagedFields 只剥 chat/引擎字段（domain.js:38-43），`input={...existing,...nodeInput}` 直接 putNode → ready/blocked 节点变 done，没有 attempt、没有证据、不走 transition；② `orch_node update {status:'ready'}` 把已 done 节点重开（只拦终态目标，tools.js:523-525）→ 旧证据仍 valid，进度按状态兜底推进；③ 两者都可写 `version`（NODE_SCHEMA 保留合法整数，domain.js:207-208），伪造 CAS 依据；④ 写 `status:'running'` 造僵尸节点：scheduler 的 active 计数包含 queued/running/verifying（scheduler.js:160），永久吃并发名额。
- 后果：I-01/I-04/I-13 全线失守；证据复用；容量饥饿；rollup 把容器带偏。
- 对应真实代码：tools.js 只防"写终态"，不防"重开终态/伪状态"；routes.js 连这层都没有。
- 待 TLC 验证：模型加入 `BypassWrite(status)` 动作，检查 `DoneRequiresPass` / `NoZombieActive` 是否可达。

**[E-02] 计划提交/批准/驳回是非原子 saga，planVersion 检查与写入之间无 CAS · S1 · plan.js:373-555, 557-734, 736-807；store.js:325-341**
- 前置：两个并发 orch_plan（规划代理 + 主代理/两个 agent 会话）；或审批期间重提计划；或 approve 与 reject 并发（审批员子代理 + 人工）。
- 轨迹：① 两个 submitPlan 都读到 planVersion=N（plan.js:382），各自写 N+1 的节点/边/变更集/树版本；第二个 putTreeVersion 因同 version 不同 hash 被拒（store.js:899-901），但**节点已被第二次写入覆盖** → 节点属于 v2、树版本属于 v1；② approvePlan 在 557-565 读到 planVersion=N/awaiting，并发 submitPlan 把项目写回 planVersion=N+1/awaiting-approval（plan.js:517-527），approvePlan 继续写 approvedPlanVersion=N（713-722）→ 项目 running 但批准的是旧版本；③ approve 与 reject 并发：approve 把节点 draft→ready、门禁 done；reject 把门禁 cancelled、项目 planning → 终态混搭（planning + ready 节点 + applied 变更集）。
- 后果：可运行未批准的树；门禁/变更集/树版本/节点四方不一致；再次 approve 因 tree-changed/门禁不存在永久卡住（plan.js:564-573）。
- 待 TLC 验证：`planVersion:0..2, status:{planning,awaiting-approval,running}` 建模 submit/approve/reject 交错，检查 `ApprovedVersionMatchesStatus`、`AtMostOneGateV`。

**[E-03] 删除项目/节点与在途写竞态 → 行复活与永久孤儿 · S1 · store.js:413-465, 467-501；routes.js:786-796；tools.js:466-475；controller.js:178-190**
- 前置：项目 running（有 in-flight attempt/tick）时删除项目；或删除仍有 open attempt 的节点。
- 轨迹：① deleteProject 先在队列内**物化全部 key**（417-433），再逐表 await 删除，nodes 最先、projects 最后（435-449）；期间在途 attempt 的 putNode/transition 看到 project 仍存在（putNode 只查 project，store.js:361）→ 把一个"已枚举过但已删除"的 node key 重新插入；循环不会再删它 → **项目删完后残留孤儿节点行**。② `tools.orch_project delete` 先 deleteProject 后 forgetProject（tools.js:469-475），与路由注释要求的顺序相反（routes.js:789），窗口更长；controller.forget 只 abort 不等待（178-190）。③ deleteNode 只删节点+边（467-501），不删 attempts/evidence/acceptance_locks；之后 recovery.reconcile 对 open attempt 走 missing-node 分支（recovery.js:61-72）直接 continue、不写 endedAt → attempt 永远 open；且 putAttempt 要求 node 存在（store.js:596-598），事后也无法收口。
- 后果：孤儿行/永久 open attempt；冷启动后判读不一致；重复通知。
- 待 TLC 验证：建模 DeleteProject（拆 N 步）与 WriteNode 交错，检查 `NoRowsAfterDelete`、`OpenAttemptHasNode`。

**[E-04] 节点删除不级联衍生数据且删除不做图不变量校验 · S2 · store.js:467-501**
- 前置：删除有 attempt/证据/验收锁/通知的子节点；或 `cascade:true` 删除根节点。
- 轨迹：删根+cascade → 项目零节点（无根）；validateGraph 只在写节点/边时跑（store.js:208-212, 376-380），删除路径不跑；planSummary/rollup/调度都假设有根（plan.js:480-483；store.js:229-277）。
- 后果：项目进入"无根"非法图，之后任何 putNode 都因 root-count 失败（无法修复，只能删项目重建）；孤儿 attempt 如 E-03。
- 待 TLC 验证：加入 `DeleteRoot`，检查 `SingleRoot` 是否被破坏、是否存在恢复动作。

**[E-05] 提议审批的 expectedVersion 是自证值（快照过期检测恒不触发） · S2 · proposals.js:103-124；120-hub.js:1495-1518；domain.js:207-208；state.js:166-173**
- 前置：节点在其提议 pending 期间被引擎推进状态或改规格。
- 轨迹：proposal.baseNodeVersion 提交时取 node.version（proposals.js:87-89）；UI approve 时把 `expectedVersion=item.baseNodeVersion`（120-hub.js:1503-1506）→ 服务端比较 `expectedVersion !== proposal.baseNodeVersion`（proposals.js:111-114）**两边是同一字段**，永远相等；且 node.version 只在规格字段变更时 +1，普通状态迁移不改 → 即使传真实 node.version 也检测不到状态变化。propagation.execute 完全不校验 version（propagation.js:237-321）。
- 后果：stale-view 名存实亡；人工批准的是旧快照变更却作用于当前树；被批准 patch 直接 `{...node,...patch}` 覆盖期间规格变更（propagation.js:53-71）。
- 待 TLC 验证：建模 `NodeVersion` 不随 status 变，检查 `ProposalStaleGuard` 是否可绕过。

**[E-06] 预算/熔断计数读-改-写丢更新 · S2 · governance.js:93-136；store.js:325-341**
- 前置：maxWorkers ≥ 2（默认 3，scheduler.js:24）时多个节点并发收官。
- 轨迹：settleAttempt 在队列外 getProject+计算 budgetUsed（governance.js:101-104）再 updateProject({budgetUsed})；两个 attempt 同时收官，各自基于同一旧值 → 后写覆盖前写 → tokens 少计。recordResult 的 consecutiveFailures 同理（111-119）：并发失败只 +1 而非 +N → 熔断阈值可能永不触发。
- 后果：预算上限被绕过（少计），"连续失败暂停"活性失效（I-17）；reserveAttempt 用了 mutateProject（73-90）说明作者知道正确做法，settle 没跟上。
- 待 TLC 验证：2 worker 并发结算，检查 `BudgetMonotonic` / `BreakerEventuallyTrips`。

**[E-07] 变更集 apply 是半事务：中途失败留下半应用 + 并发 apply 无互斥 · S2 · changeset-service.js:373-721**
- 前置：changeset 的 ops 含 remove-node（目标节点有子节点，deleteNode 返回 has-children，store.js:483-485）或任一写失败；或同一 changeset 被两个入口并发调用。
- 轨迹：apply 先写 requirements（504-523）→ 逐 op 写节点/边（525-576）→ remove-node 失败直接 return（556-558）：此时前面 ops 已落库、需求增量已写、变更集仍 pending-approval；重试时 `liveHash !== baseHash`（383-387）→ 永久 changeset-stale，树处于"半应用且无树版本记录"。并发 apply 两个都通过起始 hash 校验，都会执行 update-node 的 version+1（544-550）→ 版本双跳；都会写 stale/失效证据（578-627）→ 重复失效。
- 后果：树与树版本/变更集脱钩；决策仍 active 未被消费补偿；后续审批/回滚无依据。
- 待 TLC 验证：建模 apply 的逐 op 失败点，检查 `ApplyAllOrNothing`、`ChangesetStatusMatchesTree`。

**[E-08] 变更集 preview 的隐藏写：可无审批提升 planVersion/approvedPlanVersion · S2 · changeset-service.js:68-104, 284-370；store.js:890-914**
- 前置：任何走 `orch_change preview`（以及 apply/decide 内部复用 ensureBaseline 的路径）的项目，只要 live 树 hash 与 tree_versions[project.planVersion] 不一致（手工编辑节点、旧项目、并发提交）即触发。
- 轨迹：`orch_change preview` → ensureBaseline（286）发现漂移 → 写新 treeVersion（approval:null，76-88）→ 若 version≠planVersion 就 updateProject({planVersion:new, approvedPlanVersion: project.approvedPlanVersion===null?null:new})（90-96）→ **项目 running 且 approvedPlanVersion 指向没有审批绑定的树版本**。同时 sys:plan-approval-vN 门禁仍对应旧 N（plan.js:481），在途人工审批的 expectedVersion 立刻 stale-plan。
- 后果：I-10/I-11 破坏；"preview 只读"的 API 契约被破坏（工具描述 tools.js:358 未声明此副作用）；审批语义被绕过。
- 待 TLC 验证：检查 `ApprovedVersionHasApproval` 在加入 `PreviewBaseline` 动作后是否可达违反。

**[E-09] 迟到 claim：attempt 已收尾仍写入 claim，工具报 accepted · S2 · tools.js:660-687；store.js:121-128, 645-660；attempt.js:637-661, 817-833**
- 前置：worker 调 orch_submit_result 的同时 turn 已结束、引擎在收尾。
- 轨迹：submitResult 先用 getActiveAttemptBySession（过滤 endedAt===null，store.js:124-127）取到 attempt，然后 await validateClaim、再 setAttemptClaim；中间 attempt 可能被 finishBlocked 补上 endedAt（attempt.js:817-827）。setAttemptClaim 只校验 attempt 存在（store.js:648-650），**不校验 endedAt**，照样写 claim；工具返回 `status:'accepted'`（tools.js:678-686），但引擎已按旧 claim/无 claim 判了 blocked/done。
- 后果：worker 认为结果被接收，实际被丢弃且无告警；重试会写新 attemptNo，claim 无法回放。
- 待 TLC 验证：`Claim` 与 `FinishAttempt` 无原子性，检查窗口可达性。

**[E-10] HTTP /node 与 orch_node 的校验/权限漂移（human-only 字段与 version） · S2 · tools.js:50, 523-536；routes.js:1309-1331；domain.js:38-43**
- 前置：任何能进客户端通道的调用方（同源页面/脚本）。
- 轨迹：agent 工具禁止改既有节点的 parentId/kind/scope/executor/system/checks（HUMAN_ONLY_FIELDS，tools.js:50, 530-535），HTTP /node 无此限制 → 一次 node update 可改 kind/parentId 绕过"提议+人工审批"；HTTP 还允许写 version（NODE_SCHEMA 接受，domain.js:207-208），把 CAS 依据改成任意值。
- 后果：human-only 审批面（plan.js:7、tools.js:49-50 注释）被同源写路由绕过；配合 E-01 完全绕过状态机。
- 待 TLC 验证：确定性代码差异；可建模两入口权限集验证 `HumanOnlyFieldsProtected`。

**[E-11] 命令通道无幂等：超时重试=重复执行 · S2 · routes.js:1437-1499；src/client/20-pubsub.js:151-188**
- 前置：SSE 结果超时/断线、用户重试、或客户端重发同一命令。
- 轨迹：/command 只把 commandId 用于回传（1497），**不记录已执行 id**；psSendCommand 在 REQUEST_TIMEOUT_MS 后删 pending 并返回 command-timeout（165-172），服务端 handler 已执行完毕。重复执行后果：project create 建两个项目（id 按时间+随机，routes.js:827-832）；plan/draft 向 planner 投两条 prompt（routes.js:844-884）；retry 第二次 409 可接受；engine start 幂等（controller.js:232）。
- 后果：重复项目/重复规划 prompt；审计两条同语义不同 commandId，无法判定重放。
- 待 TLC 验证：建模 `Retry(cmd)` 两次投递，检查 `AtMostOnceCreate`（无幂等键必违反）。

**[E-12] 质量门禁与人工 pause/stop 并发覆盖项目状态 · S2 · quality.js:172-231；controller.js:242-325**
- 前置：最后一个叶子 done 的同时用户点暂停/停止。
- 轨迹：tick 的 maybeComplete 在 173 读 project.status='running'、178 判 ready、190-193 updateProject({status:'done'})；人工 pause 在 controller.js:250-253 写 paused。两者都进写队列但各自基于旧读 → 顺序决定终态：pause 先写、maybeComplete 后写 → **paused 变 done**；反向则 done 被 paused 覆盖（丢终态）。
- 后果：项目终态不可预期；paused 后再 resume 会重新 tick（controller.js:263-275），已 done 项目又回到 running。
- 待 TLC 验证：检查 `PauseStable` / `DoneTerminal`。

**[E-13] 节点会话并发（不同 driver）双 child + 绑定覆盖/泄漏 · S2 · sessions.js:244-245, 460-531**
- 前置：同一节点被两个 driver（两个工作区会话/热重载前后）同时 session/open，或引擎 attempt 与人工点"对话"并发。
- 轨迹：in-flight key 含 driverSessionId（521），不同 driver 互不等待 → 各建一个 child；先完成者 setNodeChat 绑定（327-332），后完成者覆盖（store.js:518-532 只改 chat 字段）→ 第一个 child 无人引用（会话泄漏）。人工 open 与 isolation attempt 并发：隔离 attempt createIsolatedForNode 不写 chat 绑定（363-403），但 attempt.sessionId 指向副本会话；副本 discard（attempt.js:762-767）后该会话不可再打开，而 session/open 会"优先打开执行会话"（routes.js:709-734）→ 打开失败/空会话。
- 后果：会话泄漏（容量）、节点对话绑定错乱、UI"对话"打开已销毁会话。
- 待 TLC 验证：建模 2 driver×2 open，检查 `AtMostOneChildPerNode`（代码明确允许，属设计取舍，但需与容量/复用不变量一起验证）。

**[E-14] 启动修复绕过写队列并与 resumeAll/路由并发 · S3 · store.js:1136-1146, 221-299；index.js:81-97, 384-429**
- 前置：插件热重载/应用重启；或重启后立刻有请求。
- 轨迹：recomputeContainers 在 withWrite 外调用 rollupAncestors（1141-1144），rollup 内部 getProject/getNode/listNodes（223-256）与 writeNode（271, 280-299）之间可插入队列内的其它写 → 读旧快照写回，覆盖刚发生的节点写；同时 index.js 的修复 IIFE（81-97）与路由注册（384-398）、resumeAll（host-engine.js:398-429）并发。
- 后果：容器状态丢更新/回退；"启动修复幂等"（注释）只在无并发时成立。
- 待 TLC 验证：检查 `ContainerDerived` 在并发写+修复下是否保持。

**[E-15] 通知保留策略会淘汰 pending（违反"未送达不丢"注释） · S3 · store.js:998-1027**
- 前置：某项目通知数超 2000（NOTIFICATION_LIMIT，store.js:26），且 ack/delivered 数量不足以补足超出量。
- 轨迹：retainNotifications 三趟淘汰 ack→delivered→`()=>true`（1007-1020）；注释说"最后才淘汰 pending，避免把还没送出去的通知静默丢掉"，但最后趟**确实淘汰 pending**。flush 每 tick 只发 2 条（notifications.js:12-13, 68-99），积压时 pending 被淘汰。
- 后果：未送达通知静默丢失（I-24 的"不重复"仍成立，"不丢"不成立）。
- 待 TLC 验证：limit=2、6 条 pending 跑保留策略，检查 `PendingEventuallyDelivered`。

**[E-16] pubsub 脏事件缺口：多张表的写不触发 UI 刷新 · S3 · pubsub.js:101-108；audit.js:86-95；store.js:723-832, 858-992**
- 前置：只通过 orch_require/orch_evidence/putMerge 等写数据。
- 轨迹：withPubSub 的 MUTATING 列表（102-108）**不含** deleteEdge/putRequirement/putChangeset/putTreeVersion/putEvidence/putDecision/putAcceptanceLock/putMerge/putEffect/putException → 这些写不发布 project-dirty；SSE 只在其它写（节点/attempt/project/transition）顺带刷新。审计包装 MUTATING（audit.js:87-95）同样漏了这些方法 → 无 `engine:put*`/`tool:put*` 审计。
- 后果：UI 显示滞后（需求/证据/决策/合并记录），审计链缺记录（服务层 audit 部分补偿）。
- 待 TLC 验证：非状态机问题，静态清单核对（已核对）。

**[E-17] 审计 actor/source 错位与路由审计缺口 · S3 · index.js:106-108, 308, 363-381；routes.js:1410, 641-644；plan-approver.js:405-486**
- 前置：人工通过 HTTP 批计划/变更集。
- 轨迹：planService=createPlanService({store: toolStore})（index.js:308），toolStore 由 withAuditStore(store, audit, {actor:{kind:'agent'}, source:'tool'}) 包装（106-108）→ 人工批准产生的 putNode/updateProject 审计记为 **agent/tool**；路由层另记 `http:action:approve-plan` actor=user（routes.js:1415-1429）。actorOf 恒 `kind:'user'`（641-644），即使命令来自 agent 会话。AUDITED_ROUTES 不含 changeset/audit/evidence（1410）。
- 后果：审计不能作为"谁批的"的可靠证据（与 decision.approver.kind=human 矛盾）。
- 待 TLC 验证：非状态机问题，证据为代码差异（已核对）。

**[E-18] 客户端命令 pending/订阅生命周期丢结果 · S3 · src/client/20-pubsub.js:98-118, 151-188；routes.js:1539-1608；pubsub.js:23-35**
- 前置：SSE 重连、两个标签页、或 120ms debounce 窗口内多次写。
- 轨迹：psConnect 先 psClose 再新建（69-85）；服务端 attach 直接 subscribers.set(clientId, entry)（pubsub.js:27），旧连接若尚未 abort 则其 detach 因 identity 不符不会删新条目 → 旧流残留（心跳继续）；重连瞬间发出的命令，command-result 可能推到旧 send（closed 检测只在 sendTo 抛错时，pubsub.js:52-64），客户端 pending 超时；state 推送 120ms 合并（routes.js:1539-1546）跳过中间态。
- 后果：命令结果丢失（UI 显示 command-timeout 而实际已执行，叠加 E-11）；订阅表泄漏。
- 待 TLC 验证：建模 2 client/1 重连，检查 `CommandResultExactlyOnce`。

**[E-19] 项目设置合并丢更新 + openProject upsert · S3 · routes.js:797-808；tools.js:453-465；store.js:325-355**
- 前置：两个入口并发改同一项目 settings；或同 id 再次 openProject。
- 轨迹：路由/工具都先读 found.project.settings 旧值，再 `{...old,...patch}` 作为整个 settings 写（路由 803-805；工具 460-462）；updateProject 的队列内读是最新，但 patch.settings 是**旧合并结果** → 后写覆盖先写。openProject 无存在性检查（343-355）→ 同 id 静默覆盖整条项目记录（planVersion/status/settings 全重置）；id 由时间+6 位随机生成（routes.js:827-829）。
- 后果：设置丢字段；项目记录可被覆盖（概率极低但无防护）。
- 待 TLC 验证：两个 set-settings 并发，检查 `SettingsPreserved`。

**[E-20] /retry /gate /engine 的语义与身份不一致 · S3 · routes.js:1128-1145, 1152-1177, 1259-1287；tools.js:621-623**
- 前置：通过不同入口做同一件事。
- 轨迹：① /retry 只做 blocked→ready，**不 resolve 该节点 open 异常**（工具会，tools.js:621-623）→ 异常队列永久残留；② /gate 的 by 直接来自请求体（routes.js:1165），不校验身份，审计 by 可伪造；③ /engine 从 **body.sessionId** 取身份（routes.js:1271-1274），而 /session/open 从**顶层 body.sessionId**（dispatch 传入，routes.js:1643）——客户端只在 payload 里也带一份才不 403（120-hub.js:1471-1476）；自动 startEngine（plan 批准/变更集 apply）走 withDriver 自行 ensureDriver+心跳（host-engine.js:362-380），**绕过租约"人工动作须来自持有者"的语义**（lease.js:1-6）。
- 后果：同一操作不同入口行为/审计/授权不一致。
- 待 TLC 验证：授权模型建模为两组前置条件，检查 `HumanActionAuthorized` 是否被自动 start 违反。

**[E-21] 审批员内存 inFlight 与重启：审批"进行中"状态丢失 · S3 · plan-approver.js:109-118, 547-566；index.js:86-92**
- 前置：审批员子会话运行中插件重载/应用重启。
- 轨迹：inflight 是内存 Map（plan-approver.js:116），重启丢失；门禁节点仍 awaiting-human（plan.js:484-516），启动修复只处理 sys:plan-final-review-v* 的 running（index.js:86-92），不处理 plan-approval 的"审批中"。UI 的 state.approval.inFlight 变 false（routes.js:589-602）。
- 后果：自动审批进行中事实不可恢复；终审门禁 running 会被收敛（设计已考虑），计划门禁没有对应机制。
- 待 TLC 验证：检查 `ApprovalInFlightRecoverable`。

**[E-22] attempt 摘要化会改写 evidence 字段（回放/审计依赖） · S4 · store.js:24, 553-583**
- 前置：同一节点 attempt 数超过 5（ATTEMPT_FULL_KEEP）。
- 轨迹：summarizeAttempt 把 attempt.evidence 改成 `{baselineId, summary:true}`（563-567）、result 截断（557-563）。evidence 表独立保留，但依赖 attempt.evidence 的路径（审计/UI 详情/回放绑定）在第 6 次 attempt 后拿不到 files/checks。
- 后果：历史 attempt 不可完整回放（不影响 evidence 链）。
- 待 TLC 验证：非并发问题；检查 `AttemptHistoryReplayable` 在保留策略下的有界性。

**[E-23] state 载荷泄露 live 会话 id（配合 body 声明 sessionId 的认证模型） · S4 · routes.js:150-217, 604-634；index.js:227-237**
- 前置：能访问客户端通道（同源/被授权的页面脚本）。
- 轨迹：state 返回每个 attempt 的 sessionId/parentSessionId（routes.js:167-183）、node 的 chat 字段（620）、context.driverSessionId（625）；而 authorize 只校验"body 里给的 sessionId 是 live 且能解析 cwd"（269-283；index.js:227-237）。拿到这些 id 后可用 /session/open 通过 ownedProject 校验。
- 后果：认证模型等同"知道 id 即可用"；在 carrier 只保证 Host/Origin/peer 的前提下，同源脚本可横向使用会话身份。
- 待 TLC 验证：建模"身份=可声明的 live id"，检查 `SessionImpersonation` 可达性（依赖宿主 carrier 隔离假设，需单独确认）。

**[E-24] PROJECT_SCHEMA 静默归一非法 status · S4 · domain.js:14, 164；controller.js:263**
- 前置：任何写 project 的入口传入 awaiting-continue 或拼错的状态。
- 轨迹：PROJECT_SCHEMA.parse 对未知 status 不报错，归一为 'planning'（domain.js:164）；controller.resume 检查 'awaiting-continue'（controller.js:263）但该值从不落库 → 分支是死代码；拼错状态会把运行中项目静默写成 planning（不再派发，不报错）。
- 后果：状态机"非法迁移报告"缺失；错误被吞。
- 待 TLC 验证：检查 `StatusDomainRespected`（写入口 schema 应拒绝域外值）。

**[E-25] meta write:seq 只在单实例内近似单调 · S4 · store.js:92-96, 198-205**
- 前置：多实例/热重载重叠、或 meta 表不可用。
- 轨迹：bumpWriteSeq 是队列内 get+1 put（201），但它是"观测序号"：不写业务记录、失败吞掉（202-204）、meta 缺失整体跳过（95）。两个实例各自递增 → 序号重复/回退。
- 后果：若用于调试比对会误判顺序；不影响一致性。
- 待 TLC 验证：非必要；说明其不应进入不变量。

---

## 6. TLA+ 建模建议

### 6.1 模型边界与常量

- 节点：`Nodes = {n1,n2}`（再加 1 个 `sys` 门禁节点 `g`），状态取 `{draft,ready,queued,running,verifying,awaiting-human,blocked,done,stale,failed}`。
- 项目：`Projects = {p}`；状态 `{planning,awaiting-approval,running,paused,done}`；`planVersion ∈ 0..2`、`approvedPlanVersion ∈ {null,1,2}`（**故意不强制 =planVersion**，用于暴露 E-08）。
- 会话：`Drivers = {d1}`，`Children = {c1,c2}`（c2 用于 E-13 并发创建）。
- writer 队列：两种粒度二选一——
  - **粗粒度**（先跑）：`Write(method, args)` 原子动作，仅在 `WriterBusy=FALSE` 时可执行，用来验证"单队列下不变量仍被业务级交错破坏"；
  - **细粒度**（第二版）：把 plan.submit/approve/apply 拆成多步 `SagaStep`，队列只串行每步 → 直接暴露 E-02/E-07/E-03。
- 时间：整数 `Now ∈ 0..N` + 显式 `Tick` 动作，租约/过期用 `expiresAt ≤ Now` 判定（不引入真实时钟）。
- 布尔抽象：`meterOK`、`capacity = 2`、`maxAttempts = 2`、`leaseTTL = 2 ticks`、`decisionTTL = 2 ticks`。
- 对称性：`SYMMETRY NodeSym` 对 Nodes 置换（引入 2 worker 时禁用对称）。

### 6.2 变量

```
projStatus, planVersion, approvedPlanVersion, gateExists, gateStatus,
driverLease, leaseGen,
nodeStatus, nodeVersion, lastAttemptId, blockedReason, staleReason,
attempts (nodeId → [attemptNo, endedAt|NULL, claim]),
sessions (childId → {parent, node, pinned}),
changesets (id → {status, baseHash, toHash, decisionId}),
treeVersions (v → {hash, approval}),
decisions (id → {status, subjectHash, expiresAt, approvals, required}),
proposals (id → {status, baseVersion, appliedAt, gateId}),
engineRunning, tickInFlight, dispatching (set),
queue（仅细粒度版）, adminActionInFlight
```

### 6.3 动作（与 §1 入口一一对应）

`HttpProjectCreate|Delete|UpdateSettings`、`HttpNodeWrite(action,status)`、`ToolNodeWrite`、
`PlanSubmit`、`PlanApprove(by ∈ {human,agent})`、`PlanReject`、`PlanResubmit`、
`FinalReviewBegin|Finish`、`ChangesetPreview`、`ChangesetDecide`、`ChangesetApply`、
`ProposalSubmit|Decide|Snooze|Expire`、`PropagationExecute`、`GateDecide`、
`EngineStart|Pause|Resume|Stop|Step`、`NodeRetry`、
`Tick`（调度：select candidates → CAS queued）、`Dispatch(n)`、`AttemptStart`、`AttemptClaim`、
`AttemptVerifyPass|Fail|Exhaust`、`AttemptFinish`、`Recovery`、`Watchdog`、`Heartbeat`、`LeaseExpire`、
`MergeEnqueue|MergeProcess`、`QualityGate`、`DeleteProject|DeleteNode`、`Crash`、`Reload`。

### 6.4 关键 Invariant（映射 §4）

```
DoneRequiresPass         == ∀ n: nodeStatus[n]="done" ⇒ ∃ a: attempts[n][a].endedAt≠NULL ∧ claim="done"   (I-01)
TransitionTableRespected == ∀ 状态变化: (from,event) ∈ TRANSITION_TABLE                                     (I-04)
LateEventIgnored         == attemptId≠lastAttemptId ∧ from∈{running,verifying} ⇒ UNCHANGED                  (I-05)
BlockedHasReason         == nodeStatus="blocked" ⇔ blockedReason≠NULL                                       (I-02)
SingleRoot / GraphValid  == validateGraph(nodes, edges)                                                     (I-08)
ApprovedVersionBound     == projStatus="running" ⇒ treeVersions[approvedPlanVersion].approval≠NULL          (I-10, E-08)
PlanGateMatchesVersion   == projStatus∈{awaiting-approval,running} ⇒ gateExists(planVersion) ∧ gateStatus 合法 (I-12)
TreeVersionImmutable     == ∀ v: 写入后 hash 不再改变；同一 v 只允许一个 hash                               (I-13)
EvidenceChain            == ∀ i>0: evidence[i].prevHash = evidence[i-1].recordHash                          (I-14)
DecisionSingleUse        == consumed 的 decision 不再被任何 apply 使用；now<expiresAt                      (I-15)
HumanOnlyHighRisk        == risk≥high ∧ approver≠human ⇒ approvals ≥ required                               (I-16)
NoOrphanRows             == project 已删 ⇒ 无任何行；node 已删 ⇒ 无 open attempt                             (I-23, E-03/04)
SingleWriter             == 队列上同时至多一个写（细粒度：saga 步骤可交错但每步串行）                       (I-25)
NoZombieActive           == status∈{queued,running,verifying} ⇒ 存在对应 in-flight attempt 或调度动作        (E-01)
BudgetMonotonic          == budgetUsed.tokens 只增；并发结算不丢                                             (I-17, E-06)
ContainerDerived         == 容器状态 = rollup(子孙、排除 system)                                            (I-09, E-14)
NoResurrectAfterDelete   == 所有写动作前置 projectExists；delete 后写集合为空                                (E-03)
```

### 6.5 活性（<>[] / []<>）

```
PlanApprovalProgress   == projStatus="awaiting-approval" ~> (projStatus="running" ∨ projStatus="planning")
ApprovedPlanRuns       == projStatus="running" ∧ engineRunning ~> ◇(∃ n: nodeStatus[n]∈{queued,running})
RetryEventuallyResumes == nodeStatus="blocked" ∧ NodeRetry ~> ◇(nodeStatus ∈ {ready,queued})
LeaseRenewed           == engineRunning ~> □(¬leaseExpired)
NoStuckSaga            == PlanSubmit/ChangesetApply 开始 ⇒ ◇(完成 ∨ 明确失败码)          -- E-02/E-07 反例
NotifyEventuallyDeliv  == pending ⇒ ◇delivered ∨ ◇acked                                    -- E-15 反例
TickExclusive          == □(tickInFlight ⇒ ¬tickInFlight')
```

### 6.6 建议规模与跑法

1. **M1（先跑，找 E-01/E-02/E-03/E-12）**：1 project、2 node（1 task + 1 gate）、1 driver、1 tick、planVersion 0..2、无真实时间（租约恒真）。状态量预计 10^5–10^6。
2. **M2（E-05/E-06/E-13）**：2 driver、2 child、2 并发 attempt、capacity=2、budget 2 维。
3. **M3（E-07/E-11/E-18）**：1 changeset、2 并发 apply、command 重发（`Retry(cmd)` 两次）、decision 过期。
4. **M4（E-03/E-04/E-14）**：把 DeleteProject/DeleteNode 拆 3 步 + `Crash/Reload`，检查 `NoOrphanRows`。
5. 用 `CONSTANT` 参数化 TTL/Tick 数，避免把真实毫秒引入；先验证"业务交错"再加水时间。
6. 每个漏洞 ID 对应一个 `Prop_Exxx == ¬Invariant` 的 `INVARIANT` 或 `PROPERTIES`，跑通后回填 §5 的「待 TLC 验证」结论。

---

## 7. 与其它子系统的接口

### 7.1 调用关系（谁调用谁）

```
index.js（装配）
 ├─ openDomain/closeDomain ──────────────── storage 子系统（domain-open.js）
 ├─ createStore → withPubSub → (engineStore|toolStore = withAuditStore) ─ store 子系统
 ├─ createHub（pubsub） ─────────────────── SSE 客户端
 ├─ makeToolDefinitions（19 个 orch_* 工具）
 │    ├─ planService（plan.js）           ← orch_plan
 │    ├─ proposalService（proposals.js）  ← orch_propose / 路由 /proposal
 │    ├─ changesetService                 ← orch_change / 路由 /changeset
 │    ├─ auditReviewService / blindReviewer / effectLog / exceptionQueue
 │    └─ planApprover.reviewPlan          ← orch_plan 提交后自动审批（子代理）
 ├─ makeRouteHandlers（19 条路由）        ← 客户端 100-panel/120-hub
 │    ├─ engineService（host-engine → controller/scheduler/attempt/merge/recovery/watchdog/governance）
 │    ├─ propagationService（/proposal、/gate）
 │    ├─ openSession（sessions.js）       ← /session/open
 │    └─ ensureDriver / ensurePlanner（driver.js / project-agent.js）← /session/ensure、/plan/draft
 └─ createHostEngine
      ├─ executor（attempt.js）→ ensureSession → sessions.js
      ├─ recovery / watchdog / notifications / qualityGate / mergeService / governor
      └─ turnPort（subagents.sendMessage）→ 宿主子代理
```

方向约定：
- **向下只经 store**：engine/plan/changeset 不直接 import 宿主包，写一律 `store.*`（store.js:1 注释）。
- **store 是唯一 writer**（进程内）；engine/plan/tools/routes 都只是 store 调用方——但 §1.2 表说明有 10+ 个写 node.status 的调用方。
- **tools 与 routes 共用服务**（planService/changesetService/proposalService），但 store 包装层级不同：
  routes 拿 pubsub 包装的 store（index.js:363-364），tools 拿 audit+pubsub 的 toolStore（index.js:336-337），
  engine 拿 engineStore（index.js:107, 290）→ 同一写在不同入口的审计 actor/source 不同（E-17）。
- **客户端只经 HTTP/SSE**：写走 `POST /command`（13 类型 + ui-action），读走 SSE `/subscribe` + 一次性 GET `/state`（降级）。

### 7.2 共享持久化字段/表（跨子系统语义）

| 表 | 键 | 本子系统写入点 | 其它子系统消费者 | 语义/风险 |
|---|---|---|---|---|
| projects | projectId | openProject/updateProject/mutateProject；plan.touchProject；controller.pause/resume/stop；quality；governance | 全部服务读 | status/planVersion/approvedPlanVersion/driverLease/settings/budgetUsed（E-02/E-06/E-08/E-12） |
| nodes | projectId/nodeId | putNode/transition/deleteNode；plan/attempt/merge/propagation/changeset/recovery/controller/index 修复 | scheduler/attempt/watchdog/UI/quality | 11 个写入口（§1.2）；version 语义（E-01/E-05） |
| edges | projectId/edgeId | putEdge/deleteEdge；plan/changeset | scheduler 依赖判定、impact 传播 | 删除不做图校验（E-04） |
| attempts | projectId/nodeId/attemptNo | putAttempt/setAttemptClaim；attempt/recovery | watchdog/recovery/UI/session-open/预算 | endedAt 在途判定、claim 迟到（E-09）、摘要化（E-22） |
| notifications | projectId/dedupeKey | putNotification/ackNotification；attempt/merge/quality/recovery/notifications | UI/planner followup | 保留策略（E-15） |
| proposals | proposalId | putProposal；proposals/propagation | 路由 /proposal /impact、UI | expectedVersion 自证（E-05） |
| changesets | projectId/changesetId | putChangeset；plan/changeset-service | 路由 /changeset、plan 审批 | 非事务 apply（E-07）、baseline 隐藏写（E-08） |
| tree_versions | projectId/version | putTreeVersion；plan/changeset-service | plan 审批绑定、quality/UI | approval 绑定（I-11）、不可变（I-13） |
| evidence | projectId/evidenceId | putEvidence；attempt/evidence-collector/invalidation | 进度/质量/回放/证据链 | 哈希链（I-14）、失效传播 |
| decisions | projectId/decisionId | putDecision；plan/plan-approver/changeset-service/audit-review/blind-review | 审批/审计/度量 | nonce/expiry/单次消费（I-15/I-16） |
| acceptance_locks | projectId/nodeId | putAcceptanceLock；merge.lockAcceptance | drift sweep、UI | 文件哈希锁（E-16 事件缺口） |
| merges | projectId/mergeId | putMerge；merge | UI/质量/异常 | 更新分支不 bump seq（store.js:807-823） |
| effects | projectId/effectId | putEffect；merge/propagation/attempt | 幂等检查 | key 幂等 |
| exceptions | projectId/exceptionId | putException；host-engine/merge/tools.retry | UI/异常队列 | 关闭入口不一致（E-20） |
| meta | write:seq | bumpWriteSeq | 无（观测） | 单实例近似（E-25） |

### 7.3 需要下游子系统确认的接口假设

1. **engine**：`store.transition` 的 `expectedStatus` 是引擎唯一真实 CAS；引擎不应假设"写成功=状态没被别人改"，尤其 putNode 可绕过迁移表（E-01）。attempt.js 收尾的多段写需要与 merge/quality 的不变量一起验证（E-07/E-12）。
2. **plan/approval 子系统**：`planVersion` 只能由 submitPlan +1 的假设**不成立**（changeset-service.js:88-96 也会改）；`approvedPlanVersion` 不等于"有人批过"（E-08）；审批前置检查需补"写前 CAS"（E-02）。
3. **UI/客户端子系统**：SSE 只保证"最终一次快照"，不保证中间态；commandId 不是幂等键（E-11/E-18）；按钮 busy 只是客户端去抖，不能代替服务端幂等。
4. **storage 子系统**：domain.open 的 already-open 重试与 close 幂等是跨 fiber 唯一保护（domain-open.js）；多实例同时打开同一 domain 的行为（谁赢/数据可见性）本仓库未被测试覆盖，需确认后再决定是否需要跨进程锁。
5. **audit 子系统**：审计 actor/source 由包装层决定，不反映真实发起人（E-17）；若审计用于追溯"谁批的"，需以 decision.approver 为准而非 store 审计。

---

### 附：本次分析读取的主要代码位置（便于复核）

`src/host/store.js:66-71, 198-205, 221-299, 305-465, 467-501, 589-660, 683-832, 834-992, 1002-1185`；
`src/host/routes.js:269-301, 604-746, 748-1407, 1410-1430, 1437-1608, 1659-1728`；
`src/host/tools.js:47-64, 367-1157, 1166-1263`；`src/host/domain.js:8-46, 153-272, 779-812, 884-1228`；
`src/host/domain-schema.js:20-69`；`src/host/domain-open.js:107-222`；
`src/host/sessions.js:244-531`；`src/host/project-agent.js:107-229`；`src/host/driver.js:34-94`；
`src/host/pubsub.js:13-158`；`src/host/audit.js:33-127`；`index.js:55-451`；
`src/host/engine/state.js:14-181`；`src/host/engine/controller.js:19-353`；
`src/host/engine/host-engine.js:90-437`；`src/host/engine/scheduler.js:24-299`；
`src/host/engine/recovery.js:26-164`；`src/host/engine/watchdog.js:15-213`；
`src/host/engine/attempt.js:92-919`；`src/host/engine/merge.js:45-495`；
`src/host/engine/propagation.js:36-323`；`src/host/engine/proposals.js:32-197`；
`src/host/engine/changeset-service.js:49-984`；`src/host/engine/decision.js:16-277`；
`src/host/engine/quality.js:154-234`；`src/host/engine/governance.js:26-138`；
`src/host/plan.js:114-816`；`src/host/plan-approver.js:75-566`；`src/host/project-settings.js:26-175`；
`src/client/120-hub.js:1024-1635`；`src/client/20-pubsub.js:12-225`；`src/client/70-request.js:13-52`；
`src/client/100-panel.js:12-40`；`src/client/00-header.js:50-80`。
