import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { Library } from '../src/main/library.ts'
import type { HttpResult } from '../src/main/network.ts'

const repo = 'sample/zhaowen'
const assetName = 'Zhaowen-Setup-1.10.0-x64.exe'
const assetURL = `https://github.com/${repo}/releases/download/v1.10.0/${assetName}`
const url = `https://api.github.com/repos/${repo}/releases/latest`
const file = Buffer.alloc(1024 * 1024 + 2, 13)
file.write('MZ')
file.writeInt32LE(128, 60)
file.write('PE\0\0', 128)
file.writeUInt16LE(0x14c, 132)
const digest = `sha256:${createHash('sha256').update(file).digest('hex')}`
const asset = { name: assetName, browser_download_url: assetURL, digest, size: file.length, state: 'uploaded' }
const release = {
  tag_name: 'v1.10.0',
  draft: false,
  prerelease: false,
  body: '更新说明\n第二行',
  html_url: `https://github.com/${repo}/releases/tag/v1.10.0`,
  assets: [asset],
}
const reply = (body: unknown, status = 200): HttpResult => ({
  status,
  url,
  headers: {},
  bytes: Buffer.from(JSON.stringify(body)),
  text: () => JSON.stringify(body),
})
async function updates() {
  assert.ok(existsSync('src/main/updates.ts'), '缺少应用更新检查与安装流程')
  return import('../src/main/updates.ts')
}
test('只认明确绑定的 GitHub 仓库和稳定版本，按三段数字比较，草稿和预发布不能成为更新', async () => {
  const { repositoryName, parseRelease } = await updates()
  assert.equal(repositoryName('https://github.com/sample/zhaowen.git'), repo)
  assert.equal(repositoryName('Sample/ZhaoWen/'), 'Sample/ZhaoWen')
  for (const bad of [
    'owner/../project',
    'owner/a/b',
    'user@github.com:repo/test',
    'https://github.com.evil.test/a/b',
    'https://github.com/o/r?oauth=test',
    'http://github.com/o/r',
    'a/b#branch',
    'a//b',
    'a/.',
    'x/..',
    'a/b%2F..',
    '../x',
    'a b/c',
  ])
    assert.throws(() => repositoryName(bad))
  const newer = parseRelease(release, repo, '1.9.9')
  assert.equal(newer?.version, '1.10.0')
  assert.equal(newer?.notes, release.body)
  assert.equal(parseRelease(release, repo, '1.10.0'), undefined)
  assert.equal(parseRelease(release, repo, '2.0.0'), undefined)
  for (const patch of [
    { draft: true },
    { prerelease: true },
    { tag_name: 'v1.10.0-beta.1' },
    { tag_name: '1.2' },
    { tag_name: 'v01.10.0' },
    { html_url: 'https://example.org/o/r/releases/tag/v1.10.0' },
  ])
    assert.throws(() => parseRelease({ ...release, ...patch }, repo, '1.0.0'))
})

test('发现新版本但附件、来源路径、摘要、体积不可信时只显示提醒，绝不执行', async () => {
  const { parseRelease } = await updates()
  for (const changed of [
    { digest: null },
    { digest: 'sha256:bad' },
    { size: NaN },
    { size: 9999999999 },
    { size: -1 },
    { state: 'new' },
    { browser_download_url: 'https://github.com/other/repo/releases/download/v1.10.0/' + assetName },
    { browser_download_url: assetURL + '?key=bad' },
    { name: 'setup.bat' },
    { name: 'Zhaowen-Setup-1.10.0-arm64.exe' },
  ]) {
    assert.equal(
      parseRelease({ ...release, assets: [{ ...asset, ...changed }] }, repo, '1.0.0')?.installer,
      undefined,
    )
  }
  assert.equal(parseRelease({ ...release, assets: [asset, asset] }, repo, '1.0.0')?.installer, undefined)
  assert.equal(parseRelease({ ...release, assets: [] }, repo, '1.0.0')?.version, '1.10.0')
})

test('新版本检查没有默认仓库时不联网；有仓库时合并并发操作，后台每天一次，手动可查', async t => {
  const { Updater } = await updates()
  const db = new Library(':memory:')
  const path = mkdtempSync(join(tmpdir(), 'updates-'))
  t.after(() => {
    db.close()
    rmSync(path, { recursive: true, force: true })
  })
  let checks = 0,
    found = 0,
    install = 0,
    now = 1_800_000_000_000
  const task = new Updater(db, {
    directory: path,
    current: '1.0.0',
    packaged: true,
    repository: '',
    time: () => now,
    send: async (u, o) => {
      assert.equal(u, url)
      assert.equal(o?.maxRedirects, 0)
      checks++
      return reply(release)
    },
    changed: () => {},
    available: () => {
      found++
    },
    launch: async () => {
      install++
    },
  })
  assert.equal((await task.check(true)).status, 'unconfigured')
  assert.equal(checks, 0)
  task.configure(repo, true)
  await Promise.all([task.check(false), task.check(false), task.check(true)])
  assert.equal(checks, 1)
  assert.equal(found, 1)
  assert.equal(install, 0)
  assert.equal(task.state().status, 'available')
  assert.equal(task.state().latest, '1.10.0')
  assert.ok(!JSON.stringify(task.state()).includes(assetURL))
  now += 1000
  await task.check(false)
  assert.equal(checks, 1)
  now += 86400000
  await task.check(false)
  assert.equal(checks, 2)
  assert.equal(found, 1)
  await task.check(true)
  assert.equal(checks, 3)
  task.configure(repo, false)
  now += 86400000
  await task.check(false)
  assert.equal(checks, 3)
  task.close()
})
test('安装前重新校验版本、来源、字节数和 SHA-256；只把验证后的本机安装文件交给启动器', async t => {
  const { Updater, installerArgs } = await updates()
  const db = new Library(':memory:')
  const path = mkdtempSync(join(tmpdir(), 'upgrade-'))
  t.after(() => {
    db.close()
    rmSync(path, { recursive: true, force: true })
  })
  let called = 0,
    mode = 'broken',
    downloaded = 0
  const client = new Updater(db, {
    directory: path,
    current: '1.9.0',
    packaged: true,
    repository: repo,
    send: async (u, o) => {
      if (u === url) return reply(release)
      assert.equal(u, assetURL)
      downloaded++
      assert.equal(
        o!.redirectAllowed!(
          new URL('https://release-assets.githubusercontent.com/github-production-release-asset/1/blob'),
        ),
        true,
      )
      for (const loc of [
        'https://other.site/download',
        'https://github.com/other/repo',
        'http://release-assets.githubusercontent.com/p',
        'https://release-assets.githubusercontent.com:9443/b',
      ])
        assert.equal(o!.redirectAllowed!(new URL(loc)), false)
      const bytes = Buffer.from(file)
      if (mode === 'broken') bytes[bytes.length - 1] ^= 0xff
      if (o?.onChunk) {
        await o.onChunk(bytes)
        return { status: 200, url: u, headers: {}, bytes: new Uint8Array(0), text: () => '' }
      }
      return { status: 200, url: u, headers: {}, bytes, text: () => '' }
    },
    changed: () => {},
    available: () => {},
    launch: async p => {
      assert.ok(p.startsWith(path))
      assert.equal(readFileSync(p).equals(file), true)
      called++
    },
  })
  assert.equal(client.state().locked, true)
  assert.throws(() => client.configure('another/zhaowen', true))
  await assert.rejects(() => client.install('1.10.0'))
  assert.equal(called, 0)
  await client.check(true)
  await assert.rejects(() => client.install('2.0.0'))
  assert.equal(downloaded, 0)
  await assert.rejects(() => client.install('1.10.0'), /校验/)
  assert.equal(called, 0)
  assert.equal(
    readdirSync(path, { recursive: true }).some(p => String(p).endsWith('.exe')),
    false,
  )
  mode = 'valid'
  await client.check(true)
  await client.install('1.10.0')
  assert.equal(called, 1)
  assert.equal(downloaded, 2)
  assert.deepEqual(installerArgs, ['/S', '/currentuser', '--updated', '--force-run', '--no-desktop-shortcut'])
  assert.equal(client.state().status, 'installing')
})
test('GitHub 失效、无正式版本、限流分开提示，开发构建不能执行更新', async t => {
  const { Updater } = await updates()
  const db = new Library(':memory:')
  t.after(() => db.close())
  let status = 404
  const service = new Updater(db, {
    directory: tmpdir(),
    current: '1.0.0',
    repository: repo,
    packaged: false,
    send: async () => reply(status === 200 ? release : { error: 'private-response-should-not-appear' }, status),
    launch: async () => {
      throw Error('forbidden')
    },
    changed: () => {},
    available: () => {},
  })
  assert.match((await service.check(true)).message, /公开|正式/)
  status = 429
  assert.match((await service.check(true)).message, /限流/)
  status = 503
  assert.doesNotMatch((await service.check(true)).message, /private-response/)
  status = 200
  assert.equal((await service.check(true)).latest, '1.10.0')
  await assert.rejects(() => service.install('1.10.0'), /正式版/)
})

test('重启以后仍能提醒新版；同一标签替换了安装包时必须重新确认，不能用新包偷换旧提示', async t => {
  const { Updater } = await updates()
  const path = mkdtempSync(join(tmpdir(), 'cw-pinned-'))
  t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 5 }))
  const db = new Library(':memory:')
  t.after(() => db.close())
  const hooks = {
    current: '1.0.0',
    repository: repo,
    directory: path,
    packaged: true,
    changed: () => {},
    available: () => {},
    launch: async () => {
      throw Error('不能安装')
    },
  }
  const orig = new Updater(db, { ...hooks, send: async () => reply(release) })
  await orig.check(true)
  orig.close()
  let downloads = 0
  const reopen = new Updater(db, {
    ...hooks,
    send: async input => {
      if (input !== url) downloads++
      return reply({ ...release, assets: [{ ...asset, digest: `sha256:${'c'.repeat(64)}` }] })
    },
  })
  assert.equal(reopen.state().latest, '1.10.0')
  assert.equal(reopen.state().canInstall, true)
  await assert.rejects(() => reopen.install('1.10.0'), /变化/)
  assert.equal(downloads, 0)
})

test('取消部分下载时不保留可执行文件、未完成文件或伪成功标记', async t => {
  const { Updater } = await updates()
  const path = mkdtempSync(join(tmpdir(), 'cw-abort-'))
  t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 5 }))
  const db = new Library(':memory:')
  t.after(() => db.close())
  let launched = false
  const task = new Updater(db, {
    directory: path,
    current: '1.0.0',
    repository: repo,
    packaged: true,
    changed: () => {},
    available: () => {},
    launch: async () => {
      launched = true
    },
    send: async (input, opts) => {
      if (input === url) return reply(release)
      await opts!.onChunk!(file.subarray(0, 500))
      task.cancel()
      return { ...reply({}), url: input }
    },
  })
  await task.check(true)
  await assert.rejects(() => task.install('1.10.0'), /取消/)
  assert.equal(launched, false)
  assert.deepEqual(readdirSync(path), [])
})

test('部分下载超时后提示手动入口，不重下载、不安装；发布页限定当前可信仓库', async t => {
  const { Updater } = await updates()
  const { NetworkError } = await import('../src/main/network.ts')
  const db = new Library(':memory:')
  const path = mkdtempSync(join(tmpdir(), 'cw-releases-'))
  t.after(() => {
    db.close()
    rmSync(path, { recursive: true, force: true, maxRetries: 5 })
  })
  let downloads = 0
  const client = new Updater(db, {
    directory: path,
    current: '1.0.0',
    packaged: true,
    repository: '',
    changed: () => {},
    available: () => {},
    launch: async () => assert.fail('不能安装未完成的文件'),
    send: async (input, opts) => {
      if (input === url) return reply(release)
      downloads++
      await opts!.onChunk!(file.subarray(0, 4096))
      throw new NetworkError('timeout')
    },
  })
  client.configure(repo, true)
  await client.check()
  await assert.rejects(() => client.install('1.10.0'), /下载超时/)
  assert.equal(client.state().canInstall, false)
  assert.equal(client.state().latest, '1.10.0')
  assert.deepEqual(readdirSync(path), [])
  assert.equal(downloads, 1)
  assert.equal(client.releasePage(), 'https://github.com/sample/zhaowen/releases/latest')
  client.configure('another/reader', false)
  assert.equal(client.releasePage(), 'https://github.com/another/reader/releases/latest')
  client.configure('', false)
  assert.throws(() => client.releasePage(), /仓库/)
})
