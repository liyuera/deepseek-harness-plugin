/**
 * 简单 glob 匹配（spec §5.5）：`**` 跨目录、`*` 不跨 `/`、`?` 单字符。
 *
 * 基线证据（`baseline.js`）和 checks runner（`checks.js`）共用同一套语义，
 * 避免「验收 glob」与「scope glob」口径漂移。
 */

const REGEXP_SPECIAL = /[.+^${}()|[\]\\]/g

/**
 * glob → 全串正则。
 *
 * @param {string} glob
 * @returns {RegExp}
 */
export function globToRegExp(glob) {
  const pattern = String(glob).replace(/\\/g, '/')
  let source = ''
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        source += '.*'
        i++
      } else {
        source += '[^/]*'
      }
    } else if (ch === '?') {
      source += '[^/]'
    } else {
      source += ch.replace(REGEXP_SPECIAL, '\\$&')
    }
  }
  return new RegExp(`^${source}$`)
}

/**
 * 把 scope（glob 数组，缺省 `[]` = 什么都不属于本节点）编译成谓词。
 *
 * @param {string[]|string|null|undefined} scope
 * @returns {(path: string) => boolean}
 */
export function compileScope(scope) {
  const patterns = (Array.isArray(scope) ? scope : scope == null ? [] : [scope])
    .filter((glob) => typeof glob === 'string' && glob.length > 0)
  if (patterns.length === 0) return () => false
  const matchers = patterns.map(globToRegExp)
  return (path) => matchers.some((matcher) => matcher.test(path))
}
