# 编排台 P6 开发任务：订阅发布 / 语义修正 / 文件审计 / 容器聚合

> 状态：**P6-01–P6-17 已交付**（离线验收全绿；P6-05/06/07/09/10 随 P5-05 真机复核，P6-13/14/15 真机见验收报告 §3.11–§3.12）。
> 契约：spec §P6-01 ~ §P6-05（`2026-11-17-orchestrator-design.md`）。
> 入口条件：P5 已完成（重载恢复/租约/多项目/压测）；插件可热重载。
> 验证口径：`cd orchestrator && npm test`（441/441）+ `scripts/verify-domain-schema.mjs` + 真机复核。

## 目标与非目标

**目标**：把「读状态」从 2s 轮询换成推送；修正 `readOnly` 与「所有 task 必须执行」的调度语义；所有改变插件状态的操作落**文件**审计日志；容器状态随子节点闭合。

**非目标**：发布打包、locale 全量、图标、会话删除（宿主无 API）。

## 阶段拆分

| ID | 任务 | 产出 | 验收 |
| --- | --- | --- | --- |
| P6-01 ✅ | **订阅发布取代轮询** | `src/host/pubsub.js`（`createHub` + `withPubSub`）；`GET /api/orchestrator/subscribe`（SSE：hello/projects/state/ping/command-result）；`POST /api/orchestrator/command`；客户端 `psConnect/psWaitReady/psWaitState/psSendCommand`，移除 2s 轮询（断连才回退一次 GET） | `test/pubsub.test.js` 6 例；真机：面板打开后无周期性 GET（仅一条首屏快照），命令结果经同一连接回传 |
| P6-02 ✅ | **readOnly 语义修正** | `executorOf()` 不再把 `readOnly` 当 driver 叶子；prompt 写明「仍执行、不得写文件、写范围=无」；attempt 校验 `files ∪ outOfScope` 非空 → `blocked(readonly-violation)` | `test/engine-scheduler.test.js`、`test/engine-attempt.test.js`；真机：test3 `t1`（readOnly）实际执行到 done，证据 `files=[]` |
| P6-03 ✅ | **所有 task 都执行** | 删除 `driver-leaf` 跳过；只有 gate/human 不派发；`orch_node complete` 仅保留给人工/外部产物 | 同上（同一批测试覆盖派发队列） |
| P6-04 ✅ | **操作日志（只落文件）** | `src/host/audit.js`（`createAuditLog`/`withAuditStore`）+ `src/host/audit-files.js`（`<项目>-<id12>/<日期>/{engine,human,ui,agent,system}.log`，JSON Lines，`_global/` 兜底，异步旁路）；**不建存储表、不提供读接口** | `test/audit.test.js` 6 例；真机：`~/.dsh/orchestrator/logs/test3-mwp3lhuo-che/2026-11-21/{engine,human,ui}.log` 均有内容 |
| P6-05 ✅ | **容器状态聚合** | `store.writeNode` 内统一向上聚合（带重入保护）；优先级 blocked/failed > stale > running/verifying/queued > awaiting-human > 全 done→done；全 draft→draft；全 ready→ready；混合→running；`planning` 项目跳过 | `test/store-rollup.test.js` 2 例；真机：P5-05 端到端里根节点随阶段聚合到 `done`，失败时聚合 `blocked` |
| P6-06 ✅ | **规划 schema 内联** | planner prompt 内联计划 schema 速查 + 禁止读插件源码猜 schema | `test/plan-prompt.test.js` 3 例；真机：2.6M token/40+ 步未出计划 → 176k token/5 步出 15 节点合法计划 |
| P6-07 ✅ | **并发写入归属扩窗** | 归属集合加入「attempt 时间窗重叠」的其它节点 scope；prior-attempt 不背锅 | `test/engine-attempt.test.js` +3 例；真机：`impl-note-model` 越界误判修复 |
| P6-08 ✅ | **orch_retry 工具** | `blocked → ready` 走状态机 unblock，agent 可自行重试 | `test/tools.test.js` +1 例；真机：用 `orch_retry` 解除两次误判阻塞 |
| P6-09 ✅ | **claim 归属兜底** | claim 声明了具体文件时，未声明的越界文件记 `unclaimedChanges` 不阻断；承认越界仍阻断；空声明不能绕过 | `test/engine-attempt.test.js` +3 例；真机：主会话并行写文档不再误杀 |
| P6-10 ✅ | **容量口径修正** | 调度容量只统计叶子，容器（P6-05 后为 running）不占 worker 名额 | `test/engine-scheduler.test.js` +1 例；真机：修复后叶子恢复派发，e2e 15/15 done |
| P6-17 ✅ | **人工门禁改审批员** | 计划审批门禁与普通 gate/human 节点都交给审批员子代理：读计划摘要/节点信息/checks/上游证据，返回通过或驳回+理由；计划被驳回回传规划代理重改；审批员不可用时保留人工审批。`orch_submit_result` 放行非 system 的 gate/human；驳回落 `blocked(gate-rejected)` | 单测 +14（plan-approver 8 / scheduler 1 / attempt 3 / claim 2）；真机 §3.14：自动批准+审批链路 done，含一次真实驳回计划 |
| P6-16 ✅ | **隔离工作区** | `settings.isolateWorktrees`：可写节点在 `.orchestrator/iso/<node>-<attempt>` 副本执行（复制源码、链接 node_modules、跳过 .git/.orchestrator），验收通过后按 scope 回写主工作区（逐文件 hash 冲突检测 → `merge-conflict`），失败/中止清理副本；一次性隔离会话不污染人工对话 | 单测 10 例（isolation 4 / attempt 3 / sessions 2 / tools 1）；真机 §3.13：隔离执行 + apply + 清理全流程 |
| P6-14 ✅ | **受阻通知** | 节点落到 blocked/failed 时写 `node-blocked` 通知（按节点去重），消息带真实失败码/尝试次数/动作提示，走既有通知限流唤醒驱动 | 单测 1 例；真机 §3.12：NOTIFY_PROBE 受阻 → 通知入库并 delivered |
| P6-15 ✅ | **orch_project delete** | agent 可删项目：工作区校验 + 级联删除 + `engine.forgetProject` 运行时收口 | 单测 1 例；真机 §3.12：删除探针项目、`removed` 统计、孤儿行 0 |
| P6-13 ✅ | **画布耗时埋点** | 真实数据路径记录 `ui:canvas:perf`（adapt/set-data/initial-view/fit，ms+节点数+缩放）写 `ui.log`，用于 200 节点真机量化 | 真机实测（§3.11）：首屏 119.7/122.8ms、fit 3.8ms |
| P6-12 ✅ | **turn 失败快速检测** | turn 端口同时读子会话 agent `status`：running→idle 无 claim、或宽限期(5s)内一直 idle → `no-claim` 立即失败；attempt 映射节点失败码、retry 按 auto 分类 | 单测 +4（turn-port 3、attempt 1）；真机崩溃场景不可控，代码路径与 P5-05 的 7 分钟空转同源 |

## 关键设计

1. **推送而不是轮询**：任何 store 写入成功后 `withPubSub` 发布 `project-dirty`，hub 120ms 去抖重建 `state` 再推；项目增删发布 `projects-dirty`。命令通道只回 `accepted`，执行结果以 `command-result` 事件回传（无订阅者时降级为响应内联结果）。
2. **订阅通道与引擎 tick 解耦**：`ENGINE_TICK_MS=2000` 仍是宿主调度循环，SSE 只负责把 tick 之后的变化推给 UI。
3. **审计唯一持久化形式是文件**：用户明确「不写存储表 audit，写文件就行了」；`detail` 有界（≤2000 字符），不落凭据/完整会话 id；写失败不影响命令响应。
4. **只读 ≠ 不执行**：能读写由任务内容（`readOnly`/`scope`/验收）决定，不由类别决定是否跳过；只读任务任何文件改动判违规。
5. **容器状态由引擎侧聚合**：容器聚合直接 `writeNode`，不经过状态机（终态写者仍是引擎）；`planning` 阶段跳过，避免计划驳回后容器被写成 `ready`。

## 部署与热更

- 宿主/客户端都在插件内：`plugin_manager set_plugin include:orchestrator enabled:false → true` 即完成重载，无需重启 DSH。
- 已知副作用：P5-01 自动恢复会把 `running` 且已批准计划的项目重新拉活（重载后画布出现多个「运行中」属预期）。

## 遗留与真机复核清单

| 项 | 说明 | 复核方式 |
| --- | --- | --- |
| 容器聚合真机 | 离线 2 例已过；需一次真实节点写入触发（test3 `t1` done 后 `root`/`ph1` 应变 done） | 面板操作后读 storage `nodes[].status` |
| `readonly-violation` 真机 | 仅单测覆盖（P5-05 §3.8 实测：真实模型遵守只读约束、拒绝写入，未触发违规码） | 需构造绕过约束的写入才能正向验证 |
| SSE 网络级证据 | UI 无法区分「推送」与「断连回退一次 GET」 | 抓请求：首屏 1 条 `state`，后续变化均为 `state` 事件；无 2s 周期 GET |
| P5-04 画布 200 节点 | 存储压测已达标；画布首屏/平移为真机项（本次 20 节点项目交互流畅，未做 200 节点） | 200 节点项目打开/平移/缩放帧率 |
