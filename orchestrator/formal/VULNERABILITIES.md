# 编排台隐式状态机漏洞总目录（全量 139 条）

> 本文是 `formal/analysis/` 六份子系统分析的**逐条汇总索引 + TLA+ 已验证漏洞详解**。完整证据（代码位置、前置条件、交错轨迹、后果）见对应分析文档 §5；TLC 反例见 `formal/report/TLC-RESULTS.md` 与 `formal/report/tlc-logs/`。

## 0. 口径

- 分析范围：`orchestrator/` 当前工作树（含未提交修改），源码 ~30k 行，测试 85 个文件 / 722 用例。

- 严重度：**S1** 致命（数据/安全/不可恢复不一致）· **S2** 高（可达状态机违反/资源泄漏）· **S3** 中 · **S4** 低。

- 证据等级：`TLC` = TLA+ 模型穷举出反例轨迹；`P` = 分析员用仓库真实模块跑探针复现；`S` = 静态代码推演（有文件:行号依据）。

统计：**共 139 条** — S1 12 · S2 54 · S3 48 · S4 25。跨文档主题重叠（例如 queued 滞留、计划 saga 非原子、非隔离丢更新）已在第 3 节归并。

## 1. TLA+ 已验证的 10 个漏洞

以下 10 条不仅静态成立，而且被 TLC 在显式状态空间中穷举出**最短可达反例**。每条给：模型/配置、真实代码路径、触发交错。

### TLA-01 [S1] queued 节点永久滞留（无 owner 补偿）

- **TLA+ 模型**：`Node_Owned / Node_OwnedNoCrash`（见 `formal/report/TLC-RESULTS.md`）

- **反例场景**：调度/暂停/预算耗尽/计划重提/崩溃 使 runNode 早退或 dispatching 丢失；节点留在 queued，scheduler 只认 ready|stale，recovery/stop 只收 running|verifying。

- **代码路径**：controller.js:149-154 只派发本 tick applied；attempt.js run() 在 project-not-running 时直接返回；scheduler.js candidates 不含 queued；recovery.js 不收口 queued；controller.stop 不收口 queued。

### TLA-02 [S2] pause 后在途 runNode 仍启动新 attempt

- **TLA+ 模型**：`Node_Pause`（见 `formal/report/TLC-RESULTS.md`）

- **反例场景**：runNode 在 reserve 前读取 project 快照并向下传；pause 落在读取之后、attempt start 之前，executor.run 仍按旧快照通过 project.status 检查。

- **代码路径**：host-engine.js runNode 先 getProject 再 reserveAttempt；attempt.js run() 用闭包中的 project 对象判断；controller.js pause 只停 timer，不 abort in-flight。

### TLA-03 [S1] 计划重提把在跑/排队节点留在旧执行态

- **TLA+ 模型**：`Node_Approved / Node_OwnedNoCrash`（见 `formal/report/TLC-RESULTS.md`）

- **反例场景**：submitPlan 无项目状态守卫，把项目置 awaiting-approval 且 approvedPlanVersion=null；已排队节点遇到 runNode 的 project-not-running 早退，approval 后也无人重新派发。

- **代码路径**：plan.js submitPlan 无状态门禁；设置 awaiting-approval/approved=null；scheduler gate project-not-running；同 TLA-01 的补偿缺口。

### TLA-04 [S1] 过期计划审批被应用到更新的树（审批绑定失效）

- **TLA+ 模型**：`Plan_RunningLatest / Plan_RunningCS`（见 `formal/report/TLC-RESULTS.md`）

- **反例场景**：approvePlan 在流程开头读 planVersion=N，并发 submitPlan 写入 N+1 后 approve 仍继续：只做一次早期 tree-hash 检查，后续节点 ready / 门禁 done / 项目 running / approvedPlanVersion=N 全部按旧快照写。

- **代码路径**：plan.js approvePlan 早期读取与 tree 检查；后续 gate/changeset/project 写入无 CAS；scheduler 只校验 approvedPlanVersion>0。

### TLA-05 [S2] approve 与 reject 并发：项目 running 但门禁 cancelled / changeset rejected

- **TLA+ 模型**：`Plan_PlanningClean / Plan_ApprovedBound`（见 `formal/report/TLC-RESULTS.md`）

- **反例场景**：两个处理器各拆成 read→decision→gate→changeset→project 五步，无互斥；任意交错可让 approve 的 project 写入落败但 gate/changeset 写入获胜（或反向）。

- **代码路径**：plan.js approve/reject；全部 putNode/putChangeset/updateProject 无 expectedVersion。

### TLA-06 [S1] 非隔离模式两个 writer 互相覆盖，质量门禁仍判 done

- **TLA+ 模型**：`Merge_TwoWriter / Merge_DoneProject`（见 `formal/report/TLC-RESULTS.md`）

- **反例场景**：isolateWorktrees=false（或隔离 prepare 降级）时 worker 直写主工作区；调度只对非空 scope 做重叠串行（空 scope/降级路径绕过），两节点都 done 后 quality completionReady 直接通过。

- **代码路径**：scheduler.scopesOverlap 只处理 scope；attempt 非隔离路径；merge.recordDirect 无条件 applied；quality.completionReady 只看 status+merges。

### TLA-07 [S1] merge 已写主工作区后节点被 stop/crash → 改动无记录、无锁、无补偿

- **TLA+ 模型**：`Merge_Stranded`（见 `formal/report/TLC-RESULTS.md`）

- **反例场景**：processQueued 的 await 序列：putMerge(merging) → isolation.apply（写盘）→ 后续 transition(verifying→done)。stop/crash 落在写盘之后：node blocked，下一次 processQueued 因 node 非 verifying 把 merge 置 failed/skipped 并丢弃副本，主工作区已被改。

- **代码路径**：merge.js processQueued skip/transition-fail；controller.stop；recovery.reconcile。

### TLA-08 [S2] 验收锁/质量门禁存在漂移窗口（锁与工作区不一致仍判 done）

- **TLA+ 模型**：`Merge_DoneLocked / Merge_AppliedCommitted`（见 `formal/report/TLC-RESULTS.md`）

- **反例场景**：done 之后锁哈希才写入（或多节点顺序合并改写），外部编辑/并发写后可出现 done 且 lock≠main；sweep 每 5s 才跑，质量门禁可能先看到全 done。

- **代码路径**：merge.lockAcceptance（锁在 done/evidence 之后）；merge.sweepProject（5s 节流）；host-engine onTick 顺序 processQueued→sweep→quality。

### TLA-09 [S1] changeset apply 半应用：写一半失败/并发改树无回滚

- **TLA+ 模型**：`CS_NoPartial`（见 `formal/report/TLC-RESULTS.md`）

- **反例场景**：apply 顺序写 requirements/nodes/edges/evidence/treeVersion/project，最后才置 applied 并复检 toHash；中途崩溃或并发 ExternalEdit 导致 hash mismatch 返回时，前面写入已生效。

- **代码路径**：changeset-service.js apply 逐 op 写；末尾 hash 复检与项目版本更新；无 journal/rollback。

### TLA-10 [S1] 单次审批决策被两次 apply 并发消费

- **TLA+ 模型**：`CS_SingleUse`（见 `formal/report/TLC-RESULTS.md`）

- **反例场景**：两个 apply 都先 getDecision(active)→verify→consume，再写 ops；get 与 put 之间有 await，二者都基于 active 快照消费同一 decision，单次消费不成立。

- **代码路径**：changeset-service.js get/verify/consume/put；decision.verifyDecision/consumeDecision。

## 2. 全部 S1（12 条）

| 编号 | 标题 | 来源文档 |
| --- | --- | --- |
| BUG-ENG-01 | 计划重提绕过节点状态机：running/done 节点被直写回 draft，在途 attempt 与工作区写入失去验收归属 | A 节点/尝试/调度/恢复 |
| PLAN-01 | approvePlan 提交阶段无 CAS：并发修订的新计划被置 ready 并派发 | B 计划/审批/决策 |
| PLAN-02 | 审批后仍可注入可执行节点：orch_node 与 POST /node 绕过计划门禁 | B 计划/审批/决策 |
| V-01 | `apply` 非原子且无崩溃恢复：半应用树被永久化 | C 变更集/证据/质量 |
| V-03 | `planVersion`/`tree_versions` 双生产者竞态：版本号冲突与已批准代际回退 | C 变更集/证据/质量 |
| V2 | 重启/停止窗口：queued merge 被 reconcile 判孤儿后 skip + 删副本，已验收工作丢失 | D 合并/隔离/锁 |
| V3 | 删除项的锁 hash 与 sweep 比较语义不一致 → done 节点必然被误判漂移，可无限循环 | D 合并/隔离/锁 |
| E-01 | 节点状态可绕过迁移表直接写入（含终态与 version 伪造） | E 入口/存储/域 |
| E-02 | 计划提交/批准/驳回是非原子 saga，planVersion 检查与写入之间无 CAS | E 入口/存储/域 |
| E-03 | 删除项目/节点与在途写竞态 → 行复活与永久孤儿 | E 入口/存储/域 |
| V-01 | queued 节点滞留：tick 与 dispatch 之间没有失败补偿（活性断裂） | F 测试反推/未覆盖交错 |
| V-02 | 计划重提把 running/verifying/done 节点重置为 draft（绕过状态机 + 双重执行） | F 测试反推/未覆盖交错 |

## 3. 跨文档主题归并（同一根因）

| 根因 | 涉及编号 | 说明 |
| --- | --- | --- |
| 原子性缺失：多步「读→校验→多写」无事务/CAS | PLAN-03/04/05/06; E-02/E-07; V-01(03); V-01/V-02(06); BUG-ENG-01/11 | plan submit/approve/reject、changeset apply、delete、质量门禁都是 saga；store 写队列只保证单次写，不保证复合动作。 |
| queued 无补偿：调度只写 queued，失败/暂停/重提/崩溃后无 owner | BUG-ENG-04; V-01(06); TLA-01/03 | scheduler 候选只收 ready|stale；controller 只派发本 tick applied；recovery/stop 只收 running|verifying。 |
| 版本/CAS 名不副实 | BUG-ENG-16; E-01/E-05; PLAN-01/08; V-03(03) | transition 的 expectedVersion 无调用点、version 不随迁移递增；project.status/planVersion 无 CAS；approve 的 expectedVersion 只在开头比较。 |
| 审批绑定只写不验 | PLAN-08/19; V-20(03); E-10; TLA-04 | treeVersion.approval、decision.subjectHash 在 apply/执行前不强制校验；scheduler 只看 approvedPlanVersion>0。 |
| 非隔离共享工作区 writer 不唯一 | V11/V6/V9(04); V-02/V-05(06); TLA-06/07/08 | worker 直写主工作区、processQueued 不入 serialize、外部编辑/多引擎实例/done 后 tick 不停。 |
| 崩溃/重启恢复不完整 | V-01(03); V2/V10(04); BUG-ENG-07/08; V-10(06); TLA-01/07/09 | recovery 只对账 attempt/部分节点；merge queued、changeset apply、queued 节点、证据/决策均无补偿。 |
| 身份/审批通道可伪造 | PLAN-11/12/15; V-08(03); E-17/E-20; BUG-ENG-15 | agent 会话被写成 human 票；driver 租约可被任意同 cwd 会话夺租；HTTP/tool 对 human-only 字段校验不一致。 |
| 证据/锁语义漂移 | V-03(04); V-14(03); V-13; TLA-08 | 删除项 lock=deleted vs sweep=missing；>8MB/symlink 哈希；invalidate list→put 竞态；证据 valid 与工作区不一致窗口。 |
| 质量门禁边界错误 | V-06/V-07(03); V-19(04); E-12 | 只评估 task 叶子；done 后可被 apply/sweep 改树；paused/done 仍推进 merge；门禁与人工 pause 互相覆盖。 |

## 4. 全量逐条索引（139 条）

### A 节点/尝试/调度/恢复 — `formal/analysis/01-node-engine.md`（20 条）

| 编号 | 级别 | 标题 |
| --- | --- | --- |
| BUG-ENG-01 | S1 | 计划重提绕过节点状态机：running/done 节点被直写回 draft，在途 attempt 与工作区写入失去验收归属 |
| BUG-ENG-02 | S2 | late=true 被当作成功：verify/done/merge/recovery 只判 .ok |
| BUG-ENG-03 | S2 | governor 的预算/熔断读-改-写丢更新（并发 settle 少记、并发失败不熔断） |
| BUG-ENG-04 | S2 | queued 节点可永久卡死并占满调度容量 |
| BUG-ENG-05 | S2 | awaiting-human 是任务节点的吸收态（无任何命令出口） |
| BUG-ENG-06 | S2 | claim 无 turn 代际关联：迟到/重复 claim 会绑定到同会话的新 attempt |
| BUG-ENG-07 | S2 | 对账盲区：已 claim/已 verifying 的 attempt 重连后不推进；watchdog 对 verifying 与「running 但无 attempt」失明 |
| BUG-ENG-08 | S2 | deferred merge 崩溃窗口：attempt 已 completed、节点 verifying；重启后节点被 blocked、merge 被 skipped，已验收工作丢失 |
| BUG-ENG-09 | S2 | 预算 token 预留形同虚设 + settle 只在 runNode 末尾：并发可超支，attempts 计数口径是 dispatch |
| BUG-ENG-10 | S2 | 项目「引擎在跑」双真相：runtime.running 与 project.status 可发散；系统暂停后 snapshot 仍报 running，start 返回 already 但不恢复计时器/对账 |
| BUG-ENG-11 | S3 | 项目状态机无 CAS：审批/暂停/继续/系统暂停全部 last-write-wins，双审批可重复追加决策 |
| BUG-ENG-12 | S3 | turn 错误分类丢失：driver-offline / no-active-attempt / capacity 被归成 session-error，自动重试 4 次后 failed(crash) |
| BUG-ENG-13 | S3 | 停滞标志泄漏：node.stalled 只在「仍然 running 且恢复活动」时清除，离开 running 后永久为 true |
| BUG-ENG-14 | S3 | 人工重试不重置/不计崩溃预算的说法与实现不符（第 4 次失败即 give-up） |
| BUG-ENG-15 | S3 | 驱动租约不是授权边界：withDriver 先续租再 authorize，任何同 cwd 的 live 会话都能夺租并控制引擎 |
| BUG-ENG-16 | S3 | 「三键 CAS」的 version 键在引擎迁移路径上失效；attempt.nodeVersion 只记录不校验 |
| BUG-ENG-17 | S3 | 普通写入口绕过迁移表：orch_node / HTTP node 可把节点写成 queued/running/verifying/awaiting-human/stale |
| BUG-ENG-18 | S3 | 调度单飞在宿主装配下失效；容量按项目独立计算可超宿主上限；宿主 cap≤2 时永久 0 槽 |
| BUG-ENG-19 | S4 | 完成/恢复语义与文档不一致：项目 done 依赖 opt-in 质量门禁；README 声称重启后中途任务会重新派发 |
| BUG-ENG-20 | S4 | 死迁移/死失败码/死枚举堆积，状态机文档与真实可达图不一致 |

### B 计划/审批/决策 — `formal/analysis/02-plan-approval.md`（24 条）

| 编号 | 级别 | 标题 |
| --- | --- | --- |
| PLAN-01 | S1 | approvePlan 提交阶段无 CAS：并发修订的新计划被置 ready 并派发 |
| PLAN-02 | S1 | 审批后仍可注入可执行节点：orch_node 与 POST /node 绕过计划门禁 |
| PLAN-03 | S2 | 多写序列非原子（submit/approve/reject 崩溃窗口） |
| PLAN-04 | S2 | approve / reject 并发无互斥：驳回可被批准覆盖（反之亦然） |
| PLAN-05 | S2 | 并发/重复批准：重复决策 + planApprovals 丢记录 + 双人复核无互斥 |
| PLAN-06 | S2 | 并发重提交不同计划：部分写入产生混合树，审批被 tree-changed 永久挡住 |
| PLAN-07 | S2 | 运行中重提交：把 running 节点打回 draft，在途 attempt 完成迁移失效 |
| PLAN-08 | S2 | plan 决策与树版本绑定是「只写不验」；执行侧不校验审批对象 |
| PLAN-09 | S2 | 提议合并覆盖 patch（TOCTOU）+ 人工决定无内容绑定 |
| PLAN-10 | S2 | 提议/传播路径绕过 policy / 风险分级 / 双人复核，直接改已批准计划的 checks/scope |
| PLAN-11 | S2 | 审批员子代理权限过宽：workspace-write + 无工具白名单 + 读取模型生成的计划文本 |
| PLAN-12 | S2 | orch_change decide 把 agent 记为 human 审批者 |
| PLAN-13 | S3 | 终审门禁生命周期缺陷：跨版本残留、收尾版本错配、人工批准后仍可 blocked |
| PLAN-14 | S3 | 决策/提议 TTL 定时器全部未接线 |
| PLAN-15 | S3 | 审计复核可由 agent 以 human 身份写入 |
| PLAN-16 | S3 | 审批身份/作者身份弱绑定 + expectedVersion 可省略 |
| PLAN-17 | S3 | 审批期策略硬拒不可解释；HTTP 错误映射把冲突当 500 |
| PLAN-18 | S3 | 计划内 gate/human 节点不是人工确认 |
| PLAN-19 | S3 | 批准后 spec 仍可被 orch_node 修改（树哈希与 approval 绑定漂移） |
| PLAN-20 | S3 | orch_review blind 没有自建超时（可能永久挂起） |
| PLAN-21 | S4 | 旧 pending 变更集泄漏 |
| PLAN-22 | S4 | 门禁状态与 lastFail 残留 + 重复批准幂等缺口 |
| PLAN-23 | S4 | 规则/配置/文档漂移（模型里不要照抄注释） |
| PLAN-24 | S4 | 路由/工具写面不一致与归属缺失 |

### C 变更集/证据/质量 — `formal/analysis/03-changeset-evidence.md`（22 条）

| 编号 | 级别 | 标题 |
| --- | --- | --- |
| V-01 | S1 | `apply` 非原子且无崩溃恢复：半应用树被永久化 |
| V-02 | S2 | 变更集可被并发 `apply` 应用两次，审批票可被两条轨迹同时消费 |
| V-03 | S1 | `planVersion`/`tree_versions` 双生产者竞态：版本号冲突与已批准代际回退 |
| V-04 | S2 | `deferred` 节点永不补标 stale：在途节点改规格后带着新规格落 `done` 且不重验 |
| V-05 | S2 | 证据失效快照竞态：失效期间新追加的证据漏标，`valid` 证据在失效后存活 |
| V-06 | S2 | 质量门禁与 `apply`/tick 竞态：`done` 项目仍会被改树、标 stale，门禁不再评估 |
| V-07 | S3 | 门禁只评估 `kind==='task'` 叶子：非 task 叶子既挡不住 `done`，也可能让项目永不 `done` |
| V-08 | S2 | 审批人身份可伪造成 `human`：critical 风险的人工双票门槛可被 agent 满足 |
| V-09 | S2 | `pending-approval` 变更集可被「无 `decisionId` 的 `apply`」重新判策略，从而绕过人工升级 |
| V-10 | S2 | `ensureBaseline` 的 rebaseline 会把未审批的漂移树写成新基线并推进 `approvedPlanVersion` |
| V-11 | S3 | 过期决策的票可被复活进新决策；`expireDecisions` 在生产无调用点 |
| V-12 | S3 | 并发 `decide` 互相 revoke：变更集可陷入「无 active 决策」且审批动作双双失败 |
| V-13 | S3 | 决策消费非 CAS + 决策 `kind` 未校验：单次消费不变量依赖调用方自觉 |
| V-14 | S3 | 质量报告与进度使用不同的「证据有效」谓词：过期证据可骗过质量门禁 |
| V-15 | S3 | attempt 收尾「先 `done` 后采证」：门禁可因瞬时证据缺失把项目误判 paused |
| V-16 | S3 | `apply` 期间调度器可观察到中间树并派发 attempt；无「应用窗口」互斥 |
| V-17 | S3 | 非 running 项目上 `apply` 新增节点永远停在 `draft` |
| V-18 | S4 | `apply` 后 `startEngine` 失败：项目 `running` 但无引擎 |
| V-19 | S4 | 盲评与抽样审计是「只写信号」：没有消费者，也不阻止门禁 |
| V-20 | S4 | `tree_versions.approval.contentHash` 语义不一致（plan 绑 `subjectHash`，changeset 绑 `decision.contentHash`） |
| V-21 | S4 | 生命周期字段缺少存储层单调性：证据可 stale→valid、决策可 consumed→active |
| V-22 | S4 | 订阅/审计旁路缺口：变更集/证据/决策写不推送、审计 fire-and-forget |

### D 合并/隔离/锁 — `formal/analysis/04-merge-isolation.md`（24 条）

| 编号 | 级别 | 标题 |
| --- | --- | --- |
| V1 | S3 | processQueued 只按 status==='verifying' 认领，不校验 attempt/nodeVersion；late 被当成成功 |
| V2 | S1 | 重启/停止窗口：queued merge 被 reconcile 判孤儿后 skip + 删副本，已验收工作丢失 |
| V3 | S1 | 删除项的锁 hash 与 sweep 比较语义不一致 → done 节点必然被误判漂移，可无限循环 |
| V4 | S2 | 回写非幂等：崩溃在 merging 中途后重放，把自己上次的写入当冲突；writeFile 非原子可截断 |
| V5 | S2 | 回写冲突/越界时已写文件不回滚（边检查边写），主工作区半合并 |
| V6 | S2 | 主工作区 check-then-write TOCTOU + writer 集合不唯一（processQueued 不进串行队列；外部编辑/降级 worker 可并发写） |
| V7 | S2 | prepare 先复制后取基线：attempt 的 before 快照跨代，冲突检测放行真实外部改动 |
| V8 | S2 | merge 记录携带版本/scope 但不校验；changeset/propagation 对 verifying 节点的 deferred 失效永不重放 |
| V9 | S2 | 验收锁的"代际窗口"：锁哈希在 checks/apply 之后计算，可能绑定他人后写内容；锁无 done 守卫 |
| V10 | S2 | apply 已落地但 done 迁移失败：merge=applied + node=blocked + attempt 未收尾 + 无 lock/evidence |
| V11 | S2 | 默认非隔离模式：worker 直写主工作区、recordDirect 无条件 applied、scope 归因是启发式 |
| V12 | S2 | 隔离会话 sandbox pin 失败不阻断、且隔离路径不记录/不校验 pin → worker 越出副本写主工作区 |
| V13 | S2 | 证据失效 list→put 非原子：失效窗口内新 append 的证据逃逸 |
| V14 | S2 | 合并执行无单飞/租约/CAS：跨实例或重载窗口可双跑；putMerge 无迁移校验 |
| V15 | S3 | 异常队列：REPAIR_LIMITS 未执行 + merge-conflict 映射错类 + 重开异常状态矛盾 |
| V16 | S3 | glob `**/` 不匹配零层目录：scope/验收/调度冲突判定与常见 glob 语义不一致 |
| V17 | S3 | 文件 hash 语义三套：>8MB → 'missing'、symlink → 三种格式 → 漂移漏检 / 回写假冲突 |
| V18 | S3 | 项目级集成检查只在 mergeQueue 路径执行；危险命令扫描发生在 merge 之后 |
| V19 | S3 | 项目状态门控缺失：paused/done 仍可推进 merge/sweep；done 后 tick 不停止、漂移不可再验 |
| V20 | S4 | 资源/隐藏状态泄漏：孤儿 iso 目录、无界 merges/effects 表、删除节点不删锁 |
| V21 | S4 | 若干失败出口绕过 finishBlocked：attempt 永不结束、无 failure 记录 |
| V22 | S4 | 配置死键与文档/实现漂移 |
| V23 | S4 | 存储写失败被吞，多表一致性只在"存储不失败"假设下 |
| V24 | S4 | 语义小缺陷集合 |

### E 入口/存储/域 — `formal/analysis/05-entrypoints-store.md`（25 条）

| 编号 | 级别 | 标题 |
| --- | --- | --- |
| E-01 | S1 | 节点状态可绕过迁移表直接写入（含终态与 version 伪造） |
| E-02 | S1 | 计划提交/批准/驳回是非原子 saga，planVersion 检查与写入之间无 CAS |
| E-03 | S1 | 删除项目/节点与在途写竞态 → 行复活与永久孤儿 |
| E-04 | S2 | 节点删除不级联衍生数据且删除不做图不变量校验 |
| E-05 | S2 | 提议审批的 expectedVersion 是自证值（快照过期检测恒不触发） |
| E-06 | S2 | 预算/熔断计数读-改-写丢更新 |
| E-07 | S2 | 变更集 apply 是半事务：中途失败留下半应用 + 并发 apply 无互斥 |
| E-08 | S2 | 变更集 preview 的隐藏写：可无审批提升 planVersion/approvedPlanVersion |
| E-09 | S2 | 迟到 claim：attempt 已收尾仍写入 claim，工具报 accepted |
| E-10 | S2 | HTTP /node 与 orch_node 的校验/权限漂移（human-only 字段与 version） |
| E-11 | S2 | 命令通道无幂等：超时重试=重复执行 |
| E-12 | S2 | 质量门禁与人工 pause/stop 并发覆盖项目状态 |
| E-13 | S2 | 节点会话并发（不同 driver）双 child + 绑定覆盖/泄漏 |
| E-14 | S3 | 启动修复绕过写队列并与 resumeAll/路由并发 |
| E-15 | S3 | 通知保留策略会淘汰 pending（违反"未送达不丢"注释） |
| E-16 | S3 | pubsub 脏事件缺口：多张表的写不触发 UI 刷新 |
| E-17 | S3 | 审计 actor/source 错位与路由审计缺口 |
| E-18 | S3 | 客户端命令 pending/订阅生命周期丢结果 |
| E-19 | S3 | 项目设置合并丢更新 + openProject upsert |
| E-20 | S3 | /retry /gate /engine 的语义与身份不一致 |
| E-21 | S3 | 审批员内存 inFlight 与重启：审批"进行中"状态丢失 |
| E-22 | S4 | attempt 摘要化会改写 evidence 字段（回放/审计依赖） |
| E-23 | S4 | state 载荷泄露 live 会话 id（配合 body 声明 sessionId 的认证模型） |
| E-24 | S4 | PROJECT_SCHEMA 静默归一非法 status |
| E-25 | S4 | meta write:seq 只在单实例内近似单调 |

### F 测试反推/未覆盖交错 — `formal/analysis/06-test-derived.md`（24 条）

| 编号 | 级别 | 标题 |
| --- | --- | --- |
| V-01 | S1 | queued 节点滞留：tick 与 dispatch 之间没有失败补偿（活性断裂） |
| V-02 | S1 | 计划重提把 running/verifying/done 节点重置为 draft（绕过状态机 + 双重执行） |
| V-03 | S2 | 变更集 apply 非原子 + 并发 double-apply |
| V-04 | S2 | deferred 失效从不补做：running 节点带着旧规格 done |
| V-05 | S2 | 隔离回写「先写后冲突」导致主工作区半应用 |
| V-06 | S2 | project.status 无版本/CAS：六个写者互相覆盖 |
| V-07 | S2 | 暂停/停止后的在途 attempt 仍可把节点写成 done；stop 的 blocked 会被覆盖 |
| V-08 | S2 | claim 没有回合绑定：任何同会话 turn 都能伪造「本 attempt 完成」 |
| V-09 | S2 | 恢复/收口范围不含 queued：暂停/停止/重启都无法回收已排队节点 |
| V-10 | S3 | 成功的 attempt 可能被 recovery 改成 interrupted（done↔putAttempt 崩溃窗口） |
| V-11 | S3 | node.stalled 泄漏：节点离开 running 后标志永真 |
| V-12 | S3 | recovery 的「会话仍活着」分支没有监控接管 → running 悬挂 |
| V-13 | S3 | 半数是「死状态/死事件」：awaiting-human、failed 等没有产品级出口 |
| V-14 | S3 | 提议审批无版本绑定时会覆盖更新后的规格 |
| V-15 | S3 | effect log：状态可回退、无超时、冷恢复不查 |
| V-16 | S3 | 通知：失败热循环 + dedupeKey 跨回合抑制 + 内存桶 |
| V-17 | S3 | plan-approver 并发不互斥；approvePlan 决策可能成孤儿 |
| V-18 | S3 | 预算语义分叉：dayTokens 无日切、reserve 与 recorded 计数分叉、breaker 计入 paused |
| V-19 | S3 | worker 工具白名单 fail-open（条件隔离） |
| V-20 | S4 | 决策 expired 不可达；过期只发生在读取时 |
| V-21 | S4 | controller 命令无互斥：timer/running 与持久状态可错位 |
| V-22 | S4 | 合并队列：skipped 静默丢工作；processQueued 自身未串行；merging 崩溃重入无幂等标记 |
| V-23 | S4 | orch_node 可直写非终态 status 与 version：外部绕过整个节点状态机 |
| V-24 | S4 | 测试与生产装配的口径漂移（scheduler 单飞、schedulerOf 重建） |

## 5. 修复优先级建议（按 ROI）

1. **P0（S1，先止血）**：TLA-01/03/04/06/07/09/10 — queued 补偿、审批写入 CAS、隔离默认开启+scope 串行兜底、merge 写盘后不可中断状态机、changeset apply 单飞+journal/回滚、decision 消费 CAS；同时封死 HTTP `/node` 直写迁移表（E-01）。
2. **P1（S2，状态一致）**：plan submit/approve/reject 与 quality/pause 的项目状态 CAS；merge queue 进入 serialize 队列；done/evidence/lock 同一事务顺序；失效/恢复补偿队列（deferred、merge queued、queued 节点）。
3. **P2（S3，可观测与资源）**：锁/哈希语义统一、invalidate 快照竞态、异常队列上限、通知与 effect 生命周期、删除级联。
4. **P3**：死状态/死事件清理，文档与状态图对齐，为每台状态机补并发/崩溃测试（当前 85 个测试几乎全是单线程顺序场景）。

## 6. 复现与边界

- 复跑 TLA+：`cd formal && ./run-tlc.sh`；日志见 `formal/report/tlc-logs/`。
- 源码探针：分析文档附录（各分析员在 `/tmp` 用仓库真实模块跑过，未入库）。
- 边界：TLC 常量 `Nodes=2/Workers=2/MaxRetries=2` 只证明**有界**反例存在；`PASS` 项只说明该边界内未违反，不等价于全参数证明。所有漏洞的完整代码证据与更多交错见六份分析文档与 `formal/report/TLC-RESULTS.md`。
