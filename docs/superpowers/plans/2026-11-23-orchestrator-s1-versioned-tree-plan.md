# S1 实施计划：版本化树 + 变更集 + 需求追踪 + 失效传播

- 依据：[`../specs/2026-11-23-orchestrator-v2-versioned-graph.md`](../specs/2026-11-23-orchestrator-v2-versioned-graph.md) §2–§3、§11
- 目标：把「当前树」升级为「版本化树 + 变更集」，为需求变更、完成量重算、重开流程提供地基。
- 兼容：领域 v3 → v4（只新增表），旧项目打开无损；旧 `proposals` 保留。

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

## 里程碑

- **M1（本阶段代码）**：S1-01–S1-08 + 单测。领域可打开、旧项目无损、纯模块可复用。
- **M2**：S1-09–S1-11 + 单测/真机。计划提交走变更集、失效传播闭环。
- **M3**：S1-12 UI + 真机验收（版本轴、变更集 diff、失效/重开、进度）。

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
