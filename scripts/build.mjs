import { build } from 'esbuild'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { Resvg } from '@resvg/resvg-js'
import pngToIco from 'png-to-ico'
import { writeLicenses } from './licenses.mjs'
import { repositoryName } from '../src/shared/release.ts'

const repo =
  process.env.ZHAOWEN_REPOSITORY || (process.env.GITHUB_ACTIONS === 'true' ? process.env.GITHUB_REPOSITORY : '')
const repository = repo ? repositoryName(repo) : ''

await rm('out', { recursive: true, force: true })
await mkdir('out/ui', { recursive: true })
const mark = await readFile('resources/art/mark.svg', 'utf8')
const icon = mark
  .replace('viewBox="0 0 72 72"', 'viewBox="-9 -9 90 90"')
  .replace(/>\s*<circle/, '><rect x="-9" y="-9" width="90" height="90" rx="21" fill="#f4f9f6"/><circle')
const paths = await Promise.all(
  [16, 24, 32, 48, 64, 128, 256].map(async size => {
    const data = new Resvg(icon, { fitTo: { mode: 'width', value: size } }).render().asPng()
    const name = `out/icon${size}.png`
    await writeFile(name, data)
    return name
  }),
)
await writeFile('out/zhaowen.ico', await pngToIco(paths))
await Promise.all(paths.filter(p => !p.endsWith('32.png') && !p.endsWith('256.png')).map(p => rm(p)))
const config = {
  bundle: true,
  logLevel: 'info',
  legalComments: 'eof',
  charset: 'utf8',
  metafile: true,
  define: { 'process.env.NODE_ENV': '"production"', __ZHAOWEN_REPOSITORY__: JSON.stringify(repository) },
  sourcemap: false,
}
const [mainBuild, uiBuild] = await Promise.all([
  build({
    ...config,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    external: ['electron'],
    entryPoints: { main: 'src/main/index.ts', preload: 'src/preload/index.ts' },
    outdir: 'out',
    outExtension: { '.js': '.cjs' },
  }),
  build({
    ...config,
    entryPoints: ['src/renderer/index.tsx'],
    platform: 'browser',
    target: 'chrome140',
    jsx: 'automatic',
    external: ['./dawn.svg'],
    minify: true,
    outfile: 'out/ui/app.js',
  }),
  cp('src/renderer/index.html', 'out/ui/index.html'),
  cp('resources/art/dawn.svg', 'out/ui/dawn.svg'),
  cp('resources/art/mark.svg', 'out/ui/mark.svg'),
])
const sources = [mainBuild, uiBuild].flatMap(({ metafile }) =>
  Object.values(metafile.outputs).flatMap(({ inputs }) =>
    Object.entries(inputs)
      .filter(([, item]) => item.bytesInOutput > 0)
      .map(([file]) => file),
  ),
)
await writeLicenses('out/THIRD-PARTY-NOTICES.txt', sources)
