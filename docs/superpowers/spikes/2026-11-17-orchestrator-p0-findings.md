# 编排台 P0 Spike Findings（2026-11-17）

> 环境：DeepSeek Harness Desktop，profile `desktop`，浏览器侧 GUI `http://127.0.0.1:49277`。
> 运行时版本：`dsh --version` = **0.2.2-rc.2**（brief 写的是 0.2.2-rc.1；本机解包源码 `/tmp/dsh-src/@deepseek-ai/` 也是 rc.2，本文件所有代码依据均按 rc.2 取证）。
> 插件：`@liyuera/dsh-orchestrator` `0.0.0-p0`，仓库 `feat/orchestrator-p0` 分支。
> 每节按「结论 / 证据 / 与 brief 的差异 / 后续动作 / 未验证项」记录；**未验证项不得当作已验证**。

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

- **待宿主重载后验证**。本 task 只交付注册代码、安装与静态证据；三条目视结论（全幅无滚动条 / 宿主 composer 不可见且不占位 / 切回「对话」tab 恢复 composer）都还没有 live 证据。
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

1. **chain 注册没有 `key`，改成 `select` + `priority`**：brief 的 `{ name: 'conversation.composer', key: ID }` 在 rc.2 下不是合法 chain 注册——chain 在 register 时校验 `select` 存在（`registry.ts:93-95`、`scoped-slots.tsx:1461-1462`），`key` 是 keyed slot 的字段（本仓库 `bug-workflow/client.js:6413-6416` 的 `sidebar.right.pane.tab` 就是 keyed）。没有 `select` 的 chain 条目注册即失败。
2. **接管体不是「注册字段为空、渲染返回 null」的自由 overlay**：chain 的当选者就是一个渲染进 overlay 位置的组件，收到 `matched`；它返回 null 时 overlay fallback 被隐藏，于是 composer 不可见。`ComposerTakeover` 因此是 `function ComposerTakeover() { return null }`，并靠 `select` 当选。
3. **接管不再常驻注册**：brief 在 `apply` 里静态注册 chain。但 chain 的 owner 只有 Session（`slots.ts:652-659`），静态注册会连同一会话「对话」tab 的 composer 一起隐藏，与 brief Step 6 第 3 条验证项冲突。改为编排台视图 mount/unmount 时注册/注销（注册的 `conversation.view` 只会在主对话里渲染——内嵌会话用固定 `views`，`sidebar-chat/index.tsx:130-144`——所以同一时刻只有一份 view 挂载，引用计数是防御性写法）。
4. **chain 必须按 Session 路由（跨会话边界，评审后修复）**：chain 是「当前 Session 的 composer」的 chain，owner 带 `sessionId`；`select` 若无条件返回非 null，编排台视图挂载期间会把**同一个页面上其它 Session 的 composer** 一起抢掉（例如侧栏子会话的只读 composer、或另一个 Session 的 composer 出口）。这是 `ConversationContent`（`ConversationContent.tsx:174-178`）里按 Session 渲染的唯一 chain 出口，不区分 View 也不区分页面上的哪个会话。修复：`activeSessions` 记录正在显示编排台的 Session，`select(owner)` 仅当 `owner.sessionId` 命中时返回 `{ owner: 'orchestrator' }`，否则返回 null（decline）；因此「编排台开着 + 打开侧栏子会话」时子会话的 composer 不受影响。**已知限制**：`select` 语义上是「纯函数」，这里读取的是本插件自己的 mount 注册表（只读、无副作用）；视图 Session 变化时靠 layout effect 的 cleanup/re-claim 触发 chain 重注册，保证选举结果与当前挂载 Session 一致。
5. **视图根节点加 `data-conversation-composer-overlay`**：brief 只写了 `position:relative; width/height:100%`。rc.2 里没有这个属性 `.viewArea` 是 `flex:1 0 auto; min-height:auto`（`ConversationRoot.module.css:508-512`），视图不会拿到确定高度，`inset:0` 的画布可能塌成 0 高；带上属性后才走到 `:570-589` 的全幅 + overlay 分支。这是 trajectory 视图的同款写法。
6. **label 仍是硬编码中文**（`() => '编排台'`，brief 原样）：P0 可接受，正式化时应走 locale 字典。
7. **颜色用真实 token**（评审后修复）：画布背景 `var(--dsw-alias-bg-base, #ffffff)`、文字 `var(--dsw-alias-label-secondary, #5f6368)`，hex 只是 fallback；`--dsw-alias-bg-base` / `--dsw-alias-label-secondary` 都有亮/暗两套值（`dsh-client-ui-theme/src/styles/design-platform.css:177/329`、`:260/412`），暗色主题下不会出现 `#fafaf8` 亮底。
8. **未提前实现 Task 2+**：没有探针工具、没有 dev 路由、没有 `orchestrator.panel` 的实际使用方（只声明了 slot）；host 半边 `index.js` 的注释也已对齐 Task 1 的实际情况（只做装配 + 一行日志）。

### 后续动作

- 宿主重载后按 Step 6 验证三项，截图存 `orchestrator/.tmp/p0-view-*.png`（该目录已被 `.gitignore` 忽略）；同时验证跨会话边界（见未验证项 4/5）。
- 若 composerSeat 在接管态仍留下可点击的空壳或渐隐带，Task 2 再决定是否给接管体一个显式高度 0 / pointer-events:none 的占位。
- Task 3 起用 `renderSlot('orchestrator.panel', …)`（视图已声明该 child，渲染器会注入 `renderSlot` + `SessionProvider`）。
- P1 正式画布替换 `CanvasP0`，并把硬编码 label 换成 locale 字典；`activeSessions` + `selectComposer` 的 Session 路由必须保留（不要退回无条件 `select`）。

### 未验证项（需宿主重载，全部未验收）

1. **全幅**：打开任意会话 → 顶栏出现「编排台」tab → 点击后内容区被画布占位铺满（不是半屏、`scrollBody` 不出现滚动条）。验收点：`[data-orch-p0="canvas"]` 的 bounding box 应覆盖内容区（约等于 `[data-conversation-region="chat"]` 的区域），`[data-conversation-scroll]` 无滚动条。
2. **composer 被接管**：编排台 tab 激活时宿主原生 composer 不可见且不占位。验收点：`[data-slot="conversation.composer"]` 内 fallback 锚点（`[data-chain-overlay-fallback="conversation.composer"]`）`display:none`，`.composerSeat` 高度为 0；`window.__orchP0.composerOwned() === true`。
3. **切回「对话」恢复**：切回「对话」tab 后 composer 恢复原样、视图回到 transcript。验收点：`window.__orchP0.composerOwned() === false`，fallback 锚点回到 `display:contents`。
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
- **冷恢复状态：机制已验证（进程内）/ 跨进程待控制方验证**。裸 `agents.resume({resumeSessionId})` 对**已释放**的 continuable 子会话能成功返回 `AgentHandle {agent, dispose}`（agent id 匹配），但这**不是推荐路径**：session-controller 对 subagent-owned session 直接抛 `ApiSessionSubagentOwnership`，官方冷路径是 `subagents.sendMessage → manager.restoreTarget()`。实测裸 resume + 立即 dispose 之后会话**仍可继续冷恢复**（第三轮 followup 成功，`turns 2→3`），未发现 `session/end-seed` 残留破坏续用。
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

- **跨进程冷 resume（控制方重启后）**：重启 DeepSeek Harness → 重新打开包含该子会话创建祖先链 root 的会话（子会话 id 见 `orchestrator/.tmp/p0-session-id.txt`）→ 不要先调 `session-resume` 的裸 resume，直接 `orch_p0_probe {probe:'session-chat', sessionId:<id>}`，期望 `ok:true` 且 `turns+1`。
  已知前置条件：持久化日志可读；子树 root 在重启后已 live；`maxActiveSubagents` 容量未满。
  若失败，预期错误码为 `subagent/not-resumable` / `subagent/delivery-unavailable` / `UNAUTHORIZED`（创建祖先 catalog 缺失或 root 不 live）→ 那时才考虑 D1 退路 b「每次 attempt 新会话 + 对话只读回看」。
- Task 3 直接用 `session-create` 返回的 `data.sessionId`。

### 未验证项

1. **宿主重启后的跨进程冷 resume**（本任务不允许重启，未验证）。
2. `maxActiveSubagents` 容量满时 restore 的行为（`delivery-unavailable`）。
3. 并发 followup / 轮次进行中 resume 的锁行为。
4. 桌面 UI 侧栏/子会话面板里该节点会话的实际呈现（只取证了 durable 列表命中）。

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
