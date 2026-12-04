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
 *   - 每次切换都返回一条用户可读的 toast 文案。
 *
 * `client.js` 是构建产物：构建时本模块去掉 `export` 内联进产物
 * （manifest `{ "shared": "canvas-run-state" }`）；`test/canvas-feedback.test.js`
 * 读两份源码做归一化比对，`test/client-build.test.js` 校验产物最新。
 */

/** modechip 的状态名（与返回值的 `state` 一致）：idle=项目运行但引擎未启动。 */
export const CANVAS_RUN_STATES = Object.freeze(['live', 'idle', 'paused', 'stopped'])

/**
 * 根据当前运行态与用户动作（`pause` / `stop`）算出下一态、modechip 与提示文案。
 *
 * @param {'live'|'paused'|'stopped'|null|undefined} state 当前运行态（未知值按 live 处理）
 * @param {'pause'|'stop'|string} action 用户动作
 * @returns {{state: 'live'|'paused'|'stopped', changed: boolean,
 *   modechip: {label: string, tone: ''|'warn'|'danger', title: string}, notice: string}}
 */
export function nextCanvasRunState(state, action) {
  const current = state === 'paused' || state === 'stopped' || state === 'idle' ? state : 'live'
  const liveChip = { label: '运行中', tone: 'ok', title: '执行引擎运行中（2s tick）' }
  const idleChip = { label: '待启动', tone: 'warn', title: '引擎未启动：点「启动引擎」开始派发' }
  const pausedChip = { label: '已暂停', tone: 'warn', title: '已暂停派发：已开始的 turn 会继续到结束' }
  const stoppedChip = { label: '已停止', tone: 'danger', title: '已停止：在途 turn 已中止，可恢复' }
  const resumedNotice = '已恢复：继续派发'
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
    modechip: current === 'paused' ? pausedChip : current === 'stopped' ? stoppedChip : current === 'idle' ? idleChip : liveChip,
    notice: '',
  }
}
