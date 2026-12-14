/**
 * `orchestrator` storage-domain declaration, reachable from plain Node.
 *
 * The domain facility calls `valueSchema.parse()` for every stored record when
 * it opens a domain and uses the RETURN VALUE as the record; the write path
 * (`KvTable.put`) stores whatever the store passes. Our domain-level validators
 * in `domain.js` return `{ ok, value }` result envelopes, so they must NOT be
 * used as `valueSchema` directly: the stored record would become the envelope.
 * This module therefore declares the persisted PLAIN VALUE shape with zod
 * (`z.looseObject`, like `bug-workflow/src/host/domain-spec.js`), so parsing a
 * record returns the record itself and an invalid record fails loud on open
 * (`invalid-record`).
 *
 * Nothing in this module may import a bare package: `domain-open.js` passes the
 * host's live `zod`/`@deepseek-ai/dsh-storage-domain` instances in, which keeps
 * the declaration testable by `scripts/verify-domain-schema.mjs` under
 * Electron-as-node (the same pattern as bug-workflow). `src/host/domain.js` is
 * dependency-free, so importing its constants is safe here.
 *
 * Table layout (keys are owned by `store.js`):
 *
 *   projects      key = projectId                    value = PROJECT_SCHEMA.parse().value
 *   nodes         key = `${projectId}/${nodeId}`     value = NODE_SCHEMA.parse().value
 *   edges         key = `${projectId}/${edgeId}`     value = EDGE_SCHEMA.parse().value
 *   attempts      key = `${projectId}/${nodeId}/${attemptNo}` value = ATTEMPT_SCHEMA.parse().value
 *   notifications key = `${projectId}/${dedupeKey}`  value = NOTIFICATION_SCHEMA.parse().value
 *   proposals     key = proposalId                   value = PROPOSAL_SCHEMA.parse().value
 *   requirements  key = `${projectId}/${requirementId}` (v4/S1)
 *   changesets    key = `${projectId}/${changesetId}`   (v4/S1)
 *   tree_versions key = `${projectId}/${version}`       (v4/S1；表名必须匹配 [a-z][a-z0-9_]*)
 *   acceptance_locks key = `${projectId}/${nodeId}`     (v5/S4 验收后文件哈希锁)
 *   merges        key = `${projectId}/${mergeId}`        (v5/S4 合并记录/集成漂移)
 *   evidence      key = `${projectId}/${evidenceId}`    (v4/S1)
 *   decisions     key = `${projectId}/${decisionId}`    (v4/S1)
 *   meta          key = 'write:seq'                  value = a bare number (see below)
 *
 * `store.js` only knows the four tables through `domain.table(name)`; the
 * declaration here is the durable boundary, so it must accept exactly what the
 * store writes and reject anything else.
 */

import {
  NODE_KINDS, NODE_STATUSES,
  REQUIREMENT_STATUSES, REQUIREMENT_PRIORITIES,
  CHANGESET_KINDS, CHANGESET_STATUSES,
  EVIDENCE_KINDS, EVIDENCE_STATUSES,
  DECISION_KINDS, DECISION_VERDICTS, DECISION_STATUSES,
} from './domain.js'

export const DOMAIN_NAME = 'orchestrator'
/** P4-02：v3 = 影响传播的 proposals 表（P3-01 的 v2 已含 attempts/notifications）。
 *  S1：v4 = 需求/变更集/树版本/证据/决策五张表（旧表结构不变）。
 *  S4：v5 = 验收锁 acceptance_locks + 合并记录 merges。
 *  S4/S7：v6 = 副作用效果表 effects + 异常队列 exceptions。 */
/**
 * 存储域（物理格式）版本：**整数、单调递增**，不是产品版本。
 * DSH 的 `DomainSpec.version` 要求非负整数，且 `compatibleVersions` 必须小于当前版本
 * （见 dsh-storage-domain spec.ts）；所以它不能跟着插件 0.1.0 重置——重置会让现有
 * `orchestrator.json`（unit.version=6）直接 version-mismatch 打不开。
 */
export const DOMAIN_VERSION = 6
export const COMPATIBLE_VERSIONS = Object.freeze([1, 2, 3, 4, 5])

/** Declared table names, in declaration order. */
export const TABLE_NAMES = Object.freeze([
  'projects', 'nodes', 'edges', 'attempts', 'notifications', 'proposals',
  'requirements', 'changesets', 'tree_versions', 'evidence', 'decisions',
  'acceptance_locks', 'merges', 'effects', 'exceptions', 'meta',
])

const EDGE_TYPES = Object.freeze(['depends', 'informs', 'blocks', 'verifies', 'consumes'])
const NODE_KIND_NAMES = Object.freeze([...NODE_KINDS])
const NODE_STATUS_NAMES = Object.freeze([...NODE_STATUSES])
const REQUIREMENT_STATUS_NAMES = Object.freeze([...REQUIREMENT_STATUSES])
const REQUIREMENT_PRIORITY_NAMES = Object.freeze([...REQUIREMENT_PRIORITIES])
const CHANGESET_KIND_NAMES = Object.freeze([...CHANGESET_KINDS])
const CHANGESET_STATUS_NAMES = Object.freeze([...CHANGESET_STATUSES])
const EVIDENCE_KIND_NAMES = Object.freeze([...EVIDENCE_KINDS])
const EVIDENCE_STATUS_NAMES = Object.freeze([...EVIDENCE_STATUSES])
const DECISION_KIND_NAMES = Object.freeze([...DECISION_KINDS])
const DECISION_VERDICT_NAMES = Object.freeze([...DECISION_VERDICTS])
const DECISION_STATUS_NAMES = Object.freeze([...DECISION_STATUSES])

/**
 * Build the persistent value schemas from a zod namespace.
 *
 * Field sets mirror the normalized values produced by `PROJECT_SCHEMA`,
 * `NODE_SCHEMA` and `EDGE_SCHEMA` in `domain.js` (the store writes those
 * normalized values, never raw input). `looseObject` keeps unknown keys so a
 * field added by a later version still survives a load instead of failing the
 * domain; required fields stay required because `store.js` always writes them,
 * and a missing one means the medium is corrupt — fail loud (`invalid-record`)
 * rather than serving a half record.
 *
 * @param {{z: object}} deps the host zod namespace (`import { z } from 'zod'`)
 * @returns {{projectValueSchema: object, nodeValueSchema: object, edgeValueSchema: object, attemptValueSchema: object, notificationValueSchema: object, proposalValueSchema: object, metaValueSchema: object}}
 */
export function buildValueSchemas({ z } = {}) {
  if (z === null || typeof z !== 'object' || typeof z.looseObject !== 'function') {
    throw new TypeError('buildValueSchemas({ z }) requires the zod namespace')
  }
  // `NODE_KINDS` / `NODE_STATUSES` come from `domain.js`, so the durable
  // boundary rejects exactly the kinds/statuses the write path accepts.
  return {
    projectValueSchema: z.looseObject({
      id: z.string().min(1),
      name: z.string().min(1),
      cwd: z.string().min(1),
      planVersion: z.number().int().nonnegative(),
      // v0.5 / P2：计划审批状态。旧记录没有这些字段，全部 optional 以兼容打开。
      brief: z.string().optional(),
      status: z.string().optional(),
      approvedPlanVersion: z.number().int().positive().nullable().optional(),
      planApprovals: z.array(z.unknown()).optional(),
      plannerSessionId: z.string().min(1).nullable().optional(),
      plannerSandboxPinned: z.boolean().nullable().optional(),
      // P3-01：暂停/阻塞原因与预算累计；v1 记录没有，optional 兼容。
      statusReason: z.looseObject({
        code: z.string().min(1),
        message: z.string().optional(),
        at: z.number().nullable().optional(),
        by: z.string().nullable().optional(),
      }).nullable().optional(),
      budgetUsed: z.looseObject({
        attemptsRecorded: z.number().nonnegative().optional(),
        attemptsRetryCounted: z.number().nonnegative().optional(),
        attemptsBudgetCounted: z.number().nonnegative().optional(),
        tokensIn: z.number().nonnegative().optional(),
        tokensOut: z.number().nonnegative().optional(),
        activeMs: z.number().nonnegative().optional(),
        reservedTokens: z.number().nonnegative().optional(),
        dayTokensUsed: z.number().nonnegative().optional(),
      }).optional(),
      // P3-11：驱动租约与连续失败计数；v1 记录没有，optional。
      driverLease: z.looseObject({
        sessionId: z.string().min(1),
        heartbeatAt: z.number(),
        expiresAt: z.number(),
      }).nullable().optional(),
      consecutiveFailures: z.number().int().nonnegative().optional(),
      settings: z.unknown().optional(),
      updatedAt: z.number().optional(),
      createdAt: z.number(),
    }),
    nodeValueSchema: z.looseObject({
      id: z.string().min(1),
      projectId: z.string().min(1),
      parentId: z.string().min(1).nullable(),
      kind: z.enum(NODE_KIND_NAMES),
      cat: z.string().nullable().optional(),
      name: z.string().min(1),
      status: z.enum(NODE_STATUS_NAMES),
      // P3-02：规格版本（CAS）与受阻原因；v1 记录没有，optional 兼容。
      version: z.number().int().positive().optional(),
      blockedReason: z.looseObject({
        code: z.string().min(1),
        message: z.string().optional(),
      }).nullable().optional(),
      readOnly: z.boolean().optional(),
      checks: z.array(z.unknown()).optional(),
      targetNodeId: z.string().min(1).nullable().optional(),
      waitFor: z.string().optional(),
      estimateFiles: z.number().nonnegative().nullable().optional(),
      pinnedVersion: z.number().int().positive().nullable().optional(),
      attempts: z.string().optional(),
      stalled: z.boolean().optional(),
      lastFail: z.string().optional(),
      intent: z.string(),
      executor: z.string(),
      acceptance: z.array(z.string()),
      scope: z.array(z.string()),
      system: z.boolean(),
      collapsed: z.boolean(),
      order: z.number(),
      chatSessionId: z.string().min(1).nullable(),
      chatParentSessionId: z.string().min(1).nullable(),
      // Task 4 修复轮：可选以兼容修复前落库的节点记录（缺失 = null/未知）。
      chatSandboxPinned: z.boolean().nullable().optional(),
      // P3-01：执行引擎字段；v1 记录没有，optional 兼容。
      activeSessionId: z.string().min(1).nullable().optional(),
      lastAttemptId: z.string().min(1).nullable().optional(),
      estimate: z.looseObject({
        files: z.number().nonnegative().nullable().optional(),
        minutes: z.number().positive().nullable().optional(),
        tokens: z.number().nonnegative().nullable().optional(),
      }).optional(),
      retryPolicy: z.looseObject({
        kind: z.string().optional(),
        consumesAttempt: z.boolean().optional(),
        backoffMs: z.number().nonnegative().optional(),
        maxAttempts: z.number().positive().nullable().optional(),
      }).nullable().optional(),
      expectedDuration: z.number().positive().nullable().optional(),
      // P4-04：契约冻结状态
      freezeState: z.string().optional(),
      frozenVersion: z.number().int().positive().nullable().optional(),
      // S1：需求追踪与验收项；旧记录没有，optional 兼容。
      requirementIds: z.array(z.string().min(1)).optional(),
      acceptanceItems: z.array(z.looseObject({
        id: z.string().min(1),
        text: z.string().optional(),
        weight: z.number().positive().optional(),
        requirementId: z.string().min(1).optional(),
      })).optional(),
      // 第三层验收（引擎维护；旧记录没有，optional 兼容）。
      acceptanceStatus: z.enum(['pending', 'passed', 'rejected']).nullable().optional(),
      acceptanceRound: z.number().int().positive().nullable().optional(),
      acceptanceReviewId: z.string().min(1).nullable().optional(),
      acceptanceFeedback: z.looseObject({
        reviewId: z.string().nullable().optional(),
        round: z.number().int().positive().nullable().optional(),
        docPath: z.string().nullable().optional(),
        summary: z.string().optional(),
        issues: z.array(z.string()).optional(),
        at: z.number().nullable().optional(),
      }).nullable().optional(),
      acceptanceOf: z.string().min(1).nullable().optional(),
      acceptanceTargetAttemptId: z.string().min(1).nullable().optional(),
      acceptanceChecklist: z.array(z.looseObject({
        id: z.string().min(1),
        text: z.string().optional(),
        verify: z.string().optional(),
        required: z.boolean().optional(),
        visual: z.boolean().optional(),
        source: z.string().optional(),
      })).optional(),
      acceptanceMachine: z.looseObject({
        attemptId: z.string().nullable().optional(),
        nodeVersion: z.number().nullable().optional(),
        treeVersion: z.number().nullable().optional(),
        files: z.array(z.string()).optional(),
        deleted: z.array(z.string()).optional(),
        checks: z.array(z.looseObject({ id: z.string(), ok: z.boolean().optional(), exitCode: z.number().nullable().optional(), message: z.string().optional() })).optional(),
        integration: z.array(z.looseObject({ id: z.string(), ok: z.boolean().optional(), exitCode: z.number().nullable().optional(), message: z.string().optional() })).optional(),
        layers: z.array(z.string()).optional(),
      }).nullable().optional(),
      acceptanceVerdict: z.enum(['pass', 'reject']).nullable().optional(),
      acceptanceDocPath: z.string().min(1).nullable().optional(),
      acceptanceScreenshots: z.array(z.string()).optional(),
      acceptanceIssues: z.array(z.string()).optional(),
      acceptanceResults: z.array(z.looseObject({
        id: z.string().min(1),
        ok: z.boolean().optional(),
        note: z.string().optional(),
        evidence: z.string().optional(),
      })).optional(),
      acceptanceReviewedAt: z.number().nullable().optional(),
      staleReason: z.looseObject({
        code: z.string().min(1),
        message: z.string().optional(),
        at: z.number().nullable().optional(),
      }).nullable().optional(),
      createdAt: z.number(),
      updatedAt: z.number(),
    }),
    edgeValueSchema: z.looseObject({
      id: z.string().min(1),
      projectId: z.string().min(1),
      from: z.string().min(1),
      to: z.string().min(1),
      type: z.enum(EDGE_TYPES),
    }),
    // P3-01：attempt 记录（spec §5.5）。只有核心键必填；证据/结果随 retention
    // 策略被裁剪，所以这里保持 loose，拒绝缺失主键/序号的损坏记录。
    attemptValueSchema: z.looseObject({
      attemptId: z.string().min(1),
      projectId: z.string().min(1),
      nodeId: z.string().min(1),
      attemptNo: z.number().int().positive(),
      startedAt: z.number(),
      retention: z.enum(['full', 'summary']),
      // P3-07：claim 工具写入的结果与时间；旧记录没有，optional。
      claim: z.unknown().optional(),
      claimedAt: z.number().optional(),
      correctionRounds: z.number().int().nonnegative().optional(),
    }),
    // P3-01：通知 outbox（spec §8.8 / §12.1），键 `${projectId}/${dedupeKey}`。
    notificationValueSchema: z.looseObject({
      dedupeKey: z.string().min(1),
      projectId: z.string().min(1),
      kind: z.string().min(1),
      message: z.string(),
      createdAt: z.number(),
    }),
    // P4-02：影响传播提议（spec §9.5），键 proposalId。状态/类别用 string 容忍未来取值。
    proposalValueSchema: z.looseObject({
      proposalId: z.string().min(1),
      projectId: z.string().min(1),
      nodeId: z.string().min(1),
      changeClass: z.string().min(1),
      status: z.string().min(1),
      createdAt: z.number(),
      updatedAt: z.number(),
      appliedAt: z.number().nullable().optional(),
      effect: z.unknown().optional(),
    }),
    // v4/S1：需求项（键 `${projectId}/${requirementId}`）。只校验主键/状态，其余宽松。
    requirementValueSchema: z.looseObject({
      requirementId: z.string().min(1),
      projectId: z.string().min(1),
      statement: z.string().min(1),
      status: z.enum(REQUIREMENT_STATUS_NAMES),
      priority: z.enum(REQUIREMENT_PRIORITY_NAMES).optional(),
      createdAt: z.number(),
    }),
    // v4/S1：变更集（键 `${projectId}/${changesetId}`）。
    changesetValueSchema: z.looseObject({
      changesetId: z.string().min(1),
      projectId: z.string().min(1),
      kind: z.enum(CHANGESET_KIND_NAMES),
      status: z.enum(CHANGESET_STATUS_NAMES),
      baseVersion: z.number().int().nonnegative(),
      toVersion: z.number().int().positive(),
      createdAt: z.number(),
    }),
    // v4/S1：树版本（键 `${projectId}/${version}`）；快照可能很大，spec 只校验外壳。
    treeVersionValueSchema: z.looseObject({
      version: z.number().int().nonnegative(),
      projectId: z.string().min(1),
      hash: z.string().min(1),
      snapshot: z.looseObject({
        nodes: z.array(z.unknown()),
        edges: z.array(z.unknown()),
      }).optional(),
      createdAt: z.number(),
    }),
    // v4/S1：证据（键 `${projectId}/${evidenceId}`）；哈希链字段必填。
    evidenceValueSchema: z.looseObject({
      evidenceId: z.string().min(1),
      projectId: z.string().min(1),
      nodeId: z.string().min(1),
      kind: z.enum(EVIDENCE_KIND_NAMES),
      contentHash: z.string().min(1),
      recordHash: z.string().min(1),
      status: z.enum(EVIDENCE_STATUS_NAMES),
      createdAt: z.number(),
    }),
    // v4/S1：审批决策（键 `${projectId}/${decisionId}`）；绑定字段必填。
    decisionValueSchema: z.looseObject({
      decisionId: z.string().min(1),
      projectId: z.string().min(1),
      kind: z.enum(DECISION_KIND_NAMES),
      verdict: z.enum(DECISION_VERDICT_NAMES),
      status: z.enum(DECISION_STATUS_NAMES),
      subjectHash: z.string().min(1),
      contentHash: z.string().min(1),
      nonce: z.string().min(1),
      issuedAt: z.number(),
      expiresAt: z.number(),
      approver: z.looseObject({ id: z.string().min(1) }),
      // S3：双人复核；旧记录没有，optional 兼容。
      requiredApprovals: z.number().int().positive().optional(),
      approvals: z.array(z.looseObject({
        approverId: z.string().min(1).nullable().optional(),
        kind: z.string().optional(),
        at: z.number().nullable().optional(),
      })).optional(),
      createdAt: z.number(),
    }),
    // v5/S4：验收锁（键 `${projectId}/${nodeId}`）。
    acceptanceLockValueSchema: z.looseObject({
      lockId: z.string().min(1),
      projectId: z.string().min(1),
      nodeId: z.string().min(1),
      treeVersion: z.number().int().nonnegative().nullable().optional(),
      nodeVersion: z.number().int().positive().nullable().optional(),
      scope: z.array(z.string()).optional(),
      files: z.array(z.looseObject({
        path: z.string().min(1),
        hash: z.string().min(1),
      })).optional(),
      createdAt: z.number(),
      updatedAt: z.number().optional(),
    }),
    // v6/S4：副作用 effect log（键 `${projectId}/${effectId}`）。
    effectValueSchema: z.looseObject({
      effectId: z.string().min(1),
      projectId: z.string().min(1),
      key: z.string().min(1),
      kind: z.enum(['merge', 'integration', 'migration', 'deploy', 'external', 'other']).optional(),
      status: z.enum(['started', 'done', 'failed', 'skipped']).optional(),
      createdAt: z.number(),
    }),
    // v6/S4：异常队列（键 `${projectId}/${exceptionId}`）。
    exceptionValueSchema: z.looseObject({
      exceptionId: z.string().min(1),
      projectId: z.string().min(1),
      nodeId: z.string().min(1),
      class: z.string().min(1),
      code: z.string().min(1),
      status: z.enum(['open', 'resolved', 'dismissed']),
      createdAt: z.number(),
    }),
    // v5/S4：合并记录（键 `${projectId}/${mergeId}`）。
    mergeValueSchema: z.looseObject({
      mergeId: z.string().min(1),
      projectId: z.string().min(1),
      nodeId: z.string().min(1),
      status: z.enum(['queued', 'merging', 'applied', 'conflict', 'failed', 'skipped']),
      createdAt: z.number(),
      attemptId: z.string().min(1).nullable().optional(),
      attemptNo: z.number().int().positive().nullable().optional(),
      nodeVersion: z.number().int().nullable().optional(),
      treeVersion: z.number().int().nonnegative().nullable().optional(),
      scope: z.array(z.string()).optional(),
      preparedDir: z.string().nullable().optional(),
      workspaceDir: z.string().nullable().optional(),
      before: z.unknown().optional(),
      queuedAt: z.number().nullable().optional(),
      files: z.array(z.string()).optional(),
      deleted: z.array(z.string()).optional(),
      conflicts: z.array(z.string()).optional(),
      integration: z.unknown().optional(),
    }),
    // `store.js` records the write sequence as a BARE NUMBER
    // (`meta.put('write:seq', n + 1)`). The brief sketched `{ seq: z.number() }`;
    // declaring only that object would make the domain unopenable
    // (`invalid-record`) right after the first write. Accept both shapes so the
    // store contract and the forward-compatible object form both load; the
    // value is observational either way.
    metaValueSchema: z.union([
      z.number().nonnegative(),
      z.looseObject({ seq: z.number().nonnegative() }),
    ]),
  }
}

/**
 * Build the `orchestrator` domain spec.
 *
 * @param {object} deps
 * @param {object} deps.z the zod namespace
 * @param {(spec: object) => object} deps.defineDomain the storage-domain helper
 * @param {object} [deps.schemas] prebuilt {@link buildValueSchemas} result, so
 *   `domain-open.js` can export the exact schemas the spec uses
 * @returns {object} the domain spec handed to `storageDomain.open()`
 */
export function buildDomainSpec({ z, defineDomain, schemas } = {}) {
  if (typeof defineDomain !== 'function') {
    throw new TypeError('buildDomainSpec({ defineDomain }) requires the storage-domain defineDomain helper')
  }
  const built = schemas ?? buildValueSchemas({ z })
  return defineDomain({
    name: DOMAIN_NAME,
    version: DOMAIN_VERSION,
    // v1–v3 文件（缺新表/新字段）仍可打开：
    // backend 初始化缺失表为空表，zod 的 optional 字段保持缺失或原样返回。
    compatibleVersions: COMPATIBLE_VERSIONS,
    tables: {
      projects: { valueSchema: built.projectValueSchema },
      nodes: { valueSchema: built.nodeValueSchema },
      edges: { valueSchema: built.edgeValueSchema },
      attempts: { valueSchema: built.attemptValueSchema },
      notifications: { valueSchema: built.notificationValueSchema },
      proposals: { valueSchema: built.proposalValueSchema },
      requirements: { valueSchema: built.requirementValueSchema },
      changesets: { valueSchema: built.changesetValueSchema },
      tree_versions: { valueSchema: built.treeVersionValueSchema },
      evidence: { valueSchema: built.evidenceValueSchema },
      decisions: { valueSchema: built.decisionValueSchema },
      acceptance_locks: { valueSchema: built.acceptanceLockValueSchema },
      merges: { valueSchema: built.mergeValueSchema },
      effects: { valueSchema: built.effectValueSchema },
      exceptions: { valueSchema: built.exceptionValueSchema },
      meta: { valueSchema: built.metaValueSchema },
    },
  })
}
