# 编排台 S1–S7 验证记录

本文记录 v2「需求—任务—证据—审批」四层版本化图谱（S1–S7）的实现与验证证据。
代码在 `orchestrator/`，设计/计划文档在 `../docs/superpowers/`。

验收结论（S1–S3 通过 / S4–S7 有条件通过 / 偏差清单）见 [`ACCEPTANCE-S1-S7.md`](ACCEPTANCE-S1-S7.md)。

## 验证基线（2026-11-23）

```sh
cd orchestrator
npm test                      # 607/607（node --test，纯逻辑 + client stub + 源码守卫）
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
  scripts/verify-domain-schema.mjs   # 24/24（用运行中 app.asar 的 zod/defineDomain 重建 spec）
node --check index.js && node --check client.js
```

存储域：`~/.dsh/storages/orchestrator.json`，**unit v5**（`compatibleVersions:[1,2,3,4]`），
真机 v4→v5 迁移无损（旧 13 张表保留，`acceptance_locks`/`merges` 自动建空）。

## 分阶段证据

| 阶段 | 提交 | 关键实现 | 测试 | 真机证据 |
| --- | --- | --- | --- | --- |
| S1 版本化树/变更集/需求/失效 | `39594cc` `08eaab3` `b890e2b` | 树 spec 投影稳定哈希、tree_versions、changesets preview/apply、requirements 追踪矩阵、policy 引擎 | domain/tree-version/changeset/traceability/policy 套件 | 树哈希 v1→v3 稳定；apply 推进 planVersion；stale 传播 + 证据失效；UI 版本/变更集/决策可见 |
| S1 修：UI 批准计划自动启动引擎 | `40d8527` | route `action` 批准后 `engineService.start` | routes 测试断言 start | UI 点「批准」后项目自动 running，无需再点继续 |
| S2 证据链/只读验收/失效入口 | `c558c20` `e652526` | 内容寻址 evidence、envLock/commandHash、哈希链 prevHash、`orch_evidence list/verify/replay`、acceptance-tamper、统一 invalidateEvidenceFor | evidence-collector/evidence-s2/replay 套件 | 每次 attempt 自动落证据；replay 校验；篡改文件的 checks 判 `acceptance-tampered` |
| S3 策略审批/双人复核/抽样/盲评/度量 | `6677472` `2cd6377` `12b4f4f` `5a16306` | 11 条策略规则、decision 绑定 subjectHash/nonce/过期/单次消费/审批者≠作者；critical 需 2 票；`orch_audit` reject=误放；盲评子代理只喂契约/改动/证据；`orch_metrics` 自动审批率/重开成本/确定性抽样 | decision/changeset-service/plan-changeset/audit-review/blind-review/metrics 套件 | critical 变更集 UI 第一票 1/2、pending；audit review 记 reject（rejectRate=1）；cp-task 盲评 approve（子代理会话独立，输入无开发自述）；metrics 7 决策/auto 0.6/reopen 4 |
| S4 合并队列/集成检查/验收锁/漂移 | `25d0937` `807dcc9` `aca8e53` | 项目内合并串行化、`merges`（queued/merging/applied/conflict/failed + integration）、`acceptance_locks`、5s sweep + 交叉比对、延迟合并 `settings.mergeQueue` + `integrationChecks`、拓扑排序、合并/锁 UI | merge/engine-attempt/domain schema 套件 | 手工改 `CHANGESET-PROOF.md` → 6s 内 `merge:drift`、证据 `stale(merged-drift)`、自动重验；延迟合并记录 `queuedAt/preparedDir/projectChecks=1/applied`；逾期锁刷新为当前文件哈希 |
| S5 质量门禁/报告 | `db21eba` | 证据覆盖/失效证据/抽样误放/集成失败 4 门禁 + `orch_quality`；`settings.qualityGate` 终态自动 done/paused | quality 套件 | 「变更集计划验证」默认阈值 → 自动 paused（stale 83%>20%、audit 100%>10%）；「策略审批验证」→ 自动 done（quality-gate-passed） |
| S6 总览/审计视图 | `418f52d` | 总览 `summary` 汇总条、项目卡质量徽标、`versions.audit/auditReviews/blindReviews`、详情「审计与复核」段 | ax-contract/i18n 一致性 | 总览显示 `16 项目 · 运行中 8 · 已完成 1 · 已暂停 1 · 质量未通过 1 · 待人工 5`；卡片「质量门禁通过/未通过」 |
| S7 安全隔离 | `dfaea90` | 危险命令 15 类扫描、attempt 前硬拦截 `blocked(unsafe-check)`、集成检查同样拦截、通知脱敏、`orch_security` 报告、详情「安全策略」段、`allowDangerousChecks` 逃生阀 | security/engine-attempt/tools 套件 | 建 `cat ~/.ssh/id_rsa` 检查的 ready 节点 → 5s 内 blocked(unsafe-check)、**attempts=0**、通知 2 条；报告 riskLevel=critical、unsafeChecks=1（ssh-key-read） |

## 关键语义（验收口径）

- **树/变更集**：树哈希只投影 spec（可选数组规范化为 []），审批可补同一哈希的 approval；apply 前预检 `treeHashOf(next) === changeset.toHash`，避免部分副作用。
- **证据**：内容寻址 + 环境锁 + 命令哈希 + 验收项覆盖 + 哈希链；失效只改 `staleReason`，不改内容/哈希；进度逐节点「有证据按证据、无证据按状态兜底」。
- **决策**：contentHash 绑定 subject/policy/approver/nonce/issuedAt/expiresAt/requiredApprovals/approvals；`verifyDecision` 校验风险可批性与票数；同 subject 旧决策 revoke。
- **合并**：`mergeQueue` 开启时 attempt 验收通过**不立即回写**；引擎 tick 串行合并 → 主工作区重跑节点 checks + 项目集成检查 → done/blocked；合并记录保留现场可续跑。
- **质量门禁**：只在项目终态（叶子全 done、无在途、无待合并）且 `qualityGate=true` 时评估；失败 paused 保留 report。
- **安全**：危险 checks 在执行前拦截（不建会话/不跑命令/不产生 attempt）；通知脱敏；报告只读不执行命令。

## 已知演示数据（真机，保留供复查）

- `proj-mwswx3qz-1`「变更集计划验证」：paused(quality-gate-failed)，开启 isolateWorktrees/mergeQueue/qualityGate；含 S4 合并记录、v7 验收锁、一次 critical 变更集（1/2 票后驳回）、audit-review reject。
- `proj-mwsy6fw6-1`「策略审批验证」：done(quality-gate-passed)。
- `proj-mwt0bbn2-1`「策略审批验证二」：含 S7 演示节点「危险命令拦截验证」`blocked(unsafe-check)`（可重试/删除）。
- 已删除/未提交的演示产物不在此列；`git status` 中 `bug-workflow/*` 与 `chrome-browser/docs/` 为用户既有改动，不随本插件提交。

## 已知限制（后续可选）

- 抽样复核/合并队列/验收锁目前并入项目根详情，无独立页面；
- 命令级证据重放（只到记录哈希/命令哈希/验收项/依赖锁级别）；
- 合并队列按拓扑深度排序，未做同层并发冲突的运行时重排；
- 安全层未做网络出口白名单与每节点沙箱模式显式声明；
- 计划审批 critical 风险仍按人工单审，双人复核目前只在变更集决策上启用。
