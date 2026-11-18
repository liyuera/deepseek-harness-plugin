/**
 * 画布纯布局的测试（P1 Task 6）。
 *
 * `src/shared/layout.js` 是 client 内联布局逻辑的可测试副本：client.js 跑在浏览器
 * 模块加载器里，拿不到仓库相对 import，所以布局函数在 client 里内联了一份同名实现
 * （`layoutGraphInlined` / `relationsOfInlined` / `tierForZoomInlined`）。改规则时
 * 两处必须同步。
 *
 * 覆盖：列=深度（根 x=0，子列 x += 352）、父节点垂直居中于首末子节点、关系标记
 * （选中节点自身不在结果里，只标 up/down/sib/dim）、缩放档位（large/medium/small）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { layoutGraph, relationsOf, tierForZoom } from '../src/shared/layout.js'

const nodes = [
  { id: 'p', kind: 'project', parentId: null, name: '项目' },
  { id: 'a', kind: 'phase', parentId: 'p', name: 'A' },
  { id: 'b', kind: 'phase', parentId: 'p', name: 'B' },
  { id: 'a1', kind: 'feature', parentId: 'a', name: 'A1' },
  { id: 'b1', kind: 'feature', parentId: 'b', name: 'B1' },
]
const edges = [{ id: 'e1', from: 'a1', to: 'b1', type: 'depends' }]
const heights = Object.fromEntries(nodes.map(n => [n.id, 136]))

test('layout puts root left and children in next column', () => {
  const { positions, bounds } = layoutGraph({ nodes, edges, cardHeights: heights })
  assert.equal(positions.get('p').x, 0)
  assert.equal(positions.get('a').x, 352)
  assert.equal(positions.get('a1').x, 704)
  assert.ok(bounds.w > 0 && bounds.h > 0)
})

test('parent is vertically centered over children', () => {
  const { positions } = layoutGraph({ nodes, edges, cardHeights: heights })
  const childCenter = (positions.get('a').y + positions.get('b').y + 136) / 2
  assert.ok(Math.abs((positions.get('p').y + 68) - childCenter) < 1)
})

test('relationsOf marks only depends edges (selected node absent from map)', () => {
  const rel = relationsOf('a1', { nodes, edges })
  assert.equal(rel.has('a1'), false)
  assert.equal(rel.get('a'), 'up')
  assert.equal(rel.get('b1'), 'down')
  assert.equal(rel.get('p'), 'dim')
})

test('zoom tiers', () => {
  assert.equal(tierForZoom(0.8), 'large')
  assert.equal(tierForZoom(0.6), 'medium')
  assert.equal(tierForZoom(0.4), 'small')
})

test('sibling subtrees keep a 26px vertical gap', () => {
  const { positions } = layoutGraph({ nodes, edges, cardHeights: heights })
  // a 的子树高 136（叶子 a1），b 从 a.y + 136 + 26 开始。
  assert.equal(positions.get('b').y, positions.get('a').y + 136 + 26)
  assert.equal(positions.get('b1').y, positions.get('b').y)
})

test('collapsed container hides its subtree from the layout', () => {
  const collapsed = nodes.map(node => (node.id === 'a' ? { ...node, collapsed: true } : node))
  const { positions } = layoutGraph({ nodes: collapsed, edges, cardHeights: heights })
  assert.equal(positions.has('a1'), false, '折叠容器的子节点不应参与布局')
  assert.ok(positions.has('a'), '折叠容器自身仍要渲染')
  // 兄弟子树不受影响（b 仍从 0 + 136 + 26 开始）。
  assert.equal(positions.get('b').y, 136 + 26)
  assert.equal(positions.get('b1').y, positions.get('b').y)
})
