import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPlanDraftPrompt } from '../src/host/plan-prompt.js'

const project = { id: 'proj-abc', name: '速记增强', cwd: '/tmp/workspace' }

test('plan prompt：内联计划 schema 速查，不要求阅读插件源码', () => {
  const prompt = buildPlanDraftPrompt(project, '加搜索与标签过滤')
  // schema 关键约束都必须在 prompt 里，规划代理才不用逆向 validator。
  for (const needle of [
    '唯一',
    'kind ∈ project | phase | task | review | gate | human',
    'task.cat ∈ spec | decision | contract | api | page | component | migration | integration | test | doc | bugfix',
    '必须**有 scope',
    'readOnly:true',
    'from 依赖 to',
    'consumes',
    '至少 1 条 acceptance',
    '不要**去读插件自身源码',
  ]) {
    assert.ok(prompt.includes(needle), `缺少 schema 提示：${needle}`)
  }
  assert.ok(prompt.includes(project.cwd), '必须带项目工作区')
  assert.ok(prompt.includes(project.id), '必须带 projectId')
})

test('plan prompt：需求作为数据块隔离且截断，禁止自行批准/实现', () => {
  const long = 'x'.repeat(5000)
  const prompt = buildPlanDraftPrompt(project, long)
  const body = prompt.split('<<<REQUIREMENT\n')[1].split('\nREQUIREMENT>>>')[0]
  assert.equal(body.length, 4000, '需求应截断到 4000 字符')
  assert.ok(prompt.includes('不要自行批准计划'))
  assert.ok(prompt.includes('不要写实现代码'))
  assert.ok(prompt.includes('mode=merge'))
})

test('plan prompt：缺失 project 字段时降级而不抛错', () => {
  const prompt = buildPlanDraftPrompt({}, '需求')
  assert.ok(prompt.includes('projectId：'))
  assert.ok(prompt.includes('工作区：'))
  const empty = buildPlanDraftPrompt(null, null)
  assert.ok(empty.includes('REQUIREMENT>>>'), '空需求也要有闭合数据块')
})
