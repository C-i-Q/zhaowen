import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, lutimes, mkdir, open, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflate } from 'node:zlib'
import { imageSize } from 'image-size'
import { anonymousUrl as anonymousImageUrl, publicUrl, request } from './network.ts'

const maxImageBytes = 4 * 1024 * 1024
const maxCacheBytes = 100 * 1024 * 1024
const maxDownloads = 3
const maxUrlLength = 4096
const imageFile = /^(?:zhaowen|chaowen)-cover-[0-9a-f]{64}\.img$/
const temporaryFile = /^(?:zhaowen|chaowen)-cover-[0-9a-f]{64}\.[0-9a-f-]{36}\.tmp$/
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')
const mediaTypes = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' } as const

function imageTarget(url: string) {
  if (typeof url !== 'string' || url.length > maxUrlLength) return undefined
  try {
    const target = publicUrl(url)
    target.hash = ''
    if (!anonymousImageUrl(target)) return undefined
    const hash = createHash('sha256').update(target.href).digest('hex')
    // Keep offline artwork from builds made before the public name was finalized.
    return { url: target.href, key: `zhaowen-cover-${hash}`, legacyKey: `chaowen-cover-${hash}` }
  } catch {
    return undefined
  }
}

function acceptableSize(width: number, height: number) {
  return width >= 16 && height >= 16 && width <= 8192 && height <= 8192 && width * height <= 16_000_000
}

const pngChannels = new Map([
  [0, 1],
  [2, 3],
  [3, 1],
  [4, 2],
  [6, 4],
])
const adam7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
]

async function pngPixels(
  chunks: Buffer[],
  width: number,
  height: number,
  bits: number,
  interlaced: boolean,
  signal: AbortSignal,
) {
  const passes = (interlaced ? adam7 : [[0, 0, 1, 1]])
    .map(([x, y, dx, dy]) => ({
      rows: Math.ceil((height - y) / dy),
      stride: 1 + Math.ceil((Math.ceil((width - x) / dx) * bits) / 8),
    }))
    .filter(pass => pass.rows > 0 && pass.stride > 1)
  let pass = 0
  let rows = 0
  let nextFilter = 0
  const decoder = createInflate()
  const validator = new Writable({
    write(bytes: Buffer, _encoding, done) {
      while (nextFilter < bytes.length) {
        const current = passes[pass]
        if (!current || bytes[nextFilter] > 4) {
          done(new Error('图像数据无效。'))
          return
        }
        nextFilter += current.stride
        if (++rows === current.rows) {
          pass++
          rows = 0
        }
      }
      nextFilter -= bytes.length
      done()
    },
  })
  await pipeline(Readable.from(chunks), decoder, validator, { signal })
  return (
    pass === passes.length &&
    nextFilter === 0 &&
    decoder.bytesWritten === chunks.reduce((total, chunk) => total + chunk.length, 0)
  )
}

async function staticPng(bytes: Buffer, width: number, height: number, signal: AbortSignal): Promise<boolean> {
  if (bytes.length < 45) return false
  const depth = bytes[24]
  const color = bytes[25]
  const channels = pngChannels.get(color)
  const depths = color === 3 ? [1, 2, 4, 8] : color === 0 ? [1, 2, 4, 8, 16] : [8, 16]
  if (!channels || !depths.includes(depth) || bytes[26] || bytes[27] || bytes[28] > 1) return false
  const pixels: Buffer[] = []
  let palette = false
  let idat = false
  let idatEnded = false
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset)
    const end = offset + size + 12
    if (end > bytes.length) return false
    const name = bytes.toString('latin1', offset + 4, offset + 8)
    if (
      !/^[a-zA-Z]{2}[A-Z][a-zA-Z]$/.test(name) ||
      crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)
    )
      return false

    if (offset === 8 && name !== 'IHDR') return false
    switch (name) {
      case 'IHDR':
        if (offset !== 8 || size !== 13) return false
        break
      case 'PLTE':
        if (
          palette ||
          idat ||
          color === 0 ||
          color === 4 ||
          !size ||
          size % 3 ||
          size / 3 > (color === 3 ? 2 ** depth : 256)
        )
          return false
        palette = true
        break
      case 'IDAT':
        if (idatEnded || (color === 3 && !palette) || pixels.length >= 4096) return false
        idat = true
        if (size > 0) pixels.push(bytes.subarray(offset + 8, end - 4))
        break
      case 'IEND':
        return (
          pixels.length > 0 &&
          size === 0 &&
          end === bytes.length &&
          pngPixels(pixels, width, height, channels * depth, bytes[28] === 1, signal)
        )
      default:
        if (name[0] < 'a' || name === 'acTL' || name === 'fcTL' || name === 'fdAT') return false
        if (idat) idatEnded = true
    }
    offset = end
  }
  return false
}

function jpegQuantizationTables(data: Buffer, tables: Set<number>): boolean {
  if (!data.length) return false
  for (let offset = 0; offset < data.length;) {
    const selector = data[offset++]
    if ((selector & ~0x13) !== 0) return false
    const step = selector < 0x10 ? 1 : 2
    const end = offset + 64 * step
    if (end > data.length) return false
    for (; offset < end; offset += step) {
      if ((step === 1 ? data[offset] : data.readUInt16BE(offset)) === 0) return false
    }
    tables.add(selector & 0x03)
  }
  return true
}

function jpegHuffmanTables(data: Buffer, tables: Set<number>): boolean {
  if (!data.length) return false
  for (let offset = 0; offset < data.length;) {
    const selector = data[offset++]
    if ((selector & ~0x13) !== 0 || offset + 16 > data.length) return false
    let symbols = 0
    let availableCodes = 1
    for (let end = offset + 16; offset < end; offset++) {
      symbols += data[offset]
      availableCodes = availableCodes * 2 - data[offset]
      if (availableCodes < 1) return false
    }
    if (!symbols || symbols > 256 || offset + symbols > data.length) return false
    offset += symbols
    tables.add(selector)
  }
  return true
}

function staticJpeg(bytes: Buffer, width: number, height: number): boolean {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return false
  const components = new Map<number, number>()
  const quantizationTables = new Set<number>()
  const huffmanTables = new Set<number>()
  const initialScans = new Set<number>()
  let progressive = false
  let scanBytes = false
  let inScan = false
  let offset = 2
  while (offset < bytes.length) {
    if (inScan) {
      const markerOffset = bytes.indexOf(0xff, offset)
      if (markerOffset < 0) return false
      if (markerOffset > offset) scanBytes = true
      offset = markerOffset
    }
    if (bytes[offset++] !== 0xff) return false
    while (bytes[offset] === 0xff) offset++
    const marker = bytes[offset++]
    if (inScan && (marker === 0 || (marker >= 0xd0 && marker <= 0xd7))) {
      if (marker === 0) scanBytes = true
      continue
    }
    if (inScan && !scanBytes) return false
    if (marker === 0xd9)
      return components.size > 0 && initialScans.size === components.size && offset === bytes.length
    inScan = false
    if (offset + 2 > bytes.length) return false
    const length = bytes.readUInt16BE(offset)
    if (length < 2 || offset + length > bytes.length) return false

    if (marker >= 0xc0 && marker <= 0xc2) {
      if (
        components.size ||
        length < 11 ||
        length !== 8 + 3 * bytes[offset + 7] ||
        bytes.readUInt16BE(offset + 3) !== height ||
        bytes.readUInt16BE(offset + 5) !== width
      )
        return false
      progressive = marker === 0xc2
      for (let component = offset + 8; component < offset + length; component += 3) {
        const id = bytes[component]
        const quantization = bytes[component + 2]
        if (components.has(id) || quantization > 3) return false
        components.set(id, quantization)
      }
    } else if (marker === 0xdb) {
      if (!jpegQuantizationTables(bytes.subarray(offset + 2, offset + length), quantizationTables)) return false
    } else if (marker === 0xc4) {
      if (!jpegHuffmanTables(bytes.subarray(offset + 2, offset + length), huffmanTables)) return false
    } else if (marker === 0xda) {
      const count = bytes[offset + 2]
      if (!components.size || count < 1 || count > 4 || length !== 6 + 2 * count) return false
      const end = offset + length - 3
      const first = bytes[end]
      const last = bytes[end + 1]
      const highBit = bytes[end + 2] >> 4
      const lowBit = bytes[end + 2] & 0x0f
      if (progressive) {
        if (
          first > last ||
          last > 63 ||
          (first === 0 ? last !== 0 : count !== 1) ||
          lowBit > 13 ||
          (highBit !== 0 && highBit !== lowBit + 1)
        )
          return false
      } else if (first !== 0 || last !== 63 || highBit || lowBit) return false

      // Progressive DC refinement writes raw bits and does not select a Huffman table.
      const wantsDc = !progressive || (first === 0 && highBit === 0)
      const wantsAc = !progressive || first > 0
      const selected = new Set<number>()
      for (let component = offset + 3; component < end; component += 2) {
        const id = bytes[component]
        const quantization = components.get(id)
        const tables = bytes[component + 1]
        if (
          selected.has(id) ||
          quantization === undefined ||
          !quantizationTables.has(quantization) ||
          (wantsDc && !huffmanTables.has(tables >> 4)) ||
          (wantsAc && !huffmanTables.has(0x10 | (tables & 0x0f)))
        )
          return false
        if (wantsDc) {
          if (initialScans.has(id)) return false
          initialScans.add(id)
        } else if (!initialScans.has(id)) return false
        selected.add(id)
      }
      inScan = true
      scanBytes = false
    } else if (marker !== 0xdd && marker !== 0xfe && !(marker >= 0xe0 && marker <= 0xef)) return false
    offset += length
  }
  return false
}

function staticWebp(bytes: Buffer, width: number, height: number): boolean {
  if (
    bytes.length < 20 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WEBP' ||
    bytes.readUInt32LE(4) !== bytes.length - 8
  )
    return false
  let image = false
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) return false
    const name = bytes.toString('latin1', offset, offset + 4)
    const size = bytes.readUInt32LE(offset + 4)
    const start = offset + 8
    const end = start + size + (size % 2)
    if (end > bytes.length || (size % 2 && bytes[end - 1] !== 0)) return false

    if (name === 'ANIM' || name === 'ANMF') return false
    if (name === 'VP8X' && (offset !== 12 || size !== 10 || (bytes.readUInt32LE(start) & ~0x3c) !== 0))
      return false
    if (name === 'VP8 ') {
      if (
        image ||
        size <= 10 ||
        bytes[start] & 1 ||
        bytes.readUIntLE(start + 3, 3) !== 0x2a019d ||
        (bytes.readUInt16LE(start + 6) & 0x3fff) !== width ||
        (bytes.readUInt16LE(start + 8) & 0x3fff) !== height
      )
        return false
      image = true
    }
    if (name === 'VP8L') {
      if (image || size <= 5 || bytes[start] !== 0x2f) return false
      const frame = bytes.readUInt32LE(start + 1)
      if (frame >>> 29 !== 0 || (frame & 0x3fff) + 1 !== width || ((frame >>> 14) & 0x3fff) + 1 !== height)
        return false
      image = true
    }
    offset = end
  }
  return image
}

async function validatedType(
  bytes: Buffer,
  signal: AbortSignal,
  declared?: string,
): Promise<string | undefined> {
  if (!bytes.length || bytes.length > maxImageBytes || signal.aborted) return undefined
  const detected = bytes.subarray(0, 8).equals(pngSignature)
    ? 'png'
    : bytes[0] === 0xff && bytes[1] === 0xd8
      ? 'jpg'
      : bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'
        ? 'webp'
        : undefined
  if (!detected) return undefined
  const mime = mediaTypes[detected]
  if (declared !== undefined && mime !== declared) return undefined
  try {
    const { type, width, height } = imageSize(bytes)
    if (type !== detected || !acceptableSize(width, height)) return undefined
    const valid =
      type === 'png'
        ? await staticPng(bytes, width, height, signal)
        : type === 'jpg'
          ? staticJpeg(bytes, width, height)
          : staticWebp(bytes, width, height)
    return valid ? mime : undefined
  } catch {
    return undefined
  }
}

function dataUrl(bytes: Buffer, type: string) {
  return `data:${type};base64,${bytes.toString('base64')}`
}

async function removeFile(path: string) {
  try {
    await unlink(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

type Download = () => Promise<void>
type PendingImage = { controller: AbortController; task: Promise<string | undefined> }

export class MediaCache {
  private readonly directory: string
  private readonly send: typeof request
  private readonly pending = new Map<string, PendingImage>()
  private readonly queue: Download[] = []
  private controller = new AbortController()
  private disk = Promise.resolve()
  private active = 0
  private initialized = false
  private closed = false

  constructor(directory: string, send = request) {
    this.directory = directory
    this.send = send
  }

  async load(url: string, online: boolean): Promise<string | undefined> {
    if (this.closed) return undefined
    const target = imageTarget(url)
    if (!target) return undefined
    const { key } = target
    const read = (signal: AbortSignal) =>
      this.onDisk(async () => {
        try {
          return await this.cached(key, signal)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          return this.cached(target.legacyKey, signal)
        }
      }).catch(() => undefined)
    if (!online) return read(this.controller.signal)

    const pending = this.pending.get(key)
    if (pending) return pending.task
    const controller = new AbortController()
    const signal = AbortSignal.any([this.controller.signal, controller.signal])
    const task = read(signal).then(cached => cached ?? this.fetchImage(target.url, key, signal))
    const current = { controller, task }
    this.pending.set(key, current)
    try {
      return await task
    } finally {
      if (this.pending.get(key) === current) this.pending.delete(key)
    }
  }

  close(): void {
    this.closed = true
    this.cancel()
  }

  async discard(url: string): Promise<void> {
    const target = imageTarget(url)
    if (!target) return
    const { key } = target
    const pending = this.pending.get(key)
    this.pending.delete(key)
    pending?.controller.abort()

    try {
      await this.onDisk(async () => {
        for (const name of [key, target.legacyKey]) {
          const path = join(this.directory, `${name}.img`)
          const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error
          })
          if (info?.isFile()) await removeFile(path)
        }
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('无法移除配图缓存。')
    }
  }

  clear(): Promise<void> {
    this.cancel()
    if (!this.closed) this.controller = new AbortController()
    return this.onDisk(async () => {
      for (const entry of await this.entries()) {
        if (entry.isFile() && (imageFile.test(entry.name) || temporaryFile.test(entry.name))) {
          await removeFile(join(this.directory, entry.name))
        }
      }
    }).catch(() => {
      throw new Error('无法清理配图缓存。')
    })
  }

  private cancel() {
    this.controller.abort()
    this.pending.clear()
    this.queue.length = 0
  }

  private onDisk<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.disk.then(operation)
    this.disk = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  private async entries() {
    try {
      return await readdir(this.directory, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  private async cached(key: string, signal: AbortSignal) {
    if (signal.aborted) return undefined
    const path = join(this.directory, `${key}.img`)
    const info = await lstat(path)
    if (!info.isFile() || info.size < 1 || info.size > maxImageBytes) return undefined
    const file = await open(path, 'r')
    try {
      const opened = await file.stat()
      if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev) return undefined
      const buffer = Buffer.allocUnsafe(info.size + 1)
      const { bytesRead } = await file.read({ buffer })
      if (bytesRead !== info.size) return undefined
      const bytes = buffer.subarray(0, bytesRead)
      const type = await validatedType(bytes, signal)
      if (!type || signal.aborted) return undefined
      const now = new Date()
      await lutimes(path, now, now).catch(() => {})
      return signal.aborted ? undefined : dataUrl(bytes, type)
    } finally {
      await file.close()
    }
  }

  private fetchImage(url: string, key: string, signal: AbortSignal): Promise<string | undefined> {
    if (signal.aborted) return Promise.resolve(undefined)
    return new Promise(resolve => {
      const finish = (result?: string) => {
        signal.removeEventListener('abort', abort)
        resolve(result)
      }
      const abort = () => finish()
      signal.addEventListener('abort', abort, { once: true })
      this.queue.push(async () => {
        if (signal.aborted) return
        try {
          finish(await this.download(url, key, signal))
        } catch {
          finish()
        }
      })
      this.runDownloads()
    })
  }

  private runDownloads() {
    while (this.active < maxDownloads) {
      const run = this.queue.shift()
      if (!run) return
      this.active++
      void run().finally(() => {
        this.active--
        this.runDownloads()
      })
    }
  }

  private async download(url: string, key: string, signal: AbortSignal) {
    const result = await this.send(url, {
      headers: { accept: 'image/png, image/jpeg, image/webp' },
      maxBytes: maxImageBytes,
      maxRedirects: 3,
      redirectAllowed: anonymousImageUrl,
      timeoutMs: 10_000,
      signal,
    })
    if (result.status !== 200 || signal.aborted || result.bytes.byteLength > maxImageBytes) return undefined
    const bytes = Buffer.from(result.bytes)
    const declared = result.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() ?? ''
    const type = await validatedType(bytes, signal, declared)
    if (!type || signal.aborted) return undefined
    await this.onDisk(() => this.store(key, bytes, signal)).catch(() => {})
    return signal.aborted ? undefined : dataUrl(bytes, type)
  }

  private async store(key: string, bytes: Buffer, signal: AbortSignal) {
    if (signal.aborted) return
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const entries: { name: string; size: number; used: number }[] = []
    let total = bytes.length
    const filename = `${key}.img`
    for (const entry of await this.entries()) {
      if (!entry.isFile()) continue
      const path = join(this.directory, entry.name)
      if (!this.initialized && temporaryFile.test(entry.name)) await removeFile(path)
      if (entry.name !== filename && imageFile.test(entry.name)) {
        const { size, mtimeMs } = await lstat(path)
        entries.push({ name: entry.name, size, used: mtimeMs })
        total += size
      }
    }
    this.initialized = true
    const temporary = join(this.directory, `${key}.${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600, signal })
      if (total > maxCacheBytes) {
        entries.sort((a, b) => a.used - b.used)
        for (const entry of entries) {
          if (signal.aborted) return
          await removeFile(join(this.directory, entry.name))
          total -= entry.size
          if (total <= maxCacheBytes) break
        }
      }
      if (!signal.aborted) await rename(temporary, join(this.directory, filename))
    } finally {
      await removeFile(temporary)
    }
  }
}
