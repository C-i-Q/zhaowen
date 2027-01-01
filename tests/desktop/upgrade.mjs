// The release fixtures never enter the product. The temporary next version reuses
// the normal main/preload/UI bundles and writes a restart receipt in our test folder.
import { createHash } from 'node:crypto'
import {
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  watch,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { Library } from '../../src/main/library.ts'
import { Updater, launchInstaller } from '../../src/main/updates.ts'
import { seed } from './reading.mjs'

const require = createRequire(import.meta.url)
const { build, Platform, Arch } = require('electron-builder')
const yaml = require('js-yaml')

export async function buildUpgrade(root, version) {
  const projectDir = join(root, '下一版本')
  const profile = join(root, '重启 数据')
  const result = join(root, 'receipt.json')
  seed(profile)
  const database = new Library(join(profile, 'news.sqlite'))
  const [story] = database.stories()
  database.act(story.id, 'save', true)
  database.act(story.id, 'track', true)
  database.close()
  const next = version.split('.')
  next[2] = String(Number(next[2]) + 1)
  const nextVersion = next.join('.')
  mkdirSync(projectDir)
  cpSync('out', join(projectDir, 'out'), { recursive: true })
  const config = yaml.load(readFileSync('electron-builder.yml', 'utf8'))
  config.directories.output = 'release'
  config.electronDist = resolve('node_modules/electron/dist')
  config.electronVersion = require('electron/package.json').version
  config.afterPack = require('../../scripts/after-pack.cjs')
  config.compression = 'normal'
  config.win.target = [{ target: 'nsis', arch: ['x64'] }]
  const { name, author, description, productName } = JSON.parse(readFileSync('package.json', 'utf8'))
  writeFileSync(
    join(projectDir, 'package.json'),
    JSON.stringify({
      name,
      author,
      description,
      productName,
      version: nextVersion,
      main: 'out/restart-check.cjs',
    }),
  )
  const entry = `const {app}=require('electron')
const fs=require('node:fs')
app.commandLine.appendSwitch('user-data-dir',${JSON.stringify(profile)})
app.disableHardwareAcceleration()
let receipt={ok:false}
app.on('quit',()=>{const target=${JSON.stringify(result)};fs.writeFileSync(target+'.partial',JSON.stringify({...receipt,pid:process.pid}));fs.renameSync(target+'.partial',target)})
app.on('browser-window-created',(_event,window)=>{
  window.webContents.once('did-finish-load',async()=>{
    try {
      const saved=await window.webContents.executeJavaScript('window.zhaowen.list({mode:"saved"}).then(xs=>xs.map(s=>[s.id,!!s.trackedAt]))')
      receipt={ok:true,version:app.getVersion(),isolated:app.getPath('userData')===${JSON.stringify(profile)},updated:process.argv.includes('--updated'),saved}
    } finally {app.quit()}
  })
})
setTimeout(()=>app.quit(),30000).unref()
require('./main.cjs')`
  writeFileSync(join(projectDir, 'out/restart-check.cjs'), entry)
  await build({
    projectDir,
    config,
    targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64),
    publish: 'never',
  })
  const installer = join(projectDir, 'release', `Zhaowen-Setup-${nextVersion}-x64.exe`)
  assert.ok(existsSync(installer))
  return { installer, root, profile, result, nextVersion, version, storyId: story.id }
}

export async function verifyUpgrade({ installer, root, profile, result, nextVersion, version, storyId }) {
  const db = new Library(join(profile, 'news.sqlite'))
  const repo = 'local-fixture/zhaowen',
    name = `Zhaowen-Setup-${nextVersion}-x64.exe`,
    tag = `v${nextVersion}`
  const asset = `https://github.com/${repo}/releases/download/${tag}/${name}`
  const sha = createHash('sha256')
  for await (const piece of createReadStream(installer)) sha.update(piece)
  const digest = sha.digest('hex')
  const manifest = {
    tag_name: tag,
    draft: false,
    prerelease: false,
    html_url: `https://github.com/${repo}/releases/tag/${tag}`,
    assets: [
      {
        name,
        browser_download_url: asset,
        size: statSync(installer).size,
        state: 'uploaded',
        digest: `sha256:${digest}`,
      },
    ],
  }
  const states = new Set()
  const updates = new Updater(db, {
    current: version,
    repository: repo,
    directory: join(root, 'download'),
    packaged: true,
    changed: s => states.add(s.status),
    available: () => {},
    launch: async path => {
      assert.ok(readFileSync(installer).equals(readFileSync(path)))
      await launchInstaller(path)
    },
    send: async (url, opts) => {
      if (url === asset) {
        for await (const chunk of createReadStream(installer, { highWaterMark: 512 * 1024 }))
          await opts.onChunk(chunk)
        return { url, status: 200, headers: {}, bytes: Buffer.alloc(0), text: () => '' }
      }
      assert.equal(url, `https://api.github.com/repos/${repo}/releases/latest`)
      return {
        url,
        status: 200,
        headers: {},
        bytes: Buffer.from(JSON.stringify(manifest)),
        text: () => JSON.stringify(manifest),
      }
    },
  })
  const marker = Promise.withResolvers()
  const watcher = watch(root, () => {
    if (existsSync(result)) marker.resolve()
  })
  const timer = setTimeout(() => marker.reject(new Error('未收到新版本重启凭据')), 120000)
  try {
    const checked = await updates.check(true)
    assert.ok(checked.canInstall)
    await updates.install(nextVersion)
    updates.close()
    db.close()
    await marker.promise
    const info = JSON.parse(readFileSync(result, 'utf8'))
    assert.ok(Number.isInteger(info.pid))
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$p=Get-Process -Id ${info.pid} -ErrorAction SilentlyContinue
         if ($p -and $p.ProcessName -eq '朝闻' -and !$p.WaitForExit(20000)) { throw 'Upgrade verification window did not exit' }
         exit 0`,
      ],
      { windowsHide: true, timeout: 25000 },
    )
    assert.deepEqual(info, {
      ok: true,
      version: nextVersion,
      isolated: true,
      updated: true,
      saved: [[storyId, true]],
      pid: info.pid,
    })
    assert.deepEqual([...states], ['checking', 'available', 'downloading', 'verifying', 'installing'])
    console.log(
      `升级 ${version} → ${nextVersion}：本地发布响应、真实升级安装程序、自动重启、版本、隔离目录、收藏和追踪全部验证。`,
    )
  } finally {
    clearTimeout(timer)
    watcher.close()
  }
}
