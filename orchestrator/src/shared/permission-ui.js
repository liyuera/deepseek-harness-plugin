/**
 * 节点面板「权限选择器」识别（P1 Task 5 修复轮）。
 *
 * 背景：原生 DSH Chat 的 composer 会渲染 `conversation.input.permission` 槽（宿主
 * `@deepseek-ai/dsh-client-ui-permission-presets` 的 `PermissionSelect`）。它对本插件
 * 创建的**子会话**无效——子会话的 `/permission` 不生效，权限在编排台创建会话时已 pin
 * 成 `workspace-write`（`src/host/sessions.js`）。所以面板必须把这个「看起来可点但
 * 没有效果」的按钮隐藏掉，而不是让用户误操作。
 *
 * 识别依据（rc.2 源码）：
 *   - `dsh-client-ui-permission-presets/src/client/PermissionSelect.tsx` 的触发器：
 *     `<button type="button" aria-label={t('mode', { name: currentLabel })} …>`
 *   - 同一包 `src/client/locales.ts` 的 8 个 `access*.mode` 文案：
 *     访问模式 / Access mode / アクセスモード / Modo de acceso / Mode d'accès /
 *     Zugriffsmodus / Режим доступа / Modo de acesso
 *   - 另有 `権限` / `权限` 作为兜底关键字（含权限字样的权限类按钮同样视为该触发器）。
 *
 * `client.js` 是构建产物：构建时本模块去掉 `export` 内联进产物
 * （manifest `{ "shared": "permission-ui" }`）；改关键字后跑 `npm run build:client`。
 */

/**
 * 触发器 aria-label 的关键字（小写比较；法语撇号会先归一化成 ASCII `'`）。
 * 命中任意一条即视为权限选择器；全部来自宿主 `permission.access` 的 `mode` 文案。
 */
export const PERMISSION_TRIGGER_KEYWORDS = Object.freeze([
  '访问模式',
  'access mode',
  'アクセスモード',
  'modo de acceso',
  "mode d'accès",
  'zugriffsmodus',
  'режим доступа',
  // 兜底：权限字样（日文「権限」/ 中文「权限」）
  '権限',
  '权限',
])

/**
 * 判断一个按钮的 `aria-label` 是否属于原生 Chat 的权限选择器。
 *
 * @param {unknown} label 按钮 `aria-label`（可能是 undefined/null）
 * @returns {boolean} true = 应当在本插件的节点面板里隐藏
 */
export function isPermissionTriggerLabel(label) {
  if (typeof label !== 'string') return false
  const normalized = label.trim().toLowerCase().replaceAll('\u2019', "'")
  if (normalized === '') return false
  return PERMISSION_TRIGGER_KEYWORDS.some(keyword => normalized.includes(keyword))
}
