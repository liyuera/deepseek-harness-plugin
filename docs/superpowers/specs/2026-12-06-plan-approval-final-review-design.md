# 计划审批：分片审批 + 强制终审（自动路径全量终审；人工只在最终卡点介入）

- 日期：2026-12-06
- 状态：已批准并实现（v3，2026-12-06；实现于 `orchestrator`，`npm test` 759/759 通过）
- 影响仓库：`deepseek-harness-plugin/orchestrator`
- 关联：`README.md`「计划与审批」、`src/host/plan.js`、`src/host/plan-approver.js`、`src/host/plan-prompt.js`

## 0. 决策摘要

owner 已拍板：

1. **所有计划一视同仁，自动路径全部都要终审**。不区分「普通计划 / 高风险计划」来决定是否终审；风险只影响策略判定，不影响审批阶段与终审阶段的结构。
2. 分片审批采用**串行汇总**：分片先并行审完，再把分片结论交给审批节点做汇总判断。
3. 正常路径**全自动、无人值守**；人工只在**最终卡点**介入：
   - 审批员不可用（分片/顶层/终审重试后仍失败）；
   - critical / 其它不能被自动放行的 escalate。
4. **人工介入即最终裁决**：人工批准后直接写决策、应用计划、项目 `running`，**不再派终审**；人工驳回直接回 `planning`。人工介入一定发生在其它自动审批已经跑完或无法继续之后，是最后一关。
5. 策略硬拒绝（`reject`）仍自动驳回，不提供人工 override。

## 1. 背景（现状）

当前实现（P6-17/P6-19）：

- 每版计划一个系统门禁 `sys:plan-approval-v<N>`（`awaiting-human`），由计划审批员子代理自动审。
- 只有「策略唯一软失败是 P-08 且风险 high」时，才在审批员通过后派出第二名独立审批员，并把 `sys:plan-final-review-v<N>` 落成审批门的兄弟门禁；两人都通过才真正 `approvePlan`。
- 终审门禁按版本建；终审驳回只把节点置 `blocked`，调用方转人工，计划不会被打回 `planning`。
- 人工可以在审批门禁上直接批准/驳回；人工批准会绕过双人复核直接生效。
- 审批 prompt 对节点表有 14000 字符预算，超出时只列前 200/60/24 个叶子；大计划必然有节点没被看到。

## 2. 目标与非目标

### 目标

1. 审批节点可以因为内容多而派发多个**真实子审批节点**并行审；子审批节点在画布上可见、可点开、各自有会话与结论。
2. 审批节点汇总子审批结论后再给出「审批通过 / 驳回」；**所有分片通过且审批节点通过**才算审批通过。
3. 自动路径下，审批通过后派发**唯一一个**终审节点；终审通过计划才生效；所有计划都走这一步。
4. 审批驳回或终审驳回都把计划打回 `planning`；规划代理改完重新提交后，重新走审批 → 终审，循环到终审通过。
5. 顶层审批节点与终审节点是兄弟（都挂在根下）；终审节点跨版本复用，多个审批节点（v1、v2、…）对应同一个终审节点。
6. 正常路径全自动；人工只在「策略需要人 / 审批员不可用」两类最终卡点介入，人工批准直接生效，不再补终审。

### 非目标

- 不改计划内普通 `gate` / `human` 节点的语义（它们是计划执行期节点，不是计划审批门禁）。
- 不改变更集审批、提议审批、盲评等其它审批面。
- 不引入新的模型/子代理 provider；复用现有 `orchestrator-reviewer` preset 与 `plan-approver` 服务。
- 不在本期把**自动审批主流程**改成异步后台任务；自动审批/自动终审仍在 `orch_plan` 调用内同步完成（见 §14 风险）。

## 3. 术语与节点模型

```
root
├─ … 计划节点
├─ sys:plan-approval-v1              ← 顶层审批节点（每版一个，与终审兄弟）
│   ├─ sys:plan-approval-v1-sub-1    ← 子审批节点（内容多时才创建）
│   ├─ sys:plan-approval-v1-sub-2
│   └─ …
├─ sys:plan-approval-v2              ← 下一版计划（v1 驳回/终审驳回后重交）
└─ sys:plan-final-review             ← 终审节点（全局一个，跨版本复用，与顶层审批节点兄弟）
```

- **顶层审批节点**：`sys:plan-approval-v<N>`，`kind:'gate'`、`system:true`、`parentId=root`。负责审批阶段与汇总。
- **子审批节点**：`sys:plan-approval-v<N>-sub-<K>`，`kind:'gate'`、`system:true`、`parentId=顶层审批节点`。只在分片时创建；一个分片一个会话。
- **终审节点**：`sys:plan-final-review`，`kind:'gate'`、`system:true`、`parentId=root`。全局一个；`targetNodeId` 指向当前版本的顶层审批节点。
- 这些节点都是系统节点：不参与计划校验、不进调度队列、不计入叶子进度。

## 4. 端到端流程

```
orch_plan 提交
  → 校验落库 → 项目 awaiting-approval，创建 sys:plan-approval-vN
  → 审批阶段（自动）
       ├─ 内容超预算：创建子审批节点，分片并行审
       ├─ 分片结论汇总给顶层审批节点，顶层审批员做汇总判断
       └─ 通过 / 驳回 / 需要人 / 不可用
  → 通过：审批节点 done，项目 awaiting-final-review
       → 创建/复用 sys:plan-final-review，置 running，派终审审批员
       → 终审通过：计划落库生效（决策、变更集 applied、节点 ready、项目 running）
       → 终审驳回：项目 planning、变更集 rejected、终审节点 blocked + 理由；等重新提交
       → 终审不可用：项目 awaiting-final-review、终审节点 blocked；人工最终裁决
  → 驳回：项目 planning，审批节点 cancelled + lastFail；等规划代理重新提交
  → 需要人（critical / 其它 escalate）：审批节点 awaiting-human + lastFail；人工最终裁决
  → 不可用：对应节点 awaiting-human/blocked + lastFail；人工最终裁决或重试
  → 人工批准：直接写决策、changeset applied、ready、项目 running（不再终审）
  → 人工驳回：项目 planning
```

关键顺序不变量：

- `sys:plan-final-review` 只有在**当前版本的审批节点 done** 之后才会置 `running` 并派审批员。
- 审批没通过（任何分片驳回或顶层审批驳回）时，终审节点绝不派发。
- 自动路径下，项目 `running` 之前终审节点必须 `done`。
- **人工最终裁决例外**：人工批准直接 `running`，不要求终审节点 done；人工介入是最后一关，跳过剩余自动阶段。

## 5. 审批阶段

### 5.1 分片判定

- 叶子口径与审批 prompt 一致：非 system、且不是任何节点父级的节点。
- 预算口径：叶子数 > `APPROVAL_SPLIT_THRESHOLD`（默认 24），或审批 prompt 渲染后超过 `APPROVAL_PROMPT_MAX_CHARS`（14000）时，需要分片。
- 分片数：`chunks = min(MAX_CHUNKS=6, ceil(leaves / 20))`；`chunkSize = ceil(leaves / chunks)`。叶子 ≤ 24 时不分片。
- 分片顺序：按 `order`、再按 `id` 稳定排序；同一计划版本重试时分片必须一致（便于复用节点）。

### 5.2 子审批节点

创建时机：审批阶段开始、确定需要分片后，**先写节点再起会话**。

字段：

- `id = sys:plan-approval-v<N>-sub-<K>`（K 从 1 开始）
- `parentId = sys:plan-approval-v<N>`
- `name = 计划审批 v<N> · 分片 <K>/<M>`
- `status = 'running'`
- `system = true`、`kind = 'gate'`、`executor = 'agent'`、`readOnly = true`、`scope = []`、`checks = []`
- `acceptance = ['分片 <K>/<M> 审阅通过']`
- `waitFor = '分片 <K>/<M> 审批中'`
- `chatSessionId/chatParentSessionId/chatSandboxPinned` 绑定该分片审批员会话
- `order = K`
- `intent` 写明本分片覆盖的节点 id 列表（截断）

收尾：

- 通过 → `done`、`waitFor=''`
- 驳回 → `blocked`、`lastFail='分片驳回：<理由>'`
- 不可用/超时/解析失败 → `blocked`、`lastFail='分片审批不可用：<原因>'`，并按 §5.4 重试

### 5.3 执行与汇总

1. 分片审批员**并行**启动；每个只拿到本分片的叶子（不裁剪到 24 条），prompt 注明「这是第 K/M 片，只审这些节点的粒度、验收、写范围；需求覆盖与全局风险由汇总审批判断」。
2. 所有分片结束后，**顶层审批员**启动，拿到：计划摘要、全局数据、分片结论（每片 approved/reason）。它的任务是汇总判断：
   - 任一分片驳回 → 顶层审批员必须驳回；代码同样强制最终结论为驳回。
   - 全部分片通过 → 顶层审批员按全局问题（需求覆盖、首波、风险、跨分片一致性）决定通过/驳回。
   - 不分片时，顶层审批员就是唯一的审批员（与现状单审批员一致）。
3. 最终审批结论：
   - `approved = lead.approved && every(chunk.approved)`
   - 驳回理由 = `lead.reason` + 各驳回分片的 `[分片 K/M] reason`（截断到 2000 字）
4. 顶层审批员会绑定到顶层审批节点的 `chatSessionId`；分片会话分别绑定到子节点。

### 5.4 人工最终裁决与重试

**自动路径正常时不出现人工动作。** 以下两类最终卡点才允许人工批准/驳回，且**人工批准直接生效、不再终审**：

#### A. 策略需要人

- `passApproval` 策略判定为 `escalate` 且不满足自动放行条件（唯一软失败 P-08 high 除外；含 critical、其它软失败）时：
  - 不自动驳回，不派终审；
  - 顶层审批节点保持 `awaiting-human`，`lastFail='策略要求人工审批：<原因>'`；
  - 项目保持 `awaiting-approval`；
  - UI 在该审批节点上提供「批准 / 驳回」。
- 人工批准（最终裁决）：
  - 调 `approvePlanFinal({by:'user', approverSessionId, note})`：写 plan 决策（approver=human，requiredApprovals=1）、changeset applied、树版本 approval、draft→ready、项目 `running`；审批节点 `done`；
  - **不派终审**；若已存在上一轮的终审节点，由路由/服务把它置 `cancelled` 并标注「人工最终批准，未走自动终审」。
- 人工驳回：`rejectPlan({by:'user'})` → planning，审批节点 cancelled。
- 策略硬 `reject` 不走人工：自动驳回。

#### B. 审批员不可用

- 同一个审批员（分片、顶层或终审）超时/启动失败/输出无法解析时，**立即换新会话重试一次**；仍是失败则本次运行中止。
- 审批阶段中止（顶层/分片不可用）：
  - 顶层审批节点保持 `awaiting-human`，`lastFail='自动审批不可用：<哪一片/哪一步> <原因>'`；
  - 已失败分片节点 `blocked`，其它分片保留结论；
  - 项目保持 `awaiting-approval`；
  - UI 提供「批准 / 驳回」（人工最终裁决，直接 running）和可选的「重试审批」。
- 终审阶段中止：
  - 终审节点 `blocked`，`lastFail='终审审批不可用：<原因>'`；
  - 项目保持 `awaiting-final-review`；
  - UI 在终审节点上提供「批准 / 驳回」和可选的「重试终审」；人工批准即完成终审并直接生效，人工驳回回 planning。
- 「重试」只重跑自动流程，不是人工批准：复用同一版本、同一节点 id，重置状态并换新会话。

## 6. 终审阶段（自动路径，所有计划）

### 6.1 触发与节点

- 触发：当前版本的审批阶段**自动**通过（顶层审批节点 `done`）且项目 `awaiting-final-review`。
- 节点：`sys:plan-final-review`（无版本后缀），兄弟于顶层审批节点。
- 创建/复用规则：
  - 不存在 → 创建，`status='running'`、`parentId=root`、`targetNodeId=<当前审批节点 id>`。
  - 已存在 → 复用同一节点（保留 id/createdAt/order），重置 `status='running'`、`lastFail=''`、`chatSessionId` 绑定新终审会话、`targetNodeId` 指向当前审批节点、`updatedAt=now`。
- 名字固定 `计划终审`；`intent`/waitFor 写明当前计划版本与审批结论。
- 终审审批员是**全新独立会话**，prompt 带上审批阶段结论与理由，要求独立判断，不得假设审批结论正确。
- 自动路径下所有计划都走终审，不按风险等级跳过；人工最终裁决是唯一例外（不创建/不派终审）。

### 6.2 结果

- **通过**：
  1. 重新校验项目版本、树哈希、终审节点状态；
  2. 写计划审批决策（见 §7.3）；
  3. 变更集 applied、树版本 approval、计划节点 draft→ready、项目 `running`；
  4. 终审节点 `done`。
- **驳回**：
  1. 终审节点 `blocked`、`lastFail='终审驳回：<理由>'`；
  2. 项目回 `planning`；变更集 rejected；
  3. 顶层审批节点保持 `done`（审批确实通过过）；
  4. 规划代理收到驳回理由，改完重新 `orch_plan`。
- **不可用/超时/解析失败**：
  - 换新会话重试一次；仍失败 → 终审节点 `blocked`、`lastFail='终审审批不可用：…'`，项目保持 `awaiting-final-review`；
  - 人工最终裁决（§5.4B）或重试。

### 6.3 跨版本复用（多审批节点 → 一终审节点）

- 新计划提交时：若终审节点存在，重置为 `awaiting-human`、`waitFor='等待计划 v<N> 审批通过'`、清空 chat 绑定；不删除节点。
- 审批驳回时：终审节点保持 `awaiting-human`（从未派发）。
- 人工最终批准时：终审节点（若存在）置 `cancelled`，标注「人工最终批准，未走自动终审」。
- 终审驳回后重交 v<N+1>：新建 `sys:plan-approval-v<N+1>`；旧的顶层审批节点在 submit 时被置 `cancelled`；审批通过后复用同一个终审节点。
- 因此画布上会出现 v1、v2… 多个审批节点，它们都对应同一个 `sys:plan-final-review`；这是正常状态。

## 7. 状态机

### 7.1 项目

```
planning --submit--> awaiting-approval
awaiting-approval --自动审批通过--> awaiting-final-review
awaiting-approval --自动审批驳回--> planning
awaiting-approval --人工最终批准--> running
awaiting-approval --人工驳回--> planning
awaiting-approval --策略需要人/不可用--> awaiting-approval（等待人工最终裁决或重试）
awaiting-final-review --自动终审通过--> running
awaiting-final-review --自动终审驳回--> planning
awaiting-final-review --人工终审批准--> running
awaiting-final-review --人工终审驳回--> planning
awaiting-final-review --终审不可用--> awaiting-final-review（等待人工最终裁决或重试）
```

- 新增 `PROJECT_STATUSES` 值：`awaiting-final-review`。
- 调度器 `gateOf` 仍只允许 `running` 派发，因此这两个等待态都不会跑任务。

### 7.2 节点

| 节点 | 初始 | 成功 | 驳回 | 需要人/不可用 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `sys:plan-approval-vN` | awaiting-human | done | cancelled | awaiting-human + lastFail | 审批阶段；人工批准 → done + running |
| `sys:plan-approval-vN-sub-K` | running | done | blocked | blocked + lastFail | 分片 |
| `sys:plan-final-review` | awaiting-human | done | blocked | blocked + lastFail | 终审；人工批准 → done + running；人工最终批准审批阶段时 → cancelled |

- 终审驳回不改变已 `done` 的顶层审批节点：审批阶段确实通过过，失败记录在终审节点。
- 人工最终批准审批阶段时，审批节点 done、项目 running；终审节点不参与（若存在则 cancelled）。

### 7.3 决策/变更集/审批记录

- **自动**审批阶段通过：不写 plan 决策、不改 changeset/ready/running；只把顶层审批节点置 done、项目置 awaiting-final-review。
- **自动**终审通过：写决策并应用：
  - `kind='plan'`、`verdict='approve'`；
  - `requiredApprovals=2`，`approvals=[顶层审批员会话 id, 终审审批员会话 id]`（两名不同会话；否则安全失败）；
  - 若两个会话 id 缺失或重复到不足票数，终审不能放行，返回 `approval-session-missing`（重试/重交/人工终审）。
- **人工最终批准**（审批阶段或终审阶段）：直接写决策并应用：
  - `approver.kind='human'`、`requiredApprovals=1`、`approvals=[人工]`；
  - changeset applied、树版本 approval、draft→ready、项目 running；
  - 不要求终审；`planApprovals.review='human-final'`。
- `project.planApprovals` 在生效时追加一条：
  - 自动路径：`review='final-review'`、`approvers=[审批阶段审批人, 终审审批人]`；
  - 人工路径：`review='human-final'`、`approvers=[人工]`（终审阶段人工批准时附 `finalReviewSessionId`）。
- changeset：
  - 提交时把上一版仍 `pending-approval` 的 changeset 置 `superseded`；
  - 审批驳回/人工驳回 → rejected；
  - 终审驳回/人工终审驳回 → rejected；
  - 终审通过/人工批准 → applied。
- 树版本 `approval` 绑定只在计划生效时写（自动终审通过或人工最终批准）。

## 8. 策略语义

| evaluatePolicy 结果 | 处理 |
| --- | --- |
| approve | 自动审批通过 → 终审 |
| escalate 且 riskOnly + high（P-08） | 自动审批通过 → 终审（终审就是第二名独立审批） |
| escalate 其它（含 critical、其它软失败） | **人工最终卡点**：审批节点 awaiting-human + 理由；人工批准 → 直接 running；人工驳回 → planning |
| reject（硬规则） | **自动驳回**到 planning，理由写 lastFail；不提供人工 override |
| 审批员不可用 | **人工最终卡点**：审批节点/终审节点 awaiting-human/blocked + 理由；人工批准 → 直接 running；人工驳回 → planning；可重试 |

- 人工是最后一关：进入人工时不再有后续自动终审。
- critical 计划必须由人工批准审批阶段；批准即生效，不再终审。
- 策略硬拒绝不提供人工 override；规划代理必须改计划。

## 9. 接口与代码改动

### 9.1 `src/host/plan.js`

- 新增 `PROJECT_STATUS` 值 `awaiting-final-review`（实际在 `domain.js`）。
- `approvePlan` 拆成：
  - `passApproval({projectId, expectedVersion, note, approverSessionId})`（自动通过）：
    - 策略判定 approve / riskOnly high → 顶层审批节点 done + 项目 `awaiting-final-review`；不落决策/不 apply；
    - 策略 escalate 其它 → 返回 `needs-human`（不自动驳回、不派终审）；
    - 策略 reject → 返回 `policy-reject`（调用方自动驳回）。
  - `approvePlanFinal({projectId, expectedVersion, note, by, approverSessionId, finalReviewSessionId})`（人工最终裁决的落库动作）：
    - 仅允许 needs-human / 不可用异常态；
    - 写 human 决策（required 1）、changeset applied、树版本 approval、ready、项目 running、planApprovals；
    - 审批节点 done；**不改终审节点状态**（由调用方按阶段处理）。
  - `finalizeApproval({projectId, expectedVersion, approverSessionId, finalReviewSessionId, note})`（自动终审通过）：
    - 写两票决策、changeset applied、ready、running、planApprovals；终审节点 done。
  - `rejectPlan` 保留（审批阶段自动/人工驳回）：planning + 审批节点 cancelled + changeset rejected。
  - `returnForRevision({projectId, expectedVersion, reason, finalReviewSessionId})`：终审驳回专用；planning + changeset rejected + 终审节点 blocked，**不**取消已 done 的审批节点。
- `beginFinalReview({projectId, expectedVersion, sessionId, parentSessionId, sandboxPinned, reason})`：
  - guard：项目 `awaiting-final-review`、当前版本审批节点 done；
  - 创建/复用 `sys:plan-final-review`，置 running、绑定终审会话；
  - 返回节点。
- `finishFinalReview({projectId, expectedVersion, approved, reason, sessionId, by, unavailable})`：
  - `unavailable=true` → 节点 blocked + 项目保持 awaiting-final-review；
  - 自动终审 approved → `finalizeApproval` + 节点 done；
  - 人工终审 approved → `approvePlanFinal({by:'user'})` + 节点 done；
  - 驳回 → `returnForRevision` + 节点 blocked。
- 新增 `PLAN_FINAL_REVIEW_ID = 'sys:plan-final-review'`；旧 `sys:plan-final-review-v*` 仅用于启动清理读取。
- submitPlan：
  - 取消旧 `sys:plan-approval-v*`（含 done）；同时把它们的子审批节点（`*-sub-*`）置 `cancelled`；
  - 重置已存在的终审节点为 awaiting-human；
  - 把上一版 pending changeset 置 superseded。

### 9.2 `src/host/plan-approver.js`

- `reviewPlan` 改为两阶段编排：
  1. 计算分片；若需要，创建子节点 + 并行审；汇总后跑顶层审批员（串行汇总）。
  2. 审批通过 → `passApproval` → 创建/复用终审节点 → 跑终审审批员 → `finishFinalReview`。
- 策略 needs-human / 审批员不可用：
  - 不自动驳回，不派终审；
  - 把原因写到对应节点 `lastFail`，清理 inflight；
  - 等待人工最终裁决或重试。
- 策略硬 reject：调 `rejectPlan` 自动驳回。
- 单飞：同一 projectId 同时只允许一个审批运行（入口检查 inflight，返回 `approval-in-flight`）。
- 失败重试：每个审批员最多 2 次（首次 + 换会话重试一次）；不把基础设施失败当驳回。
- `retryApproval({projectId})` / `retryFinalReview({projectId})`：
  - 复用同一版本与同一节点 id；
  - 重置节点状态与会话后重跑；
  - 仅允许在对应等待态且无 inflight 时调用。
- `statusOf` 扩展为：
  `{inFlight, stage:'approval'|'final-review', planVersion, sessionId, label, startedAt, elapsedMs, chunks:[…], finalReview:{nodeId,sessionId}|null, needsHuman:{approval:boolean, finalReview:boolean}}`。

### 9.3 `src/host/plan-prompt.js`

- `buildPlanApprovalPrompt` 增加 `mode`：
  - `single`：现状单审批员。
  - `chunk`：第 K/M 片，只审本片叶子；数据块只放本片节点；问题收窄到粒度/验收/写范围。
  - `lead`：汇总审批；数据块附 `chunks:[{index, total, approved, reason, nodeIds}]`；明确「任一分片驳回 → 必须驳回」。
  - `final`：终审；数据块附审批结论与理由；要求独立复核，不假设审批正确。
- 所有模式输出仍为 `{approved, reason}`。
- 分片模式不再把叶子裁剪到 24 条；lead/final 沿用总预算。

### 9.4 `src/host/routes.js` + `src/client/*`

- **保留** `approve-plan` / `reject-plan`，但只允许在异常态：
  - 项目 awaiting-approval；
  - 无 inflight；
  - 策略 needs-human 或审批不可用（lastFail 非空 / 人工待办标记）；
  - 否则返回 409 `auto-approval-in-progress`。
  - 批准 → `approvePlanFinal({by:'user'})`，直接 running；不触发终审。
- 新增 `approve-final-review` / `reject-final-review`：
  - 仅项目 awaiting-final-review、终审节点 blocked/awaiting-human、无 inflight；
  - 批准 → `finishFinalReview({by:'user', approved:true})`，直接 running；
  - 驳回 → `finishFinalReview({by:'user', approved:false})`，回 planning。
- 新增 `retry-approval` / `retry-final-review`（可选但推荐）：调 approver 的重试方法。
- `state.approval` 返回新的 `statusOf`（stage/chunks/finalReview/needsHuman）。
- 项目状态映射加 `awaiting-final-review`（hub/panel/状态筛选/文案）。
- `PlanApproval` 面板：
  - 正常自动审批/终审：只显示状态（审批中、分片 K/M、等待终审、终审中），不显示批准/驳回；
  - needs-human / 不可用：显示「批准 / 驳回」（审批阶段，批准即 running）或「批准终审 / 驳回终审」（终审节点，批准即 running），并显示原因；
  - 可选「重试审批 / 重试终审」；
  - 保留跳转终审节点、打开会话的入口。
- 画布：顶层审批节点作为容器展示子审批节点；不额外加边（父关系即可表达兄弟/父子）。

### 9.5 `index.js` 启动修复

- 启动时扫描：
  - `sys:plan-approval-v*-sub-*` 且 `running` → `blocked`，lastFail='审批中断：服务重启'；
  - `sys:plan-final-review` 且 `running` → `blocked`，lastFail='终审未完成：服务重启'；
  - 旧前缀 `sys:plan-final-review-v*` 且 `running` → `blocked`（兼容历史数据）。
- 不自动重跑审批/终审；由重试动作或人工最终裁决触发。

### 9.6 `src/host/domain.js` / `store.js`

- `PROJECT_STATUSES` 加 `awaiting-final-review`。
- `validateGraph`：允许 `parent.system === true && parent.kind === 'gate'` 挂 `child.system === true` 的子节点；普通 gate 仍是叶子。
- 容器状态聚合仍只对 project/phase；系统 gate 的状态由审批服务写入，不参与自动聚合。
- 计划校验 V4 只校验本次计划的新节点，系统子节点不在 `normalized` 中，不受影响；如有需要，校验循环跳过 system 节点。

## 10. UI 文案与可用性

- 审批门禁状态：
  - 「自动审批中（分片 2/5）」→ 有 inflight 且 stage=approval；
  - 「策略要求人工审批」→ needs-human.approval=true，显示原因 + 批准/驳回（批准即生效）；
  - 「自动审批不可用」→ needs-human.approval=true + 重试；
  - 「审批通过，等待终审」→ 项目 awaiting-final-review 且终审未 running；
  - 「终审中」→ stage=final-review；
  - 「终审不可用」→ needsHuman.finalReview=true，显示原因 + 批准终审/驳回终审（批准即生效）；
  - 「审批驳回」/「终审驳回」→ 项目 planning + lastFail。
- 正常自动路径不出现「批准/驳回」按钮；只有 needs-human/不可用才出现。
- 人工批准/驳回后直接 running/planning；UI 不展示「还要终审」的中间态。
- hub 状态：`awaiting-final-review` 显示「终审中」，计入 planning/pending 统计。
- 引擎启动：终审通过或人工最终批准 → 项目 running；`orch_plan` 工具与 state 轮询都会触发/提示启动。

## 11. 并发、崩溃、幂等

- 同一项目审批运行单飞（内存 inflight）；并发 `orch_plan` 提交新版本时，旧运行在下一个阶段边界检查版本，发现 `planVersion` 变化即停止，写审计 `approval:stale`。
- `passApproval` / `approvePlanFinal` / `finalizeApproval` / `beginFinalReview` / `finishFinalReview` 都必须带 `expectedVersion` 并在写库前复核；迟到结果返回 `stale-plan`，不得作用于新版本。
- 终审节点创建/复用是幂等的（同版本重复 begin 复用同一节点并绑定新会话）。
- 子审批节点 id 确定性（vN-sub-K），重试复用，不产生重复节点。
- 崩溃窗口：
  - 审批阶段崩溃 → 项目 awaiting-approval、门禁 awaiting-human、子节点 running→启动修复 blocked；重试/人工最终裁决可继续。
  - 终审阶段崩溃 → 项目 awaiting-final-review、终审节点 running→启动修复 blocked；重试/人工终审可继续。
  - 终审通过后、项目 update 前崩溃 → 变更集/树版本可能已写、项目仍 awaiting-final-review；重试终审会因决策/变更集幂等或树哈希校验安全失败；需要幂等检查（见测试）。

## 12. 测试

新增/更新（全部用 `node --test`，fakeDomain 同现有测试）：

1. **分片切分**：叶子 0/1/24/25/60/200 → 分片数/大小/顺序确定；≤24 不分片。
2. **子节点**：大计划创建 K 个子节点，父 id/order/system/status/chat 绑定正确；非 system gate 仍不能挂子节点（validateGraph）。
3. **并行+串行汇总**：mock subagents 按分片返回；断言分片会话并行启动、顶层审批员在分片结束后启动、prompt 含分片结论；任一分片驳回 → 最终驳回。
4. **自动路径全通过 → 终审**：审批节点 done、项目 awaiting-final-review、终审节点 running、终审会话绑定；终审通过 → running、决策/planApprovals/changeset/tree approval 正确。
5. **终审驳回循环**：终审驳回 → planning、审批节点保持 done、终审节点 blocked、终审理由进 lastFail；重交 v2 → 新审批节点 → 通过 → 同一终审节点复用 running → 通过 → running；断言终审节点 id 不变、只有 1 个。
6. **所有计划自动路径都终审**：任意风险等级计划都走 awaiting-final-review；不存在按风险跳过终审的自动路径。
7. **决策票数**：自动审批+自动终审 requiredApprovals=2、approvals 两名不同会话；相同会话 id → 安全失败；人工最终裁决 requiredApprovals=1、approver=human。
8. **策略映射**：P-08 high 自动过；critical/其它 escalate → needs-human（等待人工），不派终审；policy reject → 自动驳回。
9. **人工介入（策略）**：critical → 人工批准 → **直接 running**（不经过 awaiting-final-review、不创建终审）；人工驳回 → planning；断言无终审会话。
10. **人工介入（不可用）**：分片/顶层不可用 → 人工批准 → 直接 running；终审不可用 → 人工批准 → running；人工驳回 → planning；两次失败后对应状态 + lastFail。
11. **无人工动作的正常路径**：自动审批/终审进行中，route 拒绝人工批准（409 auto-approval-in-progress）。
12. **崩溃恢复**：running 子节点/终审节点启动后 blocked；项目状态不变。
13. **并发/迟到**：旧版本审批结果在 v2 提交后返回 → stale-plan，不改 v2 状态。

## 13. 迁移与兼容

- 旧数据：
  - 旧 `sys:plan-final-review-vN` running 节点启动时置 blocked，不再创建新版本化终审节点；
  - 已有 `planApprovals` / 决策不改；
  - 项目若停在 `awaiting-approval`，重试审批即可走新流程（分片/终审）。
- 旧客户端：`approve-plan`/`reject-plan` 仍存在但只在异常态可用；正常自动路径返回 409；需要刷新页面拿到新 UI。
- 旧配置：无新增 settings；分片阈值先写常量，后续可放项目 settings（本期不做）。
- 文档：README「计划与审批」、DETAIL 模块表同步改写；本 spec 链接进去。

## 14. 风险与未决

1. **同步审批变长**：大计划 = 分片并行一轮 + 汇总一轮 + 终审一轮，最坏 ~3×180s。`orch_plan` 是同步调用，可能触及宿主工具超时。本期先接受；若真机验证超时，下一期把自动审批改成后台任务 + 完成通知。
2. **人工是最终卡点**：人工批准直接生效、不再终审；这是 owner 明确要求。人工介入时其它自动审批已经跑完或无法继续，因此不会留下未跑的自动阶段。
3. **critical 只能人工批准审批阶段**：agent 不能放行 critical；若 owner 希望 critical 也能由两名 agent 通过，需要单独改策略与决策风险门槛。
4. **终审节点跨版本复用**：终审节点的会话/理由会被新版本覆盖；历史理由留在审计日志与旧审批节点 lastFail。若需要完整历史，后续给终审节点加 rounds 数组。
5. **画布容器语义**：系统 gate 作为容器后，客户端可能把它当普通容器显示 0/N 进度；需要 UI 小改（不展示叶子进度，展示分片进度）。
6. **人工终审的独立性**：终审不可用时由人工批准，可能与审批阶段的审批人同一人；这是兜底路径，审计里会记录两个阶段，但不保证两名不同人。

## 15. 实施顺序（供 writing-plans 参考）

1. 领域/状态/图校验：`awaiting-final-review`、system gate 容器、启动修复。
2. plan 服务拆分：passApproval / approvePlanFinal / finalizeApproval / returnForRevision / final review 节点生命周期；人工最终裁决路径。
3. plan-approver 重写：单审批员 → 强制终审；needs-human 异常态；单飞/重试/statusOf。
4. 分片：切分、子节点、并行分片、串行汇总、prompt 模式。
5. routes/client：异常态人工最终裁决、终审人工裁决、retry、状态文案/面板。
6. 测试 + README/DETAIL + 迁移验证。
