# S1 实施计划：版本化树 + 变更集 + 需求追踪 + 失效传播

- 依据：[`../specs/2026-11-23-orchestrator-v2-versioned-graph.md`](../specs/2026-11-23-orchestrator-v2-versioned-graph.md) §2–§3、§11
- 目标：把「当前树」升级为「版本化树 + 变更集」，为需求变更、完成量重算、重开流程提供地基。
- 兼容：领域 v3 → v4（只新增表），旧项目打开无损；旧 `proposals` 保留。

## S2 进展（2026-11-23）

- 证据采集器 `engine/evidence-collector.js`：attempt 验收通过后写证据（内容寻址/环境锁/命令哈希/验收项/链）。
- `orch_evidence` 工具（list/verify）；state 载荷带最近 20 条证据；节点详情新增「证据链」区块。
- 进度改为逐节点兜底（有证据按证据，无证据按 done 状态），项目卡显示 `按状态 N`。
- 真机：项目「变更集计划验证」两次变更集应用 → 旧证据 stale（内容哈希不变）→ 重跑生成新证据（prevHash 链接）→ `orch_evidence verify` 2 条链校验通过；详情证据链可读。
- 只读验收守卫（`checks.paths` 文件被改 → `acceptance-tampered`）、证据 replay（记录/命令/验收项/依赖锁一致性）、统一失效入口（changeset apply / propagation / plan 重提）已实现；真机 replay：有效证据 ok，stale 证据返回 `status/nodeVersion` mismatch。

## S3 进展（2026-11-23）

- 计划审批：`approvePlan/rejectPlan` 先跑 `evaluatePolicy`；agent 审批员遇 escalate → `needs-human` + escalate 决策落库；human 批准生成 human 决策并 revoke 旧 escalate，`tree_versions.approval.decisionId`/`planApprovals.decisionId` 绑定。
- 变更集：apply escalate → escalate 决策 + `pending-approval`；新增 `orch_change decide`（approve/reject，P-07 拒绝自批，revoke 旧 escalate），approve 后 `apply(decisionId)`。
- 真机：项目「策略审批验证」高风险计划（部署节点）→ 审批员评审通过但策略拦截 `needs-human`；存储核对：project awaiting-approval、treeVersion approval null、decision `escalate · policy`、changeset pending-approval。
- UI 决策卡：项目根详情「待审批变更集」列出 pending-approval 变更集（v→v、风险、失效影响），「批准并应用」= decide+apply，「驳回」= 关闭变更集；路由 `POST /api/orchestrator/changeset`。真机：cs-5（风险 high）在 UI 点「批准并应用」→ human decision consumed、escalate revoked、tree v5 approval 绑定、cp-task 标 stale 后引擎自动重跑完成。
- **critical 双人复核**：decision 增加 `requiredApprovals/approvals`（内容哈希包含，`verifyDecision` 票数不足返回 `needs-second-approval`）；changeset decide 第一票返回 partial 并保留 pending，第二票（不同 approverId）完成后才可 apply；UI 卡片显示 `审批：X/2`。
- **度量与抽样**：`orch_metrics`（决策分布/自动审批率/人工介入率/风险分布/重开成本/证据有效失效/抽样清单），抽样按风险等级 critical 100% / high 50% / medium 10% 确定性取桶。真机：项目「变更集计划验证」metrics 返回 decisions 7、autoApprovalRate 0.6、humanInterventionRate 0.286、reopenNodes 4、critical 抽样 1 条。
- **抽样复核闭环**：`orch_audit` list 抽样队列 / review 记录 `audit-review` 决策（append-only，reject=误放信号）；metrics 含 `audit.pending/reviewed/rejected/rejectRate`。
- **盲评 reviewer**：`engine/blind-review.js` 构造不含开发自述的盲评输入 + outputSchema；`host/blind-reviewer.js` 一次性子代理盲评，结论落 `blind-review` 决策；`orch_review blind/list`。真机：cp-task 盲评 approve（子代理会话 `36e20597…`，只看到 1 改动文件 / 3 条证据，结论引用 stale/valid 证据）；`orch_audit review` 对 critical partial 决策记 reject 复核（rejectRate 1）。
- 待做：抽样复核的 UI、误放率长期统计、命令级重放。

## S4 进展（2026-11-23）

- 领域 v5：`acceptance_locks`（节点 done 时的改动文件 sha256 锁）+ `merges`（applied/conflict + integration 漂移结论）；v4 数据打开无损（真机 unit v4→v5）。
- 合并串行化：`engine/merge.js` 每项目内存队列包住 isolation 回写；非隔离回写也落 merge 记录。
- 漂移检测：合并后交叉比对路径相交的锁；引擎 tick 每 5s `sweepProject` 核对 done 节点锁；文件变化 → `stale(merged-drift)` + 证据失效 + 通知 + 自动重验。
- 真机：手工在 `CHANGESET-PROOF.md` 追加 drift 行 → 6s 内 `merge:drift` 审计 + 证据 `merged-drift` stale + 节点重验；重跑后 `merge-cp-task-… applied`、锁哈希更新为当前文件、证据 valid。
- **延迟合并队列**：`settings.mergeQueue` + `settings.integrationChecks`；attempt 验收通过只入队（`merges.status=queued`，节点保持 verifying），引擎 tick `processQueued` 串行合并 → 主工作区重跑节点 checks + 项目集成检查 → done/blocked(integration-failed)；合并记录带 queuedAt/preparedDir/before 基线，重启后可续跑。真机：开启两项设置后改动集 → 合并记录 `queuedAt=true/preparedDir=true/projectChecks=1/status=applied`，节点 done、锁哈希更新、证据 valid。
- **拓扑排序**：合并队列按 `computeWaves` 拓扑深度排序（依赖方后合并），同深度按入队时间。
- **UI**：项目根详情新增「合并记录」「验收锁」段；state payload 增加 `versions.merges/locks`。真机 2026-11-23 20:31：合并记录显示 `cp-task · applied · 延迟队列 · 1 文件 · 集成 1`，验收锁显示 `cp-task · 1 文件 · tree v7`。
- 未做：合并队列/验收锁的独立页面（当前在项目根详情）。S4 收尾已补：异常队列（`exceptions`，按类/修复上限，重试自动 resolve）、副作用 effect log（`effects`，幂等键）、真机合并冲突→异常→重试→applied 闭环。

## S5 进展（2026-11-23）

- `engine/quality.js`：质量报告（证据覆盖率、失效证据率、抽样误放率、合并集成失败率、审批/重开指标）+ 门禁评估；`completionReady` 判定终态（叶子全 done、无在途、无待合并）。
- `createQualityGate`：项目 `settings.qualityGate === true` 时由引擎 tick 在终态自动评估；通过 → 项目 `done(quality-gate-passed)`，失败 → `paused(quality-gate-failed)` + 失败门禁列表 + 通知/审计。
- `orch_quality` 只读报告；`orch_project update` 支持 `qualityGate` / `qualityThresholds`（4 个 0–1 阈值，非法拒绝）。
- UI：项目根详情「质量门禁」段（门禁结论 + 每项实际/阈值/✓✗）。
- 真机：变更集计划验证开启默认阈值 → 自动 paused（stale-evidence-rate 83% > 20%、audit-reject-rate 100% > 10%）；策略审批验证开启 → 自动 done（quality-gate-passed）。

## S6 进展（2026-11-23，总览与审计视图）

- 全局总览 `summary`：项目总数/运行中/已完成/已暂停/质量未通过/待人工（host 聚合，client 顶栏汇总条）。
- 项目卡片：质量门禁徽标（`质量门禁通过` / `质量门禁未通过`，来自 `statusReason.code`）。
- `versions` 增加 `audit`（抽样队列统计）/`auditReviews`/`blindReviews`；项目详情「审计与复核」段展示待复核数、已复核/误放、复核决策与盲评结论。
- 真机：总览汇总条显示 `16 项目 · 运行中 8 · 已完成 1 · 已暂停 1 · 质量未通过 1 · 待人工 5`；卡片徽标与 S5 门禁状态一致。

## S7 进展（2026-11-23，安全隔离）

- `engine/security.js`：15 类危险命令模式（凭据/私钥读取、删根、格式化、提权、远端脚本、强推、删库、反弹 shell 等）+ 敏感 token 脱敏 + 项目安全报告。
- 执行前硬拦截：attempt 开始先 `assessNodeSecurity`，命中 high/critical → 节点 `blocked(unsafe-check)`，**不创建会话、不跑命令、不产生 attempt**；隔离副本也不会准备。项目级集成检查同样过扫描（merge 队列里 blocked(unsafe-check)）。
- 通知脱敏：`notifications` 写 outbox 前统一 `redactSecrets`（AWS/GitHub/OpenAI token、私钥块、Authorization、password/secret 赋值）。
- `orch_security` 只读报告 + 项目详情「安全策略」段；`settings.allowDangerousChecks` 显式放行（默认 false）。
- 真机：在「策略审批验证二」建含 `cat ~/.ssh/id_rsa` 检查的 ready 节点 → 5s 内 `blocked(unsafe-check)`、attempts=0、通知 2 条；`orch_security` 返回 riskLevel=critical、unsafeChecks=1（ssh-key-read）、建议 3 条。

完整 S1–S7 验证记录（测试/真机证据/提交/限制）见 [`orchestrator/VERIFICATION.md`](../../../orchestrator/VERIFICATION.md)。

## 任务

| ID | 交付 | 文件 | 验收 |
| --- | --- | --- | --- |
| S1-01 | 领域 v4：新增 `requirements`/`changesets`/`treeVersions`/`evidence`/`decisions` 表 | `src/host/domain-schema.js` | `verify-domain-schema.mjs` 全 PASS；旧记录仍可解析 |
| S1-02 | 五个记录的写入边界归一化 | `src/host/domain.js` | 非法键/状态被拒；缺失可选字段归一 |
| S1-03 | 树 spec 投影、稳定 JSON、`treeHash`/`checksHash`、`diffTrees` | `src/host/engine/tree-version.js` | 哈希与节点顺序/时间戳无关；diff 覆盖增删改/边 |
| S1-04 | 变更集生成：ops/counts/changeClass/impact/risk/contentHash | `src/host/engine/changeset.js` | 三类影响可断言；写范围相交可识别 |
| S1-05 | 需求追踪矩阵 + 验收项稳定 id/权重 | `src/host/engine/traceability.js` | 需求↔节点↔验收↔证据双向可查；孤儿可列 |
| S1-06 | 完成量（有效验收项权重）+ 失效闭包 + 失效模式 | `src/host/engine/traceability.js` | 证据 stale 后完成量下降；下游沿 depends/子节点传播 |
| S1-07 | 证据记录：内容哈希、哈希链、环境锁、失效标记 | `src/host/engine/evidence.js` | 篡改/断链可检出；stale 不改写内容 |
| S1-08 | store CRUD（5 表）+ 项目删除级联 + 迁移钩子 | `src/host/store.js` | 读写/过滤/级联删除测试通过 |
| S1-09 | `orch_require`（需求登记/更新）与 `orch_change`（变更集草案/应用）工具 | `src/host/tools.js` | 参数校验、事件/审计、只读快照 |
| S1-10 | 计划提交接入变更集：`submitPlan` 生成 `initial-plan`/`plan-revision` 变更集与树版本，审批门禁绑定 `subjectHash` | `src/host/plan.js`、`src/host/plan-approver.js` | 计划 v2 产生 changeset+version；审批记录含 hash |
| S1-11 | 失效传播执行：apply changeset → 标 `stale`/`reopened`、证据失效、完成量重算、预算重估 | `src/host/engine/changeset-apply.js` | 真机：改需求 → 下游 stale → 进度下降 |
| S1-12 | UI：版本/变更集入口、失效标记、完成量口径 | `client.js` | 真机走查 + 截图 |

## 状态（2026-11-23）

- **M1 完成**：领域 v4 + 六个纯模块 + store CRUD；553/553 测试、领域契约 22/22。
- **M2 完成**：`orch_require` / `orch_change`（preview/apply/list/get）、`orch_plan` 接变更集与树版本、审批绑定 `subjectHash`、apply 失效传播（stale + 证据失效 + 进度重算 + planVersion 推进）、审批/应用后自动启动引擎续跑。
- **M3 完成**：项目卡加权完成量（legacy 按状态标注）+ 失效数；节点详情「版本与变更」（当前树 hash/审批、树版本、变更集、审批决策、需求）；节点详情规格版本/失效原因/关联需求。真机走查：项目卡进度条、root 详情版本区块均可见。

真机证据（2026-11-23）：

- 项目「变更集计划验证」：`orch_plan` → changeset `cs-1-…` + tree v1；审批后 `planApprovals[0].subjectHash = 66e8d978…`，`tree_versions[1].approval.contentHash` 同值；叶子执行完成、产物 `examples/quick-notes/CHANGESET-PROOF.md` 落盘。
- 项目「审批审计验证」：`orch_change preview`（风险 low、invalidation 3 节点）→ `apply`（策略自动批准，decision 消费）→ `aa-task/aa-gate/aa-human` 标 stale → 引擎重跑 3 节点回 done；`tree_versions` v1（旧口径基线）→ v2（哈希口径升级补基线）→ v3（applied），旧草案标 superseded；进度 1 → 0 → 1。

已知差距：

- `planApprovals` 只记录计划提交审批，变更集审批在 `decisions` 表；详情「版本与变更」已列出 decisions，但计划审批时间线尚未合并展示。
- 证据表已在 apply 中联动失效，但 S2 证据采集器未接入，真机项目仍走「按状态兜底」的 legacy 完成量。

## 不在本阶段

- 证据采集器/只读验收（S2）；策略引擎决策（S3）；合并队列（S4）。
- `reopened`/`obsolete` 状态接入调度器（S1 先以 `stale` + `blockedReason` 表达，M3 再评估状态扩展）。

## 验证基线

```bash
cd orchestrator && npm test                       # 无回归
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
  scripts/verify-domain-schema.mjs                # 领域 v4 契约
node --test test/tree-version.test.js test/changeset.test.js \
  test/traceability.test.js test/evidence.test.js # 新增单测
```
