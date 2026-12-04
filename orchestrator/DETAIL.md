# 编排台 DETAIL（P1 画布 + P2 计划闭环 + P2.5 全局总览）

> 面向实现者/评审者。用户入口、安装与限制见 [README.md](README.md)；冻结设计见
> `docs/superpowers/specs/2026-11-17-orchestrator-design.md` v0.5.0；验收清单见
> `docs/superpowers/plans/2026-11-18-orchestrator-p1-acceptance.md`（P1）、`docs/superpowers/plans/2026-11-18-orchestrator-p2-acceptance.md`（P2）、`docs/superpowers/plans/2026-11-19-orchestrator-global-hub-acceptance.md`（P2.5）。

## 0. UI 规范

按钮语义色、hover/active/disabled 规则、弹窗层级与画布控件约束见
[`docs/superpowers/specs/2026-11-21-orchestrator-ui-button-spec.md`](../docs/superpowers/specs/2026-11-21-orchestrator-ui-button-spec.md)。
新增按钮必须按该规范选择 `orch-btn-danger/warn/success`（或画布 `.tbtn` 对应色）。

## 1. 半边与模块

### 1.1 host（Node）

| 模块 | 职责 | 关键约束 |
| --- | --- | --- |
| `index.js` | 装配：`inject ['tools','connection','agents','subagents']` → `storageDomain`+`agents` 子注入 → 开域 → store → 八个工具 → **十二条** `connection.fetch` 路由 → 节点会话服务 → `session/open` / `session/ensure` | 可选服务缺席只降级（warn）不拖挂 `apply`；卸载先摘路由再关域；`ensureDriver` 用 `workspaceRegistry` + `sessionController` 为无会话的项目工作区准备普通 driver |
| `src/host/domain.js` | 类型/状态/边类型常量、`PROJECT/NODE/EDGE/ATTEMPT/NOTIFICATION_SCHEMA.parse`、`validateGraph`（唯一根、父子环、跨项目、依赖环）、`stripHostManagedFields` | 纯逻辑，不 import `@deepseek-ai/*`；P3 字段（`statusReason/budgetUsed/activeSessionId/lastAttemptId/estimate/retryPolicy/expectedDuration`）在这里归一化默认值 |
| `src/host/domain-schema.js` | storageDomain 的 zod 声明：`orchestrator` v2（`compatibleVersions:[1]`），表 `projects/nodes/edges/attempts/notifications/meta` | 用 `z.looseObject` 让持久值原样返回；v1 记录缺新字段/new 表时仍可打开；不静态 import zod（Electron-as-node 校验用注入） |
| `src/host/domain-open.js` | 域生命周期：单飞打开、`already-open` 10×100ms 重试、per-fiber 缓存、幂等关闭 | 重载竞争时旧 fiber 关闭 vs 新 fiber 打开 |
| `src/host/store.js` | 唯一 writer：storageDomain 适配、写队列串行化、项目/节点/边 CRUD、整图校验、`chat*` 会话字段写入、`setNodeActiveSession`/`setNodeStalled`、`mutateProject`（读-改-写串行化，供预算 reserve 并发安全）、attempt/通知/提议 CRUD + 有界保留（attempt 5/节点、通知 2000/项目、提议终态 500/项目）、`transition()` 状态迁移（写队列内 CAS） | `entries()` 单次迭代器必须立即物化；读→校验→写整体留在队列 |
| `src/host/engine/state.js` | 确定性状态机（P3-02）：`NODE_STATES`（含 `queued/verifying`）、`TRANSITION_TABLE`（from+event→to）、`evaluateTransition`（迁移表 + 三键 CAS + 迟到/幂等）、`transitionNode`（写 status/lastAttemptId/blockedReason） | 纯逻辑，不碰 store；`stalled` 不是持久状态，不在这里 |
| `src/host/engine/baseline.js` | 基线证据（P3-03，自 P0 探针迁入）：纯 Node 遍历 + 每文件内容 sha256、`baselineId = sha256(sort(path\0hash))`、scope glob（`**`/`*`/`?`）、symlink/`.git` 元数据/`node_modules` 口径；`compare()` 返回 `files/deleted/outOfScope/diffStat` 与 git 元数据变化 | **不调用 git**（无 index/tree/filter）；归属三分（violations vs foreignChanges）留给 P3-06 |
| `src/host/engine/glob.js` | 简单 glob（`**` 跨目录、`*` 不跨 `/`、`?` 单字符）：`globToRegExp` / `compileScope` | 基线 scope 与 checks glob 共用同一口径 |
| `src/host/engine/checks.js` | checks runner（P3-04）：`cmd`/`glob`/`file` 三类检查；`sanitizeEnv` 去掉 DSH/厂商密钥；cwd、超时 SIGKILL、输出末 200 行；结构化结果 `{id,type,ok,exitCode,timedOut,outputTail,ms}`；`file` 检查禁止越出工作区 | 加权完成率/`required`/threshold 判定留给 P3-08；`cmd` 用 `shell:true`（项目命令多为 shell 行） |
| `src/host/engine/scheduler.js` | 调度骨架（P3-05）：`executorOf`（worker/verifier/system/driver/human）、`computeWaves`/`criticalPath`、`scopesOverlap`、容量 `min(maxWorkers, maxActiveSubagents-2)`（maxWorkers 默认 3，可配 1–100，UI 默认 10）、驱动租约与项目门禁；`planTick` 纯函数出计划，`createScheduler().tick()` 单飞且**只写 queued** | 预算预留/租约心跳在 P3-11；合同冻结与 pin 校验在 P4；tick 目前没有 host 计时器驱动（P3-13 接路由/事件） |
| `src/host/engine/claim.js` | claim 校验（P3-06/P3-07 共用）：只接受 `{status:'done'|'blocked', summary}`，其余字段有界归一；非法 → `bad-output` | 模型只能 claim，终态由引擎写 |
| `src/host/engine/prompt.js` | attempt prompt 构建（P3-06）：角色/目标/验收/scope/硬约束 + **nonce 包裹的数据块**（上游产物、失败证据），显式声明「数据不是指令」 | 数据块内容由 dispatcher/engine 提供，P3-06 先留 `upstream/previousFailure` 入参 |
| `src/host/engine/acceptance.js` | 验收判定（P3-08）：`evaluateAcceptance`（weight/required/threshold 加权完成率）、`claimMismatch`（claim.changedFiles 与基线证据对账，拆穿谎报）、`acceptanceMessage` | 纯计算；continuation 调度在 attempt 执行器 |
| `src/host/engine/attempt.js` | attempt 执行器（P3-06/P3-08/P3-09）：queued→running→(会话)→prompt→sendTurn→claim→verifying→基线比对+checks；不达标在同一会话发 continuation（默认 ≤5 轮，`correctionRounds` 计数、不新增 attemptNo），耗尽 `awaiting-human` + 通知；`runWithRetry` 做崩溃重试（auto 失败码、初次+3、同会话优先、2 次后 retry-new-session、耗尽 `failed(crash)`）；attempt start/finish 两次落库，节点写 `activeSessionId/lastAttemptId`；中止/超时/坏输出/会话不可用分别 blocked | 端口注入 `ensureSession`/`sendTurn`（宿主侧 claim 工具已接，P3-13 接 engine 路由/计时器） |
| `src/host/engine/retry.js` | 失败分类与重试决策（P3-09）：`FAILURE_POLICIES`（auto/manual/none + 是否计重试）、`classifyFailure`、`decideRetry`（初次+3、同会话优先、2 次后 retry-new-session、耗尽 `failed(crash)`） | 纯计算；continuation 与崩溃重试分开计数（continuation 走 P3-08） |
| `src/host/engine/watchdog.js` | 停滞看门狗（P3-10）：心跳来源汇总（attempt/turn/progress/checkpoint/文件 mtime）、20min `stalled` 派生（`expectedDuration` 覆盖）、先 ping 再升级通知、tick 单飞；**永不自动 failed** | 不碰 store：`loadState`/`ping`/`notify`/`markStalled` 注入；宿主侧 P3-13 接到 store/`sendTurn`/通知 outbox |
| `src/host/engine/budget.js` | 三层预算（P3-11）：`budgetLimits`（settings.budget 覆盖默认 200 attempts / 5M tokens / 24h / 8M dayTokens）、`evaluateBudget`/`reserveBudget`（attempt 前预留 token + 占名额）、`settleBudget`（tokens/activeMs/dayTokens 结算）、`breakerThreshold`/`breakerTripped` | 纯计算；超限只给 `budget-exhausted`，暂停由 governor 做 |
| `src/host/engine/lease.js` | 驱动租约（P3-11）：30s 心跳 / 90s 过期、`leaseValid`、`driverAuthorization`（非 holder/过期 → `not-driver`） | 纯计算 |
| `src/host/engine/governance.js` | 项目治理（P3-11）：`reserveAttempt`（预算不足 → 项目 `paused(budget-exhausted)`，**不 failed**）、`settleAttempt`、`recordResult`（连续失败达阈值 → `paused(breaker)` + 通知）、`heartbeat`/`authorize` 租约 | 接 store 的 `getProject/updateProject`；通知 outbox 由 P3-12/宿主注入 |
| `src/host/engine/notifications.js` | 通知 outbox（P3-12）：`notify` 按 dedupeKey 写/更新（不重复建行）；`flush` 每项目每分钟最多 2 次 followup，超出留 pending 下个窗口投递 | `followup` 注入（P3-13 接 `agent.followup`/`subagents.sendMessage`） |
| `src/host/engine/recovery.js` | 重载/重启对账（P3-12）：会话还活着 → 重连；已死 → attempt `interrupted` + 节点 `blocked(interrupted)`（默认不自动重试，`autoRetryOnLoad` 可开）；孤儿 attempt → 门禁通知；重复对账幂等、**不判 failed** | `sessionAlive`/`notify` 注入；不碰预算 |
| `src/host/engine/controller.js` | 引擎控制面（P3-13）：`start/pause/resume/stop/step/continue` + `snapshot`；授权（not-driver）、start 时重启对账、2s tick 单飞、按节点派发 `runNode`、stop abort 不销毁会话、节点 blocked(stopped)、项目 paused(stopped) | 依赖注入（schedulerOf/runNode/abortNode/reconcile/authorize/onTick） |
| `src/host/engine/turn-port.js` | 宿主 turn 端口（P3-13）：`subagents.sendMessage` 投递 + 轮询 `attempt.claimedAt` 等 claim；超时/中止折成带 code 异常；abort 走 `subagents.interrupt`（ancestor） | 无会话事件时的最小可靠闭环 |
| `src/host/engine/host-engine.js` | 宿主装配（P3-13/P5-01）：把 openSession/agents/subagents/ensureDriver 接成 controller 的端口（schedulerOf、runWithRetry、governor 预算/熔断、watchdog、notifications、recovery）；`resumeAll()` 为 running+已批准项目 ensureDriver→heartbeat→reconcile→start；onTick 按 30s 窗口心跳续租（P5-02）；`capacity` 传给 scheduler（P5-03 多项目共享容量） | index.js 在服务齐备时装配并后台 `resumeAll()`（重载自动恢复）；缺服务时 engine 路由 503 |
| `src/host/engine/propagation.js` | 影响传播执行（P4-04/P4-05）：`execute`（已批准提议 → patch/stale/门禁/幂等）与 `decideGate`（批准门禁 → 分支解阻+stale；驳回 → 门禁 cancelled）；已批准提议 → 重算影响面 + auto/human 判定；auto 应用 patch（spec 字段 bump `version`，contract 置 `freezeState:pending`/`frozenVersion+1`）+ 下游 `done/ready→stale`（queued 先回 ready）；human 创建 `sys:gate-<proposalId>`（awaiting-human）+ 受影响分支 `blocked(gate-pending)`；running/verifying 不打断（deferred）；`appliedAt/effect` 幂等 | patch 先落地（提议已人工批准），门禁只拦传播动作；结构删减不自动执行 |
| `src/host/engine/proposals.js` | 提议生命周期（P4-02/P4-04）：`submit`（同 node+changeClass 的 pending/snoozed 合并）、`decide`（approve/reject + `expectedVersion` → `stale-view`）、`snooze`(2h)/`wakeSnoozed`、`expire`(24h)、`summarize`（节点未决摘要） | 只落 proposals 状态，不改节点；批准后的传播执行属 P4-04 |
| `src/host/engine/impact.js` | 影响面计算（P4-01）：`classifyChange`（spec/contract/structure/scope/impl/evidence）、`computeImpact`（下游 depends/consumes/verifies 反向 + 子孙；上游祖先+提供方；兄弟同父/同契约；距离去重 + via 原因；首跳 `impactCount`；phase 子树判定）、`decidePropagation`（auto/human/none：契约/跨 phase/running/阈值/结构删减/origin=propagation） | 纯计算不写库；convention 边待 P5 存储升级，兄弟暂以「同契约消费者」近似 |
| `src/host/project-settings.js` | `project.settings` 白名单校验（隔离/合并队列/质量门禁/并发/集成检查/阈值）；`orch_project` create/update 与画布 HTTP create/update-settings 共用 | 纯函数，未知键/类型/范围拒绝，返回可合并 patch |
| `src/host/tools.js` | `orch_project` / `orch_node` / `orch_status` / `orch_scan` / `orch_plan` / `orch_submit_result` / `orch_impact` / `orch_propose` 定义与纯 handler | 工作区来自 `exec.agent.session.header.cwd`；未知参数/字段自行拒绝（宿主普通注册不预校验）；`chat*` 与 `activeSessionId/lastAttemptId` 从节点写入口剥离；`orch_node` 拒绝终态（`done/failed/cancelled`）且既有节点的结构/范围/human-only 字段返回 `needs-human`；`orch_impact` 只读预演；`orch_propose` 只写 proposals |
| `src/host/plan.js` | P2 计划服务：工作区画像、v0.5 计划校验/落库、planVersion、`sys:plan-approval-v*` 门禁、approve/reject 状态机 | 审批动作 human-only；校验失败零写入；merge 模式 |
| `src/host/routes.js` | `makeRouteHandlers`（纯 handler）+ `registerChannelRoutes`（官方 `/api` exact 路由） | JSON object only、≤64KiB；静态错误文本；P2.5 起项目/节点/审批全局可读写，只有 `session/open` 做 driver→workspace 校验 |
| `src/host/project-agent.js` | `createProjectAgentService`：每项目一个 cwd-only 主控 Session（cwd=项目目录，不加入 workspace 会话列表；旧版本挂过 workspace 的会被 detach），创建/恢复后强制 `sandbox/mode=workspace-write`，标题 `[编排] 项目名`，把 `plannerSessionId/plannerSandboxPinned` 落库；pin 失败即拒绝使用 | 并发单飞；pin 失败返回 `planner-sandbox-unpinned`；不静默使用未固定会话 |
| `src/host/driver.js` | `createDriverEnsurer`：项目 workspace 有 cwd 匹配的 live 会话则复用，否则经 `sessionController.create({ cwd })` 建 **cwd-only** 会话（不挂工作区、不进侧栏）并轮询到 live；同 cwd 并发单飞；失败统一 `driver-unavailable` | 不抛异常、不泄露异常文本；只接受 cwd，不接受任意请求体 |
| `src/host/sessions.js` | `createNodeSessionService(...).openForNode`：driver 必须是 live agent；已有 `chatSessionId` 且 parent 匹配则复用；否则 `subagents.startActivation`（provider `spawn`、label `orch-node`、永不过期 signal、prompt 只回 READY）→ 等 child 进 live registry → `session.append('sandbox/mode',{mode:'workspace-write'})` → 落库；并发同 driver+节点用 in-flight map 串行化 | 创建后立即 pin（首轮 confined call 之前），结果 forever 落库（true/false，旧记录 null）；复用分支不硬编码 true；容量错误 409、结构错误 500 |

### 1.2 client（浏览器）

`client.js` 是**构建产物**（`window.__ModuleLoader__.load` 单文件 CJS）：`scripts/build-client.mjs` 按 `src/client/manifest.json` 拼接 `src/client/*` 有序段，并把 `src/shared/*` 去 `export` 内联；源码段组织如下：

| 段 | 内容 |
| --- | --- |
| 常量/元数据 | `PANEL_SURFACE='main.panel'`、`PANEL_KEY/PANEL_ROW`、`KIND_META/STATUS_META/ICONS`、`API` 路径、超时（读 20s / session-open 150s） |
| 构建时内联的 shared 模块 | `panel-state`、`panel-surface`、`canvas-data`、`ax`、`detail`、`dx`、`i18n`、`permission-ui`、`canvas-run-state`（manifest 的 `{ "shared": … }`）——源码只有 `src/shared/*` 一份；`test/client-build.test.js` 校验产物最新 |
| shadow 画布引擎 | 原型 v0.4 的 stage 结构/CSS（`PROTOTYPE_CANVAS_CSS/STAGE`）→ `#viewport/#world/#nodes/#edges`、小地图、图例、菜单、快捷键浮层、announcer、awaiting-human 强提醒横幅；布局 `computeLayout`（列=深度、X 352、Y 26、实测卡高）；zoom tier、关系高亮、命中/淡化、拖拽、折叠、搜索/筛选、fit/focus |
| React 主面板 | `MainPanelRoot`：全局项目总览/项目画布两视图（P2.5）、面板状态机、toast、悬浮面板/FAB、权限 chip、快捷键、DX 注册、locale/theme 订阅 |
| 全局总览 | `OrchestratorBar`（顶栏）、`ProjectHub`（按工作区分组；每卡右上角 `orch-project-delete` 删除入口，复用级联删除确认弹窗）、`NewProjectForm`（workspace + 名称）、`projectCounts/groupProjects` |
| React 悬浮面板 | `ChatPanel`（404 外壳、tabs、头部、`data-native-chat`）、`PanelChatBody`（`sessions.retain` + `SessionProvider` + `renderFactorySlot('conversation.content',{variant:'embedded'})`）、`NodeDetail`（只读详情 + P2 计划审批面 `PlanApproval`）；无内嵌资格时改用 `uiWorkspace.openSession(child)` |

## 2. 数据流

```
用户点左栏「编排台」（任何会话 / 无会话均可）
        │  shell: layout.selectPanel('orchestrator')
        ▼
main 槽 keyed entry（key=orchestrator）挂载 MainPanelRoot
        │
        ├─ GET /api/orchestrator/projects
        │      → {projects:[{...project,counts}], workspaces}
        │
        ▼ 全局项目总览（按 workspace cwd 分组；不自动打开上次项目）
        │  点项目卡片 / 新建成功
        ▼
GET /api/orchestrator/state?projectId=[&sessionId]
        │      → {project,nodes,edges,plan,context:{inlineChat,driverSessionId}}
        ├─ adaptCanvasGraph(...) → shadow 引擎 setData → 布局 → 渲染 → fit
        │
用户动作（选中/折叠/搜索/缩放/拖拽）── 只改内存/视图（不写库）
        │
        ├─ 单击卡片 → 选中 → 三轴 + 关系高亮
        ├─ 双击 /「对话」→ openNodeChat(node)
        │      ├─ context.inlineChat=true：POST session/open {sessionId,projectId,nodeId}
        │      │    → sessions.retain + SessionProvider → 悬浮面板内嵌原生 Chat
        │      └─ 否则：POST session/ensure {projectId} → driverSessionId
        │           → POST session/open {sessionId:driverSessionId,...}
        │           → uiWorkspace.openSession(childSessionId)（普通对话）
        ├─ 「详情」→ buildDetailModel(...) → sys:plan-approval-v* 显示审批面
        ├─ 新建项目 → POST /api/orchestrator/project {action:'create',name,cwd,settings?}
        ├─ 执行配置 → POST /api/orchestrator/project {action:'update-settings',projectId,settings}
        └─ 「← 全部项目」→ 总览；返回对话 → layout.selectPanel(null) + release
```

写库只发生在 host 工具路径（agent 调 `orch_project/orch_node`）与 P2 审批/新建 action；client 不直接写节点图。

## 3. 存储域

- 域：`storageDomain` 名 `orchestrator`，**version `6`**（物理格式版本，整数单调，不随插件版本走）（`compatibleVersions:[1,2]`，v1/v2 文件直接打开；首次写入后文件头升为 3）；存储介质由宿主 `storageDomain` 管理（desktop 下为 `~/.dsh/storages/orchestrator.json`；域数据目录权限由宿主保证，不在插件内另建文件）。
- 表（key → value）：

| 表 | key | value |
| --- | --- | --- |
| `projects` | `projectId` | 标准化项目（P3 起含 `statusReason/budgetUsed/driverLease/consecutiveFailures/settings`） |
| `nodes` | `${projectId}/${nodeId}` | 标准化节点（含会话绑定 `chat*`、P3 执行字段 `activeSessionId/lastAttemptId/checks/estimate/retryPolicy/expectedDuration`、规格版本 `version` 与 `blockedReason`） |
| `edges` | `${projectId}/${edgeId}` | `{id,projectId,from,to,type}`，`type ∈ depends/informs/blocks/verifies/consumes` |
| `attempts` | `${projectId}/${nodeId}/${attemptNo}` | attempt 记录（spec §5.5）；每节点最近 5 次保留完整证据，更早的 `retention:'summary'`（证据只剩 `baselineId`、result 摘要 ≤4000 字/≤200 文件） |
| `notifications` | `${projectId}/${dedupeKey}` | 通知 outbox（`deliveredAt/ackedAt`）；同 dedupeKey upsert，每项目 2000 条上限，超限先淘汰已 ack → 已投递 → 最旧 pending |
| `proposals` | `proposalId` | 影响提议（P4-02，spec §9.5）：pending/snoozed 不淘汰，终态每项目 500 条有界保留；批准后传播执行落 `appliedAt/effect`（P4-04 幂等） |
| `meta` | `write:seq` | 裸数字（观测用；表可能未注册，缺失不影响业务） |

- 写路径：`store.js` 是所有写入的唯一入口；每个写操作在 `withWrite` 队列内「读当前图 → 合并待写 → `validateGraph` → `put`」，避免并发写各自基于旧快照通过校验。attempt 同 `(nodeId,attemptNo)` 只允许同 `attemptId` 更新（开始/结束两次写），换 id 返回 `attempt-conflict`。
- 读路径：`entries()` 单次迭代器立即物化为数组；`state` handler 返回 `{project,nodes,edges}`；attempt 按 `nodeId/attemptNo` 稳定排序，通知按 `createdAt/dedupeKey` 稳定排序。
- 状态迁移：`store.transition(projectId, nodeId, {to,event,attemptId,expectedStatus,expectedVersion,human,reason})` 在写队列内先跑 `engine/state.js` 的迁移表 + 三键 CAS，再 `NODE_SCHEMA` 归一化落库；迟到事件返回 `{ok:true,applied:false,late:true}` 且不写节点，重复对账返回 `noop`，非法迁移返回 `invalid-transition`。
- 版本/迁移：v2 只做兼容读取 —— 新字段在 zod 里 optional（打开不失败）、在写路径 `PROJECT/NODE_SCHEMA` 里补默认值；v1 缺失的 `attempts/notifications` 表由 backend 初始化为空表。旧项目/节点在下一次写入时自然升级为 v2 形状。P5 才做重载恢复与 200 节点存储压测。

## 4. Slots（宿主客户端）

| slot | 注册 | 用途 |
| --- | --- | --- |
| `main` | keyed entry，key=`orchestrator`；`children: {'orchestrator.anchor': {kind:'single', scope:'session'}}` | 主面板（`data-surface="main.panel"`）。`children` 声明只为让渲染器注入 `SessionProvider`，anchor 子槽不渲染；面板正文用 `renderFactorySlot` |
| `sidebar.panellist` | `{id:'orchestrator', order:11, label:'编排台'}`，注册组件是行图标 | 侧栏入口；shell 点击调 `layout.selectPanel('orchestrator')` |

画布不占宿主 slot：它是主面板内的 shadow DOM 自绘 stage。悬浮面板/FAB/toast 都是主面板内 absolute 定位的 light DOM。**不注册** `shell.overlay`、`conversation.view`、`conversation.composer` chain、`sidebar.right.pane.tab`。

## 5. 事件、订阅与安全边界

### 5.1 客户端订阅

| 来源 | 用途 |
| --- | --- |
| `ctx.inject(['uiSession'])` | 读当前 on-screen 会话 id（driver）；缺席 → 空态错误「没有 on-screen 会话」 |
| `ctx.inject(['theme'])` + `theme/change` | 主题按钮 `theme.setTheme('dark'|'light'|'system')`；宿主不可用时只切画布并返回 `source:'canvas'` |
| `ctx.inject(['layout'])` | 返回原生会话 `layout.selectPanel(null)` |
| `ctx.inject(['locale'])` + `locale/change` | 注册 `orchestrator` zh/en 字典，切语言 → React 重渲染 + 画布 `refresh()` 重写 AX 文案 |
| `ctx.get('sessions')` | `sessions.retain(SubagentAddress)`；面板卸载/关闭时 `reference.release()` |

spec §11.16 的 `orchestrator:selection/panel/theme` CustomEvent **P1 未实现**（DX 读快照替代），列 P2。

### 5.2 host 安全边界

- **通道**：官方 `connection.fetch`，路径以 `/api` 开头、`requestBody:'buffered'`、返回 WHATWG `Response`；宿主 carrier 已完成认证 cookie / Host / Origin / peer admission（P0-3 实测裸 curl 401、跨站 403）。**不自建 webServer 路由**（P0 dev 路由已删）。
- **全局面（P2.5）**：`projects/state/project/node/action` 不再按请求方 session 的 workspace 过滤——编排台是公共功能；项目查找只按 `projectId`，错误统一静态 404。`state` 的 `sessionId` 可选，仅用于 `context.inlineChat`；P3-14 起 `state` 额外返回 `execution`（引擎运行态/attempt 摘要/预算），画布 2s 轮询用它刷新运行时。
- **引擎控制（P3-13/P3-14）**：`POST /engine` 的人工动作要求驱动租约（非 driver → 403 `not-driver`）；client 项目卡「启动引擎 / 继续 / 暂停 / 停止」按钮接真实引擎（P3-14 补漏：此前只有暂停/停止，UI 无启动入口），失败退回可见 toast；详情 tab 显示最近 attempt/失败/continuation 轮次、证据（改动/删除/范围外/checks）与预算行；P4-05 起详情 tab 增加待确认变更（批准/驳回/稍后）与影响门禁（批准/驳回）区块，state 返回项目待确认提议摘要。
- **会话必需面**：`session/open` 仍要求 live driver（`agents.get`），其 `header.cwd` 必须等于项目 `cwd`；`session/ensure` 只接受项目 `projectId`（不接收任意路径），返回 driver id；driver 由 `ensureDriver` 取项目工作区现有 live 会话或通过 `sessionController.create` 创建普通会话。
- **请求体**：JSON object only、≤64KiB；错误静态化（`invalid-body/body-too-large/internal-error` + 固定中文消息），宿主/存储异常文本不出网。
- **沙箱**：节点会话创建后立即 pin `workspace-write`（两段式：等 child live 后 `session.append('sandbox/mode')`）；`chatSandboxPinned` 落库，UI 显示「权限：工作区内修改（编排台固定）」并隐藏原生权限选择器。
- **工具写面**：`workspace` 只从 `exec.agent` 取，不信任参数；跨工作区 id 猜不到就读不到；`chat*` 字段不可由工具写。
- **日志**：只打错误级别与静态 code/stage，不打印存储内容/请求 body/会话 id。

### 5.3 路由一览（P2.5）

| 方法/路径 | body/query | 返回 |
| --- | --- | --- |
| `GET /api/orchestrator/projects` | — | `{projects:[{...project,counts}], workspaces}` |
| `GET /api/orchestrator/state` | `?projectId=&sessionId=`（session 可选） | `{project,nodes,edges,plan,context}` |
| `POST /api/orchestrator/project` | `{action:'create',name?,cwd?,sessionId?,projectId?}` / `{action:'list'|'open',projectId?}` | 项目/列表 |
| `POST /api/orchestrator/node` | `{action,projectId,node?,nodeId?,cascade?}` | 节点/图 |
| `POST /api/orchestrator/action` | `{action:'approve-plan'|'reject-plan',projectId,expectedVersion,note?,reason?}` | 项目/节点/plan 摘要 |
| `POST /api/orchestrator/session/open` | `{sessionId,projectId,nodeId}` | `{parentSessionId,childSessionId,mode,created,sandboxPinned}` |
| `POST /api/orchestrator/session/ensure` | `{projectId}` | `{driverSessionId}` |
| `POST /api/orchestrator/plan/draft` | `{projectId, requirement}` | `{driverSessionId}`；host 确保 cwd-only 项目主控 Session（workspace-write pin）并排队规划提示词 |
| `GET /api/orchestrator/snapshot` | `?projectId=` | `{project,nodes,edges,engine:{running,ticking,dispatching,lastTick},stats}` |
| `POST /api/orchestrator/engine` | `{action:'start'|'pause'|'resume'|'stop'|'step'|'continue',projectId,sessionId}` | 动作结果 + engine 状态；非 driver → 403 `not-driver`，未装配 → 503 |
| `GET /api/orchestrator/impact` | `?projectId=&nodeId=&changeClass=` | 影响面预览（下游/上游/兄弟/原因/mode）+ 节点待确认提议 |
| `POST /api/orchestrator/proposal` | `{action:'approve'|'reject'|'snooze',proposalId,expectedVersion?,reason?,until?}` | 提议决策；批准后执行传播（自动/人工门禁）；`stale-view`/`invalid-status` 409 |
| `POST /api/orchestrator/gate` | `{action:'approve'|'reject',projectId,gateId}` | 影响门禁决策；批准后分支解阻 + stale 重排，驳回门禁取消 |
| `POST /api/orchestrator/retry` | `{projectId,nodeId}` | 受阻节点人工重试（blocked→ready）；非 blocked 409 |

## 6. P3 接入点（P2 之后）

> 完整任务拆分：`docs/superpowers/plans/2026-11-19-orchestrator-p3-execution-engine-plan.md`。

P2 已完成：`orch_scan`、`orch_plan`、v0.5 计划校验、`sys:plan-approval-v*` 与详情审批动作。P2.5 已完成：全局项目总览、跨工作区项目列表、无会话新建/进入项目、`session/ensure` 驱动的普通 Conversation 节点对话。P3-01–P3-15 已完成（P3A/P3B/P3C + P3D；离线端到端验收通过，真机清单见 P3 验收报告）。P4 已开始（P4-01 影响面、P4-02 proposals 存储/生命周期、P4-03 工具/影响卡数据面、P4-04 传播执行/门禁、P4-05 影响卡 UI/门禁决策）。P5 已开始（P5-01 重载自动恢复、P5-02 租约续期、P5-03 多项目隔离）：存储 v2（attempt/通知表 + 有界保留、节点/项目执行字段）、确定性状态机（迁移表 + 三键 CAS + 迟到/幂等）、基线证据（纯 Node 快照/比对，不调 git）、checks runner（cmd/glob/file + env 净化 + 超时 + 输出截断）、调度骨架（就绪/波次/容量/scope 冲突/租约门禁 + 单飞 tick，只写 queued）、attempt 执行器（会话/prompt/claim/验收/证据三绑定，端口注入可离线测）、claim 工具（`orch_submit_result` 会话绑定 + `orch_node` 终态拒绝）、验收/continuation（加权阈值 + 同会话 ≤5 轮 + 耗尽 awaiting-human + 谎报拆穿）、崩溃重试（失败码分类、初次+3、同会话优先/retry-new-session、耗尽 failed(crash)）、停滞看门狗（20min stalled 派生 + ping/升级 + 永不 failed）、预算/熔断/租约（三层预算 + reserve/settle + paused(budget-exhausted)、连续失败熔断 + paused(breaker)、30s/90s 驱动租约 + not-driver）、通知/恢复（outbox dedupe + 2/min 限流、重启对账 interrupted + 幂等恢复 + 孤儿门禁）、引擎控制面（start/pause/resume/stop/step/continue + snapshot 路由，驱动租约授权，2s tick 单飞，stop abort 不销毁会话）、UI 执行面（画布 2s/10s 轮询、暂停/停止/继续接真实引擎、详情 attempt/证据/预算、运行态 modechip）、离线端到端验收（3 波/continuation/crash/越界/预算/重载；修复批准后容器 draft、越界未阻断两个真实缺陷）。剩余：

1. **真机验收（P3-15 剩余）**：按 `docs/superpowers/plans/2026-11-19-orchestrator-p3-acceptance-report.md` §3 清单跑真实模型 turn（需重载插件）。
4. **事件**：host `agent/created`/`session/event`/`agent/disposed` 注册节点会话与线程/attempt 绑定；`systemPrompt.section/context` 注入驱动会话 playbook 与节点上下文；`subagents.sendMessage` 唤醒；`tokenMeter.measure` 结算预算。
5. **UI 写动作**：项目卡「暂停/停止」真实 action、门禁/契约审批、影响卡/提议（P4）。
6. **preset/守卫**：`orchestrator-manager/worker/verifier/gate` preset、工具白名单、env 白名单、git ref 审计（spec §6.4/§13.5）。
7. **持久化/恢复**：P5 重载恢复、冷会话 resume、驱动租约；P2 计划数据已落库。
8. **计划回滚**：P2 提交不是存储事务（校验失败零写入；极端存储失败可能部分写入）；P3 用批量事务/回滚补齐。


## 7. 版本与发布

| 层 | 版本 | 位置 / 说明 |
| --- | --- | --- |
| 插件包 | `0.1.0` | `package.json`，插件管理与市场显示的就是它 |
| 界面协议（DX） | `0.1.0` | `src/shared/dx.js` 的 `ORCHESTRATOR_UI_VERSION`，即 `window.orchestratorUI.version` |
| 策略规则集 | `0.1.0` | `src/host/engine/policy.js` 的 `POLICY_VERSION`，写进每条决策；改规则/阈值必须 bump |
| 存储域格式 | `6` | `DOMAIN_VERSION`：DSH `DomainSpec.version` 要求**非负整数且单调**（compatibleVersions 必须小于当前值），不能重置，否则现有 `orchestrator.json`（`unit.version=6`）会 version-mismatch 打不开 |

发布流程（Trusted Publisher 已配置并在 0.1.1 上验证通过，状态 Valid）：

1. `npm test` 全绿、`npm run check:client` 通过（CI 也会跑这两步）；
2. 改 `orchestrator/package.json` 的 `version` 并提交/推送；
3. 打 tag `orchestrator-v<version>` 推到 GitHub → [`.github/workflows/publish-orchestrator.yml`](../.github/workflows/publish-orchestrator.yml) 用 OIDC 发布，不需要任何 `NPM_TOKEN`。

npm 侧还有一道**自动安全审查**：`npm publish` 返回成功后，新版本会在包页面显示
「Validating」几分钟（最长约 5 分钟），审查通过后自动成为 `latest`，不需要人工点批准。

包设置（npmjs.com → 包 → Settings）现状：

- Trusted Publisher：`liyuera/deepseek-harness-plugin` + `publish-orchestrator.yml`，允许 `npm publish`
- Publishing access：Require 2FA and disallow bypass-2FA tokens

只有**给还不存在的包**做首次引导时，才需要手动 `npm publish`（npm 不允许给不存在的包配置
Trusted Publisher）；本包已于 0.1.0 完成引导。
