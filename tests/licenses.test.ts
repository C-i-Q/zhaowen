import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { build } from 'esbuild'

const moduleUrl = new URL('../scripts/licenses.mjs', import.meta.url)
const workspace = fileURLToPath(new URL('../', import.meta.url))
const run = promisify(execFile)

async function temporaryDirectory(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'zhaowen-licenses-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

async function fixture(root: string, path: string, text: string) {
  const file = join(root, path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, text, 'utf8')
}

async function generate(cwd: string, output: string, inputs: string[]) {
  assert.ok(existsSync(moduleUrl), '尚未实现 scripts/licenses.mjs')
  await run(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      'const [url, output, ...inputs] = process.argv.slice(1); await (await import(url)).writeLicenses(output, inputs);',
      moduleUrl.href,
      output,
      ...inputs,
    ],
    { cwd },
  )
  return readFile(output, 'utf8')
}

test('按实际输入识别最近的依赖、合并重复项和区分版本，跳过应用与未捆入的包', async t => {
  const root = await temporaryDirectory(t)
  const output = join(root, 'THIRD-PARTY-NOTICES.txt')
  const pnpm = 'node_modules/.pnpm/@scope+panel@1.0.0/node_modules/@scope/panel'
  const nested = 'node_modules/parent/node_modules/@scope/panel'
  const fixtures = {
    'package.json':
      '{"name":"test-workspace","version":"1.0.0","license":"UNLICENSED","privateNote":"fixture-secret"}',
    'src/app.ts': 'export {}',
    LICENSE: 'First-party terms',
    'node_modules/parent/package.json': '{"name":"parent","version":"1.0.0","license":"ISC"}',
    'node_modules/parent/LICENSE': 'Unused parent terms',
    [`${pnpm}/package.json`]:
      '{"name":"@scope/panel","version":"1.0.0","license":"MIT","privateNote":"fixture-secret"}',
    [`${pnpm}/LICENSE.md`]:
      'MIT License\r\n\r\nCopyright (c) 2026 示例作者\r\n\r\nPermission is hereby granted.\r\n',
    [`${pnpm}/dist/package.json`]: '{"type":"module"}',
    [`${pnpm}/dist/first.js`]: 'export {}',
    [`${pnpm}/dist/second.js`]: 'export {}',
    [`${nested}/package.json`]: '{"name":"@scope/panel","version":"2.0.0","license":"BSD-2-Clause"}',
    [`${nested}/COPYING`]:
      'BSD-2-Clause\nCopyright (c) 2027 Second Author\nRedistribution and use are permitted.\n',
    [`${nested}/index.js`]: 'export {}',
  }
  for (const [path, text] of Object.entries(fixtures)) await fixture(root, path, text)

  const inputs = [
    'src/app.ts',
    `${nested}/index.js`,
    `${pnpm}/dist/first.js`,
    `${pnpm}/dist/second.js`.replaceAll('/', '\\'),
  ]
  const notices = await generate(root, output, inputs)
  assert.equal(notices.match(/@scope\/panel@1\.0\.0/g)?.length, 1)
  assert.equal(notices.match(/@scope\/panel@2\.0\.0/g)?.length, 1)
  assert.ok(notices.includes(fixtures[`${pnpm}/LICENSE.md`]))
  assert.ok(notices.includes(fixtures[`${nested}/COPYING`]))
  assert.ok(!notices.includes(root))
  assert.doesNotMatch(notices, /test-workspace|Unused parent terms|First-party terms|fixture-secret/)
  assert.equal(await generate(root, output, inputs.toReversed()), notices)
})

test('Apache 许可保留完整许可、版权与单独的 NOTICE 文件', async t => {
  const root = await temporaryDirectory(t)
  const output = join(root, 'THIRD-PARTY-NOTICES.txt')
  const license = 'Apache License, Version 2.0\nAll fixture terms.\n'
  const notice = 'Fixture software includes work by Another Project.\n'
  const copyright = 'Copyright (c) 2026 Fixture Authors\n'
  await fixture(
    root,
    'node_modules/apache-fixture/package.json',
    '{"name":"apache-fixture","version":"1.0.0","license":"Apache-2.0"}',
  )
  await fixture(root, 'node_modules/apache-fixture/index.js', 'export {}')
  await fixture(root, 'node_modules/apache-fixture/LICENSE.txt', license)
  await fixture(root, 'node_modules/apache-fixture/NOTICE', notice)
  await fixture(root, 'node_modules/apache-fixture/COPYRIGHT', copyright)

  const notices = await generate(root, output, ['node_modules/apache-fixture/index.js'])
  for (const text of [license, notice, copyright]) assert.ok(notices.includes(text), text)
})

test('本机图标的 ISC 与 Feather MIT 条款、传递依赖的许可均按原文输出', async t => {
  const output = join(await temporaryDirectory(t), 'THIRD-PARTY-NOTICES.txt')
  const notices = await generate(workspace, output, [
    'node_modules/lucide-react/dist/esm/lucide-react.mjs',
    'node_modules/strnum/strnum.js',
  ])
  assert.match(notices, /ISC License[\s\S]*Lucide Icons and Contributors/)
  assert.match(notices, /The MIT License \(MIT\)[\s\S]*Cole Bemis/)
  for (const name of ['lucide-react', 'strnum']) {
    const license = await readFile(join(workspace, 'node_modules', name, 'LICENSE'), 'utf8')
    assert.ok(notices.includes(license), name)
  }
})

test('只有 SPDX 标识的包报错，不生成不完整或误导的清单', async t => {
  const root = await temporaryDirectory(t)
  const output = join(root, 'THIRD-PARTY-NOTICES.txt')
  await fixture(
    root,
    'node_modules/incomplete/package.json',
    '{"name":"incomplete","version":"1.0.0","license":"MIT"}',
  )
  await fixture(root, 'node_modules/incomplete/index.js', 'export {}')
  await fixture(root, 'node_modules/incomplete/NOTICE', 'Some attribution without permission terms.')

  await assert.rejects(generate(root, output, ['node_modules/incomplete/index.js']), /incomplete@1\.0\.0/)
  assert.ok(!existsSync(output))
})

test('包内链接无法将本机工作文件混入许可清单', async t => {
  const root = await temporaryDirectory(t)
  const output = join(root, 'THIRD-PARTY-NOTICES.txt')
  await fixture(
    root,
    'node_modules/fixture/package.json',
    '{"name":"fixture","version":"1.0.0","license":"MIT"}',
  )
  await fixture(root, 'node_modules/fixture/LICENSE', 'Public package terms')
  await fixture(root, 'private/package.json', '{"name":"internal","version":"1.0.0"}')
  await fixture(root, 'private/LICENSE', 'fixture-secret')
  await fixture(root, 'private/index.js', 'export {}')
  await symlink(join(root, 'private'), join(root, 'node_modules/fixture/dist'), 'junction')

  await assert.rejects(
    generate(root, output, ['node_modules/fixture/dist/index.js']),
    /bundled dependency package manifest/,
  )
  assert.ok(!existsSync(output))
})

test('esbuild 清单只收录有输出的包，保留 HTML 解析的传递依赖', async t => {
  const output = join(await temporaryDirectory(t), 'THIRD-PARTY-NOTICES.txt')
  const { metafile } = await build({
    stdin: {
      contents: `
        import { XMLValidator } from 'fast-xml-parser';
        import { parseDocument } from 'htmlparser2';
        console.log(XMLValidator.validate('<p />'), parseDocument('<p>&amp;</p>').children);
      `,
      resolveDir: workspace,
    },
    absWorkingDir: workspace,
    bundle: true,
    write: false,
    metafile: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
  })
  assert.ok(Object.keys(metafile.inputs).some(path => path.includes('/@nodable/entities/')))
  const bundled = Object.values(metafile.outputs).flatMap(({ inputs }) =>
    Object.entries(inputs)
      .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
      .map(([source]) => source),
  )
  const notices = await generate(workspace, output, bundled)
  assert.doesNotMatch(notices, /@nodable\/entities/)
  for (const name of ['fast-xml-parser', 'htmlparser2', 'domhandler', 'entities']) {
    const license = await readFile(join(workspace, 'node_modules', name, 'LICENSE'), 'utf8')
    assert.ok(notices.includes(license), name)
  }
})
