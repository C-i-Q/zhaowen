import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/source-archive.mjs', import.meta.url))
const windowsOnly = { skip: process.platform !== 'win32' }
const filename = 'Zhaowen-Source-4.2.1.zip'

function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), '朝闻 源码-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'project')
  const write = (name: string, content = name) => {
    const path = join(root, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
  write('package.json', JSON.stringify({ version: '4.2.1' }))
  const run = () => spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8', windowsHide: true })
  return { temp, root, write, run, archive: join(root, 'release', filename) }
}

function sevenZip(args: string[]) {
  const require = createRequire(import.meta.url)
  const binary = join(dirname(require.resolve('7zip-bin/package.json')), 'win', process.arch, '7za.exe')
  const result = spawnSync(binary, args, { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr)
  return result.stdout
}

function archiveEntries(archive: string) {
  return sevenZip(['l', '-slt', '-ba', '-sccUTF-8', archive])
    .split(/\r?\n/u)
    .filter(line => line.startsWith('Path = '))
    .map(line => line.slice(7).replaceAll('\\', '/'))
    .sort()
}

test('源码 ZIP 根部只包含白名单项目文件，跳过本地文件和链接', windowsOnly, t => {
  const { temp, root, write, run, archive } = fixture(t)
  const included = [
    '.editorconfig',
    '.github/workflows/windows-release.yml',
    '.gitignore',
    '.prettierrc.json',
    'AGENTS.md',
    'README.md',
    'docs/visual/home.png',
    'docs/中文 设计.md',
    'electron-builder.yml',
    'package-lock.json',
    'resources/art/dawn.svg',
    'scripts/build.mjs',
    'src/main/index.ts',
    'src/main/secrets.ts',
    'src/renderer/index.html',
    'tests/desktop/reading.mjs',
    'tsconfig.json',
  ]
  const excluded = [
    '.github/workflows/extra.yml',
    '.superpowers/old.md',
    'docs/credentials/private-report.md',
    'docs/scratch.local.md',
    'docs/secrets.md',
    'docs/Thumbs.db',
    'docs/visual/data.sqlite',
    'node_modules/vendor/index.js',
    'out/main.cjs',
    'package.local.json',
    'package.backup-config.json',
    'package.settings.json',
    'resources/art/out/generated.svg',
    'resources/art/unknown.exe',
    'resources/notes.md',
    'scripts/.env.example',
    'scripts/nested/node_modules/index.js',
    'src/main/.env',
    'src/main/download.key',
    'src/main/api-tokens.ts',
    'src/main/settings.local.ts',
    'src/main/temporary.config.ts',
    'src/userData/reading.ts',
    'test-results/private.md',
    'tests/.hidden.fixture.ts',
    'tests/coverage/output.js',
    'tests/unreadable.sql',
  ]
  for (const name of [...included, ...excluded]) write(name)

  write('docs/hidden-note.md')
  write('docs/hidden-folder/note.md')
  write('docs/system-note.md')
  for (const [attribute, relative] of [
    ['+H', 'docs/hidden-note.md'],
    ['+H', 'docs/hidden-folder'],
    ['+S', 'docs/system-note.md'],
  ]) {
    const result = spawnSync('attrib.exe', [attribute, join(root, relative)], {
      encoding: 'utf8',
      windowsHide: true,
    })
    assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr)
  }
  const external = join(temp, 'external')
  mkdirSync(external)
  writeFileSync(join(external, 'outside.ts'), 'outside')
  symlinkSync(external, join(root, 'src/junction'), 'junction')

  const result = run()
  assert.equal(result.status, 0, result.error?.message ?? result.stdout + result.stderr)
  assert.deepEqual(archiveEntries(archive), [...included, 'package.json'].sort())
})

test('再次出包会替换同版本 ZIP 并移除已删除的条目', windowsOnly, t => {
  const { root, write, run, archive } = fixture(t)
  write('src/current.ts', 'first')
  write('src/old.ts', 'old')
  const first = run()
  assert.equal(first.status, 0, first.error?.message ?? first.stdout + first.stderr)
  assert.deepEqual(archiveEntries(archive), ['package.json', 'src/current.ts', 'src/old.ts'])

  rmSync(join(root, 'src/old.ts'))
  write('src/current.ts', 'second')
  const second = run()
  assert.equal(second.status, 0, second.error?.message ?? second.stdout + second.stderr)
  assert.deepEqual(archiveEntries(archive), ['package.json', 'src/current.ts'])
  assert.equal(sevenZip(['x', '-so', archive, 'src/current.ts']), 'second')
})

test('手动发布的源码保留可选的 Windows 工作流模板，不包含其他 GitHub 配置', windowsOnly, t => {
  const { write, run, archive } = fixture(t)
  write('.github/windows-release.yml')
  write('.github/test.yml')
  const built = run()
  assert.equal(built.status, 0, built.stderr)
  assert.deepEqual(archiveEntries(archive), ['.github/windows-release.yml', 'package.json'])
})

test('版本号含路径字符时拒绝出包', windowsOnly, t => {
  const { root, write, run } = fixture(t)
  write('package.json', JSON.stringify({ version: '4.2.1/unsafe' }))
  const result = run()
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /package\.json.*版本号/u)
  assert.equal(existsSync(join(root, 'release')), false)
})
