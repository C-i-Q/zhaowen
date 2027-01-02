import assert from 'node:assert/strict'
import { createReadStream, existsSync, mkdtempSync, rmSync, mkdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { listPackage, extractFile } from '@electron/asar'
import { stableVersion } from '../../src/shared/release.ts'
import { runReading } from './reading.mjs'
import { runSearchReturn } from './search-return.mjs'
import { runSavedPagination } from './saved-pagination.mjs'
import { runTrackedSearch } from './tracked-search.mjs'
import { runBatchRefresh } from './batch-refresh.mjs'
import { runUnread } from './unread.mjs'
import { runUpdates, runUpdateBadge } from './updates.mjs'
import { runTranslation, runBilingualDigest } from './translation.mjs'
import { runModelContract } from './curate.mjs'
import { runTopic } from './topic.mjs'
import { runCommunity } from './community.mjs'
import { runCommunityTranslation } from './community-translation.mjs'

const release = resolve('release')
assert.ok(existsSync(release), '发行目录尚未创建')
mkdirSync(resolve('test-results'), { recursive: true })
const version = stableVersion(JSON.parse(readFileSync('package.json', 'utf8')).version)
const setup = `Zhaowen-Setup-${version}-x64.exe`
const zip = `Zhaowen-${version}-x64.zip`
for (const name of [setup, zip]) assert.ok(existsSync(join(release, name)), `缺少当前版本的 ${name}`)
const sums = readFileSync(join(release, 'SHA256SUMS.txt'), 'utf8').trim().split(/\r?\n/)
for (const name of [setup, zip]) {
  const hash = createHash('sha256')
  for await (const part of createReadStream(join(release, name))) hash.update(part)
  assert.ok(sums.includes(`${hash.digest('hex')}  ${name}`), `${name} 与发布摘要不符`)
}
const out = mkdtempSync(resolve('test-results', '朝闻 独立解压 '))
const seven = resolve('node_modules/7zip-bin/win/x64/7za.exe')
const fullSeven = resolve('node_modules/electron-winstaller/vendor/7z-x64.exe')
try {
  execFileSync(fullSeven, ['t', '-tNsis', join(release, setup)], { stdio: 'pipe' })
  execFileSync(fullSeven, ['e', '-tNsis', join(release, setup), '$PLUGINSDIR\\app-64.7z', '-o' + out, '-y'], {
    stdio: 'pipe',
  })
  const payload = join(out, 'app-64.7z')
  assert.ok(existsSync(payload), '安装程序缺失 x64 应用载荷')
  const installed = join(out, '安装包 内嵌程序')
  mkdirSync(installed)
  execFileSync(seven, ['x', payload, '-o' + installed, '-y'], { stdio: 'pipe' })
  execFileSync(seven, ['x', join(release, zip), '-o' + out, '-y'], { stdio: 'pipe' })
  const contents = listPackage(join(out, 'resources', 'app.asar'))
  const metadata = JSON.parse(extractFile(join(out, 'resources', 'app.asar'), 'package.json').toString('utf8'))
  assert.equal(metadata.version, version)
  assert.equal(metadata.main, 'out/main.cjs')
  assert.ok(contents.some(f => f.endsWith('main.cjs')))
  assert.ok(contents.some(f => f.endsWith('THIRD-PARTY-NOTICES.txt')))
  assert.ok(
    contents.every(f => /^[/\\](?:package\.json|out(?:[/\\]|$))/.test(f)),
    '打包清单包含非运行文件',
  )
  assert.ok(
    !contents.some(f => /\.superpowers|\.env|\.sqlite|\.log|tests|fixture|node_modules|\.map$/i.test(f)),
  )
  console.log('asar 内容', contents)
  for (const path of [out, installed]) {
    assert.ok(!existsSync(join(path, 'resources', 'default_app.asar')), '必须排除 Electron 开发示例')
    const exe = readFileSync(join(path, '朝闻.exe'))
    assert.equal(exe.readUInt16LE(exe.readUInt32LE(0x3c) + 4), 0x8664, '预期 PE x64')
    assert.deepEqual(
      readFileSync(join(path, 'resources', 'app.asar')),
      readFileSync(join(release, 'win-unpacked', 'resources', 'app.asar')),
    )
  }
  await runReading({ executablePath: join(out, '朝闻.exe'), label: 'portable' })
  await runSearchReturn(join(out, '朝闻.exe'))
  await runSavedPagination(join(out, '朝闻.exe'))
  await runTrackedSearch(join(out, '朝闻.exe'))
  await runBatchRefresh(join(out, '朝闻.exe'))
  await runUnread(join(out, '朝闻.exe'))
  await runUpdates(join(out, '朝闻.exe'))
  await runUpdateBadge(join(out, '朝闻.exe'))
  await runTranslation(join(out, '朝闻.exe'))
  await runTranslation(join(out, '朝闻.exe'), true, 'article')
  await runBilingualDigest(join(out, '朝闻.exe'))
  await runModelContract(join(out, '朝闻.exe'))
  await runTopic(join(out, '朝闻.exe'))
  await runCommunity(join(out, '朝闻.exe'))
  await runCommunityTranslation(join(out, '朝闻.exe'))
  await runCommunity(join(installed, '朝闻.exe'))
  await runUnread(join(installed, '朝闻.exe'))
  await runReading({ executablePath: join(installed, '朝闻.exe'), label: 'nsis-content' })
} finally {
  rmSync(out, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
}
