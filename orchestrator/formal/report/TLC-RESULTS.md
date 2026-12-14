# TLC 穷举结果（自动汇总）

运行环境：Temurin JDK 24 + tla2tools.jar（TLC 2026.12.03.193208）。原始日志见同目录 `tlc-logs/`。

| 模型 | 配置文件 | 不变量 | 结果 | 可达状态数 | 轨迹深度 | 含义 |
| --- | --- | --- | --- | ---: | ---: | --- |
| NodeLifecycle | Node_Owned.cfg | QueuedOwned | **VIOLATED** | 33 | 7 | queued 节点失去 owner（崩溃恢复不回收 queued） |
| NodeLifecycle | Node_OwnedNoCrash.cfg | QueuedOwned | **VIOLATED** | 90 | 8 | 项目状态切换（计划重提）导致已排队节点永不再派发 |
| NodeLifecycle | Node_Pause.cfg | NoStartWhilePaused | **VIOLATED** | 520 | 10 | pause 后在途 runNode 仍启动新 attempt（stale project 视图） |
| NodeLifecycle | Node_Approved.cfg | OnlyApprovedActive | **VIOLATED** | 26 | 7 | 计划重提清空 approvedPlanVersion，但节点仍 queued/在跑 |
| NodeLifecycle | Node_Checks.cfg | (all invariants) | **PASS** | 21,305,250 | 80 | done 必须来自 checks 或显式人工放行（模型证明） |
| NodeLifecycle | Node_Capacity.cfg | (all invariants) | **PASS** | 21,305,250 | 80 | 调度占用容量 <= Workers（模型证明） |
| NodeLifecycle | Node_TypeOK.cfg | (all invariants) | **PASS** | 21,305,250 | 80 | 类型不变式（模型证明） |
| PlanApproval | Plan_RunningLatest.cfg | RunningLatestPlan | **VIOLATED** | 128 | 10 | 审批 v1 期间提交 v2：v1 审批仍把项目置 running，approvedPlanVersion=1 < planVersion=2 |
| PlanApproval | Plan_RunningCS.cfg | RunningHasAppliedChangeset | **VIOLATED** | 134 | 11 | 最新版本的 changeset 仍 pending，项目已 running |
| PlanApproval | Plan_PlanningClean.cfg | PlanningClean | **VIOLATED** | 187 | 12 | approve 与 reject 交错：项目回落 planning，但旧版本门禁仍被写成 done |
| PlanApproval | Plan_ApprovedBound.cfg | ApprovedBound | **VIOLATED** | 185 | 12 | approve 写 running + approvedV，但同版本 changeset 已被 reject 覆盖为 rejected |
| PlanApproval | Plan_SingleGate.cfg | (all invariants) | **PASS** | 283 | 14 | 同一时刻至多一个 awaiting 门禁（模型证明） |
| PlanApproval | Plan_TypeOK.cfg | (all invariants) | **PASS** | 283 | 14 | 类型不变式（模型证明） |
| MergeQueue | Merge_DoneLocked.cfg | DoneLocked | **VIOLATED** | 182 | 6 | done 后外部/并发写使验收锁与工作区哈希不一致（5s sweep 窗口内质量门禁可看到） |
| MergeQueue | Merge_AppliedCommitted.cfg | AppliedCommitted | **VIOLATED** | 224 | 7 | merge applied 后工作区被改写，node done 但 lock != main |
| MergeQueue | Merge_DoneProject.cfg | DoneProjectSound | **VIOLATED** | 1,555 | 9 | 两个非隔离 writer 覆盖同一文件，两个都 done 后 QualityPass 使项目 done 但丢失一个节点成果 |
| MergeQueue | Merge_DirectWrite.cfg | DirectWritePreserved | **VIOLATED** | 150 | 6 | 非隔离 worker 写入在 done 前被外部写覆盖，仍按 done 记录 |
| MergeQueue | Merge_TwoWriter.cfg | TwoWriterPreserved | **VIOLATED** | 771 | 8 | 两个非隔离 writer 都 done，但共享文件只保留后写者内容 |
| MergeQueue | Merge_Stranded.cfg | AppliedNotStranded | **VIOLATED** | 1,349 | 9 | merge 已写主工作区后 crash/stop：node blocked、merge failed/skipped，已落地改动无记录无锁 |
| MergeQueue | Merge_TypeOK.cfg | (all invariants) | **PASS** | 33,516 | 23 | 类型不变式（模型证明） |
| ChangesetApply | CS_NoPartial.cfg | NoPartialLeft | **VIOLATED** | 129 | 6 | apply 在写 op 后 crash/并发改树：返回 hash mismatch，树半应用且无回滚 |
| ChangesetApply | CS_SingleUse.cfg | SingleDecisionUse | **VIOLATED** | 369 | 8 | 两个 apply 并发读到同一 active decision，各自 consume 一次（单次消费失效） |
| ChangesetApply | CS_AppliedAtTarget.cfg | (all invariants) | **PASS** | 3,457 | 21 | applied changeset 的 treeRev >= 目标版本（模型证明） |
| ChangesetApply | CS_TypeOK.cfg | (all invariants) | **PASS** | 3,457 | 21 | 类型不变式（模型证明） |

> `VIOLATED` = TLC 找到违反该不变量的最短可达轨迹（存在逻辑漏洞或设计缺陷）；`PASS` = 在给定常量边界内穷举完整个可达状态空间、未发现违反（有界模型证明，不等于全参数证明）。

## Node_Owned（S1 活性/补偿）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. SubmitPlan
3. ApprovePlan
4. StartEngine
5. Schedule(n1)
6. Crash
```

完整状态轨迹与变量快照：`tlc-logs/Node_Owned.log`。

## Node_OwnedNoCrash（S1 活性/补偿）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. SubmitPlan
3. ApprovePlan
4. StartEngine
5. Schedule(n1)
6. SubmitRevision
7. RunReadProject(n1)
8. RunNotRunning(n1)
```

完整状态轨迹与变量快照：`tlc-logs/Node_OwnedNoCrash.log`。

## Node_Pause（S2 暂停语义）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. SubmitPlan
3. ApprovePlan
4. StartEngine
5. Schedule(n1)
6. RunReadProject(n1)
7. PauseProject
8. ReserveOk(n1)
9. RunStart(n1)
```

完整状态轨迹与变量快照：`tlc-logs/Node_Pause.log`。

## Node_Approved（S1 计划门禁）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. SubmitPlan
3. ApprovePlan
4. StartEngine
5. Schedule(n1)
6. SubmitRevision
```

完整状态轨迹与变量快照：`tlc-logs/Node_Approved.log`。

## Plan_RunningLatest（S1 审批绑定）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. Submit
3. ApproveRead
4. ApproveHashCheck
5. Submit
6. ApproveDecision
7. ApproveGate
8. ApproveChangeset
9. ApproveProject
```

完整状态轨迹与变量快照：`tlc-logs/Plan_RunningLatest.log`。

## Plan_RunningCS（S1 审批绑定）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. Submit
3. ApproveRead
4. ApproveHashCheck
5. Submit
6. ApproveDecision
7. ApproveGate
8. ApproveChangeset
9. ApproveProject
```

完整状态轨迹与变量快照：`tlc-logs/Plan_RunningCS.log`。

## Plan_PlanningClean（S2 状态一致性）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. Submit
3. Submit
4. ApproveRead
5. ApproveHashCheck
6. RejectRead
7. RejectDecision
8. RejectGate
9. RejectChangeset
10. ApproveDecision
11. RejectProject
12. ApproveGate
```

完整状态轨迹与变量快照：`tlc-logs/Plan_PlanningClean.log`。

## Plan_ApprovedBound（S2 状态一致性）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. Submit
3. ApproveRead
4. ApproveHashCheck
5. ApproveDecision
6. ApproveGate
7. ApproveChangeset
8. RejectRead
9. ApproveProject
10. RejectDecision
11. RejectGate
```

完整状态轨迹与变量快照：`tlc-logs/Plan_ApprovedBound.log`。

## Merge_DoneLocked（S2 证据/锁）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. ToggleIsolation
3. Dispatch("n1")
4. FinishTurn("n1")
5. DirectDone("n1")
6. ExternalWrite
```

完整状态轨迹与变量快照：`tlc-logs/Merge_DoneLocked.log`。

## Merge_AppliedCommitted（S2 证据/锁）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. ToggleMergeQueue
3. Dispatch("n1")
4. FinishTurn("n1")
5. IsoApplyDone("n1")
6. ExternalWrite
```

完整状态轨迹与变量快照：`tlc-logs/Merge_AppliedCommitted.log`。

## Merge_DoneProject（S1 合并/质量）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. ToggleIsolation
3. Dispatch("n1")
4. FinishTurn("n1")
5. DirectDone("n1")
6. Dispatch("n2")
7. FinishTurn("n2")
8. DirectDone("n2")
9. QualityPass
```

完整状态轨迹与变量快照：`tlc-logs/Merge_DoneProject.log`。

## Merge_DirectWrite（S2 合并）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. ToggleIsolation
3. Dispatch("n1")
4. FinishTurn("n1")
5. ExternalWrite
6. DirectDone("n1")
```

完整状态轨迹与变量快照：`tlc-logs/Merge_DirectWrite.log`。

## Merge_TwoWriter（S1 lost update）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. ToggleIsolation
3. Dispatch("n1")
4. FinishTurn("n1")
5. DirectDone("n1")
6. Dispatch("n2")
7. FinishTurn("n2")
8. DirectDone("n2")
```

完整状态轨迹与变量快照：`tlc-logs/Merge_TwoWriter.log`。

## Merge_Stranded（S1 合并/崩溃）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. Dispatch("n1")
3. FinishTurn("n1")
4. Enqueue("n1")
5. BeginMerge("n1")
6. ApplyMerge("n1")
7. CrashDuringMerge("n1")
8. FailMerge("n1")
```

完整状态轨迹与变量快照：`tlc-logs/Merge_Stranded.log`。

## CS_NoPartial（S1 原子性）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. Preview
3. Read1
4. NoDecision1
5. Op1a
6. Crash1
```

完整状态轨迹与变量快照：`tlc-logs/CS_NoPartial.log`。

## CS_SingleUse（S1 审批单次消费）

反例轨迹（每个动作是一次真实代码可交错点）：

```
1. Initial predicate
2. Preview
3. RequestApproval
4. IssueDecision
5. Read1
6. Read2
7. Consume1
8. Consume2
```

完整状态轨迹与变量快照：`tlc-logs/CS_SingleUse.log`。

## 复跑方式

```sh
cd formal && ./run-tlc.sh
```
