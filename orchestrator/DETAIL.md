# 编排台 DETAIL（P1 实现说明）

> 面向实现者/评审者。用户入口、安装与限制见 [README.md](README.md)；冻结设计见
> `docs/superpowers/specs/2026-11-17-orchestrator-design.md` v0.4.0；验收清单见
> `docs/superpowers/plans/2026-11-18-orchestrator-p1-acceptance.md`。

## 1. 半边与模块

### 1.1 host（Node）

| 模块 | 职责 | 关键约束 |
| --- | --- | --- |
| `index.js` | 装配：`inject ['tools','connection','agents','subagents']` → `storageDomain`+`agents` 子注入 → 开域 → store → 三个工具 → 四条 `connection.fetch` 路由 → 节点会话服务 → `session/open` | 可选服务缺席只降级（warn）不拖挂 `apply`；卸载先摘路由再关域 |
| `src/host/domain.js` | 类型/状态/边类型常量、`PROJECT/NODE/EDGE_SCHEMA.parse`、`validateGraph`（唯一根、父子环、跨项目、依赖环）、`stripChatSessionFields` | 纯逻辑，不 import `@deepseek-ai/*` |
| `src/host/domain-schema.js` | storageDomain 的 zod 声明：`orchestrator` v1，表 `projects/nodes/edges/meta` | 用 `z.looseObject` 让持久值原样返回；不静态 import zod（Electron-as-node 校验用注入） |
| `src/host/domain-open.js` | 域生命周期：单飞打开、`already-open` 10×100ms 重试、per-fiber 缓存、幂等关闭 | 重载竞争时旧 fiber 关闭 vs 新 fiber 打开 |
| `src/host/store.js` | 唯一 writer：storageDomain 适配、写队列串行化、项目/节点/边 CRUD、整图校验、`chat*` 会话字段写入 | `entries()` 单次迭代器必须立即物化；读→校验→写整体留在队列 |
| `src/host/tools.js` | `orch_project` / `orch_node` / `orch_status` 定义与纯 handler | 工作区来自 `exec.agent.session.header.cwd`；未知参数/字段自行拒绝（宿主普通注册不预校验）；`chatSessionId/chatParentSessionId/chatSandboxPinned` 从节点写入口剥离 |
| `src/host/routes.js` | `makeRouteHandlers`（纯 handler）+ `registerChannelRoutes`（官方 `/api` exact 路由） | JSON object only、≤64KiB；静态错误文本；payload 级 session→workspace 归属校验 |
| `src/host/sessions.js` | `createNodeSessionService(...).openForNode`：driver 必须是 live agent；已有 `chatSessionId` 且 parent 匹配则复用；否则 `subagents.startActivation`（provider `spawn`、label `orch-node`、永不过期 signal、prompt 只回 READY）→ 等 child 进 live registry → `session.append('sandbox/mode',{mode:'workspace-write'})` → 落库；并发同 driver+节点用 in-flight map 串行化 | 创建后立即 pin（首轮 confined call 之前），结果 forever 落库（true/false，旧记录 null）；复用分支不硬编码 true；容量错误 409、结构错误 500 |

### 1.2 client（浏览器）

`client.js` 是单文件 bundle（`window.__ModuleLoader__.load`），无构建步骤，内部按段组织：

| 段 | 内容 |
| --- | --- |
| 常量/元数据 | `PANEL_SURFACE='main.panel'`、`PANEL_KEY/PANEL_ROW`、`KIND_META/STATUS_META/ICONS`、`API` 路径、超时（读 20s / session-open 150s） |
| 纯逻辑内联副本 | `panel-state`（`reducePanelInlined/derivePanelVisibilityInlined`）、`panel-surface`（`returnToConversation`）、`canvas-data`（adapt/badges）、`ax`（roving/aria/替代文本）、`detail`（`buildDetailModel`）、`dx`（`createOrchestratorUI`）、`i18n`（zh/en 字典）、`permission-ui`（权限选择器识别）——与 `src/shared/*` 逐字一致，有防漂移测试 |
| shadow 画布引擎 | 原型 v0.4 的 stage 结构/CSS（`PROTOTYPE_CANVAS_CSS/STAGE`）→ `#viewport/#world/#nodes/#edges/#guides`、小地图、图例、菜单、快捷键浮层、announcer；布局 `computeLayout`（列=深度、X 352、Y 26、实测卡高）；zoom tier、关系高亮、命中/淡化、拖拽、折叠、搜索/筛选、fit/focus |
| React 主面板 | `MainPanelRoot`：数据读取、面板状态机、toast、悬浮面板/FAB、权限 chip、快捷键、DX 注册、locale/theme 订阅 |
| React 悬浮面板 | `ChatPanel`（404 外壳、tabs、头部、`data-native-chat`）、`PanelChatBody`（`sessions.retain` + `SessionProvider` + `renderFactorySlot('conversation.content',{variant:'embedded'})`）、`NodeDetail`（只读详情 + 审批占位） |

## 2. 数据流

```
用户点左栏「编排台」
        │  shell: layout.selectPanel('orchestrator')
        ▼
main 槽 keyed entry（key=orchestrator）挂载 MainPanelRoot
        │
        ├─ currentDriverSessionId() ── uiSession / 当前 on-screen 会话
        │        │
        │        ├─ POST /api/orchestrator/project {action:'list'}   → 项目列表
        │        └─ GET  /api/orchestrator/state?sessionId&projectId → {project,nodes,edges}
        │
        ├─ adaptCanvasGraph({project,nodes,edges})  → 原型节点/边形状
        ├─ shadow 引擎 setData → computeLayout → 量高（2–3 轮）→ 渲染 → fit
        │
用户动作（选中/折叠/搜索/缩放/拖拽）── 只改内存/视图（不写库）
        │
        ├─ 单击卡片 → 选中 → data-selected / data-rel 三轴 + 关系高亮
        ├─ 双击 / 「对话」→ openNodeChat(node)
        │        └─ POST /api/orchestrator/session/open {sessionId,projectId,nodeId}
        │              → host: 复用或 startActivation + pin + 落库
        │              → sessions.retain(SubagentAddress) → SessionProvider → 原生 Chat
        ├─ 「详情」→ buildDetailModel(node, edges, driverId) → 只读详情（审批占位）
        ├─ 收起 → FAB（面板 mounted、不 release）；O 切换；Esc 级联
        └─ 返回对话 / 关闭 → exitToConversation() → layout.selectPanel(null) + release
```

写库只发生在 host 工具路径（agent 调 `orch_project/orch_node`），client 不直接写图；P2 起 client 写动作走 `POST /api/orchestrator/action`（见 §6）。

## 3. 存储域

- 域：`storageDomain` 名 `orchestrator`，version `1`；存储介质由宿主 `storageDomain` 管理（desktop 下为 `~/.dsh/storages/orchestrator.json`；域数据目录权限由宿主保证，不在插件内另建文件）。
- 表（key → value）：

| 表 | key | value |
| --- | --- | --- |
| `projects` | `projectId` | `{id,name,cwd,planVersion,createdAt}` |
| `nodes` | `${projectId}/${nodeId}` | 标准化节点（含 `chatSessionId/chatParentSessionId/chatSandboxPinned` 会话绑定） |
| `edges` | `${projectId}/${edgeId}` | `{id,projectId,from,to,type}`，`type ∈ depends/informs/blocks/verifies` |
| `meta` | `write:seq` | 裸数字（观测用；表可能未注册，缺失不影响业务） |

- 写路径：`store.js` 是所有写入的唯一入口；每个写操作在 `withWrite` 队列内「读当前图 → 合并待写 → `validateGraph` → `put`」，避免并发写各自基于旧快照通过校验。
- 读路径：`entries()` 单次迭代器立即物化为数组；`state` handler 返回 `{project,nodes,edges}`。
- 版本/迁移：`version:1`；后续加字段用 `z.looseObject` 容忍，破坏性变更需升 version。P5 才做重载恢复与 200 节点存储压测。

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
- **归属校验**：请求 payload 的 `sessionId` 必须是 live agent（`agents.get`），其 `header.cwd` 必须等于项目的 `cwd`；`state` 同时校验 `projectId` 属于该 cwd；`session/open` 还校验 driver→child 父子关系。失败返回 403/404 静态文案。
- **请求体**：JSON object only、≤64KiB；错误静态化（`invalid-body/body-too-large/internal-error` + 固定中文消息），宿主/存储异常文本不出网。
- **沙箱**：节点会话创建后立即 pin `workspace-write`（两段式：等 child live 后 `session.append('sandbox/mode')`）；`chatSandboxPinned` 落库，UI 显示「权限：工作区内修改（编排台固定）」并隐藏原生权限选择器。
- **工具写面**：`workspace` 只从 `exec.agent` 取，不信任参数；跨工作区 id 猜不到就读不到；`chat*` 字段不可由工具写。
- **日志**：只打错误级别与静态 code/stage，不打印存储内容/请求 body/会话 id。

### 5.3 路由一览（P1）

| 方法/路径 | body/query | 返回 |
| --- | --- | --- |
| `GET /api/orchestrator/state` | `?sessionId=&projectId=` | `{ok,data:{project,nodes,edges}}` |
| `POST /api/orchestrator/project` | `{sessionId,action:'list'|'create'|'open'|'status',name?,projectId?,cwd?}` | 项目/列表 |
| `POST /api/orchestrator/node` | `{sessionId,action,projectId,node?,nodeId?,cascade?}` | 节点/图 |
| `POST /api/orchestrator/session/open` | `{sessionId,projectId,nodeId}` | `{parentSessionId,childSessionId,mode,created,sandboxPinned}` |

## 6. P2 接入点清单

按 spec §13，P1 已留好形状、P2 只需接线（**不改画布/面板几何**）：

1. **计划工具**：新增 `orch_plan`（原子、`basePlanVersion`、V1–V21 校验、≤`patchLimit`）与 `orch_scan`；`POST /api/orchestrator/action` 统一写动作（`start/pause/resume/stop/continue/retry/...`，带 `actionId`+`expectedVersion`，幂等账本）。`src/host/store.js` 的 `withWrite` 队列可直接承载整树事务。
2. **审批**：详情 tab 把 `data-approval="placeholder"` 换成真实动作区——`sys:plan-approval-v*` 节点、`checks/scope/首波` 渲染、`data-action`（`approve-plan/reject-plan/approve-gate/reject-gate`）+ 二次确认 + `expectedVersion`；`data-orch-approval-note` 改为真实文案。
3. **调度器**：`src/host/` 新增 dispatcher/lease/attempt/evidence 模块；节点状态从工具写改为宿主推进；画布 `running` 计时/脉冲、项目卡统计已按真实字段读取，无需改视觉。
4. **快照/轮询**：`GET /api/orchestrator/snapshot`、`/node`、`/session`、`/scan`、`/health`（spec §13.3）；client 现为「进入面板读一次 + 手动刷新」，P2 加可见 2s/不可见 10s 轮询与断连细条。
5. **事件**：host `agent/created`/`session/event`/`agent/disposed` 注册节点会话与线程/attempt 绑定；`systemPrompt.section/context` 注入驱动会话 playbook 与节点上下文；`subagents.sendMessage` 唤醒；`tokenMeter.measure` 结算预算。
6. **UI 写动作**：项目卡「暂停/停止」从 toast/占位改为真实 action；详情动作区；影响卡/提议（`orch_propose`、`orchestrator:selection/panel/theme` 事件）在 P4。
7. **调试补全**：spec §11.16 的 `whenIdle()/loadFixture({nodes,edges,threads,proposals})/reset()` 只在调试开关下加；当前 `window.orchestratorDebug.perf(count)` 已示范了「显式 flag + 不暴露生产 API」的接法。
8. **preset/守卫**：`orchestrator-worker/verifier/planner` preset、`agent.ctx.tools.restrict` 白名单、`tools.guard` 对 `run_in_background` 的结构化拒绝、env 白名单——P3 随派发一起接。
9. **持久化/恢复**：P5 重载恢复、冷会话 resume、驱动租约；当前域数据已持久化，选中/折叠/拖拽位置按用户决定不落库。
