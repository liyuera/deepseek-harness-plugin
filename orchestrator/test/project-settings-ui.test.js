import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')

test('执行配置 UI：新建表单与项目配置弹窗都直接调用 project update-settings', async () => {
  const hub = await read('src/client/120-hub.js')
  // 新建表单内置执行配置字段，提交时带 settings。
  assert.match(hub, /DEFAULT_EXECUTION_SETTINGS/)
  assert.match(hub, /settings:\s*settingsPayload\(exec\)/)
  assert.match(hub, /data-orch-settings': 'fields'/)
  // 既有项目：顶栏入口 + 弹窗 + update-settings 请求。
  assert.match(hub, /'data-orch-act': 'project-settings'/)
  assert.match(hub, /data-orch-settings': 'project'/)
  assert.match(hub, /action: 'update-settings'/)
  assert.match(hub, /settingsFromProject/)
  // 合并队列联动隔离工作区，避免产生「队列启用但隔离关闭」的无效组合。
  assert.match(hub, /next\.mergeQueue === true && next\.isolateWorktrees !== true/)
  // 并发数：数字输入框 5–100，默认 10；置信度默认 0.90。
  assert.match(hub, /maxWorkers: 10,/)
  assert.match(hub, /min: 5,\s*max: 100/)
  assert.match(hub, /'0\.90'/)
})

test('执行配置 UI：i18n 键与构建产物同步', async () => {
  const i18n = await read('src/shared/i18n.js')
  for (const key of ['hub.settingsAct', 'hub.execSettings', 'hub.isolate', 'hub.mergeQueue', 'hub.qualityGate', 'hub.workers', 'hub.thresholdConfidence']) {
    const matches = i18n.split(`'${key}'`).length - 1
    assert.equal(matches, 2, `${key} 必须有中英两套文案`)
  }
  const client = await read('client.js')
  assert.match(client, /'data-orch-act': 'project-settings'/)
  assert.match(client, /执行配置/)
})
