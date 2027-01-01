import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import type { HttpResult, request } from '../src/main/network.ts'

const MiB = 1024 * 1024
const imageUrl = 'https://images.example.com/cover.png'
const signature = Buffer.from('89504e470d0a1a0a', 'hex')

function chunk(name: string, data: Buffer = Buffer.alloc(0)): Buffer {
  const bytes = Buffer.alloc(12 + data.length)
  bytes.writeUInt32BE(data.length)
  bytes.write(name, 4, 'ascii')
  data.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

function png(width = 40, height = 32, extra?: Buffer, idat?: Buffer): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const pixels = Buffer.alloc((1 + width * 3) * height)
  return Buffer.concat([
    signature,
    chunk('IHDR', header),
    ...(extra ? [extra] : []),
    chunk('IDAT', idat ?? deflateSync(pixels)),
    chunk('IEND'),
  ])
}

const image = png()
const imageData = `data:image/png;base64,${image.toString('base64')}`
const jpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/' +
    '2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAgACgDASIAAhEBAxEB/' +
    '8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAQG/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AiAK2rAAAAAAAAAAf/9k=',
  'base64',
)

function jpegSegment(marker: number, contents: Buffer): Buffer {
  const header = Buffer.from([0xff, marker, 0, 0])
  header.writeUInt16BE(contents.length + 2, 2)
  return Buffer.concat([header, contents])
}

// A 16 × 16 grayscale progressive JPEG with four all-zero coefficient blocks.
function progressiveJpeg({ quantization = true, dc = true, ac = true } = {}): Buffer {
  const quantizationTable = jpegSegment(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)]))
  const dcTable = jpegSegment(0xc4, Buffer.from([0x00, 1, ...Array(16).fill(0)]))
  const acTable = jpegSegment(0xc4, Buffer.from([0x10, 1, ...Array(16).fill(0)]))
  return Buffer.concat([
    Buffer.from('ffd8', 'hex'),
    ...(quantization ? [quantizationTable] : []),
    jpegSegment(0xc2, Buffer.from('080010001001011100', 'hex')),
    ...(dc ? [dcTable] : []),
    jpegSegment(0xda, Buffer.from('010100000000', 'hex')),
    Buffer.from([0x0f]),
    ...(ac ? [acTable] : []),
    jpegSegment(0xda, Buffer.from('010100013f00', 'hex')),
    Buffer.from([0x0f]),
    Buffer.from('ffd9', 'hex'),
  ])
}

const webp = Buffer.from(
  'UklGRkoAAABXRUJQVlA4ID4AAABwAwCdASooACAAPp1MoEwlpCMiJWgAsBOJZwC+DAt2su6x43AA/rhkfVpNHlP/wQX8QX8QWASDa3oSvEKAAA==',
  'base64',
)
const losslessWebp = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvJ8AHAAfQmar2rv+BiOh/AAA=', 'base64')

function response(url: string, bytes = image, type = 'image/png', status = 200): HttpResult {
  return { url, status, bytes, headers: { 'content-type': type }, text: () => bytes.toString() }
}

async function setup(t: TestContext, send: typeof request) {
  assert.ok(existsSync(new URL('../src/main/media.ts', import.meta.url)), '尚未实现主进程配图缓存')
  const { MediaCache } = await import('../src/main/media.ts')
  const directory = await mkdtemp(join(tmpdir(), 'zhaowen-media-test-'))
  const cache = new MediaCache(directory, send)
  t.after(async () => {
    cache.close()
    await cache.clear()
    await rm(directory, { recursive: true, force: true })
  })
  return { cache, directory, MediaCache }
}

test('离线未缓存不下载；已下载的图片重启后离线可读', async t => {
  let requests = 0
  const { cache, directory, MediaCache } = await setup(t, async (url, options) => {
    requests++
    assert.equal(url, imageUrl)
    assert.equal(options?.body, undefined)
    assert.notEqual(options?.allowLoopback, true)
    assert.equal(options?.maxBytes, 4 * MiB)
    const headers = Object.keys(options?.headers ?? {}).map(name => name.toLowerCase())
    assert.ok(headers.every(name => name === 'accept'))
    return response(url, image, 'IMAGE/PNG; charset=binary')
  })
  assert.equal(await cache.load(imageUrl, false), undefined)
  assert.equal(requests, 0)
  assert.equal(await cache.load(`${imageUrl}#fragment`, true), imageData)
  assert.equal(requests, 1)
  assert.ok((await readdir(directory)).some(name => /^zhaowen-cover-[\da-f]{64}\.img$/.test(name)))
  cache.close()

  const reopened = new MediaCache(directory, async () => {
    requests++
    throw new Error('已经缓存时不应访问网络')
  })
  t.after(() => reopened.close())
  assert.equal(await reopened.load(imageUrl, false), imageData)
  assert.equal(await reopened.load(imageUrl, true), imageData)
  assert.equal(requests, 1)
})

test('升级后可用旧版离线配图，按链接清理时一并移除旧缓存', async t => {
  const { cache, directory } = await setup(t, async url => response(url))
  const oldFile = `chaowen-cover-${createHash('sha256').update(imageUrl).digest('hex')}.img`
  await writeFile(join(directory, oldFile), image)
  assert.equal(await cache.load(imageUrl, false), imageData)
  await cache.discard(imageUrl)
  assert.equal(await cache.load(imageUrl, false), undefined)
  assert.equal(existsSync(join(directory, oldFile)), false)
})

test('拒绝非公开 HTTP(S) 及带用户凭据地址；下载错误不向调用方泄漏', async t => {
  let requests = 0
  const { cache } = await setup(t, async () => {
    requests++
    throw new Error(imageUrl)
  })
  for (const url of [
    'data:image/png;base64,AAAA',
    'file:///cover.png',
    'http://127.0.0.1/cover.png',
    'https://host.internal/cover.png',
    'https://fixture:fixture@images.example.com/cover.png',
    `${imageUrl}?access%5Ftoken=fixture`,
    `${imageUrl}?X-Amz-Signature=fixture`,
    `${imageUrl}?secret=fixture`,
    `${imageUrl}?K%65Y=fixture`,
    `${imageUrl}?client-secret=fixture`,
  ])
    assert.equal(await cache.load(url, true), undefined)
  assert.equal(requests, 0)
  assert.equal(await cache.load('http://images.example.com/cover.png', true), undefined)
  assert.equal(requests, 1)
})

test('重定向允许公开 CDN，但不发送带明显凭据参数的地址', async t => {
  const { cache } = await setup(t, async (url, options) => {
    assert.equal(options?.redirectAllowed?.(new URL('https://cdn.example.net/cover.png?w=480')), true)
    for (const name of ['token', 'SECRET', '%6bey', 'client_secret']) {
      assert.equal(
        options?.redirectAllowed?.(new URL(`https://cdn.example.net/cover.png?${name}=fixture`)),
        false,
      )
    }
    return response(url)
  })
  assert.equal(await cache.load(imageUrl, true), imageData)
})

test('静态 JPEG、有损和无损 WebP 可以缓存为对应的 data URL', async t => {
  const fixtures = [
    { bytes: jpeg, mime: 'image/jpeg' },
    { bytes: progressiveJpeg(), mime: 'image/jpeg' },
    { bytes: webp, mime: 'image/webp' },
    { bytes: losslessWebp, mime: 'image/webp' },
  ]
  const { cache } = await setup(t, async url => {
    const fixture = fixtures[Number(new URL(url).searchParams.get('id'))]
    return response(url, fixture.bytes, fixture.mime)
  })
  for (const [id, fixture] of fixtures.entries()) {
    const url = `${imageUrl}?id=${id}`
    const expected = `data:${fixture.mime};base64,${fixture.bytes.toString('base64')}`
    assert.equal(await cache.load(url, true), expected)
    assert.equal(await cache.load(url, false), expected)
  }
})

test('JPEG 缺少被引用的量化、DC 或 AC 编码表时不缓存', async t => {
  const wrongQuantizationId = progressiveJpeg()
  wrongQuantizationId[6] = 1
  const brokenHuffmanTable = progressiveJpeg()
  brokenHuffmanTable[brokenHuffmanTable.indexOf(Buffer.from([0xff, 0xc4])) + 5] = 2
  const missing = [
    ['量化', progressiveJpeg({ quantization: false })],
    ['DC', progressiveJpeg({ dc: false })],
    ['AC', progressiveJpeg({ ac: false })],
    ['量化表编号未被引用', wrongQuantizationId],
    ['Huffman 表符号不足', brokenHuffmanTable],
  ] as const
  let index = 0
  const { cache, directory } = await setup(t, async url => response(url, missing[index++][1], 'image/jpeg'))
  for (const [name] of missing) assert.equal(await cache.load(imageUrl, true), undefined, name)
  assert.equal(index, missing.length)
  assert.deepEqual(await readdir(directory), [])
})

test('拒绝 MIME 不符、伪造或截断图片、动画、跟踪像素、像素炸弹和超限文件', async t => {
  const invalidCrc = Buffer.from(image)
  invalidCrc[29] ^= 1
  const largeCanvas = Buffer.from(image)
  largeCanvas.writeUInt32BE(8000, 16)
  largeCanvas.writeUInt32BE(8000, 20)
  largeCanvas.writeUInt32BE(crc32(largeCanvas.subarray(12, 29)), 29)
  const animatedWebp = Buffer.concat([webp, Buffer.from('414e494d06000000000000000000', 'hex')])
  animatedWebp.writeUInt32LE(animatedWebp.length - 8, 4)
  const cases = [
    response(imageUrl, image, 'image/jpeg'),
    response(imageUrl, image, 'application/octet-stream'),
    response(imageUrl, image, 'image/png', 206),
    response(imageUrl, image, 'image/png', 404),
    response(imageUrl, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    response(imageUrl, Buffer.from('GIF89a'), 'image/gif'),
    response(imageUrl, jpeg.subarray(0, -2), 'image/jpeg'),
    response(imageUrl, webp.subarray(0, -2), 'image/webp'),
    response(imageUrl, animatedWebp, 'image/webp'),
    response(imageUrl, image.subarray(0, -1)),
    response(imageUrl, Buffer.concat([image, Buffer.from('<svg/>')])),
    response(imageUrl, invalidCrc),
    response(imageUrl, png(40, 32, undefined, Buffer.from('not compressed image data'))),
    response(imageUrl, png(40, 32, undefined, deflateSync(Buffer.alloc(4 * MiB)))),
    response(imageUrl, png(100, 1)),
    response(imageUrl, largeCanvas),
    response(imageUrl, png(40, 32, chunk('acTL', Buffer.from('0000000200000000', 'hex')))),
    response(imageUrl, png(40, 32, chunk('raNd', Buffer.alloc(4 * MiB)))),
  ]
  let index = 0
  const { cache, directory } = await setup(t, async () => cases[index++])
  for (const candidate of cases) assert.equal(await cache.load(candidate.url, true), undefined)
  assert.equal(index, cases.length)
  assert.deepEqual(await readdir(directory), [])
})

test('并发请求合并同一地址，最多同时下载三张，离线调用无需等待下载', async t => {
  let active = 0
  let peak = 0
  const visited: string[] = []
  const { cache } = await setup(t, async url => {
    active++
    peak = Math.max(peak, active)
    visited.push(url)
    await new Promise(resolve => setTimeout(resolve, 30))
    active--
    return response(url)
  })
  const downloads = Array.from({ length: 9 }, (_, i) => cache.load(`${imageUrl}?id=${i}`, true))
  downloads.push(cache.load(`${imageUrl}?id=0#same`, true))
  assert.equal(await cache.load(`${imageUrl}?id=0`, false), undefined)
  assert.deepEqual(await Promise.all(downloads), Array(10).fill(imageData))
  assert.equal(new Set(visited).size, 9)
  assert.equal(visited.length, 9)
  assert.ok(peak > 0 && peak <= 3)
})

test('清理取消未完成请求、仅删除配图缓存文件，之后可重新下载', async t => {
  let notifyStarted!: () => void
  const started = new Promise<void>(resolve => {
    notifyStarted = resolve
  })
  let firstSignal: AbortSignal | undefined
  let completeFirst!: (result: HttpResult) => void
  const { cache, directory } = await setup(t, async (url, options) => {
    if (url !== `${imageUrl}?pending` || firstSignal) return response(url)
    firstSignal = options?.signal
    notifyStarted()
    return new Promise(resolve => {
      completeFirst = resolve
    })
  })
  const unrelated = join(directory, 'user.png')
  await writeFile(unrelated, '原有用户文件')
  assert.equal(await cache.load(imageUrl, true), imageData)

  const pending = cache.load(`${imageUrl}?pending`, true)
  await started
  await cache.clear()
  assert.ok(firstSignal?.aborted)
  assert.equal(await pending, undefined)
  completeFirst(response(`${imageUrl}?pending`))
  assert.equal(await cache.load(imageUrl, false), undefined)
  assert.equal(await cache.load(`${imageUrl}?pending`, false), undefined)
  assert.deepEqual(await readdir(directory), ['user.png'])
  assert.equal(await cache.load(`${imageUrl}?pending`, true), imageData)
})

test('关闭取消当前及排队中的下载，并拒绝之后的请求', async t => {
  const observed: AbortSignal[] = []
  let threeStarted!: () => void
  const started = new Promise<void>(resolve => {
    threeStarted = resolve
  })
  const { cache } = await setup(t, async (_url, options) => {
    assert.ok(options?.signal)
    const { signal } = options
    observed.push(signal)
    if (observed.length === 3) threeStarted()
    return new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    )
  })
  const pending = Array.from({ length: 24 }, (_, i) => cache.load(`${imageUrl}?id=${i}`, true))
  await started
  cache.close()
  assert.deepEqual(await Promise.all(pending), Array(24).fill(undefined))
  assert.ok(observed.every(signal => signal.aborted))
  assert.equal(await cache.load(imageUrl, true), undefined)
  assert.equal(observed.length, 3)
})

test('缓存校验失败时离线不显示，在线重新下载后可读', async t => {
  let requests = 0
  const { cache, directory } = await setup(t, async url => {
    requests++
    return response(url)
  })
  assert.equal(await cache.load(imageUrl, true), imageData)
  const names = await readdir(directory)
  assert.equal(names.length, 1)
  await writeFile(join(directory, names[0]), '缓存损坏')
  assert.equal(await cache.load(imageUrl, false), undefined)
  assert.equal(await cache.load(imageUrl, true), imageData)
  assert.equal(await cache.load(imageUrl, false), imageData)
  assert.equal(requests, 2)
})

test('移除单个链接缓存，保留其他图片和用户文件', async t => {
  let requests = 0
  const { cache, directory } = await setup(t, async url => {
    requests++
    return response(url)
  })
  const other = `${imageUrl}?id=1`
  await writeFile(join(directory, 'user.png'), image)
  assert.equal(await cache.load(imageUrl, true), imageData)
  assert.equal(await cache.load(other, true), imageData)
  assert.equal(typeof cache.discard, 'function', '尚未实现单图清理')

  await cache.discard(`${imageUrl}#same-cover`)
  await cache.discard(imageUrl)
  assert.equal(await cache.load(imageUrl, false), undefined)
  assert.equal(await cache.load(other, false), imageData)
  assert.ok((await readdir(directory)).includes('user.png'))
  assert.equal(await cache.load(imageUrl, true), imageData)
  assert.equal(requests, 3)
})

test('不清理凭据链接对应的旧文件，或缓存文件名对应的目录', async t => {
  const { cache, directory } = await setup(t, async url => response(url))
  const pathFor = (url: string) =>
    join(directory, `zhaowen-cover-${createHash('sha256').update(url).digest('hex')}.img`)
  const blockedUrl = `${imageUrl}?secret=fixture`
  const blockedPath = pathFor(blockedUrl)
  const directoryPath = pathFor(imageUrl)
  await mkdir(directoryPath)
  await writeFile(join(directoryPath, 'user.png'), image)
  await writeFile(blockedPath, image)

  assert.equal(typeof cache.discard, 'function', '尚未实现单图清理')
  await cache.discard(blockedUrl)
  await cache.discard(imageUrl)
  assert.equal((await stat(blockedPath)).size, image.length)
  assert.equal((await stat(join(directoryPath, 'user.png'))).size, image.length)
})

test('单图清理阻止该链接正在下载的结果写回，不取消其他链接', async t => {
  let notifyStarted!: (signal?: AbortSignal) => void
  const started = new Promise<AbortSignal | undefined>(resolve => {
    notifyStarted = resolve
  })
  let finishDownload!: (result: HttpResult) => void
  const download = new Promise<HttpResult>(resolve => {
    finishDownload = resolve
  })
  let first = true
  const { cache } = await setup(t, async (url, options) => {
    if (url !== imageUrl || !first) return response(url)
    first = false
    notifyStarted(options?.signal)
    return download
  })
  assert.equal(typeof cache.discard, 'function', '尚未实现单图清理')
  const pending = cache.load(imageUrl, true)
  const signal = await started
  const other = cache.load(`${imageUrl}?id=1`, true)
  await cache.discard(imageUrl)
  assert.equal(signal?.aborted, true)
  finishDownload(response(imageUrl))
  assert.equal(await pending, undefined)
  assert.equal(await other, imageData)
  assert.equal(await cache.load(imageUrl, false), undefined)
  assert.equal(await cache.load(imageUrl, true), imageData)
})

test('磁盘容量超过 100 MiB 时淘汰久未访问的图片', { timeout: 20_000 }, async t => {
  const padded = png(40, 32, chunk('raNd', Buffer.alloc(4 * MiB - 1024)))
  const { cache, directory } = await setup(t, async url => response(url, padded))
  const url = (i: number) => `${imageUrl}?id=${i}`
  for (let i = 0; i < 25; i++) assert.ok(await cache.load(url(i), true))
  assert.ok(await cache.load(url(0), false))
  assert.ok(await cache.load(url(25), true))
  assert.ok(await cache.load(url(0), false))
  assert.equal(await cache.load(url(1), false), undefined)
  assert.ok(await cache.load(url(25), false))
  const names = await readdir(directory)
  const entries = await Promise.all(names.map(name => stat(join(directory, name))))
  assert.ok(entries.reduce((bytes, entry) => bytes + entry.size, 0) <= 100 * MiB)
})
