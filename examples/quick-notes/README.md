# quick-notes（P5-05 端到端示例）

零依赖最小笔记应用，作为编排台端到端验收的工作区：

- 一句话需求 → 主控会话 `orch_scan`/`orch_plan` 拆计划
- 人工审批计划门禁
- 引擎派发子代理执行（写 `app.js` 等）
- check 命令：`node --test examples/quick-notes/app.test.mjs`

## 运行

`index.html` 用 `<script type="module">` 加载 ESM 的 `app.js`，**不能用 `file://` 双击打开**
（浏览器对模块脚本做 CORS 检查，`origin null` 会被拒）。用任意静态服务器：

```bash
cd examples/quick-notes
python3 -m http.server 8137
# 打开 http://127.0.0.1:8137/
```

页面能力（由真实编排流程产出）：新增笔记（可带标签，逗号分隔）、按标题/内容搜索、
按标签筛选、一键清除筛选；数据存 `localStorage['quick-notes']`（Note v2：`{title, content, tags}`，
旧版字符串数组会自动升级）。

## 测试

```bash
node --test examples/quick-notes/app.test.mjs   # 17 例：数据层/检索/标签/兼容/表单接线
```
