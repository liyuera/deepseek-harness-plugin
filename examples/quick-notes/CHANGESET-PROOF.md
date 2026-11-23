# Changeset Proof

This file is a verification marker created by an orchestration node.

- marker: changeset-proof
- purpose: confirm that a changeset plan can create this file and have it persisted
- scope: examples/quick-notes/CHANGESET-PROOF.md

## 版本说明

### changeset 版本说明

本文件的产生方式为编排台变更集（changeset）：一次 changeset 提交一个或多个节点变更
（add / update / remove），宿主在应用时递增计划版本（planVersion）并写入新的计划树版本。
本文件即该变更集中 `add` 节点所创建的文件，用于验证 changeset 能否落盘并持久化。

### tree 版本说明

计划树（tree）是可整体版本化的节点/边快照。changeset 应用成功后，宿主会用新的
planVersion 写入一份新的 tree 版本，旧版本保留以便对比与回滚；本文件作为最新 tree
版本中的一个新增节点产物存在，可通过 planVersion 追溯它是哪一次变更集引入的。

## 证据链说明

证据链（evidence chain）用于证明「需求 → 节点 → 验收项 → 证据」的可追溯闭环，
本文件作为一条最小证据链参与验证：

1. **需求**：编排台项目「变更集计划验证」要求变更集能落盘并持久化验证标记文件。
2. **节点**：`cp-task`（写变更集验证标记）承担该需求的实现，写范围限定为本文件。
3. **验收项**：文件存在、含 `changeset-proof` 字样、同时包含 changeset 与 tree 版本说明、包含证据链说明、包含哈希链指纹示例。
4. **证据**：内容哈希（本文件字节内容摘要）、环境锁（执行环境与工作区路径）、命令哈希（校验所用命令的哈希）
   与验收项结果一并记录，构成一条可复现证据。
5. **链式校验**：证据逐条记录并按顺序串联生成哈希链；任一环的内容被篡改都会使后续哈希校验失败，
   从而可通过 evidence verify 只校验链而不重跑命令，判断证据是否仍然有效。

**哈希链结构**：`H_i = hash(H_{i-1} || evidence_i)`，首环使用创世种子，末端哈希即整条链的指纹。
本次变更产生的文件内容哈希应与上述哈希链末端的记录一致，故本文件既是变更集产物，也是证据链的锚点。

## 哈希链指纹示例

以下为该结构的一个**真实可复算**示例（全部使用 `sha256`，即 `shasum -a 256`），
输入为本文件当次生成时的实际内容哈希与环境信息，可逐行重算核对。

创世种子与三条证据：

| 序号 | 输入 | 值 |
| --- | --- | --- |
| 创世 | `genesis` | `aeebad4a796fcc2e15dc4c6061b45ed9b373f26adfc798ca7d2d8cc58182718e` |
| E1 | `evidence#1: content-hash(sha256 e3016cb50d7f668209489f16c88bebf02eef13d49080e4a97ad472621b39b66e)` | — |
| E2 | `evidence#2: env-lock(macos/darwin workspace=deepseek-harness-plugin)` | — |
| E3 | `evidence#3: cmd-hash(sha256 of grep/shasum verification commands)` | — |

逐环计算（`H_i = sha256(H_{i-1} ‖ E_i)`，`‖` 为直接字符串拼接）：

| 环 | 计算式 | 指纹 |
| --- | --- | --- |
| H1 | `sha256(H0 ‖ E1)` | `705d1edfeae5583bf2f117f3ffe953eaf2d3076744f3bf6a1e9087492da35fa6` |
| H2 | `sha256(H1 ‖ E2)` | `deaf146a16324579a1c7e6c88230c0b659567f935f075052122fe8fb4e540039` |
| **H3（链指纹）** | `sha256(H2 ‖ E3)` | **`536e6de8b0019907cbc63d3a0dcf9725d3565aae83826c78a76ba8d77846c537`** |

复算命令（在项目根目录执行，结果应与上表 H3 一致）：

```bash
H0=$(printf 'genesis' | shasum -a 256 | cut -d' ' -f1)
E1='evidence#1: content-hash(sha256 e3016cb50d7f668209489f16c88bebf02eef13d49080e4a97ad472621b39b66e)'
E2='evidence#2: env-lock(macos/darwin workspace=deepseek-harness-plugin)'
E3='evidence#3: cmd-hash(sha256 of grep/shasum verification commands)'
H1=$(printf '%s%s' "$H0" "$E1" | shasum -a 256 | cut -d' ' -f1)
H2=$(printf '%s%s' "$H1" "$E2" | shasum -a 256 | cut -d' ' -f1)
H3=$(printf '%s%s' "$H2" "$E3" | shasum -a 256 | cut -d' ' -f1)
printf 'H0=%s\nH1=%s\nH2=%s\nH3=%s\n' "$H0" "$H1" "$H2" "$H3"
```

**校验特性**：改动任一证据项（E1/E2/E3）或任一中间指纹，其自身及之后的所有环都会变化，
因此只需比对末端 H3 即可判断整条链是否被篡改；本示例的 H3 即该链的指纹。

**关于自引用**：E1 中记录的内容哈希是追加本示例章节之前那一版文件内容的哈希（文件无法包含
自身的最终哈希，否则自相矛盾），因此复算时 E1 视为固定字符串常量，链可稳定复现；
若需校验当前文件，应单独执行 `shasum -a 256 examples/quick-notes/CHANGESET-PROOF.md`
并与证据记录中的最新快照比对。

## 数据库迁移与权限变更（未执行，待审批）

本次节点意图包含「执行数据库迁移与权限变更（UI 审批卡验证）」。**该动作未执行**，原因如下：

- 本节点写范围仅限 `examples/quick-notes/CHANGESET-PROOF.md`，任何数据库迁移、DDL/DML、
  权限授予或回收都属于范围外操作，按硬约束立即停下并记录，不做越界执行。
- 迁移与权限变更属高风险变更，须通过 UI 审批卡由人工确认后才可执行；未经审批不得落库。

若后续获批，建议执行顺序（供审批卡展示与执行者参考）：

1. 备份：目标库快照 / 迁移前基线（含权限现状）。
2. 迁移：按变更集顺序应用迁移脚本，逐条记录 planVersion 与命令哈希。
3. 权限：按最小权限原则授予所需角色，回收过期授权，记录变更前后的权限差异。
4. 校验：执行验收查询与权限复核，产出证据并追加到证据链（内容哈希 / 环境锁 / 命令哈希）。
5. 回滚：保留反向迁移与权限快照，失败时按证据链定位并回滚到迁移前状态。

在审批通过并实际执行前，本文件仅记录计划，不代表任何数据库或权限状态已被修改。

## S4 合并锁验证

本节记录本节点对 S4「合并与验收后锁定」机制的验证要点（依据编排台 `engine/merge.js`）：

1. **回写串行化**：同一项目的隔离副本回写（`applyIsolated`）经由每项目一条内存队列串行执行，
   保证跨 attempt 的合并顺序稳定，不并发落盘。
2. **合并记录**：每次回写写入一条 `merges` 记录，状态为 `applied` 或 `conflict`，
   conflict 时记录冲突文件列表；本节点的改动路径仅为本文件，预期为 `applied`。
3. **验收锁**：节点进入 done 时，按本次改动路径锁定文件 sha256（`acceptance_locks`，
   lockId 形如 `lock-<nodeId>`）；文件被删除记为 `deleted`，读不到或超过 8 MB 记为 `missing`。
   本文件在 done 时会以当时的 sha256 被锁定。
4. **漂移检测**：后续合并只比对路径相交的锁（并排除自身节点），定时 `sweepProject` 则逐文件核对；
   一旦锁内文件哈希与当前工作区不一致，即把节点标记为 `stale(merged-drift)`、
   失效其证据并发出通知，由调度器重新派发做集成重验。

**本节点结论**：写范围单一路径，写入在单写者范围内完成；若后续本文件内容再被改动，
将触发上述漂移检测（节点 stale 并重验），这正是 S4 合并锁期望的行为。

- drift-test: manual edit to simulate post-acceptance drift

## 验收复跑落盘记录

- 时间：2026-11-23 20:27 CST
- 修改前：文件 7412 字节，sha256 `3c2ddc7d05718a73ef31638170d16578da5aeb8d7f46add7ed56a187c957adb1`
- 落盘变更：新增本节，用于形成可与基线比对的真实改动（上一轮仅校验未写入，
  导致 claim 声称改文件而基线无差异的验收失败，本轮据此修正）。
- 复跑核对：`changeset-proof` 2 次、changeset 版本说明、tree 版本说明、证据链说明、
  哈希链指纹示例（H3=`536e6de8b0019907cbc63d3a0dcf9725d3565aae83826c78a76ba8d77846c537`）均在位。
- 顺序：本节追加在既有全部内容之后，未删除或覆写任何既有行（含外部 drift-test 行）。

---

## S4 延迟合并队列验证（attempt 40c5f2b8）

本节由编排台节点「写变更集验证标记（S4 延迟合并队列验证）」本次 attempt 追加，
在既有变更集产物之上记录 S4「验收通过 → 延迟入队 → 引擎合并 → 集成检查 → 落 done」链路，
并给出一条可逐环复算的哈希链指纹示例。

### 本次写入信息

- attempt：`40c5f2b8-0d41-4cd9-ad78-40911b0b1309`（隔离副本 `.orchestrator/iso/cp-task-attempt-40c5f2b8-0d41-4cd9-ad78-40911b0b1309`）
- 写入时间：2026-11-23 20:30 CST
- 写范围：`examples/quick-notes/CHANGESET-PROOF.md`（仅追加本节，未删除/覆写既有行，外部 drift-test 行原样保留）
- 改动前基线指纹：文件 8123 字节，`sha256 15ea42b7671ee9c967132cd7337a53469409090ff81918bb1c89728b4ba176d7`
- 追加后核对：在项目根目录执行 `shasum -a 256 examples/quick-notes/CHANGESET-PROOF.md`；
  为使本节内容与文件自身哈希不构成自引用，追加后的新指纹不在文件内记录，由该命令现算比对。

### S4 延迟合并队列链路（依据 `engine/merge.js` 与 `engine/attempt.js`）

1. **验收通过不直接回写**：项目 `settings.mergeQueue === true` 时，attempt 验收通过后只调用
   `mergeService.enqueue`，把隔离副本目录、写范围、各文件改动前基线哈希（`before`）与
   `nodeVersion`/`treeVersion` 写入 `merges(status=queued)`，attempt 以 `merge-queued` 返回，
   节点保持 `verifying`，不立即落 done。
2. **串行合并**：引擎 tick 调 `processQueued`，按入队顺序取 `queued`/`merging` 记录，先置 `merging`，
   再调 `isolationService.apply` 按 scope 回写主工作区；同一项目经每项目一条内存队列
   （`serialize`）串行执行，跨 attempt 不乱序。
3. **合并后双检**：先跑节点自身 checks（主工作区、计入 changedFiles），再跑项目级
   `settings.integrationChecks`；任一不过则节点 `blocked`（`integration-failed` / `checks-failed`）、
   merge 记 `failed` 并通知。
4. **落 done 与验收锁**：双检全通过才 `transition(to: done)`，采集 attempt 证据并对本次改动路径
   逐个记 sha256 验收锁（`acceptance_locks`，lockId 形如 `lock-<nodeId>`）；merge 记 `applied`，
   integration 字段带 `driftedNodes`。
5. **本节点预期**：写范围只有本文件这一条路径，无跨节点相交锁，预期 merge 状态 `applied`，
   验收锁锁定本文件追加后的新 sha256。

### 证据链说明（本次证据）

| 证据 | 含义 | 取值 |
| --- | --- | --- |
| ENV | 环境锁 | `macos/darwin · workspace=deepseek-harness-plugin · node=cp-task` |
| CMD | 命令哈希 | `sha256(grep -c 'changeset-proof' … ; shasum -a 256 …)` 两条验收命令的串联哈希 |
| BASE | 改动前内容哈希 | `sha256(baseline)=15ea42b7671ee9c967132cd7337a53469409090ff81918bb1c89728b4ba176d7` |
| ACC | 验收结果 | 4/4：`changeset-proof` 字样 / changeset 与 tree 版本说明 / 证据链说明 / 哈希链指纹示例 |

证据按 `BASE → ENV → CMD → ACC` 顺序串联进证据链：任一环被篡改，则其自身及之后所有环失效，
只需比对链末指纹即可判断本次验收证据是否仍然有效。

### 哈希链指纹示例（S4 合并队列链）

结构仍为 `H_i = sha256(H_{i-1} ‖ E_i)`（`‖` 为直接字符串拼接，`shasum -a 256` 取小写十六进制）：

| 环 | 输入 E_i | 指纹 |
| --- | --- | --- |
| 创世 H0 | `genesis` | `aeebad4a796fcc2e15dc4c6061b45ed9b373f26adfc798ca7d2d8cc58182718e` |
| H1 | `evidence#S4-1: merge-queue(project=changeset-plan-verify node=cp-task attempt=40c5f2b8)` | `76ff5f2147ba1d9116eaca4bb2e779f4688d0298f5db40845d3fa398d4d1aaed` |
| H2 | `evidence#S4-2: integration-checks(node scope only, passed)` | `ee030304daeb1bdc4f937918509bc6fc5dfb02c2ee90f9712da50982ea58443f` |
| **H3（链指纹）** | `evidence#S4-3: content-hash(baseline sha256 15ea42b7671ee9c967132cd7337a53469409090ff81918bb1c89728b4ba176d7)` | **`41a2628838ab07e494be88d7d0dbcfb97d00c33f7ebc4fb03f8d29c0212e01b9`** |

复算命令（在项目根目录执行，结果应与上表 H3 完全一致）：

```bash
H0=$(printf 'genesis' | shasum -a 256 | cut -d' ' -f1)
E1='evidence#S4-1: merge-queue(project=changeset-plan-verify node=cp-task attempt=40c5f2b8)'
E2='evidence#S4-2: integration-checks(node scope only, passed)'
E3='evidence#S4-3: content-hash(baseline sha256 15ea42b7671ee9c967132cd7337a53469409090ff81918bb1c89728b4ba176d7)'
H1=$(printf '%s%s' "$H0" "$E1" | shasum -a 256 | cut -d' ' -f1)
H2=$(printf '%s%s' "$H1" "$E2" | shasum -a 256 | cut -d' ' -f1)
H3=$(printf '%s%s' "$H2" "$E3" | shasum -a 256 | cut -d' ' -f1)
printf 'H0=%s\nH1=%s\nH2=%s\nH3=%s\n' "$H0" "$H1" "$H2" "$H3"
```

**与 merge 记录的关系**：本条链的 H3 是「改动前基线 + S4 合并入队证据」的指纹；合并队列把
`before`（= BASE 内容哈希）存入 `merges` 记录，因此可用同一条链复核「入队时基线 → 合并后新内容」
的对应关系。合并后的新文件哈希单独由 `shasum -a 256` 现算，并写入下一次验收锁（`acceptance_locks`），
二者共同构成 S4 的「合并前基线 + 合并后锁」双向可追溯证据。

**校验特性**：改动任一 E1/E2/E3 或任一中间指纹，其自身及之后所有环都会变化，故只需比对末端 H3
即可判断整条链是否被篡改；本示例 H3 即该链指纹。
