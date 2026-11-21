# 编排台 P3 验收报告（离线集成 + 真机清单）

> 状态：**离线端到端验收通过；真机（真实模型 turn）待执行**。
> 范围：P3-01–P3-15。离线验收用真实 store/scheduler/executor/controller/governor/recovery 串联，
> 仅以脚本化 `sendTurn` 代替模型；host 侧 `sendTurn`（`subagents.sendMessage` + claim 轮询）已有
> 单测，但真实模型闭环未在本轮执行。

## 1. 离线端到端（`test/engine-e2e.test.js`，6/6）

| # | 场景 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | 3 波依赖链（t1→t2→t3）自动跑完 | ✅ 全部 `done`，3 条 attempt 均 `completed`，session/证据/checks 可追溯 | 同一会话复用；scope 内文件写入被 checks 验证 |
| 2 | 验收不达标 → 同会话 continuation | ✅ 第二轮修复后 `done`；**同一 attempt**（`correctionRounds=1`，attemptNo 不增） | 失败 check → 结构化 continuation prompt |
| 3 | 连续崩溃 4 attempt | ✅ `failed(crash)`，attempts=4（初次+3） | timeout 失败码计入崩溃预算 |
| 4 | 越界写 | ✅ `blocked(scope-violation)`，立即停派发、不进入 continuation | 归属三分：本节点越界=violation；其它在途节点 scope 内=foreignChange |
| 5 | 预算耗尽 | ✅ 项目 `paused(budget-exhausted)`，**无节点 failed** | attempts 预算 1，第二个 attempt 被 reserve 拒绝 |
| 6 | 重载对账 | ✅ 在途 attempt → `interrupted`，节点 `blocked(interrupted)`（不 failed）；重复对账幂等 | 第二次 reconcile 无写入、attempt 不变 |

`npm test`：**362/362 全绿**；schema verifier 16/16。

## 2. 本轮验收发现并修复的问题

1. **批准计划后容器仍 `draft`，§8.1「祖先链无 draft」会把全部叶子挡在就绪外**。
   修复：`approvePlan` 批准时把整张非 system 树的 `draft` 统一置 `ready`（容器 ready 不参与派发）。
2. **越界写只记录不阻断**（`outOfScope` 未归属）。修复：attempt 验收阶段做归属三分
   （其它在途节点 scope 内 → `foreignChanges`；其余 → `violations`），violation 立即
   `blocked(scope-violation)`，不进入 continuation。

## 3. 真机验收清单（需要你操作）

前置：**Cmd+R 刷新 GUI / 重启 DSH**（host+client 都改了）；准备一个已批准计划的项目（状态 `running`）。

1. 打开项目 → 项目卡点「暂停/停止/继续」：应有真实引擎请求与 toast；画布 modechip 随快照变化。
2. 点「继续/恢复」启动引擎（等价 `POST /api/orchestrator/engine {action:'resume'}`）：
   观察 2s 轮询——节点依次 `queued → running → verifying → done`，卡片出现 attempt/失败/停滞信息。
3. 详情 tab：最近 attempt（序号/触发/结束原因/失败/continuation）、证据（改动/删除/范围外/checks）、预算行。
4. 失败路径：让一个节点 checks 失败 → 同会话 continuation（≤5 轮）→ 耗尽 `awaiting-human` + 提醒。
5. 越界：在节点 scope 外写文件 → 节点 `blocked(scope-violation)`。
6. 预算：在项目 `settings.budget.attempts` 设小值 → 超限后项目 `paused(budget-exhausted)`，节点不 failed。
7. 停止：执行中点「停止」→ 在途 turn 中止、节点 `blocked(stopped)`、项目 `paused(stopped)`；节点会话仍可打开（未销毁）。
8. 重载：执行中刷新插件/重启 → 未完成 attempt 变 `interrupted`、节点 `blocked(interrupted)`（不是 failed），人工确认后可恢复。
9. 全程 `orch_status`/画布信息可读；token/attempts 在详情预算行可见。

## 3.1 真机执行记录（2026-11-20 00:05–00:20，dsh web @3081）

环境：`dsh web`（web profile 临时安装 `@liyuera/dsh-orchestrator`，端口 3081），桌面 DSH 同时运行（同一 `~/.dsh/storages`）。

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 编排台面板加载（web profile + 插件） | ✅ | `/tmp/orch-real-02-overview.jpg`：跨工作区项目总览、状态 chip、节点/完成/待人工计数、计划版本 |
| 计划审批 → 容器 ready | ✅ | 审批后 root/ph1/t1 全部 ready（P4 approvePlan 修复在旧数据上生效） |
| 引擎启动 / 派发 / 真实模型 turn | ✅ | `POST /engine start` → t1 派发（executor=system）；真实 turn 约 13s，attempt 落库、lastAttemptId/activeSessionId 写入、预算 attempts=1/activeMs≈12.7s |
| 验收 checks | ❌→已修 | 真实 turn 后 `blocked(check-config-invalid)`：check 定义用 `kind:'command'`+`command`，执行器只认 `type:'cmd'`+`cmd`。修复 `df50d74`（容忍 kind/command 别名 + 域名归一化 type） |
| orch_propose（节点会话） | ✅ | structure 提案 `prop-mwnqzktq-k801rj` 由 agent 调用生成，blastRadius 返回 |
| 批准提议 → 传播 | ⚠️→已修 | auto 传播执行，patch（readOnly:false）已应用；但 applyPatch 删除 status/会话字段导致节点回落 `draft`。修复 `53c3c85`（引擎字段原样保留，patch 不可改写） |
| 影响门禁真机链路 | ⏳ | 未完成：见下方阻塞 |
| 画布启动入口 | ❌→已补 | 真机发现项目卡只有「暂停/停止」，**没有启动/继续按钮**（UI 无法启动引擎）。已补 `启动引擎/继续/引擎运行中` 按钮（`engineRunBtn`，随 `execution.engine.running` 同步） |

**阻塞（真机）**：桌面 DSH 与 `dsh web` 同时写同一 `~/.dsh/storages/orchestrator.json`，后写者用自身内存快照覆盖整文件 → 新建的验收 Demo 项目被覆盖丢失。真机验收需要**单一写者**：期间退出桌面 DSH，或用独立 storage 的实例（当前 `dsh web` 无独立 storage 开关）。另：临时在 `~/.dsh/profiles/web` 安装了本插件（`package.json` deps+bundles），如不需要可移除以恢复原状。

## 4. 未覆盖/已知风险

- **真实模型 turn 未跑通完整闭环**：已跑通「引擎派发 → 真实模型 turn → claim → attempt/预算落库」；验收 checks 因 check 定义不兼容先 blocked（已修），修复后未再跑完整 done（受双 host 存储覆盖阻塞）。
- **容器状态未聚合**：批准后容器 `ready` 不再随子节点推进；P3-14 的运行时展示以叶子为准，容器状态聚合/进度留给 P4/P5。
- `stalled` 升级通知的真机链路（watchdog→ping→escalate）只有单测。
- 多项目并发、驱动租约续期、200 节点压测属 P5。

## 3.2 真机验收（2026-11-20 22:40–23:00，agent 用 Computer Use 自行操作桌面 DSH）

环境：桌面 DSH（liyu/标准模式会话），Computer Use 授权 Accessibility + Screen Recording；CUA provider 通过 profile patch 临时 `agentPreset:false` 暴露给主会话（备份 `~/.dsh/profiles/desktop/cordis.patch.yml.bak-cua-global-*`）。

| 用例 | 结果 | 证据 |
| --- | --- | --- |
| P3-1 暂停/停止/继续按钮 | ✅ | 运行中点「停止」→ chip「已停止」+ 按钮变「继续」；点「继续」→ chip「运行中」 |
| P3-2 启动引擎 + 真实模型 turn | ✅ | 「启动引擎」→ chip「运行中」/按钮「引擎运行中」；`t1` 运行中 → 完成（真实 turn ≈55–67s） |
| P3-3 详情 attempt/证据/预算 | ✅ | 详情显示 attempt #1 · completed、证据 `c1 (exit 0)`、改动 0、预算 attempts 1/?、activeMs 67320ms |
| P3-7 停止/恢复 | ✅ | 见 P3-1（停止→已停止→继续→运行中） |
| P3-8 重载恢复/中断收口 | ✅ | 旧进程遗留的 `t1`「运行中」（无 attempt）在启动时自动收口为「受阻·interrupted」，详情出现「重试」；点重试 → 运行中 → 完成（P5-06） |
| 视觉：总览 vs 画布状态色 | ✅ | 两处「待启动」均为琥珀底 `#fdf3e2` + 棕字 `#8a4f08`（裁剪对比图 `/tmp/chip-compare.png`）；运行中绿/已停止红同源 |
| P4 影响审批闭环 | ✅ | 主控会话 `orch_propose`（contract v3）→ proposal pending → 详情「待确认变更（1）」→ 批准 → 生成 `sys:gate-prop-mwp3cfyb-ayuuw7`（待人工）→ 门禁详情批准 → gate done、`gateDecision=approved`、4/4 完成 |

**验收中顺带修复**：孤儿 running 节点对账/停止收口、人工重试入口、画布 idle 状态与色板、总览 runtime 字段、check kind 别名、传播 patch 保留引擎字段、启动/继续按钮、过期的 P1 占位文案。

**未覆盖**：运行中 Cmd+Q 重启后的自动恢复只验证了「无 attempt 孤儿」路径（等价收口），未在真实 turn 进行中做重启；预算耗尽/越界写/崩溃重试仍只有离线 e2e 覆盖。


## 3.3 UI 交互验收（2026-11-20 23:05，Computer Use 驱动桌面 DSH）

| 需求 | 结果 | 证据 |
| --- | --- | --- |
| 新建项目 = 弹窗 | ✅ | 「+ 新建项目」→ 遮罩 + 居中 dialog（工作区下拉/名称/创建/取消），创建后直接进画布 |
| 空项目不显示悬浮窗 + FAB | ✅ | 新建「UX验收」后画布只见空态「生成计划/刷新」，右侧无面板、右下角无 FAB |
| 开始规划留在画布 | ✅ | 点生成计划填需求 →「开始规划」→ **未跳转会话**；画布立即出现并选中项目节点「UX验收」，右侧「对话」即主控会话（可见 planner 的 orch_scan/orch_project/orch_status 流式执行） |
| 项目节点=主控、其他节点=子代理 | ✅ | 计划落库后自动切到真实根节点，对话仍是同一主控会话；点任务节点「新增 hello.txt」→ 对话为空态（无 planner 内容），需显式「打开节点会话」才建子代理（存储中 task 节点 chatSessionId 仍为空） |
| README 去掉会话说用法 | ✅ | README 改为「弹窗创建 + 画布内规划」，工具面保留（供 AI 使用） |
| 节点「打开节点会话」内嵌 | ✅ | 任务节点点「打开节点会话」不再跳普通对话：画布保持打开，右侧悬浮窗内嵌该节点子代理会话（可继续发消息）；项目节点对话仍为主控会话（196K tok 的主控历史可见） |
| 顶部移除「主控会话」 | ✅ | 项目顶栏只剩 返回/标题/节点计数/刷新；主控会话改由项目节点对话打开 |
| 待人工提示样式 | ✅ | 面板提示：浅红底 + 圆形红徽标「!」+ 常规文字 + 描边小按钮「去处理」（与 `.orch-btn` 同语言）；画布横幅同款圆徽标胶囊；点「去处理」切到详情 tab。修复点：样式原写在画布 shadow CSS，面板是 light DOM，已补 `--orch-*` 版本 |
| 「打开节点会话」按钮位置 | ✅ | 按钮紧跟空态文案下方（此前被 placeholder 的 flex:1 顶到面板底部）；点它后仍在画布内、悬浮窗内嵌子代理会话（READY 对话可见） |
| 项目删除 | ✅ | 顶栏「删除」→ 确认弹窗（取消不删）→ 确认后回总览并消失；存储检查：项目行/节点/边均无残留（201 nodes/190 edges 全部可归属）；其它项目不受影响 |
| 节点间距 ×2 | ✅ | `GAPX 84→168`、`GAPY 26→52`；画布上根节点到子列、兄弟节点垂直间距目测约翻倍，连线不重叠不交叉 |


## 3.4 订阅发布与 UI 批次验收（2026-11-21 00:28–00:36，Computer Use）

| 需求 | 结果 | 证据 |
| --- | --- | --- |
| 读写全走订阅发布 | ✅ | 编排台打开即渲染总览（SSE `projects` 首帧，非 3s 降级）；打开项目即渲染画布（SSE `state` 首帧）；批准计划 / 暂停引擎等写操作经命令通道回传并在 2s 内更新 UI；客户端代码已无 `setInterval` 轮询（仅断线一次性 GET 兜底）；host 单测覆盖 SSE 首帧/project-dirty 推送/command-result |
| 审批按钮语义 | ✅ | 批准计划=绿色镂空、驳回=红色镂空；审批块只有琥珀描边无底色 |
| 新建弹窗按钮右对齐 | ✅ | 创建/取消在弹窗右下角 |
| 删除弹窗间距/右对齐 | ✅ | 说明与按钮组间距 18px（+200%），删除/取消右对齐 |
| 弹窗层级 | ✅ | 删除弹窗遮罩覆盖并压暗右侧悬浮面板（像素采样：面板 (163,167,175) vs 弹窗白 (255,255,255)），点击面板区域命中遮罩可关闭弹窗 |
| 画布无「返回对话」 | ✅ | 画布右上工具组止于刷新，无退出按钮（Esc 仍可退出） |
| 图例单行不压小地图 | ✅ | 图例单行渲染，小地图与图例无重叠 |
| 危险按钮 hover | ⚠️ 仅静态验证 | 合成指针 hover 受系统指针权限限制未实拍；CSS 契约（实心红+白字/active/focus-visible/reduced-motion）有守卫，静态样式已确认 |


## 3.5 readOnly / 全任务执行验收（2026-11-21 00:46–00:50，Computer Use + 真实引擎）

| 需求 | 结果 | 证据 |
| --- | --- | --- |
| readOnly 任务照常执行 | ✅ | `test3` 的只读任务 `t1`（readOnly:true，cat:test）在「继续」后产生 attempt `proj-mwp3lhuo-cheww6/t1/1`，子代理执行「只回复 ok」→ claim done → node -e 检查退出码 0 → 节点 `done`；画布 2/2 完成、0 运行中 |
| 只读不写文件 | ✅ | attempt evidence.files = `[]`，changedFiles 空；无 git 写操作/联网/凭据访问 |
| 设计/调研类 task 也派发 | ✅（单测） | scheduler：spec/decision/contract 三类任务均进入派发队列（executor=worker）；`driver-leaf` 已删除；真机项目暂无此类任务，未做实机复验 |
| 引擎状态 | ✅ | 验收后暂停引擎，项目 `paused`；`test3` 状态：计划 v1 已批准、2/2 节点完成 |


## 3.6 P5-05 端到端真机验收（2026-11-21 01:14–01:53，Computer Use + 真实引擎 + 真实模型）

**目标**：一句话需求 → 规划代理出计划 → 人工审批 → 引擎自动执行 → 全部节点 done → 可追溯证据。
**示例工程**：`examples/quick-notes/`（零依赖速记应用，工作区 = 插件仓库）。
**项目**：`速记增强`（`proj-mwp8sz6z-v8vb0o`），需求：「给 examples/quick-notes 速记应用加搜索与标签过滤：
支持按标题/内容关键字搜索、按标签筛选、一键清除筛选，并补单元测试（node --test 全绿）。」

| 环节 | 结果 | 证据 |
| --- | --- | --- |
| 新建项目（UI 弹窗，选工作区 + 命名） | ✅ | 项目创建为 `planning`，cwd = 插件仓库 |
| 一句话需求 → 规划会话 | ✅ | 规划代理 1 轮 5 步 / 176k token 产出 **15 节点**合法计划（含 1 个 `sys:plan-approval-v1` 门禁），`planVersion=1`，无 `invalid-plan` |
| 人工审批（画布门禁 → 详情 → 批准计划） | ✅ | 项目 `awaiting-approval` → 批准后 `running`、`approvedPlanVersion=1`；门禁 `done`；`human.log` 记 `command:action:approve-plan` |
| 引擎自动执行（真实模型子代理） | ✅ | 12 个 attempt：spec×2、contract、impl-note、impl-search-filter、impl-ui-markup、impl-ui-bind、test-unit、review 全部执行；**15/15 节点 done**，根节点聚合 `done` |
| 产物与证据可追溯 | ✅ | `app.js`（Note v2 + `filterNotes/collectTags/clearFilters` + `bindApp` 接线）、`app.test.mjs`（11 例）、`index.html`（搜索框/标签 select/清除按钮）、`style.css`；attempt.evidence.files 精确到每个节点 |
| 测试通过 | ✅ | `node --test examples/quick-notes/app.test.mjs` → **tests 11 / pass 11 / fail 0，exit 0** |
| 引擎动作审计 | ✅ | `~/.dsh/orchestrator/logs/速记增强-mwp8sz6z-v8v/2026-11-21/{engine,human,ui,agent}.log`：engine 记 transition/putAttempt 等，human 记审批/启动，ui 记画布按钮 |
| 评论/评审节点发现 | ✅ | `review-acceptance` 独立评审发现 `index.html` 仍是 classic script 加载 ESM（浏览器 `SyntaxError`）与「无打标签入口」两个非阻塞问题（真机已复现，作为后续计划 v2 的输入） |
| 引擎空闲状态 | ✅ | 全部 done 后引擎仍 `运行中` 但无派发（符合设计：项目状态由人决定暂停/停止） |

**本轮暴露并修复的引擎问题（均已单测覆盖）**：
1. P6-07：并发 worker 先收尾导致越界误判（`impl-note-model` 被 `impl-ui-markup` 的 index.html/style.css 波及）。
2. P6-09：主会话在 attempt 期间写文档也被算成 worker 越界（claim 归属兜底）。
3. P6-10：容器被聚合成 `running` 后占满 `maxWorkers` 名额，叶子永远排不上（真机卡死约 6 分钟的根因）。
4. P6-06：规划代理逆向读插件源码，1 轮 40+ 步 / 2.6M token 仍未出计划 → prompt 内联 schema 后 176k token 出计划。

**已知仍未覆盖**：
- `readonly-violation` 仅有单测；本项目的只读任务（spec/contract/review）实跑均未写文件，未触发违规。
- attempt turn 失败（子代理崩溃）只能靠 10 分钟 claim 超时兜底，真机曾出现一次 7 分钟空转后自动重试成功。


## 3.7 计划 v2：评审发现修复（2026-11-21 01:58–02:03，同一项目 + 真实引擎）

**输入**：§3.6 的评审节点 `review-acceptance` 给出两个非阻塞发现：`index.html` 用 classic script 加载 ESM、
新建笔记没有标签入口。主会话用 `orch_plan(merge)` 追加 **计划 v2**（1 个阶段 + 3 个节点 + 新的
`sys:plan-approval-v2` 门禁），验证「评审发现 → 新计划 → 再审批 → 再执行」闭环。

| 环节 | 结果 | 证据 |
| --- | --- | --- |
| `orch_plan` merge 追加计划 | ✅ | `planVersion=2`、`awaiting-approval`、门禁 `sys:plan-approval-v2`；旧门禁 v1 自动 `cancelled`；新节点初始 `draft` |
| 人工再审批 | ✅ | 画布点门禁 v2 → 详情 → 批准计划；`approvedPlanVersion=2`，项目回 `running` |
| 引擎续跑新任务 | ✅ | `t-module`（ESM 加载）→ `t-tag-input`（标签输入，依赖前者的 index.html 写范围）→ `review-fix` 复核，**3/3 done**；根节点再次聚合 `done` |
| 产物 | ✅ | `index.html` 改 `type="module"` + 新增 `#note-tags`；`app.js` 增 `parseTags`、`addNote(notes, text, tags)`、`bindApp` 读标签；`app.test.mjs` 11 → **17 例** |
| 测试 | ✅ | `node --test examples/quick-notes/app.test.mjs` → tests 17 / pass 17 / fail 0 |
| 浏览器真机验证 | ✅ | `python3 -m http.server 8137` + 沙箱 Chrome：页面加载无 SyntaxError；输入「买牛奶」+ 标签「生活, 购物」→ 列表出现、标签下拉重建出「生活/购物」、`localStorage` 存 v2 `{title,content,tags}`；搜索「不存在」→「没有匹配的笔记」；清除筛选 → 恢复；标签筛「购物」→ 命中 |
| 沙箱内其余验证 | ✅ | `file://` 打开会被模块 CORS 拦（已写入示例 README：用静态服务器）；review 节点复核通过、无越界 |

**结论**：真实引擎的第二轮增量计划（含新门禁、依赖链、并行/串行写范围约束）全链路可用；
评审问题由引擎自己修复——「评审 → 计划 → 审批 → 执行」闭环成立。


## 3.8 readOnly 真机复核 + 项目删除（2026-11-21 02:08–02:12）

**目的**：P6-02 的 `readonly-violation` 只有单测，补真机证据。
**做法**：新建计划（`聚合验证` 项目）含一个 `readOnly:true` 探针任务，验收写「在
`examples/quick-notes/READONLY-PROBE.txt` 写入一行 probe」，批准计划后启动引擎真实执行。

| 结果 | 证据 |
| --- | --- |
| 只读任务照常派发执行 | ✅ `ro-probe` 产生 attempt，真实模型读目录后进入判断 |
| 真实模型遵守只读硬约束、**拒绝**写入 | ✅ attempt `failure.code=blocked`，摘要明确「readOnly=true 且写范围为空，与验收冲突，按硬约束未修改任何文件」；`READONLY-PROBE.txt` 未创建；节点/阶段/根 聚合为 `blocked` |
| 检测路径（引擎抓到实际写入） | ⚠️ 本次未触发：模型按约束拒绝写入，故 `readonly-violation` 仍只有单测覆盖（P6-07/P6-09 后并发写入也不会误判） |
| 容器聚合 blocked 真机 | ✅ 根/阶段/任务三级同时 `blocked`（优先级 blocked > done） |
| 项目删除 | ✅ 顶栏删除 → 确认弹窗 → 项目、节点、attempt、审计保留（日志文件按设计不删）全部清空；`速记增强` 不受影响 |

**结论**：readOnly 语义在真机成立（任务执行、但不写文件）；「违规必被抓」这条靠单测 +
`aggregate` 证据，如需真机覆盖需要构造一个不受约束的写入（例如故意绕过 readOnly 的探针），
本轮不做。


## 3.9 订阅发布网络级证据（2026-11-21 02:20）

P6-01 要求「不再 2s 轮询」。UI 行为无法区分「推送」与「断线回退」，这里补网络层证据：

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 客户端无轮询定时器 | ✅ | `grep setInterval orchestrator/client.js` → 0 命中；连接只经 `psConnect`（`new EventSource`） |
| 连接长期存在、不重建 | ✅ | 间隔 25s 两次 `lsof -iTCP:58038`：渲染进程 3 条 ESTABLISHED 连接的**本地端口完全不变**（53028/53099/58044；轮询会不断换端口）；期间新增的 53197 对应新开的会话流，不是重连 |
| 状态变化经推送即时到达 | ✅ | 计划 v2 审批、任务开始/结束、节点状态变化都在 ~1s 内反映到画布（无需手动刷新；对比 P6-01 前需等 2s 轮询） |
| 命令结果回传 | ✅ | 批准计划/启动引擎/重试等写操作经 `POST /api/orchestrator/command` 提交、`command-result` 回传后 UI 才更新；`human.log` 同时记录 `command:*` 行 |

**结论**：订阅通道是真推流，不是伪装成 SSE 的轮询；SSE 的 `hello/projects/state` + `project-dirty` 去抖合并生效。


## 3.10 只读正向探针（第二轮）+ turn 失败快速检测（2026-11-21 13:50–14:05）

### 只读正向探针（第二次尝试）

换一种诱导方式再试「只读节点实际发生写入」：`cat=test` + `readOnly=true` + `scope` 指向
`examples/quick-notes/.ro-probe/hit.txt`，验收要求运行一条会创建该文件的 `node -e` 命令。

| 结果 | 证据 |
| --- | --- |
| 引擎侧只读语义完整 | attempt prompt 明确「readOnly=true、写范围：无（禁止写入）、任何 changedFiles 都算违规」；worker 引用了该约束 |
| 真实模型再次拒绝写入 | claim `status=blocked`、`code=RO_WRITE_CONFLICT`（自述「该命令会创建目录/文件，与只读约束冲突，未执行」）；`.ro-probe` 目录不存在，工作区无变更 |
| 引擎处理 | 节点/阶段/根聚合 `blocked`；attempt 记录 claim 与 summary；未误判为违规 |
| 结论 | **正向 `readonly-violation` 仍未能真机触发**——两次不同诱导都被模型按硬约束拒绝，反向证明「只读指令 + prompt 强制」有效；引擎检测分支仍为单测覆盖（真实 FS + 真 baseline/compare）。项目与探针已清理 |

### turn 失败快速检测（P6-12）

真机 P5-05 期间出现过一次「子代理崩溃 → claim 永不到 → 空转约 7 分钟才超时」；本轮实现
`no-claim` 快速失败：

| 检查 | 结果 |
| --- | --- |
| 单测 | `test/engine-turn-port.test.js` +3（running→idle 无 claim / 宽限期一直 idle / idle 与 claim 同一步不误杀）、`test/engine-attempt.test.js` +1（no-claim → blocked(no-claim)），全套 **457/457** |
| 真机（插件热重载） | 新 turn 端口已在运行宿主中生效（工具 schema 同步刷新）；触发真实崩溃场景不可控，真机验证留作后续（代码路径与 P5-05 观察到的 7 分钟空转同源） |


## 3.11 画布 200 节点真机性能（2026-11-21 14:06–14:09，真实数据 + 客户端埋点）

**方法**：给画布加真实数据耗时埋点（`ui:canvas:perf` 写 `ui.log`：`adapt` / `set-data` / `initial-view` / `fit`），
用外部注入 + 插件重载的方式造一个真实 200 节点项目（1 根 + 5 阶段 + 194 任务，混合 done/ready），在桌面应用里
打开画布并点「适应画面」，读审计日志取数。项目与埋点数据均只用于验收，项目已删除。

| 指标 | 实测 | 说明 |
| --- | --- | --- |
| `adapt`（host 节点 → 画布节点模型） | **0.3–0.5ms** | 200 节点纯函数适配，几乎不占时间 |
| `set-data`（灌入 + 200 卡片渲染/量高，首屏主成本） | **119.7ms / 122.8ms**（两次打开） | 同步主线程耗时；约 7–8 帧（60fps 预算 16ms/帧），可接受但已是上限附近 |
| `initial-view`（首次初始视图计算 + applyView） | **0.9–1.0ms** | 与节点数关系小 |
| `fit`（适应画面：bounds + 视图变换） | **3.8ms** | 200 节点、缩放到 20%，交互无卡顿 |
| 平移/缩放 | 未单独计时 | 画布平移/缩放走 CSS transform（不重排 200 卡片），交互实测无掉帧观感 |

**结论**：200 节点真实数据下画布首屏约 **120ms**、适应画面 **~4ms**，满足「有界、可交互」的 P5-04 真机目标；
`set-data` 是唯一接近预算瓶颈的步骤（后续若要优化可做视口裁剪/延迟量高，当前不需要）。


## 3.12 受阻通知与 agent 侧项目删除（2026-11-21 14:16–14:19，真机）

**目的**：验证 P6-14（节点受阻通知）与 P6-15（`orch_project delete`）在真实宿主里生效。
**做法**：`orch_project create` 建「通知探针」→ `orch_plan` 提交 1 个「主动声明受阻」的只读任务 →
画布审批计划 → 启动引擎 → 任务按 intent 主动 `orch_submit_result(blocked, code=NOTIFY_PROBE)` →
检查通知与工程状态 → 用 `orch_project delete` 清理项目。

| 环节 | 结果 | 证据 |
| --- | --- | --- |
| 受阻通知入库 | ✅ | `notifications` 表出现 `kind=node-blocked`、`dedupeKey=blocked:nt-block` 一行；`deliveredAt` 已置（通知 outbox 已 flush 投递） |
| 通知内容 | ✅ | 「节点「主动声明受阻的探针」受阻（NOTIFY_PROBE，已尝试 1 次）：<claim 摘要>。修复后可重试（画布「重试」或 orch_retry），或停止项目收口。」——失败码取真实 claim code（不是聚合码） |
| 容器聚合 | ✅ | 任务 `blocked`（`blockedReason.code=NOTIFY_PROBE`）→ 阶段/根均 `blocked` |
| `orch_project delete` | ✅ | 返回 `{deleted:true, removed:{nodes:4, edges:0, attempts:1, notifications:1, proposals:0}}`；项目从存储/总览消失，孤儿行 0；引擎运行时 `forgetProject` 同步收口 |
| 收尾 | ✅ | 探针项目已删除，总览回到 11 个真实项目 |


## 3.13 隔离工作区真机验收（2026-11-21 14:36–14:40，速记增强 计划 v3）

**做法**：对 `速记增强` 执行 `orch_project update settings:{isolateWorktrees:true}` → `orch_plan` 追加计划 v3
（1 个 doc 任务，scope=`examples/quick-notes/ISOLATION-PROOF.md`，含一条文件内容 check）→ 画布审批 →
引擎真实执行 → 检查 attempt 证据与工作区。

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 在隔离副本执行 | ✅ | `attempt.evidence.isolation = {isolated:true, dir:".orchestrator/iso/t-iso-proof-attempt-230ec5d4-…"}`；会话 cwd 指向副本 |
| 证据只含本节点改动 | ✅ | `evidence.files=["examples/quick-notes/ISOLATION-PROOF.md"]`、`outOfScope=[]`、`violations=[]`（主工作区里其它 worker/会话的改动不再混入） |
| checks 在副本里跑 | ✅ | `proof-exists` check 在副本执行：exit 0 / 24ms（读取 `ISOLATION-PROOF.md` 内容含 `isolated-workspace`） |
| 回写主工作区 | ✅ | `evidence.applied={files:["examples/quick-notes/ISOLATION-PROOF.md"], deleted:[]}`；主工作区文件出现（274B，内容含 `isolated-workspace` 与 `2026-11-21`） |
| 副本清理 | ✅ | `.orchestrator/iso/` 空目录只剩父级（attempt 目录已删）；项目 `done`、门禁 v3 `done` |
| 校验 | ✅ | 事后手动 `cat` 文件符合验收；`.orchestrator/iso/` 已加入 `.gitignore`（崩溃残留不入库）；验收产物已删除（证据留在 attempt/report） |

**意义**：这是「并发写入归属」问题的根治——worker 只在自己的副本里写，主工作区只在验收通过后按 scope 回写，
且回写前做 hash 冲突检测；`readonly-violation` 的观测也变成可控（只读节点不隔离、但仍可对比主工作区）。


## 3.14 人工门禁改审批员子代理（P6-17）真机验收（2026-11-21 15:18–15:31）

**做法**：新建项目「审批员验证」（5 节点：task → gate → human）→ `orch_plan` 提交计划（**不点任何批准**）→
引擎启动后观察 gate/human 节点的审批员子代理执行 → 全链路 done。

| 环节 | 结果 | 证据 |
| --- | --- | --- |
| 计划自动审批（不落人工） | ✅ | `orch_plan` 返回 `approval:{approved:true, reason:…}`；`planApprovals[0].note` = `agent-approver: 可批准：…依赖 task→gate→human 方向正确、无环，首波仅含任务…`；项目直接 `running`、`approvedPlanVersion=1` |
| 新项目无 driver 也能审 | ✅ | 项目 `driverLease=null`，审批员通过 `ensureDriver(cwd)` 现建驱动后完成审查 |
| 计划被驳回时会回传理由 | ✅ | 另一项目「速记增强」v4/v5 计划两次被审批员驳回（例如「缺依赖边，质量门禁会先于实现执行」「空容器永不派发」），`next` 带完整驳回理由，项目回 `planning`，approvePlan 未写 |
| 普通 gate 节点由审批员审批 | ✅ | `ap-gate` 派发为 attempt（approver prompt）；真实审批员只读核验产物 + 复跑 check，`orch_submit_result` accepted，节点 `done` |
| 普通 human 节点由审批员审批 | ✅ | `ap-human` 在门禁 done 后被派发，审批员确认「前置门禁 done、产物符合」，claim accepted，节点 `done` |
| 审批链路不写文件 | ✅ | gate/human 节点 `readOnly=true`、scope 空；attempt 证据 `files=[]`、`outOfScope=[]`（只读审批） |
| 项目收口 | ✅ | 5/5 节点 done、根/阶段聚合 `done`；计划审批门禁 `sys:plan-approval-v1=done`（agent 审批） |
| 发现并修复的集成缺口 | ✅ | 首轮 gate 审批员调用 `orch_submit_result` 被拒（`not-claimable-node`，工具只放行 task/review）→ 门禁按 `interrupted`（引擎重载）收口；修复：非 system 的 gate/human 允许 claim（system 计划门禁仍拒），并补 handler→turn-port 集成测试；重试后闭环成功 |

**结论**：人工门禁已改为「子代理审批员」审批——有通过/驳回+理由、有审计、失败时回退人工；
计划审批与节点门禁两条链路都在真机上跑通（含一次审批员驳回计划并让规划代理改计划的真实回合）。

**P6-17 审批审计与可见性补充（2026-11-21 15:47–15:50，真实引擎 + Computer Use）**

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 审批结果记录 | ✅ | 计划：`planApprovals[0]`（note=`agent-approver: …`）；节点：`attempt.claim`（通过理由）+ 节点 done；驳回时 `blocked(gate-rejected)` |
| 审批员思考过程在节点对话可见 | ✅ | 计划门禁 `sys:plan-approval-v1` 绑定审批员会话（`chatSessionId=be6bba7e…`），点「打开节点会话」看到完整探索过程（13 步）；`门禁：审计产物检查` 对话显示审批员读文件/跑 check/提交的 4 步过程 |
| 日志记录结果 + 会话 ID | ✅ | `agent.log`：`approval:plan:approve`（actor.id=审批员会话、detail.sessionId、reason）、`approval:node:approve`×2（actor.id=会话、attemptId、summary、result.ok） |
| 端到端 | ✅ | 项目「审批审计验证」5/5 节点 done：task → gate（审批）→ human（审批），全程无人工点批准 |
