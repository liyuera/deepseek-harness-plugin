# @liyuera/dsh-orchestrator

DSH 的「编码长任务编排」可视化面：左栏一级面板「编排台」里的无限画布、节点详情与**原生 DSH Chat** 悬浮面板。P1 只做**画布与视图**——领域/存储、节点树读写入口、画布骨架、悬浮面板里的原生 Chat、详情（审批占位）、DX/AX/i18n；执行引擎、计划审批的真实动作在 P2/P3。

设计冻结：`docs/superpowers/specs/2026-11-17-orchestrator-design.md`（v0.4.0），原型与截图在 `docs/superpowers/mocks/`。实现与原型逐像素对齐（除 spec §11.15 白名单与 6 处已批准修正）。

## 安装

前置：dsh ≥ `0.2.2-rc.1`（`package.json#engines.dsh`，安装时校验），profile 用桌面应用的 `desktop`。

```sh
dsh plugin --profile desktop add link:/Users/liyu/Documents/www/DeepSeek/deepseek-harness/deepseek-harness-plugin/orchestrator
```

本包名 `@liyuera/dsh-orchestrator`，`package.json#dsh.bundle.patch` → `cordis.patch.yml` 插入插件本体 `orchestrator`。本包**未发布 npm**，目前只支持本地 `link:` 安装（开发即改即生效）。

安装/更新后：

- **host 半边改动（例如 P1 收尾删除 `orch_p0_probe` 工具与 `/orchestrator-p0/*` 路由）必须退出重开 DSH**——host 只在应用启动时装配；
- 只改 client 半边（`client.js`）时，**刷新 GUI（Cmd+R）**即可。

依赖两个宿主 peer：`@deepseek-ai/dsh-storage-domain`、`zod`（宿主从自己的安装目录提供，勿在插件目录再装一份）。

卸载：`dsh plugin --profile desktop remove @liyuera/dsh-orchestrator`。卸载不删会话与域数据（`~/.dsh/storages/orchestrator.json`）。

## 入口

1. 打开任一工作区会话（驱动会话），左栏面板列表点「编排台」（`sidebar.panellist` 行，order 11，紧跟「自动化任务」）。
2. 主面板（`main` 槽，`data-surface="main.panel"`）显示画布；首次进入按当前驱动会话的 cwd 找项目。
3. 没有项目时是空态：让 agent 用 `orch_project`（`action:create`）建项目，或用 `orch_node`（`create`，`kind:project`、`parentId:null`）建根节点；点「刷新」重读。
4. 回到原生会话：面板工具栏「返回对话」、`Esc` 级联到顶层，或直接点左栏其它面板。

当前用户 demo 数据（`编排台 P1 验收 Demo`，3 个节点）保留在 storage domain 里，可直接用于验收。

## 能力（P1 范围）

- **画布**：24k×18k 无限画布、点阵网格、四列参考线；树布局（列=深度、卡片 268、水平 84、垂直 26、自适应实测高）；六态（default/hover/active/disabled/loading/focused）+ 选中三轴 `data-state/data-selected/data-rel`；选中关系高亮（上游 amber 实线 / 下游 accent 双线 / 兄弟 violet 虚线 / 无关 `rel-dim`）；折叠胶囊外挂不裁；小地图、图例、项目卡、工具栏（搜索/筛选/工具组）、缩放条、提示条、toast。
- **原生 Chat 悬浮面板**：404px、right16/top70/bottom16；「对话」tab 体是 `sessions.retain(SubagentAddress)` + `SessionProvider` + `renderFactorySlot('conversation.content', {variant:'embedded'})` 的 **100% 宿主 Chat**（消息列表/composer/停止/Markdown/工具卡片都由 DSH 渲染，插件不自绘）；「详情」tab 是本节点只读详情与**审批占位**。
- **节点会话**：选中节点后「对话」/双击 → `POST /api/orchestrator/session/open` 懒创建；宿主用 `subagents.startActivation` 建 `workspace-write` 子会话并显式 pin 沙箱，`chatSessionId/chatParentSessionId/chatSandboxPinned` 落库复用。收起面板 → FAB（`data-orch-panel` 保持 mounted，不 release）；关闭/离开面板才 release。
- **写入口（P1 只有三个工具）**：`orch_project`（create/list/open/status）、`orch_node`（create/update/delete + 边）、`orch_status`（紧凑树）。全部按调用会话 cwd 校验归属；`chat*` 会话字段只允许 session/open 服务写。
- **DX/AX/i18n**：`window.orchestratorUI`（0.4.0，见下）；画布 shadow DOM 内 `role=tree/treeitem`、roving tabindex、方向键导航、aria-live、边 `aria-hidden`；面板 tabs `tablist/tab/tabpanel` 键盘可达；`locale.register('orchestrator', {zh,en})`，语言切换画布/详情同步。

## 架构

```
orchestrator/
  index.js                 host 入口：inject → 开 storage domain → store/tools/routes/sessions
  client.js                单文件 client bundle（DSH client loader 无打包步骤）；
                           含画布 shadow DOM 引擎 + React 主面板/悬浮面板/详情
  src/host/
    domain.js              类型 + 图校验 + 记录 schema（纯逻辑）
    domain-schema.js       storageDomain 的 zod 声明（projects/nodes/edges/meta）
    domain-open.js         域生命周期：单飞打开、already-open 重试、卸载关闭
    store.js               storageDomain 适配 + 写队列 + 项目/节点/边 CRUD（唯一 writer）
    tools.js               orch_project / orch_node / orch_status
    routes.js              connection.fetch 四条 exact 路由 + payload 归属校验
    sessions.js            节点会话创建/复用 + workspace-write pin + chatSessionId 落库
  src/shared/              client 内联逻辑的 Node 可测副本（ax/detail/dx/i18n/panel-state/
                           panel-surface/canvas-data/permission-ui/canvas-run-state）
  test/                    node --test（纯逻辑 + client stub 冒烟 + 源码守卫/防漂移）
  scripts/                 baseline 冒烟、domain schema 校验
```

- **承载面**：画布注册为 `main` 槽的 keyed entry（key=`orchestrator`），入口是 `sidebar.panellist` 行；画布在 shadow DOM 里自绘（与原型 v0.4 的 stage 结构/CSS 同源），面板/详情/toast 是 light DOM React。`shell.overlay`/右栏 E 方案/`conversation.view` 均未使用（Task 6g 迁移）。
- **数据流**：`MainPanelRoot` 读当前 on-screen 驱动会话 id → `POST /api/orchestrator/project {action:list}` + `GET /api/orchestrator/state` → `adaptCanvasGraph`（shared `canvas-data.js` 的逐字内联副本）→ shadow 引擎布局/渲染；用户动作只改内存（选中/折叠/视图/拖拽位置），写库只走三个 agent 工具（P1 无 UI 写库）。
- **原生 Chat**：面板「对话」tab 用宿主 `sessions.retain` 绑定子会话；消息/输入/停止全部是宿主组件，插件只提供 404 外壳、tabs、权限 chip。
- **存储域**：`orchestrator` v1，表 `projects`（projectId）/`nodes`（`projectId/nodeId`）/`edges`（`projectId/edgeId`）/`meta`（write:seq），单文件全量重写，写队列串行化。
- **安全边界**：所有写面走官方 `connection.fetch`（`/api` 前缀，宿主 carrier 已完成 cookie/Host/Origin/peer 校验）；handler 再做 payload 级 session→live agent→`header.cwd` 归属校验；静态错误文案，不把宿主/存储异常文本透给浏览器；节点会话创建后显式 pin `workspace-write`，不信任 `danger-full-access` 默认值。
- **调试面**：正式 DX 是 `window.orchestratorUI`（0.4.0）——`state/getPanel/getSurface/getNodes/getNodeState/getSelected/getView/measure` 与 `openPanel/minimizePanel/closeOverlay/backToConversation/select/clearSelection/fit/focus/initialView/theme`；不含会话 id、不写 console。P0/U5 的 `window.__orchP1`/`__orchP0`/`__orchU5` 与 `orch_p0_probe`、`/orchestrator-p0/*` 已删除。

## 命令

```sh
cd orchestrator
npm test                      # node --test test/*.test.js（纯逻辑 + client stub + 源码守卫）
node --check index.js         # host 语法
node --check client.js        # client 语法
npm run baseline              # P0 基线证据冒烟（scripts/baseline-probe.mjs）
```

`node scripts/verify-domain-schema.mjs` 是 Electron-as-node 的 domain schema 校验器（用运行中 app.asar 的 zod/defineDomain 重建 spec），发布前可跑。

## 限制（P1 已知边界）

- **无执行引擎**：P1 不派发、不调度、不跑验收命令、不写 attempt/证据；详情里的「最近执行/证据」是稳定占位。节点状态只是画布展示（由 `orch_node` 工具写）。
- **审批是占位**：详情审批按钮 `data-approval="placeholder"` 禁用；P2 才接 `sys:plan-approval-v*` 与 `data-action` 写动作。计划/门禁审批、暂停/停止项目按钮目前只给 toast/占位反馈。
- **选中不持久化**：选中节点只在内存；刷新/关闭主面板后重新选节点继续聊。折叠/拖拽位置也不入库。
- **原型拷贝需同步**：画布 stage 模板/CSS 与 `docs/superpowers/mocks/orchestrator-ui.html`（v0.4 冻结）同源，改原型需同步 `client.js`；`src/shared/*` 在 `client.js` 里是逐字内联副本，改 shared 忘记同步会让 `test/client-drift.test.js` / `test/ax-contract.test.js` 变红。
- **i18n 部分覆盖**：面板 tabs/详情字段/AX 文案走字典；画布模板里的中文标签、`KIND_META`/`STATUS_META` 中文、部分旧面板文案仍是字面值（en 下会中英混排）。
- **200 节点性能验收需要显式调试开关**：默认没有 fixture/调试入口。控制台 `localStorage.setItem('orch:debug','1')` + 刷新后才有 `window.orchestratorDebug.perf(count)`；验收完 `perf(0)` + `localStorage.removeItem('orch:debug')` 再刷新。
- **未真机取证**：overlay 时代遗留的窄窗抽屉/dockkit z-index 已在 main.panel 架构下基本不适用，但 <1024 面板覆盖式、多实例内存/焦点互扰仍属观察项（P1 单面板）。多窗口/多会话驱动租约、重载恢复在 P5。
- **多实例**：U5 已证 overlay 内可同时跑 3 份原生 Chat，v1 产品形态是单悬浮面板。

## 验收

人工验收清单：`docs/superpowers/plans/2026-11-18-orchestrator-p1-acceptance.md`。
模块/数据流/存储/slots/安全边界与 P2 接入点：见 [DETAIL.md](DETAIL.md)。
