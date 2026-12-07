/**
 * md-composer 的 Host 半边。
 *
 * 这个插件没有任何 Host 能力：不注册工具、不注册 HTTP 路由、不写会话事件。
 * 全部行为都在浏览器半边（见 `client.js` 与 `src/client/`），
 * 这里只保留 bundle 装载所需的 `apply`。
 */
export function apply () {}
