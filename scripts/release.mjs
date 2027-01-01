import { createReadStream } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { repositoryName, stableVersion } from '../src/shared/release.ts'

const version = stableVersion(JSON.parse(await readFile('package.json', 'utf8')).version)
const tag = process.env.GITHUB_REF_NAME
if (tag && tag !== `v${version}`) throw new Error('Git 标签必须与 package.json 的版本号一致，如 v1.0.0。')
if (process.env.GITHUB_REPOSITORY) repositoryName(process.env.GITHUB_REPOSITORY)
const path = resolve(process.argv[2] || 'release')
const files = [`Zhaowen-Setup-${version}-x64.exe`, `Zhaowen-${version}-x64.zip`]
const sums = []
for (const file of files) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(join(path, file))) hash.update(chunk)
  sums.push(`${hash.digest('hex')}  ${file}`)
}
await writeFile(join(path, 'SHA256SUMS.txt'), sums.join('\n') + '\n', 'utf8')
console.log(`已核对 ${version} 的安装包与完整 ZIP，并生成 SHA256SUMS.txt。`)
