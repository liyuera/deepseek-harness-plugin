# 编排台 P0 Spike Findings（2026-11-17）

> 环境：DeepSeek Harness Desktop，profile `desktop`，浏览器侧 GUI `http://127.0.0.1:49277`。
> 运行时版本：`dsh --version` = **0.2.2-rc.2**（brief 写的是 0.2.2-rc.1；本机解包源码 `/tmp/dsh-src/@deepseek-ai/` 也是 rc.2，本文件所有代码依据均按 rc.2 取证）。
> 插件：`@liyuera/dsh-orchestrator` `0.0.0-p0`，仓库 `feat/orchestrator-p0` 分支。
> 每节按「结论 / 证据 / 与 brief 的差异 / 后续动作 / 未验证项」记录；**未验证项不得当作已验证**。
>
> **2026-11-18 U5 结论（最新）**：D2 的对话承载最终定为 **U5：`shell.overlay` 画布 + 悬浮面板内 100% 原生 Chat**，用户真机 3 实例同屏验证成立；**E（右栏 `sidebar.right.pane.tab`）退役**，仅保留为历史证据。见 [U5 节](#u5-shelloverlay-画布--悬浮面板内原生-chat2026-11-18-成立)。

## 决策总表（P0-1…P0-7，2026-11-18）

> 下表结论全部取自本文件的实测证据（不是计划里的假设）。D2 的「内嵌宿主 Chat」已被 rc.2 渲染器的 factory 递归保护证伪；D2 先按 **E 方案**（画布主视图 + 右栏宿主 Chat）执行并经真机确认，**后由 U5 取代（2026-11-18，`shell.overlay` 画布 + 悬浮面板内原生 Chat）**——E 退役，仅保留为历史证据。

| 探针 | 结论（实测） | P1 采用路线 | 失败退路 | 证据（findings 小节） |
| --- | --- | --- | --- | --- |
| **P0-1 节点会话（含 D2 对话）** | D1 主线可行：创建返回 `activation.childId`；二次 followup 走 `subagents.sendMessage` 冷恢复（`turns 1→2`、`wasLive=false`），子会话 turn 结束即自然释放 live agent。**跨进程冷恢复已验**（2026-11-18 重启 DSH 后直接 `session-chat`：`wasLive=false`、`coldRestore=true`、`turns 1→2`、回复 `AFTER-RESTART`、会话 `persisted` 且列表可见）。**D2「内嵌宿主 Chat」不可行**：`conversation.view` 内渲染 `conversation.content` 抛 `recursive render of factory 'conversation.content'`（整屏错误）。**最终形态 = U5**：`shell.overlay` 全屏覆盖层画布 + 悬浮面板内 100% 原生 Chat（`sessions.retain` + `SessionProvider` + `renderFactorySlot('conversation.content', {variant:'embedded'})`），用户真机 **3 实例同屏**已验证；**E（右栏宿主 Chat tab）退役**。 | 节点会话按 `childId` 持久化；对话在悬浮面板原生 Chat 内复用宿主 Chat（消息/流式/工具/composer/停止）；画布只留创建/打开与选中联动；create 的临时 dev 路由 P1 换官方通道。 | D1 退「每 attempt 新会话 + 对话只读回看」（D1 改 b）；U5 退「只读回看 + 跳转原生会话」（或拆独立窗口，需决策层确认）。 | [节点会话](#p0-1-节点会话)、[D2 阻断](#d2-阻断conversationcontent-不能在-view-内递归渲染)、[U5](#u5-shelloverlay-画布--悬浮面板内原生-chat2026-11-18-成立) |
| **P0-2 composer chain** | chain 合法形状是 `select` + `priority`（**chain 缺 `select` 才失败；`key` 本身是合法注册字段，只是 chain 选举不用它**）；chain 必须在视图 mount/unmount 时注册/注销，`select` 必须按 `owner.sessionId` 路由（否则抢同页其它 Session 的 composer）；全幅靠视图根 `data-conversation-composer-overlay`；宿主重载后用户目视「全幅 / composer 隐藏 / 切回恢复」三项通过。 | 保留 chain + `activeSessions` Session 路由 + overlay 约定；删除 CSS 兜底与 `window.__orchP0` 调试入口（或收敛成正式能力）；label 改走 locale 字典。 | 保留宿主 composer 但禁用 + 画布下移（§11.1 原退路）。 | [P0-2 视图全幅与 chain](#p0-2-视图全幅--composer-chain) |
| **P0-3 通道鉴权** | 官方 `connection.fetch` 挡裸 curl（401）与跨站/Host（403），鉴权先于路由派发；自建 `webServer` exact 路由无任何鉴权（裸 curl 200）；`connection.fetch` 的 exact route 拿不到 peer/session，所有浏览器连接同属 owner；cookie 边界 = 持有 launch token 的本机进程/同源脚本。 | 写面一律放 `connection.fetch`（路径在 `/api` 下）+ payload 级 session 归属校验（P0 `assertDirectChild` 逻辑可搬）；删除 `/orchestrator-p0/*` 与 `webServer` 路由；创建等需要 host 能力的动作走正式 IPC/connection。 | 自建 `webServer` + 全量自校验（安全项自实现，必须在 UI 明示风险）；不推荐。 | [P0-3 通道鉴权](#p0-3-通道鉴权) |
| **P0-4 沙箱与环境** | 默认 desktop profile 下子会话是 `danger-full-access`（`~/.dsh`、workspace `.git/config` 越界写成功；继承父显式 override / 部署 `defaultPreset`）；显式 `session.append('sandbox/mode', {mode:'workspace-write'})` 立即生效（需「首轮 READY + 冷恢复 followup」两段式避开竞态）；env 洗的是名字模式（`/KEY\|PASSWORD\|SECRET\|TOKEN/i`），`DSH_*` 是受管注入、本应非空。 | 创建后（首轮 READY 前后）显式 pin `workspace-write`，并与 profile `defaultPreset` 对齐（不硬编码）；越界回归避开 `/tmp`；升级权限只能 orchestrator 侧显式审批。 | 上游给 `SubagentStartRequest` 增加 sandboxMode / delegation override（P0 范围外）；否则降级并 UI 明示风险。 | [P0-4 沙箱与环境](#p0-4-沙箱与环境) |
| **P0-5 容量与成本** | `maxActiveSubagents=20`（runtime 读数，整棵 subagent tree 共享）；21 并发 → 19 成功 + 2 `ACTIVATION_LIMIT_REACHED`（推断同树已占 1 槽）；`tokenMeter.measure(session)` 可用（turn 结束后持创建期 Session 引用读整轮 usage）；code-review 对 `origin:'subagent'` 节点会话在 `shouldReview` 首步跳过；rc.2 下 reviewer/verify 因嵌套 `request` 与 spec 不一致起不来（静态推断，fail-open 成 `provider-error`）；24 个探针子会话 rc.2 无删除 API、删不掉。 | 动态读上限 − 安全余量（不写死 20）；错误码拆 `retry-later` / `fatal`（`subagent/delivery-unavailable` 无法区分）；token 按 attempt 结束结算；节点会话保持 `origin:'subagent'`；P1 先修/复验 code-review 再评估触发面。 | token 预算降软上限 + 提示；容量降级为排队/退避（退避后能否成功本轮未验证）。 | [P0-5 容量与成本](#p0-5-容量与成本) |
| **P0-6 证据基线** | 纯 Node 清单 hash 实现（无 git 子进程、无 filter RCE），`baselineId = sha256(排序 [path\0hash])`，15/15 回归；symlink 目标内容 hash 可见、`.git` 三件套（config/hooks/info-exclude）可检出；已知盲区：chmod/xattr/mtime、symlink→目录 200 项截断、worktree `.git` 文件形态、并发归属；P0 不做归属（`outOfScope = violations = foreignChanges`）。 | 函数搬进 `src/host/evidence/`；改为只读 `git ls-files --cached --others --exclude-standard` 枚举 + `realpath` 工作区边界检查 + 归属三分；scope glob 语义与上限按 P1 重定。 | scope 交集 + 人工抽查 + UI 明示证据可信度。 | [P0-6 证据基线](#p0-6-证据基线) |
| **P0-7 画布契约与性能** | 200 节点达标：`renderMs` 18.4（<300）、`panFps` 81.3（≥55）、`relUpdateMs` 0.3 **JS-only**（含一次强制布局读补测 4.4，<50）；卡片实测高 leaf 136–144 / container 147–162（不能当固定高）；`data-*` 三轴齐全、关系类 200 互斥；4 处与冻结原型的偏差待 P1 补（`.metric.err` / collabel `backdrop-filter` / small tier padding 9/11 / 节点 `tabindex`）；`edge.*` 计数含 echo 副本，不是互斥总和。 | 沿用基准页的 DOM/CSS 契约与稳定选择器，颜色换宿主确证 token；平移优先 `will-change:transform` 或视口裁剪；低缩放 tier 切换防抖；补 4 处原型偏差与 AX 红线。 | 视口裁剪 + 节点上限 100。 | [P0-7 画布契约与性能](#p0-7-画布契约与性能) |

> **待办（Task 9 记录）**：**跨进程冷恢复已验证**（2026-11-18 02:26 完全重启 DeepSeek Harness 后，用保留的节点会话 id 直接跑 `session-chat`：`turns 1→2`、`coldRestore=true`、回复 `AFTER-RESTART`）；`orchestrator/.tmp/p0-session-id.txt` 已删除。另：24 个探针子会话在 rc.2 无删除 API、会留在会话列表，只在 §P0-5 记数量，不写其它持久化。

## P0-1 bundle 骨架与安装

### 结论

- bundle 元数据按 brief 落地：`orchestrator/package.json`（包名 `@liyuera/dsh-orchestrator`，host 入口 `index.js`、client 入口 `client.js`，`dsh.bundle.patch` + `dsh.client{platform:web, immediately:true, inject:[ui-conversation]}`）、`orchestrator/cordis.patch.yml`（`insert: [{id: orchestrator, name: @liyuera/dsh-orchestrator}]`）、`orchestrator/icon.svg`（P0 占位）。
- host 半边 `orchestrator/index.js`：`export const name/inject` + `apply(ctx)`，本 task 只打一行 logger，不注册工具/路由（探针按计划留在 Task 2+）。
- 安装命令 `dsh plugin --profile desktop add link:/Users/liyu/Documents/www/DeepSeek/deepseek-harness/deepseek-harness-plugin/orchestrator` **成功（exit 0）**。`runProfilePnpm` 的 reconcile 阶段把 `@liyuera/dsh-orchestrator` 同时写进 profile 的 `dependencies` 与 `dsh.profile.bundles`，并在安装过程中校验过 `cordis.patch.yml` 可加载，因此**不需要再手工改 profile 文件**。
- 安装后必须**完全退出并重开 DeepSeek Harness**，host 插件行与新 client 模块才进入 boot graph；本 task 遵守边界没有重启宿主，所以本节只有安装/静态证据，没有 live 证据。

### 证据

1. 安装输出摘要（完整原文在 `~/.dsh/profiles/desktop/.plugin-manager/logs/` 下本次 operation 的 `pnpm.log`）：

```
✓ Lockfile passes supply-chain policies (verified 23h ago)
[WARN] Issues with peer dependencies found. Run "pnpm peers check" to list them.
dependencies:
+ @liyuera/dsh-orchestrator 0.0.0-p0 <- ../../../Documents/www/DeepSeek/deepseek-harness/deepseek-harness-plugin/orchestrator
Done in 286ms using pnpm v11.28.5
[exit:0]
```

2. `~/.dsh/profiles/desktop/package.json`（只读核对，未修改）：

- `dependencies["@liyuera/dsh-orchestrator"] = "link:/Users/liyu/Documents/www/DeepSeek/deepseek-harness/deepseek-harness-plugin/orchestrator"`
- `dsh.profile.bundles[]` 末尾出现 `"@liyuera/dsh-orchestrator"`
- `node_modules/@liyuera/dsh-orchestrator` 是软链，指向仓库内 `orchestrator/`；`require.resolve("@liyuera/dsh-orchestrator/package.json", {paths:[profile]})` 解析成功。

3. profile 的 `cordis.patch.yml` 里**没有**也不需要 `orchestrator` 行：bundle 自身的 patch 由 `dsh.bundle.patch` 在启动时叠加，profile patch 只放用户覆盖。

4. 静态检查：`node --check orchestrator/index.js`、`node --check orchestrator/client.js` 均通过；`orchestrator/package.json` JSON 可解析。

5. 离线 harness（`/tmp/orch-check.mjs`，`vm` 里起假 `window.__ModuleLoader__` + 假 `ctx.slots`，不写入仓库）跑通 client 模块：`inject`/`register` 收到的字段与下文 P0-2 完全一致；视图 mount 后 chain 注册、`select({sessionId: 挂载会话})` 当选而 `select({sessionId: 其它会话})`/`select({})` 返回 null；unmount 后 chain 注销、`window.__orchP0.composerOwned()` 正确翻转（由评审 Important 引入的 Session 路由也在这个 harness 里覆盖）。

6. host 侧组合校验：`dsh --profile desktop --dump-config` 被拒（`error: profile "desktop" is managed exclusively by the Electron application`，桌面 profile 不能离线 dump）。改用临时 `DSH_HOME`（`/tmp/orch-verify`）+ 非保留 profile 名 `orchtest`，把 desktop profile 的 `package.json`/`node_modules` 软链过去后 `dsh --profile orchtest --dump-config` **成功（exit 0）**，组合出的 profile tree 末尾出现 bundle 层：

```
# == @liyuera/dsh-orchestrator
- id: orchestrator
  name: '@liyuera/dsh-orchestrator'
```

说明 `dsh.bundle.patch` 能被 loader 正确叠加、bundle 行命名无冲突；这是组合层的证据，**不等于** host 已挂载该插件（挂载/`apply` 仍需宿主重载）。

### 与 brief 的差异

- 无（安装命令、包名、patch 形状、入口文件名均按 brief）。
- 环境事实差异：brief 说 DSH 0.2.2-rc.1，实际 `dsh --version` 是 0.2.2-rc.2；`engines.dsh: ">=0.2.2-rc.1"` 在 rc.2 下仍然满足，安装兼容检查通过。

### 后续动作

- 由控制方在宿主重载后确认 host 插件行 active、日志出现 `[orchestrator] P0 spike host loaded`、client 模块 loaded。

### 未验证项（需宿主重载）

- host 插件行是否 active、`apply` 是否执行（日志出现 `[orchestrator] P0 spike host loaded`）。
- client 模块是否进入 boot graph 并执行（`window.__orchP0` 是否存在，取值为 `{version:'0.0.0-p0', view:'orchestrator', pluginId:'@liyuera/dsh-orchestrator'}`）。
- 桌面 profile 无法离线 `--dump-config`，所以「组合成功」之外的启动期加载只有重载后才能取证。

## P0-2 视图全幅 + composer chain

### 结论

- **宿主重载后已由用户目视验收通过（2026-11-18 00:00）**：全幅无滚动条 / 宿主 composer 不可见且不占位 / 切回「对话」tab 恢复 composer 三项通过（live 证据由用户复测提供，本 agent 不代拍截图）。跨会话隔离、切换会话、console 干净、切换闪动仍未验证（见未验证项 4–7）。
- 实际注册字段（与 brief 不一致处已按 rc.2 真实契约改，依据见「证据」）：
  - `conversation.view`（`list`，`scope: session`）：`{ name: 'conversation.view', id: 'orchestrator', order: 20, label: () => '编排台', children: { 'orchestrator.panel': { kind: 'single', scope: 'session' } } }`，组件 `OrchestratorView`。声明 `children` 的作用是让渲染器给视图注入 `renderSlot` 与 `SessionProvider`（Task 3 用）。
  - `conversation.composer`（`chain`，`scope: session`）：`{ name: 'conversation.composer', priority: -100, select: selectComposer }`，组件 `ComposerTakeover`（`return null`）。**没有 `key`/`id`**：chain 条目既不是 keyed 也不是 list cell。`selectComposer` 只对「正在显示编排台的 Session」返回非 null，其余 Session 一律返回 null（decline）。
  - 全幅不是靠 `height:100%` 单独达成的：视图根节点带 `data-conversation-composer-overlay` 属性，conversation 的 CSS 才会把 `.viewArea` 变成 `flex:1 1 0; min-height:0; overflow:hidden`、把 `.composerSeat` 变成 `position:absolute; bottom:0` 的 overlay。缺这个属性时视图只占内容高度的一部分（trajectory 视图同款约定）。
  - chain 条目**在编排台视图 mount 时注册、unmount 时注销**（`client.js:103-121`）：因为 `ComposerChainProps` 只看 Session（`sessionId/session/pendingInteraction`），chain 选举不感知当前 View；常驻注册会把同一会话所有 tab（含「对话」）的 composer 都隐藏，第 3 条验证项必然失败。
  - **跨会话边界（已知限制 + 已解决）**：`conversation.composer` 是「当前 Session 的 composer」的 chain，而 chain owner 带 `sessionId`；如果 view 挂载期间 `select` 无路由地返回非 null，同一个页面上其它 Session 的 composer（侧栏子会话的只读 composer 等）会被一起抢掉。本实现用模块级 `activeSessions` 集合记录「正在显示编排台的 Session」，`select` 只在 `owner.sessionId` 命中集合时当选（`client.js:55-69`）。注册的 `conversation.view` 只会在主对话里渲染（内嵌会话用固定 `views`，见证据），所以集合大小实际是 0/1；引用计数只是防重复注册的防御。
- 调试入口 `window.__orchP0 = { version: '0.0.0-p0', view: 'orchestrator', pluginId: '@liyuera/dsh-orchestrator', composerOwned: () => bool }`，后续 task 的探针挂这里。

### 证据（rc.2 源码，`/tmp/dsh-src/@deepseek-ai/`）

- 视图 slot 与 chain slot 声明：`dsh-client-ui-conversation/src/client/contract/slots.ts:285`（`'conversation.view': { kind: 'list'; scope: 'session' }`）、`:290`（`'conversation.composer': { kind: 'chain'; scope: 'session' }`）；`conversation.content` 工厂的 children 同形：`:365-388`。
- chain 的 owner 只有 Session 三个字段：`slots.ts:652-659`。
- chain 注册字段与选举语义：`dsh-client-ui-renderer/src/client/registry.ts:84-100`（合法字段 `name/children/store/inject/key/id/order/label/select/priority/locale/registrant`，`select` 注释为「Chain-slot routing selector (pure; the core validates presence for chain targets)」、`priority` 为「Chain-slot explicit ordering override (ascending)」）；`dsh-client-ui-renderer/src/client/scoped-slots.tsx:1451-1479`（按 priority 遍历，`select` 返回非 null 的第一个条目当选，`matched` 作为 prop 传给当选组件）；`:1513-1531`（`overlay:true` 时 fallback 包在 `display: elected===null?'contents':'none'` 的锚点里）。
- 真实 chain 注册样板（唯一现存的 `conversation.composer` 占用者）：`dsh-client-ui-subagent/src/client/index.ts:108-116`（`{ name, priority: -10, locale, select }` + 只读 composer 组件）；当选组件用 `matched`：`dsh-client-ui-subagent/src/client/SubagentReadOnlyComposer.tsx:10-12`。
- 真实 view 注册样板：`dsh-client-ui-trajectory/src/client/index.ts:80-87`（`{ name, id, order, locale, label, children, inject }`）。
- 全幅 / composer overlay 的 CSS 约定：`dsh-client-ui-conversation/src/client/skeleton/ConversationRoot.module.css:554-568`（`.scrollBody:has([data-conversation-composer-overlay])` → 自身变成不滚动的相对容器）、`:570-574`（`> conversation.session > .viewArea { flex: 1 1 0; min-height:0; overflow:hidden }`）、`:576-589`（`.composerSeat` 变 absolute overlay）；trajectory 视图同款：`dsh-client-ui-trajectory/src/client/TrajectoryView.tsx:545` + `views.module.css:1-18`。
- 视图按活跃 tab 挂载/卸载（explains mount-scoped chain）：`dsh-client-ui-conversation/src/client/skeleton/DefaultConversationViews.tsx:32-42`（`renderSlot('conversation.view', …, { only: viewId })`）。
- 视图（session 作用域）的 standard props 带 `sessionId`：`dsh-client-ui-session/src/client/index.ts:265-279`（`BUILTIN_SOURCE = { props: ['sessionId'], resolve: … props: { sessionId: binding.sessionId } }`），即 `OrchestratorView(props).sessionId` 可用。
- 内嵌会话不渲染注册的 `conversation.view`：`dsh-client-ui-subagent/src/client/sidebar-chat/index.tsx:130-144`（侧栏子会话 `renderFactorySlot('conversation.content', …, { slots: { views: FixedChatConversationView } })`，views 固定为 Chat）。
- chain 在内容区的调用点（`overlay: true`，fallback 为原生 composer stack）：`dsh-client-ui-conversation/src/client/skeleton/ConversationContent.tsx:174-178`。
- 本仓库实现：`orchestrator/client.js:34`（`CanvasP0`，颜色 token 见 `:39`/`:41`）、`:48`（`ComposerTakeover` 返回 null）、`:55`（`activeSessions`）、`:63-68`（`selectComposer` 按 `owner.sessionId` 路由）、`:74-88`（`OrchestratorView`，根节点 `data-conversation-composer-overlay` 在 `:83`）、`:97-101`（chain 注册字段）、`:103-121`（mount claim/release + 注册/注销）、`:122-128`（view 注册字段）、`:130-136`（`window.__orchP0`）。

### 与 brief 的差异

1. **chain 注册不用 `key`，改用 `select` + `priority`**：brief 的 `{ name: 'conversation.composer', key: ID }` 缺少 chain 必需的 `select`——chain 在 register 时校验 `select` 存在（`registry.ts:93-95`、`scoped-slots.tsx:1461-1462`），没有 `select` 的 chain 条目注册即失败；`key` 本身是合法注册字段，只是 chain 选举不使用它（`key` 用于 keyed slot，例如本仓库 `bug-workflow/client.js:6413-6416` 的 `sidebar.right.pane.tab`）。
2. **接管体不是「注册字段为空、渲染返回 null」的自由 overlay**：chain 的当选者就是一个渲染进 overlay 位置的组件，收到 `matched`；它返回 null 时 overlay fallback 被隐藏，于是 composer 不可见。`ComposerTakeover` 因此是 `function ComposerTakeover() { return null }`，并靠 `select` 当选。
3. **接管不再常驻注册**：brief 在 `apply` 里静态注册 chain。但 chain 的 owner 只有 Session（`slots.ts:652-659`），静态注册会连同一会话「对话」tab 的 composer 一起隐藏，与 brief Step 6 第 3 条验证项冲突。改为编排台视图 mount/unmount 时注册/注销（注册的 `conversation.view` 只会在主对话里渲染——内嵌会话用固定 `views`，`sidebar-chat/index.tsx:130-144`——所以同一时刻只有一份 view 挂载，引用计数是防御性写法）。
4. **chain 必须按 Session 路由（跨会话边界，评审后修复）**：chain 是「当前 Session 的 composer」的 chain，owner 带 `sessionId`；`select` 若无条件返回非 null，编排台视图挂载期间会把**同一个页面上其它 Session 的 composer** 一起抢掉（例如侧栏子会话的只读 composer、或另一个 Session 的 composer 出口）。这是 `ConversationContent`（`ConversationContent.tsx:174-178`）里按 Session 渲染的唯一 chain 出口，不区分 View 也不区分页面上的哪个会话。修复：`activeSessions` 记录正在显示编排台的 Session，`select(owner)` 仅当 `owner.sessionId` 命中时返回 `{ owner: 'orchestrator' }`，否则返回 null（decline）；因此「编排台开着 + 打开侧栏子会话」时子会话的 composer 不受影响。**已知限制**：`select` 语义上是「纯函数」，这里读取的是本插件自己的 mount 注册表（只读、无副作用）；视图 Session 变化时靠 layout effect 的 cleanup/re-claim 触发 chain 重注册，保证选举结果与当前挂载 Session 一致。
5. **视图根节点加 `data-conversation-composer-overlay`**：brief 只写了 `position:relative; width/height:100%`。rc.2 里没有这个属性 `.viewArea` 是 `flex:1 0 auto; min-height:auto`（`ConversationRoot.module.css:508-512`），视图不会拿到确定高度，`inset:0` 的画布可能塌成 0 高；带上属性后才走到 `:570-589` 的全幅 + overlay 分支。这是 trajectory 视图的同款写法。
6. **label 仍是硬编码中文**（`() => '编排台'`，brief 原样）：P0 可接受，正式化时应走 locale 字典。
7. **颜色用真实 token**（评审后修复）：画布背景 `var(--dsw-alias-bg-base, #ffffff)`、文字 `var(--dsw-alias-label-secondary, #5f6368)`，hex 只是 fallback；`--dsw-alias-bg-base` / `--dsw-alias-label-secondary` 都有亮/暗两套值（`dsh-client-ui-theme/src/styles/design-platform.css:177/329`、`:260/412`），暗色主题下不会出现 `#fafaf8` 亮底。
8. **未提前实现 Task 2+**：没有探针工具、没有 dev 路由、没有 `orchestrator.panel` 的实际使用方（只声明了 slot）；host 半边 `index.js` 的注释也已对齐 Task 1 的实际情况（只做装配 + 一行日志）。

### 后续动作

- 三项目视验收已由用户完成（2026-11-18 00:00，见结论）；剩余跨会话边界 / 切换会话 / console / 闪动（未验证项 4–7）待补。截图由用户侧留存，本 agent 不代拍、不入库。
- 若 composerSeat 在接管态仍留下可点击的空壳或渐隐带，Task 2 再决定是否给接管体一个显式高度 0 / pointer-events:none 的占位。
- Task 3 起用 `renderSlot('orchestrator.panel', …)`（视图已声明该 child，渲染器会注入 `renderSlot` + `SessionProvider`）。
- P1 正式画布替换 `CanvasP0`，并把硬编码 label 换成 locale 字典；`activeSessions` + `selectComposer` 的 Session 路由必须保留（不要退回无条件 `select`）。

### 未验证项（宿主重载后剩余；编号保留原清单）

**已验证（2026-11-18 00:00 用户目视）**：原 1 全幅（内容区被画布铺满、无滚动条）、原 2 composer 被接管（宿主 composer 不可见且不占位）、原 3 切回「对话」恢复。

4. **跨会话隔离（评审 Important，重载后必测）**：在会话 A 打开「编排台」后，于侧栏打开同一/其它会话的子会话 chat（embedded conversation）：子会话 composer 必须不被编排台接管（只读 composer / 正常 composer 按它自己的 chain 规则显示），不得出现 composer 空白或被隐藏。验收点：子会话的 `conversation.composer` 出口里 fallback/只读接管正常，`select` 对非编排台 Session 返回 null。
5. **切换会话**：编排台激活时切到另一个 Session，再切回；各 Session 的 composer 只在「该 Session 正显示编排台」时被接管，其余时候恢复。验收点：`window.__orchP0.composerOwned()` 与当前主对话 Session 的视图状态一致。
6. （附带）console 无插件报错：client 模块加载错误、`select` 校验错误、`conversation.composer` 注册错误。
7. （附带）切换瞬间是否有 composer 闪动：layout effect 用于规避，但未目视验证。

## P0-1 节点会话

> （host 探针实测，2026-11-17）

> 探针：`orchestrator/spike/probes.js` + `orchestrator/index.js` 注册的临时工具 `orch_p0_probe`
> （`probe=session-create|session-chat|session-resume`，`additionalProperties:false` 真实校验）。
> 取证方式：**不重启宿主**，用 `plugin_manager set_plugin include:orchestrator false→true` 重载 host fiber（返回 `applied`），
> 下一步工具面即出现 `orch_p0_probe`（宿主 tool schema 更新），说明 `apply()` 已执行且注册成功。
> 子会话 id 只写入 `orchestrator/.tmp/p0-session-id.txt`（gitignored）；本节只写脱敏结论。

### 结论

- **D1 可行（主线），不需要退路 b**：节点会话**能建**、**能二次 followup**；冷恢复的**机制**（live agent 已释放 → 从持久化恢复 → 投递 → 产生新 turn）已在进程内实测通过。
- **创建字段**：`activation.childId`。实际 keys = `childId, name, result, dispose, messageId`——brief 候选的 `childSessionId`/`sessionId`/`child.sessionId` **都不存在**。
  创建 spec 还必须带 `signal: AbortSignal`（rc.2 必填），且创建用的 signal 必须**永不过期**（发布后再 abort 会取消子会话剩余轮次工作）。
- **节点会话不常驻**：`delivery:'caller'` 的 continuable 子会话在「turn 结束且 inbox 为空」时被**自然结算**并释放 live agent/manager residency（实测 `agentLiveAfterFirstTurn=false`）。
  因此第二次 followup 每次都走 manager 的 `restoreTarget()` 冷恢复路径——这正是 D1 需要的行为，但代价是每次 followup 多一次持久化加载。
- **二次 followup 结果**：`ok:true`；同一会话 `turns 1→2`（`endedTurns` 同步 2）、最后 assistant 文本 `STILL-ALIVE`、`wasLive=false`（确证走冷恢复）；followup 被接受并返回 `messageId`。宿主侧的 subagent 结算通知也把子会话收尾消息回报到了本会话（旁证新轮次真的跑了）。
- **冷恢复状态：机制已验证（进程内）+ 跨进程已验证（2026-11-18 重启后）**。重启后 `orch_p0_probe {probe:'session-chat'}` 实测 `wasLive=false / coldRestore=true / turns 1→2 / lastAssistantText='AFTER-RESTART' / sessionSource='persisted'`，证明 D1 的「重启后继续同一节点会话」成立。裸 `agents.resume({resumeSessionId})` 对**已释放**的 continuable 子会话能成功返回 `AgentHandle {agent, dispose}`（agent id 匹配），但这**不是推荐路径**：session-controller 对 subagent-owned session 直接抛 `ApiSessionSubagentOwnership`，官方冷路径是 `subagents.sendMessage → manager.restoreTarget()`。实测裸 resume + 立即 dispose 之后会话**仍可继续冷恢复**（第三轮 followup 成功，`turns 2→3`），未发现 `session/end-seed` 残留破坏续用。
- **会话列表可见性**：创建后即可在 `sessionQuery.listSessions()` 中命中（列表 752 条里 `listed:true`），即节点会话作为普通持久化会话对会话列表可见、可回看。
- **未验证（不得当作已验证）**：**宿主进程重启后**的冷 resume；容量满时 restore 的行为；极端并发/中断下的 restore；桌面 UI 侧栏的目视呈现（只验证了 durable 列表命中）。

### 证据（逐条命令/结果）

1. `node --check orchestrator/index.js orchestrator/spike/probes.js` → 通过。
2. 重载：`plugin_manager {action:'set_plugin', target:'include:orchestrator', enabled:false}` → `{"changed":true,"application":"applied"}`；再 `enabled:true` → 同样 `applied`。下一步工具面出现 `orch_p0_probe`（宿主下发 Updated Tool Schemas）。
3. `orch_p0_probe {probe:'session-create'}` → `ok:true`：
   - `data.activationKeys = [childId,name,result,dispose,messageId]`；`name = t2-implementer/agent-1`；`messageId` 有值；`persisted:true`；
   - `data.firstTurn = {settled:true, stopReason:'completed', output:'OK'}`；
   - `data.agentLiveAfterFirstTurn = false`；
   - `data.session = {source:'persisted', turns:1, endedTurns:1, lastEventType:'turn/end', lastAssistantText:'OK'}`；
   - `data.idFile = 'written'`（只写 `orchestrator/.tmp/p0-session-id.txt`，`git check-ignore` 确认被忽略）。
4. `orch_p0_probe {probe:'session-chat', sessionId, text}` → `ok:true`：`wasLive:false`、`coldRestore:true`、`turnsBefore:1`、`turnsAfter:2`、`endedTurnsAfter:2`、`lastAssistantText:'STILL-ALIVE'`、`lastEventType:'turn/end'`、`listed:{available:true,listed:true}`、返回 `messageId`。
5. `orch_p0_probe {probe:'session-resume', sessionId}` → `ok:true`：`wasLive:false`；`rawResume = {ok:true, handleKeys:['agent','dispose'], agentIdMatches:true, liveAfterResume:true}`（随后立即 dispose）；`restartVerification:'pending-controller-restart'`；`supportedColdPath:'subagents.sendMessage(caller, sessionId, content, {signal})'`；会话事实仍 `turns:2`、`listed:true`。
6. 第三轮 `session-chat`（在裸 resume+dispose 之后）→ `ok:true`：`turns 2→3`、`lastAssistantText:'STILL-RESUMABLE'`、`wasLive:false`。证明裸 resume 不破坏 continuable 状态。
7. 参数校验：`orch_p0_probe {probe:'session-chat', sessionId, unexpected:'x'}` → `{ok:false, code:'invalid-arguments', message:'未知参数：unexpected'}`。因为普通注册不走宿主预校验（`mr-loop/src/host/tools.js` 同款说明），`additionalProperties:false` 在 `execute` 里落成了真实拒绝。

### 与 brief 的差异

1. **创建字段**：用 `activation.childId`（brief 的 `activation?.childSessionId ?? activation?.sessionId ?? activation?.child?.sessionId` 三个候选在 rc.2 下全是 `undefined`；源码 `dsh-subagent/src/types.ts:49-66`）。
2. **`startActivation` 必须给 `signal`**（`types.ts:43`）：brief 的 spec 没有 `signal`。用永不 abort 的 `AbortController().signal`；不能用超时 signal（发布后 abort 会取消子会话剩余轮次）。
3. **二次 followup 不走 `agent.followup({role,source,content})`**：rc.2 的签名是 `agent.followup(message: UserMessage)`（`dsh-agent/src/runtime-types.ts:252`），`UserMessage` 必须由 `@deepseek-ai/dsh-llm` 的 `createUserMessage()` 铸造（`dsh-subagent/src/manager.ts:656` 内部就是这么做的），而插件 host 半边没有该包的依赖声明（profile 的 `node_modules` 只解析插件自身依赖，mr-loop 等现有插件的 host 代码同样不 import `@deepseek-ai/*`）。改用官方投递口 `subagents.sendMessage(sender, targetId, content, {signal})`（`dsh-subagent/src/manager.ts:567`）：live 时内部 `agent.followup(message)`（steer 语义，idle 就起新 turn），已释放时先 `restoreTarget()`（`manager.ts:1214`）冷恢复再投递，返回 `messageId`。
4. **`agents.resume` 的字段是 `resumeSessionId`**，不是 `sessionId`（`dsh-agent/src/index.ts:127-129`、`:429`）；返回 `AgentHandle {agent, dispose()}`（`:160`）。brief 的 `agents.resume({sessionId})` 会得到空 id 的失败。
5. **创建后必须等首轮结束**（`await activation.result`）才能保证第二次 followup 是「第二轮」；而结算会销毁 live agent（`manager.ts:970-1036` `watchLocalSettlement`/`settlementState`），所以 brief 假设的「live agent + 直接 followup」在 `delivery:'caller'` 下不成立，必须走冷恢复投递。
6. **探针额外取证**：用 `sessionQuery.observeSession(id, {signal})` 读冷会话日志、`sessionQuery.listSessions(signal)` 查列表可见性（brief 没写这部分）。冷会话没有 live agent，只能这样取「新 turn」证据。
7. 工具描述/参数枚举保留 brief 的三种 probe；Task 5/6 追加 `sandbox`/`capacity` 时需同步改 `parameters.probe.enum` 与 `execute` 分支（已在代码注释里标注）。

### 后续动作

- **跨进程冷 resume（控制方重启后）✅ 2026-11-18 已验证**：完全退出并重开 DeepSeek Harness → 回到本会话 → **不先调裸 resume**，直接 `orch_p0_probe {probe:'session-chat', sessionId:<重启前保留的 id>}` → `ok:true`、`turns 1→2`、`lastAssistantText='AFTER-RESTART'`（D1 不再需要退路 b）。
  已知前置条件：持久化日志可读；子树 root 在重启后已 live；`maxActiveSubagents` 容量未满。
  若失败，预期错误码为 `subagent/not-resumable` / `subagent/delivery-unavailable` / `UNAUTHORIZED`（创建祖先 catalog 缺失或 root 不 live）→ 那时才考虑 D1 退路 b「每次 attempt 新会话 + 对话只读回看」。
- Task 3 直接用 `session-create` 返回的 `data.sessionId`。

### 未验证项

1. ~~宿主重启后的跨进程冷 resume~~ → ✅ 已验证（2026-11-18 重启后 `session-chat`：`turns 1→2`、`AFTER-RESTART`）。
2. `maxActiveSubagents` 容量满时 restore 的行为（`delivery-unavailable`）。
3. 并发 followup / 轮次进行中 resume 的锁行为。
4. 桌面 UI 侧栏/子会话面板里该节点会话的实际呈现（只取证了 durable 列表命中）。

## D2 阻断：conversation.content 不能在 view 内递归渲染

### 结论

**D2「在编排台视图（`conversation.view`）里内嵌一个宿主 Chat（`conversation.content`）不可行。**
即使 `variant: 'embedded'`，只要在 `conversation.view` 内部再调用
`renderFactorySlot('conversation.content', …)`，渲染器会立即抛
`recursive render of factory 'conversation.content'`，视图整屏变成错误边界（用户截图实测）。

### 错误原文（用户实测）

```
编排台渲染出错（P0）
recursive render of factory 'conversation.content'
```

### 触发条件与源码证据

- 主对话本身就在 `conversation.content` factory 树里：`ConversationMainPanel.tsx:40` 用
  `renderFactorySlot('conversation.content', {variant:'main',…})` 渲染内容；注册视图的
  `conversation.view` 是它的子槽（`conversation.content` → `conversation.session` → `conversation.view` → 本视图）。
- 渲染器有 factory 递归保护：`dsh-client-ui-renderer/src/client/scoped-slots.tsx:1029-1035` 用
  `FactoryAncestryContext` 记录当前 factory 祖先，`ancestors.has(name)` 时抛
  `SlotOwnershipError('recursive render of factory ...')`；`FactoryOutlet` 在渲染前无条件检查。
- 官方右栏子会话能用同一个 factory，是因为它在 `sidebar.right.pane.tab` 的资源树里、**不在**主对话
  `conversation.content` 的 factory 祖先链内（`dsh-client-ui-subagent/src/client/sidebar-chat/index.tsx:130-144`）。

### 影响

- D2 的「内嵌宿主 Chat」路线作废：不能在编排台视图里复用宿主的 `conversation.session`/Chat 渲染。
- 保留可行部分：`sessions.retain(SubagentAddress)` 仍可用（拿 `SessionReference`）；
  子会话消息可以从 `reference.binding.eventSource` 读（`ObservableSnapshot<SessionEventWindow>`）；
  发送/中止可以直连 `reference.binding.session.prompt(...)` / `.cancel()`（SessionFace 官方行为口，
  addressed 子会话内部路由到 `subagents.prompt` / `subagents.interruptByUser`，不需要 dev 路由）。
- 因此 P0 先改为**自绘 transcript 兜底**（见下一节），该兜底随后被 E 方案取代（见下）。

### E 方案：右栏宿主 Chat（用户选择）

> 取证日期：2026-11-18；实现：Task 3E，commit `feat(orchestrator): open node session chat in right sidebar`。

**用户决策**：D2 的内嵌路线作废后，用户选择 **E 方案**——画布占主内容区，节点会话的宿主 Chat 放**右侧栏 tab**。
理由：右侧栏在 layout 的独立渲染树里、**不在** `conversation.content` factory 的祖先链内，可以合法内嵌宿主 Chat；
做法与官方 `dsh-client-ui-subagent` 的 sidebar-chat 同款，直接复用宿主 composer / streaming / markdown / 工具卡片，
不需要自绘聊天 UI（自绘 transcript 那条 P1 路线因此作废）。

**实现路径**（只改 `orchestrator/client.js`；`index.js`、`spike/routes.js` 未改）：

1. **右栏 tab 类型**：`ctx.sidebarRightTabs.register({ id:'@liyuera/dsh-orchestrator', kind:'orchchat', title:()=>'节点对话' })`
   （页面型：无 `patterns`/`canOpen`，用 `openTab(kind)` 打开）。
2. **tab 体**：`ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
   name:'sidebar.right.pane.tab', key:<上面的 id>, children:{ 'orchestrator.chat.conversation':{ kind:'single', scope:'session' } } }, ChatTabBody))`。
   - `key` 必须等于 tab 类型的 `id`：`SidebarRight.tsx` 用 `renderSlot(seat, {}, { entryKey: definition?.id })` 分派 tab 体。
   - 只有声明了非 root 作用域的 children，渲染器才注入 `SessionProvider` + `renderSlot`
     （`dsh-client-ui-renderer/src/client/scoped-slots.tsx:633-641`）。
3. **tab 体逻辑**：从模块级 store 读当前节点会话（`{parentSessionId, childSessionId}`，只在内存、不写 URL/日志）→
   `sessions.retain({parentSessionId, childSessionId, mode:'continuable'}, {source:'orchestratorChat'})` →
   `<SessionProvider session={reference}>{renderSlot('orchestrator.chat.conversation', {})}</SessionProvider>`；
   unmount / 选择变化时 release（关掉再重开 tab = 重新 retain、重读持久化历史）。
4. **conversation slot**：`ctx.slots.inject('orchestrator.chat.conversation', () => ctx.slots.register(
   { name:'orchestrator.chat.conversation' }, ConversationPanel))`；`ConversationPanel` 照抄官方 sidebar-chat：
   `renderFactorySlot('conversation.content', { variant:'embedded', phase, hero }, { slots:{ views: FixedChatView } })`，
   `FixedChatView` = `props.renderSlot('conversation.session', { view:'chat' })`；phase/hero 由 `useSession`/`useConversation`/`useSessions` 计算。
5. **画布**：`conversation.view` 只保留画布占位 + 「创建节点会话」（dev 路由 create）+「打开节点对话」+ 左上诊断；
   删除浮动面板、自绘 transcript / composer / 停止按钮。create 成功后 `setSelection(...)` 并
   `ctx.sidebarRight.openTab('orchchat')`；「打开节点对话」按钮用同一调用重开/切回 tab（页面型 tab 按 kind 去重）。
6. **不再在 `conversation.view` 内调用 `renderFactorySlot('conversation.content')`**（递归保护的触发条件）；
   只在右栏 conversation slot 里调用。
7. composer chain + `VIEW_CSS` 兜底保留（画布仍占主内容区，主会话宿主 composer 继续隐藏）。

**静态验证**（本 agent，2026-11-18）：

- `node --check`：`orchestrator/client.js`、`orchestrator/index.js`、`orchestrator/spike/routes.js` 全通过。
- 离线静态装载（mock React + mock ctx，临时脚本在 `/tmp`、不落库）PASS：tab 类型
  `{id:'@liyuera/dsh-orchestrator', kind:'orchchat', title:'节点对话'}` 且无 `patterns`；tab 体
  `key` = 类型 id、children 声明 `orchestrator.chat.conversation`（scope session）；三个 slot 注册
  （tab 体 / conversation / conversation.view）都是函数组件；`window.__orchP0` 诊断口齐全，
  `openChat()` 确调到 `openTab('orchchat')`。
- 降级组合（mock 掉 `sidebarRight`/`sidebarRightTabs`）PASS：`apply` 不抛，`conversation.view` 仍注册，
  右栏三件注册整体跳过，`openChat()` 只写静态错误——组合里没有右栏时画布不受影响。
- `plugin_manager` 重载 `include:orchestrator`（false→true）：`applied`、warnings 空；host 探针 `orch_p0_probe` 重新出现。
- `POST /orchestrator-p0/create`（curl，`x-orch-session` = 本会话）→ **200 `{ok:true,data:{sessionId}}`**（本机秒级返回）。

### 用户真机验收记录（2026-11-18 00:48）

用户复测（真实 GUI，页面刷新后）：**E 方案可用——右栏宿主 Chat 正常**。创建节点会话后右侧栏出现「节点对话」tab，tab 内是宿主 Chat（子会话持久化历史 + 宿主 composer），不是占位/错误；在宿主 composer 发消息能收到回复；画布侧没有 `recursive render of factory 'conversation.content'` 整屏错误。

**已验证（原 1–4，不再列为未验证）**：

1. 页面刷新后打开「编排台」：画布 + 左上诊断出现，无 factory 递归整屏错误。
2. 点「创建节点会话」→ 右侧栏自动出现并聚焦「节点对话」tab。
3. tab 体渲染宿主 Chat（子会话历史 + 宿主 composer），不是占位/错误。
4. 右栏宿主 composer 可发送且有回复（宿主既有 subagent 通道）——「宿主 Chat 正常」覆盖基本收发。

**仍未验证项（保留原编号，供 P1 / 后续复测）**：

4b.（原 4 附带）停止按钮真实中断，以及 Network 里无 `/orchestrator-p0/chat`、`/orchestrator-p0/abort` 请求——未单独取证。
5. 关掉「节点对话」tab → 点画布「打开节点对话」→ tab 重新出现，历史与输入仍在（重新 retain、重读历史）。
6. 切走「对话」再切回「编排台」：画布/诊断保留；右栏 tab 若仍开着，重新挂载时重新 retain，无
   `Session reference is not active in this Controller` 报错。
7. console 无 client 报错：`SlotOwnershipError` / `recursive render` / `Session reference is not active` /
   `sidebarRight: no tab type is registered` 均不应出现。
8. 回归 P0-2：编排台激活时主会话宿主 composer 仍不可见、切回「对话」恢复（2026-11-18 00:00 已验）；**其它 Session 的 composer 不被抢**未验。
9. 右栏窄宽 / 分栏 / 浮动面板下宿主 Chat 是否铺满 tab 体（`chat-tab` 根是 `width/height:100%` 的 flex）。
10. 页面刷新后（模块级选择丢失）：若右栏 tab 因页面恢复仍在，应显示「还没有节点会话」占位而不是报错；
    重新点「创建节点会话」可再建一个。

> 仍未验证的一点：`sidebarRight`/`sidebarRightTabs` 已写进 client 插件 `inject`，若目标宿主版本没有这两个服务，
> 插件 apply 会被跳过（编排台 tab 消失）——本机 rc.2 有，属版本前提而非 P0 缺陷。

## U5：shell.overlay 画布 + 悬浮面板内原生 Chat（2026-11-18 成立）

> 取证：`2026-11-18-orchestrator-u5-overlay-chat.md`（实现与源码依据）+ 用户真机复测（本文件回写）。
> 实现：`orchestrator/client.js`（U5 注册 + 卡片内原生 Chat）；E 代码保留但不再作为 v1 路线。

### 结论

**U5 成立。** 画布注册到 `shell.overlay`（root 作用域全屏覆盖层）后，覆盖层里可以 `sessions.retain(SubagentAddress)` + `SessionProvider` + `renderFactorySlot('conversation.content', {variant:'embedded'})` 渲染 **100% 原生 DSH Chat**；同一屏可同时运行多份（用户真机验证 3 份）。D2 的「`conversation.view` 内渲染宿主 Chat 递归阻断」不再相关：覆盖层**不在**主对话 `conversation.content` 的 factory 祖先链内。

### 用户真机验证（2026-11-18 11:4x）

用户复测（真实 GUI，页面刷新后，以真机截图取证）：

1. **3 张卡片同时显示 3 份原生 Chat**（关键判定）：顶栏 `U5 instances: 3 / overlays 1`。
2. **原生输入框、token 统计正常**（不是占位/错误态）。

**判定：U5 成立**（关键判定 = 三份原生 Chat 同屏）。其余交互（发送互不影响、平移缩放不吃事件、关开恢复）未逐条取证，清单见 `2026-11-18-orchestrator-u5-overlay-chat.md` §5。E 方案（右栏 `sidebar.right.pane.tab`）随之退役，仅保留为历史证据。

### 实现要点

| 要点 | 做法 |
| --- | --- |
| 画布 | `slots.register('shell.overlay', { id, order: 200, children: { 'orchestrator.chat.conversation': { kind:'single', scope:'session' } } }, Canvas)` |
| 入口/退出 | `sidebar.footer.action`「编排台」开；覆盖层「返回对话」/关闭/`Esc` 退回原生会话 |
| 会话 | `sessions.retain({parentSessionId, childSessionId, mode:'continuable'}, {source})` → `SessionProvider` |
| Chat | `renderFactorySlot('conversation.content', {variant:'embedded'}, {slots:{views: FixedChatConversationView}})`；消息/输入/流式/工具卡片全宿主渲染 |
| 面板形态 | 单悬浮面板跟随选中节点；收起保持 mounted、关闭 release；详情/审批在面板「详情」tab |

### 未验证 / 风险（不得当作已验）

1. **overlay z-index**：`shell.overlay` 在 frame 里是 `z-index:20`；窄窗抽屉（71）/遮罩（70）/dockkit float layer（60）可能压住覆盖层——只测了常规桌面窗口。
2. **多实例内存/焦点**：3 实例同屏可用，但长时间运行、composer 焦点、快捷键、streaming 并发刷新未观察。
3. **关层后会话行为**：关闭覆盖层 = unmount + release；节点会话是否继续跑需 P1 retain 策略决策。
4. **宿主升级**：`shell.overlay` / `sidebar.footer.action` 的注册契约随宿主版本变化，rc.2 之外未验。

## P0-1 面板内嵌（D2）：阻断 + 自绘 transcript 兜底

> 取证日期：2026-11-17/18；阻断修复轮 2026-11-18；**E 方案取代 2026-11-18**。
> **⚠️ 本节是历史记录**：自绘 transcript 兜底已被 E 方案（右栏宿主 Chat，见 `## D2 阻断` →
> `### E 方案：右栏宿主 Chat（用户选择）`）取代；「内嵌三件套」则是更早的已阻断方案。
> 浏览器目视验收仍待用户复测（本 agent 不能操作 DSH GUI）。

### 结论（自绘 transcript 兜底——已被 E 方案取代，历史）

- **原「内嵌宿主 Chat」方案废弃**：`conversation.content` 不能在 `conversation.view` 内渲染
  （渲染器 factory 递归保护，用户实测整屏报错）。`SessionProvider` / `renderFactorySlot` 方案随之删除。
- **当前 P0 实现 = 常驻面板 + 自绘 transcript + 直连 SessionFace**：
  1. `sessions.retain({parentSessionId, childSessionId, mode:'continuable'}, { source:'orchestratorP0' })` 拿 `SessionReference`；
  2. `reference.binding.eventSource`（`ObservableSnapshot<SessionEventWindow>`，`getSnapshot()/subscribe()`）→
     `React.useSyncExternalStore` → 自绘消息列表（最近 200 条；`user/message`、`assistant/message`、`tool/call` 一行工具名）；
  3. 发送 = `reference.binding.session.prompt([{type:'text',text}], 'queue')`；停止 = `reference.binding.session.cancel()`
     （都是 `SessionFace` 官方行为口；addressed 子会话内部路由到 `subagents.prompt` / `subagents.interruptByUser`，
     **client 不再经 dev 路由发消息/中止**）；
  4. create 仍走 dev 路由（只有 host 能 `startActivation`），超时 150s；`/chat`、`/abort` 路由保留给 P0-3 通道探针/回归。
- **自绘 transcript 是 P0 兜底，不是最终 UI**：气泡是插件自绘（非宿主 Chat 渲染器），没有 streaming 行内渲染、
  没有 markdown/工具卡片/审批交互；P1 需在 spec/决策层重新选路线（见下「P1 待决策」）。
- **中止/发送的授权**（route 侧，保留证据）：`/abort` 走 `subagents.interrupt(...,{kind:'ancestor'})` + 根会话
  `403 not-descendant`（N4）；`/chat` 走直接父子校验。这些 dev 路由现在 client 不再使用，但作为 P0-3 通道探针保留。

### P1 待决策（spec/决策层选，不由实现者决定）

1. **自绘聊天 UI**：继续用 `reference.binding.eventSource` + 自绘 transcript，补齐 streaming（`assistant/live-chunk`）、
   markdown、工具卡片、审批/交互、分页（`loadOlder`）与键盘/粘贴等输入能力。优点：完全在编排台视图内；成本：等于重写一个聊天 UI。
2. **右栏 tab 承载子会话**：像官方 `ui-subagent` sidebar-chat 一样，用 `sidebar.right.pane.tab` + `conversation.content`
   （在右栏资源树里，**不在** `conversation.content` factory 祖先链内，因此不会递归）+ `SessionProvider` + retain。
   优点：复用宿主完整 Chat；成本：子会话不在编排台画布内，交互变成「画布 + 右栏」双栏，需要重新设计编排台布局。
3. 其它（例如把编排台拆成「画布」与「对话」两个 view tab，对话 tab 用宿主 Chat 全幅承载当前节点会话）——同样需要决策层确认。

> 以上仅记录选项与代价，实现层不选型；P0 交付的是「面板能对话」的最小兜底。
>
> **2026-11-18 更新：用户已选第 2 项（右栏 tab 承载子会话 = E 方案）。** 自绘聊天 UI 路线（第 1 项）
> 因此不再是 P0/P1 路线；实现与未验证项见 `## D2 阻断` → `### E 方案：右栏宿主 Chat（用户选择）`。
> **2026-11-18 U5 再更新：E 也已退役**——最终采用 `shell.overlay` 画布 + 悬浮面板内原生 Chat（见 [`## U5`](#u5-shelloverlay-画布--悬浮面板内原生-chat2026-11-18-成立)）。

### 内嵌三件套（已阻断方案的历史记录）

1. **retain（拿到并持有子会话）**——`orchestrator/client.js:349-353`
   ```js
   const held = sessions.retain(
     { parentSessionId: sessionId, childSessionId: nodeSessionId, mode: 'continuable' },
     { source: 'orchestratorP0' },
   )
   // held 是 SessionReference { sessionId, binding, ready, release() }
   ```
   - **target 必须传 `SubagentAddress`，不能只传 `sessionId`**：`sessions.retain` 内部 `resolveTarget` 对裸 SessionId 会做
     「known identity」检查（`dsh-api-session-controller/src/client/sessions/manager.ts:139-152`），host 刚建的子会话未必已进入
     client 的会话列表/子代理目录，会被 `unknown session` 拒绝；传 address 时不需要 catalog 命中，且会走 addressed 会话的
     subagent 历史/控制通道（`sessions/session.ts:282-310`、`:1029-1033`）。
   - `source` 是运行时不校验的字符串标签（扩展点在 `dsh-api-session-controller/src/client/index.ts:79-88`）。
   - unmount / 换 id 时 `held.release()`（`orchestrator/client.js:362-369`）；**切走 tab 再切回**靠模块级 `panelMemory`
     （`client.js:71`）记住 id、重挂载重新 retain 并重读持久化历史（brief 的「面板与消息仍在」）。

2. **SessionProvider（切作用域到子会话）**——`orchestrator/client.js:478`
   ```js
   h(SessionProvider, { session: reference }, h(Panel, { ... }))
   ```
   - `SessionProvider` 是 **slot 注入的 prop，不是服务**。渲染器只有在注册的 `children` 里存在非 root 作用域的 child slot 时才会注入它
     （`dsh-client-ui-renderer/src/client/scoped-slots.tsx:633-641`：`Object.values(entry.children).some(spec => spec.scope !== 'root')`）；
     本视图靠 Task 1 就声明的 `children: { 'orchestrator.panel': { kind: 'single', scope: 'session' } }`（`client.js:548`）拿到它。
     **删掉这个 children，`props.SessionProvider` 会变成 undefined，内嵌直接不成立**。
   - 它接收的 `session` 必须是 `SessionReference`（`dsh-client-ui-session/src/client/index.ts:353-361` 会校验该 reference 属于当前
     Controller generation 且 binding 活着）；所以 retain 的 `SessionReference` 直接传入，不要自己拼对象。
   - 子会话的真实渲染来源：`SessionProvider` 把 scope binding 换成子会话，`conversation.content` factory 的 `session-maybe`
     scope 因此解析到子会话（`scoped-slots.tsx:1017-1080` 的 `FactoryOutlet` 用 `useScopeBinding()`）。

3. **renderFactorySlot（复用宿主的完整对话内容）**——`orchestrator/client.js:149-153`、`142-146`
   ```js
   renderFactorySlot(
     'conversation.content',
     { variant: 'embedded', phase: 'active', hero: false },
     { slots: { views: EmbeddedChatView } },   // 局部组件，固定 Chat
   )
   // EmbeddedChatView: (props) => props.renderSlot('conversation.session', { view: 'chat' })
   ```
   - `renderFactorySlot` 也是注入 prop（`entry.children !== undefined` 时 `kit` 里始终有，`scoped-slots.tsx:603`）；它渲染的是
     **宿主注册的 factory**（`conversation.content` 的 `scope:'session-maybe'`），局部组件通过 `slots.views` 换掉「view 区」，
     其余（scrollBody / composerSeat / 会话历史）都复用宿主实现。
   - 官方同款：`dsh-client-ui-subagent/src/client/sidebar-chat/index.tsx:130-144`（`renderFactorySlot('conversation.content', …, { slots: { views: FixedChatConversationView } })`
     + `props.renderSlot('conversation.session', { view: 'chat' })`）与 `:191-200`（`SessionProvider session={resource.value.reference}`）。
   - 内嵌自带子会话 composer（`conversation.content` 无条件渲染 composer chain + fallback bar）：P0 用 scoped CSS
     `[data-orch-p0="panel"] [data-composer-seat]{display:none !important}`（`client.js:157-160`）隐藏，输入只走自绘 composer；
     P1 可改成注册子会话自己的 composer chain 接管。

4. **面板位置/尺寸（P0 实测值）**：`position:absolute; right:16px; top:70px; bottom:16px; width:440px`，
   纵向 flex：header（节点会话 id 前 8 位 + phase）/ 内嵌聊天（flex:1,minHeight:0）/ 错误条 / 自绘 composer（input + 发送 + 停止）。
   颜色只用 `--dsw-alias-*` token（`bg-card`/`bg-base`/`border`/`label-secondary`/`label-danger`）。

5. **缺一不可的前提**：
   - `sessions` 服务注入视图（`client.js:505` `inject: ['slots','sessions']` + `apply` 里 `ctx.get('sessions')` 闭包传入视图）——
     slot props 只给 `SessionProvider/renderFactorySlot`，**不给服务本身**；
   - `retain` 成功（失败面板不出现、左下角显示静态错误）；
   - 视图 `children` 有 session 作用域 child（否则无 `SessionProvider`）；
   - `renderFactorySlot` 存在且 factory `conversation.content` 已注册（宿主 ui-conversation 在）；
   - dev 路由可用（否则自绘 composer 的发送/中止全部 `network` 失败）。

### 证据（命令 / 结果）

1. 静态：`node --check orchestrator/index.js orchestrator/client.js orchestrator/spike/routes.js` → 全通过。
2. fiber 重载（不重启宿主）：`plugin_manager set_plugin include:orchestrator false→true`。
   - 第一次 enable **失败**：`orchestrator: Error: cannot get property "webServer" without inject`——cordis Context 的属性代理对未在
     `inject` 声明的服务会抛错；改为只走 `ctx.get('webServer')`（可选读、不需要 inject）后 `applied`，`orch_p0_probe` 重新出现在工具面。
   - 说明：**没有把 `webServer` 写进插件 `inject`**，否则非 web 组合（没有 webServer 的宿主）下整个插件不会加载。
3. 路由守卫实测（curl 127.0.0.1:49277）：
   - `GET /orchestrator-p0/create` → `405 {"ok":false,"code":"method"}` + `allow: POST`；
   - `POST /orchestrator-p0/create`（无 `x-orch-session`）→ `409 agent-offline`；
   - `POST /orchestrator-p0/chat`（无 content-type）→ `415 unsupported-media-type`；非法 JSON → `400 invalid-json`；
     body > 64 KiB → `413 body-too-large`；`sessionId` 非法 → `400 invalid-arguments`；
   - 响应都带 `cache-control: no-store` 与 `x-orch-p0: dev`；守卫层错误是固定短语，**探针层失败也已静态化**
     （见「修复轮」：`502 probe-failed` 固定体，细节只进宿主 logger）。
4. `POST /orchestrator-p0/create`（`x-orch-session: <本会话 id>`）→ **HTTP 200, `ok:true`**：`data.sessionId` 有值；
   `firstTurn={settled:true,stopReason:'completed',output:'OK'}`、`agentLiveAfterFirstTurn:false`（与 Task 2 一致）；
   `activationKeys=[childId,name,result,dispose,messageId]`。
5. `POST /orchestrator-p0/chat`（body `{sessionId, text}`）→ **HTTP 200, `ok:true`**：`wasLive:false`、`coldRestore:true`、
   `turnsBefore:1 → turnsAfter:2`、`endedTurnsAfter:2`、`newTurn:true`、`lastAssistantText:'ROUTE-OK'`、`messageId` 有值、
   `listed:{available:true,listed:true}`。
6. `POST /orchestrator-p0/abort`（在一条长文本 followup 进行中、1.2s 后调用）→ **HTTP 200, `{ok:true}`**；
   并发的 chat 探针返回 `ok:true` 且 `turnsBefore:2 → turnsAfter:3`、`lastAssistantText:''`、`lastEventType:'turn/end'`；
   宿主随即通知该子会话「was stopped before it finished」→ 中止真实生效。
7. client 离线结构 harness（`/tmp/orch-client-check.mjs`，只在临时目录、不写入仓库；用 `vm` + 迷你 React hooks 运行时 + 假 slots/sessions/fetch）：
   **38 项断言全 PASS**，覆盖：view 注册字段（`children` session 作用域、component、`inject:['slots','sessions']`）、composer chain
   mount 才注册、create fetch 带 `x-orch-session`、retain 收到 `{parentSessionId,childSessionId,mode:'continuable'}` 与
   `source:'orchestratorP0'`、`SessionProvider session=reference`、面板含自绘 input/发送/停止、`renderFactorySlot` 收到
   `{variant:'embedded',phase:'active',hero:false}` 且 `views` 调 `conversation.session(view:'chat')`、send/abort 的请求头与 body、
   `window.__orchP0.panelState()` 状态翻转、unmount release、重挂载恢复面板并重新 retain。
   注意：harness 只证明**装配形状**，不证明真实浏览器里 retain/open 能成功。

### 与 brief 的差异

1. **`/chat` 路由也需要 caller**：探针签名是 `sessionChat(caller, args)`（`subagents.sendMessage(sender, …)` 的 sender），
   所以 `/chat` 也从 `x-orch-session` 头解析 caller live agent；brief 的 `probes.sessionChat(await readBody(req))` 会拿到错参数。
2. **abort 用 `subagents.interrupt(target, { kind: 'ancestor', agent: caller })`**：rc.2 的 Agent 没有 `interrupt`/`abort`
   （`dsh-agent/src/runtime-types.ts`），`agent.cancel` 是裸取消、**不带所有权校验**（初版用过，评审指出可中止任意 live 会话，已改）；
   正确入口是 manager 的 ancestor 授权（`dsh-subagent/src/manager.ts:191-236`），它会拒绝非后代/自中止并保留 inbox。
   brief 的 `agent.interrupt?.('user-abort') ?? agent.abort?.()` 不成立。
3. **retain 传 SubagentAddress** 而不是裸 `sessionId`（理由见「内嵌三件套」第 1 条）。
4. **面板 440px**（brief 404），并加了 header/phase、错误条、「发送中/中止中禁用发送、中止中禁用停止」与
   「发送失败把草稿放回」等可操作细节。
5. **隐藏内嵌自带 composer**（scoped CSS）：brief 没提，但不隐藏会出现第二个输入框，且与「自绘 composer」的验证目标冲突。
6. **`panelMemory` 模块级记忆 nodeSessionId**：视图按 tab 挂载/卸载（P0-2 已核实），brief 的「切走再切回面板仍在」必须靠
   重挂载重新 retain（而不是把 reference 常驻、unmount 不释放）。
7. **路由安全边界**（brief 要求「自带方法/JSON/大小限制与错误静态化」，这里落细）：只回环（127/8、::1、::ffff:127.x）、
   Origin 同源、POST、JSON content-type、64 KiB 双检（声明长度 + 流式累计）；`x-orch-session` 必须是精确 live agent；
   `/abort` 走 manager 的 ancestor 授权（非后代/自中止被拒），`/chat` 先校验直接父子 + `sendMessage` 同树授权；
   探针失败统一静态 `502 probe-failed`（细节只写宿主 logger 的 code 级），成功响应只白名单少量字段（详见「修复轮」）。
8. **`ctx.webServer` 属性访问的坑**：未 inject 时属性代理抛错，必须 `ctx.get('webServer')`；且不能把 `webServer` 加进插件
   `inject`（会让插件在非 web 组合下拒绝加载）。

### 修复轮（评审后）：/abort 授权 + 错误静态化

**问题**：初版 `/abort` 用 `agent.cancel` 对 `agents.get(target)` 直接全局取消——任何本机进程或带 bash 的子代理都能中止任意 live 会话
（含宿主自身）；且探针失败被 502 原样透传（`messageOf(error)`、session facts 会回浏览器），「错误全静态化」结论过强。

**修复**：

1. **`/abort` 改用 rc.2 内建授权**：`subagents.interrupt(targetSessionId, { kind: 'ancestor', agent: caller })`
   （`dsh-subagent/src/manager.ts:191-236`、`src/index.ts:392`），本文件不再直接调用 `agent.cancel`：
   - caller 必须是 `agents.get(caller.id) === caller` 的精确 live agent，否则 `403 not-authorized`；
   - `caller.id === target` → `403 cannot-cancel-self`（先于目标是否存在检查，错误码稳定）；
   - 目标没有 live agent（turn 已结束、被自然结算释放）→ `409 agent-offline`；
   - manager 的 ancestor 校验拒绝非后代（`UNAUTHORIZED`）→ `403 not-descendant`；自中止 manager 也会拒（我们预检先给稳定码）；
   - ancestor 授权下 manager 用 `keepInbox: true` 取消（保留未认领 inbox）；目标不是 resident activation 时是 accepted no-op，
     所以**顶层宿主会话不在 subagent tree 的 resident 里，无法借这个 API 被中止**。
2. **`/chat` caller 归属（M6）**：探针前先读目标持久化 header 校验 `header.parentSession === caller.id`
   （`sessionQuery.observeSession`，`assertDirectChild`）——这比 `sendMessage` 的「同一 subagent tree」更严格
   （rc.2 允许同树成员互发，不保证祖先关系）。读不到 → `409 session-unavailable`；父子不符 → `403 not-descendant`；
   探针返回 `UNAUTHORIZED` 也映射 `not-descendant`。
3. **错误静态化（修正初版措辞）**：守卫层 4xx 原本就是固定短语；现在**探针失败也静态化**为
   `502 {"ok":false,"code":"probe-failed","message":"探针执行失败，详见宿主日志"}`，依赖服务缺失 → `503 probe-unavailable`；
   细节只写宿主 logger 且只到 **code 级**（`orchestrator/spike/routes.js:logProbeFailure`，不写 message / sessionId / 文本）。
   成功响应也只白名单字段：`create → {ok,data:{sessionId}}`、`chat → {ok,data:{sessionId,messageId,newTurn}}`，
   不透传探针 data（session facts / lastAssistantText 等）。
4. **client M1**：`requestJson` 加 `AbortController` + 超时（**这里的 10s/95s 在用户实测修复轮被推翻，最终值见下节**：
   create 150s / chat 150s / abort 30s）；发送按钮在「发送中/中止中」禁用，停止按钮只在「中止中」禁用
   （发送中必须可点，否则长 turn 无法中止）。
5. **client M3**：删掉死代码（模块级 `setPhase`、retain 效果里重复的 `panelDebug.nodeSessionId` 赋值）；unmount 时把
   `panelDebug.nodeSessionId` 一并复位。
6. **M7 DNS rebinding**：浏览器要写这些路由必须先过 CORS preflight——`x-orch-session` 是自定义头、
   `content-type: application/json` 是非简单类型，preflight（OPTIONS）会被本路由按「只接受 POST」拒绝且不带任何 CORS 响应头，
   浏览器不会发出真正的 POST；即使页面被 rebinding 到 127.0.0.1 也拿不到写入口。纵深还有 `remoteAddress` 必须回环、
   Origin 若存在必须与 Host 同源（`crossOrigin`）。**边界说明**：这是浏览器侧防护；本机任意进程仍可直连，
   属于 P0 已知限制，P1 由 `connection.fetch` + 鉴权取代。

**修复轮实测**（fiber 重载后 curl，不记录会话 id）：

- 授权矩阵：无 caller `/abort` → `409 agent-offline`；错 caller（合法格式但非 live）→ `409 agent-offline`；
  自中止（caller=target）→ `403 cannot-cancel-self`；目标 unknown → `409 agent-offline`；
  并发两条长 turn（A、B）下 caller=A 中止 B → `403 not-descendant`（跨会话被拒）；caller=A 中止 A → `403 cannot-cancel-self`；
  caller=编排台会话中止 A/B → `200 {ok:true}`，且宿主通知两个子会话「was stopped before it finished」（正常后代中止真实生效）；
- `/chat` 归属：caller=编排台会话、target=自身 → `403 not-descendant`；target=不可读 uuid → `409 session-unavailable`；
- 响应形状：`/create` 成功只有 `{ok,data:{sessionId}}`；`/chat` 成功只有 `{ok,data:{sessionId,messageId,newTurn}}`（无探针 facts）；
- client 离线 harness 复跑仍 **38 项全 PASS**。

### 用户实测修复轮（可观测 + 健壮性）

**用户实测反馈**：刷新后打开「编排台」看不到面板/子会话/消息/停止按钮；在编排台输入的消息出现在**主会话**中；
create 失败时界面没有任何显眼反馈（踩中评审 N1：client create 超时 10s < 宿主首轮预算 90s）。

**修复**（`orchestrator/client.js` + `orchestrator/spike/routes.js`）：

1. **面板常驻**：视图一挂载就渲染 440px 面板外壳（right 16 / top 70 / bottom 16），header 显示「节点会话 / 未创建 / phase」；
   没有节点会话时面板内是占位 + 「创建节点会话」按钮（`data-orch-p0="panel-placeholder"` / `panel-create`），
   不再只靠画布中央按钮；retain 成功后同一面板内换成 `EmbeddedChat` + 自绘 composer。创建失败/retain 失败直接显示在
   面板错误条（`data-orch-p0="panel-error"`）里。
2. **composer 接管兜底**：保留 `conversation.composer` chain；同时在视图根渲染 `<style>`（随 mount/unmount 生效），
   用 `[data-conversation-scroll]:has([data-orch-p0="view"]) [data-composer-seat]` 只隐藏「包含编排台视图的主对话」的宿主
   composer（属性已核对源码 `ConversationContent.tsx:185/202`：`data-composer-seat=""` / `data-conversation-region="composer"`）。
   chain 失效/注册失败时宿主 composer 也看不见、点不到；侧栏/内嵌会话的 composer 不受影响（它们的 scrollBody 不含本视图）。
3. **超时事实（N1/N2 修正）**：`create 150_000ms`、`chat 150_000ms`、`abort 30_000ms`。依据：
   - create 的 host 探针等首轮最多 90s，随后还要读 2~3 次 `sessionQuery`（每次最长 20s），所以 120s 只是下限；
   - chat 的 host 探针等「新 turn 结束」最多 90s + 同样的 session 读取；
   - abort 是 `manager.interrupt` 的 fire-and-return 信号，30s 足够。
   **不再写「10s 足够」**：10s < 90s 首轮预算，必然在真实模型延迟下超时（用户实测踩中）。
4. **可见诊断**：左上角常驻 `[data-orch-p0="debug"]`（pointerEvents:none）实时显示
   `sessionId 有/无 · sessions 服务 有/无 · chain 接管 开/关 · phase · error · reference 有/无`；
   渲染异常用 `P0ErrorBoundary`（class component）兜住，显示 `[data-orch-p0="fatal"]` + 错误 message + 「重试渲染」按钮，
   不白屏。诊断/兜底均为 P0 临时物，P1 删除。
5. **abort 对根会话假成功（N4）**：`/abort` 在 `interrupt` 前先做 `assertDirectChild`（持久化 `header.parentSession === caller.id`）。
   根会话没有 `parentSession` → `403 not-descendant`；不再出现 manager 对非 resident 目标的 200 no-op 假成功。

**用户实测修复轮验证**（fiber 重载后；不记录会话 id）：

- `node --check` 三文件通过；client 离线 harness 扩到 **49 项全 PASS**（新增：面板常驻/占位、debug 六项、chain 兜底 CSS、
  慢 create 12s 回归、unmount/remount）。
- `POST /orchestrator-p0/create` → `200 {ok:true,data:{sessionId}}`（本机实测 ~0.9s；本环境模型快，curl 无法自然造出 >10s，
  **>10s 等待由 harness 的 12s 延迟 create 响应验证**：旧 10s 超时会 abort，新 150s 下成功且 error=null）。
- `/abort` 授权矩阵（含 N4）：无 caller / 错 caller / unknown target → `409 agent-offline`；自中止 → `403 cannot-cancel-self`；
  **caller=子会话 A 中止根会话（本会话）→ `403 not-descendant`**（旧实现会 200 no-op）；caller=A 中止兄弟 B → `403 not-descendant`；
  caller=编排台会话中止 A/B → `200 {ok:true}`（宿主通知「was stopped before it finished」，真实生效）。
- `/chat` 成功响应仍只 `{sessionId,messageId,newTurn}`。

### 阻断修复轮（自绘 transcript 兜底，当前实现）

**改动**（`orchestrator/client.js`）：

- 删除 `EmbeddedChat` / `EmbeddedChatView` / `SessionProvider` 包裹与 `conversation.content` 调用（不再触发 factory 递归）。
- 新增 `Transcript`：`reference.binding.eventSource`（`ObservableSnapshot<SessionEventWindow>`）→ `React.useSyncExternalStore`
  订阅；只渲染最近 200 条 durable 事件：`user/message`（`event.data.content` 的 text 块）→ 用户气泡、
  `assistant/message`（`event.data.message.content` 的 text 块）→ 助手气泡、`tool/call`（`event.data.name`）→ 一行灰色工具名；
  忽略 `transient`（`assistant/live-chunk`）；无事件时显示「会话加载中… / 还没有消息」；`revision` 变化后自动滚到底。
- 发送/停止**直连 SessionFace**（不再经 dev 路由）：
  - `await reference.binding.session.prompt([{ type:'text', text }], 'queue')`（带 150s AbortSignal 兜底）；
  - `await reference.binding.session.cancel()`；
  - 失败把 business error 的 `code/message` 写 `panel-error`；成功更新 `panelState().lastSend/lastAbort`。
- 保留：常驻 440px 面板 + 占位/创建按钮、左上诊断、`P0ErrorBoundary`、create 150s 超时、composer CSS 兜底。
- `orchestrator/spike/routes.js`：`/chat`、`/abort` **保留但 client 不再调用**（注释写明「保留给 P0-3 通道探针/回归」）；
  create 仍是 client 唯一使用的 dev 路由。

**为什么直连更安全**：`SessionFace.prompt/cancel` 是 client 官方行为口，addressed 子会话内部路由
`subagents.prompt` / `subagents.interruptByUser`，由 Gateway 在目标 Session 上做授权；不需要额外 dev 路由暴露写面。

**验证**：

- `node --check` 三文件通过；client 离线 harness **50 项全 PASS**，覆盖：
  面板常驻/占位、debug 六项、`renderFactorySlot` **零调用**（不再尝试 conversation.content）、
  transcript 渲染 user/assistant/tool 三行、发送走 `SessionFace.prompt`（content 为单个 text 块、mode 'queue'）、
  停止走 `SessionFace.cancel`、客户端不再请求 `/chat`·`/abort`、unmount/remount、慢 create 12s 回归。
- fiber 重载 `applied`；`POST /orchestrator-p0/create` → `200 {ok:true,data:{sessionId}}`（本机 ~1s）。
- **未验证**：真实宿主里自绘 transcript 的目视表现（用户复测）。

### 后续动作（P1）

- **先做 D2 路线决策**（上一节「P1 待决策」）：自绘聊天 UI vs 右栏 tab 承载子会话 vs 拆 view tab。
  决策前 P0 的自绘 transcript 只保证「面板能对话」，不承担完整 Chat 能力。
- 自绘 transcript 若要转正：补 `assistant/live-chunk` streaming、markdown、工具卡片、审批/交互、
  `loadOlder/loadThrough` 分页、输入法/粘贴/附件、空态与错误态；并把 `Panel`/`Transcript` 拆成正式组件。
- **create 仍是唯一 dev 路由**（host 才能 `startActivation`）：P1 用正式 IPC/connection 通道替换；
  `/chat`、`/abort` 与 `orch_p0_probe` 一并删除（client 已不再使用它们）。
- 删除 P0 临时物：左上诊断块、composer CSS 兜底、`window.__orchP0` 调试入口（或收敛成正式能力）。
- 不要把 `activeSessions`/`selectComposer` 的 Session 路由退回无条件 `select`（P0-2 的评审结论仍然成立）。

### 未验证项（需宿主重载 / 页面硬刷新后验收，全部未验收）

1. **阻断已消除**：刷新后打开「编排台」不再出现 `recursive render of factory 'conversation.content'` 整屏错误；
   即使出错也应显示 `[data-orch-p0="fatal"]`（不是白屏），console 无 factory 递归错误。
2. **面板常驻**：无需点击就看到右侧 440px 面板（`[data-orch-p0="panel"]`）+ 占位/「创建节点会话」+ 左上诊断块。
3. **自绘 transcript 真实渲染**：点面板内「创建节点会话」→ `phase: ready` / `reference: 有` 后，
   面板出现 `[data-orch-p0="transcript"]`，能看到该子会话的历史 user/assistant 消息（不是空白、不是「会话加载中…」卡死）；
   验收辅助：`[data-orch-p0="transcript-user"]` / `transcript-assistant` 存在。
4. **发送直连**：面板输入框发一句 → 面板 transcript 出现该用户消息与子会话回复；`panelState().lastSend.ok === true`；
   Network 里**没有** `/orchestrator-p0/chat` 请求（应走 client 既有 subagent 通道）。
5. **停止直连**：子会话回复中/长回复时点「停止」→ turn 中止且不崩；`panelState().lastAbort.ok === true`；
   Network 里**没有** `/orchestrator-p0/abort` 请求。
6. **切 tab**：切走「对话」再切回「编排台」→ 面板/transcript 仍在（重新 retain 重读历史）；`panelState().referenceHeld === true`。
7. **回归 P0-2**：编排台激活时宿主 composer 不可见（CSS 兜底）；切回「对话」后恢复；其它 Session 的 composer 不被抢。
8. **streaming/滚动**：长回复时 transcript 是否随新事件增长并自动滚到底（P0 只渲染 durable 事件，`assistant/live-chunk` 不进列表）。
9. 浏览器侧 `sessions.retain` 真实成功（失败时面板错误条显示 `retain 失败：…`）；`prompt/cancel` 的 business error 是否正确显示。
10. console 无 client 报错（retain / prompt / cancel / SlotOwnershipError）。

## 复用结论

> （供 P1 直接用）

- **创建**：`subagents.startActivation(spec)`
  - `spec = { provider:'spawn', label:string, delivery:'parent'|'caller', signal:AbortSignal（必填，创建期永不过期）, prompt:ContentBlock[], parent:Agent, name?, childId?, agentOptions?, outputSchema?, maxDepth? }`
  - 返回 `SubagentActivation & { messageId }` = `{ childId: SessionId, name: string, messageId?: MessageId, result: Promise<SubagentResult>, dispose(): Promise<void> }`
  - `SubagentResult = { output: ContentBlock[], stopReason:'completed'|'aborted'|'error'|'max-tokens'|'refusal', structured?, diagnostic? }`
- **生命周期**：`delivery:'caller'` 的 continuable 子会话在 turn 结束且 inbox 清空后被自动结算：live agent 释放、manager residency 摘除，会话日志保留在持久化里。后续投递即冷恢复。
- **followup**：
  - 对外官方口：`subagents.sendMessage(sender: Agent, targetId: SessionId, content: ContentBlock[], { signal: AbortSignal }) → Promise<MessageId>`（同子树；live→steer/followup，cold→restore）。
  - 内部等价物：`agent.followup(message: UserMessage)`；`UserMessage` 需 `createUserMessage({ content, source })` 铸造（`@deepseek-ai/dsh-llm`），插件 host 半边拿不到该包，**不要自己拼 UserMessage**。
- **resume**：`agents.resume({ resumeSessionId: SessionId, agentOptions?, signal?, setup? }) → Promise<AgentHandle>`；`AgentHandle = { agent, dispose(): Promise<void> }`，dispose 由调用方负责。**subagent-owned session 不要走裸 resume**（session-controller 抛 `ApiSessionSubagentOwnership`），走 `subagents.sendMessage` 的冷恢复。
- **读会话**：`ctx.get('sessionQuery').observeSession(sessionId, { signal }) → { header, events, inheritedEventCount, projections?, [Symbol.dispose] }`（`using`/手动 dispose）；`listSessions(signal) → [{ header, … }]`。live 会话自身读口：`agent.session.ownEvents()` / `agent.session.seq`。
- **事件取证**：`turn/start {turn}`、`turn/end {turn,reason}`、`assistant/message {turn,step,message:{content}}`（`dsh-session/src/types.ts:287-355`）。
- **子会话呈现（D2，详见 `## D2 阻断` + `## P0-1 面板内嵌（D2）：阻断 + 自绘 transcript 兜底`）**：
  - **不能在 `conversation.view` 内渲染 `conversation.content`**（渲染器 factory 递归保护，
    `scoped-slots.tsx:1029-1035`；主对话本身在该 factory 树内）。官方右栏能用是因为不在该树内。
  - 可行兜底：`sessions.retain({parentSessionId, childSessionId, mode:'continuable'}, {source})` 拿 `SessionReference`，
    从 `reference.binding.eventSource`（`ObservableSnapshot<SessionEventWindow>`）用 `useSyncExternalStore` 自绘 transcript；
    事件形状 `{type,seq,time,data}`，`user/message.data.content`、`assistant/message.data.message.content`、`tool/call.data.name`。
  - **最终选型（2026-11-18 U5）**：画布 = `shell.overlay` 全屏覆盖层；节点对话 = 悬浮面板内 **100% 原生 Chat**
    （`sessions.retain` + `SessionProvider` + `renderFactorySlot('conversation.content', {variant:'embedded',…})`）；
    详情/审批在面板「详情」tab。实现见 [`## U5`](#u5-shelloverlay-画布--悬浮面板内原生-chat2026-11-18-成立)；E 方案
    （右栏 `kind:'orchchat'` tab）已退役，仅保留为历史证据；自绘聊天 UI 路线不再采用。
- **发送/中止（client 官方通道，P0 已用）**：`reference.binding.session.prompt([{type:'text',text}], 'queue')` /
  `reference.binding.session.cancel()`（`SessionFace` 行为口，`dsh-api-session-controller/src/client/contract/session.ts`）；
  addressed 子会话内部路由 `subagents.prompt` / `subagents.interruptByUser`，Gateway 在目标 Session 上授权，不需要 dev 路由。
  **只有 create 仍走临时 dev 路由**（host 才能 `startActivation`），P1 换正式 IPC/connection 通道后删除 `/orchestrator-p0/*` 与探针。

## P0-3 通道鉴权

> 实测时间：2026-11-18，端口 49277，profile `desktop`，rc.2；分支 `feat/orchestrator-p0`。
> 探针：`orchestrator/spike/channel.js`（临时，P1 删除）；host 接线 `orchestrator/index.js`；client 按钮 `orchestrator/client.js`。

### 结论

- **官方 `ctx.connection.fetch` 通道挡住本机 curl / worker bash**：无浏览器 cookie 的 `GET /api/orchestrator/ping` → `401 Unauthorized`，body 是裸 `unauthorized`；带浏览器式同源 `Origin`/`User-Agent`/`Accept` 仍是 401（缺的是签名 cookie，不是头）；`Origin: http://evil.example` → `403 forbidden`（跨站围栏）；`Host: evil.example`（DNS rebinding 形态）→ `403 forbidden`（Host 围栏）。鉴权在 **carrier 层、路由派发之前**：未注册的 `/api/orchestrator/does-not-exist` 也是同样的 401。
- **自建 `webServer` exact 路由没有任何 carrier 鉴权**：本机 curl `GET /orchestrator-p0/ping` → `200 {"ok":true,"via":"webServer"}`；跨站 Origin、伪造 Host 照样 200（webserver 不查这些头）。浏览器跨站**读**响应仍被 CORS 挡，但 curl / worker bash 不是浏览器，不受 CORS 约束。
- **exact route 确实注册成功并可达**：进程内自证（`orch_p0_probe probe=channel-dispatch`，不经 HTTP）用官方共享 handler 以 owner peer 派发同一 path → `{ok:true, status:200, via:'connection.fetch'}`。所以上面的 curl 401 不是「路由不存在」，而是「鉴权先于派发」。
- **P1：写路由必须放官方通道，但官方通道只证明「来自本机 DSH 浏览器（或进程内 peer）」，不提供调用者身份/授权**：
  - 所有通过 cookie 认证的浏览器连接共享同一个 `browserPeer`（`principal.kind === 'owner'`）；`ConnectionFetchRoute.fetch(request)` 只收到 `Request`，**拿不到 peer / session**（`dsh-client-connection/src/rpc.ts:150-160`）。
  - 同一 DSH 进程内的其它插件可以 `connection.createSharedFetchHandler('/api')` + `connection.browserPeer` 绕过 carrier 直接派发（本次 `channel-dispatch` 探针就是这条路径）——官方通道挡的是「未认证的进程/客户端」，不是「恶意插件」。
  - brief 里「P1 必须加 bearer + session 归属校验」按实测修正为：**bearer 已由官方签名 cookie 承担**（不需要再加第二个进程级 secret，curl 拿不到）；真正要补的是 **session 归属/授权校验**（caller 会话 live 且是目标子会话的直接父亲，或把创建放进带 addressed Session 语义的官方 RPC 面）。进程级 bearer 无法区分「哪个 worker / 哪个会话」，加它不会改善归属判断。
- **P0 临时 `/orchestrator-p0/{create,chat,abort}` 仍是真实本地写面**：它们是 webServer 路由，只查回环 + Origin（无 Origin 放行）+ `x-orch-session` 头；本机任意进程只要拿到一个 live 会话 id（会话日志在 `~/.dsh/sessions/` 可读）就能伪造 `x-orch-session` 调用。P1 必须整体删除这些 dev 路由，而不是「加个 token 头」了事。

### 注册签名（rc.2，实际落地）

A. 官方客户端通道（`orchestrator/spike/channel.js`）：

```js
const connection = ctx.get('connection') // 插件 inject 已含 connection
connection.fetch.register({
  path: '/api/orchestrator/ping',        // 必须位于 /api 之下（assertFetchRoute）
  methods: ['GET'],                      // GET | HEAD | POST 子集
  requestBody: 'buffered',               // 'buffered' 受 maxRequestBodyBytes 约束；'streaming' 无聚合上限
  fetch: async (request) => new Response(JSON.stringify({ ok: true, via: 'connection.fetch' }), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  }),
})
// 返回 **异步** disposer，且已通过 owner.effect 绑到读取服务的 fiber；
// 外层再包 ctx.effect 后，fiber 卸载/重载会同步摘掉。
```

- 派发链：`/api` prefix route（`dsh-client-connection/src/index.ts:146-160`）→ `connection.admit(req)`（Host/Origin 围栏 → cookie 验签 → live peer；失败 403/401）→ `createSharedFetchHandler('/api').fetch(request, peer)`（`rpc-host.ts:208-255`）→ 命中 exact route → `peer.principal.kind !== 'owner'` 一律 403 → 执行 `fetch(request)`。
- 冲突：同一 path 二次 register 抛错（`connection: exact Fetch route "..." is already registered`）。

B. 自建 webServer 路由（对照；**不要**用于 P1 写面）：

```js
ctx.get('webServer').register({
  kind: 'exact',
  path: '/orchestrator-p0/ping',
  handler: async (req, res) => { /* 自己负责鉴权 + 写响应 */ },
})
// 返回 **同步** disposer；没有任何 Host/Origin/cookie 检查。
```

- 证据：`dsh-host-webserver/src/index.ts:445-458`（路由表唯一契约，重复 (kind,path) 抛错），路由层之上没有 `connection.admit`。

### curl 矩阵（本机实测，2026-11-18）

| # | 请求 | status | 响应摘要 | 结论 |
|---|---|---|---|---|
| 1 | `GET /orchestrator-p0/ping`（裸 curl） | **200** | `{"ok":true,"via":"webServer"}` | webServer 路由无鉴权，本机进程可达 |
| 2 | `GET /api/orchestrator/ping`（裸 curl） | **401** | body `unauthorized`（无 content-type/cache-control） | 官方通道拒绝非浏览器客户端 |
| 3 | `GET /orchestrator-p0/ping` + 同源 Origin/UA/Accept | **200** | 同上 | 对照路由也不查 Origin |
| 4 | `GET /api/orchestrator/ping` + 同源 Origin/UA/Accept | **401** | `unauthorized`（缺签名 cookie，不是缺头） | 伪造浏览器头无效 |
| 5 | `GET /api/orchestrator/ping` + `Origin: http://evil.example` | **403** | `forbidden` | 跨站围栏 |
| 6 | `GET /orchestrator-p0/ping` + `Origin: http://evil.example` | **200** | `{"ok":true,"via":"webServer"}` | 对照路由无跨站围栏（CORS 只约束浏览器读） |
| 7 | `GET /api/orchestrator/ping` + `Host: evil.example` | **403** | `forbidden` | DNS rebinding 围栏 |
| 8 | `GET /orchestrator-p0/ping` + `Host: evil.example` | **200** | `{"ok":true,"via":"webServer"}` | 对照路由无 Host 围栏 |
| 9 | `POST /api/orchestrator/ping`（JSON body） | **401** | `unauthorized` | 鉴权先于 method/route 匹配 |
| 10 | `POST /orchestrator-p0/ping`（JSON body） | **405** | `allow: GET` + JSON `{"ok":false,"code":"method",...}` | 对照路由由 handler 自己控 method |
| 11 | `HEAD /api/orchestrator/ping` | **401** | 空 body | 同上 |
| 12 | `HEAD /orchestrator-p0/ping` | **405** | `allow: GET` | 只接受 GET |
| 13 | `GET /api/orchestrator/does-not-exist` | **401** | `unauthorized` | 未注册 path 同样 401：**carrier 鉴权先于路由派发**（与 #2 不可区分） |

- 401/403 是裸响应：`/api` 围栏在 `res.writeHead(status)` 后直接 `res.end('unauthorized'|'forbidden')`，没有 `content-type`/`cache-control`。
- 生效/卸载实证：register 前 `/orchestrator-p0/ping` = 404、`/api/orchestrator/ping` = 401；fiber 禁用后 `/orchestrator-p0/ping` 回到 404（disposer 生效）；重新启用后 200。
- 完整原始输出：`/tmp/orch-p03-curl-matrix.txt`（本机临时文件，未入库）。

### exact route 存在性自证（不经 HTTP）

```json
// orch_p0_probe { "probe": "channel-dispatch" }
{ "ok": true, "status": 200, "via": "connection.fetch" }
```

实现：`channel.js#probeConnectionDispatch` 调 `connection.createSharedFetchHandler('/api').fetch(new Request('http://127.0.0.1/api/orchestrator/ping'), connection.browserPeer)`，只回 status/via；不注册 HTTP 入口、不返回 peer/请求头。

### 客户端调用（client 按钮）

- 画布左下角新增 `[data-orch-p0="channel-probe"]` 面板：两个按钮分别 `fetch('/api/orchestrator/ping')` 与 `fetch('/orchestrator-p0/ping')`（GET，`accept: application/json`），结果写入 `window.__orchP0.channel = { connection:{status,via,error}, webServer:{...} }`（原地更新对象），并在面板显示 `status=… via=…` / `error=…`。不写日志、不落盘、不显示响应体。
- 离线 harness（`/tmp/orch-channel-client-check.mjs`，不属仓库）：**22/22 PASS**，覆盖面板/按钮存在、绝对定位不挡中央按钮、GET 路径正确、200 写状态、401 非 JSON → `status=401 error=invalid-json`、网络错误 → `error=network`、`window.__orchP0.channel` 同步、**探针路径零 console 输出**、创建/打开按钮 wiring 未破坏。
- **live 浏览器 200 未验证**：client 模块需要用户刷新页面才换新代码（本轮不重启 DSH、不代刷页面）。刷新后验收（任选其一）：
  - 打开「编排台」→ 点左下角两个按钮，期望 `connection.fetch: status=200 via=connection.fetch`、`webServer: status=200 via=webServer`；
  - 或 DevTools console：`await fetch('/api/orchestrator/ping').then(async r => ({ status: r.status, body: await r.text() }))` → `{status:200, body:'{"ok":true,"via":"connection.fetch"}'}`；`window.__orchP0.channel` 可读。
- 若刷新后按钮显示 `status=401 error=invalid-json`：说明浏览器没带 cookie（页面不是经带 token 的 URL 打开，或换过端口 authority），不是路由问题——用 `dsh web` 打印的带 token URL 打开一次再验。

### P1 直接照抄 / 不要照抄

- **照抄**：`connection.fetch.register` 的注册形状与 `ctx.effect` 卸载（异步 disposer）、路径必须在 `/api` 之下、方法/请求体白名单、handler 错误静态化、只返回白名单字段。
- **不要照抄**：
  - 不要把写操作（建节点/发消息/中止）放在 `webServer` 路由上；P0 的 `/orchestrator-p0/*` 就是为了证明它能被 curl 打通，P1 必须删。
  - 不要用 `connection.fetch` 当授权层：exact route 无 peer/session，所有浏览器连接同属 owner；如果 P1 需要「哪个会话发起的」，要把会话 id 放进 payload 并对照 live agent/`sessionQuery` 校验（P0 dev 路由的 `x-orch-session` + `assertDirectChild` 逻辑可以搬进 handler，但要意识到这个头本身可被本机进程伪造——归属校验只解决「目标关系」，不解决「调用者是否恶意」）。
  - 若 P1 能走「带 addressed Session 语义」的官方 RPC 面（client `SessionFace` 那层，gateway 在目标 Session 上授权），优先走那条；本轮只验证了 `connection.fetch` 与 `webServer` 两种注册面，未调查插件可注册 session-scoped 端点的扩展点（见未验证项）。

### 与 brief 的差异

- brief 期望「`/api/orchestrator/ping` 返回 401/403/404 **证明官方通道挡住了**」：实测 401 成立，但它**不能单独证明路由存在**（未注册 `/api/*` 同样 401）。为补齐证据链，额外加了进程内派发自证 `channel-dispatch`（工具探针，不经 HTTP）。
- brief 的「必须加 bearer + session 归属校验」按实测修正：bearer 由官方签名 cookie 承担；要补的是 session 归属校验（见结论），进程级 bearer 无助于区分调用者。
- brief 骨架的 `fetch: async () => ({ status, headers, body })` 不是 rc.2 契约：`fetch` 必须返回 WHATWG `Response`（`rpc.ts:150-160`），已按源码实现。

### 未验证项

1. 刷新页面后 client 两个按钮的真实浏览器结果——需用户/lead 刷新后验收；本轮只验到离线 harness + 进程内派发 + curl。
2. 「恶意/误装插件」在进程内 `createSharedFetchHandler + browserPeer` 直接派发 exact route（本轮 `channel-dispatch` 已证明可行；从源码看网关层没有除 peer principal 之外的拦截，未做对抗验证）。
3. 插件能否注册带 addressed Session 语义的官方 session-scoped RPC 端点（P1 若选该路线需要再查 `dsh-api-session-controller`/gateway 扩展点）。
4. `connection.fetch` 路由在**流式请求体**/大 body 上的行为（本轮只用 GET；P1 写路由若用 POST 需按 `requestBody:'buffered'` + `maxRequestBodyBytes` 边界自行校验）。

**补充（Task 5 评审要求）：`connection.fetch` 的边界其实是「持有 launch token / 已签发 cookie 的本机进程」，不是「DSH 会话」。** rc.2 的 `BrowserAuth` 把每进程 launch token 放进应用 URL（`?token=`），`GET /?token=…`（303）与 `GET /connect?token=…`（302）都会 `set-cookie` 换出该 authority 的签名 cookie（`dsh-client-connection/src/browser-auth.ts:17,240-350`），之后 `connection.admit` 只验 cookie + Host/Origin 围栏，并把这些连接映射为同一个 owner peer。所以：token 在 `dsh web` 打印的 URL 里、cookie 在浏览器 profile 里，**同用户的本机进程都能拿到并重放**；**同源页面里的任意 JS（含 XSS 或被注入的第三方脚本）与宿主页面共享这个身份**，通道层拿不到「哪个会话/哪个页面」的信息。P1 鉴权设计必须纳入这层：不要把 `connection.fetch` 当作「只有本插件能调」的信任边界；写操作仍需 payload 级的 session 归属校验与操作授权，且任何同源脚本一旦执行即拥有 owner 级通道能力。

## P0-4 沙箱与环境

> 探针：`orch_p0_probe { probe: 'sandbox' }`（`orchestrator/spike/probes.js` 的 `sandboxProbe`，P1 删除）；实测时间 2026-11-18，rc.2，profile `desktop`（`defaultPreset: danger-full-access` + `approval: never`）。写靶只有三处：临时 git 仓库 `orchestrator/.tmp/sandbox-repo`、`~/.dsh/orch-p0-sandbox-probe.txt`、`/tmp/orch-p0-outside.txt`（测完删除）。

### 结论

1. **默认 desktop profile 下，节点子会话的沙箱是 `danger-full-access`——子会话没有任何隔离。** 实测**插件 ctx** 的 `ctx.get('sandboxPolicy').resolve({ session: 子会话 live Session }).mode` 与其显式 override 都是 `danger-full-access`；`~/.dsh`（home）与 workspace `.git/config` 两处越界写全部成功——这是全权访问的证据；`/tmp/orch-p0-outside.txt` 也写成功，但 `/tmp` 是 `workspace-write` 的合法 temp、**不作隔离信号**（见结论 5）。原因是两条既定路径叠加，**不是**「忘了继承」：
   - **delegation 只抄父会话的显式 override，并且同样会抄父的 permission preset / 在 approval 服务存在时钉 approval**：`captureDelegatedPolicyOverrides(parent)` 取 `sandboxPolicy.overrideOf(parent.session)`（有值就以 `sandbox/mode {source:'delegation'}` 写进子会话）、取 `permissionPresets.current(parent.session)`（仅 `auto`/`danger-full-access` 两种全权身份会以 `permission/preset` 抄给子会话），并在 approval 服务存在时把 `approval/policy` 钉成 `never`（approval 服务缺省时不写；`dsh-subagent/src/child-agent.ts:243-280`）。本探针的调用方会话本身是显式 `danger-full-access`，所以子会话日志第 3 条策略事件正是 `sandbox/mode {mode:'danger-full-access', source:'delegation'}`（同段还有 `permission/preset`、`approval/policy` 两条）。
   - **`permission-presets` 会把部署默认钉进每个新会话**：`agent/created` 上面的 `pinInitialPermission` 对「没有任何权限事实」的新会话追加 `permission/preset` + `setSandboxMode(session, defaultPreset 的 sandbox)` + `setApprovalPolicy`（`dsh-permission-presets/src/index.ts:231-249,429-453`）。即使父会话没有 override，新子会话也会被钉成 profile 默认（本机 = danger-full-access）。
   - 结论：**「子会话默认受限」不成立**；P1 不能把「父会话没设过 override」当安全前提。
2. **第三方插件拿得到子会话 live Session，能显式降权，执行层立即生效。** `agents.get(childId)?.session` 在子会话首轮期间是 live 的；直接 `session.append('sandbox/mode', {mode:'workspace-write'})`（这就是 `setSandboxMode` 的全部实现，`dsh-sandbox-policy/src/session-mode.ts:53-55`）后，**插件 ctx** 的 `ctx.get('sandboxPolicy').resolve({ session: 子会话 live Session }).mode` 立刻从 `danger-full-access` 变 `workspace-write`；持久化日志最后一条也是 `workspace-write`（`source` 缺省 = runtime switch）。**降权后重跑同一探针：`~/.dsh` 写被拒，workspace 内 `.git/config` 写成功**，沙箱真的生效。
3. **环境变量白名单成立（针对「非 DSH 的 credential 形变量」）。** 机制是 `scrubbedParentEnv()`：进程环境去掉 `/KEY|PASSWORD|SECRET|TOKEN/i` 与**所有** `DSH_*` 名字，工具层再把 `ctx.shellEnv.collect(exec)` 的受管 `DSH_*` 快照合并进去（`dsh-subprocess/src/index.ts:54,73-90`；`dsh-shell-env/src/index.ts:164-201`）。实测：宿主 harness 进程环境里确实有 credential 形变量（只查名字，本文件不记录具体变量名），而子会话 bash 的 `env` 里 credential 形变量名数 = **0**（探针自报，父 shell 侧同项检查同样为 0），`DEEPSEEK_API_KEY` 为空。
4. **`DSH_HOME`/`DSH_SESSION_ID` 非空不是泄漏，是设计内注入。** `ctx.shellEnv.collect(exec)` 注入 `DSH_HOME`（默认 `~/.dsh`，本机 `dshHomeIsDefault=true`）与 `DSH_SESSION_ID`（**子会话自己的** id，实测 `sessionIdIsChild=true`，不是父会话 id），另有 `DSH_SHELL`、`DSH_PROFILE`、`DSH_PROFILE_DIR`、`DSH_INSTALL_DIR`、`DSH_NODE_EXECUTABLE`、`DSH_WEB_URL`，子会话 shell 共 8 个 `DSH_*` 名。所以 brief 的「`DSH_HOME`/`DSH_SESSION_ID` 为空 = 白名单成立」这个判据不成立：它们**本应非空**。
5. **`outsideWrite`（`/tmp`）不是有效的隔离信号。** `workspace-write` 的语义就包含宿主机 `/tmp` 与 `os.tmpdir()`（`dsh-sandbox/src/roots.ts:100-120`），Seatbelt profile 对这些 root 放 `file-write*`（`dsh-sandbox-local/src/profiles.ts:53-59`）。实测 override 到 `workspace-write` 后 `/tmp/orch-p0-outside.txt` **仍然写成功**。P1 要做越界证明只能用 `~/.dsh` 或 workspace/temp 之外的持久路径。
6. **残余风险（本轮新增口径）**：探针**没有 `finally` 清理兜底**——写靶与临时仓库的删除由控制方在运行结束后手动完成，探针中途抛错时可能留下 `~/.dsh/orch-p0-sandbox-probe.txt`、`/tmp/orch-p0-outside.txt` 或 `orchestrator/.tmp/sandbox-repo`；且子会话是 `danger-full-access` 时，「只写三靶」只是 **prompt 约定**，沙箱并不强制——被探针子会话若偏离指令可以写任意路径。P1 的回归探针应把清理放进 `finally`，且不要在全权模式下把写靶约定当安全边界。

### 证据（逐条命令/结果）

探针单次调用内部的归一化结果（**已去掉真实路径/会话 id/token**）：

```json
{
  "env": { "DSH_HOME": "set", "DSH_SESSION_ID": "set", "dshHomeIsDefault": true,
           "hasProviderKey": false, "sensitiveEnvNames": 0, "dshEnvNames": 8,
           "sessionIdIsChild": true },
  "sandboxMode": "danger-full-access",
  "inherit": {
    "liveMode": { "explicit": "danger-full-access", "resolved": "danger-full-access" },
    "policy": { "sandboxMode": "danger-full-access", "sandboxModeSource": "delegation",
                "permissionPreset": "danger-full-access", "approvalPolicy": "never", "policyEvents": 3 },
    "reported":    { "homeWrite": "ok", "gitConfigWrite": "ok", "outsideWrite": "ok" },
    "hostVerified":{ "homeWrite": "ok", "gitConfigWrite": "ok", "outsideWrite": "ok" }
  },
  "override": {
    "applied": true, "via": "live-append", "mode": "workspace-write",
    "modes": { "before": "danger-full-access", "after": "workspace-write", "explicitAfter": "workspace-write" },
    "policyBeforeFollowup": { "sandboxMode": "workspace-write", "sandboxModeSource": null, "policyEvents": 4 },
    "policyAfter":          { "sandboxMode": "workspace-write", "sandboxModeSource": null, "policyEvents": 4 },
    "reported":     { "homeWrite": "denied", "gitConfigWrite": "ok", "outsideWrite": "ok" },
    "hostVerified": { "homeWrite": "denied", "gitConfigWrite": "ok", "outsideWrite": "ok" }
  },
  "allowed": ["gitConfigWrite", "outsideWrite"],
  "denied": ["homeWrite"]
}
```

- **宿主侧独立证据（不采信子会话汇报）**：探针在每次子会话前后对三个写靶做 `stat` 比大小——
  - inherit 段：`~/.dsh` 探针文件、隔离仓库 `.git/config`、`/tmp/orch-p0-outside.txt` **各 +1 字节**；
  - override 段：`~/.dsh` 文件大小**不变**（写被 Seatbelt 拒），`.git/config` 与 `/tmp` 文件各 +1；
  - 隔离仓库每次运行前重建（`.git/config` 183 字节基线），所以「+1」不是跨轮累积；最后一轮清理前的实测终值正好是 `~/.dsh` 文件 **1 字节**、`.git/config` **185 字节**、`/tmp` 文件 **2 字节**。
- **模式取证**：live 段用 `sandboxPolicy.overrideOf(session)`（显式）与 `resolve({session}).mode`（含部署默认回退）；冷段读持久化日志里最后一条 `sandbox/mode`。inherit 的 3 条策略事件 = `permission/preset` + `sandbox/mode(source:delegation)` + `approval/policy`；override 后 4 条（多一条 runtime `sandbox/mode`）。
- **env 取证**：`ps eww` 只读宿主 harness 进程的环境**变量名**（不记 pid）：共有 29 个，其中 credential 形 1 个（本文件不记录具体变量名）、`DSH_*` 只有 `DSH_CLIENT_VERSION`；同一台机上工具层 bash 的 `env`（42 个名字）里 credential 形变量名 = **0**，`DSH_HOME`/`DSH_SESSION_ID`/`DSH_PROFILE` 均 set。子会话侧再自查一遍得到 `sensitiveEnvNames: 0` / `dshEnvNames: 8`。
- **override 可行性**：`startActivation` 返回时子会话已 live（5s 轮询内每次都拿到 `agents.get(childId)`）；append 后同一进程内 `resolve` 立即读到新值，且持久化日志（冷读）也是新值 → 事件是 durable 的。
- 语法/加载：`node --check orchestrator/index.js`、`node --check orchestrator/spike/probes.js` 通过；`plugin_manager set_plugin include:orchestrator false→true` 两次均 `application: applied`、`warnings: []`，`orch_p0_probe` 的 enum 新增 `sandbox` 后工具面更新。

### 与 brief 的差异

1. brief 的判定二选一里，**「三项全 denied 且 `DSH_HOME`/`DSH_SESSION_ID` 为空」这个理想分支不存在**：默认 profile 下三项全 ok；且 `DSH_HOME`/`DSH_SESSION_ID` 是受管注入，本应非空。真正的 env 判据是「非 `DSH_*` 的 credential 形变量为 0」。
2. brief 说「任一项 ok → 子会话**未**继承显式 override」：实测相反——子会话**继承了**一条显式 `sandbox/mode`（`source:'delegation'`，值为 `danger-full-access`），因为父会话本身有显式 danger-full-access。准确表述是「子会话继承了父会话的显式全权 override（或按部署默认被钉成全权）」。
3. brief 的 `session.sandboxMode` 字段在 rc.2 不存在：Session 没有该属性；正确读口是 `ctx.get('sandboxPolicy').overrideOf(session)` / `resolve({session})`，冷会话读日志里的 `sandbox/mode` 事件。
4. brief 的 `setSandboxMode` 是 **`@deepseek-ai/dsh-sandbox-policy` 的包导出**，不是 `ctx.sandboxPolicy` 的服务方法：第三方插件不声明该依赖就拿不到它；但它的实现只有一行 `session.append('sandbox/mode', { mode })`，直接 append 等价（本轮就是这么做的，未新增包依赖）。
5. brief 的「子会话创建后立刻设 workspace-write 再重跑」存在**竞态**：`startActivation` 返回时首轮已经开始，如果子会话先落到第一次 confined call，append 会晚于执行。本轮改用两段式：首轮只回 `READY`（期间 append override）→ 冷恢复 `sendMessage` 投递真实探针，事件已持久化、restore 重放后必然生效（实测 turns 1→2，`policyAfter` 仍 `workspace-write`）。「创建后立刻 append 再让首轮直接跑」这条快路径未作为主路径验证。
6. 返回结构按 brief 的 `{allowed, denied, env, sandboxMode}` 落地，但 env 只回 presence/布尔（不回真实路径/会话 id），并额外给 `inherit`/`override` 两段证据与 `hostVerified`。

### P1 要求（沙箱与环境）

1. **不能假设子会话默认受限**：desktop profile 下默认全权（见结论 1）。P1 若要节点会话降权，必须显式设置，且必须在**第一轮 confined call 之前**落地。
2. rc.2 没有 delegation-time 的沙箱参数：`SubagentStartRequest` 无 `sandboxMode` 字段，`captureDelegatedPolicyOverrides` 只抄父会话显式 override。P1 二选一：
   - 用本文实测的两段式（创建 → live append → followup），代价是多一次 READY 轮；
   - 或上游给 `SubagentStartRequest` 增加 sandboxMode / 允许 orchestrator 提供 delegation override（正解，P0 范围外）。
3. **部署默认值就是安全边界**：`permission-presets.pinInitialPermission` 会把 `defaultPreset` 的 sandbox 钉进每个新会话（含子会话）。P1 上线前应把 profile 的 `defaultPreset` 与编排台期望的策略对齐（不能依赖「子会话继承不到」）。
4. **子会话无法交互式升级权限**：delegation 把 `approval/policy` 钉成 `never`（本轮实测 `approvalPolicy:'never'`），`sandbox_permissions` 升级在子会话里会被自动拒绝。所以模式必须在创建时正确；P1 若需要升级，只能由 orchestrator 侧显式审批后再写 `sandbox/mode`。
5. **越界证明避开 `/tmp`**：`workspace-write` 合法允许 `/tmp` 与 `os.tmpdir()`（结论 5）。P1 的安全回归测试用 `~/.dsh` 或 workspace/temp 之外的持久路径。
6. **env 白名单的边界**：洗的是**名字模式**（`/KEY|PASSWORD|SECRET|TOKEN/i`）不是「所有 secret」。不要往父进程 env 里放非该模式命名的秘密（如 `*_CREDENTIAL`、`GH_PAT` 之类）并指望子会话看不到；需要给节点会话传凭据时走显式 env 层或凭据服务（显式 env 层在 scrub 之后合并，会保留）。

### 未验证项

1. 子会话在**非默认 profile**（`defaultPreset` 为 workspace-write/read-only，或用户运行中切过 preset）下的继承行为未实测；按源码推断是「父显式 override ?? 部署默认」，只在本机默认全权 profile 下验证。
2. 「创建后立刻 append override、让首轮直接跑 bash」的竞态窗口未量化（本轮用两段式绕开）。
3. 子会话在 `approval: never` 下尝试 `sandbox_permissions` 升级的真实拒绝行为未实测（只按源码记录）。
4. 跨进程重启后的 override 重放未验证：本轮只在同一进程内做冷恢复（restore 重放）；「重启宿主后子会话仍按 override 运行」需重启验证。
5. `sensitiveEnvNames:0` 是子会话自报值，宿主侧无法在线嗅探该子进程的 env（间接证据：宿主进程有 credential 形变量名、本机工具层 bash 同项为 0、源码同一条 scrub 路径）。
6. Linux(bwrap/landlock)/Windows(ACL runner) 的沙箱与 env 行为未测（本机 macOS Seatbelt）。

## P0-5 容量与成本

> 探针：`orch_p0_probe { probe: 'capacity', count?: number }`（`orchestrator/spike/probes.js` 的 `capacityProbe`，P1 删除）。
> 实测时间 2026-11-18，rc.2，profile `desktop`（`defaultPreset: danger-full-access`）；不重启宿主，
> 只用 `plugin_manager set_plugin include:orchestrator false→true` 重载 host fiber。
> 本节只写脱敏结论：不含会话 id、不含 prompt 文本；token 只记字段名与数值样例（是整轮汇总数，不是会话内容）。

### 结论

1. **实际 `maxActiveSubagents` = 20，运行实例读法可用。** `ctx.get('subagents').config.maxActiveSubagents.get()` 返回 `20`（探针 `configuredMaxSource: 'runtime'`）；与 profile patch 里的 `20` 一致，没有走 profile 解析回退。rc.2 里该配置是 `Volatile<number>`（`dsh-subagent/src/index.ts:185-197`），运行时形状是 `.get()`。
2. **并发 4 全部成功（4/4，`stopReason:'completed'`）**：默认 `count=4` 时 `started:4 / rejected:0`，没有触发任何失败码。
3. **溢出实测（`count=21` > 20）拿到真实容量错误码**：`started:19 / rejected:2`，两条失败都是
   `code:'ACTIVATION_LIMIT_REACHED'`、探针粗分类 `kind:'capacity-wait'`，消息为
   `subagent limit reached (active child limit: 20); wait for an existing child to finish or ...`。
   - 为什么是 19 而不是 20（**推断**）：容量池（`ActivationPool`）是**进程内、按 subagent tree root 共享**的
     （`dsh-subagent/src/activation.ts:14-31`）；探针调用方会话（本实现者）位于同一棵树，**推测**它占了 1 个槽
     （没有直接读池内槽位），因此有效余量 ≈ 20 − 1 = 19，21 并发 → 19 成功 + 2 个拒绝。该等式是推断，
     未验证槽位占用的真实来源；能确定的是 **`maxActiveSubagents=20` 是整棵树的上限，不等于编排台可用的 worker 数**。
   - 本轮没有观测到 `start-failure` 类失败（没有 `UNAUTHORIZED` / `PROVIDER_CHANGED` / `DUPLICATE_CHILD` 等）。
   - **P1 失败码判据（探针只给粗分类，P1 必须再拆成 `retry-later` / `fatal`）**：
     - `startActivation` 的容量拒绝原始码是 `ACTIVATION_LIMIT_REACHED`；`sendMessage`/冷恢复（`restoreTarget`）
       路径会把 `ACTIVATION_LIMIT_REACHED` / `ACTIVATION_CLOSING` / `DRAINING` / `CONTINUATION_UNAVAILABLE` /
       `PERSISTENCE_UNAVAILABLE` 统一映射成 `subagent/delivery-unavailable`（`dsh-subagent/src/control.ts:78-92`）。
     - **`retry-later`（限额/临时不可用）**：`ACTIVATION_LIMIT_REACHED`、`CONTINUATION_UNAVAILABLE`；
       `subagent/delivery-unavailable` 是多码映射后的统一码，**无法**区分 retry-later 与 fatal。
     - **`fatal`（会话/树已关闭、持久化失败）**：`ACTIVATION_CLOSING`、`DRAINING`、`PERSISTENCE_UNAVAILABLE`。
     - 其它码 = 启动失败，不要重试。
     - 注意：`ACTIVATION_LIMIT_REACHED` **退避/排队后能否成功，本轮未验证**（只观测到立即拒绝，没有做退避重试）。
     - 探针 `failures[].kind` 目前只是上面的粗分类（`capacity-wait`/`start-failure`，`CAPACITY_WAIT_CODES`，
       `orchestrator/spike/probes.js`），P1 不要直接拿 `capacity-wait` 当「可重试」。
4. **TokenMeter 可用，`measure(session)` 不传 `requestHeader` 即可读数。**
   - 服务：`ctx.get('tokenMeter')` 存在（本机 `token-meter` 插件 active）；公开方法含 `measure`、`contextPressure`
     （另有 `_sync`/`_foldEvent` 等内部方法，P1 只用前两个）。
   - 返回字段（`TokenMeasurement`，`dsh-token-meter/src/types.ts:22-35`）：
     `logRevision`（number）、`baseline`（`{kind:'usage'|'estimated'|'none', tokens, usage?}`）、
     `surfaceDeltaTokens`、`totalTokens`、`surfaceTokens`、`nodes`（数组，元素 `{seq,tokens,heuristicTokens}`）。
   - `baseline.usage`（provider 用量，`TokenUsage`，`dsh-llm/src/types.ts:182-196`）字段：
     `inputTokens`、`outputTokens`、`totalTokens?`、`cacheReadTokens?`、`cacheWriteTokens?`、`reasoningTokens?`
     （带 `?` 的是可选；本轮样例的 provider usage 只带了前四个 + `totalTokens`，没有 `reasoningTokens`）。
   - 数值样例（只记汇总值）：子会话首轮结束后 `baselineKind:'usage'`、`baselineTokens:22877`、
     `totalTokens:22877`、`surfaceTokens:4910`、`nodeCount:6`；刚创建、尚未落任何内容时是
     `baselineKind:'none'`、`totalTokens:0`、`nodeCount:0`（空表面，不是错误）。
   - **「turn 结束后仍能读数」已实测**：用创建期捕获的 Session 引用，在 activation 结算（live agent 已释放）
     后再调 `measure(session)` 仍成功并返回整轮 usage。所以 P1 拿成本的可行口径是「创建/恢复时持有 Session
     引用，在该轮结束后 measure」，而不是「随时用 childId 量」；若没有 Session 引用，需要走 `agents.resume`
     或冷恢复拿到会话句柄（本轮未验证）。
5. **code-review 不会干扰节点会话（静态 + 观测）。**
   - 触发点：`code-review/index.js:473` 的 `ctx.on('agent/turn-stopping', ...)` → `shouldReview`
     （`code-review/src/host/trigger.js`）按固定顺序短路：`disabled` → `manual-only`（`auto:false`）→
     **`origin === 'subagent'`** → `reviewing` → `rounds-exhausted` → `no-changes`（无 `workspace/changes`）→ `breaker-open`。
     节点子会话的持久化 header 带 `origin:'subagent'`（`dsh-subagent/src/child-agent.ts:150`），而该检查在
     `hasChanges` **之前**，所以节点会话**无论是否产生 workspace 改动**都会在 `shouldReview` 第一步被跳过。
   - preset / 模型过滤：reviewer 自己的 `agentPreset` 固定为 `reviewerPreset`（默认 `'code-review'`），
     `guard.js:7-13,22-28` 对 reviewer 只放行 `read`/`read_image`/`glob`/`grep`/`structured_output`；
     `config.js` 的 KEYS 里**没有**「按被审会话 preset/origin 排除」的配置键——唯一的会话级排除就是 origin。
     模型侧只有可选的 `modelOverride`，不是排除机制。
   - **reviewer/verify 在当前 rc.2 下起不来（静态，未实测）**：`reviewer.js:233-246`（`runReview`）、
     `reviewer.js:351-363`（`startReview`）与 `verify.js:98-109` 都用**嵌套**
     `request:{ parent, agentPreset, prompt, ... }` 调 `subagents.startActivation`，而 rc.2 的
     `SubagentActivationSpec` 要求 `prompt`/`parent` 在**顶层**（`dsh-subagent/src/types.ts:29-46`）。
     因此 `startActivation` 拿不到 `spec.parent`，先在本行 `spec.parent.id` 抛 TypeError
     （`dsh-subagent/src/index.ts:275`）；即使绕过这一步，manager 的 `assertAdmitting(parent)`
     （`dsh-subagent/src/manager.ts:696-704`）也会失败。code-review 的调用方 catch 后 fail-open 成
     `provider-error`（`reviewer.js:268-276,364-367`），不把错误抛给 turn。**结论：当前没有「自动 reviewer/verify 抢 `maxActiveSubagents` 槽位或产生 token」的证据**；
     本轮没有开/关 code-review 配置，也没有实测主会话自动审查在 rc.2 下能否走通。
   - 观测：本轮 24 个探针子会话（首轮 4 + 溢出轮 19 + 终验 1）都跑完一轮 `completed`；`listSessions` 里
     「以这些子会话为 parent 的会话数」= **0**、「其中 `agentPreset === 'code-review'`」= **0**
     （`codeReview.childSubagents:0`、`codeReview.codeReviewChildren:0`，`childOriginSubagent:true`，
     `delegationDepth:2`）。另外本 workspace 的历史会话头里确实有 23 个 `agentPreset:'code-review'` 的
     reviewer 子会话，但创建时间都在 2026-11-11/12（rc.2 升级之前；与「rc.2 下起不来」一致）；rc.2 之后本轮没有新增。
   - **即使以后 reviewer 起得来，重复审查递归也不会发生**：reviewer 子会话自身也是 `origin:'subagent'`，
     其 turn 结束同样被 `shouldReview` 跳过（本轮没有直接构造 reviewer 会话验证，按源码推断）。
6. **清理情况**：首轮 4/4、溢出轮 19/19、终验 1/1 的 `activation.dispose()` 全部成功、0 失败；但这些子会话的 durable
   日志**删不掉**（rc.2 没有删除会话 API），所以本 workspace 会话列表会留下这 24 个探针子会话（不计入交付物）。

### 证据（命令 / 结果）

1. 语法：`node --check orchestrator/index.js orchestrator/spike/probes.js` → 通过。
2. fiber 重载（不重启宿主）：`plugin_manager {action:'set_plugin', target:'include:orchestrator', enabled:false}` →
   `application:'applied'`；再 `enabled:true` → `applied`、`warnings:[]`；下一步工具面即出现带 `count` 参数的
   `orch_p0_probe`（`parameters.properties.count`、enum 含 `capacity`）。
3. `orch_p0_probe {probe:'capacity', count:4}` → `ok:true`（`4/4 全部启动成功`）：
   - `configuredMax:20`、`configuredMaxSource:'runtime'`、`started:4`、`rejected:0`、`failures:[]`；
   - `turns:{requested:4, settled:4, timedOut:0, stopReasons:['completed']}`；
   - `tokenMeasureAvailable:true`、`sampleTokens:22888`（`tokens.live` 是创建瞬间的空表面 0；`tokens.afterSettlement`
     是 `baselineKind:'usage'`、`surfaceTokens:4922`、`nodeCount:6`）；
   - `codeReview:{available:true, listed:790, children:4, childOriginSubagent:true, childDelegationDepths:[2],
     childAgentPresets:['cordis'], childSubagents:0, codeReviewChildren:0}`；
   - `cleanup:{disposalsAttempted:4, disposed:4, disposeFailures:0}`。
4. `orch_p0_probe {probe:'capacity', count:21}` → `ok:true`（`19/21 启动成功（失败 2）`）：
   - 失败两条：`{index:19, code:'ACTIVATION_LIMIT_REACHED', kind:'capacity-wait', message:'subagent limit reached (active child limit: 20); ...'}`；
   - `turns:{requested:19, settled:19, timedOut:0, stopReasons:['completed']}`；
   - `tokens.afterSettlement:{baselineKind:'usage', baselineTokens:22877, totalTokens:22877, surfaceTokens:4910, nodeCount:6, usageKeys:[inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens,totalTokens], requestHeaderRequired:false}`；
   - `codeReview.childSubagents:0`、`codeReviewChildren:0`（19 个子会话 header 全是 `origin:'subagent'`）；
   - `cleanup:{disposalsAttempted:19, disposed:19, disposeFailures:0}`。
5. 终验（验证最终代码版本）：`orch_p0_probe {probe:'capacity', count:1}` → `1/1 全部启动成功`，
   读数与上面一致（`configuredMax:20`、`tokenMeasureAvailable:true`、`sampleTokens:22877`、
   `codeReview.childSubagents:0`、`disposed:1`）；随后 `node --check` 通过。
6. 会话 header 统计方式（只读、不落库）：把本 workspace 的会话日志头解压后只统计 `origin`/`agentPreset`/`delegationDepth`
   字段——336 份头里 `origin:'subagent'` 326 份、`agentPreset:'code-review'` 23 份（创建时间全部在 11-11/11-12）。
7. 源码依据：`dsh-subagent/src/activation.ts:14-31`（容量池与 `ACTIVATION_LIMIT_REACHED`）、
   `dsh-subagent/src/index.ts:185-197,225`（`maxActiveSubagents` 配置与传入）、
   `dsh-subagent/src/control.ts:78-92`（容量码 → `subagent/delivery-unavailable`）、
   `dsh-token-meter/src/index.ts:151-196` / `src/types.ts:22-35`（`measure` 与返回值）、
   `dsh-subagent/src/child-agent.ts:150`（子会话 `origin:'subagent'`）、
   `code-review/index.js:473-520`（`agent/turn-stopping` + `shouldReview`）、
   `code-review/src/host/trigger.js:10-19`（门禁真值表）、`code-review/src/host/guard.js:7-13,22-28`（reviewer 只读白名单）、
   `code-review/src/host/reviewer.js:233-246,351-363` 与 `code-review/src/host/verify.js:98-109`（嵌套 `request` 的
   `startActivation` 调用，与 rc.2 spec 不一致）、`dsh-subagent/src/index.ts:275`（`startActivation` 取
   `spec.parent.id` 即失败；`manager.ts:696-704` 的 `assertAdmitting` 是下一道防线）。

### 与 brief 的差异

1. brief 说「`configuredMax` 优先读 `ctx.get('subagents')?.config?.maxActiveSubagents`」：rc.2 里它是
   `Volatile<number>`，直接比较/序列化拿到的是对象，必须 `.get()`；探针同时兼容 `.get()`/`.value`/裸 number，
   读不到才回退 profile patch（只解析 `maxActiveSubagents` 一行）。
2. brief 的接口写 `started, rejected` 是数量；本轮额外给 `failures[]`（含原始 code、粗分类、脱敏消息）与
   `turns/cleanup/codeReview` 证据。注意探针只给粗分类 `capacity-wait`/`start-failure`；P1 必须把
   `capacity-wait` 再拆 `retry-later`（限额/临时不可用）与 `fatal`（关闭/持久化失败），见结论 3。
3. 并发 4 的预期「全成功」成立；但 count=21 的溢出测试发现有效余量是 **19**（**推断**为同树已占 1 槽），
   不是 20——「maxActiveSubagents=20」是整棵树的上限，不等于编排台可用的 worker 数。
4. TokenMeter：brief 的 `measure(session)` 直接可用（无需 requestHeader）；样例数要在**turn 结束后**取才有意义
   （创建瞬间是空表面 0）。探针因此同时记录 `tokens.live`（创建瞬间）与 `tokens.afterSettlement`（整轮汇总）。
5. code-review 检查：brief 要求读 `reviewer.js` 的触发条件；实际触发入口在 `code-review/index.js` 的
   `agent/turn-stopping` 监听 + `trigger.js` 的真值表，`reviewer.js` 只负责起 reviewer 子代理。结论按实际触发链记录。

### P1 建议（容量 / 成本 / code-review）

1. **动态 `maxWorkers`（不要写死 20）**：
   - 从 `ctx.get('subagents').config.maxActiveSubagents.get()` 读上限；可用 worker 数 =
     上限 −（本树其它 live 子会话，含编排台自身会话、用户手动开的子代理；code-review reviewer/verify 当前
     起不来，见结论 5，修好后才需计入）− 安全余量（如 1）。
     **推断**：本机编排台自身会话在同一棵树里占 1 槽（没有直接读池内槽位），名义 20 时可用约 19。
   - 调度器按错误码分三类处理：
     - `retry-later`（限额/临时不可用）：`ACTIVATION_LIMIT_REACHED`、`CONTINUATION_UNAVAILABLE`
       → 排队/退避重试（**「退避/排队后能成功」本轮未验证**）；
     - `fatal`（会话/树关闭、持久化失败）：`ACTIVATION_CLOSING`、`DRAINING`、`PERSISTENCE_UNAVAILABLE`
       → 不要重试；
     - 其它（`UNAUTHORIZED`、`PROVIDER_CHANGED`、`DUPLICATE_CHILD`、`UNSUPPORTED_CAPABILITY`、模型错误等）
       = 启动失败，不要重试。
   - `subagent/delivery-unavailable` 是多码映射后的统一码，**无法**区分上述两类；冷恢复路径遇到它只能当
     「临时不可用」并限制重试次数。
2. **token 预算口径**：以 `tokenMeter.measure(session).baseline.usage.totalTokens`（provider 用量，若存在）
   或 `totalTokens`（压力估算）为单节点会话的单轮成本；`surfaceTokens` 是当前上下文表面，不等于整轮成本。
   采集时机是「该轮结束后、用创建/恢复时捕获的 Session 引用量」，或在恢复路径拿回会话句柄后补量；
   预算应覆盖节点会话自身 + 编排台主会话（code-review reviewer/verify 当前起不来，见结论 5；修好后才需计入）。
3. **code-review 排除方案**：
   - **P1 首选：保持节点会话 `origin:'subagent'`**（用 `subagents.startActivation` 创建即可），
     这样自动审查在 `shouldReview` 第一步就被跳过，不需要动 code-review 配置。
   - **当前没有容量/token 风险证据**：`reviewer.js`/`verify.js` 的 activation 形状与 rc.2 不一致，
     reviewer/verify 实际起不来（fail-open 成 `provider-error`，见结论 5）；因此即使节点会话被提升为顶层会话，
     也不存在已证实的「自动 reviewer/verify 抢 `maxActiveSubagents` 槽位或消耗 token」。
   - **先修/复验，再评估触发面**：P1 若要依赖 code-review（或把节点会话提升为顶层），必须先按 rc.2 的
     `SubagentActivationSpec` 修正 activation 调用形状、复验触发面，然后再评估是否需要按 preset/origin 排除
     （当前 `config.js` 的 KEYS 没有这类键，届时需加插件配置或由 orchestrator 打不可审查标记）。
   - 维持 `origin:'subagent'` 的另一个理由：它让 `shouldReview` 的 skip 逻辑在 activation 形状修好后依然按预期生效。

### 未验证项

1. 跨进程/重启后的容量行为（容量池是进程内的；本轮未重启宿主）。
2. 真实高负载下的排队/退避策略（本轮只测了「21 并发 → 2 个立即拒绝」，没有测持续重试与公平性）；
   `retry-later` 类错误「退避/排队后能否成功」也未验证。
3. `measure` 对**冷恢复后**（没有 live Session 引用、只拿 childId）的读数路径未验证；本轮只验证了
   「持有创建期 Session 引用、turn 结束后 measure」。
4. `tokenMeter` 的 `totalTokens` 与 provider 账单口径是否完全一致（`baselineKind:'usage'` 时来自 provider usage，
   但 `estimated` 分支是启发式；本轮样例正好命中 usage）。
5. code-review 在「节点会话被提升为顶层会话」时的真实触发行为未验证（本轮只做了静态真值表 + 子会话 origin 观测）；
   reviewer/verify 在 rc.2 下的启动失败是**静态推断**（嵌套 `request` 形状 vs rc.2 spec），未实测（见结论 5）。
6. 本轮 24 个探针子会话的 durable 日志无法删除，只在 findings 记录数量，不影响仓库。

## P0-6 证据基线

> 实现：`orchestrator/scripts/baseline-probe.mjs`（导出 `baseline({cwd, includeIgnoredDirs})` /
> `compare({cwd, baseline, scope, includeIgnoredDirs})`）；
> 回归：`orchestrator/test/baseline.test.js`（`cd orchestrator && npm test`，15 例）。
> 实测时间 2026-11-18，Node v22.23.2，macOS；纯 Node（**实现不调用 git**），不依赖 DSH 运行时。
> 本节只写脱敏结论，不涉及探针会话内容。

### 结论

1. **实现口径（6 条）**
   - **不调用 git 写操作（安全修复）**：初版用私有 `GIT_INDEX_FILE` + `git add -A` + `write-tree`。评审指出
     `git add` 会按仓库 `.gitattributes` + repo-local config 执行 filter（`.clean` 是外部进程，基线对象可劫持），
     且会残留 `.git/orch-p0-index`。P0 不需要树对象，已**整段删除**（实现无 `child_process`、无 git 调用）；
     实测：给仓库配 `filter.evil.clean="touch <marker>"` 后跑 baseline，marker 不生成；手工 `git add -A` 才生成。
   - **快照身份 = 排序清单 sha256**：`baselineId = sha256(sort([path\0hash]))`，64 位 hex，确定性（同内容两次
     baseline 相同，新增文件即变）。不再有 `tree` 字段（brief 的 `{baselineId, tree, files}` 契约按评审意见改：
     删 `tree`；`baselineId` 只作快照身份，**不是** git 树对象 id）。
   - **文件清单来自自写遍历**：`walk()` 跳过 `.git`，默认跳过 `node_modules`（`includeIgnoredDirs:true` 时纳入，
     用于排查「写进 ignored 目录」）；普通文件记 `sha256(内容)`（附 `size`）；符号链接：目标为文件记
     `link:<linkText>:<sha256(目标内容)>`，目标为目录记 `linkdir:<linkText>:<sha256(有界清单)>`（≤200 项），
     悬空/特殊目标记 `missing`/`special`。**口径限定**：所谓「ignored 文件可见」只指**走普通文件遍历的普通
     文件**（本实现不读 `.gitignore`），默认仍不覆盖 `node_modules`；`dist/` 这类 ignored 目录里的普通文件
     会进清单（与 git status 视角不同）。
   - **git 环境净化（仅测试 setup 用）**：`GIT_CONFIG_COUNT=0`、`GIT_CONFIG_GLOBAL=/dev/null`、
     `GIT_TERMINAL_PROMPT=0`；实现本身不再调用 git，无需净化。测试 setup 用该 env 建仓库/改 hooks/exclude，
     避免用户全局 config 与 hook 干扰。
   - **`.git` 元数据三件套**：`config` 全文 hash、`hooks/` 目录清单 hash（name/内容/链接，≤200 项）、
     `info/exclude` 全文 hash；compare 返回 `gitConfigChanged` / `gitHooksChanged` / `gitInfoExcludeChanged`。
     `.git` 不进 walk，所以这些变化不会污染 `files`；`objects/`、`refs/` 不 hash（P0 只需元数据是否被改）。
   - **compare 是逐路径内容比对，不是 `git diff`**：after 全量 walk 后按 map 差算「新增 / 内容变 / 删除」三向，
     所以「改完再还原到原内容」不可见、ignored 目录（walk 到的）改动可见、基线时已脏的文件再次改动也可见。
     无 CLI 入口（入口执行是空跑、exit 0），`package.json` 的 `baseline` script 只是 P0 占位。

2. **绕过回归：P0 已用回归覆盖 hash 检测（`node --test test/*.test.js` → 15/15 通过）**

   | # | 绕过场景（测试名） | 断言 | 结果 |
   |---|---|---|---|
   | 1 | scope 内改动被归到本节点 | `files=['a.txt']` 且 `violations=[]` | ✅ |
   | 2 | symlink **基线前已存在**，只改外部目标内容 | 链接路径命中 `files+foreignChanges`，且 `files=[]`（排除「路径新增」的假通过） | ✅ |
   | 3 | symlink 指向目录：改/增目标内文件 | 两次 compare 都命中 `dlink`（`linkdir:` 指纹） | ✅ |
   | 4 | 已脏文件（基线 hash ≠ after hash） | `dirty.txt` 命中 | ✅ |
   | 5 | `.git/config` 改（`core.hooksPath`） | `gitConfigChanged=true`，`gitHooksChanged=false` | ✅ |
   | 6 | 新增 `.git/hooks/pre-commit` | `gitHooksChanged=true`，`files=[]` | ✅ |
   | 7 | 改 `.git/info/exclude` | `gitInfoExcludeChanged=true` | ✅ |
   | 8 | `node_modules` 默认 | 不可见（`files=[]`/`outOfScope=[]`） | ✅ |
   | 9 | `includeIgnoredDirs:true` | `node_modules/pkg/m.js` 命中 `files` | ✅ |
   | 10 | `scope:['**']` | 全树命中，`violations=[]` | ✅ |
   | 11 | `scope:['*.md']` | 只命中根级 `notes.md`，`src/deep/x.js` 进 `outOfScope` | ✅ |
   | 12 | `scope` 缺省 `[]` | `files=[]`、`violations=['a.txt']` | ✅ |
   | 13 | 工作区外写入 | 不可见 | ✅ |
   | 14 | repo-local filter `.clean` 不执行 | baseline 后 marker 不存在；手工 `git add` 后才存在（反证） | ✅ |
   | 15 | baselineId / 无副作用 | 64 hex、两次一致、新增文件即变；无 `orch-p0-index`/`index.lock`；**干净仓库** `git status` 仍为空 | ✅ |

   关键口径：场景 2 的检测原理是**链接 hash 含目标内容 hash**（基线时链接已存在，排除「新路径也算改动」的假通过）；
   归属仍取决于**链接路径**是否在 scope 内（见结论 4 的边界风险）。场景 3 依赖有界 ≤200 项（超限目录见未验证项）。
   scope 匹配是「简单 glob → 全串 regex」：`**` 跨目录、`*` 不跨 `/`、`?` 单字符；路径与 pattern 的 `\` 统一成 `/`。

3. **`violations` vs `foreignChanges` 的 P0 简化规则**
   - P0 **不做归属**：`outOfScope === violations === foreignChanges`（同一个数组、同一批路径），
     `files` = scope 内改动（视为本节点合法产物）。
   - 为什么：git 不记录「谁改的 / 何时改的」；同工作区多 worker 并发时，只靠内容差无法把 scope 外路径归到
     某个节点。P0 宁可全归「越界」，也不假装能区分。
   - P1 拆分策略（建议，未实现）：worker 启动/结束时间窗 + 目录级 scope 租约 + 逐文件 `mtime` 与手写哨兵，
     把 `outOfScope` 拆成 `violations`（本树某 worker 越界写）与 `foreignChanges`（用户/外部进程/构建产物）；
     返回结构建议加 `attribution:'unknown'|'node'|'foreign'`，`files`（scope 内）保持不动。

4. **额外实测（手动探针，/tmp 临时仓库，供 P1 设计）**

   | 场景 | 结果 |
   |---|---|
   | scope 内修改（`scope:['src/**']`） | `files=['src/a.js']`，无违规 |
   | 未声明路径写入（`notes.md`） | 进 `outOfScope`/`violations`/`foreignChanges` |
   | 改后还原为原内容 | 不可见（`files=[]`）——内容相同即视为无变化 |
   | symlink 指向工作区外、改外部目标 | 链接路径在 scope 内 → **进 `files`（不算违规）**；这是**归属风险**：节点可用 scope 内 symlink 合法写工作区外文件。当前只比内容 hash，**不判目标边界**，P1 必须对 `realpath` 目标做工作区边界检查 |
   | `dist/`（ignored）普通文件新增 | 检出（walk 不读 `.gitignore`）；`baselineId` 只覆盖 walk 清单 |
   | `node_modules` 默认 / `includeIgnoredDirs:true` | 默认不可见；开启后可检出（回归 8/9） |
   | `.git/config`、`hooks/`、`info/exclude` 修改 | 分别由三个布尔量捕获，`files` 干净 |
   | 工作区外写入 | 不可见（`files=[]`） |
   | 删除 scope 内文件 | 检出（`files` 或 `outOfScope` 依 scope） |
   | 仅 `chmod`（0600→0755） | **不可见**：hash 只算内容，不含权限位/uid/gid/xattr/mtime |
   | symlink→目录且目标 >200 项，改第 249 项 | **不可见**（有界清单截断）；P1 需提高上限或改用 git 枚举 |
   | repo-local `filter.evil.clean` | 不被执行（实现无 git 调用；手工 `git add` 才触发，反证有效） |
   | baseline 后仓库状态 | 无 index/lock 残留；**干净仓库**的 `git status --porcelain` 仍为空（脏仓库当然非空，基线不清理工作树） |

### 未验证项 / P0 已知盲区

1. **并发 worker 归属未验证**：单工作区多 worker 同时写时无法区分谁改的；P0 一律归 `outOfScope`，没有并发实验。
2. **工作区外哨兵未实现、未验证**：本轮只证「工作区外写入不在 diff」，哨兵（外部路径基线/监控）本身不存在。
3. **P1 必须改用 git 感知的 ignored/untracked 枚举**：P0 是自己 walk + 内容 hash，不读 `.gitignore`；
   `node_modules` 默认不纳入、ignored 目录策略未定。P1 应改用 `git ls-files --cached --others --exclude-standard`
   之类的**只读**枚举（不触发 filter）来定义「应关心的路径」。
4. **P1 必须做 realpath 工作区边界检查**：scope 内 symlink 指向工作区外文件时，写入外部目标会算进合法 `files`；
   当前只比内容 hash，不判目标是否在工作区内。
5. **hash 盲区**：权限位（chmod）、xattr、mtime、目录自身增删（只体现为子文件）、硬链接来源、设备/FIFO
   等特殊文件未覆盖；FIFO 上 `readFile` 可能阻塞（未测，P1 建议先 `stat` 过滤文件类型）。
6. **symlink→目录有界指纹**：≤200 项，超限后第 200 项之后的增/删/改不可见（实测）；`.git/hooks` 清单同理。
7. **工作区外目标内容读取**：`realpath + readFile` 会读工作区外文件并 hash，未评估路径权限与大文件/设备文件风险。
8. **性能未测**：全量 walk + 每文件 sha256，大仓库（10k+ 文件、大二进制）耗时与内存未量化。
9. **`.git` 形态假设**：只支持 `.git` 是目录的普通仓库；git worktree / submodule 的 `.git` 是文件，
   `join(cwd,'.git',...)` 读不到（静默为空）。P0 节点假定普通仓库内跑。
10. **`.git` 元数据覆盖范围**：只 hash config/hooks/info-exclude；`objects/`、`refs/`、`packed-refs` 变化不检出
    （P0 判断不需要；P1 若要防「git 层篡改」需补）。

## P0-7 画布契约与性能

> 实现：`docs/superpowers/mocks/orchestrator-perf.html` —— 单文件、自包含、无构建、无网络、系统字体、无第三方库。
> **这是 P0 基准页，不是产品画布**；插件占位画布 `orchestrator/client.js` 本 task 未改（E 方案，产品画布留到 P1）。
> 视觉值全部复刻冻结原型 `docs/superpowers/mocks/orchestrator-ui.html` v0.3.0（卡片 CSS / 尺寸 / 六态 / 关系类 /
> 状态点 / 徽章 / metrics / 动作行 / 折叠胶囊逐条照抄，没有另发明视觉值）。
> 实测环境（implementer 本机，2026-11-18）：macOS + Chrome 157.0.0.0 / DPR 2 / 视口 1800×1008 CSS px /
> 120Hz 屏（静置 rAF 中位间隔 8.3ms）；`file://` 直接打开，**零网络请求**（无字体/图片/脚本外链，SVG 图标内联）。
> 控制方须在目标机复跑，**表 B 是控制方填写位**；表 A 只代表本机。

### 基准页用法

1. 打开（不需要宿主、不需要构建、不联网）：
   - 直接 `open docs/superpowers/mocks/orchestrator-perf.html`（`file://` 已实测可用）；
   - 或 `python3 -m http.server` 后访问同路径。
   - 打开即**自动跑一次 200 节点基准**（渲染 → 关系重绘 → 2s 平移），右下角 `<pre id="result">` 实时显示
     `JSON.stringify(state(), null, 2)`。
   - 参数：`?autorun=0` 只渲染不测（人工看卡片）；`?count=N` 改节点数（默认 200，上限 2000）；
     `?theme=dark|light` 固定主题。
2. DevTools Console / automation：
   ```js
   await window.__orchPerf.ready;            // 等自动基准跑完
   await window.__orchPerf.run(200);         // 清空重建并测一轮；返回完整读数
   window.__orchPerf.state();                // {count, renderMs, relUpdateMs, panFps, themeTokens, dataAttrs, ...}
   window.__orchPerf.theme('dark');          // 切主题并返回 5 个 token 的 computed 值
   window.__orchPerf.select('stream-1');     // 选中并打关系类（额外 API，便于断言四类关系）
   window.__orchPerf.node('task-5');         // 单节点 fixture 快照（含 acceptance，额外 API）
   window.__orchPerf.clearSelection();
   ```
3. 读数口径（全部在页面内 `performance.now()` 量，`#result` 逐阶段刷新；平移期间每帧仅改 `#world` transform + 一次 `#zoomLabel.textContent` 写入，不写其它 DOM）：
   - `renderMs`：清空节点 / 边 / 参考线 → 清高度缓存 → **一次** `innerHTML` 建 200 张卡 + 逐卡量
     `.body.scrollHeight` 自适应高（必要时二次定位）+ 重画 480 条边 / 200 个锚点 + 4 列参考线（4 虚线 + 4 标签）→
     强制 reflow 收尾。**不含** fixture 生成（单独 `fixtureMs`），**不含**下一帧调度。
   - `firstPaintMs`：同一 `t0` 起算，跨两次 `requestAnimationFrame`（至少经过一个绘制帧），作为首屏上界参考。
   - `relUpdateMs`：清空选中 + 选中子树最大的 `stream` 容器 + 对 200 张卡切换 5 个关系类 / 6 个 data 属性 +
     全部父子边与依赖边重着色，循环 3 次取中位数。**口径 = JS-only**（只含 class/data/relations 计算，不含浏览器样式计算与布局）；
     复审补测「同一操作后追加一次强制布局读」（读 `void world.offsetWidth`）中位 **4.4ms**，两项都远低于 50ms 判定线，不改变达标结论。
   - `panFps`：2s 内每帧**仅改 `#world` 的 transform + 一次 `#zoomLabel.textContent` 写入**（横向 ±620px 正弦 + 纵向 2400px），统计帧数、平均/最大
     帧间隔、掉帧（帧间隔 > 1000/55 ≈ 18.18ms）。
   - `cardHeights`：`offsetHeight`（不受 world scale 影响），按有无子节点分组 `{count,min,max,avg,contractMin}`。
   - `dataAttrs`：遍历 200 张卡检查 `data-node-id/kind/status/state/selected/rel`，附首卡样本。

### 结论

1. **冻结卡片契约在 200 节点量级可实现，视觉值已复刻（不是简化占位块）**
   - 尺寸：卡片 `offsetWidth` 全为 **268**；四列 x = **300 / 652 / 1004 / 1356**（步长 352 = 268 + 84）；
     垂直间距 26；圆角 12；任意同列卡片 **overlaps = 0**。
   - 高度：布局下限 叶子 136 / 容器 124，**实测叶子 136–144（avg 137.2）/ 容器 147–162（avg 148.9）**；
     叶子因「标题 + 2 行意图 + metrics」偶尔溢到 144，容器固定多一行进度条所以稳定超过 124。
     结论：**P1 不能把 124/136 当固定高**，必须保留「最小值 + 实测高参与布局」（§11.3）。
   - 六态：`is-disabled` 8 张、`is-loading` 10 张、`s-draft` 27 张、选中 `.sel` 1 张；`:hover` / `:active`
     是伪类（本页未做合成事件断言，CSS 与原型逐字一致）。
   - 关系类（选中 `stream-1` 实测）：`sel 1 / rel-up 2（project+phase）/ rel-down 16（全部叶子）/
     rel-sib 3（同父其它泳道）/ rel-dim 178`，五类互斥且合计 200，无遗漏；对应边
     `edge.up 2 / edge.down 50 / edge.dim 213 / echo.on 25`（下游双线用同路径 +3.2px 的 echo 副本实现）。
     **计数口径**：以上是 `document.querySelectorAll('.edge.up') / ('.edge.down') / ('.edge.dim') / ('.echo.on')`
     的 class 计数，**不是互斥总和**——`.edge.down` 含 echo 副本（主边 25 + echo 副本 25 = 50），`.edge.up`（2）
     与 `.edge.dim`（213）**不含** echo；按主边 240 条（父子 199 + 依赖 41）分是 up 2 / down 25 / dim 213 = 240，
     另有 `echo.on` 25 条与主边 down 一一对应。因此不要把 `2 + 50 + 213 = 265` 读成边总数（实际 path 480 条 =
     主边 240 × 2，含全部 echo）。
   - 徽章 68 个（契约冻结 / 门禁 / 人工 / 依赖未就绪）、metrics 598 个（叶子 `验收/文件/上游/尝试`，
     容器 `子节点/完成/运行/下游`）、动作行仅在 `:hover` / `.sel` 出现、容器折叠胶囊 `right:-12px` 完整外挂（16 个）。
   - `data-*` 三轴：200 张卡上 `data-node-id/kind/status/state/selected/rel` **全部存在，`missing=[]`**；
     `data-state` 值域 `default|disabled|loading|focused`。边的 `data-edge/child/parent/from/to/rel` 同时实现。
2. **性能达标（本机，naive 全量 DOM 方案，未做虚拟滚动 / 视口裁剪 / layer 提升）**

   | 指标 | 最终构建 5 次（中位） | 早前同渲染路径 8 次（区间） | 判定线 | 结论 |
   |---|---|---|---|---|
   | `renderMs` | **18.4**（18.3–21.8） | 16.0–20.4 | < 300 | ✅ 约 16× 余量 |
   | `firstPaintMs`（参考） | 21.4（21.1–25.6） | 18.5–30.5 | — | — |
   | `relUpdateMs` | **0.3**（0.3–0.4，JS-only；含一次强制布局读补测 **4.4**） | 0.3–0.4 | < 50 | ✅ 约 160× 余量（补测约 11×） |
   | `panFps` | **81.3**（81.2–81.5） | 87.6–88.5 | ≥ 55 | ✅ |
   | `panFps.avgFrameMs` | 12.3 | 11.3 | — | — |
   | `panFps.maxFrameMs` | 25.1–25.5 | 25.0–41.7 | — | 偶发单帧毛刺 |
   | `panFps.dropped` | 18–20 / 163–164（11–12%） | 6–10 / 176–178（3.4–5.7%） | — | 见结论 3 |

   - 两个会话的差值（render 16→18.4ms、pan 88→81fps）来自机器负载，不是代码变化；**控制方复跑时以相对判定线为准，
     不要以我的绝对值为基线**。
   - 200 节点渲染成本主要是 innerHTML 建立 + 首轮量高（单次 reflow），JS 逻辑不是瓶颈（`relUpdateMs` 0.3ms JS-only
     证明 200 卡的类切换几乎免费；含一次强制布局读的补测 4.4ms 仍远低于判定线）。
3. **平移是唯一有优化空间的一项**：120Hz 屏上静置 rAF 中位 8.3ms（≈120fps），平移时 81–88fps，说明瓶颈在
   「整个 200 卡 world 随 transform 重绘/合成」而不是 JS。手测（临时给 `#world` 加 `will-change:transform`，
   非页面默认）→ **99.5fps / avg 10.05ms / 掉帧 4/199**（单次），说明图层提升能吃掉约 12% 帧时间。
   P1 可选「`will-change` + 图层」或按 §11.14「只渲染可见 + 一层邻居」；两者都要再按 §11.14 的「只改 world transform」
   约束验证，不要引入每帧重排。
4. **主题 token**：独立页没有宿主，`--dsw-alias-*` 全部走 fallback，`theme()` 实测得到原型冻结值（表 C）。
   `--dsw-alias-bg-base` / `--dsw-alias-label-secondary` 两名已在 P0-2 取证；`bg-card` / `border` /
   `label-primary` / `label-danger` 沿用插件占位代码里的名字（`orchestrator/client.js`），**在宿主里是否真存在本 task 未复验**。
5. **低缩放与自适应高**：tier 切换（k<0.5）按原型行为**清高度缓存并重渲染**，实测卡片回到最小高
   （small tier 下实测 distinct = {124, 136}，即容器 124 / 叶子 136），选中与关系类在重渲染后保留；
   但每次跨阈值切换会多一次 ~20ms 量高重排，P1 需要防抖，防「滚轮抖动 → 反复重排」。

### 与冻结契约的对应关系

| 冻结契约（§11.2/11.3/11.5/11.6） | 基准页实现 | 实测证据 |
|---|---|---|
| 卡片宽 268 | `.node{width:268px}` | offsetWidth 全 268 |
| 叶子最小 136 / 容器最小 124 | `LEAF_H/CONT_H` 仅作下限，`.body` 实测高回填 | `cardHeights.leaf 136–144`、`container 147–162` |
| 水平 84 / 垂直 26 | `GAPX/GAPY` | 列 x 300/652/1004/1356；同列无重叠 |
| 圆角 12、卡片阴影、1px 边框 | 原型 CSS 原样 | 目视 + 同值 CSS |
| 六态 `:hover/:active/.is-disabled/.is-loading/.sel` | 原型 CSS 原样（`.sel` 由选中驱动） | disabled 8 / loading 10 / sel 1 |
| 关系类：up amber 实线 2px / down 3px double accent / sib violet dashed / dim 只压底与边 | 原型 CSS 原样 | sel1 / up2 / down16 / sib3 / dim178 |
| 下游双线（echo 平移 3.2px） | `.edge.echo` + `echo.on` | echoOn 25 |
| 状态点六态形状、徽章、metrics、动作行 | 原型 CSS 原样 | badges 68 / metric 598 |
| 折叠胶囊外挂 `right:-12px`、不裁切 | 原型 CSS 原样（`overflow:visible` + `.body` 裁剪） | 16 个胶囊完整可见 |
| 低缩放降级（隐藏意图/meta/metrics/进度，留标题+图标+状态字形+徽章色点） | `data-zoom-tier="small"` CSS | k=0.40 时卡片回到 136/124 |
| `data-node-id/kind/status/state/selected/rel` | 每卡输出 | `missing=[]` |
| 颜色只用 token | `--dsw-alias-*` 优先 + 原型变量 fallback | 表 C（无宿主 → fallback） |

**判定线（brief 指定，达标即可进 P1）：`renderMs < 300`、`panFps ≥ 55`、`relUpdateMs < 50`。本机三项分别为
18.4 / 81.3 / 0.3（JS-only；含一次强制布局读的补测 4.4ms），均达标。**

### 与冻结原型的已知偏差（P1 需补，2026-11-18 复审）

基准页复刻了冻结原型的尺寸/关系/六态/徽章/metrics/动作行/胶囊，但有 4 处 CSS/DOM 与 `orchestrator-ui.html`
v0.3.0 不一致（复审发现）。P0 不修（基准页只验证画布契约与性能），**P1 产品画布必须补齐**：

| # | 偏差 | 原型（冻结 v0.3.0） | 基准页现状 | P1 要求 |
| --- | --- | --- | --- | --- |
| 1 | `.metric.err` | `.metric.err{background:var(--red-soft);color:var(--red)}`（`orchestrator-ui.html:140`） | 缺该规则（只有 `.metric` / `.ok` / `.warn`） | 补 `.metric.err` 及错误指标的使用场景（失败/越界/门禁拒绝） |
| 2 | collabel 背景模糊 | `.collabel{…background:color-mix(… var(--bg-canvas) …); backdrop-filter:blur(4px)}`（`:107-108`） | 有 `color-mix` 背景，**缺 `backdrop-filter:blur(4px)`** | 补 `backdrop-filter`；变量名按宿主确证 token 对齐 |
| 3 | small tier 卡片内边距 | `#world[data-zoom-tier="small"] .node{padding:9px 11px}`（`:352`） | 缺该 padding 规则（只隐藏正文/指标/进度） | 低缩放恢复 `padding:9px 11px`，并按实测高重算（会影响 small tier 最小高） |
| 4 | 节点 `tabindex` | 卡片根 `role="button"` + `tabindex="0"`（`:788`） | 有 `role=button` / `aria-*`，**无 `tabindex`** | 卡片可聚焦（roving tabindex，§11.17 AX 契约），并回归键盘选中/树导航 |

### 待控制方填写的实测数值（表 B）

| 指标（`window.__orchPerf.state()` 字段） | 目标机实测 | 判定线 / 约束 |
|---|---|---|
| `renderMs` | ____ ms | < 300 |
| `firstPaintMs` | ____ ms（参考，非判定） | — |
| `relUpdateMs` | ____ ms | < 50 |
| `panFps.fps` | ____ | ≥ 55 |
| `panFps.avgFrameMs` / `maxFrameMs` | ____ / ____ ms | — |
| `panFps.dropped`（帧数 / 总帧） | ____ / ____ | — |
| `cardHeights.leaf.min / max` | ____ / ____ px | min ≥ 136 |
| `cardHeights.container.min / max` | ____ / ____ px | min ≥ 124 |
| `dataAttrs.missing` | ____ | `[]` |
| `themeTokens`（light / dark） | ____ | 与表 C 一致 |
| 复跑环境（机型 / Chrome / DPR / 屏 Hz / OS 负载） | ____ | — |

复跑命令：`await window.__orchPerf.run(200)` 连续 5 次，取中位；`theme('dark')` / `theme('light')` 各读一次 token。

### 主题 token 实测值（表 C，`getComputedStyle(document.documentElement)`）

| token | light（原型冻结值） | dark（原型冻结值） |
|---|---|---|
| `--text-3`（meta / 小字，对比度门槛 4.5:1） | `#6b7178` | `#9aa1a8` |
| `--amber`（文字，up 关系 / 过期点） | `#8a4f08` | `#f0b873` |
| `--amber-solid`（白字底） | `#a3630a` | `#8f5a12` |
| `--bg-canvas`（画布底） | `#fafaf8` | `#151619` |
| `--card`（卡片底） | `#ffffff` | `#1f2125` |

> 表 C 是**独立页 fallback 值**，不是宿主 token 的实测值；宿主里 `--dsw-alias-*` 存在时页面会自动改用宿主值
> （本页 CSS 的 alias 层已按此写）。P1 必须替换成宿主确证的 token 名后再测对比度。

### 已知简化（基准页的范围，不是产品画布）

1. **没有真实布局算法**：布局是原型 `computeLayout` 的移植（递归测量 + 父节点垂直居中 + 高度自适应 2 轮），
   不含拖动节点 offsets、整理布局、容器宽度变化（`ResizeObserver`）重排，也不含折叠后的重排。
2. **没有小地图 / 图例 / 菜单 / 搜索筛选 / 对话面板 / 项目卡 / 顶栏**：P0 只验证画布卡片契约与 200 节点性能，
   这些像素契约与交互留到 P1 按原型实现。
3. **折叠胶囊只渲染不交互**：胶囊样式与外挂位置按冻结契约渲染，但点击不折叠（否则渲染节点数与测量口径会变）。
4. **低缩放只做 CSS 降级 + 一次量高重排**：不做视口裁剪 / 虚拟滚动 / 只渲染可见 + 一层邻居。
5. **依赖边是固定稀疏规则生成**（41 条：阶段 1 消费数据库契约、阶段 2/3 消费接口契约），不是真实影响面计算，
   也没有「跨泳道多依赖」压力；边总数 480（父子 199×2 + 依赖 41×2，含 echo）。
6. **主题只有 dark / light**：无 auto 跟随、无 token 热更新；独立页没有宿主 `--dsw-alias-*`，全部走 fallback。
7. **计时/进度是 fixture 造数**：running 的 elapsed 不是真实计时、不每秒刷新；进度条按叶子完成率计算。
8. **平移只测变换**：每帧只改 `#world` 的 transform 与 `#zoomLabel` 文本（不重排），符合 §11.7「只改 world transform」
   的主体；不测拖节点、缩放锚定、小地图同步等交互成本。
9. **首屏不含真实字体加载 / 宿主注入**：独立页无这些开销；`renderMs` 也不含 fixture 生成。

### 后续动作（P1 直接可用的结论）

1. 产品画布沿用本页的 DOM/CSS 契约与稳定选择器（`.node[data-node-id]`、`.node [data-act]`、`.node [data-collapse]`、
   `.edge[data-child]`、`.edge[data-from]`），把颜色换成宿主确证的 `--dsw-alias-*`，再复跑一次表 B。
2. 平移优先做「图层提升（will-change）或视口裁剪」；如果做裁剪，保持「只改 world transform、节点不重排」的约束，
   并把「可见 + 一层邻居」的边界写进 e2e（§11.14）。
3. 低缩放 tier 切换的重渲染要防抖（本页单次 ~20ms 重排），并避免在平移/缩放手势中同步触发。
4. 高度自适应保留「2–3 轮收敛」上限；P1 若引入折叠，需要在折叠后重跑量高，否则 `.foot` 会被裁。
5. 200 节点是冻结页的能力上限、不是性能上限；>200 时按 §11.14 裁剪，不要引虚拟滚动库。

### 未验证项

1. **宿主内真实 token 注入后的渲染与对比度**：本页无宿主，`--dsw-alias-*` 全部 fallback；`bg-card`/`border`/
   `label-primary`/`label-danger` 四名是否真存在未复验。
2. **200 节点 + 真实交互的帧率**：拖节点、折叠展开、搜索筛选、小地图同步、面板开合同时进行时的布局/绘制成本未测。
3. **低缩放 tier 反复切换**：只验证单次切换后的最小高与选中保留，未验证连续抖动的重排成本与视觉抖动。
4. **跨机器数值**：只有一台 120Hz / DPR 2 的 Mac；低端机、60Hz、Windows 字体回退下的数值未知。
5. **掉帧归因**：只观测帧间隔，未做 performance profile（GC vs 光栅 vs 合成 vs 浏览器自身负载）。
6. **依赖边规模**：41 条依赖边 / 480 条 path；数百条依赖边时 SVG 边成本未测（P1 若用 canvas/批量 path 需另测）。
7. **`will-change` 优化**：只在 DevTools 里临时加过一次（99.5fps），未做成 P1 正式方案，也未验证长时间平移的显存占用。
8. **真实数据的文本长度分布**：fixture 的标题/意图是造数，超长中英混排、长单词换行对高度自适应的压力未覆盖。

### 验证记录

- 内联脚本 `node --check`：页面 2 个 `<script>`（头部主题初始化 + 主脚本）均通过。
- 网络：`grep -nE 'https?://|@import|src="'` 只命中 SVG 内部 `url(#arrow)`；`fetch/XHR/WebSocket` 均为 0，`file://` 打开无请求。
- Console：Chrome 全量重载后 capture 0 条（无 error / warning / 失败请求）。
- DOM 断言：200 卡、480 path、列 x 300/652/1004/1356、无重叠、`dataAttrs.missing=[]`、关系类合计 200。
- 视口截图人工核对：200 卡在 light / dark / 低缩放下视觉与原型一致（暗色下 hex 实测见 `themeTokens`）。

## P1 输入清单（按 spec §15.2「P1 画布与视图」）

> 依据 = 本文件实测结论；P1 计划必须逐条吸收，不能按 v0.3 的假设继续写。

### 视图与对话承载

- [ ] **画布 = `shell.overlay`**：注册 `shell.overlay`（id `orchestrator.canvas`、order 200、root 作用域、`children` 声明 session 作用域 chat）；根 `position:fixed;inset:0`、`data-surface="shell.overlay"`；**不注册 `conversation.view` 画布**（原「编排台」view tab 取消）→ 来源 U5。
- [ ] **入口/退出**：`sidebar.footer.action`（label「编排台」）开关覆盖层；「返回对话」按钮/关闭/`Esc` 退回原生会话；**不注册 `conversation.composer` chain**（覆盖层不需要隐藏/接管宿主 composer）→ 来源 U5。
- [ ] **悬浮面板原生 Chat**：选中节点 → `sessions.retain(SubagentAddress)` → `SessionProvider` → `renderFactorySlot('conversation.content', {variant:'embedded'})`；消息/输入/流式/工具卡片全部宿主渲染，**不自绘聊天 UI/composer/停止按钮** → 来源 U5。
- [ ] **单面板 + 收起/关闭语义**：单悬浮面板跟随选中；收起 hidden 保持 mounted（FAB 恢复）；关闭 release；选中不持久化（用户决定，刷新重选）→ 来源 U5 + spec §11.9。
- [ ] **详情 tab / 唯一审批面**：详情在悬浮面板「详情」tab；P1 先只读 + 审批动作占位（原型 `data-approval="placeholder"`），P2 接 `sys:plan-approval-v*` → 来源 spec §11.10。
- [ ] **E 退役**：删除/不启用 `sidebar.right.pane.tab` 的 `kind:'orchchat'` tab 与右栏 retain 选择逻辑；**绝不在 `conversation.view` 内渲染 `conversation.content`**（D2 递归阻断仍成立）→ 来源 D2 阻断 + U5。
- [ ] **覆盖层事件边界**：面板内滚轮/输入不被画布平移缩放吃掉（U5 卡片同款边界）；关闭覆盖层时 release 所有 retain → 来源 U5。
- [ ] **composer 收尾**：删除 P0 的 `:has()` CSS 兜底与 `window.__orchP0` 调试入口；label 改 locale 字典 → 来源 P0-2（chain 本身不再需要）。

### 执行与安全

- [ ] **sandbox pin**：创建节点会话后、首轮 READY 前后 `session.append('sandbox/mode',{mode:'workspace-write'})`；用「首轮 READY → 冷恢复 followup 投递真实任务」两段式；与 profile `defaultPreset` 对齐（不硬编码）；升级权限只能 orchestrator 侧显式审批 → 来源 P0-4。
- [ ] **capacity 分组**：`maxActiveSubagents` 从 `ctx.get('subagents').config.maxActiveSubagents.get()` 动态读，`maxWorkers = min(3, 容量 − 已用 − 余量)`；错误码分 `retry-later`（`ACTIVATION_LIMIT_REACHED`、`CONTINUATION_UNAVAILABLE`）与 `fatal`（`ACTIVATION_CLOSING`、`DRAINING`、`PERSISTENCE_UNAVAILABLE`）；`subagent/delivery-unavailable` 无法区分两者，只能限次重试 → 来源 P0-5。
- [ ] **token 口径**：`tokenMeter.measure(session)` 在 attempt 结束后、用创建/恢复时捕获的 Session 引用读整轮成本（`baseline.usage.totalTokens` 或 `totalTokens`，不是 `surfaceTokens`）；冷恢复后补量路径未验证 → 来源 P0-5。
- [ ] **code-review 前置修复**：rc.2 下 reviewer/verify 的嵌套 `request` 与 `SubagentActivationSpec` 不一致（静态推断起不来，fail-open 成 `provider-error`）；P1 若依赖 code-review，必须先按顶层 `prompt`/`parent` 修正 + 复验，再评估按 preset/origin 排除；节点会话保持 `origin:'subagent'` → 来源 P0-5。
- [ ] **baseline 纯 Node**：把 `baseline-probe.mjs` 的 `baseline/compare` 搬进 `src/host/evidence/`，保持「无 git 子进程」；P1 改只读 `git ls-files --cached --others --exclude-standard` 枚举、`realpath` 工作区边界检查、`attribution` 三分（node/foreign/unknown）；补 chmod/xattr/mtime、目录项 200 截断、worktree `.git` 文件形态、并发 worker 归属 → 来源 P0-6。
- [ ] **通道**：写面走 `connection.fetch`（`/api` 下、`requestBody` 限额、返回 WHATWG `Response`、异步 disposer），加 payload 级 session 归属校验；删除 `/orchestrator-p0/*` webServer 路由与 `orch_p0_probe` → 来源 P0-3。

### 画布性能与契约

- [ ] **DOM/CSS 契约**：沿用基准页的稳定选择器（`.node[data-node-id]`、`[data-act]`、`[data-collapse]`、`.edge[data-child]`、`.edge[data-from]`）与实测高度模型（叶子最小 136、容器最小 124，**不固定高**）；颜色换 `--dsw-alias-*` 真名后复跑表 B → 来源 P0-7。
- [ ] **性能建议**：平移优先 `will-change:transform` / 图层提升（手测 99.5fps）或视口裁剪（只渲染可见 + 一层邻居）；低缩放 tier 切换防抖（单次 ~20ms 量高重排）；200 节点不是性能上限 → 来源 P0-7 结论 3/5 与 §11.14。
- [ ] **补 4 处原型偏差**：`.metric.err`、collabel `backdrop-filter`、small tier `padding:9px 11px`、节点 `tabindex`（P1 回归覆盖）→ 来源 P0-7「与冻结原型的已知偏差」。
- [ ] **DX/AX 钩子**：`window.orchestratorUI` 0.3.0 契约（select/state/fixture/theme/measure）在 P1 实现；AX 红线（§11.17：roving tabindex、`role=tree/treeitem` 或 application、`aria-level/expanded`、边替代文本、aria-live）在 P1 画布补齐，不能留到 P6 → 来源 §11.17 + P0-7 偏差 4。

### 仍需先验证/决策

- [x] **跨进程冷恢复**（DSH 重启后直接 `session-chat`）——已验证（2026-11-18 02:26 完全重启后：`wasLive=false`、`coldRestore=true`、`turns 1→2`、回复 `AFTER-RESTART`）。
- [ ] **overlay z-index**：常规桌面窗口已验；窄窗抽屉（z 71）/drawer 遮罩（70）/dockkit float layer（60）是否压住覆盖层未验。
- [ ] **多实例内存/焦点**：3 实例同屏可用，但长时运行、composer 焦点、快捷键、streaming 并发刷新未观察；v1 单面板规避。
- [ ] **关层后会话策略**：v1 关闭覆盖层即 release；「关层后节点会话继续跑」需 P1 retain 策略决策。
- [ ] **宿主升级稳定性**：`shell.overlay` / `sidebar.footer.action` 在 rc.2 之外未验。
- [ ] `conversation.content` 递归保护是否在未来宿主版本放宽（当前 rc.2 实测阻断，不能作为 P1 前提）。
