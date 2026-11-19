#!/usr/bin/env node
/**
 * 兼容入口（P3-03）：基线快照实现已迁到 `src/host/engine/baseline.js`。
 *
 * 保留此文件是因为 `package.json` 的 `npm run baseline` 仍指向它；测试与 P3 引擎
 * 一律直接 import 新模块。这个脚本没有 CLI 输出（P0 起如此），只是模块可加载性冒烟。
 */
export { baseline, compare } from '../src/host/engine/baseline.js'
