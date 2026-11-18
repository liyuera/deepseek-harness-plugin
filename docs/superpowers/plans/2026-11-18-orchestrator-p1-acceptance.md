# 编排台 P1 人工验收清单

> 版本：P1（v0.5.0 节点契约/画布增量）· 分支：当前特性分支 · 参考设计：`docs/superpowers/specs/2026-11-17-orchestrator-design.md` v0.5.0 · 原型与截图：`docs/superpowers/mocks/orchestrator-ui.html`、`shot-orchestrator-v05-*.jpg`（v0.4/v0.3 截图仍用于覆盖层/面板/几何冻结面）
> 自动化已绿：`cd orchestrator && npm test`（188/188）。本清单只列**必须在真机 GUI 上人工看/点/听**的项。

## 0. 前置（先做，再做下面所有项）

- [ ] **0.1 安装/确认已安装**（若已装过，下面命令是幂等的）：

      ```sh
      dsh plugin --profile desktop add link:/Users/liyu/Documents/www/DeepSeek/deepseek-harness/deepseek-harness-plugin/orchestrator
      ```

      预期：profile `package.json` 的 dependencies 里有 `@liyuera/dsh-orchestrator: link:.../orchestrator`，`dsh.profile.bundles` 里有 `@liyuera/dsh-orchestrator`；重复执行不报错、不重复插入。

- [ ] **0.2 重启 DSH**（**必须**）：P1 收尾删了 host 的 `orch_p0_probe` 工具与 `/orchestrator-p0/*` 路由，host 半边只在应用启动时装配；不重启则旧工具/路由仍在。
- [ ] **0.3 打开一个工作区会话并刷新 GUI**：client 半边改动需 Cmd+R（刷新）后才换到新 bundle。驱动会话的 cwd 应是 `/Users/liyu/Documents/www/DeepSeek/deepseek-harness/deepseek-harness-plugin`。
- [ ] **0.4 数据准备**：本机 storage domain 已保留 demo 数据——项目「编排台 P1 验收 Demo」（`proj-mwlngu5d-1`，3 个节点，cwd=本仓库根）。不要删除；需要更多节点/边时让 agent 用 `orch_project` / `orch_node` 建。200 节点性能项见 §17（需临时开调试开关）。
- [ ] **0.5 浏览器缩放/窗口**：先按 100% 窗口宽度 ≥1280 验收；§18 再单独验窄窗。

> 标记说明：**刷新** = Cmd+R 或设置页刷新；**重启** = 退出 DSH 应用重开。

## 1. 入口与承载面

- [ ] **1.1** 左栏面板列表出现「编排台」行（order 在「自动化任务」之后），图标正常、无重复行。*（刷新）*
- [ ] **1.2** 点「编排台」→ 中间主区域切到画布，**不覆盖左侧栏和顶栏**；根元素 `data-surface="main.panel"`、`data-orch-surface="main.panel"`。*（刷新）*
- [ ] **1.3** 左栏再次点其它面板/会话、或主面板工具栏「返回对话」→ 回到原生会话；`Esc` 在面板收起到 FAB 后再按 → 也回原生会话。*（刷新）*
- [ ] **1.4** 回归：原生会话的顶栏 view tabs（对话/轨迹/统计）保持宿主原样，编排台**没有**占 view tab；右栏没有多出「节点对话」tab。*（刷新）*

## 2. 画布与像素契约（12 项视觉）

- [ ] **2.1** 画布 stage 铺满主区域，`overflow:hidden`；顶部/底部渐隐遮罩存在（顶 108 / 底 156）。
- [ ] **2.2** 点阵网格 22px；可关/可开（工具组「网格」按钮）；world 尺寸约 24000×18000，树原点居中。
- [ ] **2.3** **不再有**层级参考线/列标题（`#guides`、`.colguide`、`.collabel` 均不存在，DOM/控制台可断言）；树深度只决定缩进。有 `awaiting-human` 节点时顶部出现 `role=alert` 横幅（折叠子树也计入）；`stalled` 节点卡片显示「停滞 20m」与「上次：失败原因」。
- [ ] **2.4** 节点卡片宽 268；叶子最小高 136、容器最小高 124；卡片不重叠，父节点垂直居中于首末子节点之间。
- [ ] **2.5** 项目卡 left16/top14、min-width 274：项目名 + 模式 chip + 统计行 + 4 个按钮（暂停/停止/适应画面/整理布局）+ `?`。
- [ ] **2.6** 右上工具条 right16/top14、`max-width: calc(100% - 340px)`，宽窗不换行、窄窗可折行；含搜索框（146）、筛选 chips（全部/运行/就绪/异常/完成）、工具组（网格/关联线/全部折叠/全部展开/主题）。
- [ ] **2.7** 小地图 left16/bottom56、184×118、内缩 10；缩略块按状态配色、最小 2px、`data-node-id`；视口矩形 accent 1.5px + 10% 填充、最小 8px、不越出圆角。点/拖小地图 → 视口中心对齐。
- [ ] **2.8** 图例 left16/bottom16、在小地图**下方**（间距 14）、gap10、可折行：`运行中 · 就绪 · 完成 · 过期 · 受阻 · 待人工 · 停滞 ‖ 上游（单线 amber） · 下游（双线 accent） · 兄弟（虚线 violet）`。
- [ ] **2.9** 提示条水平居中/bottom18 静态不可点；通知 toast right16/bottom124 起，`role=status`，与提示条是两个元素。
- [ ] **2.10** 缩放条 right16/bottom16：缩小/百分比/放大/居中/适应；面板打开时被面板盖住（已知取舍，快捷键仍可用）。
- [ ] **2.11** 卡片视觉：类型图标 22（svg 13、色调底）、标题 13.5/18 两行截断、意图 11/15 两行截断、状态点 8×8；meta 行 `kind[·cat] · 执行者 · 状态[· elapsed]`；容器 5px 进度条 + `done/total`；metrics 非 `0/n` 时 amber，叶子显示 `尝试 x/y`、`停滞 20m`、`上次：失败原因`；容器显示 `停滞 n`/`待人工 n`；容器徽章/叶子徽章按数据出现。
- [ ] **2.12** 与冻结原型对照：并排打开 `docs/superpowers/mocks/orchestrator-ui.html` 与实机画布，对比 16 类元素（stage/项目卡/工具条/卡片/胶囊/连线/小地图/图例/提示条/toast/缩放条/面板/FAB/菜单/快捷键浮层/待人工横幅）位置/尺寸/颜色无肉眼可见偏差（spec §11.15 白名单与 6 处已批准修正除外）。

## 3. 卡片高度自适应 / 折叠胶囊 / 动作行不裁（冻结红线）

- [ ] **3.1** 容器悬停或选中 → 动作行「对话 / 详情」出现，**完整可见不被裁**；容器高度随内容变大（不是固定 124）。
- [ ] **3.2** 叶子/容器卡片右侧折叠胶囊（`data-collapse`）完整外挂，`right:-12px` 可见、不被卡片 `overflow` 裁掉；显示 `+N` / `−`。
- [ ] **3.3** 长标题/长意图/多 metrics/多徽章的卡片：内容换行/截断符合原型，无溢出、无重叠。
- [ ] **3.4** 低缩放（<50%，见 §16）时隐藏意图/meta/指标/进度，保留标题+图标+状态字形+徽章色点，卡片高回落到 136/124 兜底。

## 4. 六态与 `data-*` 三轴（自动化断言口径）

- [ ] **4.1** 默认态 `data-state="default"`；悬停：边框加深、上浮 1px、float 阴影、动作行出现；按下：`translateY(0) scale(.994)`、阴影压平。
- [ ] **4.2** 禁用态（system/`cancelled`/未就绪实验类型）：`data-state="disabled"`、`aria-disabled="true"`、opacity .5、grayscale .35、无动作、不可拖；**仍可选中看详情**。
- [ ] **4.3** 加载态 `data-state="loading"`：状态点 spinner（0.8s 环）、metrics opacity .55、仍可看详情。
- [ ] **4.4** 聚焦/选中 `data-state="focused"`、`aria-selected="true"`、`tabindex="0"`（树内唯一）。
- [ ] **4.5** 三轴可断言：DevTools 选中 `[data-node-id]` → 看到 `data-state`（4 值：default/disabled/loading/focused）、`data-selected`（false/true）、`data-rel`（self/up/down/sib/dim/空）。
- [ ] **4.6** 折叠子树时节点六态/三轴不串；禁用节点可选中但拖不动。

## 5. 选中与关系高亮

- [ ] **5.1** 单击卡片只**选中**：面板收起时不自动展开；面板打开时切到该节点面板。
- [ ] **5.2** 关系着色互斥、优先级 自身 > 上游 > 下游 > 兄弟 > 无关：
  - 自身 accent 实线 outline 2.5px；
  - 上游（祖先链 + 直接依赖提供方）**amber 实线** 2px；
  - 下游（直接消费者 + 全部子孙）**accent 双线**（`outline:3px double`，不只靠颜色）；
  - 兄弟（同父其它节点）violet **虚线** 2px；
  - 无关：`rel-dim`（底/边框压暗、文字保持可读，不整体 opacity）。
- [ ] **5.3** 连线按路径方向：选中→祖先 amber 2.2 实线；选中→后代 accent 双线（含 3.2px echo）；其余 dim .1；依赖边虚线 5/5、1.2，命中 6/4 加粗 2.2。
- [ ] **5.4** 空白单击（位移 ≤3px）清除选中/关系/`aria-selected`，面板回「未选择节点」；悬停不改变关系高亮。
- [ ] **5.5** 搜索/筛选的 dim 与关系 dim 叠加不互相清除（Task 6e 已批准偏差：关系优先）。
- [ ] **5.6** 折叠含选中节点的容器 → 选中上移到该容器；「全部折叠」折深度 ≥1 容器但根保持展开；展开后选中若被隐藏则展开祖先。

## 6. 工具栏 / 搜索 / 筛选

- [ ] **6.1** `/` 聚焦搜索框；输入即 dim；`⏎` 循环下一个命中并显示 `n/m`，`Shift+⏎` 回退；无命中 → notice「没有匹配节点」+ 清除筛选。
- [ ] **6.2** 命中在折叠容器内 → 先展开祖先链再选中并居中。
- [ ] **6.3** 筛选 全部/运行/就绪/异常（blocked+stale+awaiting-human 分列）/完成：dim 不命中，不隐藏不重排。
- [ ] **6.4** 工具组：网格显示/隐藏、关联线显示/隐藏、全部折叠、全部展开、主题（见 §15）逐个可点且有可见反馈。

## 7. 项目卡

- [ ] **7.1** 项目名 + 模式 chip（planning→规划中 / awaiting-approval→待审批 / running→全自动 / paused→已暂停 / awaiting-continue→等待继续 / blocked→受阻 / done→已完成 / canceled→已取消）；live 脉冲点只在 running 时出现。
- [ ] **7.2** 统计行按叶子口径（完成 d/t · 运行中 · 待审批 · 预算），真实数据不出现 NaN/undefined。
- [ ] **7.3** 「暂停」「停止」按钮：P1 为占位反馈（二次确认后 toast/无写库），不报错、不白屏；等 P2 接真实 action。
- [ ] **7.4** 「适应画面」「整理布局」真的改视图/清拖动位置；`?` 打开快捷键浮层（见 §11）。

## 8. 404 悬浮面板 + 原生 Chat

- [ ] **8.1** 选中节点点「对话」或双击卡片 → 右侧悬浮面板出现：right16/top70/bottom16、宽 **404**、圆角 14、`data-orch-panel="chat"`；不可拖拽改宽。
- [ ] **8.2** 头部：类型图标 14 + 标题 + 副行（类型 · 执行者）+ 状态 chip + 收起/关闭按钮；有 `data-native-chat="true"` 徽标。
- [ ] **8.3** tabs「对话 / 详情」可点、可键盘（`role=tablist/tab`，`aria-selected` 跟随，←/→/Home/End 切 tab）。
- [ ] **8.4** 「对话」tab 体是**宿主原生 Chat**：消息列表、composer 输入框、发送/停止、流式输出、工具卡片、Markdown 全部由宿主渲染；插件**没有**自绘消息列表/composer/停止按钮。
- [ ] **8.5** 发一条消息 → 有流式回复；回复中「停止」可中断；会话历史/滚动正常。
- [ ] **8.6** 权限：composer 的权限选择器被隐藏（宿主 `conversation.input.permission`），面板头部显示不可点 chip「权限：工作区内修改（编排台固定）」（`data-orch-permission="pinned"`）。
- [ ] **8.7** 切换节点再打开 → retain 换到新节点会话；同一时刻只有一个悬浮面板；面板打开时 fit/居中的可用宽度扣 430（面板不压住选中卡片关键区域）。
- [ ] **8.8** 无选中时面板为 `no-selection` 态：tabs 变淡、composer 不显示，正文提示「点击画布上的节点查看详情或对话」。
- [ ] **8.9** 节点会话创建失败（如把 agent 弄成不可用时可跳过）→ 面板显示错误态 + 重试 + 原因；重试能恢复（或记录为不可复现）。

## 9. 收起 / FAB / `O` / Esc 级联

- [ ] **9.1** 面板头部「关闭」（缩小）→ 面板淡出下沉（160ms），**FAB** 出现 right16/bottom70、46×46、带 amber 未读点；面板**保持 mounted**（会话不 release、不重新 retain）。
- [ ] **9.2** 点 FAB → 面板恢复，滚动位置/对话内容不丢；FAB 有 `aria-controls`/`aria-expanded`。
- [ ] **9.3** 快捷键 `O`：有选中/空态时收起 ↔ 恢复面板；焦点在搜索框/面板输入框时 `O` 不触发。
- [ ] **9.4** `Esc` 级联顺序：关快捷键浮层 → 关右键菜单 → 清选中 → 收面板（FAB 出现）→ 回原生会话；每级只退一步、不越级。
- [ ] **9.5** 收起时焦点移到 FAB；展开时焦点回面板容器；Tab 不会停在 `inert` 的隐藏面板里。

## 10. 详情 tab + 审批占位

- [ ] **10.1** 切「详情」tab（或动作行「详情」）：只读详情，区块顺序 概览 → 意图 → 验收标准 → 写范围 → 依赖 → 会话信息 → 最近执行 → 证据 → 审批；每区块有 `data-orch-detail-section`。
- [ ] **10.2** 概览：名称/类型/状态/执行者（空「未指定」）/层级 `L{n}`/系统节点/创建时间；标题 `role=heading aria-level=3`。
- [ ] **10.3** 验收逐条 `✓`/`—`（P1 无执行引擎 → `—`「未验证」、`data-orch-check="unverified"`）；写范围逐条等宽 `<code>`。
- [ ] **10.4** 依赖：上游/下游列表分组，项显示节点名 + `from → to`；忽略非 `depends` 边；空态「无上游/下游依赖」。
- [ ] **10.5** 会话信息：`chatSessionId/chatParentSessionId` 只显示**前 10 字符 + …**；pinned sandbox 显示「已固定 workspace-write / 未固定」；**DOM/页面里搜不到完整 session id**。
- [ ] **10.6** 最近执行「暂无执行记录（P1 无执行引擎，P3 接入 attempt/证据）」`data-orch-attempts="empty"`；证据「暂无证据」`data-orch-evidence="empty"`。
- [ ] **10.7** 审批是**唯一**审批面且为占位：`data-orch-approval="placeholder"` + 按钮 `data-approval="placeholder" disabled aria-disabled="true"`「批准计划（占位）」；点击无效、无副作用。`data-orch-detail="full"`。
- [ ] **10.8** 详情 tab 内不写库、不改节点；切换节点详情内容随之更新。

## 11. 菜单 / 快捷键浮层 / 键盘全集

- [ ] **11.1** 右键节点：菜单 `role=menu` + `role=menuitem`，项=对话/详情/居中此节点/折叠子树/重置位置；打开聚焦首项，Esc 关闭并还原焦点。
- [ ] **11.2** 右键空白：适应/居中/整理布局/显示·隐藏关联线/显示·隐藏网格。
- [ ] **11.3** 菜单键盘：↑↓/Home/End 首尾循环、Enter/Space 触发、Esc 回打开前卡片、Tab 关闭菜单。
- [ ] **11.4** 焦点卡片上 `Shift+F10` / 右键菜单键 / `M` 打开菜单；`?` 打开快捷键浮层（`role=dialog aria-modal=true`，360 宽，含 `O` / `?` / Esc 行），Esc/「知道了」关闭并还焦点。
- [ ] **11.5** 快捷键全集逐个：`0`、`⌘/Ctrl+0`、`F`、`E`、`+`/`-`、`/`、`?`、`O`、`Enter`/`Space`（选中）、`Esc` 级联、树导航 `↑↓←→/Home/End`、`Tab` 只进出整棵树。
- [ ] **11.6** 输入框/搜索框/面板 composer 内：方向键/字母快捷键/`O`/`?` 不触发画布（`isComposing` 时也放行）。

## 12. 键盘可达性与 AX

- [ ] **12.1** Tab 进入画布落在 roving 卡片（树内只有 1 个 `tabindex=0`），再 Tab 进入该卡片的「对话」「详情」（容器还有「折叠」）按钮，Enter 激活按钮而不是选中卡片；按钮上 `Esc`/`←` 回到卡片。
- [ ] **12.2** shadow root 内：`#nodes` `role="tree"` + `aria-label`（走字典）；卡片 `role="treeitem"` + `aria-level/aria-selected/aria-setsize/aria-posinset`；容器有 `aria-expanded`；禁用 `aria-disabled`；无 `aria-pressed`。
- [ ] **12.3** 每卡片 `aria-label` = 标题 · 类型 · 状态 · 依赖摘要；卡片内 `.rel-text` sr-only 给出「上游依赖 N · 下游依赖 M」；`svg#edges`、`#guides` `aria-hidden="true"`。
- [ ] **12.4** 方向键：↑↓ 按可视树顺序移动（折叠子树跳过、首尾循环）；Home/End 首末；← 折叠容器/已折叠去父；→ 展开/进首子；Enter/Space 选中；输入框内不触发。
- [ ] **12.5** 选中变化/折叠/取消选中/搜索无结果/按钮 toast → shadow 内 `#orchAnnouncer`（`role=status aria-live=polite`）播报一句，和底部 React toast 文案同源；VoiceOver 能听到。
- [ ] **12.6** 面板 tabs：`role=tablist/tab/tabpanel`、`aria-controls/aria-labelledby`、←→ 切 tab 并移焦；FAB `aria-controls/aria-expanded`；收起 `inert` + 焦点移 FAB。
- [ ] **12.7** 对比度：正文 ≥4.5:1、大字 ≥3:1、非文本 ≥3:1（用 DevTools 取色或对比度工具抽查 `text-3`/amber/面板文字），暗色同样抽查。
- [ ] **12.8** `prefers-reduced-motion` 打开后：卡片/面板 160ms 过渡、pulse 1.8s、spinner 0.8s、进度 300ms 全关（系统设置模拟即可）。

## 13. DX（`window.orchestratorUI` 0.5.0）

控制台逐条执行（先选中一个节点；没画布时也应返回固定形状不抛）：

```js
orchestratorUI.version                       // '0.5.0'
orchestratorUI.getSurface()                  // {surface:'main.panel', open:true, entry:'sidebar.panellist', panelKey:'orchestrator', depthGuides:false, strongReminder:true}
orchestratorUI.state()                       // 含 surface/open/collapsed/tab/dataPhase/nodeCount/errorCount/canvas
orchestratorUI.getReminders()                // {waiting:[{id,title,reason}], stalled:[{id,title}], bannerVisible}
orchestratorUI.getPanel()                    // {surface:'main.panel', nativeChat:true, approval:'placeholder', permission:'pinned', ...}
orchestratorUI.getNodes()                    // 节点快照（含 level/collapsed/deps/status；不含会话 id）
orchestratorUI.getNodeState('<node-id>')     // {state,selected,rel,level,collapsed,hasChildren}
orchestratorUI.select('<node-id>', 'detail') // {ok:true,nodeId,tab:'detail'}
orchestratorUI.select('<node-id>', {focus:false}) // 不抢输入框焦点
orchestratorUI.measure()                     // {counted,zoom,cards:[{id,x,y,w,h}],bounds}
orchestratorUI.getView() / fit() / focus() / initialView()
orchestratorUI.theme('dark'|'light'|'auto')  // 宿主整体切主题
orchestratorUI.clearSelection() / getSelected()
orchestratorUI.minimizePanel() / openPanel() / backToConversation()
orchestratorUI.select('nope')                // {ok:false,code:'not-found'}（不抛）
```

- [ ] **13.1** 以上逐条结果符合注释；无画布/服务缺席时 `select` 返回 `{ok:false,code:'unavailable'}`、`measure()` 返回空形状、`theme('neon')` 返回 `{ok:false,code:'invalid-mode'}`，均不抛。
- [ ] **13.2** 页面里**不再有** `window.__orchP1` / `__orchP0` / `__orchU5`（控制台求值应为 `undefined`）。
- [ ] **13.3** 默认**没有** `window.orchestratorDebug`（200 节点 fixture 是显式开关，见 §17）。

## 14. i18n

- [ ] **14.1** 宿主设置切 English：面板 tabs 变 Chat / Details；详情字段标题、AX aria-label（tree/collapse/菜单/浮层）变英文；切回中文恢复。
- [ ] **14.2** 已知限制确认（不算失败）：画布模板里的中文标签、kind/status 中文、部分旧面板文案/toast 不随语言切换（中英混排）。
- [ ] **14.3** 语言切换后画布不丢选中/焦点/视图（`refresh()` 重建卡片文案但 roving 焦点保持）。

## 15. 主题 / 暗色 / 浅色 / 对比度

- [ ] **15.1** 工具组「主题」或 `orchestratorUI.theme()` 三态 dark/light/auto 都能整体切换（宿主 token），auto 跟随系统并记忆。
- [ ] **15.2** 画布用 `--dsw-alias-*` 真 token（不是原型字面色）；暗色下卡片/边框/文字/关系高亮/边/小地图/面板都清晰可辨，无白底黑字残留。
- [ ] **15.3** 对照 `shot-orchestrator-v04-dark.jpg` 与 `shot-orchestrator-v03-light.jpg`：暗色/浅色主色、边框、状态点、图例、面板无肉眼可见偏差。
- [ ] **15.4** 面板/详情/FAB/toast/菜单在暗色下同样正常，无低对比文字（抽查 10.2/12.7）。

## 16. 缩放与低缩放 tier

- [ ] **16.1** 缩放范围 0.2–1.8（20%–180%）：`+`/`-`、按钮 ×1.15、`⌘/Ctrl+滚轮`（指针锚定）都按步进工作，百分比显示正确。
- [ ] **16.2** 100% 时卡片文字清晰；**180%** 放大时文字仍清晰（不因图层提升整层栅格化模糊）。
- [ ] **16.3** <50% 进入 `data-zoom-tier="small"`：隐藏意图/meta/指标/进度，字体不糊、状态用字形+色点；放大回 normal tier 内容恢复。
- [ ] **16.4** `0`/`⌘Ctrl+0`/按钮「适应画面」留白正确（面板开：左30 上100 下150 右430；面板关：30）；k 夹 0.2–1.05。
- [ ] **16.5** 首次进入自动 fit：k 夹 0.45–0.85、树左对齐、选中节点（或根）垂直居中；无选中不出现 NaN 变换（原型 v0.2 缺陷回归）。

## 17. 200 节点性能（显式调试开关）

> P1 收尾删除了常驻调试入口；200 节点 fixture 只在 `localStorage['orch:debug']==='1'` 时可用。

- [ ] **17.1** 控制台：
      ```js
      localStorage.setItem('orch:debug', '1'); location.reload()
      // 刷新后进入编排台，等画布就绪
      await orchestratorDebug.perf(200)
      ```
      预期返回 `{ok:true, settled:true, renderMs, firstPaintMs, count:200, leaves, containers, dependsEdges, tier, cardHeight:{leaf:{min≥136},container:{min≥124}}, ...}`，`dataAttrsMissing: []`。
- [ ] **17.2** 首屏 `renderMs < 300ms`（P0-7 基准 18.4ms；本机可记录实测值）；卡片无裁切、胶囊完整、关系/边正常。
- [ ] **17.3** 200 节点下拖动平移/滚轮缩放：无明显掉帧（目标 ≥55fps；肉眼顺滑，可用 DevTools Performance 抽查）。
- [ ] **17.4** 清理：`await orchestratorDebug.perf(0)` 清 fixture；`localStorage.removeItem('orch:debug')`；刷新。确认 `window.orchestratorDebug === undefined`、`window.__orchP1 === undefined`。
- [ ] **17.5** 216× 复验可选：`orchestratorDebug.perf(216)` 仍 <300ms（超出 200 的上界观察项，不计失败）。

## 18. 窄窗 / 窗口尺寸（观察项）

- [ ] **18.1** 窗口宽 <1024：面板覆盖式、fit `padR=30`、隐藏提示条；工具条可折行；无横向滚动条/溢出。
- [ ] **18.2** 窗口宽 <760：项目卡收成一行；画布仍可操作；面板不超出窗口。
- [ ] **18.3** 常规桌面宽度下左栏展开/收起（rail 图标模式）：面板图标正常、点行仍能进入编排台。
- [ ] **18.4** 记录是否存在宿主浮层（窄窗抽屉/dockkit）压住画布/面板的 z-index 问题（P1 单面板；已知未逐项取证，如实记录即可）。

## 19. 空态 / 加载 / 错误态

- [ ] **19.1** 没有项目：中央卡片「当前工作区还没有编排项目」+ 说明 + 刷新/让 agent 建项目；小地图/图例/缩放条/提示条隐藏。
- [ ] **19.2** 有项目无节点：中央「项目『x』还没有节点」+ 提示用 `orch_node` 建根节点；刷新可恢复。
- [ ] **19.3** 首屏加载：显示读取态（骨架/加载文案），不空白、不闪错；驱动会话缺失 → 错误态「没有 on-screen 会话…」+ 刷新，不白屏。
- [ ] **19.4** 断连/请求失败：读接口超时/网络错误 → 空态错误文案 + 刷新可重试；`connection.fetch` 未注册时控制台无未捕获异常。
- [ ] **19.5** 节点会话创建失败：面板错误态 + 重试（如可构造）；容量 409 的文案是「编排台容量不足，请稍后重试」。

## 20. P1 清理确认（P0 面必须消失）

- [ ] **20.1** 工具列表里**没有** `orch_p0_probe`（新会话问「有哪些编排工具」应只有 `orch_project/orch_node/orch_status`）。
- [ ] **20.2** 旧 dev 路由不可用：`curl -i http://127.0.0.1:<port>/orchestrator-p0/ping` 应为 404（或连接拒绝），不再是 200。
- [ ] **20.3** client 无 `window.__orchP1/__orchP0/__orchU5`（§13.2），默认无 `window.orchestratorDebug`（§13.3）。
- [ ] **20.4** 安装包内容：`orchestrator/package.json#files` 不含 `spike`；`orchestrator/spike/` 目录不存在；`src/shared/layout.js`、`test/layout.test.js` 不存在（仓库/链接目录直接看）。
- [ ] **20.5** `cd orchestrator && npm test` → 179/179 通过；`node --check index.js client.js` 通过；`node scripts/verify-domain-schema.mjs` 通过（如环境允许）。
- [ ] **20.6** 原有其它插件（bug-workflow / code-review / mr-loop / dev-dock / chrome-browser / wx-mp-tools / user-ds-balance / ui-favorite-prompts）不受影响：左栏/设置/工具列表正常，无新增报错日志。

---

## 结果记录

| 段 | 结论（通过/失败/跳过） | 失败项编号 | 截图/日志 | 备注 |
| --- | --- | --- | --- | --- |
| 1 入口 |  |  |  |  |
| 2 画布视觉 |  |  |  |  |
| 3 高度/胶囊 |  |  |  |  |
| 4 六态三轴 |  |  |  |  |
| 5 选中关系 |  |  |  |  |
| 6 工具栏 |  |  |  |  |
| 7 项目卡 |  |  |  |  |
| 8 面板/原生 Chat |  |  |  |  |
| 9 收起/FAB |  |  |  |  |
| 10 详情/审批 |  |  |  |  |
| 11 菜单/快捷键 |  |  |  |  |
| 12 AX |  |  |  |  |
| 13 DX |  |  |  |  |
| 14 i18n |  |  |  |  |
| 15 暗色 |  |  |  |  |
| 16 缩放 |  |  |  |  |
| 17 200 节点 |  |  |  |  |
| 18 窄窗 |  |  |  |  |
| 19 空态/错误 |  |  |  |  |
| 20 清理确认 |  |  |  |  |

失败项请附：编号、复现步骤、预期/实际、截图或控制台报错、是否重启/刷新后仍复现。

## 已知限制（不计为失败）

- P1 无执行引擎：无调度/派发/验收命令/attempt/证据；节点状态由工具写，详情「最近执行/证据」是占位。
- 审批占位：详情审批按钮禁用；项目卡暂停/停止只做占位反馈（P2 接真实 action）。
- 选中/折叠/拖拽位置不持久化；刷新后重新选节点。
- i18n 部分覆盖（画布模板中文标签/kind 标签/部分旧文案不切换）。
- 180% 缩放时面板打开会盖住缩放条（原型已知取舍，快捷键可用）。
- 多实例（3 份原生 Chat 同屏）是已验证能力但 v1 不做多面板 UI；长时/高频内存与焦点互扰未逐项取证。
- `orchestratorUI` 的 `whenIdle()/loadFixture()/reset()` 属 P2 调试补全；当前只有显式开关下的 `orchestratorDebug.perf()`。
