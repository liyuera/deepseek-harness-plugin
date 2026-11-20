# quick-notes（P5-05 端到端示例）

零依赖最小笔记应用，作为编排台端到端验收的工作区：

- 一句话需求 → 主控会话 `orch_scan`/`orch_plan` 拆计划
- 人工审批计划门禁
- 引擎派发子代理执行（写 `app.js` 等）
- check 命令：`node --test examples/quick-notes/app.test.mjs`
