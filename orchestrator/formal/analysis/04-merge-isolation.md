# 04 合并与隔离（Merge & Isolation）子系统形式化分析

> 分析员：analyst-merge ｜ 共享任务：task-4 ｜ 交付文件：`formal/analysis/04-merge-isolation.md`
> 仓库根：`/Users/liyu/Documents/www/DeepSeek/deepseek-harness/deepseek-harness-plugin/orchestrator`
> 方法：只读代码阅读（`src/host/engine/*`、`src/host/store.js`、`src/host/routes.js`、`src/host/tools.js`、`test/*`）+ 5 个 /tmp/probe-merge*.mjs 离线探针（复用仓库模块，不写仓库文件，不跑全量 npm test）。
> 引用约定：一律 `相对路径:行号`；"待 TLC 验证" 表示结论来自代码语义/探针，但并发可达性建议交给 TLC 穷举确认。

---

## 0. 摘要（Top Findings）

本子系统承担三件事：把隔离副本的改动安全回写主工作区、给每个 done 节点钉住"验收时看到的内容"以发现漂移、把失败收敛进异常/副作用账本。其核心安全承诺（`README.md:12,74-80,107`、`VERIFICATION.md:30,40-41`、`ACCEPTANCE-S1-S7.md:26,34-41`）是：

1. 并行 worker 在隔离副本里干，回写前逐文件检测"别人是否动过"，冲突**不覆盖**；
2. 延迟合并按依赖拓扑串行，合并后重跑节点 checks + 项目集成检查，过则 done；
3. 验收后锁文件哈希，漂移（他人/外部改动）在 5s sweep 内被检出 → `stale(merged-drift)` + 证据失效 + 重验；
4. 不可回滚副作用有幂等键（effect log），失败进异常队列，`orch_retry` 后 resolve，形成闭环。

代码里这些承诺**大部分只在"单进程、存储不失败、无人并发写主工作区、没有崩溃"四个隐含前提下成立**。已确认的最严重问题：

- **[V2, S1] 重启/停止窗口内 queued merge 被当成孤儿丢弃**：attempt 已结束、节点 `verifying`、merge 仍 `queued` 时重启，`recovery.reconcile` 把该节点判 `blocked(interrupted)`，随后 tick 的 `processQueued` 因 "node-not-verifying" 把 merge 置 `skipped` 并删掉隔离副本 —— **已通过验收的改动与证据静默丢失**（探针 4 实证）。
- **[V3, S1] 删除文件的验收锁 hash 契约自相矛盾**：`lockAcceptance` 把删除记成 `'deleted'`，`sweepProject` 用 `hashFileOf` 得 `'missing'`，二者永不相等 → 凡是锁里有删除项的 done 节点**下一次 sweep 必被误判漂移**，done→stale→重派发可无限循环、证据反复失效（探针 1 实证）。
- **[V10, S2] merge 已落地但节点无法 done 的窗口无补偿**：`isolation.apply` 写主工作区发生在 `verifying→done` 之前；`stop()`/并发状态变化/存储失败使 done 迁移失败时，主工作区已改、merge=applied、node=blocked、attempt 未收尾、无 lock/evidence（探针 5 实证）。
- **[V4/V5, S2] 回写不是事务**：崩溃在 `merging` 中途后重放，会把**自己上次写过的文件**当冲突（非幂等）；冲突/越界时循环内已写的文件不回收（部分合并）。`isolation.apply` 是"边检查边写"。
- **[V8/V14, S2] 合并记录携带 `nodeVersion/treeVersion/scope` 却从不校验**；changeset/propagation 对 `verifying` 节点只记 `deferred` 永不重放 → 旧计划版本下的内容可以 merge + done。

---

## 1. 状态机清单

### 1.1 触发指令/事件全集（本子系统相关）

| 类别 | 触发源 | 具体指令/事件 | 代码位置 |
|---|---|---|---|
| HTTP route | 画布 UI | `POST /api/orchestrator/retry`（blocked→ready，自动 resolve 异常） | `src/host/routes.js:1128-1145` |
| HTTP route | 画布 UI | `POST /api/orchestrator/engine`：start/pause/resume/stop/step/continue | `src/host/routes.js:1259`；`src/host/engine/controller.js:224-337` |
| HTTP route | 画布 UI | `POST /api/orchestrator/project`：update-settings（mergeQueue/isolateWorktrees/integrationChecks…） | `src/host/routes.js:797-801`；`src/host/project-settings.js:26-37` |
| HTTP route | 画布 UI | `POST /api/orchestrator/action`：approve-plan/reject-plan（批准后自动 `engine.start`） | `src/host/routes.js:892-948` |
| HTTP route | 画布 UI | `POST /api/orchestrator/changeset`：decide/apply（apply 会 bump planVersion + 失效证据 + stale 传播） | `src/host/routes.js:956-1002`；`src/host/engine/changeset-service.js:604-656` |
| HTTP route | 画布 UI | `DELETE /api/orchestrator/project`：删除项目（级联删 merges/locks/effects/exceptions） | `src/host/store.js:420-449` |
| orch_* tool | 驱动/规划会话 | `orch_retry`：blocked→ready + exception.resolve(manual-retry) | `src/host/tools.js:600-631` |
| orch_* tool | 驱动/规划会话 | `orch_exception`：list / resolve(open→resolved) | `src/host/tools.js:940-958` |
| orch_* tool | 驱动/规划会话 | `orch_effect`：get/record/list（record 可任意写 key/status，同 project+key 幂等） | `src/host/tools.js:903-932`；`src/host/engine/effects.js:29-46` |
| orch_* tool | 驱动/规划会话 | `orch_project` create/update（settings 热切换） | `src/host/tools.js:458,485` |
| orch_* tool | 驱动/规划会话 | `orch_change` apply、`orch_propose`、`orch_review`、`orch_quality/security/evidence`（读或旁路写） | `src/host/tools.js:847-1103` |
| orch_* tool | worker 子代理 | `orch_submit_result`（只写 attempt.claim，不改节点） | `src/host/tools.js:660-690` |
| engine tick | controller 定时器（2s） | `tickNow`：scheduler.tick（ready/stale→queued）→ dispatch(runNode) → onTick | `src/host/engine/controller.js:140-172`；`src/host/engine/host-engine.js:318-356` |
| engine tick | onTick 内 | `mergeService.processQueued`（每 tick，最多 5 条） | `src/host/engine/host-engine.js:332-337`；`src/host/engine/merge.js:332` |
| 定时器 | onTick 节流（≥5s/项目，内存 Map） | `mergeService.sweepProject`（漂移扫描） | `src/host/engine/host-engine.js:119-120,338-347` |
| 定时器 | onTick 内 | `qualityGate.maybeComplete`（叶子全 done 且无 pending merge → 项目 done/paused） | `src/host/engine/host-engine.js:348-353`；`src/host/engine/quality.js:135-145,172-231` |
| 定时器 | onTick 内 | `watchdog.tick`（只监控 `running` 节点） | `src/host/engine/host-engine.js:354`；`src/host/engine/watchdog.js:62-84` |
| 定时器 | onTick 内 | `notifications.flush`（drift/blocked 通知投递） | `src/host/engine/host-engine.js:355` |
| 外部会话事件 | turn-port / subagents | turn 结束返回 claim、timeout、abort、`no-claim`、session-error；`claim` 由 `setAttemptClaim` 写入 | `src/host/engine/attempt.js:328-347`；`src/host/store.js:645-660` |
| 外部会话事件 | sessions.js | 隔离会话创建 + sandbox pin 结果（`sandboxPinned`） | `src/host/sessions.js:363-402` |
| 外部会话事件 | subagent 生命周期 | 会话 live/dead → 租约 heartbeat、recovery 判定 | `src/host/engine/host-engine.js:76,318-331`；`src/host/engine/recovery.js:74-107` |
| 崩溃恢复 | 插件加载 `resumeAll` | heartbeat → `recovery.reconcile` → `controller.start` | `src/host/engine/host-engine.js:398-429`；`src/host/engine/recovery.js:52-161` |
| 崩溃本身 | 进程 | 任意 await 点被 kill：iso 副本半建、主工作区半写、merge=merging、effect=started、attempt 未 finalize | 见 §3 |
| 环境事件 | 外部 | 人工/其它工具/其它 DSH 会话/另一项目（同 cwd）/构建进程直接写主工作区 | 无锁、无注册（本子系统外） |

### 1.2 merges 记录状态机（`merges` 表，`src/host/domain-schema.js:352-371`）

状态全集：`queued / merging / applied / conflict / failed / skipped`。这是四张表里唯一显式多状态的状态机；但它没有迁移表实现（`store.putMerge` 对已存在记录直接覆盖 status，`src/host/store.js:798-832`）。

| from | 触发/命令 | guard | to | 副作用/持久化写入 | 代码位置 |
|---|---|---|---|---|---|
| ∅ | attempt 验收通过 + `settings.mergeQueue===true` + 隔离副本存在 | `isolation!==null`、`typeof mergeService.enqueue==='function'` | queued | putMerge 存 `preparedDir/workspaceDir/before/scope/nodeVersion/treeVersion/attemptNo/queuedAt`；audit `merge:queued`；节点保持 verifying、attempt 先落 ended（随后 putAttempt） | `src/host/engine/attempt.js:499-550`；`src/host/engine/merge.js:275-313` |
| ∅ | attempt 验收通过 + 隔离副本存在 + mergeQueue 非 true | `merged.ok===true` | applied | `isolation.apply` 写主工作区；putMerge applied；effect started→done；audit `merge:applied` | `src/host/engine/merge.js:139-182`；`src/host/engine/attempt.js:551-581` |
| ∅ | 同上但回写失败 | `merged.ok!==true` | conflict | putMerge conflict+conflicts；effect started→failed；audit `merge:conflict`；**冲突前已写入的文件不回滚** | `src/host/engine/merge.js:149-181` |
| ∅ | attempt 验收通过 + 无隔离副本（共享工作区/只读/门禁/降级） | 仅要求 mergeService 存在 | applied | putMerge applied；**不校验任何 workspace 状态**；audit | `src/host/engine/merge.js:185-209`；`src/host/engine/attempt.js:607-620` |
| queued | tick processQueued 选取 | 状态 ∈ {queued,merging}；按依赖拓扑 wave、再 `queuedAt` 排序；每 tick `limit=5` | merging | putMerge merging + startedAt（**无 CAS、无 owner、无 deadline**） | `src/host/engine/merge.js:341-347` |
| merging | 上一条崩溃后下一 tick | 同上（merging 被重新拾取） | merging | 重写 effect=started；重新 `isolation.apply` | `src/host/engine/merge.js:342,366-373` |
| merging | processQueued 守卫 | node 不存在 / 状态 ≠ verifying / isolationService 无 apply | skipped | putMerge skipped+finishedAt；discard 隔离副本；**不写 effect、不写 exception、不写 evidence** | `src/host/engine/merge.js:360-364` |
| merging | apply 冲突 | `merged.ok!==true` | conflict | transition node blocked(event fail, code merge-conflict)；effect failed；exception recordBlocked；notify；discard；**不检查 transition 结果** | `src/host/engine/merge.js:374-383` |
| merging | 项目集成命令含危险命令 | `scanChecks(integrationList)` 拒绝（`allowDangerousChecks!==true`） | failed | transition node blocked(unsafe-check)；effect failed；exception；notify；discard；**此时 merge 已写盘** | `src/host/engine/merge.js:392-406`；`src/host/engine/security.js:65-87` |
| merging | 合并后节点 checks 或集成 checks 失败 | `acceptance.ok!==true || integrationResult.ok!==true` | failed | transition node blocked(integration-failed/checks-failed)；effect failed；exception；notify；discard；**已写盘不回滚** | `src/host/engine/merge.js:407-423` |
| merging | done 迁移失败 | `store.transition(...to done).ok!==true` | failed | putMerge failed+integration.code；discard；**不写 effect failed、不写 exception、不 notify** | `src/host/engine/merge.js:425-436` |
| merging | done 迁移成功（含 `late`/`noop` 返回 ok） | 无条件 | applied | recordAttemptEvidence(best-effort)；lockAcceptance（reconcile 交叉漂移）；putMerge applied+integration；effect done；audit `merge:integrated`；discard | `src/host/engine/merge.js:425-489` |
| applied/conflict/failed/skipped | 任一后续 putMerge 写入 | 无 | 任意 | 直接覆盖 status（非单调），保留 conflicts/integration/startedAt/finishedAt | `src/host/store.js:807-823` |

**非法迁移/幂等/迟到/CAS 现状（缺口清单）**：

- 非法迁移：`putMerge` 没有状态机校验，`applied→merging`、`failed→applied` 都可被写入；`processQueued` 的"合并记录推进"完全靠调用方纪律。
- 幂等：记录级幂等靠固定 `mergeId`；但**副作用级幂等缺失**——`isolation.apply` 重放不识别"上次是我写的"，见 V4。
- 迟到事件：`state.js:125-128` 对 running/verifying 返回 `{ok:true, late:true}`；`store.transition` 返回 `{ok:true, applied:false}`（`src/host/store.js:1109-1112`）；`merge.js:431` 的 `if (done.ok !== true)` **把 late 当成功**，继续写 evidence/lock/applied → 迟到事件照样"倒灌"工作区（V1/V10）。
- CAS/version：`evaluateTransition` 支持 `expectedVersion`，但**引擎侧没有任何调用传 expectedVersion**（全仓 grep 仅 state.js 定义）；节点 `version` 只在计划变更集 apply 时 +1（`src/host/engine/changeset-service.js:217,548`），merge 记录的 `nodeVersion/treeVersion` 存储后**从不与当前节点/项目比较**。
- 重复命令：同一 merge 被两个 processQueued 同时拾取时，两边都 `putMerge(merging)`、都 apply、都 transition done（第二次 done 从 done→done 返回 noop ok）→ 双写/双证据/双锁；无冲突检测。
- 项目级指令：`processQueued`/`sweepProject` 不检查 `project.status`，paused/done 项目仍可推进 merge（探针 6 实证）。

### 1.3 acceptance_locks 生命周期（隐含状态机）

无 status 字段，只有存在/覆盖/（永不）删除：

| 阶段 | 触发 | guard | 结果 | 代码位置 |
|---|---|---|---|---|
| ∅→written | attempt done 后 / processQueued done 后 | entries 非空（files+deleted 去重） | putAcceptanceLock key=project/nodeId；含 `{path,hash}`、treeVersion、nodeVersion、scope | `src/host/engine/merge.js:216-236`；`src/host/store.js:774-796` |
| written→overwritten | 再次 done（stale→重验后） | 无 | 同 lockId 覆盖，createdAt 保留 | `src/host/store.js:781-795` |
| 永不删除 | 节点删除/failed/cancelled/项目 paused | 无 | 孤锁残留（sweep 只处理 done 节点） | `src/host/store.js:467-501`（deleteNode 不删锁） |
| 消费 | sweep（≥5s） / lockAcceptance 的 reconcile | node.status===done；文件 hash 与锁不同 | transition done→stale(merged-drift) + invalidateEvidenceFor + notify + audit | `src/host/engine/merge.js:83-134,254-269` |

**无 done 状态守卫**：`lockAcceptance` 不检查 `node.status`（`src/host/engine/merge.js:216-236`），因此"锁存在"并不等价于"节点已 done"（V1/V10 的证据）。

### 1.4 effect log 状态机（幂等键）

状态全集 `started / done / failed / skipped`（schema `src/host/domain-schema.js:333-340`），但**没有迁移约束**。

| from | 触发 | to | 代码位置 |
|---|---|---|---|
| ∅ | `record({key:'merge:<project>:<node>:<attempt>'})`（applyIsolated/processQueued 各一次） | started | `src/host/engine/merge.js:141-148,366-367` |
| started | apply 成功 | done | `src/host/engine/merge.js:171-179,472-480` |
| started | apply 冲突/unsafe/checks-failed | failed | `src/host/engine/merge.js:377,401,419` |
| started | 崩溃 / apply 抛异常 / done 迁移失败分支 | （停留 started） | 缺失：`src/host/engine/merge.js:431-436` 与整个函数无 try/catch |
| ∅ | node 不 verifying → skipped | （无记录） | `src/host/engine/merge.js:360-364` |
| 任意 | `orch_effect record`（agent 可重写同 key status） | 任意 | `src/host/engine/effects.js:29-46`；`src/host/tools.js:914-926` |

文档承诺"冷恢复时先查 effect log，done 的副作用不重复执行"（`src/host/engine/effects.js:4-9`），但**代码中没有任何 merge 路径读取 effect 状态做跳过**：processQueued 无条件重新 apply。契约与实现不符（V4）。

### 1.5 异常队列状态机

状态全集 `open / resolved / dismissed`（`src/host/domain-schema.js:342-350`）；`dismissed` 无写入者。

| from | 触发 | guard | to | 代码位置 |
|---|---|---|---|---|
| ∅ | `recordBlocked`（host-engine 节点 blocked/failed 收尾；processQueued 冲突/集成失败/unsafe） | project+nodeId+code | open | `src/host/engine/exceptions.js:61-89`；`src/host/engine/host-engine.js:289-296`；`src/host/engine/merge.js:377,402,420` |
| open | 同 node+code 再次失败 | 无 | open（更新 message/attempts=max） | `src/host/engine/exceptions.js:65-77`；`src/host/store.js:754-763` |
| open | `resolve`（orch_retry / orch_exception resolve） | 无 | resolved | `src/host/engine/exceptions.js:92-106`；`src/host/tools.js:622,950` |
| resolved | 同 node+code 再失败（复用同 exceptionId） | 无 | open（**resolvedAt/resolution 被保留**） | `src/host/store.js:761-762`；探针 7 实证 |

`REPAIR_LIMITS`（`src/host/engine/exceptions.js:11-22`）只被 `list` 回显（:115），**没有任何执行路径使用它**；且 `exceptionClassOf('merge-conflict')` 先映射成 `'scope-conflict'`（:30，limit=0），使声明的 `'merge-conflict':2` 永远不可达（测试 `test/effects-exceptions.test.js:54` 也断言 limit=0）。合并冲突的"修复上限 2"实际不生效（V15）。

### 1.6 隔离副本生命周期（isolation.js）

| 阶段 | 触发 | guard | 结果 | 代码位置 |
|---|---|---|---|---|
| ∅→prepared | attempt 开始 + `isolateWorktrees===true` + `readOnly!==true` + kind ∈ {task,review} | `realpath(root)` 成功 | rm 旧目录→copyTree（跳过 .git/node_modules/.orchestrator）→链接 node_modules→**copy 之后**才 baseline 主工作区→返回 `{dir,root,files}` | `src/host/engine/isolation.js:95-135`；`src/host/engine/attempt.js:152-167` |
| prepared→executing | 创建一次性子会话 cwd=副本 | sandbox pin 失败**不阻断** | worker 在副本执行；证据 diff 也在副本算 | `src/host/sessions.js:363-402`；`src/host/engine/attempt.js:195,416` |
| prepared→(deferred) | mergeQueue=true 验收通过 | — | merge 记录引用 `preparedDir`；`deferredMerge=true` 使 finally 不 discard | `src/host/engine/attempt.js:499-550,762-767` |
| prepared→applied | isolation.apply | 路径在 root 内且 inScope；主工作区 hash===before | 逐文件 write/delete；**冲突/越界/读失败时之前写的文件保留** | `src/host/engine/isolation.js:143-184` |
| prepared→discarded | attempt finally（非 deferred）/ processQueued 各终态 | — | rm -rf；失败静默；**崩溃/暂停/项目删除会留下孤儿目录** | `src/host/engine/isolation.js:187-196` |

### 1.7 与节点状态机的交叉（本子系统写节点）

| from | event | to | 触发点 | 代码位置 |
|---|---|---|---|---|
| verifying | fail | blocked(merge-conflict) | processQueued 冲突 | `src/host/engine/merge.js:375` |
| verifying | fail | blocked(unsafe-check / integration-failed / checks-failed) | processQueued | `src/host/engine/merge.js:398,411` |
| verifying | pass | done | processQueued / attempt 立即路径 | `src/host/engine/merge.js:425-430`；`src/host/engine/attempt.js:582-587` |
| done | stale | stale | markDrift（sweep/reconcile） | `src/host/engine/merge.js:85-90` |
| verifying | fail | blocked(stopped) | controller.stop 孤儿收口（与 merge 竞态） | `src/host/engine/controller.js:296-319` |
| verifying | fail | blocked(interrupted) | recovery 孤儿节点收口（与 queued merge 冲突） | `src/host/engine/recovery.js:127-160` |

---

## 2. 隐藏状态（不叫 status 但等效状态）

1. **merge 队列位置/顺序**：`waves`+`queuedAt` 动态排序（`src/host/engine/merge.js:336-345`），不是冻结的入队序号；计划边变化会改变处理顺序（`computeWaves` 每次重算，`src/host/engine/scheduler.js:62-84`）。
2. **内存串行队列** `queues: Map<projectId, Promise>`（`src/host/engine/merge.js:51-57`）：只存在于进程内；`processQueued` 根本不进这个队列（:332），插件重载即丢失。Map 本身也不清理。
3. **`processQueued` 的"正在处理"**：只有 `merges.status='merging'` 一个落库标记；无 owner/lease/deadline/attempt 计数，崩溃后无法区分"已开始"与"已完成"。`startedAt` 只是时间戳。
4. **effect 的隐式生命**：`key` 才是身份（`merge:<project>:<node>:<attempt>`），`status` 可被覆盖；`createdAt/updatedAt` 由 store 维护。`get()` 返回 `exists:true` 不区分 started/done。
5. **异常 attempts 计数**：`exceptions.attempts` = `Math.max(...)`（`src/host/store.js:760`），只增不减；`REPAIR_LIMITS` 未参与重试决策（`src/host/engine/retry.js:63-90` 用 attempts 表的 failure 计数）。
6. **锁的版本绑定**：`acceptance_locks.treeVersion/nodeVersion/scope`（`src/host/domain-schema.js:318-331`）**只写不读**——sweep/reconcile 只比较 `{path,hash}`；计划版本升级不会使锁失效或触发重验（V8）。
7. **锁的删除哨兵**：`hash:'deleted'` 是把"不存在"编码进 hash 字符串（`src/host/engine/merge.js:223`），与 `hashFileOf` 的 `'missing'`（:31-34）形成第二套"不存在"语义（V3）。
8. **锁的生成代际**：lock 的 hash 在 apply/checks/transition 之后的某个时刻计算（`src/host/engine/merge.js:457-465`、`src/host/engine/attempt.js:621-636`），不是 checks 执行时的内容哈希（V9）。
9. **merge 记录的 `before` 快照**：`Map<path,hash|null>` 序列化成对象（`src/host/engine/merge.js:277-282,299`）；`null` 表示"attempt 开始时不存在"。processQueued 用它做冲突检测，但**不含副本内容 hash**（V4/V7）。
10. **`preparedDir` 的存在性**：磁盘上的目录是隐藏状态；merge 记录只存路径，崩溃/暂停/discard 后路径可能已消失；`apply` 的 readFile 失败会直接 fail（`src/host/engine/isolation.js:165-178`）。
11. **工作区"代"**：没有任何 generation/epoch 字段；冲突检测="当前 hash 是否等于 attempt 开始快照"。两代之间可以发生任意多写入，只要最终 hash 回到快照值即视为无冲突（hash 碰撞语义上的 TOCTOU）。
12. **`mergeSweepAt`**：内存 Map 的节流时间（`src/host/engine/host-engine.js:119-120`）；重启后"立即 sweep"，且不持久化最后扫描时间。
13. **`deferredMerge` 标志**：attempt 局部布尔，决定 finally 是否删副本（`src/host/engine/attempt.js:170,523,762-767`）；崩溃即丢失，副本/记录状态决定实际后果。
14. **`lastAttemptId`**：迟到事件判定依据（`src/host/engine/state.js:125-128,168`）；processQueued 从不检查它（V1）。
15. **worker 会话的 sandbox pin 布尔**：`sandboxPinned` 从 sessions 返回（`src/host/sessions.js:384,399`），attempt 对隔离路径**不记录也不校验**（`src/host/engine/attempt.js:195,218-226` 只对共享路径用）→"隔离"是宿主 pin 的隐含函数（V12）。
16. **项目设置快照**：attempt 的 `project` 参数是 runNode 开始时的读取（`src/host/engine/host-engine.js:224`）；settings 热切换（`src/host/project-settings.js:26-37`）不会作用于在途 attempt，产生"同一项目两种合并模式并存"（V6/V8）。
17. **`merges.integration`**：同一个对象字段被三种形状复用（null / driftedNodes / nodeChecks+projectChecks+code+driftedNodes），UI 与质量报告按宽松结构读取（`src/host/routes.js:454-464`；`src/host/engine/quality.js:64-66,135-145`）。
18. **quality gate 的"可完成"判定**：`completionReady` 读取瞬时 `merges` 快照（`src/host/engine/quality.js:135-145,177`）；读与后续 enqueue 之间无锁（V19）。
19. **异常记录复用 id**：`exc-<nodeId>-<code>` 是固定 id（`src/host/engine/exceptions.js:67`），"同一节点同一 code 的历史"被覆盖而不是追加。
20. **锁行与节点生命周期解耦**：删除节点不删锁、failed/cancelled 不清锁（`src/host/store.js:467-501`）。
21. **修复上限**：`REPAIR_LIMITS` 是纯声明（`src/host/engine/exceptions.js:11-22,115`），不落库、不参与决策。
22. **可写 scope 语义**：`compileScope([])` 恒 false（`src/host/engine/glob.js:43-48`）——"空 scope 节点写任何文件都会成为 violation"；对只读节点是有意，对漏配 scope 的叶子是隐藏陷阱。
23. **`checksThreshold`/`settings.checks`**：`merge.js:386-388` 与 `attempt.js:935-936` 读取，但不在设置白名单（`src/host/project-settings.js:26-37`）也无其它写入路径 → 阈值实际恒 1.0、默认 checks 回退是死代码。

---

## 3. 并发与异步交错点（每个点附隐含时序假设）

> 记号：每个交错点给 ID；列"代码隐含假设"= 若不成立会破坏什么（对应 §4 不变量 / §5 漏洞）。

**C1. `isolation.prepare` 先 copyTree 后 baseline**（`src/host/engine/isolation.js:107-134`）
隐含假设：复制期间主工作区不变，或"快照晚于复制"仍能代表副本内容。
若失败：副本是旧内容、before 是新 hash；worker 基于旧内容修改并回写时，冲突检测认为"没被改过"→ 静默覆盖外部写入（V7）。

**C2. deferred merge 的副本内容窗口**（`src/host/engine/attempt.js:499-550` → 下个 tick `merge.js:368`）
隐含假设：attempt 结束到 merge apply 之间，隔离副本内容与 checks 执行时完全一致。
若失败：checks 通过的是内容 A，回写的是内容 B（无 iso 内容 hash 校验，merge 记录只存 before/主工作区 hash）→ 未验收内容落主工作区（V4）。

**C3. `isolation.apply` 逐文件 check-then-write 无锁**（`src/host/engine/isolation.js:155-179`）
隐含假设：`hashAt` 与 `writeFile` 之间没有第三方写同一路径；且 writeFile 原子可见。
若失败：外部编辑在检查后被覆盖（静默丢失更新）；sweep 读到写一半的内容（假漂移）；进程被杀留下截断文件（V6）。

**C4. `apply` 失败不回滚**（`src/host/engine/isolation.js:151-183`）
隐含假设：冲突/越界发生时"还没写过任何文件"或"写了也无所谓"。
若失败：冲突前已 apply 的文件留在主工作区；节点 blocked；无 lock/evidence；merge=conflict（V5）。

**C5. `processQueued` 不进 `serialize` 队列**（`src/host/engine/merge.js:52-57` vs `:332`）
隐含假设：主工作区同一时刻只有一个 writer；tick 单飞等于工作区串行。
若失败：与 `applyIsolated`（`mergeQueue` 热切换/降级路径）、`lockAcceptance`、`sweepProject`、外部 writer、另一引擎实例并发写同一 cwd → 丢失更新/假漂移/双 done（V6/V14）。

**C6. processQueued 的"读节点→写节点"跨 await**（`src/host/engine/merge.js:334,349-360` vs `:425-430`）
隐含假设：apply+checks 期间节点保持 `verifying` 且 `lastAttemptId` 不变。
若失败：stop()/recovery/重试把节点改成 blocked 或新 attempt → done 迁移失败（V10）或 late 被当成功（V1）。

**C7. tick 顺序 dispatch 先于 processQueued**（`src/host/engine/controller.js:140-172`；`src/host/engine/host-engine.js:318-356`）
隐含假设：新派发的 attempt 与"上一 tick 遗留的 merge"不会互相影响主工作区。
若失败：共享工作区/降级 worker 的写入与 merge 回写交错；依赖方节点只在"依赖 done"时才派发（`src/host/engine/scheduler.js:271-281`），但 done 之后同一 tick 的 merge 完成性不被等待（质量门禁已在 `quality.js:135-145` 单独检查）。

**C8. sweep 与 merge 写交错**（`src/host/engine/merge.js:254-269` vs `332-373`）
隐含假设：sweep 读 hash 时工作区静止。
若失败：读中间态 → done 节点被误判 `merged-drift`，证据被错误失效，节点重验烧预算（V6/V9）。

**C9. lockAcceptance 的哈希代际**（`src/host/engine/merge.js:216-245`；`src/host/engine/attempt.js:621-636`）
隐含假设：checks 通过的内容 == 锁哈希时的工作区内容。
若失败：锁住的是别人后写的 B 而验收的是 A → 后续 A→? 变化永远检测不到（V9）。

**C10. `markDrift` 的 transition→invalidate→notify→audit 非原子**（`src/host/engine/merge.js:83-113`）
隐含假设：失效扫描与证据 append 不并发。
若失败：`invalidateEvidenceFor` 先 list 再逐条 put（`src/host/engine/evidence-invalidation.js:35-44`），期间的 append 逃逸失效（V13）。

**C11. attempt 收尾与外部 stop 竞态**（`src/host/engine/attempt.js:551-636` vs `src/host/engine/controller.js:279-325`）
隐含假设：apply→done→evidence→lock 期间没人改变节点状态。
若失败（探针 5 实证）：主工作区已写、merge applied、node blocked(stopped)、attempt 未 finalize、无 lock/evidence（V10）。attempt 的 `return fail(...)` 路径（`:406,588`）也不写 attempt 收尾（V21）。

**C12. 崩溃窗口：attempt 已 enqueue 但未 finalize / merge=merging 中途 / apply 完成但 putMerge 前**
隐含假设：进程不会在这些点死；若死，重启后 `reconcile` 能正确识别"accepted but unmerged"。
若失败（探针 4 实证）：verifying + 已结束 attempt 被当孤儿 → blocked；queued merge 被 skip + 副本删除 → 工作丢失（V2）。merging 中途崩溃 → 重放自冲突/半写（V4）。

**C13. 设置热切换与在途 attempt/merge**
隐含假设：项目 settings 在项目生命周期内不变，或旧记录携带足够 binding 被校验。
若失败：merge 记录里的 `nodeVersion/treeVersion/scope` 不校验（`src/host/engine/merge.js:283-302` 存、`:332-373` 不用）→ 用旧 scope/旧规格回写并 done（V8）。

**C14. 多项目同 cwd**
隐含假设：serialize 的 key=projectId 足以保护工作区。
若失败：同一目录下两个项目各自持有 `queues`（`src/host/engine/merge.js:52`）、各自 locks 表，互不加锁；sweep 只看本项目锁 → 交叉覆盖与漏检（V6/V14）。

**C15. 单飞仅限进程内**
`runtime.ticking`/`runtime.dispatching`（`src/host/engine/controller.js:122-172`）与 `mergeService` 的 `queues` 都是内存态；插件重载的 `already-open` 重试窗口（`src/host/domain-open.js:4-16,204-221`）允许旧/新 fiber 短暂重叠 → 两个引擎实例可同时 tick/processQueued（V14）。

**C16. tick 长时间阻塞**
`onTick` 内同步 await `processQueued`/`sweep`/`maybeComplete`（`src/host/engine/host-engine.js:332-353`）；集成 checks 默认单条超时 20 分钟（`src/host/engine/checks.js:26`）。隐含假设：tick 是廉价的。若失败：单项目调度被合并检查阻塞（`controller.js:142` ticking 单飞 → 新 tick 跳过）→ 节点吞吐下降（活性）。

**C17. 质量门禁与 pending merge**
`onTick` 顺序 processQueued→sweep→maybeComplete（`src/host/engine/host-engine.js:332-353`）；在途 attempt 可在 maybeComplete 读 `merges` 之后 enqueue。隐含假设：终态判定与 enqueue 原子。若失败：项目 done 后仍出现 pending merge（V19）。

**C18. 证据失效与 merge 证据采集**
`recordAttemptEvidence` 在 done 后 best-effort（`src/host/engine/merge.js:441-456`），`invalidateEvidenceFor` 在 drift 时按 nodeId 扫描（`src/host/engine/evidence-invalidation.js:24-46`）。隐含假设：新证据不会在失效扫描之后产生。若失败：失效后新证据仍 valid（V13）。

---

## 4. 隐含不变量（可 TLA+ 表达）

> 出处：源码注释（S4 段、isolation.js 头注释、merge.js 头注释、evidence-invalidation 头注释）、测试断言、验收文档（`VERIFICATION.md:30,40-41`、`ACCEPTANCE-S1-S7.md:26,34-41`、`README.md:12,74-80,107`）。格式：谓词（TLA 风格伪码）+ 出处 + 现状。

- **INV-1（冲突不覆盖）**：`MergeApplied(m) => forall p in m.files: ws[p] = after(m,p)`，且 `MergeConflict(m) => forall p in m.conflicts: ws[p]` 保持冲突前值。出处 `src/host/engine/isolation.js:1-15`、`README.md:12`。现状：单文件成立，**多文件"冲突前已写"违反**（V5）。
- **INV-2（回写先验）**：`Write(m,p) => wsHashAtCheck(p) = before(m,p)`（检查与写入之间无第三方写）。出处 isolation.js 注释。现状：C3 TOCTOU，仅"检查瞬间"成立（V6）。
- **INV-3（隔离即封闭）**：`Attempt(a) and Isolated(a) => 主工作区在 a 期间只由 merge 路径写`；worker 的所有写都落在 a 的副本。出处 `README.md:107`、`src/host/engine/isolation.js:1-15`。现状：依赖 sandbox pin（V12）+ 副本位于可写主工作区内（.orchestrator 被 baseline 跳过）。
- **INV-4（合并成功=>节点 done）**：`MergeApplied(m) => <>[](node(m).status=done)`（且 attempted 内容即验收内容）。现状：late/noop 路径违反（V1）；done 迁移失败路径 merge 仍 applied（V10）。
- **INV-5（锁=>done）**：`LockExists(n) => n.status in {done, stale}`。现状：`lockAcceptance` 无状态守卫，可在 verifying 写锁（V1/V10 探针 2）。
- **INV-6（done=>锁）**：`n.status=done and mergedFiles/=empty => LockMatches(n)`（且锁哈希=验收时内容）。现状：存储失败/崩溃吞锁（V23），锁代际窗口（V9）。
- **INV-7（漂移必被发现）**：`LockHash(n,p)/=wsHash(p) => <>[](n.status=stale)`（在项目仍被监视时）。现状：>8MB 文件、.orchestrator 路径、项目 done/paused 后不监视（V17/V19），删除哨兵 bug（V3）。
- **INV-8（stale 需重验）**：`n.status=stale => 重新 done 前必须有新 attempt（新 attemptId）通过 checks`。现状：正常路径成立；late merge/无 binding 校验可能绕过（V1/V8，待 TLC）。
- **INV-9（merge 拓扑序）**：`a depends b and both queued => b 的 merge 先于 a`（`test/merge.test.js:231-259`）。现状：仅在"processing 时图不变"下成立，且 `processQueued` 不校验依赖方 done 的 merge 已 applied（V8）。
- **INV-10（副作用恰好一次）**：`Effect(key)=done => 不再执行副作用；Effect(key)=started => <>(done or failed)（崩溃恢复后可判定）`。出处 `src/host/engine/effects.js:1-9`。现状：没有读取方 + stuck started（V4/V23）。
- **INV-11（异常闭环）**：`node=blocked(code) => exists open exception(code)`；`retry(node) => exception resolved and node ready/queued/running`。出处 `ACCEPTANCE-S1-S7.md:26,34-41`。现状：主路径成立；修复上限未执行、重开异常状态自相矛盾（V15）。
- **INV-12（无静默丢失）**：`Attempt(a).claim=done and Enqueued(a) => <>(Applied(a) or Conflict(a) or Failed(a))`（不得 skipped/消失）。现状：重启窗口 skipped + 副本删除（V2）。
- **INV-13（单 writer）**：`forall t: |{writer of ws at t}| <= 1`（merge 队列/worker/lock/sweep 互斥）。现状：仅同进程同 projectId 的部分路径成立（V6/V14）。
- **INV-14（合并幂等）**：`ApplyMerge(m)` 重复执行（崩溃重放）不改变结果、不产生新冲突。现状：不成立（V4）。
- **INV-15（记录单调）**：`merges` status 只沿 queued→merging→{applied,conflict,failed,skipped} 推进；`effects` started→{done,failed}；`exceptions` 至多一条 open/(node,code)；`exceptions open => resolvedAt=null`。现状：store 无迁移校验（V14/V15）。
- **INV-16（版本绑定）**：`MergeApplied(m) => ws 的写入基于 nodeVersion(m)=node.version and treeVersion(m)=project.planVersion（含 scope 一致）`。现状：不校验（V8）。
- **INV-17（项目终态）**：`project=done => 无 pending merge and 所有叶子证据 valid and 无 tick 再写工作区`。现状：quality gate 读窗口（V19），tick 不因 done 停止。
- **INV-18（活性-合并）**：`MergeQueued(m) => <>(status in {applied,conflict,failed})`（除非项目 paused/stopped 且无人恢复）。现状：paused/stopped 无 tick 时无限挂起；done 项目 merge 可继续（V19）；merging 崩溃后靠下一 tick 重试（可能永远冲突）。
- **INV-19（活性-漂移重验）**：`n.status=stale => <>(n 被重新派发并 done)`。现状：scheduler 会派发 stale（`src/host/engine/scheduler.js:164`），但项目 done/paused 时永不派发（V19）。
- **INV-20（活性-异常处理）**：`exists open exception(node) => <>(人工 resolve or 节点重试)`。现状：notification 去重/唤醒 best-effort；无强保证。

---

## 5. 可疑漏洞（全部"待 TLC 验证"）

> 每条：严重度（S1 致命 / S2 高 / S3 中 / S4 低）、代码位置、前置条件、交错轨迹、后果、真实代码对应。
> 探针脚本位于 /tmp/probe-merge*.mjs（本分析临时验证，不属于仓库；结论均可由下方 trace 用仓库模块复现）。

### [V1] processQueued 只按 status==='verifying' 认领，不校验 attempt/nodeVersion；late 被当成成功（S3，防御缺口，待 TLC 判定可达性）
- 位置：`src/host/engine/merge.js:349-360,425-436`；`src/host/engine/state.js:125-130`；`src/host/store.js:1109-1112`。
- 前置：节点 `verifying` 但 `lastAttemptId /= merge.attemptId`（旧库/迁移记录、外部写记录、并发 transition 造成的绑定漂移），且有对应 queued merge。
- 轨迹：`transition(done, attemptId=A)` → `evaluateTransition` 返回 `{ok:true,late:true}`（`state.js:126-128`）→ `store.transition` 返回 `{ok:true,applied:false}`（`store.js:1111`）→ `merge.js:431` 的 `done.ok!==true` 为 false → 继续 recordEvidence + lockAcceptance + putMerge(applied) + effect done。
- 后果：merge 显示 applied、effect done，但节点仍 verifying；写锁/写证据给未 done 节点；隔离副本被 discard；节点卡 verifying 且 watchdog 不监控 verifying（`src/host/engine/watchdog.js:73`）→ 永久挂起 + 迟到内容落盘。
- 与真实代码对应：探针 2（构造 `lastAttemptId='attempt-B'`、queued merge `attempt-A`）得到 `{merge:applied, node:verifying, lock:exists, evidence:valid}`。主流程里 status 守卫遮蔽了该状态，需 TLA 证明其不可达（或找到迁移/并发路径）。
- TLA：`ApplyMerge(m)` 前置 `node.status=verifying`；若改为 `node.lastAttemptId=m.attemptId and node.version=m.nodeVersion` 则反例消失；建议建模 `LateTransition` 返回值传播。

### [V2] 重启/停止窗口：queued merge 被 reconcile 判孤儿后 skip + 删副本，已验收工作丢失（S1）
- 位置：`src/host/engine/recovery.js:127-160`；`src/host/engine/merge.js:360-364`；`src/host/engine/attempt.js:499-550`。
- 前置：attempt 已结束（`endedAt` 已写）、节点 `verifying`、merge `queued`；随后引擎重载/`resumeAll` 调 reconcile（`src/host/engine/host-engine.js:398-429`），或 `controller.stop` 的孤儿收口（`src/host/engine/controller.js:306-319`）。
- 轨迹：reconcile 第一循环看"未结束 attempt"为空 → 第二循环把 verifying 叶子当 orphan → `verifying--fail-->blocked(interrupted)`（`recovery.js:136-141`）→ 下一 tick processQueued 读到 `blocked` → putMerge(skipped) + `isolationService.discard`（`merge.js:361-362`）。
- 后果：**已验证通过的改动只存在于副本，被删除；主工作区不变；attempt claim/证据未被采集（recordAttemptEvidence 只在 merge 成功后调用）；节点 blocked(interrupted)**，用户看到"重启中断"而不是"合并待完成"，必须重跑整轮 LLM。merge=skipped 无 effect/exception/evidence 记录。
- 对应：探针 4 输出 `reconciled:[{orphanNode:true}], processed:[{status:'skipped'}], merge:'skipped', isoDirExists:false, mainA:'a=1'`。
- TLA：状态 `PendingMerge` 必须加入 crash/recovery 模型；不变量 INV-12。反例：`Crash; Recovery; TickMerge`。

### [V3] 删除项的锁 hash 与 sweep 比较语义不一致 → done 节点必然被误判漂移，可无限循环（S1）
- 位置：`src/host/engine/merge.js:220-224`（`hash:'deleted'`）与 `src/host/engine/merge.js:262`（`hashFileOf -> 'missing'`，`:27-36`）。
- 前置：节点 scope 内删除文件后 done（lock 有 `{path,hash:'deleted'}`），主工作区确实没有该文件。
- 轨迹：done → 5s sweep `mismatched = lock.files.filter(hashFileOf(cwd,p) /= entry.hash)` → `'missing' /= 'deleted'` → markDrift → `done--stale-->stale` + invalidateEvidenceFor + notify → scheduler stale→queued → 新 attempt 重新 done → 新锁仍是 deleted → 下一次 sweep 再次 stale……（每次循环消耗一个完整 attempt 与 LLM token，并反复把证据置 stale）。
- 后果：凡有删除的节点无法保持 done；项目永远无法通过质量门禁（叶子不全 done）；证据链被污染。
- 对应：探针 1 输出 `lockFiles:[{path:'src/b.js',hash:'deleted'}], drifted:['task-a'], nodeStatus:'stale'`。
- TLA：`DeletedLock` 常量与 `HashOf` 函数在模型里必须一致编码；反例 `Done; Sweep` 即可产生 INV-7 的反例。

### [V4] 回写非幂等：崩溃在 merging 中途后重放，把自己上次的写入当冲突；writeFile 非原子可截断（S2）
- 位置：`src/host/engine/isolation.js:159-179`（冲突检测只看 before/current，不识别"current=本次要写的内容"）；`src/host/engine/merge.js:342,368-373`（merging 重拾取无条件重放）；`src/host/engine/effects.js:1-9`（宣称冷恢复查 effect，实际无读者）。
- 前置：进程在 `isolation.apply` 循环中任一 `await writeFile/unlink` 后被 kill；merge 记录已 `merging`，`effect=started`。
- 轨迹：下一次 tick 重新拾取 merging → 对已写路径：`current = sha256(iso 内容) /= before`（before=attempt 开始 hash）→ `conflicts.push` → 结束时 `merge-conflict` → node blocked；其余未写文件照常写入。若 kill 发生在 `writeFile` 内部，目标文件可能被截断为半内容，后续所有人读到脏文件。
- 后果：同一份已验收内容被系统判为"冲突"；工作区处于"部分路径已提交、部分未提交"的混合态；节点 blocked，需要人工重试；截断文件可能污染其它节点证据。
- 对应：探针 3 输出 `afterCrash:{status:'merging',a:'a=9',b:'b=1'}, second:[{status:'conflict'}], nodeStatus:'blocked', conflicts:['src/a.js']`。
- TLA：建模 `ApplyFile` 为可重复的原子步 + `crash in {before,mid,after}`；期望反例 `Enqueue; Crash(mid); TickMerge` 违反 INV-14。

### [V5] 回写冲突/越界时已写文件不回滚（边检查边写），主工作区半合并（S2）
- 位置：`src/host/engine/isolation.js:151-183`（先 conflict 检查再立即 write，`:163-176`；`:180-182` 才汇总失败）；`src/host/engine/merge.js:149-162`（冲突仍落 merge=conflict）。
- 前置：多文件回写中后序文件冲突（被外部改过）或 scope 越界/路径非法。
- 轨迹：对文件 1 检查通过→写；文件 2 conflict→skip；…→返回 `merge-conflict`；attempt `finishBlocked` 记 `evidence.applyFailure`；节点 blocked。文件 1 的新内容留在主工作区，但 merge=conflict、无锁、无证据；其它 done 节点的锁若覆盖文件 1，会在下一次 sweep 被判 drift（若它们仍在 done）。
- 后果：主工作区包含"未验收已合并"的内容；节点重试时基线已经包含它（覆盖/重复风险）；审计只能看到 conflict，看不到"实际写了什么"。
- 对应：探针 1（D 组）输出 `applied:{ok:false,code:'merge-conflict'}, aContent:'human', bContent:'b=2'`（b 已写）。
- TLA：`Apply(m)` 若建模成循环内可失败的 per-file 步，则 INV-1/INV-12 反例。

### [V6] 主工作区 check-then-write TOCTOU + writer 集合不唯一（processQueued 不进串行队列；外部编辑/降级 worker 可并发写）（S2）
- 位置：`src/host/engine/isolation.js:159-175`；`src/host/engine/merge.js:52-57` vs `:332`；`src/host/engine/attempt.js:152-168,551-581`（prepare 失败降级共享工作区，直接写盘且无冲突检测）。
- 前置：merge 回写进行中，外部（人工编辑器/其它 DSH 会话/构建进程/同 cwd 的另一项目）写同一文件；或项目 settings 热切换导致 `applyIsolated` 与 `processQueued` 并发；或隔离 prepare 失败降级 worker 与队列合并并发。
- 轨迹：merge 对 p 调 `hashAt` 得到 before → 外部写 p → merge `writeFile` 覆盖；或两 writer 各自读到"未变"后各写一份（last-writer-wins）。sweep 若在 write 中途读 p 则得到 torn hash。
- 后果：静默覆盖外部修改（违反"冲突不覆盖"承诺）；或 done 节点被假漂移；无法审计。
- TLA：环境动作 `ExternalWrite(p)` 可与 `Check(p)`、`Write(p)` 任意交错；INV-2/INV-13 反例。

### [V7] prepare 先复制后取基线：attempt 的 before 快照跨代，冲突检测放行真实外部改动（S2）
- 位置：`src/host/engine/isolation.js:107-134`（`copyTree` 在 `:112`，`baseline` 在 `:129`）。
- 前置：复制期间主工作区文件 p 被外部写入；worker 随后在副本里基于旧内容修改 p。
- 轨迹：copy 读到 p_v1 → 外部写 p_v2 → baseline 记录 hash(p_v2) → worker 在副本改 p（基于 v1）→ apply：before=v2/current=v2 → 判"无冲突"→ 写入 v1'（**覆盖外部 v2**）。
- 后果：静默丢失更新，且该丢失完全不进 audit/exception；与 INV-2 直接冲突。
- TLA：`prepare` 拆成 `Copy` 与 `Snapshot` 两个动作，中间插入 `ExternalWrite`。

### [V8] merge 记录携带版本/scope 但不校验；changeset/propagation 对 verifying 节点的 deferred 失效永不重放（S2）
- 位置：`src/host/engine/merge.js:283-302`（存 `nodeVersion/treeVersion/scope`）vs `:332-373`（只用 files/deleted/preparedDir/workspaceDir/scope）；`src/host/engine/changeset-service.js:578-597,655-675`（verifying → `deferred` 只记录不重放）；`src/host/engine/propagation.js:73-99,302-316`（同）。
- 前置：节点 attempt 正在 running/verifying 时计划版本/scope/契约变更（changeset apply / propagation），随后该 attempt 进入 merge。
- 轨迹：changeset apply 把 node 记 deferred（未 stale）→ attempt 验收通过 → enqueue 旧 scope/files → processQueued 不检查 treeVersion/scope → 按旧 scope 回写并 done（新树下）。节点 done 提交了"过期验收"的内容；后续无人再把它置 stale（deferred 列表只写在 changeset.effect 里，全仓无读取者）。
- 后果：规格与实现脱钩、证据错误绑定新 nodeVersion（recordAttemptEvidence 用 done 时的 node/planVersion，`src/host/engine/evidence-collector.js:137-138`）→ 可复现证据虚假宣称在新规格下成立。
- TLA：模型里 `PlanVersion` 与 `DeferredStale` 集合；不变量 INV-16、INV-8。

### [V9] 验收锁的"代际窗口"：锁哈希在 checks/apply 之后计算，可能绑定他人后写内容；锁无 done 守卫（S2）
- 位置：`src/host/engine/merge.js:457-465`（processQueued：apply→checks→transition done→recordEvidence→lockAcceptance）；`src/host/engine/attempt.js:582-636`（立即路径：apply→done→evidence→lock）；`src/host/engine/merge.js:216-236`（lock 前无 status 检查）。
- 前置：merge/attempt 在 apply 与 lock 之间被外部/并行 merge 写入同一路径。
- 轨迹：merge 写 A → checks 对 A 通过 → done → 他人写 B → lock 记录 hash(B)。之后 B 再也不变 → sweep 永远认为"无漂移"，而验收的是 A。反向：锁记录 A 但工作区已是 B（若写入发生在 lock 之后）→ 下一次 sweep 立即 stale，把"本来就该发生的并发 merge"误报成漂移。
- 后果：漂移检测与实际验收内容脱钩（漏检或误报）；与 INV-6/INV-7 冲突。
- TLA：锁的 hash 应绑定 `AcceptedGeneration`，而非"lock 时刻工作区"；模型中把 `HashLock` 放在 `Checks` 同一原子步即可消除反例。

### [V10] apply 已落地但 done 迁移失败：merge=applied + node=blocked + attempt 未收尾 + 无 lock/evidence（S2）
- 位置：`src/host/engine/merge.js:425-436`（deferred）、`src/host/engine/attempt.js:551-588`（立即路径先 apply 后 done）、`src/host/engine/controller.js:296-303`（stop 竞态）。
- 前置：merge/attempt 完成写盘后、done 迁移前，节点被 stop()/recovery/并发状态改变置为 blocked/stale；或 store 写失败。
- 轨迹（探针 5）：checks 期间 stop 把 verifying→blocked → attempt 继续 applyIsolated 写主工作区 + putMerge(applied) → `transition(done, expectedStatus:verifying)` 返回 `invalid-transition` → `return fail(...)`（不写 attempt 收尾）→ 节点 blocked，attempt.endedAt=null，lock/evidence 未写。
- 后果：多表不一致（merge 说成功、节点说被停止、attempt 永远"进行中"）；recovery 之后会把该 attempt 当 interrupted；主工作区已包含未验收写入。
- 对应：探针 5 输出 `result:{ok:false,code:'invalid-transition'}, nodeStatus:'blocked', merge:'applied', attempt.endedAt:null, lock:null, evidence:0, mainA:'a=9'`。
- TLA：`ApplyMerge` 与 `NodeDone` 必须是同一原子步（或引入补偿动作）；否则 INV-4/INV-5/INV-6 反例。

### [V11] 默认非隔离模式：worker 直写主工作区、recordDirect 无条件 applied、scope 归因是启发式（S2）
- 位置：`src/host/engine/attempt.js:152-155`（`wantsIsolation` 需 `settings.isolateWorktrees===true`，默认 `{}`）；`src/host/engine/merge.js:185-209`（recordDirect 直接 applied）；`src/host/engine/attempt.js:422-481`（foreign/unclaimed 归因）；`src/host/engine/scheduler.js:186-195`（scope 冲突仅在派发时保守串行）。
- 前置：项目未开启 isolateWorktrees（默认！）。
- 轨迹：两个 scope 声明不重叠但实际写同一文件的 worker 并发（glob 保守检测有限；worker 越界写被归为 unclaimedChanges/foreign 时只提示）→ 后写覆盖先写；`recordDirect` 对"实际发生了什么"不做校验直接记 applied；`lockAcceptance` 锁后写后的终态。
- 后果：README"并行改到同一块会冲突，不会静默覆盖"的承诺在默认配置下不成立；丢失更新无异常、无通知。
- TLA：`SharedWorkerWrite` 动作模型；对比 isolate 开关两种配置，验证 INV-1/INV-13 不变量在默认配置下失效。

### [V12] 隔离会话 sandbox pin 失败不阻断、且隔离路径不记录/不校验 pin → worker 越出副本写主工作区（S2）
- 位置：`src/host/sessions.js:383-402`（pin 失败返回 `sandboxPinned:false` 但仍 `ok:true`）；`src/host/engine/attempt.js:195`（隔离只传 cwd）、`:218-226`（只对非隔离记录 pin）；`src/host/engine/isolation.js` 无"副本目录未被他人/worker 外部写"的校验。
- 前置：子会话在 5s 窗口内未 live（pin 跳过）或 `session.append` 不可用（`src/host/sessions.js:267-277`）。
- 轨迹：隔离 attempt 的 worker 会话未 pin workspace-write → 继承父/默认沙箱 → worker 写项目根（主工作区）→ attempt 证据只在副本算 diff（`attempt.js:416,1038-1064`）看不到主工作区写入 → merge 只回写副本内容；主工作区已被"隐形"修改（若之后被 apply 覆盖/冲突则产生混乱，或残留无归属改动）。
- 后果："隔离"安全属性依赖宿主 pin 的 best-effort 成功，失败被静默降级；外部写入不可审计。
- TLA：模型里 `Pinned` 布尔；`IsolationSound` 不变量 = `Isolated(a) => Pinned(a)`，反例 `Prepare; PinFail; WorkerWriteMain`。

### [V13] 证据失效 list→put 非原子：失效窗口内新 append 的证据逃逸（S2，跨子系统）
- 位置：`src/host/engine/evidence-invalidation.js:35-44`；`src/host/store.js:916-965`（putEvidence 追加链在 withWrite 内，但 invalidate 的 list 在外部）。
- 前置：drift/propagation/changeset 触发的 invalidateEvidenceFor 与某 attempt/merge 的 recordAttemptEvidence 并发。
- 轨迹：invalidate 先 `store.listEvidence(projectId)`（快照）→ 并发 append 新证据 E_new → invalidate 只改快照内记录 → E_new 保持 `valid`（即使它对应的是已被推翻的节点内容/旧树版本）。
- 后果：INV-7/INV-17 的"失效后无 valid 旧证据"被绕过；质量门禁 evidenceCoverage 虚高。
- TLA：`Invalidate` 拆成 list/put 两步并允许 `RecordEvidence` 中间插入。

### [V14] 合并执行无单飞/租约/CAS：跨实例或重载窗口可双跑；putMerge 无迁移校验（S2）
- 位置：`src/host/engine/merge.js:51-57`（仅内存 serial，且 processQueued 不用）；`:341-347`（无 CAS 抢占）；`src/host/store.js:807-823`（status 直接覆盖）；`src/host/domain-open.js:4-16`（reload 重叠窗口）。
- 前置：同一 storage 上存在两个 host-engine 实例（插件热重载排空窗口、重复装配、测试/多窗口）。
- 轨迹：实例 1/2 同时 list merges → 都 putMerge(merging) → 都 `isolation.apply` 同一 prepared → 都 transition done（第二个 done→done 返回 noop ok）→ 都 putMerge(applied) 并在不同顺序写入 lock/evidence → 双证据/双锁覆盖；若两者执行到不同结果，后写者覆盖前者状态（applied 被 failed 覆盖或反之）。
- 后果：主工作区双写（幂等时无害，不同内容时 last-writer-wins）；多表状态非单调；审计里同一 merge 多次 integrated。
- TLA：两个 MergeWorker 实例 + 无 CAS 的 `ClaimMerge`；不变量 INV-15 反例。

### [V15] 异常队列：REPAIR_LIMITS 未执行 + merge-conflict 映射错类 + 重开异常状态矛盾（S3）
- 位置：`src/host/engine/exceptions.js:11-22,28-39,61-89,92-106`；`src/host/store.js:745-772`；测试 `test/effects-exceptions.test.js:48-80`。
- 前置：merge-conflict 反复发生并重试。
- 轨迹：`exceptionClassOf('merge-conflict')='scope-conflict'` → limit 0（声明的 `merge-conflict:2` 不可达）；`resolve` 后再次 recordBlocked 复用固定 id `exc-<node>-<code>` → store 更新 status=open，但 `resolvedAt/resolution` 因 `parsed.value.resolvedAt ?? existing.resolvedAt` 被保留 → 出现 `status=open and resolvedAt/=null`。
- 后果：修复上限是空文档；UI 会显示"open 但已 resolved"的矛盾；operator 无法据此限流重试。
- 对应：探针 7。
- TLA：`Exception` 记录加入 `resolvedAt=null when open` 不变量；重试计数模型与 REPAIR_LIMITS 对照。

### [V16] glob `**/` 不匹配零层目录：scope/验收/调度冲突判定与常见 glob 语义不一致（S3）
- 位置：`src/host/engine/glob.js:16-35`（`**` → `.*`，`a/**/b` → `a/.*/b` 需要至少一层）；消费方：`src/host/engine/isolation.js:147`、`src/host/engine/baseline.js:182-186`、`src/host/engine/attempt.js:1015-1036`、`src/host/engine/checks.js:152-163`、`src/host/engine/scheduler.js:101-131`。
- 前置：计划/节点 scope 写 `src/**/*.js` 或 `**/*.md` 等常见 minimatch 习惯。
- 轨迹：worker 改 `src/a.js`（0 层）→ `isolation.apply` 的 `inScope(rel)` 为 false → 直接 `scope-violation`；`baseline.compare` 把它归入 outOfScope → attempt 判越界 blocked。反过来 `**` 的过度匹配（`a/*` vs `a/b/c` 按预期不匹配，但 `a/**` 匹配任意深）在冲突检测里是保守的。
- 后果：合法配置被误判越界（liveness 阻塞），或 plan 作者以为"匹配根文件"而实际不匹配；TLA 建模 scope 谓词时必须用同一实现（或把差异建模成环境不确定性）。
- 对应：静态推导；可用 node -e 直接验证（globToRegExp('src/**/*.js').test('src/a.js') === false）。

### [V17] 文件 hash 语义三套：>8MB → 'missing'、symlink → 三种格式 → 漂移漏检 / 回写假冲突（S3）
- 位置：`src/host/engine/merge.js:27-36`（`hashFileOf`：statSync 跟随符号链接、>8MB 返回 `'missing'`）；`src/host/engine/isolation.js:57-68`（`hashAt`：symlink → `link:<target>`，非普通文件 → undefined）；`src/host/engine/baseline.js:76-119`（symlink → `link:target:sha256`，目录 symlink → `linkdir:...`）。
- 前置：scope 内文件是符号链接，或文件 >8MB。
- 轨迹（symlink）：baseline before=`link:real.js:<sha>`，主工作区仍是 symlink → apply 的 `current='link:real.js'` /= before → **必然 merge-conflict**，即使无人改动（探针 3 实证）。大文件：lock 与 sweep 都用 hashFileOf → 都 `'missing'` → 相等 → **永不漂移**（8MB 以上的改动完全漏检）。
- 后果：含 symlink 的节点永远无法回写（假冲突）；大文件验收后漂移不可见。
- TLA：抽象 hash 时保留 `Deleted/Missing/Link/Content` 多态，才能发现 V3/V17 这类编码不一致。

### [V18] 项目级集成检查只在 mergeQueue 路径执行；危险命令扫描发生在 merge 之后（S3）
- 位置：`src/host/engine/merge.js:317-329,391-407`（`integrationChecksOf` 仅被 processQueued 调用）；`src/host/engine/attempt.js:499-550`（只有 mergeQueue+isolation 才 enqueue）；`src/host/engine/quality.js:64-66,135-145`（integration-failure-rate 依赖 merges）。
- 前置：项目配置了 `settings.integrationChecks` 但未开 mergeQueue，或节点不是隔离 attempt（readOnly/gate/降级）。
- 轨迹：attempt 验收通过 → 立即 done（无 enqueue）→ 集成检查从未执行；质量报告里 `merges` 为空 → integrationFailureRate=0 → 门禁永远通过该指标。
- 后果：集成检查是"仅 mergeQueue 模式"的隐藏功能；安全报告仍展示该配置（`src/host/engine/security.js:132-134`），给人"已启用"的错觉。危险命令路径：processQueued 先 `isolation.apply` 写盘再 `scanChecks`，unsafe 时 merge 已落地（blocked 前工作区已变）。
- TLA：建模 `IntegrationCheckEnabled` 配置与 `AttemptIsolated` 的组合；不变量"配置了集成检查 => 每个 done 前都执行"。

### [V19] 项目状态门控缺失：paused/done 仍可推进 merge/sweep；done 后 tick 不停止、漂移不可再验（S3）
- 位置：`src/host/engine/merge.js:332-334,254-257`（只查 project 存在）；`src/host/engine/quality.js:189-193`（置 done 不通知 controller）；`src/host/engine/controller.js:340-350`（无 done 自动停机逻辑）；`src/host/engine/quality.js:141`（done 项目 maybeComplete 因 not-running 直接返回）。
- 前置：pause 时 onTick 在途（stopTimer 不清已排队的 tick）；或 quality gate 置 done 后 timer 仍在跑；或 done 后出现 drift。
- 轨迹：pause()/done 后 tick 仍执行 onTick → processQueued 对 verifying 节点 `transition done`（节点状态机不看项目状态，`src/host/engine/state.js:37-71`）→ 项目 done 后节点 done、merge applied；sweep 把 done 节点改 stale → scheduler 因 project-not-running 不派发（`src/host/engine/scheduler.js:252-258`），`resume` 也不接受 done 项目（`controller.js:263`）→ 节点永久 stale。
- 后果：项目管理状态与实际执行脱钩；终态不可逆污染；tick 资源常驻。
- 对应：探针 6（project=paused 仍 merge applied + node done）。
- TLA：把 `ProjectStatus` 加入 merge/sweep 的 guard；不变量 INV-17/INV-18。

### [V20] 资源/隐藏状态泄漏：孤儿 iso 目录、无界 merges/effects 表、删除节点不删锁（S4）
- 位置：`src/host/engine/isolation.js:187-196`（discard best-effort、无 GC）；`src/host/store.js:589-628`（attempt 有 retain，无 merges/effects retain）；`src/host/store.js:467-501`（deleteNode 不删锁）；`src/host/engine/merge.js:51`（queues Map 只增）。
- 前置：长跑项目 / 反复重试 / 崩溃 / 删除节点。
- 轨迹：每次 attempt 创建一个副本目录，崩溃/暂停/项目删除后无人清理（.orchestrator 被 baseline 忽略，磁盘与证据都看不见）；每次尝试一条 merge 记录 + 一条 effect；节点删除后 lock 残留。
- 后果：磁盘泄漏、sweep 成本随历史线性增长、UI 合并历史被截断（routes 只取最后 12，`src/host/routes.js:454`）。

### [V21] 若干失败出口绕过 finishBlocked：attempt 永不结束、无 failure 记录（S4）
- 位置：`src/host/engine/attempt.js:406,588`（`return fail(...)` 直接返回）；`src/host/engine/attempt.js:515-522,570-579` 走 finishBlocked（正确）。
- 前置：verifying/done 迁移失败（stop 竞态、存储错误、late）。
- 轨迹：fail 返回 → attempt 记录停在 start（endedAt=null）→ watchdog 的 loadState 把它当在途（`src/host/engine/host-engine.js:157-171` 只筛 `endedAt` 为空），recovery 重启时收口 interrupted；期间节点可能 blocked，但 attempt 的 result/evidence/failure 永久缺失。
- 后果：审计断链；预算结算（`src/host/engine/host-engine.js:242-259`）按 attempts 差值统计，可能吞掉成本。

### [V22] 配置死键与文档/实现漂移（S4）
- 位置：`src/host/engine/merge.js:386-388,317-329`（`settings.checksThreshold`）、`src/host/engine/attempt.js:935-936`（`settings.checks` 回退）vs `src/host/project-settings.js:26-37`（白名单无此二者）；`VERIFICATION.md:30`（"逾期锁刷新为当前文件哈希"无对应实现）。
- 前置：有人期望通过 UI/工具配置阈值或默认 checks。
- 轨迹：`orch_project update` 传 `checksThreshold` → invalid-settings（未知项）；代码读取恒 undefined → `DEFAULT_THRESHOLD=1.0`。
- 后果：文档/配置面与实际行为不一致；验收永远要求 100%（空 checks 除外）。

### [V23] 存储写失败被吞，多表一致性只在"存储不失败"假设下（S4）
- 位置：`src/host/engine/attempt.js:591-606`（evidence try/catch）、`:621-636`（lock try/catch）、`:607-620`（recordDirect try/catch）；`src/host/engine/merge.js:151-180`（putMerge 结果未参与成功判定）；`src/host/engine/merge.js:441-456`（evidence catch）。
- 前置：storage-domain 写失败/配额/序列化错误（merge.before 等）。
- 轨迹：apply 成功但 putMerge 失败 → attempt 仍 done；evidence/lock 写失败 → done 无锁无证据；"下一次 sweep/attempt 重试"注释无实现（没有任何补写逻辑）。
- 后果：INV-6 的持久缺口；质量门禁/审计看到缺失证据但节点已 done。

### [V24] 语义小缺陷集合（S4）
- `applyIsolated` 冲突时 `merges.files` = 冲突列表而不是"意图改动列表"（`src/host/engine/merge.js:151-158`），UI/审计歧义。
- `evaluateAcceptance` 结果匹配 `byId.get(id) ?? resultList[index]`（`src/host/engine/acceptance.js:36`）：重复 check id 时两个条目共享同一结果（可能双计 weight）；`runCheck` 缺 id 时 result.id='check' 与 entry id `check-<index>` 只能靠 index 回退。
- `claimMismatch` 只做"任一命中"（`src/host/engine/acceptance.js:73-90`）：claim 可以混入 foreign/outOfScope 路径并通过。
- `runChecks` 串行执行（`src/host/engine/checks.js:203-208`）+ 默认 20min/条：单节点 checks 多时 tick 长时间被占（C16）。
- `merge.files` / `integration` 形状多态，`routes.js:454-464` 与质量门禁按宽松结构消费，字段缺失静默。

---

## 6. TLA+ 建模建议

### 6.1 模块与抽象

建议单独模块 `MergeIsolation.tla`（与 A/B/C 子系统共享 `Spec.tla` 的 Node/Attempt/Project 定义），核心抽象：

- 文件内容抽象成有限集合 `Content = {c0,c1,c2}`，路径 `Path = {p1,p2}`（其中 p1 用于"删除锁"常量，p2 用于 symlink 语义可选）。
- 工作区 `ws[p] in Content union {bottom}`（bottom = 不存在）；`hashOf(ws[p])` 用**两套哨兵**显式区分 `Missing` 与 `DeletedLock`（复现 V3）。
- 副本 `iso[attempt][p]` 与准备快照 `before[attempt][p]`（可为 None）；`copiedAt` 抽象掉时序，只允许 `ExternalWrite` 在 `Copy`/`Snapshot` 之间插入（复现 V7）。
- 节点 `nodeStatus in {queued,running,verifying,done,blocked,stale}` + `lastAttemptId in Attempts union {None}` + `nodeVersion in 1..2` + `scope` 常量。
- merge 记录 `mStatus in {none,queued,merging,applied,conflict,failed,skipped}`；`mAttempt`、`mNode`、`mBefore`、`mIso`、`mFiles`。
- 锁 `lock[node][p] in Hashes union {None}`；证据 `evidence[node] in {valid,stale,none}`；effect `effect[key] in {none,started,done,failed}`；异常 `exception[node][code] in {none,open,resolved}`。
- 项目 `projectStatus in {running,paused,done}`、`treeVersion`。
- 环境布尔：`sandboxPinned`（V12）、`mergeQueueOn`、`isolateOn`、`writerCount in {1,2}`（V14）。

### 6.2 动作（按子系统映射）

| 动作 | 语义 | 必须产生的反例 |
|---|---|---|
| `Prepare(a,n)` | 建副本（Copy）+ 取 before（Snapshot），两者可被 `ExternalWrite` 分开 | V7 |
| `StartAttempt(a)` / `TurnDone(a,claim)` | 节点 queued→running→verifying；写 claim | 基础 |
| `AttemptPass(a)` | 验收通过分支：`Enqueue`（mergeQueue）或 `ApplyIsolatedNow` 或 `RecordDirect` | V1/V10 |
| `Enqueue(a)` | 写 merge=queued（记录 nodeVersion/treeVersion/scope/before） | 基础 |
| `TickMerge(m)` | 守卫仅 status=verifying；读 iso/apply per-file；检查 node checks/integration；transition done；recordEvidence；lock；merge=applied | V1/V4/V5/V9/V10/V18 |
| `ApplyFile(m,p)` | 子动作：检查 hash → 写 ws；可被 crash 打断 | V4/V5/V6 |
| `MergeFail(m,kind)` | conflict/unsafe/checks-failed/done-transition-failed 各分支（注意后者不写 effect/exception） | V4/V10/V23 |
| `SkipMerge(m)` | node 非 verifying → skipped + discard | V2 |
| `Sweep` | 读锁与 ws 比较，miss→stale+invalidate | V3/V19 |
| `LockAcceptance(m)` | 写锁（无 status 守卫） | V1/V9 |
| `ExternalWrite(p,c)` | 环境在任意时刻写 ws | V6/V7 |
| `WorkerWriteMain(p,c)` | 仅当 `sandboxPinned=false` 的隔离 attempt 或共享模式允许 | V11/V12 |
| `HumanRetry(n)` / `HumanStop` / `Pause` / `Resume` | HTTP/tool 命令 | V10/V19 |
| `Crash` | 置 `crashed=true`，允许在 ApplyFile 子步/Enqueue 后/TickMerge 任意点 | V2/V4 |
| `Recover` | reconcile：unfinished attempt→interrupted；verifying 无 unfinished attempt→blocked(interrupted)；**不要**直接 skip merge | V2 |
| `TickScheduler` | ready/stale→queued | 基础 |
| `PlanChange` | treeVersion+1 + `deferred` 集合（永不在 apply 后重放） | V8 |
| `ResolveException` | open→resolved；重开时保留 resolvedAt | V15 |
| `EffectRecord` | 无迁移校验地写 status | V14/V15 |

> 关键建模选择：`TickMerge` 不要写成一个大原子步；要拆成 `ClaimMerge`（无 CAS 或加 CAS 两版）、`PerFileApply`、`PostChecks`、`NodeDone`、`RecordEvidence`、`WriteLock`、`MarkApplied` 七步，才能暴露 V4/V5/V9/V10；`writerCount=2` 时让两个 merge 实例交错执行同一路径以暴露 V6/V14。

### 6.3 关键 Invariant（对应 §4）

- `INV-1 ConflictNoOverwrite`：`mStatus[m]=conflict => forall p in mFiles: ws[p] 未被 m 修改`（V5）。
- `INV-2 CheckThenWriteAtomic`：任何 Write 前最后一次 Check 以来无 `ExternalWrite/WorkerWriteMain`（V6/V7）。
- `INV-3 IsolationSound`：`Isolated(a) => sandboxPinned(a)` 且 `forall p: ws 改动只来自 merge`（V11/V12）。
- `INV-4 AppliedImpliesConsistent`：`mStatus[m]=applied => node.lastAttemptId=mAttempt and node.status in {done,stale}`（V1/V10）。
- `INV-5 LockImpliesDone`：`lock[n] /= None => nodeStatus[n] in {done,stale}`（V1）。
- `INV-6 DoneHasValidAcceptedLock`：`nodeStatus[n]=done and changed(n) /= empty => lock[n]=hashOf(ws at acceptance)`（V9/V23）。
- `INV-7 DriftDetected`：`lock[n] /= hashOf(ws) => <>[](stale)`（V3/V17/V19 的漏检反例）。
- `INV-8 StaleRequiresNewAttempt`：`nodeStatus[n]=stale => 之后 done 必须经新 attemptId 的 Pass`（V1/V8）。
- `INV-9 NoLostMerge`：`Enqueued(m) => <>(mStatus in {applied,conflict,failed})`（V2）。
- `INV-10 ExactlyOnceEffect`：`mStatus=applied => effect[mergeKey]=done`；`effect=started => <>(done or failed)`（V4/V23）。
- `INV-11 ExceptionConsistent`：`exception.status=open => resolvedAt=None`；`blocked(code) => exists open exception(code)`（V15）。
- `INV-12 SingleWriter`：`writerCount=1 => 任意时刻最多一个 ApplyFile/Kill 组合在写 ws`（V6/V14）。
- `INV-13 MergeMonotone`：`mStatus` 只按偏序推进；同一 merge 不被"回退"（V14）。
- `INV-14 VersionBound`：`mStatus in {applied,conflict} => mTreeVersion=treeVersion and mNodeVersion=node.version and mScope=node.scope`（V8）。
- `INV-15 ProjectTerminalConsistent`：`projectStatus=done => 无 pending merge and 无后续 ws 写 and 所有叶子 done`（V19）。

### 6.4 活性（<>[] / <>）

- `L1 MergeProgress`：`mStatus=queued and projectStatus=running and not crashed => <> mStatus in {applied,conflict,failed}`（V2/V18 反例：skipped 不算成功）。
- `L2 StaleRemerge`：`nodeStatus=stale => <> nodeStatus=done`（在 project running/能力足够假设下；V19 反例）。
- `L3 DriftEventuallyInvalidated`：`lock /= hash => <> (evidence=stale and node=stale)`（V3/V17）。
- `L4 ExceptionClosure`：`exception=open and 人工可动作 => <> resolved`（V15）。
- `L5 NoStarvation`：`mStatus=queued 且该节点拓扑波次最小 => 下一次 TickMerge 被选中（limit=5 不饿死）`（可配置 limit/入队数观察）。
- `L6 TickQuiescent`：`projectStatus=done => <> not tickRunning`（V19）。

### 6.5 TLC 常量与规模建议

- `Nodes = {n1,n2}`（再加 `n3` 用于 V2/V3 的第三条队列），`Attempts = {a1,a2}`，`Paths = {p1,p2}`，`Contents = {c0,c1}`。
- `WriterCount = 1`（基线）与 `2`（V6/V14 反例）；`MergeQueueOn in {TRUE,FALSE}`、`IsolateOn in {TRUE,FALSE}`、`SandboxPinned in {TRUE,FALSE}` 做配置矩阵，但用独立 cfg 分开跑（避免组合爆炸）。
- `CrashAt in {none,afterCopy,afterSnapshot,midApplyFile,afterApply,beforePutMerge,duringMerging}` 用常量/非确定动作；`Limit=1..2`。
- `ProjectStatus in {running,paused,done}` 用独立 cfg 跑 V19。
- 状态空间预估：2 节点×2 attempt×2 路径×2 内容 ≈ 10^4–10^5 状态，TLC 秒级；两 writer 实例 × crash 点会到 10^6，建议 `SYMMETRY` 对节点/尝试对称，先跑最小反例 cfg（INV-1/INV-3/INV-9/INV-10）再扩。
- 建议先跑的 5 个反例配置：① `Crash(midApplyFile); TickMerge` → V4；② `TickMerge` 前 `Stop` → V10；③ `Crash; Recover; TickMerge` → V2；④ `Sweep` with deletion lock → V3；⑤ `WriterCount=2 and ExternalWrite` → V6。每个 cfg 输出 Trace 并回填到本文件对应条目。

---

## 7. 与其它子系统的接口

### 7.1 调用关系（谁调用谁）

| 调用方 | 被调方/服务 | 用途 | 关键位置 |
|---|---|---|---|
| host-engine | `createWorkspaceIsolation` / `createMergeService` / `createEffectLog` / `createExceptionQueue` | 装配（依赖注入 audit/notifications） | `src/host/engine/host-engine.js:115-120` |
| host-engine.onTick | mergeService.processQueued / sweepProject / qualityGate.maybeComplete / watchdog.tick / notifications.flush | tick 顺序执行 | `src/host/engine/host-engine.js:318-356` |
| attempt | isolation.prepare / apply / discard | 隔离执行与回写 | `src/host/engine/attempt.js:149-168,551-581,762-767` |
| attempt | mergeService.enqueue / applyIsolated / recordDirect / lockAcceptance | 合并记录、锁、漂移交叉检测 | `src/host/engine/attempt.js:499-550,607-636` |
| attempt | acceptance/checks/security/baseline/claim/retry | 验收与重试决策 | `src/host/engine/attempt.js:27-35,108-115,482-496` |
| controller | scheduler.tick / runNode / abortNode / reconcile / authorize / onTick | 引擎控制面；stop 与 merge 竞态 | `src/host/engine/controller.js:122-172,279-325` |
| scheduler | store.transition（ready/stale→queued） | 派发门控（依赖 done、scope 冲突） | `src/host/engine/scheduler.js:145-246` |
| recovery | store.transition（verifying→blocked）/ notify | 重启对账（与 queued merge 冲突） | `src/host/engine/recovery.js:52-161` |
| changeset-service / propagation / plan | store.transition（done/ready→stale）+ invalidateEvidenceFor + planVersion 变更 | 图/规格变更的失效传播（deferred 不重放） | `src/host/engine/changeset-service.js:578-627`；`src/host/engine/propagation.js:73-99,208-226,302-316`；`src/host/plan.js:449` |
| routes/tools | store.transition（retry blocked→ready）、exception.resolve、settings 更新、engine 控制 | 人工动作入口 | `src/host/routes.js:1128-1145,1259,797-801`；`src/host/tools.js:600-631,940-958` |
| quality/security/metrics | store.listMerges / listAcceptanceLocks / listEffects / listExceptions / listEvidence | 只读报告与门禁 | `src/host/engine/quality.js:50-145`；`src/host/engine/security.js:123-201` |
| evidence-collector | store.putEvidence（merge done 后采集） | 证据链追加 | `src/host/engine/evidence-collector.js:152-165`；`src/host/engine/merge.js:441-456` |
| sessions | subagents.startActivation(cwd=iso) + sandbox pin | 隔离会话创建 | `src/host/sessions.js:363-402` |
| watchdog | store.setNodeStalled + 读 nodes 仅 running | 停滞提示（不覆盖 verifying） | `src/host/engine/watchdog.js:62-84,117-207` |

### 7.2 共享持久化字段/表（跨子系统契约）

| 表 | 本子系统读/写的字段 | 其它子系统消费者 | 风险 |
|---|---|---|---|
| `projects` | 读 `cwd/settings(mergeQueue,isolateWorktrees,integrationChecks,checksThreshold,allowDangerousChecks)/planVersion/status` | plan/changeset/quality/scheduler/routes | settings 热切换、cwd 不可变假设、status 不门控 merge（V8/V19/V22） |
| `nodes` | 读 `status/scope/readOnly/kind/version/checks/lastAttemptId`；写 `status/blockedReason/staleReason/lastAttemptId`（经 transition） | scheduler/recovery/quality/ui | late/CAS 语义（V1/V10） |
| `attempts` | merge 记录 attemptId 关联；processQueued 反查 claim/evidence；写 endedAt/result/evidence（attempt 侧） | watchdog/recovery/quality/budget | attempt 未收尾（V21）、retention 摘要化 |
| `merges` | 全字段 | routes(UI)/quality(integrationFailureRate)/security(mergeConflicts) | 无迁移校验/无上限（V14/V20） |
| `acceptance_locks` | 写 `{lockId,nodeId,treeVersion,nodeVersion,scope,files[{path,hash}],createdAt}`；读 files | routes(UI)/security/quality | hash 语义（V3/V17）、无 done 守卫（V1） |
| `effects` | 写/读 `key/status/detail` | orch_effect 工具、审计/UI | 无读取语义、可被 agent 改写（V4/V23） |
| `exceptions` | 写/读 `code/class/status/attempts/message` | orch_exception 工具、UI、retry | REPAIR_LIMITS 不生效、重开矛盾（V15） |
| `evidence` | 失效（status=stale）/追加（recordAttemptEvidence） | changeset/propagation/quality/blind-review/replay | 失效 TOCTOU（V13）、版本绑定（V8） |
| `tree_versions / changesets / decisions` | 读 planVersion/hash 做锁绑定（当前未用） | plan/changeset 子系统 | 版本绑定缺失（V8） |
| `notifications` | 写 drift/blocked/awaiting；dedupeKey 去重 | host-engine.flush → planner 唤醒 | 重复 drift 通知（V3） |
| 内存状态 | merge `queues`、sweep 节流 Map、controller `engines/dispatching/ticking`、sessions `inflight` | 本子系统内 | 重载/多实例失效（V14/C15） |

### 7.3 接口级不变量（跨子系统共同维护）

1. **evidence 生命周期**：任何把节点/规格判"过时"的动作（merge drift、changeset apply、propagation、plan 重提）都必须走 `invalidateEvidenceFor`（`src/host/engine/evidence-invalidation.js:24-46`）；本子系统额外要求"失效与新增互斥"（当前不满足，V13）。
2. **树版本绑定**：merge/lock/evidence 的 treeVersion 必须与 `project.planVersion` 一致才可提交（当前只记录不校验，V8）。
3. **异常/重试闭环**：`blocked` 的每个终局 code 必须有 exception；`orch_retry`/`POST retry` 必须 resolve（`src/host/tools.js:612-622` 做了，`src/host/routes.js:1136-1144` **没做** resolve——路由重试不会关闭异常，只有 tool 重试会；这是一处跨入口不一致，建议纳入 A 子系统建模）。
4. **审计链**：merge/exception/drift 的审计 detail 不得包含未脱敏内容（security.redactSecrets 目前只用于报告，`src/host/engine/security.js:90-97`，merge audit 未脱敏；低风险但契约不统一）。

---

## 8. 复现实验与阅读清单

### 8.1 探针（/tmp，复用仓库模块，未写仓库）

| 探针 | 验证内容 | 关键输出 |
|---|---|---|
| /tmp/probe-merge.mjs A | 删除锁 false drift | lock=`[{path:'src/b.js',hash:'deleted'}]`，sweep `drifted:['task-a']`，node=`stale` |
| 同上 D | 冲突时非冲突文件已写 | apply=`merge-conflict(a)`，但 `bContent='b=2'` |
| 同上 B | late 被当成功 | merge=applied，node 仍 `verifying`，lock/evidence 已写 |
| 同上 C | merging 崩溃重放自冲突 | afterCrash=`{status:'merging',a:'a=9',b:'b=1'}` → 重放 `conflict`，node blocked |
| /tmp/probe-merge2.mjs E/F/H | lock=>done 不成立；paused 项目仍 merge+done；异常重开保留 resolvedAt | 见正文 V1/V19/V15 |
| /tmp/probe-merge3.mjs | symlink 回写必然假冲突 | baseline=`link:real.js:<sha>` vs apply `current='link:real.js'` → conflict |
| /tmp/probe-merge4.mjs | 重启对账吞掉 queued merge | reconcile orphan→blocked；merge `skipped`；iso 目录删除；main 未变 |
| /tmp/probe-merge5.mjs | stop 竞态：apply 已写但 done 失败 | merge=applied，node blocked，attempt.endedAt=null，lock=null，evidence=0，main 已变 |

### 8.2 已阅读的测试（用于提取不变量与反例边界）

- `test/merge.test.js:66-152`（锁/漂移/交叉漂移）、`:155-194`（延迟合并主路径）、`:196-228`（集成失败 → blocked）、`:231-259`（拓扑序）。
- `test/isolation.test.js:33-52`（copy/skip/link/baseline）、`:54-75`（apply 正常）、`:77-90`（单文件冲突不覆盖）、`:92-106`（新文件冲突/scope/越界）。
- `test/effects-exceptions.test.js:32-80`（effect 幂等、异常去重/resolve、分类与 limit）。
- `test/engine-attempt.test.js:638-730`（隔离成功/冲突/降级共享工作区）。
- `test/engine-acceptance.test.js:80-111,113-125`（加权/required/threshold/空 checks 通过、claimMismatch）。
- `test/engine-recovery.test.js`、`test/engine-retry.test.js`、`test/engine-watchdog.test.js`（恢复/重试/停滞语义）。

### 8.3 未覆盖率（建议 lead 合并规范时标注）

- 没有针对以下情形的测试：merging 崩溃重放、queued merge + 重启、删除文件漂移、symlink/大文件 hash、processQueued 并发/双实例、paused/done 项目仍 merge、settings 热切换、异常修复上限、glob `**/` 零层语义。
- `checksThreshold`/`settings.checks`/`REPAIR_LIMITS`/`merges.treeVersion`/`locks.treeVersion` 等"只写不读/不可配置"字段在本文件中列为死配置/文档漂移，合并成 TLA+ 规范时可作为**环境不确定性**处理（NOP 动作），不要建模为可满足的常量。
