# 编排台 P5 开发任务：韧性

> 状态：**已完成**。P3/P4 已离线验收；P5-01–P5-05 全部交付，P5-05 端到端真机链路见 `p3-acceptance-report.md` §3.6。
> 契约：spec §8.9 / §8.10.4 / §12.2 / §15.2(P5) / §15.3(8,9,10,11)。
> 入口条件：项目 `running`、已批准计划；插件可重载/应用重启。

## 目标与非目标

**目标**：插件重载/应用重启后自动恢复运行中项目（不因重启判 failed）；驱动租约续期与 not-driver 语义；多项目并行调度；200 节点存储/画布压测达标；示例项目端到端交付。

**非目标（P6）**：发布打包、AX/对比度审计、locale 全量、图标。

## 阶段拆分

| ID | 任务 | 产出 | 依赖 | 验收 |
| --- | --- | --- | --- | --- |
| P5-01 ✅ | **重载自动恢复** | host-engine `resumeAll()`：宿主加载时为每个 `running`+已批准项目 ensure driver → heartbeat → recovery 对账 → controller.start；插件卸载 dispose；turn 端口可注入轮询参数 | P4 | **已实现**：`test/engine-resume.test.js` 2/2（自动继续/跳过 paused 与未批准/幂等/驱动不可用降级）；`npm test` 391/391 |
| P5-02 ✅ | **驱动租约续期** | 引擎 tick/人工动作时心跳续租（30s/90s）；租约过期自动 reacquire（ensureDriver）；not-driver 覆盖所有人工动作 | P5-01 | **已实现**：`test/engine-lease-renewal.test.js` 2/2（tick 30s 窗口续租、过期后人工动作先续租、controller 层非 holder not-driver）；`npm test` 393/393 |
| P5-03 ✅ | **多项目并行** | 每项目独立 controller/调度/通知桶；scheduler `capacity` 接入运行时上限；项目间隔离（scope/预算/租约互不影响） | P5-01 | **已实现**：`test/engine-multiproject.test.js` 2/2（双项目并行 attempt/session 隔离、暂停互不影响、预算隔离）；预算 reserve 改为 `store.mutateProject` 串行读改写（并发竞态修复）；`npm test` 395/395 |
| P5-04 ✅ | **200 节点压测** | 存储：200 节点/边生成 + state 读取/写入耗时/attempt 保留；画布：真机埋点 `ui:canvas:perf` + 真实 200 节点项目打开/适应画面 | P5-03 | **已实现（离线 + 真机）**：存储 200 节点 write=487ms / list<1ms / planTick=8ms / state=143KB；真机画布 adapt 0.3–0.5ms、首屏 set-data 119.7/122.8ms、initial-view ~1ms、fit 3.8ms（见验收报告 §3.11） |
| P5-05 ✅ | **端到端示例项目** | `examples/quick-notes/` 零依赖示例 + 真机全链路：一句话需求 → 规划代理 15 节点计划 → 人工审批 → 引擎真实模型执行 → **15/15 done**，`node --test` 11/11 通过；报告见 `p3-acceptance-report.md` §3.6 | P5-04 | **已实现**：全部叶子 done、attempt 证据可追溯、审批/引擎/UI 审计落文件、评审节点独立发现 2 个问题 |

## 关键不变量

1. 重载/重启**不判 failed**：在途 attempt → interrupted → 节点 blocked(interrupted)，人工/`autoRetryOnLoad` 恢复。
2. 自动恢复只针对 `running` 且 `approvedPlanVersion` 存在的项目；paused/awaiting-approval 不自动启动。
3. 驱动租约只允许一个 holder；人工动作非 holder → `not-driver`；自动恢复用 ensureDriver 重新取活会话。
4. 多项目共享宿主容量（maxActiveSubagents-2），但预算/租约/通知按项目隔离。
5. 200 节点只做读取/渲染压测，不做后台无人值守。

## 建议顺序

`P5-01 → P5-02 → P5-03 → P5-04 → P5-05`。
