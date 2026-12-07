# MD 文档输入框 + 消息卡片 MD 渲染（md-composer）设计

- 日期：2026-12-07
- 状态：已确认，待实现
- 目标仓库：`deepseek-harness-plugin`
- 产物：新插件 `md-composer/`（包名 `@liyuera/dsh-md-composer`）

## 1. 需求

1. 现有 DSH 对话输入框增强为「Markdown 文档输入框」：写得像文档，所见即所发。
2. 发送后的用户消息卡片支持渲染 Markdown（GFM 子集）。
3. **现有功能保持不变**：附件、`@` 引用、slash 命令、权限、模型选择、队列/插话、
   Enter / Shift+Enter / Esc Esc 键位、草稿持久化、移动端键盘行为全部继续走宿主原路径。

## 2. 约束与事实（来自运行中的 DSH 源码）

- 输入框是 `@deepseek-ai/dsh-client-ui-conversation` 拥有的 Lexical 富文本编辑器，
  草稿以纯 Markdown 文本提交（`InputState.draft`），官方 API：
  `InputActions.captureInsertion(): { start, end, draftRev }`、
  `insertText(text, span)`（按录屏坐标替换选区）、`setDraft(text)`。
- `conversation.composer.bar` 是 `single` 槽且 `replaceRisk: shadows-shipped-ui`：
  替换它等于重写附件、引用、slash、权限、模型、队列、移动端键盘、草稿恢复。
  **不采用。**
- Slot 注册语义（`ui-slots` 运行时）：同一 `key`/`id` 的注册按 `priority` 升序排序，
  **priority 最低者渲染**；内置渲染器注册在 priority 100。
- 用户消息正文统一经 `conversation.user.text` Factory 渲染；其正文节点由
  session 作用域的 keyed 槽 `conversation.user.text.node` 按节点 id 渲染，
  内置 `text` 渲染器 priority = 100。
  该 Factory 同时服务于：Transcript 用户气泡、待发送回显、队列预览、`/goal` 输入回显。

## 3. 架构

纯 Client 半边插件（无 Host 路由），三个官方扩展点：

| # | 扩展点 | 注册 | 作用 |
|---|---|---|---|
| 1 | `conversation.input.left` | `id: md-composer.toolbar`, order 18 | 输入框工具行「MD」按钮 + 格式浮层 |
| 2 | `conversation.input.dock` | `id: md-composer.preview`, order 30 | 输入框上方实时 MD 预览面板（可收起） |
| 3 | `conversation.user.text.node` | `key: 'text'`, priority 0 | 覆盖内置纯文本渲染器 → GFM 渲染 |

不改宿主组件、不替换 `conversation.composer.bar`、不注册键盘拦截。

### 3.1 格式动作（走官方 `inputActions`）

按钮 `onMouseDown` 一律 `preventDefault()`，保证 Lexical 选区与焦点不被抢走。
点击动作时：`span = actions.captureInsertion()` →
`actions.insertText(transform(format, draft, span.start, span.end).replace, span)`。

`transform()` 是纯函数（可单测），支持：加粗、斜体、删除线、行内代码、代码块、引用、
无序列表、有序列表、任务列表、标题 H1–H3、链接、GFM 表格、分隔线。
空选区时插入占位模板；多行选区逐行加前缀。

### 3.2 实时预览面板

- 数据：槽的 owner props `InputZone.input.draft`（宿主推送，不需要自己订阅）。
- 渲染：与消息卡片共用同一 MD 渲染器 → 预览即发送后的样子。
- 头部：字数 / 行数 / 块数、复制 MD、收起。
- 面板 `max-height: 34vh`，内部滚动；表格与代码块横向滚动。
- 开关状态：模块级 store + `localStorage`（`dsh.md-composer.v1`，按全局存）。

### 3.3 用户卡片 MD 渲染

组件 `MarkdownUserText` 取 `node.data.display ?? node.data.text`，`parseMarkdown()` 后渲染。

- **双布局模式**：`useLayoutEffect` 里向上探测祖先的 `white-space`；
  遇到 `nowrap`（队列预览的 `-webkit-line-clamp` 容器）→ 行内紧凑模式，避免把
  队列行撑成多行；否则文档模式。首帧前切换，无可见闪烁。
- **块**：标题 1–6、段落（软换行保留为 `<br>`）、嵌套有序/无序列表、任务列表（只读
  勾选框）、引用、围栏代码块（语言标签 + 横向滚动）、GFM 表格（对齐 + 横向滚动）、
  分隔线。
- **行内**：粗体、斜体、粗斜体、删除线、行内代码、链接、`<autolink>`、裸 URL、
  图片（仅 `http(s)`）、反斜杠转义。
- **安全**：只用 `React.createElement` 构建，零 `innerHTML`；链接协议白名单
  `http/https/mailto`，其余降级为纯文本；解析异常兜底原始文本。
- 纯文本消息渲染结果与现状一致（无额外 margin、无字号变化）。

### 3.4 开关

工具栏浮层底部两个开关，全局持久化：

- **实时预览**：控制 3.2 面板显示。
- **卡片 MD 渲染**：关闭时 `conversation.user.text.node` 的 `text` 渲染器回落为纯文本
  （仍然注册，便于随时切回）。

## 4. 文件结构

```
md-composer/
├── package.json              dsh.bundle.patch + dsh.client（web, immediately, inject ui-conversation）
├── cordis.patch.yml          insert 行 id: md-composer
├── index.js                  export function apply() {}（Host 半边留空）
├── client.js                 构建产物（loader 懒加载 CJS，提交进仓库）
├── icon.svg
├── README.md
├── scripts/build-client.mjs  按 manifest 把 src/client/*.js + src/shared/*.js 拼成 client.js
├── src/client/manifest.json
├── src/client/*.js           有序段：locale、store、toolbar、preview、user-card、register
├── src/shared/markdown.js    纯解析 + 渲染（ESM，构建时去 export 内联）
├── src/shared/format.js      纯格式改写函数
└── test/*.test.mjs           node --test：parser、渲染、格式、产物新鲜度
```

`client.js` 是生成物：DSH 浏览器模块加载器只接受单文件懒加载 CJS
（`window.__ModuleLoader__.load({ id, factory(require) {...} })`），
工厂内只能 `require('react')` 等基线模块，不能用仓库相对 import。

## 5. 样式

- 只用 `--dsw-alias-*` token（`bg-layer-1/2`、`bg-overlay`、`border-l1/l2`、
  `label-primary/secondary`、`brand-primary`、`state-*`），不写死颜色。
- 全部 class 以 `dmd-` 前缀命名，`<style data-plugin="md-composer">` 由 `ctx.effect`
  注入并在卸载时移除。

## 6. 验证

1. `node --test test/*.test.mjs`：GFM 表格、嵌套列表、围栏代码、转义、危险链接、
   格式改写的边界（空选区 / 多行 / 行首）。
2. `node scripts/build-client.mjs --check`：产物是否最新。
3. 运行中的 GUI（`http://127.0.0.1:49413`）：
   - 工具栏按钮与浮层位置、主题适配；
   - 预览面板随草稿实时更新；
   - 历史用户消息（含表格/代码块）按 MD 渲染，普通消息外观不变；
   - 附件按钮、`@`、slash、权限、模型、发送/停止仍正常。
4. 不向当前会话发送测试消息（会污染用户会话与消耗额度）；必要时新建会话验证发送链路。

## 7. 风险与兜底

| 风险 | 兜底 |
|---|---|
| DSH 升级后 `conversation.user.text.node` 节点结构变化 | 取不到 `node.data` 时回落原始 `raw` 文本，渲染不崩 |
| 队列预览里文档型消息变高 | `white-space: nowrap` 祖先探测 → 行内紧凑模式 |
| 浮层被 composer 裁剪 | 优先 `ReactDOM.createPortal`；模块表无 `react-dom` 时退回 `position: fixed` |
| 覆盖内置渲染器被上游改回（priority 变化） | 移除插件即恢复官方渲染；`cards` 开关可随时关闭 |

## 8. 明确不做

- 不替换 `conversation.composer.bar`，不重写编辑器。
- 不注册任何全局键盘快捷键。
- 不渲染原始 HTML（`<div>` 等按转义文本显示）。
- 不做斜杠命令扩展、不做文档模式大弹层（列为后续可选）。
