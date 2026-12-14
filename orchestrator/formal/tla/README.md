# TLA+ 形式化模型

| 文件 | 覆盖的真实子系统 | 关键不变式/反例 |
| --- | --- | --- |
| `NodeLifecycle.tla` | node 11 态 + attempt/retry + controller + scheduler + recovery + budget | QueuedOwned、NoStartWhilePaused、OnlyApprovedActive、DoneNeedsChecks、CapacityBound |
| `PlanApproval.tla` | plan submit / approve / reject saga | RunningLatestPlan、RunningHasAppliedChangeset、PlanningClean、ApprovedBound、SinglePendingGate |
| `MergeQueue.tla` | S4 合并队列 + 隔离 + 验收锁 + 漂移 + 质量门禁 | DoneLocked、AppliedCommitted、DoneProjectSound、DirectWritePreserved、TwoWriterPreserved、AppliedNotStranded |
| `ChangesetApply.tla` | S1/S2 changeset apply + decision 消费 | NoPartialLeft、SingleDecisionUse、AppliedAtTarget |

运行：`cd formal && ./run-tlc.sh`。结果表见 `formal/report/TLC-RESULTS.md`，原始日志在 `formal/report/tlc-logs/`。

建模口径：JS 的每个 `await` 边界 = 一个 TLA+ action 边界；store 单次写是原子的，但「读→校验→多写」会被拆成多个 action，让 TLC 穷举所有交错。常量 `Nodes=2 / Workers=2 / MaxRetries=2`。PASS 只代表有界模型内未违反。
