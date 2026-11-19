# 编排台 P4 开发任务：对话与影响传播

> 状态：**进行中**。P3（自动执行引擎）已离线端到端验收；P4-01–P4-04 已交付，P4-05（影响卡 UI 与验收）起未开始。
> 契约：`docs/superpowers/specs/2026-11-17-orchestrator-design.md` §5.3 / §9 / §11.10 / §13.1；冲突以 spec 为准。
> 入口条件：项目 `running` 或 `awaiting-approval`，节点 `version` 已知；变更来自节点会话 / 主 agent。

## 目标与非目标

**目标**：节点会话/主 agent 对既有节点的变更先落 `proposals`（spec/contract/structure/scope），宿主按 §9.2 计算影响面并出影响卡；人工审批后由宿主执行传播（stale/重排/门禁），越界/结构性变更走 `sys:gate-*`；拒绝理由回话、snooze 不丢。

**非目标（P5）**：git 环境分配、多项目并行、200 节点压测、真机全链路。

## 阶段拆分

### P4A 影响计算与提议存储

| ID | 任务 | 产出 | 依赖 | 验收 |
| --- | --- | --- | --- | --- |
| P4-01 ✅ | **影响面计算** | `src/host/engine/impact.js`：变更分类（spec/contract/structure/scope/impl/evidence）、上下游/兄弟 BFS（depends/consumes/verifies/父子/同父/同契约）、距离去重 + 原因标注、首跳 `impactCount`、`decidePropagation`（maxImpactAuto / 跨 phase / running / 结构删减 / origin=propagation 不再传播） | — | **已实现**：`test/engine-impact.test.js` 5/5；`npm test` 367/367 |
| P4-02 ✅ | **proposals 存储与生命周期** | 域升 v3（兼容 v1/v2）：`proposals` 表（proposalId 主键，pending/snoozed 不淘汰、终态 500/项目）；`{status:pending/approved/rejected/expired/snoozed/superseded}`、同 `(nodeId,changeClass)` pending 合并、24h 过期、`expectedVersion` 陈旧拒绝；`summarize` 未决摘要 | P4-01 | **已实现**：`test/engine-proposals.test.js` 7/7；`npm test` 374/374；verifier 17/17（v3 兼容 v1/v2、真实 v1 文件 0 invalid） |
| P4-03 ✅ | **orch_impact / orch_propose 工具** | 只读 `orch_impact`（预演不落库）；`orch_propose`（写 proposal + blastRadius 影响卡数据）；`orch_node` 对既有节点的结构/契约/human-only 字段返回 `needs-human`；`GET /impact` + `POST /proposal` 路由 | P4-02 | **已实现**：`test/tools-p4.test.js` 5/5、`test/routes-p4.test.js` 3/3；`npm test` 382/382 |
| P4-04 ✅ | **传播执行与门禁** | 批准后宿主执行：patch 应用 + spec version bump + contract `freezeState:pending/frozenVersion+1`、下游 stale、`sys:gate-*` 生成（人工门禁）、结构删减 `maxStructuralDeletes`、running 不打断（queued 回 ready）、`appliedAt/effect` 幂等 | P4-03 | **已实现**：`test/engine-propagation.test.js` 4/4、`test/routes-p4.test.js` 4/4；`npm test` 387/387；verifier 17/17 |
| P4-05 | **影响卡 UI 与验收** | 节点会话 amber 影响卡（受影响 pill / 走影响审批 / 稍后）、详情「依赖与影响」区、待办计数与 snooze 徽标；离线 e2e + 真机清单 | P4-04 | 画布/详情可读真实影响面；snooze 不丢；拒绝理由可见；e2e 全绿 |

## 关键不变量

1. 既有节点的结构/契约/scope/human-only 字段变更**只能** `orch_propose` + 人工批准；agent 工具直接改返回 `needs-human`。
2. 影响面一次传播只执行一跳全量；`origin='propagation'` 不再二次传播；同 `(proposalId,nodeId)` 只落一次。
3. running 节点不打断：已完成不动、running 等完成、queued 回 ready。
4. 契约变更跨 phase 子树、impactCount 超阈值、结构删减超限、涉及 running → `sys:gate-*` + 受影响分支 `blocked(gate-pending)`。
5. pending proposal 24h 过期；拒绝理由写事件并通知提交方；snooze 2h 不丢待办。

## 建议实施顺序

`P4-01–P4-04（已完成）→ P4-05`。
