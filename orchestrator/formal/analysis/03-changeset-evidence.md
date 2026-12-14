# 03 版本化图谱与证据链 — 隐式状态机、并发缺陷与 TLA+ 建模分析

> 子系统范围：`变更集/树版本/证据链/失效传播/质量门禁`。核心文件：`src/host/engine/changeset.js`、`changeset-service.js`、`tree-version.js`、`evidence.js`、`evidence-collector.js`、`evidence-invalidation.js`、`evidence-replay.js`、`traceability.js`、`impact.js`、`propagation.js`、`quality.js`、`metrics.js`、`audit-review.js`、`blind-review.js`；接口文件：`src/host/plan.js`、`src/host/tools.js`、`src/host/routes.js`、`src/host/store.js`、`src/host/domain-schema.js`、`src/host/engine/decision.js`、`policy.js`、`attempt.js`、`merge.js`、`host-engine.js`、`scheduler.js`、`recovery.js`。
>
> 方法：静态阅读源码 + 设计文档注释 + 单元测试断言（`test/changeset-service.test.js`、`test/store-v4.test.js`、`test/quality.test.js`、`test/decision.test.js`、`test/evidence-s2.test.js` 等），不执行全量测试。所有漏洞条目都给出触发它的真实代码位置，标注「待 TLC 验证」；`待 TLC 验证` 只表示「该轨迹可在 TLA+ 模型中枚举/反例检验」，不表示尚未在代码中定位。
>
> 引用约定：`相对路径:行号`；行为主体写作 `Action`。

## 0 速览：本子系统最脆弱的 6 个断言

1. 「一次变更集只应用一次」不是持久化不变量：`apply` 在读取 `status`/`baseHash` 后要经过十余次 `await` 才落 `applied`，期间没有 CAS/锁（`changeset-service.js:380-387` → `:657-672`）。
2. `apply` 是「多表多行顺序写」，不是事务；`recovery.js` 只对账 attempt/节点，不对账 `changesets/tree_versions/evidence/decisions`（`recovery.js:52-161`），崩溃留下永久半应用树。
3. `planVersion`/`tree_versions` 有两个生产者（`plan.js` 提交与 `changeset-service` 应用），二者都用「读版本 +1」而没有跨表 CAS（`plan.js:382,466-479`；`changeset-service.js:635-655`）。
4. `running/verifying/blocked` 节点在失效传播中被记入 `deferred` 后**永不重新处理**，却把证据全部提前失效（`changeset-service.js:583-627`；`propagation.js:74-100`）。
5. 质量门禁只把 `kind === 'task'` 当叶子（`quality.js:37-43`），非 task 叶子（review/gate/human、bugfix/refactor…）既不能阻止 `done`，也可能让项目永远不 `done`。
6. `decide` 无论真实调用者是谁，都把审批者记成 `{ kind: 'human' }`（`changeset-service.js:787`），critical 风险所需「人工票」可被任意能调用 `orch_change` 的会话伪造。

---

## 1 状态机清单

### 1.1 变更集 changeset 状态机

**状态全集**（`changeset.js:23`）：`draft` → `pending-approval` → `applied` / `rejected` / `superseded`。持久化字段：`status`、`baseVersion/toVersion`、`baseHash/toHash`、`checksHash`、`contentHash`、`decisionId`、`effect`、`invalidation`。

**触发指令/事件全集**

| 类别 | 触发 | 代码位置 |
|---|---|---|
| HTTP route | `POST /api/orchestrator/changeset`，`action=decide`（approve 后自动 `apply`） | `routes.js:956-1001`、`routes.js:1701` |
| HTTP route | `POST /api/orchestrator/changeset`，`action=apply`（可带 `decisionId`） | `routes.js:988-997` |
| orch_* tool | `orch_change`：`preview / decide / apply / list / get` | `tools.js:791-838` |
| orch_* tool | `orch_require`：需求 create/update/drop（改变 apply 时策略判定的输入） | `changeset-service.js:873-962`、`tools.js:760-783` |
| 计划服务 | 计划提交生成 `pending-approval` 变更集 + 树版本 | `plan.js:422-479` |
| 计划服务 | 计划批准把变更集置 `applied` 并绑定树版本 approval | `plan.js:683-701` |
| 计划服务 | 计划驳回把变更集置 `rejected` | `plan.js:740-790` |
| engine 内动作 | `preview` 内部 supersede 同基线旧草案 | `changeset-service.js:316-320` |
| engine 内动作 | `ensureBaseline` 基线漂移后 supersede 旧草案 | `changeset-service.js:97-101` |
| engine 内动作 | `apply` 策略判定 reject / escalate | `changeset-service.js:432-483` |
| 崩溃恢复 | **无**（`recovery.js` 不处理变更集） | `recovery.js:52-161` |
| 外部会话/子代理 | 计划审批员/人工审批只通过上述 plan/tool/route 入口 | `plan.js:557-663` |

**迁移表**

| from | 触发/命令 | guard | to | 副作用/持久化写入 | 代码位置 |
|---|---|---|---|---|---|
| ∅ | `preview` | `projectId` 合法、diff 可算 | `draft` | 写新树版本（必要时）；`putChangeset(draft)`；supersede 同 `baseVersion` 旧 draft | `changeset-service.js:284-370` |
| draft | `preview`（内容完全相同） | 同 `changesetId`（contentHash 前缀） | draft | 幂等重写；不递增版本 | `changeset-service.js:183,321`；`store.js:867-874` |
| draft | `preview`（同 `baseVersion` 新内容） | 旧草案 status=draft | 旧→`superseded` | `markChangesetClosed(superseded)` | `changeset-service.js:316-320` |
| draft | `ensureBaseline` 发现基线漂移 | `draft.baseVersion < version` | 旧→`superseded` | 先写新基线树版本、推进 `planVersion` | `changeset-service.js:97-104` |
| draft/pending-approval | `apply`（无 `decisionId`，策略 `reject`） | 硬规则失败 | `rejected` | 写 `rejectedReason`、审计 | `changeset-service.js:432-445` |
| draft/pending-approval | `apply`（无 `decisionId`，策略 `escalate`） | 软失败/高风险 | `pending-approval` | 写 escalate decision；状态置 pending | `changeset-service.js:446-483` |
| draft/pending-approval | `apply`（无 `decisionId`，策略 `approve`） | 自动批准 | `applied` | consume 自动 decision；写需求/节点/边/证据失效/树版本/项目版本 | `changeset-service.js:424-502,504-672` |
| draft/pending-approval | `apply({decisionId})` | decision `active/未过期/subjectHash 一致/verdict=approve/票满` | `applied` | consume decision；其余同上 | `changeset-service.js:407-423,504-672` |
| pending-approval | `decide({verdict:'approve'})`，票未满 | `risk.class==='critical'` 且票数 <2 | pending-approval（不变） | 写新 approve decision、revoke 旧 active 决策 | `changeset-service.js:764-830` |
| pending-approval | `decide({verdict:'reject'})` | 状态 pending | `rejected` | consume reject decision；写 reason | `changeset-service.js:831-852` |
| applied | 重复 `apply` | 状态守卫 | 拒绝（`changeset-not-applicable`） | 无写入 | `changeset-service.js:380-382` |
| applied | 重复 `putChangeset(applied)` | 同 contentHash | applied | 幂等写（store 仅禁止 applied→非 applied） | `store.js:867-874` |
| rejected/superseded | — | 无服务路径 | 终态 | store 层仍允许改状态（除 applied 保护） | `store.js:858-888` |

**非法迁移（服务层拒绝但存储层未必）**

- `applied → draft/rejected/superseded`：`store.js:871-873` 拒绝（`changeset-applied-immutable`）。
- `superseded/rejected → applied`：`apply` 状态守卫拒绝（`changeset-service.js:380-382`），但 `putChangeset` 本身允许，属「服务层不变量」而非存储不变量。
- `pending-approval → superseded`：**未实现**。基线漂移时 `ensureBaseline` 只 supersede `status==='draft'`（`changeset-service.js:98-101`），`preview` 只 supersede `status==='draft'`（`:316-320`），因此 pending-approval 变更集在树变化后成为僵尸（`apply/decide` 都报 `changeset-stale`），并保留其 `active` escalate decision。
- 幂等：重复 `preview`（同内容）→ 同 `changesetId`，`putChangeset` create=false；重复 `apply`（串行）被状态守卫挡住；**崩溃后的 `apply` 重试不幂等**（无 `effect` 前置检查，`effect` 只有成功后写，见 `changeset-service.js:657-672`）。
- 迟到事件：`apply`/`decide` 用 `baseHash` 检测「审批期间树变了」（`changeset-service.js:383-387`、`:740-743`）；decision 用 `expiresAt/subjectHash` 检测迟到审批（`decision.js:205-246`）。
- CAS/version：变更集**没有** `expectedStatus/version` CAS；唯一「乐观锁」是 `contentHash`（不可改）和 `baseHash/toHash`（绑定树）。`store.putChangeset` 只做内容哈希比较（`store.js:867-874`）。

### 1.2 树版本账本 tree_versions

**状态全集**：`absent` → `present(hash, approval=null)` → `present(hash, approval≠null)`。记录本身不可变；`approval` 是唯一允许后补的字段（`store.js:902-905`）。

| from | 触发/命令 | guard | to | 副作用 | 代码位置 |
|---|---|---|---|---|---|
| ∅ | 计划提交 | 版本 = `planVersion+1` | present（`changesetId`=计划变更集，approval=null） | 审批绑定前先落快照 | `plan.js:466-479` |
| ∅ | `ensureBaseline`（旧项目/无版本记录） | 无 | present（version=`planVersion`） | 记录当前树为基线；必要时推进 `planVersion` | `changeset-service.js:73-96` |
| ∅ | `ensureBaseline` 基线漂移 | 已有版本 hash≠live hash | present（version=`planVersion+1`） | 记录漂移树为**新基线**；推进 `planVersion/approvedPlanVersion`；supersede 旧 draft | `changeset-service.js:74-104` |
| ∅ | `apply` 成功 | toHash 二次校验通过 | present（version=`toVersion`, `changesetId`=cs） | `approval={decisionId,contentHash}` | `changeset-service.js:629-648` |
| present（approval=null） | 计划批准 | 版本/哈希一致 | 同版本补 `approval` | `approval.contentHash=subjectHash` | `plan.js:694-700` |
| present | 同版本同 hash 重写 | hash 相同 | 幂等（仅补 approval） | 快照/哈希不改写 | `store.js:899-913` |
| present | 同版本不同 hash | — | 拒绝 `tree-version-immutable` | 无写入 | `store.js:899-900` |

### 1.3 审批决策 decision 状态机

**状态全集**（`decision.js:18-20`）：`active` / `consumed` / `expired` / `revoked`；`DECISION_TTL_MS=24h`。字段：`subjectHash`、`nonce`、`contentHash`、`expiresAt`、`verdict`、`requiredApprovals`、`approvals[]`、`consumedBy`。

| from | 触发/命令 | guard | to | 副作用 | 代码位置 |
|---|---|---|---|---|---|
| ∅ | 策略自动批准 | 低/中风险、规则全过 | active（approve） | 写 decision | `changeset-service.js:485-501` |
| ∅ | 策略 escalate | 软失败/高风险 | active（escalate） | 写 decision；变更集→pending | `changeset-service.js:446-483` |
| ∅ | 人工 `decide` | 状态 pending、`baseHash` 一致、策略非 reject | active（approve/reject，或部分票） | 写 decision；revoke 同 subject 旧 active | `changeset-service.js:780-802` |
| ∅ | 计划提交 escalate / 计划批准 | 计划状态机 | active（escalate/approve，kind=plan） | 写 decision；**approve 决策不消费** | `plan.js:606-624,636-663` |
| ∅ | `audit-review` | 被审决策存在、非自审、无既有复核 | active（audit-review） | 写 decision | `audit-review.js:72-85` |
| ∅ | `blind-review` | 最近 attempt 存在 | active（blind-review） | 写 decision（风险硬编码 `low`） | `blind-reviewer.js:156-169` |
| active | `apply` 外部 decision | `verifyDecision` 通过 | consumed | `consumedBy='changeset:<id>'` | `changeset-service.js:407-423` |
| active | `apply` 自动决策 | issue 后立即 | consumed | 同上 | `changeset-service.js:499-501` |
| active | `decide(reject)` / 计划驳回 | — | consumed | `consumedBy='changeset-reject'` 等 | `changeset-service.js:832-833`、`plan.js:775-776` |
| active | `decide` 新结论 | 同 `subjectHash` | revoked | `supersededBy` | `changeset-service.js:798-802`、`plan.js:666-670` |
| active | 过期扫描 | `expiresAt<=now` | expired | **生产代码无调用点**（只有纯函数 `expireDecisions`） | `decision.js:264-271` |
| consumed/revoked/expired | 复用 | `verifyDecision` 拒绝 | 终态（语义上） | store 层允许改 status | `store.js:967-991` |

关键事实：`verifyDecision` 只在 `changeset-service.apply` 被调用一次（`changeset-service.js:411-418`）；**计划审批决策从不被 verify/consume**，24h 过期也不落库（`plan.js` 批准路径无 `consumeDecision`），所以「单次消费」不变量对 `kind==='plan'` 不成立。

### 1.4 证据 evidence 与哈希链

**状态全集**（`evidence.js:24`）：`valid` / `stale` / `superseded` / `rejected`；其中 `superseded/rejected` 在全部生产代码中**不可达**（只在 schema 与 `makeEvidence` 入参里出现）。

| from | 触发/命令 | guard | to | 副作用 | 代码位置 |
|---|---|---|---|---|---|
| ∅ | attempt 验收通过后采集 | `recordAttemptEvidence` 成功 | valid | append：自动补 `prevHash`、单调 `createdAt`、`recordHash` | `attempt.js:589-606`、`store.js:916-965` |
| valid | 变更集 `apply` | 证据 `nodeId` ∈ 受影响集合 | stale | 只改 `status/staleReason`，`recordHash` 不变 | `changeset-service.js:614-627`、`evidence-invalidation.js:33-45` |
| valid | 影响传播 `execute` / 门禁批准 | 同上 | stale | 同上 | `propagation.js:208-214`、`:303-309` |
| valid | 计划重提 | `nodeId` ∈ 提交节点 | stale | `code='plan-resubmit'` | `plan.js:448-458` |
| valid | 合并后漂移 sweep | 锁文件哈希变化 | stale | `code='merged-drift'` | `merge.js:82-114` |
| stale | 再次失效 | — | stale（幂等） | 直接跳过，不写库 | `evidence-invalidation.js:37` |
| stale | 同 `evidenceId` 同 `recordHash` 重采 | store 只校验 `recordHash` | **valid（复活）** | 生命周期字段可任意回拨 | `store.js:926-942` |
| any（append） | 显式错误 `prevHash` | — | 拒绝 `evidence-chain-mismatch` | 无写入 | `store.js:944-949` |

链不变量：`recordHash` 只覆盖不可变字段（`evidence.js:70-84`）；`prevHash` = 项目上一条 `recordHash`，`createdAt` 强制单调（`store.js:950-956`）；`verifyEvidenceChain` 校验整链（`evidence.js:169-185`）。

### 1.5 节点 stale 子状态机（本子系统的写侧）

| from | 触发 | guard | to | 副作用 | 代码位置 |
|---|---|---|---|---|---|
| done | 变更集失效传播 | 进入 `invalidation.stale` | stale（`staleReason.code`） | 仅状态；证据随后失效 | `changeset-service.js:604-611` |
| ready | 同上 | 同上 | stale | 同上 | `changeset-service.js:594-611` |
| queued | 同上 | — | ready→stale | 先 `transition(release)` 再 stale | `changeset-service.js:590-593` |
| done/ready | 影响传播 auto/门禁批准 | impact.downstream | stale | 证据失效 | `propagation.js:84-97,199-205` |
| done | 合并后漂移 | 锁文件哈希变化 | stale（`merged-drift`） | 证据失效+通知 | `merge.js:83-97` |
| stale | 调度器 tick | 依赖满足+容量 | queued（事件 `requeue`） | 重新派发 | `scheduler.js:164-165,232-236` |
| running/verifying | 变更集/传播 | 在途不打断 | **不变 + 仅记 `deferred`** | 证据仍被提前失效 | `changeset-service.js:586-589,614-627`；`propagation.js:80-82` |
| blocked/awaiting-human/draft/failed/cancelled | 变更集 | — | 不变 + `deferred` | 同上 | `changeset-service.js:594-597` |

### 1.6 项目终态 / 质量门禁状态机

| from | 触发 | guard | to | 副作用 | 代码位置 |
|---|---|---|---|---|---|
| running | engine tick → `maybeComplete` | `settings.qualityGate===true` ∧ `completionReady` ∧ 全部 gate 通过 | done | 写 `statusReason(quality-gate-passed)` + 审计 + 通知 | `host-engine.js:348-353`、`quality.js:172-210` |
| running | 同上，任一 gate 失败 | — | paused（`quality-gate-failed`） | 写报告 + 通知 | `quality.js:211-230` |
| paused | 人工 `engine resume/continue` | 项目 paused/awaiting-continue/running | running | `updateProject(status)` + 对账 | `controller.js:263-275`（接口） |
| done | 变更集 `apply` / 计划重提 | **无 guard** | done（tree 仍被改） | `planVersion` 前进、节点被标 stale | `changeset-service.js:373-395,652-655` |

### 1.7 抽样复核与盲评（append-only 决策子机）

| 机 | ∅ 触发 | 转移 | 拒绝条件 | 代码位置 |
|---|---|---|---|---|
| 抽样审计 | `isSampled`（critical 100%/high 50%/medium 10%，`decisionId` 稳定桶） | ∅→active `audit-review` | 重复复核、自审（reviewer≠approver） | `metrics.js:14-29`、`audit-review.js:51-110` |
| 盲评 | `orch_review action=blind` | ∅→active `blind-review` | 无 attempt/驱动不可用/输出不可解析 | `blind-reviewer.js:96-192` |

二者都只追加决策、不改节点/验收；盲评结论没有消费者（见 V-19）。

---

## 2 隐藏状态

以下状态不叫 `status`，但参与迁移判定、等价于状态位或代际号。

| # | 隐藏状态 | 载体/字段 | 语义与派生 | 失效/翻转条件 | 位置 |
|---|---|---|---|---|---|
| H1 | 树代际 | `project.planVersion` / `tree_versions.version` | 树的「代际号」，审批/证据/attempt 都按它绑定 | `apply`/`ensureBaseline`/计划提交写；无 CAS | `store.js:325-341`、`plan.js:382` |
| H2 | 已批准代际 | `project.approvedPlanVersion` | 「哪一代被审批过」；`null` 表示从未批准 | 被 `ensureBaseline`、`apply`、计划批准改写；可被陈旧读覆盖 | `changeset-service.js:90-95,652-655` |
| H3 | 树内容哈希 | `changeset.baseHash/toHash`、`tree_versions.hash` | 审批绑定物；等价于「树快照身份」 | 不可变；由 spec 投影决定 | `tree-version.js:134-136` |
| H4 | spec 投影版本 | `node.version` | 节点规格代际；CAS 期望值与证据新旧判据 | `apply` update-node 自增；plan 提交重置 nodes 但 version 不动 | `changeset-service.js:541-553`、`traceability.js:93-100` |
| H5 | 决策主体哈希 | `decision.subjectHash` | 「这条审批绑的是哪棵树/哪个变更集」 | 树哈希变化即失效（不能翻转，只能新决策） | `decision.js:24-36` |
| H6 | 决策内容哈希 + nonce | `decision.contentHash`、`nonce` | 防篡改；把 `issuedAt/expiresAt/approvals` 一起冻结 | 不可变（store 校验）；status 可变 | `decision.js:50-66`、`store.js:967-991` |
| H7 | 决策单次消费标志 | `decision.status` + `consumedBy` | 「票是否已被用掉」 | active→consumed/revoked；**过期只在读时判定** | `decision.js:249-262` |
| H8 | 票数/双人复核进度 | `requiredApprovals`、`approvals[].approverId` | 等价状态：0/1/2 票；去重按 `approverId` | 新决策继承旧 active 决策的票（`changeset-service.js:769-778`） | `decision.js:69-97` |
| H9 | 审批过期时间 | `decision.expiresAt`（24h） | 时间派生状态：active-but-expired | 无持久化过期扫描；读侧比较 | `decision.js:19-20,205-210,264-271` |
| H10 | 策略版本纪元 | `POLICY_VERSION='0.1.0'`（全局常量） | 全局 epoch：bump 后所有旧 decision 都 `stale-policy` | 代码升级才有；无按项目版本 | `policy.js:20-25`、`decision.js:232-234` |
| H11 | 策略规则哈希 | `decision.policy.rulesHash` | 决策时规则快照（参与 contentHash） | 不可变 | `policy.js:473-478` |
| H12 | 变更集内容身份 | `changeset.contentHash`、`changesetId='cs-<v>-<hash10>'` | 内容寻址去重键；也是审批 subject 的组成部分 | 不可变 | `changeset.js:172-190`、`store.js:868-870` |
| H13 | 基线漂移哨兵 | `tree_versions.version` 与 live hash 的差 | 「账本与现场不一致」派生状态，触发 rebaseline | `ensureBaseline` 每次 preview 检测 | `changeset-service.js:68-104` |
| H14 | 失效计划快照 | `changeset.invalidation.stale[].status` | preview 时节点的状态快照（之后不再更新） | 不翻转；apply 时按 live 状态重新分支 | `changeset.js:291-292`、`traceability.js:349-356` |
| H15 | 变更集效果/幂等证据 | `changeset.effect`（成功后才写） | 「已应用」的二级证据；崩溃时缺失 → 无法判重 | 仅 apply 成功写 | `changeset-service.js:657-672` |
| H16 | 证据生命周期 | `evidence.status` / `staleReason` | valid↔stale；不可哈希覆盖，可被 store 回拨 | 只由 invalidation 写 stale；重采可复活 | `evidence.js:70-84,188-200`、`store.js:926-942` |
| H17 | 证据链位置 | `evidence.prevHash` + `createdAt` 单调 | 等价于「追加队列位置」；离线可校验 | 只增；无淘汰上限 | `store.js:944-963` |
| H18 | 证据环境锁 | `evidence.envLock.depsHash/os/node` | 「在什么环境产生」；replay 时比对 | 环境变化 → replay mismatch（不自动失效） | `evidence.js:41-56`、`evidence-replay.js:59-65` |
| H19 | 证据命令绑定 | `evidence.commandHash`、`nodeVersion`、`treeVersion` | 验收脚本/规格/树代际的三重绑定 | 规格变更应失效；`treeVersion` 实际不参与有效性判定 | `evidence-collector.js:56-70,137-139`、`traceability.js:93-100` |
| H20 | 验收项稳定 id | `acceptance:'acc:<nodeId>:<index>'` / 显式 `acceptanceItems[].id` | 验收覆盖矩阵的主键；重排=验收标准变更 | 由 spec 投影参与树哈希 | `traceability.js:26-50`、`tree-version.js:91-102` |
| H21 | 质量门禁「可评估终态」 | `completionReady` 派生 | 「所有叶子 done + 无在途 + 无待合并」 | 每次 tick 重算；任务 kind 过滤见漏洞 V-07 | `quality.js:134-145` |
| H22 | 门禁通过/失败去重键 | `notifications.dedupeKey='quality:<id>:passed/failed'` | 通知层幂等（不是门禁幂等） | — | `quality.js:202-208,222-229` |
| H23 | 抽样桶 | `sampleBucket(decisionId)`（sha256 前 8 hex %100） | 确定性伪随机状态：同 id 永远同桶 | 随 decisionId 固定 | `metrics.js:17-29` |
| H24 | defer 账本 | `changeset.effect.deferred[]` / `proposal.effect.deferred[]` | 「到期后该补标 stale」的欠账；**无消费者** | 永不翻转 | `changeset-service.js:582-597,663`、`propagation.js:73-100` |
| H25 | 系统门禁节点 | `node.system=true` + `kind='gate'` + `waitFor` | 编排产物不是交付物：不进树哈希、不参与进度、容器不聚合 | 由 plan/gate 服务改写 | `changeset.js:30-42`、`store.js:221-278` |
| H26 | 运行中引擎单飞标志 | `runtime.running/ticking/dispatching`（内存） | 「同一项目只有一个 tick 在跑」；重启即丢失 | 进程级，不持久化 | `controller.js:87,140-170` |
| H27 | 审计写入完成度 | `withAuditStore` 的 `void audit.record` | 「审计已落盘」是 fire-and-forget，崩溃可丢 | 不可判定 | `audit.js:111-124` |

---

## 3 并发与异步交错点

### 3.1 `await` 前后读改写点清单

`store` 的写队列只串行化**单次写**（`store.js:66-71`），不串行化「读→判定→多写」的业务事务。以下每处都是潜在交错点。

| # | 位置 | 读（sync） | 之后的 await 写 | 可能交错者 | 代码隐含的时序假设 |
|---|---|---|---|---|---|
| P1 | `ensureBaseline` `changeset-service.js:68-104` | project/tree/hash/`getTreeVersion` | `putTreeVersion`、`updateProject`、supersede 循环 | 另一个 `preview`/`apply`/`plan.submit` | 读到的 `planVersion` 在写入前不变 |
| P2 | `preview` `changeset-service.js:284-370` | `ensureBaseline`、需求表、当前树 | 逐个 supersede + `putChangeset` | 另一 `preview`/`apply` | 同基线草案串行产生 |
| P3 | `apply` 前置 `:373-405` | project、changeset.status、`baseHash`、liveHash、toHash 预检 | 之后 10+ 次写 | 另一 `apply`、`decide`、`plan.submit`、tick | 前置检查结论在全部写完成前持续有效（**不成立**） |
| P4 | `apply` 审批 `:407-502` | `getDecision`、`verifyDecision`、`evaluatePolicy` | `putDecision`(active/consumed) | 另一 `apply`、另一 `decide` | 同一条 decision 只被一个 apply 消费 |
| P5 | `apply` 需求写 `:504-523` | `listRequirements`（`:396`） | 逐条 `putRequirement` | 另一 `apply`/`orch_require` | 需求增量互不冲突 |
| P6 | `apply` 节点/边写 `:525-576` | 每 op 的 `getNode`/`listEdges` | 逐 op `putNode/putEdge/deleteNode` | attempt 收尾、另一 `apply`、scheduler 读 | 应用期间树/节点状态稳定 |
| P7 | `apply` stale 传播 `:578-612` | 逐节点 `getNode` | `transition(ready/stale)` | attempt 收尾（done）、scheduler、merge sweep | 判定 `running/verifying` 后该节点不会很快 done |
| P8 | `apply` 证据失效 `:614-627` | `listEvidence` 快照 | 逐条 `putEvidence(stale)` | attempt 收尾追加新证据 | 失效时不会出现新的 valid 证据 |
| P9 | `apply` 树版本 `:629-648` | `treeOf` + `treeHashOf`（sync） | `putTreeVersion` | 另一 `apply`/`ensureBaseline`/`plan.submit` | 目标版本号未被占用 |
| P10 | `apply` 项目版本 `:650-656` | 开头读到的 `project`（`:376`） | `updateProject({planVersion,approvedPlanVersion})` | `plan.submit`、`ensureBaseline`、质量门禁 `updateProject(status)` | `project` 快照未过期（**不成立**） |
| P11 | `apply` 状态收尾 `:657-762` | 内存 `changeset` 对象 | `putChangeset(applied)`、`startEngine` | 另一 `apply`/`preview` | 无人已在中间改过 changeset |
| P12 | `decide` `:729-870` | status、`baseHash`、策略、旧票 | `putDecision`、revoke 循环、reject 时 `putChangeset` | 另一 `decide`/`apply`/`plan.submit` | 会话语义：同一时刻只有一个审批动作 |
| P13 | `invalidateEvidenceFor` `evidence-invalidation.js:33-45` | `listEvidence` 全量快照 | 逐条 `putEvidence` | attempt 收尾追加证据、`recovery` | 证据表在失效完成前不再增长 |
| P14 | 质量门禁 `quality.js:172-230` | project、nodes、merges、evidence、decisions、changesets（多次独立读） | `updateProject(done/paused)` + 审计/通知 | `apply`、attempt 收尾、merge sweep、人工 pause/resume | 多表读到的是同一时刻的一致快照（**不成立**） |
| P15 | attempt 收尾 `attempt.js:582-636` | — | `transition(done)` → `recordAttemptEvidence` → `recordDirect` → `lockAcceptance` → `putAttempt` | 质量门禁 tick、`apply` | done 与证据原子出现 |
| P16 | 计划提交 `plan.js:382-527` | `planVersion`、树、旧门禁节点 | 写节点/边 → 失效证据 → `putChangeset` → `putTreeVersion` → `putNode(gate)` → `updateProject` | `preview`/`apply`/`ensureBaseline` | 提交期间无人应用变更集 |
| P17 | 计划批准 `plan.js:557-722` | 树哈希、pendingChangeset、策略 | `putDecision` → 节点 draft→ready → gate done → changeset applied → 树版本 approval → `updateProject` | `apply`/`ensureBaseline` | 批准期间树不再变化 |
| P18 | `putEvidence` 追加 `store.js:944-963` | `listEvidence` 取末条 | `evidenceTable.put` | 其他 append | 单 writer（同进程单 store 队列成立，跨 store 实例不成立） |
| P19 | `propagation.execute` `propagation.js:237-321` | `getProposal`、`appliedAt` 判重（sync） | `applyPatch`、`markStale`、`invalidateEvidence`、`recordEffect` | 第二次 execute、人工 decideGate、`apply` | proposal.appliedAt 在第一次写之前无人并发执行 |
| P20 | `host-engine onTick` `host-engine.js:318-356` | — | merge 处理 → sweep(5s 窗口) → 质量门禁 → watchdog → 通知 | 工具调用、HTTP 路由写 | tick 与人工命令之间无共享锁（**不成立**） |

### 3.2 tick / 定时器 / 人工命令竞态

1. **tick 与 apply 之间没有互斥**。engine tick 只在运行时存在（`controller.js:140-170`），而 `changeset-service.apply` 由工具/HTTP 在任意时刻触发；调度器可以在 `apply` 写完 `add-node(status='ready')` 但尚未推进 `planVersion`/写树版本时看到该节点并派发 attempt（`scheduler.js:156-195` + `changeset-service.js:525-576`）。
2. **质量门禁在 tick 内、在调度之后**（`host-engine.js:349-353`）；它可能在 `apply` 标记 stale 之前读到「全部 done」，把项目置 `done`，随后 `apply` 继续把节点标 stale（`changeset-service.js:604-611`）→ 「done 项目含 stale 节点」。
3. **5s merge sweep 与 apply 的失效传播并行**：sweep 只关心 `acceptance_locks` 与文件哈希，二者都会把 `done` 改 `stale` 并失效证据（`merge.js:82-114`），重复失效幂等（`evidence-invalidation.js:37`）但 `transition` 的 `done→stale` 第二次会因 `to===from` 返回 `noop`（`state.js:130`），状态无错。
4. **定时轮询缺失**：decision 过期没有定时器（`decision.js:264-271` 无调用点）、deferred 欠账没有定时器（H24）、僵尸 pending-approval 没有清理器。
5. **通知/审计是旁路**：`audit.record` 在 store 写完之后 fire-and-forget（`audit.js:114-123`）；`notifications` 由 tick flush（`host-engine.js:355`），人工动作写的通知要等下一次 tick。
6. **订阅推送缺口**：`withPubSub` 的写集合不含 `putChangeset/putTreeVersion/putEvidence/putDecision`（`pubsub.js:101-113`），这些表变更不会主动推送，UI 只能靠节点写触发的刷新（`apply` 中间确实会写节点，但 `applied` 的最终状态可能晚于最后一次推送）。

### 3.3 多实例 / 多项目

- `store` 写队列是 **store 实例级**（`store.js:66-71`），不是存储文件级。`engineStore` 与 `toolStore` 包装同一个 `rawStore`（`index.js:106-108`），因此共享队列；但插件热重载/双窗口/多进程打开同一 `orchestrator.json` 时会出现两个队列，`putTreeVersion` 的 hash CAS 与 `putChangeset` 的 content CAS 是仅有的跨实例防线。
- 多项目之间共享：全局 `POLICY_VERSION`（H10）、`SAMPLE_RATES`、`POLICY_LIMITS`；证据链在前端展示时按项目分组（`GET /project` 用 `listEvidence(projectId)`），但 `verifyEvidenceChain` 以项目为单位（`tools.js:855`），跨项目混链会报断链。
- 每个项目一个 engine controller + scheduler（`host-engine.js`）；`startEngine` 在 `apply` 成功后自动调用（`changeset-service.js:674-681`），与 `resumeAll`（`host-engine.js:398`）可能同时尝试启动同一项目（controller 内部 `runtime.running` 幂等，`controller.js:230-238`）。

### 3.4 崩溃窗口矩阵（apply 为例）

| 崩溃点 | 已持久化 | 未持久化 | 恢复途径 | 后果 |
|---|---|---|---|---|
| C1. decision 已 consume、未写任何业务数据 | decision.consumed | changeset 仍 draft/pending | 人工重新 decide | 审批票被烧掉（`changeset-service.js:420-423`） |
| C2. 需求已写、节点未写 | requirements 新增/更新 | 节点/边/树版本 | 无 | 需求与树不一致；下次 preview 会看到新需求（`:504-523`） |
| C3. 节点/边写到一半 | 部分 op 生效 | 其余 op | 无（`recovery` 不管） | 树半应用；`baseHash` 不再匹配任何 changeset |
| C4. stale 传播一半 | 部分节点 stale + 部分证据未失效 | 树版本/项目版本 | 无 | stale 节点无对应新树版本；scheduler 可能已重派发（`:578-612`） |
| C5. 证据失效一半 | 部分证据 stale | 树版本/项目版本 | 无 | 进度临时下降；重跑会补证据但证据链记录混合（`:614-627`） |
| C6. 树版本已写、项目版本未写 | tree_versions[v] | `project.planVersion` | `ensureBaseline` 下次 preview 可自愈（hash 一致） | 窗口内 `planVersion` 落后；并发 preview 可触发 rebaseline 竞争 |
| C7. 项目版本已写、changeset 未 applied | planVersion 前进 | changeset.status | 无 | 变更集永远 pending/draft，但树已生效；再次 apply 报 stale（`:650-672`） |
| C8. applied 已写、startEngine 未执行 | 全部业务数据 | engine | `resumeAll`（重启）或人工 start | 项目 running 但无引擎（`:674-681`） |
| C9. attempt done 后、证据前 | node.done | evidence | 无自动补偿 | 质量门禁把它当证据缺失 → 可能 paused（`attempt.js:582-603`） |
| C10. ensureBaseline `putTreeVersion` 后、`updateProject` 前 | tree_versions[planVersion+1] | project.planVersion | 下次 preview 自愈（hash 相同） | 若期间树再变则 `tree-version-immutable` 抛错（`changeset-service.js:73-104`） |
| C11. `preview` supersede 已写、新 draft 未写 | 旧 draft=superseded | 新 draft | 重新 preview | 无可用草案（`:316-321`） |

### 3.5 代码隐含的时序假设（显式列出，供 TLA+ 当反例条件）

1. `preview` → `apply` 之间树不变（由 `baseHash` 检查覆盖）。
2. `apply` 的 `project.status` 在 `:376` 读到后到 `:526` 使用期间不变。
3. 一条 `decision` 只被一个 `apply` 消费（无强制）。
4. 一个 `changeset` 同时只有一个 `apply` 在跑（无锁）。
5. `tree_versions[toVersion]` 未被计划提交占用（无保留/无 CAS 预约）。
6. `planVersion` 只由「当前 planVersion 的单调 +1」推进（两个生产者各自读，无 CAS）。
7. `approvedPlanVersion` 的更新者之间不并发（陈旧读会覆盖）。
8. 证据失效快照覆盖失效完成前新增的证据（不成立）。
9. 质量门禁读多表期间状态不变（不成立）。
10. `done` 之后树不再变化（不成立，`apply` 无 status guard）。
11. `running/verifying` 节点被 deferred 后，稍后由人工/其它机制补标 stale（不成立）。
12. 过期 decision 不会被再次用于投票（不成立，见 V-11）。
13. `pending-approval` 不会在新基线出现后继续存活（不成立，无 supersede）。
14. `putEvidence`/`putDecision` 的 status 只会单向推进（store 未强制）。
15. `startEngine` 成功后项目必有引擎（不成立，见 V-18）。

---

## 4 隐含不变量（可 TLA+ 化的谓词）

记号：`treeH(V)` = 版本 V 的树哈希；`H` = `treeHashOf(当前任务树)`；`spec(T)` = 任务树的 spec 投影；`cs.status`、`d.status`、`ev.status`；`vote(d)` = `approvals` 去重后的审批者集合大小；`req(d)` = `requiredApprovals`。

| ID | 不变量（谓词） | 源码依据 |
|---|---|---|
| I-01 | `∀v1,v2∈tree_versions: v1≠v2 ∧ ver(v1)=ver(v2) ⇒ hash(v1)=hash(v2)`（版本号唯一哈希；记录只增） | `store.js:890-913`、`test/store-v4.test.js:81-93` |
| I-02 | 任意时刻的 spec 变化都对应一条 `applied` 变更集：`H≠H_prev ⇒ ∃cs: cs.status='applied' ∧ cs.toHash=H` | `changeset.js:5-7,231-235` |
| I-03 | `cs.status='applied' ⇒ treeH(cs.toVersion)=cs.toHash ∧ planVersion≥cs.toVersion` | `changeset-service.js:629-655` |
| I-04 | `planVersion` 单调不减，且 `tree_versions` 中存在该版本 | `changeset-service.js:652-655`、`plan.js:519-527` |
| I-05 | `approvedPlanVersion≠null ⇒ tree_versions[approvedPlanVersion].approval≠null` | `plan.js:694-700`、`changeset-service.js:90-95`（反例见 V-10） |
| I-06 | 同一 decision 最多被消费一次：`d.status='consumed'` 后永不回到 `active`；不存在两个 `applied` 由同一 `decisionId` 授权 | `decision.js:3-9,249-262` |
| I-07 | 执行时决策与主体新鲜：`apply(d) ⇒ subjectHash(changeset)==d.subjectHash` | `changeset-service.js:411-418`、`decision.js:211-214` |
| I-08 | `cs.status='applied' ⇒ 存在 approve 决策 d ∧ vote(d)≥req(d) ∧ risk 门槛满足` | `changeset-service.js:407-423,764-793`、`decision.js:235-244` |
| I-09 | `cs.status='pending-approval'` ⇒ 该变更集从未成功 `apply`；且仅当策略 escalate 或人工要求审批时才进入该状态 | `changeset-service.js:446-483,729-739` |
| I-10 | 变更集内容不可变：`cs.contentHash` 一经写入不变；`applied` 是终态 | `store.js:858-888` |
| I-11 | 证据生命周期单调：`valid→stale` 可多次（幂等），`stale→valid` 仅允许在「同 `evidenceId` 同 `recordHash` 的重新采集」语义下发生，其余禁止 | `evidence.js:187-200`、`store.js:926-942` |
| I-12 | 证据记录完整性/链完整性：`∀e: recordHash(e)=sha256(immutable(e))`；`∀相邻 e_i,e_{i+1}: prevHash(e_{i+1})=recordHash(e_i)` | `evidence.js:77-84,169-185`、`test/store-v4.test.js:113-140` |
| I-13 | 覆盖不变量：`node.status='done' ∧ leaf ⇒ ∃ev: ev.status='valid' ∧ ev.nodeId=node.id ∧ ev.nodeVersion≥node.version ∧ 覆盖全部验收项` | `traceability.js:93-132`、`attempt.js:582-603` |
| I-14 | 失效闭包完整性：`cs applied ⇒ ∀n∈cs.invalidation.stale: n.status∈{stale} ∨ n∈effect.deferred`；且 `∀n∈effect.deferred` 在窗口结束后最终 stale | `changeset-service.js:578-612`、`traceability.js:327-369`（反例见 V-04） |
| I-15 | 证据失效完整性：`cs applied ⇒ ∀ev: ev.nodeId∈affected ⇒ ev.status≠'valid'`（含失效期间新追加的证据） | `changeset-service.js:614-627`、`evidence-invalidation.js:33-45`（反例见 V-05） |
| I-16 | 项目终态可靠：`project.status='done' ⇒ completionReady ∧ 全部 gate ok ∧ 该判定之后树不再变化` | `quality.js:134-230`（反例见 V-06/V-07） |
| I-17 | 门禁口径一致：质量报告用的「证据有效」与进度/运行用的 `isEvidenceValidFor` 是同一谓词 | `quality.js:54-58` vs `traceability.js:93-100`（反例见 V-14） |
| I-18 | 审批身份真实：`d.approver.kind='human'` ⇒ 真实人类通道；critical 风险的 approve 至少两张独立 human 票 | `changeset-service.js:787`、`decision.js:144-151`（反例见 V-08） |
| I-19 | 无丢失更新：任一 `planVersion/approvedPlanVersion` 写不会回退或覆盖并发推进 | `store.js:305-341`、`changeset-service.js:652-655`（反例见 V-03） |
| I-20 | 审计/决策追加性：`decisions` 内容不可改；`audit-review` 对同一被审决策至多一条有效复核 | `store.js:967-991`、`audit-review.js:62-67`（竞态见 V-12） |
| I-21 | 活性：`apply` 被触发且无人工干预 ⇒ ◇(`applied`∨`rejected`∨`superseded`)；`pending-approval` ⇒ ◇(`applied`∨`rejected`∨`expired`) | `changeset-service.js` 全流程（僵尸状态见 V-12/V-10） |
| I-22 | 活性：`node.status='stale' ∧ 依赖满足 ⇒ ◇node.status='queued'`；`evidence.status='stale'` 不影响调度 | `scheduler.js:232-236` |
| I-23 | 活性：`project.status='running'` ⇒ ◇(`done`∨`paused`)，且 `done` 后不因单节点抖动回到 `running` | `quality.js:172-230`、`controller.js` |

---

## 5 可疑漏洞

> 每条都给出「代码依据 → 前置条件 → 交错轨迹 → 后果」。严重度：S1 致命（会永久破坏权威状态/安全边界）、S2 高、S3 中、S4 低。除特别说明外均`待 TLC 验证`（在 `ChangesetEvidence.tla` 中可构造反例轨迹）。

### V-01 [S1] `apply` 非原子且无崩溃恢复：半应用树被永久化

- **代码位置**：`changeset-service.js:504-672`（顺序写需求→节点/边→stale→证据→树版本→项目版本→changeset）；`recovery.js:52-161`（只处理 attempt/节点）；`changeset-service.js:68-104`（下次 preview 会把现场收编为新基线）。
- **前置条件**：`apply` 任一 `await` 后进程崩溃/断电/存储写失败；或 `putNode/putTreeVersion/updateProject` 返回失败。
- **交错轨迹**：T: apply 读完 `baseHash` → 写 3 个节点 → 写第 4 个节点失败 → 返回 `storage-failed`。此时 `treeHash=H_partial≠cs.baseHash/toHash`，changeset 仍 `draft/pending`，`planVersion` 未变。一次 `preview` 触发 `ensureBaseline`：`getTreeVersion(planVersion).hash≠liveHash` → 写 `planVersion+1` 版本记录 `H_partial` 并 `approvedPlanVersion=planVersion+1`，supersede 所有旧 draft。部分应用从此成为「合法基线」。
- **后果**：权威树进入任何变更集都无法描述的状态；审批/证据/attempt 全部绑在旧代际上；`apply` 重试报 `changeset-stale`，只能重新 preview，而新 preview 已经把半应用内容当成输入。
- **对应代码**：`ensureBaseline` 的 rebaseline 分支就是「收编」机制；`store` 没有事务/回滚。
- **待 TLC 验证**：模型中加入 `Crash@k`，检查 `NO_HALF_APPLY`（I-02/I-03）反例。

### V-02 [S2] 变更集可被并发 `apply` 应用两次，审批票可被两条轨迹同时消费

- **代码位置**：`changeset-service.js:376-395`（读 project/changeset/liveHash/toHash，全 sync）→ `:407-423`（verify→consume→`putDecision`，无 CAS）→ `:504-672`；`store.js:858-888`（变更集状态机只禁止 `applied→非 applied`，不禁止「两个并发者都写 applied」）；`store.js:967-991`（decision 只校验 contentHash，不校验 status 迁移）。
- **前置条件**：两个调用者在同一时间窗口内对同一 `changesetId` 调用 `apply`（两条 HTTP/两个 agent/`decide` 路由内自动 `apply` 与手工 `apply` 重试重叠）。
- **交错轨迹**：A 执行同步前置检查（全通过，读到 `status=draft`、`liveHash=baseHash`）→ A 在 `await putDecision` 挂起；B 执行同步前置检查（同样通过，读到相同旧值）→ B 也 consume 同一 decision → 两者都写节点/树版本（同版本同 hash 幂等）/项目版本/`applied`。因为双方都建立在同一旧快照上，`putChangeset` 不报错。
- **后果**：同一变更集被应用两次（节点 `version` 被自增两次、`effect` 丢失一次、decision 被消费两次的轨迹中出现「一次票两次用」）；`version` CAS 漂移导致后续 attempt 全部 `stale-transition`；如果两次的 `ops` 在交错中分别执行（A 的 update-node 与 B 的 delete-node），可能收敛到与任何 `toHash` 都不同的树。
- **待 TLC 验证**：两 writer 交错 + `SINGLE_CONSUME/APPLY_ONCE` 反例。

### V-03 [S1] `planVersion`/`tree_versions` 双生产者竞态：版本号冲突与已批准代际回退

- **代码位置**：`plan.js:382`（`planVersion = project.planVersion+1`）、`plan.js:466-479`（写 `tree_versions[planVersion]`）、`plan.js:519-527`（`updateProject({planVersion,status:'awaiting-approval'})`）；`changeset-service.js:635-655`（写 `tree_versions[cs.toVersion]`、`updateProject({planVersion: cs.toVersion, approvedPlanVersion})`）；`store.js:890-913`（同版本不同 hash 拒绝）。
- **前置条件**：`changeset` 已 preview（`toVersion=planVersion+1`）；在其 `apply` 的同步前置检查之后、`updateProject` 之前，另一个会话执行 `plan.submit`（或 `plan.submit` 正在写节点循环中）。
- **交错轨迹**：apply 通过 `baseHash`/toHash 预检 → 开始写 ops（挂起）；`plan.submit` 读到 `planVersion=N` → 计算 N+1 → 写新计划节点/边 → `putChangeset(pending)` → `putTreeVersion(N+1, H_plan)` → `updateProject(planVersion=N+1, awaiting-approval)`；apply 恢复：继续写 ops（覆盖/混合计划节点）→ `putTreeVersion(N+1, H_apply)` → `tree-version-immutable` 失败 → `apply` 返回失败，但树已被两边写混。随后 `plan.approve` 的 `liveHash≠boundTreeVersion.hash`（`plan.js:567-573`）→ `tree-changed`，计划无法批准。
- **后果**：项目卡在 `awaiting-approval` 且树被静默修改；版本账本与现场不一致；若 apply 的 `updateProject` 先到，则 `plan.submit` 写入的 `planVersion` 被 `apply` 用陈旧快照覆盖（`approvedPlanVersion` 同理，见 V-10），造成代际回退/已批准代际错绑。
- **待 TLC 验证**：把 `plan.submit/approve` 纳入同一模型，检查 `PLANVERSION_MONOTONE/APPROVED_BINDING`。

### V-04 [S2] `deferred` 节点永不补标 stale：在途节点改规格后带着新规格落 `done` 且不重验

- **代码位置**：`changeset-service.js:583-597`（`running/verifying/blocked/awaiting-human/draft/failed/cancelled` 只推 `deferred`）、`:657-672`（`deferred` 仅写入 `effect`）；`propagation.js:74-100`（同）；`attempt.js:582-588`（`verifying→done` 不检查规格代际）。
- **前置条件**：变更集/传播的目标节点在 `apply` 时处于 `running`/`verifying`/`blocked`/`awaiting-human`，且该节点的 spec 被本变更集修改。
- **交错轨迹**：preview 计算 `invalidation.stale=[n1]`（`n1` 状态 `running`）→ apply 先写 `n1` 的新 spec（`version+1`）→ 到 stale 循环时 `n1.status==='running'` → `deferred.push`（不改状态、不排队重验）→ 证据失效（`n1` 的旧证据变 stale）→ 变更集 applied。几分钟后 `n1` 的 attempt 收尾，`verifying→done`，采集的新证据 `nodeVersion=attempt 启动时的旧 version`（`evidence-collector.js:137`），`isEvidenceValidFor` 判为过期（`traceability.js:96-98`），但节点状态是 `done`、调度器不会重派发。质量门禁的 coverage 只看 `evidence.status==='valid'`（`quality.js:55`），于是仍可能通过。
- **后果**：已验证完成的节点在规格变更后未重验；进度按证据算为 0 但项目仍可能判 done；`deferred` 账本永远欠着。
- **待 TLC 验证**：`DEFERRED_LEADS_TO_STALE` 活性反例。

### V-05 [S2] 证据失效快照竞态：失效期间新追加的证据漏标，`valid` 证据在失效后存活

- **代码位置**：`evidence-invalidation.js:33-45`（`listEvidence` 快照后逐条 `putEvidence`）；`attempt.js:582-606`（`done` 后才 `recordAttemptEvidence`，在 `apply` 的失效循环之后可能追加）；`changeset-service.js:614-627`。
- **前置条件**：`apply` 正在对节点 n 失效证据时，n 的一次 attempt 恰好收尾并 `append` 新证据（n 在 `apply` 开始时为 `running` → deferred，但证据仍被加入 affected 集合，`:615-619`）。
- **交错轨迹**：`invalidateEvidenceFor` 读 `listEvidence` = {ev1(valid)} → 写 `ev1=stale`（await）→ 同时 attempt 追加 `ev2(valid, nodeVersion=old)` → 失效循环结束（`ev2` 不在快照里）→ `ev2` 保持 `valid`。而 `ev2` 产生于旧规格/旧 `nodeVersion`，按 I-13 应失效。
- **后果**：失效不完整（I-15 反例）；进度/质量报告把过期证据当有效；审批/合并可以拿它当验收依据（`evidence-replay.js` 的 `nodeVersion` 检查能发现，但不是门禁）。
- **待 TLC 验证**：`EVIDENCE_INVALIDATION_TOTAL` 反例（同节点 append 与 invalidate 交错）。

### V-06 [S2] 质量门禁与 `apply`/tick 竞态：`done` 项目仍会被改树、标 stale，门禁不再评估

- **代码位置**：`quality.js:172-180`（`project.status!=='running'` 直接 `not-running`）、`:211-230`（置 paused/done 后不再评估）；`changeset-service.js:373-395`（`apply` 无 `project.status` guard，任意状态可应用）；`host-engine.js:348-353`（门禁只在 tick 里）。
- **前置条件**：项目已 `done`（或 `pause` 中），用户/agent 对项目提交变更集并 `apply`。
- **交错轨迹**：T1：项目 done（门禁通过）。T2：`preview` → `apply` 成功，节点 `done→stale`、证据失效、`tree_versions` 新增、`planVersion` 前进。T3：后续 tick 调 `maybeComplete` → `getProject.status='done'≠'running'` → `not-running`，门禁永不重评。
- **后果**：项目显示「已完成」但含 stale 节点与失效证据；质量报告与终态标志永久不一致（I-16 反例）；`done` 不再是可靠终态。
- **待 TLC 验证**：`DONE_STABLE` 反例（Done 后仍有 Apply/PlanSubmit 动作）。

### V-07 [S3] 门禁只评估 `kind==='task'` 叶子：非 task 叶子既挡不住 `done`，也可能让项目永不 `done`

- **代码位置**：`quality.js:37-43`（`leafTasksOf` 仅 `kind==='task'`）；`:135-145`（`completionReady` 只检查 task 叶子 + 所有节点的 `queued/running/verifying`）；`scheduler.js:30`（调度叶子是 `task/review/gate/human`）；`recovery.js:133`（孤儿对账只认 `task/review`）。
- **前置条件 A（假完成）**：项目含 `review/gate/human` 叶子，它们处于 `blocked/failed/stale/awaiting-human`；task 叶子全部 done；无在途节点。
- **前置条件 B（永不完成）**：项目的叶子全部是 `bugfix/refactor/integration…`（`leafTasksOf` 返回空 → `no-leaf-tasks` → 永不 `done`）。
- **交错轨迹 A**：review 叶子 attempt 失败落 `blocked` → task 叶子随后全 done → tick：`completionReady` = ready（`blocked` 不在 active 集合、不是 task 叶子）→ 门禁通过 → 项目 done，review 未通过。
- **后果**：质量门禁把「全部交付物完成」弱化成「全部 task 完成」；失败/待人工的评审门被吞掉。反向则项目无法自动完成。
- **待 TLC 验证**：`DONE_IMPLIES_ALL_LEAVES_DONE`（按 kind 集合参数化）反例。

### V-08 [S2] 审批人身份可伪造成 `human`：critical 风险的人工双票门槛可被 agent 满足

- **代码位置**：`changeset-service.js:753-760`（`approverId=actor.id ?? 'human'`）、`:780-793`（`issueDecision({approver:{kind:'human', id:approverId, label:'人工审批'}})`）；`tools.js:806-813`（任何 agent 会话可调用 `orch_change decide`）；`decision.js:144-151`（critical/high 非 human 审批被拒，而这里被标成 human）。
- **前置条件**：任意能调用 `orch_change` 的 agent 会话（worker/driver/子代理）不是变更集作者（`author.id` 不同即可）。
- **交错轨迹**：agent 会话 A 提变更集（author=A）→ 换一个 agent 会话 B 调 `decide(approve)` → `decide` 以 `{kind:'human', id:B}` 写决策；critical 风险的 `risk-not-approvable` 保护被绕过；第二次由会话 C 再投一票 → `apply` 通过。整个链路没有人类参与，但决策/审计/UI 都显示「人工审批」。
- **后果**：审批状态机的「human-only 升级」形同虚设；`audit-review` 的抽样/`humanInterventionRate` 指标被污染。
- **待 TLC 验证**：在模型中把 `approver.kind` 抽象为可伪造的标签，检查 `HUMAN_GATE_REAL`。

### V-09 [S2] `pending-approval` 变更集可被「无 `decisionId` 的 `apply`」重新判策略，从而绕过人工升级

- **代码位置**：`changeset-service.js:380-382`（`draft` 与 `pending-approval` 都允许 apply）、`:424-502`（无 `decisionId` 时**重新** `evaluatePolicy` 并可能自动批准）、`:485-501`（自动 issue+consume）。
- **前置条件**：变更集此前因软规则（如 P-05 需求覆盖、P-03 scope 冲突）被判定 `escalate` 并置 `pending-approval`；在人工审批前，某个 agent 通过 `orch_require drop/create` 改变了 apply 时策略输入。
- **交错轨迹**：preview/apply → `escalate`（`pending-approval`，等待人工）→ agent 用 `orch_require` 删除触发软失败的 active 需求（`changeset-service.js:940-961`）→ 另一个 agent 调 `apply`（不带 `decisionId`）→ `evaluatePolicy` 在 `nextTreeForPolicy + requirementsAfter` 上重算 → `verdict='approve'` → 自动 issue/consume → `applied`。
- **后果**：人工升级门禁可被「改输入再重试」绕过；审批记录显示为策略自动批准，责任人漂移。此外 `preview` 返回给调用者的 `policy.verdict` 与 `apply` 时实际判定可能不同（同一份变更集两次判定不同）。
- **待 TLC 验证**：`PENDING_NEEDS_HUMAN_TICKET`（I-09）反例；常量加入「需求集变化」动作。

### V-10 [S2] `ensureBaseline` 的 rebaseline 会把未审批的漂移树写成新基线并推进 `approvedPlanVersion`

- **代码位置**：`changeset-service.js:73-104`：hash 不一致时写 `tree_versions[planVersion+1]`（`changesetId:null`、`approval:null`），并 `updateProject({planVersion:version, approvedPlanVersion: version})`（`:90-95`）。
- **前置条件**：任何让 live tree 的 spec 投影偏离 `tree_versions[planVersion].hash` 的情形——V-01 的半应用、手工存储修改、旧版本迁移、`plan.submit` 写节点后崩溃。
- **交错轨迹**：V-01 的半应用现场 → 下一次 `preview` 调 `ensureBaseline` → 写入 new version、`approvedPlanVersion=version`（若原值非 null）→ 该版本 `approval=null`，没有任何 decision/审批记录 → 但项目继续以 `running` 运行，后续 `apply`/证据都以这个「已批准」版本为准。
- **后果**：审批绑定（I-05）被静默破坏：`approvedPlanVersion` 指向一个没有审批的树版本；离线的「批准了什么」核查无法通过。rebaseline 本身也是 baseline drift 的「合法化」通道。
- **待 TLC 验证**：`APPROVED_VERSION_HAS_APPROVAL` 反例。

### V-11 [S3] 过期决策的票可被复活进新决策；`expireDecisions` 在生产无调用点

- **代码位置**：`decision.js:19-20,264-271`（`expireDecisions` 仅纯函数）；`changeset-service.js:769-778`（从 `listDecisions({status:'active'})` 收集旧 approve 票，**不检查 `expiresAt`**）；`:780-793`（新决策的 `expiresAt=now+24h`）。
- **前置条件**：critical 变更集已有一张 human approve 票（决策 `active`，可能已超过 24h）；第二名审批者再次 `decide`。
- **交错轨迹**：A 投票（decision d1 `active`，`expiresAt` 已过）→ 25h 后 B 投票 → `decide` 收集 `d1.approvals` → 新 decision d2 `approvals=[A,B]`，`expiresAt=now+24h` → `complete` → `apply(d2)` 通过。`verifyDecision(d2)` 只校验 d2 自己的 `expiresAt`。
- **后果**：过期票被合法化，24h TTL 对多票场景失效；决策表决策永远 `active`（只增不减），度量/抽样把过期决策当有效统计。
- **待 TLC 验证**：`EXPIRED_NEVER_VOTES`。

### V-12 [S3] 并发 `decide` 互相 revoke：变更集可陷入「无 active 决策」且审批动作双双失败

- **代码位置**：`changeset-service.js:795-802`（保存新决策后 revoke 所有同 `subjectHash` active 决策）；`:780-793`（先 `putDecision`、后 revoke）。
- **前置条件**：两名审批者几乎同时对同一 `pending-approval` 变更集 `decide`（例如 critical 双人复核，或 UI 双击/两人协作）。
- **交错轨迹**：A 保存 dA → B 保存 dB → A 的 revoke 循环 revoke dB → B 的 revoke 循环 revoke dA → 两者都返回“已批准”，但 active 集合为空；若随后任一调用 `apply(dA/dB)`，`verifyDecision` 返回 `decision-revoked`。
- **后果**：活性破坏（I-21）：变更集停在 `pending-approval`，需要第三次审批；审计里出现两条「已批准」但无法执行的决策。
- **待 TLC 验证**：两 Approver 交错；检查 `ACTIVE_VOTES_CONSISTENT` 与「decide 返回 approve ⇒ 存在可消费决策」。

### V-13 [S3] 决策消费非 CAS + 决策 `kind` 未校验：单次消费不变量依赖调用方自觉

- **代码位置**：`changeset-service.js:407-423`（`getDecision` → `verifyDecision` → `consumeDecision` 纯函数 → `putDecision`，三步分离；未校验 `found.kind==='changeset'`）；`decision.js:249-262`（`consumeDecision` 只读 status）；`store.js:967-991`（只校验 `contentHash`，未校验 status 迁移）；`plan.js:636-700`（plan approve 决策完全不消费）。
- **前置条件**：并发 `apply`（V-02）；或构造一条同样 `subject` 的其他 kind 决策（`plan` 审批为同一变更集签发的决策，`plan.js:636-663`）。
- **交错轨迹（kind 重放）**：计划提交产生 pending 变更集 P；计划审批签发 `kind='plan'` 的 approve 决策 d（subject=`subjectOfChangeset(P)`，`plan.js:640`）；只要后端的 `apply(decisionId=d)` 被调用，`verifyDecision` 只看 `subjectHash` → 通过 → 变更集被应用。目前唯一挡路的是 `apply` 的状态守卫（P 在计划批准时已被置 applied），但任何「pending-approval 的 P + plan 决策」组合都可重放。
- **后果**：审批决策的「用途绑定」仅在哈希层面，不绑定 kind/项目流程；单次消费只靠并发窗口外的人工纪律。
- **待 TLC 验证**：`DECISION_CONSUMED_EXACTLY_ONCE`；kind 作为变量。

### V-14 [S3] 质量报告与进度使用不同的「证据有效」谓词：过期证据可骗过质量门禁

- **代码位置**：`quality.js:54-58`（`validEvidenceNodes` 只看 `status==='valid'`）、`:71-75`（missRate 只统计 `staleReason.code ∈ {merged-drift, changeset}`）；`traceability.js:93-100`（`isEvidenceValidFor` 要求 `nodeVersion≥node.version` 且 `nodeId` 匹配）；`:152-170`（progress 用 `isEvidenceValidFor`）。
- **前置条件**：节点 `version` 被 `apply`/传播提升，但证据仍 `valid`（例如 V-04 的在途节点新证据、或跳过失效直接写 spec 的路径）。
- **交错轨迹**：`apply` 只 bump 节点 `version`（不重采证据）→ 旧证据 `status='valid'` 但 `nodeVersion<node.version` → `computeProgress` 认为验收项未覆盖（ratio 下降），`computeQualityReport` 却把这节点算作「有有效证据」→ `minEvidenceCoverage` 达标 → 门禁通过。
- **后果**：门禁指标虚高；修 V-04 之后仍会留下这个口径分裂。
- **待 TLC 验证**：两套谓词的交叉反例（同一状态下一个判 true 一个判 false）。

### V-15 [S3] attempt 收尾「先 `done` 后采证」：门禁可因瞬时证据缺失把项目误判 paused

- **代码位置**：`attempt.js:582-588`（`transition(verifying→done)`）→ `:589-606`（`recordAttemptEvidence`，best-effort）；`host-engine.js:348-353`（每次 tick 调门禁）；`quality.js:55-58,188-210`。
- **前置条件**：最后一个 task 叶子验收通过；其 `done` 已落库、证据 `putEvidence` 未落库的窗口内恰好发生一次 tick。
- **交错轨迹**：attempt 线程：`done` 写入 → 挂起进入 `recordAttemptEvidence`（`depsHashOf` 读文件、哈希计算等 sync/异步开销）→ engine tick 的 `maybeComplete` 读到 `completionReady`=ready、`evidenceCoverage` 因缺该节点证据 <0.9 → 门禁失败 → `updateProject(paused, quality-gate-failed)` → attempt 随后写入 valid 证据，但项目已 paused，门禁不再自动重评（`quality.js:174`）。
- **后果**：正常完成的项目被误暂停（活性/体验问题，且 `statusReason` 里的 report 已过期）。
- **待 TLC 验证**：把 `AppendEvidence` 放在 `NodeDone` 之后的两个原子步之间，检查 `GATE_NEVER_FALSE_PAUSE`。

### V-16 [S3] `apply` 期间调度器可观察到中间树并派发 attempt；无「应用窗口」互斥

- **代码位置**：`changeset-service.js:525-576`（逐 op 写节点，add-node 直接以 `status='ready'` 落库，`:526-539`）→ `:578-612`（之后才 stale 传播）；`scheduler.js:156-195`（tick 只读节点/边）；`controller.js:140-170`（tick 与工具写并行）。
- **前置条件**：`apply` 向 running 项目新增节点（`status:'ready'`），或变更集 update 使某节点 `ready` 且无 stale 传播目标。
- **交错轨迹**：apply 写 add-node n（ready，依赖已 done）→ 挂起；engine tick 调度器看到 n ready → `transition(ready→queued)` → dispatch → attempt 启动；apply 随后才写树版本/`planVersion`/changeset applied。attempt 在「变更集尚未 applied、树版本号尚未推进」的世界里执行，其证据 `treeVersion=旧 planVersion`，验收依据的审批/失效语义尚未落地。
- **后果**：证据与树代际错位；如果 apply 后续失败（V-01），已经派发的 attempt 会回写一个「未批准变更」的实现；`stale` 传播可能又把刚 done 的 n 标 stale（取决于时序），形成多次重验。
- **待 TLC 验证**：将 `SchedulerTick` 与 `ApplyOps` 交错，检查 `ATTEMPT_ONLY_ON_COMMITTED_TREE`。

### V-17 [S3] 非 running 项目上 `apply` 新增节点永远停在 `draft`

- **代码位置**：`changeset-service.js:526-539`（`const running = project.status === 'running'`；否则 `status:'draft'`）；全仓仅计划批准路径会把 `draft→ready`（`plan.js:672-680`），变更集路径没有。
- **前置条件**：项目处于 `paused/awaiting-approval/awaiting-continue/done` 时 `apply` 一个 add-node 变更集。
- **交错轨迹**：paused(quality-gate-failed) 项目 → 人工/agent `preview+apply` 增加修复节点 → 节点落 `draft` → `engine resume` 后调度器只派发 `ready/stale`（`scheduler.js:163-164`）→ 新节点永远不跑 → 门禁/进度停在旧集合。
- **后果**：变更集「应用成功」但交付物不可执行；活性缺陷；也解释了为什么 done 项目加节点后仍是 done（V-06）。
- **待 TLC 验证**：`APPLIED_ADD_NODE_EXECUTABLE`（若项目最终 running 则节点最终可调度）。

### V-18 [S4] `apply` 后 `startEngine` 失败：项目 `running` 但无引擎

- **代码位置**：`changeset-service.js:674-681`（`startEngine` 失败只写入返回值的 `engine.code`）；`host-engine.js:398-437`（`resumeAll` 只在插件加载时执行）。
- **前置条件**：`apply` 使项目保持 `running`，但宿主 `subagents` 容量/驱动会话不可用导致 `engine.start` 失败。
- **后果**：变更集 applied、节点 ready，但无人 tick；除非人工 resume 或插件重载。返回体里 `engine.ok=false` 容易被调用方忽略。
- **待 TLC 验证**：活性 `RUNNING_HAS_ENGINE`（可作为环境假设）。

### V-19 [S4] 盲评与抽样审计是「只写信号」：没有消费者，也不阻止门禁

- **代码位置**：`blind-reviewer.js:156-192`（写 `kind='blind-review'` 决策，无后续）；`quality.js:100-106`（门禁 gates 不含「抽样复核完成率」「盲评通过」）；`metrics.js:87-108`（`pending` 只是度量字段）；`quality.js:62-66`（`auditRejectRate` 只来自已复核项，pending 不惩罚）。
- **前置条件**：被抽样为必审的 auto-approve 决策尚未复核；或盲评 verdict=reject。
- **后果**：抽样闭环（S3-⑤ 声称的「误放率」）不参与完成判定；盲评拒绝对项目状态没有影响。可审计性弱化。
- **待 TLC 验证**：`SAMPLE_REVIEW_CLOSURE`（若产品意图是门禁则反例，若只是度量则属设计缺口）。

### V-20 [S4] `tree_versions.approval.contentHash` 语义不一致（plan 绑 `subjectHash`，changeset 绑 `decision.contentHash`）

- **代码位置**：`plan.js:686-700`（`contentHash: subjectHash`）；`changeset-service.js:645`（`contentHash: decision?.contentHash`）。
- **后果**：离线的「这棵树绑了什么审批」无法用同一套校验；审计工具/未来 verifier 会按错语义比较；也是 I-05 反例无法机械检出的原因之一。
- **待 TLC 验证**：字段语义在模型中应拆成两个变量，检查两处不变量分别成立。

### V-21 [S4] 生命周期字段缺少存储层单调性：证据可 stale→valid、决策可 consumed→active

- **代码位置**：`store.js:926-942`（证据：同 `recordHash` 时 `status/staleReason` 无条件覆盖）；`store.js:967-991`（决策：同 `contentHash` 时 `status` 任意覆盖，`expired/consumed/revoked→active` 均可）。生产调用方目前只写合法迁移，但这是「调用方自觉」而非不变量。
- **前置条件**：未来新增调用方 / 重放/修复脚本 / 两个 store 实例交错写。
- **后果**：I-06/I-11 可被单次写破坏；证据复活的唯一现实路径是「同一 attempt 证据被再次采集」（`evidence-collector.js:152-163` `evidenceId='ev-<attemptId>'`），一旦发生即历史被静默改写。
- **待 TLC 验证**：把 store 作为模型中的 `WriteLifecycle` 动作，检查单调性反例。

### V-22 [S4] 订阅/审计旁路缺口：变更集/证据/决策写不推送、审计 fire-and-forget

- **代码位置**：`pubsub.js:101-113`（MUTATING 列表缺 5 张新表的 put*）；`audit.js:111-124`（`void audit.record`）。
- **后果**：UI 在 apply 末尾可能仍显示旧 changeset 状态（直到下一次节点写触发刷新）；崩溃/断电时审计可能缺最后若干条（而业务状态已落库），影响「可复核」声称。
- **待 TLC 验证**：属实现层，可在模型外作为环境假设记录。

---

## 6 TLA+ 建模建议

### 6.1 模块与常量

建议新模块 `ChangesetEvidence.tla`（与既有 `NodeState`/`Scheduler` 模块共享 `NodeId`/`Version` 概念）。

```tla
CONSTANTS
  NodeId, Version, ChangesetId, DecisionId, ApproverId, EvId,
  MaxVersion,          \* e.g. 2
  MaxVotes,            \* e.g. 2（critical 门槛）
  CrashPoints,         \* e.g. {after_req, after_ops, after_stale, after_evidence, after_tv, after_pv}
  PolicyVersion        \* 单一常量即可，另设 Action 切换以模拟升级

VARIABLES
  planVersion, approvedPlanVersion,
  treeHash,                   \* 当前 live 树 spec 哈希（抽象为符号）
  tvHash,                     \* version -> hash
  tvApproval,                 \* version -> {none} ∪ DecisionId
  nodeVersion, nodeStatus,    \* 小集合：draft/ready/queued/running/verifying/done/stale/blocked
  csStatus, csBase, csTo, csBaseHash, csToHash, csDeferred, csEffect,
  dStatus, dVerdict, dSubject, dVotes, dReq, dRisk, dExpires,
  evStatus, evNode, evNodeVer, evChain,     \* evChain 只保留 recordHash 序列与 prevHash 关系
  projectStatus, gateReport, crashMode
```

常量规模建议：`NodeId={n1,n2}`，`Version={0,1,2}`（`MaxVersion=2`），`ChangesetId={c1,c2}`，`DecisionId` 动态生成（每 changeset ≤2），`ApproverId={a1,a2}`，`EvId={e1,e2}`，`CrashPoints` 取 3–4 个（after_ops / after_evidence / after_tv），总状态期望 10^5–10^6，TLC 可穷举。先用对称性 `SYMMETRY ApproverSym` 压缩双票场景。

### 6.2 动作（Action）清单

| 动作 | 抽象 | 关键前置 | 对应代码 |
|---|---|---|---|
| `Preview(cs)` | ∅→draft：记录 base/to hash、supersede 同 base draft | project 存在 | `changeset-service.js:284-370` |
| `Rebaseline` | 写新 tree version（approval=none）、推进 planVersion/approvedPlanVersion、supersede draft | tvHash[planVersion]≠treeHash | `changeset-service.js:68-104` |
| `ApplyWithAuto(cs)` | consume 自动决策 + 写 ops + stale + 失效 + tv + planVersion + applied | status∈{draft,pending} ∧ liveHash=baseHash ∧ toHash 可重放 | `changeset-service.js:424-502,504-672` |
| `ApplyWithDecision(cs,d)` | verify(d) + consume + 同上 | d.active ∧ d.subject=subject(cs) ∧ votes 满 | `changeset-service.js:407-423` |
| `DecideVote(cs,a)` | 收集旧票 + 发新 decision + revoke 旧 | status=pending | `changeset-service.js:764-830` |
| `DecideReject(cs,a)` | consume + cs→rejected | status=pending | `changeset-service.js:831-852` |
| `PolicyReject(cs)` / `PolicyEscalate(cs)` | reject / pending+escalate decision | — | `changeset-service.js:432-483` |
| `WriteNodeOp(op)` / `WriteReq(req)` / `WriteEdge(op)` | 单步写 | — | `changeset-service.js:504-576` |
| `MarkStale(n)` | ready/done→stale；queued→ready→stale；active→deferred | — | `changeset-service.js:578-612` |
| `InvalidateEvidence(ev)` | valid→stale | — | `evidence-invalidation.js:24-46` |
| `AppendEvidence(ev,n)` | 追加链（recordHash/prevHash/createdAt） | — | `store.js:916-965`、`attempt.js:589-606` |
| `NodeDone(n,ev)` | verifying→done 与 AppendEvidence 拆成两步 | — | `attempt.js:582-603` |
| `WriteTreeVersion(v)` / `UpdatePlanVersion(v)` / `MarkApplied(cs)` | 三个独立持久化步 | — | `changeset-service.js:629-672` |
| `PlanSubmit` / `PlanApprove` | 并行生产者 | 项目 awaiting-approval | `plan.js:382-527,557-722` |
| `Crash(k)` | 在任意 atomic step 后丢弃内存状态（半应用） | — | `recovery.js`（不恢复） |
| `Recover` | 只有 attempt/节点对账，本子系统等价 `skip` | — | `recovery.js:52-161` |
| `GateTick` / `GatePass` / `GatePause` | completionReady + gates | project=running | `quality.js:172-230` |
| `ExpireDecision(d)` | active→expired（可选动作，用于对拍“未实现”） | expiresAt≤now | `decision.js:264-271` |
| `AuditReview(d)` / `BlindReview(n)` | append-only 决策 | — | `audit-review.js`、`blind-reviewer.js` |

### 6.3 关键 Invariant / 活性属性

- `TreeImmutable`：`∀v: tvHash[v]` 写入后不再变化。
- `AppliedImpliesHash`（I-03）：`csStatus[c]='applied' ⇒ treeHash=tvHash[csTo[c]]=csToHash[c]`。
- `OnlyChangesetChangesTree`（I-02）：treeHash 变化的相邻状态必有 `Applied`/`Rebaseline`（后者破坏审批，测试时作为已知反例开关）。
- `PlanVersionMonotone` / `ApprovedBindsApproved`（I-04/I-05）。
- `SingleConsume`（I-06）：`dStatus='consumed'` 后不存在再次 `consumed/active`；且 `ApplyOnce(cs)`——同一 cs 至多一次 applied。
- `DecisionBinding`（I-07）：`ApplyWithDecision` 执行时 `dSubject=dSubjectOf(cs)`。
- `ApprovalComplete`（I-08）：`applied ⇒ dVerdict='approve' ∧ |dVotes|≥dReq`。
- `PendingNeverApplied`（I-09）：状态轨迹里 `pending` 后直接 `applied` 只有在带 decision 的动作发生时才允许（用于抓 V-09 的重评自动批准：模型里把「重评」显式化，检查是否出现「无 `DecideVote` 的 `pending→applied`」）。
- `EvidenceMonotone` / `EvidenceChain`（I-11/I-12）。
- `DoneHasValidEvidence`（I-13，按 `nodeVersion` 与验收项覆盖抽象）。
- `StaleClosureTotal`（I-14/I-15）：`applied` 之后受影响集合中不得存在 `valid` 证据；`deferred` 的节点在后续 2 个回合内不得出现 `done` 而无重验。
- `DoneProjectStable`（I-16）：`projectStatus='done'` ⇒ 之后无 `Apply/PlanSubmit/NodeDone` 改变 treeHash/nodeStatus。
- `GateSound`（I-16/I-17）：`projectStatus='done'` ⇒ completionReady 的全 kind 叶子集合均 done ∧ 质量谓词 = 进度谓词。
- `NoLostUpdate`（I-19）：`planVersion` 与 `approvedPlanVersion` 的每次变化都不小于之前值，且 `approvedPlanVersion` 只指向有 approval 的版本（除 `Rebaseline` 被显式标记为缺陷时）。
- 活性：`PendingEventuallyClosed`：`csStatus='pending'` ~> `applied∨rejected∨superseded`；`ActiveDecisionEventuallyConsumedOrExpired`（注意：生产实现没有 `ExpireDecision` → 在模型里把该动作设为 `UNIMPLEMENTED`，直接暴露活性缺口）；`StaleEventuallyDispatched`；`RunningProjectEventuallyGateOrDone`。
- 时序：`<>[]TreeImmutable`、`<>[]SingleConsume`、`<>(projectStatus='done')`（弱公平性下的项目完成性，仅在无人工干预/无冻结决策的配置里检查）。

### 6.4 模型配置建议（.cfg）

- 配置 A（核心安全，Smoke）：`NodeId={n1}`、`Version={0,1}`、`ChangesetId={c1}`、`ApproverId={a1}`、无 `Crash`、同步 `Apply`。先跑 I-01/I-03/I-06/I-08，预期通过。
- 配置 B（并发审批）：`NodeId={n1,n2}`、`ChangesetId={c1,c2}`、`ApproverId={a1,a2}`、开启 `DecideVote` 交错与 `Apply` 交错；期望发现 V-02/V-12。
- 配置 C（崩溃半应用）：在 B 上加 `CrashPoints={after_ops,after_evidence,after_tv}`；期望发现 V-01/V-10 及 I-14/I-15 反例。
- 配置 D（门禁时序）：加 `GateTick` 与 `NodeDone` 拆分、`Apply` 与 `GateTick` 交错；期望发现 V-06/V-15/V-07（把 `LeafKind` 参数化为 `{task,review}`）。
- 配置 E（生产者竞争）：加 `PlanSubmit/PlanApprove` 与 `Rebaseline`；期望发现 V-03/V-09/V-10。
- 约束/公平性：`Fairness` 只对「外部触发」动作施加弱公平，`Crash` 不施加（否则模型不可终止）；`SYMMETRY` 于 `ApproverId` 与 `nodeId`（若同构）。
- 每条 Invariant 建议单独一个 `INVARIANT` 行，便于 TLC 报告精确到反例 ID（与本文 V-xx/I-xx 编号对齐）。

---

## 7 与其它子系统的接口

### 7.1 调用关系（谁调用本子系统）

| 调用方 | 入口 | 本子系统被调函数 | 备注 |
|---|---|---|---|
| `tools.js`（agent 工具面） | `orch_change` / `orch_require` / `orch_evidence` / `orch_quality` / `orch_metrics` / `orch_audit` / `orch_review` | `createChangesetService`、`require`、`preview/decide/apply`、`verifyEvidenceChain`、`replayManifest`、`computeQualityReport`、`computeMetrics`、`createAuditReviewService`、`blindReviewer` | 工具层不校验调用者身份，见 V-08 |
| `routes.js`（UI 面） | `POST /api/orchestrator/{changeset,audit,evidence}` | `changesetService.decide/apply`、`auditReviewService.review`、`replayManifest` | `decide` 成功后**路由内自动 apply**（`routes.js:968-987`） |
| `plan.js` | 计划 submit/approve/reject | `buildChangeset`、`treeHashOf`、`subjectOfChangeset`、`issueDecision`、`invalidateEvidenceFor`、`store.putTreeVersion` | 与 changeset-service 竞争 `planVersion/tree_versions`，见 V-03 |
| `host-engine.js`（engine tick） | 每 tick | `qualityGate.maybeComplete` ← `quality.js` ← `metrics.js`/`traceability.js` | 门禁只在 `running` 且 opt-in 时执行 |
| `attempt.js` | attempt 收尾 | `recordAttemptEvidence` ← `evidence-collector.js` | 先 done 后采证（V-15） |
| `merge.js` | 漂移 sweep/合并后 | `invalidateEvidenceFor`、`store.transition(stale)` | 与 apply 的失效传播并存 |
| `propagation.js` | 影响传播执行/门禁决策 | `invalidateEvidenceFor`、`computeImpact`、`decidePropagation` | 与变更集有同构的陈旧/deferred 缺陷 |
| `index.js` | 装配 | `createChangesetService({store: toolStore, audit, startEngine})`、`createAuditReviewService`、`createBlindReviewer`、`createPropagationService` | 全部共享同一 `rawStore` 写队列 |
| `recovery.js` | 重启对账 | **不调用**（不处理 changeset/tree/evidence/decision） | 见 V-01 |
| 外部会话/子代理 | 计划审批员、盲评审查者 | via plan/tool | 盲评写 `blind-review` 决策 |

### 7.2 共享持久化字段 / 表

| 表 | 本子系统写入 | 其它子系统写入/读取 | 共享语义 |
|---|---|---|---|
| `changesets` | preview/decide/apply/ensureBaseline/supersede | `plan.js`（提交/批准/驳回）、`routes.js`/`tools.js`（读）、`quality.js`（度量）、`routes.js` 详情页 | `status/contentHash/baseHash/toHash` 是审批与失效传播的共同依据 |
| `tree_versions` | `ensureBaseline`、`apply`、计划绑定 | `plan.js`（提交/批准）、`routes.js`（快照/详情）、`attempt.js`（`treeVersion` 证据）、`merge.js`（锁） | `version/hash/approval`；版本号与 `project.planVersion` 强耦合 |
| `evidence` | 采集/失效 | `attempt.js`、`merge.js`、`quality.js`、`traceability.js`、`replay`、`security.js` | `status/recordHash/prevHash/nodeVersion/treeVersion` |
| `decisions` | 本子系统（策略/人工/复核/盲评）+ plan | `plan.js`（计划审批）、`audit-review.js`、`blind-reviewer.js`、`quality.js`、`metrics.js`、`routes.js`（详情/审批列表） | `subjectHash/contentHash/status/approvals/expiresAt` |
| `projects` | `planVersion`、`approvedPlanVersion`、`status/statusReason`（门禁）、`settings.qualityGate` | `plan.js`、`controller.js`（pause/resume）、`engine-governance`（租约/预算） | `planVersion/approvedPlanVersion` 是跨子系统代际号，见 V-03 |
| `nodes` | `apply` 写 ops、stale 传播；`propagation` 同 | `attempt.js`（状态/version/blockedReason）、`scheduler.js`、`store` 容器聚合 | `version` 是证据/审批/CAS 的共同代际；`staleReason` 本子系统写 |
| `requirements` | `apply`/`orch_require` | `policy.js`（P-05 覆盖）、`plan.js`、`traceability.js` | 需求 status/statement 影响 apply 时策略判定（V-09） |
| `attempts` | 只读（`evidence` 需要 attemptId） | `attempt.js`/`recovery.js`/`scheduler` | `evidenceId='ev-<attemptId>'` 与 attempt 一一对应 |
| `acceptance_locks` | 只读（`traceability/replay`） | `merge.js` 写 | 漂移 sweep 与本子系统失效传播是两条独立失效通道 |
| `effects/exceptions` | 只读（传播幂等语义参照） | `propagation.js`/`merge.js` 写 | 本子系统**没有** effect-log 幂等保护（对比 `propagation.execute` `appliedAt` 判重） |

### 7.3 合并成总 TLA+ 时的边界建议

1. **本子系统模型独立于节点调度模型**：只把 `nodeStatus/nodeVersion` 作为被引用变量，由调度模块负责 `queued/running/verifying` 的迁移；两边共享 `treeHash/planVersion` 作为 `commit` 状态。
2. **接口动作命名对齐**：本模块的 `ApplyWithDecision/ApplyWithAuto` 对应 `tools.orch_change.apply` 与 `routes.changeset(decide)`；`GateTick` 对应 `host-engine.onTick`；`PlanSubmit/PlanApprove` 属计划子系统但必须进入同一模型才能检验 V-03/V-09。
3. **共享不变量清单**（供总合并时去重）：`SingleConsume`、`PlanVersionMonotone`、`TreeOnlyViaChangeset`、`EvidenceChain`、`DoneHasEvidence`、`StaleClosureTotal`。
4. **不要在本模块重复建模**：节点 11 状态机（`state.js` 已给出正式迁移表）、调度容量/租约、attempt 生命周期——只作为环境/公平性假设。

---

## 附录 A 复核 checklist（给下一步写 TLA+ 的人）

- [ ] 用 `Hasher` 抽象把 `treeHashOf/canonicalJson` 视为未解释函数，只保留「同输入同哈希、不同 spec 不同哈希」两条公理。
- [ ] `decision` 建模务必区分 `subjectHash` 与 `contentHash`，并显式建模 `status` 与 `expiresAt` 两个状态源（生产只读其一 → V-11）。
- [ ] `apply` 要拆成 `Verify→Consume→WriteReq→WriteOps→MarkStale→Invalidate→WriteTV→WritePV→MarkApplied` 至少 8 个原子步，否则 V-01/V-02 不可见。
- [ ] `changeset` 的 `invalidation` 在模型中作为 preview 时冻结的集合，`deferred` 单独变量（V-04）。
- [ ] 门禁的 `completionReady` 用参数 `LeafKinds`（默认 `{'task'}` 复现 V-07；设为全 kind 后应通过）。
- [ ] 两个消费者（approve/apply 与 reject/decide）都要建模 `consumeDecision` 的读-判-写三步分离（V-02/V-13）。
- [ ] 最后用 `TLC` 跑 `Crash` 配置，确认 `NO_HALF_APPLY` 反例可复现，再对照本文件 V-01 的证据链。
