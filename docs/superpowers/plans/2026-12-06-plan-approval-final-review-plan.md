# 计划审批 v2 实施计划：分片审批 + 强制终审 + 人工最终卡点

- 依据：../specs/2026-12-06-plan-approval-final-review-design.md
- 目标：所有计划的自动路径统一走「审批（可分片）→ 终审」；审批员不可用 / critical 等无法自动放行的 escalate 时，人工最终批准直接生效，不再终审。
- 兼容：旧 sys:plan-final-review-vN 只在启动清理时读取；旧的 planApprovals/决策不改。
- 状态：已实施（2026-12-06）。全部 host 侧行为 + 分片/终审/人工最终裁决/重试/状态文案已落地；`npm test` 759/759 通过。

## 全局约束

- 所有计划（不区分普通/高风险）自动路径都必须终审；人工最终裁决是唯一跳过终审的路径。
- 子审批节点是真实节点：sys:plan-approval-vN-sub-K，父节点是顶层审批节点，system=true。
- 顶层审批节点与终审节点是兄弟（parentId=root）。
- 终审节点全局一个：sys:plan-final-review，跨版本复用。
- 自动审批/自动终审仍是同步调用；人工异常路径的直接落库是同步的。
- 人工最终批准：写 human 决策（required 1）、changeset applied、树版本 approval、节点 ready、项目 running；不派终审。
- 策略硬 reject 自动驳回，无人工 override。

## 任务

### Task 1：领域状态 + 图校验 + 启动修复

文件：
- src/host/domain.js：PROJECT_STATUSES 加 awaiting-final-review；validateGraph 允许 parent.system && parent.kind==='gate' 挂 child.system 子节点。
- index.js：启动扫描 sys:plan-approval-v*-sub-* running → blocked；sys:plan-final-review running → blocked；旧 sys:plan-final-review-v* running → blocked。
- 测试：domain/graph 覆盖 system gate 子节点允许、普通 gate 子节点拒绝。

验收：node --test test/domain*.test.js test/engine-governance.test.js 通过；启动修复幂等。

### Task 2：plan 服务拆分（pass / final / human final / return）

文件：src/host/plan.js
- 常量 PLAN_FINAL_REVIEW_ID='sys:plan-final-review'；保留旧前缀用于清理。
- passApproval({projectId, expectedVersion, note, approverSessionId})：策略 approve / riskOnly high → 顶层审批节点 done + 项目 awaiting-final-review；escalate 其它 → needs-human；reject → policy-reject；不写决策/不 apply。
- approvePlanFinal({projectId, expectedVersion, note, by, approverSessionId, finalReviewSessionId})：人工最终裁决落库（human 决策 required 1、changeset applied、树版本 approval、ready、running、planApprovals）；不派终审。stage-1 人工批准时若有旧终审节点 → cancelled；stage-2 人工终审时 → done。
- finalizeApproval({projectId, expectedVersion, approverSessionId, finalReviewSessionId, note})：自动终审通过落库；两票决策 required 2、approvals 两名不同会话；changeset/tree/ready/running/planApprovals。
- rejectPlan 保留：审批阶段驳回（planning + gate cancelled + changeset rejected）。
- returnForRevision：终审驳回（planning + changeset rejected + 终审节点 blocked，保留审批节点 done）。
- beginFinalReview：guard awaiting-final-review + 审批节点 done；创建/复用 sys:plan-final-review running，绑定会话/targetNodeId。
- finishFinalReview：unavailable → blocked；自动通过 → finalizeApproval + 节点 done；人工通过 → approvePlanFinal + 节点 done；驳回 → returnForRevision + 节点 blocked。
- submitPlan：取消旧审批节点及其子节点；重置终审节点为 awaiting-human；上一版 pending changeset → superseded。
- 保留 approvePlan 兼容别名（human → approvePlanFinal；agent → passApproval），避免外部调用点断裂。

验收：plan 服务单测覆盖 pass/final/human/return；决策票数/状态迁移/变更集/tree approval 正确。

### Task 3：plan-approver 两阶段编排（先不分片）

文件：src/host/plan-approver.js
- spawnReviewer 改成接收 promptText，保留超时/重试/解析/onSpawn。
- reviewPlan：单审批员 → passApproval → 终审节点 → 终审员 → finishFinalReview。
- 策略 needs-human / 不可用：写 lastFail、清 inflight、返回失败；不自动驳回、不派终审。
- 策略 reject：rejectPlan 自动驳回。
- 单飞 + statusOf 扩展（stage/needsHuman）。
- retryFinalReview。

验收：审批员集成测试（mock subagents）覆盖自动通过、终审驳回、needs-human、不可用。

### Task 4：分片审批 + 串行汇总

文件：src/host/plan.js（子节点 helper）、src/host/plan-approver.js、src/host/plan-prompt.js
- 分片判定 partitionApprovalChunks(leaves)：阈值 24、chunk 20、最多 6。
- 顶层审批节点下创建/复用子节点；并行 spawn 分片审批员；绑定 chat；写 done/blocked。
- 所有分片结束后跑顶层审批员（mode=lead），prompt 带分片结论；任一分片驳回 → 最终驳回。
- prompt 增加 mode: single/chunk/lead/final。
- retryApproval 复用同一批子节点。

验收：分片切分单测；大计划集成测试断并行/汇总/驳回；prompt 单测。

### Task 5：routes + state + 客户端

文件：src/host/routes.js、src/client/100-panel.js、src/client/120-hub.js、src/shared/*
- approve-plan/reject-plan 只在 needs-human/不可用异常态可用（否则 409 auto-approval-in-progress）；批准调 approvePlanFinal，直接 running。
- approve-final-review/reject-final-review：仅 awaiting-final-review + 终审节点 blocked/awaiting-human；调 finishFinalReview({by:'user'})。
- retry-approval/retry-final-review。
- state.approval 暴露 stage/chunks/finalReview/needsHuman。
- 项目状态 awaiting-final-review 文案/筛选/hub 标签。
- 面板：正常自动态只读；异常态显示批准/驳回；终审节点异常态显示批准终审/驳回终审。

验收：routes 测试；client 渲染/文案检查。

### Task 6：测试、文档、验证

- 更新 test/plan.test.js、test/plan-two-agent.test.js、test/plan-approver.test.js、test/plan-changeset.test.js、test/plan-prompt.test.js。
- 新增分片/终审循环/人工最终裁决/启动恢复测试。
- README「计划与审批」、DETAIL 模块表。
- 跑 node --test 相关文件；必要时跑全量 npm test。

## 验证命令

    cd orchestrator
    node --test test/plan.test.js test/plan-two-agent.test.js test/plan-approver.test.js test/plan-changeset.test.js test/plan-prompt.test.js test/domain*.test.js
    npm test
