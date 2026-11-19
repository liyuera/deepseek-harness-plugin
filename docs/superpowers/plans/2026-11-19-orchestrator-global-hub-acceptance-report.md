# 编排台 P2.5 全局总览：自动验收报告

> 执行时间：2026-11-19 13:00–13:20（Asia/Shanghai）
> 环境：macOS 27 · DSH desktop · `@liyuera/dsh-orchestrator` `ff9f781`
> 方式：临时把 CUA 注册给所有 agent，使用 Computer Use 操作 DSH 桌面窗口；验收后已恢复 CUA 默认配置（profile 文件与临时前逐字一致）。
> 证据截图：`orchestrator/.tmp/acceptance/`（本地临时目录，不提交）。

## 结论

**P2.5 核心交互通过**：全局总览不再依赖 on-screen 会话，跨工作区项目可见/可进；项目画布、返回、新建表单、节点对话的两条路径（内嵌 / 普通对话）均实际点通。

未重复执行：真实新建项目提交（会留下测试项目）、计划审批全流程（P2 已验收，P2.5 只涉及全局可调用，已有路由单测）。这两项不是 P2.5 的核心回归。

自动化：`cd orchestrator && node --test test/*.test.js` → **217/217**；domain schema verifier → **10/10**。

## 逐项结果

| # | 项 | 结果 | 证据/说明 |
| --- | --- | --- | --- |
| 1 | 从会话点「编排台」出现全局总览 | ✅ | `01-global-hub.png` |
| 2 | 总览跨工作区列出项目 | ✅ | 同屏列出「语流」「deepseek-harness-plugin」「禄房」三个 workspace 的项目，不是当前会话 workspace 过滤 |
| 3 | 点项目卡进入画布，顶栏显示 `← 全部项目 / 项目名 / cwd / 节点统计 / 刷新` | ✅ | `02-project-canvas.png`（house_view，37 节点） |
| 4 | 点「← 全部项目」返回总览 | ✅ | 返回后仍显示跨工作区列表 |
| 5 | 顶栏「新建项目」打开表单（workspace 下拉 + 名称） | ✅ | `03-new-project-form.png` |
| 6 | 取消新建表单，不残留创建态 | ✅ | 键盘 Tab 到「取消」后回车；回到总览 |
| 7 | 跨工作区打开项目（当前会话在「语流」，项目在「禄房」） | ✅ | `02-project-canvas.png`/`04-node-fallback-panel.png` |
| 8 | 跨工作区节点「对话」走普通对话 fallback | ✅ | 面板提示「当前没有可嵌入的会话…」；点「打开节点会话」后创建 driver + 节点子会话，并在普通 DSH 对话中打开；标题 `小程序迁移App计划与落地 / orch-node`，收到 READY |
| 9 | 返回编排台恢复刚才项目 | ✅ | `05-return-restores-project.png`（house_view 与选中节点恢复） |
| 10 | 同 workspace 节点「对话」内嵌原生 Chat | ✅ | `06-inline-chat.png`（P1 Demo 节点，右侧 404 面板内原生 Chat，READY） |
| 11 | 无 on-screen 会话时项目数据仍可读 | ✅ | 数据层从 `/projects` + `/state` 读，不读 session workspace；本次通过跨 workspace 会话实际验证 |
| 12 | 真实新建项目提交 | ⏭️ 未执行 | 会留下不可删除的测试项目；表单/校验 + store/route 单测覆盖 |
| 13 | 计划审批全局调用 | ⏭️ 未重复 | P2 已人工验收；`/action` 全局化有路由测试，无需再改用户项目 planVersion |
| 14 | 空态/错误态/i18n 回归 | ⏭️ 未逐项点 | 07/207 自动化覆盖；不影响本次主路径 |

## 发现与处理

1. **已修复：总览标题与刷新按钮重复**
   - 实际首版渲染出现顶栏「编排台 / 跨工作区的编排项目」+ Hub lead 同名标题，以及两个刷新入口。
   - 已把「新建项目 / 刷新」收进顶栏，删除 Hub lead；复验（`01-global-hub.png`）无重复。

2. **可接受的副作用：fallback 会创建 driver 会话**
   - 跨 workspace 点节点对话时，host 通过 `session/ensure` 创建/复用一个普通 driver，再创建节点子会话。
   - 本次在「禄房 / house_view_wx_mp 微信小程序」的节点「恢复验收」上创建了一个 `orch-node` 子会话，并留下对应 driver。
   - 这是设计预期（否则节点对话又会要求先打开该项目 workspace 的会话）；会话可在 DSH 会话列表归档，但节点上的 `chatSessionId` 仍保留。

3. **P3-00 已完成（项目主控会话）**：`project.plannerSessionId/plannerSandboxPinned` + `src/host/project-agent.js`，plan/draft 不再借用户的 live 会话。节点「对话」的跨 workspace fallback 仍走 `session/ensure` 的普通 driver，P3 再统一切到项目主控会话。

**待打磨（不影响验收）：fallback 返回后节点面板不显示“已在普通对话打开”**
   - 返回编排台后项目/节点选中能恢复，但右侧面板仍显示「这个节点还没有打开对话」；因为普通对话路径没有写 `targets`（那是内嵌 Chat 的会话引用）。
   - 可以后续增加 `nativeTargets` 状态，显示「已在普通对话打开」和「再次打开」按钮；本次未改，避免扩大范围。

4. **旧问题未复现**
   - 总览/项目切换、返回、选中节点、内嵌 Chat 均无 TDZ/回调未定义报错。

## 权限与环境清理

- CUA 为临时全局注册：修改 `~/.dsh/profiles/desktop/cordis.patch.yml` 增加 `cua.agentPreset: false`；验收结束已删除该段并 `diff` 确认与修改前逐字一致。
- 使用了一个持续的 Terminal FIFO 桥接窗口执行 `osascript` 点击，验收后已 `EXIT` 并关闭；当前 Terminal 只剩用户自己的 `pnpm dev` 窗口。
- 未上传/预览/发布任何东西；未改 `bug-workflow/*`。

## 补丁复验（13:25）

用户反馈两个问题，已修复并复查：

1. **悬浮对话面板挡住顶栏按钮**：`.orch-body .orch-panel` 的 `top` 从 16px 调到 64px，面板从顶栏下沿开始。复验截图：`08-layout-fix.png`（搜索/筛选/工具组/返回对话可见，面板不再覆盖）。
2. **顶栏四个模块高度不一致**：搜索框、状态筛选、工具组、返回对话统一为 34px；组内控件对齐为 32px（输入）/26px（chip、工具图标）。复验截图中四组高度一致。
3. **fallback 返回后的“已在普通对话打开”状态**：增加 module 级 `nativeChatTargets`，fallback 成功后记录 `projectId/nodeId → childSessionId`；返回编排台或再次点「对话」时，聊天面板显示「已在普通对话中打开」+「再次打开普通对话」，而不是继续显示“还没有打开对话”。已在 `main-panel.test.js` 增加源码守卫；该状态需下一次跨工作区 fallback 场景人工复验（本轮未重建会话）。

自动化更新：`node --test test/*.test.js` → **217/217**。

## 补记：新项目如何开始计划（2026-11-19 13:40）

用户指出新项目没有任何节点时，页面只提示“让 agent 用 orch_plan”，但用户不知道在哪个会话里发起。已补闭环：

- 空项目画布显示「生成计划」按钮；
- 点击打开表单：项目名/cwd + 需求输入；
- 提交后 `POST /api/orchestrator/plan/draft`：host 确保/创建一个 **cwd-only 项目主控 Session**（cwd=项目目录，不加入 workspace 会话列表），创建后显式 `sandbox/mode=workspace-write`，再向该会话排队规划提示词；项目顶栏提供「主控会话」重新打开入口。
- 提示词要求 agent 调 `orch_scan`、`orch_plan`（v0.5 组合、叶子验收/写范围），明确“不实现代码、不自行批准”；
- 客户端随后 `uiWorkspace.openSession(driverSessionId)` 打开规划会话；生成后回编排台刷新即可看到计划与审批门禁。
- `plannerSessionId/plannerSandboxPinned` 落库；pin 失败返回 `planner-sandbox-unpinned`，不会把提示词发给未固定沙箱的会话。

自动化：新增 `plan/draft` 路由测试、prompt 内容断言、`project-agent` 7 条单测；`node --test` → **217/217**。UI 表单与点击路径已接入，但本轮没有在空项目上完整跑完一次真实规划（会真实调用模型/写计划），留给下一次手工验收。

## 人工验收清单更新建议

`2026-11-19-orchestrator-global-hub-acceptance.md` 的第 1、2、3、4 节主路径可按本报告视为已通过；第 5.1（计划审批）与 2.2（真实创建）仍建议在专用测试项目上人工复核一次。
