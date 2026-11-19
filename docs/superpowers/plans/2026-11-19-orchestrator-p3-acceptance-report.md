# 编排台 P3 验收报告（离线集成 + 真机清单）

> 状态：**离线端到端验收通过；真机（真实模型 turn）待执行**。
> 范围：P3-01–P3-15。离线验收用真实 store/scheduler/executor/controller/governor/recovery 串联，
> 仅以脚本化 `sendTurn` 代替模型；host 侧 `sendTurn`（`subagents.sendMessage` + claim 轮询）已有
> 单测，但真实模型闭环未在本轮执行。

## 1. 离线端到端（`test/engine-e2e.test.js`，6/6）

| # | 场景 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | 3 波依赖链（t1→t2→t3）自动跑完 | ✅ 全部 `done`，3 条 attempt 均 `completed`，session/证据/checks 可追溯 | 同一会话复用；scope 内文件写入被 checks 验证 |
| 2 | 验收不达标 → 同会话 continuation | ✅ 第二轮修复后 `done`；**同一 attempt**（`correctionRounds=1`，attemptNo 不增） | 失败 check → 结构化 continuation prompt |
| 3 | 连续崩溃 4 attempt | ✅ `failed(crash)`，attempts=4（初次+3） | timeout 失败码计入崩溃预算 |
| 4 | 越界写 | ✅ `blocked(scope-violation)`，立即停派发、不进入 continuation | 归属三分：本节点越界=violation；其它在途节点 scope 内=foreignChange |
| 5 | 预算耗尽 | ✅ 项目 `paused(budget-exhausted)`，**无节点 failed** | attempts 预算 1，第二个 attempt 被 reserve 拒绝 |
| 6 | 重载对账 | ✅ 在途 attempt → `interrupted`，节点 `blocked(interrupted)`（不 failed）；重复对账幂等 | 第二次 reconcile 无写入、attempt 不变 |

`npm test`：**362/362 全绿**；schema verifier 16/16。

## 2. 本轮验收发现并修复的问题

1. **批准计划后容器仍 `draft`，§8.1「祖先链无 draft」会把全部叶子挡在就绪外**。
   修复：`approvePlan` 批准时把整张非 system 树的 `draft` 统一置 `ready`（容器 ready 不参与派发）。
2. **越界写只记录不阻断**（`outOfScope` 未归属）。修复：attempt 验收阶段做归属三分
   （其它在途节点 scope 内 → `foreignChanges`；其余 → `violations`），violation 立即
   `blocked(scope-violation)`，不进入 continuation。

## 3. 真机验收清单（需要你操作）

前置：**Cmd+R 刷新 GUI / 重启 DSH**（host+client 都改了）；准备一个已批准计划的项目（状态 `running`）。

1. 打开项目 → 项目卡点「暂停/停止/继续」：应有真实引擎请求与 toast；画布 modechip 随快照变化。
2. 点「继续/恢复」启动引擎（等价 `POST /api/orchestrator/engine {action:'resume'}`）：
   观察 2s 轮询——节点依次 `queued → running → verifying → done`，卡片出现 attempt/失败/停滞信息。
3. 详情 tab：最近 attempt（序号/触发/结束原因/失败/continuation）、证据（改动/删除/范围外/checks）、预算行。
4. 失败路径：让一个节点 checks 失败 → 同会话 continuation（≤5 轮）→ 耗尽 `awaiting-human` + 提醒。
5. 越界：在节点 scope 外写文件 → 节点 `blocked(scope-violation)`。
6. 预算：在项目 `settings.budget.attempts` 设小值 → 超限后项目 `paused(budget-exhausted)`，节点不 failed。
7. 停止：执行中点「停止」→ 在途 turn 中止、节点 `blocked(stopped)`、项目 `paused(stopped)`；节点会话仍可打开（未销毁）。
8. 重载：执行中刷新插件/重启 → 未完成 attempt 变 `interrupted`、节点 `blocked(interrupted)`（不是 failed），人工确认后可恢复。
9. 全程 `orch_status`/画布信息可读；token/attempts 在详情预算行可见。

## 4. 未覆盖/已知风险

- **真实模型 turn 未跑**：claim 工具 → 引擎轮询 → 验收的真实链路（`subagents.sendMessage` + `claim.claimedAt`）只有单测；需真机确认。
- **容器状态未聚合**：批准后容器 `ready` 不再随子节点推进；P3-14 的运行时展示以叶子为准，容器状态聚合/进度留给 P4/P5。
- `stalled` 升级通知的真机链路（watchdog→ping→escalate）只有单测。
- 多项目并发、驱动租约续期、200 节点压测属 P5。
