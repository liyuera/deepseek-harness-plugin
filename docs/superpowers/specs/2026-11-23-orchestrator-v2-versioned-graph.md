# 编排台 v2 目标架构：需求—任务—证据—审批四层版本化图

- 状态：设计稿（第一阶段 P1–P6 已交付；本文定义结构性升级 S1–S7）
- 关联：[`2026-11-17-orchestrator-design.md`](<2026-11-17-orchestrator-design.md>)（v1 行为规格）、[`../plans/2026-11-21-orchestrator-p6-subscription-plan.md`](../plans/2026-11-21-orchestrator-p6-subscription-plan.md)
- 目标：把「一次性任务树 + 人工冻结 + 波次派发」升级为「需求—任务—证据—审批四层版本化图」，所有自动化围绕**变更集与失效传播**运转。

## 0. 判断：10 条缺口收敛为 4 个根因

| 用户缺口 | 根因 | 归属 |
| --- | --- | --- |
| 1 自动审批与人审冻结冲突 | 只有门禁，没有策略/风险/绑定；审批=模型自证 | **S3** |
| 2 需求变更改树而非版本化 | 数据模型只有「当前树」，无版本/变更集/需求层 | **S1** |
| 3 重开与完成量重算 | 无证据失效模型，完成量按节点计数 | **S1**（失效）+ **S2**（证据） |
| 4 审查验收不自证 | 检查由宿主执行（已有），但缺只读验收、盲评、交叉验证 | **S2** |
| 5 证据防伪/可复现 | 证据只是 attempt 附件，无内容寻址/环境锁/哈希链 | **S2** |
| 6 自动修复上限 | 重试分类/上限已有，缺异常队列与副作用幂等键 | S4 |
| 7 合并事务语义 | 有 per-attempt 隔离与 scope 回写，缺合并队列/锁定/集成验证 | S4 |
| 8 质量门禁与抽样 | 无度量与抽样审计 | S5 |
| 9 UI 围绕变更 | 画布/证据卡已有，缺版本轴/变更集/失效标记 | S6 |
| 10 安全信任根 | bearer+CAS 已有，缺审批 token 分离/nonce/内容绑定 | **S3**（绑定）+ S7（通道） |

**只补三项**（与用户判断一致）：S1 版本化树+变更集+追踪矩阵+失效传播；S2 独立验证器+证据链+只读验收；S3 策略引擎+风险分级+审批执行分离。S4–S7 是这三者的下游能力。

## 1. 现状审计（以 `92bc271` 为准）

| 论点 | 现状证据 | 结论 |
| --- | --- | --- |
| 树版本化 | `project.planVersion` 只是计数器；`submitPlan` 按 id 原地 upsert、取消旧门禁；无快照/diff/变更集 | **缺** |
| 需求层 | 无 requirement 实体；`intent`/`acceptance` 是自由文本；无追踪矩阵 | **缺** |
| 自动审批 | `plan-approver` 单会话 reviewer，`by:'agent'`；无规则、风险分级、内容哈希、nonce、过期；审批员与拆树者同模型 | **部分** |
| 失效传播 | `impact.js` 三类影响 + `propagation.js` 标 `stale`，但靠人工批准 per-node proposal 触发；无树级失效闭包 | **部分** |
| 验收 | `acceptance.js` 权重/阈值；`checks.js` 由宿主进程执行（天然独立于开发会话） | **已有基础** |
| 证据 | attempt 内联 `evidence`（文件/删除/越界/diffStat/checks），无内容寻址、环境锁、重放、哈希链 | **部分** |
| 重试/异常 | `retry.js` 分类+上限；`recovery.js` 冷恢复；无异常队列、无副作用幂等键 | **部分** |
| 合并 | 隔离副本 + scope 校验回写 + baseline 哈希冲突检测；无合并队列/验收后锁定/集成验证 | **部分** |
| 度量/抽样 | 审计文件齐全（engine/human/ui/agent/system），无质量指标 | **缺** |
| 安全 | bearer + 版本 CAS；`orch_submit_result` 可提交 claim；无审批/执行通道分离 | **部分** |

## 2. 目标数据模型

### 2.1 四层与不变量

```
需求 Requirement ──link──▶ 任务节点 Node ◀──edge── Node
        │                      │  acceptanceItems（稳定 id + 权重）
        │                      ▼
        └──trace──▶ 证据 Evidence（内容寻址 + 哈希链 + 环境锁）
                               │
                               ▼
                     审批 Decision（绑定 subjectHash + nonce + 过期 + 策略版本 + 审批者身份）
```

- **I1** 树只能通过变更集改变：任何 spec 字段变化 = 一条 `changeset` + 一条生效的 `decision`。
- **I2** 版本只增不改：`treeVersions` 记录哈希与快照；`hash` 覆盖 spec 投影，不含运行时字段。
- **I3** 证据只增不改：内容寻址 + 逐条 `prevHash` 哈希链；失效用 `status=stale` 标记，不删除。
- **I4** 审批只增不改：绑定 `subjectHash`（树哈希+checks 哈希+变更集），记录策略版本、审批者身份、nonce、过期时间；执行前复核，单次消费。
- **I5** 审批者 ≠ 作者 ≠ 执行者 ≠ 验收者：身份在 `decision`/`attempt`/`evidence.producer` 中留痕，代码拒绝同一身份自证。
- **I6** 完成量 = Σ有效验收项权重 / Σ验收项权重；失效沿依赖闭包与容器向上传播。
- **I7** 需求可双向追踪：需求项 → 节点 → 写范围 → 验收项 → 证据；缺链由策略规则升级。
- **I8** 所有自动化动作（自动批准/自动重跑/自动合并）写审计，审计记录引用 decision/attempt/evidence id。

### 2.2 需求层（`requirements` 表，键 `${projectId}/${requirementId}`）

```js
{ requirementId, projectId, statement, status: 'active'|'dropped'|'superseded',
  priority: 'must'|'should'|'could',
  acceptance: [{ id, text, weight }],           // 需求级可验证标准
  source: { kind:'user'|'agent', sessionId, messageId }, // 来源
  supersededBy, droppedReason,
  createdAt, updatedAt }
```

节点新增两个可选字段：`requirementIds: string[]`；`acceptanceItems: [{id,text,weight,requirementId?}]`（缺失时由 `acceptance` 派生 `acc:<nodeId>:<index>`，权重 1）。

### 2.3 树版本（`treeVersions` 表，键 `${projectId}/${version}`）

```js
{ version, projectId, parentVersion, changesetId, hash, checksHash,
  nodeCount, leafCount, snapshot: { nodes:[…], edges:[…] },
  approval: { decisionId, contentHash } | null, createdAt }
```

`hash` 覆盖的 spec 投影：节点 `{id,parentId,kind,cat,name,intent,acceptance,acceptanceItems,scope,readOnly,checks,targetNodeId,requirementIds,order,contract,artifact}` 与边 `{id,from,to,type}`，按稳定键排序后哈希；**不含** status/会话/attempt/时间戳/估算。`checksHash` 只覆盖 checks 投影（审批冻结用）。版本只在「计划提交 / 变更集应用 / 人工确认的结构变更」时 bump，状态流转不 bump。

### 2.4 变更集（`changesets` 表，键 `${projectId}/${changesetId}`）

```js
{ changesetId, projectId,
  kind: 'initial-plan'|'plan-revision'|'requirement-change'|'manual-edit'|'propagation',
  baseVersion, toVersion,
  status: 'draft'|'pending-approval'|'applied'|'rejected'|'superseded',
  ops: [{ op:'add-node'|'update-node'|'remove-node'|'add-edge'|'remove-edge',
          nodeId/edgeId, fields?: string[], before?: object, after?: object }],
  counts: { added, updated, removed, edgesAdded, edgesRemoved },
  changeClass: 'spec'|'contract'|'structure'|'scope'|'impl'|'evidence',
  requirementDelta: { added:[…], updated:[…], removed:[…] },
  impact: { direct:[nodeId], scopeConflict:[{nodeId,paths}],
            downstream:[{nodeId,distance,via}], containers:[nodeId],
            counts:{…} },
  risk: { class:'low'|'medium'|'high'|'critical', tags:[…], reasons:[…] },
  contentHash, author: { kind, id },
  decisionId, appliedAt, effect: { staleNodes:[…], progressBefore, progressAfter } | null,
  createdAt, updatedAt }
```

### 2.5 证据（`evidence` 表，键 `${projectId}/${evidenceId}`）

```js
{ evidenceId, projectId, nodeId, attemptId, acceptanceIds: [],
  kind: 'test'|'coverage'|'diff'|'screenshot'|'doc'|'log'|'build'|'schema'|'review',
  contentHash, size, mime, inline: string|null, path: string|null,
  producer: { kind:'agent'|'engine'|'human', sessionId, model, label },
  nodeVersion, treeVersion,
  envLock: { os, node, depsHash, image, seed, networkMock, envAllow: {} },
  commandHash, seed, capturedAt,
  status: 'valid'|'stale'|'superseded'|'rejected',
  staleReason: { code, message, at } | null,
  supersedes, prevHash, recordHash }
```

`recordHash = sha256(canonical(record 去掉 recordHash))`，`prevHash` = 同项目上一条 `recordHash`，形成可校验的追加链。有效性 = `status==='valid'` 且 `evidence.nodeVersion >= node.version`；节点 spec 变更或上游失效 → `stale(evidence-stale / upstream-changed)`。

### 2.6 审批决策（`decisions` 表，键 `${projectId}/${decisionId}`）

```js
{ decisionId, projectId,
  kind: 'plan'|'changeset'|'node-acceptance',
  subject: { target:'tree'|'node', changesetId, treeVersion, treeHash, checksHash, nodeId, nodeVersion },
  subjectHash,
  policy: { id:'orchestrator-policy', version, rulesHash, rules:[{id,severity,ok,detail}] },
  risk: { class, tags },
  verdict: 'approve'|'reject'|'escalate',
  approver: { kind:'policy'|'agent'|'human', id, sessionId, model, label },
  author: { kind, id },
  nonce, issuedAt, expiresAt,
  status: 'active'|'consumed'|'expired'|'revoked',
  contentHash, consumedAt, consumedBy, supersededBy,
  reason, createdAt }
```

`subjectHash = sha256(canonical(subject))`；`contentHash = sha256(canonical({subjectHash, verdict, policy.id, policy.version, policy.rulesHash, approver, nonce, issuedAt, expiresAt}))`。执行/应用前校验：`status=active`、未过期、`subjectHash` 与实时树一致、`policy.version` 当前、`approver.id ≠ author.id`、单次消费。

### 2.7 节点生命周期扩展

新增 `reopened`（需重做）与 `obsolete`（需求删除，保留审计）。迁移：`done → stale → reopened → running → verifying → done|failed`；`verified` 以 `done` 表达；跨版本历史写 `changesets.ops` 与 attempt，不复制节点历史。`stale` 只表示「产物可能过期」，`reopened` 表示「已下单重跑」。

## 3. 变更集与失效传播（S1 核心算法）

1. **生成**：`diffTrees(base, next)` → ops；每条 op 记录变更字段（不含运行时字段）。
2. **影响归类**：
   - 直接：ops 命中的节点；
   - 写范围冲突：与直接节点 `scope`（glob/前缀）相交、但未声明契约的兄弟/并行节点；
   - 下游：`computeImpact` 的取决于反向闭包（depends/consumes/verifies + 子孙），按距离排序；
   - 容器：受影响节点的祖先容器。
3. **失效闭包**：`staleClosure(seeds)` 得到下游集合；失效模式二分：
   - `rework`：自身 spec 变更或上游产物语义变更 → 节点标 `stale`，重跑任务；
   - `verify-only`：仅上游证据/实现变化 → 标 `stale`，只重跑验收（复用 isolation 只读副本）。
4. **防重跑风暴**：同一变更集内按拓扑序聚合；重复失效合并为一条；超过 `maxRerunAuto`（默认 10）或跨 phase/契约变更 → 升级人工门禁；apply 只落「失效标记 + 待重跑队列」，由调度器按预算节流派发。
5. **完成量**：`progress = Σ(有效验收项权重) / Σ(全部验收项权重)`，系统节点不计；证据失效即扣减；容器 = 子节点加权和；项目 = 叶子加权和。变更集记录 `progressBefore/After`。
6. **预算重估**：`changeset.effect.budgetDelta` 按受影响节点估算重算，不沿用旧预算；超预算 → 项目 `paused(budget-exhausted)`。

## 4. 策略引擎与自动审批（S3）

### 4.1 规则（确定性、可单测、版本化）

| ID | 级别 | 规则 |
| --- | --- | --- |
| P-01 | hard | 依赖/父子无环，节点可达 |
| P-02 | hard | 容器非空；无孤儿节点 |
| P-03 | soft | 并行叶子的写范围不得重叠（无契约声明时） |
| P-04 | hard | 叶子验收项 ≥1；checks 有 command/expectedExit；无占位文案 |
| P-05 | soft | 每个 active 需求至少一个节点；有需求时叶子须挂需求 |
| P-06 | hard | 预算估算 >0 且 ≤ 剩余预算 |
| P-07 | hard | 审批者 ≠ 拆树作者（身份比较） |
| P-08 | soft | 高风险标签（安全/迁移/删除/外部副作用/权限/发布）升级 |
| P-09 | hard | 写范围在 cwd 内，且不含 `.git`/`.dsh`/`node_modules` |
| P-10 | soft | 检查可执行性（超时、确定性提示） |
| P-11 | soft | 验收项声明证据类型映射 |
| P-12 | hard | 节点数/深度上限（沿用 V16/V17） |

### 4.2 判定与风险

- `reject`：任一 hard 失败（附规则明细）。
- `escalate`：无 hard 失败，但有 soft 失败 / `risk.class ∈ {high,critical}` / 人工标签。
- `approve`：其余。
- 风险分级：按节点 `intent`/`scope`/`checks`/`kind/cat` 命中标签库（`auth|token|secret|migration|backfill|delete|drop|payment|deploy|permission` 等），可配置；`critical` 需双人复核（两名独立审批者，不同会话/模型），S3 只落规则，S7 落实通道。
- 指标：自动审批误放率（合并后集成验证失败/重开事件）、漏检率（抽样人工复核）、人工介入率、重开成本。

### 4.3 审批者与执行者分离

| 身份 | 职责 | 约束 |
| --- | --- | --- |
| 拆树者 planner | 提交计划/变更集 | 不得成为该树的审批者 |
| 开发 worker | 执行任务、提交 claim | 不得审批自己的验收；不得修改验收脚本 |
| 审查者 reviewer | 只读 diff/契约/证据，盲评 | 不看开发自述；高风险换模型/规则交叉 |
| 验收者 verifier | 宿主在隔离副本跑 checks | 验收脚本哈希锁定，开发不可写 |
| 审批者 approver | 策略引擎或独立 agent | 只写 decision，不执行任务；token 与执行通道分离 |

## 5. 独立验证与证据链（S2）

- **只读验收**：验收在 per-attempt 隔离副本或临时 overlay 中执行；验收脚本/配置哈希在树版本中锁定，运行前后比对；开发会话不得改 checks。
- **盲评审查**：reviewer 只接收 `{diff, 节点契约, 证据清单, 验收结果}`，不接收开发 agent 的自述；关键节点用不同模型/规则引擎交叉验证。
- **证据可信等级**：E0 附件 < E1 内容哈希 < E2 环境锁+命令哈希 < E3 可重放（种子/网络 mock/依赖锁齐全）。项目策略声明最低等级。
- **可重放**：证据记录 `envLock/commandHash/seed/networkMock`；重放工具在隔离副本重跑并比对 `contentHash`，不一致 → 证据 `stale` + 审计。

## 6. 合并与并发（S4）

- 节点产物以补丁/分支提交（isolation 已有）；验收通过后 scope 加 **merge lease**（防再审后漂移）。
- 合并队列按拓扑序执行；冲突 → 回退节点 `reopened(merge-conflict)`。
- 合并后跑 **集成验证**（跨节点 checks）；失败 → 相关节点 `reopened(integration-failed)`，上游证据失效。
- 验收后代码漂移检测：合并时比对验收基线哈希，不一致则重验。

## 7. 异常队列、修复上限与冷恢复（S4）

- 失败分类扩展：`env`/`dependency`/`acceptance`/`ambiguity`/`scope-conflict`/`budget`（现有 `retry.js` 已有前几类）。
- 每类上限与修复策略不同；超限 → 异常队列（不卡死、不烧预算），可批量重试/人工裁决。
- 副作用步骤（迁移/发布/外部调用）写 **effect log + 幂等键**；冷恢复先查日志再执行，避免重复副作用。

## 8. 质量门禁与度量（S5）

- 指标：误放率、漏检率、影响召回率、重开成本、人工介入率、自动验收置信度。
- 抽样：按风险等级配抽样率；抽中节点进人工复核队列，复核结果回写 decision 指标。
- 自动验收置信度 < 阈值 → 强制人工抽样，不自动关单。

## 9. UI 与可观测性（S6）

- 版本轴：项目当前树版本、变更集列表、回看任意版本快照（只读）。
- 变更集视图：ops diff、需要重开的节点、影响面高亮、`progressBefore/After`、预算重估。
- 节点：证据面板（可信等级、失效原因、重放）、需求追踪、审批决策卡（策略命中/风险/审批者/过期）。
- 画布：失效/重开/废弃标记、合并队列列。
- **会话旁路防线**：节点会话中发起的写操作/命令与工具通道同门禁、同审计；traceability 检查会话内改动是否落在 scope，越界即 claim 冲突。

## 10. 安全信任根（S7）

- 审批通道与执行通道分离：worker 不持有审批 token；decision 只能由策略引擎或独立审批者写。
- 最小权限：审批者只读树/证据 + 写 decision；执行者只写隔离副本。
- 内容绑定：`subjectHash` + `contentHash` + `nonce` + `expiresAt`；执行前复核，防重放/错绑。
- 策略引擎独立于模型：确定性规则在宿主进程执行，模型只提供评审意见（若用），不直接产生 approve。
- 审计哈希链：审批/证据/变更集审计记录串成哈希链，落 `agent.log`/新 `decision.log`，可离线校验。

## 10.5 实现状态（2026-11-23）

S1 的 M1/M2/M3 已实现：领域 v4、树版本/变更集/需求/证据/决策数据与纯模块、`orch_require`/`orch_change`、计划提交接变更集、审批绑定 `subjectHash`、apply 失效传播与进度重算；真机双项目验证见 [`../plans/2026-11-23-orchestrator-s1-versioned-tree-plan.md`](../plans/2026-11-23-orchestrator-s1-versioned-tree-plan.md)「状态」。S2 已实现证据采集器、`orch_evidence` list/verify/replay、只读验收守卫与统一证据失效入口。S4 已实现延迟合并队列（mergeQueue + integrationChecks，验收通过入队→串行合并→节点/集成检查→done）、合并记录（merges）、验收锁（acceptance_locks）与漂移 sweep（stale(merged-drift) → 自动重验）。已接：合并队列拓扑排序、验收锁/合并记录 UI（项目根详情）。S6 已接：总览汇总条、质量徽标、审计与复核详情段。待做：独立队列/锁页面。S3 第一阶段已接：计划审批/变更集 apply 先过策略引擎；agent 审批员遇 escalate 升级人工；escalate 决策落库，`orch_change decide` 生成 human 决策并 revoke 旧 escalate，再 apply(decisionId)；真机高风险计划（部署节点）被策略拦截为 `needs-human`。已接：变更集审批 UI 决策卡、critical 双人复核（requiredApprovals/approvals + needs-second-approval）、度量与确定性抽样（orch_metrics）。S1–S7 验证记录见 [`orchestrator/VERIFICATION.md`](../../../orchestrator/VERIFICATION.md)。已接：抽样复核闭环（orch_audit，audit-review 决策）、盲评 reviewer（orch_review，独立子代理 + 盲评输入）。待做：抽样复核 UI、命令级重放。S7 已接：危险命令硬拦截、通知脱敏、安全报告（orch_security）与详情安全段。S5 已接：质量报告与门禁（orch_quality、qualityGate 自动 done/paused）。S1–S7 验收结论见 [`orchestrator/ACCEPTANCE-S1-S7.md`](../../../orchestrator/ACCEPTANCE-S1-S7.md)：**S1–S7 按 §11 全量表全部通过**。S4 补齐异常队列/副作用 effect log/冲突→重开闭环；S5 补齐漏检率/影响召回率/自动验收置信度与抽样复核 UI；S6 补齐版本轴快照回看/变更集 ops diff/证据可信等级+重放/合并队列指示；S7 补齐审计日志哈希链（`verify-log`/离线脚本）与安全清单。领域版本 v6（新增 `effects`/`exceptions` 表）。

## 11. 落地路线

| 阶段 | 交付 | 验收 |
| --- | --- | --- |
| **S1** | 领域 v4（requirements/changesets/treeVersions/evidence/decisions 表）+ 树哈希/diff/变更集/追踪矩阵/失效闭包/完成量 + `orch_change`/`orch_require` 工具 + 计划提交走变更集 | 单测覆盖；旧项目打开无损；计划 v1→v2 变更集与失效标记真机可见 |
| **S2** | 证据收集器（checks → content-addressed evidence）、哈希链、环境锁、失效联动、只读验收、盲评 reviewer | 真机：改需求 → 证据 stale → 完成量下降；重放一致 |
| **S3** | 策略引擎接入 `plan-approver`/变更集审批、风险分级、决策记录、执行前复核、分离校验、抽样 | 真机：低风险自动批、高风险升级、篡改 subject 被拒 |
| **S4** | 合并队列、集成验证、异常队列、副作用日志、自动修复上限 | 双节点并行改同一文件 → 合并冲突 → 重开闭环 |
| **S5** | 度量与抽样审计 | 指标可在 UI 查看；抽样复核回写 |
| **S6** | UI 版本轴/变更集/证据/审批卡 | 真机走查 |
| **S7** | 审批通道分离、审计哈希链、安全评审 | 安全清单通过 |

## 12. 兼容与迁移

- 领域版本 v3 → v4：新增 5 张表，旧 7 张表不变；`compatibleVersions` 保留 1/2/3。
- 旧项目：首次打开时补 `treeVersion = planVersion`（若无快照则用当前节点生成 v1 快照）；旧 `planApprovals` 保留，不追溯改写成 decision。
- per-node `proposals` 保留为「变更触发源」：proposal 批准 → 生成 changeset → 应用；不删除旧表。
- 旧 attempt `evidence` 保留为附件（E0），S2 起新证据写 `evidence` 表（E1+），二者不混用。

## 13. 明确不做（v2 仍不承诺）

- 不做多仓库/多项目事务合并；不做自动 push/发布（发布类节点仍需人工门禁）。
- 不做需求自然语言理解：需求项由用户/主 agent 显式登记，策略只校验可验证性与覆盖。
- 不追求 zero-human：保留异常队列、高风险例外、抽样审计与策略变更审批。
