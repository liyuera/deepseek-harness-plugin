/**
 * 画布运行态状态机 —— Task 6d / P3-14。
 *
 * 原型 v0.4 的项目卡有「暂停 / 停止」两个按钮。P3-14 起这两个按钮接真实引擎路由
 * （`POST /api/orchestrator/engine`），本函数只负责把引擎结果映射到 modechip 文案；
 * 无引擎回调时保留本地状态机兜底（不静默）。
 *
 * 这里把「运行态 + modechip 文案 + 提示文案」收敛成一个纯函数：
 *   - 基线 `live`（modechip「运行中」）；
 *   - 「暂停」↔「已暂停」（amber），再点一下恢复（引擎 resume）；
 *   - 「停止」→「已停止」（red），再点一下恢复；暂停中可直接停止；
 *   - `done`（项目终态「已完成」）、`idle`（引擎没跑「待启动」）、
 *     `blocked`（引擎在跑但已派不出活、剩下全是受阻节点「受阻」）；
 *   - 每次切换都返回一条用户可读的 toast 文案。
 *
 * `client.js` 是构建产物：构建时本模块去掉 `export` 内联进产物
 * （manifest `{ "shared": "canvas-run-state" }`）；`test/canvas-feedback.test.js`
 * 读两份源码做归一化比对，`test/client-build.test.js` 校验产物最新。
 */

/** modechip 的状态名（与返回值的 `state` 一致）：idle=项目运行但引擎未启动，done=项目终态，blocked=引擎在跑但没有可派发的活。 */
export const CANVAS_RUN_STATES = Object.freeze(['live', 'idle', 'paused', 'stopped', 'done', 'blocked'])

/** 引擎占着名额的工作态（与调度器 ACTIVE_STATUSES 同口径）。 */
const RUN_ACTIVE_STATUSES = Object.freeze(['queued', 'running', 'verifying'])
/** 下一 tick 就能派发的工作态：有它们就还有活，不算卡死。 */
const RUN_DISPATCHABLE_STATUSES = Object.freeze(['ready', 'stale'])
/** 容器是子树聚合，不是可重试的活：统计受阻节点时不数它们。 */
const RUN_CONTAINER_KINDS = Object.freeze(['project', 'phase'])

/**
 * 节点的真实 host 状态：画布适配后的节点把原始状态放在 `hostStatus`（`status` 是视觉档位），
 * 直接拿 host 节点调用时两者相同。
 *
 * @param {object|null|undefined} node
 * @returns {string|undefined}
 */
export function canvasHostStatusOf(node) {
  if (node === null || typeof node !== 'object') return undefined
  if (typeof node.hostStatus === 'string' && node.hostStatus !== '') return node.hostStatus
  return typeof node.status === 'string' ? node.status : undefined
}

/**
 * 受阻节点数（不含 project/phase 容器：容器的受阻是子树聚合，不是可重试的活）。
 *
 * @param {Array<object>} [nodes]
 * @returns {number}
 */
export function canvasBlockedNodes(nodes) {
  const list = Array.isArray(nodes) ? nodes : []
  let blocked = 0
  for (const node of list) {
    if (node === null || typeof node !== 'object') continue
    if (node.disabled === true) continue
    if (RUN_CONTAINER_KINDS.includes(node.kind)) continue
    const status = canvasHostStatusOf(node)
    if (status === 'blocked' || status === 'failed') blocked += 1
  }
  return blocked
}

/**
 * 「引擎在跑，但已经无事可做」：没有在途/可派发/待人工/草稿节点，且存在受阻节点。
 *
 * 这正是「全受阻」现场：唯一出路是人工重试受阻节点（画布「重试」/ orch_retry）或停止项目，
 * 引擎自己再 tick 也不会推进。只受阻、还有活（或还在等人）时不算，避免乱报。
 *
 * @param {Array<object>} [nodes] 画布节点（host 节点也接受）
 * @returns {boolean}
 */
export function canvasIsDeadlocked(nodes) {
  if (!Array.isArray(nodes) || nodes.length === 0) return false
  let blocked = 0
  for (const node of nodes) {
    if (node === null || typeof node !== 'object') continue
    if (node.disabled === true) continue
    const status = canvasHostStatusOf(node)
    if (RUN_ACTIVE_STATUSES.includes(status) || RUN_DISPATCHABLE_STATUSES.includes(status)) return false
    // 待人工 / 草稿都还有「等外部动作」的可能，不属于「怎么 tick 都不动」。
    if (status === 'awaiting-human' || status === 'draft') return false
    if (status === 'blocked' || status === 'failed') blocked += 1
  }
  return blocked > 0
}

/**
 * 项目状态 + 引擎运行态 → 画布运行态（总览卡与画布共用，P5-07）。
 *
 * 项目终态 `done` 优先于引擎运行态：质量门禁通过后，引擎即使还在 tick 也不该再显示
 * 「运行中 / 待启动」——那会和总览卡的「已完成」自相矛盾；终态项目也不接受启停动作。
 *
 * 项目 `running` + 引擎 `running` 也不能一律显示「运行中」：全部剩余节点受阻时引擎每 2s
 * tick 一次却什么都派不出去，用户看到的却是「运行中」（真机 v0.1.1「测试5：登陆页面」
 * 连挂 3 个验收评审节点后就是这么误导的），这里按节点树判成 `blocked`。
 *
 * @param {{status?: string, statusReason?: {code?: string}|null}|null|undefined} project
 * @param {{running?: boolean}|null|undefined} engine
 * @param {Array<object>} [nodes] 画布节点（不传时退回旧的「引擎在跑=运行中」口径）
 * @returns {'live'|'idle'|'paused'|'stopped'|'done'|'blocked'}
 */
export function canvasRunStateOf(project, engine, nodes) {
  const status = project !== null && typeof project === 'object' ? project.status : undefined
  if (status === 'done') return 'done'
  if (status === 'paused') {
    const code = project.statusReason !== null && typeof project.statusReason === 'object'
      ? project.statusReason.code
      : undefined
    return code === 'stopped' ? 'stopped' : 'paused'
  }
  const running = engine !== null && typeof engine === 'object' && engine.running === true
  if (running && canvasIsDeadlocked(nodes)) return 'blocked'
  return running ? 'live' : 'idle'
}

/**
 * 根据当前运行态与用户动作（`pause` / `stop`）算出下一态、modechip 与提示文案。
 *
 * @param {'live'|'paused'|'stopped'|'idle'|'done'|'blocked'|null|undefined} state 当前运行态（未知值按 live 处理）
 * @param {'pause'|'stop'|string} action 用户动作
 * @returns {{state: 'live'|'paused'|'stopped'|'idle'|'done'|'blocked', changed: boolean,
 *   modechip: {label: string, tone: ''|'ok'|'warn'|'danger'|'done', title: string}, notice: string}}
 */
export function nextCanvasRunState(state, action) {
  const current = state === 'paused' || state === 'stopped' || state === 'idle' || state === 'done' || state === 'blocked'
    ? state
    : 'live'
  const liveChip = { label: '运行中', tone: 'ok', title: '执行引擎运行中（2s tick）' }
  const idleChip = { label: '待启动', tone: 'warn', title: '引擎未启动：点「启动引擎」开始派发' }
  const pausedChip = { label: '已暂停', tone: 'warn', title: '已暂停派发：已开始的 turn 会继续到结束' }
  const stoppedChip = { label: '已停止', tone: 'danger', title: '已停止：在途 turn 已中止，可恢复' }
  const doneChip = { label: '已完成', tone: 'done', title: '项目已完成（质量门禁通过）：无需再启动引擎' }
  const blockedChip = {
    label: '受阻',
    tone: 'danger',
    title: '引擎在运行，但没有可派发的节点：全部剩余节点都受阻。修复后点「重试」，或停止项目收口',
  }
  const resumedNotice = '已恢复：继续派发'
  // 终态项目不再接受启停动作：按钮在 UI 上已禁用，这里兜底防止状态被打回 paused/live。
  if (current === 'done') {
    return { state: 'done', changed: false, modechip: doneChip, notice: '' }
  }
  if (action === 'start' || action === 'resume') {
    if (current === 'live') {
      return { state: 'live', changed: false, modechip: liveChip, notice: action === 'start' ? '已启动：开始派发' : '' }
    }
    return { state: 'live', changed: true, modechip: liveChip, notice: action === 'start' ? '已启动：开始派发' : resumedNotice }
  }
  if (action === 'pause') {
    if (current === 'paused') {
      return { state: 'live', changed: true, modechip: liveChip, notice: resumedNotice }
    }
    return {
      state: 'paused',
      changed: true,
      modechip: pausedChip,
      notice: '已暂停：不再派发新 attempt',
    }
  }
  if (action === 'stop') {
    if (current === 'stopped') {
      return { state: 'live', changed: true, modechip: liveChip, notice: resumedNotice }
    }
    return {
      state: 'stopped',
      changed: true,
      modechip: stoppedChip,
      notice: '已停止：在途 turn 已中止',
    }
  }
  return {
    state: current,
    changed: false,
    modechip: current === 'paused'
      ? pausedChip
      : current === 'stopped'
        ? stoppedChip
        : current === 'idle'
          ? idleChip
          : current === 'blocked'
            ? blockedChip
            : liveChip,
    notice: '',
  }
}
