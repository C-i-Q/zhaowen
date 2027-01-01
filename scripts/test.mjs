import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const groups = {
  store: ['library'],
  sources: ['network', 'feeds', 'sync', 'media', 'academic', 'privacy'],
  news: ['interest', 'cluster', 'library', 'digest', 'curate', 'translation'],
  providers: ['providers', 'secrets', 'search', 'services', 'translation'],
}
const filters = process.argv.slice(2).flatMap(f => groups[f] ?? [f.replace(/^tests[\\/]/, '')])
const files = readdirSync('tests').filter(
  file => file.endsWith('.test.ts') && (!filters.length || filters.some(filter => file.includes(filter))),
)
if (!files.length) throw new Error('找不到指定的测试')
const run = spawnSync(process.execPath, ['--test', ...files.map(f => `tests/${f}`)], { stdio: 'inherit' })
process.exitCode = run.status ?? 1
