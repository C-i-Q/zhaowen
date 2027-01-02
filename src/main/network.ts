import { Buffer, constants as bufferLimits } from 'node:buffer'
import type { LookupAddress } from 'node:dns'
import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { isIP, type LookupFunction } from 'node:net'
import { Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import ipaddr from 'ipaddr.js'

export type LocalProxy = { host: '127.0.0.1' | '::1'; port: number }
export type RequestOptions = {
  method?: 'GET' | 'POST' | 'HEAD'
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  maxBytes?: number
  maxRedirects?: number
  redirectAllowed?: (url: URL) => boolean
  onChunk?: (bytes: Uint8Array) => Promise<void>
  allowLoopback?: boolean
  signal?: AbortSignal
  proxy?: (origin: string) => Promise<LocalProxy | undefined>
}

export type HttpResult = {
  url: string
  status: number
  headers: Record<string, string>
  bytes: Uint8Array
  text: () => string
}

const messages = {
  blocked: '目标地址不在允许的网络范围内。',
  timeout: '网络请求超时。',
  offline: '无法连接到目标服务。',
  tooLarge: '响应超过大小限制。',
  redirect: '重定向不受支持，或超过次数限制。',
  aborted: '网络请求已取消。',
  invalid: '网络请求或响应格式无效。',
}

export class NetworkError extends Error {
  readonly code: keyof typeof messages

  constructor(code: keyof typeof messages) {
    super(messages[code])
    this.name = 'NetworkError'
    this.code = code
  }
}

const defaultTimeout = 15_000
const defaultMaxBytes = 4 * 1024 * 1024
const maxTimer = 2_147_483_647
const redirectStatuses = new Set([301, 302, 303, 307, 308])
const reservedSuffixes = new Set([
  'alt',
  'arpa',
  'corp',
  'example',
  'home',
  'internal',
  'intranet',
  'invalid',
  'lan',
  'local',
  'localdomain',
  'localhost',
  'onion',
  'private',
  'test',
])
const trackingKeys = new Set([
  'dclid',
  'fbclid',
  'gbraid',
  'gclid',
  'igshid',
  'li_fat_id',
  'mc_cid',
  'mc_eid',
  'mkt_tok',
  'msclkid',
  'srsltid',
  'ttclid',
  'twclid',
  'wbraid',
  'yclid',
  '_hsenc',
  '_hsmi',
])
const managedHeaders = new Set([
  'connection',
  'content-length',
  'expect',
  'host',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

type Destination = { url: URL; hostname: string; loopback: boolean }
type Method = NonNullable<RequestOptions['method']>

function addressScope(address: string): 'public' | 'loopback' | 'blocked' {
  const family = isIP(address)
  if (!family || address.includes('%')) return 'blocked'
  const parsed = ipaddr.parse(address)
  // Azure's platform service address is outside the usual special-purpose CIDRs.
  if (address === '168.63.129.16') return 'blocked'
  const range = parsed.range()
  if (range === 'loopback') return 'loopback'
  // IPv6 must be both ordinary unicast and from the global unicast block (2000::/3).
  if (range === 'unicast' && (family === 4 || (parsed.toByteArray()[0] & 0xe0) === 0x20)) return 'public'
  return 'blocked'
}

function checkUrlCharacters(input: string) {
  if (typeof input !== 'string' || /[\s\u0000-\u001f\u007f-\u009f\\]|%(?![0-9a-f]{2})/i.test(input)) {
    throw new NetworkError('invalid')
  }
}

function destination(input: string, allowLoopback = false): Destination {
  checkUrlCharacters(input)
  const scheme = /^[a-z][a-z\d+.-]*:/i.exec(input)?.[0].toLowerCase()
  if (scheme && scheme !== 'http:' && scheme !== 'https:') throw new NetworkError('blocked')
  const authority = /^https?:\/\/([^/?#]+)/i.exec(input)?.[1]
  if (!authority) throw new NetworkError('invalid')
  if (/[@%]/.test(authority)) throw new NetworkError('blocked')

  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new NetworkError('invalid')
  }
  if (url.port === '0') throw new NetworkError('invalid')
  const hostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname.replace(/\.$/, '')
  const family = isIP(hostname)
  const scope = family ? addressScope(hostname) : hostname === 'localhost' ? 'loopback' : 'public'
  if (scope === 'blocked' || (scope === 'loopback' && !allowLoopback)) throw new NetworkError('blocked')
  if (family === 4 && authority.split(':', 1)[0] !== hostname) throw new NetworkError('invalid')

  if (!family && scope === 'public') {
    const labels = hostname.split('.')
    if (labels.length < 2 || reservedSuffixes.has(labels[labels.length - 1])) throw new NetworkError('blocked')
    if (hostname.length > 253 || labels.some(label => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label))) {
      throw new NetworkError('invalid')
    }
  }
  if (!family) url.hostname = hostname
  return { url, hostname, loopback: scope === 'loopback' }
}

export function publicUrl(input: string): URL {
  return destination(input).url
}

const credentialParameter =
  /^(?:(?:access|api|client|auth|secret|session|refresh)[_-]?(?:key|secret|token)(?:[_-]?id)?|auth|authorization|bearer|credential|jwt|key|key-pair-id|password|policy|secret|sig(?:nature)?|token|x-(?:amz|goog)-.+)$/i
export function anonymousUrl(url: URL) {
  if (url.href.length > 4096 || url.username || url.password) return false
  for (const name of url.searchParams.keys()) if (credentialParameter.test(name)) return false
  for (const name of new URLSearchParams(url.hash.slice(1).split('?').at(-1)).keys())
    if (credentialParameter.test(name)) return false
  return true
}
export function contentUrl(input: string) {
  const url = publicUrl(input)
  if (!anonymousUrl(url)) throw new NetworkError('blocked')
  return url
}

export function canonicalUrl(input: string): string {
  const url = publicUrl(input)
  if (url.search) {
    const fields = url.search.slice(1).split('&')
    const retained = fields.filter(field => {
      const encodedKey = field.split('=', 1)[0]
      const key = new URLSearchParams(`key=${encodedKey}`).get('key')!.toLowerCase()
      return !key.startsWith('utm_') && !trackingKeys.has(key)
    })
    if (retained.length !== fields.length) url.search = retained.join('&')
  }
  return url.href
}

function deadline(milliseconds: number, external?: AbortSignal) {
  const controller = new AbortController()
  const timeout = new NetworkError('timeout')
  const timer = setTimeout(() => controller.abort(timeout), milliseconds)
  const signal = external ? AbortSignal.any([external, controller.signal]) : controller.signal
  return { signal, timeout, close: () => clearTimeout(timer) }
}

function networkError(error: unknown, signal: AbortSignal, timeout: NetworkError): NetworkError {
  if (signal.aborted) return signal.reason === timeout ? timeout : new NetworkError('aborted')
  if (error instanceof NetworkError) return error
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (code === 'ETIMEDOUT') return new NetworkError('timeout')
  if (
    code?.startsWith('HPE_') ||
    code?.startsWith('Z_') ||
    code?.startsWith('ERR_CL_') ||
    code?.startsWith('ERR__ERROR_FORMAT_')
  ) {
    return new NetworkError('invalid')
  }
  return new NetworkError('offline')
}

// OS DNS and system proxy resolution cannot themselves be interrupted.
async function interruptible<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort!: () => void
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    const result = await Promise.race([work, cancelled])
    signal.throwIfAborted()
    return result
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

async function approvedAddresses(target: Destination, signal: AbortSignal): Promise<LookupAddress[]> {
  signal.throwIfAborted()
  const family = isIP(target.hostname)
  if (family) return [{ address: target.hostname, family }]
  if (target.loopback)
    return [
      { address: '::1', family: 6 },
      { address: '127.0.0.1', family: 4 },
    ]
  const lookup = dns.lookup(`${target.hostname}.`, { all: true, order: 'verbatim' }).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOTFOUND' || code === 'ENODATA') throw new NetworkError('invalid')
    throw error
  })
  const addresses = await interruptible(lookup, signal)
  if (!addresses.length) throw new NetworkError('offline')
  if (addresses.some(({ address, family }) => isIP(address) !== family || addressScope(address) !== 'public'))
    throw new NetworkError('blocked')
  return addresses
}

export async function verifyPublicUrl(input: string, external?: AbortSignal): Promise<URL> {
  if (external !== undefined && !(external instanceof AbortSignal)) throw new NetworkError('invalid')
  const target = destination(input)
  const { signal, timeout, close } = deadline(defaultTimeout, external)
  try {
    await approvedAddresses(target, signal)
    return target.url
  } catch (error) {
    throw networkError(error, signal, timeout)
  } finally {
    close()
  }
}

function checkedHeaders(headers?: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = Object.create(null)
  if (headers === undefined) return result
  if (headers === null || typeof headers !== 'object' || Array.isArray(headers))
    throw new NetworkError('invalid')
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase()
    if (managedHeaders.has(name) || typeof value !== 'string') throw new NetworkError('invalid')
    try {
      http.validateHeaderName(name)
      http.validateHeaderValue(name, value)
    } catch {
      throw new NetworkError('invalid')
    }
    result[name] = value
  }
  return result
}

function pinnedLookup(addresses: LookupAddress[]): LookupFunction {
  // Keep the hostname for Host/SNI, but supply only the inspected addresses to the socket.
  return (_hostname, options, callback) => {
    if (options.all) callback(null, addresses)
    else callback(null, addresses[0].address, addresses[0].family)
  }
}

/** A local HTTP proxy transports TLS to a previously approved address. The origin
 * hostname is retained for SNI, certificate validation and the HTTP Host header. */
function tunnelAgent(proxy: LocalProxy, target: Destination, address: LookupAddress, signal: AbortSignal) {
  if (
    !['127.0.0.1', '::1'].includes(proxy.host) ||
    !Number.isInteger(proxy.port) ||
    proxy.port < 1 ||
    proxy.port > 65535
  )
    throw new NetworkError('blocked')
  const ip = address.family === 6 ? `[${address.address}]` : address.address
  // These fixed public endpoints require hostname routing on some local proxies.
  // DNS has already passed the public-address check. Never let arbitrary feed
  // names, paths, credentials or nonstandard ports choose a CONNECT hostname.
  const { origin, pathname } = target.url
  const named =
    (origin === 'https://publish.x.com' && pathname === '/oembed') ||
    (origin === 'https://www.v2ex.com' && ['/api/topics/hot.json', '/api/replies/show.json'].includes(pathname))
  const authority = named ? `${target.hostname}:443` : `${ip}:${target.url.port || 443}`
  return new Promise<https.Agent>((resolve, reject) => {
    const req = http.request({
      hostname: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: authority,
      headers: { host: authority },
      agent: false,
      signal,
    })
    req.once('error', reject)
    req.once('connect', (res, socket, head) => {
      if (signal.aborted || res.statusCode !== 200 || head.length) {
        socket.destroy()
        reject(new NetworkError('offline'))
        return
      }
      const agent = new https.Agent({ keepAlive: false, maxCachedSessions: 0 })
      agent.createConnection = () =>
        tls.connect({
          socket,
          host: target.hostname,
          servername: isIP(target.hostname) ? undefined : target.hostname,
          rejectUnauthorized: true,
          ALPNProtocols: ['http/1.1'],
        })
      resolve(agent)
    })
    req.end()
  })
}

async function openResponse(
  target: Destination,
  addresses: LookupAddress[],
  method: Method,
  headers: Record<string, string>,
  body: string | undefined,
  signal: AbortSignal,
  proxy?: LocalProxy,
): Promise<http.IncomingMessage> {
  const { url, hostname } = target
  const transport = url.protocol === 'https:' ? https : http
  const requestHeaders: Record<string, string> = {
    'user-agent': 'Zhaowen/1.0',
    'accept-encoding': 'gzip, deflate, br',
    ...headers,
  }
  if (body !== undefined) requestHeaders['content-length'] = String(Buffer.byteLength(body))

  const connection: https.RequestOptions & { autoSelectFamily: boolean } = {
    protocol: url.protocol,
    hostname,
    port: url.port || undefined,
    path: url.pathname + url.search,
    method,
    headers: requestHeaders,
    lookup: pinnedLookup(addresses),
    agent: proxy
      ? await tunnelAgent(proxy, target, addresses.find(a => a.family === 4) ?? addresses[0], signal)
      : false,
    signal,
    autoSelectFamily: true,
    rejectUnauthorized: true,
  }
  return new Promise((resolve, reject) => {
    const outgoing = transport.request(connection, response => {
      response.on('error', reject)
      resolve(response)
    })
    outgoing.once('error', reject)
    outgoing.once('upgrade', (_response, socket) => {
      socket.destroy()
      reject(new NetworkError('invalid'))
    })
    outgoing.end(body)
  })
}

function redirectedTarget(
  current: Destination,
  location: string | undefined,
  initialLoopback: boolean,
  initialMethod: Method,
): Destination {
  if (!location) throw new NetworkError('redirect')
  checkUrlCharacters(location)
  let target: Destination
  if (location.startsWith('//')) target = destination(`${current.url.protocol}${location}`, initialLoopback)
  else if (/^[a-z][a-z\d+.-]*:/i.test(location)) target = destination(location, initialLoopback)
  else target = destination(new URL(location, current.url).href, initialLoopback)

  const differentOrigin = target.url.origin !== current.url.origin
  if (
    (current.url.protocol === 'https:' && target.url.protocol === 'http:') ||
    (differentOrigin && (initialLoopback || initialMethod === 'POST'))
  ) {
    throw new NetworkError('redirect')
  }
  return target
}

function checkRedirectPolicy(allowed: (url: URL) => boolean, target: URL): void {
  try {
    if (allowed(new URL(target.href)) === true) return
  } catch {
    // Treat failed evaluation as a denial without exposing the caller's error.
  }
  throw new NetworkError('redirect')
}

function responseDecoder(encoding: string | undefined): Transform | undefined {
  switch (encoding?.trim().toLowerCase()) {
    case undefined:
    case '':
    case 'identity':
      return undefined
    case 'gzip':
    case 'x-gzip':
      return createGunzip()
    case 'deflate':
      return createInflate()
    case 'br':
      return createBrotliDecompress()
    default:
      throw new NetworkError('invalid')
  }
}

async function readBytes(
  response: http.IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
  onChunk?: RequestOptions['onChunk'],
): Promise<Buffer> {
  const decoder = responseDecoder(response.headers['content-encoding'])
  const chunks: Buffer[] = []
  let bytes = 0
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length
      if (bytes > maxBytes) callback(new NetworkError('tooLarge'))
      else if (onChunk)
        void onChunk(chunk).then(
          () => callback(),
          () => callback(new NetworkError('invalid')),
        )
      else {
        chunks.push(chunk)
        callback()
      }
    },
  })
  if (decoder) {
    // Compression headers can make a small representation larger on the wire than when decoded.
    const wireLimit = maxBytes + 64 * 1024
    let wireBytes = 0
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        wireBytes += chunk.length
        if (wireBytes > wireLimit) callback(new NetworkError('tooLarge'))
        else callback(null, chunk)
      },
    })
    await pipeline(response, meter, decoder, sink, { signal })
  } else {
    await pipeline(response, sink, { signal })
  }
  return onChunk ? Buffer.alloc(0) : Buffer.concat(chunks, bytes)
}

function decodeText(bytes: Buffer, contentType: string | undefined): string {
  const declared = /(?:^|;)\s*charset\s*=\s*["']?([^;\s"']+)/i.exec(contentType ?? '')?.[1]
  let charset = declared
  if (bytes[0] === 0xff && bytes[1] === 0xfe) charset = 'utf-16le'
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) charset = 'utf-16be'
  else if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) charset = 'utf-8'
  else if (!charset) {
    const prefix = bytes.subarray(0, 1024).toString('latin1')
    charset = /^\s*<\?xml\s[^>]*\bencoding\s*=\s*["']([^"']+)/i.exec(prefix)?.[1]
    if (!charset && /html/i.test(contentType ?? '')) {
      charset = /<meta\s[^>]*?\bcharset\s*=\s*["']?([^\s"'/>;]+)/i.exec(prefix)?.[1]
    }
  }
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

export async function request(input: string, options: RequestOptions = {}): Promise<HttpResult> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new NetworkError('invalid')
  const {
    method: initialMethod = 'GET',
    timeoutMs = defaultTimeout,
    maxBytes = defaultMaxBytes,
    maxRedirects = 5,
    redirectAllowed,
    allowLoopback,
    signal: external,
  } = options
  let method = initialMethod
  let body = options.body
  if (
    (method !== 'GET' && method !== 'POST' && method !== 'HEAD') ||
    (body !== undefined && (typeof body !== 'string' || method !== 'POST')) ||
    (external !== undefined && !(external instanceof AbortSignal)) ||
    (redirectAllowed !== undefined && typeof redirectAllowed !== 'function') ||
    (options.onChunk !== undefined && typeof options.onChunk !== 'function') ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > maxTimer ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 0 ||
    maxBytes > bufferLimits.MAX_LENGTH - 64 * 1024 ||
    !Number.isSafeInteger(maxRedirects) ||
    maxRedirects < 0
  ) {
    throw new NetworkError('invalid')
  }
  let headers = checkedHeaders(options.headers)
  let target = destination(input, allowLoopback === true)
  const initialLoopback = target.loopback
  let loopbackPeer: LookupAddress | undefined
  const { signal, timeout, close } = deadline(timeoutMs, external)
  try {
    for (let redirects = 0; ; redirects++) {
      signal.throwIfAborted()
      const addresses = loopbackPeer ? [loopbackPeer] : await approvedAddresses(target, signal)
      let proxy: LocalProxy | undefined
      if (options.proxy) {
        if (
          target.loopback ||
          target.url.protocol !== 'https:' ||
          method !== 'GET' ||
          !anonymousUrl(target.url)
        )
          throw new NetworkError('blocked')
        proxy = await interruptible(options.proxy(target.url.origin), signal)
      }
      const response = await openResponse(target, addresses, method, headers, body, signal, proxy)
      try {
        signal.throwIfAborted()
        const status = response.statusCode ?? 0
        if (redirectStatuses.has(status)) {
          if (redirects >= maxRedirects) throw new NetworkError('redirect')
          const next = redirectedTarget(target, response.headers.location, initialLoopback, initialMethod)
          if (redirectAllowed) checkRedirectPolicy(redirectAllowed, next.url)
          if (initialLoopback) {
            // A single localhost port can have distinct listeners on IPv4 and IPv6.
            loopbackPeer = addresses.find(({ address }) => address === response.socket.remoteAddress)
            if (!loopbackPeer) throw new NetworkError('blocked')
          }
          if (next.url.origin !== target.url.origin) headers = Object.create(null)
          if (method === 'POST' && (status === 301 || status === 302 || status === 303)) {
            method = 'GET'
            body = undefined
            for (const name of Object.keys(headers)) if (name.startsWith('content-')) delete headers[name]
          }
          target = next
          continue
        }

        const responseHeaders: Record<string, string> = Object.create(null)
        for (const [name, value] of Object.entries(response.headers)) {
          if (value !== undefined)
            responseHeaders[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value
        }
        const empty =
          method === 'HEAD' ||
          status === 204 ||
          status === 205 ||
          status === 304 ||
          response.headers['content-length'] === '0'
        const bytes = empty ? Buffer.alloc(0) : await readBytes(response, maxBytes, signal, options.onChunk)
        return {
          url: target.url.href,
          status,
          headers: responseHeaders,
          bytes,
          text: () => decodeText(bytes, responseHeaders['content-type']),
        }
      } finally {
        response.destroy()
      }
    }
  } catch (error) {
    throw networkError(error, signal, timeout)
  } finally {
    close()
  }
}
