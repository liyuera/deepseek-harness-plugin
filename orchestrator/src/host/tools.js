/**
 * Agent-facing orchestration tools (`orch_project` / `orch_node` /
 * `orch_status`).
 *
 * Two layers, both injectable and Node-testable:
 *
 *   makeToolHandlers({ store })          pure handlers over the Task 2 store,
 *                                        each `(args, workspace)` and returning
 *                                        `{ ok:true, data }` / `{ ok:false, code, message }`
 *   makeToolDefinitions({ store, workspaceOf })
 *                                        host tool definitions: JSON Schema
 *                                        parameters + `execute(args, exec)` that
 *                                        resolves the caller workspace and
 *                                        delegates to a handler
 *
 * The workspace is the calling agent's session header cwd (`exec.agent.session
 * .header.cwd` + `exec.agent.id` as sessionId, wired in `index.js`). Every
 * project lookup asserts `project.cwd === workspace.cwd`, so one workspace can
 * never read or write another workspace's project by guessing its id.
 *
 * The handlers are the real validation boundary: DSH's ordinary
 * `tools.register` path does NOT pre-validate arguments (P0 findings and
 * `mr-loop/src/host/tools.js`), so `execute` rejects unknown fields itself and
 * the handlers re-check every field they depend on. The registered JSON Schema
 * still declares the accepted shape and `additionalProperties:false` (for
 * clients that validate it, and as machine-readable documentation).
 */
import { NODE_KINDS, NODE_STATUSES, stripHostManagedFields } from './domain.js'
import { normalizeProjectSettings } from './project-settings.js'
import { validateClaim } from './engine/claim.js'
import { CHANGE_CLASSES, classifyChange, computeImpact, decidePropagation } from './engine/impact.js'
import { createPlanService, scanWorkspace } from './plan.js'
import { createChangesetService } from './engine/changeset-service.js'
import { computeProgress } from './engine/traceability.js'
import { verifyEvidenceChain } from './engine/evidence.js'
import { replayManifest } from './engine/evidence-replay.js'
import { computeMetrics } from './engine/metrics.js'
import { createAuditReviewService } from './engine/audit-review.js'
import { DEFAULT_AUDIT_ROOT, verifyAuditChain } from './audit-files.js'
import { computeQualityReport } from './engine/quality.js'
import { buildSecurityReport } from './engine/security.js'
import { createEffectLog } from './engine/effects.js'
import { createExceptionQueue } from './engine/exceptions.js'
import { taskTreeOf } from './engine/changeset.js'
import path from 'node:path'

const NODE_KIND_NAMES = [...NODE_KINDS]
const NODE_STATUS_NAMES = [...NODE_STATUSES]
/** 既有节点上只能走 orch_propose + 人工审批的字段（spec §9.4 / V20）。 */
const HUMAN_ONLY_FIELDS = Object.freeze(['parentId', 'kind', 'scope', 'executor', 'system', 'checks'])
/** proposal.patch 的大小上限（有界入库）。 */
const PATCH_MAX_BYTES = 16 * 1024

/** 引擎独占的终态：agent 工具不能直接写（spec §8.10.1；模型只能 claim）。 */
const ENGINE_TERMINAL_STATUSES = new Set(['done', 'failed', 'cancelled'])

const fail = (code, message) => ({ ok: false, code, message })

/** 工作区内的相对路径解析（拒绝绝对路径、`..`、symlink 越界由 realpath 前缀检查兜底）。 */
function resolveWorkspacePath(cwd, relative) {
  if (typeof relative !== 'string' || relative.trim() === '') return null
  if (relative.startsWith('/') || relative.startsWith('~') || relative.includes('..')) return null
  return path.join(cwd, relative)
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const nonEmptyString = (value) => typeof value === 'string' && value.trim() !== ''

/** Host tool parameters must reject unknown fields (`additionalProperties:false`) under the enforced JSON Schema subset. */
const objectSchema = (properties, required = []) => ({
  type: 'object',
  properties,
  ...(required.length === 0 ? {} : { required }),
  additionalProperties: false,
})

const nullableString = Object.freeze({ oneOf: [{ type: 'string' }, { type: 'null' }] })

/**
 * Node input accepted by `orch_node`; timestamps/ids are store-owned, and the
 * chat-session binding fields (`chatSessionId`/`chatParentSessionId`/
 * `chatSandboxPinned`) are deliberately absent: only the node-session service
 * may write them (`store.setNodeChat`), so a node write can never fake a pinned
 * session that `session/open` would then trust.
 */
const nodeInputSchema = objectSchema({
  id: { type: 'string', description: '节点 id；create 时省略则自动生成，update/delete 必填' },
  kind: { type: 'string', enum: NODE_KIND_NAMES, description: '节点类型' },
  name: { type: 'string', description: '节点名称' },
  parentId: { ...nullableString, description: '父节点 id；根节点为 null' },
  status: { type: 'string', enum: NODE_STATUS_NAMES, description: '节点状态（默认 draft）' },
  intent: { type: 'string', description: '目标/意图' },
  executor: { type: 'string', description: '执行者（可选）' },
  acceptance: { type: 'array', items: { type: 'string' }, description: '验收要点' },
  acceptanceItems: { type: 'array', items: { type: 'object' }, description: '带 id/权重的验收项（可选）' },
  requirementIds: { type: 'array', items: { type: 'string' }, description: '关联需求 id（可选）' },
  scope: { type: 'array', items: { type: 'string' }, description: '涉及文件/范围' },
  checks: {
    type: 'array',
    items: objectSchema({
      id: { type: 'string' },
      name: { type: 'string' },
      command: { type: 'string' },
      kind: { type: 'string' },
      expectedExit: { type: 'number' },
      timeoutMs: { type: 'number' },
    }),
    description: '确定性检查（命令/期望退出码）',
  },
  system: { type: 'boolean', description: '是否系统节点' },
  collapsed: { type: 'boolean', description: '画布折叠状态' },
  order: { type: 'number', description: '同级排序' },
})

/** 计划节点（`orch_plan.nodes[]`）的 JSON Schema。 */
const planNodeSchema = objectSchema({
  id: { type: 'string' },
  parent: { ...nullableString, description: '父节点 id（兼容旧写法）' },
  parentId: { ...nullableString, description: '父节点 id' },
  kind: { type: 'string', enum: ['project', 'phase', 'task', 'review', 'gate', 'human'] },
  cat: {
    type: 'string',
    enum: ['spec', 'decision', 'contract', 'api', 'page', 'component', 'migration', 'integration', 'test', 'doc', 'bugfix'],
    description: '仅 task 的交付物类别',
  },
  title: { type: 'string' },
  name: { type: 'string' },
  intent: { type: 'string' },
  acceptance: { type: 'array', items: { type: 'string' } },
  acceptanceItems: { type: 'array', items: { type: 'object' }, description: '带 id/权重的验收项（可选）' },
  requirementIds: { type: 'array', items: { type: 'string' }, description: '关联需求 id（可选）' },
  scope: { type: 'array', items: { type: 'string' } },
  readOnly: { type: 'boolean' },
  checks: {
    type: 'array',
    items: objectSchema({
      id: { type: 'string' },
      name: { type: 'string' },
      command: { type: 'string' },
      kind: { type: 'string' },
      timeoutMs: { type: 'number' },
      weight: { type: 'number' },
      required: { type: 'boolean' },
      expectExit: { type: 'number' },
      paths: { type: 'array', items: { type: 'string' } },
    }),
  },
  estimate: objectSchema({ files: { type: 'number' } }),
  targetNodeId: { ...nullableString },
  gate: { type: 'string', enum: ['none', 'human'] },
  executor: { type: 'string' },
  order: { type: 'number' },
})

const planEdgeSchema = objectSchema({
  id: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  type: { type: 'string', enum: ['depends', 'informs', 'blocks', 'verifies', 'consumes'] },
}, ['from', 'to'])

/** Parameters registered with the host; also the shape the model sees. */
export const TOOL_PARAMETERS = Object.freeze({
  project: objectSchema({
    action: { type: 'string', enum: ['create', 'list', 'open', 'update', 'delete'], description: 'create 新建；list 列出；open 读取；update 改项目设置；delete 删除（含节点/边/执行记录，不可恢复）' },
    name: { type: 'string', description: 'create 的项目名（默认「未命名项目」）' },
    cwd: { type: 'string', description: 'create 的工作目录，必须等于当前会话工作区（省略则取当前工作区）' },
    projectId: { type: 'string', description: 'open/update/delete 的项目 id' },
    settings: objectSchema({
      isolateWorktrees: { type: 'boolean', description: '是否开启隔离工作区（可写节点在 .orchestrator/iso 副本执行，成功后按 scope 回写）' },
      maxWorkers: { type: 'integer', minimum: 1, maximum: 100, description: '项目并发 worker 上限（1–100；实际并发还受宿主 maxActiveSubagents-2 限制）' },
      mergeQueue: { type: 'boolean', description: '开启延迟合并队列：验收通过先入队，由引擎合并并跑集成检查后再落 done' },
      integrationChecks: { type: 'array', items: { type: 'string' }, description: '项目级集成检查命令（合并后执行，≤10 条）' },
      qualityGate: { type: 'boolean', description: '开启质量门禁：叶子全部 done 后评估，通过 done / 失败 paused' },
      allowDangerousChecks: { type: 'boolean', description: '放行危险 checks（默认 false；不建议，仅紧急排障）' },
      qualityThresholds: {
        type: 'object',
        description: '质量阈值（0–1）：minEvidenceCoverage/maxStaleEvidenceRate/maxAuditRejectRate/maxIntegrationFailureRate',
        additionalProperties: { type: 'number', minimum: 0, maximum: 1 },
      },
    }),
  }, ['action']),
  node: objectSchema({
    action: { type: 'string', enum: ['create', 'update', 'delete'], description: '节点写操作' },
    projectId: { type: 'string', description: '所属项目 id' },
    nodeId: { type: 'string', description: 'delete 的节点 id' },
    cascade: { type: 'boolean', description: 'delete 时是否级联删除子孙（默认 false）' },
    node: { ...nodeInputSchema, description: 'create/update 的节点内容' },
  }, ['action', 'projectId']),
  scan: objectSchema({
    path: { type: 'string', description: '可选：工作区内的相对目录（默认当前工作区根）' },
  }),
  impact: objectSchema({
    projectId: { type: 'string', description: '所属项目 id' },
    nodeId: { type: 'string', description: '变更节点 id' },
    change: objectSchema({
      class: { type: 'string', enum: [...CHANGE_CLASSES], description: '变更类别（省略则由 fields/patch 推断）' },
      fields: { type: 'array', items: { type: 'string' }, description: '变更字段名（用于推断类别）' },
      patch: { type: 'object', description: '拟变更的 patch（用于推断类别）' },
    }),
  }, ['projectId', 'nodeId']),
  propose: objectSchema({
    projectId: { type: 'string', description: '所属项目 id' },
    nodeId: { type: 'string', description: '变更节点 id' },
    changeClass: { type: 'string', enum: [...CHANGE_CLASSES], description: '变更类别' },
    patch: { type: 'object', description: '拟变更内容（有界）' },
    rationale: { type: 'string', description: '变更理由（≤2000 字）' },
    baseNodeVersion: { type: 'number', description: '快照的节点版本（可选，缺省取当前值）' },
  }, ['projectId', 'nodeId', 'changeClass', 'patch']),
  submitResult: objectSchema({
    status: { type: 'string', enum: ['done', 'blocked'], description: 'done 完成 / blocked 受阻' },
    summary: { type: 'string', description: '做了什么（≤500 字）' },
    changedFiles: { type: 'array', items: { type: 'string' }, description: '改动的文件（相对工作区）' },
    deviations: { type: 'array', items: { type: 'string' }, description: '偏离/越界的说明' },
    failedChecks: { type: 'array', items: { type: 'string' }, description: '失败/未完成的验收项' },
    evidence: { type: 'object', description: '结构化证据（可选）' },
    acceptance: objectSchema({
      verdict: { type: 'string', enum: ['pass', 'reject'], description: '验收结论：通过 / 不通过' },
      checklist: {
        type: 'array',
        items: objectSchema({
          id: { type: 'string', description: '核对项 id（必须来自节点 acceptanceChecklist）' },
          ok: { type: 'boolean', description: '该项是否通过' },
          note: { type: 'string', description: '实测结果（≤2000 字）' },
          evidence: { type: 'string', description: '命令输出/截图/文件证据' },
        }, ['id', 'ok']),
        description: '逐条核对结果（必须覆盖全部核对项）',
      },
      issues: { type: 'array', items: { type: 'string' }, description: '不通过项与修复建议（reject 必填）' },
      docPath: { type: 'string', description: '验收文档相对路径（必须是节点登记的路径）' },
      screenshots: { type: 'array', items: { type: 'string' }, description: '截图相对路径（视觉项至少 1 张）' },
    }, ['verdict', 'checklist', 'docPath']),
    code: { type: 'string', description: 'blocked 的原因码' },
  }, ['status', 'summary']),
  plan: objectSchema({
    projectId: { type: 'string', description: '所属项目 id' },
    mode: { type: 'string', enum: ['merge', 'replace-subtree'], description: 'P2 仅支持 merge' },
    project: objectSchema({ title: { type: 'string' }, brief: { type: 'string' } }),
    nodes: { type: 'array', items: planNodeSchema, description: '计划节点（kind/cat/parent/scope/acceptance…）' },
    edges: { type: 'array', items: planEdgeSchema, description: '边（可省略 id，宿主补）' },
    requirements: {
      type: 'array',
      items: objectSchema({
        requirementId: { type: 'string' },
        statement: { type: 'string' },
        priority: { type: 'string', enum: ['must', 'should', 'could'] },
        acceptance: { type: 'array', items: { type: 'string' } },
      }, ['statement']),
      description: '计划关联的需求项（登记到 requirements 表并计入变更集）',
    },
  }, ['projectId', 'nodes']),
  effect: objectSchema({
    action: { type: 'string', enum: ['get', 'record', 'list'], description: 'get 幂等检查；record 记录副作用；list 列表' },
    projectId: { type: 'string', description: '所属项目 id' },
    nodeId: { type: 'string', description: '关联节点 id（可选）' },
    key: { type: 'string', description: '幂等键（get/record 必填）' },
    kind: { type: 'string', enum: ['merge', 'integration', 'migration', 'deploy', 'external', 'other'] },
    status: { type: 'string', enum: ['started', 'done', 'failed', 'skipped'] },
    detail: { type: 'object', description: '结构化详情（可选）' },
  }, ['action', 'projectId']),
  exception: objectSchema({
    action: { type: 'string', enum: ['list', 'resolve'], description: 'list 异常队列；resolve 关闭节点 open 异常' },
    projectId: { type: 'string', description: '所属项目 id' },
    nodeId: { type: 'string', description: 'resolve/list 过滤的节点 id' },
    status: { type: 'string', enum: ['open', 'resolved', 'dismissed'], description: 'list 状态过滤' },
    resolution: { type: 'string', description: 'resolve 说明' },
  }, ['action', 'projectId']),
  review: objectSchema({
    action: { type: 'string', enum: ['blind', 'list'], description: 'blind 对节点最近 attempt 盲评；list 列出盲评决策' },
    projectId: { type: 'string', description: '所属项目 id' },
    nodeId: { type: 'string', description: 'blind 的节点 id' },
  }, ['action', 'projectId']),
  audit: objectSchema({
    action: { type: 'string', enum: ['list', 'review', 'verify-log'], description: 'list 抽样队列；review 记录复核结论；verify-log 校验审计哈希链' },
    projectId: { type: 'string', description: '所属项目 id' },
    root: { type: 'string', description: 'verify-log 的审计日志根目录（默认 ~/.dsh/orchestrator/logs）' },
    decisionId: { type: 'string', description: 'review 的被审决策 id' },
    verdict: { type: 'string', enum: ['approve', 'reject'], description: '复核结论（reject=误放信号）' },
    reason: { type: 'string', description: '复核理由（≤2000 字）' },
  }, ['action', 'projectId']),
  security: objectSchema({
    projectId: { type: 'string', description: '所属项目 id' },
  }, ['projectId']),
  quality: objectSchema({
    projectId: { type: 'string', description: '所属项目 id' },
  }, ['projectId']),
  metrics: objectSchema({
    projectId: { type: 'string', description: '所属项目 id' },
  }, ['projectId']),
  evidence: objectSchema({
    action: { type: 'string', enum: ['list', 'verify', 'replay'], description: 'list 列出证据并校验链；verify 只校验链；replay 复核单条证据与当前节点/环境是否一致' },
    evidenceId: { type: 'string', description: 'replay 的证据 id' },
    projectId: { type: 'string', description: '所属项目 id' },
    nodeId: { type: 'string', description: 'list 可按节点过滤' },
    status: { type: 'string', description: 'list 可按状态过滤（valid/stale/…）' },
  }, ['action', 'projectId']),
  require: objectSchema({
    action: { type: 'string', enum: ['list', 'create', 'update', 'drop'], description: 'list 列出；create/update/drop 写需求项' },
    projectId: { type: 'string', description: '所属项目 id' },
    requirement: objectSchema({
      requirementId: { type: 'string', description: 'update/drop 必填；create 省略则自动生成' },
      statement: { type: 'string', description: '需求描述（create 必填）' },
      priority: { type: 'string', enum: ['must', 'should', 'could'] },
      acceptance: { type: 'array', items: { type: 'string' }, description: '可验证的验收标准' },
      reason: { type: 'string', description: 'drop 原因' },
      patch: { type: 'object', description: 'update 的增量字段（statement/priority/acceptance）' },
    }),
  }, ['action', 'projectId']),
  change: objectSchema({
    action: { type: 'string', enum: ['preview', 'apply', 'decide', 'list', 'get'], description: 'preview 生成草案/影响面/策略判定；decide 人工审批（approve/reject）；apply 应用；list/get 只读' },
    decision: { type: 'string', enum: ['approve', 'reject'], description: 'decide 的判决' },
    projectId: { type: 'string', description: '所属项目 id' },
    changesetId: { type: 'string', description: 'apply/get 的变更集 id（preview 返回）' },
    decisionId: { type: 'string', description: 'apply 可附审批决策 id（省略则由策略引擎判定；escalate 后先 decide 再 apply）' },
    reason: { type: 'string', description: 'decide 的理由（≤2000 字）' },
    status: { type: 'string', description: 'list 的状态过滤' },
    changes: objectSchema({
      kind: { type: 'string', enum: ['requirement-change', 'plan-revision', 'manual-edit'] },
      nodes: {
        type: 'array',
        items: objectSchema({
          op: { type: 'string', enum: ['add', 'update', 'remove'] },
          nodeId: { type: 'string' },
          node: { type: 'object', description: 'add 的节点（id/kind/name/parentId/scope/acceptance…）' },
          patch: { type: 'object', description: 'update 的字段增量（name/intent/acceptance/acceptanceItems/scope/checks/requirementIds/cat/order）' },
        }, ['op']),
      },
      edges: {
        type: 'array',
        items: objectSchema({
          op: { type: 'string', enum: ['add', 'remove'] },
          edge: { type: 'object', description: 'add: {from,to,type}；remove 可按 from/to/type 匹配' },
          edgeId: { type: 'string' },
        }, ['op']),
      },
      requirements: objectSchema({
        added: { type: 'array', items: { type: 'object' } },
        updated: { type: 'array', items: { type: 'object' } },
        removed: { type: 'array', items: { type: 'object' } },
      }),
    }),
  }, ['action', 'projectId']),
  status: objectSchema({
    projectId: { type: 'string', description: '要读取状态的项目 id' },
  }, ['projectId']),
  retry: objectSchema({
    projectId: { type: 'string', description: '所属项目 id' },
    nodeId: { type: 'string', description: '要重试的 blocked 节点 id' },
    reason: { type: 'string', description: '重试说明（可选，写入审计）' },
  }, ['projectId', 'nodeId']),
})

/** Tool descriptions (shared by registration and diagnostics). */
export const TOOL_DESCRIPTIONS = Object.freeze({
  project: 'Lattice 项目：create 新建、list 列出、open 读取（含节点/边）、update 改项目设置（isolateWorktrees/maxWorkers）、delete 删除（级联，不可恢复）。',
  node: 'Lattice 节点：在项目内 create/update/delete 节点（改父级/状态/验收等）；delete 有子节点时需要 cascade。',
  status: 'Lattice 项目状态：返回项目、节点、边与统计（total/done/running）。',
  scan: 'Lattice 工作区勘察：返回技术栈/包管理器/目录/测试/README/git 分支等有界画像（不跑子进程、不读凭据）。',
  plan: 'Lattice 计划提交：计划校验（V1–V24，含 V22 需求覆盖）→ merge 落库 → planVersion+1 → 生成 sys:plan-approval-vN 人工审批门禁；校验失败不写任何节点。',
  impact: 'Lattice 影响面预演（只读）：给出变更类别、受影响节点（下游/上游/兄弟+原因）、首跳计数与自动/人工传播判定；不落库。',
  propose: 'Lattice 变更提议：把既有节点的 spec/contract/structure/scope 变更写入 proposals（同 node+类别合并）、返回影响面；人工批准后由宿主执行传播，不直接改节点。',
  submitResult: 'Lattice 节点执行结果：在 task/review 或普通审批节点（gate/human，非系统门禁）会话里提交 claim（status/summary/changedFiles…）。claim 只触达验收流程，不直接写 done；终态由引擎写。验收评审节点还需附带 acceptance（verdict/checklist/docPath/screenshots/issues）。',
  retry: 'Lattice 重试：把 blocked 节点解除阻塞回 ready（引擎会重新派发）；非 blocked 节点拒绝。与画布「重试」按钮同义。',
  effect: 'Lattice 副作用日志（S4）：get 先查幂等键、record 记录迁移/发布/外部调用结果、list 列表；同 project+key 重复 record 不新增行。',
  exception: 'Lattice 异常队列（S4）：list 按类查看受阻节点（含修复上限）；resolve 人工裁决关闭 open 异常；重试派发时会自动 resolve。',
  review: 'Lattice 盲评审查（S2/S3）：blind 用独立子代理只看节点契约/改动面/checks/证据做盲评（不看开发自述），结论落 blind-review 决策；list 只读。',
  audit: 'Lattice 审计（S3/S7）：list 返回按风险抽中的决策与复核状态；review 记录 human 复核结论（append-only audit-review decision，reject 作为误放信号）；verify-log 离线校验 agent/engine/ui/human 日志哈希链。',
  security: 'Lattice 安全报告（S7）：危险命令/凭据访问扫描、scope 覆盖、隔离/合并/质量门禁开关、证据篡改/越界统计与建议；只读，不执行命令。',
  quality: 'Lattice 质量报告（S5）：证据覆盖率、失效证据率、抽样误放率、合并集成失败率、审批/重开指标，以及按项目阈值判定的门禁结果；只读。',
  metrics: 'Lattice 度量（S3）：决策/变更集/证据统计、自动审批率、人工介入率、重开成本，以及按风险等级确定性抽样的人工复核清单；只读。',
  evidence: 'Lattice 证据（S2）：list 列出项目的可复现证据（内容哈希/环境锁/命令哈希/验收项）并校验哈希链；verify 只校验链；replay 复核单条证据（记录哈希/命令哈希/验收项/依赖锁）与当前状态是否一致。',
  require: 'Lattice 需求（v2）：list/create/update/drop 需求项（statement/priority/acceptance）；需求→节点→验收→证据可追踪，策略会检查覆盖。',
  change: 'Lattice 变更集（v2）：preview 生成草案并返回影响面/策略判定/进度预估；decide 人工审批（approve/reject，生成 human 决策并 revoke 旧 escalate）；apply 经决策或策略自动批准后应用，标 stale/失效证据/写新树版本；list/get 只读。',
})

/**
 * Build the pure tool handlers.
 *
 * @param {{store: object}} deps the Task 2 store (`createStore(domain)`)
 * @returns {{project: Function, node: Function, status: Function}}
 */
export function makeToolHandlers({ store, planService: providedPlanService, proposalService, forgetProject, planApprover, changesetService: providedChangesetService, auditReviewService: providedAuditReviewService, blindReviewer, startEngine } = {}) {
  if (store === null || store === undefined || typeof store.getProject !== 'function') {
    throw new TypeError('makeToolHandlers({ store }) requires the opened project store')
  }

  let sequence = 0
  const nextId = (prefix) => `${prefix}-${Date.now().toString(36)}-${(sequence += 1)}`
  const planService = providedPlanService ?? createPlanService({ store })
  const changesetService = providedChangesetService ?? createChangesetService({ store })
  const auditReviewService = providedAuditReviewService ?? createAuditReviewService({ store })
  const effectLog = createEffectLog({ store })
  const exceptionQueue = createExceptionQueue({ store })

  const requireWorkspace = (workspace) => (
    isPlainObject(workspace) && nonEmptyString(workspace.cwd) ? workspace : null
  )

  const assertProject = (projectId, workspace) => {
    if (!nonEmptyString(projectId)) return fail('invalid-arguments', 'projectId 必填')
    const project = store.getProject(projectId)
    if (project === undefined) return fail('unknown-project', `项目不存在：${projectId}`)
    // P1 ownership rule: the project cwd must EQUAL the caller workspace cwd
    // (subdirectory projects are post-P1). A mismatch is reported as
    // `unknown-project` so cross-workspace ids are not distinguishable.
    if (project.cwd !== workspace.cwd) return fail('unknown-project', '项目不属于当前工作区')
    return { ok: true, project }
  }

  /** 影响面 + 自动/人工判定 + 受影响节点摘要（工具与路由共用）。 */
  const impactPreview = (project, nodeId, changeClass) => {
    const nodes = store.listNodes(project.id)
    const edges = store.listEdges(project.id)
    const impact = computeImpact({ nodes, edges, changedNodeId: nodeId, changeClass })
    const runningAffected = impact.all.some((item) => {
      const node = store.getNode(project.id, item.nodeId)
      return node !== undefined && (node.status === 'running' || node.status === 'verifying')
    })
    const decision = decidePropagation({
      impact,
      settings: isPlainObject(project.settings) ? project.settings : {},
      changeClass,
      runningAffected,
    })
    return {
      changeClass,
      impactCount: impact.impactCount,
      affectedCount: impact.all.length,
      samePhaseSubtree: impact.samePhaseSubtree,
      mode: decision.mode,
      reasons: decision.reasons,
      downstream: impact.downstream.slice(0, 100),
      upstream: impact.upstream.slice(0, 100),
      siblings: impact.siblings.slice(0, 100),
      nodes: impact.all.slice(0, 100).map((item) => {
        const node = store.getNode(project.id, item.nodeId)
        return {
          nodeId: item.nodeId,
          name: node !== undefined ? node.name : item.nodeId,
          status: node !== undefined ? node.status : null,
          distance: item.distance,
          reasons: item.reasons,
        }
      }),
    }
  }

  return {
    /**
     * @param {{action?: string, name?: string, cwd?: string, projectId?: string}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async project(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const action = input.action

      if (action === 'list') {
        const projects = store.listProjects().filter((project) => project.cwd === current.cwd)
        return { ok: true, data: { projects } }
      }
      if (action === 'open') {
        const guard = assertProject(input.projectId, current)
        if (!guard.ok) return guard
        return { ok: true, data: { project: guard.project } }
      }
      if (action === 'update') {
        const guard = assertProject(input.projectId, current)
        if (!guard.ok) return guard
        const raw = isPlainObject(input.settings) ? input.settings : null
        if (raw === null) return fail('invalid-arguments', 'update 需要 settings 对象')
        const normalized = normalizeProjectSettings(raw)
        if (normalized.ok !== true) return fail('invalid-arguments', normalized.message)
        const updated = await store.updateProject(guard.project.id, {
          settings: { ...guard.project.settings, ...normalized.patch },
        })
        if (updated.ok !== true) return updated
        return { ok: true, data: { project: updated.project } }
      }
      if (action === 'delete') {
        const guard = assertProject(input.projectId, current)
        if (!guard.ok) return guard
        const deleted = await store.deleteProject(guard.project.id)
        if (deleted.ok !== true) return deleted
        // 运行时收口（停 tick / 中止在途 attempt）；引擎不可用时静默，store 行已删。
        if (typeof forgetProject === 'function') {
          try { forgetProject(guard.project.id) } catch { /* 忽略 */ }
        }
        return { ok: true, data: { deleted: true, project: guard.project, removed: deleted.removed ?? null } }
      }
      if (action !== 'create') return fail('invalid-action', `未知 action：${String(action)}`)

      const requestedCwd = input.cwd
      if (requestedCwd !== undefined && requestedCwd !== current.cwd) {
        return fail('invalid-cwd', '项目只能创建在当前会话工作区')
      }
      const rawSettings = input.settings === undefined ? {} : input.settings
      if (!isPlainObject(rawSettings)) return fail('invalid-arguments', 'create 的 settings 必须是对象')
      const normalizedSettings = normalizeProjectSettings(rawSettings)
      if (normalizedSettings.ok !== true) return fail('invalid-arguments', normalizedSettings.message)
      const project = {
        id: nextId('proj'),
        name: nonEmptyString(input.name) ? input.name : '未命名项目',
        cwd: current.cwd,
        settings: normalizedSettings.patch,
      }
      const created = await store.openProject(project)
      if (!created.ok) return created
      return { ok: true, data: { project: created.project } }
    },

    /**
     * @param {{action?: string, projectId?: string, nodeId?: string, cascade?: boolean, node?: object}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async node(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const action = input.action

      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      const projectId = guard.project.id

      if (action === 'delete') {
        if (!nonEmptyString(input.nodeId)) return fail('invalid-arguments', 'delete 需要 nodeId')
        const result = await store.deleteNode(projectId, input.nodeId, { cascade: input.cascade === true })
        return result.ok ? { ok: true, data: { removed: result.removed } } : result
      }

      if (action === 'create' || action === 'update') {
        // 会话绑定字段只能由节点会话服务写：普通节点写入口一律剥离（create 落 null，
        // update 保留原记录值），避免伪造 chat ids 绕过 startActivation/sandbox pin。
        const body = stripHostManagedFields(input.node)
        if (!isPlainObject(body)) return fail('invalid-arguments', 'node 必须是对象')
        if (typeof body.status === 'string' && ENGINE_TERMINAL_STATUSES.has(body.status)) {
          return fail('needs-engine', '终态只能由引擎写入；请用 orch_submit_result 提交结果')
        }
        if (action === 'update') {
          if (!nonEmptyString(body.id)) return fail('invalid-arguments', 'update 需要 node.id')
          const existing = store.getNode(projectId, body.id)
          if (existing === undefined) return fail('unknown-node', `节点不存在：${body.id}`)
          // P4-03：既有节点的结构/契约/范围/human-only 字段只能 orch_propose + 人工审批。
          for (const field of HUMAN_ONLY_FIELDS) {
            if (body[field] === undefined) continue
            if (JSON.stringify(body[field]) === JSON.stringify(existing[field])) continue
            return fail('needs-human', `既有节点的 ${field} 变更只能通过 orch_propose 提议并人工审批`)
          }
          const result = await store.putNode({ ...existing, ...body, projectId })
          return result.ok ? { ok: true, data: { node: result.node } } : result
        }
        // create: `kind`/`name` are required here even though the JSON Schema
        // leaves them optional (an update must be able to send only the fields
        // it changes; the schema cannot express that condition).
        if (!nonEmptyString(body.kind) || !nonEmptyString(body.name)) {
          return fail('invalid-node', '创建节点需要 kind 和 name')
        }
        const id = nonEmptyString(body.id) ? body.id : nextId('node')
        if (store.getNode(projectId, id) !== undefined) {
          return fail('duplicate-id', `节点 id 已存在：${id}`)
        }
        const result = await store.putNode({ ...body, projectId, id })
        return result.ok ? { ok: true, data: { node: result.node } } : result
      }

      return fail('invalid-action', `未知 action：${String(action)}`)
    },

    /**
     * @param {{projectId?: string}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async status(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const guard = assertProject(isPlainObject(args) ? args.projectId : undefined, current)
      if (!guard.ok) return guard
      const nodes = store.listNodes(guard.project.id)
      const edges = store.listEdges(guard.project.id)
      const taskTree = taskTreeOf(nodes, edges)
      const evidence = store.listEvidence(guard.project.id)
      const progress = computeProgress({ nodes: taskTree.nodes, evidence })
      return {
        ok: true,
        data: {
          project: guard.project,
          nodes,
          edges,
          stats: {
            total: nodes.length,
            done: nodes.filter((node) => node.status === 'done').length,
            running: nodes.filter((node) => node.status === 'running').length,
            stale: nodes.filter((node) => node.status === 'stale').length,
          },
          progress: {
            ratio: progress.ratio,
            validWeight: progress.validWeight,
            totalWeight: progress.totalWeight,
            legacy: progress.legacy === true,
            staleEvidence: progress.staleEvidence.length,
          },
        },
      }
    },

    /**
     * P6-08：解除阻塞（与 `POST /api/orchestrator/retry` 同义）。引擎只派发 ready，
     * blocked 节点必须显式重试；这里只走状态机 unblock，不写终态。
     *
     * @param {{projectId?: string, nodeId?: string, reason?: string}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async retry(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      if (!nonEmptyString(input.nodeId)) return fail('invalid-arguments', 'nodeId 必填')
      const node = store.getNode(guard.project.id, input.nodeId)
      if (node === undefined) return fail('unknown-node', `节点不存在：${input.nodeId}`)
      if (node.status !== 'blocked') {
        return fail('invalid-status', `节点状态 ${node.status} 不能重试（仅 blocked 可重试）`)
      }
      const transitioned = await store.transition(guard.project.id, node.id, {
        to: 'ready',
        event: 'unblock',
        expectedStatus: 'blocked',
        reason: nonEmptyString(input.reason)
          ? { code: 'manual-retry', message: String(input.reason).slice(0, 200) }
          : undefined,
      })
      if (transitioned.ok !== true) return fail(transitioned.code ?? 'retry-failed', transitioned.message ?? '重试失败')
      // S4：人工重试同步关闭该节点 open 异常。
      const resolved = await exceptionQueue.resolve({ projectId: guard.project.id, nodeId: node.id, resolution: 'manual-retry' })
      return {
        ok: true,
        data: {
          node: transitioned.node,
          previous: { status: 'blocked', blockedReason: node.blockedReason ?? null },
          resolvedExceptions: resolved.resolved ?? [],
        },
      }
    },

    /**
     * @param {{path?: string}} args 相对工作区路径（可选）
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async scan(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      let target = current.cwd
      if (nonEmptyString(input.path)) {
        const candidate = resolveWorkspacePath(current.cwd, input.path)
        if (candidate === null) return fail('invalid-path', 'path 必须是工作区内的相对目录')
        target = candidate
      }
      const scanned = scanWorkspace(target)
      return scanned.ok ? { ok: true, data: scanned.workspace } : scanned
    },

    /**
     * 提交节点 claim（P3-07）：在「有进行中 attempt 的 task/review 节点会话」或
     * **普通审批节点**（P6-17：gate/human 且非系统门禁）会话里可用。只写 attempt.claim；
     * 节点状态由引擎在 turn 结束后验收推进。系统门禁（sys:plan-approval-v*）由
     * plan-approver/人工处理，不走 claim。
     *
     * @param {{status?: string, summary?: string, changedFiles?: string[], deviations?: string[], failedChecks?: string[], evidence?: object, code?: string}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async submitResult(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      if (!nonEmptyString(current.sessionId)) return fail('not-authorized', '缺少会话身份')

      const active = store.getActiveAttemptBySession(current.sessionId)
      if (active === undefined) return fail('no-active-attempt', '当前会话没有进行中的 attempt')
      const node = store.getNode(active.projectId, active.nodeId)
      if (node === undefined) return fail('unknown-node', `节点不存在：${active.nodeId}`)
      const approvalNode = (node.kind === 'gate' || node.kind === 'human') && node.system !== true
      if (node.kind !== 'task' && node.kind !== 'review' && !approvalNode) {
        return fail('not-claimable-node', '只有 task/review 或普通审批节点会话可以提交结果')
      }

      const verdict = validateClaim(isPlainObject(args) ? args : {})
      if (!verdict.ok) return { ok: false, code: 'bad-output', message: verdict.message }
      const saved = await store.setAttemptClaim(active.projectId, active.nodeId, active.attemptNo, verdict.claim)
      if (!saved.ok) return saved
      return {
        ok: true,
        data: {
          attemptId: active.attemptId,
          nodeId: active.nodeId,
          status: 'accepted',
          result: verdict.claim,
        },
      }
    },

    /**
     * 影响面预演（P4-03，只读）：不写库，不创建 proposal。
     *
     * @param {{projectId?: string, nodeId?: string, change?: {class?: string, fields?: string[], patch?: object}}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async impact(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      if (!nonEmptyString(input.nodeId)) return fail('invalid-arguments', 'nodeId 必填')
      const node = store.getNode(guard.project.id, input.nodeId)
      if (node === undefined) return fail('unknown-node', `节点不存在：${input.nodeId}`)
      const change = isPlainObject(input.change) ? input.change : {}
      const fields = Array.isArray(change.fields)
        ? change.fields
        : (isPlainObject(change.patch) ? Object.keys(change.patch) : [])
      const changeClass = classifyChange({ changeClass: change.class, fields })
      if (changeClass === null) return fail('invalid-change', '无法识别变更类别；请传 change.class 或 change.fields')
      const preview = impactPreview(guard.project, node.id, changeClass)
      return { ok: true, data: preview }
    },

    /**
     * 变更提议（P4-03）：只写 proposals，不直接改节点。
     *
     * @param {{projectId?: string, nodeId?: string, changeClass?: string, patch?: object, rationale?: string, baseNodeVersion?: number}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async propose(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      if (!nonEmptyString(input.nodeId)) return fail('invalid-arguments', 'nodeId 必填')
      if (!CHANGE_CLASSES.includes(input.changeClass)) return fail('invalid-change', `未知 changeClass：${String(input.changeClass)}`)
      if (!isPlainObject(input.patch)) return fail('invalid-patch', 'patch 必须是对象')
      if (Buffer.byteLength(JSON.stringify(input.patch), 'utf8') > PATCH_MAX_BYTES) {
        return fail('invalid-patch', 'patch 过大（上限 16KiB）')
      }
      const node = store.getNode(guard.project.id, input.nodeId)
      if (node === undefined) return fail('unknown-node', `节点不存在：${input.nodeId}`)
      if (proposalService === undefined || typeof proposalService.submit !== 'function') {
        return fail('proposal-service-unavailable', '提议服务不可用')
      }
      const created = await proposalService.submit({
        projectId: guard.project.id,
        nodeId: node.id,
        changeClass: input.changeClass,
        patch: input.patch,
        rationale: typeof input.rationale === 'string' ? input.rationale : '',
        ...(Number.isInteger(input.baseNodeVersion) ? { baseNodeVersion: input.baseNodeVersion } : {}),
        origin: 'node',
      })
      if (created.ok !== true) return created
      const preview = impactPreview(guard.project, node.id, input.changeClass)
      return {
        ok: true,
        data: {
          proposal: created.proposal,
          merged: created.merged === true,
          changeClass: input.changeClass,
          blastRadius: {
            nodeCount: preview.nodes.length,
            impactCount: preview.impactCount,
            mode: preview.mode,
            reasons: preview.reasons,
            nodes: preview.nodes,
          },
        },
      }
    },

    /**
     * 需求登记（v2/S1）：list/create/update/drop。
     *
     * @param {{action?: string, projectId?: string, requirement?: object}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async require(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      return changesetService.require({
        projectId: guard.project.id,
        action: input.action ?? 'list',
        requirement: isPlainObject(input.requirement) ? input.requirement : {},
        author: { kind: 'agent', id: current.sessionId ?? 'agent', label: 'agent' },
      })
    },

    /**
     * 变更集（v2/S1）：preview 生成草案/影响面/策略判定；apply 审批后应用并失效传播。
     *
     * @param {{action?: string, projectId?: string, changesetId?: string, decisionId?: string, status?: string, changes?: object}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async change(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      const action = input.action ?? 'preview'
      const author = { kind: 'agent', id: current.sessionId ?? 'agent', label: 'agent' }
      if (action === 'preview') {
        return changesetService.preview({
          projectId: guard.project.id,
          changes: isPlainObject(input.changes) ? input.changes : {},
          author,
        })
      }
      if (action === 'decide') {
        return changesetService.decide({
          projectId: guard.project.id,
          changesetId: input.changesetId,
          verdict: input.decision,
          reason: input.reason,
          actor: author,
        })
      }
      if (action === 'apply') {
        return changesetService.apply({
          projectId: guard.project.id,
          changesetId: input.changesetId,
          decisionId: input.decisionId,
          actor: author,
        })
      }
      if (action === 'list') {
        return {
          ok: true,
          data: {
            changesets: changesetService.list(guard.project.id, input.status === undefined ? {} : { status: input.status }),
          },
        }
      }
      if (action === 'get') {
        if (!nonEmptyString(input.changesetId)) return fail('invalid-arguments', 'get 需要 changesetId')
        const view = changesetService.get(guard.project.id, input.changesetId)
        return view === null
          ? fail('unknown-changeset', `变更集不存在：${input.changesetId}`)
          : { ok: true, data: { changeset: view } }
      }
      return fail('invalid-action', `未知 action：${String(action)}`)
    },

    /**
     * 证据（S2）：list 列出项目证据（可按节点/状态过滤）+ 链校验；verify 只做链校验。
     *
     * @param {{action?: string, projectId?: string, nodeId?: string, status?: string}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async evidence(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      const action = input.action ?? 'list'
      const all = store.listEvidence(guard.project.id)
      const chain = verifyEvidenceChain(all)
      if (action === 'verify') return { ok: true, data: { chain, count: all.length } }
      if (action === 'replay') {
        if (!nonEmptyString(input.evidenceId)) return fail('invalid-arguments', 'replay 需要 evidenceId')
        const evidence = store.getEvidence(guard.project.id, input.evidenceId)
        if (evidence === undefined) return fail('unknown-evidence', `证据不存在：${input.evidenceId}`)
        const node = store.getNode(guard.project.id, evidence.nodeId) ?? null
        return {
          ok: true,
          data: {
            replay: replayManifest({ evidence, node, cwd: guard.project.cwd }),
            evidence: { evidenceId: evidence.evidenceId, nodeId: evidence.nodeId, status: evidence.status, contentHash: evidence.contentHash },
          },
        }
      }
      if (action !== 'list') return fail('invalid-action', `未知 action：${String(action)}`)
      const filtered = all.filter((item) => (input.nodeId === undefined || item.nodeId === input.nodeId)
        && (input.status === undefined || item.status === input.status))
      return {
        ok: true,
        data: {
          evidence: filtered.slice(-50).reverse().map((item) => ({
            evidenceId: item.evidenceId,
            nodeId: item.nodeId,
            kind: item.kind,
            status: item.status,
            contentHash: item.contentHash,
            recordHash: item.recordHash,
            acceptanceIds: Array.isArray(item.acceptanceIds) ? item.acceptanceIds : [],
            nodeVersion: item.nodeVersion ?? null,
            treeVersion: item.treeVersion ?? null,
            commandHash: item.commandHash ?? null,
            capturedAt: item.capturedAt ?? null,
            producer: item.producer ?? null,
            staleReason: item.staleReason ?? null,
          })),
          count: filtered.length,
          chain,
        },
      }
    },

    /**
     * 副作用 effect log（S4）：get 幂等检查 / record 记录 / list 列表。
     *
     * @param {{action?: string, projectId?: string, nodeId?: string, key?: string, kind?: string, status?: string, detail?: object}} args
     * @param {{cwd: string}} workspace
     */
    async effect(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      const action = input.action ?? 'list'
      if (action === 'get') {
        if (!nonEmptyString(input.key)) return fail('invalid-arguments', 'get 需要 key')
        return effectLog.get({ projectId: guard.project.id, key: input.key })
      }
      if (action === 'record') {
        if (!nonEmptyString(input.key)) return fail('invalid-arguments', 'record 需要 key')
        const saved = await effectLog.record({
          projectId: guard.project.id,
          nodeId: nonEmptyString(input.nodeId) ? input.nodeId : null,
          attemptId: null,
          key: input.key,
          kind: input.kind ?? 'other',
          status: input.status ?? 'done',
          detail: isPlainObject(input.detail) ? input.detail : null,
        })
        if (saved.ok !== true) return saved
        return { ok: true, data: { effect: saved.effect, created: saved.created === true } }
      }
      if (action === 'list') {
        return { ok: true, data: { effects: effectLog.list({ projectId: guard.project.id, nodeId: input.nodeId }) } }
      }
      return fail('invalid-action', `未知 action：${String(action)}`)
    },

    /**
     * 异常队列（S4）：list / resolve（人工裁决后关闭 open 异常）。
     *
     * @param {{action?: string, projectId?: string, nodeId?: string, status?: string, resolution?: string}} args
     * @param {{cwd: string}} workspace
     */
    async exception(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      const action = input.action ?? 'list'
      if (action === 'list') return exceptionQueue.list({ projectId: guard.project.id, status: input.status, nodeId: input.nodeId })
      if (action === 'resolve') {
        if (!nonEmptyString(input.nodeId)) return fail('invalid-arguments', 'resolve 需要 nodeId')
        const resolved = await exceptionQueue.resolve({
          projectId: guard.project.id,
          nodeId: input.nodeId,
          resolution: nonEmptyString(input.resolution) ? input.resolution : 'resolved-by-tool',
        })
        return { ok: true, data: resolved }
      }
      return fail('invalid-action', `未知 action：${String(action)}`)
    },

    /**
     * 盲评审查（S2/S3）：blind 对节点最近 attempt 做独立盲评（不看开发自述）；
     * list 列出已记录的 blind-review 决策。
     *
     * @param {{action?: string, projectId?: string, nodeId?: string}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async review(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      if (blindReviewer === undefined || blindReviewer === null) {
        return fail('review-service-unavailable', '盲评服务不可用（agents/subagents 缺失）')
      }
      const action = input.action ?? 'blind'
      if (action === 'list') return blindReviewer.list({ projectId: guard.project.id })
      if (action === 'blind') {
        return blindReviewer.review({ projectId: guard.project.id, nodeId: input.nodeId })
      }
      return fail('invalid-action', `未知 action：${String(action)}`)
    },

    /**
     * 抽样审计（S3-⑤）：list 抽样队列；review 记录复核结论（append-only decision）。
     *
     * @param {{action?: string, projectId?: string, decisionId?: string, verdict?: string, reason?: string}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async audit(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      const action = input.action ?? 'list'
      if (action === 'verify-log') {
        const verified = await verifyAuditChain({ root: input.root ?? DEFAULT_AUDIT_ROOT })
        return {
          ok: true,
          data: {
            root: input.root ?? DEFAULT_AUDIT_ROOT,
            ok: verified.ok,
            files: verified.files,
            lines: verified.lines,
            broken: verified.broken.slice(0, 10),
          },
        }
      }
      if (action === 'list') return auditReviewService.list({ projectId: guard.project.id })
      if (action === 'review') {
        return auditReviewService.review({
          projectId: guard.project.id,
          decisionId: input.decisionId,
          verdict: input.verdict,
          reason: input.reason,
          actor: { kind: 'human', id: current.sessionId ?? 'audit-reviewer' },
        })
      }
      return fail('invalid-action', `未知 action：${String(action)}`)
    },

    /**
     * 安全报告（S7）：危险命令/凭据访问、scope 覆盖、隔离/合并开关、证据篡改与越界统计；
     * 只读，不执行任何命令。
     *
     * @param {{projectId?: string}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async security(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      const report = buildSecurityReport({
        project: guard.project,
        nodes: store.listNodes(guard.project.id),
        attempts: store.listAttempts(guard.project.id),
        evidence: store.listEvidence(guard.project.id),
        merges: store.listMerges(guard.project.id),
        decisions: store.listDecisions(guard.project.id),
      })
      // S7：审计哈希链作为安全清单的动态项（离线校验）。
      try {
        const verified = await verifyAuditChain({ root: DEFAULT_AUDIT_ROOT })
        report.checklist.push({ id: 'audit-hash-chain', ok: verified.ok, detail: `审计链 files=${verified.files} lines=${verified.lines} broken=${verified.broken.length}` })
        report.checklistOk = report.checklist.every((item) => item.ok === true)
        report.auditChain = { ok: verified.ok, files: verified.files, lines: verified.lines, broken: verified.broken.slice(0, 5) }
      } catch {
        report.checklist.push({ id: 'audit-hash-chain', ok: false, detail: '审计链校验失败' })
        report.checklistOk = false
      }
      return { ok: true, data: report }
    },

    /**
     * 质量报告（S5）：证据覆盖率/失效证据率/误放率/集成失败率 + 门禁判定；只读。
     *
     * @param {{projectId?: string}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async quality(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      const report = computeQualityReport({
        project: guard.project,
        nodes: store.listNodes(guard.project.id),
        evidence: store.listEvidence(guard.project.id),
        decisions: store.listDecisions(guard.project.id),
        changesets: store.listChangesets(guard.project.id),
        merges: store.listMerges(guard.project.id),
      })
      return { ok: true, data: report }
    },

    /**
     * 审批/验收度量 + 抽样清单（S3-⑤，只读）。
     *
     * @param {{projectId?: string}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async metrics(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      const metrics = computeMetrics({
        projectId: guard.project.id,
        decisions: store.listDecisions(guard.project.id),
        changesets: store.listChangesets(guard.project.id),
        evidence: store.listEvidence(guard.project.id),
      })
      return { ok: true, data: metrics }
    },

    /**
     * @param {{projectId?: string, mode?: string, project?: object, nodes?: Array<object>, edges?: Array<object>}} args
     * @param {{cwd: string, sessionId?: string}} workspace
     */
    async plan(args, workspace) {
      const current = requireWorkspace(workspace)
      if (current === null) return fail('workspace-unavailable', '当前会话缺少工作目录')
      const input = isPlainObject(args) ? args : {}
      const guard = assertProject(input.projectId, current)
      if (!guard.ok) return guard
      const result = await planService.submitPlan({ projectId: guard.project.id, input })
      if (result.ok !== true) return result
      // P6-17：计划提交后交给审批员子代理审（通过/驳回+理由）；审批员不可用/解析失败时
      // 保留人工审批（项目停在 awaiting-approval，UI 卡片仍可批）。
      let approval = null
      if (planApprover !== null && planApprover !== undefined && typeof planApprover.reviewPlan === 'function') {
        try {
          approval = await planApprover.reviewPlan({ projectId: guard.project.id })
        } catch (error) {
          approval = fail('approval-failed', `审批员调用失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      const project = store.getProject(guard.project.id) ?? result.project
      // 计划被批准（agent 审批员或人工）后自动启动引擎，避免"批完还要再去点继续"。
      let engine = null
      if (project?.status === 'running' && typeof startEngine === 'function') {
        try {
          engine = await startEngine({ projectId: guard.project.id, sessionId: current.sessionId ?? null })
        } catch (error) {
          engine = { ok: false, code: 'engine-start-failed', message: error instanceof Error ? error.message : String(error) }
        }
      }
      const summary = approval !== null && approval.ok === true && approval.applied === true
        ? (approval.review === 'final-review'
            ? `${approval.approved ? '审批员与终审已批准' : '终审驳回'}计划 v${String(result.planVersion)}：${approval.reason}`
            : `${approval.approved ? '审批员已批准' : '审批员已驳回'}计划 v${String(result.planVersion)}：${approval.reason}`)
        : (result.next ?? '')
      // 规划自检信号：acceptance 里写了命令却没登记 checks 的叶子要当场告诉规划代理，
      // 否则它要等审批员驳回才知道（V25 告警，不阻塞提交）。
      const missingChecks = (Array.isArray(result.warnings) ? result.warnings : [])
        .filter((item) => item !== null && typeof item === 'object' && item.code === 'missing-checks')
      const checksHint = missingChecks.length === 0
        ? ''
        : `；⚠ ${String(missingChecks.length)} 个叶子的 acceptance 有命令但 checks 为空（缺机器验收）：`
          + `${missingChecks.slice(0, 8).map((item) => String(item.details?.nodeId ?? '?')).join('、')}`
          + `${missingChecks.length > 8 ? ' 等' : ''} —— 按 acceptance 里的命令补 checks 后重新提交一次`
      return {
        ok: true,
        data: {
          ...result,
          project,
          ...(approval !== null ? { approval } : {}),
          ...(engine !== null ? { engine } : {}),
          next: `${approval !== null && approval.ok === true && approval.applied === true
            ? summary
            : `${String(result.next ?? '')}${approval !== null && approval.ok !== true
              ? (approval.code === 'needs-human'
                  ? '（策略要求人工最终裁决，等待人工批准/驳回）'
                  : (approval.code === 'final-review-unavailable'
                      ? '（终审员不可用，等待人工终审或重试）'
                      : (['driver-unavailable', 'approval-unavailable', 'approval-timeout', 'approval-unparsed'].includes(approval.code)
                          ? `（审批员不可用：${String(approval.code)}，可重试或重新提交）`
                          : `（审批未完成：${String(approval.code)}，可重试或重新提交）`)))
              : ''}`}${checksHint}`,
        },
      }
    },
  }
}

const text = (value) => [{
  type: 'text',
  text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
}]

/** Reject unknown arguments; the host's ordinary registration path does not do it for us. */
const unknownArgument = (parameters, args) => {
  if (!isPlainObject(args)) return null
  const allowed = new Set(Object.keys(parameters?.properties ?? {}))
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) return key
  }
  return null
}

/**
 * Build the host tool definitions (`ctx.tools.register` input).
 *
 * @param {{store: object, workspaceOf: (exec: object) => ({cwd: string, sessionId?: string}|undefined)}} deps
 *   `workspaceOf` reads the caller workspace from the tool execution context
 *   (`exec.agent.session.header.cwd` / `exec.agent.id`); `index.js` supplies it.
 * @returns {object[]} three tool definitions
 */
export function makeToolDefinitions({ store, workspaceOf, planService, proposalService, forgetProject, planApprover, changesetService, auditReviewService, blindReviewer, startEngine, onError } = {}) {
  if (typeof workspaceOf !== 'function') {
    throw new TypeError('makeToolDefinitions({ workspaceOf }) requires a workspace resolver')
  }
  const handlers = makeToolHandlers({ store, planService, proposalService, forgetProject, planApprover, changesetService, auditReviewService, blindReviewer, startEngine })

  const define = (name, description, parameters, invoke) => ({
    name,
    description,
    parameters,
    output: { schema: {}, render: (_args, value) => text(value) },
    async execute(args, exec) {
      let workspace
      try {
        workspace = workspaceOf(exec)
      } catch {
        workspace = undefined
      }
      if (workspace === undefined || workspace === null) {
        return fail('workspace-unavailable', '当前调用缺少会话工作区')
      }
      const unknown = unknownArgument(parameters, args)
      if (unknown !== null) return fail('invalid-arguments', `未知参数：${unknown}`)
      const nested = parameters?.properties?.node
      if (nested !== undefined && isPlainObject(args?.node)) {
        const unknownNode = unknownArgument(nested, args.node)
        if (unknownNode !== null) return fail('invalid-arguments', `未知节点参数：${unknownNode}`)
      }
      try {
        return await invoke(args, workspace)
      } catch (error) {
        // Never leak storage/host error text to the model; the host log owns it（`onError`）。
        // 没有这行日志时，「工具 internal-error 但数据已落库」这类问题完全不可定位。
        try { onError?.({ tool: name, error }) } catch { /* 日志失败不影响返回 */ }
        return fail('internal-error', 'Lattice 工具执行失败')
      }
    },
  })

  return [
    define('orch_project', TOOL_DESCRIPTIONS.project, TOOL_PARAMETERS.project,
      (args, workspace) => handlers.project(args, workspace)),
    define('orch_node', TOOL_DESCRIPTIONS.node, TOOL_PARAMETERS.node,
      (args, workspace) => handlers.node(args, workspace)),
    define('orch_status', TOOL_DESCRIPTIONS.status, TOOL_PARAMETERS.status,
      (args, workspace) => handlers.status(args, workspace)),
    define('orch_retry', TOOL_DESCRIPTIONS.retry, TOOL_PARAMETERS.retry,
      (args, workspace) => handlers.retry(args, workspace)),
    define('orch_scan', TOOL_DESCRIPTIONS.scan, TOOL_PARAMETERS.scan,
      (args, workspace) => handlers.scan(args, workspace)),
    define('orch_plan', TOOL_DESCRIPTIONS.plan, TOOL_PARAMETERS.plan,
      (args, workspace) => handlers.plan(args, workspace)),
    define('orch_submit_result', TOOL_DESCRIPTIONS.submitResult, TOOL_PARAMETERS.submitResult,
      (args, workspace) => handlers.submitResult(args, workspace)),
    define('orch_impact', TOOL_DESCRIPTIONS.impact, TOOL_PARAMETERS.impact,
      (args, workspace) => handlers.impact(args, workspace)),
    define('orch_propose', TOOL_DESCRIPTIONS.propose, TOOL_PARAMETERS.propose,
      (args, workspace) => handlers.propose(args, workspace)),
    define('orch_require', TOOL_DESCRIPTIONS.require, TOOL_PARAMETERS.require,
      (args, workspace) => handlers.require(args, workspace)),
    define('orch_evidence', TOOL_DESCRIPTIONS.evidence, TOOL_PARAMETERS.evidence,
      (args, workspace) => handlers.evidence(args, workspace)),
    define('orch_metrics', TOOL_DESCRIPTIONS.metrics, TOOL_PARAMETERS.metrics,
      (args, workspace) => handlers.metrics(args, workspace)),
    define('orch_quality', TOOL_DESCRIPTIONS.quality, TOOL_PARAMETERS.quality,
      (args, workspace) => handlers.quality(args, workspace)),
    define('orch_security', TOOL_DESCRIPTIONS.security, TOOL_PARAMETERS.security,
      (args, workspace) => handlers.security(args, workspace)),
    define('orch_audit', TOOL_DESCRIPTIONS.audit, TOOL_PARAMETERS.audit,
      (args, workspace) => handlers.audit(args, workspace)),
    define('orch_review', TOOL_DESCRIPTIONS.review, TOOL_PARAMETERS.review,
      (args, workspace) => handlers.review(args, workspace)),
    define('orch_effect', TOOL_DESCRIPTIONS.effect, TOOL_PARAMETERS.effect,
      (args, workspace) => handlers.effect(args, workspace)),
    define('orch_exception', TOOL_DESCRIPTIONS.exception, TOOL_PARAMETERS.exception,
      (args, workspace) => handlers.exception(args, workspace)),
    define('orch_change', TOOL_DESCRIPTIONS.change, TOOL_PARAMETERS.change,
      (args, workspace) => handlers.change(args, workspace)),
  ]
}
