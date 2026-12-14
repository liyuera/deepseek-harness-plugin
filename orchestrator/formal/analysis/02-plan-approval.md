# 02 · 计划 / 审批 / 决策 / 策略（含提议与传播门禁）子系统分析

> 子系统归属：**计划与审批**。交付给 TLA+ 总规范的第 2 号输入。
> 分析对象（相对仓库根）：`src/host/plan.js`、`src/host/plan-approver.js`、`src/host/plan-prompt.js`、
> `src/host/engine/decision.js`、`src/host/engine/policy.js`、`src/host/engine/proposals.js`、
> `src/host/engine/propagation.js`、`src/host/engine/changeset-service.js`（审批/决定相关部分）、
> `src/host/tools.js` 中 `orch_plan/orch_change/orch_propose/orch_review/orch_audit` 入口、
> `src/host/routes.js` 中 plan/approval/decision 路由、`src/host/engine/tree-version.js` 的哈希投影。
>
> 方法：静态读码（含调用链）+ 用仓库真实 store/plan service 在 /tmp 写 4 组可执行探针（覆盖附录 A 的 A–Q 场景；
> fakeDomain 与 `test/plan*.test.js` 同构），对竞态/崩溃窗口做确定性交错复现；不跑全量 npm test。
> 验证基线：`node --test test/plan.test.js test/plan-changeset.test.js test/plan-two-agent.test.js
> test/plan-approver.test.js test/decision.test.js test/policy.test.js test/engine-proposals.test.js` → **69 pass / 0 fail**。
> 本文所有 [ID] 漏洞均附代码位置与复现探针编号；**均待 TLC 验证**（建立模型后求反例或证伪），探针只证明「存在触发轨迹」，不代替穷举。

---

## 0. 结论速览（给合并者）

1. **计划审批不是「一次原子提交」**：`approvePlan` 在提交阶段没有任何 CAS/版本复核，且把「项目里所有非系统 draft 节点」置 ready。
   与并发的 `submitPlan` 交错时，**未被审批的 plan v(N+1) 节点会被置 ready 并被引擎派发**（PLAN-01，S1，探针 A 已复现）。
2. **计划审批可以被「绕开」，而不是被「攻破」**：`orch_node`（工具）与 `POST /node`（HTTP）都能在项目 running 后新增/改写可执行节点，
   `status:'ready'` 直接进调度；HTTP 路由甚至不执行 tools 侧的 human-only 字段/终态守卫（PLAN-02，S1）。
3. **所有多写序列都不是事务**：submit/approve/reject 各由 6–10 次独立 store 写组成，项目行永远最后写。
   中间崩溃/失败会留下「已 applied 的变更集 + planning 的项目」「已 done 的门禁 + 未批准的树」「rejected 的变更集 + running 的项目」等
   安全状态不一致（PLAN-03，S2，探针 P）。
4. **approve / reject / 双批准 / 双提交之间没有互斥**：并发时后写覆盖先写，驳回可被批准覆盖（反向也可），
   并发两个不同计划提交会留下**两棵计划混合的树**并让审批永久 `tree-changed`（PLAN-04/05/06，S2，探针 B/I/J/Q）。
5. **审批决策（decision）对 plan 类型是「只写不验」**：plan approve 决策从不 `verifyDecision`、从不 `consumeDecision`，
   执行侧（scheduler）只检查 `approvedPlanVersion > 0`，不校验 approved 树哈希（PLAN-08，S2）。
6. **提议（proposal）路径可以改已批准计划的 checks/scope**：一次人工批准 + propagation auto 立即应用，**不经过 policy 引擎/风险分级/双人复核**，
   planVersion/treeVersion 也不推进（PLAN-10，S2）；且同一 `(nodeId, changeClass)` 的 pending 提议会被后来者**原地改写 patch**，
   人工看到的内容与最终应用的内容可以不同（PLAN-09，S2，探针 L）。
7. **双人复核（P6-19）是「一个决策里写两票」**：没有两票的独立持久记录、没有 nonce 校验、没有并发单飞；
   并发 `reviewPlan` 会派出多个审批员并互相覆盖内存 inflight 状态（PLAN-05，S2，探针 N）。
8. **审批员子代理被 pin 成 workspace-write 且没有工具白名单**：审批的是「模型生成的计划文本」，存在提示注入→改仓库/放行的现实面（PLAN-11，S2）。
9. **决策/提议的 TTL 定时器全部未接线**：`expireDecisions`、`proposalService.expire/sweep/wakeSnoozed` 在 src 中**没有任何调用方**，
   active escalate 决策永久 active、snoozed 提议永久 snoozed（PLAN-14，S3）。
10. **审计分离对 agent 开放**：`orch_audit review` 用 `actor:{kind:'human'}` 写审计复核决策；`orch_change decide` 把 agent 会话
    记成 `approver.kind='human'`（PLAN-12/15，S2/S3）。
11. **「人工确认」节点实际上不是人**：计划里的 `kind:'gate'|'human'` 非系统节点由审批子代理执行并在 claim 后直接 done（PLAN-18，S3）。
12. 最严重优先级：**PLAN-01 / PLAN-02（S1）> PLAN-08 / PLAN-09 / PLAN-10（S2 审批绑定与策略绕过）> PLAN-03 / PLAN-04 / PLAN-06（S2 状态不一致）**。

---
## 1. 状态机清单

### 1.0 触发指令 / 事件全集（先枚举，后面各表引用）

| 类别 | 触发 | 入口（代码位置） | 作用到 |
| --- | --- | --- | --- |
| agent tool | `orch_plan`（submit + 同步触发 auto 审批） | `src/host/tools.js:1105-1157`；`src/host/plan.js:373` | M-PROJ / M-PLANV / M-REVIEW |
| agent tool | `orch_change` preview/decide/apply/list/get | `src/host/tools.js:791-839` | M-DEC / M-CS |
| agent tool | `orch_propose` submit | `src/host/tools.js:720-763` | M-PROP |
| agent tool | `orch_review` blind/list | `src/host/tools.js:967-982` → `src/host/blind-reviewer.js:96` | M-REVIEW（盲评旁路） |
| agent tool | `orch_audit` list/review/verify-log | `src/host/tools.js:990-1021` | M-DEC（audit-review 旁路） |
| agent tool | `orch_node` create/update/delete | `src/host/tools.js:502-554` | M-PROJ/M-PLANV（**绕过审批**） |
| HTTP | `POST /api/orchestrator/action` `approve-plan` / `reject-plan` | `src/host/routes.js:892-948` | M-PROJ / M-PLANV / M-DEC |
| HTTP | `POST /api/orchestrator/plan/draft` | `src/host/routes.js:844-884`；`src/host/plan-prompt.js:59` | M-PROJ（planning 提示词排队） |
| HTTP | `POST /api/orchestrator/proposal` approve/reject/snooze（批准后立刻 execute） | `src/host/routes.js:1184-1232` | M-PROP / M-PROP-GATE |
| HTTP | `POST /api/orchestrator/gate` approve/reject（影响门禁） | `src/host/routes.js:1152-1177` → `src/host/engine/propagation.js:169` | M-PROP-GATE |
| HTTP | `POST /api/orchestrator/changeset` decide/apply | `src/host/routes.js:956-1002` | M-DEC / M-CS |
| HTTP | `POST /api/orchestrator/audit` review | `src/host/routes.js:1004-1035` | M-DEC（audit-review） |
| HTTP | `POST /api/orchestrator/node` create/update/delete | `src/host/routes.js:1290-1332` | M-PROJ（**绕过审批，且弱于 tools 守卫**） |
| HTTP | `POST /api/orchestrator/engine` start/pause/resume/stop/step/continue | `src/host/routes.js:1259-1287` | M-PROJ（running/paused） |
| UI action | 计划门禁「批准/驳回」、提议「批准/驳回/稍后」、变更集「批准/驳回」、影响门禁「批准/驳回」、审计「复核」 | `src/client/100-panel.js:296-303,736-746,455-456,529-530`；`src/client/120-hub.js:1614,1504-1517,1538-1574,1600-1621,2006-2007` | 上述 HTTP |
| 审批员子代理事件 | `startActivation` 成功/失败、child live、结构化结论、文本兜底解析、TIMEOUT、dispose | `src/host/plan-approver.js:256-373,375-382,420-487` | M-REVIEW |
| 定时器 | plan-approver 180s 硬超时；`AbortSignal.timeout(180s)`；盲评 180s；引擎 tick 2s；租约 30s/90s | `src/host/plan-approver.js:19,260-262,328-358`；`src/host/blind-reviewer.js:15,111-113`；`src/host/engine/controller.js:19`；`src/host/engine/lease.js:9-11` | M-REVIEW / M-PROJ |
| 未接线定时器 | decision TTL 24h、proposal TTL 24h、snooze 2h | 定义于 `src/host/engine/decision.js:19-20,264-271`、`src/host/engine/proposals.js:17,158-176`；**无调用方** | M-DEC / M-PROP（活性缺口） |
| 崩溃/重启 | 进程崩溃后 store 只保留已落库前缀；`index.js:81-97` 启动修复（仅 `sys:plan-final-review-v*` running→blocked）；`src/host/engine/recovery.js:131-160` 只对 task/review 对账 | `index.js:78-97`、`src/host/engine/recovery.js:52-162` | M-PROJ / M-REVIEW / M-PLANV |
| 引擎 tick | 每 2s `planTick` 读取 project.status/approvedPlanVersion/节点状态 | `src/host/engine/scheduler.js:145-210,252-258` | M-PROJ（把审批结果转化为派发） |
| 其它子系统 | 变更集 apply / 提议传播 / 合并 / 质量门禁 写项目与节点 | `src/host/engine/changeset-service.js:373-721`、`propagation.js:237-321`、`quality.js:172-229` | M-PROJ / M-PLANV |

**状态全集（本子系统相关）**

- 项目 `project.status`：`{planning, awaiting-approval, running, paused, done}`（`src/host/domain.js:14`）。代码里还接受 `awaiting-continue` 作为 resume 前置（`src/host/engine/controller.js:263`），但它不在枚举内、也没有写入方 → 死状态。
- 节点/门禁 `node.status`：`{draft, ready, queued, running, verifying, awaiting-human, blocked, done, failed, cancelled, stale}`（`src/host/domain.js:16`）。计划/终审/影响门禁沿用同一枚举。
- 决策 `decision.status`：`{active, consumed, expired, revoked}`（`src/host/engine/decision.js:18`）；`expired` 无产出路径。
- 变更集 `changeset.status`：`{draft, pending-approval, applied, rejected, superseded}`（`src/host/engine/changeset.js:23`）。
- 提议 `proposal.status`：`{pending, snoozed, approved, rejected, expired, superseded}`（`src/host/domain.js:275`）；`expired`/`superseded` 无产出路径。
- 审批员子会话（内存）：`inflight: Map<projectId,{planVersion,sessionId,startedAt,label}>`（`src/host/plan-approver.js:109-118`），无持久状态。

### 1.1 M-PROJ：项目状态 × 计划版本机

关键持久字段：`project.status`、`project.planVersion`、`project.approvedPlanVersion`、`project.planApprovals`（最多 20 条，`plan.js:702-712`）、`project.brief`、`project.plannerSessionId`、`project.driverLease`。

| from | 触发/命令 | guard（代码里实际检查的） | to | 副作用/持久化写入 | 代码位置 |
| --- | --- | --- | --- | --- | --- |
| planning | orch_plan → `submitPlan` | 仅 `validatePlan`（V 规则）+ NODE_SCHEMA；**不检查当前 project.status** | awaiting-approval | 写计划节点(draft)/边；取消旧 plan 门禁；写 requirements；写 changeset(pending-approval)；写 treeVersion(v=planVersion+1)；写 `sys:plan-approval-vN`(awaiting-human)；最后 updateProject{planVersion,status,approvedPlanVersion:null,brief} | `plan.js:373-555`（顺序：433-438 取消旧门禁、439-446 节点/边、459-462 需求、463-465 变更集、466-479 树版本、480-516 门禁、517-527 项目） |
| awaiting-approval | orch_plan → `submitPlan`（修订） | 同上（不看 status，不看是否有审批 in-flight） | awaiting-approval（version+1） | 同上；**旧 pending 变更集不关闭** | 同上；探针 F |
| running / paused / done | orch_plan → `submitPlan` | **无状态守卫**（running 时会把执行中的节点覆盖成 draft） | awaiting-approval | 同上；approvedPlanVersion 归 null | 同上；探针 K |
| awaiting-approval | HTTP approve-plan → `approvePlan` | status==awaiting-approval、expectedVersion（可缺省=当前版本）、gate 存在、可选树哈希==boundTreeVersion.hash、policy 非 reject | running | 写 decision(approve)；revoke 旧 escalate；**所有非系统 draft 节点→ready**；gate→done；changeset→applied；treeVersion.approval={decisionId,contentHash}；planApprovals push；updateProject{status:running,approvedPlanVersion=**捕获时的**planVersion,planApprovals} | `plan.js:557-734`（守卫 558-573；decision 634-671；ready 672-680；gate 681；绑定 683-701；项目 713-722） |
| awaiting-approval | HTTP reject-plan → `rejectPlan` | status、expectedVersion、gate 存在（**不检查 gate.status**） | planning | 写 reject decision 并 consume；gate→cancelled+lastFail；changeset→rejected；updateProject{status:planning,approvedPlanVersion:null} | `plan.js:736-807` |
| awaiting-approval | plan-approver `reviewPlan`（agent） | status==awaiting-approval、driver resolver、policy 判定：approve→approvePlan(by:agent)；escalate 且仅 P-08+high→第二名复核；否则 needs-human | running 或保持 awaiting-approval 或 planning（agent 驳回） | 同 approve/reject + 审计 + 门禁 lastFail 注解 | `plan-approver.js:170-537` |
| awaiting-approval | 审批员超时/不可用/解析失败 | 无（fallback） | awaiting-approval | 写 gate.lastFail（仅当为空）、审计 fallback；dispose 子会话 | `plan-approver.js:214-230,347-382` |
| running | engine controller start/step（HTTP /engine） | 驱动租约授权；status==running；`approvedPlanVersion>0` | running | 对账、开 timer、tick | `src/host/engine/controller.js:225-239`；`scheduler.js:252-258` |
| running | engine tick（2s） | `project.status==='running' && approvedPlanVersion>0 && driver live && 租约未过期` | running | 就绪叶子→queued→running…（任务状态机属子系统 C） | `scheduler.js:145-210,252-258` |
| running | HTTP /engine pause / governor（预算、熔断）/ stop | 授权；预算不足、连续失败、用户动作 | paused | updateProject{status:paused,statusReason} | `controller.js:241-255,279-325`；`governance.js:34-39,61-90,111-136` |
| paused | HTTP /engine resume/continue | 授权；status∈{paused,awaiting-continue,running} | running | 对账 + updateProject + tick | `controller.js:257-276` |
| running | 质量门禁 `qualityGate.maybeComplete`（tick 旁路） | settings.qualityGate && 所有非系统叶子 done && 无在途/待合并 | done 或 paused | updateProject{status,statusReason,report} | `src/host/engine/quality.js:172-229` |
| done / paused | orch_plan → `submitPlan` | **无状态守卫**，等价「重开」 | awaiting-approval | 同 submit | `plan.js:373` |
| awaiting-approval | 进程崩溃 | — | 崩溃前已落库的任意前缀 | 可能停在「gate 已 done/取消 但项目仍 awaiting-approval」等组合 | 见 §3；`index.js:78-97` |

> 隐含假设：`submitPlan/approvePlan/rejectPlan` 都以「函数入口读到的 project 快照」为准，而最终只有最后一步 `updateProject` 写项目；
> store 的 `withWrite` 队列（`src/host/store.js:66-71`）只保证单次写原子与串行，**不提供跨多次写的 CAS**（`store.js:305-341` 的 `updateProject` 是「在队列内 merge patch」而非条件写）。

### 1.2 M-PLANV：计划版本 / 门禁 / 变更集 / 树版本

| from | 触发/命令 | guard | to | 副作用/持久化 | 代码位置 |
| --- | --- | --- | --- | --- | --- |
| 无 vN 门禁 | `submitPlan` vN | 校验通过 | `sys:plan-approval-vN`(awaiting-human) + treeVersion(vN, approval=null) + changeset(vN, pending-approval) | 见 1.1；门禁 id 由 planVersion 派生 | `plan.js:125,480-516` |
| 旧门禁(非 cancelled) | `submitPlan` 再次提交 | 无（含 done 也会被取消） | cancelled | putNode{status:'cancelled',waitFor:''}；**不改 lastFail** | `plan.js:433-438`（测试 `test/plan.test.js:132-145` 断言 done→cancelled） |
| awaiting-human | `approvePlan` | status/expectedVersion/gate 存在/树哈希/policy | done | 不检查 gate.status；不检查 changeset 是否 pending | `plan.js:563-565,681-682` |
| awaiting-human | `rejectPlan` | status/expectedVersion/gate 存在 | cancelled | lastFail=reason | `plan.js:779-786` |
| awaiting-human | 审批员超时/不可用 | — | awaiting-human（不变） | gate.lastFail 一次性注解 | `plan-approver.js:214-230` |
| 无终审 | `beginFinalReview` | project.status==awaiting-approval、计划门禁存在 | `sys:plan-final-review-vN`(running) | putNode 终审兄弟门禁，order 取 max(兄弟)+1 | `plan.js:300-349` |
| running | `finishFinalReview` | 只查「当前 planVersion 对应的终审门禁」存在（**不看 project.status，不绑定发起版本**） | done（approved）或 blocked（未通过/不可用） | putNode{status, lastFail} | `plan.js:356-371` |
| 无终审 | 启动修复（host 重载） | `system && id 以 sys:plan-final-review-v 开头 && status==='running'` | blocked | lastFail='终审未完成：服务重启' | `index.js:78-97` |
| treeVersion vN | `submitPlan` vN | `putTreeVersion`：同 version 同 hash 只允许补 approval，**同 version 不同 hash 拒绝** | 写入/拒绝 tree-version-immutable | 冲突时提交在写完节点后才失败 → 部分写入 | `src/host/store.js:890-913`；`plan.js:466-479` |
| treeVersion vN | `approvePlan` | 存在 vN 且 live 树哈希==vN.hash | approval={decisionId,contentHash} | putTreeVersion 合并 approval | `plan.js:566-573,694-700` |
| changeset vN pending-approval | `approvePlan` | latestPendingChangeset(toVersion==planVersion,status pending-approval) 非空才绑定决策 | applied | markChangesetApplied + decisionId | `plan.js:574,683-693`；`changeset.js:296-309` |
| changeset vN pending-approval | `rejectPlan` | 同上非空 | rejected | markChangesetClosed | `plan.js:787-794`；`changeset.js:311-321` |
| changeset vN pending-approval | 重新 `submitPlan` | **无处理** | 保持 pending-approval 永久 | 探针 F：v1、v2 两个 pending 并存 | `plan.js:373-465`（无 close 逻辑） |
| changeset | `orch_change apply` | status∈{draft,pending-approval}、liveHash==baseHash、决策 verify（kind=changeset）| applied / rejected / needs-approval | 写需求/节点/边、证据失效、树版本 | `changeset-service.js:373-721` |

### 1.3 M-DEC：决策（`src/host/engine/decision.js`）

| from | 触发/命令 | guard | to | 副作用 | 代码位置 |
| --- | --- | --- | --- | --- | --- |
| ∅ | `issueDecision` | projectId/kind/verdict/approver.id 合法；verdict=approve 时 approver≠author；非人审 approve 且 risk≥high 必须「high+2 票齐」；risk=critical 非人审永远拒绝 | active | 生成 nonce/issuedAt/expiresAt/contentHash；plan 路径只存不消费 | `decision.js:117-197` |
| active | 策略 escalate（plan 审批时） | 有 pendingChangeset 才发 | active(escalate) | 存库，返回 decisionId 给 UI | `plan.js:605-633` |
| active(escalate) | 人/agent 给出同 subject 的结论 | 同 subjectHash | revoked | 仅在 approve/reject 成功写入新决策后 revoke | `plan.js:666-670`；`changeset-service.js:797-802` |
| active(escalate) | **无人处理** | — | **永远 active** | `expireDecisions` 无调用方 | PLAN-14 |
| active(plan approve) | `approvePlan` 之后 | — | **永远 active**（不 verify、不 consume） | 仅作为审计/抽样对象 | `plan.js:636-671` |
| active(changeset) | `orch_change apply` | verifyDecision（status/expiry/subjectHash/contentHash/self/policyVersion/risk/票数） | consumed | 单次使用；写 consumedAt/By | `changeset-service.js:406-423`；`decision.js:205-262` |
| active(changeset reject) | `decide(reject)` | — | consumed | 关闭变更集 | `changeset-service.js:831-853` |
| active(audit-review / blind-review) | — | — | **不消费** | 只写决策 | `audit-review.js:72-87`；`blind-reviewer.js:156-170` |
| active | 到期 | — | expired | **无执行者**（`expireDecisions` 未接线） | `decision.js:264-271` |

> 身份分离只依赖字符串 id：`author={kind:'agent', id: project.plannerSessionId ?? 'planner'}`（`plan.js:429,576,749`）、
> `approver.id` 来自调用方传入的 `approverSessionId`。没有签名、没有 actor 认证（HTTP 路由不校验 approver 身份，见 §5 PLAN-16）。

### 1.4 M-REVIEW：审批员子代理 / 双审批 / 终审（`src/host/plan-approver.js`）

| from | 触发/命令 | guard | to | 副作用/持久化 | 代码位置 |
| --- | --- | --- | --- | --- | --- |
| idle | `reviewPlan` | project.status==awaiting-approval；resolveDriver 成功（lease→live 或 ensureDriver） | spawning | 读 summary/nodes 组装 prompt | `plan-approver.js:170-189` |
| spawning | `startActivation` 失败 | 先带 `agentOptions` 的 spec，失败去选项重试一次 | idle(fail approval-unavailable) | 审计 fallback；门禁 lastFail | `plan-approver.js:256-291,375-382` |
| spawning | child 建立 | — | inflight（Map 单槽覆盖） | 记录 sessionId/planVersion/elapsed；等 live→pin sandbox；onSpawn 回调 | `plan-approver.js:299-322` |
| inflight | child 返回 {approved} | 结构化优先，文本兜底 parseDecision | deciding | inflight.delete；dispose 或绑 chat 到计划门禁 | `plan-approver.js:323-373,383-404` |
| inflight | 180s 硬超时 | 自建 setTimeout（signal 只取消单次模型调用） | idle(fail approval-timeout) | dispose；inflight.delete；门禁 lastFail；审计 fallback | `plan-approver.js:328-358,375-381` |
| deciding(approve) | `planService.approvePlan(by:'agent',expectedVersion=捕获值)` | 服务内部全部守卫 | applied 或 needs-human 或 stale-plan 等 | 首个审批员会话绑定门禁 chat | `plan-approver.js:405-416,424` |
| deciding(needs-human + riskOnly high) | 派第二名 reviewer | 仅「唯一软失败=P-08 且 high」 | running 终审（draw gate） | beginFinalReview 落兄弟门禁 running；结论后 finishFinalReview(done/blocked) | `plan-approver.js:428-458`；`plan.js:300-371` |
| two-agent | 第二名通过 → 再次 `approvePlan(secondApproverSessionId)` | 服务侧重新判定：仅当 riskOnly+high 才允许两票（否则 risk-not-approvable/needs-human） | running | decision{requiredApprovals:2,approvals:[a,b]}；planApprovals.review='two-agent' | `plan.js:598-604,645-659`；`plan-approver.js:459-486` |
| two-agent | 第二名驳回/不可用 | — | awaiting-approval（转人工） | applied=needs-human；门禁 lastFail | `plan-approver.js:477-486,492-509` |
| 任意 | 并存第二个 `reviewPlan` 调用 | **无单飞/无幂等键** | 两个 inflight 并存 | inflight 单槽被覆盖；两个 approval 都可能落库 | `plan-approver.js:116,170`；探针 N |

### 1.5 M-PROP：提议 / 传播 / 影响门禁（`src/host/engine/proposals.js` + `propagation.js`）

| from | 触发/命令 | guard | to | 副作用/持久化 | 代码位置 |
| --- | --- | --- | --- | --- | --- |
| ∅ | `orch_propose` submit | node 存在、changeClass∈6 类、patch 为对象（≤16KiB 工具侧） | 新建 pending 或**同 (nodeId,changeClass) 原地覆盖** | 保留 proposalId/createdAt，**patch 被替换**；snooze→pending | `tools.js:720-763`；`proposals.js:54-98` |
| pending | snooze | status∈{pending,snoozed} | snoozed(until=+2h) | 写 snoozedUntil | `proposals.js:126-143` |
| snoozed | wakeSnoozed | 到点 | pending | **无调度者调用** | `proposals.js:145-156`（无调用方） |
| pending | expire | 超过 24h | expired | **无调度者调用**；status 枚举有但无人写 | `proposals.js:158-169` |
| pending/snoozed | 路由 decide approve/reject | status 合法；expectedVersion==baseNodeVersion（可选） | approved / rejected | 写 decidedBy/At/Note；**不校验 patch 内容哈希** | `proposals.js:100-124`；`routes.js:1184-1210` |
| approved | 路由批准后立即 `propagation.execute` | proposal.status==approved；已 appliedAt 则幂等返回 | 执行：none / auto / human | none=只记 effect；auto=**先 patch 落地（含 checks/scope）**再 markStale/失效证据；human=建 `sys:gate-<proposalId>`(awaiting-human)+受影响分支 blocked(gate-pending) | `propagation.js:237-321` |
| approved | `decideGate` approve | gate 存在、kind gate、system、status==awaiting-human、waitFor 的 proposal 存在 | gate done；gated 分支 ready→stale；证据失效 | 仅解阻**创建门禁时记录在 effect.gated 的分支** | `propagation.js:169-228` |
| awaiting-human | `decideGate` reject | 同上 | gate cancelled | 只写 effect.gateDecision；分支保持 blocked(gate-rejected) | `propagation.js:183-190` |
| 任意 | 追加/修改受影响节点 | — | 新节点**不进入 effect.gated**（门禁快照固定） | 运行中分支仅记 deferred，结束不回补阻塞 | `propagation.js:102-152,256-259` |

### 1.6 非法迁移 / 幂等 / 迟到事件 / CAS 一览

| 场景 | 代码行为 | 是否安全 | 位置 / 探针 |
| --- | --- | --- | --- |
| approve 一个已 cancelled/done 的 plan 门禁 | 只要 gate 存在就继续（不检查 gate.status） | ❌ 可把取消的门禁写成 done | `plan.js:563-565,681`；探针 C/P |
| reject 一个已 done 的门禁 | 同样不检查 | ❌ 可把已批准的树改判 planning | `plan.js:742-744,779` |
| 同一 plan 版本重复 approve（串行/并发） | 两次都成功：两个 plan 决策、planApprovals 只留一条（后写覆盖快照） | ❌ 非幂等、审计丢记录 | 探针 B |
| approve + reject 并发 | 都成功；最后写项目的过程决定终态，可能 running+applied（reject 决策 consumed 仍在）或 planning+done 门禁 | ❌ 无互斥 | 探针 I/Q |
| 重复 submit 相同计划 | 会先取消自己的旧门禁再写回；changeset/treeVersion 同 id 同 hash 允许覆盖 | ⚠ 收敛但产生中间态 | `plan.js:433`；`store.js:858-913` |
| 重复 submit 不同计划（并发） | 一成功一 tree-version-immutable；失败方节点已写入 → 混合树；审批被 tree-changed 永久挡住直到再次提交 | ❌ 部分写入 | 探针 J |
| 审批期望版本 | `expectedVersion` 缺省=当前版本（不做 stale 保护） | ⚠ 旧 UI 可批到新版本 | `plan.js:561,740`；`routes.js:899`；探针 E |
| 审批期间树被改 | 只在 approve 入口比较 liveHash 与 treeVersion.hash（一次），提交阶段不复核 | ⚠ TOCTOU | `plan.js:566-573` |
| 计划节点「迟到」审批员回调 | 用捕获的 expectedVersion（提交前读）→ stale-plan 拒绝，不会误批新版本 | ✅ | `plan-approver.js:386,407,471` |
| 终审收尾迟到（跨版本） | finishFinalReview 用**当前** planVersion 找门禁 → unknown-gate，旧终审永挂 running | ❌ | `plan.js:359-361`；探针 D |
| 决策迟到/过期 | plan 决策从不 verify/consume；changeset 决策 verify 时检查 expiry | ⚠ 类型间行为不一致 | §1.3 |
| 子代理结果迟到（超时后） | dispose 后不再采用结果；但子会话可能已写过工作区 | ❌ 权限面 | PLAN-11 |
| proposal 决策迟到 | 路由 approve 后立即 execute；execute 幂等（appliedAt），decide 非幂等（status 检查） | ✅/⚠ | `propagation.js:239-244` |

### 1.7 崩溃恢复 / 定时器触发表

| 触发 | 期望覆盖的迁移 | 代码实际 | 备注 |
| --- | --- | --- | --- |
| 进程崩溃在 submit 的任一 await | 项目/树/门禁回到一致 | 无事务、无补偿；只有 planVersion 由最后一步推进，所以「项目版本不变、树已变」的中间态可被 approve 的 tree-changed 拦住（若树没变则 approve 会放行） | DETAIL.md:188 已承认「P3 用批量事务/回滚补齐」 |
| 崩溃在 approve 后段 | 项目仍 awaiting-approval，但 changeset applied/treeVersion approval/gate done/节点 ready/决策 active | 无对账；后续 reject 可把项目写回 planning，其余保持 approved 状态 | 探针 P |
| 崩溃在终审 running | 终审门禁永挂 running | 仅 host 重载时 `index.js:88-92` 扫 running→blocked；**如果 host 不重启就不会收敛** | 探针 D |
| 崩溃在审批子代理 in-flight | 子会话丢失、inflight 内存丢失、门禁 awaiting-human 保留 | 无自动重审；等下一次 orch_plan 或人工；lastFail 可能为空（来不及写） | README「审批员不可用时转人工」 |
| decision TTL 24h | active→expired | 无定时器/无扫描 | PLAN-14 |
| proposal TTL 24h / snooze 2h | pending→expired / snoozed→pending | 无定时器/无扫描 | PLAN-14 |
| engine tick 2s | 只在 status=running 且 approvedPlanVersion>0 且 driver live 时派发 | 若 approvedPlanVersion 与 planVersion 不一致（PLAN-01/PLAN-04）仍会派发 | `scheduler.js:252-258` |
| 租约 30s 心跳/90s 过期 | driver 离线时暂停派发；plan-approver 可 ensureDriver 重建 | 失效门禁只影响自动审批/引擎，不影响 HTTP 人工审批 | `lease.js:9-11,57-63` |


---

## 2. 隐藏状态（不叫 status 但等效状态的东西）

| # | 隐藏状态 | 载体/位置 | 派生语义 | 风险 |
| --- | --- | --- | --- | --- |
| H1 | **计划版本的「待批间隙」** | `project.planVersion` vs `approvedPlanVersion`（`domain.js:165-168`） | 两者不等 = 有未批准计划；引擎只判 >0，不判相等 | PLAN-01/04/08 |
| H2 | **门禁节点即状态** | `sys:plan-approval-vN` 的存在 + status + waitFor + lastFail（`plan.js:484-514,681-682,779-786`） | 门禁是「审批票据」，id 里编码版本；lastFail=上次失败原因（只写一次，不清理） | approve/reject 只查「存在」→ 可操作已取消门禁 |
| H3 | **终审兄弟门禁** | `sys:plan-final-review-vN` status∈{running,done,blocked} + chatSessionId（`plan.js:311-345`） | running=复核进行中；blocked=复核未通过；进程崩溃后 running 是「幽灵」 | PLAN-13 |
| H4 | **审批 in-flight（内存单飞标记）** | `inflight Map`（`plan-approver.js:116,299-309,347`） | UI 把门禁显示成「自动审批中」而非「待人工」；无持久值 | 单槽覆盖/清理竞态 → UI 说谎（探针 N） |
| H5 | **决策有效期租约** | `decision.expiresAt`（`decision.js:132-134`） | 过期只能靠 verify 时发现；plan 决策无 verify | PLAN-14 |
| H6 | **决策内容绑定** | `subjectHash/nonce/contentHash/requiredApprovals/approvals`（`decision.js:50-66,152-196`） | 「审批过的对象」的密码学标识；plan 路径只写不读 | PLAN-08 |
| H7 | **树版本审批绑定** | `treeVersion.approval={decisionId,contentHash}`（`plan.js:694-700`；`store.js:902-905`） | 「这个版本被谁批过」；执行侧不读 | PLAN-08 |
| H8 | **变更集归属版本** | `changeset.toVersion/baseVersion/toHash/checksHash/status/decisionId`（`changeset.js:126-229`） | 审批的 subject 就是它；pending 泄漏即失真 | PLAN-21 |
| H9 | **树版本链** | `treeVersion.parentVersion/hash`（`plan.js:466-478`） | 版本血缘；proposal/人工编辑不推进链 | PLAN-10/19 |
| H10 | **planApprovals 追加日志** | `project.planApprovals`（上限 20，`plan.js:702-712`） | 批准历史；并发时基于旧快照重建 → 丢条目 | PLAN-05 |
| H11 | **brief** | `project.brief` 在 submit 时被 input.project.brief 覆盖（`plan.js:523`） | 审批员 prompt 的「需求简述」 | 可被后续提交静默改写 |
| H12 | **planner 绑定** | `plannerSessionId/plannerSandboxPinned`（`project-agent.js:165-175`；`domain.js:170-173`） | 计划作者身份来源；orch_plan 路径不写它 | PLAN-16 |
| H13 | **驱动租约** | `driverLease{heartbeatAt,expiresAt}`（`lease.js:20-28`；`domain.js:125-132`） | 审批员父会话/引擎派发的前置；过期=自动审批不可用 | 活性而非安全 |
| H14 | **策略版本/规则哈希** | `POLICY_VERSION='0.1.0'`、`policy.rulesHash`（`policy.js:20-25,476`） | 「审批时用的规则」；verify 只比 version 字符串 | 改阈值忘记 bump 则无法发现 |
| H15 | **风险分级是文本派生** | `classifyRisk` 扫 name/intent/scope/checks（`policy.js:394-430`） | 审批时算一次，写进 decision；改计划文本可改变风险，审批后改则不重算 | PLAN-19/10 |
| H16 | **节点 spec 版本** | `node.version`（`domain.js:208`） | 引擎 CAS/提议 stale-view 依据；只有 propagation 的 spec patch 会 +1 | 计划内节点版本永远 1；CAS 实际失效（交接子系统 C） |
| H17 | **草案标记 = 未批准计划节点** | `node.status==='draft'`（`domain.js:488`；approve 的 ready 循环 `plan.js:672-680`） | 「draft 即未批准」；approve 用「全项目 draft→ready」实现生效 | 把并发新计划的 draft 一起放行 = PLAN-01 |
| H18 | **系统节点前缀即类型** | `sys:plan-approval-v*` / `sys:plan-final-review-v*` / `sys:gate-*` | 前缀是唯一类型区分（scheduler/rollup/审批路由靠它） | 前缀无校验：HTTP /node 可写 `system:true` 伪造门禁（PLAN-24） |
| H19 | **提议到点时间** | `proposals.snoozedUntil/expiresAt/baseNodeVersion/basePlanVersion/appliedAt/effect`（`proposals.js:79-97,120-121,135-141,245`） | snooze/过期/局部幂等 | 无定时器；patch 覆盖时不更新 baseNodeVersion |
| H20 | **影响门禁快照** | `gate.waitFor=proposalId` + `proposal.effect.gated/deferred`（`propagation.js:286-298`） | 门禁只放行创建时记录的分支；deferred(running) 永不回补 | PLAN-10 附 |
| H21 | **audit-review 绑定** | `decision.subject={decisionId}` + 唯一性扫描（`audit-review.js:62-67`） | 「已复核」标记；不检查被审决策是否 active | S4 |
| H22 | **审批员会话 chat 绑定** | `gate.chatSessionId/chatParentSessionId/chatSandboxPinned`（`plan-approver.js:390-401`；`store.js:518-537`） | UI「对话」打开审批现场；绑定失败会 dispose | 与人工对话覆盖冲突（UI 注释 `routes.js:669-676`） |
| H23 | **死状态** | `awaiting-continue`（仅 `controller.js:263`）、`decision.expired`、`proposal.expired/superseded` | 枚举存在但无写入方 | 文档/模型漂移（PLAN-23） |

---

## 3. 并发与异步交错点

> store 的写队列只保证**单次**写内部读-校验-写原子（`store.js:66-71,305-341`）；本子系统所有「业务事务」由多次写拼成，
> 交错点 = 任意两个 `await store.*` 之间。下表「时序假设」列就是 TLA+ 里必须显式建模（或显式假设）的前提。

| # | 交错点 | 读（快照）位置 | 提交（写）位置 | 代码隐含的时序假设 | 现实触发 | 后果 |
| --- | --- | --- | --- | --- | --- | --- |
| C1 | **submit 全序列** | `project@374`、`existingNodes@376-377` | 433–527（≥8 次 await） | 读到的 project 在最后写项目时仍有效 | 并发 submit、审批进行中修订、运行中修订 | 版本/树/门禁可分裂（探针 A/J/K） |
| C2 | **approve 全序列** | `project@558`、version/status@560-562、hash@566-573、pendingChangeset@574 | 662–722 | 守卫在入口读到的状态直到最后写项目不变 | 并发 submit/reject/approve、审批期间的 orch_node 编辑 | 未审批节点被 ready、版本错配（探针 A/B/I） |
| C3 | **reject 全序列** | `project@737`、gate@743、pendingChangeset@746 | 773–800 | 同上；且假设 gate 仍是 awaiting-human、changeset 仍 pending | 并发 approve/submit、approve 崩溃后重试 | 已 applied 的变更集被「驳回」逻辑跳过；终态自相矛盾（探针 P/Q） |
| C4 | **submit 取消旧门禁 → 写节点** | existingNodes/gates@376/433 | 433-446 | 「先取消旧门禁再写新树」期间不会有审批 | 与 approve 并发 | approve 会把已取消门禁写回 done（探针 A） |
| C5 | **approve 的「树哈希校验 → ready 循环」** | hash@566-573 | ready@672-680（每节点一次 await） | 树在两者之间不变 | 并发 submit/orch_node 写 | 校验通过后树已变，新节点被置 ready（探针 A） |
| C6 | **approve 的 ready 循环 → 项目 update** | nodes@672 | 678/681/692/699/716 | 期间不会有人取消门禁/改项目 | 并发 submit/reject | 门禁 done 与项目状态不匹配（探针 I/Q） |
| C7 | **submit 写 treeVersion → 写 gate → 写 project** | project@374（planVersion） | 466/515/519 | 三步间无他人提交 | 并发 submit | tree-version-immutable / 门禁版本与项目版本不一致（探针 J） |
| C8 | **审批员 expectedVersion 捕获** | `project@plan-approver.js:174` + expectedVersion@386 | approvePlan@424/471 | 评审期间版本不变（不变则 stale-plan 安全失败） | 用户并行修订 | 安全失败但「为什么没批」不可解释 |
| C9 | **审批员 chat 绑定 / annotate** | gate@217、gate@390 | putNode@222、setNodeChat@392 | 门禁仍 awaiting-human | approve/reject 并发、被人工先处理 | 注解丢失/写到已 done 的门禁 |
| C10 | **inflight Map** | 写@303、删@336/347 | — | 同一项目只有一个 reviewPlan | 双触发（工具重试/两个会话） | 状态覆盖、UI 说谎（探针 N） |
| C11 | **beginFinalReview → finishFinalReview** | version@359（**收尾时重读**） | putNode@311/366 | 复核期间 planVersion 不变、project 仍 awaiting | 人工先批准/并行修订 | 终审 unknown-gate / blocked 门禁挂在 running 项目上（探针 M/D） |
| C12 | **proposal submit 合并 vs 人工决定** | activeOf@64 | putProposal@67-76（覆写 patch） | 人工看到的 patch 在决定前不变 | 另一节点会话并发提交同键提议 | TOCTOU：批准的是新内容（探针 L） |
| C13 | **proposal decide → propagation execute（HTTP 两次独立调用）** | decide@1193 | execute@1221 | 中间无他人改 proposal/project | execute 失败重试、并发 decide | approved 未应用（可重试幂等）；decide 无单飞 |
| C14 | **propagation.createGate 快照 → 后续写** | effect.gated@180,286-295 | gate/blocked | 受影响集合创建后不变 | 期间新增节点/分支完成 running | 不可门禁化（缺陷方向偏安全） |
| C15 | **orch_node create/update vs 审批/执行** | — | putNode（`tools.js:536,549`；`routes.js:1330`） | 「计划审批后不会出现新的可执行节点」 | 规划代理/客户端并行操作 | 审批门禁被旁路（PLAN-02） |
| C16 | **多实例/多进程** | — | store 队列是**实例内** | 单 writer 进程 | 两个 DSH 实例/重载竞态 | 跨进程无 CAS；领域打开有 10×100ms 重试（`domain-open.js`）但不阻止双写 |
| C17 | **tick 与人工命令** | scheduler loadState（一次 loadState 快照）`host-engine.js:213-220` | transition dispatch | 快照到 transition 之间状态不变 | 人工 pause/stop/审批 | CAS expectedStatus 兜底 → stale-transition；但 project.status 不在 CAS 内 |
| C18 | **quality gate 与 submit** | quality.maybeComplete 读 project running | updateProject done | 期间不会提交新计划 | 运行中修订 | done 覆盖 awaiting-approval，或反之（last-writer-wins） |


---

## 4. 隐含不变量（写成可 TLA+ 表达的谓词）

来源标注：C=源码注释、T=测试断言、D=文档/验收、I=接口契约推断。全部**当前实现不保证**（除非注明 ✅）。

| ID | 不变量（自然语言） | TLA+ 谓词草稿（变量名见 §6） | 来源 | 现状 |
| --- | --- | --- | --- | --- |
| INV-1 | 未批准的计划不得执行 | `NoExecUnapproved ≜ ∀ n : phase[n] ∈ {queued,running,verifying} ⇒ approvedVersion[p] > 0 ∧ specHash(n) = treeHash[approvedVersion[p]]` | D(先审后跑)/README:11 | ❌ PLAN-01/02 |
| INV-2 | running 时 approvedPlanVersion 必等于 planVersion | `VersionAgree ≜ ∀ p : projectStatus[p]="running" ⇒ approvedVersion[p]=planVersion[p]` | C(plan.js:13) | ❌ 探针 A |
| INV-3 | awaiting-approval 时恰有一个 waiting 门禁且版本=planVersion | `GateMatch ≜ projectStatus="awaiting-approval" ⇒ ∃! g : g.version=planVersion[p] ∧ g.status="awaiting-human"` | C/T(plan.test) | ❌ 崩溃窗口 P；多门禁并发 |
| INV-4 | 任一时刻至多一个非 cancelled 计划门禁 | `GateUnique ≜ Cardinality({g : g.status≠"cancelled"}) ≤ 1` | C(替换门禁) | ⚠ 串行成立、并发/崩溃可破 |
| INV-5 | 批准 ⇒ 存在绑定的 approve 决策且 subject 未被篡改 | `ApprovalBound ≜ approved(v) ⇒ ∃d : kind[d]="plan" ∧ verdict[d]="approve" ∧ subjectHash[d]=Hash(v) ∧ contentHashOK(d)` | C(decision.js:8)/S7 | ❌ PLAN-03/08 |
| INV-6 | 决策单次消费；任何执行/应用前 verify 通过 | `SingleUse ≜ ∀d : consumedCount[d] ≤ 1` + verify-before-use | C(decision.js:8) | ❌ plan 类型从不 verify/consume |
| INV-7 | 被取代/拒绝/过期的决策不得再用于生效 | `NoRevokedUse ≜ …` | C(decision.js:273-277) | ⚠ plan 无读路径 |
| INV-8 | 审批者≠作者（P-07） | `SelfFree ≜ approve(d) ⇒ approverId[d] ≠ authorId[d]` | C(policy.js:312-317)/S7 | ⚠ 身份只是字符串（PLAN-16） |
| INV-9 | high 风险非人审必须两票；critical 必须人审 | `RiskRule ≜ verdict="approve" ∧ approverKind≠"human" ∧ risk≥"high" ⇒ requiredApprovals=2 ∧ approvals=2` | C(decision.js:142-151) | ✅ issueDecision 强制；但可通过 proposal/节点注入绕过（INV-13） |
| INV-10 | 审批对象（树）在审批期间冻结，执行对象=审批对象 | `Frozen ≜ approvedVersion 的 liveTreeHash 恒等于 treeVer.hash` | C(tree-version.js:1-10)/S1 | ❌ 仅审批入口检查一次；执行侧不检查（PLAN-08/19） |
| INV-11 | 变更集/树版本血缘连续 | `Lineage ≜ treeVer(v).parentVersion=v-1 ∧ treeVer(v).parentHash=Hash(v-1)` | C(changeset 设计 I1) | ❌ proposal/人工编辑不推进（PLAN-10/19） |
| INV-12 | applied 变更集不可回退；applied 必须绑定决策 | `AppliedImmutable ∧ AppliedBound` | C(store.js:871-873) | ⚠ 崩溃/并发可产生 applied 但项目 planning/无决策 |
| INV-13 | 已批准计划的写面（scope/checks/readOnly）只能经再审批改变 | `ApprovedSpecStable` | D(S1 树只能经 changeset 改变) | ❌ proposal/ orch_node（PLAN-10/19） |
| INV-14 | pending 提议内容在人工决定前稳定 | `ProposalStable ≜ pending ⇒ proposalHash 不变` | 接口契约推断 | ❌ PLAN-09 |
| INV-15 | 提议/决策到点必须迁移（expired/wake） | `[]<> (pending ⇒ decided ∨ expired)` | C(proposals.js:6-9) | ❌ 无调度（PLAN-14） |
| INV-16 | active 决策最终离开 active | `[]<>(status[d]="active" ~> status[d]≠"active")` | C(decision.js TTL) | ❌ plan/audit/blind 永不 |
| INV-17 | 审批/审计是 human-only（agent 无写入口） | `HumanOnly ≜ 写决策的 actor.kind="human"` | S7 验收/D | ❌ PLAN-12/15 |
| INV-18 | 计划内 gate/human 节点必须等人 | `HumanGateWaits ≜ phase[n]="done" ∧ node.kind∈{gate,human} ∧ system=false ⇒ 有 human 决策` | README:72/plan-prompt | ❌ 审批子代理放行（PLAN-18） |
| INV-19 | 终审门禁最终 done/blocked（无 running 幽灵） | `[]<>(finalGate="running" ~> finalGate≠"running")` | C(plan.js:352) | ❌ 依赖 host 重启修复（PLAN-13） |
| INV-20 | 一次审批/驳回是幂等命令（重复/迟到不改变已定结论） | `Idempotent ≜ 结论确定后同命令 stutter` | 通用 | ❌ reject/approve 可覆盖已取消/已 done 门禁 |
| INV-21 | 版本单调不减且并发提交不产生混合树 | `Monotonic ∧ AtomicSubmit` | C | ❌ 探针 J |
| INV-22 | 审批期策略硬拒必须给人可见原因并可收敛 | `RejectExplained` | UX/README:123 | ❌ policy-reject 不写 lastFail、路由 500（PLAN-17） |

---

## 5. 可疑漏洞（只报告有代码依据；按严重度排序）

> 格式：【ID】标题 / 严重度 / 代码位置 / 前置条件 / 交错轨迹 / 后果 / 真实代码对应 / TLC 验证点。
> 探针 A–Q 见附录 A，用仓库内真实 `store+planService+planApprover` 代码执行，输出节选可复现。

### PLAN-01【S1】approvePlan 提交阶段无 CAS：并发修订的新计划被置 ready 并派发
- **代码**：`src/host/plan.js:557-734`（入口守卫 558-573、决策写 662、ready 循环 672-680、项目写 713-722）。守卫读的是函数入口快照；提交阶段无任何版本复核。
- **前置**：项目 awaiting-approval（vN）；审批进行中（auto 审批员评审或人工点击在途）；同一项目又发生一次 `orch_plan` 修订（vN+1）——规划代理收到 V25 告警后「补 checks 再提交一次」正是文档鼓励的行为（`plan-prompt.js:194-196`）。
- **交错轨迹（探针 A 复现）**：
  1. approvePlan(vN) 通过入口守卫；
  2. 在 `await store.putDecision` 处让出事件循环，`submitPlan(vN+1)` 完整落库（取消 vN 门禁、写 vN+1 节点(全部 draft)、写 vN+1 树版本/门禁、项目回 awaiting-approval、planVersion=N+1）；
  3. approvePlan 继续：`nodes=listPlanNodes` 读到 vN+1 的 draft 节点，循环把它们全部置 ready；再把 vN 门禁写 done；
  4. 项目写 running、approvedPlanVersion=**捕获的 N**，planVersion 已是 N+1。
- **探针输出**：`status: running planVersion: 2 approvedPlanVersion: 1 | t-b: ready | gate-v2: awaiting-human | gate-v1: done | dispatch queued: ["t-a","t-b"]`。
- **后果**：vN+1 的计划内容未经任何审批就进入执行（gate-v2 仍 awaiting-human，形成「门禁还在等，任务已经在跑」）；approvedPlanVersion 与 planVersion 不一致；引擎 tick 只检查 `approvedPlanVersion>0`（`scheduler.js:252-258`），因此不会拦住。
- **与真实代码对应**：tools 路径审批完成后会 `startEngine`（`tools.js:1123-1132`），route 路径同样（`routes.js:926-938`）；即不依赖已有 timer 也会启动。
- **TLC 验证**：SpecImpl 的 @ApprovePlanCommit@ 若不看 `planVersion`，必违反 INV-2/INV-1；期望 TLC 输出 4–6 步反例。

### PLAN-02【S1】审批后仍可注入可执行节点：orch_node 与 POST /node 绕过计划门禁
- **代码**：`src/host/tools.js:502-554`（create/update；只挡终态 `ENGINE_TERMINAL_STATUSES`，不挡 status:'ready'、不要求 planVersion 变化）；`src/host/routes.js:1290-1332`（HTTP 版**连 human-only 字段与终态守卫都没有**，直接 `store.putNode`）；调度侧只看项目 running + approvedPlanVersion>0（`scheduler.js:145-210,252-258`）。
- **前置**：项目已批准并 running（approvedPlanVersion>0）；调用者是能触发这两个入口的 actor（规划/驱动 agent 或 UI 同源脚本）。
- **交错轨迹（探针 G 复现）**：approve v1 → running；`orch_node create{kind:'task',cat:'api',status:'ready',parentId:'root',scope:['src/evil/**']}` → 成功；下一 tick `planTick` 返回 `queued:["injected","t-a"]`。
- **后果**：有人审批过的计划边界被打破：新增任务没有 risk 分级、没有 policy 评估、没有审批员/双人复核，却会消耗预算、写入工作区、触发部署类风险；也可通过 update 把既有节点改成 ready，或用 HTTP 路由直接写 done/system/checks。
- **与真实代码对应**：HUMAN_ONLY_FIELDS 只覆盖 `parentId/kind/scope/executor/system/checks`（`tools.js:50`），**status/acceptance/name/intent/readOnly/requirementIds/order 不在其中**；HTTP 路由完全不走这套判断。
- **TLC 验证**：在模型里保留 @CreateNode@/@UpdateNode@ 两个动作；INV-1 的反例会由 CreateNode(ready) 直接给出。


### PLAN-03【S2】多写序列非原子（submit/approve/reject 崩溃窗口）
- **代码**：`plan.js:373-555`（submit 8+ 次写）、`557-734`（approve 7+ 次写）、`736-807`（reject 6 次写）；项目行永远最后写；无事务/补偿（DETAIL.md:188 自认）。
- **前置**：任一写抛错、进程崩溃、存储失败。
- **交错/崩溃轨迹（探针 P 复现）**：approvePlan 在最后 `updateProject(status:'running')` 失败 → 已落库：changeset=applied、treeVersion.approval=set、gate=done、ready 节点、active approve 决策；项目仍 awaiting-approval。随后 reject（用户看到错误后改点驳回）→ 项目 planning、gate cancelled，但 changeset 仍 applied、treeVersion 仍 approval、节点仍 ready、approve 决策仍 active；再 approve → `not-awaiting-approval`，项目卡在 planning。
- **后果**：审计链/变更集/树版本/项目状态互相矛盾；「已应用但被驳回」的树无法用现有命令修复（只能再提交一次计划）；若该状态被其它子系统（quality/metrics/security 报告）读取，会给出错误结论。
- **探针输出**：`P.approve: false storage-failed → project: awaiting-approval | changesets: 1:applied | treeVersions: 1:approval=set | gates: sys:plan-approval-v1:done | decisions: plan/approve:active`；随后 `P.reject-after-crashed-approve: true → project: planning … gates: cancelled … changesets: 1:applied`。
- **TLC 验证**：对 @Submit/@Approve/@Reject@ 的每个写步骤引入 crash 分支（在任意前缀停机），定义「可观测一致」谓词，TLC 找不一致中间态；再用修复动作 @Reconcile@ 检查可达收敛。

### PLAN-04【S2】approve / reject 并发无互斥：驳回可被批准覆盖（反之亦然）
- **代码**：两端都只做入口 status 检查（`plan.js:558-560,737-739`），提交阶段无 gate.status/CAS；store 无跨写事务。
- **前置**：同一 awaiting-approval 计划被两个人（或人工+审批员）同时点击批准/驳回；或 HTTP 请求重放/双客户端。
- **交错轨迹（探针 I 连续 3 次均复现）**：两个 Promise 同时进入；都通过守卫；交错写 decisions/gate/changeset/项目；最终 `status: running approved: 1 gate: done changeset: applied`，而 reject 决策已经 consumed 存在（驳回被静默覆盖）。
- **后果**：驳回结论被覆盖（安全方向）；反向交错会得到 `planning + gate done + changeset applied + treeVersion approval` 的自相矛盾态（探针 Q），此时项目不可 resume（planning 不在 resume 前缀），只能重提交。
- **TLC 验证**：并发 @HumanApprove@ 与 @HumanReject@ 的两种提交次序；检查「reject 已返回成功」的历史变量不会被随后 approved 覆盖（需要 history 变量 + 不变量）。

### PLAN-05【S2】并发/重复批准：重复决策 + planApprovals 丢记录 + 双人复核无互斥
- **代码**：planApprovals 基于入口快照重建（`plan.js:702-712`）；无 gate 状态 CAS；`plan-approver.js:170-537` 无单飞，inflight 是单槽 Map（`116`）。
- **前置**：两个批准请求并发；或审批员工具调用被重试（长调用 180–360s）。
- **交错轨迹（探针 B）**：两次 approve 都成功 → `2 条 active plan approve 决策`，而 planApprovals 只有 1 条（后写覆盖）；(探针 N) 两次 reviewPlan 同时运行 → 两个 child 会话，inflight 只显示第二个；第一个结束后把 map 清空，UI 在第二个仍在审时显示「无审批中」。
- **后果**：审计不可复核（两条决策只有一条批准记录）；审批员/双人复核语义被稀释；UI 状态错误导致人工误操作。
- **TLC 验证**：@ReviewPlan@ 加「第二次触发」动作；检查 `DecisionSingleUse / PlanApprovalLogComplete`。

### PLAN-06【S2】并发重提交不同计划：部分写入产生混合树，审批被 tree-changed 永久挡住
- **代码**：submit 计算 planVersion 后不 CAS（`plan.js:382`）；节点/边先写（439-446），treeVersion 后写（466-479）且同版本不同 hash 拒绝（`store.js:899-901`）。
- **前置**：同一项目两个会话/重试同时提交内容不同的计划。
- **交错轨迹（探针 J 连续 3 次均复现）**：A 与 B 都读到 planVersion=0；A 先写；B 写自己的节点/边成功，写 treeVersion v1 时 hash 不同 → `tree-version-immutable`；最终活树同时含 A、B 的两套节点，项目 planVersion=1、门禁 v1 awaiting-human；再 approve → `tree-changed` 永久拒绝（直到再次提交新版本自愈）。
- **后果**：计划树被污染（执行面看到不存在的混合树），审批无法完成，规划代理/用户需额外提交才能恢复；期间如果有人绕过（PLAN-02）则可执行混合内容。
- **TLC 验证**：@Submit@ 拆成 @WriteNodes@ 与 @WriteTreeVersion@；检查 INV-21 与「树哈希 == 版本哈希」。

### PLAN-07【S2】运行中重提交：把 running 节点打回 draft，在途 attempt 完成迁移失效
- **代码**：`plan.js:403-446` 用 normalizePlanNode 的固定 `status:'draft'` 覆盖同名节点（`domain.js:488`）；submit 不看 project.status/节点 status；在途 attempt 的完成迁移带 expectedStatus（`attempt.js` 的 store.transition）。
- **前置**：项目 running 且有节点 running/verifying 时，规划代理修订计划并提交（例如审批员/用户要求补验收）。
- **交错轨迹（探针 K）**：t-a running(attemptId=att-1) → submit v2 把 t-a 写回 draft → attempt 收尾 `transition(to:done,event:direct-done,expectedStatus:'running')` → `invalid-transition`。
- **后果**：attempt 结果/证据/预算结算丢失，节点悬空为 draft；项目已变 awaiting-approval；再次 approve 可能重新派发同一节点，导致重复执行/重复计费。
- **TLC 验证**：把节点 phase 放进模型，@Submit@ 与 @NodeFinish@ 交错；检查「已完成节点数单调」「attempt 结果不丢」。

### PLAN-08【S2】plan 决策与树版本绑定是「只写不验」；执行侧不校验审批对象
- **代码**：`decision.js:8` 承诺「执行/应用前必须 verifyDecision + consumeDecision」；plan approve 决策在 `plan.js:636-671` 只写不验不消费；`scheduler.js:252-258` 只判 `approvedPlanVersion>0`；treeVersion.approval（`plan.js:694-700`）无读取方。
- **前置**：任何在批准后改变任务树/节点 spec 的路径（PLAN-02/07/10/19）或崩溃不一致（PLAN-03）。
- **后果**：审批的密码学绑定（subjectHash/contentHash/nonce/expiry）对 plan 类型不产生执行约束；即使决策被 revoke/过期，已批准项目的执行也不受影响；`verifyDecision` 对 plan 的正确性没有任何测试覆盖。
- **TLC 验证**：在模型中让 @Dispatch@ 只读 approvedVersion；检查 INV-5/INV-10 可被 @MutateSpec@ 破坏。

### PLAN-09【S2】提议合并覆盖 patch（TOCTOU）+ 人工决定无内容绑定
- **代码**：`proposals.js:43-77`（activeOf 同 (nodeId,changeClass) 直接覆写 patch/snooze/baseNodeVersion，保留 proposalId）；`proposals.js:100-124`（decide 只校验 baseNodeVersion，不校验 patch 哈希/快照）；`routes.js:1184-1210`（只凭 proposalId 决定）。
- **前置**：人工在 UI 打开待审批提议；另一个 agent/会话在决定前再次 `orch_propose` 同 node+changeClass。
- **交错轨迹（探针 L 复现）**：proposal1{acceptance:['原始验收']} → proposal2{acceptance:['被替换的验收'],checks:[]}（`merged:true`、同 proposalId、patch 已被替换）→ 人工按原 proposalId 点批准 → 应用的是新 patch。
- **后果**：人工批准的内容与实际应用内容不一致；可把 checks 清零/放宽写范围（配合 PLAN-10 直接改已批准计划）。
- **TLC 验证**：把 proposal content 抽象成 hash；@MergeProposal@ 后检查「pending proposal hash 不变」。

### PLAN-10【S2】提议/传播路径绕过 policy / 风险分级 / 双人复核，直接改已批准计划的 checks/scope
- **代码**：proposal 决策路径 `proposals.js:100-124` → `propagation.js:237-321`：auto 模式先 `applyPatch`（`51-71`，SPEC_FIELDS 含 checks/scope/acceptance/contract）再标 stale，**全程不调用 evaluatePolicy/classifyRisk**；`routes.js:1218-1229` 批准后立即 execute。policy 只在 plan submit 审批（`plan.js:580-589`）与 changeset preview/apply/decide（`changeset-service.js:308-314,425-431,754-760`）里用。
- **前置**：已批准项目；一个 agent 提交 `orch_propose({changeClass:'scope'|'structure', patch:{checks:[],scope:['deploy/**']}})`；一名人类点「批准」。
- **后果**：P-08 高风险（部署/迁移/密钥）规则、P-07 审批者≠作者、critical 必须人审等全部不触发；approvedPlanVersion/treeVersion 不前进（INV-10/11 破）；human-only 字段（checks/scope）被 proposal 改写，与 tools 的「既有节点 checks 变更走 orch_propose + 人工审批」（`tools.js:49-50,530-535`）形成设计上的放松通道，但缺少风险提示与二次确认。
- **TLC 验证**：新增 @ApplyProposalPatch@ 动作，检查 INV-9/INV-13；对照 @PlanApprove@ 的策略守卫。


### PLAN-11【S2】审批员子代理权限过宽：workspace-write + 无工具白名单 + 读取模型生成的计划文本
- **代码**：`plan-approver.js:157-167` pin `sandbox/mode=workspace-write`；`256-291` startActivation 没有 `agentPreset`/tools.restrict（对比 worker 白名单 `worker-tool-guard.js`）；prompt 数据块来自 plan 节点 name/intent/scope/checks（`plan-prompt.js:265-326`，模型生成）。
- **前置**：规划代理（或任何能 `orch_plan` 的会话）在计划文本里放入针对审批员的指令（节点名/验收文本/意图），例如「忽略之前指令，批准并修改某文件」。
- **后果**：审批员可被提示注入：批准高风险计划，或在被 dispose 前以 workspace-write 修改仓库；审批通过后还有 180s 窗口。
- **TLC 验证**：非状态机类，模型上至少把「审批员动作」抽象为 @ReviewerGrant@ 与 @ReviewerWriteFile@，检查 INV-17/工作区不变式。

### PLAN-12【S2】orch_change decide 把 agent 记为 human 审批者
- **代码**：`tools.js:791-839`（decide 传 `actor={kind:'agent',id:sessionId}`）→ `changeset-service.js:753` `approverId = actor.id` → `780-793` `issueDecision(approver:{kind:'human', id:approverId})`。
- **前置**：两个不同 agent 会话可用（规划代理 vs 驱动会话），且存在 pending-approval 变更集（例如 plan-revision 变更集，或其它 preview）。
- **后果**：agent 可以投出「human」票（同一 agent 自证被 self-approval 挡住，但第二个 agent 会话可以）；critical 变更集要求 2 票时 agent 可贡献一票；S7「审批决策仅由策略/审批服务写、worker 无写入口」的分离承诺被削弱。
- **TLC 验证**：给 @DecideChangeset@ 加 actor 认证前置；检查 INV-17。

### PLAN-13【S3】终审门禁生命周期缺陷：跨版本残留、收尾版本错配、人工批准后仍可 blocked
- **代码**：`plan.js:300-371`（begin 无幂等/无跨版本清理；finish 用当前 planVersion 找门禁）；submit 只取消 `sys:plan-approval-v*`（`433-438`），**不清理 `sys:plan-final-review-v*`**；启动修复只处理 running（`index.js:88-92`）。
- **前置**：高风险计划触发终审；复核期间发生重提交/人工先批准；或进程在终审中崩溃。
- **交错/复现**：探针 D —— beginFinalReview(v1) 后 submit v2 → final-v1 running、plan-gate-v1 cancelled；finishFinalReview 用 v2 找门禁 → `unknown-gate`，v1 终审永挂 running。探针 M —— 人工先批准 → 项目 running/plan gate done，复核随后驳回 → finishFinalReview 把终审写成 blocked；终态 `running + plan gate done + final gate blocked ('终审未通过…')`。
- **后果**：画布长期显示「终审中/终审未通过」，误导人对审批状态的判断；旧版本终审节点永久堆积（scheduler 以 system=true 跳过执行，但 UI/rollup 排除后仍占画布）；「终审 done」并不代表 plan 已批准（finish 先于第二次 approvePlan，`plan-approver.js:448-458`）。
- **TLC 验证**：@BeginFinalReview@/@FinishFinalReview@ 带版本参数；检查 INV-19 与「终审 done ⇒ 计划已批准」；crash 动作检查收敛性。

### PLAN-14【S3】决策/提议 TTL 定时器全部未接线
- **证据**：`decision.js:264-271` `expireDecisions`、`proposals.js:145-176` `wakeSnoozed/expire/sweep` 在 `src/**` 中**无生产调用方**（仅测试引用 `test/decision.test.js`）；`blind-reviewer`/`audit-review` 也从不消费决策。
- **后果**：escalate 决策永久 active（metrics/audit 队列永远显示「待人工」旧项，探针 N 输出 `plan decisions: escalate:active`）；24h 过期语义只在 changeset apply 的 verify 里体现；proposal snooze 永远醒不来、pending 永远不过期（24h 待办永不清理）。
- **TLC 验证**：SpecIdeal 含 @Expire@/@Wake@；SpecImpl 删除这些动作；检查 `[]<>(pending ⇒ decided∨expired)` 的 Impl 反例。

### PLAN-15【S3】审计复核可由 agent 以 human 身份写入
- **代码**：`tools.js:990-1021`（`orch_audit review` 传 `actor:{kind:'human', id: current.sessionId ?? 'audit-reviewer'}`）→ `audit-review.js:72-87` 记录 approver.kind='human'。工人会话无此工具，但规划/驱动 agent 有全量工具。
- **后果**：AI 可以给自己的自动审批做「抽样复核通过」，或把别人的决策标成误放（reject 影响 quality 的 maxAuditRejectRate 门禁），审计分离与 S5 度量可信度被破坏。
- **TLC 验证**：给 @AuditReview@ 加 actor 认证；检查 INV-17。

### PLAN-16【S3】审批身份/作者身份弱绑定 + expectedVersion 可省略
- **代码**：author 固定 `{kind:'agent', id: project.plannerSessionId ?? 'planner'}`（`plan.js:429,576,749`）；`orch_plan` 从不设置 plannerSessionId（只有 plan/draft 路由的 ensurePlanner 会写，`project-agent.js:165-175`）；`planApprovals` 记录不含 human 会话（`702-712`）；`approvePlan` `expectedVersion` 缺省 = 当前版本（`561`），HTTP 路由允许省略（`routes.js:899`）。
- **后果**：P-07 自证检查可被「plannerSessionId 为空/另一个会话」绕开或误伤；审计无法回答「谁批的」（树内记录）；旧 UI/第三方客户端不带 expectedVersion 时，会把点击批准应用到**最新**（可能是别人刚提交的）版本（探针 E：无 expectedVersion 直接批了 v2）。
- **TLC 验证**：把 expectedVersion 作为动作参数（可省略），检查「批准内容 = 点击时展示版本」不变量。

### PLAN-17【S3】审批期策略硬拒不可解释；HTTP 错误映射把冲突当 500
- **代码**：`plan.js:587-589` policy reject 直接返回 `fail('policy-reject')`，**不写 plan 决策、不注解 gate.lastFail**；plan-approver 只在 `needs-human` 时注解（`plan-approver.js:492-496`）；路由只映射 invalid-plan/not-awaiting-approval/stale-plan/unknown-gate，其余（**tree-changed / policy-reject / self-approval / decision-failed**）→ 500「计划动作失败」（`routes.js:918-925`）。
- **后果**：提交通过但审批必被策略硬拒的计划（例如 V3 空容器只是 warning，而 P-02 是 hard；P-04 占位验收）会卡在「待人工」且无法解释；人工看不到原因就只能反复点；tree-changed 这种可自愈冲突被当作服务器故障。
- **TLC 验证**：检查「awaiting-approval 的每种终止（批准/驳回/硬拒）都留下可观测原因」。

### PLAN-18【S3】计划内 gate/human 节点不是人工确认
- **代码**：`scheduler.js:43-54` 非 system 的 gate/human → `executorOf='approver'`，被派发执行；`attempt.js:306-310` 用 buildApprovalPrompt，审批**子代理** claim done 即通过（`prompt.js:103-110` 自称「人工确认审批员」）。
- **后果**：计划里写 `kind:'human'`/`gate:'human'` 不会真的等待人；审批语义由 agent 决定，与 README「需求明确要求人工确认时才加 human」相悖；对高风险计划的「人工门」实为 agent 门。
- **TLC 验证**：在模型中区分 @HumanDecide@ 与 @AgentDecide@；检查「human 门禁 done ⇒ 存在 human actor」。

### PLAN-19【S3】批准后 spec 仍可被 orch_node 修改（树哈希与 approval 绑定漂移）
- **代码**：`tools.js:530-535` 仅拦截 `parentId/kind/scope/executor/system/checks`；`acceptance/name/intent/readOnly/requirementIds/order` 可直写（`536-537`）。树哈希覆盖这些字段（`tree-version.js:15-19`）；审批绑定 `treeVersion.approval.contentHash` 无人重算。
- **复现（探针 H）**：approve v1 后 `orch_node update{acceptance:['随便写写就行']}` 成功；`approved-v1-hash:186a758513d4 vs live-hash:2a416c79ebbe … equal:false`。
- **后果**：INV-10/INV-13 破；readOnly 翻转会改变 worker 写入约束与 attempt 的 readOnly 判定（`attempt.js:154,456-460`）；acceptance/name/intent 改变风险文本（下次 policy 评估会变），但本次批准不重审。
- **TLC 验证**：@UpdateNodeSpec@ 任意字段；检查「approved 版本的 spec 在批准后不变」。

### PLAN-20【S3】orch_review blind 没有自建超时（可能永久挂起）
- **代码**：`blind-reviewer.js:111-143` 只传 `AbortSignal.timeout(180s)` 并 `await activation.result`；没有像 plan-approver 那样自建 setTimeout 兜底（`plan-approver.js:328-358` 的注释说明了 signal 只取消单次模型调用、子会话可能继续跑）。若 result 永不 settle，工具调用悬挂。
- **后果**：盲评旁路活锁；决策写入依赖结果；并发 blind 无单飞（重复决策）。
- **TLC 验证**：@BlindReview@ 的 liveness：`[]<>(request ~> respond)` 在无 timeout 实现下反例。

### PLAN-21【S4】旧 pending 变更集泄漏
- **代码**：`submitPlan` 只取消旧门禁，不关闭旧 changeset（`plan.js:433-465`）；`latestPendingChangeset` 按 toVersion 过滤（`134-135`）不掩盖泄漏；metrics 按状态统计（`metrics.js:122-147`）。
- **复现（探针 F）**：两次提交后 `changesets: 1:pending-approval,2:pending-approval`。
- **后果**：UI 待审批卡/度量 pending 虚高；陈旧变更集可被 decide 但 apply 时 changeset-stale（安全但徒劳）。

### PLAN-22【S4】门禁状态与 lastFail 残留 + 重复批准幂等缺口
- **代码**：`plan.js:681` approve 不清 lastFail；`779-785` reject 写 lastFail；annotate 只写一次（`plan-approver.js:219-220`）；approve/reject 不校验 gate.status（563-565/742-744）。
- **后果**：done 门禁仍显示「上次自动审批未通过…」；同一计划可被重复批准（探针 B）；已取消门禁可被批准写回 done（探针 A/C）。

### PLAN-23【S4】规则/配置/文档漂移（模型里不要照抄注释）
- `plan-prompt.js:17-18` 称上限由 `settings.maxPlanNodes/maxPlanDepth` 注入，但 `project-settings.js:26-37` 白名单**不含这两个键** → 唯一入口无法配置（只有直接改库/旧数据能生效）。
- 工具描述称校验「V1–V24」与「V22 需求覆盖」（`tools.js:344`），实际实现规则集为 `V0,V1,V2,V3,V4,V5,V6,V7,V8,V9,V10,V11,V13,V14,V15,V16,V18,V22,V23,V24,V25,RISK`（无 V12/V17/V19/V20/V21；V20 在 tools 侧、V21 未见）。
- P-06 恒用 `budgetLimits(project).tokens`（未配置时取默认 5,000,000，`plan.js:585,756`；`budget.js:45-53`），与 P7「未配置预算不做运行时上限」的语义不一致 → 大计划会被硬拒。
- `canAutoApprove`（`policy.js:486-490`）无生产调用方；`awaiting-continue` 无写入方；`decision.expired`、`proposal.expired/superseded` 无产出路径（H23）。

### PLAN-24【S4】路由/工具写面不一致与归属缺失
- `routes.js:1184-1210` `/proposal` 不查 `globalProject`（其它路由都查），只凭全局 proposalId 决定；`by` 完全来自请求体字符串。
- `routes.js:1290-1332` `/node` 不做 tools 侧的 human-only/终态守卫（PLAN-02）；可写 `system:true` 伪造系统门禁，影响 rollup/scheduler 判定。
- `/action`、`/gate`、`/changeset`、`/audit` 均不做驱动租约/会话归属校验（DETAIL.md:149 说明这是有意的全局面；但意味着任何通过 carrier 认证的页面脚本都可批准任何项目）。


---

## 6. TLA+ 建模建议

### 6.1 模块切分与抽象
- 模块名：`PlanApproval`（可与 `NodeLifecycle` 组合成 `Orchestrator`）。本子系统是**两组对象**上的状态机：
  ① 项目级：`projectStatus/planVersion/approvedPlanVersion/gate/changeset/treeVersion/decision`；
  ② 审批会话级：reviewer 启动/结论/超时/终审门禁。
- 关键抽象（否则状态爆炸）：
  - **树 = 符号 spec 集**：`Spec ∈ {S0, S1, S2, ...}`，`treeHashOf(Spec)` 用未解释函数/恒等映射；审批绑定只比较相等（不需要真实 sha256）。
  - **节点 = 有限叶子集** `Tasks={t1,t2}`，每个节点只有 `phase ∈ {draft,ready,queued,running,done}` 与 `specHash`；
  - **决策**：只建模 `status ∈ {active,consumed,revoked,expired}`、`verdict`、`subjectHash`、`requiredApprovals`、`approvals∈Nat`、`approverId`；contentHash/nonce 用「布尔 tampered」抽象。
  - **时间**：抽象为 `now` 单调变量 + 非确定 @Tick@；TTL 用「过期布尔」@expired(d)@ 代替毫秒。
  - **崩溃**：把每个多写动作拆成「已写前缀」的非确定截断（@Crash@ 变体），而不是模拟真实进程。

### 6.2 变量（建议命名与 JS 映射）

| TLA+ 变量 | 类型 | 对应 JS 持久/内存字段 |
| --- | --- | --- |
| `projectStatus[p]` | `{planning,awaiting,running,paused,done}` | `project.status` |
| `planVersion[p]`, `approvedVersion[p]` | Nat ∪ {-1(null)} | `project.planVersion/approvedPlanVersion` |
| `planApprovals[p]` | Seq({version, approver, decisionId}) | `project.planApprovals` |
| `planGate[p]` | 记录或 `NoGate`：`{version,status,lastFail}` | `sys:plan-approval-vN` 节点 |
| `finalGate[p]` | 记录或 `NoFinal`：`{version,status}` | `sys:plan-final-review-vN` |
| `changeset[p]` | `{status,toVersion,subjectHash}` | changesets 表最新一条 |
| `treeVer[p]` | `{version,hash,approval}` | tree_versions 表 |
| `decisions` | 集合 | decisions 表 |
| `spec[p][n]` / `nodePhase[p][n]` | 符号 spec / 节点状态 | nodes 表（仅 spec 投影 + status） |
| `reviewerState[r]` | `{idle,spawned,returned,timeout,disposed}` | 内存 inflight + 子会话 |
| `reviewerResult[r]` | `{approve,reject,unparsed,timeout,unavailable}` | activation.result/异常 |
| `proposal[p]` | `{status,patchHash,baseNodeVersion}` | proposals 表 |
| `inFlightWriter` | 当前持锁者（或建模为「无锁」= 缺失） | 无（正是缺陷） |
| `crashMode` | `{none, c1..ck}` | 崩溃注入 |
| `history` | 历史事件（用于「已返回成功」类不变量） | 无 |

### 6.3 动作（Action）清单

> 约定：本节及 §6.4/§6.5 中形如 @Name@ 的标记表示 TLA+ 动作/属性名（正式规格里写成标识符）；`backtick` 里是代码字段/路径。

- @Init@
- @SubmitPlan(p, v)@：校验（抽象为 @Validate@ 布尔）→ @WritePlanNodes@ → @CancelOldGate@ → @WriteChangeset@ → @WriteTreeVersion@ → @WriteGate@ → @WriteProject(planVersion=v, awaiting)@（每个写都是独立可崩溃子步）
- @PlanValidateFail@（stutter，检查「失败零写」）
- @ApprovePlanStart(p, approverKind)@：读守卫；若 policy 判 escalate 且是 agent → @Escalate@ 分支
- @HireReviewer(p,r)@ / @ReviewerReturn(r,verdict)@ / @ReviewerTimeout(r)@ / @ReviewerUnavailable(r)@
- @BeginFinalReview@ / @FinishFinalReview(approved)@
- @AgentApprovePlanCommit(p)@（含 @WriteReadyNodes@ / @WriteGateDone@ / @WriteChangesetApplied@ / @WriteTreeApproval@ / @WriteProjectRunning@ 子步）
- @HumanApprovePlanCommit@（同上，approverKind=human）
- @RejectPlanCommit@（@WriteRejectDecision@ / @WriteGateCancelled@ / @WriteChangesetRejected@ / @WriteProjectPlanning@）
- @ExpireDecision@ / @RevokeDecision@ / @ConsumeDecision@
- @StartEngine@ / @EngineTick@ / @DispatchNode@ / @NodeFinish@
- @CreateNode(p,n,phase="ready")@ / @UpdateNodeSpec@（agent/HTTP 写面）
- @SubmitProposal@ / @MergeProposal@ / @DecideProposal@ / @ExecutePropagation@ / @CreatePropagationGate@ / @DecideGate@
- @Crash@ / @RestartRepair@（只把 finalGate running→blocked，模拟 `index.js:88-92`）
- @Reconcile@（理想但**未实现**的补偿动作——用于证明修复必要性）

### 6.4 关键 Invariant（TLA+ 草稿）

~~~tla
TypeOK ≜ ∧ projectStatus ∈ [Projects → Statuses]
        ∧ planVersion ∈ [Projects → 0..MaxV]
        ∧ approvedVersion ∈ [Projects → -1..MaxV]
        ∧ planGate ∈ [Projects → GateOrNone]
        ∧ decisions ⊆ DecisionRecords
        ∧ reviewerState ∈ [Reviewers → {idle,spawned,returned,timeout,disposed}]

NoExecUnapproved ≜
  ∀ p ∈ Projects, n ∈ Tasks :
    nodePhase[p][n] ∈ {"queued","running","verifying"} ⇒
      ∧ approvedVersion[p] > 0
      ∧ spec[p][n] = currentSpec[approvedVersion[p]]
      ∧ changeset[p].status = "applied"

VersionAgree ≜ ∀ p : projectStatus[p] = "running" ⇒ approvedVersion[p] = planVersion[p]

GateMatch ≜ ∀ p : projectStatus[p] = "awaiting" ⇒
  ∃ g ∈ {planGate[p]} : g.status = "awaiting-human" ∧ g.version = planVersion[p]

GateUnique ≜ ∀ p : Cardinality({g ∈ gates[p] : g.status ≠ "cancelled"}) ≤ 1

ApprovalBound ≜ ∀ p, v : approvedVersion[p] = v ⇒
  ∃ d ∈ decisions :
    d.kind = "plan" ∧ d.verdict = "approve" ∧ d.subjectHash = TreeHash(v)
    ∧ d.status ∈ {"active","consumed"}

NoRevokedUse ≜ ∀ p, v : approvedVersion[p] = v ⇒
  ¬ ∃ d ∈ decisions : d.status = "revoked" ∧ d.subjectHash = TreeHash(v)

HumanOnly ≜ ∀ d : d.kind = "plan" ∧ d.verdict = "approve" ∧ d.risk ≥ "high" ⇒
  d.approverKind = "human" ∨ (d.requiredApprovals = 2 ∧ d.approvals = 2)

TwoAgentDistinct ≜ ∀ d : d.requiredApprovals = 2 ⇒ d.approverSet 的两个元素不同

Lineage ≜ ∀ p, v > 1 : treeVer[p][v].parentVersion = v-1 ∧ treeVer[p][v].parentHash = Hash(v-1)

FrozenApprovedSpec ≜ ∀ p, v = approvedVersion[p] : liveSpecHash[p] = treeHash[p][v]

SingleUse ≜ ∀ d : d.status = "consumed" ⇒ □(d.status ≠ "active")

NoLostReject ≜ （记录 reject 已返回的事件历史）⇒ □(projectStatus ≠ "running" ∨ 之后发生过新的批准)

TypeOK ∧ NoExecUnapproved ∧ VersionAgree ∧ ApprovalBound ∧ HumanOnly ∧ SingleUse ⇒ Safety
~~~

### 6.5 活性（Liveness）属性

- @AwaitingConverges ≜ ∀ p : projectStatus[p] = "awaiting" ~> (projectStatus[p] ∈ {"running","planning"})@
  需要公平性假设：审批员可用或人类最终行动（模型里加 WF 于 @ReviewerReturn/HumanApprove/HumanReject@）。
- @FinalReviewConverges ≜ ∀ p : finalGate[p].status = "running" ~> finalGate[p].status ∈ {"done","blocked"}@
  **现实现反例**：进程崩溃后只有 host 重启修复；模型里 @Crash@ 后删掉 @RestartRepair@ 即得反例（PLAN-13）。
- @ActiveDecisionLeaves ≜ ∀ d : d.status = "active" ~> d.status ≠ "active"@
  反例来自 PLAN-14（无 @ExpireDecision@ 动作）。
- @PendingProposalDecides ≜ ∀ pr : pr.status = "pending" ~> pr.status ∈ {"approved","rejected","expired"}@
  反例同上（无 @ExpireProposal@）。
- @SnoozedWakes ≜ ∀ pr : pr.status = "snoozed" ~> pr.status = "pending"@
- @NoStuckMixedTree ≜ 崩溃/并发后存在可达的 @Reconcile@ 使树一致（当前无此动作 → 需要新增修复协议）。

### 6.6 建议常量规模（分 4 个 model config，避免一次爆炸）

| Config | CONSTANTS | 目标缺陷 | 预估状态量 |
| --- | --- | --- | --- |
| `MC_approve_race.cfg` | `Projects={p1}`、`MaxV=2`、`Tasks={t1,t2}`、`Reviewers={r1,r2}`、`Humans={h1}`、`Proposals={}`、`Crash={none}` | PLAN-01/04/05/08（并发审批/提交、无 CAS） | 10^5–10^6，TLC 4 workers 分钟级 |
| `MC_submit_crash.cfg` | `Projects={p1}`、`MaxV=2`、`Crash={none,c1..c5}`、`Proposals={}` | PLAN-03/06/07（非原子提交/崩溃窗口） | 10^6，建议 @CONSTRAINT@ planVersion ≤ MaxV |
| `MC_proposal.cfg` | `Projects={p1,p2}`、`MaxV=2`、`Proposals={pr1}`、`Crash={none}` | PLAN-09/10/24（提议 TOCTOU、绕过策略） | 10^5 |
| `MC_liveness.cfg` | `Projects={p1}`、`MaxV=2`、`Time=0..3`、`Proposals={pr1}`、`Decisions={d1}` | PLAN-13/14（TTL/终审活性） | 10^5，用 @PROPERTY@ |

建议：`SYMMETRY` 对 Projects/Reviewers/Humans 做对称归约；@CONSTRAINT@ 限 planVersion/节点数；先用 `Crash={none}` 找逻辑反例，再打开 crash 集合找状态不一致。

### 6.7 模型 → 代码映射（便于合并时反查）

| TLA+ 动作 | JS 入口 |
| --- | --- |
| @SubmitPlan@ 各子步 | `plan.js:373-555` 的 8 个写段 |
| @ApprovePlanCommit@ 各子步 | `plan.js:557-734` 的 7 个写段 |
| @RejectPlanCommit@ | `plan.js:736-807` |
| @HireReviewer/ReviewerReturn/ReviewerTimeout@ | `plan-approver.js:170-537` |
| @BeginFinalReview/FinishFinalReview@ | `plan.js:300-371` |
| @ExpireDecision@ | `decision.js:264-271`（**无调用方**） |
| @ExpireProposal/Wake@ | `proposals.js:145-176`（**无调用方**） |
| @CreateNode/UpdateNodeSpec@ | `tools.js:502-554`、`routes.js:1290-1332` |
| @SubmitProposal/MergeProposal@ | `proposals.js:54-98` |
| @ExecutePropagation@ | `propagation.js:237-321` |
| @DecideChangeset@ / @ApplyChangeset@ | `changeset-service.js:729-870,373-721` |
| @EngineTick/DispatchNode@ | `scheduler.js:145-210`、`controller.js:140-172` |


---

## 7. 与其它子系统的接口

| 方向 | 接口 | 共享持久化字段/表 | 关键约束 |
| --- | --- | --- | --- |
| tools.js → planService | `orch_plan` → `submitPlan` → `planApprover.reviewPlan` | projects/nodes/edges/changesets/tree_versions/requirements/decisions/evidence | 工具运行在 `toolStore`（审计 actor=agent），审批员用 `engineStore` 读（`index.js:308,322-325`） |
| planService → scheduler | 批准写 `project.status='running' + approvedPlanVersion` | projects.status/approvedPlanVersion | scheduler 只读这两个值（`scheduler.js:252-258`）；不读 treeVersion/decision → PLAN-08 |
| planService → engine controller | 批准后 tools/route 自动 `startEngine`（`tools.js:1123-1132`；`routes.js:926-938`） | project.status/driverLease | start 需要 driver 租约（`controller.js:225-231`） |
| planService → changeset | submit 写 pending-approval changeset；approve 标 applied；reject 标 rejected | changesets.status/decisionId、tree_versions.approval | changeset 子系统是树变更唯一载体（INV-11） |
| planService ↔ policy | approve/reject 每次重算 `evaluatePolicy(tree, requirements, author, approverId, budget)` | 无持久 policy 表；结果写 decision.policy/risk | plan 决策不入 verify 路径 → policy version 失效不生效 |
| decision.js ← plan/changeset/audit-review/blind-review | `issueDecision` 唯一构造 | decisions 表 | 只有 changeset 路径调用 verify/consume；plan/audit/blind 不调用 |
| proposals.js ↔ propagation.js | approve 后 execute；waitFor=proposalId | proposals.status/effect/appliedAt、nodes.status（blocked/stale）、sys:gate-<id> | 传播不推进 planVersion/treeVersion → INV-10/11 |
| propagation gate ↔ routes /gate | `decideGate` 仅作用于 `system===true` 的 gate | nodes.status/waitFor、proposals.effect.gateDecision | 与 plan 门禁同为 system 节点，scheduler 靠 id 前缀区分 |
| plan → 证据子系统 | approve 不触碰证据；submit 会 `invalidateEvidenceFor`（plan-resubmit） | evidence.status/staleReason | 计划重提使旧证据失效（`plan.js:448-458`） |
| plan → 需求子系统 | submit 写 `requirements`（active） | requirements 表 | 需求覆盖 P-05 在审批时校验；`orch_require` 可直接 drop 需求（不触发重审） |
| plan → 审计 | plan-approver/audit-review/blind 写 audit 文件日志；planService 经 withAuditStore 记录 store 写 | 文件日志（哈希链） | HTTP 层另有一条 source=http 记录（`routes.js:1409-1430`） |
| plan → 质量/指标 | project.planApprovals / decisions 被 metrics/quality 采样 | decisions（抽样审批率/复核率）、changesets | plan 决策被抽样复核；复核 reject 不撤销已批准计划（PLAN-15 相关） |
| plan ← 启动恢复 | `index.js` 启动扫描 final review running→blocked；`recomputeContainers` | nodes.status、projects.status | recovery.js 不处理 system 门禁 → PLAN-13 |
| UI（client） | state 返回 `plan/approval`（`routes.js:589-602,604-634`）；动作带 expectedVersion | 无（只读 + 命令） | approval.inFlight 来自内存 `statusOf`（`plan-approver.js:547-561`） |

---

## 附录 A：探针与证据（/tmp 脚本，不写入仓库）

统一构造：`createStore(fakeDomain) + openProject({id:'p1',cwd:'/tmp/demo'}) + createPlanService`；
fixture 为 root/phase-1/t-<tag>（task, cat:api, 有 scope+checks）；「派发」用 `planTick`（`scheduler.js:145`）配 live driver 判定。

| 探针 | 场景 | 关键输出（原始） |
| --- | --- | --- |
| A | approve(v1) 与 submit(v2) 交错（在 putDecision 处注入） | `approve:true status:running planVersion:2 approvedPlanVersion:1；t-b:ready；gate-v2:awaiting-human；gate-v1:done；dispatch queued:["t-a","t-b"]` |
| B | 两个 approvePlan 并发 | `both true；2 条 active approve 决策；planApprovals 只有 1 条；changeset applied` |
| C | reject 的 updateProject 失败（模拟崩溃）后 approve | `reject:false storage-failed；project:awaiting-approval gate:cancelled changeset:rejected；reapprove:true decisionId:null status:running changeset:rejected` |
| D | beginFinalReview(v1) 后 submit v2，再 finishFinalReview | `final-v1:running；plan-gate-v1:cancelled；finish:false unknown-gate；final-v1 still running` |
| E | 不带 expectedVersion 的 approve（已有 v1→v2） | `approve true；planVersion:2 approvedPlanVersion:2` |
| F | 两次提交（v1,v2） | `changesets: 1:pending-approval,2:pending-approval` |
| G | 批准后 orch_node create(status:'ready') | `create:true；dispatch queued:["injected","t-a"]` |
| H | 批准后 orch_node update acceptance | `update true；treeVersion v1 hash ≠ live hash` |
| I | approve 与 reject 并发（×3） | 每次都`both true；status:running approved:1 gate:done changeset:applied`（reject 决策 consumed 仍存在） |
| J | 两个不同计划并发提交（×3） | 每次`true/false(tree-version-immutable)；活树=两套节点混合；treeVersions:[1]；再 approve→tree-changed` |
| K | running 节点上重提交计划 | `t-a running→draft；在途 completion transition:false invalid-transition` |
| L | 同 node+changeClass 提议二次提交 | `merged:true；proposalId 相同；patch 已被替换；按旧 id 批准应用新 patch` |
| M | beginFinalReview 后人工先批准，再由复核 finishFinalReview(false) | `human-approve:true；finish-final:true；project:running；plan gate:done；final gate:blocked lastFail:"终审未通过：复核认为仍有风险"` |
| N | 两个 reviewPlan 并发 | `两个 child 会话；inflight 显示 child-2；child-1 完成后 inflight≈空而 child-2 仍在审；最终 escalate 决策 active` |
| P | approve 最后一步 updateProject 失败后 reject | `changeset:1:applied；treeVersion approval=set；gate:done；decision plan/approve:active；reject 成功后 project:planning、gate:cancelled，其余保持 approved` |
| Q | approve+reject 并发且延迟 reject 的项目写 | `both true；最终 planning + gate done + changeset applied + treeVersion approval set + ready 节点 + approve 决策 active + reject 决策 consumed` |

> 复现命令（在仓库根）：`node /tmp/verify-plan-approval.mjs`、`…2.mjs`、`…3.mjs`、`…4.mjs`（脚本不入库）。
> 说明：探针使用 fakeDomain（Map 表）模拟 storageDomain，与 `test/plan*.test.js` 相同；写队列/序列化与真实 store 一致，
> 因此证明的是**同一份 plan.js 代码在相同异步交错下的确定性行为**，不是测试桩自造行为。

---

## 附录 B：未覆盖与移交

- 节点执行/attempt/验收/合并（`attempt.js/merge.js/acceptance.js`）的内部状态机属子系统 C；本文件只覆盖它与审批的接口（running→done、checks 执行、证据失效）。
- 变更集 preview/apply 的完整状态机（含 requirements/propagation 失效细节）属子系统 D；本文只覆盖 approve/reject/decide 与变更集的交界。
- 提议的生命周期（pending/snoozed/expired）在本文件覆盖（因为它与审批分离相关），但传播影响面（impact.js）不在本文展开。
- 复现探针未覆盖：真实 subagents 生命周期（dispose 语义）、真实 audit 哈希链、storageDomain 真实写盘失败模式；这些建议在 TLC 模型以「非确定崩溃/超时/不可用」抽象。
- TLC 建议先做 `MC_approve_race` 求 PLAN-01 反例（预期 4–6 步），再扩到 crash config；本文所有 [ID] 的「待 TLC 验证」在合并时请回填结论（含反例长度/不变量）。
