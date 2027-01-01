import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ecnuBase } from '../src/shared/types.ts'

const unavailable = {
  isEncryptionAvailable: () => false,
  encryptString: () => {
    throw new Error('unexpected')
  },
  decryptString: () => '',
}
const protectedByOS = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from([...s].reverse().join('')),
  decryptString: (b: Buffer) => [...b.toString()].reverse().join(''),
}
test('凭据仅在主进程可用，绑定原服务地址，不写明文，重启后可以读取与清除', async t => {
  assert.ok(existsSync('src/main/secrets.ts'), '缺少系统凭据存储')
  const { Vault } = await import('../src/main/secrets.ts')
  const dir = mkdtempSync(join(tmpdir(), 'cw-vault-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const key = randomUUID()
  const vault = new Vault(dir, protectedByOS)
  assert.equal(vault.save('ai', ecnuBase, key), 'encrypted')
  assert.equal(vault.status('ai', ecnuBase), 'encrypted')
  for (const f of readdirSync(dir)) assert.equal(readFileSync(join(dir, f)).includes(key), false)
  const again = new Vault(dir, protectedByOS)
  assert.equal(again.read('ai', ecnuBase), key)
  assert.equal(again.read('ai', 'https://example.org/v1'), undefined)
  assert.equal(again.read('fast', ecnuBase), undefined)
  assert.ok(!JSON.stringify(again).includes(key))
  again.clear('ai')
  assert.equal(new Vault(dir, protectedByOS).status('ai', ecnuBase), 'missing')
})
test('系统保护不可用时不落盘，重新启动不保留密钥', async t => {
  assert.ok(existsSync('src/main/secrets.ts'), '缺少会话级凭据')
  const { Vault } = await import('../src/main/secrets.ts')
  const dir = mkdtempSync(join(tmpdir(), 'cw-session-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const vault = new Vault(dir, unavailable)
  const key = randomUUID()
  assert.equal(vault.save('ai', ecnuBase, key), 'memory')
  assert.equal(vault.read('ai', ecnuBase), key)
  assert.deepEqual(readdirSync(dir), [])
  assert.equal(new Vault(dir, protectedByOS).status('ai', ecnuBase), 'missing')
})
