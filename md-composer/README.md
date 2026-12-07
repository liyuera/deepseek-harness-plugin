# MD 文档输入框（md-composer）

给 DSH 的对话输入框加上 **Markdown 文档化**能力，并让**发送后的用户消息卡片**按 GFM 渲染。
所有增强都走官方插槽，**不改宿主输入框、不拦截键位**：附件、`@` 引用、slash 命令、权限、模型、
队列/插话、`Enter`/`Shift+Enter`/`Esc Esc`、草稿持久化全部保持原样。

## 三块能力

| 能力 | 扩展点 | 说明 |
| --- | --- | --- |
| 格式工具条 | `conversation.input.left`（id `md-composer.toolbar`，order 18） | 输入框工具行多一个「MD」按钮，点开是 15 个格式动作：加粗、斜体、删除线、行内代码、代码块、引用、无序、有序、任务列表、H1–H3、链接、表格、分隔线。再次点击同一动作即取消格式。 |
| 实时预览 | `conversation.input.dock`（id `md-composer.preview`，order 30） | 输入框上方可收起的预览面板，直接读 `InputZone.input.draft`，与消息卡片**共用同一个渲染器** → 所见即所发。头部有字数/行数/块数、复制 MD、收起。 |
| 卡片 MD 渲染 | `conversation.user.text.node`（key `text`，priority 0） | 覆盖内置纯文本渲染器（内置注册在 priority 100，`lowest renders`）。Transcript 用户气泡、待发送回显、队列预览、`/goal` 输入回显**一处覆盖、四处生效**。 |

格式动作不是模拟按键，而是走宿主的公开输入 API：
`inputActions.captureInsertion()` 取选区 → 纯函数改写 → `inputActions.insertText(text, span)` 写回草稿。
按钮在 `mousedown` 阶段取消默认行为，所以 Lexical 的选区与焦点不会被抢走。

## 用法

1. 选中一段文字（不选也行），点输入框里的 **MD**。
2. 在浮层里点一个动作；浮层保持打开，方便连续套用。
3. 需要边写边看时打开 **实时预览**；面板里能直接「复制 MD」。
4. 两个开关是全局偏好（`localStorage` 键 `dsh.md-composer.v1`）：
   - **实时预览**：默认关。
   - **卡片渲染 MD**：默认开；关掉后用户消息立刻回到内置纯文本渲染，方便对照原文。

## 支持的 Markdown

块级：ATX 标题 1–6、段落（段落内换行即 `<br>`）、围栏代码块（带语言标签与横向滚动）、
引用、有序/无序嵌套列表、任务列表（只读勾选框）、GFM 表格（列对齐 + 横向滚动）、分隔线。

行内：粗体、斜体、粗斜体、删除线、行内代码、`[文本](链接 "标题")`、`<autolink>`、裸 URL、
图片（仅限 `http(s)`）、反斜杠转义。

**安全边界**：只用 `React.createElement` 构建，零 `innerHTML`；链接协议白名单
`http`/`https`/`mailto`，相对地址与 `javascript:`、`data:` 一律降级为纯文本；
不渲染原始 HTML（`<div>` 按转义文本显示）。解析异常时回落原文，不让卡片崩掉。

**单行容器降级**：队列预览是 `white-space: nowrap` 的单行裁剪容器。渲染器在首帧前探测祖先布局，
遇到 `nowrap` / `-webkit-line-clamp` 就切到行内紧凑模式（`# 标题` → 粗体、`- a` → `• a`），
不会把队列行撑成多行。

## 安装

```sh
# 本地目录（开发用，改完重新 build:client 后刷新页面）
dsh plugin --profile desktop add link:/绝对路径/deepseek-harness-plugin/md-composer
```

也可以在 GUI「设置 → 插件 → 添加插件」里填包名或本地路径。
这是一个**纯 Client 半边**插件（`index.js` 的 `apply()` 是空的）：宿主侧 HMR 会即时接受安装，
浏览器页面需要在**重开窗口/刷新页面**后加载新的 client 行；从那以后改 `client.js` 只要重新构建再刷新即可。

## 开发

```sh
npm test          # parser / 渲染器 / 格式改写 / 产物新鲜度 / 装载冒烟（34 条）
npm run build:client
npm run check:client
```

`client.js` 是**生成产物**：DSH 的浏览器模块加载器只接受单文件懒加载 CJS
（`window.__ModuleLoader__.load({ id, factory(require) {...}) }`），factory 里只能 `require('react')`
这类平台模块，不能用仓库相对 import。所以源码分两处：

- `src/client/*.js`：按 `manifest.json` 顺序拼进 factory 闭包的段（locale、store、图标、工具栏、预览、卡片、注册）。
- `src/shared/*.js`：纯逻辑（Markdown 解析/渲染、格式改写），构建时去掉 `export ` 内联，
  同时可以被 Node 直接 import 做单测。

改完任何源文件都要 `npm run build:client`，`test/build.test.mjs` 会在 `npm test` 里拦住忘记构建的改动。

## 限制与兜底

- **覆盖内置渲染器属于 `shadows-shipped-ui`**：DSH 升级后若用户文本节点结构变化，渲染器会退回原始文本
  （`node.data.display ?? node.data.text ?? raw`，取不到就渲染 `raw`），不会白屏。
- 多行 Markdown 被引用胶囊/文件引用切成多个文本节点时，按节点分段渲染——跨节点的代码围栏不会闭合；
  这是宿主文本节点的切分方式决定的，不做猜测。
- 多个连续空格在段落里会被折叠（Markdown 语义）；需要保留空白请用代码块。
- 不做 Markdown 语法高亮、不做 LaTeX、不做 HTML 透传。
