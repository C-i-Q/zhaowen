// Explicit one-shot developer utility. It is never included in a release.
import { build } from 'esbuild'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve, relative, isAbsolute } from 'node:path'
import { spawnSync } from 'node:child_process'
import electron from 'electron'

const selfTest = process.argv[2] === '--self-test'
const verifyOnly = process.argv[2] === '--verify'
const translateOnly = process.argv[2] === '--check-translation'
if (!selfTest && !verifyOnly && !translateOnly && process.argv[2] !== '--configure')
  throw new Error('请明确选择 --configure 或 --verify。')
const temp = resolve('test-results')
mkdirSync(temp, { recursive: true })
const folder = mkdtempSync(join(temp, 'provision-'))
try {
  const target = selfTest ? resolve(process.argv[3]) : join(process.env.APPDATA, '朝闻')
  const rel = relative(temp, target)
  if (selfTest && (!rel || rel.startsWith('..') || isAbsolute(rel))) throw new Error('自测只允许使用隔离目录。')
  const key = process.env.ZHAOWEN_ECNU_API_KEY
  delete process.env.ZHAOWEN_ECNU_API_KEY
  if (!verifyOnly && !translateOnly && !key) throw new Error('缺少本次配置所需的 ECNU 凭据。')
  const program = join(folder, 'provision.cjs')
  await build({
    entryPoints: ['scripts/provision-main.ts'],
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    external: ['electron'],
    bundle: true,
    outfile: program,
  })
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const result = spawnSync(electron, [program, `--user-data-dir=${target}`, process.argv[2]], {
    env,
    encoding: 'utf8',
    input: verifyOnly || translateOnly ? '' : key,
    windowsHide: true,
    timeout: translateOnly ? 125000 : 35000,
  })
  const status = result.stdout
    ?.split(/\r?\n/)
    .find(line =>
      /^ecnu-plus: (verified|configured|preserved|self-test|translated 1 public article)$/.test(line),
    )
  if (result.status !== 0 || !status) {
    console.error('未能验证或安全保存配置。请检查服务、系统加密与现有设置。')
    process.exitCode = 1
  } else console.log(status)
} finally {
  rmSync(folder, { recursive: true, force: true, maxRetries: 6 })
}
