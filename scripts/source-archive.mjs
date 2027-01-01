import { spawnSync } from 'node:child_process'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, extname, join } from 'node:path'

const files = new Set([
  '.editorconfig',
  '.github/windows-release.yml',
  '.github/workflows/windows-release.yml',
  '.gitignore',
  '.prettierrc.json',
  'AGENTS.md',
  'README.md',
  'electron-builder.yml',
  'package.json',
  'package-lock.json',
  'src/main/secrets.ts',
  'tests/secrets.test.ts',
  'tsconfig.json',
])
const parentFolders = new Set(['.github', '.github/workflows', 'resources'])
const code = ['.cjs', '.js', '.mjs', '.ts', '.tsx']
const artwork = ['.svg', '.png', '.jpg', '.jpeg', '.webp']
const trees = new Map([
  ['src', new Set([...code, '.css', '.html'])],
  ['scripts', new Set(code)],
  ['tests', new Set(code)],
  ['docs', new Set(['.md'])],
  ['docs/visual', new Set(['.md', ...artwork])],
  ['resources/art', new Set(artwork)],
])
const excludedDirs = new Set([
  'coverage',
  'dist',
  'node_modules',
  'out',
  'playwright-report',
  'release',
  'test-results',
  'test-user-data',
  'userdata',
])
const localName =
  /(?:^|[._ -])(?:backups?|cache|credentials?|env|keys?|local|private|scratch|secrets?|temp|temporary|tmp|tokens?)(?:[._ -]|$)/iu
const versionPattern = /^\d+\.\d+\.\d+(?:-[\da-z-]+(?:\.[\da-z-]+)*)?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/iu

// Node's fs.Stats does not expose the Windows Hidden and System attributes.
const queryWindowsAttributes = Buffer.from(
  `
$ErrorActionPreference = 'Stop'
$utf8 = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $utf8
$paths = ConvertFrom-Json ($utf8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())))
$excluded = [System.IO.FileAttributes]::Hidden -bor [System.IO.FileAttributes]::System
foreach ($path in $paths) {
  if (([System.IO.File]::GetAttributes($path) -band $excluded) -eq 0) { [Console]::WriteLine($path) }
}
`,
  'utf16le',
).toString('base64')

function visibleCandidates(candidates) {
  if (!candidates.size) return []
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', queryWindowsAttributes],
    {
      input: Buffer.from(JSON.stringify([...candidates.keys()])).toString('base64'),
      encoding: 'utf8',
      windowsHide: true,
    },
  )
  if (result.status !== 0)
    throw new Error('无法检查源码文件的 Windows 隐藏和系统属性。', { cause: result.error })
  return result.stdout.split(/\r?\n/u).filter(path => candidates.has(path))
}

function sourceFiles() {
  const paths = []
  let folders = new Map([['', undefined]])
  while (folders.size) {
    const candidates = new Map()
    for (const [folder, extensions] of folders) {
      for (const entry of readdirSync(folder || '.', { withFileTypes: true })) {
        const { name } = entry
        const path = folder ? `${folder}/${name}` : name
        const shareableName = !name.startsWith('.') && !localName.test(name)
        if (entry.isDirectory() && !excludedDirs.has(name.toLowerCase())) {
          const allowed = trees.get(path) ?? extensions
          if (parentFolders.has(path) || (allowed && shareableName)) {
            candidates.set(path, { directory: true, extensions: allowed })
          }
        }
        if (
          entry.isFile() &&
          (files.has(path) || (shareableName && extensions?.has(extname(name).toLowerCase())))
        ) {
          candidates.set(path, { directory: false })
        }
      }
    }
    folders = new Map()
    for (const path of visibleCandidates(candidates)) {
      const item = candidates.get(path)
      if (item.directory) folders.set(path, item.extensions)
      else paths.push(path)
    }
  }
  return paths.sort()
}

function packageVersion(paths) {
  if (!paths.includes('package.json')) throw new Error('源码目录中缺少可打包的 package.json。')
  let version
  try {
    version = JSON.parse(readFileSync('package.json', 'utf8'))?.version
  } catch {
    throw new Error('无法读取有效的 package.json。')
  }
  if (typeof version !== 'string' || !versionPattern.test(version))
    throw new Error('package.json 的版本号不合法。')
  return version
}

function archiveWithSevenZip(paths, version) {
  const require = createRequire(import.meta.url)
  const binary = join(dirname(require.resolve('7zip-bin/package.json')), 'win', process.arch, '7za.exe')
  function sevenZip(operation, args) {
    const result = spawnSync(binary, [operation, '-sccUTF-8', ...args], {
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    })
    if (result.status !== 0) {
      throw new Error(`7-Zip ${operation} 失败（${result.status ?? '无法启动'}）。`, { cause: result.error })
    }
    return result.stdout
  }

  const output = 'release'
  mkdirSync(output, { recursive: true })
  if (!lstatSync(output).isDirectory()) throw new Error('release 必须是项目内的普通目录。')
  const temporary = mkdtempSync(join(output, '.source-'))
  const destination = join(output, `Zhaowen-Source-${version}.zip`)
  try {
    const list = join(temporary, 'files.txt')
    const archive = join(temporary, 'source.zip')
    writeFileSync(list, paths.join('\n') + '\n', 'utf8')
    sevenZip('a', ['-tzip', '-scsUTF-8', '-spd', archive, `@${list}`])
    sevenZip('t', [archive])
    const entries = sevenZip('l', ['-slt', '-ba', archive])
      .split(/\r?\n/u)
      .filter(line => line.startsWith('Path = '))
      .map(line => line.slice(7).replaceAll('\\', '/'))
      .sort()
    if (entries.length !== paths.length || entries.some((entry, index) => entry !== paths[index])) {
      throw new Error('源码 ZIP 的条目与白名单不符。')
    }
    renameSync(archive, destination)
    return destination
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

try {
  if (process.platform !== 'win32') throw new Error('源码 ZIP 脚本需要 Windows。')
  const paths = sourceFiles()
  console.log(`已生成源码 ZIP：${archiveWithSevenZip(paths, packageVersion(paths))}（${paths.length} 个文件）`)
} catch (error) {
  console.error(`源码 ZIP 生成失败：${error.message}`)
  process.exitCode = 1
}
