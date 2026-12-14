# 会话名词解释插件 · 可行性调研

> 结论先行：**四个想法机制上都成立，但有两个硬约束必须先决策**——① 划词小条同一时刻只能有一个插件接管（官方「引用」已占位）；② AI 回答正文只能"划选"，没有内联装饰钩子，高亮要靠 CSS Custom Highlight 自己画。
>
> 调研对象：本机运行中的 DSH Desktop 0.2.2-rc.5（Electron 44.7 / Chromium 152），源码读自 `app.asar`；以及本仓库既有插件实现。

---

## 1 结论表

| # | 想法 | 可行性 | 官方机制 | 主要风险 |
|---|---|---|---|---|
| 1 | 划词弹「AI 名词解释」 | ✅ 机制存在，⚠️ 有归属冲突 | `uiConversation.interactions.register` + `conversation.chat.text-interaction`（keyed） | 同一 gesture 只认第一个 `open()` 的插件；`message-quotes` 默认接管全部有文字的选区 |
| 1b | 同一功能的零冲突入口 | ✅ | `contextmenu` 手势（划词后右键） | 多一步操作 |
| 2 | 选中词常驻高亮 + hover 看解释 | ⚠️ 可做但无官方钩子 | 无 assistant 内联装饰插槽；用 CSS Custom Highlight + `caretRangeFromPoint` | 宿主重渲染/分页卸载会使 `Range` 失效，需重建；本 app 内无先例 |
| 3 | 会话窗口悬浮解释列表 | ✅ | 头部按钮（`conversation.session.header.utilities`）+ 浮层（`shell.overlay`） | 浮层要自己定位、hover 关闭要有延迟 |
| 4 | 主会话调 subagent 解释 | ✅ 有 API，且不污染对话流 | `ctx.subagents.startActivation({ provider:'spawn', parent, delivery:'caller', outputSchema })` | 每个词一次子代理：延迟、并发槽（默认 8）、父会话追加 `subagent/catalog` 事件 |

---

## 2 机制证据

### 2.1 划词手势是官方扩展点

`dsh-client-ui-conversation/src/client/contract/text-interaction.ts:24-35` 定义了插件契约：

```ts
interface TextInteractionDefinition { id: string; onInteraction(req: TextInteractionRequest): void }
interface TextInteractionRequest { trigger: 'selection'|'contextmenu'; hasSelection: boolean;
  readText(): string|null; preventDefault(): void; sessionId: SessionId; open(): void }
interface TextInteractionSurface { trigger; dismiss(); readText(); clearSelection() }
```

派发在 `conversation/interaction-registry.ts:27-41`：

```ts
for (const definition of this.entries()) {
  … definition.onInteraction({ …gesture, sessionId, open: () => { state.opened = true } })
  if (state.opened) return definition.id      // ← 第一个 open() 的插件赢，其余不再调用
}
```

渲染位：`dsh-client-ui-chat/src/client/contract/slots.ts:431`

```ts
'conversation.chat.text-interaction': { kind: 'keyed'; scope: 'session'; owner: TextInteractionSurface }
```

宿主 `ChatView.tsx:286-291` 已经写好定位、跟随滚动、避让 composer，插件只画按钮（`left/top/maxWidth` 由宿主写）。

**现成先例**：`dsh-message-quotes/src/client/index.ts:35-49`（官方「引用」小条）—— 24 行搞定注册 + 一个按钮组件。

### 2.2 AI 回答正文确实可以划选（已验证）

`AssistantNodeView.tsx:55` 只在消息 **settled 且带 messageId** 时打开划词源：

```tsx
textInteractionSource={data.status === 'settled' && data.finalNode?.messageId !== undefined}
```

`MarkdownText` 落地为（读自 `dsh-web-frontend/dist/assets/index-*.js`，primitives 未单包发布）：

```js
<div className={…} data-text-interaction-source={d ? '' : undefined} …>
```

含义：**流式生成中的回答不能划词，settled 之后可以**；reasoning 正文同样可划（`ReasoningRow.tsx:79`，运行中关闭）。

### 2.3 「引用」占位是硬冲突

- `dsh-web-app/cordis.patch.yml:355-356` 默认挂载 `message-quotes`；
- 它的 handler 对任何有文字的 `selection` 都 `request.open()`（`:39-46`）；
- 注册顺序即 `apply` 顺序，我们的插件行由 profile patch `insert` **追加在末尾**（`composition-reference.md:9`），因此我们排在 `quote` **之后** → 左键划词永远轮不到我们。

可用破局手段（三选一，见 §3）：

| 手段 | 效果 | 代价 |
|---|---|---|
| 改用 `contextmenu` 手势 | 与 quote 完全共存，零侵入 | 用户要右键 |
| 注册 key `'quote'` 覆盖其渲染器，做成「引用 + 解释」双按钮 | 划词即弹，功能最完整 | `shadows-shipped-ui`（catalog 原话），需复刻官方 6 行启用判断，随上游升级可能失效 |
| 上游把 dispatch 改成"多 action 并列" | 最干净 | 不是本插件能决定的 |

> `slot-catalog.ts:654` 明确写着：`already taken: quote`。

### 2.4 高亮：没有官方内联钩子

- 全包扫描 `CSS.highlights` / `::highlight` → **0 命中**，本 app 从未用过 Highlight API；
- assistant 侧可用插槽只有整条替换（`conversation.chat.node`，`replaceRisk: shadows-shipped-ui`）、代码块层（`conversation.chat.markdown.fence`）、动作行（`conversation.chat.assistant-actions`）；
- keyed **inline** 装饰只有 `conversation.user.text.node`（用户气泡文本），assistant 无对应物。

可行走法：`CSS.highlights` 注册 `Range`（纯读，不碰宿主 DOM）→ hover 时用 `document.caretRangeFromPoint(x,y)` 反查是否落在某个 Range 内 → 自己渲染 tooltip。Chromium 152 支持该 API。

### 2.5 浮层 / 侧栏

| 位置 | 声明 | 说明 |
|---|---|---|
| `shell.overlay` | `ui-layout/src/client/index.ts:107`（root / list） | 整窗 `absolute; inset:0; z-index:20`，子元素 `pointer-events:auto`；`AppFrame.tsx:281` 渲染，无 owner props |
| `sidebar.right.pane.tab` + `.title` | `ui-sidebar-right` 契约 | 注册 `ctx.sidebarRightTabs.register(type)` 后，键控插槽按同一 kind 渲染正文与标题；`ui-sidebar-documentpreview/src/client/index.ts:83-124` 是活例 |
| `conversation.session.header.corner` | 单控件 | 适合放「术语表」开合按钮 |

### 2.6 subagent：可直接编程调用，且不进对话流

`dsh-subagent/src/index.ts:267`：

```ts
async startActivation(spec: SubagentActivationSpec): Promise<SubagentActivation>
```

`types.ts:29-66`（0.2.2-rc.5 为**扁平**字段）：

```ts
{ provider, label, name?, childId?, signal, delivery: 'parent'|'caller',
  cwd?, agentPreset?, prompt: ContentBlock[], parent: Agent, agentOptions?, outputSchema?, maxDepth? }
→ { childId, name, messageId?, result: Promise<SubagentResult>, dispose() }
```

- `parent` 必须是 `ctx.agents` 中同一实例（`:275-277` 否则 `UNAUTHORIZED`）；`ctx.agents.get(sessionId)` 直接返回 `Agent`（`dsh-agent/src/index.ts:580`）；
- `spawn` 后端支持结构化输出（`dsh-subagent-spawn-in-process/src/index.ts:42` `outputSchema: true`）；
- `delivery: 'caller'` 只把结果还给调用方，**不往父会话发完成通知**；服务与 provider 已在基础组合挂载（`dsh-base/cordis.patch.yml:363-378`）；
- 副作用：本地子代理仍会向父会话追加一条 `subagent/catalog` 事件（`dsh-subagent/README.md:133`）——不进对话流，但会进 session log 与子代理面板。

**仓库先例**：`code-review/src/host/reviewer.js:351-365` 已在用 `startActivation({ provider:'spawn', delivery:'caller', outputSchema, request:{ parent, prompt } })`。
⚠️ **版本漂移**：仓库这份代码用的是旧形状（`request: {...}` 包一层），而本机 0.2.2-rc.5 是扁平字段 + `prompt` 平铺（`dsh-tool-subagent/src/index.ts:326-333` 可对照）。照抄 code-review 会启动失败，必须对齐到扁平式。

### 2.7 Client → Host 通道

沿用本仓库既有做法（`ui-favorite-prompts`）：Host `ctx.effect(() => webServer.register({ kind:'exact', path, handler }))`；Client 同源 `fetch`。结果持久化用 `storageDomain` 的 `domain.table(name)`。

---

## 3 关键决策与 ADR

### ADR-1 触发入口（已定）

- **决策**：用 `contextmenu` 手势（划词后右键），不碰 selection 席位。
- **理由**：selection 手势已被官方「引用」独占，抢它有回归风险；右键是宿主已派发的第二种手势，零冲突。
- **何时推翻**：上游支持一次手势多个 action，或用户明确接受覆盖「引用」的 UI。

### ADR-2 解释引擎

- **决策**：默认 `subagents.startActivation`（spawn + `outputSchema` + `delivery:'caller'`），配置项 `engine: 'subagent' | 'llm'`。
- **理由**：满足"主会话派生 subagent"的语义，拿到结构化 JSON；单发 `ctx.llm.prepareCall` 快且便宜但没有工具、要自己解析 JSON。
- **何时推翻**：端到端延迟 > 8s 或成本不可接受时，切 `llm` 并压 prompt。

### ADR-3 高亮实现

- **决策**：CSS Custom Highlight（`CSS.highlights`）+ `caretRangeFromPoint` hover 命中；不改宿主 DOM。
- **理由**：唯一不触碰宿主 React 树的合法路径；`Range` 只读引用文本节点。
- **何时推翻**：若重建 Range 后仍频繁丢失（分页/虚拟化），退回"不内联高亮，仅列表 + 点击回跳"。

### ADR-4 列表入口（已定）

- **决策**：会话头部放「术语表」按钮（`conversation.session.header.utilities`，list / session），**hover 按钮弹出列表**；列表渲染在 `shell.overlay`。
- **理由**：`header.utilities` 自带 `inject: sessionId => props`，天然按会话取数；头部 `actions/lineage` 区域会裁剪溢出（契约原话 "overlays must portal"），所以浮层不能画在头部里，必须走整窗的 `shell.overlay`。`header.corner` 是 single 且已被右侧栏开关占用，不用。
- **何时推翻**：若 hover 发现遮挡回答干扰阅读，改点击展开 / 加 pin 状态。

**hover 浮层的落地要点**
1. 头部按钮注册时把自身的 `getBoundingClientRect()` 写进插件的 client store（`anchor` 字段）。
2. `shell.overlay` 里的列表组件读 `anchor`，用 `position: absolute` 贴到按钮下方右侧（`pointer-events: auto` 只给卡片本身）。
3. `mouseenter` 打开、`mouseleave` 延迟 200ms 关闭（给鼠标移入卡片的路径）；`click` 切换为"钉住"；`Escape` 关闭。
4. 会话切换时按 `sessionId` 清空 `anchor` 与列表，避免串词。

---

## 4 推荐架构

```
划词(右键) ──► Client: interactions.register(id:'term-explain')  ──► 小菜单「AI 名词解释」
                                                                        │
       采集 {sessionId, term, sentence, messageKey, ±N 条上下文}         ▼
                              POST /term-explain ───────────────► Host route
                                                                        │
                        ctx.agents.get(sessionId) ──► parent: Agent     │
                        ctx.subagents.startActivation({spawn, caller,   │
                          outputSchema: TermExplanation, prompt})       │
                                     │ await result.structured         │
                        storageDomain.table('terms').put(key)           │
                              ◄──────── { ok, item } ───────────────────┘
                              │
      Client store(keyed by sessionId)
        ├─► ① CSS Custom Highlight 高亮词 + hover tooltip
        └─► ② 会话头部「术语表」按钮（header.utilities）
              └ hover ──► shell.overlay 浮层列表（贴按钮下沿，click 钉住）
```

上下文由 Client 采集（它能看到 settled 消息全文与相邻行），Host 不必读 session log —— 也避免 `sessionQuery` 异步与已废弃的同步读 API。

---

## 5 MVP 切分与门禁

**V0.1（本次可交付）**
1. Host：`/term-explain` 路由 + parent 解析 + 超时/取消 + `structured` 校验 + storage 落盘；无 live agent 时回退 `llm`。
2. Client：`contextmenu` 手势 → 菜单 → loading → 结果写入 store。
3. Client：头部「术语表」按钮 + hover 浮层列表（术语 / 释义 / 点击定位消息）。
4. Client：高亮 + hover tooltip（feature flag 可关）。

**验收门禁**
- `pnpm build` 通过；`tsdown` 产物 `lib/index.js` 与 `lib/client.js` 均可被 `plugin_manager` 识别。
- 手动跑 3 个词：中文术语、英文缩写、代码块内标识符；刷新页面后列表与高亮恢复。
- 切换会话不串词；子代理失败/超时不破坏页面；`ESC` 关闭浮层。
- 证据留存：路由返回体、`structured` 样例、截图。

---

## 6 未验证项（附验证方法）

| 未验证 | 影响 | 验证方法 |
|---|---|---|
| 划词小条是否真的被 `quote` 独占 | 决定 V1 入口 | 在 settled 回答里划词，看是否只出现「引用」 |
| CSS Custom Highlight 在该渲染环境的表现 | 决定高亮方案 | 控制台注册一个 Range，截图对比 |
| 分页/虚拟化是否卸载行、导致 Range 失效 | 高亮稳定性 | 滚出视口再滚回，观察高亮是否丢失 |
| `shell.overlay` 的 `pointer-events` 实测 | 浮层能否点 | 注册一个空 div 点击测试 |

## 7 风险清单

1. **入口冲突**：抢占 selection 属"替换已发布 UI"，上游升级可能失效（catalog 已标 `shadows-shipped-ui`）。
2. **成本与延迟**：每个词一次子代理（继承父模型），并发槽默认 8；连续解释 5 个词会明显排队。
3. **会话日志膨胀**：每个词一条 `subagent/catalog`，不进对话流但进 log。
4. **流式回答不可划词**：只能对已 settled 的回答使用。
5. **版本漂移**：本仓库 `code-review` 的 `startActivation` 形状与本机 0.2.2-rc.5 不一致，新插件必须按扁平字段写，并 pin `0.2.2-rc.5`。
6. **自建路由无鉴权**：仅同源可信，不要绑定非回环地址。
