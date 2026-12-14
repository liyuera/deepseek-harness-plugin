# src/client — client 半边手写源码

`client.js`（仓库根）是**构建产物**，不要直接改它。这里的段文件（segment）按
`manifest.json` 的顺序拼进 DSH 单文件产物的 `factory(require)` 闭包：

```js
window.__ModuleLoader__.load({
  id: '@liyuera/dsh-orchestrator',
  factory(require) {
    /* 00-header 的注释在 loader 调用之前 */
    … 10-bootstrap + shared/panel-surface + 20-pubsub + … + 140-panel-css …
  },
})
```

DSH 的浏览器模块加载器只接受单文件懒加载 CJS，`factory` 内的 `require` 只能拿宿主
模块表（`react` 等），不能相对 import，所以只能用「有序段 + 构建拼接」的方式组织源码。

## 段 / 清单

- `manifest.json`：`header` 是 loader 调用前的文件头注释；`body` 是 factory 体内的有序段。
  - `{ "file": "10-bootstrap.js" }` 拼入一个手写段；
  - `{ "shared": "panel-surface" }` 在当前位置把 `src/shared/panel-surface.js` 去掉
    行首 `export ` 后内联（shared 是 host/client 共用的纯逻辑，唯一源码在 `src/shared/`）。
- 段文件是**片段**，不是独立模块：它们共享同一个闭包作用域（`const`/`function` 互相可见），
  顺序有语义（后面的段可以引用前面定义的 `const`）。`140-panel-css.js` 末尾包含 factory 的
  `return { inject, apply }`，因此单文件 `node --check` 会报 `Illegal return statement`，属正常。
- 新增段时同时更新 `manifest.json`；新增 shared 模块时只在 `src/shared/` 写一份，再用
  `{ "shared": … }` 注入。

## 构建

```sh
npm run build:client    # 生成仓库根 client.js
npm run check:client    # 只校验是否最新
npm run watch:client    # 监听 src/client + src/shared 自动重建
npm test                # test/client-build.test.js 会挡住忘记构建的改动
```

构建规则见 `scripts/build-client.mjs`：shared 模块**不重排缩进**（避免破坏模板字符串语义），
只在块首尾加 `BEGIN/END inlined src/shared/<name>.js` 标记，测试靠这些标记校验内联完整性。

版本号也由构建注入：`10-bootstrap.js` 的 `ORCHESTRATOR_VERSION = '__ORCHESTRATOR_VERSION__'`
会在生成 `client.js` 时替换成 `package.json` 的 `version`（新项目落地页的版本徽标用它）。
升级版本只改 `package.json`，不要手写第二份版本号。

## 与 shared 的边界

- `src/shared/`：纯逻辑（状态机、AX、i18n、画布适配、DX、详情模型、权限识别），
  Node 可直接 import 测试，host 侧也可复用；**不要在 client 段里再手抄一份**。
- 文件链接 → 面板内预览的桥在 `src/shared/file-link.js`：`dsh-resource://file/…` 地址解析、
  「没有在屏会话」错误判定、`openResource` 兜底（`createFilePreviewBridge`）。client 只做
  「服务就绪时 install / 面板挂载时 arm」和弹窗渲染；宿主读文件走 `GET /api/orchestrator/file`。
- `src/client/`：浏览器专属（React 组件、shadow DOM 画布引擎、CSS/模板、请求/订阅胶水）。
- 画布 stage 模板与 CSS 仍与 `docs/superpowers/mocks/orchestrator-ui.html`（v0.4 冻结）同源，
  改原型时手工同步 `100-panel.js` / `140-panel-css.js`。
