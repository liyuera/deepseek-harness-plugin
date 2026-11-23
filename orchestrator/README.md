# @liyuera/dsh-orchestrator

DSH 的「编码长任务编排」可视化面：左栏一级面板「编排台」里的无限画布、节点详情与**原生 DSH Chat** 悬浮面板。P1 交付**画布与视图**（领域/存储、节点树读写、画布、原生 Chat、DX/AX/i18n）；P2 交付**计划闭环**（`orch_scan` / `orch_plan`、v0.5 计划校验、`sys:plan-approval-v*` 人工审批门禁与详情审批面）；P2.5 把编排台改为**全局项目总览**：侧栏入口不再要求先打开工作区会话，进入后先看到跨工作区项目列表，可显式新建/打开项目。执行引擎在 P3。

设计冻结：`docs/superpowers/specs/2026-11-17-orchestrator-design.md`（**v0.5.0**：kind 契约 / 能力 / 确定性状态机），原型与截图在 `docs/superpowers/mocks/`（原型 **v0.5.0**）。画布 v0.5 增量（去层级刻度、kind[·cat]、attempt/停滞、待人工强提醒）按 spec §11.18；其余视觉仍与 v0.4/v0.3 冻结面一致。



## 当前状态（2026-11-23）

S1–S7 按 spec §11 全量表验收通过（领域 **v6**，`npm test` **611/611**，schema 校验 **26/26**，审计链校验通过）：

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

```sh
dsh plugin --profile desktop add link:/Users/liyu/Documents/www/DeepSeek/deepseek-harness/deepseek-harness-plugin/orchestrator
```

本包名 `@liyuera/dsh-orchestrator`，`package.json#dsh.bundle.patch` → `cordis.patch.yml` 插入插件本体 `orchestrator`。本包**未发布 npm**，目前只支持本地 `link:` 安装（开发即改即生效）。

安装/更新后（P2/P2.5 host 新增 `orch_scan`/`orch_plan` 工具与全局 `/projects`、`/session/ensure` 路由，**必须重启 DSH**）：

- **host 半边改动（例如 P1 收尾删除 `orch_p0_probe` 工具与 `/orchestrator-p0/*` 路由）必须退出重开 DSH**——host 只在应用启动时装配；
- 只改 client 半边（`client.js`）时，**刷新 GUI（Cmd+R）**即可。

依赖两个宿主 peer：`@deepseek-ai/dsh-storage-domain`、`zod`（宿主从自己的安装目录提供，勿在插件目录再装一份）。

卸载：`dsh plugin --profile desktop remove @liyuera/dsh-orchestrator`。卸载不删会话与域数据（`~/.dsh/storages/orchestrator.json`）。

## 入口

1. 点左栏「编排台」（`sidebar.panellist` 行，order 11，紧跟「自动化任务」）。**不需要先打开工作区会话**；从任何会话（或没有会话时）进入都可以。
2. 主面板默认是**全局项目总览**：按工作区分组列出所有编排项目（节点数 / 完成数 / 待人工 / 计划版本 / 更新时间），可刷新、新建项目、点卡片进入项目。项目画布顶栏提供「删除」（二次确认，级联删除节点/边/执行记录/提议，不可恢复）。
3. 「新建项目」选择 host 已注册的工作区目录并填名称；创建后直接进入项目。也可以让 agent 用 `orch_project` 创建。
4. 进入项目后顶部面包屑「← 全部项目」返回总览；项目画布与节点面板沿用 P1/P2 交互。
5. 节点「对话」：若当前有属于该项目工作区的 on-screen 会话，在悬浮面板内嵌原生 Chat；否则 host 会为项目工作区准备驱动会话，并在**普通对话**中打开节点子会话（返回编排台会恢复刚才的项目视图）。
6. 回到原生会话：工具栏「返回对话」、`Esc` 级联到顶层，或直接点左栏其它面板。

当前用户 demo 数据（`编排台 P1 验收 Demo`，3 个节点）保留在 storage domain 里，可直接用于验收。

## 能力（P1 范围）

- **画布**：24k×18k 无限画布、点阵网格；树布局（v0.5 起**不再画层级参考线/列标题**，深度只决定缩进；卡片 268、水平 84、垂直 26、自适应实测高）；六态（default/hover/active/disabled/loading/focused）+ 选中三轴 `data-state/data-selected/data-rel`；选中关系高亮（上游 amber 实线 / 下游 accent 双线 / 兄弟 violet 虚线 / 无关 `rel-dim`）；折叠胶囊外挂不裁；小地图、图例、项目卡、工具栏（搜索/筛选/工具组）、缩放条、提示条、toast。v0.5 节点卡片显示 attempt 序号/最近失败原因，`stalled` 显示「停滞」，`awaiting-human` 用画布顶部 `role=alert` 横幅 + 面板警示条 + 红色徽标三重强提醒（折叠子树也计入）。
- **全局项目总览（P2.5）**：`GET /api/orchestrator/projects` 读所有项目与工作区；按工作区分组、项目卡显示节点/完成/待人工统计；新建项目显式选 workspace cwd；进入项目不需要 session，项目读写也不再按 on-screen 会话的 workspace 过滤。空项目提供「生成计划」：为项目创建/复用一个**项目主控会话**（cwd-only 独立 Session，cwd=项目目录，显式 pin workspace-write；不加入 workspace 会话列表）。点击「开始规划」后留在画布：画布立即绘制并选中项目节点，悬浮窗「对话」内嵌该项目主控会话；项目节点打开的对话就是主控对话，其余节点仍是子代理会话。审批仍回编排台。空项目（无计划）不显示悬浮窗与 FAB。
- **原生 Chat 悬浮面板**：404px、right16/top70/bottom16；「对话」tab 体是 `sessions.retain(SubagentAddress)` + `SessionProvider` + `renderFactorySlot('conversation.content', {variant:'embedded'})` 的 **100% 宿主 Chat**（消息列表/composer/停止/Markdown/工具卡片都由 DSH 渲染，插件不自绘）；「详情」tab 是本节点只读详情；选中 `sys:plan-approval-v*` 时展示 **P2 计划审批面**（checks / scope / 首波 / 预算 + 批准/驳回）。
- **节点会话**：选中节点后「对话」/双击 → `POST /api/orchestrator/session/open` 懒创建；宿主用 `subagents.startActivation` 建 `workspace-write` 子会话并显式 pin 沙箱，`chatSessionId/chatParentSessionId/chatSandboxPinned` 落库复用。收起面板 → FAB（`data-orch-panel` 保持 mounted，不 release）；关闭/离开面板才 release。
- **工具面**：`orch_project`（create/list/open）、`orch_node`（create/update/delete；既有节点的结构/范围/human-only 字段 → `needs-human`）、`orch_status`（紧凑树）、`orch_scan`（工作区画像）、`orch_plan`（v0.5 计划提交）、`orch_submit_result`（P3-07：claim，只绑定当前 attempt、不直接写 done）、`orch_impact`（P4-03：只读影响面预演）、`orch_propose`（P4-03：写提议 + 返回 blastRadius）。全部按调用会话 cwd 校验归属；`chat*` 会话字段只允许 session/open 服务写；终态只能引擎写、既有节点结构/契约变更只能提议。S2–S7 增加 `orch_require`/`orch_change`/`orch_metrics`/`orch_audit`/`orch_review`/`orch_quality`/`orch_security`；S4 增加 `orch_effect`/`orch_exception`。
- **P2 计划闭环**：`orch_plan` 先跑 V1–V21 子集校验（kind/cat/父子/scope/验收/边/环/上限）；校验失败**不写任何节点**。通过后 planVersion+1、节点落为 draft、项目 `awaiting-approval`，并生成 `sys:plan-approval-vN`（awaiting-human，画布会强提醒）。人工在详情 tab 批准 → 全部非系统叶子 `ready`、项目 `running`、写 `approvedPlanVersion`；驳回 → 门禁 `cancelled`、项目回 `planning`。
- **DX/AX/i18n**：`window.orchestratorUI`（0.5.0，见下；`getSurface().depthGuides === false`、`getReminders()`）；画布 shadow DOM 内 `role=tree/treeitem`、roving tabindex、方向键导航、aria-live、边 `aria-hidden`；面板 tabs `tablist/tab/tabpanel` 键盘可达；`locale.register('orchestrator', {zh,en})`，语言切换画布/详情同步。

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
  client.js                单文件 client bundle（DSH client loader 无打包步骤）；
                           含画布 shadow DOM 引擎 + React 主面板/悬浮面板/详情
  src/host/
    domain.js              类型 + 图校验 + 记录 schema（纯逻辑）
    domain-schema.js       storageDomain 的 zod 声明（v4：projects/nodes/edges/attempts/notifications/proposals/requirements/changesets/tree_versions/evidence/decisions/meta）
    domain-open.js         域生命周期：单飞打开、already-open 重试、卸载关闭
    store.js               storageDomain 适配 + 写队列 + 项目/节点/边 CRUD（唯一 writer）
    tools.js               orch_project / orch_node / orch_status
    plan.js                P2 计划服务：工作区勘察、计划校验/落库、审批状态机
    routes.js              connection.fetch **19 条** exact 路由（全局项目/状态/新建/命令/订阅 + 节点/变更集/审计/证据 + 门禁/影响/重试 + 会话 driver/open/ensure + 规划 draft）
    sessions.js            节点会话创建/复用 + workspace-write pin + chatSessionId 落库
    driver.js              全局节点对话的 driver 解析/创建（节点对话兜底；P3 会切到项目主控会话）
    project-agent.js       每项目主控 Session：cwd-only、sandbox pin、persist plannerSessionId
  src/shared/              client 内联逻辑的 Node 可测副本（ax/detail/dx/i18n/kind-contract/
                           panel-state/panel-surface/canvas-data/permission-ui/canvas-run-state）
  test/                    node --test（纯逻辑 + client stub 冒烟 + 源码守卫/防漂移）
  scripts/                 baseline 冒烟、domain schema 校验
```

- **承载面**：画布注册为 `main` 槽的 keyed entry（key=`orchestrator`），入口是 `sidebar.panellist` 行；画布在 shadow DOM 里自绘（与原型 v0.4 的 stage 结构/CSS 同源），面板/详情/toast 是 light DOM React。`shell.overlay`/右栏 E 方案/`conversation.view` 均未使用（Task 6g 迁移）。
- **数据流**：`MainPanelRoot` 先 `GET /api/orchestrator/projects` 读全局项目/工作区 → 用户点卡片后 `GET /api/orchestrator/state?projectId=[&sessionId=]` → `adaptCanvasGraph`（shared `canvas-data.js` 的逐字内联副本）→ shadow 引擎布局/渲染；`sessionId` 只决定 `context.inlineChat`，不决定项目可读性。用户动作只改内存（选中/折叠/视图/拖拽位置），写库仍走 agent 工具；P2 的审批动作走 `POST /api/orchestrator/action`，新建项目走 `POST /api/orchestrator/project`。
- **原生 Chat**：面板「对话」tab 用宿主 `sessions.retain` 绑定子会话；消息/输入/停止全部是宿主组件，插件只提供 404 外壳、tabs、权限 chip。
- **容器状态聚合（P6-05）**：写入任何节点后按 spec §306 聚合父容器（blocked > stale > running > awaiting-human > 全 done→done；全 draft→draft；全 ready→ready；混合→running），规划中（未批准）容器保持 draft。
- **任务执行语义（P6-02/P6-03）**：`readOnly:true` 仅表示「不得修改文件」，任务仍会被派发执行；**所有 task（含 spec/decision/contract 等设计/调研类）都进入调度队列**，只有 gate/human 不派发。只读节点出现任何文件改动会以 `readonly-violation` 失败。
- **操作日志（P6-04）**：所有写操作与人工操作都记审计——自动执行（engine tick/attempt/transition）、人工审核（批准/驳回计划、门禁、提议）、agent 工具调用、画布按钮点击。**只写文件，不写存储表**：`~/.dsh/orchestrator/logs/<项目名-projectId>/<YYYY-MM-DD>/<类型>.log`（每行一条 JSON），类型 = `engine`（自动执行）/`human`（人工审核）/`ui`（画布按钮）/`agent`（agent 工具）/`system`；无项目事件进 `_global/`；根目录可用 `DSH_ORCHESTRATOR_LOG_DIR` 覆盖；写入是异步旁路，失败不影响主流程。
- **人工门禁改审批员（P6-17）**：计划审批门禁与普通 gate/human 节点都不再等人工点批准，而是派一个**审批员子代理**读计划摘要/节点信息/checks/上游证据后返回「通过 / 驳回+理由」；计划被驳回时理由回传规划代理重改；审批员不可用（无驱动/超时/输出无法解析）时回退人工审批，UI 审批卡仍可用。gate/human 驳回落 `blocked(gate-rejected)`。审批员会话会绑定到门禁节点（`chatSessionId`，UI 打开节点对话即可看完整思考过程），结论与审批员会话 id 写入 `agent.log`（`approval:plan:*` / `approval:node:*`，actor.id=会话 id）。
- **v2/S1 版本化树 + 变更集（领域 v4，2026-11-23）**：新增 `requirements` / `changesets` / `tree_versions` / `evidence` / `decisions` 五张只附表（旧 v1–v3 数据打开无损，树哈希口径升级时自动补基线版本）。工具：`orch_require`（需求 list/create/update/drop）、`orch_change`（preview 生成草案+影响面+策略判定+进度预估；apply 经决策或策略自动批准后应用，标 stale/失效证据/写新树版本/推进 planVersion）。计划提交（`orch_plan`）也生成 `initial-plan`/`plan-revision` 变更集与树版本，审批把 `subjectHash` 绑定到 `planApprovals` 与 `tree_versions.approval`；计划批准/变更集应用后自动启动或续跑项目引擎（工具/agent 路径与 UI 批准按钮均生效），不需要再点「继续」。纯模块：树 spec 投影与稳定哈希（`tree-version.js`）、变更集 diff/影响分类/失效计划（`changeset.js`）、需求追踪矩阵与验收项权重完成量（`traceability.js`）、证据内容寻址+哈希链+环境锁（`evidence.js`）、11 条确定性策略规则与风险分级（`policy.js`）、决策内容绑定/nonce/过期/单次消费/审批者≠作者（`decision.js`）。设计见 [`docs/superpowers/specs/2026-11-23-orchestrator-v2-versioned-graph.md`](../docs/superpowers/specs/2026-11-23-orchestrator-v2-versioned-graph.md)。**S3 策略分级审批**已接：计划审批与变更集 apply 都先跑策略引擎（计划：agent 审批员只能批 `approve`，`escalate` 升级人工；变更集：escalate 落 escalate 决策并停待审批，`orch_change decide` 生成 human 决策、revoke 旧 escalate，再 `apply(decisionId)`）；决策绑定 subjectHash/策略版本/approver/nonce/过期，`verifyDecision` 执行前复核。UI：项目根节点详情新增「待审批变更集」卡（批准并应用 / 驳回），走 `POST /api/orchestrator/changeset`（approve=decide+apply，reject=关闭变更集）。**critical 风险双人复核**：决策带 `requiredApprovals/approvals`，第一票只记 partial（卡片显示 `审批：1/2`），需另一名独立审批者的第二票才能 apply；`verifyDecision` 拒绝票数不足的决策。`orch_metrics` 返回决策/变更集/证据统计、自动审批率、人工介入率、重开成本与按风险等级的确定性抽样清单；`orch_audit` 闭环抽样复核（list 队列 / review 落 append-only `audit-review` 决策，reject 记误放）；`orch_review blind` 用独立子代理做**盲评**（只喂节点契约/改动面/checks/证据，不喂开发自述），结论落 `blind-review` 决策。**S4 合并与验收锁**（领域 v5）：项目可开 `settings.mergeQueue`（延迟合并队列）：attempt 验收通过只入队（节点保持 verifying），引擎 tick 串行合并 → 节点 checks + `settings.integrationChecks` 项目级集成检查 → 通过才落 done（`merges` 记录 queued/merging/applied/conflict/failed + integration 结论）；合并队列按依赖拓扑排序（依赖方后合并）；节点 done 时按改动文件写 sha256 验收锁（`acceptance_locks`），引擎每 5s sweep + 合并后交叉比对，文件漂移 → 节点 `stale(merged-drift)` + 证据失效 + 通知 + 自动重验。UI 项目根详情新增「合并记录 / 验收锁」只读段（状态、文件数、集成检查数、漂移节点、锁版本/时间）。**S7 安全隔离**：`engine/security.js` 扫描危险命令（读 SSH/凭据、删根、提权、远端脚本、强推、删库等）——命中 high/critical 时节点在 attempt 开始前 `blocked(unsafe-check)`（不创建会话、不跑命令），项目级集成检查同样拦截；通知文本统一脱敏（token/私钥/Authorization）；`orch_security` 输出风险等级/scope 覆盖/未配 scope/证据篡改/越界/合并冲突与建议；项目详情「安全策略」段；`settings.allowDangerousChecks` 为显式逃生阀（默认 false）。

**S6 总览增强**：项目总览顶部汇总条（项目/运行中/已完成/已暂停/质量未通过/待人工）、项目卡片质量门禁徽标（通过/未通过）、项目详情「审计与复核」段（抽样待复核/已复核/误放 + 复核与盲评决策）。**S5 质量门禁**：`orch_quality` 输出证据覆盖率/失效证据率/抽样误放率/合并集成失败率 + 门禁判定；项目 `settings.qualityGate` 开启后，叶子全部 done 时引擎自动评估——通过 → 项目 `done`，失败 → `paused(quality-gate-failed)` + 通知/审计；项目详情新增「质量门禁」段（实际值/阈值/✓✗）。**S2 证据链**已接：attempt 验收通过后自动写内容寻址证据（内容哈希 + 环境锁 depsHash/os/node + checks 命令哈希 + 验收项覆盖 + 哈希链 prevHash），`orch_evidence` 支持 list/verify/replay（replay 校验记录哈希/命令哈希/验收项/依赖锁与当前状态一致）；**只读验收守卫**：checks 声明 `paths` 的验收文件被开发侧改动 → `acceptance-tampered` 失败；证据失效统一入口覆盖变更集 apply / 影响传播 / 计划重提（只改 staleReason，不改内容与哈希）；进度逐节点「有证据按证据、无证据按状态兜底」。UI（S1-M3）已接：项目卡显示加权完成量与失效数、详情「版本与变更」列出当前树/树版本/变更集/审批决策/需求、节点详情显示规格版本/失效原因/关联需求。
- **规划成本（P6-06）**：规划代理 prompt 内联计划 schema 速查（结构/kind/cat/scope/acceptance/边方向/readOnly）并禁止读插件源码猜 schema；实测同一需求从 2.6M token 未出计划降到 176k token 出 15 节点计划。
- **越界归属（P6-07/P6-09）**：基线 diff 的越界文件按三层归属——并发 attempt 时间窗重叠的节点 scope、以及 claim 里声明过的文件；未归属的记 `evidence.unclaimedChanges`（只提示），claim 承认的越界或没有自述变化才 `blocked(scope-violation)`。并行 worker/主会话同时改仓库不再误杀。
- **重试工具（P6-08）**：`orch_retry({projectId,nodeId,reason?})` 把 `blocked` 节点解除阻塞回 `ready`（与画布「重试」同义），agent 可自行修复后继续，不必等人工点 UI。
- **容量口径（P6-10）**：调度容量只统计叶子节点；P6-05 之后容器会聚合成 `running`，但它们不派发、也不占 worker 名额。
- **订阅发布（P6-01）**：读走 `GET /api/orchestrator/subscribe`（SSE，`hello → projects → state`，写操作触发 `project-dirty/projects-dirty` 后服务端合并重建快照再推 `state/projects`）；写走 `POST /api/orchestrator/command`（`{clientId, commandId, type, payload}`），结果经同一订阅连接以 `command-result` 回传。客户端不再轮询（原 2s/10s 轮询已移除）；仅在订阅不可用/断线时降级为一次性 GET 快照。订阅生命周期由 `psConnect/psClose` 管理，连接断开自动重连。
- **存储域**：`orchestrator` **v6**（`compatibleVersions:[1,2,3,4,5]`，旧文件兼容打开、下次写入升 stamp），表 `projects`/`nodes`/`edges`/`attempts`/`notifications`/`proposals`/`requirements`/`changesets`/`tree_versions`/`evidence`/`decisions`/`acceptance_locks`/`merges`/`effects`/`exceptions`/`meta`（keys 见 `domain-schema.js`），单文件全量重写，写队列串行化；`effects` 键 `${projectId}/${effectId}`、`exceptions` 键 `${projectId}/${exceptionId}`。
- **状态机（P3-02）**：`src/host/engine/state.js` 定义 `draft/ready/queued/running/verifying/awaiting-human/blocked/done/failed/cancelled/stale` 与事件迁移表；`store.transition()` 在写队列内做「迁移表 + `expectedStatus/expectedVersion/attemptId` 三键 CAS」，迟到事件返回 `late` 不写节点、重复对账返回 `noop`、非法迁移返回 `invalid-transition`。画布把 `queued` 映射为 ready 档、`verifying` 映射为 running 档。
- **安全边界**：所有 host 读写走官方 `connection.fetch`（`/api` 前缀，宿主 carrier 已完成 cookie/Host/Origin/peer 校验）。P2.5 起项目/节点/审批是全局面，不再按请求方 session 的 workspace 过滤；`session/open` 仍要求 live driver 且其 `header.cwd` 等于项目 cwd；`session/ensure` 只接受项目 cwd 并只返回 driver id。错误文案静态化；节点会话创建后显式 pin `workspace-write`。
- **调试面**：正式 DX 是 `window.orchestratorUI`（0.5.0）——`state/getPanel/getSurface/getReminders/getNodes/getNodeState/getSelected/getView/measure` 与 `openPanel/minimizePanel/closeOverlay/backToConversation/select/clearSelection/fit/focus/initialView/theme`；不含会话 id、不写 console。P0/U5 的 `window.__orchP1`/`__orchP0`/`__orchU5` 与 `orch_p0_probe`、`/orchestrator-p0/*` 已删除。

## 命令

```sh
cd orchestrator
npm test                      # node --test test/*.test.js（纯逻辑 + client stub + 源码守卫）
node --check index.js         # host 语法
node --check client.js        # client 语法
npm run baseline              # 基线证据模块可加载性冒烟（实现已迁到 src/host/engine/baseline.js）
```

`node scripts/verify-domain-schema.mjs` 是 Electron-as-node 的 domain schema 校验器（用运行中 app.asar 的 zod/defineDomain 重建 spec），发布前可跑。

## 限制（P1 已知边界）

- **全局入口的边界**：项目按 workspace cwd 绑定；新建项目只能选 host 已注册的工作区（不提供任意目录输入）。项目节点「对话」直接内嵌项目主控会话；其他节点「对话」在没有同工作区 on-screen 会话时会自动创建一个普通驱动会话再开子代理，避免节点对话重新耦合回「先开会话」。
- **执行引擎已接宿主与 UI（P3-13/P3-14）**：`POST /api/orchestrator/engine`（start/pause/resume/stop/step/continue）与 `GET /snapshot` 已注册；host 装配把 `openSession`/`agents`/`subagents`/`ensureDriver` 接成 tick 计时器 + `sendTurn`（`subagents.sendMessage` + claim 轮询）+ 看门狗/通知/预算/熔断/恢复。UI 侧：项目卡暂停/停止/继续接真实引擎（失败可见 toast），画布/总览状态由订阅发布推送（P6-01，见下），详情 tab 显示最近 attempt/失败/continuation/证据/预算；`stalled`/`awaiting-human` 沿用画布强提醒。P3-15 离线端到端验收已通过（e2e 6/6，含 3 波/continuation/crash/越界/预算/重载）；真机真实模型 turn 待按验收报告 §3 清单执行。P4 进行中：影响面（P4-01）、proposals 存储/生命周期（P4-02）、`orch_impact`/`orch_propose` 工具 + 影响卡数据路由（P4-03）与批准后传播执行/门禁（P4-04）、影响卡 UI（P4-05：详情 tab 待确认变更 + 影响门禁决策、state 待办摘要）已落地。偏差：影响卡落在编排台详情 tab，而非宿主 Chat 自定义事件节点（`uiConversation.events` 未在本轮接入）。P5 进行中：插件重载/应用重启后自动恢复 running 项目（P5-01）与引擎 tick 30s 续租/过期后人工动作先续租（P5-02）已落地；多项目并行隔离 + scheduler 容量接入（P5-03）、200 节点存储/调度压测（P5-04：写入 487ms、读取<1ms、planTick 8ms、state 载荷 143KB）已落地。
- **审批（P2 已接）**：详情审批面走 `POST /api/orchestrator/action`（approve-plan / reject-plan，带 `expectedVersion=planVersion`），成功后刷新 state；计划/门禁之外的暂停/停止项目按钮仍是占位反馈。
- **选中不持久化**：选中节点只在内存；刷新/关闭主面板后重新选节点继续聊。折叠/拖拽位置也不入库。
- **原型拷贝需同步**：画布 stage 模板/CSS 与 `docs/superpowers/mocks/orchestrator-ui.html`（v0.4 冻结）同源，改原型需同步 `client.js`；`src/shared/*` 在 `client.js` 里是逐字内联副本，改 shared 忘记同步会让 `test/client-drift.test.js` / `test/ax-contract.test.js` 变红。
- **i18n 部分覆盖**：面板 tabs/详情字段/AX 文案走字典；画布模板里的中文标签、`KIND_META`/`STATUS_META` 中文、部分旧面板文案仍是字面值（en 下会中英混排）。
- **200 节点性能验收需要显式调试开关**：默认没有 fixture/调试入口。控制台 `localStorage.setItem('orch:debug','1')` + 刷新后才有 `window.orchestratorDebug.perf(count)`；验收完 `perf(0)` + `localStorage.removeItem('orch:debug')` 再刷新。
- **未真机取证**：overlay 时代遗留的窄窗抽屉/dockkit z-index 已在 main.panel 架构下基本不适用，但 <1024 面板覆盖式、多实例内存/焦点互扰仍属观察项（P1 单面板）。多窗口/多会话驱动租约、重载恢复在 P5。
- **多实例**：U5 已证 overlay 内可同时跑 3 份原生 Chat，v1 产品形态是单悬浮面板。

## 验收

人工验收清单：`docs/superpowers/plans/2026-11-18-orchestrator-p1-acceptance.md`（P1）、`docs/superpowers/plans/2026-11-18-orchestrator-p2-acceptance.md`（P2）、`docs/superpowers/plans/2026-11-19-orchestrator-global-hub-acceptance.md`（P2.5 全局总览）。P2.5 自动验收结果见 `docs/superpowers/plans/2026-11-19-orchestrator-global-hub-acceptance-report.md`。 P3 执行引擎任务拆分见 `docs/superpowers/plans/2026-11-19-orchestrator-p3-execution-engine-plan.md`。
模块/数据流/存储/slots/安全边界与 P2 接入点：见 [DETAIL.md](DETAIL.md)。
