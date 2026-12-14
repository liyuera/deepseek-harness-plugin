/**
 * Worker 全局工具白名单策略（token 压缩 P2）。
 *
 * 纯逻辑测试：策略归一 + 过滤器展开。关键约束：实现必须是 **deny 过滤器**
 * （只 deny profile 全局工具），不能用 allow——`tools.restrict` 的限制会作用到
 * 所有 ancestor scope，allow 会把 preset 自带的 bash/fs 工具一起 mask
 * （真机事故：worker 只剩 orch_submit_result，节点直接 TOOLING_UNAVAILABLE）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CLAIM_TOOL_NAME,
  DEFAULT_WORKER_GLOBAL_TOOLS,
  WORKER_PRESET_ID,
  WORKER_PRESET_TOOL_NAMES,
  WORKER_TOOL_GROUP_KEYS,
  hasExplicitWorkerGroups,
  projectNeedsBrowserTools,
  roleToolRestriction,
  workerToolPolicy,
  workerToolRestriction,
} from '../src/host/worker-tools.js'

const AVAILABLE = [
  CLAIM_TOOL_NAME,
  'chrome_tabs',
  'chrome_read',
  'chrome_console',
  'cua',
  'wx_mp_act',
  'wx_mp_inspect',
  'mr_status',
  'plugin_manager',
  // preset（ancestor scope）工具：永远不能出现在 deny 里。
  'bash',
  'read',
  'read_image',
  'write',
  'edit',
  'glob',
  'grep',
]

const PRESET_TOOLS = [...WORKER_PRESET_TOOL_NAMES]

test('默认策略：只保留 claim 全局工具；preset 工具（bash/fs）永不 deny', () => {
  assert.equal(WORKER_PRESET_ID, 'orchestrator-worker')
  assert.deepEqual([...DEFAULT_WORKER_GLOBAL_TOOLS], [CLAIM_TOOL_NAME])
  assert.deepEqual([...WORKER_TOOL_GROUP_KEYS], ['browser', 'gui', 'miniprogram'])
  assert.deepEqual(workerToolPolicy(undefined), { mode: 'minimal', groups: [], allow: [], deny: [] })

  const restriction = workerToolRestriction({ availableTools: AVAILABLE })
  assert.deepEqual(restriction, {
    deny: ['chrome_console', 'chrome_read', 'chrome_tabs', 'cua', 'mr_status', 'plugin_manager', 'wx_mp_act', 'wx_mp_inspect'],
  })
  for (const name of PRESET_TOOLS) assert.equal(restriction.deny.includes(name), false, 'preset 工具不能被 deny：' + name)
  assert.equal(restriction.deny.includes(CLAIM_TOOL_NAME), false)
  // 项目存在但没有 settings.workerTools 时同样走默认。
  assert.deepEqual(
    workerToolRestriction({ project: { id: 'p', settings: {} }, availableTools: AVAILABLE }),
    restriction,
  )
})

test('策略归一：未知能力组/非字符串项被过滤，deny 不能排除 claim，mode 异常回落 minimal', () => {
  const policy = workerToolPolicy({
    settings: {
      workerTools: {
        mode: 'weird',
        groups: ['browser', 'nope'],
        allow: ['chrome_tabs', 42, ''],
        deny: ['cua', 7, ' '],
      },
    },
  })
  assert.deepEqual(policy, { mode: 'minimal', groups: ['browser'], allow: ['chrome_tabs'], deny: ['cua'] })
  // deny 里的 claim 被忽略（无论配置从哪来）。
  assert.deepEqual(workerToolPolicy({ settings: { workerTools: { deny: [CLAIM_TOOL_NAME] } } }).deny, [])
})

test('mode=inherit 不收窄（旧行为），缺 claim 工具时也不收窄', () => {
  assert.equal(workerToolRestriction({ project: { settings: { workerTools: { mode: 'inherit' } } }, availableTools: AVAILABLE }), null)
  // claim 工具不在当前全局清单（orch 工具未注册/宿主未就绪）：宁可不收窄。
  assert.equal(workerToolRestriction({ availableTools: ['cua', 'chrome_tabs'] }), null)
  assert.equal(workerToolRestriction({ availableTools: [] }), null)
})

test('能力组按前缀/精确名放行，deny 只覆盖其余全局工具', () => {
  const restriction = workerToolRestriction({
    project: { settings: { workerTools: { groups: ['browser', 'gui', 'miniprogram'], allow: ['ghost_tool'] } } },
    // chrome_future_tool 模拟插件升级新增的工具：前缀匹配会自动放行，不需要改本插件。
    availableTools: [...AVAILABLE, 'chrome_future_tool'],
  })
  assert.deepEqual(restriction.deny, ['mr_status', 'plugin_manager'])
  assert.equal(restriction.deny.includes('chrome_future_tool'), false)
  for (const name of PRESET_TOOLS) assert.equal(restriction.deny.includes(name), false)
})

test('精确 allow 追加工具；deny 在组展开后仍生效', () => {
  const restriction = workerToolRestriction({
    project: {
      settings: {
        workerTools: {
          groups: ['browser'],
          allow: ['mr_status', 'chrome_tabs', 'ghost_tool'],
          deny: ['chrome_console', 'mr_status'],
        },
      },
    },
    availableTools: AVAILABLE,
  })
  // chrome_console/mr_status 被项目 deny 排除；ghost_tool 不在可用清单里 → 忽略。
  assert.deepEqual(restriction.deny, ['chrome_console', 'cua', 'mr_status', 'plugin_manager', 'wx_mp_act', 'wx_mp_inspect'])
})

test('role=planner：只保留 orch_* 全局工具（规划/状态），其余全局工具 deny', () => {
  const available = [...AVAILABLE, 'orch_status', 'orch_plan', 'orch_retry']
  const restriction = roleToolRestriction({ role: 'planner', availableTools: available })
  assert.deepEqual(restriction, {
    deny: ['chrome_console', 'chrome_read', 'chrome_tabs', 'cua', 'mr_status', 'plugin_manager', 'wx_mp_act', 'wx_mp_inspect'],
  })
  // planner 的读写/搜索来自 preset 自身工具，永不出现在 deny 里。
  for (const name of PRESET_TOOLS) assert.equal(restriction.deny.includes(name), false)
})

test('role=reviewer：全局工具全部 deny（含 claim，审批/评审走结构化输出）', () => {
  const restriction = roleToolRestriction({ role: 'reviewer', availableTools: AVAILABLE })
  assert.deepEqual(restriction, {
    deny: ['chrome_console', 'chrome_read', 'chrome_tabs', 'cua', 'mr_status', 'orch_submit_result', 'plugin_manager', 'wx_mp_act', 'wx_mp_inspect'],
  })
  for (const name of PRESET_TOOLS) assert.equal(restriction.deny.includes(name), false)
})

test('role=worker 仍走项目 settings.workerTools', () => {
  assert.deepEqual(
    roleToolRestriction({ role: 'worker', availableTools: AVAILABLE }),
    workerToolRestriction({ availableTools: AVAILABLE }),
  )
})

test('视觉项目自动探测：UI 交付物（page/component）与视觉/浏览器信号都放行', () => {
  assert.equal(projectNeedsBrowserTools([]), false)
  assert.equal(projectNeedsBrowserTools(undefined), false)
  // 纯后端任务不放行，避免无关项目白付 chrome schema。
  assert.equal(projectNeedsBrowserTools([{ cat: 'task', name: '实现登录接口', acceptance: ['接口可用'] }]), false)
  assert.equal(projectNeedsBrowserTools([{ cat: 'task', name: '数据迁移', acceptance: ['迁移脚本可复跑'] }]), false)
  // page/component 交付物默认给浏览器能力：视觉质量要真的看效果，允许多轮迭代。
  assert.equal(projectNeedsBrowserTools([{ cat: 'page', name: '登录页' }]), true)
  assert.equal(projectNeedsBrowserTools([{ cat: 'component', name: '通用表单组件' }]), true)
  assert.equal(projectNeedsBrowserTools([{ cat: 'task', name: '实现三个页面', acceptance: ['视觉还原设计稿'] }]), true)
  assert.equal(projectNeedsBrowserTools([{ cat: 'doc', name: '需求文档', acceptance: ['截图归档'] }]), true)
  assert.equal(projectNeedsBrowserTools([{ cat: 'task', name: '构建', checks: [{ command: 'npx playwright test' }] }]), true)
  // 验收里提到页面/样式/布局也算 UI 面。
  assert.equal(projectNeedsBrowserTools([{ cat: 'task', name: '订单页面接口', acceptance: ['页面数据正确'] }]), true)
})

test('显式 workerTools.groups 优先（空数组也算显式，用于关闭自动放行）', () => {
  assert.equal(hasExplicitWorkerGroups(undefined), false)
  assert.equal(hasExplicitWorkerGroups({ settings: {} }), false)
  assert.equal(hasExplicitWorkerGroups({ settings: { workerTools: { mode: 'minimal' } } }), false)
  assert.equal(hasExplicitWorkerGroups({ settings: { workerTools: { groups: [] } } }), true)
  assert.equal(hasExplicitWorkerGroups({ settings: { workerTools: { groups: ['browser'] } } }), true)
})
