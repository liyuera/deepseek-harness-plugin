import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../src/host/store.js'
import { createAcceptanceService } from '../src/host/acceptance-service.js'
import { createAttemptExecutor } from '../src/host/engine/attempt.js'
import {
  acceptanceDocPathOf,
  acceptanceShotsDirOf,
  buildAcceptanceChecklist,
  buildAcceptanceReviewNode,
  isVisualTask,
  validateAcceptanceReport,
} from '../src/host/engine/acceptance-review.js'
import { completionReady } from '../src/host/engine/quality.js'

const dirs = []
after(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
})

async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), 'orch-acc-review-'))
  dirs.push(dir)
  return dir
}

function fakeDomain() {
  const tables = new Map()
  const table = (name) => {
    if (!tables.has(name)) tables.set(name, new Map())
    const data = tables.get(name)
    const mutate = (apply) => new Promise((resolve) => {
      setTimeout(() => {
        apply()
        resolve()
      }, 0)
    })
    return {
      get: key => data.get(key),
      put: (key, value) => mutate(() => data.set(key, value)),
      delete: key => mutate(() => data.delete(key)),
      entries: () => data.entries(),
      keys: () => data.keys(),
    }
  }
  return { table, _tables: tables }
}

const projectOf = (cwd) => ({
  id: 'p1', name: '演示', cwd, status: 'running', planVersion: 1, approvedPlanVersion: 1, settings: {},
})

async function seeded({ cwd, acceptance = ['登录可用'], cat = 'api', checks = [] }) {
  const store = createStore(fakeDomain())
  await store.openProject(projectOf(cwd))
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', cat, name: '登录', status: 'queued',
    scope: ['src/**'], acceptance, checks, intent: '实现登录',
  })
  return store
}

function executorFor(store, overrides = {}) {
  let attemptSeq = 0
  const turns = []
  const executor = createAttemptExecutor({
    store,
    ensureSession: async () => ({ ok: true, sessionId: 'session-node-1', created: attemptSeq === 0 }),
    sendTurn: async (input) => {
      turns.push(input)
      if (typeof overrides.reply === 'function') return overrides.reply(input)
      return { claim: { status: 'done', summary: '完成', changedFiles: [] }, turnStart: 100, turnEnd: 120 }
    },
    createAttemptId: () => `attempt-${(attemptSeq += 1)}`,
    now: () => 1000,
    ...overrides,
  })
  return { executor, turns }
}

const fileCheck = (path, contains) => ({ id: 'file', type: 'file', path, ...(contains === undefined ? {} : { contains }) })

test('验收核对项：稳定 id、视觉标记、验证方式提示', () => {
  const task = {
    id: 't1', name: '登录页', cat: 'page',
    acceptance: ['登录表单可提交', '错误提示可见'],
  }
  assert.equal(isVisualTask(task), true)
  const checklist = buildAcceptanceChecklist(task)
  assert.equal(checklist.length, 2)
  assert.equal(checklist[0].id, 'acc:t1:0')
  assert.equal(checklist[0].source, 'acceptance')
  assert.equal(checklist[0].visual, true)
  assert.match(checklist[0].verify, /浏览器|截图/)
})

test('验收子节点形状：任务子级 review + 固定文档路径', () => {
  const task = { id: 't1', name: '登录', acceptance: ['登录可用'], lastAttemptId: 'attempt-1' }
  const built = buildAcceptanceReviewNode({
    project: { id: 'p1', name: '演示' }, task, round: 2,
    machine: { attemptId: 'attempt-1', checks: [{ id: 'file', ok: true }], layers: ['attempt'] },
  })
  assert.equal(built.node.id, 'acc:t1:2')
  assert.equal(built.node.parentId, 't1')
  assert.equal(built.node.kind, 'review')
  assert.equal(built.node.acceptanceOf, 't1')
  assert.equal(built.node.acceptanceRound, 2)
  assert.equal(built.node.acceptanceTargetAttemptId, 'attempt-1')
  assert.equal(built.node.acceptanceDocPath, acceptanceDocPathOf('t1', 2))
  // 任务 id 不可信：文档路径必须把 `..` 之类的段消毒掉。
  assert.equal(acceptanceDocPathOf('../evil', 1).includes('/../'), false)
  assert.equal(built.node.scope.includes(built.docPath), true)
})

test('validateAcceptanceReport：核对项覆盖、文档/截图、pass/reject 一致性', async () => {
  const cwd = await workspace()
  const task = { id: 't1', name: '登录', cat: 'page', acceptance: ['登录可用'] }
  const built = buildAcceptanceReviewNode({ project: { id: 'p1', name: '演示' }, task, round: 1 })
  const docPath = built.docPath
  const shotsDir = acceptanceShotsDirOf('t1', 1)
  await mkdir(join(cwd, shotsDir), { recursive: true })
  await writeFile(join(cwd, docPath), `# 验收报告\n\n## 验收结论\n通过\n\n| 核对项 ID | 结果 |\n| --- | --- |\n| acc:t1:0 | 通过 |\n\n![shot](${shotsDir}/check-1.png)\n`, 'utf8')
  await writeFile(join(cwd, shotsDir, 'check-1.png'), Buffer.from('89504e470d0a1a0a', 'hex'))

  const pass = await validateAcceptanceReport({
    review: built.node,
    cwd,
    claim: {
      status: 'done', summary: '通过',
      acceptance: {
        verdict: 'pass',
        checklist: [{ id: 'acc:t1:0', ok: true, note: '页面可提交', evidence: '截图' }],
        issues: [],
        docPath,
        screenshots: [`${shotsDir}/check-1.png`],
      },
    },
  })
  assert.equal(pass.ok, true, pass.message)
  assert.equal(pass.verdict, 'pass')
  assert.equal(pass.screenshots.length, 1)

  const missing = await validateAcceptanceReport({
    review: built.node,
    cwd,
    claim: { status: 'done', summary: 'x', acceptance: { verdict: 'pass', checklist: [], issues: [], docPath, screenshots: [] } },
  })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'acceptance-checklist-incomplete')

  const conflict = await validateAcceptanceReport({
    review: built.node,
    cwd,
    claim: { status: 'done', summary: 'x', acceptance: { verdict: 'pass', checklist: [{ id: 'acc:t1:0', ok: false }], issues: [], docPath, screenshots: [] } },
  })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, 'acceptance-verdict-conflict')

  const rejectNoIssues = await validateAcceptanceReport({
    review: built.node,
    cwd,
    claim: { status: 'done', summary: 'x', acceptance: { verdict: 'reject', checklist: [{ id: 'acc:t1:0', ok: false }], issues: [], docPath, screenshots: [] } },
  })
  assert.equal(rejectNoIssues.ok, false)
  assert.equal(rejectNoIssues.code, 'acceptance-issues-missing')
})

test('引擎闭环：任务 done 后派发验收子节点；通过→任务 passed；打回→stale+反馈→同会话重跑→第 2 轮', async () => {
  const cwd = await workspace()
  await mkdir(join(cwd, 'src'), { recursive: true })
  await writeFile(join(cwd, 'src/login.js'), '// ok\n', 'utf8')
  const store = await seeded({ cwd, checks: [fileCheck('src/login.js', 'ok')] })
  const notices = []
  const acceptanceService = createAcceptanceService({
    store,
    notifications: { notify: async (input) => { notices.push(input) } },
    now: () => 2000,
  })
  let mode = 'task'
  const { executor, turns } = executorFor(store, {
    acceptanceService,
    reply: () => {
      if (mode === 'review-reject' || mode === 'review-pass') {
        const review = store.listNodes('p1').find((node) => node.acceptanceOf === 't1' && node.acceptanceVerdict === null)
        const pass = mode === 'review-pass'
        return {
          claim: {
            status: 'done',
            summary: pass ? '验收完成：1/1 通过' : '验收完成：0/1 通过',
            acceptance: {
              verdict: pass ? 'pass' : 'reject',
              checklist: [{ id: 'acc:t1:0', ok: pass, note: pass ? '实测通过' : '错误提示缺失' }],
              issues: pass ? [] : ['补错误提示并加测试'],
              docPath: review.acceptanceDocPath,
              screenshots: [],
            },
          },
          turnStart: 100,
          turnEnd: 120,
        }
      }
      return { claim: { status: 'done', summary: '完成', changedFiles: [] }, turnStart: 100, turnEnd: 120 }
    },
  })

  // 第一层：任务
  const first = await executor.run({ project: store.getProject('p1'), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(first.ok, true, first.message)
  let task = store.getNode('p1', 't1')
  assert.equal(task.status, 'done')
  assert.equal(task.acceptanceStatus, 'pending')
  const review1 = store.listNodes('p1').find((node) => node.acceptanceOf === 't1')
  assert.equal(review1.acceptanceRound, 1)
  assert.equal(review1.status, 'ready')
  assert.equal(store.getNode('p1', 't1').acceptanceReviewId, review1.id)

  // 第二层：验收子节点（测试里先把评审员会写的文档落盘）
  const docPath = review1.acceptanceDocPath
  await mkdir(join(cwd, docPath.slice(0, docPath.lastIndexOf('/'))), { recursive: true })
  await writeFile(join(cwd, docPath), `# 验收报告 · 登录 · 第 1 轮\n\n- 项目：演示\n- 任务：t1 / 登录\n- 轮次：1\n- 被验收 attempt：attempt-1\n\n## 验收结论\n\n不通过：错误提示缺失，提交失败时用户看不到原因。\n\n## 核对项\n\n| 核对项 ID | 核对项 | 验证方式 | 结果 | 证据 |\n| --- | --- | --- | --- | --- |\n| acc:t1:0 | 登录可用 | 实际打开页面提交 | 不通过 | 控制台报错但页面无提示 |\n\n## 机器验收复核\n\n节点 checks：file=pass。\n\n## 不通过项与修复建议\n\n1. 提交失败时展示错误提示。\n2. 补一条覆盖错误态的测试。\n`, 'utf8')
  await store.transition('p1', review1.id, { to: 'queued', event: 'dispatch', expectedStatus: 'ready' })
  mode = 'review-reject'
  const reviewRun = await executor.run({ project: store.getProject('p1'), nodeId: review1.id, driverSessionId: 'driver-1' })
  mode = 'task'
  assert.equal(reviewRun.ok, true, reviewRun.message)
  assert.equal(reviewRun.acceptanceCompletion?.verdict, 'reject')
  task = store.getNode('p1', 't1')
  assert.equal(task.status, 'stale')
  assert.equal(task.acceptanceStatus, 'rejected')
  assert.equal(task.acceptanceFeedback.round, 1)
  assert.equal(store.getNode('p1', review1.id).acceptanceVerdict, 'reject')
  assert.equal(notices.some((item) => item.kind === 'node-rework'), true)

  // 打回后调度器把 stale 重新入队；同会话重跑，prompt 带上一轮反馈。
  await store.transition('p1', 't1', { to: 'queued', event: 'requeue', expectedStatus: 'stale' })
  const turnsBefore = turns.length
  const second = await executor.run({ project: store.getProject('p1'), nodeId: 't1', driverSessionId: 'driver-1' })
  assert.equal(second.ok, true, second.message)
  const taskPrompt = turns.slice(turnsBefore).find((turn) => JSON.stringify(turn.content).includes('登录'))
  assert.ok(taskPrompt, 'second task attempt should send a prompt')
  assert.match(JSON.stringify(taskPrompt.content), /上一轮独立验收未通过/)
  assert.match(JSON.stringify(taskPrompt.content), /acc:t1:0/)
  const review2 = store.listNodes('p1').find((node) => node.acceptanceOf === 't1' && node.acceptanceRound === 2)
  assert.ok(review2, 'second acceptance review should be created')
  assert.equal(store.listNodes('p1').filter((node) => node.acceptanceOf === 't1').length, 2)

  // 第二轮验收通过：任务保持 done + accepted，项目完成判定放行。
  const doc2 = review2.acceptanceDocPath
  await mkdir(join(cwd, doc2.slice(0, doc2.lastIndexOf('/'))), { recursive: true })
  await writeFile(join(cwd, doc2), `# 验收报告 · 登录 · 第 2 轮\n\n- 项目：演示\n- 任务：t1 / 登录\n- 轮次：2\n- 被验收 attempt：${second.attemptId}\n\n## 验收结论\n\n通过：错误提示已补齐，测试覆盖错误态。\n\n## 核对项\n\n| 核对项 ID | 核对项 | 验证方式 | 结果 | 证据 |\n| --- | --- | --- | --- | --- |\n| acc:t1:0 | 登录可用 | 实际提交并查看错误提示 | 通过 | 命令输出与截图核对 |\n\n## 机器验收复核\n\n节点 checks：file=pass。\n\n## 不通过项与修复建议\n\n无。\n`, 'utf8')
  await store.transition('p1', review2.id, { to: 'queued', event: 'dispatch', expectedStatus: 'ready' })
  mode = 'review-pass'
  const passRun = await executor.run({ project: store.getProject('p1'), nodeId: review2.id, driverSessionId: 'driver-1' })
  mode = 'task'
  assert.equal(passRun.ok, true, passRun.message)
  assert.equal(passRun.acceptanceCompletion?.verdict, 'pass')
  task = store.getNode('p1', 't1')
  assert.equal(task.acceptanceStatus, 'passed')
  assert.equal(store.getNode('p1', review2.id).acceptanceVerdict, 'pass')
  assert.deepEqual(completionReady({ nodes: store.listNodes('p1'), merges: [] }), { ready: true, reason: null })
})

test('合并队列第二层通过后同样创建验收子节点（任务 pending，合并 applied）', async () => {
  const { createMergeService } = await import('../src/host/engine/merge.js')
  const cwd = await workspace()
  await mkdir(join(cwd, 'src'), { recursive: true })
  await writeFile(join(cwd, 'src/a.js'), 'export const a = 1\n', 'utf8')
  const store = createStore(fakeDomain())
  await store.openProject(projectOf(cwd))
  await store.putNode({ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' })
  await store.putNode({
    id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', cat: 'api', name: '登录', status: 'verifying',
    scope: ['src/a.js'], acceptance: ['登录可用'], checks: [], intent: '实现登录', lastAttemptId: 'attempt-1',
  })
  const acceptanceService = createAcceptanceService({ store, now: () => 3000 })
  const mergeService = createMergeService({ store, acceptanceService, now: () => 3000 })
  await store.putMerge({
    mergeId: 'merge-t1-attempt-1', projectId: 'p1', nodeId: 't1', attemptId: 'attempt-1', attemptNo: 1,
    nodeVersion: 1, treeVersion: 1, status: 'queued', files: ['src/a.js'], deleted: [], conflicts: [],
    integration: null, scope: ['src/a.js'], preparedDir: '/tmp/iso', workspaceDir: cwd, before: {}, queuedAt: 1, createdAt: 1,
  })
  const isolationService = {
    apply: async () => ({ ok: true, files: ['src/a.js'], deleted: [] }),
    discard: async () => undefined,
  }
  const processed = await mergeService.processQueued({ projectId: 'p1', isolationService })
  assert.equal(processed.processed, 1)
  assert.equal(processed.results[0].status, 'applied', JSON.stringify(processed.results[0]))
  const task = store.getNode('p1', 't1')
  assert.equal(task.status, 'done')
  assert.equal(task.acceptanceStatus, 'pending')
  const review = store.listNodes('p1').find((node) => node.acceptanceOf === 't1')
  assert.ok(review)
  assert.equal(review.acceptanceRound, 1)
  assert.equal(review.acceptanceMachine.layers.includes('merge'), true)
})

test('验收文档读取：只按登记路径读取文档/截图；越界路径拒绝', async () => {
  const cwd = await workspace()
  const store = await seeded({ cwd })
  await store.putNode({ id: 'root2', projectId: 'p1', parentId: null, kind: 'project', name: '演示2' }).catch(() => undefined)
  // seeded 已有 root；直接把任务改为 done 再建验收节点。
  const task = { ...store.getNode('p1', 't1'), status: 'done', acceptanceStatus: 'pending', lastAttemptId: 'attempt-1' }
  await store.putNode(task)
  const built = buildAcceptanceReviewNode({ project: store.getProject('p1'), task, round: 1 })
  await store.putNode(built.node)
  const dir = join(cwd, built.docPath.slice(0, built.docPath.lastIndexOf('/')))
  await mkdir(dir, { recursive: true })
  await writeFile(join(cwd, built.docPath), '# 报告\n\n## 验收结论\n通过\n\nacc:t1:0\n', 'utf8')
  const service = createAcceptanceService({ store, now: () => 4000 })
  const read = await service.docForReview({ projectId: 'p1', reviewId: built.node.id })
  assert.equal(read.ok, true, read.message)
  assert.match(read.data.doc, /验收结论/)

  // 越界路径（模型/存档被篡改）不允许读项目外文件。
  await store.putNode({ ...store.getNode('p1', built.node.id), acceptanceDocPath: '../../etc/passwd' })
  const blocked = await service.docForReview({ projectId: 'p1', reviewId: built.node.id })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'invalid-path')
})

test('调度守卫：验收子节点只在被验收任务 done 后派发；同任务只派发一个', async () => {
  const { planTick } = await import('../src/host/engine/scheduler.js')
  const project = { id: 'p1', status: 'running', approvedPlanVersion: 1, settings: {}, maxWorkers: 3 }
  const driver = { sessionId: 'd1', live: true, expiresAt: 999999 }
  const task = { id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', name: '登录', status: 'done', acceptance: ['x'], scope: [], version: 1 }
  const review = { id: 'acc:t1:1', projectId: 'p1', parentId: 't1', kind: 'review', name: '验收', status: 'ready', acceptance: ['x'], scope: [], acceptanceOf: 't1', acceptanceRound: 1, version: 1 }
  const nodes = [{ id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' }, task, review]
  const queued = planTick({ project, driver, nodes, edges: [], now: 1 })
  assert.equal(queued.ok, true)
  assert.deepEqual(queued.queued.map((item) => item.nodeId), ['acc:t1:1'])

  const taskRunning = { ...task, status: 'running' }
  const skipped = planTick({ project, driver, nodes: [nodes[0], taskRunning, review], edges: [], now: 1 })
  assert.equal(skipped.queued.some((item) => item.nodeId === 'acc:t1:1'), false)
  assert.equal(skipped.skipped.some((item) => item.nodeId === 'acc:t1:1' && item.reason === 'acceptance-target-not-done'), true)
})

test('sweepProject 补偿：pending 任务补开一轮；评审节点需人工时不自动开下一轮', async () => {
  const cwd = await workspace()
  const store = await seeded({ cwd })
  await store.putNode({ ...store.getNode('p1', 't1'), status: 'done', acceptanceStatus: 'pending', lastAttemptId: 'attempt-1' })
  const service = createAcceptanceService({ store, now: () => 5000 })
  const first = await service.sweepProject({ projectId: 'p1' })
  assert.equal(first.ok, true)
  assert.equal(first.opened.length, 1)
  const reviews = store.listNodes('p1').filter((node) => node.acceptanceOf === 't1')
  assert.equal(reviews.length, 1)
  // 评审节点自身 awaiting-human 时不能自动生成下一轮。
  await store.putNode({ ...reviews[0], status: 'awaiting-human' })
  const again = await service.sweepProject({ projectId: 'p1' })
  assert.equal(again.ok, true)
  assert.equal(again.opened.length, 0)
  assert.equal(store.listNodes('p1').filter((node) => node.acceptanceOf === 't1').length, 1)
})

test('完成判定：待验收/打回中的任务不算完成', () => {
  const project = { id: 'p1', name: '演示', status: 'running', settings: { qualityGate: true } }
  const base = { id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', name: '登录', status: 'done' }
  assert.equal(completionReady({ nodes: [base], merges: [] }).ready, true)
  assert.equal(completionReady({ nodes: [{ ...base, acceptanceStatus: 'pending' }], merges: [] }).ready, false)
  assert.equal(completionReady({ nodes: [{ ...base, acceptanceStatus: 'rejected' }], merges: [] }).ready, false)
  assert.equal(completionReady({ nodes: [{ ...base, acceptanceStatus: 'passed' }], merges: [] }).ready, true)
})

test('完成量：task 挂了验收 review 子节点后仍是交付叶子，review 不参与完成量', async () => {
  const { computeProgress } = await import('../src/host/engine/traceability.js')
  const nodes = [
    { id: 'root', projectId: 'p1', parentId: null, kind: 'project', name: '演示' },
    { id: 't1', projectId: 'p1', parentId: 'root', kind: 'task', name: '登录', status: 'done', acceptance: ['登录可用'] },
    { id: 'acc:t1:1', projectId: 'p1', parentId: 't1', kind: 'review', name: '验收', status: 'done', acceptanceOf: 't1' },
  ]
  const progress = computeProgress({ nodes, evidence: [] })
  assert.equal(progress.byNode.has('t1'), true)
  assert.equal(progress.byNode.has('acc:t1:1'), false)
  assert.equal(progress.ratio, 1)
})

test('验收完成窗口：review 已 done 但结论未写入时，不重复开下一轮；sweep 用 attempt claim 补写结论', async () => {
  const cwd = await workspace()
  const store = await seeded({ cwd })
  const task = {
    ...store.getNode('p1', 't1'),
    status: 'done',
    acceptanceStatus: 'pending',
    lastAttemptId: 'attempt-1',
  }
  await store.putNode(task)
  const built = buildAcceptanceReviewNode({ project: store.getProject('p1'), task, round: 1 })
  const review = {
    ...built.node,
    status: 'done',
    acceptanceTargetAttemptId: 'attempt-1',
    acceptanceVerdict: null,
  }
  await store.putNode(review)
  const docDir = join(cwd, built.docPath.slice(0, built.docPath.lastIndexOf('/')))
  await mkdir(docDir, { recursive: true })
  await writeFile(join(cwd, built.docPath), `# 验收报告 · 登录 · 第 1 轮

## 验收结论

通过：登录核对项已实测通过，命令输出与页面行为一致。

## 核对项

| 核对项 ID | 核对项 | 验证方式 | 结果 | 证据 |
| --- | --- | --- | --- | --- |
| acc:t1:0 | 登录可用 | 实际运行登录流程并核对输出 | 通过 | 命令输出正常，页面行为与任务描述一致，记录完整可复核。 |

## 不通过项与修复建议

无。
`, 'utf8')
  const claim = {
    status: 'done',
    summary: '验收完成：1/1 通过',
    acceptance: {
      verdict: 'pass',
      checklist: [{ id: 'acc:t1:0', ok: true, note: '实测通过' }],
      issues: [],
      docPath: built.docPath,
      screenshots: [],
    },
  }
  await store.putAttempt({
    attemptId: 'attempt-review-1',
    projectId: 'p1',
    nodeId: review.id,
    attemptNo: 1,
    startedAt: 1,
    endedAt: 2,
    claim,
  })
  const service = createAcceptanceService({ store, now: () => 6000 })

  // 模拟 completeReview 正在写证据/结论的窗口：openForTask 不能把 done 但无结论的评审
  // 当成已结束，否则会再开一轮。
  const reopened = await service.openForTask({ project: store.getProject('p1'), task: store.getNode('p1', 't1') })
  assert.equal(reopened.skipped, 'review-completing')
  assert.equal(store.listNodes('p1').filter((node) => node.acceptanceOf === 't1').length, 1)

  // 进程在这个窗口退出后，sweep 用评审 attempt 的 claim 补写结论；仍不能新开一轮。
  const swept = await service.sweepProject({ projectId: 'p1' })
  assert.equal(swept.ok, true)
  assert.equal(swept.opened.length, 0)
  assert.equal(store.listNodes('p1').filter((node) => node.acceptanceOf === 't1').length, 1)
  assert.equal(store.getNode('p1', review.id).acceptanceVerdict, 'pass')
  assert.equal(store.getNode('p1', 't1').acceptanceStatus, 'passed')
})
