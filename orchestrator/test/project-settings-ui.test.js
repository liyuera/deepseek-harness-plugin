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

test('光暗主题：弹窗底色 / 主按钮文字 / 禁用态 / 弱化文字都跟随主题 token', async () => {
  const client = await read('client.js')
  // 弹窗不能写死白底：--orch-card 必须由主题图层 token 定义（深色=深灰，浅色=白）。
  assert.match(client, /--orch-card:var\(--dsw-alias-bg-layer-1/,
    '弹窗/提示卡底色必须跟随主题图层，不能用未定义 token 的 #fff 兜底')
  // 深色主题 brand-primary 是近白色：primary 按钮文字必须用主题反色 token。
  assert.match(client, /\.orch-btn-primary\{[^}]*color:var\(--dsw-alias-label-primary-foreground/,
    'primary 按钮文字必须使用 label-primary-foreground（深色下为深色字）')
  assert.equal(client.includes('.orch-btn-primary{background:var(--orch-accent);border-color:var(--orch-accent);color:#fff}'),
    false, 'primary 按钮不能写死白字（深色主题白底白字）')
  assert.match(client, /\.orch-btn-primary:disabled\{[^}]*button-primary-dimmed/,
    'primary 禁用态必须使用主题 dimmed 底 + 可读文字')
  // 弱化文字用主题 tertiary，而不是把 secondary 再混淡（浅色主题会灰到看不清）。
  assert.match(client, /--orch-text-3:var\(--dsw-alias-label-tertiary/,
    '弱化文字必须使用 label-tertiary')
  // 状态 chip 的深色覆盖必须认 DSH 的 body[data-ds-dark-theme]，不能只认画布宿主的 data-theme。
  assert.match(client, /body\[data-ds-dark-theme\] \.orch-chip-green\{/, '状态 chip 未适配 DSH 深色标记')
  // 项目进度条底不能写死白色（浅色主题下整条不可见）。
  assert.equal(client.includes('rgba(255,255,255,.12)'), false, '进度条底不能写死白色')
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
