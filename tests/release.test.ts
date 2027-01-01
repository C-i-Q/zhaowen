import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

test('首次验收自动准备目录，拒绝用留存的旧安装包或 ZIP 代替当前版本', t => {
  const dir = mkdtempSync(join(tmpdir(), 'zhaowen-多版本 '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const release = join(dir, 'release')
  mkdirSync(release)
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '1.0.1' }))
  for (const name of ['Zhaowen-Setup-1.0.0-x64.exe', 'Zhaowen-1.0.0-x64.zip'])
    writeFileSync(join(release, name), 'previous version')
  const verify = () =>
    spawnSync(process.execPath, [resolve('tests/desktop/packaged.mjs')], { cwd: dir, encoding: 'utf8' })
  const missing = verify()
  assert.notEqual(missing.status, 0)
  assert.ok(existsSync(join(dir, 'test-results')))
  assert.match(missing.stderr, /Zhaowen-Setup-1\.0\.1-x64\.exe/)
  writeFileSync(join(release, 'Zhaowen-Setup-1.0.1-x64.exe'), 'new version')
  const mixed = verify()
  assert.notEqual(mixed.status, 0)
  assert.match(mixed.stderr, /Zhaowen-1\.0\.1-x64\.zip/)
})

test('发布前检查标签与版本，按实际二进制生成 SHA256SUMS，拒绝缺件与私有仓库地址', t => {
  assert.ok(existsSync('scripts/release.mjs'), '缺少发布打包校验程序')
  const dir = mkdtempSync(join(tmpdir(), 'zhaowen-release-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version
  const name = `Zhaowen-Setup-${version}-x64.exe`,
    archive = `Zhaowen-${version}-x64.zip`
  const execute = (tag: string, repo = 'sample/news') =>
    spawnSync(process.execPath, ['scripts/release.mjs', dir], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_REF_NAME: tag, GITHUB_REPOSITORY: repo },
    })
  assert.notEqual(execute(`v${version}`).status, 0)
  writeFileSync(join(dir, name), 'a')
  writeFileSync(join(dir, archive), 'b')
  assert.notEqual(execute('v9.99.99').status, 0)
  assert.notEqual(execute(`v${version}`, 'https://foo.example.org/sample/news').status, 0)
  assert.equal(execute(`v${version}`).status, 0)
  const sums = readFileSync(join(dir, 'SHA256SUMS.txt'), 'utf8')
  for (const [file, input] of [
    [name, 'a'],
    [archive, 'b'],
  ])
    assert.ok(sums.includes(createHash('sha256').update(input).digest('hex') + '  ' + file))
  assert.ok(!sums.includes(dir))
})
test('GitHub 工作流模板或已启用的工作流只响应版本标签，默认只读，验收通过才有发布权限', () => {
  const definitions = ['.github/workflows/windows-release.yml', '.github/windows-release.yml'].filter(path =>
    existsSync(path),
  )
  assert.equal(definitions.length, 1, '应保留一个 Windows 发布工作流定义')
  const yaml = createRequire(import.meta.url)('js-yaml')
  const workflow = yaml.load(readFileSync(definitions[0], 'utf8'))
  assert.deepEqual(Object.keys(workflow.on), ['push'])
  assert.deepEqual(workflow.on.push.tags, ['v*.*.*'])
  assert.equal(workflow.permissions.contents, 'read')
  assert.equal(workflow.jobs.publish.permissions.contents, 'write')
  assert.equal(workflow.jobs.publish.needs, 'build')
  assert.ok(workflow.jobs.build.steps.every((s: { uses?: string }) => !s.uses || /@[\da-f]{40}$/.test(s.uses)))
})
