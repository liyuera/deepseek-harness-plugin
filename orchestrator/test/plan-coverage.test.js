import test from 'node:test'
import assert from 'node:assert/strict'
import { validatePlan } from '../src/host/domain.js'

const project = { id: 'p1', name: '会员中心', cwd: '/tmp/demo', settings: {} }

const plan = (overrides = {}) => ({
  mode: 'merge',
  nodes: [
    { id: 'root', parent: null, kind: 'project', title: '会员中心' },
    { id: 'p-core', parent: 'root', kind: 'phase', title: '核心' },
    {
      id: 't-api', parent: 'p-core', kind: 'task', cat: 'api', title: '资料接口',
      acceptance: ['node --test 通过'], scope: ['src/a.js'], requirementIds: ['R1'],
    },
  ],
  edges: [],
  requirements: [{ requirementId: 'R1', statement: '可查询资料', priority: 'must', acceptance: ['字段一致'] }],
  ...overrides,
})

const codes = (result) => result.errors.map((error) => error.code)
const warnCodes = (result) => result.warnings.map((warning) => warning.code)

test('V22：声明 requirements 且覆盖正确时通过', () => {
  const result = validatePlan({ project, input: plan() })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.deepEqual(codes(result), [])
})

test('V22：叶子缺 requirementIds 报 missing-requirement', () => {
  const input = plan()
  input.nodes[2].requirementIds = []
  const result = validatePlan({ project, input })
  assert.equal(result.ok, false)
  assert.ok(codes(result).includes('missing-requirement'))
  assert.equal(result.errors.find((error) => error.code === 'missing-requirement').rule, 'V22')
})

test('V22：需求没有被任何叶子覆盖报 uncovered-requirement', () => {
  const input = plan()
  input.requirements.push({ requirementId: 'R2', statement: '支持标签' })
  const result = validatePlan({ project, input })
  assert.equal(result.ok, false)
  assert.ok(codes(result).includes('uncovered-requirement'))
})

test('V22：引用未登记需求报 unknown-requirement', () => {
  const input = plan()
  input.nodes[2].requirementIds = ['R9']
  const result = validatePlan({ project, input })
  assert.equal(result.ok, false)
  assert.ok(codes(result).includes('unknown-requirement'))
  assert.ok(codes(result).includes('uncovered-requirement'))
})

test('V22：已有 requirements 表里的 id 可被引用（修订模式不误报）', () => {
  const input = plan()
  input.requirements = [{ requirementId: 'R2', statement: '增量需求' }]
  input.nodes[2].requirementIds = ['R1', 'R2']
  const result = validatePlan({ project, input, existingRequirements: [{ requirementId: 'R1' }] })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
})

test('V22：不登记 requirements 的旧链路不启用覆盖硬校验', () => {
  const input = plan()
  delete input.requirements
  delete input.nodes[2].requirementIds
  const result = validatePlan({ project, input })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
})

test('V22：需求项自身缺 id / 重复登记报错', () => {
  const missing = plan()
  missing.requirements = [{ statement: '没有 id' }]
  assert.ok(codes(validatePlan({ project, input: missing })).includes('missing-requirement-id'))

  const duplicate = plan()
  duplicate.requirements.push({ requirementId: 'R1', statement: '重复' })
  assert.ok(codes(validatePlan({ project, input: duplicate })).includes('duplicate-requirement-id'))
})

test('V23/V24：语义前缀与写范围冲突只告警，不阻塞', () => {
  const input = plan()
  input.nodes.push({
    id: 'task-search-ui', parent: 'p-core', kind: 'task', cat: 'page', title: '搜索页',
    acceptance: ['能搜索'], scope: ['src/a.js'], requirementIds: ['R1'],
  })
  const result = validatePlan({ project, input })
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.ok(warnCodes(result).includes('unstable-id'), '新 id 不符合语义前缀应告警')
  assert.ok(warnCodes(result).includes('scope-duplicate'), '同一路径被两个任务写入应告警')
})

test('V25：acceptance 写了可执行命令但 checks 为空 → missing-checks 告警（不阻塞）', () => {
  const withoutChecks = validatePlan({ project, input: plan() })
  assert.equal(withoutChecks.ok, true, '告警不阻塞提交')
  assert.ok(warnCodes(withoutChecks).includes('missing-checks'))
  const warning = withoutChecks.warnings.find((item) => item.code === 'missing-checks')
  assert.equal(warning.rule, 'V25')
  assert.equal(warning.details.nodeId, 't-api')

  // 把同一条命令登记成 checks 后，告警消失。
  const input = plan()
  input.nodes[2].checks = [{ id: 'api-tests', type: 'cmd', cmd: 'node --test', expectExit: 0 }]
  const withChecks = validatePlan({ project, input })
  assert.equal(withChecks.ok, true)
  assert.equal(warnCodes(withChecks).includes('missing-checks'), false)

  // 纯人话验收（无命令）不告警。
  const prose = plan()
  prose.nodes[2].acceptance = ['接口返回字段与契约一致']
  assert.equal(warnCodes(validatePlan({ project, input: prose })).includes('missing-checks'), false)
})
