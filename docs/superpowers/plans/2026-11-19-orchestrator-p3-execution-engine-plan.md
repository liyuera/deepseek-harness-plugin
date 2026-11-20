# 编排台 P3 开发任务：自动执行引擎

> 状态：**P3 完成（离线端到端 + 真机验收均通过）**。P3-01–P3-15 全部实现；真机验收见 `2026-11-19-orchestrator-p3-acceptance-report.md` §3.1–§3.9（含 P5-05 端到端、计划 v2 增量、readonly 探针）。
> 契约：`docs/superpowers/specs/2026-11-17-orchestrator-design.md` §8 / §8.10 / §10 / §13；本文只拆任务，冲突以 spec 为准。
> 入口条件：项目 `status=running` 且 `approvedPlanVersion` 存在；叶子 `ready`；驱动会话 live 或可恢复。

## 目标与非目标

**目标**：批准后的计划由确定性引擎自动跑完；节点会话只创建一次、attempt = 会话上的一个 turn；模型只 claim，引擎跑 checks/基线证据后写终态；失败可重试、可 continuation、可恢复、可暂停/停止，预算可计。

**非目标（P4/P5）**：
- 影响传播 / `orch_propose` / 影响审批（P4）；
- git 分支/worktree 环境分配与 release 门禁（P4/P5）；
- 多项目并行执行、后台无人值守（P5/v1.5）；
- 完整 200 节点存储压测、跨进程恢复压测（P5）。

## 阶段拆分

### P3-00 前置：项目主控会话（已在 P2.6 落地）

| ID | 任务 | 状态 |
| --- | --- | --- |
| P3-00 | **项目主控 Session**：`project.plannerSessionId/plannerSandboxPinned`、`src/host/project-agent.js`、plan/draft 切换到主控会话、cwd-only（旧挂载自动 detach）、创建后 pin `workspace-write` | ✅ 已实现（P2.6/P3-00：project-agent 9 条单测 + plan/draft 路由测试） |

### P3A 基础设施（无真实派发）

| ID | 任务 | 产出 | 依赖 | 验收 |
| --- | --- | --- | --- | --- |
| P3-01 | **存储 v2 与迁移** | `domain-schema.js` 升版：project 加 `statusReason/budgetUsed/settings`；node 加 `activeSessionId/lastAttemptId/checks/estimate/retryPolicy/expectedDuration`；新增 `attempts`、`notifications` 表；旧 v1 记录兼容打开 | — | schema verifier 全绿；旧项目/节点可读；attempt/notification 有界保留测试 |
| P3-02 | **确定性状态机** | `src/host/engine/state.js`：状态/事件枚举、CAS 迁移表、三键校验、迟到事件只落 attempt/event；store 提供 `transition()` | P3-01 | 单测覆盖 queued→running→verifying→done/blocked、非法迁移、迟到结果、重复对账幂等 |
| P3-03 | **基线证据** | `src/host/engine/baseline.js`：纯 Node 遍历 + 文件 sha256、`baselineId`、scope glob、symlink/`.git`/ignored 口径 | — | 越界/未变/删除/symlink/.git/忽略目录用例；不调用 git |
| P3-04 | **checks runner** | `src/host/engine/checks.js`：cmd/glob/file 检查、净化 env、cwd、超时、输出末 200 行、结构化结果 | — | 超时/非 0/输出截断/env 不泄漏 `DSH_HOME`/provider key 测试 |
| P3-05 | **调度骨架** | `src/host/engine/scheduler.js`：就绪条件、wave/criticalPath、capacity、scope 冲突、驱动租约前置；tick 单飞，只写 `queued` 不执行 | P3-02/03/04 | 就绪/波次/容量/冲突/租约离线测试；重复 tick 不重复排队 |

> **P3-01 ✅ 已实现（2026-11-19）**：`domain-schema.js` v2（`compatibleVersions:[1]`，新增 `attempts/notifications` 表）；project 增 `statusReason/budgetUsed`、node 增 `activeSessionId/lastAttemptId/estimate/retryPolicy/expectedDuration`；`domain.js` 新增 `ATTEMPT_SCHEMA/NOTIFICATION_SCHEMA` 与写路径默认值归一；`store.js` 新增 attempt/通知 CRUD + 有界保留（attempt 每节点 5 次完整、更早摘要；通知每项目 2000 条，超限先淘汰已 ack→已投递→最旧 pending）。验收：新增 17 条单测（`test/domain-v2.test.js`、`test/store-attempts.test.js`），`npm test` **235/235**；schema verifier **16/16**；真实 v1 存储文件（6 项目 / 174 节点 / 181 边）在 v2 schema 下 0 条 invalid、`attempts/notifications` 按空表打开。
> **P3-02 ✅ 已实现（2026-11-19）**：`src/host/engine/state.js`（状态/事件枚举、`TRANSITION_TABLE`、三键 CAS、迟到/幂等判定、`transitionNode`）；`store.transition()` 在写队列内校验并落库；domain 补 `queued/verifying` 状态、节点 `version/blockedReason`；画布/DX 同步新状态的视觉档与文案。验收：新增 15 条单测（`test/engine-state.test.js`，覆盖 queued→running→verifying→done/blocked、非法迁移、CAS `stale-transition`/`stale-view`、迟到 attempt、重复对账 `noop`、blockedReason 清理），`npm test` **250/250**；schema verifier **16/16**；真实 v1 存储文件 0 条 invalid。
> **P3-03 ✅ 已实现（2026-11-19）**：基线实现从 `scripts/baseline-probe.mjs` 迁入 `src/host/engine/baseline.js`（旧脚本退化为 re-export 兼容入口）；`compare()` 新增 `deleted/diffStat`，`files` 只含 scope 内新增/修改（删除不再混入）；scope glob 覆盖 `**`/`*`/`?`；仍**不调用 git**（filter 反证测试保留）。验收：`test/baseline.test.js` **19/19**（新增未变/删除/`?`/diffStat 用例），`npm test` **254/254**。
> **P3-04 ✅ 已实现（2026-11-19）**：`src/host/engine/checks.js`（cmd/glob/file 三类检查、`sanitizeEnv` 去 DSH/厂商密钥、cwd、超时 SIGKILL、输出末 200 行、结构化结果、file 防越界）与 `src/host/engine/glob.js`（基线 scope 与 checks 共用 `**`/`*`/`?` 口径）。验收：`test/engine-checks.test.js` **10/10**（通过/非 0/expectExit/超时/输出截断/ env 不泄漏/cwd/glob any-all/file 存在与内容/防穿越/未知类型/批量汇总），`npm test` **264/264**。
> **P3-05 ✅ 已实现（2026-11-19）**：`src/host/engine/scheduler.js`（`executorOf`、`computeWaves`/`criticalPath`、`scopesOverlap`、容量 `min(maxWorkers, maxActiveSubagents-2)`、驱动租约/项目门禁；`planTick` 纯函数计划 + `createScheduler().tick()` 单飞且只写 `queued`）。验收：`test/engine-scheduler.test.js` **14/14**（就绪/依赖未完成/依赖受阻、stale requeue、波次排序、容量与 capacity 上限、scope 同批与 active 冲突、驱动离线/租约过期、项目门禁、orchestrator/门禁叶子不排队、祖先 draft/cancelled/gate-pending、单飞跳过、重复 tick 不重复排队、CAS 失败不抛错），`npm test` **278/278**。
> **P3-06 ✅ 已实现（2026-11-19）**：`src/host/engine/attempt.js`（queued→running→会话→prompt→sendTurn→claim→verifying→基线比对+checks→done/blocked；attempt start/finish 两次落库，节点写 `activeSessionId/lastAttemptId`；中止/超时/坏输出/会话不可用分别 blocked）、`claim.js`、`prompt.js`（nonce 数据隔离）；store 增 `setNodeActiveSession`。宿主侧 `sendTurn` 端口留待 P3-07（`orch_submit_result` claim 工具 + `subagents.sendMessage`），engine 路由/计时器留 P3-13。验收：`test/engine-attempt.test.js` **12/12**（happy path 三绑定、prompt nonce、坏输出、checks 失败、claim blocked、用户中止、会话不可用、turn 报错、会话复用/attemptNo 递增、非 queued 不执行），`npm test` **290/290**。
> **P3-07 ✅ 已实现（2026-11-19）**：`orch_submit_result` 工具（只在有进行中 attempt 的 task/review 节点会话可用；按 `getActiveAttemptBySession` 绑定 attempt，claim 落 `attempt.claim/claimedAt`，不写节点终态）；`orch_node` 拒绝 agent 写终态（`needs-engine`）；attempt 收尾 `putAttempt` 保留 claim（tool result 可回放）。preset 工具白名单/guard 属 §13.5，宿主侧 preset 装配随 P3-13/P5。验收：`test/engine-claim-tool.test.js` **9/9**（会话绑定、无 attempt 拒绝、claim 落库/回放、坏 claim、gate 拒绝/review 允许、缺会话身份、终态写拒绝、定义注册与未知参数），`npm test` **299/299**；schema verifier 16/16。
> **P3-08 ✅ 已实现（2026-11-19）**：新增 `src/host/engine/acceptance.js`（`evaluateAcceptance` 加权完成率 + `required` 全过 + threshold；`claimMismatch` 谎报拆穿）；`attempt.js` 不达标改为**同一会话 continuation**（`maxCorrectionRounds` 默认 5，`correctionRounds` 计数、不新增 attemptNo），耗尽 `verifying→awaiting-human`（新事件 `exhaust`）+ 写通知，attempt 记 `correction-exhausted`；continuation prompt 走 nonce 数据块。验收：新增 `test/engine-acceptance.test.js` **7/7**（加权/required/threshold、谎报、同会话修复后 done、耗尽 awaiting-human + 通知、continuation 报 blocked、threshold<1），`npm test` **306/306**；schema verifier **16/16**。
> **P3-09 ✅ 已实现（2026-11-19）**：新增 `src/host/engine/retry.js`（失败码 `FAILURE_POLICIES` auto/manual/none + `consumesAttempt`；`decideRetry` 初次+3、同会话优先、2 次后 `retry-new-session`、耗尽 `failed(crash)`）；`attempt.runWithRetry` 失败后 `blocked→ready→queued` 重跑（`setNodeChat` 清旧会话 + `ensureSession({forceNewSession})`），耗尽 `blocked--give-up-->failed`；状态机补 `give-up` 并修正「新 attempt 接管 lastAttemptId 不算迟到」。验收：`test/engine-retry.test.js` **7/7**（分类、决策阈值、timeout 后重试成功、4 次崩溃 failed、retry-new-session 清会话、user-abort/会话不可用不重试、give-up 迁移），`npm test` **314/314**。
> **P3-10 ✅ 已实现（2026-11-19）**：新增 `src/host/engine/watchdog.js`（`lastActivityAt` 汇总 attempt/turn/progress/checkpoint/文件 mtime；`stallWindowFor` 让 `expectedDuration` 覆盖默认 20min；`evaluateStall` 只在 running 上派生 `stalled`；`createWatchdog().tick()` 单飞，先自检 ping、再一个窗口无活动升级通知，活动刷新自动解除；**永不自动 failed**）；store 增 `setNodeStalled`（健康标志落库供画布显示）。验收：`test/engine-watchdog.test.js` **6/6**（心跳来源、窗口覆盖、stalled 判定、ping→升级、活动刷新重 ping、单飞、不 failed），`npm test` **320/320**。
> **P3-11 ✅ 已实现（2026-11-19）**：新增 `src/host/engine/budget.js`（三层预算 attempts/tokens/activeHours + dayTokens，`reserveBudget` 占名额+预留 token、`settleBudget` 结算，`breakerThreshold/Tripped`）、`lease.js`（30s 心跳 / 90s 过期、`driverAuthorization` 非 holder → `not-driver`）、`governance.js`（`reserveAttempt` 预算不足 → 项目 `paused(budget-exhausted)` **不 failed**；`settleAttempt`；`recordResult` 连续失败达阈值 → `paused(breaker)` + 通知；`heartbeat/authorize`）；project 增 `driverLease/consecutiveFailures`（v1 兼容）。验收：`test/engine-governance.test.js` **9/9**（租约 30/90s、not-driver、预算限额与覆盖、reserve/settle 计数、日 token/attempts 超限、熔断阈值、暂停不 failed、连续失败 3 次 paused+通知、心跳续租），`npm test` **329/329**；schema verifier **16/16**。
> **P3-12 ✅ 已实现（2026-11-19）**：新增 `src/host/engine/notifications.js`（`notify` 按 dedupeKey 写/更新不重复建行；`flush` 每项目每分钟 ≤2 次 followup，超出留 pending 下窗口投）与 `src/host/engine/recovery.js`（重启对账：会话活着重连、已死 attempt `interrupted` + 节点 `blocked(interrupted)`（默认不自动重试，`autoRetryOnLoad` 可开）、孤儿 attempt → 门禁通知、重复对账幂等且不碰预算、**不判 failed**）。验收：`test/engine-recovery.test.js` **7/7**（dedupe、2/min 限流、interrupted 不 failed、会话活着重连、幂等/不重复扣预算、孤儿门禁、autoRetryOnLoad），`npm test` **336/336**。
> **P3-13 ✅ 已实现（2026-11-19）**：`src/host/engine/controller.js`（start/pause/resume/stop/step/continue + snapshot；授权 `not-driver`；start 先重启对账；2s tick 单飞；stop abort 不销毁会话 + 节点 `blocked(stopped)` + 项目 `paused(stopped)`）；`turn-port.js`（`subagents.sendMessage` + 轮询 `attempt.claimedAt` 等 claim，超时/中止带 code）；`host-engine.js`（openSession/agents/subagents/ensureDriver → schedulerOf/runWithRetry/governor/watchdog/notifications/recovery 装配）；routes 增 `GET /snapshot`、`POST /engine` 并接 index.js（十 routes）。验收：`test/engine-controller.test.js` **9/9**、`test/engine-turn-port.test.js` **5/5**、`test/routes-engine.test.js` **3/3**（not-driver→403、未装配 503、非法 action 400、异常静态 500），`npm test` **353/353**。UI 暂停/停止/继续按钮与运行时展示留给 P3-14。
> **P3-14 ✅ 已实现（2026-11-19）**：`state` 路由返回 `execution`（engine/attempts 摘要/预算）；client 画布项目卡暂停/停止/继续接 `POST /engine`（失败可见 toast，`setRunState` 由宿主快照回写），画布 2s / 隐藏 ~10s 轮询执行面；详情 tab 渲染最近 attempt（序号/stopReason/失败/continuation）、证据（改动/删除/范围外/checks）与预算行；运行态 modechip 文案改为真实引擎语义（运行中/已暂停/已停止）。验收：`npm test` **354/354**（新增 detail model execution 用例；更新 run-state/AX 守卫），`node --check client.js`。
> **P3-15 ✅ 离线端到端验收通过（2026-11-19）**：新增 `test/engine-e2e.test.js`（真实 store/scheduler/executor/controller/governor/recovery + 脚本化 sendTurn）覆盖 3 波跑完、continuation、崩溃 4 attempt failed、越界拦截、预算暂停、重载恢复，**6/6**；`npm test` **362/362**。验收中发现并修复两个真实缺陷：批准后容器仍 draft 挡住叶子就绪（approvePlan 统一置 ready）；越界写只记录不阻断（新增 violations/foreignChanges 归属，越界 → `blocked(scope-violation)`）。真机（真实模型 turn）清单见验收报告 §3，待执行。

### P3B 最小自动执行（一个 task 跑通）

| ID | 任务 | 产出 | 依赖 | 验收 |
| --- | --- | --- | --- | --- |
| P3-06 | **attempt 执行器** | `engine/attempt.js` + 节点会话复用：首次创建、后续 `subagents.sendMessage` 热/冷投递、prompt 构建（nonce 数据隔离）、abort、turn 区间；与 `session/ensure`/`driver.js` 协调 | P3-05 | 一个 ready 叶子 `running → claim → checks → done`；attempt/session/turn 三绑定落库；坏输出 `blocked(bad-output)` |
| P3-07 | **claim 工具** | `orch_submit_result`：仅 task/review 会话、绑定当前 attempt、schema 校验；`orch_node` 对终态字段剥离/拒绝；task/review worker preset 工具白名单/guard | P3-06 | 伪造终态写被拒；claim 触发验收而非直接 done；tool result 可回放绑定 |
| P3-08 | **验收/continuation** | 引擎在 turn 末跑 checks、加权 threshold、required 全过；不达标向同会话发结构化 continuation（≤5 轮）；耗尽 `awaiting-human` + 提醒 | P3-06/07 | 失败 check → 同会话继续；5 轮后 awaiting-human；谎报 claim 被证据拆穿；不新增 attempt |

### P3C 失败/韧性/预算/通知

| ID | 任务 | 产出 | 依赖 | 验收 |
| --- | --- | --- | --- | --- |
| P3-09 | **重试与 crash** | 失败码分类、重试策略、同会话优先、`maxAttempts=4`（初次+3）、`failed(crash)`、retry-new-session | P3-08 | timeout/checks-failed/bad-output 自动重试；user-abort/容量/离线不计重试；4 次后 failed |
| P3-10 | **停滞与看门狗** | 20min stall window、心跳来源（turn/tool/progress/文件 mtime）、自检 ping、phase/人工升级；`stalled` 非终态 | P3-09 | 无活动标 stalled + 提醒；活动刷新；不自动 failed |
| P3-11 | **预算/熔断/租约** | `tokenMeter` 预留/结算、attempts/activeMs/dayTokens、`paused(budget-exhausted)`；驱动租约 30s/90s；连续失败熔断 | P3-09 | 超预算暂停不 failed；租约过期人工动作 `not-driver`；熔断 paused |
| P3-12 | **通知/唤醒/恢复** | `notifications` outbox、dedupe、每分钟 2 次 followup 限流；重载/重启对账、interrupted、幂等恢复、孤儿 attempt 门禁 | P3-10/11 | 通知不重复；reload 后不判 failed；重复对账不重复扣预算 |

### P3D 控制面 UI、验收

| ID | 任务 | 产出 | 依赖 | 验收 |
| --- | --- | --- | --- | --- |
| P3-13 | **engine 路由/控制** | `POST /api/orchestrator/engine {start,pause,resume,stop,step,continue}`、`GET /snapshot`；权限/静态错误；UI 暂停/停止/继续按钮接真实现 | P3-12 | 非 driver 人工动作被拒（`not-driver`）；pause 不再派发；stop abort 不销毁会话 |
| P3-14 | **UI 执行面** | 项目卡/画布运行时状态、attempt 序号/最近失败、`stalled`/`awaiting-human` 强提醒、详情 attempt/证据/checks、预算条；DX 增加 live 快照 | P3-13 | 画布/详情能读真实执行态；toast/横幅/徽标不重复；窄窗不遮挡 |
| P3-15 | **端到端验收** | 真实 demo 项目按 spec §15.3 跑 3 波：通过、失败 continuation、crash、stall、预算暂停、reload 恢复 | P3-14 | 全部叶子终态；证据/attempt 可追溯；UI 可恢复；重载不判死 |

## 关键不变量（实现时不可丢）

1. 模型不直接写 `done/failed/cancelled`；引擎在 checks/证据后写。
2. 每次 `queued` 必须落终态；看门狗对账超期 `running`。
3. attempt = turn；崩溃重试与验收 continuation 分开计数，互不吃预算。
4. 节点会话只创建一次；热 `sendMessage`，冷 `sendMessage` 冷恢复；不裸 resume subagent-owned session。
5. 基线证据不调 git；越界明确归属立即停派发 + 人工门禁；foreign change 只提示。
6. checks 在 workspace-write 沙箱执行，env 净化；节点会话固定 workspace-write。
7. 预算耗尽/停滞/等待人工都**不自动 failed**；只有客观失败才 failed。
8. 引擎重启恢复必须幂等：迟到事件只写 attempt/event，不倒数；通知按 dedupeKey 去重。

## 建议实施顺序

`P3A（01→02，03/04 并行→05）` → `P3B（06→07→08）` → `P3C（09→10→11→12）` → `P3D（13→14→15）`。
P3B 完成即可做第一次真机 demo；P3C 是生产可用门槛，不能跳过直接做 UI。

## P2.5 遗留（不阻塞 P3，但建议先收尾）

- 真实新建项目提交（专用测试项目）未跑，避免污染；如验收需要可建后删除域记录。
- 跨工作区 fallback 返回后的「已在普通对话中打开」状态已实现，需再点一次复验视觉。
- 计划审批全局调用未重复；P2 已有行为可直接复用。
