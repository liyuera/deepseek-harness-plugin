# @liyuera/dsh-orchestrator

DSH 的「编码长任务编排」可视化面：左栏一级面板「编排台」里的无限画布、节点详情与**原生 DSH Chat** 悬浮面板。P1 交付**画布与视图**（领域/存储、节点树读写、画布、原生 Chat、DX/AX/i18n）；P2 交付**计划闭环**（`orch_scan` / `orch_plan`、v0.5 计划校验、`sys:plan-approval-v*` 人工审批门禁与详情审批面）；P2.5 把编排台改为**全局项目总览**：侧栏入口不再要求先打开工作区会话，进入后先看到跨工作区项目列表，可显式新建/打开项目。执行引擎在 P3。

设计冻结：`docs/superpowers/specs/2026-11-17-orchestrator-design.md`（**v0.5.0**：kind 契约 / 能力 / 确定性状态机），原型与截图在 `docs/superpowers/mocks/`（原型 **v0.5.0**）。画布 v0.5 增量（去层级刻度、kind[·cat]、attempt/停滞、待人工强提醒）按 spec §11.18；其余视觉仍与 v0.4/v0.3 冻结面一致。



## 版本（2026-12-04 起统一从 0.1.0 开始）

| 层 | 版本 | 位置 / 说明 |
| --- | --- | --- |
| 插件包 | `0.1.0` | `package.json`，插件管理与市场显示的就是它 |
| 界面协议（DX） | `0.1.0` | `src/shared/dx.js` 的 `ORCHESTRATOR_UI_VERSION`，即 `window.orchestratorUI.version` |
| 策略规则集 | `0.1.0` | `src/host/engine/policy.js` 的 `POLICY_VERSION`，写进每条决策；改规则/阈值必须 bump |
| 存储域格式 | `6` | `DOMAIN_VERSION`：DSH `DomainSpec.version` 要求**非负整数且单调**（compatibleVersions 必须小于当前值），不能重置，否则现有 `orchestrator.json`（`unit.version=6`）会 version-mismatch 打不开 |

## 当前状态（2026-11-23）

S1–S7 按 spec §11 全量表验收通过（领域 **v6**，`npm test` **657/657**，schema 校验 **26/26**，审计链校验通过）：

| 阶段 | 交付 | 真机证据 |
| --- | --- | --- |
| S1 | 版本化任务树 + 变更集 + 需求追踪 + 失效传播 | 树哈希稳定、变更集 apply 推进 planVersion、stale/证据失效 |
| S2 | 证据链 + 只读验收 + 失效入口 | 内容寻址证据、`orch_evidence replay`、篡改检测 |
| S3 | 策略分级审批 + 双人复核 + 抽样审计 + 盲评 + 度量 | critical 1/2 票→2 票、audit review 误放、子代理盲评 |
| S4 | 合并队列（延迟/拓扑排序）+ 集成检查 + 验收锁 + 漂移重验 + **异常队列/effect log** | 并行冲突→merge-conflict→异常队列→重试→applied 闭环真机；改文件 6s 内 `stale(merged-drift)` 自动重验 |
| S5 | 质量门禁 + 完整度量（漏检/影响召回/自动验收置信）+ 抽样复核 UI/回写 | 门禁失败自动 paused、另一项目自动 done；指标在详情可见；audit review UI 回写 |
| S6 | 总览汇总条 + 质量徽标 + 审计复核 + **版本轴/快照、变更集 diff、证据重放、合并队列指示** | 详情区块真机走查；总览 16 项目/8 运行/1 完成/1 暂停/1 质量失败/5 待人工 |
| S7 | 危险命令硬拦截 + 通知脱敏 + 安全报告/清单 + **审计哈希链** | `cat ~/.ssh/id_rsa` 节点 blocked(unsafe-check)、0 attempt；审计链 80 文件/23734 行 0 broken |

逐阶段证据、关键文件与提交见 [`VERIFICATION.md`](VERIFICATION.md)；**验收结论见 [`ACCEPTANCE-S1-S7.md`](ACCEPTANCE-S1-S7.md)**（S1–S3 通过，S4–S7 有条件通过，偏差 D1–D5）；设计/计划文档在 `../docs/superpowers/`。

## UI 规范

按钮语义色、hover/active/disabled 规则、弹窗层级与画布控件约束见
[`docs/superpowers/specs/2026-11-21-orchestrator-ui-button-spec.md`](../docs/superpowers/specs/2026-11-21-orchestrator-ui-button-spec.md)。
新增按钮必须按该规范选择 `orch-btn-danger/warn/success`（或画布 `.tbtn` 对应色）。

## 安装

前置：dsh ≥ `0.2.2-rc.1`（`package.json#engines.dsh`，安装时校验），profile 用桌面应用的 `desktop`。

**从 npm 装**（首次发布 0.1.0 之后可用）：

```sh
dsh plugin --profile desktop add @liyuera/dsh-orchestrator
```

**从本地目录装**（`link:`，改代码即时生效，适合开发）：

```sh
dsh plugin --profile desktop add link:/Users/liyu/Documents/www/DeepSeek/deepseek-harness/deepseek-harness-plugin/orchestrator
```

本包名 `@liyuera/dsh-orchestrator`，`package.json#dsh.bundle.patch` → `cordis.patch.yml` 插入插件本体 `orchestrator`；`files` 里已带构建产物 `client.js`（客户端 bundle），安装侧不需要构建。

安装/更新后（P2/P2.5 host 新增 `orch_scan`/`orch_plan` 工具与全局 `/projects`、`/session/ensure` 路由，**必须重启 DSH**）：

- **host 半边改动（例如 P1 收尾删除 `orch_p0_probe` 工具与 `/orchestrator-p0/*` 路由）必须退出重开 DSH**——host 只在应用启动时装配；
- client 源码在 `src/client/`（有序段）+ `src/shared/`（共用纯逻辑，构建时自动内联）；改完先跑 `npm run build:client` 生成 `client.js`，再**刷新 GUI（Cmd+R）**即可。忘记构建会被 `npm test` 的 `test/client-build.test.js` 挡住。

依赖两个宿主 peer：`@deepseek-ai/dsh-storage-domain`、`zod`（宿主从自己的安装目录提供，勿在插件目录再装一份）。

卸载：`dsh plugin --profile desktop remove @liyuera/dsh-orchestrator`。卸载不删会话与域数据（`~/.dsh/storages/orchestrator.json`）。

## 发布

包版本就是 `package.json#version`（当前 **0.1.0**）；UI 协议（`ORCHESTRATOR_UI_VERSION`）与策略规则集（`POLICY_VERSION`）
同起点，存储域格式 `DOMAIN_VERSION` 是物理格式版本（整数单调，见 [版本](#版本2026-12-04-起统一从-010-开始)）。

流程：

1. `npm test` 全绿、`npm run check:client` 通过（CI 也会跑这两步）；
2. 改 `orchestrator/package.json` 的 `version` 并提交；
3. 打 tag `orchestrator-v<version>` 推到 GitHub → [`.github/workflows/publish-orchestrator.yml`](../.github/workflows/publish-orchestrator.yml) 自动 `npm publish`（OIDC Trusted Publishing，不需要 `NPM_TOKEN`）。

**首次发布要手动初始化**（npm 不允许给还不存在的包配置 Trusted Publisher）：

```sh
cd orchestrator
npm login
npm publish --access public   # 0.1.0
```

然后在 npmjs.com 该包 Settings → Trusted Publisher 绑定 `liyuera/deepseek-harness-plugin` +
`publish-orchestrator.yml`，并把 Publishing access 设为「Require 2FA or trusted publisher」。

## 入口

1. 点左栏「编排台」（`sidebar.panellist` 行，order 11，紧跟「自动化任务」）。**不需要先打开工作区会话**；从任何会话（或没有会话时）进入都可以。
2. 主面板默认是**全局项目总览**：按工作区分组列出所有编排项目（节点数 / 完成数 / 待人工 / 计划版本 / 更新时间），可刷新、新建项目、点卡片进入项目。**每张项目卡右上角有删除按钮**（`orch-btn-danger` 垃圾桶图标，二次确认；运行中项目提示「删除会先停止引擎」），项目画布顶栏也保留「删除」；两处都级联删除节点/边/执行记录/提议，不可恢复。
3. 「新建项目」选择 host 已注册的工作区目录、填名称，并在表单里直接配置执行参数：隔离工作区 / 合并队列 / 质量门禁（默认推荐全开）、并发 worker（5–100，默认 10，实际受宿主 maxActiveSubagents-2 限制）与「高级」里的项目集成检查、质量阈值；创建后直接进入项目。项目顶栏「执行配置」可随时修改同一组参数，不需要再让 agent 调工具。也可以让 agent 用 `orch_project` 创建（create 也接受同一套白名单 settings）。
4. 进入项目后顶部面包屑「← 全部项目」返回总览；项目画布与节点面板沿用 P1/P2 交互。
5. 节点「对话」：若当前有属于该项目工作区的 on-screen 会话，在悬浮面板内嵌原生 Chat；否则 host 会为项目工作区准备驱动会话，并在**普通对话**中打开节点子会话（返回编排台会恢复刚才的项目视图）。
6. 回到原生会话：工具栏「返回对话」、`Esc` 级联到顶层，或直接点左栏其它面板。

当前用户 demo 数据（`编排台 P1 验收 Demo`，3 个节点）保留在 storage domain 里，可直接用于验收。

## 能力（P1 范围）

- **画布**：24k×18k 无限画布、点阵网格；树布局（v0.5 起**不再画层级参考线/列标题**，深度只决定缩进；卡片 268、水平 84、垂直 26、自适应实测高）；六态（default/hover/active/disabled/loading/focused）+ 选中三轴 `data-state/data-selected/data-rel`；选中关系高亮（上游 amber 实线 / 下游 accent 双线 / 兄弟 violet 虚线 / 无关 `rel-dim`）；折叠胶囊外挂不裁；小地图、图例、项目卡、工具栏（搜索/筛选/工具组）、缩放条、提示条、toast。v0.5 节点卡片显示 attempt 序号/最近失败原因，`stalled` 显示「停滞」，`awaiting-human` 用画布顶部 `role=alert` 横幅 + 面板警示条 + 红色徽标三重强提醒（折叠子树也计入）。
- **全局项目总览（P2.5）**：`GET /api/orchestrator/projects` 读所有项目与工作区；按工作区分组、项目卡显示节点/完成/待人工统计；新建项目显式选 workspace cwd；进入项目不需要 session，项目读写也不再按 on-screen 会话的 workspace 过滤。空项目提供「生成计划」：为项目创建/复用一个**项目主控会话**（cwd-only 独立 Session，cwd=项目目录，显式 pin workspace-write；不加入 workspace 会话列表）。点击「开始规划」后留在画布：画布立即绘制并选中项目节点，悬浮窗「对话」内嵌该项目主控会话；项目节点打开的对话就是主控对话，其余节点仍是子代理会话。审批仍回编排台。空项目（无计划）不显示悬浮窗与 FAB。
- **原生 Chat 悬浮面板**：404px、right16/top70/bottom16；「对话」tab 体是 `sessions.retain(SubagentAddress)` + `SessionProvider` + `renderFactorySlot('conversation.content', {variant:'embedded'})` 的 **100% 宿主 Chat**（消息列表/composer/停止/Markdown/工具卡片都由 DSH 渲染，插件不自绘）；「详情」tab 是本节点只读详情；选中 `sys:plan-approval-v*` 时展示 **P2 计划审批面**（checks / scope / 首波 / 预算 + 批准/驳回）。
- **节点会话**：选中节点后「对话」/双击 → `POST /api/orchestrator/session/open` 懒创建；宿主用 `subagents.startActivation` 建 `workspace-write` 子会话并显式 pin 沙箱，`chatSessionId/chatParentSessionId/chatSandboxPinned` 落库复用。收起面板 → FAB（`data-orch-panel` 保持 mounted，不 release）；关闭/离开面板才 release。
- **子智能体运行监控**：项目顶栏在「N 节点 · M 完成」左侧显示「K 个子智能体」（有运行中时圆点脉冲）；hover / 点击展开 popover，分「运行中 / 历史」两段；「运行中」区块和底部提示固定在弹层里，只有「历史」列表滚动。每行显示节点名、kind + node id、时长与状态，运行中行每秒走表。点任意一行 = 画布居中 + 选中节点 + 打开对话；已绑定 `chatSessionId/chatParentSessionId` 的历史会话直接 `sessions.retain` 回看，不再新建子代理。
- **工具面**：`orch_project`（create/list/open/update/delete；create 与 update 共用 `project-settings.js` 白名单校验，UI 与 agent 同口径）、`orch_node`（create/update/delete；既有节点的结构/范围/human-only 字段 → `needs-human`）、`orch_status`（紧凑树）、`orch_scan`（工作区画像）、`orch_plan`（v0.5 计划提交）、`orch_submit_result`（P3-07：claim，只绑定当前 attempt、不直接写 done）、`orch_impact`（P4-03：只读影响面预演）、`orch_propose`（P4-03：写提议 + 返回 blastRadius）。全部按调用会话 cwd 校验归属；`chat*` 会话字段只允许 session/open 服务写；终态只能引擎写、既有节点结构/契约变更只能提议。S2–S7 增加 `orch_require`/`orch_change`/`orch_metrics`/`orch_audit`/`orch_review`/`orch_quality`/`orch_security`；S4 增加 `orch_effect`/`orch_exception`。
- **P2 计划闭环**：`orch_plan` 先跑 V1–V21 子集校验（kind/cat/父子/scope/验收/边/环/上限）；校验失败**不写任何节点**。通过后 planVersion+1、节点落为 draft、项目 `awaiting-approval`，并生成 `sys:plan-approval-vN`（awaiting-human，画布会强提醒）。人工在详情 tab 批准 → 全部非系统叶子 `ready`、项目 `running`、写 `approvedPlanVersion`；驳回 → 门禁 `cancelled`、项目回 `planning`。
- **DX/AX/i18n**：`window.orchestratorUI`（协议 0.1.0，见下；`getSurface().depthGuides === false`、`getReminders()`）；画布 shadow DOM 内 `role=tree/treeitem`、roving tabindex、方向键导航、aria-live、边 `aria-hidden`；面板 tabs `tablist/tab/tabpanel` 键盘可达；`locale.register('orchestrator', {zh,en})`，语言切换画布/详情同步。

## v0.5 设计增量（spec §6 / §8.10 / §11.18）

- **深度≠语义**：删除「项目/阶段/泳道/任务」层级刻度；树深度只决定布局缩进，阶段可以嵌套阶段，泳道不再是固定层级。
- **kind 收敛为 6 种**：`project / phase / task / review / gate / human`；交付物类别（接口/页面/组件/迁移/契约/测试/联调/文档/修复…）降级为 `task.cat`，只影响预设、工具面、图标与展示，不参与行为分派。旧 25 种 kind → v0.5 的映射在 `src/shared/kind-contract.js`（`mapLegacyKind`），P1 旧数据按映射展示。
- **每个节点都有会话**（spec §10.8）：project 主控、phase 管理（人工介入改阶段任务的入口）、task 执行、review 独立评审、gate 校验、human 等待人工；容器会话 P2 落地，P1 的悬浮面板已经能打开任一节点会话。
- **能力模型**（spec §6.4）：kind 绑定默认能力；能力带作用域与可委托性，`effective = (kind 默认 ∪ 授予) ∩ 父有效`，向下只能收窄；运行期 `grant`/`revoke` 可扩权但不能越过授权者上限；`project.restart` 结构性不可下沉到 task。强制落在工具/API、沙箱/worktree、git ref 审计三层，不只写提示词。
- **确定性状态机**（spec §8.10）：状态由引擎按会话生命周期事件、验收结果与恢复对账写入；模型只能 claim。task 完成率不达标 → 同会话 continuation，默认 5 轮；轮次耗尽 → `awaiting-human` 并强提醒。超时不判 failed：默认停滞窗口 20 分钟 → `stalled` → 自检 → phase/人工决策；预算耗尽 → `awaiting-human`。崩溃重试 = 初次 + 3 次（共 4 attempt），全失败才 `failed(crash)`；引擎重启恢复未完成任务继续，不因重启判死。
- **环境分配**：分支/worktree 默认由 phase 预分配；例外申请按「scope 内自动批 → 超范围 phase 会话 → 敏感转人工」三层处理；拒绝 → `blocked(env-denied)` 升级，不自动映射为 task failed、不消耗崩溃重试。

P2/P3 以 spec §6/§8.10 为唯一契约实现；P1 已交付部分（画布/面板/存储/会话）不阻塞验收。

## 架构

```
orchestrator/
  index.js                 host 入口：inject → 开 storage domain → store/tools/routes/sessions
  client.js                **构建产物（勿手改）**：scripts/build-client.mjs 由 src/client/*（有序段）
                           + src/shared/*（构建时内联）生成；DSH client loader 只认单文件 CJS 产物
  src/client/              client 手写源码段（manifest.json 定序）：画布 shadow DOM 引擎 +
                           React 主面板/悬浮面板/详情/CSS
  src/host/
    domain.js              类型 + 图校验 + 记录 schema（纯逻辑）
    domain-schema.js       storageDomain 的 zod 声明（v4：projects/nodes/edges/attempts/notifications/proposals/requirements/changesets/tree_versions/evidence/decisions/meta）
    domain-open.js         域生命周期：单飞打开、already-open 重试、卸载关闭
    store.js               storageDomain 适配 + 写队列 + 项目/节点/边 CRUD（唯一 writer）
    tools.js               orch_project / orch_node / orch_status
    plan.js                P2 计划服务：工作区勘察、计划校验/落库、审批状态机
    routes.js              connection.fetch **19 条** exact 路由（全局项目/状态/新建/命令/订阅 + 节点/变更集/审计/证据 + 门禁/影响/重试 + 会话 driver/open/ensure + 规划 draft）
    sessions.js            节点会话创建/复用 + workspace-write pin + chatSessionId 落库
    driver.js              驱动会话解析/创建：只复用 cwd 匹配的 live 会话，否则建 cwd-only 会话（不挂工作区）
    project-agent.js       每项目主控 Session：cwd-only、sandbox pin、persist plannerSessionId
  src/shared/              host/client 共用的纯逻辑（Node 可直接测；构建时内联进 client.js）
                           （ax/detail/dx/i18n/kind-contract/panel-state/panel-surface/
                           canvas-data/permission-ui/canvas-run-state）
  test/                    node --test（纯逻辑 + client stub 冒烟 + 源码守卫/防漂移 + 产物新鲜度）
  scripts/                 build-client 构建器、baseline 冒烟、domain schema 校验
```

- **承载面**：画布注册为 `main` 槽的 keyed entry（key=`orchestrator`），入口是 `sidebar.panellist` 行；画布在 shadow DOM 里自绘（与原型 v0.4 的 stage 结构/CSS 同源），面板/详情/toast 是 light DOM React。`shell.overlay`/右栏 E 方案/`conversation.view` 均未使用（Task 6g 迁移）。
- **数据流**：`MainPanelRoot` 先 `GET /api/orchestrator/projects` 读全局项目/工作区 → 用户点卡片后 `GET /api/orchestrator/state?projectId=[&sessionId=]` → `adaptCanvasGraph`（shared `canvas-data.js`，构建时内联）→ shadow 引擎布局/渲染；`sessionId` 只决定 `context.inlineChat`，不决定项目可读性。用户动作只改内存（选中/折叠/视图/拖拽位置），写库仍走 agent 工具；P2 的审批动作走 `POST /api/orchestrator/action`，新建项目走 `POST /api/orchestrator/project`（`action=create|update-settings`，可带白名单 `settings`）。
- **原生 Chat**：面板「对话」tab 用宿主 `sessions.retain` 绑定子会话；消息/输入/停止全部是宿主组件，插件只提供 404 外壳、tabs、权限 chip。
- **容器状态聚合（P6-05）**：写入任何节点后按 spec §306 聚合父容器（blocked > stale > running > awaiting-human > 全 done→done；全 draft→draft；全 ready→ready；混合→running），规划中（未批准）容器保持 draft。
- **任务执行语义（P6-02/P6-03）**：`readOnly:true` 仅表示「不得修改文件」，任务仍会被派发执行；**所有 task（含 spec/decision/contract 等设计/调研类）都进入调度队列**，只有 gate/human 不派发。只读节点出现任何文件改动会以 `readonly-violation` 失败。
- **操作日志（P6-04）**：所有写操作与人工操作都记审计——自动执行（engine tick/attempt/transition）、人工审核（批准/驳回计划、门禁、提议）、agent 工具调用、画布按钮点击。**只写文件，不写存储表**：`~/.dsh/orchestrator/logs/<项目名-projectId>/<YYYY-MM-DD>/<类型>.log`（每行一条 JSON），类型 = `engine`（自动执行）/`human`（人工审核）/`ui`（画布按钮）/`agent`（agent 工具）/`system`；无项目事件进 `_global/`；根目录可用 `DSH_ORCHESTRATOR_LOG_DIR` 覆盖；写入是异步旁路，失败不影响主流程。
- **人工门禁改审批员（P6-17）**：计划审批门禁与普通 gate/human 节点都不再等人工点批准，而是派一个**审批员子代理**读计划摘要/节点信息/checks/上游证据后返回「通过 / 驳回+理由」；计划被驳回时理由回传规划代理重改；审批员不可用（无驱动/超时/输出无法解析）时回退人工审批，UI 审批卡仍可用。**高风险双人复核**：策略把计划判为 `high`（且唯一软失败是 P-08）时，再派一名独立审批员盲审，两票通过才自动生效；`critical` 或复核驳回/不可用仍转人工。gate/human 驳回落 `blocked(gate-rejected)`。审批员会话会绑定到门禁节点（`chatSessionId`，UI 打开节点对话即可看完整思考过程），结论与审批员会话 id 写入 `agent.log`（`approval:plan:*` / `approval:node:*`，actor.id=会话 id）。
- **计划审批中间态（2026-12-03）**：审批员在审期间门禁在 store 里仍是 `awaiting-human`，但 `GET /api/orchestrator/state` 多返回 `approval: {available,inFlight,planVersion,sessionId,startedAt,elapsedMs}`；画布卡片/项目统计/强提醒横幅/节点详情据此显示**「自动审批中」**（琥珀色，`data-orch-approval="reviewing"`），不再计入「待人工」。审批员超时（默认 180s）改为 `Promise` 侧真掐表：释放子会话、写 `approval:plan:fallback` 审计、交回人工（`AbortSignal` 只取消当次模型调用，挡不住审批员继续跑）。审批员 prompt 的 reason 改成软上限 200 字（代码截断）并禁止翻存储/插件目录、用 bash 数字符——实测这两类跑偏把一次审批拖到 6 分钟。
- **审批结果可见性（2026-12-03）**：①已结束的计划门禁（`done`/`cancelled`）在详情里只显示**结论**（结论/时间/审批者/驳回理由），不再渲染批准/驳回按钮；旧版本门禁标注「已被 v<新版本> 取代」。②转人工（策略升级 / 双人复核驳回 / 超时）会把理由写到门禁 `lastFail`，审批卡另显示当前计划的 `escalate` 决策（风险等级 + 原因），重启后仍能解释「为什么没人自动放行」。③容器聚合（`project`/`phase`）**跳过系统节点**（`sys:plan-approval-v*` / `sys:gate-*`），计划审批 awaiting-human 不再把项目根也写成 awaiting-human；UI 的「待人工」计数/强提醒横幅/FAB 红点只统计可操作节点（容器与审批中的门禁不计），插件启动时还会对已加载项目做一次幂等的容器状态重算（`store.recomputeContainers`）。④工具层吞掉的异常改由宿主日志记录（`makeToolDefinitions({ onError })`），避免再次出现「工具 internal-error 但数据已落库」无从定位。⑤合并修订提交（`mode:'merge'`）的门禁文案改用**合并后整树**的首波数，不再出现「批准后 0 个首波节点进入 ready」。
- **规划阶段必须写 checks（2026-12-03）**：规划 prompt 之前**完全没提 `checks`**（schema 速查只写 acceptance，§3.7 让把可跑命令写进 acceptance），导致生成 34 个叶子、0 条 checks 的计划——引擎验收时没有东西可跑，合入门禁按状态判过。现在：①§2 增加 checks 写法（`cmd`/`glob`/`file`）与「写盘叶子至少 1 条」；②§3.7「可复跑命令必须同时登记为 checks」；③§3.9 自检加一条；④`validatePlan` 新增 **V25 告警**（acceptance 里是可执行命令但 checks 为空 → `missing-checks`，不阻塞提交）；⑤`orch_plan` 返回的 `next` 直接列出缺 checks 的节点，规划代理当轮就能补；⑥审批员 prompt 增加「机器验收」审查点，并拿到每节点 `checks` 数与全计划 `checksCoverage`。
- **审批员：限时判断题 + 低推理档（2026-12-04）**：新建项目后审批门禁**直接进人工**——审批员继承会话的 `reasoningEffort: max`，把 180s 全花在推理里逐条穷举「计划缺少什么」（单步 128k 字符推理、一句结论都没输出），超时后 `approval:plan:fallback` 转人工。现在：①审批员子会话用 `agentOptions.reasoningEffort: 'low'`（第二名复核用 `high`；provider 不支持时去掉选项重试一次）；②审批 prompt 从 32KB 压到约 5KB——只给「机器已核结论 + 3 个判断题 + 紧凑节点表」，并明确禁止穷举；③超时/不可用/解析失败也把原因写进门禁 `lastFail`（详情里显示「上次自动审批：…」），不再只剩一个 `awaiting-human`。
- **节点对话 = 执行会话（2026-12-04）**：节点卡片显示跑了 8 分 14 秒，点「对话」却是一个 1 秒的 READY 空会话——因为执行走的是 attempt 会话（`createForNode`/隔离会话），而面板的「对话」是**按需另建**的 chat 会话；两者只在「创建它的 driver == 当前 driver」时才复用，driver 一换就彻底分叉。现在：①attempt 一开始就把执行会话绑定成节点对话（`engine/attempt.js` → `store.setNodeChat`），失败/阻断的节点也能回看；②`session/open` **优先返回最近一次 attempt 的会话**（并把 attempt 记录的 `parentSessionId` 作为 SubagentAddress 的父，重启换 driver 也不会认错门），不再给跑过的节点另建空会话；③新增 attempt 字段 `parentSessionId` 记录派发者。
- **终审 = 兄弟门禁节点（2026-12-04）**：高风险双人复核的第二名独立审批员，以前是藏在计划门里的匿名子会话（画布、子智能体列表都看不到）。现在复核一开始就派一个兄弟节点 `sys:plan-final-review-v<N>`（「计划终审 vN」，status=running，并绑定复核审批员的会话）：通过 → `done`，驳回/不可用 → `blocked` + 「终审未通过：…」；人工仍只在「计划审批 vN」上裁决（终审节点 `gate:'none'`，不再造第二个动作点）；启动修复把残留的 running 收敛成 blocked（终审是进程内的，重启后不会自己收尾）。
- **风险明细（2026-12-03）**：计划摘要带 `risk: {class, tags, tagMeta, reasons[], safeguards, contextCounts}`。`tagMeta` 是规则库里的「命中意味着什么 + 人工该核验什么」（通用文案，不针对项目）；`reasons` 每条给出节点、命中原文、写范围、只读、上下游影响、节点级 checks 与可执行验收命令、是否提到回滚/备份，并按写范围标 `context`：`prod`（改生产代码/脚本）/ `test`（测试、e2e、夹具）/ `doc`（纯文档）——`cat:'doc'` 但写 `scripts/*.sh` 的任务仍算 prod；`safeguards` 给全计划叶子数、带 checks 的叶子数、checks 总数，0 条 checks 时直接点明「合入门禁只能按状态判过」。审批卡按标签分组渲染：先讲这条风险会出什么事 + 核验清单，再列每个任务「写入什么 / 影响几个下游 / 有没有兜底 / 命中原文」，任务名可点定位到画布。顺带修了分类误判：`设计令牌 / design token` 不再命中 `security`，同节点同标签不重复计数。

**S6 总览增强**：项目总览顶部汇总条（项目/运行中/已完成/已暂停/质量未通过/待人工）、项目卡片质量门禁徽标（通过/未通过）、项目详情「审计与复核」段（抽样待复核/已复核/误放 + 复核与盲评决策）。**S5 质量门禁**：`orch_quality` 输出证据覆盖率/失效证据率/抽样误放率/合并集成失败率 + 门禁判定；项目 `settings.qualityGate` 开启后，叶子全部 done 时引擎自动评估——通过 → 项目 `done`，失败 → `paused(quality-gate-failed)` + 通知/审计；项目详情新增「质量门禁」段（实际值/阈值/✓✗）；默认阈值 `minAutoAcceptanceConfidence=0.9`（可在项目执行配置里改）。**S2 证据链**已接：attempt 验收通过后自动写内容寻址证据（内容哈希 + 环境锁 depsHash/os/node + checks 命令哈希 + 验收项覆盖 + 哈希链 prevHash），`orch_evidence` 支持 list/verify/replay（replay 校验记录哈希/命令哈希/验收项/依赖锁与当前状态一致）；**只读验收守卫**：checks 声明 `paths` 的验收文件被开发侧改动 → `acceptance-tampered` 失败；证据失效统一入口覆盖变更集 apply / 影响传播 / 计划重提（只改 staleReason，不改内容与哈希）；进度逐节点「有证据按证据、无证据按状态兜底」。UI（S1-M3）已接：项目卡显示加权完成量与失效数、详情「版本与变更」列出当前树/树版本/变更集/审批决策/需求、节点详情显示规格版本/失效原因/关联需求。
- **规划成本（P6-06）**：规划代理 prompt 内联计划 schema 速查（结构/kind/cat/scope/acceptance/边方向/readOnly）并禁止读插件源码猜 schema；实测同一需求从 2.6M token 未出计划降到 176k token 出 15 节点计划。
- **越界归属（P6-07/P6-09）**：基线 diff 的越界文件按三层归属——并发 attempt 时间窗重叠的节点 scope、以及 claim 里声明过的文件；未归属的记 `evidence.unclaimedChanges`（只提示），claim 承认的越界或没有自述变化才 `blocked(scope-violation)`。并行 worker/主会话同时改仓库不再误杀。
- **重试工具（P6-08）**：`orch_retry({projectId,nodeId,reason?})` 把 `blocked` 节点解除阻塞回 `ready`（与画布「重试」同义），agent 可自行修复后继续，不必等人工点 UI。
- **容量口径（P6-10）**：调度容量只统计叶子节点；P6-05 之后容器会聚合成 `running`，但它们不派发、也不占 worker 名额。
- **订阅发布（P6-01）**：读走 `GET /api/orchestrator/subscribe`（SSE，`hello → projects → state`，写操作触发 `project-dirty/projects-dirty` 后服务端合并重建快照再推 `state/projects`）；写走 `POST /api/orchestrator/command`（`{clientId, commandId, type, payload}`），结果经同一订阅连接以 `command-result` 回传。客户端不再轮询（原 2s/10s 轮询已移除）；仅在订阅不可用/断线时降级为一次性 GET 快照。订阅生命周期由 `psConnect/psClose` 管理，连接断开自动重连。
- **存储域**：`orchestrator` **v6**（`compatibleVersions:[1,2,3,4,5]`，旧文件兼容打开、下次写入升 stamp），表 `projects`/`nodes`/`edges`/`attempts`/`notifications`/`proposals`/`requirements`/`changesets`/`tree_versions`/`evidence`/`decisions`/`acceptance_locks`/`merges`/`effects`/`exceptions`/`meta`（keys 见 `domain-schema.js`），单文件全量重写，写队列串行化；`effects` 键 `${projectId}/${effectId}`、`exceptions` 键 `${projectId}/${exceptionId}`。
- **状态机（P3-02）**：`src/host/engine/state.js` 定义 `draft/ready/queued/running/verifying/awaiting-human/blocked/done/failed/cancelled/stale` 与事件迁移表；`store.transition()` 在写队列内做「迁移表 + `expectedStatus/expectedVersion/attemptId` 三键 CAS」，迟到事件返回 `late` 不写节点、重复对账返回 `noop`、非法迁移返回 `invalid-transition`。画布把 `queued` 映射为 ready 档、`verifying` 映射为 running 档。
- **安全边界**：所有 host 读写走官方 `connection.fetch`（`/api` 前缀，宿主 carrier 已完成 cookie/Host/Origin/peer 校验）。P2.5 起项目/节点/审批是全局面，不再按请求方 session 的 workspace 过滤；**驱动会话必须属于项目工作区**：引擎动作（`withDriver`/`resumeAll`）与 `session/open` 都会校验 live driver 的 `header.cwd`，不匹配时引擎改用项目 cwd 重新解析、节点会话直接拒绝（`driver-workspace-mismatch`），`session/ensure` 只接受项目 cwd 并只返回 driver id。错误文案静态化；节点会话创建后显式 pin `workspace-write`；子会话创建时显式传 `cwd=项目 cwd`，不再依赖父会话继承。
- **调试面**：正式 DX 是 `window.orchestratorUI`（协议 0.1.0）——`state/getPanel/getSurface/getReminders/getNodes/getNodeState/getSelected/getView/measure` 与 `openPanel/minimizePanel/closeOverlay/backToConversation/select/clearSelection/fit/focus/initialView/theme`；不含会话 id、不写 console。P0/U5 的 `window.__orchP1`/`__orchP0`/`__orchU5` 与 `orch_p0_probe`、`/orchestrator-p0/*` 已删除。

## 命令

```sh
cd orchestrator
npm test                      # node --test test/*.test.js（纯逻辑 + client stub + 源码守卫 + 产物新鲜度）
npm run build:client          # 由 src/client + src/shared 生成 client.js（改 client/shared 后必跑）
npm run check:client          # 只校验 client.js 是否最新（不写文件）
npm run watch:client          # watch src/client + src/shared，改动自动重建（再刷新 GUI）
node --check index.js         # host 语法
node --check client.js        # client 产物语法
npm run baseline              # 基线证据模块可加载性冒烟（实现已迁到 src/host/engine/baseline.js）
```

`node scripts/verify-domain-schema.mjs` 是 Electron-as-node 的 domain schema 校验器（用运行中 app.asar 的 zod/defineDomain 重建 spec），发布前可跑。

## 限制（P1 已知边界）

- **全局入口的边界**：项目按 workspace cwd 绑定；新建项目只能选 host 已注册的工作区（不提供任意目录输入）。项目节点「对话」直接内嵌项目主控会话；其他节点「对话」在没有同工作区 on-screen 会话时会自动创建一个普通驱动会话再开子代理，避免节点对话重新耦合回「先开会话」。
- **执行引擎已接宿主与 UI（P3-13/P3-14）**：`POST /api/orchestrator/engine`（start/pause/resume/stop/step/continue）与 `GET /snapshot` 已注册；host 装配把 `openSession`/`agents`/`subagents`/`ensureDriver` 接成 tick 计时器 + `sendTurn`（`subagents.sendMessage` + claim 轮询）+ 看门狗/通知/预算/熔断/恢复。UI 侧：项目卡暂停/停止/继续接真实引擎（失败可见 toast），画布/总览状态由订阅发布推送（P6-01，见下），详情 tab 显示最近 attempt/失败/continuation/证据/预算；`stalled`/`awaiting-human` 沿用画布强提醒。P3-15 离线端到端验收已通过（e2e 6/6，含 3 波/continuation/crash/越界/预算/重载）；真机真实模型 turn 待按验收报告 §3 清单执行。P4 进行中：影响面（P4-01）、proposals 存储/生命周期（P4-02）、`orch_impact`/`orch_propose` 工具 + 影响卡数据路由（P4-03）与批准后传播执行/门禁（P4-04）、影响卡 UI（P4-05：详情 tab 待确认变更 + 影响门禁决策、state 待办摘要）已落地。偏差：影响卡落在编排台详情 tab，而非宿主 Chat 自定义事件节点（`uiConversation.events` 未在本轮接入）。P5 进行中：插件重载/应用重启后自动恢复 running 项目（P5-01）与引擎 tick 30s 续租/过期后人工动作先续租（P5-02）已落地；多项目并行隔离 + scheduler 容量接入（P5-03）、200 节点存储/调度压测（P5-04：写入 487ms、读取<1ms、planTick 8ms、state 载荷 143KB）已落地。
- **审批（P2 已接）**：详情审批面走 `POST /api/orchestrator/action`（approve-plan / reject-plan，带 `expectedVersion=planVersion`），成功后刷新 state；计划/门禁之外的暂停/停止项目按钮仍是占位反馈。
- **选中不持久化**：选中节点只在内存；刷新/关闭主面板后重新选节点继续聊。折叠/拖拽位置也不入库。
- **客户端源码与构建**：`client.js` 是生成产物（DSH client loader 只认单文件），源码在 `src/client/`（`manifest.json` 定序的 15 个段）+ `src/shared/`（共用纯逻辑，构建时去 `export` 内联）；改完 `npm run build:client`，忘记构建会被 `test/client-build.test.js` 挡住。画布 stage 模板/CSS 仍与原型 `docs/superpowers/mocks/orchestrator-ui.html`（v0.4 冻结）同源，改原型仍需手工同步 `src/client/140-panel-css.js` / `src/client/100-panel.js`。
- **i18n 部分覆盖**：面板 tabs/详情字段/AX 文案走字典；画布模板里的中文标签、`KIND_META`/`STATUS_META` 中文、部分旧面板文案仍是字面值（en 下会中英混排）。
- **200 节点性能验收需要显式调试开关**：默认没有 fixture/调试入口。控制台 `localStorage.setItem('orch:debug','1')` + 刷新后才有 `window.orchestratorDebug.perf(count)`；验收完 `perf(0)` + `localStorage.removeItem('orch:debug')` 再刷新。
- **未真机取证**：overlay 时代遗留的窄窗抽屉/dockkit z-index 已在 main.panel 架构下基本不适用，但 <1024 面板覆盖式、多实例内存/焦点互扰仍属观察项（P1 单面板）。多窗口/多会话驱动租约、重载恢复在 P5。
- **多实例**：U5 已证 overlay 内可同时跑 3 份原生 Chat，v1 产品形态是单悬浮面板。

## 验收

人工验收清单：`docs/superpowers/plans/2026-11-18-orchestrator-p1-acceptance.md`（P1）、`docs/superpowers/plans/2026-11-18-orchestrator-p2-acceptance.md`（P2）、`docs/superpowers/plans/2026-11-19-orchestrator-global-hub-acceptance.md`（P2.5 全局总览）。P2.5 自动验收结果见 `docs/superpowers/plans/2026-11-19-orchestrator-global-hub-acceptance-report.md`。 P3 执行引擎任务拆分见 `docs/superpowers/plans/2026-11-19-orchestrator-p3-execution-engine-plan.md`。
模块/数据流/存储/slots/安全边界与 P2 接入点：见 [DETAIL.md](DETAIL.md)。
