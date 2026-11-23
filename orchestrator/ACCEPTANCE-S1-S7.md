# 编排台 S1–S7 验收报告

- 验收日期：2026-11-23
- 验收对象：`@liyuera/dsh-orchestrator` v2 四层版本化图谱（S1–S7）
- 依据：`docs/superpowers/specs/2026-11-23-orchestrator-v2-versioned-graph.md` §10/§11 验收表 + 实现记录
- 方法：独立复核代码/单测/真机存储与工具输出；不采信实现者自述，逐项对照 spec 验收口径

## 0. 回归基线（本次验收重跑）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 全量测试 | `cd orchestrator && npm test` | **607/607** |
| 领域契约 | `ELECTRON_RUN_AS_NODE=1 ".../DeepSeek Harness" scripts/verify-domain-schema.mjs` | **24/24** |
| 语法 | `node --check`（136 个 js/mjs） | 全部通过 |
| 卫生 | `console.log` / `TODO|FIXME`（src/host + client + index） | 0 / 0 |
| 存储域 | `~/.dsh/storages/orchestrator.json` | unit **v5**，14 张表，旧项目可打开（v1–v4 兼容） |

## 1. 验收矩阵

| 阶段 | spec 验收口径 | 实测证据 | 结论 |
| --- | --- | --- | --- |
| **S1** 版本化树/变更集/需求/失效 | 单测覆盖；旧项目打开无损；计划 v1→v2 变更集与失效标记真机可见 | 领域 v5 迁移后 14 张表；「变更集计划验证」tree_versions v1–v7 哈希连续、changesets 7 applied + 1 rejected、req-cp-1 active、12 条决策全部 subjectHash 绑定；单元套件 tree-version/changeset/traceability/domain 全绿 | **通过** |
| **S2** 证据链/只读验收/重放 | 真机：改需求→证据 stale→完成量下降；重放一致 | `orch_evidence list`：6 条证据，哈希链 `chain.ok=true, checked=6`；`replay(ev-attempt-40c5…)` → `ok=true, mismatches=[]`；变更集 apply 后证据 stale、进度 before 1 → after 0（真机输出）；`acceptance-tampered` 守卫有测试 | **通过** |
| **S3** 策略审批/双人复核/抽样/盲评 | 真机低风险自动批、高风险升级、篡改 subject 被拒 | 决策 12 条：policy approve 7 / human 4 / agent 1；低风险变更集自动 approve 并 apply；critical 变更集 escalate 落 pending，human 第一票 partial（1/2）；`verifyDecision` 篡改/主题漂移/过期/自证测试通过；audit review 回写 reject（rejectRate=1）；盲评子代理独立会话产出 approve | **通过** |
| **S4** 合并队列/集成验证/锁/漂移 | 双节点并行改同一文件→合并冲突→重开闭环（spec §6/§7 还含异常队列、副作用日志、修复上限） | 延迟合并队列真机：`merge-cp-task-attempt-40c5… applied, queuedAt=true, preparedDir=true, projectChecks=1`；验收锁 `cp-task` 锁 `CHANGESET-PROOF.md`；手工改文件 6s 内 `merge:drift` + 证据 `stale(merged-drift)` + 自动重验；冲突路径有 `P6-16 apply 冲突`、`applyIsolated conflict`、`retry blocked→ready` 测试 | **有条件通过**：合并队列/集成/锁/漂移达标；**真机双 worker 冲突碰撞未演练**，异常队列/effect log/修复上限未实现（spec §7） |
| **S5** 质量门禁与度量 | 指标可在 UI 查看；抽样复核回写 | `orch_quality` 真机：paused 项目 4 门禁 2 通过 2 失败（stale 83% > 20%、audit 100% > 10%）；另一项目 4 门禁全过 → 自动 done；`orch_audit review` 回写 audit-review 决策、指标 reviewed=1/rejected=1；项目详情「质量门禁」段真机可见 | **有条件通过**：误放率/重开/人工介入/自动审批在 UI 可见，抽样回写已接；**漏检率/影响召回率/自动验收置信度未实现**，抽样复核 UI 未做 |
| **S6** UI 版本轴/变更集/证据/审批卡 | 真机走查 | 总览汇总条（16 项目/运行 8/完成 1/暂停 1/质量失败 1/待人工 5）、质量徽标、详情「版本与变更/合并记录/验收锁/质量门禁/审计与复核/安全策略」均真机截图确认；i18n 中英 parity 测试通过 | **有条件通过**：已交付区块真机走查通过；**图形化版本轴/快照回看、变更集 diff 视图、影响面高亮、progressBefore/After UI、画布合并队列列未实现** |
| **S7** 安全信任根 | 审批通道分离、审计哈希链、安全评审 | 危险命令硬拦截真机：`cat ~/.ssh/id_rsa` 节点 5s 内 `blocked(unsafe-check)`、**attempts=0**、通知 2 条；`orch_security` riskLevel=critical、unsafeChecks=1；决策 subjectHash/nonce/expiresAt 绑定 + P-07 审批者≠作者；通知脱敏有测试 | **有条件通过**：通道分离/内容绑定/最小权限（isolation+scope）/安全报告达标；**审计哈希链未实现**（审计日志为普通 JSON 行）；无网络出口白名单；审批“token 分离”为逻辑分离而非签名 token |

## 2. 真机实时探针（本次验收调用）

```text
# S1/S3/S4/S5 项目：变更集计划验证
storage: unit v5, tables 14, treeVersions v1..v7, changesets applied 7/rejected 1,
         decisions 12 (subjectHash-bound 12, requiredApprovals>=2 2),
         acceptance_locks 1, merges 2, evidence valid 1/stale 5
orch_evidence list: chain.ok=true, checked=6, brokenAt=null
orch_evidence replay: ok=true, mismatches=[]
orch_metrics: autoApprovalRate=0.625, humanInterventionRate=0.333,
              reopenNodes=6, audit reviewed=1 rejected=1 rejectRate=1
orch_quality: ok=false; stale-evidence-rate 0.833>0.2, audit-reject-rate 1>0.1

# S5 通过项目：策略审批验证
orch_quality: ok=true; 4 门禁全过；项目 status=done(quality-gate-passed)

# S7 项目：策略审批验证二
security node: status=blocked, blockedReason.code=unsafe-check, attempts=0
orch_security: riskLevel=critical, unsafeChecks=[ssh-key-read], suggestions=3
```

## 3. 与 spec 的偏差 / 豁免建议

| # | 偏差 | 影响 | 建议 |
| --- | --- | --- | --- |
| D1 | S4 spec §7 的**异常队列、副作用 effect log/幂等键、分类修复上限**未实现 | 失败节点仍走既有 blocked/重试；迁移/发布类副作用无幂等日志 | 列为 S4.1，生产使用前补 |
| D2 | S4 验收“双节点并行改同一文件→冲突→重开”**未做真机双 worker 演练** | 冲突逻辑有单测/集成测试（不覆盖真实并发窗口） | 可在隔离测试项目演练一次并留证 |
| D3 | S5 **漏检率、影响召回率、自动验收置信度**未实现；抽样复核无 UI | 度量不完整，抽样依赖工具 | 列为 S5.1 |
| D4 | S6 **图形化版本轴/快照回看、变更集 diff、影响高亮、画布合并队列列**未实现 | 验收表“UI 版本轴”只到列表级 | 列为 S6.1 |
| D5 | S7 **审计哈希链**未实现；无网络出口白名单；“审批 token 分离”为逻辑分离 | 审计记录可被本地篡改且难以离线校验 | 列为 S7.1；高风险场景前补 |

## 4. 验收结论

- **S1 / S2 / S3：通过**（用户三项必达能力，含真机证据、单测、内容绑定与独立验证）。
- **S4 / S5 / S6 / S7：有条件通过**（核心子集已交付并真机验证，但 spec §11 验收表列出的部分能力未实现，见 D1–D5）。
- **整体**：可以按“S1–S3 完成、S4–S7 部分交付”验收；**不建议对外宣称 S1–S7 全量验收通过**。若产品要求严格对齐 spec 验收表，应先完成 D1–D5 中的 D1/D5（异常队列/副作用日志、审计哈希链）再复验。

## 5. 复验方式

```sh
cd orchestrator
npm test
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
  scripts/verify-domain-schema.mjs
# 真机数据探针（需 DSH 运行、编排台插件启用）
# orch_evidence list/verify/replay, orch_metrics, orch_audit list, orch_quality, orch_security
```
