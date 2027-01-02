import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { defaults } from '../src/shared/types.ts'

test('IPC 只接受白名单业务参数，拒绝畸形订阅、越界刷新、任意地址打开和明文配置', async () => {
  assert.ok(existsSync('src/shared/contract.ts'), '缺少受限的预加载业务契约')
  const { validateInput, methods, validateOutput } = await import('../src/shared/contract.ts')
  assert.ok(!Object.keys(methods).some(k => /execute|sql|shell|send|eval|invoke|fetch|openUrl/i.test(k)))
  assert.throws(() => validateInput('openOriginal', 'file:///C:/private.txt'))
  assert.throws(() => validateInput('openOriginal', 'https://example.org/'))
  assert.equal(validateInput('openReleases', undefined), undefined)
  assert.throws(() => validateInput('openReleases', 'https://example.org/'))
  assert.throws(() => validateInput('openReleases', { repository: 'other/reader' }))
  assert.throws(() => validateInput('preferences', { intervalMinutes: -10 }))
  assert.deepEqual(validateInput('preferences', { publicProxy: 'system' }), { publicProxy: 'system' })
  assert.throws(() => validateInput('preferences', { publicProxy: 'http://example.org:3128' }))
  assert.throws(() => validateInput('preferences', { ai: { ...defaults.ai, apiKey: 'forbidden' } }))
  assert.throws(() => validateInput('preferences', { morning: '26:70' }))
  assert.throws(() => validateInput('act', { id: 'e', action: 'run', active: true }))
  assert.throws(() => validateInput('putTopic', { name: '', intervalMinutes: 1 }))
  assert.throws(() => validateInput('list', { q: 'x'.repeat(10000) }))
  assert.deepEqual(validateInput('list', { mode: 'home', unreadOnly: true }), {
    mode: 'home',
    unreadOnly: true,
  })
  assert.throws(() => validateInput('list', { mode: 'home', unreadOnly: 'true' }))
  assert.throws(() => validateOutput('state', { prefs: defaults, token: 'forbidden' }))
  assert.throws(() => validateOutput('list', [{ id: 'bad', title: 'x', origins: [] }]))
  assert.deepEqual(validateInput('preferences', { intervalMinutes: 60 }), { intervalMinutes: 60 })
  assert.deepEqual(validateInput('act', { id: 'e', action: 'read', active: true }), {
    id: 'e',
    action: 'read',
    active: true,
  })
})
