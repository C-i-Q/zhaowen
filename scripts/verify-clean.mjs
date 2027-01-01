import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

// Rehearse a tagged build in a clean tree under the project's ignored test area.
// Never run gh or upload artifacts here. The offline suite uses isolated profiles.
const workspace = resolve('test-results')
mkdirSync(workspace, { recursive: true })
const dir = mkdtempSync(join(workspace, '独立 构建 '))
const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const env = {
  ...process.env,
  GITHUB_ACTIONS: 'true',
  GITHUB_REPOSITORY: 'example/zhaowen-validation',
  GITHUB_REF_NAME: `v${version}`,
}
for (const key of [
  'ZHAOWEN_REPOSITORY',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'ZHAOWEN_ECNU_API_KEY',
  'ELECTRON_RUN_AS_NODE',
])
  delete env[key]
const targets = ['ci --no-fund --no-audit', 'run typecheck', 'test', 'run build', 'run test:desktop']
if (process.argv.includes('--dist')) targets.push('run dist:win', 'run test:packaged')
try {
  for (const source of [
    '.github',
    '.prettierrc.json',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'electron-builder.yml',
    'resources',
    'scripts',
    'src',
    'tests',
  ]) {
    cpSync(source, join(dir, source), { recursive: true, force: false, errorOnExist: true })
  }
  for (const args of targets) {
    const result = spawnSync('cmd.exe', ['/d', '/c', `npm.cmd ${args}`], {
      cwd: dir,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 480000,
      maxBuffer: 8 * 1024 * 1024,
      env,
    })
    const output = (result.stdout || '') + '\n' + (result.stderr || '')
    if (result.status !== 0) console.error(output.split(/\r?\n/).slice(-45).join('\n'))
    assert.equal(result.status, 0, `clean build: npm ${args}`)
    console.log(`clean: npm ${args} → 0`)
    if (args === 'test')
      console.log(
        output
          .split(/\r?\n/)
          .filter(s => /^ℹ (pass|fail|skipped)/.test(s))
          .join(', '),
      )
    if (args === 'ci --no-fund --no-audit')
      assert.ok(existsSync(join(dir, 'node_modules', 'electron', 'package.json')))
    if (args === 'run build')
      assert.ok(readFileSync(join(dir, 'out/main.cjs'), 'utf8').includes(env.GITHUB_REPOSITORY))
  }
  console.log('独立构建与仓库绑定校验通过，未发布任何内容。')
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 300 })
}
