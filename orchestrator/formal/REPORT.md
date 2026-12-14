# 编排台隐式状态机 · TLA+ 形式化验证报告

- 日期：2026-12-06
- 对象：`@liyuera/dsh-orchestrator` 当前工作树（`orchestrator/`，源码 ~30k 行，85 个测试文件 / 722 用例）
- 方法：6 个并行子系统分析（源码、测试、真机探针）+ 4 个 TLA+ 模型（TLC 穷举）+ 交叉复核
- 结论：还原出 **17 台隐式/显式状态机**；TLC 在 24 个配置中**找到 16 条违反不变量的可达轨迹**（归并为 10 类已验证漏洞）；静态+探针分析另列出 **139 条潜在漏洞**（S1 12 / S2 54 / S3 48 / S4 25）。

---

## 0. 一句话结论

系统**"显式状态机"只有节点这一台**，其余 16 台状态分散在：项目状态、attempt 字段组合、内存 controller 运行时、恢复对账、看门狗派生标志、计划门禁/审批员、变更集/树版本、决策、提议、合并队列/验收锁、证据链、通知、预算/租约/熔断、会话绑定、异常/effect、store 写队列。
其中最关键的问题不是"某一条迁移写错"，而是**三类系统性缺陷**：

1. **多写 saga 无事务**：计划审批、变更集 apply、合并、删除都是"读→校验→多写"，store 写队列只串行化单次写。
2. **状态写入者不唯一**：HTTP/tool/plan/changeset/propagation/引擎都能写 `node.status`/`project.status`，且大多绕过 `store.transition`。
3. **没有补偿状态**：`queued`、`merge queued`、changeset 半应用、deferred 失效、崩溃后的 in-flight 都没有对应的"孤儿/补偿"动作。

---

## 1. 交付物

| 文件 | 内容 |
| --- | --- |
| `formal/STATE-MACHINES.md` | **17 台状态机全景**：状态集合、触发指令面、关键迁移、隐藏状态、耦合矩阵、迁移表与真实发射点差异 |
| `formal/tla/NodeLifecycle.tla` | 节点 11 态 + attempt/retry + controller + scheduler + recovery + budget 模型 |
| `formal/tla/PlanApproval.tla` | 计划 submit / approve / reject saga 模型 |
| `formal/tla/MergeQueue.tla` | 合并队列 + 隔离 + 验收锁 + 漂移 + 质量门禁模型 |
| `formal/tla/ChangesetApply.tla` | changeset apply + decision 单次消费模型 |
| `formal/tla/*.cfg` | 24 个 TLC 配置（每个不变量/活性一个配置，便于单点复跑） |
| `formal/report/TLC-RESULTS.md` | TLC 结果总表 + 每个反例的动作序列 |
| `formal/report/tlc-logs/*.log` | TLC 原始日志（含完整状态快照与变量取值） |
| `formal/VULNERABILITIES.md` | **139 条漏洞总目录**（S1 全列 + 全量索引 + 10 条 TLA+ 已验证详解 + 根因归并 + 修复优先级） |
| `formal/analysis/01..06-*.md` | 6 份子系统深度分析（迁移表、隐藏状态、并发交错点、不变量、漏洞、TLA+ 建议、接口），共 4035 行 |
| `formal/run-tlc.sh` | 一键复跑全部 TLC 配置 |
| `formal/tools/tla2tools.jar` | TLC 工具（Leslie Lamport 的 TLA+ 官方工具链） |

> 说明：没有修改任何生产代码。`formal/` 是本次分析新增目录；`git status` 中其它改动是用户原有改动。

---

## 2. 方法

### 2.1 为什么用 TLA+

TLA+（Temporal Logic of Actions）由 Leslie Lamport 发明（2013 年图灵奖），用于对**并发/分布式系统的状态与迁移**做数学建模；TLC 是其显式状态模型检查器，能穷举可达状态并返回最短反例轨迹。
本项目的执行引擎本质是「单进程 JS + 多个异步 handler + 持久化 store」：**单次 store 写是原子的，但任意两次 await 之间可以交错**。这正是 TLA+ 擅长、而单线程单元测试几乎覆盖不到的部分。

### 2.2 从代码到模型

建模口径（保证模型与代码可对应）：

- 每个 TLA+ action = 一次真实可交错点（一个 await 边界前后、一次 store 写、一次 tick、一次恢复、一次崩溃）。
- store 单次写原子，但「读状态 → 判断 → 写 A → 写 B」被拆成多个 action，让 TLC 枚举所有交错。
- 时间用抽象常量（不建模真实毫秒），只保留"过期/未过期"、"sweep 是否发生"等离散事件。
- 模型常量：`Nodes=2 / Workers=2 / MaxRetries=2 / MaxCorrections=1`，保证状态空间可穷举。

### 2.3 不变量设计

对每台状态机，把 README/DETAIL/验收文档/测试注释里的"本应成立"写成 TLA+ 谓词，例如：

- `QueuedOwned`：queued 节点必须有 owner（否则永远不会再被调度）。
- `NoStartWhilePaused`：pause 后不得启动新 attempt。
- `RunningLatestPlan`：running 项目必须跑在最新且已批准的计划上，门禁/changeset 一致。
- `DoneProjectSound`：项目 done 时所有叶子 done、无待合并、所有验收锁与工作区一致。
- `TwoWriterPreserved`：非隔离模式下两个 worker 不能都 done 但只剩一个的内容。
- `AppliedNotStranded`：merge 已写主工作区后不得以 failed/skipped 收场。
- `NoPartialLeft`：apply 失败/崩溃后树不得停在半应用状态。
- `SingleDecisionUse`：一个审批决策只能被消费一次。

另外 8 个 `PASS` 配置是该边界内的**有界模型证明**（如 done 必须来自 checks 或人工放行、调度容量上界、至多一个 awaiting 门禁），用于确认模型不是"什么都报错"。

---

## 3. TLC 结果总览

**24 个配置：16 VIOLATED / 8 PASS**（明细与完整轨迹见 `formal/report/TLC-RESULTS.md`）。

| 模型 | 配置 | 不变量 | 结果 | 状态数 | 关键含义 |
| --- | --- | --- | --- | ---: | --- |
| NodeLifecycle | Node_OwnedNoCrash | QueuedOwned | VIOLATED | 90 | 计划重提/项目状态切换后，已排队节点永不再派发 |
| NodeLifecycle | Node_Owned | QueuedOwned | VIOLATED | 33 | 崩溃恢复不回收 queued 节点 |
| NodeLifecycle | Node_Pause | NoStartWhilePaused | VIOLATED | 520 | pause 落在 project 读取与 attempt start 之间，attempt 照常启动 |
| NodeLifecycle | Node_Approved | OnlyApprovedActive | VIOLATED | 26 | 计划重提清空 approved，但节点仍 queued/在跑 |
| NodeLifecycle | Node_Checks | DoneNeedsChecks | PASS | 21,305,250 | done ⇒ checks 通过或显式人工放行 |
| NodeLifecycle | Node_Capacity | CapacityBound | PASS | 21,305,250 | 调度占用 ≤ Workers |
| PlanApproval | Plan_RunningLatest | RunningLatestPlan | VIOLATED | 128 | 旧版本审批把项目置 running，planVersion 已更新 |
| PlanApproval | Plan_RunningCS | RunningHasAppliedChangeset | VIOLATED | 134 | 最新 changeset 仍 pending，项目已 running |
| PlanApproval | Plan_PlanningClean | PlanningClean | VIOLATED | 187 | approve/reject 交错：planning 但旧门禁 done |
| PlanApproval | Plan_ApprovedBound | ApprovedBound | VIOLATED | 185 | running+approvedV，但同版本 changeset 已 rejected |
| PlanApproval | Plan_SingleGate | SinglePendingGate | PASS | 283 | 至多一个 awaiting 门禁 |
| MergeQueue | Merge_TwoWriter | TwoWriterPreserved | VIOLATED | 771 | 非隔离两 writer 都 done，共享文件只留后写者内容 |
| MergeQueue | Merge_DoneProject | DoneProjectSound | VIOLATED | 1,555 | 质量门禁在丢失更新后仍判项目 done |
| MergeQueue | Merge_Stranded | AppliedNotStranded | VIOLATED | 1,349 | merge 已写盘后 crash/stop → failed/skipped，改动无记录 |
| MergeQueue | Merge_DoneLocked | DoneLocked | VIOLATED | 182 | done 后外部/并发写使验收锁失效（5s sweep 窗口） |
| MergeQueue | Merge_AppliedCommitted | AppliedCommitted | VIOLATED | 224 | merge applied 后工作区被改写，锁不一致 |
| MergeQueue | Merge_DirectWrite | DirectWritePreserved | VIOLATED | 150 | 非隔离写入在 done 前被覆盖，仍按 done 记录 |
| MergeQueue | Merge_TypeOK | TypeOK | PASS | 33,516 | 类型不变式 |
| ChangesetApply | CS_NoPartial | NoPartialLeft | VIOLATED | 129 | apply 写一半后 crash/并发改树，无回滚 |
| ChangesetApply | CS_SingleUse | SingleDecisionUse | VIOLATED | 369 | 同一 decision 被两个 apply 并发消费 |
| ChangesetApply | CS_AppliedAtTarget | AppliedAtTarget | PASS | 3,457 | applied 版本不落后于目标 |
| ChangesetApply | CS_TypeOK | TypeOK | PASS | 3,457 | 类型不变式 |

> `PASS` 为 62-bit fingerprint 下的完整可达图搜索（=有界证明）；`VIOLATED` 为最短反例（深度 6–10 步）。

---

## 4. 10 条被 TLC 验证的漏洞（归并后）

### TLA-01 [S1] queued 节点永久滞留（无 owner 补偿）

- 反例（Node_OwnedNoCrash，8 步）：`SubmitPlan → ApprovePlan → StartEngine → Schedule(n1) → SubmitRevision → RunReadProject(n1) → RunNotRunning(n1)`，状态：`n1=queued`、`pstatus=awaiting`、`dispatching={}`。
- 代码对应：`controller.tickNow` 只派发本 tick 的 applied（`controller.js:149-154`）；`attempt.run` 在 project-not-running 时直接返回（`attempt.js` run 开头），节点留在 queued；scheduler 候选只收 `ready|stale`（`scheduler.js:166`）；recovery/stop 只收 `running|verifying`。
- 后果：节点永远不跑、永久占 `active` 容量；resume 也不会恢复。分析员用真实模块探针复现过（`engine-e2e.test.js:254-269` 的预算用例把 t1 留在 queued 但未断言）。

### TLA-02 [S2] pause 后在途 runNode 仍启动新 attempt

- 反例（Node_Pause，10 步）：`Schedule(n1) → RunReadProject(n1) → PauseProject → ReserveOk(n1) → RunStart(n1)`，`startedWhilePaused[n1]=TRUE`。
- 代码对应：`host-engine.js runNode` 在 reserve 前 `store.getProject` 拿快照并传给 `executor.run`；`attempt.run` 用闭包里的旧 `project` 判断 `status==='running'`；`controller.pause` 只停 timer、不 abort 在途。
- 后果：暂停不是"停止新执行"的硬边界；对外可表现为暂停后仍有新 turn/费用产生。

### TLA-03 [S1] 计划重提把在跑/排队节点留在旧执行态

- 反例（Node_Approved，7 步）：running 项目下 `Schedule(n1) → SubmitRevision`，得到 `n1=queued`、`approved=0`、`pstatus=awaiting`。
- 代码对应：`submitPlan` 无项目状态守卫；写 `status='awaiting-approval'`、`approvedPlanVersion=null`（`plan.js`）；调度闸门立即 `project-not-running`（`scheduler.js`），但已排队节点无人收口。
- 后果：计划修订期间/批准后出现"批准了但节点不动"或"旧树节点在新树批准后仍执行"。

### TLA-04 [S1] 过期计划审批被应用到更新的树

- 反例（Plan_RunningLatest，10 步）：`Submit(v1) → ApproveRead → ApproveHashCheck → Submit(v2) → ApproveDecision → ApproveGate → ApproveChangeset → ApproveProject`，最终 `pstatus=running, planVersion=2, approvedPlanVersion=1`，v2 门禁仍 awaiting。
- 代码对应：`approvePlan` 在开头读 `project.planVersion`、做一次 tree hash 检查；之后所有写入（节点 ready、门禁 done、changeset applied、项目 running）都基于旧快照，无 CAS、无二次校验（`plan.js:557-734`）。
- 后果：未审批的 v2 树被引擎执行（scheduler 只校验 `approvedPlanVersion>0`）；审批绑定名存实亡。

### TLA-05 [S2] approve / reject 并发无互斥

- 反例（Plan_PlanningClean / Plan_ApprovedBound）：`Submit → Submit → ApproveRead → ApproveHashCheck → Reject* → ApproveDecision → RejectProject → ApproveGate` 等交错，得到 `planning` + 旧门禁 `done`，或 `running` + 同版本 changeset `rejected`。
- 后果：门禁、changeset、项目状态、approvals 四方不一致；UI/审计无法解释"谁批的、批的哪版"。

### TLA-06 [S1] 非隔离模式 lost update，质量门禁仍判 done

- 反例（Merge_TwoWriter / Merge_DoneProject）：`ToggleIsolation → Dispatch(n1) → FinishTurn(n1) → DirectDone(n1) → Dispatch(n2) → FinishTurn(n2) → DirectDone(n2) → QualityPass`，两个节点都 done，但共享文件只剩 n2 内容；`DoneProjectSound` 被违反。
- 代码对应：`scheduler.scopesOverlap` 只对非空 `scope` 做串行（空 scope/隔离降级可绕过）；非隔离 worker 直写主工作区；`merge.recordDirect` 无条件 applied；`quality.completionReady` 只看 status+merges（`quality.js:135-160`）。
- 后果：项目"完成"但部分节点成果被静默覆盖；验收锁只记录后写者内容。

### TLA-07 [S1] merge 已写盘后节点被 stop/crash → 改动无记录

- 反例（Merge_Stranded，9 步）：`Dispatch → FinishTurn → Enqueue → BeginMerge → ApplyMerge → CrashDuringMerge/StopNode → FailMerge`，`applied[n1]=TRUE` 但 `node=blocked`、`merge=failed/skipped`、无 lock。
- 代码对应：`merge.processQueued` 中 `isolationService.apply`（写主工作区）与 `store.transition(verifying→done)` 之间可被 stop/崩溃打断；下次 tick 因 node 非 verifying 直接把 merge 置 skipped 并 discard（`merge.js:360-364`）。
- 后果：主工作区已被改，但没有 done/merge/lock/证据能解释这些改动；重试时基线已变，改动可能"消失"或引发假冲突。

### TLA-08 [S2] 验收锁/质量门禁漂移窗口

- 反例（Merge_DoneLocked / Merge_AppliedCommitted）：done 之后发生外部写/并发 merge，`lock[n] ≠ main` 但节点仍 done；sweep 每 5s 才跑，质量门禁可能先看到"全 done"。
- 后果：S5 质量门禁/项目完成徽标在漂移窗口内不可信；done 后 tick 不停、sweep 可把项目 done 下的节点改 stale，但项目不会回退。

### TLA-09 [S1] changeset apply 半应用

- 反例（CS_NoPartial，6 步）：`Preview → Read1 → NoDecision1 → Op1a（写第一个 op）→ Crash1`，树已变但 changeset 仍 draft/pending，无回滚。
- 代码对应：`changeset-service.apply` 顺序写 requirements/nodes/edges/evidence/treeVersion/project，最后才置 applied 并复检 toHash；中途失败/崩溃/并发 ExternalEdit 留下半应用树，且重试会因 baseHash 不匹配永久 `changeset-stale`（`changeset-service.js:373-721`）。
- 后果：权威树进入"没有任何 changeset 能描述"的状态；后续 preview/审批全部基于被污染基线。

### TLA-10 [S1] 同一审批决策被两个 apply 并发消费

- 反例（CS_SingleUse，8 步）：`Preview → RequestApproval → IssueDecision → Read1 → Read2 → Consume1 → Consume2`，`consumedCount=2`。
- 代码对应：`apply` 的 `getDecision(active) → verifyDecision → consumeDecision → putDecision` 跨多个 await；两个 handler 都基于 active 快照，单次消费/防重放失效（`changeset-service.js` + `decision.js`）。
- 后果：同一审批可被用于两次 apply（重复变更），审计上只有一条 consumed 记录。

---

## 5. 其余漏洞（静态 + 真机探针）

139 条完整目录见 `formal/VULNERABILITIES.md`，六份分析文档 §5 有逐条代码位置/前置/轨迹/后果。除上述 10 条外的代表性问题：

- **S1**：HTTP `/node` 可直接把节点写成 `done/running` 并伪造 `version`（E-01）；计划提交/审批非原子 saga（E-02）；删除项目与在途写竞态产生孤儿行/永久 open attempt（E-03）；运行中重提交把 done/running 节点重置为 draft（BUG-ENG-01/PLAN-07）；不同变更集双生产者写 `planVersion/tree_versions`（V-03）；merge queued 在重启时被 skip 且丢弃隔离副本（V2）。
- **S2**：`late=true` 被当成功（旧 attempt 可假 done）；governor 预算/熔断读改写丢更新；awaiting-human 无出口；claim 无 turn 代际；deleted 锁哈希与 sweep 的 missing 永不相等（含删除的 done 节点必被误判漂移、无限重验）；deferred 失效永不补做；审批人身份伪造成 human；`orch_change decide` 把 agent 写成人审；隔离 prepare 先 copy 后 baseline；processQueued 不入 serialize；危险命令扫描晚于写盘；等等。
- **S3/S4**：通知淘汰 pending、effect 状态可回退、controller 命令无互斥、死状态/死事件、删除不级联、审计/订阅旁路、>8MB/symlink 哈希语义、glob `**/` 不匹配零层等。

---

## 6. 根因（跨子系统）

1. **事务边界缺失**：store 的写队列 = 单写原子；业务流程 = 多写 saga。所有"check then act"都只在这个单写粒度上安全。
2. **状态所有权不唯一**：`node.status` 有 4+ 类写者、`project.status` 有 6 类写者；`putNode`/`putMerge`/`putDecision` 无 expectedVersion，只有 `transition` 有 partial CAS（且 version 键失效）。
3. **队列/租约语义不闭环**：queued、merge queued、changeset draft/pending、effect started 都是"等待推进"的隐含状态，但没有 owner/lease/补偿动作；崩溃恢复只覆盖 attempt。
4. **审批/证据绑定"只写不验"**：subjectHash/contentHash/treeVersion.approval/checksHash 都记录了，但执行前不强制复核；scheduler 只看 `approvedPlanVersion>0`。
5. **配置/模式双路径**：isolateWorktrees、mergeQueue、qualityGate 都是 opt-in，代码里同时存在隔离/非隔离、立即合并/队列合并、门禁/无门禁三套路径；运行时切换配置会混用两套假设。

---

## 7. 修复路线图（按 ROI）

1. **P0 止血**：封死非迁移表的节点/项目写入（`putNode` 内部强制走迁移或加 expectedVersion）；queued 补偿（dispatch 失败回 ready + recovery 对账 queued）；计划/变更集审批写入加 CAS（`planVersion`/treeHash/status 三元组）；merge 写盘 + done + lock 做成不可中断状态机（先 journal 再写，或写盘后必须可恢复重放）；apply 加单飞 + journal/回滚；decision 消费改为 compare-and-set。
2. **P1 状态一致**：project.status 统一 CAS；merge queue 进入项目 serialize 队列；done/evidence/lock 顺序化；deferred 失效补做；qmerge/queued 恢复补偿；隔离默认开启 + 非隔离路径至少 scope 串行与 out-of-scope 阻断前移。
3. **P2 观测与资源**：`>8MB`/symlink 哈希统一、invalidate 快照竞态、异常队列上限执行、通知/effect TTL、删除级联与孤儿行巡检。
4. **P3 测试与文档**：为 17 台状态机补并发/崩溃测试（当前 85 个测试几乎全是单线程顺序场景）；清理 8 个无生产者事件与 2 个无出口状态；把 `state.js` 迁移表与真实写入口对齐（或强制所有写入经 transition）。

---

## 8. 复现

```sh
cd formal
./run-tlc.sh                 # 24 个 TLC 配置，约 3-5 分钟
cat report/TLC-RESULTS.md    # 结果表 + 每个反例的动作序列
# 单点复跑：
cd tla && java -cp ../tools/tla2tools.jar tlc2.TLC -config Plan_RunningLatest.cfg PlanApproval.tla
```

分析员的源码探针（真实模块、/tmp 脚本）见各分析文档附录；未写入仓库。

---

## 9. 边界与后续

- TLC 常量（2 节点/2 worker/2 重试）只能证明**有界反例存在**；`PASS` 只说明该边界内未违反，不是全参数证明。
- 模型按"单进程 + store 单写原子"抽象；多实例部署、真实网络/子代理时序、token 计量精度未建模。
- 未对以下做 TLA+ 建模（静态/探针已覆盖）：sessions 并发创建、notification 限速、plan-approver 子代理生命周期、blind-review、audit 哈希链、文件系统 symlink/大文件哈希。
- 建议后续：把 P0 修复写回模型，重跑同一组 cfg 验证不变量从 VIOLATED 变 PASS；对 fix 后的 merge/apply 增加 crash-injection 测试。

---

## 附录：证据索引

- 状态机全景：`formal/STATE-MACHINES.md`
- 漏洞总目录：`formal/VULNERABILITIES.md`
- TLC 汇总：`formal/report/TLC-RESULTS.md`；原始日志：`formal/report/tlc-logs/`
- 子系统分析：`formal/analysis/01-node-engine.md`、`02-plan-approval.md`、`03-changeset-evidence.md`、`04-merge-isolation.md`、`05-entrypoints-store.md`、`06-test-derived.md`
- TLA+ 规范：`formal/tla/{NodeLifecycle,PlanApproval,MergeQueue,ChangesetApply}.tla`；配置：同目录 `*.cfg`
