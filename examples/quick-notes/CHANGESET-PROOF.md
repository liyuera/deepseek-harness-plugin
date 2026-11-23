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
