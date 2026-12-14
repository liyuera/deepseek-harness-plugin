# 第三层验收：任务子级验收评审节点

> 状态：已实现（存储/引擎/UI/测试）。代码级验证见 §5；真机 GUI 走查需重载插件后按 README「看验收文档」核对（本机 GUI 需 auth URL，未做截图走查）。
> 目标：两层机器验收通过后，不再直接“完成”，而是派发一个**任务子级的独立验收评审节点**，
> 按验收核对项产出图文验收文档；不通过则把任务打回、在原 worker 会话里继续完善，
> 直到验收通过。

## 1. 两层机器验收（现有行为，不改）

| 层 | 执行位置 | 验收内容 |
| --- | --- | --- |
| 第一层 | 隔离副本（`settings.isolateWorktrees`） | 节点 `checks`：`cmd` / `glob` / `file` |
| 第二层 | 合并回主工作区后（`settings.mergeQueue`） | 主工作区重跑节点 `checks` + 项目 `integrationChecks` |

两层都通过，节点当前会直接落 `done`。第三层验收从这里接管。

## 2. 第三层：验收评审节点

### 2.1 触发

- 任务节点在两层机器验收通过、即将/已经落 `done` 时，引擎把它标记为
  `acceptanceStatus: "pending"`，并派发一个 **review 子节点**（`parentId = 任务 id`）。
- 子节点是普通画布节点：可见、可点、有独立会话、详情里能看验收文档。
- 同一任务同时只允许一个验收子节点处于
  `ready/queued/running/verifying`；完成/失败后才会出现下一轮。
- 轮次不设上限，直到验收通过。历史轮次全部保留（累积多个）。

### 2.2 验收子节点收到什么

- 任务契约：名称、意图、写范围、`acceptance` / `acceptanceItems`（核对项）。
- 机器验收结果：两次 `checks`、合并/集成结果、改动文件、attempt id。
- 验收文档必须写到固定路径：
  `.orchestrator/acceptance/<taskId>/round-<n>/report.md`
  截图写到第 n 轮目录下 `round-<n>/shots/`，文档用相对路径引用。
- 子节点只允许写验收文档目录，不改业务代码；用独立会话，不能复用 worker 会话。

### 2.3 验收文档（图文）

固定结构：

1. 验收结论（通过 / 不通过 + 一句话）。
2. 核对项表：`核对项 id | 核对项 | 验证方式 | 结果 | 证据`。
3. 机器验收复核：两层 checks/集成结果。
4. 图文证据：UI/视觉项必须有截图（`![...](shots/xxx.png)`）；非 UI 项可以贴命令输出/文件证据。
5. 不通过项与修复建议。

示例（评审员落盘的 Markdown 结构）：

```markdown
# 验收报告 · 登录页 · 第 1 轮

- 项目：会员中心
- 任务节点：login-page / 登录页
- 被验收 attempt：attempt-3
- 评审时间：2026-12-06 19:30

## 验收结论

**通过**：3/3 核对项通过。

## 核对项

| 核对项 ID | 核对项 | 验证方式 | 结果 | 证据 |
| --- | --- | --- | --- | --- |
| acc:login-page:0 | 表单可提交 | 浏览器实际填写并提交 | 通过 | shots/submit.png |
| acc:login-page:1 | 错误提示可见 | 输入错误密码，观察提示 | 通过 | shots/error.png |
| acc:login-page:2 | 移动端不溢出 | 375px 视口截图 | 通过 | shots/mobile.png |

## 机器验收复核

- 节点 checks：file=pass
- 项目集成 checks：integration-1=pass

## 图文证据

![提交成功](shots/submit.png)
![错误提示](shots/error.png)

## 不通过项与修复建议

无。
```

提交 claim 时附带结构化验收结果：

```json
{
  "status": "done",
  "summary": "验收完成：3/5 通过",
  "acceptance": {
    "verdict": "pass",
    "checklist": [{ "id": "acc:t1:0", "ok": true, "note": "实测 200", "evidence": "..." }],
    "issues": [],
    "docPath": ".orchestrator/acceptance/t1/round-1/report.md",
    "screenshots": [".orchestrator/acceptance/t1/round-1/shots/login.png"]
  }
}
```

引擎校验：文档存在、包含每个核对项 id、结论词、截图文件存在且路径合法；
`verdict=pass` 要求所有必过项 `ok=true`；`verdict=reject` 要求至少一项不通过且 issues 非空。
校验不过 = 评审节点自身验收不过，向评审会话发 continuation 让它修文档/补证据，
最多沿用现有 continuation 轮次上限（5 轮）；耗尽则评审节点 `awaiting-human`，等人工。

### 2.4 通过

- 验收子节点落 `done`，任务 `acceptanceStatus="passed"`。
- 任务的 `done` 保持不变；项目完成判定要求所有任务
  `acceptanceStatus === "passed"`（旧项目没有该字段的按历史完成处理）。

### 2.5 不通过（打回）

1. 验收子节点落 `done`（保留评审结论与文档，作为第 n 轮历史）。
2. 任务 `done → stale(reason=acceptance-rejected)`，写入：
   - `acceptanceStatus="rejected"`
   - `acceptanceFeedback={ reviewId, round, docPath, issues, summary, checklist }`
3. 调度器自动把 `stale` 任务重新入队；新 attempt **复用同一 worker 会话**
   （`chatSessionId` 不变），prompt 里带上一轮验收文档路径与不通过项。
4. worker 修复 → 两层机器验收 → 再派发第 n+1 轮验收子节点。

### 2.6 并发与边界

- “单次派发只有一个”按**任务**维度保证；不同任务的验收评审可以并行（受引擎容量约束）。
- 任务在验收期间被外部漂移/变更集改回 `stale` 时，验收结论以新 attempt 为准；
  评审节点记录 `acceptanceTargetAttemptId`，attempt 不匹配的评审结论只作为历史，不写回任务。
- 验收文档目录在 `.orchestrator/` 下，不参与业务 scope/合并；评审节点在
  主工作区执行（不复制隔离副本），只写该目录，代码改动按越界处理。
- **完成窗口不能算下一轮**：评审节点先落 `done`，`completeReview` 随后才写
  `acceptanceVerdict`/回写任务。`openForTask` 遇到「最新 review done 但 verdict 为空」
  会返回 `review-completing`，不新建轮次；`sweepProject` 遇到同一窗口会用评审 attempt
  的 claim 重放 `completeReview`（按 reviewId 单飞），进程重启后也能补写结论，而不是
  再开一轮。否则同一 attempt 会被重复验收，画布上出现两份都通过的「第 N 轮」。

## 3. 数据字段

任务节点：

| 字段 | 含义 |
| --- | --- |
| `acceptanceStatus` | `null`（未启用/历史） / `pending` / `passed` / `rejected` |
| `acceptanceRound` | 当前轮次 |
| `acceptanceReviewId` | 当前/最近验收子节点 id |
| `acceptanceFeedback` | 打回时写入的评审反馈（进入下一次 worker prompt） |

验收子节点：

| 字段 | 含义 |
| --- | --- |
| `acceptanceOf` | 被验收任务 id |
| `acceptanceRound` | 轮次 |
| `acceptanceTargetAttemptId` | 被验收的 attempt |
| `acceptanceChecklist` | 结构化核对项 `{id,text,verify,required,visual}` |
| `acceptanceVerdict` | `pass` / `reject` / `null` |
| `acceptanceDocPath` | 文档相对路径 |
| `acceptanceScreenshots` | 截图相对路径列表 |
| `acceptanceIssues` | 不通过项 |
| `acceptanceMachine` | 两层机器验收摘要（prompt/详情复用） |
| `acceptanceResults` | 逐条核对结果 `{id,ok,note,evidence}` |
| `acceptanceReviewedAt` | 评审完成时间 |

评审节点 `kind=review`、`parentId=任务 id`（任务子级，画布可见可点）。不新增 depends 边：
调度器按 `acceptanceOf` 守卫，只有被验收任务 `done` 且没有同任务在途验收时才派发；
这样不会把画布依赖方向搅乱，也不会引入 task→review 的环。task 在 kind 契约里仍是叶子，
`domain.validateGraph` 只放行 `acceptanceOf === parent.id` 的引擎产物；计划里的 task 仍按叶子验收。

## 4. 存储与 UI

- 复用现有 `nodes`/`edges`/`attempts`/`evidence` 表，不新增表、不升存储域版本。
- 验收文档作为 `kind=doc` 证据、截图作为 `kind=screenshot` 证据追加进 evidence 链。
- 详情：
  - 任务节点：验收状态、轮次、最近反馈、历史验收子节点列表。
  - 评审节点：核对项结果、验收结论、验收文档（按需读取）、截图。
- 文档读取只走受控路由：按 `reviewId` 读取该节点登记过的文档/截图，不接受任意路径。

## 5. 完成判据与验证记录

1. 单测覆盖：核对项生成、文档校验、通过/打回、同会话重跑、多轮累积、单任务单飞、完成窗口不重复开轮。→ `test/acceptance-review.test.js`（11 条）。
2. 合并队列路径同样在第二层通过后创建验收子节点。→ 同文件「合并队列第二层通过后同样创建验收子节点」。
3. 项目完成判定等所有任务验收通过；验收中/打回中项目不完成。→ `completionReady` 的 `acceptance-pending` 分支 + 测试「完成判定」。
4. 文档读取只按验收节点登记路径；越界拒绝。→ `test/routes.test.js` acceptance doc route 用例。
5. `npm test` 全绿（781）；`npm run check:client` 通过；详情面板代码包含验收区块、文档读取路由、核对项卡片与截图渲染（`test/ax-contract.test.js` 静态契约）；真机视觉走查待重载插件后在 GUI 里点开验收子节点确认。
   核对项在 404px 详情面板里用单列卡片（`orch-acc-check`）而不是表格：一条核对命令常有几百字符且无空格，`table-layout:auto` 会按它的最大内容宽度分配列宽，把 ID/结果列挤成一字一行并让整表横向溢出（2026-12-07 修复）。

## 6. 已知边界

- 验收轮次不设上限，但仍受项目 attempts 预算/熔断与评审节点自身 5 轮 continuation 约束；评审员 5 轮仍交不出合法文档 → 评审节点 `awaiting-human`。
- 验收文档在 `.orchestrator/` 下，不参与业务 scope/合并/漂移锁；文档/截图通过 evidence 表登记，详情按验收节点读取。
- “单次派发只有一个”按**任务**维度；不同任务的验收评审可并行（受引擎容量约束）。
