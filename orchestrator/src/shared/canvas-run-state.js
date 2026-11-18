/**
 * 画布运行态（P1 占位）状态机 —— Task 6d。
 *
 * 原型 v0.4 的项目卡有「暂停 / 停止」两个按钮，但原型 mock 本身没有接执行引擎（两个
 * `data-action` 按钮没有 onclick）。P1 同样没有执行引擎，不过用户要求「可以点击的地方
 * 必须有效果」：点按钮至少要有**可见状态变化**，不能静默。
 *
 * 这里把「运行态 + modechip 文案 + 提示文案」收敛成一个纯函数：
 *   - 基线 `live`（modechip「只读」，P1 不虚构自动运行）；
 *   - 「暂停」↔「已暂停」（amber），再点一下恢复；
 *   - 「停止」→「已停止」（red），再点一下恢复；暂停中可直接停止；
 *   - 每次切换都返回一条用户可读的 toast 文案（P1 占位，P2 接执行引擎后换成真实语义）。
 *
 * `client.js` 跑在浏览器模块加载器里，拿不到仓库相对 import，所以本函数在 `client.js`
 * 里有一份**逐字内联副本**（同名函数）；`test/canvas-feedback.test.js` 读两个文件做
 * 归一化比对，任何一边单独改动都会失败。
 */

/** modechip 的三种状态名（与返回值的 `state` 一致）。 */
export const CANVAS_RUN_STATES = Object.freeze(['live', 'paused', 'stopped'])

/**
 * 根据当前运行态与用户动作（`pause` / `stop`）算出下一态、modechip 与提示文案。
 *
 * @param {'live'|'paused'|'stopped'|null|undefined} state 当前运行态（未知值按 live 处理）
 * @param {'pause'|'stop'|string} action 用户动作
 * @returns {{state: 'live'|'paused'|'stopped', changed: boolean,
 *   modechip: {label: string, tone: ''|'warn'|'danger', title: string}, notice: string}}
 */
export function nextCanvasRunState(state, action) {
  const current = state === 'paused' || state === 'stopped' ? state : 'live'
  const liveChip = { label: '只读', tone: '', title: 'P1 只读：暂无执行引擎，暂停/停止为状态占位' }
  const pausedChip = { label: '已暂停', tone: 'warn', title: '已暂停（P1 占位状态，P2 接入执行引擎后生效）' }
  const stoppedChip = { label: '已停止', tone: 'danger', title: '已停止（P1 占位状态，P2 接入执行引擎后生效）' }
  const resumedNotice = '已恢复：P1 只读状态（暂无执行引擎，P2 接入后生效）'
  if (action === 'pause') {
    if (current === 'paused') {
      return { state: 'live', changed: true, modechip: liveChip, notice: resumedNotice }
    }
    return {
      state: 'paused',
      changed: true,
      modechip: pausedChip,
      notice: '已暂停：P1 只读占位（暂无执行引擎，P2 接入后生效）',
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
      notice: '已停止：P1 只读占位（暂无执行引擎，P2 接入后生效）',
    }
  }
  return {
    state: current,
    changed: false,
    modechip: current === 'paused' ? pausedChip : current === 'stopped' ? stoppedChip : liveChip,
    notice: '',
  }
}
