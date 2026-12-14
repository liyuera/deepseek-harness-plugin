# 会话名词解释（term-explain）

在 AI 回答里划词 → 右键「解释这个词」→ 会话自己派生一个子代理，结合上下文给出结构化释义；
释义会以**常驻高亮 + hover 气泡**留在正文里，并在会话头部的**术语表**按钮里汇总。

## 用法

1. 在**已经生成完**的回答里划选一个词（流式生成中的回答还不能划选）。
2. 在选区上**右键**，选择「解释这个词」。
3. 几秒后：正文里该词被高亮，鼠标悬停出现释义气泡；会话头部的「术语表」按钮出现条数徽标。
4. **悬停**「术语表」按钮打开列表（移开就收）；**点一下**钉住，再点一次关闭，关闭后把指针移开按钮才恢复悬停打开。
5. 列表里点条目跳到原文并**就地展开释义卡片**（找不到原文时给提示，翻到对应分页后自动定位），双击条目移除。
6. 也可以**直接点正文里被高亮的词**展开同一张卡片；点空白、按 `Esc` 或卡片右上角 `×` 收起。
   （`::highlight()` 没有 hover 事件，悬停气泡只是辅助，点击才是稳定入口。）

## 实现要点

- **入口**：`uiConversation.interactions.register({ id:'term-explain' })` 只接管 `contextmenu`
  手势，不碰官方「引用」占用的 `selection` 席位，因此两者可以共存。
- **解释**：`POST /api/term-explain` → `ctx.agents.get(sessionId)` 取会话的 live Agent 作 parent →
  `ctx.subagents.startActivation({ provider:'spawn', delivery:'caller', outputSchema })`。
  `delivery: 'caller'` 让结果只回到路由，不往父会话发完成通知。
- **列表**：按钮在 `conversation.session.header.utilities`，卡片在 `shell.overlay`（头部区域会裁剪
  溢出，所以浮层自带定位，只用按钮的 rect 当锚点）。
- **高亮**：CSS Custom Highlight（`CSS.highlights` + `::highlight()`）画 Range，纯读、不改宿主
  React 树；宿主重渲染或分页后按当前 DOM 去抖重建。标记范围收窄到**当初划词的那条消息**
  （按保存的句子匹配），找不到该消息时只标第一处，避免一个常用词把整篇都点亮。

## 限制

- 每个词一次子代理调用：有延迟（通常几秒）与并发槽限制（默认 8）。
- 每个词会在父会话里留下一条 `subagent/catalog` 记录（不进对话流）。
- 高亮依赖 `CSS.highlights`（Chromium 105+）；内核不支持时降级为「只有列表，没有正文高亮」。
- 会话没有运行中的 Agent（例如只读历史会话）时直接报错，不会发起解释。
- 术语表按会话存在浏览器 `localStorage`（键 `dsh.term-explain.v1`），不进会话日志：
  换浏览器配置或清站点数据会丢，但父子会话各自独立不串词。
- 正文里同一个词出现在多条消息时，只有当初划词的那条（或未匹配时的第一处）会被标记，
  其余位置不标——这是刻意的，避免刷屏。
