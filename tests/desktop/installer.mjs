import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { resolve, join, normalize } from 'node:path'
import { runReading } from './reading.mjs'
import { buildUpgrade, verifyUpgrade } from './upgrade.mjs'
import assert from 'node:assert/strict'

// Intentionally separate from CI: only run on a Windows account with no installed copy or shortcuts.
if (!process.argv.includes('--verify-install')) throw Error('安装测试必须显式执行 --verify-install')
const id = 'b5eaa028-6449-5713-9fc8-efe9f02820d6'
const appKey = `HKCU:\\Software\\${id}`
const uninstallKey = `HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${id}`
const powershell = script =>
  execFileSync(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()\n$ErrorActionPreference='Stop'\n${script}`,
    ],
    { encoding: 'utf8', windowsHide: true },
  ).trim()
const shortcuts = () =>
  JSON.parse(
    powershell(`
 $menu=Join-Path ([Environment]::GetFolderPath('Programs')) '朝闻.lnk'
 $desktop=Join-Path ([Environment]::GetFolderPath('Desktop')) '朝闻.lnk'
 $info=Get-ItemProperty -LiteralPath '${appKey}' -ErrorAction SilentlyContinue
 $aumi=$null
 $target=$null
 if (Test-Path -LiteralPath $menu) {
   $folder=(New-Object -ComObject Shell.Application).Namespace((Split-Path -Parent $menu))
   $aumi=$folder.ParseName('朝闻.lnk').ExtendedProperty('System.AppUserModel.ID')
   $target=(New-Object -ComObject WScript.Shell).CreateShortcut($menu).TargetPath
 }
 [PSCustomObject]@{Registry=Test-Path '${appKey}'; Location=$info.InstallLocation; Uninstall=Test-Path '${uninstallKey}'; Machine=Test-Path 'HKLM:\\Software\\${id}'; Desktop=Test-Path -LiteralPath $desktop; Menu=Test-Path -LiteralPath $menu; Aumi=$aumi; Target=$target; Running=[bool](Get-Process -Name '朝闻' -ErrorAction SilentlyContinue)} | ConvertTo-Json -Compress`),
  )
const clean = info =>
  !info.Registry && !info.Uninstall && !info.Machine && !info.Desktop && !info.Menu && !info.Running
const before = shortcuts()
assert.ok(clean(before), '检测到现有安装、快捷方式或进程，安装验收不改动现有环境。')
const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const exe = resolve(`release/Zhaowen-Setup-${version}-x64.exe`)
assert.ok(existsSync(exe))
const root = mkdtempSync(resolve('test-results', '仅用于安装验收 '))
const target = join(root, '朝闻 本机应用')
const binary = join(target, '朝闻.exe')
const installerCache = join(process.env.LOCALAPPDATA, 'zhaowen-updater', 'installer.exe')
const cacheExisted = existsSync(installerCache)
let fixture
const perform = (file, args) => {
  const r = spawnSync(file, args, {
    windowsHide: true,
    windowsVerbatimArguments: true,
    timeout: 120000,
    stdio: 'ignore',
  })
  assert.equal(r.status, 0, 'NSIS 未按预期退出')
}
const matches = (a, b) => !!a && normalize(a).toLowerCase() === normalize(b).toLowerCase()
try {
  if (process.argv.includes('--verify-upgrade')) fixture = await buildUpgrade(root, version)
  assert.ok(clean(shortcuts()), '安装前发现其他程序，取消测试。')
  perform(exe, ['/S', '/currentuser', '--no-desktop-shortcut', `/D=${target}`])
  const info = shortcuts()
  assert.ok(matches(info.Location, target) && existsSync(binary), '实际安装位置与请求不一致')
  assert.ok(
    info.Uninstall && info.Menu && !info.Desktop && !info.Machine && !info.Running,
    '当前用户注册或快捷方式异常',
  )
  assert.ok(matches(info.Target, binary), '开始菜单应指向本次安装的程序')
  assert.equal(info.Aumi, 'cn.zhaowen.reader', '通知的应用 ID 与安装快捷方式必须一致')
  assert.ok(
    readFileSync(join(target, 'resources', 'app.asar')).equals(
      readFileSync(resolve('release/win-unpacked/resources/app.asar')),
    ),
  )
  console.log('已验证当前用户 NSIS 安装、含空格的中文目录、开始菜单快捷方式和通知 AppUserModelID。')
  await runReading({ executablePath: binary, label: 'installed' })
  if (fixture) await verifyUpgrade(fixture)
} finally {
  const info = shortcuts()
  if (matches(info.Location, target) && !info.Running && existsSync(target)) {
    const uninstall = readdirSync(target).find(f => /^Uninstall .+\.exe$/i.test(f))
    if (uninstall) perform(join(target, uninstall), ['/S', '/currentuser', `_?=${target}`])
  }
  const after = shortcuts()
  if (!cacheExisted && clean(after) && existsSync(installerCache)) {
    const cached = readFileSync(installerCache)
    if (cached.equals(readFileSync(exe)) || (fixture && cached.equals(readFileSync(fixture.installer))))
      rmSync(installerCache)
  }
  if (clean(after)) rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 })
  assert.ok(clean(after), '临时安装未完全清理，请检查注册和快捷方式。')
  console.log('已卸载本次临时安装，确认其注册项、快捷方式和进程均已清除。')
}
