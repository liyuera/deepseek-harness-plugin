/**
 * 编排台 host 半边。
 *
 * Task 1 只提供可安装的 bundle 装配：导出 `name`/`inject` 与空的 `apply`（目前只打
 * 一行加载日志），不注册任何工具或 dev 路由——探针工具与 `/orchestrator/*` 路由按计划
 * 在 Task 2+ 加。
 */
export const name = 'orchestrator'
export const inject = ['tools', 'connection']

export function apply(ctx) {
  ctx.logger?.info?.('[orchestrator] P0 spike host loaded')
}
