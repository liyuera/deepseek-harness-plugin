/** 编排台 host 半边。P0 spike：只装配 dev 路由与探针工具。 */
export const name = 'orchestrator'
export const inject = ['tools', 'connection']

export function apply(ctx) {
  ctx.logger?.info?.('[orchestrator] P0 spike host loaded')
}
