# U5：`shell.overlay` 全屏画布 + 节点卡片内原生 DSH Chat

> 日期：2026-11-18
> 分支：`feat/orchestrator-u5`（从 `1ba77ff` 切出，未动 `main`）
> 运行时：DSH **0.2.2-rc.2**（`/tmp/dsh-src/@deepseek-ai/` 解包源码；`dsh-client-ui-sidebar` 不在该解包目录，已从 `app.asar` 单包解出到同路径）
> 范围：只改 `orchestrator/client.js`（client 半边）与本文件；`orchestrator/index.js` **未改**（复用现有 P0 dev 路由 `/orchestrator-p0/create`）；E 方案（右栏「节点对话」宿主 Chat）代码保留。

## 0. 结论（三选一）

**U5 成立** —— 静态判定：`shell.overlay`（root 作用域）位于主对话 `conversation.content` factory 树之外，覆盖层里可以声明 session 作用域 child 并拿到 `SessionProvider`/`renderSlot` 注入，三张卡片各自 `sessions.retain(SubagentAddress)` 后可以各自渲染一份宿主 `conversation.content`（即 100% 原生 Chat：消息列表 + composer + streaming + markdown + 工具卡片都由宿主渲染），实现里没有任何单实例化限制。

**但「三份原生 Chat 同时可用」属于 GUI 动态行为，实现者无法看到 GUI，本文件只给出静态依据；用户复测 6 步（§5）是最终判定。** 若第 3 步（三卡片同时显示原生 Chat）失败，则本结论降级为「**部分成立（只能 1 个，多开失败）**」，并把 `window.__orchU5.errors` 与 console 里的 `recursive render` / `Session reference` 错误补进本文件。

判定依据（细节见 §2/§3）：

1. **注册层无阻碍**：`shell.overlay` 是 `{ kind:'list', scope:'root' }` 的 additive seat（`dsh-client-ui-layout/src/client/index.ts:107`，AppFrame 渲染见 `AppFrame.tsx:281,328`），新 `id` 与既有条目并列，不替换任何宿主 UI。
2. **注入层有保证**：root entry 只要 `children` 里出现非 root 作用域，渲染器就注入 `SessionProvider`；声明 children 即注入 `renderSlot`；`renderFactorySlot` 对所有 entry 都注入（`dsh-client-ui-renderer/src/client/scoped-slots.tsx:603,625,638`）。`SessionProvider` 用显式 `SessionReference` 覆盖子树 scope（`scopeAreaProvider` → `renderSessionArea`，同文件 `:552-573`；`dsh-client-ui-session/src/client/session-provider.tsx:9-15`），每个 Provider 各自一份 binding。
3. **不触发 P0 的递归保护**：P0-D2 阻断是「`conversation.view` 在 `conversation.content` factory 祖先链里，再渲染同 factory 抛 `recursive render of factory`」。覆盖层挂在 AppFrame 的 `shell.overlay` 层，React 树不是主对话 factory occurrence 的后代，`FactoryAncestryContext` 为空，因此卡片里渲染 `conversation.content` 合法；这正是右栏 E 方案成立的同一理由（`dsh-client-ui-subagent` 的 sidebar-chat 同款路径）。
4. **多份共存无框架级限制**：slot 的 `single` 指「一个 key 只允许一个 registration」，不是「只能渲染一次」；同一条 session 作用域 registration 可以被 N 个 `SlotOutlet` 用 N 个不同 `SessionProvider` binding 同时渲染，标准 kit 按 binding 缓存（`standardKit`/`standardProps` 的 WeakMap 以 binding 为键），不存在全局单例。E 方案 + 主对话本身已经是「同屏 2 个 `conversation.content` occurrence」（主对话 + 右栏节点对话）的存在性证明。

## 1. 实现（client 半边新增，E 不动）

三个注册（`orchestrator/client.js` 的 `apply`）：

| 注册 | slot | 字段 | 作用 |
| --- | --- | --- | --- |
| `orchestrator.u5.toggle` | `sidebar.footer.action`（list/root） | `{ id, order: 40 }` | 侧栏底部「编排台」按钮，开关覆盖层（rail 宽度只显示图标） |
| `orchestrator.u5.root` | `shell.overlay`（list/root） | `{ id, order: 200, children: { 'orchestrator.u5.chat': { kind:'single', scope:'session' } } }` | 全屏画布；`children` 声明是拿到 `SessionProvider`/`renderSlot` 的唯一前提 |
| `orchestrator.u5.chat` | `orchestrator.u5.chat`（session scope） | `{ name }` | 卡片内会话作用域 Chat：复用 E 的 `ConversationPanel`（同款 phase 计算 + `FixedChatView`）→ 宿主 `conversation.content` |

覆盖层结构：`data-orch-u5="root"`（`position:fixed; inset:0; z-index:1000`，背景 `--dsw-alias-bg-base`）→ 顶栏（标题 + `U5 instances: n / overlays m` + 重置视图/关闭）→ 视口（背景拖拽平移、滚轮缩放）→ world 层 → 3 张 `data-orch-u5="card"` 卡片（268px 宽、340px 高、标题「节点 A/B/C」）。

每张卡片：

1. 点「创建会话（探针）」→ `POST /orchestrator-p0/create`，header `x-orch-session` = 当前 on-screen 会话 id（`ctx.inject(['uiSession'])` → `ctx.uiSession.adapter.current.getSnapshot().key`，同 `dsh-client-ui-sidebar-right/src/client/index.ts:119` 用法）→ 拿 `data.sessionId`（只存内存）；
2. `sessions.retain({ parentSessionId, childSessionId, mode:'continuable' }, { source:'orchestratorU5' })`（签名见 `dsh-api-session-controller/src/client/sessions/service.ts:301`；reference 校验见 `dsh-client-ui-session/src/client/index.ts:353-361`）；
3. `SessionProvider session={reference}` 包住 `renderSlot('orchestrator.u5.chat', {})`；
4. 关卡片/关覆盖层 → effect cleanup `release()`；重开 → 同一 `childId` 重新 retain（历史由宿主 Session 恢复）。

兜底与诊断：

- 卡片级 `U5CardBoundary`（渲染异常只落在该卡片，显示「卡片渲染出错 + 重试渲染」）+ 覆盖层级 `U5OverlayBoundary`（可关闭，不白屏）。
- `window.__orchU5 = { open(), close(), state(), instances(), errors }`；`instances()` 只暴露 `childId` 前 6 位 prefix；不写 console、不落盘。左上角顶栏实时显示 `U5 instances: n / overlays m`。
- 交互边界：卡片内的滚轮/指针事件**不**被画布拦截（缩放/平移只在卡片外触发），避免「平移缩放画布」吃掉 Chat 的滚动与输入。

## 2. 注册与注入依据（rc.2 源码，file:line）

| 事实 | 证据 |
| --- | --- |
| `shell.overlay` 是 frame 级 additive 浮层，`kind:'list'`、`scope:'root'`、点击穿透由条目自己 opt-in | `dsh-client-ui-layout/src/client/index.ts:107`；`AppFrame.tsx:281,328`；`AppFrame.module.css:363-372`（`.overlayLayer{z-index:20;pointer-events:none}` + `> *{pointer-events:auto}`） |
| `sidebar.footer.action` 是 list/root，owner props 只有 `{ wide }` | `dsh-client-ui-sidebar/src/client/contract/slots.ts:75`；渲染处 `SidebarRoot.tsx:464`（`renderSlot('sidebar.footer.action', { wide })`）；注册写法参照 `dsh-client-ui-cordis/src/client/index.ts:86-87` |
| entry 声明 children → 注入 `renderSlot`；children 含非 root 作用域 → 注入 `SessionProvider`；`renderFactorySlot` 对所有 entry 注入 | `dsh-client-ui-renderer/src/client/scoped-slots.tsx:603`、`:625`、`:638`（`standardKit`） |
| `SessionProvider` 用显式 reference 覆盖子树 scope，只重挂该子树 | 同文件 `:552-573`（`scopeAreaProvider`）；`dsh-client-ui-session/src/client/session-provider.tsx:9-15`（`renderSessionArea`） |
| `SessionProvider.session` 必须是本 Controller generation 活跃的 `SessionReference` | `dsh-client-ui-session/src/client/index.ts:353-361`（`bindingSource`，不合法直接抛 `Session reference is not active in this Controller`） |
| `sessions.retain(target, options)` 的 target 走 `resolveTarget`（`SubagentAddress` 才能解析刚建、未进 client 列表的子会话） | `dsh-api-session-controller/src/client/sessions/service.ts:301-314` |
| 宿主 Chat 三件套的可复用写法（`FixedChatConversationView` + `ConversationSlotPanel` 的 phase 计算） | `dsh-client-ui-subagent/src/client/sidebar-chat/index.tsx:121-143` |
| 普通插件启停会同步给已打开的 Web 页面（client HMR），代码重建才会重载 bundle；因此本次 client 变更**至少需要用户刷新一次**页面（HMR 是否已自动应用未验证） | `dsh-client-hmr/README.zh.md`「普通插件的启停无需刷新页面或重启 Host 即可生效 / 代码重建会替换受影响插件」 |

## 3. 与 E 方案的关系（为什么 U5 是并列新增）

| | E（P0，保留） | U5（本 spike） |
| --- | --- | --- |
| 画布位置 | `conversation.view`（在 `conversation.content` factory 树内） | `shell.overlay`（root scope，factory 树外） |
| Chat 位置 | 右侧栏 tab（`sidebar.right.pane.tab`，`kind:'orchchat'`） | 覆盖层内每张节点卡片 |
| 同时原生 Chat 数 | 主对话 + 1 个右栏节点对话 | 主对话 + 最多 3 个卡片（关键判定） |
| 递归保护 | 依赖「右栏不在 factory 祖先链」 | 依赖「覆盖层不在 factory 祖先链」 |

E 的注册、`OrchestratorView`、`window.__orchP0` 都未改动；U5 只新增常量和注册，`ConversationPanel` 被 U5 复用（同一个函数）。

## 4. 实现者实际执行的静态验证（可复跑）

```bash
node --check orchestrator/client.js      # OK
node --check orchestrator/index.js       # OK（未改，回归）
node --test orchestrator/test/*.test.js  # 15 pass / 0 fail
```

1. **语法/结构**：`node --check orchestrator/client.js` 通过。
2. **apply 冒烟（Node stub，临时脚本，不入库）**：用最小 `React`/`ctx`/`slots` stub 加载 `client.js` 并跑 `apply`，注册序列 =
   `sidebar.right.pane.tab`, `orchestrator.chat.conversation`, `conversation.view`, `sidebar.footer.action`, `shell.overlay`, `orchestrator.u5.chat`；
   overlay 的 options = `{"name":"shell.overlay","id":"orchestrator.u5.root","order":200,"children":{"orchestrator.u5.chat":{"kind":"single","scope":"session"}}}`；
   `window.__orchU5.open()/close()/state()/instances()/errors` 形状可读、`overlays` 计数随开关变化。
3. **host fiber 重载**：`plugin_manager set_plugin include:orchestrator false → true`，两次都返回
   `{"changed":true,"application":"applied","warnings":[]}`；重载后工具 schema 被重新推送（`orch_p0_probe` 的 parameters 在会话内更新），证明 host 半边真的重载了。
4. **探针仍可用**：重载后 `orch_p0_probe { probe:'channel-dispatch' }` → `{"ok":true,"status":200,"via":"connection.fetch"}`。
5. **dev 路由仍可用**：`curl -X POST http://127.0.0.1:61309/orchestrator-p0/create -H "x-orch-session: <本会话 id>"` → **HTTP 200，`{"ok":true,"data":{"sessionId":"…"}}`**（会话 id 不记录）。
6. **未做页面目视**：本实现者没有 DSH GUI 的浏览器上下文（受控 Chrome 实例里没有该页面），且按约束不代刷页面；因此「刷新后侧栏按钮出现 / 覆盖层出现 / 三份原生 Chat / 发送 / 平移缩放 / 关开恢复」全部留给用户复测（§5）。
   另尝试用宿主自带 client inspect 在线确认注册是否已进页面（`cordis_inspect_query` platform=client provider=Slots/Theme/Service）→ 三次都返回 `timed out after 10000ms`（没有有效页面响应），无法在线确认；这也意味着「注册出现」只能由用户刷新后确认。

## 5. 用户复测（6 步，最终判定依据）

> 前置：确认页面已刷新（client 变更要重新加载 bundle；若 client HMR 自动应用但看不到按钮，也请手动刷新一次）。
> 诊断随时可读：浏览器 console 里 `window.__orchU5.state()` / `window.__orchU5.instances()` / `window.__orchU5.errors`（只含前 6 位会话 prefix，不含完整 id）。

1. **入口与覆盖层**：左侧栏底部（展开状态、齿轮/设置上方）出现「编排台」按钮 → 点击出现全屏画布（顶栏左侧有 `U5 instances: 0 / overlays 1`，右上「关闭」）→ 点「关闭」或按 **Esc** 覆盖层消失，工作区恢复。
2. **卡片 A 单开**：打开覆盖层 → 卡片 A 点「创建会话（探针）」（宿主等首轮，最长约 90s）→ 卡片内出现**原生 Chat**（消息列表 + 原生输入框，而不是占位/错误）；顶栏 `instances` 变 `1`。
3. **三卡同时（关键判定）**：卡片 B、C 各点「创建会话（探针）」→ 三张卡片**同时**显示三份原生 Chat，顶栏 `U5 instances: 3 / overlays 1`，`__orchU5.instances()` 三条 `chatMounted: true`、`error: null`，console 无 `recursive render` / `Session reference` 报错。
4. **发送互不影响**：在卡片 A 的原生输入框发一句话 → A 内出现回复；B/C 的消息与输入不受影响（可再在 B 发一句验证）。
5. **平移/缩放不吃事件**：在卡片外空白处拖拽 → 画布平移；卡片外滚轮 → 画布缩放（0.4~2）；卡片**内**滚轮 → 该卡片的 Chat 列表滚动；卡片输入框可正常聚焦输入、发送按钮可用。
6. **关开恢复**：关闭覆盖层再打开（或点卡片右上 `✕` 关闭会话后再创建）→ 卡片重新 `retain`，历史与原生 Chat 恢复；`__orchU5.errors` 为空或只含预期内的瞬时错误。

判定：第 3 步三份同屏成功 = **U5 成立**；只有 1 个能渲染 = **部分成立**；全部/多数卡片出现 `recursive render of factory 'conversation.content'` 或 `Session reference is not active in this Controller` = **不成立**（请把 `__orchU5.errors` 与 console 原文回传）。

## 6. 未知点 / 风险（未验证项）

1. **GUI 动态行为未验证**：三份 `conversation.content` 同屏时的 composer 焦点、快捷键、滚动容器、streaming 刷新是否互相干扰，只能由用户复测确认（框架层无单例是静态结论，不等于实测通过）。
2. **创建成本与时长**：每次「创建会话（探针）」都会真的建 continuable 子会话并跑完首轮（dev 路由等待首轮，client 超时 150s；宿主侧首轮上限 90s）。三卡全建 = 3 次模型调用 + 3 个留在会话列表的子会话（rc.2 无删除 API）。
3. **容量**：`maxActiveSubagents=20`（P0-5 实测，整棵 subagent tree 共享），3 个节点 + 主/子会话不会触顶；但同一棵树下其它会话占满时不保证创建成功（错误会显示在卡片内并进 `__orchU5.errors`）。
4. **层叠边界**：`shell.overlay` 层是 `z-index:20`（`AppFrame.module.css:363-368`）。常规桌面宽度下它盖住 sidebar/main/rightbar；但 **窄窗抽屉模式**的侧栏（`z-index:71`）与抽屉遮罩（70）、以及右侧 dockkit 浮动面板（float layer 60）在 frame 层叠上下文里可能压住覆盖层。U5 复测请用常规桌面窗口；若要 P1 产品化，需要在宿主侧给覆盖层更高的 seat 或让画布走 `root`/独立 window（属于 P1 决策，本 spike 不改宿主）。
5. **关闭覆盖层 = 卡片 unmount**：关层会 `release()` 所有 reference（符合 brief）；重开是重新 `retain` + 重新读历史，不是保留 DOM。若用户希望「关层后节点会话继续跑」，那是 P1 的 retain 策略（不是本 spike）。
6. **子会话 id 生命周期**：`childId` 只在页面内存里；页面刷新后卡片回到「未创建」（E 方案的选择 store 也一样）。P1 需要持久化与「恢复已有节点」入口。
7. **retain 失败形态**：若 host 刚建的子会话在 client 侧尚未可解析，`sessions.retain` 会抛错并显示在卡片内（`__orchU5.errors` 有 `retain` 记录）；重试按钮会释放并重新创建。P0 的 E 方案已验证过 `SubagentAddress` 路径，U5 沿用同一调用。
