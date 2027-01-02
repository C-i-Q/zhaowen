import type { Preferences } from '../shared/types.ts'
import { contentUrl, NetworkError, request, type LocalProxy } from './network.ts'

/** Chromium returns a semicolon-separated route. Never skip a DIRECT or remote first choice. */
export function localProxy(route: string): LocalProxy | undefined {
  const match = /^PROXY\s+(127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})$/i.exec(route.split(';', 1)[0].trim())
  if (!match || Number(match[2]) > 65535) return
  return { host: match[1] === '[::1]' ? '::1' : '127.0.0.1', port: Number(match[2]) }
}

const publicHeaders = new Set(['accept', 'if-modified-since', 'if-none-match', 'x-github-api-version'])

/** Only for anonymous feeds, public posts, replies, covers and Bing. No global proxy settings are changed. */
export function createPublicRequest(
  mode: () => Preferences['publicProxy'],
  resolveProxy: (origin: string) => Promise<string>,
  send: typeof request = request,
): typeof request {
  return async (input, options = {}) => {
    const policy = mode()
    if (
      policy === 'direct' ||
      options.allowLoopback ||
      options.onChunk ||
      (options.method && options.method !== 'GET') ||
      options.body !== undefined ||
      Object.keys(options.headers ?? {}).some(key => !publicHeaders.has(key.toLowerCase())) ||
      contentUrl(input).protocol !== 'https:'
    )
      return send(input, options)

    let failed: NetworkError | undefined
    let retryInput = input
    let remaining = options.maxRedirects ?? 5
    let headers = options.headers
    if (policy === 'fallback') {
      try {
        return await send(input, {
          ...options,
          redirectAllowed: next => {
            const url = new URL(next.href)
            if (options.redirectAllowed && !options.redirectAllowed(next)) return false
            if (url.origin !== new URL(retryInput).origin) headers = undefined
            retryInput = url.href
            remaining--
            return true
          },
        })
      } catch (error) {
        if (
          !(error instanceof NetworkError) ||
          !['offline', 'timeout'].includes(error.code) ||
          options.signal?.aborted ||
          mode() === 'direct'
        )
          throw error
        failed = error
      }
    }
    return send(retryInput, {
      ...options,
      headers,
      maxRedirects: remaining,
      proxy: async origin => {
        const proxy = localProxy(await resolveProxy(origin))
        if (mode() === 'direct') throw new NetworkError('aborted')
        if (!proxy && failed) throw failed
        failed = undefined
        return proxy
      },
    })
  }
}
