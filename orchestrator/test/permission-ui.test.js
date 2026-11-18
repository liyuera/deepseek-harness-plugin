import test from 'node:test'
import assert from 'node:assert/strict'
import { isPermissionTriggerLabel } from '../src/shared/permission-ui.js'

test('matches the Chinese access-mode trigger label', () => {
  assert.equal(isPermissionTriggerLabel('访问模式，当前：工作区内修改'), true)
  assert.equal(isPermissionTriggerLabel('权限'), true)
})

test('matches the English (and other locale) access-mode trigger labels', () => {
  assert.equal(isPermissionTriggerLabel('Access mode, current: Workspace Write'), true)
  assert.equal(isPermissionTriggerLabel('Access mode, current: Read Only'), true)
})

test('does not match ordinary chat button labels', () => {
  for (const label of [
    '发送消息',
    'Send message',
    '设置',
    'Settings',
    '打开对话面板（O）',
    '收起对话框',
    '',
    undefined,
    null,
  ]) {
    assert.equal(isPermissionTriggerLabel(label), false, `should not match ${String(label)}`)
  }
})
