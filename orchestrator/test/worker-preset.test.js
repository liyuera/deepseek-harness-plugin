/**
 * Lattice 角色 preset 装配校验（token 压缩 P1/P4）。
 *
 * 这些断言不启动真正的 Cordis 图，只守住几件容易在后续编辑里被改坏的事：
 *   - presets/orchestrator-worker.patch.yml 必须注册官方 `@deepseek-ai/dsh-agent-preset`
 *     的 worker / planner / reviewer 三个窄预设，只挂最小能力集，不出现子代理 /
 *     skills / 交互类插件行（它们才是 token 大头）；
 *   - planner/reviewer 必须是只读工具面（不能 write/edit）；
 *   - package.json 的 `dsh.bundle.patch` 必须同时装载原 patch 与 preset 文件，
 *     `files` 必须把 preset 文件打进 npm 包，否则安装后 preset 静默缺席；
 *   - sessions/approver/project-agent 使用的 preset id 必须与 YAML 的 config.id 一致。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { DEFAULT_WORKER_PRESET } from '../src/host/sessions.js'
import { PLANNER_PRESET_ID, REVIEWER_PRESET_ID, WORKER_PRESET_ID } from '../src/host/worker-tools.js'

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const presetPath = join(packageRoot, 'presets/orchestrator-worker.patch.yml')
const presetText = readFileSync(presetPath, 'utf8')
const packageJson = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))

/** 取出某个 preset 行到下一个 preset 行之间的片段。 */
function sectionOf(id) {
  const marker = `id: preset-${id}`
  const start = presetText.indexOf(marker)
  assert.notEqual(start, -1, 'preset 文件缺少 ' + marker)
  const next = presetText.indexOf('\n    - id: preset-orchestrator-', start + marker.length)
  return next === -1 ? presetText.slice(start) : presetText.slice(start, next)
}

/** 片段里所有插件行的 name（官方插件名带引号，cordis:group 不带）。 */
function pluginNames(text) {
  return [...text.matchAll(/^\s*name:\s*(?:'([^']+)'|(\S+))\s*$/gm)].map((match) => match[1] ?? match[2])
}

const SHARED_PLUGINS = [
  '@deepseek-ai/dsh-agent-preset',
  '@deepseek-ai/dsh-agent-instructions',
  '@deepseek-ai/dsh-compaction-basic',
  '@deepseek-ai/dsh-compaction-tool-result-pruner',
  '@deepseek-ai/dsh-persona',
  '@deepseek-ai/dsh-tool-fs',
  '@deepseek-ai/dsh-tool-fs-search',
  'cordis:group',
]

/** 这些工具/技能 schema 是实测的 token 大头，任何角色都不该挂。 */
const BANNED = [
  'dsh-tool-subagent', 'dsh-tool-subagent-control', 'dsh-workflow-ptc', 'dsh-tool-workflow',
  'dsh-skill-filesystem', 'dsh-tool-skill', 'dsh-tool-schedule', 'dsh-tool-todo',
  'dsh-tool-ask-user', 'dsh-tool-web', 'dsh-tool-present', 'dsh-tool-office',
  'dsh-plan-mode', 'dsh-command-goal', 'dsh-tool-goal', 'dsh-tool-jobs',
  'dsh-plugin-manager/tools',
]

test('preset 文件注册 worker / planner / reviewer 三个官方 agent-preset，id 与代码常量一致', () => {
  assert.match(presetText, /- insert:/)
  assert.equal(DEFAULT_WORKER_PRESET, 'orchestrator-worker')
  assert.equal(WORKER_PRESET_ID, 'orchestrator-worker')
  assert.equal(PLANNER_PRESET_ID, 'orchestrator-planner')
  assert.equal(REVIEWER_PRESET_ID, 'orchestrator-reviewer')
  for (const id of [WORKER_PRESET_ID, PLANNER_PRESET_ID, REVIEWER_PRESET_ID]) {
    const section = sectionOf(id)
    assert.match(section, new RegExp('config:\\s*\\n\\s*id: ' + id + '\\b'))
    assert.match(section, /name: '@deepseek-ai\/dsh-agent-preset'/)
    // persona 必须整段替换系统提示，否则父预设的工具/流程段会叠回来。
    assert.match(section, /complete:\s*true/)
    assert.match(section, /includeRuntimeContext:\s*false/)
    for (const banned of BANNED) assert.equal(section.includes(banned), false, id + ' 不应挂 ' + banned)
  }
})

test('worker：persona + agent-instructions + bash/pwsh + fs + fs-search + compaction', () => {
  const names = pluginNames(sectionOf(WORKER_PRESET_ID))
  assert.deepEqual(names.sort(), [
    ...SHARED_PLUGINS,
    '@deepseek-ai/dsh-tool-bash',
    '@deepseek-ai/dsh-tool-pwsh',
  ].sort())
})

test('planner：可跑只读命令但 fs 关闭写/edit（规划不落文件）', () => {
  const section = sectionOf(PLANNER_PRESET_ID)
  const names = pluginNames(section)
  assert.deepEqual(names.sort(), [
    ...SHARED_PLUGINS,
    '@deepseek-ai/dsh-tool-bash',
    '@deepseek-ai/dsh-tool-pwsh',
  ].sort())
  assert.match(section, /read:\s*true/)
  assert.match(section, /write:\s*false/)
  assert.match(section, /edit:\s*false/)
})

test('reviewer：只读工具面（fs + fs-search），不挂 bash/写工具', () => {
  const section = sectionOf(REVIEWER_PRESET_ID)
  const names = pluginNames(section)
  assert.deepEqual(names.sort(), SHARED_PLUGINS.sort())
  assert.match(section, /read:\s*true/)
  assert.match(section, /write:\s*false/)
  assert.match(section, /edit:\s*false/)
})

test('package.json 的 bundle patch 与 files 都包含 preset 文件', () => {
  const patches = packageJson.dsh?.bundle?.patch
  assert.ok(Array.isArray(patches), 'dsh.bundle.patch 需要数组才能同时装原 patch 与 preset')
  assert.deepEqual(patches, ['./cordis.patch.yml', './presets/orchestrator-worker.patch.yml'])
  assert.ok(packageJson.files.includes('presets/orchestrator-worker.patch.yml'), 'npm files 必须包含 preset 文件')
})
