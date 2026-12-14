# 06 · 测试反推：隐式状态机、覆盖矩阵与未覆盖交错

> 子系统：**测试反推**。证据面：`test/*.test.js` 85 个文件、18,533 行、722 个 `test()` 用例（720 顶层 + 2 嵌套；`node --test`）。
> 方法：把测试断言当「隐藏规格」，反推每个状态机**实际被验证到的迁移边**与不变量；再回读源码，找**测试从未覆盖**的边、交错与崩溃窗口。
> 引用约定：源码/测试一律 `相对路径:行号`。本文只报有代码或测试依据的结论；每条漏洞标注「待 TLC 验证」。
> 与其它分析分册互补：本册不做全量规格复述，只回答「测试证明了什么、没证明什么、没证明的地方会不会炸」。

## 0. 证据口径与结论速览

### 0.1 三条读法

- **断言 → 迁移边**：`test/engine-state.test.js` 直接把 `TRANSITION_TABLE` 当被测对象（`test/engine-state.test.js:50-82`），每条 `transitionTarget(from,event)` 断言就是一条被证明的边；`store.transition` 集成用例（`:237-330`）再证明 CAS/幂等/迟到在写队列内成立。
- **测试名 → 契约**：`engine-*.test.js` 的 188 个用例名基本就是一页验收规格（双派发禁止、不自动 failed、不覆盖主工作区、不重复扣预算、迟到不回灌…）；这些正是 §4 不变量的来源。
- **差集 → 风险**：凡源码里有 `store.transition(...)` 调用、而测试只走 `putNode` 直写模拟状态的边，都是「实现存在、测试没锁死」的边；凡测试用 `putNode` 直接摆状态的地方（如 `test/merge.test.js:159,200` 把节点摆成 `verifying`），说明该状态在测试里是**设定**而非**推导**出来的。

### 0.2 结论速览（细节见 §5）

| # | 结论 | 依据 |
| --- | --- | --- |
| 1 | **queued 节点存在「无派发者」滞留窗口**：tick 只把 `ready/stale→queued` 写库，真正执行在 `dispatch→runNode`；若两条命令之间发生暂停/预算耗尽/崩溃，节点永久停在 `queued`，而调度器候选只收 `ready/stale`、recovery 只收 `running/verifying` | scheduler.js:163-164,233-239；controller.js:122-172；attempt.js:96；recovery.js:127-136。`engine-e2e.test.js:254-269` 的预算用例里 t1 正是滞留 queued，但断言没检查 |
| 2 | **计划重提会把 running/verifying/done 节点重置为 draft**（规格归一化 `status:"draft"`，版本回落 1），绕过迁移表与 CAS；执行中的 attempt 随后 `verify` 迁移会 `invalid-transition`，attempt 无法收尾 | domain.js:488；plan.js:373(无状态门),439-442；attempt.js:400-406；`plan.test.js:132-145` 只覆盖了 ready→draft |
| 3 | **变更集 apply 非原子**：先做 baseHash 预检，再逐条写需求/节点/边，最后才复核 toHash；中途失败或两个 apply 并发会留下半应用树，变更集仍是 draft，且 baseHash 已不匹配 → 后续只能人工修 | changeset-service.js:383-395,504-576,630-634,671；无失败注入/并发测试 |
| 4 | **running 节点被标 deferred 后永不补 stale**：变更集/传播对 running/verifying 只记 `deferred`，等 attempt 结束落 done 后无人重放失效，节点带着旧规格完成 | changeset-service.js:586-596；propagation.js:74-99,128-131；`engine-propagation.test.js:112` 只断言 deferred 被记录 |
| 5 | **隔离回写「先写后冲突」**：逐文件「校验→立即写」，后面的文件冲突时前面的已写入主工作区，节点 blocked(merge-conflict) 但主工作区被部分覆盖 | isolation.js:155-183；`test/isolation.test.js:77-92` 只测单文件冲突 |
| 6 | **project.status 无 CAS**：pause/stop/resume/approve/预算暂停/质量门禁六个写者都是 `updateProject` 读改写；并发时后写覆盖先写，且 controller 内存态（timer/running）可能与持久状态错位 | store.js:325-341；controller.js:242-276；plan.js:715-719；governance.js:34-38；quality.js:190-214 |

## 1. 状态机清单

本仓的「状态机」不是一处集中定义，而是 **11 张持久表 + 4 份内存运行时 + 1 个全局写队列** 的组合。下表先给索引，再逐台展开。

| 编号 | 状态机 | 状态载体 | 状态数 | 迁移执行者 | 主测试文件 |
| --- | --- | --- | --- | --- | --- |
| M1 | 节点生命周期 | `nodes.status` | 11 | state.js 迁移表 + store.transition（含 5 条旁路直写） | engine-state / engine-attempt / engine-e2e |
| M2 | attempt 生命周期 | `attempts.*` | 4 个派生态（未落/在途/终态/摘要） | attempt.js / recovery.js / store.putAttempt | engine-attempt / retry / recovery |
| M3 | 引擎运行时（tick/派发） | 内存 `runtime` | 5 个布尔/集合 | controller.js / scheduler.js | engine-controller / engine-scheduler / e2e |
| M4 | 重载对账 | 持久 attempt + `nodes.status` | 5 个分支 | recovery.js | engine-recovery / engine-resume |
| M5 | 看门狗健康标志 | `nodes.stalled` + 内存 marks | 3 个派生态 | watchdog.js | engine-watchdog |
| M6 | 项目生命周期 | `projects.status` | 5 | plan/controller/governance/quality | plan / engine-controller / governance / quality |
| M7 | 计划审批门禁 + 审批员 | `sys:plan-approval-v*` + 内存 inflight | 6 | plan.js / plan-approver.js | plan / plan-approver / plan-two-agent / plan-changeset |
| M8 | 变更集 + 树版本 | `changesets.status` + `tree_versions` | 5 + 只追加 | changeset-service.js | changeset-service / changeset / plan-changeset |
| M9 | 决策（含票数/绑定） | `decisions.status` + approvals | 4 + 3 结论 | decision.js / changeset-service | decision / changeset-service / plan-two-agent |
| M10 | 提议 + 影响门禁 | `proposals.status` + `sys:gate-*` | 6 + 3 | proposals.js / propagation.js | engine-proposals / engine-propagation / routes-p4 |
| M11 | 合并队列 + 验收锁/漂移 | `merges.status` + `acceptance_locks` | 6 + 锁定/漂移 | merge.js | merge / engine-attempt(P6-16) |
| M12 | 证据生命周期 | `evidence.status` + prevHash 链 | 2 + 链 | evidence*.js / store.putEvidence | evidence / evidence-s2 / evidence-collector |
| M13 | 通知 outbox | `notifications.deliveredAt/ackedAt` + 内存桶 | 3 | notifications.js / store | engine-recovery / store-attempts |
| M14 | 预算/租约/熔断 | `projects.budgetUsed/driverLease/consecutiveFailures` | 计数器 + 租约窗口 | governance.js / budget.js / lease.js | engine-governance / engine-lease-renewal |
| M15 | 节点会话绑定 | `nodes.chat*/activeSessionId` + 内存 inflight | 绑定四元组 | sessions.js | sessions / routes / project-agent |
| M16 | 异常队列 / effect log | `exceptions.status` / `effects.status` | 3 / 4 | exceptions.js / effects.js | effects-exceptions |
| M17 | 存储写队列（基础设施态） | 内存 promise 链 | 串行 | store.js withWrite | store.test:119,130,183,205 |

### M1 节点生命周期（`nodes.status`，11 态）

状态全集：`draft ready queued running verifying awaiting-human blocked done failed cancelled stale`（state.js:15-18；domain.js:16）。事件全集 23 个（state.js:37-71 的键去重：`plan-approve cancel dispatch block await-human direct-done stale start release verify pass fail retry exhaust human-approve human-reject gate-timeout plan-reject unblock give-up overturn requeue manual-retry`）。

事件源全集（这是「隐藏状态机」的真正入口）：

| 事件源 | 具体 | 代码位置 |
| --- | --- | --- |
| 调度 tick | `ready|stale --dispatch/requeue--> queued` | scheduler.js:226-243 |
| attempt 执行器 | `queued-start->running-verify->verifying-pass/fail/exhaust`，失败 `block` | attempt.js:177,400,582,684,828 |
| 合并队列 | `verifying --fail--> blocked`（冲突/集成失败）、`verifying --pass--> done` | merge.js:375,398,411,425 |
| 控制器人工命令 | pause/stop 把 `running/verifying→blocked(stopped)`；resume 先对账再 tick | controller.js:279-325 |
| 重启对账 | `running/verifying→blocked(interrupted)`，可选 `blocked→ready→queued` | recovery.js:101-125,137-158 |
| 影响传播 | `done/ready→stale`、`queued→ready→stale`、`ready/stale→blocked(gate-pending)`、门禁 `awaiting-human→done/cancelled` | propagation.js:85-96,133-147,184,199-206 |
| 变更集应用 | `done/ready→stale`、`queued→ready→stale`；节点 update 直接 `putNode`（含 version+1） | changeset-service.js:591-608,541-553 |
| 计划批准/重提 | 批准把 draft→ready；重提把计划内节点归一化为 draft | plan.js:675-680,439-442；domain.js:488 |
| orch_* 工具 | `orch_retry` blocked→ready；`orch_node update` 可直写任意**非终态** status | tools.js:600-631,518-537 |
| 容器聚合 | 任意子节点写入触发祖先容器状态直写（优先级 blocked>stale>running>awaiting-human>done>draft>ready，混合→running） | store.js:221-278 |
| 看门狗 | 只写 `stalled` 布尔，不改 status | store.js:631-639 |
| 客户端 UI | 只读投影；按钮经 route 回到上面各源 | shared/canvas-data.js、client.js（ax-contract 套件） |

迁移表（含测试覆盖；`—` 表示**源码中不存在该事件的生产者**）：

| from | 触发/命令 | guard | to | 副作用/持久化写入 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- |
| draft | `plan-approve` | —（事件无生产者；批准实际用 putNode 直写） | ready | 无 | state.js:38；plan.js:678 | 无（plan.test:97 走 putNode） |
| 任意非终态 | 计划重提 `submitPlan` | **无项目状态 guard** | draft | status 归 draft、version 回落 1、chat 绑定清空、createdAt 保留 | domain.js:488；plan.js:373,439-442 | plan.test:132（仅 ready→draft） |
| ready | `dispatch`（tick） | project= running ∧ approvedPlanVersion>0 ∧ lease live/未过期 ∧ 依赖 done ∧ 祖先非 draft/cancelled ∧ 无 gate 未决 ∧ 容量/写范围 | queued | transition：status/updatedAt，容器 rollup | scheduler.js:151-195,233-239 | engine-scheduler:306-319,85-108,201-226 |
| ready | `block`（影响门禁） | — | blocked(gate-pending) | blockedReason | propagation.js:133-147 | engine-propagation:86 |
| ready | `stale`（传播 auto） | — | stale | staleReason + 证据失效 | propagation.js:85-96 | engine-propagation:65 |
| ready | `await-human` / `direct-done` / `cancel` | 无生产者 | awaiting-human/done/cancelled | — | state.js:43-46 | 无 |
| queued | `start`（runNode） | 节点 queued ∧ project running ∧ CAS expectedStatus=queued | running | lastAttemptId=attemptId | attempt.js:96-99,177-183 | engine-attempt:162,423；engine-state:237 |
| queued | `release`（传播/变更集） | — | ready | — | propagation.js:92,140；changeset-service.js:591 | 无（engine-propagation:112 只测 deferred 记录） |
| queued | `cancel` | 无生产者 | cancelled | — | state.js:48 | 无 |
| running | `verify` | claim 合法 ∧ CAS expectedStatus=running ∧ attempt 绑定 | verifying | 无 | attempt.js:400-406 | engine-attempt:162 |
| running | `block`（finishBlocked/stop/recovery） | — | blocked | blockedReason{code,message} | attempt.js:828-833；controller.js:296-303；recovery.js:101-106 | engine-attempt:237-347；engine-controller:146；engine-recovery:136 |
| running | `direct-done` | 无生产者 | done | — | state.js:49 | 无 |
| verifying | `pass` | checks+acceptance 通过 ∧ 无 claim-mismatch/tamper ∧ CAS expectedStatus=verifying | done | 证据采集、验收锁、合并记录、attempt 收尾 | attempt.js:497-646；merge.js:425-471 | engine-attempt:162；engine-e2e:156；merge.test:155 |
| verifying | `fail` | 越界/只读/回写冲突/合并冲突/集成失败 | blocked | blockedReason + attempt.failure | attempt.js:459-481,570-579；merge.js:374-423 | engine-attempt:347,435,677-703；merge.test:196 |
| verifying | `retry` | 无生产者 | running | — | state.js:53 | 无 |
| verifying | `exhaust` | continuation 轮次耗尽（审批节点 0 轮） | awaiting-human | attempt.failure + 通知 `awaiting:<node>` | attempt.js:671-707 | engine-attempt:254；engine-acceptance:160 |
| verifying | `cancel` | 无生产者 | cancelled | — | state.js:56 | 无 |
| awaiting-human | `human-approve` / `human-reject` / `gate-timeout` | 无生产者（task 节点） | done/blocked | — | state.js:58-63 | 无 |
| awaiting-human | `plan-reject` | 无生产者 | cancelled | — | state.js:63 | 无 |
| blocked | `unblock` | 人工 retry / recovery autoRetry / runWithRetry | ready | 清 blockedReason；异常队列 resolve | routes.js:1136-1140；tools.js:612-619；attempt.js:899；recovery.js:117 | routes-p4:173；tools.test:265；engine-recovery:225；engine-retry:148 |
| blocked | `give-up` | auto 失败 4 次 | failed | — | attempt.js:878-893 | engine-retry:171；engine-e2e:223 |
| blocked | `cancel` | 无生产者 | cancelled | — | state.js:66 | 无 |
| done | `stale` | 传播 / 合并后漂移 | stale | staleReason + 证据失效 + 通知 drift | propagation.js:85；merge.js:85-97,254-266 | engine-propagation:65；merge.test:66 |
| done | `overturn` | 无生产者 | blocked | — | state.js:67 | 无 |
| stale | `requeue` | tick | queued | — | scheduler.js:235 | engine-scheduler:110-121 |
| stale | `block` / `cancel` | 传播 block 有生产者；cancel 无 | blocked/cancelled | — | propagation.js:133；state.js:68 | 无 |
| failed | `manual-retry` | 无生产者（retry 路由只收 blocked） | ready | — | state.js:69；routes.js:1135 | 无 |
| failed/cancelled | `cancel` | 无生产者 / 拒绝 | — | — | state.js:69-70 | engine-state:77 |
| 容器（project/phase） | 任意子节点写入 | project≠planning；排除 system 子孙；父非 cancelled | 聚合状态 | 直接 writeNode（绕过迁移表与 CAS） | store.js:221-278 | store-rollup:38,51,64,91 |
| 任意节点 | `orch_node update` | 仅拦终态 done/failed/cancelled；HUMAN_ONLY 字段拦结构/范围 | 任意非终态 | putNode 直写；不改 version、不建 attempt | tools.js:518-537 | engine-claim-tool:185-205（断言 ready→blocked 放行） |
| 任意节点 | 删除 | 叶子或 cascade | 行删除 | 关联边清理 | store.js:467-500 | store.test:75,145 |

**非法迁移 / 幂等 / 迟到 / CAS / 重复命令（测试锁死的语义）**

- 非法迁移：未知事件、未知目标状态、事件-目标不匹配、from 状态不接受该事件 → `invalid-transition`，不写库（state.js:113-139；`test/engine-state.test.js:96-102`、`:292-300`）。
- 幂等：`to === from` 直接 `noop`，**在校验事件是否适用于 from 之前**（state.js:130）；重复对账不改 `updatedAt`（`test/engine-state.test.js:129-134`、`:255-264`）。隐含副作用：`running` 节点收到 `start` 事件也会 noop 成功，掩盖了「事件不适用」的错误。
- 迟到：仅当 `from ∈ {running,verifying}` 且 `attemptId` 与 `node.lastAttemptId` 不同 → `late`，不写节点（state.js:125-128；`test/engine-state.test.js:149-168`、`:276-290`）。`queued→running` 是「新 attempt 接管旧绑定」的合法路径不算迟到（`:136-147`）。隐含假设：`attemptId` 是唯一回合代号，且 `lastAttemptId` 必须被每次 attempt 起点覆盖。
- CAS：`expectedStatus`（对比当前 from）+ `expectedVersion`（对比 node.version）+ attemptId；人工动作失败返回 `stale-view`（state.js:141-151；`test/engine-state.test.js:104-127`、`:316-330`）。**注意：`version` 只在变更集/传播 patch 时 +1（changeset-service.js:548；propagation.js:64），引擎迁移从不 bump；且引擎调用 transition 时从不传 `expectedVersion`**——`store.transition` 的调用点清单里只有 scheduler/controller/recovery/attempt/merge/propagation/changeset 全部只给 `expectedStatus`。所以 version CAS 在引擎路径上是**死代码**，只在纯函数测试与 UI 提议（proposals.js:111-114）里被使用。
- 重复命令：tick 双跑第二遍 CAS `stale-transition` 记入 applied 不抛错（`test/engine-scheduler.test.js:337-346`）；同一节点重复派发由 controller `dispatching` Map 挡住（`test/engine-controller.test.js:187-205`）；重复 start 返回 `already:true`（`:124-127`）；重复对账幂等（`test/engine-recovery.test.js:179-205`）。

**M1 未覆盖边（源码有/表里有，但测试从未锁死）**

| 边 | 为什么算「未覆盖」 | 风险 |
| --- | --- | --- |
| `draft→ready`、`ready→awaiting-human`、`ready→direct-done`、`running→direct-done`、`verifying→retry`、`done→overturn`、`failed→manual-retry`、所有 task 级 `cancel` | 事件在源码中**没有生产者**（只有 state.js 表项）；产品层不可达，只能靠 `putNode`/`orch_node` 直写 | 状态机「看起来完整」但半数是死边；TLA+ 应把「无生产者的动作」显式建模为不可达，验证活性缺口（V-13） |
| `awaiting-human→done/blocked/cancelled` | task 节点无生产者；只有 `sys:gate-*` 通过 decideGate 走 `human-approve`（propagation.js:206） | continuation 耗尽的节点进入 awaiting-human 后**没有退出事件**，只能靠 `orch_node` 写非终态（V-13） |
| `blocked→ready` 的失败分支 | 测试只测成功；若 CAS 返回 `stale-transition`，`runWithRetry` 直接 `return {...result, retryError}`（attempt.js:899-906），节点停在原状态且静默 | 重试链中断无告警 |
| 计划重提把 `running/verifying/done/blocked` → draft | 测试只覆盖 ready→draft（plan.test:132-145） | V-02 / S1-S2 |
| `orch_node update` 把节点写成 `running/verifying/queued` | 测试只断言 ready→blocked（engine-claim-tool:185-205）和 done/failed/cancelled 被拒 | 无 attempt、无派发的「假运行」节点；容量被占但无人推进 |
| 容器聚合在并发 transition 下的写 | store-rollup 全是顺序 `putNode`；没有「叶子 transition 与父容器 transition 竞争」用例 | 父容器状态可能被后写的聚合覆盖（聚合无 CAS） |

### M2 attempt 生命周期

attempt 没有显式 status，四个派生态：**未落库**（running 迁移后、putAttempt 前）→ **在途**（`endedAt=null`）→ **终态**（`endedAt` + `stopReason`）→ **摘要化**（`retention=summary`）。字段枚举：`trigger ∈ {initial,retry,retry-new-session,resume,repair,manual}`（domain.js:59）、`stopReason ∈ {completed,aborted,error,max-tokens,timeout,user-abort,interrupted}`（domain.js:61-63）、`retention ∈ {full,summary}`。

| from | 触发/命令 | guard | to | 副作用 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- |
| 未落库 | attempt 起点 `putAttempt` | 节点 running（先迁移后落库） | 在途 | `attemptNo = max+1`；写 session/turnStart/cost | attempt.js:101-104,237-254 | engine-attempt:162 |
| 在途 | `orch_submit_result` claim | 会话有未结束 attempt；节点 kind ∈ task/review/普通 gate/human | 在途(claim 已写) | `attempt.claim/claimedAt`；不写节点 | tools.js:660-690；store.js:645-663 | engine-claim-tool:79-101,139-176 |
| 在途 | 收尾 `putAttempt` | 同一 attemptNo 同一 attemptId | 终态 | `endedAt/stopReason/result/evidence/failure`；保留 claim | attempt.js:637-646,817-827；store.js:589-627 | engine-attempt:162,237；engine-claim-tool:103-125 |
| 在途 | 重启对账 | attempt 未结束 ∧ 会话已死 | 终态(interrupted) | `failure.code=interrupted` | recovery.js:36-43,85 | engine-recovery:136 |
| 在途 | 超官方保留窗口 | 每节点完整保留 N 次 | 摘要 | 裁 result/evidence/files | store.js:553-583 | store-attempts:98-128 |
| 任意 | 同 attemptNo 不同 attemptId | — | 拒绝 | `attempt-conflict` | store.js:600-603 | store-attempts:81-96 |

**未覆盖 / 隐含假设**

- `start(177) → putAttempt(254)` 之间是崩溃窗口：节点 running 无 attempt。`recovery.js:127-160` 用「孤儿节点」分支兜底（`test/engine-recovery.test.js:239-266`），但**只有 `controller.start/resume` 会先对账**；`controller.step` 不 reconcile（controller.js:328-337），崩溃后直接 step/或 `resumeAll` 之外的路径会让节点永远占着容量。
- `done 迁移(582) → putAttempt(637)` 之间是反方向崩溃窗口：attempt 未结束 + 节点 done。`recovery.js:85-98` 会对「节点不在执行态」的未结束 attempt 调 `finishInterrupted`，于是**一次成功的 attempt 会被改写成 `failure.code=interrupted`**（V-10）。`test/engine-e2e.test.js:151-154` 的 `settleAttempts` 注释已经承认「attempt 的 finish 写可能在节点终态之后一拍落库」，但没有任何用例真的在这个窗口崩溃。
- trigger `resume/repair/manual`、stopReason `aborted/max-tokens` 在源码中无生产者；`abort` 走 user-abort（attempt.js:339-345）。
- attempt 保留是**有损**的：摘要化后 evidence 只剩 `{baselineId,summary:true}`（store.js:564-566）；质量门禁的证据覆盖率只认 evidence 表，不受 attempt 摘要影响，但 UI 历史回看会丢证据清单。

### M3 引擎运行时（tick / 派发）

状态在内存：每项目 `{running, timer, ticking, dispatching:Map<nodeId,{controller,startedAt}>, lastTick, driverSessionId}`（controller.js:84-91）。持久侧只有 `projects.status`。

| from | 触发/命令 | guard | to | 副作用 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- |
| 未启动 | `start` | authorize（租约 holder）；project.status=running | running+timer | **先 reconcile**→timer→立即 tick→dispatch | controller.js:225-239 | engine-controller:105-127 |
| running | `start` | 同上 ∧ runtime.running | 不变 | `already:true` | controller.js:232 | engine-controller:124 |
| running | `pause` | authorize | paused（持久） | runtime.running=false；停 timer；在途 attempt 继续 | controller.js:242-255 | engine-controller:129-144 |
| paused | `resume`/`continue` | authorize；project ∈ {paused,awaiting-continue,running} | running+timer | **先 reconcile**→timer→tick | controller.js:258-276 | engine-controller:165,249 |
| running | `stop` | authorize | paused(stopped) | abort 全部 dispatching；running/verifying→blocked(stopped)；防御性收口孤儿节点 | controller.js:279-325 | engine-controller:146,226 |
| running | `step` | authorize；project=running | 不变 | 只一次 tick，不起 timer | controller.js:328-337 | engine-controller:177 |
| 任意 | `dispose` | — | 清空 | 停 timer、abort、清 Map | controller.js:340-350 | engine-controller:207 |
| tick | timer / 人工 | runtime.ticking=false | tick 中 | scheduler.tick→逐条 dispatch→onTick（续租/合并/漂移/质量/看门狗/通知） | controller.js:140-172；host-engine.js:318-356 | engine-e2e:139-147；engine-lease-renewal:68 |
| 派发 | tick 产出的 applied | `dispatching.has(node)=false` | 在途 | 建 AbortController，异步 runNode，finally 删除 | controller.js:122-137 | engine-controller:187 |

**隐藏假设**：

- **tick 单飞真正靠 controller.runtime.ticking**；`createScheduler` 的 `inFlight` 在生产装配里每 tick 都新建一个实例（host-engine.js:213-220 `schedulerOf = (projectId) => createScheduler({...})`），所以 `engine-scheduler.test.js:321-335` 证明的 scheduler 级单飞在生产中**从不共享**。测试与装配存在口径漂移。
- tick 中每条迁移都是独立 CAS 写；从「计划里包含 nodeId」到「dispatch 调 runNode」之间没有任何二次确认，`dispatch` 也不检查节点当前状态。
- `onTick` 的六个旁路各自 try/catch，但 `watchdog.tick()` 与 `notifications.flush()` 只被外层 tick 的 `catch(()=>undefined)` 包住（host-engine.js:354-355）；watchdog 抛错会跳过 flush，反之亦然（逐项 try 只包到 qualityGate 之前）。

### M4 重载对账（recovery）

| from | 触发/命令 | guard | to | 副作用 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- |
| attempt 在途 + 节点 running/verifying | reconcile | sessionAlive()=true | 不变（reconnected） | **只记录**，不接管监控 | recovery.js:74-83 | engine-recovery:165-177 |
| 同上 | reconcile | sessionAlive=false | attempt 终态 interrupted | `finishInterrupted` + `blocked(interrupted)` + 通知 `blocked:<node>:interrupted` | recovery.js:85-114 | engine-recovery:136-163 |
| attempt 在途 + 节点非执行态（含 done） | reconcile | — | attempt interrupted | 只通知 `recovery:<node>:unknown`，不动节点 | recovery.js:85-98 | engine-recovery:207-223（用 ready 节点，未测 done） |
| attempt 在途 + autoRetryOnLoad | reconcile | 默认 false | blocked→ready→queued | 两步 CAS | recovery.js:116-125 | engine-recovery:225-237 |
| 节点 running/verifying + 无在途 attempt | reconcile | 节点 kind ∈ task/review | blocked(interrupted-orphan) | 通知 `blocked:<node>:interrupted-orphan` | recovery.js:127-160 | engine-recovery:239-266 |
| 重复 reconcile | 第二次 | 已结束 attempt 不再处理 | 幂等 | 不重复写/不重复扣预算/不重复通知 | recovery.js:56-58 | engine-recovery:179-205 |

**未覆盖**：queued 节点不归任何分支 → 崩溃/暂停后永久滞留（V-01/V-09）；`reconnected` 分支没有任何「重连监控」动作（V-12）。

### M5 看门狗（`nodes.stalled` 健康标志）

| from | 触发/命令 | guard | to | 副作用 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- |
| 无 mark | watchdog.tick | node.status=running ∧ silent≥window | stalled | 写 `node.stalled=true`；发 ping | watchdog.js:137-168,177-187 | engine-watchdog:188-226 |
| stalled | tick | 活动时间前进 | 解除 | `markStalled(false)`；清 ping/escalate 标记 | watchdog.js:147-152,169-175 | engine-watchdog:228-249 |
| stalled+pinged | tick | now-pingedAt ≥ window | escalated | 通知 `stalled:<node>`（持久 dedupe） | watchdog.js:190-203 | engine-watchdog:188-226（第三次 tick） |
| tick | — | inFlight | skipped | 直接返回 | watchdog.js:118-121 | engine-watchdog:251-264 |
| **node 离开 running** | tick | loadState 不再返回该节点 | mark 被删除 | **不写 stalled=false** | watchdog.js:206 | **无**（V-11） |

### M6 项目生命周期（`projects.status` 5 态）

`planning / awaiting-approval / running / paused / done`（domain.js:14）。写者与迁移：

| from | 触发 | to | 副作用 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- |
| (create) | openProject 缺省 | planning | — | domain.js:164 | store.test:45 |
| planning/running/任意 | `submitPlan` | awaiting-approval | planVersion+1、approvedPlanVersion=null、旧门禁 cancelled | plan.js:517-527 | plan.test:50,132 |
| awaiting-approval | `approvePlan` | running | approvedPlanVersion、planApprovals、门禁 done、变更集 applied | plan.js:681-719 | plan.test:97；plan-changeset:76；routes.test:628 |
| awaiting-approval | `rejectPlan` | planning | 门禁 cancelled、变更集 rejected、旧决策（escalate）不回滚 | plan.js:736-810 | plan.test:119 |
| running/paused | `pause` | paused(paused) | statusReason by human | controller.js:250-254 | engine-controller:129 |
| running | `stop` | paused(stopped) | statusReason by human | controller.js:320-324 | engine-controller:146 |
| paused/awaiting-continue/running | `resume`/`continue` | running | statusReason=null | controller.js:266-276 | engine-controller:165 |
| running/任意 | governor 预算不足 | paused(budget-exhausted) | 节点不动 | governance.js:34-38,81-88 | engine-governance:153 |
| running/任意 | governor 熔断 | paused(breaker) + 通知 | — | governance.js:120-135 | engine-governance:191 |
| running | quality gate | done(quality-gate-passed) / paused(quality-gate-failed) | statusReason.report | quality.js:188-231 | quality.test:99 |
| running | changeset apply | 不变（只推 planVersion/approvedPlanVersion） | 单条 updateProject | changeset-service.js:650-656 | changeset-service:67 |

**未覆盖**：所有并发写者组合（V-06）；`done` 之后无法回退（无 reopen 动作）；`controller.resume` 允许的 `awaiting-continue` 不在 `PROJECT_STATUSES` 里（controller.js:263 vs domain.js:14），是死分支。

### M7 计划审批门禁 + 审批员

门禁节点 `sys:plan-approval-v<N>`：提交时 `awaiting-human`（plan.js:484-515）→ 批准 `done`（plan.js:681）、重提时旧门禁 `cancelled`（plan.js:433-438）、驳回 `cancelled`（plan.js:779-785）。终审门禁 `sys:final-review-v<N>`：`running`（plan.js:318）→ `done/blocked`（plan.js:356-370），全部 putNode 直写。

审批员（plan-approver）是内存态状态机：`reviewPlan` → `inflight.set(projectId,{planVersion,sessionId,startedAt,label})` → 子代理 startActivation → 180s 超时（AbortSignal.timeout，plan-approver.js:260）→ 解析 structured/文本 JSON → `approvePlan/rejectPlan(expectedVersion)`；失败/不可用/高风险 → 保留人工审批并写 `gate.lastFail`（plan-approver.js:214-230）。双人复核：high 风险仅 P-08 可再派第二独立审批员；critical/驳回/不可用转人工（plan-approver.js:294-461；`test/plan-two-agent.test.js:60-160`）。

| from | 触发 | guard | to | 副作用 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- |
| 无 inflight | `reviewPlan` | project.status=awaiting-approval ∧ driver 可用 | inflight | 启动审批子代理、绑定门禁会话 | plan-approver.js:170-215,379-403 | plan-approver:75,179,206 |
| inflight | 结论 approved | 解析成功 ∧ approvePlan 通过 | 无 inflight | approvePlan(expectedVersion) | plan-approver.js:480-530 | plan-approver:75 |
| inflight | 结论 rejected | 解析成功 | 无 inflight | rejectPlan + 理由 | plan-approver.js:470-500 | plan-approver:102 |
| inflight | 解析失败/超时/启动失败 | — | 保留 awaiting-human | 释放会话/fallback 审计/lastFail | plan-approver.js:329-377,429-460 | plan-approver:136,159,239,429,461 |
| inflight | 高风险 escalate | riskOnly ∧ high | 再派第二审批员 | needs-human / 双人 approve | plan-approver.js:392-440 | plan-two-agent:60,69,90,103 |
| inflight | 重启 | 进程退出 | 丢失 inflight | 门禁只剩 awaiting-human（注释承认 plan-approver.js:211） | — | 无测试 |

**未覆盖**：并发 `reviewPlan`（无 inflight 互斥检查，V-17）；`approvePlan` 内 `touchProject` 失败会留下 active 决策（plan.js:702-721 先 issue/putDecision 再 touchProject）。

### M8 变更集 + 树版本

变更集状态：`draft/pending-approval/applied/rejected/superseded`（changeset.js:23）。

| from | 触发 | guard | to | 副作用 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- |
| 无 | `preview` | 基线 hash、策略判定 | draft | 写草案；旧的更早 draft 标 superseded | changeset-service.js:284-370,319 | changeset-service:67；changeset.test:21 |
| draft | `apply` 策略 approve | liveHash=baseHash ∧ toHash 预检 ∧ 决策/自动批准 | applied | 写需求/节点/边→失效证据/标 stale→树版本→planVersion | changeset-service.js:373-672 | changeset-service:67,224,290 |
| draft | `apply` 策略 reject | — | rejected | 写决策 + 审计 | :432-444 | changeset-service:126 |
| draft | `apply` 策略 escalate | — | pending-approval | 落 escalate 决策 | :446-483 | changeset-service:141,353 |
| pending-approval | `decide` approve | 状态 pending ∧ 决策票数足 | 不变（返回决策，随后 apply） | 双人复核：第一票 partial，第二票完整 | :729-870 | changeset-service:175,353；routes.test:822 |
| pending-approval | `decide` reject | — | rejected | 决策 consumed、审计 | :832-845 | changeset-service:205 |
| draft/pending | 新 preview 基线上移 | baseVersion 落后 | superseded | 旧草案关闭 | :319 | 无 |
| — | `apply` 基线漂移 | liveHash≠baseHash | 拒绝 changeset-stale | 不改任何状态 | :383-387 | changeset-service:252 |
| — | `apply` 中途写失败/并发 apply | **无 guard** | 半应用（无回滚） | 树/版本可能部分推进 | :504-576,630-634 | 无 |

树版本：只增不改；同 version 同 hash 只允许补 approval（store.js:890-913；`test/store-v4.test.js:81-94`）；approvePlan 前比较 live hash 与绑定 hash（plan.js:566-573；`test/plan-changeset.test.js:93-102`）。

### M9 决策（含票数 / nonce / 过期 / 消费）

状态 `active/consumed/expired/revoked`（decision.js:18）。

| from | 触发 | guard | to | 副作用 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- |
| 无 | issueDecision | 类型/结论合法 ∧ approver.id ∧ author≠approver（approve）∧ 高风险门槛（critical 必须 human；high 必须 2 独立 agent 或 human） | active | subjectHash/contentHash/nonce/expiresAt/approvals | decision.js:117-197 | decision.test:38,65,74,120 |
| active | verifyDecision | 未过期 ∧ subjectHash 一致 ∧ contentHash 复算一致 ∧ approver≠author ∧ policy 版本一致 ∧ 票数足 ∧ 风险可批 | 不变 | 只读 | decision.js:205-246 | decision.test:55,99 |
| active | consumeDecision | active | consumed | consumedAt/By | decision.js:249-262 | decision.test:86；changeset-service:67 |
| active | revokeDecision | active | revoked | supersededBy | decision.js:274-277 | decision.test:86；changeset-service:175 |
| active | expireDecisions | 过期 | expired | **无调用者** | decision.js:265-271 | **无**（V-20） |

### M10 提议 + 影响传播门禁

提议状态：`pending/snoozed/approved/rejected/expired/superseded`（domain.js:275）。

| from | 触发 | guard | to | 副作用 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- |
| 无 | `submit` | 节点存在、changeClass 合法 | pending | expiresAt=now+24h；同 node+class 的 pending/snoozed 合并 | proposals.js:54-98 | engine-proposals:65,87 |
| pending/snoozed | `decide` approve/reject | 状态 ∈ {pending,snoozed}；`expectedVersion` 仅在调用方传入时校验 | approved/rejected | decidedBy/At/Note | proposals.js:103-124 | engine-proposals:99,119；routes-p4:72 |
| pending/snoozed | `snooze` | 状态合法 | snoozed | snoozedUntil=+2h | proposals.js:127-143 | engine-proposals:131 |
| snoozed | `wakeSnoozed` | now≥snoozedUntil | pending | — | proposals.js:146-156 | engine-proposals:131 |
| pending | `expire` | now≥expiresAt | expired | — | proposals.js:159-169 | engine-proposals:152 |
| approved | `execute`（route 批准后自动调） | proposal.status=approved ∧ appliedAt 为空 | auto/human/none | patch 应用；auto→下游 stale；human→建 `sys:gate-*` + 分支 blocked(gate-pending) | propagation.js:53-100,103-152,237-321 | engine-propagation:65,86,112,132；routes-p4:120 |
| gate awaiting-human | `decideGate` approve | gate.kind=gate ∧ system ∧ status=awaiting-human ∧ 关联 proposal 存在 | done | blocked(gate-pending) 节点 unblock→stale、证据失效 | propagation.js:169-228 | engine-propagation:152；routes-p4:137 |
| gate awaiting-human | `decideGate` reject | 同上 | cancelled | **分支保持 blocked，blockedReason 仍是 gate-pending**（注释说 gate-rejected，代码未改） | propagation.js:183-191 | engine-propagation:152（不断言 reason） |

### M11 合并队列 + 验收锁/漂移

`merges.status ∈ {queued,merging,applied,conflict,failed,skipped}`（domain.js:1143）。

| from | 触发 | guard | to | 副作用 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- |
| 无 | `enqueue`（mergeQueue 开启） | attempt 验收通过 | queued | 记录 preparedDir/before 哈希/scope | merge.js:275-314 | merge.test:155 |
| queued/merging | `processQueued` | tick 调用 | merging | 串行 apply | merge.js:332-348 | merge.test:155 |
| merging | apply 冲突 | isolation.apply 失败 | conflict | 节点 blocked(merge-conflict)、异常队列、effect failed、通知、discard | merge.js:374-382 | merge.test:92(applyIsolated级)；processQueued 级未测 |
| merging | 集成/节点 checks 失败 | — | failed | 节点 blocked(integration-failed/checks-failed)、异常、通知 | merge.js:407-423 | merge.test:196 |
| merging | 全部通过 | — | applied | 节点 verifying→done、证据采集、验收锁、effect done | merge.js:425-471 | merge.test:155,231 |
| queued/merging | 节点不是 verifying | — | skipped | **discard 隔离副本（工作丢失）** | merge.js:360-364 | 无 |
| done | 漂移 sweep/reconcile | 锁内文件 hash≠当前 | stale(merged-drift) | 证据失效、通知、审计 | merge.js:83-114,254-266,117-134 | merge.test:66,134 |

### M12 证据生命周期

| from | 触发 | guard | to | 副作用 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- |
| 无 | `putEvidence`（attempt 通过/合并后） | 记录哈希可复算；prevHash 自动接链；createdAt 单调 | valid | 写 evidence、串链 | store.js:916-963 | store-v4:113；evidence-collector:114 |
| 已存在同 id | putEvidence | recordHash 相同 | 仅更新 status/staleReason | 内容不可改写 | store.js:926-943 | store-v4:95,113 |
| 任意 | invalidateEvidenceFor | 只处理 valid；node 命中 | stale | 只改生命周期字段，链哈希不变 | evidence-invalidation.js；evidence.js:markEvidenceStale | evidence-s2:109；changeset-service:107 |
| valid | replayManifest | 记录哈希/版本/命令/依赖锁/验收项一致 | 不变 | 只读判定 | evidence-replay.js | evidence-s2:64,94 |

### M13 通知 outbox

| from | 触发 | guard | to | 副作用 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- |
| 无 | `notify` | dedupeKey/projectId/kind 必填 | pending | upsert（保留 createdAt/deliveredAt/ackedAt） | notifications.js:51-60；store.js:1033-1064 | engine-recovery:76 |
| pending | `flush` | 每分钟 ≤2 次（内存桶） | delivered | followup 唤醒 + deliveredAt | notifications.js:68-99 | engine-recovery:102-130 |
| delivered | `ack` | — | acked | ackedAt（首次保留） | store.js:1066-1089 | store-attempts:164-176 |
| 超限 | putNotification | 上限淘汰 | 淘汰 | acked→delivered→pending 顺序 | store.js:1002-1031 | store-attempts:178-200 |

### M14 预算 / 租约 / 熔断

| 状态 | 触发 | guard | 迁移 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- |
| 租约无 | `heartbeat`（tick ≥30s / withDriver） | sessionId 非空 | 写 {sessionId,heartbeatAt,expiresAt=+90s} | governance.js:43-49；host-engine.js:318-331 | engine-lease-renewal:68,90；engine-governance:216 |
| 租约有效 | `authorize` | sessionId=holder ∧ now<expiresAt | ok；否则 not-driver | lease.js:57-62 | engine-governance:82 |
| 预算 | `reserveAttempt`（runNode 前） | attemptsBudgetCounted+1 ≤ attempts ∧ tokens/dayTokens（仅显式配置） | 累加计数/预留；不足→paused(budget-exhausted) | budget.js:69-101；governance.js:61-90 | engine-governance:101,153；engine-e2e:254 |
| 预算 | `settleAttempt`（runNode finally） | — | 累加 tokens/dayTokens/activeMs/attemptsRecorded | budget.js:110-134；host-engine.js:241-259 | engine-governance:171 |
| 熔断 | `recordResult`（每次 runNode 后） | 成功清零；失败+1 | ≥阈值→paused(breaker)+通知 | governance.js:111-136 | engine-governance:191 |

### M15 节点会话绑定

| from | 触发 | guard | to | 副作用 | 代码位置 | 测试覆盖 |
| --- | --- | --- | --- | --- | --- | --- |
| 无绑定 | `openForNode` | driver cwd 属于项目工作区 | continuable child | 落 chatSessionId/parent/pinned；pin sandbox | sessions.js:496-533 | sessions.test:110,492,481 |
| 有绑定且 parent 匹配 | 复用 | live child 可 waitForLive | 复用 | 不重新 activate；必要时重 pin | sessions.js:216-260 | sessions.test:216,236 |
| 有绑定但 parent 不同 | 新建 | — | 新 child | 覆盖绑定 | sessions.js:496-529 | sessions:397 |
| 并发打开同一节点 | inflight 合并 | — | 共享一次 activation | 内存 Map | sessions.js:245,522-529 | sessions.test:347 |
| 带 cwd（隔离 attempt） | 一次性隔离会话 | — | mode=isolated | 不写 chat 绑定 | sessions.js:427-459 | sessions.test:427,459；engine-attempt:638-675 |

### M16 异常队列 / effect log（简）

- 异常：open → resolved（`resolve`，tools.retry 时同步关闭，tools.js:621-629）；同 node+code 只留一条 open（exceptions.js:61-89；`test/effects-exceptions.test.js:48-68`）。`dismissed` 状态只出现在查询过滤参数里（tools.js:250），无生产者。
- effect：同 (project,key) 幂等 upsert（effects.js:29-46；`test/effects-exceptions.test.js:32-46`），状态 started/done/failed/skipped。设计文档称「冷恢复先查 effect log」（effects.js:8），但源码中 effect log 的唯一消费者是 merge.js；agent 工具 `orch_effect` 才走它，引擎恢复路径**不查**。

### M17 存储写队列（所有状态机的公共底座）

`withWrite` 是单进程内唯一的串行化原语（store.js:66-71）：`queue = queue.then(operation)`。它保证「读→校验→写」在 store 内原子，**但只覆盖单次 store 调用**。凡是跨多次 store 调用的业务流程（plan submit、changeset apply、propagation execute、merge processQueued、isolation apply、controller 命令）都不原子；测试只在 `store.test.js:119-145,183-220` 证明队列本身不丢写、存储拒绝后队列继续工作。

### 1.18 覆盖矩阵总表

| 状态机 | 测试文件（用例数） | 已覆盖的关键边 | 未覆盖边/风险 |
| --- | --- | --- | --- |
| M1 节点 | engine-state(16) engine-attempt(37) engine-e2e(6) engine-scheduler(17) engine-recovery(8) engine-controller(11) merge(8) | 主链路、blocked/failed/awaiting-human、stale、CAS/幂等/迟到 | 死事件边；plan 重提降级；orch_node 直写；容器聚合并发 |
| M2 attempt | engine-attempt(37) engine-retry(7) engine-claim-tool(10) store-attempts(8) | 起点/claim/收尾/interrupted/保留/冲突 | done↔attempt 两处崩溃窗口；trigger/stopReason 死枚举 |
| M3 运行时 | engine-controller(11) engine-scheduler(17) engine-e2e(6) engine-lease-renewal(2) | start/pause/resume/stop/step/dispose/单飞 | 命令并发；tick 与 runNode 完成交错；queued 滞留；schedulerOf 每 tick 重建 |
| M4 recovery | engine-recovery(8) engine-resume(3) engine-e2e(6) | interrupted/orphan/autoRetry/幂等 | queued 不归；alive 不接管；成功 attempt 被改 interrupted |
| M5 watchdog | engine-watchdog(6) | ping/升级/活动解除/单飞 | stalled 泄漏（离开 running） |
| M6 项目 | plan(6) engine-controller(11) governance(10) quality(6) engine-resume(3) | 5 态主路径 | 并发写者；done 不可重开；awaiting-continue 死分支 |
| M7 计划门禁 | plan(6) plan-approver(19) plan-two-agent(10) plan-changeset(8) tools(12) routes(19) | 批准/驳回/重提/双人复核/超时/fallback | 并发 review；approvePlan 决策孤儿；重提期间节点降级 |
| M8 变更集 | changeset-service(12) changeset(6) plan-changeset(8) store-v4(6) | 预览/应用/拒绝/升级/审批/漂移/幂等哈希 | 并发 double apply；中途失败回滚；deferred 不补 stale |
| M9 决策 | decision(7) changeset-service(12) audit-review(3) | 绑定/过期/消费/撤销/双人/风险 | expired 不可达；并发消费；决策 GC |
| M10 提议/门禁 | engine-proposals(7) engine-propagation(6) routes-p4(7) tools-p4(5) engine-impact(5) | 合并/决策/ snooze/过期/auto/human 门禁 | 无 expectedVersion 的 lost update；gate-rejected 未写；deferred |
| M11 合并 | merge(8) engine-attempt(37) quality(6) | 入队/合并/冲突/集成失败/漂移/交叉漂移 | skipped 丢工作；processQueued 并发；merging 崩溃重入 |
| M12 证据 | evidence(6) evidence-s2(5) evidence-collector(4) store-v4(6) | 内容寻址/链/失效/重放/只读验收 | done↔evidence 崩溃窗口；中间版本证据与 spec 漂移 |
| M13 通知 | engine-recovery(8) store-attempts(8) | 去重/限流/淘汰/ack | followup 失败热循环；桶内存态；重复阻塞不再唤醒 |
| M14 治理 | engine-governance(10) engine-lease-renewal(2) | 租约/预算/熔断 | day 桶不重置；计数口径分叉；withDriver 自动换 driver |
| M15 会话 | sessions(23) routes(19) project-agent(9) driver(5) worker-preset(3) | 复用/新建/inflight/隔离/pin/preset 回退 | 死绑定；跨进程 inflight |
| M16 异常/effect | effects-exceptions(3) | 幂等/合并/分类/上限 | dismissed 死状态；effect started 悬挂；冷恢复不查 |
| M17 写队列 | store(14) store-attempts(8) | 队列语义/存储拒绝 | 跨调用业务流程非原子（被各状态机继承） |

## 2. 隐藏状态（不叫 status 但等效状态的东西）

| 类别 | 隐藏状态 | 语义/为什么等效状态 | 代码位置 | 测试证据 | 风险 |
| --- | --- | --- | --- | --- | --- |
| 版本/generation | `node.version` | 规格版本；审批提议 `expectedVersion`/CAS 的依据 | domain.js:208；state.js:141-151 | engine-state:316-330（手动 putNode 改版本） | 引擎迁移从不 bump、transition 调用从不传 expectedVersion → CAS 在引擎路径空转；重提计划还会把 version 回落为 1（domain.js:488 无 version 字段 → NODE_SCHEMA 默认 1） |
| 绑定 | `node.lastAttemptId` | 迟到事件的唯一凭据 | state.js:126,168 | engine-state:149-168 | 只在 running/verifying 校验；blocked/done 的迟到事件不校验 attempt |
| 布尔标志 | `node.stalled` | running 上的健康标志（非终态） | domain.js:226；store.js:631-639 | engine-watchdog:188-249 | 离开 running 后无人清（V-11） |
| 原因载荷 | `node.blockedReason` / `staleReason` | 状态附带的「为什么」，UI/重试决策依赖 | state.js:166-173 | engine-state:170-197 | 进入非 blocked/stale 清空；但 gate 驳回后 reason 仍是 `gate-pending`（M10） |
| 会话四元组 | `chatSessionId/chatParentSessionId/chatSandboxPinned/activeSessionId` | 节点「对话」绑定与 sandbox pin 三态（true/false/null） | domain.js:235-240；sessions.js:427-460 | sessions:110-260,325 | pin=null 表示未知；复用路径不重算；隔离会话不写绑定 |
| 租约 | `driverLease {sessionId,heartbeatAt,expiresAt}` | 时间戳派生「谁有权发人工命令」 | lease.js:20-28；governance.js:43-49 | engine-lease-renewal:68,90 | 过期=not-driver；但 host-engine.withDriver 会自动 ensureDriver 换新 driver |
| 计数 | `consecutiveFailures` | 熔断状态（阈值 3） | governance.js:111-136 | engine-governance:191 | 预算/暂停结果也计失败 |
| 计数 | `budgetUsed.{attemptsBudgetCounted,attemptsRecorded,reservedTokens,dayTokensUsed,...}` | 8 个计数器共同定义「还能不能跑」 | domain.js:54-57；budget.js:69-134 | engine-governance:101-142 | attemptsBudgetCounted 在 reserve 就 +1，`recorded:false` 不回退；dayTokensUsed 无日切（V-18） |
| 双版本 | `planVersion` vs `approvedPlanVersion` | 计划/批准是否同步；调度器只看 approved>0 | scheduler.js:252-258；plan.js:715-719 | plan.test:97；engine-scheduler:219 | 正常写者成对更新；直接 updateProject 或崩溃窗口可造出 running+approved=old |
| 窗口 | `planApprovals[]`（仅留 20） | 审批历史与 subjectHash 绑定 | plan.js:702-712 | plan-changeset:76-91 | 截断后旧批准不可复核 |
| 链接 | `sys:gate-*.waitFor` = proposalId | 门禁与提议的隐式外键 | propagation.js:118-121,177 | engine-propagation:86,152 | proposal 过期/被删后门禁成孤儿（decideGate 返回 unknown-proposal，无清理） |
| 回合信号 | `attempt.claim` / `claimedAt` | 「turn 完成」的唯一信号（没有 turnId） | turn-port.js:123-130；tools.js:676 | engine-turn-port:84-100 | 任何同会话 turn 都可推进 claimedAt（V-08） |
| 有损 | `attempt.retention ∈ {full,summary}` | 历史证据是否完整；summary 后不可恢复 | store.js:553-583 | store-attempts:98-128 | 摘要化无提示；审计回看丢证据 |
| 轮次 | `attempt.correctionRounds` / `failure.code` | continuation 是否继续、失败分类 | attempt.js:671,710；retry.js | engine-attempt:254；engine-retry:89-146 | 失败码是 runWithRetry 的判据；blocked→failed 只看历史 attempts |
| 内容绑定 | `decision.{subjectHash,contentHash,nonce,approvals,requiredApprovals}` | 可复核/防重放审批 | decision.js:50-66,117-197 | decision:38-118 | expired 状态不可达（V-20）；票数只按 approverId 去重 |
| 计时器派生 | `proposal.expiresAt/snoozedUntil`、`decision.expiresAt`、`lease.expiresAt`、`notification.deliveredAt/ackedAt` | 「到点/已办」由时间戳派生，没有显式 timer 表 | proposals.js:95,151,164；lease.js:46-49；store.js:1043-1049 | engine-proposals:131,152；engine-governance:68 | 只有「读时判定」；过期/唤醒依赖 sweep 被调用（影响卡刷新才 sweep） |
| 哈希绑定 | `changeset.{baseHash,toHash,baseVersion,toVersion}`、`treeVersion.approval.contentHash` | 乐观并发控制（baseHash 比对） | changeset-service.js:383-395；plan.js:566-573 | changeset-service:252；plan-changeset:93 | 只在 apply 入口比对一次；写序列中间不再校验（V-03） |
| 外部文件状态 | `merge.preparedDir`、`merge.before{}`、`isolation.prepared.files` | 隔离副本与主工作区哈希快照；生命周期=merge 记录 | merge.js:275-302；isolation.js:95-135 | merge.test:155；isolation.test:33-92 | 副本是唯一数据源；skipped/失败即丢弃（V-22） |
| 锁 | `acceptance_locks.files[].hash` | 「验收后没变」的断言；漂移检测依据 | merge.js:216-248 | merge.test:66,134 | 锁只覆盖本次改动文件；删除记 deleted |
| 链 | `evidence.prevHash/recordHash/createdAt` | 追加顺序即链顺序；createdAt 单调由 store 保证 | store.js:944-963 | store-v4:113；evidence:43 | 全局每项目一条链，跨节点交错；重算 recordHash 需同时改 prevHash |
| 抑制状态 | `notification.deliveredAt/ackedAt` | 已投递/已读 = 不再唤醒 | store.js:1043-1049 | store-attempts:130-176 | 同一 dedupeKey 跨失败回合复用 → 第二次阻塞不再唤醒（V-16） |
| 内存单飞 | controller ticking/dispatching；scheduler inFlight；sessions inflight；watchdog marks；merge queues；notifications buckets；plan-approver inflight | 进程内互斥/去重/限流 | controller.js:84-91；scheduler.js:223；sessions.js:245；watchdog.js:112-113；merge.js:51-57；notifications.js:43；plan-approver.js:110 | engine-controller:187；engine-scheduler:321；sessions:347；engine-watchdog:251；engine-recovery:102；plan-approver:406 | 重启即清空；多进程/多实例不共享（V-21/V-24） |
| 外部身份 | agent session.header.{agentPreset,cwd} | 决定 worker 白名单是否生效、会话是否属于项目 | worker-tool-guard.js:83-90；host-engine.js:84-88 | worker-tool-guard:52,89；engine-driver-scope:55-101 | header 缺失/不匹配→不收窄（fail-open，V-19） |
| UI 派生 | panel surface（closed/FAB/empty/detail）、canvas run-state（idle/live/paused/stopped/awaiting）、approval placeholder | 客户端状态机；会发命令但不持久 | shared/panel-state.js；shared/canvas-run-state.js；shared/dx.js | panel-state:7-175；canvas-feedback:105,269；ax-contract:1079 | UI 与服务器状态可能短暂分叉（乐观 toast）；命令通道以 payload.sessionId 认证 |

## 3. 并发与异步交错点

| # | 交错点 | await 前读 / 后写 | 代码隐含的时序假设 | 违反后的后果 | 测试 |
| --- | --- | --- | --- | --- | --- |
| C1 | `store.withWrite` 全局串行 | 任意写 | 「单进程、单 store 实例」；跨进程共享存储文件未验证 | 两进程各持队列 → CAS 失效、双写 | store.test:119-145,183 |
| C2 | `attempt.run` 起点 | transition(running) → ensureSession → setNodeActiveSession/chat → putAttempt | 崩溃后必有一次 reconcile 再派发 | running 无 attempt 的孤儿（recovery:127 兜底，但 step 不 reconcile） | engine-recovery:239；无崩溃注入 |
| C3 | `attempt.run` 终点 | transition(done) → 证据 → 合并记录 → 锁 → putAttempt | 成功 attempt 的收尾写最终会到达 | 成功 attempt 被 recovery 改成 interrupted；证据/锁缺失 | engine-e2e:151（注释承认） |
| C4 | 隔离回写 | hashAt(main) → writeFile(main) 每文件一次 | 检查与写入之间无人改主工作区 | TOCTOU 覆盖；前面的文件已写、后面的冲突 → 半应用 | isolation.test:77（单文件） |
| C5 | changeset apply | baseHash 预检 → 需求写 → 节点写 → 边写 → 证据失效 → 树版本 → 项目版本 → changeset applied | 期间无人写同一项目、不会存储失败 | 半应用 + changeset-stale 死锁；两个 apply 并发双写 | 无 |
| C6 | plan submit | 校验 → 取消旧门禁 → 写节点（draft）→ 写边 → 证据失效 → 写 changeset/tree → 写新门禁 → updateProject | 提交期间项目不在执行 | running 节点被降级；attempt verify 失败后静默 | plan.test:132 只测 approve 后立即重提 |
| C7 | plan approve | expectedVersion 校验 → live tree hash 校验 → 策略/决策 → 逐节点 draft→ready → 门禁 done → changeset applied → tree approval → touchProject | 期间树不变 | 中途失败留「部分 ready + 门禁未决」；重试可自愈（幂等） | plan-changeset:93 |
| C8 | tick 与派发 | scheduler.tick 写 queued → 返回 applied → controller.dispatch → runNode | 写 queued 与开始执行之间无失败 | queued 滞留（暂停/预算/崩溃）；节点计入容量但永不派发 | 无（e2e 不停顿地跑完） |
| C9 | pause/stop 与在途 attempt | 停 timer/abort → 逐节点 transition blocked → updateProject paused | 在途 attempt 不会在 stop 之后再落终态 | stop 的 blocked(stopped) 被后续 done 覆盖；paused 项目里节点 done | engine-controller:146（runNode 永不 resolve） |
| C10 | 人工命令并发 | controller 各命令先读 runtime/project 再 await updateProject | 同一项目不会并发收到命令 | timer/running 与持久 status 错位；paused 但 timer 在跑；running 但无 timer | 无 |
| C11 | watchdog ping | sendMessage(driver→child) 与 attempt turn 并发 | ping 不会产生 claim、不干扰正在跑的 turn | ping 触发模型调用 orch_submit_result → 假 claim 被 turn-port 当完成 | 无 |
| C12 | turn-port claim 轮询 | 读 baselineClaimedAt → sendMessage → 轮询 compare claimedAt > baseline | 只有本轮 turn 会写 claim，且毫秒时间戳严格递增 | 无关 turn 的 claim 被接受；同毫秒写 claim 被漏掉 → 误判 timeout | engine-turn-port:84（写 claim 的 sleep 早于投递完成） |
| C13 | merge 队列 | enqueue（串行）→ processQueued 读列表 → set merging → apply → checks → transition done | 同一时刻只有一个 processQueued | 两次 processQueued 可同时取到 queued/merging → 双 apply；checks 期间外部再改工作区无再校验 | merge.test:155（单次调用） |
| C14 | 漂移 sweep 与 attempt 收尾 | sweep 读锁 hash → transition stale；attempt 正在写文件 | sweep 5s 节流且不阻塞执行 | done 判定后、锁写入前的写不会被发现；锁刷新可覆盖旧锁 | merge.test:66 |
| C15 | plan-approver 与 orch_plan | submitPlan(await) → reviewPlan(await 180s)；期间可再次 orch_plan / 人工审批 | 同一 planVersion 只有一个审批员 | 两个审批员对同版本并行；token 浪费/审计重复 | plan-approver:75 单次 |
| C16 | 通知 flush 与 followup | 取 pending → await followup → 写 deliveredAt | followup 成功或失败都不阻塞 tick | 失败不写 delivered 也不计桶 → 每 2s 重试同一唤醒（热循环） | engine-recovery:102（成功路径） |
| C17 | 看门狗 marks 与节点状态 | loadState 只取 running；marks 按 key 保留 | 节点离开 running 时该 key 会进入 not seen 分支 | 直接删 mark，不写 stalled=false（V-11） | engine-watchdog:228（活动刷新，不是状态变化） |
| C18 | sessions inflight | key=nodeId（隔离会话另算）→ 合并并发打开 | 相同 driver + 同 cwd 才共享一个 child | 不同 driver 并发打开会各建 child（已锁：sessions:397） | sessions:347,397 |
| C19 | controller tick 内 onTick 六旁路 | 续租 → processQueued → sweep(5s) → quality → watchdog → flush | 任一失败不影响其它 | 顺序执行且部分未 try；watchdog/flush 抛错会互相跳过 | 无 |
| C20 | 预算 reserve/settle 与 pause | reserve 用 mutateProject 原子；settle 用 updateProject 读改写 | 同一项目 settle 不并发 | 并发 settle 丢计数（updateProject 无 CAS） | engine-governance:101 |

**这些交错点背后的 8 条全局时序假设**（源码注释/测试均未显式声明，但实现依赖）：

1. **单进程单实例**：所有内存单飞、写队列、限流桶、inflight 都只在进程内有效；没有任何跨进程锁/存储事务（store.js:60-71 注释只讨论单实例）。
2. **store 调用是原子的、业务流程不是**：跨多次 store 调用靠「没人同时动同一项目」的假设；除 store 队列外无第二把锁。
3. **失败即静默**：finishBlocked/blockQuietly 不检查 transition 结果（attempt.js:802-833）；dispatch 不检查 runNode 结果（controller.js:129-136）。
4. **崩溃后必有一次 reconcile**：只有 start/resume/resumeAll 会 reconcile；step 与 tick 本身不会。
5. **1 次 tick = 1 个成功派发窗口**：queued 写入后必然在同一 tick 内被 dispatch；一旦错过没有任何补偿。
6. **claim 只来自本轮 turn**：turn-port 只用 claimedAt > baseline 判完成，没有 turnId/nonce 关联。
7. **人只按正常顺序点按钮**：controller 命令无互斥，测试全部串行调用。
8. **status 与内存态同源**：项目 running/paused 与 controller runtime.running/timer 被视为等价，实际两者可能被并发写拆开。

## 4. 隐含不变量（可 TLA+ 表达的谓词）

下表把测试断言 + 源码注释 + 设计文档（VERIFICATION.md / DETAIL.md）里的隐含要求写成谓词；标「不成立」的是本文认定需 TLC 证伪/确认的。

| # | 谓词（TLA+ 风格） | 来源 | 现状 |
| --- | --- | --- | --- |
| I1 | `TypeOK`：node.status ∈ 11 态；attempt.stopReason ∈ 枚举；changeset.status ∈ 5 态；merge.status ∈ 6 态 | domain.js:16,61,1143；changeset.js:23 | 测试锁死（engine-state:38；domain-v2:162-239） |
| I2 | `NoTwoActiveAttempts`：每节点至多一个 endedAt=null 的 attempt；attemptNo 严格递增 | store-attempts:52-96；attempt.js:101-102 | 由 attemptNo 计算 + attempt-conflict 保护；无并发双 run 测试 |
| I3 | `AttemptBinding`：status∈{running,verifying} ∧ lastAttemptId=a ⇒ 只有 a 的事件能改状态 | state.js:125-128；engine-state:149 | 纯函数级成立；跨 attempt 的 blocked/done 事件不受保护 |
| I4 | `LateEventNoWrite`：迟到事件不改节点、不改 updatedAt | engine-state:276-290 | 成立（store.transition 在写队列内先判 late） |
| I5 | `NoOrphanRunning`：status∈{running,verifying} ⇒ ∃ 在途 attempt | recovery.js:127-160；engine-recovery:239 | 仅 reconcile 后成立；崩溃窗口与 queued 不发生 |
| I6 | `TerminalNoDispatch`：done/failed/cancelled 不再被派发；done 只可 stale | scheduler.js:163-164；engine-scheduler:110 | 成立 |
| I7 | `DispatchGate`：派发前 project=running ∧ approvedPlanVersion>0 ∧ lease live ∧ 依赖 done ∧ 祖先无 draft/cancelled/gate 未决 ∧ 容量 ∧ scope 不冲突 | scheduler.js:145-210；engine-scheduler:85-278 | 成立（单 tick 快照）；快照到写库之间用 expectedStatus CAS 兜底 |
| I8 | `CapacityBound`：活跃叶子数 ≤ min(maxWorkers, maxActiveSubagents-2) | scheduler.js:260-269；engine-scheduler:137-174 | 成立；容器不占名额（P6-10） |
| I9 | `ScopeExclusive`：同一时刻活跃节点写范围两两不重叠（保守判定） | scheduler.js:101-123,182-195；engine-scheduler:176 | 仅调度期成立；运行期文件仍可能被外部/并发写入 |
| I10 | `DoneHasEvidence`：done 叶子 ∃ status=valid 证据且 nodeVersion≥version | traceability.js:93-100；quality.js:50-58 | 引擎路径基本成立；计划门禁（system 节点）done 无证据但被排除；崩溃窗口可缺证据 |
| I11 | `StaleReasonClean`：离开 blocked/stale 后 reason 被清空 | state.js:166-173；engine-state:170-197 | 成立 |
| I12 | `StallFlagAccurate`：node.stalled=true ⇒ node.status=running ∧ 当前无活动≥window | watchdog.js:62-84；engine-watchdog:188 | **不成立**：离开 running 后标志残留（V-11） |
| I13 | `ProjectPairConsistent`：planVersion 与 approvedPlanVersion 只在 awaiting-approval 时分离；running ⇒ approved>0 | plan.js:517-527,713-719；changeset-service:650-656 | 正常写者成立；并发写者/直接 updateProject 可能破坏 |
| I14 | `PlanApprovalBinding`：approvePlan 需要 awaiting-approval ∧ expectedVersion=planVersion ∧ liveTreeHash=绑定 hash ∧ 门禁存在 | plan.js:557-573；plan-changeset:76-102 | 成立（tree-changed 有测试） |
| I15 | `ReplanPreservesExecution`：重提计划不得把 running/verifying/done 节点降级 | **无源码依据（实现相反）** | **不成立**（V-02） |
| I16 | `ChangesetAtomicity`：apply 成功 ⇔ applied ∧ liveHash=toHash ∧ treeVersion 落库；失败 ⇒ 树与状态回到 apply 前 | changeset-service.js:383-395,630-672 | **不成立**（V-03）：无事务/回滚 |
| I17 | `TreeVersionImmutable`：同 version 只能同 hash；只允许补 approval | store.js:890-913；store-v4:81-94 | 成立 |
| I18 | `DecisionSingleUse`：决策最多消费一次；过期/撤销/篡改/主题漂移不可用；审批者≠作者 | decision.js:205-262；decision:55-96 | 纯函数成立；并发 consume 未测（V-03 旁支） |
| I19 | `DecisionExpiredReachable`：active ∧ now>expiresAt ⇒ status=expired | decision.js:265-271 | **不成立**：expireDecisions 无调用者（V-20） |
| I20 | `GateDecisionExclusive`：sys:gate 只能被决定一次；reject ⇒ 分支保持 blocked 且理由标 gate-rejected | propagation.js:169-228；engine-propagation:152 | 状态互斥成立；驳回理由未改写（M10） |
| I21 | `MergeSerialized`：每项目同一时刻至多一个 merge 在 apply；applied ⇒ 节点 done 且集成检查通过 | merge.js:50-57,332-493；merge.test:155,231 | 串行化只在 applyIsolated/lockAcceptance 内；processQueued 自身未串行 |
| I22 | `LockReflectsWorkspace`：done 节点的锁文件 hash = 当前主工作区 hash，除非已被标 stale | merge.js:83-114,254-266；merge.test:66 | 5s sweep 成立；attempt 锁写入前的窗口未覆盖 |
| I23 | `IsolationWriteScope`：回写路径 ∈ node.scope ∧ ∈ workspace（禁 .orchestrator） | isolation.js:33-40,143-158；isolation.test:92 | 成立 |
| I24 | `NoPartialIsolationApply`：冲突时主工作区零改动 | isolation.js:180-183 | **不成立**（V-05） |
| I25 | `NotifyAtMostOnce`：同 dedupeKey 只投递一次；每项目每分钟 ≤2 次；淘汰序 acked→delivered→pending | notifications.js:68-99；store.js:1002-1064；engine-recovery:76,102；store-attempts:178 | 单进程成立；重试/重启语义未覆盖（V-16） |
| I26 | `BudgetMonotone`：budgetUsed 只增；settle 释放预留；预算耗尽 ⇒ paused 且节点不 failed | budget.js:110-134；engine-governance:101,153 | 基本成立；dayTokens 无日切、attemptsBudgetCounted 与 attemptsRecorded 分叉（V-18） |
| I27 | `LeaseAuthority`：人工命令只能由 lease holder 发起，过期 ⇒ not-driver | lease.js:57-62；engine-governance:82,216；routes-engine:86 | controller 级成立；engineService 经 withDriver 自动换 driver 后无条件放行（V-19 同级） |
| I28 | `RecoveryNoFailed`：重载对账只产生 interrupted/blocked，不 failed；重复对账幂等 | recovery.js:1-12,101-114；engine-recovery:136,179；engine-e2e:271 | 成立 |
| I29 | `QueuedProgress`（活性）：status=queued ⇒ ◇(running ∨ blocked ∨ ready) | 设计意图（scheduler.js:2-19） | **可能不成立**：queued 无超时/无回收（V-01/V-09） |
| I30 | `AwaitingHumanProgress`（活性）：awaiting-human ⇒ ◇(done ∨ blocked ∨ cancelled) | state.js:58-64 | **不成立**：无事件生产者（V-13） |
| I31 | `StaleProgress`（活性）：stale ⇒ ◇(queued ∨ blocked)（依赖满足且引擎运行时） | scheduler.js:2-19,163 | 成立（有测试：engine-scheduler:110） |
| I32 | `CrashNeverDoubleExecutes`：任何崩溃/重放都不会让同一节点同时跑两个 attempt，也不会重复回写已应用文件 | spec 意图 + isolation/合并设计 | 部分成立（有 CAS + scope 回写冲突检测）；重放/部分写有缺口（V-03/V-05） |
| I33 | `WorkerToolNarrow`：worker 会话可用工具 ⊆ {claim} ∪ settings.workerTools | worker-tools.js；worker-tool-guard.js:81-97 | **条件成立**：preset/header/cwd 匹配才生效，错误时 fail-open（V-19） |
| I34 | `PausedProjectQuiescent`：project.status=paused ⇒ 不再有节点迁移到 done/failed | controller.js:242-255 注释「运行中的 attempt 继续」 | **不成立**（设计允许）：在途 attempt 可完成（V-07） |

## 5. 可疑漏洞

> 只列有代码依据的问题；每条给「位置 / 前置 / 交错轨迹 / 后果 / 测试缺口」；全部标注 **待 TLC 验证**。严重度：S1 致命、S2 高、S3 中、S4 低。

### 5.0 复现证据（本机用真实模块跑通的最小脚本）

> 以下脚本只读源码、不写仓库；`/tmp/*.mjs` 为一次性复现脚本。语义基线 `node --test test/engine-state.test.js` = 16/16 通过。

| 漏洞 | 复现要点 | 实测输出 |
| --- | --- | --- |
| V-01 | createStore + createScheduler + createEngineController；`runNode` 模拟 host-engine 的 governor.reserveAttempt 失败（`updateProject(paused)` 后 return paused），`controller.step` → `updateProject(running)` → `controller.resume` | step 后 `{node:"queued", project:"paused"}`；resume 后 `{node:"queued", project:"running"}` —— **节点永久 queued** |
| V-02 | createPlanService.submitPlan → approvePlan → 把节点置 done + chat 绑定 → 再次 submitPlan(同 id) → approvePlan | 重提后 `{status:"draft", version:1, chatSessionId:null, project:"awaiting-approval", approved:null}`；再次 approve 后 `status:"ready"`（= 重跑） |
| V-05 | createWorkspaceIsolation.prepare(两文件) → 改副本 a.js/b.js → 外部改主工作区 b.js → `apply({changedFiles:[a.js,b.js]})` | 返回 `{ok:false, code:"merge-conflict", files:["b.js"]}`，但主工作区 a.js 已变成副本内容（**半应用**） |
| V-21 | 项目 running + 已 start（timer 在跑）；同一 tick 先调 `resume()`（未 await）再调 `pause()`，`Promise.all` | 最终 `{project:"paused", timer:true, engineRunning:true}` —— **持久 paused 但 timer/runtime 仍在跑** |

> 复现脚本模板（V-01 核心，省略 fakeDomain）：`runNode: async () => { await store.updateProject("p1",{status:"paused"}); return {ok:false,status:"paused"} }`；`await controller.step(...)` 后节点 `queued`；`await controller.resume(...)` 后仍是 `queued`。原因是 planTick 候选只收 `ready|stale`（scheduler.js:163-164），而 recovery/stop 只收 `running|verifying`（recovery.js:127-136；controller.js:306-319）。


### V-01 [S1] queued 节点滞留：tick 与 dispatch 之间没有失败补偿（活性断裂）

- 位置：scheduler.js:151-195,226-243（只写 queued）；controller.js:122-137,140-172（dispatch 只消费 applied）；attempt.js:96（runNode 先检查 project.running）；host-engine.js:223-228（预算不足直接返回，不碰节点）；recovery.js:127-136（recovery 只收 running/verifying）。
- 前置：任一「节点已被 tick 写成 queued、但 runNode 未启动/被拒」的情形：(a) 两条命令之间用户 pause/stop；(b) governor.reserveAttempt 失败（预算耗尽，引擎把项目置 paused 并 return）；(c) 进程在 queued 写库后、dispatch 前崩溃；(d) tick 后 onTick 抛错但 tick 已写 queued。
- 交错轨迹：`SchedulerTick(ready→queued)` → `Pause/ReserveFail/Crash` → `resume()` → `tick`：planTick 候选只含 `ready|stale`（scheduler.js:163-164），queued 只计入 active 容量（:160-162）→ 节点既不被派发、也不被 recovery/stop 收口，永远 queued。
- 后果：项目无法完成（quality 的 completionReady 永远 leaves-not-done），容量被占，UI 无重试入口（retry 只收 blocked）。预算耗尽场景在真实运行里极常见。
- 测试缺口：engine-e2e.test.js:254-269 的预算用例恰好把 t1 留在 queued，但只断言 project.paused 与「无 failed 节点」，没检查 t1 状态；engine-controller.test.js:129-144 的 pause 用例节点是 ready；无「queued 后崩溃」用例。
- 待 TLC 验证：`QueuedProgress` 在 `Tick→(Pause|Crash)` 交错下应为反例。

### V-02 [S1] 计划重提把 running/verifying/done 节点重置为 draft（绕过状态机 + 双重执行）

- 位置：submitPlan 无项目状态门禁（plan.js:373 直接进入）；计划节点统一归一化 `status:"draft"`（domain.js:488），且不带 version → NODE_SCHEMA 回落 1（domain.js:208），chat 绑定清空（domain.js:504-506）；随后 `putNode({...node, projectId})` 覆盖同 id 既有节点（plan.js:439-442），并把项目置 awaiting-approval/approvedPlanVersion=null（plan.js:519-522）。
- 前置：项目已批准并执行过（存在 running/verifying/done 节点），规划代理或人工再次调用 orch_plan（tools.js:1111 无状态检查；routes 的 plan/draft 只是把 prompt 排进规划会话，不拦工具调用）。
- 交错轨迹：`Done(n1)` → `SubmitPlan(v2, 含 n1)` → n1.status=draft, version=1, chat=null → 若 n1 正 running，其 attempt 随后 verify：evaluateTransition 因 from=draft 不接受 verify → invalid-transition；attempt.js:406 直接 return fail，不写 attempt、不回滚：attempt 悬空、节点 draft → `approvePlan(v2)` 把 draft→ready → n1 再执行一次（已有 done 工作被覆盖/重复写）。
- 后果：已完成节点被重新派发（违反「不重复执行/不覆盖已完成工作」），attempt 数据丢失，证据版本错乱（旧 evidence.nodeVersion > 新 version=1 反而「有效」）。
- 测试缺口：plan.test.js:132-145 只测「刚批准、全 draft」时重提；plan-changeset.test.js:113-129 第二次提交用同一 fixture（节点仍是 draft）。无「执行中/完成后重提」用例。
- 待 TLC 验证：模型应禁止 `Replan ∧ Done(n)`，并在 `ReplanPreservesExecution` 上给出反例。

### V-03 [S2] 变更集 apply 非原子 + 并发 double-apply

- 位置：changeset-service.js:373-721。预检 liveHash=baseHash 与 treeHashOf(next)=toHash（:383-395）后，逐条 await 写需求（:504-530）、节点 ops（:536-576）、边、失效证据（:614-627）、树版本（:629-648）、项目版本（:650-656），最后才 putChangeset(applied)（:657-672）。整段没有事务/回滚；withWrite 只保证单次写。
- 前置：(a) 存储写中途失败（storage-failed）；(b) 两个调用并发 apply 同一 changeset（route + orch_change 工具；或用户双击）；(c) 同一 changeset 被两个 decisionId 路径同时 apply。
- 交错轨迹：A 通过 baseHash 预检 → A 写节点 version+1 →（yield）B 通过 baseHash 预检（树尚未变或部分变）→ B 也写 → A 写 treeVersion vN → B 写 treeVersion 同 version 同 hash 被允许（只补 approval）→ 两者都置 applied；若 changeset 含 add-node，B 的 add 会 duplicate-id 失败并返回错误，但 A 的写入已生效，B 已写过的 requirement/部分节点留在库里。
- 后果：半应用树 + changeset 仍 draft/pending → 下次 apply 因 baseHash 不匹配永远 changeset-stale；版本号被重复 +1；决策被重复消费（apply 内 consume :420/:499）。
- 测试缺口：只有 changeset-service.test.js:252-260 的「预览后树被改动 → changeset-stale」；无存储失败注入、无并发 apply、无「decision 已 consume 但写失败」用例。
- 待 TLC 验证：把 Apply 建模为多步序列，断言 `ChangesetAtomicity`，并发/crash 下应出反例。

### V-04 [S2] deferred 失效从不补做：running 节点带着旧规格 done

- 位置：changeset-service.js:578-612（running/verifying 进 deferred，continue；其它状态才 stale）；propagation.js:74-100,125-151（同样只记 deferred）；deferred 只写进 effect（:660-668）与变更集视图，没有任何重放/补齐逻辑。
- 前置：节点处于 running/verifying 时，其上游规格通过变更集/传播被修改（正常并行工作流）。
- 交错轨迹：`ChangesetApply(改 n1 的 acceptance)` → n2（依赖 n1）running → deferred → n2 attempt 用旧 node 快照完成 done → 此后无人把 n2 标 stale，n1 的新规格对 n2 永不生效。
- 后果：图完成但下游验收基于过期契约；质量门禁的证据覆盖率仍 1.0，掩盖问题。
- 测试缺口：engine-propagation.test.js:112-131 只断言 deferred 记录与 running 不被打断；无「attempt 结束后应补 stale」用例。
- 待 TLC 验证：`DeferredEventuallyStale` 活性属性应失败。

### V-05 [S2] 隔离回写「先写后冲突」导致主工作区半应用

- 位置：isolation.js:143-184：按排序后的 paths 循环，每文件做 hashAt 冲突检查后立即 writeFile/unlink；后续文件冲突时仅 return fail(merge-conflict, {files})（:180-183），已写文件不回滚。attempt.js:570-579 把失败记为 blocked(merge-conflict)，主工作区保持半写。
- 前置：节点改动 ≥2 个文件，attempt 期间外部（人工/其它会话）改了其中较后的文件；或两个 worker 的 scope 有交集但调度未识别（scheduler.js:101-123 是保守启发式，不是锁）。
- 交错轨迹：`apply([a.js,b.js])`：a.js 校验通过→写入；b.js 校验发现主工作区被改→冲突返回。a.js 已是隔离副本内容，b.js 还是主工作区旧内容。
- 后果：半应用的「合并」没有对应记录（merge 记录写为 conflict）；重试/后续节点在污染的主工作区上跑；回滚只能靠人工。
- 测试缺口：test/isolation.test.js:77-92 只测单文件冲突与越界；engine-attempt.test.js:677-703 也只测单文件。
- 待 TLC 验证：`NoPartialIsolationApply` 反例。

### V-06 [S2] project.status 无版本/CAS：六个写者互相覆盖

- 位置：store.js:325-341 updateProject 是纯读改写，无 expectedVersion；写者：controller.pause/stop/resume（controller.js:250,266,320）、plan.submit/approve/reject（plan.js:517,715,797）、governance 预算/熔断（governance.js:34-38,120-135）、quality（quality.js:190-214）、changeset apply（只写版本字段，changeset-service.js:652-655）。
- 前置：同一项目并发收到两类命令（例如 tick 内 governor 因预算耗尽 pause，同时人工 approvePlan；或用户快速点 pause→resume）。
- 交错轨迹：pause 先读 project(running) → await updateProject(paused)；resume 插入读（此时仍 running）→ await updateProject(running)；两次写按入队顺序落库 → 最终状态可能与该用户最后一次点击相反。更糟：resume 的 runtime.running=true+startTimer 与 pause 的 stopTimer 交错，出现「持久 paused 但 timer 在跑」或「持久 running 但无 timer」。
- 后果：引擎「看起来在跑」但不派发；或暂停的项目被 tick 继续推进；statusReason 与真实原因不符。
- 测试缺口：controller/governance/plan 全部串行调用；无并发命令用例。
- 待 TLC 验证：ProjectStatus 为单变量 + 多动作交错，检查 last-writer 与 runtime 一致性。

### V-07 [S2] 暂停/停止后的在途 attempt 仍可把节点写成 done；stop 的 blocked 会被覆盖

- 位置：controller.js:242-255（pause 明确「运行中 attempt 继续」）、:279-325（stop 只把当时 running/verifying 的节点写 blocked(stopped)，然后 project paused）；attempt.js:582-588 的 done 迁移不检查 project 状态；store.transition 也不检查项目状态（store.js:1104-1124）。
- 前置：stop/pause 与 attempt 收尾同时发生。
- 交错轨迹：stop 时节点尚是 verifying → stop 用 fail→blocked(stopped)、project=paused；在途 runNode 随后 pass→done：from=blocked 不接受 pass → invalid-transition（attempt 悬空风险）；反方向（runNode 先完成 done）时 stop 读到 done 就跳过（controller.js:295-296）。真正危险的是 pause（不收口节点）：attempt 完成 → 节点 done，project 仍 paused。
- 后果：项目 paused 但节点迁移仍在发生，质量门禁/预算结算与 paused 语义冲突；stop 用户以为已冻结。
- 测试缺口：engine-controller.test.js:146-163 用永不 resolve 的 runNode 模拟，不存在「abort 后仍完成」的交错；:129-144 pause 用例节点 ready。
- 待 TLC 验证：`PausedProjectQuiescent` 反例；同时检查 attempt 事件在 blocked 上 invalid-transition 后 attempt 悬空（finishBlocked 不检查返回值，attempt.js:828-833）。

### V-08 [S2] claim 没有回合绑定：任何同会话 turn 都能伪造「本 attempt 完成」

- 位置：turn-port.js:91-134 只比较 claimedAt > baselineClaimedAt；tools.js:660-676 的 claim 校验只要求「该会话有未结束 attempt」，不校验 turnId/attemptId/nonce；prompt 里的 nonce 只用于数据隔离（attempt.js:214-235）。
- 前置：节点会话在 attempt 进行中被注入其它 turn：用户点开节点「对话」直接发言、watchdog 自检 ping（host-engine.js:172-185 sendMessage(driver→child)）、或 continuation 与前一轮的迟到 claim。
- 交错轨迹：attempt A 的 turn 已结束但 claim 尚未落库（或模型仍在收尾）→ 用户消息触发的 turn 调用 orch_submit_result → setAttemptClaim 写 claimedAt=now>baseline → turn-port 返回该 claim 给引擎 → 引擎按该 claim 的 status/summary 完成验收。若 claim 是 blocked，则节点直接 blocked（错误理由）。
- 后果：节点/证据按无关 turn 的结论推进；用户可（无意或有意）影响执行结果；watchdog ping 可能被模型当成任务指令回 claim。
- 附加缺陷：claimedAt 用 Date.now() 毫秒值，turn-port 用严格 > 比较（turn-port.js:127）——同一毫秒内写入的 claim 会被漏判，进而 no-claim/timeout。
- 测试缺口：engine-turn-port.test.js:84-100 的 claim 是在 sendMessage 后由 sleep stub 写入；无「投递前/进行中第三方写 claim」用例。
- 待 TLC 验证：把 claim 建模为只带时间戳的信号，检查 ClaimFromWrongTurn 可达。

### V-09 [S2] 恢复/收口范围不含 queued：暂停/停止/重启都无法回收已排队节点

- 位置：recovery.js:56-58,127-136（只处理未结束 attempt 与 running/verifying 节点）；controller.stop:306-319（只收 running/verifying）；pause 完全不收节点；scheduler 候选只含 ready/stale。
- 前置：V-01 的任何触发路径。
- 后果：与 V-01 同一终局——节点永久 queued；区别是本条强调「即使执行 stop（用户认为的兜底）也不收 queued」。
- 测试缺口：stop 用例只覆盖 running 孤儿节点（engine-controller:226-247）；无 queued 孤儿用例。
- 待 TLC 验证：`Stop ⇒ no node stays queued` 反例。

### V-10 [S3] 成功的 attempt 可能被 recovery 改成 interrupted（done↔putAttempt 崩溃窗口）

- 位置：attempt.js:582-588（先 done 迁移）→ :589-636（证据/合并/锁，均 best-effort）→ :637-646（最后才 putAttempt 收尾）；recovery.js:56-98 对「未结束 attempt」一律 finishInterrupted（含节点已 done 的孤儿分支）。
- 前置：进程在 done 迁移之后、putAttempt 之前崩溃/被 kill；重启后 reconcile。
- 轨迹：节点 done、attempt.endedAt=null → reconcile：sessionAlive 若 false → finishInterrupted 写 failure.code=interrupted（:85）→ 节点不在执行态 → 走 orphan 分支只通知。成功的 attempt 被判失败。
- 后果：审计/质量/预算口径污染；attempt 历史与证据链解释矛盾。
- 测试缺口：engine-e2e.test.js:151-154 注释承认窗口存在，但测试等一拍让收尾落库；无 crash 注入。
- 待 TLC 验证：crash 点枚举下 AttemptFinalStatus 与 NodeStatus 的一致性。

### V-11 [S3] node.stalled 泄漏：节点离开 running 后标志永真

- 位置：watchdog.js:206 `for (const key of [...marks.keys()]) if (!seen.has(key)) marks.delete(key)` —— 只删内存 mark，不调用 markStalled(false)；host-engine.js:157-171 的 loadState 只返回 project.running ∧ node.running 的节点，节点一旦 done/blocked/awaiting-human 就不再出现在 items 中。
- 前置：节点先被判 stalled=true，随后完成/受阻/被暂停。
- 轨迹：tick1 stalled=true 落库 → 节点 done → tick2 loadState 无此节点 → mark 被删 → node.stalled 仍 true 永久。
- 后果：画布/详情长期显示「停滞」（canvas-data 会读 stalled，见 test/canvas-data.test.js:147）；后续重跑时 UI 残留。
- 测试缺口：engine-watchdog.test.js:228-249 只覆盖「活动刷新解除」，不覆盖「状态离开 running」。
- 待 TLC 验证：`StallFlagAccurate` 反例。

### V-12 [S3] recovery 的「会话仍活着」分支没有监控接管 → running 悬挂

- 位置：recovery.js:74-83：alive===true 时只 result.reconnected.push(...) 然后 continue，不重建 turn-port 轮询、不登记任何超时、不检查 attempt 的 turn 是否已死。
- 前置：进程崩溃时子会话在宿主侧仍 live（宿主进程未死、插件重载；或会话 idle 而非 destroyed）。
- 轨迹：reconcile 判定 alive → 节点保持 running、attempt.endedAt=null → watchdog 只能 ping/升级（watchdog 设计上不会 failed，watchdog.js:5-7）→ 节点可能无限 running；scheduler 因 active 容量不再派发新节点。
- 后果：一个永远 running 的节点 + 一个永远未结束的 attempt；项目无法完成，只能人工 stop。
- 测试缺口：engine-recovery.test.js:165-177 只断言「不改节点/attempt」。
- 待 TLC 验证：`Reconnected ⇒ ◇(Done ∨ Blocked)` 活性失败。

### V-13 [S3] 半数是「死状态/死事件」：awaiting-human、failed 等没有产品级出口

- 位置：state.js:37-71 定义了 23 个事件；源码 grep 只有 dispatch/requeue/start/verify/pass/fail/block/exhaust/give-up/unblock/release/stale/human-approve/cancel/plan-approve 有生产者。human-reject/gate-timeout/manual-retry/overturn/direct-done/retry/await-human/plan-reject 无生产者。
- 前置：continuation 耗尽（engine-acceptance:160）→ awaiting-human；或 4 次重试耗尽（engine-retry:171）→ failed。
- 轨迹：节点进入 awaiting-human/failed 后：routes.retry 只收 blocked（routes.js:1135）；tools.retry 只收 blocked（tools.js:609-611）；orch_node 可写非终态 status 但那是绕过状态机。产品 UI 没有「人工通过/人工驳回/手动重试 failed」的动作。
- 后果：节点卡死，项目无法推进；失败记录的尾部没有修复闭环（只有 blocked 有）。
- 测试缺口：测试只验证「到达」，不验证「离开」；engine-retry.test.js:243 甚至只断言表里有 blocked→give-up→failed。
- 待 TLC 验证：`AwaitingHumanProgress`、`FailedProgress` 应为 liveness 反例。

### V-14 [S3] 提议审批无版本绑定时会覆盖更新后的规格

- 位置：proposals.js:103-114：只有调用方传 expectedVersion 才与 proposal.baseNodeVersion 比对；routes.js:1191-1199 仅在 payload 带 expectedVersion 时传；传播执行（propagation.js:53-71）把 patch 合并到当前节点并保留当前 status，不校验 proposal.baseNodeVersion。
- 前置：提议提交（baseNodeVersion=v1）→ 节点被另一变更集更新（version=v2，acceptance 已改）→ 人工在 UI 批准该提议（未带 expectedVersion）。
- 轨迹：decide(approve) → propagation.execute 重新计算影响（基于当前树）→ applyPatch 把旧 patch 字段盖到 v2 节点上（version 再 +1）→ v2 的规格被回退/混合。
- 后果：lost update；spec 与审批记录不一致（审批的是 v1 提议，执行的是 v2+旧 patch）。
- 测试缺口：engine-proposals.test.js:99-117 显式传 expectedVersion 测 stale-view；routes-p4.test.js:72-104 也只测显式 stale-view；无「不传 expectedVersion 的旧提议」用例。
- 待 TLC 验证：proposal 的批准/执行应绑定 baseNodeVersion（CAS）。

### V-15 [S3] effect log：状态可回退、无超时、冷恢复不查

- 位置：effects.js:29-46：record 无条件覆盖 status（started 可覆盖 done）；store.putEffect 以 effectId=sha(project:key) upsert（domain.js:1179）；merge.js:141-148/171-179 先 started 后 done；无「started 超时转 failed」逻辑。文档宣称「冷恢复先查 effect log，done 的不重复执行」（effects.js:8），但恢复路径（recovery.js）不查 effect。
- 前置：进程在 started 之后、done 之前崩溃；或两个调用并发 record 同 key（find 与 put 不在同一写队列）。
- 轨迹：merge apply 前 record(started) → crash → 重启：merge 记录 queued/merging 会重试（幂等键相同），但 effect 永远 started；人工工具 orch_effect 也可能先 done 后被迟到的 started 覆盖。
- 后果：外部副作用（发布/迁移）的「已执行」证明不可靠；重复执行风险或虚假「进行中」。
- 测试缺口：test/effects-exceptions.test.js:32-46 只测顺序 record 的幂等更新。
- 待 TLC 验证：EffectStatus 单调性（started → done/failed 不可逆）。

### V-16 [S3] 通知：失败热循环 + dedupeKey 跨回合抑制 + 内存桶

- 位置：notifications.js:78-96：flush 对每个 pending 先 await followupFn（无 try/catch），成功后才 put deliveredAt 并累计桶；失败会向上抛，pending 不变、桶不增 → 下一次 tick 继续投递同一批（tick 2s）。dedupe 复用：blocked:<node>（host-engine.js:286）在节点第一次阻塞投递后 deliveredAt 保留（store.js:1046 未显式传则保留旧值），同一节点第二次阻塞 notify 同 key → 不会再次投递（filter deliveredAt null）。
- 前置：followup（唤醒规划代理）持续失败；或同一节点先后两次阻塞。
- 轨迹：tick→flush→followup throws→tick 2s 后重复；resp. 第一次 blocked 通知 delivered → 人工 retry → 再次 blocked → notify 同 dedupeKey → deliveredAt 非空 → 永不唤醒。
- 后果：限流失效（失败尝试不受 2/min 限制）；第二次阻塞没人知道。
- 测试缺口：engine-recovery.test.js:76-130 只测成功投递与限流；无失败 followup/重复阻塞用例。
- 待 TLC 验证：`FollowupFailureNoBusyLoop`、`NotifyEveryEpisode`。

### V-17 [S3] plan-approver 并发不互斥；approvePlan 决策可能成孤儿

- 位置：plan-approver.js:170-215（reviewPlan 无 inflight 检查，inflight Map 只给 statusOf 用 :547）；tools.js:1116-1118 在 orch_plan 里同步 await 审批（最长 180s），期间可再次 orch_plan；plan.js:634-721 approvePlan 先 issue/putDecision，再 touchProject；若 touchProject 失败返回错误状态，决策留在 active。
- 前置：规划代理并发提交两次计划 / 用户在审批中重试；或 touchProject 存储失败。
- 轨迹：两次 submitPlan（planVersion v1→v2）各自 reviewPlan → 两个审批员子会话：第一个 approve(v1) 若项目已变 v2 则 expectedVersion 不符返回 stale-plan，但决策已发出；第二个可能 approve(v2)。孤儿 active 决策不消费、不计入「已用」，后续 verify 仍可能通过（subjectHash 匹配时）→ 同一 subject 被二次批准。
- 后果：token/审计浪费；孤儿决策可被拿去 apply（如果 subjectHash 仍匹配），削弱「单次消费」语义。
- 测试缺口：plan-approver 套件全串行；plan-approver.test.js:159-177 只测 stale-plan 返回码，不断言决策状态。
- 待 TLC 验证：`OneApprovalPerPlanVersion`、`NoOrphanActiveDecision`。

### V-18 [S3] 预算语义分叉：dayTokens 无日切、reserve 与 recorded 计数分叉、breaker 计入 paused

- 位置：budget.js:110-134（dayTokensUsed 只累加，无日边界/重置；attemptsBudgetCounted 在 reserve 时 +1，recorded:false 的 settle 不回退）；host-engine.js:226-227（预算不足直接返回，runNode 结果 status=paused）；host-engine.js:260-262 governor.recordResult({ok: result.ok===true}) 把 paused/session 失败都算失败；governance.js:114-135 累计阈值暂停。
- 前置：显式配置 settings.budget.dayTokens 的项目跑多天；或会话创建失败（no attempt）被 reserve 计一次；或项目已因预算 paused 后仍有 runNode 收尾调用 recordResult。
- 轨迹：(a) dayTokensUsed 跨天累计 → 第 N 天必然 paused(budget-exhausted)，且无恢复手段（sweep 不重置）；(b) reserve 占 attemptsBudgetCounted，session-unavailable 时 recorded:false → attemptsBudgetCounted 永远大于 attemptsRecorded，配额被幽灵消耗；(c) paused 结果计入 consecutiveFailures → 三个预算失败后同时 paused(breaker)，statusReason 被覆盖。
- 后果：预算耗尽不可逆、计数不可解释、暂停原因漂移。
- 测试缺口：engine-governance.test.js:101-142 只测纯函数 settle 一次；无跨天、无 recorded:false、无 paused-result 计数用例。
- 待 TLC 验证：`BudgetCountersExplainable`；day 桶缺失作为已知偏差记录。

### V-19 [S3] worker 工具白名单 fail-open（条件隔离）

- 位置：worker-tool-guard.js:81-97：只有 session.header.agentPreset==="orchestrator-worker" 才 restrict；projectForCwd 找不到项目 / tools.definitions() 抛错 / restrict 抛错 → return false（不限制）；worker-tools.js 的 mode:inherit 也不限制。
- 前置：宿主版本差异导致 header 缺失；worker preset 被项目设置 agentPreset:false 关闭（sessions.test:628）；插件晚装载时 live agent 已跑（applyLiveAgents 只补扫，失败静默）；ctx.tools 不可用。
- 轨迹：worker 子代理以全量工具执行 turn，包括不经 claim 的写操作/部署工具；orchestrator 的「模型只能 claim」假设失效。
- 后果：越权副作用的最后一道边界是「默认策略」而不是强制策略；数据/部署风险。
- 测试缺口：测试把 fail-open 当预期行为锁死（worker-tool-guard.test.js:52-61,89-106），没有「fail-closed/告警」用例。
- 待 TLC 验证：把 ToolScope(worker) 作为安全不变量，检查配置/事件错序下的反例；若要成立需补告警/拒绝动作。

### V-20 [S4] 决策 expired 不可达；过期只发生在读取时

- 位置：decision.js:265-271 expireDecisions 导出但全仓无调用；changeset apply 的 verify 用 now 判过期（:411-419），所以安全性尚可；但 decisions 表里 active 决策长期保留。
- 前置：任意 24h 前签发、未被消费的决策。
- 轨迹：签发 active → 过期时间到 → 无人扫描 → 列表/度量仍显示 active（metrics.js 按 status 统计；test/metrics.test.js:25 的批准率口径受影响）→ 审计「人工介入率/批准率」失真。
- 后果：度量与 UI 误导；「过期」状态只存在于函数返回值。
- 测试缺口：无 expireDecisions 的集成用例。
- 待 TLC 验证：`DecisionExpiredReachable` 反例（或把 expired 建模为派生谓词）。

### V-21 [S4] controller 命令无互斥：timer/running 与持久状态可错位

- 位置：controller.js:225-337 六个命令都「读 runtime + project → await → 改 runtime」。没有命令队列/锁；runtime.running、runtime.timer 是内存布尔/句柄。
- 前置：同一项目并发收到命令（UI 双击、两个会话各自发起、command 通道与 HTTP 混用）。
- 轨迹：见 V-06 的交错；另外 start 在 reconcile await 期间另一个 stop 先跑 → stop 停 timer/置 paused，start 继续 runtime.running=true, startTimer, tick → 持久 paused + timer 在跑；tick 的 scheduler 因 project-not-running 不派发，但 timer 永远空转。
- 后果：空转 timer、snapshot 与持久状态矛盾、用户无法判断引擎是否在跑（需再点 start/stop 自愈）。
- 测试缺口：全部串行；无并发命令用例。
- 待 TLC 验证：`EngineRuntimeConsistent`（timer≠null ⇒ persist status=running）。

### V-22 [S4] 合并队列：skipped 静默丢工作；processQueued 自身未串行；merging 崩溃重入无幂等标记

- 位置：merge.js:332-364（processQueued 无 serialize 包裹；节点非 verifying → status=skipped + discard() 删隔离副本）；:347-348 先把记录写 merging；:368 isolationService.apply 非幂等；:457 lockAcceptance 在 serialize 内。
- 前置：attempt 在 mergeQueue 入队后被 stop/recovery 改成 blocked；或进程在 merging 期间崩溃；或两次 processQueued 并发（两个 tick 源/两个实例）。
- 轨迹：(a) enqueue → 节点 blocked(interrupted) → processQueued 判 skipped → 隔离副本删除，worker 产出永久丢失（节点需重跑）；(b) merging 崩溃 → 重启后再次 merging → 再次 apply；文件写入本身可幂等（覆盖），但 effect/merge 记录会重复 started、锁/证据重复采集。
- 后果：静默丢工作；重复合并记录/异常队列噪声。
- 测试缺口：无 skipped 用例（merge.test.js 只测 applied/conflict/failed），无 merging 崩溃重入用例。
- 待 TLC 验证：`MergeAtMostOnce`、`SkippedImpliesWorkLost` 显式化。

### V-23 [S4] orch_node 可直写非终态 status 与 version：外部绕过整个节点状态机

- 位置：tools.js:518-537：只拦 done/failed/cancelled（:523-525），stripHostManagedFields 只去 chat 字段；status:"running"/"verifying"/"queued"/"awaiting-human" 与 version 均可写。engine-claim-tool.test.js:185-205 明确断言「非终态仍可由工具写」。
- 前置：agent（规划/驱动会话）或 HTTP /node 调用（routes 直接透传 store，routes.test:180 仅测静态错误）。
- 轨迹：写 running → 无 attempt/无会话却占容量；写 version:99 → 后续真实变更集 bump 到 100，版本单调但审计断档；写 blocked 解除等。
- 后果：状态机里「引擎独占」的承诺只在终态上成立；任何非终态都能被外部注入，是审计与恢复的盲区。
- 测试缺口：测试刻意允许此行为（产品设计），但没有「直写 running 后 watchdog/recovery/调度如何反应」的用例。
- 待 TLC 验证：把 ExternalNodeWrite 纳入动作集，检查 NodeStatus 是否符合 I1-I5。

### V-24 [S4] 测试与生产装配的口径漂移（scheduler 单飞、schedulerOf 重建）

- 位置：host-engine.js:213-220 schedulerOf 每次调用都 createScheduler(...)；scheduler.js:223 inFlight 是实例字段。engine-scheduler.test.js:321-335 证明的「tick 单飞」只在单实例内成立，生产实际靠 controller.runtime.ticking（controller.js:142）。
- 前置：直接在路由层/新代码里调用 scheduler.tick 而不经 controller（当前无调用者，但属可用入口）。
- 轨迹：两次并发 scheduler.tick（不同实例）→ 同一节点两次 transition（CAS 只保一个成功，另一个 stale-transition 记 applied 不抛错，行为正确但「单飞」不是由 scheduler 保证）。
- 后果：单飞保证分散在两处，未来改动易漏；测试给了虚假信心。
- 测试缺口：无装配级（host-engine + 真 scheduler）单飞用例。
- 待 TLC 验证：把 Tick 建模为可并发动作，验证 CAS 已足够（NoDoubleQueued 由 store CAS 保证而非 tick 单飞）。

### 5.x 其余值得 TLC 顺手验证的小项（不单列编号）

- finishBlocked/blockQuietly 不检查 transition 结果（attempt.js:802-833）：若 CAS 失败，节点留在原状态而 attempt 已写 failure；runWithRetry 随后按 blocked 决策，unblock 会再失败 → retryError 静默返回。
- store.transition 的 noop 判定早于「事件是否适用」：running 节点 start 事件 noop 成功（state.js:130），调用方无法区分「已在目标态」与「事件根本不适用」。
- merge.conflict 后节点 blocked(merge-conflict)，但 merge 记录与异常队列、effect 三处状态不是一起写的（merge.js:374-382）；中间崩溃会出现「节点 blocked 但 merge 仍 merging/exception 缺失」。
- quality.maybeComplete 在每次 tick 都跑：项目 paused(quality-gate-failed) 后若人工 resume，下一次 tick 会立刻再次 paused（controller.js:266 → host-engine.js:318-356），用户没有修复窗口；test/quality.test.js:124-129 只测未开启/未达终态。
- acceptance_locks 以 nodeId upsert（store.js:774-796）：同一节点重跑后锁被覆盖，旧锁消失；若外部改动发生在两次锁之间，漂移只在最终锁比对时可见。
- 证据链 createdAt = max(now, last+1)（store.js:953）保证单调，但链顺序是写入顺序而非 attempt 顺序；并发 attempt 的证据在链上交错。

## 6. TLA+ 建模建议

### 6.1 建议切片（与本文状态机对应，分三个 spec 递进）

| 切片 | 变量 | 动作 | 目标性质 |
| --- | --- | --- | --- |
| S1 节点/attempt/引擎 | status[n], ver[n], lastAttempt[n], attempts（记录 id/no/ended/claim/stopReason）, projectStatus, planVersion, approvedPlanVersion, runtimeRunning, timerOn, ticking, dispatching[n], storeQ（或每次写为原子步） | Tick, Dispatch(n), StartAttempt(n), SendTurn(n), Claim(n,status), VerifyPass(n), VerifyFail(n), Exhaust(n), Block(n), Pause, Resume, Stop, Crash, Recover | NoTwoActiveAttempts, AttemptBinding, QueuedProgress, PausedQuiescent, RuntimeConsistent |
| S2 计划/变更集/决策 | planVersion, approvedPlanVersion, treeHash, treeVersions, changeset.status/baseHash/toHash, decisions（status/approvals/expires）, planGate, node 规格投影 | SubmitPlan, ApprovePlan, RejectPlan, Preview, ApplyChangeset, DecideChangeset, IssueDecision, ConsumeDecision, ExpireDecision, Crash | TreeVersionImmutable, ChangesetAtomicity, DecisionSingleUse, ReplanPreservesExecution, PlanApprovalBinding |
| S3 传播/合并/证据/质量 | proposal.status, gate.status, merge.status, locks, evidence（链/status/nodeVersion）, notifications, stall[n], lease | SubmitProposal, DecideProposal, ExecutePropagation, DecideGate, EnqueueMerge, ProcessMerge, SweepDrift, AppendEvidence, InvalidateEvidence, WatchdogTick, Notify, FlushNotifications, QualityGate | NoPartialIsolationApply, DeferredEventuallyStale, MergeAtMostOnce, LockReflectsWorkspace, StallFlagAccurate, NotifyEveryEpisode |

### 6.2 建议变量

- nodeStatus, nodeVersion, lastAttemptId（函数 Nodes → ...），attempts 用记录集合 [id, node, no, ended, claim, stopReason]。
- projectStatus, planVersion, approvedPlanVersion, driverLease(expiresAt), budgetUsed（计数器元组）, failedStreak。
- changesetStatus, baseHash, toHash；treeHash（只读快照）；decisionSet（status/approvals/expiresAt/subjectHash）。
- 建议单独显式化 queuedSet（不要从 nodeStatus 推导），以便表达「queued 无派发者」；dispatchedSet 与 runningSet 分开。
- crashPoint ∈ {none, afterQueued, afterStart, afterDone, duringApply, duringMerge} 或对每个 await 边界给 Crash(i) 动作。
- now 建模为单调自然数，用于租约/停滞/过期（保留 expiresAt ≤ now 判定，不建模真实时钟）。

### 6.3 动作命名与关键 guard

- `SchedulerTick == projectStatus=RUNNING ∧ approved>0 ∧ leaseValid ∧ capacity ∧ ... → ∃n: nodeStatus[n]=READY ∧ queuedSet'=queuedSet ∪ {n} ∧ nodeStatus'[n]=QUEUED`（不要在同一动作里 dispatch；dispatch 独立动作以暴露 V-01）。
- `Dispatch(n) == n ∈ queuedSet ∧ ¬dispatched[n] → ...`；`RunAttempt(n)` 要求 projectStatus=RUNNING ∧ nodeStatus[n]=QUEUED → RUNNING；RunAttempt 失败/被拒时不改变 nodeStatus（复现滞留）。
- Crash 对所有变量 stutter，但允许「已持久化的写」保留：把 store 写建模成 Persist(op) 序列，Persist 之间可插入 Crash。
- ApplyChangeset 拆为 Precheck → WriteReqs → WriteNodes → WriteEdges → Invalidate → WriteTree → WriteProject → MarkApplied；只在 MarkApplied 后 changeset.status=APPLIED，中间 Crash 应可观察半应用。
- SubmitPlan 拆为 CancelOldGate → WriteNodeDrafts → WriteChangeset → WriteTree → WriteGate → SetProjectAwaiting；对 nodeStatus ∈ {RUNNING,VERIFYING,DONE} 的节点允许被覆盖（复现 V-02）。
- MergeProcess 拆 MarkMerging → ApplyFiles(逐个) → RunChecks → TransitionDone → MarkApplied；ApplyFiles 逐文件原子以复现 V-05。
- Claim(n, s) 只要求会话有活动 attempt（不建模 turnId），以复现 V-08。

### 6.4 不变量/活性属性（建议常量 2 节点、2 worker、2 attempt）

- 安全：TypeOK、NoTwoActiveAttempts、AttemptBinding、TreeVersionImmutable、ChangesetAtomicity、DecisionSingleUse、NoPartialIsolationApply、StallFlagAccurate、RuntimeConsistent、PausedQuiescent（可选，取决于产品是否接受 V-07）。
- 活性（weak fairness 下）：`QueuedProgress == ∀n: (nodeStatus[n]=QUEUED) ~> (nodeStatus[n]∈{RUNNING,BLOCKED,READY})`；AwaitingProgress；StaleProgress；ReconnectedProgress（V-12）；DeferredEventuallyStale（V-04）。
- 反例性质（把本文漏洞变成机器证据）：EventuallyStuckQueued、DoneDowngraded、PartialChangeset、PartialIsolation、SuccessAttemptInterrupted（V-10）、StallFlagStuck（V-11）、ClaimFromWrongTurn（V-08）。

### 6.5 规模与运行

- Nodes={n1,n2}、Workers=2、Projects={p1}、MaxAttempts=2、MaxCorrections=1、ChangeClasses={spec,contract}、CrashOn ∈ {none,afterQueued,afterDone,duringChangeset,duringMerge}。
- 先用 VIEW 把节点状态向量/attempt 摘要去重；SYMMETRY 节点集合。
- 分两轮：第一轮 kill 所有活性，换反例最短轨迹；第二轮开 PROPERTIES（弱公平），验证 QueuedProgress 失败点就是 V-01。
- 与真实代码对齐：每个动作注释「相对路径:行号」（本文表格可直接抄）；store 写队列用 Persist 包装，保证「单次 store 调用原子」与真实实现一致。

## 7. 与其它子系统的接口

### 7.1 谁调用谁（宿主装配）

- index.js（host entry，23KB）装配：domain-open（存储域打开/单飞重试）→ store → engine/host-engine（controller/scheduler/attempt/merge/quality/watchdog/recovery/governor/notifications/turn-port）→ routes（19 条 HTTP）与 tools（orch_* 工具）→ plan / plan-approver / proposals / changeset-service / blind-reviewer / sessions / project-agent / worker-tool-guard。test/cleanup.test.js:32-68 锁定「host entry 只装配 P1 表面、模块图可在 plain node 加载」。
- test/routes.test.js:245-283 锁定 19 条路由的精确集合与方法（HTTP 事件面）；test/tools.test.js:118-150 锁定工具 schema 与工作区解析（tool 事件面）。

### 7.2 共享持久化表（16 张，v1–v6 自动迁移）

| 表 | 写者（本子系统） | 读者（本子系统/外部） | 关键字段 |
| --- | --- | --- | --- |
| projects | plan / controller / governance / quality / changeset-service | 全部 | status/statusReason/planVersion/approvedPlanVersion/budgetUsed/driverLease/consecutiveFailures/settings/planApprovals |
| nodes | plan / attempt / scheduler / propagation / changeset / recovery / controller / merge / watchdog(tools) | 全部 | status/version/lastAttemptId/blockedReason/staleReason/chat*/stalled/checks/scope/acceptance |
| edges | plan / changeset / store | scheduler/impact/traceability | from/to/type |
| attempts | attempt/recovery/tools(claim) | 引擎/UI/预算/质量 | attemptNo/trigger/stopReason/claim/claimedAt/evidence/failure/cost/retention |
| notifications | attempt/merge/recovery/watchdog/governor/quality | notifications.flush | dedupeKey/kind/message/deliveredAt/ackedAt |
| proposals | proposals/propagation | 影响卡/门禁 | status/baseNodeVersion/patch/expiresAt/snoozedUntil/effect |
| requirements | plan/changeset-service | traceability/policy/UI | requirementId/status/acceptance |
| changesets | plan/changeset-service | policy/质量/UI | kind/status/baseVersion/baseHash/toVersion/toHash/invalidation/requirementDelta/effect/decisionId |
| tree_versions | plan/changeset-service | 审批/UI | version/hash/checksHash/snapshot/approval |
| evidence | attempt/merge | traceability/quality/UI/replay | status/contentHash/recordHash/prevHash/nodeVersion/treeVersion/acceptanceIds/staleReason |
| decisions | plan/changeset-service/audit-review/blind-review | 审批/质量/metrics | status/verdict/approvals/requiredApprovals/nonce/subjectHash/contentHash/expiresAt |
| acceptance_locks | merge | merge sweep/UI | nodeId/files[{path,hash}]/treeVersion/nodeVersion |
| merges | merge | UI/质量 | status/files/conflicts/integration/preparedDir/before |
| effects | effects/merge | agent 工具/冷恢复（未接线） | key/status/detail |
| exceptions | exceptions/merge/host-engine | UI/tools | class/code/status/attempts/limit |
| meta | store（write:seq） | 观测 | 可能未注册（store.test:198 降级） |

### 7.3 跨子系统事件/字段契约（合并 TLA+ 时的接缝）

- **attempt ↔ merge**：attempt 在 mergeQueue 模式下验收通过后只入队、节点保持 verifying（attempt.js:500-549），把「done」的最后一步交给 merge.processQueued；共享 merges.preparedDir/before 与 attempts.evidence。TLA+ 里 S1 的 RunAttempt 在 mergeQueue 开启时应停在 VERIFYING，由 S3 的 MergeApply 完成 DONE。
- **plan ↔ changeset ↔ tree_version ↔ decision**：计划提交即生成 pending-approval 变更集与树版本；批准同时消费/生成 plan 决策、把变更集标 applied、写树版本 approval、写 planApprovals（plan.js:634-701）。四者必须原子/可重放，否则会出现「已批准但变更集 draft」「树版本无 approval」等半状态。
- **gate node ↔ proposal**：sys:gate-* 通过 waitFor=proposalId 反查提议（propagation.js:118-121,177）；proposal 过期/被新提议合并后门禁成孤儿（decideGate unknown-proposal，无清理），这是 S3 切片里要显式建模的悬空引用。
- **governor ↔ projects.budgetUsed/consecutiveFailures**：预算/熔断写项目行；与 controller/quality 的 project.status 写共用同一行且无 CAS（V-06）。
- **watchdog ↔ nodes.stalled**：唯一一个「非 status 的持久健康位」，UI（canvas-data/detail）读取展示；清理责任在 watchdog，但 watchdog 看不到离开 running 的节点（V-11）。
- **sessions ↔ nodes.chat*/activeSessionId**：节点「对话」= 最近一次执行子智能体；隔离 attempt 不写绑定（engine-attempt:673-674），回看靠 session/open 的「最近 attempt 会话」分支（routes.test:402,429）。会话是外部资源，destroy 后节点仍持有 id（死绑定）。
- **worker-tool-guard ↔ session.header**：白名单生效依赖宿主把 agentPreset/cwd 写入 header；这是跨插件契约（presets/orchestrator-worker.patch.yml），test/worker-preset.test.js:29-71 锁定。契约破坏时 orchestrator 侧只能 fail-open（V-19）。
- **store 写队列**：所有子系统共享的唯一串行点；TLA+ 合并时把它作为 Persist 原子步即可，不需要建模锁。

### 7.4 给合并者的「已证/未证」清单

- 已由测试锁死的接缝：attempt↔node 三键绑定、attempt↔claim（同 attempt 更新保 claim）、plan↔changeset↔treeVersion 哈希绑定、decision 内容绑定/单次消费、merge↔lock↔sweep、通知去重/限流（单进程）、worker 白名单最小集、UI 与 client.js 构建一致（client-build / client-drift 套件）。
- 未由测试锁死、必须靠 TLA+ 补的接缝：queued→dispatch 的原子性、changeset/isolate 的多写原子性、project.status 的多写者、done↔attempt/证据/锁的崩溃窗口、deferred 的最终一致、claim 的回合绑定、recovery 的「alive」分支、审批员并发、worker 白名单的 fail-open 条件。

---

### 附：本文引用的测试文件清单（按主题，括号为顶层用例数）

- 节点/attempt/引擎：engine-state(16) engine-attempt(37) engine-e2e(6) engine-scheduler(17) engine-controller(11) engine-recovery(8) engine-watchdog(6) engine-resume(3) engine-retry(7) engine-acceptance(7) engine-claim-tool(10) engine-turn-port(10) engine-governance(10) engine-lease-renewal(2) engine-multiproject(2) engine-checks(12) engine-token-cost(2) engine-perf(1)。
- 计划/审批/变更集/决策：plan(6) plan-approver(19) plan-two-agent(10) plan-changeset(8) plan-coverage(9) plan-prompt(12) changeset(6) changeset-service(12) decision(7) policy(12)。
- 传播/合并/证据/质量：engine-propagation(6) engine-proposals(7) engine-impact(5) merge(8) evidence(6) evidence-s2(5) evidence-collector(4) quality(6) metrics(4) audit-review(3) blind-review(3) traceability(6) tree-version(7) security(5)。
- 存储/会话/工具/路由/UI：store(14) store-attempts(8) store-v4(6) store-rollup(4) store-delete(2) sessions(23) project-agent(9) driver(5) domain-open(6) worker-tool-guard(6) worker-tools(5) worker-preset(3) tools(12) tools-v4(11) tools-p4(5) routes(19) routes-engine(3) routes-p4(7) pubsub(6) effects-exceptions(3) panel-state(16) canvas-data(11) canvas-feedback(8) ax-contract(53) cleanup(4) kind-contract(7) domain(8) domain-v2(9)。

### 附：本文「待 TLC 验证」清单（按优先级）

| 优先级 | 性质/动作 | 关联漏洞 | 预期 |
| --- | --- | --- | --- |
| P0 | QueuedProgress（Tick→Pause/Crash 交错） | V-01/V-09 | 反例 |
| P0 | ReplanPreservesExecution（执行中/完成后重提） | V-02 | 反例 |
| P0 | ChangesetAtomicity（Apply 分步 + Crash/并发） | V-03 | 反例 |
| P1 | NoPartialIsolationApply（逐文件回写） | V-05 | 反例 |
| P1 | PausedQuiescent（pause/stop 与 done 交错） | V-07 | 反例 |
| P1 | DeferredEventuallyStale | V-04 | 活性反例 |
| P1 | ClaimFromWrongTurn（无 turnId 的 claim） | V-08 | 反例 |
| P2 | SuccessAttemptInterrupted（done↔attempt 崩溃） | V-10 | 反例 |
| P2 | ProjectStatusNoLostUpdate（并发命令） | V-06/V-21 | 反例 |
| P2 | AwaitingHumanProgress / FailedProgress | V-13 | 活性反例 |
| P2 | StallFlagAccurate | V-11 | 反例 |
| P3 | NotifyEveryEpisode / FollowupFailureNoBusyLoop | V-16 | 反例 |
| P3 | DecisionExpiredReachable、EffectMonotonic、MergeAtMostOnce | V-20/V-15/V-22 | 反例/偏差 |

