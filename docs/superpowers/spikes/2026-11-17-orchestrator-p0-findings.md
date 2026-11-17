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

5. 离线 harness（`/tmp/orch-check.mjs`，`vm` 里起假 `window.__ModuleLoader__` + 假 `ctx.slots`，不写入仓库）跑通 client 模块：`inject`/`register` 收到的字段与下文 P0-2 完全一致，视图 mount 后 chain 注册、unmount 后注销、`window.__orchP0.composerOwned()` 正确翻转。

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
  - `conversation.composer`（`chain`，`scope: session`）：`{ name: 'conversation.composer', priority: -100, select: () => ({ owner: 'orchestrator' }) }`，组件 `ComposerTakeover`（`return null`）。**没有 `key`/`id`**：chain 条目既不是 keyed 也不是 list cell。
  - 全幅不是靠 `height:100%` 单独达成的：视图根节点带 `data-conversation-composer-overlay` 属性，conversation 的 CSS 才会把 `.viewArea` 变成 `flex:1 1 0; min-height:0; overflow:hidden`、把 `.composerSeat` 变成 `position:absolute; bottom:0` 的 overlay。缺这个属性时视图只占内容高度的一部分（trajectory 视图同款约定）。
  - chain 条目**在编排台视图 mount 时注册、unmount 时注销**（`client.js:78-99`）：因为 `ComposerChainProps` 只看 Session（`sessionId/session/pendingInteraction`），chain 选举不感知当前 View；常驻注册会把所有 tab（含「对话」）的 composer 都隐藏，第 3 条验证项必然失败。
- 调试入口 `window.__orchP0 = { version: '0.0.0-p0', view: 'orchestrator', pluginId: '@liyuera/dsh-orchestrator', composerOwned: () => bool }`，后续 task 的探针挂这里。

### 证据（rc.2 源码，`/tmp/dsh-src/@deepseek-ai/`）

- 视图 slot 与 chain slot 声明：`dsh-client-ui-conversation/src/client/contract/slots.ts:285`（`'conversation.view': { kind: 'list'; scope: 'session' }`）、`:290`（`'conversation.composer': { kind: 'chain'; scope: 'session' }`）；`conversation.content` 工厂的 children 同形：`:365-388`。
- chain 的 owner 只有 Session 三个字段：`slots.ts:652-659`。
- chain 注册字段与选举语义：`dsh-client-ui-renderer/src/client/registry.ts:84-100`（合法字段 `name/children/store/inject/key/id/order/label/select/priority/locale/registrant`，`select` 注释为「Chain-slot routing selector (pure; the core validates presence for chain targets)」、`priority` 为「Chain-slot explicit ordering override (ascending)」）；`dsh-client-ui-renderer/src/client/scoped-slots.tsx:1451-1479`（按 priority 遍历，`select` 返回非 null 的第一个条目当选，`matched` 作为 prop 传给当选组件）；`:1513-1531`（`overlay:true` 时 fallback 包在 `display: elected===null?'contents':'none'` 的锚点里）。
- 真实 chain 注册样板（唯一现存的 `conversation.composer` 占用者）：`dsh-client-ui-subagent/src/client/index.ts:108-116`（`{ name, priority: -10, locale, select }` + 只读 composer 组件）；当选组件用 `matched`：`dsh-client-ui-subagent/src/client/SubagentReadOnlyComposer.tsx:10-12`。
- 真实 view 注册样板：`dsh-client-ui-trajectory/src/client/index.ts:80-87`（`{ name, id, order, locale, label, children, inject }`）。
- 全幅 / composer overlay 的 CSS 约定：`dsh-client-ui-conversation/src/client/skeleton/ConversationRoot.module.css:554-568`（`.scrollBody:has([data-conversation-composer-overlay])` → 自身变成不滚动的相对容器）、`:570-574`（`> conversation.session > .viewArea { flex: 1 1 0; min-height:0; overflow:hidden }`）、`:576-589`（`.composerSeat` 变 absolute overlay）；trajectory 视图同款：`dsh-client-ui-trajectory/src/client/TrajectoryView.tsx:545` + `views.module.css:1-18`。
- 视图按活跃 tab 挂载/卸载（explains mount-scoped chain）：`dsh-client-ui-conversation/src/client/skeleton/DefaultConversationViews.tsx:32-42`（`renderSlot('conversation.view', …, { only: viewId })`）。
- chain 在内容区的调用点（`overlay: true`，fallback 为原生 composer stack）：`dsh-client-ui-conversation/src/client/skeleton/ConversationContent.tsx:174-178`。
- 本仓库实现：`orchestrator/client.js:31`（`CanvasP0`）、`:45`（`ComposerTakeover` 返回 null）、`:57-72`（`OrchestratorView`，根节点 `data-conversation-composer-overlay` 在 `:65`）、`:78-81`（chain 注册字段）、`:85-99`（mount 引用计数 claim/release）、`:101-107`（view 注册字段）、`:109-115`（`window.__orchP0`）。

### 与 brief 的差异

1. **chain 注册没有 `key`，改成 `select` + `priority`**：brief 的 `{ name: 'conversation.composer', key: ID }` 在 rc.2 下不是合法 chain 注册——chain 在 register 时校验 `select` 存在（`registry.ts:93-95`、`scoped-slots.tsx:1461-1462`），`key` 是 keyed slot 的字段（本仓库 `bug-workflow/client.js:6413-6416` 的 `sidebar.right.pane.tab` 就是 keyed）。没有 `select` 的 chain 条目注册即失败。
2. **接管体不是「注册字段为空、渲染返回 null」的自由 overlay**：chain 的当选者就是一个渲染进 overlay 位置的组件，收到 `matched`；它返回 null 时 overlay fallback 被隐藏，于是 composer 不可见。`ComposerTakeover` 因此是 `function ComposerTakeover() { return null }`，并靠 `select` 当选。
3. **接管不再常驻注册**：brief 在 `apply` 里静态注册 chain。但 chain 的 owner 只有 Session（`slots.ts:652-659`），静态注册会连「对话」tab 的 composer 一起隐藏，与 brief Step 6 第 3 条验证项冲突。改为编排台视图 mount/unmount 时注册/注销（引用计数，主对话 + 可能的内嵌对话各一份），既满足「编排台里接管 composer」也满足「切回对话恢复」。
4. **视图根节点加 `data-conversation-composer-overlay`**：brief 只写了 `position:relative; width/height:100%`。rc.2 里没有这个属性 `.viewArea` 是 `flex:1 0 auto; min-height:auto`（`ConversationRoot.module.css:508-512`），视图不会拿到确定高度，`inset:0` 的画布可能塌成 0 高；带上属性后才走到 `:570-589` 的全幅 + overlay 分支。这是 trajectory 视图的同款写法。
5. **label 仍是硬编码中文**（`() => '编排台'`，brief 原样）：P0 可接受，正式化时应走 locale 字典。
6. **颜色**：画布背景/前景用 `var(--dsw-alias-bg-canvas, #fafaf8)` / `var(--dsw-alias-text-2, #5f6368)`，hex 只是 fallback（brief 允许的 P0 占位）。
7. **未提前实现 Task 2+**：没有探针工具、没有 dev 路由、没有 `orchestrator.panel` 的实际使用方（只声明了 slot）。

### 后续动作

- 宿主重载后按 Step 6 验证三项，截图存 `orchestrator/.tmp/p0-view-*.png`（该目录已被 `.gitignore` 忽略）。
- 若 composerSeat 在接管态仍留下可点击的空壳或渐隐带，Task 2 再决定是否给接管体一个显式高度 0 / pointer-events:none 的占位。
- Task 3 起用 `renderSlot('orchestrator.panel', …)`（视图已声明该 child，渲染器会注入 `renderSlot` + `SessionProvider`）。
- P1 正式画布替换 `CanvasP0`，并把硬编码 label 换成 locale 字典。

### 未验证项（需宿主重载，全部未验收）

1. **全幅**：打开任意会话 → 顶栏出现「编排台」tab → 点击后内容区被画布占位铺满（不是半屏、`scrollBody` 不出现滚动条）。验收点：`[data-orch-p0="canvas"]` 的 bounding box 应覆盖内容区（约等于 `[data-conversation-region="chat"]` 的区域），`[data-conversation-scroll]` 无滚动条。
2. **composer 被接管**：编排台 tab 激活时宿主原生 composer 不可见且不占位。验收点：`[data-slot="conversation.composer"]` 内 fallback 锚点（`[data-chain-overlay-fallback="conversation.composer"]`）`display:none`，`.composerSeat` 高度为 0；`window.__orchP0.composerOwned() === true`。
3. **切回「对话」恢复**：切回「对话」tab 后 composer 恢复原样、视图回到 transcript。验收点：`window.__orchP0.composerOwned() === false`，fallback 锚点回到 `display:contents`。
4. （附带）console 无插件报错：client 模块加载错误、`select` 校验错误、`conversation.composer` 注册错误。
5. （附带）切换瞬间是否有 composer 闪动：layout effect 用于规避，但未目视验证。
