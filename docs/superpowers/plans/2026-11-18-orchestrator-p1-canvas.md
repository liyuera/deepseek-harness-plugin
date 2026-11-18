# 编排台 P1（画布与视图）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 P0/U5 spike 升级为 P1 可交付的编排台：领域/存储、项目与节点写入口（官方通道）、`shell.overlay` 画布（与冻结原型 v0.4 逐像素一致）、悬浮面板内的 **100% 原生 DSH Chat**、面板「详情」tab（审批占位）、DX/AX 钩子。

**Architecture:** host 半边拆成 `src/host/{domain,store,tools,routes,sessions}.js`，纯逻辑可 Node 测试；client 半边仍是单文件 `client.js`（DSH client loader 无打包步骤），分为 graph/layout/overlay/panel/detail/locale 六段。画布注册在 `shell.overlay`（root list slot，由左栏底部「编排台」按钮打开），节点对话是同一 overlay 里的 404 悬浮面板，面板体用 `sessions.retain` + `SessionProvider` + `renderFactorySlot('conversation.content')` 渲染原生 Chat（U5 已验证，factory 树外）。所有写面走 `connection.fetch`（`/api` 前缀）+ payload 级 session 归属校验。

**Tech Stack:** Node 22（`node --test`）、Cordis 插件（host `index.js` + client `client.js`）、DSH 0.2.2-rc.2 client slots/services（`sessions`/`sidebarRight`/`sidebarRightTabs`/`resources`/`slots`/`locale`）、storageDomain（JSON 后端）、原生 DOM/CSS（无 React 组件库）。

## Global Constraints

- 运行时：DSH **0.2.2-rc.2**；插件目录 `orchestrator/`，包名 `@liyuera/dsh-orchestrator`。
- **U5（P0 之后的新架构，已真机验证）**：画布注册 `shell.overlay`（root list slot，`AppFrame` 的 overlay 层），由 `sidebar.footer.action`「编排台」按钮打开、关闭回原生会话；**不再注册 `conversation.view` 画布**，也不使用右栏 host-chat tab（E 退役）。
- **节点对话面板**：完全按原型 v0.4 的 `.chatpanel`/`.chatfab` 形态（right16/top70/bottom16/404px、圆角 14、tabs 对话/详情、收起→FAB、`O` 切换、`Esc` 取消选中→收起）；面板体「对话」tab = `sessions.retain(SubagentAddress)` + `SessionProvider` + `renderFactorySlot('conversation.content',{variant:'embedded'})` 的**原生 DSH Chat**，**不写任何自绘聊天 UI**。
- 详情与审批：面板「详情」tab（`data-orch-tab="detail"`），P1 只读详情 + `data-approval="placeholder"`，P2 接 `sys:plan-approval-v*`。
- 选中节点只在内存，**不持久化选中**（用户决定）；刷新/关闭覆盖层后重新选节点继续聊。收起面板保持 mounted 只隐藏，关闭面板才释放 retain。
- **U5 多实例能力已证**（overlay 内可同时跑 3 份原生 Chat），但 v1 产品形态是**单悬浮面板**（跟随选中节点），不做多面板 UI。
- 节点会话创建：`subagents.startActivation` → `activation.childId`；创建后**显式 pin** `session.append('sandbox/mode',{mode:'workspace-write'})`（首轮 READY 前后两段式，与 profile `defaultPreset` 对齐，不硬编码）；投递/唤醒一律 `subagents.sendMessage`；确需裸 resume 用 `resumeSessionId`，subagent-owned session 不要裸 resume。
- 写面：`ctx.connection.fetch.register`（path 以 `/api` 开头、`requestBody:'buffered'`、返回 WHATWG `Response`）；**删除** `/orchestrator-p0/*` webServer 路由与 `orch_p0_probe` 探针（P1 收尾 Task 8）。
- 颜色只用 `--dsw-alias-*` 真 token（P0-7 已给亮暗实值）；节点 268px、叶子最小高 136、容器最小高 124、水平间距 84、垂直间距 26；不固定高（自适应测量）。
- DOM 契约（P0-7）：`.node[data-node-id]`、`[data-act]`、`[data-collapse]`、`.edge[data-child]`、`.edge[data-from]`、`data-state/selected/rel` 三轴；AX：`role="tree"`/`role="treeitem"`、`aria-level`、`aria-expanded`、roving tabindex、边替代文本、`aria-live`。
- 每 task 必须 TDD（先失败测试，再实现，再跑绿），commit 风格 `feat(orchestrator): …`；不 push、不动 main；测试 `cd orchestrator && npm test`。
- 200 节点：首屏 render <300ms、pan ≥55fps（P0-7 基准：18.4ms / 81.3fps）；平移动画用 `will-change:transform` 或视口裁剪；低缩放 tier 切换防抖。
- 不改 `docs/superpowers/mocks/orchestrator-ui.html`（冻结原型）与 perf 基准页；新 UI 参照它们实现。

---

## File Structure

```
orchestrator/
  index.js                      # host 入口：inject → 装配 domain/store/tools/routes/sessions
  client.js                     # 单文件 client bundle：graph/layout/overlay/panel/detail/locale 六段
  cordis.patch.yml              # 不变
  package.json                  # 加 test/baseline scripts（P0 已有）
  src/shared/
    layout.js                   # 画布纯布局（Node 可测）
    ax.js                       # AX 纯函数（roving focus/aria/边替代文本）
    panel-state.js              # 悬浮面板纯状态机（open/collapsed/selected/tab）
  src/host/
    domain.js                   # 类型 + 图校验 + 记录 schema（parse）
    store.js                    # storageDomain 适配 + 写队列 + CRUD（唯一 writer）
    tools.js                    # agent 工具 orch_project/orch_node/orch_status
    routes.js                   # connection.fetch 写/读通道 + 归属校验
    sessions.js                 # 节点会话创建/唤醒 + sandbox pin + chatSessionId 落库
  test/
    domain.test.js
    store.test.js
    tools.test.js
    routes.test.js
    sessions.test.js
    client-contract.test.js     # 面板状态机/地址纯函数
    layout.test.js
    ax-contract.test.js
  docs（仓库级）:
    docs/superpowers/spikes/2026-11-17-orchestrator-p0-findings.md  # P1 输入清单来源
```

**P1 任务顺序与依赖：** Task 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8（4 依赖 3 的通道；5 依赖 4 的建会话；6/7 依赖 3 的读通道；8 收尾）。

---

### Task 1: 领域类型、图校验与记录 schema

**Files:**
- Create: `orchestrator/src/host/domain.js`
- Create: `orchestrator/test/domain.test.js`

**Interfaces:**
- Produces：`PROJECT_SCHEMA`、`NODE_SCHEMA`、`EDGE_SCHEMA`（每个 `{parse(value): {ok:true,value} | {ok:false,code,message}}`）；`validateGraph({nodes, edges}) → {ok:true} | {ok:false, code, message}`；`NODE_KINDS`（17 启用 + 8 实验，共 25）、`CONTAINER_KINDS`、`NODE_STATUSES`。
- Consumes：无（纯逻辑，不 import `@deepseek-ai/*`）。

- [ ] **Step 1: 写失败测试**

```js
// orchestrator/test/domain.test.js
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  NODE_SCHEMA, PROJECT_SCHEMA, validateGraph, CONTAINER_KINDS, NODE_KINDS,
} from '../src/host/domain.js'

test('project schema rejects empty name and relative cwd', () => {
  assert.equal(PROJECT_SCHEMA.parse({ id: 'p1', name: 'x', cwd: '/tmp/x' }).ok, true)
  assert.equal(PROJECT_SCHEMA.parse({ id: 'p1', name: '', cwd: '/tmp/x' }).ok, false)
  assert.equal(PROJECT_SCHEMA.parse({ id: 'p1', name: 'x', cwd: 'rel' }).ok, false)
})

test('node schema normalizes status/kind and rejects unknown kind', () => {
  const ok = NODE_SCHEMA.parse({ id: 'n1', projectId: 'p1', kind: 'feature', name: '登录', status: 'draft' })
  assert.equal(ok.ok, true)
  assert.equal(ok.value.status, 'draft')
  assert.equal(NODE_SCHEMA.parse({ id: 'n1', projectId: 'p1', kind: 'nope', name: 'x' }).ok, false)
  assert.equal(NODE_KINDS.length, 25)
  assert.ok(CONTAINER_KINDS.has('project'))
})

test('validateGraph accepts a well-formed tree', () => {
  const nodes = [
    { id: 'p', projectId: 'p1', kind: 'project', name: '项目', parentId: null },
    { id: 'ph', projectId: 'p1', kind: 'phase', name: '阶段', parentId: 'p' },
    { id: 'l', projectId: 'p1', kind: 'feature', name: '叶子', parentId: 'ph' },
  ]
  assert.deepEqual(validateGraph({ nodes, edges: [] }), { ok: true })
})

test('validateGraph rejects duplicate id, missing parent, container-without-parent', () => {
  const base = [{ id: 'p', projectId: 'p1', kind: 'project', name: '项目', parentId: null }]
  const dup = [...base, { id: 'p', projectId: 'p1', kind: 'phase', name: 'x', parentId: 'p' }]
  assert.equal(validateGraph({ nodes: dup, edges: [] }).code, 'duplicate-id')
  const orphan = [...base, { id: 'a', projectId: 'p1', kind: 'phase', name: 'x', parentId: 'zz' }]
  assert.equal(validateGraph({ nodes: orphan, edges: [] }).code, 'missing-parent')
  const noRoot = [{ id: 'a', projectId: 'p1', kind: 'phase', name: 'x', parentId: null }]
  assert.equal(validateGraph({ nodes: noRoot, edges: [] }).code, 'root-not-project')
})

test('validateGraph rejects cross-project node and dependency cycle', () => {
  const nodes = [
    { id: 'p', projectId: 'p1', kind: 'project', name: '项目', parentId: null },
    { id: 'a', projectId: 'p1', kind: 'feature', name: 'A', parentId: 'p' },
    { id: 'b', projectId: 'p1', kind: 'feature', name: 'B', parentId: 'p' },
    { id: 'x', projectId: 'p2', kind: 'feature', name: 'X', parentId: 'p' },
  ]
  const edges = [
    { id: 'e1', projectId: 'p1', from: 'a', to: 'b', type: 'depends' },
    { id: 'e2', projectId: 'p1', from: 'b', to: 'a', type: 'depends' },
  ]
  assert.equal(validateGraph({ nodes, edges }).code, 'cross-project')
  assert.equal(validateGraph({ nodes: nodes.slice(0, 3), edges }).code, 'dependency-cycle')
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd orchestrator && node --test test/domain.test.js
```
Expected: FAIL `Cannot find module '../src/host/domain.js'`

- [ ] **Step 3: 实现 domain.js**

```js
// orchestrator/src/host/domain.js
/** 领域类型、图校验与写入 schema（纯逻辑；不 import @deepseek-ai/*）。 */

export const NODE_KINDS = [
  'project', 'phase', 'stream', 'module', 'feature', 'spec', 'contract', 'api', 'page',
  'component', 'style', 'data', 'migration', 'test', 'review', 'gate', 'integration',
  'deploy', 'doc', 'experiment', 'human', 'decision', 'bugfix', 'refactor', 'spike',
]
export const CONTAINER_KINDS = new Set(['project', 'phase', 'stream', 'module', 'feature', 'doc'])
export const NODE_STATUSES = new Set(['draft', 'ready', 'running', 'awaiting-human', 'blocked', 'done', 'failed', 'cancelled', 'stale'])
const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/])/

const fail = (code, message, details) => ({ ok: false, code, message, ...(details === undefined ? {} : { details }) })
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const nonEmpty = v => typeof v === 'string' && v.trim() !== ''

export const PROJECT_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-project', 'project 必须是对象')
    if (!nonEmpty(value.id)) return fail('invalid-project', 'project.id 必填')
    if (!nonEmpty(value.name)) return fail('invalid-project', 'project.name 必填')
    if (!nonEmpty(value.cwd) || !ABSOLUTE.test(value.cwd)) return fail('invalid-project', 'project.cwd 必须是绝对路径')
    return {
      ok: true,
      value: {
        id: value.id, name: value.name.trim(), cwd: value.cwd,
        planVersion: Number.isInteger(value.planVersion) && value.planVersion > 0 ? value.planVersion : 0,
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
      },
    }
  },
}

export const NODE_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-node', 'node 必须是对象')
    if (!nonEmpty(value.id)) return fail('invalid-node', 'node.id 必填')
    if (!nonEmpty(value.projectId)) return fail('invalid-node', 'node.projectId 必填')
    if (!NODE_KINDS.includes(value.kind)) return fail('invalid-node', `未知节点类型：${String(value.kind)}`)
    if (!nonEmpty(value.name)) return fail('invalid-node', 'node.name 必填')
    const status = value.status === undefined ? 'draft' : value.status
    if (!NODE_STATUSES.has(status)) return fail('invalid-node', `未知状态：${String(status)}`)
    if (value.parentId !== null && value.parentId !== undefined && !nonEmpty(value.parentId)) {
      return fail('invalid-node', 'node.parentId 必须是 null 或非空字符串')
    }
    return {
      ok: true,
      value: {
        id: value.id, projectId: value.projectId, parentId: value.parentId ?? null,
        kind: value.kind, name: value.name.trim(), status,
        intent: typeof value.intent === 'string' ? value.intent : '',
        executor: typeof value.executor === 'string' ? value.executor : '',
        acceptance: Array.isArray(value.acceptance) ? value.acceptance.filter(nonEmpty) : [],
        scope: Array.isArray(value.scope) ? value.scope.filter(nonEmpty) : [],
        system: value.system === true,
        collapsed: value.collapsed === true,
        order: Number.isFinite(value.order) ? value.order : 0,
        chatSessionId: nonEmpty(value.chatSessionId) ? value.chatSessionId : null,
        chatParentSessionId: nonEmpty(value.chatParentSessionId) ? value.chatParentSessionId : null,
        createdAt: Number.isFinite(value.createdAt) ? value.createdAt : Date.now(),
        updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : Date.now(),
      },
    }
  },
}

export const EDGE_SCHEMA = {
  parse(value) {
    if (!isObject(value)) return fail('invalid-edge', 'edge 必须是对象')
    if (!nonEmpty(value.id) || !nonEmpty(value.projectId)) return fail('invalid-edge', 'edge.id/projectId 必填')
    if (!nonEmpty(value.from) || !nonEmpty(value.to)) return fail('invalid-edge', 'edge.from/to 必填')
    const type = value.type === undefined ? 'depends' : value.type
    if (!['depends', 'informs', 'blocks', 'verifies'].includes(type)) return fail('invalid-edge', `未知边类型：${String(type)}`)
    return { ok: true, value: { id: value.id, projectId: value.projectId, from: value.from, to: value.to, type } }
  },
}

function hasDependsCycle(edges) {
  const graph = new Map()
  for (const edge of edges) {
    if (edge.type !== 'depends') continue
    if (!graph.has(edge.from)) graph.set(edge.from, [])
    graph.get(edge.from).push(edge.to)
  }
  const state = new Map() // 0=未访问 1=栈中 2=完成
  const visit = (id) => {
    const mark = state.get(id) ?? 0
    if (mark === 1) return true
    if (mark === 2) return false
    state.set(id, 1)
    for (const next of graph.get(id) ?? []) if (visit(next)) return true
    state.set(id, 2)
    return false
  }
  for (const id of graph.keys()) if (visit(id)) return true
  return false
}

/** 整批校验一张图；返回第一条错误（P1 只做结构性规则，V1–V21 完整集在 P2）。 */
export function validateGraph({ nodes, edges }) {
  if (!Array.isArray(nodes) || !Array.isArray(edges)) return fail('invalid-graph', 'nodes/edges 必须是数组')
  const byId = new Map()
  for (const node of nodes) {
    if (byId.has(node.id)) return fail('duplicate-id', `重复节点 id：${node.id}`)
    byId.set(node.id, node)
  }
  const roots = nodes.filter(node => node.parentId === null || node.parentId === undefined)
  if (roots.length !== 1) return fail('root-count', '项目必须有且只有一个根节点')
  if (roots[0].kind !== 'project') return fail('root-not-project', '根节点类型必须是 project')
  for (const node of nodes) {
    if (node === roots[0]) continue
    if (node.parentId === null || node.parentId === undefined) return fail('root-count', '除根节点外必须有 parentId')
    const parent = byId.get(node.parentId)
    if (parent === undefined) return fail('missing-parent', `父节点不存在：${node.parentId}`)
    if (!CONTAINER_KINDS.has(parent.kind)) return fail('parent-not-container', `父节点不是容器：${parent.id}`)
    if (parent.projectId !== node.projectId) return fail('cross-project', `节点与父节点跨项目：${node.id}`)
  }
  for (const edge of edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) return fail('missing-endpoint', `边端点不存在：${edge.from}→${edge.to}`)
    if (byId.get(edge.from).projectId !== edge.projectId || byId.get(edge.to).projectId !== edge.projectId) {
      return fail('cross-project', `边跨项目：${edge.id}`)
    }
  }
  if (hasDependsCycle(edges)) return fail('dependency-cycle', 'depends 边存在环')
  return { ok: true }
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
cd orchestrator && node --test test/domain.test.js
```
Expected: `# pass 5`、`# fail 0`

- [ ] **Step 5: Commit**

```bash
git add orchestrator/src/host/domain.js orchestrator/test/domain.test.js
git commit -m "feat(orchestrator): add graph domain types and validation"
```

---

### Task 2: 存储层（storageDomain 适配 + 写队列 + CRUD）

**Files:**
- Create: `orchestrator/src/host/store.js`
- Create: `orchestrator/test/store.test.js`

**Interfaces:**
- Consumes：Task 1 的 `PROJECT_SCHEMA/NODE_SCHEMA/EDGE_SCHEMA/validateGraph`。
- Produces：`createStore(domain)`，方法：
  - `openProject({id,name,cwd}) → {ok:true,project} | {ok:false,code,message}`（写入后整图校验）
  - `listProjects() → Project[]`
  - `getProject(id) → Project | undefined`
  - `putNode(node) → {ok:true,node} | {ok:false,...}`（校验单节点 + 若已知整图则整图校验；更新 `updatedAt`）
  - `getNode(projectId,nodeId)`、`listNodes(projectId)`
  - `deleteNode(projectId,nodeId,{cascade}) → {ok:true,removed:string[]}`（有子节点且未 cascade 拒绝 `has-children`）
  - `putEdge(edge)`、`listEdges(projectId)`
  - `setNodeCollapsed(projectId,nodeId,collapsed)`
  - `setNodeChat(projectId,nodeId,{chatSessionId,chatParentSessionId})`
  - `health() → {openedAt,projects,nodes}`
- 表：`projects`(key=projectId)、`nodes`(key=`projectId/nodeId`)、`edges`(key=`projectId/edgeId`)、`meta`(key=`write:seq`)。
- 唯一 writer；所有 mutating 方法经 `withWrite` 队列串行；`persistAll` 使用 `domain.table(...).put()`（按项目分表键，不做全量重写）。

- [ ] **Step 1: 写失败测试**（FakeDomain 内存实现，测试 Node 可跑）

```js
// orchestrator/test/store.test.js
import test from 'node:test'
import assert from 'node:assert/strict'
import { createStore } from '../src/host/store.js'

function fakeDomain() {
  const tables = new Map()
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    return {
      get: key => data.get(key),
      put: (key, value) => { data.set(key, value) },
      delete: key => { data.delete(key) },
      entries: () => [...data.entries()],
      keys: () => [...data.keys()],
    }
  }
  return { table, _tables: tables }
}

const project = { id: 'p1', name: '演示', cwd: '/tmp/demo' }
const root = { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' }
const phase = { id: 'ph', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段一' }

test('openProject persists and lists', async () => {
  const store = createStore(fakeDomain())
  assert.equal((await store.openProject(project)).ok, true)
  assert.equal(store.listProjects().length, 1)
})

test('putNode requires parent graph validity', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  assert.equal((await store.putNode(root)).ok, true)
  const bad = await store.putNode({ ...phase, parentId: 'missing' })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'missing-parent')
})

test('createTree then update node keeps graph valid and bumps updatedAt', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  assert.equal((await store.putNode(root)).ok, true)
  assert.equal((await store.putNode(phase)).ok, true)
  const before = store.getNode('p1', 'ph')
  const updated = await store.putNode({ ...phase, name: '阶段一（改）' })
  assert.equal(updated.ok, true)
  assert.ok(updated.node.updatedAt >= before.updatedAt)
  assert.equal(store.getNode('p1', 'ph').name, '阶段一（改）')
})

test('deleteNode refuses children unless cascade', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  await store.putNode(root)
  await store.putNode(phase)
  assert.equal((await store.deleteNode('p1', 'root', { cascade: false })).code, 'has-children')
  const removed = await store.deleteNode('p1', 'root', { cascade: true })
  assert.deepEqual(removed.removed.sort(), ['ph', 'root'])
})

test('edges must not dangle and setNodeChat persists session ids', async () => {
  const store = createStore(fakeDomain())
  await store.openProject(project)
  await store.putNode(root)
  await store.putNode({ ...phase, id: 'a', kind: 'feature', parentId: 'root' })
  await store.putNode({ ...phase, id: 'b', kind: 'feature', parentId: 'root' })
  assert.equal((await store.putEdge({ id: 'e1', projectId: 'p1', from: 'a', to: 'nope', type: 'depends' })).code, 'missing-endpoint')
  assert.equal((await store.putEdge({ id: 'e2', projectId: 'p1', from: 'a', to: 'b', type: 'depends' })).ok, true)
  assert.equal((await store.putEdge({ id: 'e3', projectId: 'p1', from: 'b', to: 'a', type: 'depends' })).code, 'dependency-cycle')
  const marked = await store.setNodeChat('p1', 'a', { chatSessionId: 's1', chatParentSessionId: 'd1' })
  assert.equal(marked.ok, true)
  assert.equal(store.getNode('p1', 'a').chatSessionId, 's1')
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd orchestrator && node --test test/store.test.js
```
Expected: FAIL `Cannot find module '../src/host/store.js'`

- [ ] **Step 3: 实现 store.js**

```js
// orchestrator/src/host/store.js
/** storageDomain 适配 + 写队列 + 项目/节点/边 CRUD（唯一 writer）。 */
import { EDGE_SCHEMA, NODE_SCHEMA, PROJECT_SCHEMA, validateGraph } from './domain.js'

const nodeKey = (projectId, nodeId) => `${projectId}/${nodeId}`
const edgeKey = (projectId, edgeId) => `${projectId}/${edgeId}`
const fail = (code, message) => ({ ok: false, code, message })

export function createStore(domain) {
  if (domain === undefined || domain === null || typeof domain.table !== 'function') {
    throw new TypeError('createStore(domain) requires an opened storage domain')
  }
  let queue = Promise.resolve()
  const withWrite = (operation) => {
    const run = queue.then(operation, operation)
    queue = run.then(() => undefined, () => undefined)
    return run
  }
  const projects = domain.table('projects')
  const nodes = domain.table('nodes')
  const edges = domain.table('edges')
  const openedAt = Date.now()

  const listProjects = () => projects.entries().map(([, value]) => value)
  const getProject = (id) => projects.get(id)
  const listNodes = (projectId) => nodes.entries()
    .map(([, value]) => value)
    .filter(node => node.projectId === projectId)
  const getNode = (projectId, nodeId) => nodes.get(nodeKey(projectId, nodeId))
  const listEdges = (projectId) => edges.entries()
    .map(([, value]) => value)
    .filter(edge => edge.projectId === projectId)

  const validateProjectGraph = (projectId, nextNode) => {
    const all = listNodes(projectId)
    const map = new Map(all.map(node => [node.id, node]))
    if (nextNode !== undefined) map.set(nextNode.id, nextNode)
    return validateGraph({ nodes: [...map.values()], edges: listEdges(projectId) })
  }

  async function openProject(input) {
    const parsed = PROJECT_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    return withWrite(() => {
      projects.put(parsed.value.id, parsed.value)
      return { ok: true, project: parsed.value }
    })
  }

  async function putNode(input) {
    const parsed = NODE_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    const value = { ...parsed.value, updatedAt: Date.now() }
    const existing = getNode(value.projectId, value.id)
    if (existing !== undefined) value.createdAt = existing.createdAt
    const check = validateProjectGraph(value.projectId, value)
    if (!check.ok) return check
    return withWrite(() => {
      nodes.put(nodeKey(value.projectId, value.id), value)
      return { ok: true, node: value }
    })
  }

  async function putEdge(input) {
    const parsed = EDGE_SCHEMA.parse(input)
    if (!parsed.ok) return parsed
    const value = parsed.value
    const check = validateGraph({ nodes: listNodes(value.projectId), edges: [...listEdges(value.projectId).filter(e => e.id !== value.id), value] })
    if (!check.ok) return check
    return withWrite(() => {
      edges.put(edgeKey(value.projectId, value.id), value)
      return { ok: true, edge: value }
    })
  }

  async function deleteNode(projectId, nodeId, { cascade = false } = {}) {
    if (getNode(projectId, nodeId) === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
    const childIds = new Set()
    const stack = [nodeId]
    while (stack.length > 0) {
      const current = stack.pop()
      for (const node of listNodes(projectId)) if (node.parentId === current) stack.push(node.id)
    }
    // 重新计算（上面只收集了一层）：从 nodeId 开始 BFS
    childIds.clear()
    stack.push(nodeId)
    while (stack.length > 0) {
      const current = stack.pop()
      for (const node of listNodes(projectId)) if (node.parentId === current) { childIds.add(node.id); stack.push(node.id) }
    }
    if (childIds.size > 0 && !cascade) return fail('has-children', `节点还有 ${childIds.size} 个子节点`)
    const removed = [nodeId, ...childIds]
    return withWrite(() => {
      for (const id of removed) nodes.delete(nodeKey(projectId, id))
      for (const edge of listEdges(projectId)) {
        if (edge.from === nodeId || edge.to === nodeId || removed.includes(edge.from) || removed.includes(edge.to)) {
          edges.delete(edgeKey(projectId, edge.id))
        }
      }
      return { ok: true, removed }
    })
  }

  async function setNodeCollapsed(projectId, nodeId, collapsed) {
    const node = getNode(projectId, nodeId)
    if (node === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
    return putNode({ ...node, collapsed: collapsed === true })
  }

  async function setNodeChat(projectId, nodeId, chat) {
    const node = getNode(projectId, nodeId)
    if (node === undefined) return fail('unknown-node', `节点不存在：${nodeId}`)
    return putNode({
      ...node,
      chatSessionId: chat.chatSessionId ?? null,
      chatParentSessionId: chat.chatParentSessionId ?? null,
    })
  }

  return {
    openProject, listProjects, getProject,
    putNode, getNode, listNodes, deleteNode,
    putEdge, listEdges, setNodeCollapsed, setNodeChat,
    health: () => ({ openedAt, projects: listProjects().length, nodes: nodes.entries().length }),
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
cd orchestrator && node --test test/store.test.js
```
Expected: `# pass 5`、`# fail 0`

- [ ] **Step 5: Commit**

```bash
git add orchestrator/src/host/store.js orchestrator/test/store.test.js
git commit -m "feat(orchestrator): add project store with serialized writes"
```

---

### Task 3: host 工具与官方写通道（含 P1 读接口）

**Files:**
- Create: `orchestrator/src/host/tools.js`
- Create: `orchestrator/src/host/routes.js`
- Create: `orchestrator/src/host/domain-open.js`
- Modify: `orchestrator/index.js`
- Create: `orchestrator/test/tools.test.js`
- Create: `orchestrator/test/routes.test.js`

**Interfaces:**
- Consumes：Task 2 的 `createStore(domain)`。
- Produces：
  - `registerTools(ctx, {store})`：工具 execute 的 `exec.agent.session.header.cwd` / `exec.agent.id` 即调用方工作区与会话；注册
    - `orch_project {action:'create'|'list'|'open', name?, cwd?, projectId?}` → `{ok,data}` / `{ok:false,code,message}`
    - `orch_node {action:'create'|'update'|'delete', projectId, nodeId?, node?}`（`node` 为 NODE_SCHEMA 输入）
    - `orch_status {projectId}` → `{ok,data:{project,nodes:[...] ,edges:[...] ,stats}}`（≤1500 字摘要在 P3 再加）
  - `registerRoutes(ctx, {store, sessions})`：`connection.fetch` 路由
    - `GET /api/orchestrator/state?projectId=<id>` → `{ok,data:{project,nodes,edges}}`
    - `POST /api/orchestrator/project` body `{sessionId, action, ...}`
    - `POST /api/orchestrator/node` body `{sessionId, action, projectId, node?}`
    - `POST /api/orchestrator/session/open` body `{sessionId, projectId, nodeId}` → `{parentSessionId,childSessionId,mode:'continuable',created}`（Task 4 实现）
  - `parseGraph`：`nodes/edges` 按 parentId 组装 children（client 用；host `state` 路由直接返回扁平数组）。
- 归属校验：body `sessionId` 必须能在 `agents.get(sessionId)` 取到 live agent（`agents` 由 `sessions` 注入或 `ctx.get('agents')`）；否则 `403 not-authorized`；project 的 `cwd` 必须等于该 session 的 cwd（`session.header.cwd`）或为 workspace 子目录（P1 先要求相等，写死在 `assertWorkspace`）。
- 所有 handler 用 `staticError(code, status)` 返回 JSON `Response`，不透传异常文本。

- [ ] **Step 1: 写失败测试（工具函数与路由 handler 都做成可注入依赖，Node 可测）**

```js
// orchestrator/test/tools.test.js
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeToolHandlers } from '../src/host/tools.js'
import { createStore } from '../src/host/store.js'

function fakeDomain() {
  const tables = new Map()
  return { table: (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    return { get: k => data.get(k), put: (k, v) => data.set(k, v), delete: k => data.delete(k), entries: () => [...data.entries()], keys: () => [...data.keys()] }
  } }
}

const workspace = { cwd: '/tmp/demo', sessionId: 'driver-1' }
function harness() {
  const store = createStore(fakeDomain())
  const handlers = makeToolHandlers({ store, resolveWorkspace: () => workspace })
  return { store, handlers }
}

test('orch_project create/list/open', async () => {
  const { handlers } = harness()
  const created = await handlers.project({ action: 'create', name: '演示', cwd: '/tmp/demo' })
  assert.equal(created.ok, true)
  assert.equal(created.data.project.name, '演示')
  assert.equal((await handlers.project({ action: 'list' })).data.projects.length, 1)
  assert.equal((await handlers.project({ action: 'open', projectId: 'missing' })).code, 'unknown-project')
})

test('orch_node create root then child; update; unauthorized workspace', async () => {
  const { handlers } = harness()
  await handlers.project({ action: 'create', name: '演示', cwd: '/tmp/demo' })
  const projectId = (await handlers.project({ action: 'list' })).data.projects[0].id
  const root = await handlers.node({ action: 'create', projectId, node: { id: 'root', kind: 'project', name: '演示' } })
  assert.equal(root.ok, true)
  const phase = await handlers.node({ action: 'create', projectId, node: { id: 'ph', kind: 'phase', name: '阶段', parentId: 'root' } })
  assert.equal(phase.ok, true)
  const updated = await handlers.node({ action: 'update', projectId, node: { id: 'ph', kind: 'phase', name: '阶段（改）', parentId: 'root' } })
  assert.equal(updated.data.node.name, '阶段（改）')
  assert.equal((await handlers.node({ action: 'delete', projectId, nodeId: 'root', cascade: false })).code, 'has-children')
})
```

```js
// orchestrator/test/routes.test.js
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRouteHandlers } from '../src/host/routes.js'
import { createStore } from '../src/host/store.js'

function fakeDomain() {
  const tables = new Map()
  return { table: (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    return { get: k => data.get(k), put: (k, v) => data.set(k, v), delete: k => data.delete(k), entries: () => [...data.entries()], keys: () => [...data.keys()] }
  } }
}
const live = new Set(['driver-1'])
const routes = makeRouteHandlers({
  store: createStore(fakeDomain()),
  lookupWorkspace: (sessionId) => (live.has(sessionId) ? { cwd: '/tmp/demo' } : undefined),
})

async function call(handler, { sessionId, body, query }) {
  const url = new URL(`http://local/api/orchestrator/x?${query ?? ''}`)
  return handler({ sessionId, body: body ?? {}, url })
}

test('state requires authorized live session', async () => {
  assert.equal((await call(routes.state, { sessionId: 'ghost', query: 'projectId=p1' })).status, 403)
})

test('project create then state returns graph', async () => {
  const created = await call(routes.project, { sessionId: 'driver-1', body: { action: 'create', name: '演示', cwd: '/tmp/demo' } })
  assert.equal(created.status, 200)
  const state = await call(routes.state, { sessionId: 'driver-1', query: 'projectId=none' })
  assert.equal(state.status, 404)
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
cd orchestrator && node --test test/tools.test.js test/routes.test.js
```
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 tools.js / routes.js / index.js 装配**

```js
// orchestrator/src/host/tools.js
/** agent 工具的逻辑层：host 注册只做 schema + 转发到这里。 */
export function makeToolHandlers({ store, resolveWorkspace }) {
  const workspace = () => {
    const current = resolveWorkspace()
    if (current === undefined) throw Object.assign(new Error('workspace unavailable'), { code: 'workspace-unavailable' })
    return current
  }
  const assertProject = (projectId) => {
    const project = store.getProject(projectId)
    if (project === undefined) return { ok: false, code: 'unknown-project', message: `项目不存在：${projectId}` }
    if (project.cwd !== workspace().cwd) return { ok: false, code: 'unknown-project', message: '项目不属于当前工作区' }
    return { ok: true, project }
  }
  let sequence = 0
  const nextId = (prefix) => `${prefix}-${Date.now().toString(36)}-${(sequence += 1)}`

  return {
    async project({ action, name, cwd, projectId }) {
      if (action === 'list') return { ok: true, data: { projects: store.listProjects() } }
      if (action === 'open') {
        const project = store.getProject(projectId)
        return project === undefined
          ? { ok: false, code: 'unknown-project', message: `项目不存在：${projectId}` }
          : { ok: true, data: { project } }
      }
      if (action !== 'create') return { ok: false, code: 'invalid-action', message: `未知 action：${action}` }
      const project = {
        id: nextId('proj'), name: name ?? '未命名项目',
        cwd: cwd ?? workspace().cwd,
      }
      const created = await store.openProject(project)
      return created.ok ? { ok: true, data: { project: created.project } } : created
    },
    async node({ action, projectId, node, nodeId, cascade = false }) {
      const guard = assertProject(projectId)
      if (!guard.ok) return guard
      if (action === 'delete') return store.deleteNode(projectId, nodeId, { cascade })
      if (action === 'create') {
        const candidate = { ...node, projectId, id: node?.id ?? nextId('node') }
        const created = await store.putNode(candidate)
        return created.ok ? { ok: true, data: { node: created.node } } : created
      }
      if (action === 'update') {
        const existing = store.getNode(projectId, node?.id)
        if (existing === undefined) return { ok: false, code: 'unknown-node', message: `节点不存在：${node?.id}` }
        const updated = await store.putNode({ ...existing, ...node, projectId })
        return updated.ok ? { ok: true, data: { node: updated.node } } : updated
      }
      return { ok: false, code: 'invalid-action', message: `未知 action：${action}` }
    },
    async status({ projectId }) {
      const guard = assertProject(projectId)
      if (!guard.ok) return guard
      const nodes = store.listNodes(projectId)
      const edges = store.listEdges(projectId)
      return {
        ok: true,
        data: {
          project: guard.project, nodes, edges,
          stats: { total: nodes.length, done: nodes.filter(n => n.status === 'done').length, running: nodes.filter(n => n.status === 'running').length },
        },
      }
    },
  }
}
```

```js
// orchestrator/src/host/routes.js
/** connection.fetch 通道的 handler（纯函数，便于 Node 测试）。 */
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const staticError = (status, code, message) => json(status, { ok: false, code, message })

export function makeRouteHandlers({ store, lookupWorkspace }) {
  const authorize = (sessionId) => {
    const workspace = typeof sessionId === 'string' && sessionId !== '' ? lookupWorkspace(sessionId) : undefined
    return workspace === undefined ? undefined : workspace
  }
  return {
    async state({ sessionId, url }) {
      const workspace = authorize(sessionId)
      if (workspace === undefined) return staticError(403, 'not-authorized', '调用方会话未授权')
      const projectId = url.searchParams.get('projectId')
      const project = store.getProject(projectId)
      if (project === undefined || project.cwd !== workspace.cwd) return staticError(404, 'unknown-project', '项目不存在')
      return json(200, { ok: true, data: { project, nodes: store.listNodes(projectId), edges: store.listEdges(projectId) } })
    },
    async project({ sessionId, body }) {
      const workspace = authorize(sessionId)
      if (workspace === undefined) return staticError(403, 'not-authorized', '调用方会话未授权')
      const { action, name, projectId } = body
      if (action === 'list') return json(200, { ok: true, data: { projects: store.listProjects().filter(p => p.cwd === workspace.cwd) } })
      if (action === 'open') {
        const project = store.getProject(projectId)
        if (project === undefined || project.cwd !== workspace.cwd) return staticError(404, 'unknown-project', '项目不存在')
        return json(200, { ok: true, data: { project, nodes: store.listNodes(project.id), edges: store.listEdges(project.id) } })
      }
      if (action !== 'create') return staticError(400, 'invalid-action', '未知 action')
      const created = await store.openProject({ id: `proj-${Date.now().toString(36)}`, name: name ?? '未命名项目', cwd: workspace.cwd })
      if (!created.ok) return staticError(400, created.code, created.message)
      return json(200, { ok: true, data: { project: created.project } })
    },
    async node({ sessionId, body }) {
      const workspace = authorize(sessionId)
      if (workspace === undefined) return staticError(403, 'not-authorized', '调用方会话未授权')
      const { action, projectId, node, nodeId, cascade } = body
      const project = store.getProject(projectId)
      if (project === undefined || project.cwd !== workspace.cwd) return staticError(404, 'unknown-project', '项目不存在')
      if (action === 'delete') {
        const result = await store.deleteNode(projectId, nodeId, { cascade: cascade === true })
        return result.ok ? json(200, result) : staticError(400, result.code, result.message)
      }
      const existing = action === 'update' ? store.getNode(projectId, node?.id) : undefined
      if (action === 'update' && existing === undefined) return staticError(404, 'unknown-node', '节点不存在')
      const result = await store.putNode({ ...(existing ?? {}), ...node, projectId })
      return result.ok ? json(200, result) : staticError(400, result.code, result.message)
    },
  }
}
```

`orchestrator/index.js` 在 `ctx.inject(['storageDomain','agents'], …)` 内：

```js
import { openDomain } from './src/host/domain-open.js' // 打开 'orchestrator' domain 并注册表 schema
import { createStore } from './src/host/store.js'
import { makeToolHandlers } from './src/host/tools.js'
import { makeRouteHandlers } from './src/host/routes.js'

// 省略常量：DOMAIN='orchestrator'，SCHEMAS={...}
ctx.inject(['storageDomain', 'agents'], (storageCtx) => {
  const domain = openDomain(storageCtx.storageDomain)
  const store = createStore(domain)
  // 每个工具 execute(exec) 内：workspace = { cwd: exec.agent.session.header.cwd, sessionId: exec.agent.id }
  const tools = makeToolHandlers({
    store,
    resolveWorkspace: () => currentToolWorkspace, // registerTools 包装 execute 时按 exec 赋值，见下方说明
  })
  const routes = makeRouteHandlers({
    store,
    lookupWorkspace: (sessionId) => {
      const agent = storageCtx.agents.get(sessionId)
      return agent === undefined ? undefined : { cwd: agent.session.header.cwd }
    },
  })
  // 注册工具：ctx.tools.register({name:'orch_project', ...})；execute(exec) 内取
  // const workspace = { cwd: exec.agent.session.header.cwd, sessionId: exec.agent.id }
  // 再调用 tools.project({..., __workspace: workspace}) —— 或把 makeToolHandlers 改成
  // (call, workspace) 双参形式，实现时二选一并保持单测同步。
  // 注册通道：ctx.connection.fetch.register({path:'/api/orchestrator/state', methods:['GET'], requestBody:'buffered', fetch: req => routes.state({sessionId: req.url.searchParams.get('sessionId'), url: req.url})})
})
```

> 实现时以 `mr-loop/src/host/routes.js` 的 `ctx.connection.fetch.register` 用法为准（P0-3 已证）；`openDomain` 参照 `bug-workflow/src/host/domain.js` 的 `openDomain/closeDomain`，表 schema 在 `domain-open.js` 里用 `{ projects: PROJECT_SCHEMA, nodes: NODE_SCHEMA, edges: EDGE_SCHEMA }` 注册。

- [ ] **Step 4: 跑测试确认通过**

```bash
cd orchestrator && node --test test/tools.test.js test/routes.test.js
```
Expected: `# pass 5`、`# fail 0`（tools 2 + routes 2 + 1 条合计按实际）

- [ ] **Step 5: Commit**

```bash
git add orchestrator/src/host orchestrator/index.js orchestrator/test/tools.test.js orchestrator/test/routes.test.js
git commit -m "feat(orchestrator): add host tools and authenticated channel"
```

---

### Task 4: 节点会话创建（sandbox pin + chatSessionId 落库 + 会话地址）

**Files:**
- Create: `orchestrator/src/host/sessions.js`
- Create: `orchestrator/test/sessions.test.js`
- Modify: `orchestrator/src/host/routes.js`（加 `POST /api/orchestrator/session/open`，调用 Task 4 service）

**Interfaces:**
- Consumes：Task 2 `store`；rc.2 `subagents.startActivation`、`agents.get`。**`startActivation` 的 options 形状照 `orchestrator/spike/probes.js` 的 `sessionCreate`（P0 实测：`parent`/`prompt`/`delivery:'caller'`/`signal`），不要照 spec 旧文。**
- Produces：`createNodeSessionService({store, subagents, agents})` → `openForNode({driverSessionId, projectId, nodeId}) → {ok:true, data:{parentSessionId,childSessionId,mode:'continuable',created:boolean}} | {ok:false,code,message}`；`routes.sessionOpen({sessionId,body})` 包装它并返回静态错误。
  - 已有 `chatSessionId` 且 `chatParentSessionId === driverSessionId` → 直接返回 `created:false`；
  - 否则 `startActivation`（`signal` 永久、`delivery:'caller'`、`parent: agents.get(driverSessionId)`）→ 等首轮 READY → `session.append('sandbox/mode',{mode:'workspace-write'})` → `store.setNodeChat(...)` → 返回。
  - 沙箱 mode 取 `profile defaultPreset` 映射（P1 写死 `workspace-write`，并在 findings 注明）。
- `assertDirectChild` 语义：driver 必须 live 且子会话 `header.parentSession === driverSessionId`（复用 P0 routes 的校验思路）。

- [ ] **Step 1: 写失败测试（subagents/agents 用 fake）**

```js
// orchestrator/test/sessions.test.js
import test from 'node:test'
import assert from 'node:assert/strict'
import { createNodeSessionService } from '../src/host/sessions.js'

const store = {
  nodes: new Map(),
  getNode(projectId, nodeId) { return this.nodes.get(`${projectId}/${nodeId}`) },
  async putNode(node) { this.nodes.set(`${node.projectId}/${node.id}`, node); return { ok: true, node } },
  async setNodeChat(projectId, nodeId, chat) {
    const node = this.nodes.get(`${projectId}/${nodeId}`)
    this.nodes.set(`${projectId}/${nodeId}`, { ...node, ...chat })
    return { ok: true }
  },
}

function fakeSubagents({ fail = false } = {}) {
  const created = []
  return {
    created,
    startActivation(spec) {
      if (fail) return Promise.reject(Object.assign(new Error('limit'), { code: 'ACTIVATION_LIMIT_REACHED' }))
      created.push(spec)
      return Promise.resolve({
        childId: `child-${created.length}`,
        result: Promise.resolve({ settled: true, stopReason: 'completed', output: 'READY' }),
        dispose: async () => {},
        messageId: 'm1',
      })
    },
    async sendMessage() { return 'm2' },
  }
}

const driver = { id: 'driver-1', session: { header: { cwd: '/tmp/demo' }, append() {} }, ctx: { tools: { restrict() {} } } }
const appended = []
const child = { id: 'child-1', session: { append: (type, value) => appended.push({ type, value }) } }
const agents = { get: id => (id === 'driver-1' ? driver : id === 'child-1' ? child : undefined) }

test('creates continuable child, pins sandbox, persists chat ids', async () => {
  store.nodes.set('p1/node1', { id: 'node1', projectId: 'p1', kind: 'feature', name: 'x', chatSessionId: null, chatParentSessionId: null })
  const subagents = fakeSubagents()
  const service = createNodeSessionService({ store, subagents, agents })
  const result = await service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node1' })
  assert.equal(result.ok, true)
  assert.equal(result.data.childSessionId, 'child-1')
  assert.equal(result.data.created, true)
  assert.deepEqual(appended, [{ type: 'sandbox/mode', value: { mode: 'workspace-write' } }])
  assert.equal(store.getNode('p1', 'node1').chatSessionId, 'child-1')
  assert.equal(subagents.created.length, 1)
  assert.equal(subagents.created[0].parent, driver)
})

test('reuses existing session for same driver', async () => {
  store.nodes.set('p1/node2', { id: 'node2', projectId: 'p1', kind: 'feature', name: 'y', chatSessionId: 'child-9', chatParentSessionId: 'driver-1' })
  const service = createNodeSessionService({ store, subagents: fakeSubagents(), agents })
  const result = await service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node2' })
  assert.equal(result.data.created, false)
  assert.equal(result.data.childSessionId, 'child-9')
})

test('maps capacity error to retry-later', async () => {
  store.nodes.set('p1/node3', { id: 'node3', projectId: 'p1', kind: 'feature', name: 'z', chatSessionId: null, chatParentSessionId: null })
  const service = createNodeSessionService({ store, subagents: fakeSubagents({ fail: true }), agents })
  const result = await service.openForNode({ driverSessionId: 'driver-1', projectId: 'p1', nodeId: 'node3' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'retry-later')
})
```

- [ ] **Step 2: 跑测试确认失败** → `node --test test/sessions.test.js` FAIL（模块不存在）

- [ ] **Step 3: 实现 sessions.js**

```js
// orchestrator/src/host/sessions.js
/** 节点会话创建/唤醒：startActivation + sandbox pin + chatSessionId 落库。 */

const CAPACITY_CODES = new Set(['ACTIVATION_LIMIT_REACHED', 'CONTINUATION_UNAVAILABLE'])
const FATAL_CODES = new Set(['ACTIVATION_CLOSING', 'DRAINING', 'PERSISTENCE_UNAVAILABLE'])

function codeOf(error) {
  return typeof error?.code === 'string' ? error.code : 'unknown'
}

export function createNodeSessionService({ store, subagents, agents }) {
  async function createForNode(driver, projectId, nodeId) {
    const controller = new AbortController() // 永不过期：发布后 abort 会取消子会话剩余轮次
    let activation
    try {
      activation = await subagents.startActivation({
        parent: driver,
        prompt: [{ type: 'text', text: '请回复 READY。' }],
        delivery: 'caller',
        signal: controller.signal,
      })
    } catch (error) {
      const code = codeOf(error)
      return {
        ok: false,
        code: CAPACITY_CODES.has(code) ? 'retry-later' : FATAL_CODES.has(code) ? 'fatal' : 'activation-failed',
        message: `创建节点会话失败（${code}）`,
      }
    }
    await activation.result
    const childId = activation.childId
    const childAgent = agents.get(childId)
    if (childAgent !== undefined) childAgent.session.append('sandbox/mode', { mode: 'workspace-write' })
    await store.setNodeChat(projectId, nodeId, { chatSessionId: childId, chatParentSessionId: driver.id })
    return {
      ok: true,
      data: { parentSessionId: driver.id, childSessionId: childId, mode: 'continuable', created: true },
    }
  }

  return {
    async openForNode({ driverSessionId, projectId, nodeId }) {
      const driver = agents.get(driverSessionId)
      if (driver === undefined) return { ok: false, code: 'not-authorized', message: '驱动会话未授权' }
      const node = store.getNode(projectId, nodeId)
      if (node === undefined) return { ok: false, code: 'unknown-node', message: '节点不存在' }
      if (typeof node.chatSessionId === 'string' && node.chatParentSessionId === driverSessionId) {
        return {
          ok: true,
          data: { parentSessionId: driverSessionId, childSessionId: node.chatSessionId, mode: 'continuable', created: false },
        }
      }
      return createForNode(driver, projectId, nodeId)
    },
  }
}
```

- [ ] **Step 4: 跑测试确认通过** → `# pass 3`

- [ ] **Step 5: Commit**

```bash
git add orchestrator/src/host/sessions.js orchestrator/test/sessions.test.js
git commit -m "feat(orchestrator): create node sessions with sandbox pin"
```

---

### Task 5: 覆盖层画布入口 + 悬浮面板原生 Chat（U5）

**Files:**
- Modify: `orchestrator/client.js`
- Create: `orchestrator/src/shared/panel-state.js`
- Create: `orchestrator/test/panel-state.test.js`

**Interfaces:**
- `createPanelState() → {get(), set(patch), subscribe(listener)}`，状态 `{overlayOpen:boolean, selectedNodeId:string|null, open:boolean, collapsed:boolean, tab:'chat'|'detail'}`。
- `reducePanel(state, action) → state`，action：`{type:'toggle-overlay'}|{type:'open-overlay'}|{type:'close-overlay'}|{type:'select',nodeId}|{type:'open-panel'}|{type:'close-panel'}|{type:'collapse'}|{type:'expand'}|{type:'set-tab',tab}`。规则（照原型）：
  - 无选中节点时 `open` 永远 false；
  - `collapse` 只在 panel open 时有效，置 `collapsed:true`（panel 保持 mounted，用隐藏 class）；
  - `expand` 置 `collapsed:false` 且 `open:true`；
  - `select` 切换节点时重置 `collapsed:false`、`tab:'chat'`（选中即开面板）；
  - `close-overlay` 同时 `open:false/collapsed:false`（overlay 关闭时面板一起收，但 selected 保留，重开覆盖层可恢复面板？按原型：关闭覆盖层后面板不显示，重开默认显示上次节点面板——`open` 置 false 即可，重开时若 selected 存在则 `open:true`）。
- 注册：
  - `ctx.slots.register({name:'sidebar.footer.action', id:'@liyuera/dsh-orchestrator.entry'}, EntryButton)`：按钮「编排台」，点击 `toggle-overlay`。
  - `ctx.slots.register({name:'shell.overlay', id:'@liyuera/dsh-orchestrator.overlay', children:{'orchestrator.anchor':{kind:'single',scope:'session'}}}, OverlayRoot)`：声明 session 子槽只为获得 `SessionProvider` 注入（不渲染该子槽）；`renderFactorySlot` 恒注入。
- 面板（照原型 `.chatpanel`）：
  - 容器 `data-orch-panel="chat"`、`data-native-chat="true"`、`role="region"`、`aria-label="节点对话面板"`；样式 right16/top70/bottom16/width404/radius14/border/`--dsw-alias-*` + 原型 fallback；`.hidden` 状态用 `opacity:0;transform:translateY(8px) scale(.98);pointer-events:none`；`no-selection` 时 tabs `opacity:.35;pointer-events:none`。
  - 头部：kind 图标 + 标题 + 副行（kind/level/executor + 状态 chip）+ 「收起」「关闭」两个 24px 按钮；tabs「对话 / 详情」+ 右侧 hint「原生 DSH 对话 · 本节点」；对话 tab 体 = 原生 Chat；详情 tab 体 = Task 7 的详情内容。
  - FAB `data-orch-panel="fab"`：right16/bottom70/46×46/radius14/amber 圆点，`aria-controls/aria-expanded`；`collapsed` 时显示，点击 `expand`。
  - `O` 全局快捷键切换 panel（输入框内不触发）；`Esc` 先 `collapse`（若有选中），再次 `close-overlay`（照原型级联）。
- 原生 Chat 挂载：面板「对话」tab 内：
  ```jsx
  h(SessionProvider, { session: reference },
    renderFactorySlot('conversation.content',
      { variant: 'embedded', phase: 'active', hero: false },
      { slots: { views: FixedChatView } }))
  ```
  `FixedChatView = props => props.renderSlot('conversation.session', { view: 'chat' })`；`reference` 来自 `sessions.retain({parentSessionId:driverId, childSessionId, mode:'continuable'}, {source:'orchestratorPanel'})`。
- 会话获取：画布卡片「对话」动作 → `select` 节点 → 调 `POST /api/orchestrator/session/open`（body `sessionId=driverId, projectId, nodeId`）→ 得 `{parentSessionId, childSessionId}` → retain → 渲染；换节点先 release 旧 reference；关闭面板/退出覆盖层 release。
- 收起时**不 release**（保持会话与滚动位置）；关闭面板/换节点/退出覆盖层才 release。
- 诊断：`window.__orchP1 = {state(), panel(){...}, errors:[]}`（P1 保留到 Task 8 再决定去留）。

- [ ] **Step 1: 写失败测试（面板状态机，纯函数）**

```js
// orchestrator/test/panel-state.test.js
import test from 'node:test'
import assert from 'node:assert/strict'
import { reducePanel } from '../src/shared/panel-state.js'

const base = { overlayOpen: true, selectedNodeId: null, open: false, collapsed: false, tab: 'chat' }

test('selecting a node opens the panel on chat tab', () => {
  const next = reducePanel(base, { type: 'select', nodeId: 'n1' })
  assert.equal(next.selectedNodeId, 'n1')
  assert.equal(next.open, true)
  assert.equal(next.tab, 'chat')
  assert.equal(next.collapsed, false)
})

test('collapse keeps panel open but hidden; expand restores', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'collapse' })
  assert.equal(s.open, true)
  assert.equal(s.collapsed, true)
  s = reducePanel(s, { type: 'expand' })
  assert.equal(s.collapsed, false)
  assert.equal(s.open, true)
})

test('closing panel without selection is a no-op', () => {
  const s = reducePanel(base, { type: 'open-panel' })
  assert.equal(s.open, false)
})

test('switch node resets tab and collapsed', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'set-tab', tab: 'detail' })
  s = reducePanel(s, { type: 'collapse' })
  s = reducePanel(s, { type: 'select', nodeId: 'n2' })
  assert.equal(s.selectedNodeId, 'n2')
  assert.equal(s.tab, 'chat')
  assert.equal(s.collapsed, false)
})

test('closing overlay keeps selection but hides panel', () => {
  let s = reducePanel(base, { type: 'select', nodeId: 'n1' })
  s = reducePanel(s, { type: 'close-overlay' })
  assert.equal(s.overlayOpen, false)
  assert.equal(s.open, false)
  assert.equal(s.selectedNodeId, 'n1')
})
```

- [ ] **Step 2: 跑测试确认失败** → `cd orchestrator && node --test test/panel-state.test.js` FAIL（模块不存在）

- [ ] **Step 3: 实现 `src/shared/panel-state.js`（照测试意图的纯 reducer）**

```js
// orchestrator/src/shared/panel-state.js
/** 悬浮面板纯状态机（client.js 内联同款；测试跑这份）。 */
export function reducePanel(state, action) {
  switch (action.type) {
    case 'toggle-overlay':
      return { ...state, overlayOpen: !state.overlayOpen, open: !state.overlayOpen && state.selectedNodeId !== null, collapsed: false }
    case 'open-overlay':
      return { ...state, overlayOpen: true, open: state.selectedNodeId !== null, collapsed: false }
    case 'close-overlay':
      return { ...state, overlayOpen: false, open: false, collapsed: false }
    case 'select':
      return { ...state, selectedNodeId: action.nodeId, open: true, collapsed: false, tab: 'chat' }
    case 'open-panel':
      return state.selectedNodeId === null ? state : { ...state, open: true, collapsed: false }
    case 'close-panel':
      return { ...state, open: false, collapsed: false }
    case 'collapse':
      return state.open ? { ...state, collapsed: true } : state
    case 'expand':
      return state.selectedNodeId === null ? state : { ...state, open: true, collapsed: false }
    case 'set-tab':
      return { ...state, tab: action.tab }
    default:
      return state
  }
}
```

- [ ] **Step 4: 跑测试确认通过** → `# pass 5`

- [ ] **Step 5: 实现 client 覆盖层 + 入口 + 面板 + 原生 Chat**（把 Task 6/7 的画布与详情接入；本步先能打开覆盖层、选中节点、面板出原生 Chat；视觉细节 Task 6/7 补齐）
- [ ] **Step 6: 手动冒烟（用户）**：刷新 → 左栏「编排台」→ 覆盖层 → 点卡片「对话」→ 右侧 404 面板出现原生 Chat → 收起 → FAB → 展开 → `O`/`Esc` → 关闭覆盖层回原生对话。
- [ ] **Step 7: Commit** `feat(orchestrator): add overlay canvas entry and floating native chat panel`

---

### Task 6: 画布骨架（overlay stage：布局/卡片/边/自适应高度/六态）

**Files:**
- Modify: `orchestrator/client.js`
- Create: `orchestrator/src/shared/layout.js`（若 Task 5 未建）
- Create: `orchestrator/test/layout.test.js`

**Interfaces:**
- 同 U5 前版布局接口：`layoutGraph({nodes,edges,cardHeights}) → {positions,bounds,columns}`；`relationsOf(selectedId,{nodes,edges})`；`tierForZoom(zoom)`。
- 画布根在 overlay 内：`data-orch-surface="canvas"`、`#world`（`will-change:transform`）、`#nodes`、`#edges`、工具栏（缩放/适应/折叠全部/展开全部/搜索/返回对话）、小地图、图例、空态。
- 卡片 DOM 契约：`.node[data-node-id][data-state][data-selected][data-rel][data-kind][data-status]`、`[data-act="chat"|"detail"|"collapse"]`、`.edge[data-child][data-from][data-rel]`；高度自适应测量（同 P0-7：先测 `.body` 的 `scrollHeight`，含动作行，最多 4 轮；叶子最小 136、容器最小 124，不固定高）。
- 视觉值照原型 v0.4：卡片 268、横向步长 352（268+84）、垂直 gap 26、圆角 12、六态类、关系类（up amber 实线 2px / down accent 3px double / sib violet dashed / dim 压暗）、折叠胶囊 `right:-12px` 且 `overflow:visible`、`.metric.err`、collabel `backdrop-filter`、small tier `padding:9px 11px`、节点 `tabindex`（P0-7 的 4 处偏差必须补齐）。
- 颜色一律 `--dsw-alias-*` 真 token；原型 CSS 变量仅作 fallback。

- [ ] **Step 1: 写失败测试**

```js
// orchestrator/test/layout.test.js
import test from 'node:test'
import assert from 'node:assert/strict'
import { layoutGraph, relationsOf, tierForZoom } from '../src/shared/layout.js'

const nodes = [
  { id: 'p', kind: 'project', parentId: null, name: '项目' },
  { id: 'a', kind: 'phase', parentId: 'p', name: 'A' },
  { id: 'b', kind: 'phase', parentId: 'p', name: 'B' },
  { id: 'a1', kind: 'feature', parentId: 'a', name: 'A1' },
  { id: 'b1', kind: 'feature', parentId: 'b', name: 'B1' },
]
const edges = [{ id: 'e1', from: 'a1', to: 'b1', type: 'depends' }]
const heights = Object.fromEntries(nodes.map(n => [n.id, 136]))

test('layout puts root left and children in next column', () => {
  const { positions, bounds } = layoutGraph({ nodes, edges, cardHeights: heights })
  assert.equal(positions.get('p').x, 0)
  assert.equal(positions.get('a').x, 352)
  assert.equal(positions.get('a1').x, 704)
  assert.ok(bounds.w > 0 && bounds.h > 0)
})

test('parent is vertically centered over children', () => {
  const { positions } = layoutGraph({ nodes, edges, cardHeights: heights })
  const childCenter = (positions.get('a').y + positions.get('b').y + 136) / 2
  assert.ok(Math.abs((positions.get('p').y + 68) - childCenter) < 1)
})

test('relationsOf marks only depends edges (selected node absent from map)', () => {
  const rel = relationsOf('a1', { nodes, edges })
  assert.equal(rel.has('a1'), false)
  assert.equal(rel.get('a'), 'up')
  assert.equal(rel.get('b1'), 'down')
  assert.equal(rel.get('p'), 'dim')
})

test('zoom tiers', () => {
  assert.equal(tierForZoom(0.8), 'large')
  assert.equal(tierForZoom(0.6), 'medium')
  assert.equal(tierForZoom(0.4), 'small')
})
```

- [ ] **Step 2: 跑到失败** → FAIL（`../src/shared/layout.js` 不存在）
- [ ] **Step 3: 实现 layout.js**

```js
// orchestrator/src/shared/layout.js
/** 画布纯布局：列=深度，父节点垂直居中于子树；返回绝对坐标。 */
const X_STEP = 352 // 268 + 84
const Y_GAP = 26

export function layoutGraph({ nodes, edges, cardHeights }) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const childrenOf = new Map(nodes.map(node => [node.id, []]))
  const roots = []
  for (const node of nodes) {
    if (node.parentId === null || node.parentId === undefined) roots.push(node)
    else childrenOf.get(node.parentId)?.push(node)
  }
  const heightOf = node => cardHeights?.[node.id] ?? (childrenOf.get(node.id).length > 0 ? 124 : 136)
  const positions = new Map()
  const columns = new Map()

  const place = (node, depth, top) => {
    const height = heightOf(node)
    const children = childrenOf.get(node.id).filter(child => !node.collapsed)
    if (children.length === 0) {
      positions.set(node.id, { x: depth * X_STEP, y: top, w: 268, h: height })
      if (!columns.has(depth)) columns.set(depth, [])
      columns.get(depth).push(node.id)
      return height
    }
    let cursor = top
    let first = null
    let last = null
    for (const child of children) {
      const childHeight = place(child, depth + 1, cursor)
      if (first === null) first = positions.get(child.id).y
      last = positions.get(child.id).y + heightOf(child)
      cursor += childHeight + Y_GAP
    }
    const span = cursor - Y_GAP - top
    const subtreeHeight = Math.max(height, span)
    const center = (first + last) / 2
    const y = Math.max(top, center - height / 2)
    positions.set(node.id, { x: depth * X_STEP, y, w: 268, h: height })
    if (!columns.has(depth)) columns.set(depth, [])
    columns.get(depth).push(node.id)
    return subtreeHeight
  }

  let cursor = 0
  for (const root of roots) cursor += place(root, 0, cursor) + Y_GAP
  const bounds = { w: 0, h: 0 }
  for (const position of positions.values()) {
    bounds.w = Math.max(bounds.w, position.x + position.w)
    bounds.h = Math.max(bounds.h, position.y + position.h)
  }
  return { positions, bounds, columns: [...columns.entries()].sort((a, b) => a[0] - b[0]).map(([, ids]) => ids) }
}

/** 选中节点的关系：直接父级/入边 depends → up；直接子级/出边 depends → down；同父 → sib；其余 dim。 */
export function relationsOf(selectedId, { nodes, edges }) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const selected = byId.get(selectedId)
  const result = new Map()
  if (selected === undefined) return result
  const parentId = selected.parentId ?? null
  const children = new Set(nodes.filter(node => node.parentId === selectedId).map(node => node.id))
  const incoming = new Set(edges.filter(edge => edge.to === selectedId && edge.type === 'depends').map(edge => edge.from))
  const outgoing = new Set(edges.filter(edge => edge.from === selectedId && edge.type === 'depends').map(edge => edge.to))
  for (const node of nodes) {
    if (node.id === selectedId) continue
    if (node.id === parentId || incoming.has(node.id)) { result.set(node.id, 'up'); continue }
    if (children.has(node.id) || outgoing.has(node.id)) { result.set(node.id, 'down'); continue }
    if (parentId !== null && node.parentId === parentId) { result.set(node.id, 'sib'); continue }
    result.set(node.id, 'dim')
  }
  return result
}

export function tierForZoom(zoom) {
  if (zoom >= 0.75) return 'large'
  if (zoom >= 0.5) return 'medium'
  return 'small'
}
```

- [ ] **Step 4: 跑到通过** → `# pass 4`
- [ ] **Step 5: 手动比对 v0.4 原型**（用户）：200 节点首屏/平移/选中关系/胶囊/动作行不被裁。
- [ ] **Step 6: Commit** `feat(orchestrator): render prototype canvas inside overlay stage`

---

### Task 7: 交互、详情 tab、DX/AX 与 i18n

**Files:**
- Modify: `orchestrator/client.js`
- Create: `orchestrator/src/shared/ax.js`
- Create: `orchestrator/test/ax-contract.test.js`

**Interfaces:**
- 交互（照原型 §11.7）：点击选中/空白取消；双击/动作行「对话」→ `select` + 面板；「详情」→ 面板切 `detail` tab；胶囊折叠；滚轮缩放（光标锚点）/空格或中键平移/`+ - 0 F`/`O`/`?`/`Esc`；输入框内不触发画布快捷键。
- 详情 tab：节点名/kind/status/executor/验收/写范围/依赖/最近 attempt 摘要（P1 只读）；`data-approval="placeholder"` 区块（P2 接审批）。
- DX：`window.orchestratorUI = {version:'0.4.0', openOverlay(), closeOverlay(), getSurface(), select(id), state(), getPanel(), theme(mode), measure()}`；`data-surface="shell.overlay"`。
- AX：画布 `role="tree"`、节点 `role="treeitem"`、`aria-level`、容器 `aria-expanded`、roving tabindex；边容器 `aria-hidden` + 节点 `.rel-text` 替代文本；`aria-live="polite"` announcer；面板 `role="region"`、tabs `role="tab"`/`aria-selected`、FAB 焦点管理。
- i18n：`ctx.locale.register(NS,{zh,en})`，所有 UI 文案走 `t()`；`O`/`?` 等帮助文案进字典。

- [ ] **Step 1: 写失败测试**

```js
// orchestrator/test/ax-contract.test.js
import test from 'node:test'
import assert from 'node:assert/strict'
import { nextFocusId, ariaForNode, annotationFor } from '../src/shared/ax.js'

const order = ['p', 'a', 'b', 'a1']

test('roving focus follows tree order and wraps', () => {
  assert.equal(nextFocusId('a', 'ArrowDown', order), 'b')
  assert.equal(nextFocusId('a1', 'ArrowDown', order), 'p')
  assert.equal(nextFocusId('p', 'ArrowUp', order), 'a1')
  assert.equal(nextFocusId('a', 'Home', order), 'p')
  assert.equal(nextFocusId('a', 'End', order), 'a1')
  assert.equal(nextFocusId('missing', 'ArrowDown', order), 'p')
})

test('ariaForNode carries level, expanded and selection', () => {
  const node = { id: 'a', kind: 'phase', collapsed: false, children: ['a1'] }
  assert.deepEqual(ariaForNode(node, false), {
    role: 'treeitem', tabindex: -1, 'aria-level': 2, 'aria-expanded': true, 'aria-selected': false,
  })
  assert.equal(ariaForNode({ id: 'l', kind: 'feature', collapsed: false }, true)['aria-expanded'], undefined)
  assert.equal(ariaForNode({ id: 'l', kind: 'feature' }, true)['aria-selected'], true)
})

test('annotationFor gives an edge alternative text', () => {
  assert.match(annotationFor({ id: 'a1' }, [{ from: 'a1', to: 'b1', type: 'depends' }]), /下游/)
  assert.match(annotationFor({ id: 'b1' }, [{ from: 'a1', to: 'b1', type: 'depends' }]), /上游/)
  assert.equal(annotationFor({ id: 'x' }, []), '无依赖')
})
```

- [ ] **Step 2: 跑到失败** → FAIL
- [ ] **Step 3: 实现 `src/shared/ax.js`**

```js
// orchestrator/src/shared/ax.js
/** 无 DOM 依赖的 AX 纯函数（client.js 内联同款；测试跑这份）。 */
export function nextFocusId(currentId, key, order) {
  if (order.length === 0) return undefined
  if (key === 'Home') return order[0]
  if (key === 'End') return order[order.length - 1]
  const index = order.indexOf(currentId)
  if (index === -1) return order[0]
  if (key === 'ArrowDown') return order[(index + 1) % order.length]
  if (key === 'ArrowUp') return order[(index - 1 + order.length) % order.length]
  return currentId
}

export function ariaForNode(node, selected, level = 2) {
  const expanded = Array.isArray(node.children) && node.children.length > 0 ? node.collapsed !== true : undefined
  return {
    role: 'treeitem',
    tabindex: selected === true ? 0 : -1,
    'aria-level': level,
    ...(expanded === undefined ? {} : { 'aria-expanded': expanded }),
    'aria-selected': selected === true,
  }
}

export function annotationFor(node, edges) {
  const depends = edges.filter(edge => edge.type === 'depends')
  if (depends.some(edge => edge.from === node.id)) return '有下游依赖'
  if (depends.some(edge => edge.to === node.id)) return '有上游依赖'
  return '无依赖'
}
```

- [ ] **Step 3b: 实现 client 交互/详情 tab/DX/AX/i18n**（选中/空白取消/双击开面板/详情 tab/折叠/缩放平移/`O`/`Esc`/`window.orchestratorUI` 0.4.0/roving tabindex/`aria-live` announcer/`ctx.locale.register`）
- [ ] **Step 4: 跑到通过** → `# pass 3`
- [ ] **Step 5: 手动验收（用户）**：选中/关系/折叠/详情 tab/键盘/窄窗/暗色/`O`/`Esc` 级联。
- [ ] **Step 6: Commit** `feat(orchestrator): add canvas interactions, detail tab and a11y`

---

### Task 8: 验收、清理 P0/U5 spike、安装与文档

**Files:**
- Delete: `orchestrator/spike/`、P0 的 `__orchP0/__orchU5` 调试与 `conversation.view` 画布代码（若仍在）
- Modify: `orchestrator/index.js`、`orchestrator/client.js`
- Create: `orchestrator/README.md`、`orchestrator/DETAIL.md`
- Create: `docs/superpowers/plans/2026-11-18-orchestrator-p1-acceptance.md`

**Interfaces:**
- 产出可 `dsh plugin --profile desktop add link:<abs>` 安装的 P1 版本；`npm test` 全绿；README/DETAIL 完整；无 conversation.view/右栏 E/composer chain 残留。

- [ ] **Step 1: 清理**：删 `spike/`、删 `orch_p0_probe` 工具与 `/orchestrator-p0/*` dev 路由、删 `__orchP0`/`__orchU5` 调试入口；把创建会话切到正式 `POST /api/orchestrator/session/open`。
- [ ] **Step 2: 全量测试**：`cd orchestrator && npm test` 全绿；`node --check index.js client.js`。
- [ ] **Step 3: 写验收清单**（spec §15.2 P1 验收 + §11 v0.4 冻结点）：12 项视觉、`data-*` 三轴、200 节点、胶囊/动作行不裁、原生 Chat 面板/收起/FAB/详情 tab、DX/AX、暗色、窄窗。
- [ ] **Step 4: 安装冒烟**：`dsh plugin --profile desktop add link:/Users/.../orchestrator` → 用户重启/刷新 → 左栏「编排台」→ 画布 → 选节点 → 面板原生 Chat → 发消息 → 收起/展开。
- [ ] **Step 5: Commit** `feat(orchestrator): ship P1 overlay canvas and native chat panel`

---

## Self-Review（写完后自查）

- **Spec 覆盖（v0.4.0）**：§15.2 P1 四块（domain/store/graph、画布骨架、悬浮面板原生 Chat、DX/AX/i18n）各有 task；§11 v0.4 冻结点由 Task 6/7 覆盖；U5 入口/覆盖层/面板/FAB/详情 tab 由 Task 5/7 覆盖；P0 P1 输入清单：sandbox pin→Task 4、capacity 分组→Task 4、通道→Task 3、性能/契约→Task 6、4 处原型偏差→Task 6、DX/AX→Task 7、原型 v0.4 截图→Task 8 验收。
- **不在 P1**：`orch_plan`/V1–V21/审批真实内容（P2）、调度器/attempt/证据（P3）、影响传播（P4）、重载恢复/端到端（P5）、P6 打磨。
- **类型一致性**：`NODE_SCHEMA` 输出字段与 Task 2/3/6 使用一致（`chatSessionId/chatParentSessionId`）；`layoutGraph` 输入 `cardHeights` 由 client 测量后传入；`reducePanel` 状态字段与 client 面板/FAB/详情共用；`ax` 函数与 Task 6 的 DOM 契约一致。
- **已删除**：conversation.view 画布、`conversation.composer` chain 接管、右栏 `sidebar.right.pane.tab` 节点对话、E 方案；不要在实现中复活。
- **已知边界**：overlay 与窄窗抽屉/dockkit 浮层的 z-index、多实例内存/焦点（U5 未逐项取证）列入 Task 8 验收观察；P1 单面板，不做多面板。
