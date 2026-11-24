#!/usr/bin/env node
/**
 * 计划稳定性探针：比较同一工作区/同一需求下多个项目的计划结构是否可复现。
 *
 * 用法（离线，只读 `~/.dsh/storages/orchestrator.json`）：
 *
 *   node scripts/plan-stability-compare.mjs <projectId> <projectId> [...]
 *   node scripts/plan-stability-compare.mjs --names 稳定性验收D 稳定性验收E 稳定性验收F
 *   node scripts/plan-stability-compare.mjs --storage /path/orchestrator.json <id...>
 *
 * 输出每个项目的节点/任务/阶段/需求汇总，以及两两 Jaccard：
 *   - nodeIdJaccard：非系统节点 id 集合
 *   - taskIdJaccard：task id 集合（决定 merge 是否复用同一任务）
 *   - scopeJaccard：任务写范围划分（决定任务边界是否一致）
 *
 * 判定参考（3 个全新项目、同一需求）：taskCount 一致、三组 Jaccard 均 = 1.000
 * 表示「任务边界与 id 完全可复现」；< 0.9 说明拆分仍在漂移。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
let storagePath = path.join(os.homedir(), '.dsh', 'storages', 'orchestrator.json')
const byName = []
const byId = []
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index]
  if (arg === '--storage' && typeof args[index + 1] === 'string') {
    storagePath = args[index + 1]
    index += 1
  } else if (arg === '--names') {
    for (index += 1; index < args.length && !args[index].startsWith('--'); index += 1) byName.push(args[index])
    index -= 1
  } else if (arg.startsWith('--')) {
    // ignore unknown flags
  } else {
    byId.push(arg)
  }
}

if (byId.length === 0 && byName.length === 0) {
  console.error('usage: node scripts/plan-stability-compare.mjs [--names] <projectId|projectName> [...]')
  process.exit(2)
}

let raw
try {
  raw = JSON.parse(fs.readFileSync(storagePath, 'utf8'))
} catch (error) {
  console.error(`cannot read storage: ${storagePath}: ${error.message}`)
  process.exit(2)
}

const tables = raw.tables ?? {}
const projects = Object.values(tables.projects ?? {})
const nodes = Object.values(tables.nodes ?? {})
const requirements = Object.values(tables.requirements ?? {})
const edges = Object.values(tables.edges ?? {})

const resolve = (selector) => projects.find((project) => project.id === selector || project.name === selector)

function planOf(project) {
  const list = nodes
    .filter((node) => node.projectId === project.id && node.system !== true)
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
  const tasks = list.filter((node) => node.kind === 'task')
  const phases = list.filter((node) => node.kind === 'phase').map((node) => node.id).sort()
  const requirementIds = [...new Set(tasks.flatMap((task) => (Array.isArray(task.requirementIds) ? task.requirementIds : [])))].sort()
  const declared = requirements.filter((requirement) => requirement.projectId === project.id)
  const taskScopes = tasks.map((task) => (Array.isArray(task.scope) ? [...task.scope].sort() : []))
  return {
    id: project.id,
    name: project.name,
    planVersion: project.planVersion ?? 0,
    status: project.status,
    nodeCount: list.length,
    taskCount: tasks.length,
    phases,
    requirementIds,
    declaredRequirements: declared.length,
    nodeIds: list.map((node) => node.id).sort(),
    taskIds: tasks.map((task) => task.id).sort(),
    taskScopes,
    tasks: tasks.map((task) => ({
      id: task.id,
      cat: task.cat ?? null,
      name: task.name,
      parentId: task.parentId ?? null,
      scope: Array.isArray(task.scope) ? task.scope : [],
      requirementIds: Array.isArray(task.requirementIds) ? task.requirementIds : [],
      acceptanceCount: Array.isArray(task.acceptance) ? task.acceptance.length : 0,
    })),
    edges: edges.filter((edge) => edge.projectId === project.id).map((edge) => `${edge.from}->${edge.to}`).sort(),
  }
}

const jaccard = (left, right) => {
  const a = new Set(left)
  const b = new Set(right)
  if (a.size === 0 && b.size === 0) return 1
  let intersection = 0
  for (const item of a) if (b.has(item)) intersection += 1
  return intersection / (a.size + b.size - intersection)
}
const partitionKey = (scopes) => JSON.stringify(scopes)

const selected = [...byId.map(resolve), ...byName.map(resolve)].filter((project) => project !== undefined)
const missing = [...byId, ...byName].filter((selector) => resolve(selector) === undefined)
if (missing.length > 0) console.error(`unknown project(s): ${missing.join(', ')}`)

const plans = selected.map(planOf)
for (const plan of plans) {
  console.log(`== ${plan.name} (${plan.id}) planVersion=${plan.planVersion} status=${plan.status}`)
  console.log(`   nodes=${plan.nodeCount} tasks=${plan.taskCount} phases=[${plan.phases.join(', ')}]`)
  console.log(`   requirements=${plan.declaredRequirements} referenced=[${plan.requirementIds.join(', ')}]`)
  console.log(`   taskIds=[${plan.taskIds.join(', ')}]`)
  console.log(`   scopes=${JSON.stringify(plan.taskScopes)}`)
}
let failures = 0
for (let i = 0; i < plans.length; i += 1) {
  for (let j = i + 1; j < plans.length; j += 1) {
    const left = plans[i]
    const right = plans[j]
    const nodeIdJaccard = jaccard(left.nodeIds, right.nodeIds)
    const taskIdJaccard = jaccard(left.taskIds, right.taskIds)
    const scopeJaccard = jaccard(left.taskScopes.map(partitionKey), right.taskScopes.map(partitionKey))
    const sameCount = left.taskCount === right.taskCount
    const stable = sameCount && taskIdJaccard >= 0.9 && scopeJaccard >= 0.9
    if (!stable) failures += 1
    console.log(
      `pair ${left.name} vs ${right.name}: taskCount=${left.taskCount}/${right.taskCount}`,
      `nodeIdJaccard=${nodeIdJaccard.toFixed(3)}`,
      `taskIdJaccard=${taskIdJaccard.toFixed(3)}`,
      `scopeJaccard=${scopeJaccard.toFixed(3)}`,
      stable ? 'STABLE' : 'DRIFT',
    )
  }
}
console.log(failures === 0 ? 'RESULT: stable' : `RESULT: drift (${failures} pair(s))`)
process.exit(failures === 0 && missing.length === 0 ? 0 : 1)
