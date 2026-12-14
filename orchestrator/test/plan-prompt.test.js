import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPlanApprovalPrompt, buildPlanDraftPrompt, partitionApprovalChunks } from '../src/host/plan-prompt.js'

const project = { id: 'proj-abc', name: '速记增强', cwd: '/tmp/workspace' }

test('plan prompt：内联 schema 速查，不要求阅读插件源码，且不出现内部 schema 版本号', () => {
  const prompt = buildPlanDraftPrompt(project, '加搜索与标签过滤')
  // schema 关键约束都必须在 prompt 里，规划代理才不用逆向 validator。
  for (const needle of [
    '**唯一**根节点',
    'kind ∈ project | phase | task | review | gate | human',
    'task.cat ∈ spec | decision | contract | api | page | component | migration | integration | test | doc | bugfix',
    '**必须**有 scope',
    'readOnly:true',
    'from 依赖 to',
    'consumes',
    '至少 1 条 acceptance',
    'requirementIds',
    '不要读 Lattice 插件源码',
    '复用既有根 id 与既有任务 id',
  ]) {
    assert.ok(prompt.includes(needle), `缺少 schema 提示：${needle}`)
  }
  assert.equal(prompt.includes('v0.5'), false, '对规划代理来说内部 schema 版本号是噪音，不应出现')
  assert.ok(prompt.includes(project.cwd), '必须带项目工作区')
  assert.ok(prompt.includes(project.id), '必须带 projectId')
})

test('plan prompt：拆分算法（需求条目 → 交付面 → 覆盖矩阵 → 稳定 id → 自检）全部内联', () => {
  const prompt = buildPlanDraftPrompt(project, '加搜索与标签过滤')
  for (const needle of [
    '3.1 需求条目化',
    '3.2 交付面枚举',
    '3.3 覆盖矩阵',
    '任务数 = 合并后格子数 M',
    '3.4 固定阶段',
    'p-contract',
    'p-core',
    'p-ui',
    'p-test',
    'p-integration',
    '3.5 稳定 ID',
    't-<主 scope 文件名 slug>',
    '3.8 两可时的默认',
    '3.9 提交前自检',
    '只改 errors[].rule 指出的字段',
  ]) {
    assert.ok(prompt.includes(needle), `缺少拆分规则：${needle}`)
  }
})

test('plan prompt：规模上限来自注入（项目 settings / 选项优先），并声明上限不是目标', () => {
  const defaulted = buildPlanDraftPrompt(project, '需求')
  assert.ok(defaulted.includes('节点数 ≤ 200'), '缺省应回落到 200')
  assert.ok(defaulted.includes('深度 ≤ 6'), '缺省应回落到 6')

  const fromSettings = buildPlanDraftPrompt({ ...project, settings: { maxPlanNodes: 43, maxPlanDepth: 4 } }, '需求')
  assert.ok(fromSettings.includes('节点数 ≤ 43'), '项目 settings.maxPlanNodes 必须注入')
  assert.ok(fromSettings.includes('深度 ≤ 4'), '项目 settings.maxPlanDepth 必须注入')

  const fromOptions = buildPlanDraftPrompt(project, '需求', { maxPlanNodes: 30, maxPlanDepth: 3 })
  assert.ok(fromOptions.includes('节点数 ≤ 30'), '显式选项优先')
  assert.ok(fromOptions.includes('深度 ≤ 3'), '显式选项优先')

  for (const prompt of [defaulted, fromSettings, fromOptions]) {
    assert.ok(prompt.includes('上限不是目标'), '必须说明上限是防爆阈值而非目标')
    assert.ok(prompt.includes('10–40'), '必须给出正常计划规模区间')
    assert.equal(prompt.includes('v0.5'), false)
  }
})

test('plan prompt：需求作为数据块隔离且截断，禁止自行批准/实现', () => {
  const long = 'x'.repeat(5000)
  const prompt = buildPlanDraftPrompt(project, long)
  const body = prompt.split('<<<REQUIREMENT\n')[1].split('\nREQUIREMENT>>>')[0]
  assert.equal(body.length, 4000, '需求应截断到 4000 字符')
  assert.ok(prompt.includes('禁止自行批准计划'))
  assert.ok(prompt.includes('禁止写实现代码'))
  assert.ok(prompt.includes('mode: "merge"'))
})

test('plan prompt：注入 scan/existingPlan/指纹/brief 时全部渲染；缺省时降级为 orch_scan', () => {
  const injected = buildPlanDraftPrompt(project, '需求', {
    scan: { packageName: 'notes', dirs: ['src', 'test'] },
    existingPlan: { planVersion: 2, nodes: [{ id: 't-search-api', kind: 'task' }] },
    revision: true,
    requirementHash: 'abc123def456',
    repoFingerprint: 'ff00ee11dd22',
  })
  for (const needle of [
    '<<<SCAN',
    '"packageName": "notes"',
    'SCAN>>>',
    '<<<EXISTING',
    't-search-api',
    'EXISTING>>>',
    '需求指纹：abc123def456',
    '工作区指纹：ff00ee11dd22',
  ]) {
    assert.ok(injected.includes(needle), `缺少注入内容：${needle}`)
  }

  const bare = buildPlanDraftPrompt(project, '需求')
  assert.equal(bare.includes('<<<SCAN'), false, '未注入画像时不应有空的 SCAN 块')
  assert.equal(bare.includes('<<<EXISTING'), false, '非修订模式不应有空的 EXISTING 块')
  assert.ok(bare.includes('orch_scan'), '缺省时应指向 orch_scan')

  const withBrief = buildPlanDraftPrompt({ ...project, brief: '提高检索效率' }, '需求')
  assert.ok(withBrief.includes('项目简述：提高检索效率'))
})

test('plan prompt：同输入（画像/指纹/现有计划）渲染字节级一致，可复现', () => {
  const options = {
    scan: { packageName: 'notes', dirs: ['src'], testFiles: ['test/a.test.js'] },
    existingPlan: { planVersion: 2, rootId: 'root', nodes: [{ id: 't-search-api', kind: 'task' }] },
    revision: true,
    requirementHash: 'abc123def456',
    repoFingerprint: 'ff00ee11dd22',
  }
  const first = buildPlanDraftPrompt(project, '加搜索', options)
  const second = buildPlanDraftPrompt(project, '加搜索', { ...options })
  assert.equal(first, second)
  const changed = buildPlanDraftPrompt(project, '加搜索', { ...options, requirementHash: '999999999999' })
  assert.notEqual(changed, first, '指纹变化必须反映在 prompt 里')
})

test('plan prompt：缺失 project 字段时降级而不抛错', () => {
  const prompt = buildPlanDraftPrompt({}, '需求')
  assert.ok(prompt.includes('projectId：'))
  assert.ok(prompt.includes('工作区：'))
  const empty = buildPlanDraftPrompt(null, null)
  assert.ok(empty.includes('REQUIREMENT>>>'), '空需求也要有闭合数据块')
  assert.ok(empty.includes('节点数 ≤ 200'), '空 project 也要回落到默认上限')
})

test('buildPlanApprovalPrompt：包含审批关注点、计划摘要数据块与 JSON 输出要求', () => {
  const { text } = buildPlanApprovalPrompt({
    project: { id: 'p1', name: '演示', cwd: '/tmp/p1', brief: '做一个功能' },
    summary: { planVersion: 2, nodeCount: 3, planNodeCount: 3, checks: [{ name: 'c', command: 'node -e ""' }], scopeUnion: ['src/a.js'], firstWave: [{ id: 't1', title: '任务' }], risks: ['宽范围'] },
    nodes: [{ id: 't1', kind: 'task', name: '任务', scope: ['src/a.js'], acceptance: ['ok'] }],
  })
  for (const needle of ['计划审批员', '需求覆盖', '写范围', '验收', '风险', '"approved"', 'JSON']) {
    assert.ok(text.includes(needle), `缺少提示：${needle}`)
  }
  assert.ok(text.includes('"checksCoverage"'), '计划摘要应作为数据块')
  assert.equal(text.includes('v0.5'), false, '审批提示词也不应出现内部 schema 版本号')
  assert.ok(text.includes('演示'))
})

test('buildPlanApprovalPrompt：缺字段/空计划时降级不抛错', () => {
  const { text } = buildPlanApprovalPrompt({ project: null, summary: null, nodes: null })
  assert.ok(text.includes('计划审批员') && text.includes('只回答这 3 个问题'), '降级时仍要是可回答的判断题')
  assert.ok(text.includes('-BEGIN'))
  assert.ok(text.includes('-END'))
})

test('plan prompt：必须教规划代理写 checks（引擎执行的验收），而不只是 acceptance 文案', () => {
  const prompt = buildPlanDraftPrompt(project, '加搜索与标签过滤')
  for (const needle of [
    'checks 才是引擎执行的验收',
    '每个写盘叶子至少 1 条 checks',
    'expectExit',
    'type:"glob"',
    'acceptance 里出现的命令必须同时登记成 checks',
    'acceptance 里的命令都已登记为 checks',
    '验收优先可复现',
    'missing-checks',
  ]) {
    assert.ok(prompt.includes(needle), `规划 prompt 缺 checks 指引：${needle}`)
  }
})

test('审批 prompt：给审批员每节点 checks 数与全计划覆盖，才能判断「有没有机器验收」', () => {
  const { text } = buildPlanApprovalPrompt({
    project,
    summary: { planVersion: 2, nodeCount: 3, checks: [], safeguards: { leaves: 3, leavesWithChecks: 0, leafChecks: 0 } },
    nodes: [
      { id: 't-a', kind: 'task', name: 'A', scope: ['src/a.js'], acceptance: ['ok'], checks: [] },
      { id: 't-b', kind: 'task', name: 'B', scope: ['src/b.js'], acceptance: ['ok'], checks: [{ id: 'c1', type: 'cmd', cmd: 'node --test' }] },
    ],
  })
  assert.ok(text.includes('机器验收'), '审批要点缺「机器验收」')
  assert.ok(text.includes('checksCoverage'), '数据块缺 checks 覆盖统计')
  // 节点表是紧凑行：[id, 标题, 写盘路径数, checks 数, 首条验收]
  assert.match(text, /\["t-a","A",1,0,/, 't-a 的 checks 数必须是 0')
  assert.match(text, /\["t-b","B",1,1,/, 't-b 的 checks 数必须是 1')
  assert.ok(text.includes('缺 checks：t-a'), '缺 checks 的叶子要直接点名')
})

test('审批 prompt：限时判断题——禁止穷举并压到一屏内，避免 180s 推理超时', () => {
  const nodes = Array.from({ length: 150 }, (_, index) => ({
    id: `t-${String(index)}`,
    kind: 'task',
    parentId: 'root',
    name: `任务 ${String(index)} ${'x'.repeat(80)}`,
    scope: ['src/a.js'],
    checks: [{ id: 'c1', type: 'cmd', cmd: 'node --test' }],
    acceptance: ['y'.repeat(300)],
  }))
  const { text } = buildPlanApprovalPrompt({
    project,
    summary: { planVersion: 1, nodeCount: 151, leafCount: 150, firstWave: [], tokenEstimate: 9, attemptsEstimate: 9 },
    nodes,
  })
  for (const needle of ['禁止穷举', '不要罗列计划里「没有」的东西', '只回答这 3 个问题', '60 秒', '直接采信']) {
    assert.ok(text.includes(needle), `审批 prompt 缺限时/反穷举约束：${needle}`)
  }
  assert.ok(text.length <= 14000, `审批 prompt 必须有字节预算（实际 ${String(text.length)}）`)
  assert.ok(text.includes('只列前'), '节点表被截断时必须说明，否则审批员会以为计划只有这么多节点')
})

test('分片判定：<=24 不分片；30 个叶子切 2 片；顺序稳定', () => {
  const makeNodes = (count) => [
    { id: 'root', kind: 'project', parentId: null, name: '项目', order: 0 },
    ...Array.from({ length: count }, (_, index) => ({
      id: 't-' + String(index + 1).padStart(2, '0'),
      kind: 'task',
      parentId: 'root',
      name: '任务 ' + String(index + 1),
      order: index + 1,
      acceptance: ['ok'],
      scope: ['src/a.js'],
    })),
  ]
  const small = partitionApprovalChunks(makeNodes(24))
  assert.equal(small.needsSplit, false)
  assert.deepEqual(small.chunks, [])
  assert.equal(small.leafCount, 24)

  const large = partitionApprovalChunks(makeNodes(30))
  assert.equal(large.needsSplit, true)
  assert.equal(large.leafCount, 30)
  assert.equal(large.chunks.length, 2)
  assert.deepEqual(large.chunks.map((chunk) => chunk.index), [1, 2])
  assert.deepEqual(large.chunks.map((chunk) => chunk.total), [2, 2])
  assert.equal(large.chunks[0].nodes.length + large.chunks[1].nodes.length, 30)
  const ids = large.chunks.flatMap((chunk) => chunk.nodeIds)
  assert.deepEqual(ids, [...ids].sort())
})

test('审批 prompt 模式：chunk/lead/final 各自带分片、汇总、终审约束', () => {
  const nodes = [
    { id: 't-1', kind: 'task', parentId: 'root', name: 'A', scope: ['src/a.js'], acceptance: ['ok'], order: 1 },
    { id: 't-2', kind: 'task', parentId: 'root', name: 'B', scope: ['src/b.js'], acceptance: ['ok'], order: 2 },
  ]
  const summary = { planVersion: 1, nodeCount: 3, leafCount: 2, firstWave: [], checksCoverage: { leaves: 2, leavesWithChecks: 2, leafChecks: 2, missing: [] } }
  const chunk = buildPlanApprovalPrompt({ project, summary, nodes: [nodes[0]], mode: 'chunk', chunk: { index: 1, total: 2 } }).text
  assert.ok(chunk.includes('分片 1/2'))
  assert.ok(chunk.includes('只审下面这一片'))
  assert.ok(chunk.includes('"chunk":{"index":1,"total":2}'))

  const lead = buildPlanApprovalPrompt({ project, summary, nodes, mode: 'lead', chunks: [{ index: 1, total: 2, approved: true, reason: 'ok', nodeIds: ['t-1'] }] }).text
  assert.ok(lead.includes('汇总'))
  assert.ok(lead.includes('任一分片驳回'))
  assert.ok(lead.includes('"chunks"'))

  const final = buildPlanApprovalPrompt({ project, summary, nodes, mode: 'final', approval: { approved: true, reason: '审批通过' } }).text
  assert.ok(final.includes('独立终审'))
  assert.ok(final.includes('审批节点结论'))
  assert.ok(final.includes('"approval"'))
})
