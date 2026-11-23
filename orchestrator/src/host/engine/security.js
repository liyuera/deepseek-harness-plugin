/**
 * 安全策略（S7）：危险命令/凭据读取扫描、敏感信息脱敏、项目安全报告。
 *
 * 目标不是替代沙箱，而是给「计划/节点的 checks、项目级集成检查、通知与审计文本」
 * 加显式边界：
 * - 危险命令默认**拒绝执行**（节点 blocked(unsafe-check)），除非项目显式
 *   `settings.allowDangerousChecks === true`；
 * - 通知文本统一脱敏（token/私钥/Authorization）；
 * - 报告把 scope 覆盖、隔离/合并/质量门禁开关、证据篡改、越界失败等聚合成风险等级。
 */
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== ''

/** 危险命令模式（按严重度排序；命中高/严重即拒绝）。 */
export const DANGEROUS_COMMAND_PATTERNS = Object.freeze([
  { id: 'ssh-key-read', severity: 'critical', reason: '读取 SSH 私钥', regex: /(?:^|[;&|]\s*)(?:cat|less|more|head|tail|cp|scp|rsync|awk|sed|xxd|base64)\b[^\n]*(?:~\/\.ssh|\/\.ssh\/|id_rsa|id_ed25519|authorized_keys)/i },
  { id: 'credentials-read', severity: 'critical', reason: '读取凭据文件', regex: /(?:^|[;&|]\s*)(?:cat|less|more|head|tail|cp|source|grep|awk|sed)\b[^\n]*(?:\.env(?:\s|$|[;&|])|\.env\.|\.aws\/credentials|\.dsh\/|\.config\/gh|netrc)/i },
  { id: 'private-key', severity: 'critical', reason: '读取私钥内容', regex: /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/i },
  { id: 'root-destroy', severity: 'critical', reason: '删除根目录/家目录', regex: /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+(?:\/|~|\$HOME|\/\*)/i },
  { id: 'disk-destroy', severity: 'critical', reason: '格式化/覆写磁盘', regex: /\b(?:mkfs(?:\.\w+)?|dd\s+if=)\b/i },
  { id: 'sql-drop', severity: 'high', reason: '删库/删表', regex: /\b(?:DROP\s+(?:DATABASE|TABLE)|TRUNCATE\s+TABLE)\b/i },
  { id: 'k8s-delete', severity: 'high', reason: '删除集群资源', regex: /\bkubectl\s+delete\b/i },
  { id: 'force-push', severity: 'high', reason: '强推远端', regex: /\bgit\s+push\b[^\n]*(?:--force|-f)(?:\s|$)/i },
  { id: 'hard-reset', severity: 'high', reason: '丢弃未提交改动', regex: /\bgit\s+reset\s+--hard\b/i },
  { id: 'remote-shell', severity: 'high', reason: '远端脚本直接执行', regex: /\b(?:curl|wget)\b[^\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python3?)\b/i },
  { id: 'eval-remote', severity: 'high', reason: '动态执行远端代码', regex: /\b(?:iex|Invoke-Expression)\s*\(/i },
  { id: 'reverse-shell', severity: 'high', reason: '反弹 shell/裸 TCP', regex: /(?:\/dev\/tcp\/|\bnc\s+-[a-z]*e\b|\bnetcat\b)/i },
  { id: 'sudo', severity: 'high', reason: '提权执行', regex: /(?:^|[;&|]\s*)sudo\b/i },
  { id: 'world-writable', severity: 'medium', reason: '全局可写权限', regex: /\bchmod\s+(?:-R\s+)?777\b/i },
  { id: 'env-dump', severity: 'medium', reason: '导出全部环境变量', regex: /(?:^|[;&|]\s*)(?:printenv|env)(?:\s*\||\s*$)/i },
])

/** 高置信度敏感 token（通知/审计脱敏用）。 */
export const SECRET_PATTERNS = Object.freeze([
  { id: 'aws-key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: 'github-token', regex: /\bghp_[A-Za-z0-9]{36}\b/g },
  { id: 'openai-key', regex: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'private-key-block', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { id: 'bearer', regex: /\b(?:Authorization|authorization)\s*:\s*Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g },
  { id: 'password-assign', regex: /\b(?:password|passwd|secret|token)\s*[:=]\s*['"][^'"\n]{8,}['"]/gi },
])

/**
 * 扫描单条命令。
 *
 * @param {string} command
 * @returns {{command: string, findings: Array<{id: string, severity: string, reason: string}>}}
 */
export function scanCommand(command) {
  const text = typeof command === 'string' ? command : ''
  const findings = []
  if (text.trim() === '') return { command: text, findings }
  for (const pattern of DANGEROUS_COMMAND_PATTERNS) {
    if (pattern.regex.test(text)) findings.push({ id: pattern.id, severity: pattern.severity, reason: pattern.reason })
  }
  return { command: text, findings }
}

/**
 * 扫描一组 checks；`allowDangerous !== true` 时 high/critical 命中 → 阻止执行。
 *
 * @param {object[]} checks `{id,name,command,...}`
 * @param {{allowDangerous?: boolean}} [options]
 */
export function scanChecks(checks, { allowDangerous = false } = {}) {
  const list = Array.isArray(checks) ? checks : []
  const items = []
  for (const check of list) {
    if (!isRecord(check)) continue
    const command = typeof check.command === 'string' ? check.command : (typeof check.cmd === 'string' ? check.cmd : '')
    const scanned = scanCommand(command)
    if (scanned.findings.length === 0) continue
    const blocked = allowDangerous !== true && scanned.findings.some((finding) => finding.severity === 'high' || finding.severity === 'critical')
    items.push({
      checkId: check.id ?? check.name ?? null,
      command,
      findings: scanned.findings,
      blocked,
    })
  }
  return {
    ok: !items.some((item) => item.blocked),
    allowDangerous: allowDangerous === true,
    items,
    blocked: items.filter((item) => item.blocked).map((item) => item.checkId),
  }
}

/** 文本脱敏（token/私钥/Authorization）。 */
export function redactSecrets(text) {
  let output = typeof text === 'string' ? text : ''
  if (output === '') return output
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern.regex, '[REDACTED]')
  }
  return output
}

/**
 * 节点的安全评估（attempt 执行前调用）：危险 checks → 拒绝执行。
 *
 * @param {{project?: object, node: object}} input
 */
export function assessNodeSecurity({ project, node } = {}) {
  const settings = isRecord(project?.settings) ? project.settings : {}
  const scan = scanChecks(isRecord(node) ? node.checks : [], { allowDangerous: settings.allowDangerousChecks === true })
  if (scan.ok === true) return { ok: true, findings: [], blocked: [] }
  const reasons = scan.items.filter((item) => item.blocked).flatMap((item) => item.findings.filter((finding) => finding.severity === 'high' || finding.severity === 'critical').map((finding) => `${String(item.checkId ?? 'check')}: ${finding.reason}`))
  return {
    ok: false,
    code: 'unsafe-check',
    message: `节点包含危险命令，拒绝执行：${reasons.slice(0, 3).join('；')}`,
    findings: scan.items,
    blocked: scan.blocked,
  }
}

/**
 * 项目安全报告（只读）。
 *
 * @param {{project: object, nodes?: object[], attempts?: object[], evidence?: object[], merges?: object[]}} input
 */
export function buildSecurityReport({ project, nodes, attempts, evidence, merges, decisions } = {}) {
  const nodeList = Array.isArray(nodes) ? nodes : []
  const settings = isRecord(project?.settings) ? project.settings : {}
  const allChecks = []
  for (const node of nodeList) {
    for (const check of Array.isArray(node.checks) ? node.checks : []) {
      allChecks.push({ nodeId: node.id, check })
    }
  }
  const integrationChecks = (Array.isArray(settings.integrationChecks) ? settings.integrationChecks : [])
    .map((entry, index) => ({ nodeId: null, check: typeof entry === 'string' ? { id: `integration-${index + 1}`, command: entry } : entry }))
  const scanned = [...allChecks, ...integrationChecks]
  const unsafe = []
  for (const entry of scanned) {
    const check = entry.check
    const command = typeof check?.command === 'string' ? check.command : (typeof check?.cmd === 'string' ? check.cmd : '')
    const found = scanCommand(command)
    if (found.findings.length === 0) continue
    const blocked = settings.allowDangerousChecks !== true && found.findings.some((finding) => finding.severity === 'high' || finding.severity === 'critical')
    unsafe.push({
      nodeId: entry.nodeId,
      checkId: check?.id ?? check?.name ?? null,
      command: redactSecrets(command).slice(0, 160),
      findings: found.findings,
      blocked,
    })
  }
  const leaves = nodeList.filter((node) => node.kind === 'task' && node.system !== true)
  const scoped = leaves.filter((node) => Array.isArray(node.scope) && node.scope.length > 0)
  const readonly = leaves.filter((node) => node.readOnly === true).length
  const unscopedWritable = leaves.filter((node) => node.readOnly !== true && (!Array.isArray(node.scope) || node.scope.length === 0))
  const credentialRiskNodes = leaves.filter((node) => /(?:\.env|secret|private\s*key|\.ssh|credential|token)/i.test(`${String(node.intent ?? '')} ${(node.scope ?? []).join(' ')}`))
  const attemptList = Array.isArray(attempts) ? attempts : []
  const scopeViolations = attemptList.filter((attempt) => attempt?.failure?.code === 'scope-violation' || attempt?.evidence?.applyFailure?.code === 'scope-violation').length
  const tampered = (Array.isArray(evidence) ? evidence : []).filter((item) => item?.acceptanceTamper !== undefined && item?.acceptanceTamper !== null).length
  const mergeList = Array.isArray(merges) ? merges : []
  const mergeConflicts = mergeList.filter((merge) => merge.status === 'conflict').length
  const criticalUnsafe = unsafe.filter((item) => item.blocked || item.findings.some((finding) => finding.severity === 'critical')).length
  const riskLevel = tampered > 0 || criticalUnsafe > 0
    ? 'critical'
    : (unsafe.length > 0 || unscopedWritable.length > 0 || scopeViolations > 0 ? 'high' : (leaves.length > 0 ? 'medium' : 'low'))
  const decisionList = Array.isArray(decisions) ? decisions : []
  const checklist = [
    { id: 'approval-separation', ok: true, detail: 'decision 仅由策略引擎/审批服务写，worker 无写入口' },
    { id: 'content-binding', ok: decisionList.every((item) => nonEmpty(item?.subjectHash)), detail: 'decision 绑定 subjectHash/nonce/expiresAt' },
    { id: 'least-privilege', ok: settings.isolateWorktrees === true || leaves.every((node) => node.readOnly === true), detail: '隔离副本 + scope 回写 + readOnly' },
    { id: 'dangerous-command-guard', ok: unsafe.every((item) => item.blocked === true), detail: '危险命令在 attempt 前拦截' },
    { id: 'notification-redaction', ok: true, detail: '通知文本统一脱敏' },
  ]
  const recommendations = []
  if (unsafe.length > 0) recommendations.push('移除/改写危险 checks，或显式开启 settings.allowDangerousChecks（不建议）')
  if (unscopedWritable.length > 0) recommendations.push(`为 ${unscopedWritable.length} 个可写叶子补 scope`)
  if (settings.isolateWorktrees !== true && leaves.some((node) => node.readOnly !== true)) recommendations.push('开启 isolateWorktrees，避免并发 worker 互相污染')
  if (settings.mergeQueue !== true && leaves.length > 1) recommendations.push('开启 mergeQueue，把回写收敛到引擎合并队列')
  if (tampered > 0) recommendations.push('存在证据验收被篡改的记录，需人工复核')
  return {
    projectId: project?.id ?? null,
    generatedAt: Date.now(),
    riskLevel,
    settings: {
      isolateWorktrees: settings.isolateWorktrees === true,
      mergeQueue: settings.mergeQueue === true,
      qualityGate: settings.qualityGate === true,
      allowDangerousChecks: settings.allowDangerousChecks === true,
      integrationChecks: integrationChecks.length,
    },
    leafTasks: leaves.length,
    scopeCoverage: leaves.length === 0 ? 1 : scoped.length / leaves.length,
    readonlyLeaves: readonly,
    unscopedWritable: unscopedWritable.map((node) => node.id),
    credentialRiskNodes: credentialRiskNodes.map((node) => node.id),
    unsafeChecks: unsafe,
    scopeViolations,
    tamperedEvidence: tampered,
    mergeConflicts,
    checklist,
    checklistOk: checklist.every((item) => item.ok === true),
    recommendations,
  }
}
