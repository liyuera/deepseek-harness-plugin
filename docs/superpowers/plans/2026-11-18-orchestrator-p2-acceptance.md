# 编排台 P2 人工验收清单（计划闭环）

> 版本：P2（spec v0.5.0）· 参考设计：`docs/superpowers/specs/2026-11-17-orchestrator-design.md` §6/§7/§8.10/§13 · 原型：`docs/superpowers/mocks/orchestrator-ui.html` v0.5.0
> 自动化已绿：`cd orchestrator && npm test`（209/209；P2.5 全局总览已合入）。本清单只列必须在真机 GUI 上人工看/点的项。

## 0. 前置

- [ ] **0.1 重启 DSH**：P2 host 新增 `orch_scan` / `orch_plan` 工具与 `POST /api/orchestrator/action` 路由；host 只在启动时装配，必须退出重开，不能只刷新页面。
- [ ] **0.2 确认插件已安装**（link: 安装即可，无需重新 add）。
- [ ] **0.3 左栏「编排台」**（P2.5 起不需要先打开工作区会话），确认项目总览/画布/面板正常。

## 1. `orch_scan` 工作区画像

- [ ] **1.1** 在会话里让 agent 调 `orch_scan`：返回 `cwd/name/packageName/scripts/dirs/rootFiles/readme/git.branch` 等有界字段；不返回凭据/环境变量，不跑子进程。
- [ ] **1.2** 传 `path: "../outside"` 返回 `invalid-path`，不读工作区外。

## 2. `orch_plan` 计划校验与提交

- [ ] **2.1** 让 agent 用 v0.5 组合提交计划（project → phase → task/cat），成功返回 `planVersion`、`gateNodeId=sys:plan-approval-v1`、`status=awaiting-approval`。
- [ ] **2.2** 画布出现 `计划审批 v1` 门禁节点（kind gate、system），节点状态 `awaiting-human`；顶部强提醒横幅显示它，面板警示条可点「去处理」。
- [ ] **2.3** 计划节点全部是 `draft`，没有任何叶子被置 `ready`；项目状态 `awaiting-approval`。
- [ ] **2.4** 提交一个旧 kind（如 `api`）、缺 scope、`sys:` 前缀 id、依赖环：返回 `invalid-plan` + `rule`（V15/V8/V18/V5），**不产生任何节点/边写入**。
- [ ] **2.5** `orch_status` 能看到计划节点、门禁节点、project.status/planVersion。

## 3. 详情审批面

- [ ] **3.1** 画布点横幅或门禁节点 → 详情 tab：显示计划版本、节点/叶子数、checks 全量、写范围并集、首波节点、attempts/token 估算、风险项。
- [ ] **3.2** 「批准计划」→ 成功 toast；门禁 `done`、全部非系统叶子 `ready`、项目 `running`、`approvedPlanVersion=planVersion`；详情变「已批准」说明。
- [ ] **3.3** 再 `orch_plan` 提交新计划 → planVersion+1、旧门禁 `cancelled`、新门禁 `awaiting-human`、`approvedPlanVersion=null`；项目回 `awaiting-approval`。
- [ ] **3.4** 新门禁详情点「驳回」（填理由）→ 门禁 `cancelled(lastFail=理由)`、项目回 `planning`、无 ready 叶子。
- [ ] **3.5** 审批按钮只出现在 `sys:plan-approval-v*` 且项目 `awaiting-approval` 时；其它节点详情只读。
- [ ] **3.6** 批准请求带错误 `expectedVersion` → 返回 `stale-plan` 上抛 toast，不写状态。

## 4. 回归/边界

- [ ] **4.1** P2.5 起项目/审批是全局面：跨工作区会话也能列出/打开/审批项目；但 `session/open` 仍只接受属于项目 workspace 的 live driver（跨工作区时走 `session/ensure`，不应 403 到 UI）。
- [ ] **4.2** `orch_plan` 校验失败后旧图/旧门禁不被破坏。
- [ ] **4.3** P1 旧数据（旧 kind）仍能打开/画布显示；P2 新计划只接受 v0.5 组合（旧 kind 在计划里报 V15）。
- [ ] **4.4** 无执行引擎：批准后没有节点自动运行/派发（P3 才接调度器），这是预期。

## 5. 已知边界（不算失败）

- `replace-subtree` 模式 P2 明确返回 `unsupported-mode`；v1 用 `merge`（按 id upsert）。
- 计划提交不是存储事务：校验失败零写入；极端情况下存储写失败可能留下部分已写节点（P3 再补批量事务/回滚）。
- 审批只允许 human 客户端通道；agent 工具没有 approve/reject。
