# 计划拆分稳定性验收（v2 提示词 + 确定性 id）

> 目标：**相同工作区 + 相同需求 → 计划结构可复现**，不再「抽卡式拆分」。
> 方法：在 GUI 里新建 3 个全新项目，填同一段需求，点「生成计划」，比较持久化后的计划树。
> 日期：2026-11-24；模型：DeepSeek-V4.1-Flash（reasoning max）；工作区：本仓库根。

## 1. 被测链路

`GUI「生成计划」→ POST /api/orchestrator/plan/draft → ensurePlanner（项目主控会话，cwd=项目目录）→ 规划 prompt（注入工作区画像 + 指纹 + 现有计划）→ agent 调 orch_scan / orch_plan → V1–V24 校验（含 V22 需求覆盖）→ 计划审批员 → 门禁`。

## 2. 验收数据

### 2.1 第一轮（A/B/C）：v2 提示词 + L2 注入 + V22，id 仍用「语义名」

同一需求、三个全新项目：

```
pair 稳定性验收A vs 稳定性验收B: nodeIdJaccard=1.000 taskIdJaccard=1.000 scopeJaccard=0.500 taskCount=3/3
pair 稳定性验收A vs 稳定性验收C: nodeIdJaccard=0.556 taskIdJaccard=0.200 scopeJaccard=0.500 taskCount=3/3
pair 稳定性验收B vs 稳定性验收C: nodeIdJaccard=0.556 taskIdJaccard=0.200 scopeJaccard=1.000 taskCount=3/3
```

| 项目 | 任务数 | 任务 id | 阶段 | 需求 |
| --- | --- | --- | --- | --- |
| A | 3 | `t-search-filter-core` / `t-search-filter-ui` / `t-search-filter-tests` | p-core / p-ui / p-test | R1–R4 |
| B | 3 | 同 A | 同 A | R1–R4 |
| C | 3 | `t-search-filter-clear` / `t-search-filter-controls` / `t-search-filter-tests` | 同 A | R1–R4 |

结论：**任务数、阶段、需求覆盖已稳定**（3/3/3、p-core/p-ui/p-test、R1–R4），但 C 用了同义词（clear/controls）造 id，任务 id Jaccard 掉到 0.2，scope 划分也因 A 多算了 `style.css` 只有 0.5。

### 2.2 第二轮（D/E/F）：id 改为「从 scope 文件名推导」

修复 `§3.5`：任务 id = `t-<主 scope 文件名 slug>`（`app.js→t-app`、`index.html→t-index`、`app.test.mjs→t-app-test`），不再用功能词。三个全新项目复测：

```
pair 稳定性验收D vs 稳定性验收E: nodeIdJaccard=1.000 taskIdJaccard=1.000 scopeJaccard=1.000 taskCount=3/3
pair 稳定性验收D vs 稳定性验收F: nodeIdJaccard=1.000 taskIdJaccard=1.000 scopeJaccard=1.000 taskCount=3/3
pair 稳定性验收E vs 稳定性验收F: nodeIdJaccard=1.000 taskIdJaccard=1.000 scopeJaccard=1.000 taskCount=3/3
```

| 项目 | 任务数 | 任务 id（全部一致） | scope（全部一致） | 阶段 | 需求 |
| --- | --- | --- | --- | --- | --- |
| D | 3 | `t-app` / `t-index` / `t-app-test` | app.js / index.html / app.test.mjs | p-core / p-ui / p-test | R1–R4 |
| E | 3 | 同 D | 同 D | 同 D | R1–R4 |
| F | 3 | 同 D | 同 D | 同 D | R1–R4 |

三个计划的任务边界（文件划分）、任务 id、阶段结构、需求覆盖**完全一致**（Jaccard 全 1.000）。

## 3. 残余差异（不影响结构稳定性）

- 任务标题文字：`实现…检索逻辑` / `实现…检索与视图接线` / `实现检索核心与筛选接线`（同义表述）。
- acceptance 命令文本与条数不同（都是可复跑命令，且 V22 与审批员实测可执行）。
- 需求条目的 statement 措辞不同（R1–R4 数量与语义一致）。
- 依赖边：D 多一条 `t-index→t-app`，E/F 为 `t-app-test→t-app` + `t-app-test→t-index`；两种都无环、首波均可行。
- 根节点标题：有的取项目名、有的取需求摘要（id 固定 `root`）。

这些都是生成式文本层差异；任务树的结构层（id/scope/数量/阶段/覆盖）已可复现。

## 4. 如何复跑验收

```bash
# 新建 3 个项目 → GUI 各点一次「生成计划」→ 等待 planVersion=1
node orchestrator/scripts/plan-stability-compare.mjs \
  --names 计划A 计划B 计划C
# 判定：taskCount 一致 + taskIdJaccard/scopeJaccard ≥ 0.9 → STABLE；否则 DRIFT；退出码非 0
```

脚本只读 `~/.dsh/storages/orchestrator.json`，不写库、不启动引擎；支持 `--storage` 指向其它存储文件。

## 5. 备注

- 本次验收中计划审批员对低风险计划自动批准，引擎随即派生 worker 执行任务，改动了 `examples/quick-notes/app.test.mjs`；已回滚，6 个临时项目已删除。
- L4「按指纹复用旧计划」按产品决定**不做**：命中缓存会固化错误计划，且跳过生成/校验/审批，错误无法被修正；稳定性由「规则化拆分 + 确定性 id + V22 覆盖校验 + 人工审批」保证。
