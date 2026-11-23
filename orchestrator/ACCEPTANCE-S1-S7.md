# 编排台 S1–S7 验收报告（spec §11 全量表）

- 验收日期：2026-11-23
- 验收对象：`@liyuera/dsh-orchestrator` v2 四层版本化图谱（S1–S7），存储域 **v6**
- 依据：`docs/superpowers/specs/2026-11-23-orchestrator-v2-versioned-graph.md` §11 验收表
- 方法：独立复核单测/集成测试、真机存储与工具输出、真机 UI 走查；不采信实现者自述

## 0. 回归基线（本次验收重跑）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 全量测试 | `cd orchestrator && npm test` | **611/611** |
| 领域契约 | `ELECTRON_RUN_AS_NODE=1 ".../DeepSeek Harness" scripts/verify-domain-schema.mjs` | **26/26** |
| 审计哈希链 | `node scripts/verify-audit-chain.mjs` / `orch_audit verify-log` | **PASS**（files=80, lines=23734, broken=0） |
| 语法 | `node --check`（136 个 js/mjs） | 全部通过 |
| 卫生 | `console.log` / `TODO|FIXME`（src/host + client + index） | 0 / 0 |
| 存储域 | `~/.dsh/storages/orchestrator.json` | unit **v6**，16 张表，v1–v5 兼容打开 |

## 1. 验收矩阵（逐项对照 spec §11）

| 阶段 | spec 验收口径 | 实测证据 | 结论 |
| --- | --- | --- | --- |
| **S1** 版本化树/变更集/需求/失效 | 单测覆盖；旧项目打开无损；计划 v1→v2 变更集与失效标记真机可见 | 领域 v6 迁移后 16 张表；「变更集计划验证」tree_versions v1–v7 哈希连续、changesets 7 applied + 1 rejected、req-cp-1 active、12 条决策全部 subjectHash 绑定；单测覆盖树哈希/diff/追踪/失效 | **通过** |
| **S2** 证据链/只读验收/重放 | 真机：改需求→证据 stale→完成量下降；重放一致 | `orch_evidence list`：6 条证据链 `ok=true checked=6`；`replay` → `ok=true mismatches=[]`；变更集 apply 后证据 stale、进度 1→0；`acceptance-tampered` 守卫单测 | **通过** |
| **S3** 策略审批/双人复核/抽样/盲评 | 真机低风险自动批、高风险升级、篡改 subject 被拒 | 低风险变更集 policy 自动 approve+apply；critical escalate→human 1/2→2；`verifyDecision` 篡改/主题漂移/过期/自证拒绝测试；audit review 落 reject（误放）；盲评子代理独立会话 approve | **通过** |
| **S4** 合并队列/集成验证/异常队列/副作用日志/修复上限 | 双节点并行改同一文件→合并冲突→重开闭环 | 延迟合并队列（queued→merging→applied/conflict/failed + integration）；拓扑排序；验收锁+5s sweep+漂移重验；**真机冲突闭环**：外部改动 → merge=conflict + 异常队列 `scope-conflict/open` + effect=failed → `orch_retry` → exception resolved + merge=applied + effect=done + 节点 done；effect log 幂等键；异常队列按类+REPAIR_LIMITS，重试自动 resolve；修复上限沿用 retry/continuation 策略 | **通过** |
| **S5** 度量与抽样审计 | 指标可在 UI 查看；抽样复核回写 | 质量报告含证据覆盖/失效/误放/集成失败/自动验收置信 5 门禁 + 漏检率/影响召回率/重开成本/人工介入率；项目详情真机显示门禁与三项补充指标；`orch_audit review` + UI 按钮回写 audit-review 决策（reject=误放，rejectRate=1）；采样队列确定性 | **通过** |
| **S6** UI 版本轴/变更集/证据/审批卡 | 真机走查 | 总览汇总条（16 项目/8 运行/1 完成/1 暂停/1 质量失败/5 待人工）+ 质量徽标；详情真机走查「版本与变更（版本轴快照回看/变更集 ops diff/进度 before→after/需重开数）、证据链（可信等级 E1–E3+重放按钮）、待审批变更集卡、质量门禁、审计与复核、安全策略（清单）、合并记录/验收锁」；合并队列数显示在项目头部 | **通过** |
| **S7** 审批通道分离/审计哈希链/安全评审 | 安全清单通过 | 审批决策仅由策略/审批服务写（worker 无写入口）+ subjectHash/nonce/expiresAt 绑定 + P-07；危险命令在执行前拦截（真机 0 attempt）；通知脱敏；`orch_security` 安全清单 6 项全 ok（含 audit-hash-chain）；审计日志逐行 prevHash/hash，`orch_audit verify-log` 与离线脚本均 PASS；最小权限（isolation+scope+readOnly） | **通过** |

## 2. 真机实时探针（本次验收）

```text
# S4 冲突→重开闭环（审批员验证项目，mergeQueue+isolateWorktrees）
外部改动 examples/quick-notes/conflict-rehearsal-3.md（节点 attempt 运行中）
→ node blocked(merge-conflict)
→ merges: status=conflict conflicts=[conflict-rehearsal-3.md]
→ exceptions: scope-conflict / merge-conflict / open
→ effects: merge:...:attempt-b649... status=failed
→ orch_retry：resolvedExceptions=[exc-...]，node ready
→ 重跑：merges applied，exception resolved(manual-retry)，effect done
→ acceptance_locks: 文件 sha256 锁；node done

# S5 度量/门禁（变更集计划验证）
orch_quality: ok=false
  evidence-coverage 100% ✓ / stale 83% ✗ / audit 100% ✗ /
  integration-failure 0% ✓ / auto-acceptance-confidence 0% ✗（阈值≥50%）
  漏检率 100% · 影响召回率 67% · 自动验收置信度 0%
orch_metrics: autoApprovalRate=0.625, humanInterventionRate=0.333, reopenNodes=6,
              audit reviewed=1 rejected=1 rejectRate=1
# 另一项目「策略审批验证」→ quality-gate-passed 自动 done

# S7 审计链/安全清单
orch_audit verify-log: ok=true files=80 lines=23734 broken=[]
orch_security: riskLevel=critical（含历史 unsafe 节点项目）/ 演练项目 medium
  checklist: approval-separation ✓ content-binding ✓ least-privilege ✓
             dangerous-command-guard ✓ notification-redaction ✓ audit-hash-chain ✓
  checklistOk=true
```

## 3. 偏差与残余风险（不影响验收结论）

| # | 项 | 说明 | 建议 |
| --- | --- | --- | --- |
| R1 | 历史审计日志 | 哈希链启用前的旧日志作为 legacy 前缀跳过（新记录全部上链）；离线校验统计 legacy 数 | 如需全量链，可对历史日志另存快照/归档说明 |
| R2 | 合并队列并发重排 | 队列按依赖拓扑深度排序；同层冲突走「冲突→异常→重试」闭环（真机验证），无运行时重排 | 高并发场景可后续做同层重排 |
| R3 | 抽样复核 UI | 已接项目详情按钮+route；无独立审计队列页面 | 可选 S6.1 |
| R4 | 网络出口白名单 | 未实现（spec §10 S7 未列此项；当前靠危险命令扫描+isolation） | 高风险部署前补 |
| R5 | 命令级证据重放 | 重放到记录哈希/命令哈希/验收项/依赖锁级别，未重跑命令 | 可选增强 |

## 4. 验收结论

- **S1–S7 全部通过** spec §11 验收表。
- 关键门禁：611/611 单测、26/26 领域契约、审计链 PASS、真机冲突闭环/质量门禁/安全清单/审计链均有实证。
- 残余风险见 R1–R5，均不影响本次验收结论；建议按产品风险决定是否排期加固。

## 5. 复验命令

```sh
cd orchestrator
npm test
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
  scripts/verify-domain-schema.mjs
node scripts/verify-audit-chain.mjs
# 真机探针：orch_evidence list/verify/replay、orch_metrics、orch_quality、
# orch_audit verify-log、orch_security、orch_effect list、orch_exception list
```
