#!/usr/bin/env node
/**
 * S7：离线校验审计日志哈希链（`~/.dsh/orchestrator/logs` 或指定根目录）。
 *
 * 用法：
 *   node scripts/verify-audit-chain.mjs [root]
 * 退出码：0=链完好；1=有断链/篡改；2=运行错误。
 */
import { DEFAULT_AUDIT_ROOT, verifyAuditChain } from '../src/host/audit-files.js'

const root = process.argv[2] ?? DEFAULT_AUDIT_ROOT
try {
  const result = await verifyAuditChain({ root })
  for (const item of result.broken.slice(0, 20)) {
    console.log(`FAIL ${item.path}:${item.line} ${item.reason}`)
  }
  console.log(`${result.ok ? 'PASS' : 'FAIL'} audit chain (files=${result.files}, lines=${result.lines}, broken=${result.broken.length})`)
  console.log(`RESULT ok=${result.ok} files=${result.files} lines=${result.lines} broken=${result.broken.length}`)
  process.exitCode = result.ok ? 0 : 1
} catch (error) {
  console.error(`ERROR ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 2
}
