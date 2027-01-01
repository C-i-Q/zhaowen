import { existsSync, mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { launch } from './reading.mjs'
import assert from 'node:assert/strict'

assert.ok(existsSync('scripts/provision.mjs'), '尚无一次性配置工具')
const dir = mkdtempSync(resolve('test-results', '系统加密验证 '))
const key = randomUUID()
try {
  const provision = () =>
    spawnSync(process.execPath, ['scripts/provision.mjs', '--self-test', dir], {
      env: { ...process.env, ZHAOWEN_ECNU_API_KEY: key },
      encoding: 'utf8',
      timeout: 45000,
    })
  const result = provision()
  assert.equal(result.status, 0, '写入隔离的 Windows 系统凭据失败')
  assert.ok(!result.stdout.includes(key) && !result.stderr.includes(key))
  assert.ok(readdirSync(join(dir, 'credentials')).length)
  const { app, win } = await launch(dir)
  try {
    const data = await win.evaluate(async () => {
      const s = await window.zhaowen.state()
      return {
        enabled: s.prefs.ai.enabled,
        model: s.prefs.ai.model,
        key: s.keys.ai,
        limit: s.prefs.analyzeLimit,
        usage: s.usage,
        network: s.prefs.autoRefresh,
        search: s.prefs.search.enabled,
      }
    })
    assert.deepEqual(data, {
      enabled: true,
      model: 'ecnu-plus',
      key: 'encrypted',
      limit: 0,
      usage: [],
      network: false,
      search: false,
    })
    assert.ok(!JSON.stringify(await win.evaluate(() => window.zhaowen.state())).includes(key))
  } finally {
    await app.close()
  }
  assert.equal(provision().status, 0, '重复运行应安全保留原配置')
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (f.isFile()) assert.ok(!readFileSync(join(f.parentPath, f.name)).includes(key), '用户目录存在明文测试值')
  }
  console.log('Windows safeStorage：独立 Electron 进程重新打开可用，未写入明文或启动自动推理。')
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
}
