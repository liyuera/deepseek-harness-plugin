import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canAutoApprove, classifyRisk, evaluatePolicy, POLICY_VERSION, scopesOverlap,
} from '../src/host/engine/policy.js'

const leaf = (over = {}) => ({
  id: 'task-a', projectId: 'p1', parentId: 'phase', kind: 'task', cat: 'api',
  name: '实现接口', intent: 'GET /notes', status: 'ready',
  acceptance: ['返回 200'], scope: ['src/api/notes.js'], readOnly: false,
  checks: [{ id: 'c1', command: 'node --test', kind: 'cmd', expectedExit: 0 }],
  ...over,
})

const tree = (leaves = [leaf()], extra = {}) => ({
  nodes: [
    { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '根' },
    { id: 'phase', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段' },
    ...leaves,
  ],
  edges: [],
  ...extra,
})

test('scopesOverlap：目录前缀/通配相交，不同路径不相交', () => {
  assert.equal(scopesOverlap(['src/api'], ['src/api/notes.js']), true)
  assert.equal(scopesOverlap(['src/*/notes.js'], ['src/api/notes.js']), true)
  assert.equal(scopesOverlap(['src/**'], ['src/api/notes.js']), true)
  assert.equal(scopesOverlap(['src/api'], ['src/web']), false)
  assert.equal(scopesOverlap(['src/a.js'], ['src/ab.js']), false)
})

test('classifyRisk：安全/密钥/部署/迁移标签与等级', () => {
  const security = classifyRisk({ nodes: [leaf({ intent: '刷新 OAuth token 并校验权限' })] })
  assert.equal(security.class, 'high')
  assert.ok(security.tags.includes('security'))

  const secrets = classifyRisk({ nodes: [leaf({ intent: '读取 .env 中的 private key' })] })
  assert.equal(secrets.class, 'critical')

  const deploy = classifyRisk({ nodes: [leaf({ kind: 'deploy', name: '发布' })] })
  assert.equal(deploy.class, 'high')
  assert.ok(deploy.tags.includes('external-side-effect'))

  const migration = classifyRisk({ nodes: [leaf({ kind: 'migration', name: '迁移' })] })
  assert.ok(migration.tags.includes('data-migration'))

  assert.equal(classifyRisk({ nodes: [leaf()] }).class, 'low')
})

test('evaluatePolicy：干净计划自动批准', () => {
  const result = evaluatePolicy({ tree: tree() })
  assert.equal(result.verdict, 'approve')
  assert.equal(result.policy.version, POLICY_VERSION)
  assert.equal(result.policy.rules.length, 11)
  assert.equal(canAutoApprove(result), true)
})

test('P-04 验收缺失/占位 → reject', () => {
  const result = evaluatePolicy({ tree: tree([leaf({ acceptance: [] })]) })
  assert.equal(result.verdict, 'reject')
  assert.ok(result.reasons.some((reason) => reason.startsWith('P-04')))
})

test('P-03 并行写范围重叠 → escalate（不自动批准）', () => {
  const result = evaluatePolicy({
    tree: tree([leaf(), leaf({ id: 'task-b', scope: ['src/api'] })]),
  })
  assert.equal(result.verdict, 'escalate')
  assert.ok(result.reasons.some((reason) => reason.startsWith('P-03')))
  assert.equal(canAutoApprove(result), false)
})

test('P-05 需求无节点 → escalate；有节点则通过', () => {
  const requirements = [{ requirementId: 'req-1', statement: '速记', status: 'active' }]
  const unlinked = evaluatePolicy({ tree: tree(), requirements })
  assert.equal(unlinked.verdict, 'escalate')
  const linked = evaluatePolicy({
    tree: tree([leaf({ requirementIds: ['req-1'] })]),
    requirements,
  })
  assert.equal(linked.verdict, 'approve')
})

test('P-06 预算不足 → reject', () => {
  const result = evaluatePolicy({
    tree: tree([leaf({ estimate: { tokens: 5000 } })]),
    budget: { maxTokens: 1000 },
  })
  assert.equal(result.verdict, 'reject')
  assert.ok(result.reasons.some((reason) => reason.startsWith('P-06')))
})

test('P-07 审批者=作者 → reject', () => {
  const result = evaluatePolicy({
    tree: tree(),
    author: { kind: 'agent', id: 'sess-1' },
    approverId: 'sess-1',
  })
  assert.equal(result.verdict, 'reject')
  assert.ok(result.reasons.some((reason) => reason.startsWith('P-07')))
})

test('审批/容器节点名字含“发布”不升级风险；task 才扫描', () => {
  const result = classifyRisk({
    nodes: [
      { id: 'gate', kind: 'human', name: '发布确认' },
      { id: 'phase', kind: 'phase', name: '发布阶段' },
      leaf(),
    ],
  })
  assert.equal(result.class, 'low')
  assert.deepEqual(result.tags, [])
})

test('高风险节点 → escalate；人工可覆盖', () => {
  const result = evaluatePolicy({ tree: tree([leaf({ intent: '执行数据库迁移与权限变更' })]) })
  assert.equal(result.verdict, 'escalate')
  assert.equal(result.risk.class, 'high')
})

test('空容器/孤儿 → reject（P-02）', () => {
  const nodes = [
    { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '根' },
    { id: 'phase', projectId: 'p1', parentId: 'root', kind: 'phase', name: '阶段' },
    { id: 'empty', projectId: 'p1', parentId: 'root', kind: 'phase', name: '空容器' },
    { id: 'orphan', projectId: 'p1', parentId: 'missing', kind: 'task', name: '孤儿', scope: ['src/x.js'] },
  ]
  const result = evaluatePolicy({ tree: { nodes, edges: [] } })
  assert.equal(result.verdict, 'reject')
  assert.ok(result.reasons.some((reason) => reason.startsWith('P-02')))
})

test('classifyRisk：设计令牌（design token）不算安全风险；同节点同标签不重复', () => {
  const design = classifyRisk({
    nodes: [leaf({ name: '实现设计令牌与共用 UI 组件', intent: '落地 spacing/color design tokens' })],
  })
  assert.deepEqual(design.tags, [])
  assert.equal(design.class, 'low')

  // 真认证令牌仍然命中。
  const auth = classifyRisk({ nodes: [leaf({ name: '实现访问令牌校验' })] })
  assert.ok(auth.tags.includes('security'))

  // 同一节点同一标签只记一条（文本命中 + kind 命中不再重复）。
  const dup = classifyRisk({ nodes: [leaf({ id: 't-init', kind: 'migration', name: '编写数据库迁移' })] })
  const migrationReasons = dup.reasons.filter((item) => item.tag === 'data-migration' && item.nodeId === 't-init')
  assert.equal(migrationReasons.length, 1)
})
