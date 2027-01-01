import { readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const packageName = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i
const packageVersion = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/
const legalFile =
  /^(licen[cs]e|copying|notice|copyright)(?:[-_][a-z0-9-]+)?(?:\.(?:txt|text|md|markdown|rst))?$/i
const licenseFile = /^(?:licen[cs]e|copying)/i

function isInside(root, path) {
  const location = relative(root, path)
  return !isAbsolute(location) && location !== '..' && !location.startsWith(`..${sep}`)
}

async function readManifest(root, directory) {
  let manifest
  try {
    const resolvedDirectory = await realpath(directory)
    if (!isInside(root, resolvedDirectory)) throw new Error('Package directory escapes its root.')
    const file = await realpath(join(resolvedDirectory, 'package.json'))
    if (!isInside(root, file)) throw new Error('Package manifest escapes its root.')
    manifest = JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw new Error('Cannot read a bundled dependency package manifest.')
  }
  // An internal package.json may only set the module format (for example in Zod).
  if (
    typeof manifest?.name === 'string' &&
    packageName.test(manifest.name) &&
    typeof manifest.version === 'string' &&
    packageVersion.test(manifest.version)
  ) {
    return `${manifest.name}@${manifest.version}`
  }
}

async function readLegalFiles(directory, identity) {
  const files = new Map()
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    const names = entries
      .filter(entry => entry.isFile() && legalFile.test(entry.name))
      .map(entry => entry.name)
      .sort()
    for (const name of names) {
      const text = await readFile(join(directory, name), 'utf8')
      if (text.trim()) files.set(name, text)
    }
  } catch {
    throw new Error(`Cannot read legal files for bundled dependency ${identity}.`)
  }
  if (![...files.keys()].some(name => licenseFile.test(name))) {
    throw new Error(`No license text found for bundled dependency ${identity}.`)
  }
  return files
}

export async function writeLicenses(outputFile, inputs) {
  const cwd = process.cwd()
  const workspace = await realpath(cwd)
  const roots = new Map()
  const manifests = new Map()
  const visited = new Set()
  const packages = new Map()

  for (const input of inputs) {
    const path = resolve(cwd, input.replaceAll('\\', '/'))
    if (!isInside(cwd, path)) continue
    const parts = relative(cwd, path).split(sep)
    const start = parts.lastIndexOf('node_modules') + 1
    if (!start || !parts[start]) continue
    const end = start + (parts[start].startsWith('@') ? 2 : 1)
    const name = parts.slice(start, end).join('/')
    if (!packageName.test(name) || parts.length <= end) continue

    const location = join(workspace, ...parts.slice(0, end))
    if (!roots.has(location)) {
      const root = await realpath(location).catch(() => {
        throw new Error(`Cannot locate bundled dependency ${name}.`)
      })
      if (!isInside(workspace, root)) throw new Error(`Bundled dependency ${name} is outside the workspace.`)
      roots.set(location, root)
    }
    const root = roots.get(location)
    // A linked first-party workspace package is not a third-party dependency.
    if (!relative(workspace, root).split(sep).includes('node_modules')) continue

    let directory = join(root, ...parts.slice(end, -1))
    let identity
    for (;;) {
      if (!manifests.has(directory)) manifests.set(directory, await readManifest(root, directory))
      identity = manifests.get(directory)
      if (identity || directory === root) break
      directory = dirname(directory)
    }
    if (!identity) throw new Error(`No package name and version found for bundled dependency ${name}.`)
    if (visited.has(directory)) continue
    visited.add(directory)

    const files = await readLegalFiles(directory, identity)
    if (!packages.has(identity)) packages.set(identity, new Set())
    for (const [name, text] of files) packages.get(identity).add(`--- ${name} ---\n${text}`)
  }

  const sections = [...packages.keys()].sort().map(identity => {
    return `${identity}\n\n${[...packages.get(identity)].sort().join('\n\n')}`
  })
  await writeFile(outputFile, ['THIRD-PARTY NOTICES', ...sections].join('\n\n') + '\n', 'utf8')
}
