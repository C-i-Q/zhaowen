import { ElementType, parseDocument } from 'htmlparser2'
import { z } from 'zod'
import type { SearchConfig } from '../shared/types.ts'
import { inferLanguage } from '../shared/language.ts'
import { parseFeed, type FeedItem } from './feeds.ts'
import {
  canonicalUrl,
  NetworkError,
  publicUrl,
  request as defaultRequest,
  verifyPublicUrl as defaultVerifyPublicUrl,
  type HttpResult,
  type RequestOptions,
} from './network.ts'

export type SearchErrorCode = 'needsConfig' | 'limited' | 'denied' | 'offline' | 'failed'

export type SearchDeps = {
  request?: (url: string, options?: RequestOptions) => Promise<HttpResult>
  verifyPublicUrl?: (url: string, signal?: AbortSignal) => Promise<URL>
  now?: number
}

export type PlatformHint = {
  name: string
  site: string
  kind: 'D' | 'E'
  note: string
}

const errorMessages: Record<SearchErrorCode, string> = {
  needsConfig: '搜索服务未启用或配置无效，请检查设置。',
  limited: '搜索服务请求过于频繁，已触发限流。',
  denied: '搜索服务拒绝访问，请检查密钥或实例权限。',
  offline: '无法连接到搜索服务，或请求超时。',
  failed: '搜索服务返回异常或结果格式无效。',
}

export class SearchError extends Error {
  readonly code: SearchErrorCode

  constructor(code: SearchErrorCode, message?: string) {
    super(message ?? errorMessages[code])
    this.name = 'SearchError'
    this.code = code
  }
}

export const platforms: PlatformHint[] = [
  {
    name: 'X',
    site: 'x.com',
    kind: 'D',
    note: '仅能通过搜索命中公开索引页面，受登录墙限制且时效与完整性无保证。',
  },
  {
    name: 'Reddit',
    site: 'reddit.com',
    kind: 'D',
    note: '仅能通过搜索命中公开索引页面，不能直接读取实时帖文或私密版块。',
  },
  {
    name: 'B站',
    site: 'bilibili.com',
    kind: 'E',
    note: '仅能通过搜索命中公开索引页面，不保证完整视频信息、评论或最新动态。',
  },
  {
    name: '知乎',
    site: 'zhihu.com',
    kind: 'E',
    note: '仅能通过搜索命中公开索引页面，受登录墙与索引范围限制。',
  },
  {
    name: '微博',
    site: 'weibo.com',
    kind: 'E',
    note: '仅能通过搜索命中公开索引页面，无法获取实时流或登录可见内容。',
  },
  {
    name: '小红书',
    site: 'xiaohongshu.com',
    kind: 'E',
    note: '仅能通过搜索命中公开索引页面，正文与最新笔记多受登录墙限制。',
  },
  {
    name: '公众号',
    site: 'mp.weixin.qq.com',
    kind: 'E',
    note: '仅能通过搜索命中公开索引页面，无法稳定覆盖全部公众号或历史更新。',
  },
]

const bingEndpoint = 'https://www.bing.com/search'
const bingSearchOrigins = new Set(['https://www.bing.com', 'https://cn.bing.com'])
const braveEndpoint = 'https://api.search.brave.com/res/v1/web/search'
const tavilyEndpoint = 'https://api.tavily.com/search'

const timeoutMs = 15_000
const maxResponseBytes = 2 * 1024 * 1024
const maxResults = 20
const maxCandidates = 40
const maxVerifyConcurrency = 4
const maxQueryLength = 300
const maxTitleLength = 300
const maxExcerptLength = 1200
const dayMs = 24 * 60 * 60 * 1000
const maxFutureSkewMs = dayMs
const redirectStatuses = new Set([301, 302, 303, 307, 308])

const searchConfigSchema = z.object({
  engine: z.enum(['bing', 'brave', 'tavily', 'searxng']),
  endpoint: z.string().max(2048),
  enabled: z.boolean(),
  days: z.number().int().min(1).max(365),
})

const braveResultSchema = z.object({
  title: z.string().optional(),
  url: z.string(),
  description: z.string().optional(),
  page_age: z.string().nullable().optional(),
  language: z.string().optional(),
  thumbnail: z.object({ src: z.string().optional() }).nullable().optional(),
})

const braveResponseSchema = z
  .object({
    type: z.literal('search').optional(),
    error: z.never().optional(),
    web: z
      .object({
        results: z.array(braveResultSchema),
      })
      .optional(),
  })
  .refine(response => response.type === 'search' || response.web !== undefined)

const tavilyResultSchema = z.object({
  title: z.string().optional(),
  url: z.string(),
  content: z.string().optional(),
  published_date: z.string().nullable().optional(),
})

const tavilyResponseSchema = z.object({
  results: z.array(tavilyResultSchema),
})

const searxResultSchema = z.object({
  title: z.string().optional(),
  url: z.string(),
  content: z.string().optional(),
  publishedDate: z.string().nullable().optional(),
  pubdate: z.string().nullable().optional(),
  thumbnail: z.string().nullable().optional(),
})

const searxResponseSchema = z.object({
  results: z.array(searxResultSchema),
})

function normalizeSite(site: string | undefined): string | undefined {
  if (site === undefined) return undefined
  const trimmed = site.trim().toLowerCase().replace(/\.$/, '')
  if (!trimmed) return undefined
  if (trimmed.length > 253 || /[^a-z\d.-]/.test(trimmed)) {
    throw new SearchError('needsConfig', '站点限定必须是合法的公开域名。')
  }
  let url: URL
  try {
    url = publicUrl(`https://${trimmed}/`)
  } catch {
    throw new SearchError('needsConfig', '站点限定必须是合法的公开域名。')
  }
  if (/^\d+(?:\.\d+){3}$/.test(url.hostname) || url.hostname.startsWith('[')) {
    throw new SearchError('needsConfig', '站点限定必须是合法的公开域名。')
  }
  return url.hostname
}

function normalizeQuery(query: string): string {
  if (typeof query !== 'string') throw new SearchError('needsConfig', '搜索关键词无效。')
  const trimmed = query.trim()
  if (!trimmed || trimmed.length > maxQueryLength || /[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) {
    throw new SearchError('needsConfig', '搜索关键词长度或格式无效。')
  }
  return trimmed
}

function searxSearchUrl(endpoint: string): URL {
  const trimmed = endpoint.trim()
  if (!trimmed) throw new SearchError('needsConfig', 'SearXNG 必须填写自建 HTTPS 基址。')
  let url: URL
  try {
    url = publicUrl(trimmed)
  } catch {
    throw new SearchError('needsConfig', 'SearXNG 地址必须是合法的公开 HTTPS 地址。')
  }
  if (url.protocol !== 'https:' || url.search || url.hash) {
    throw new SearchError('needsConfig', 'SearXNG 地址必须是不带查询参数的 HTTPS 基址。')
  }
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = path.endsWith('/search') ? path : `${path}/search`
  return url
}

export function validateSearch(config: SearchConfig): void {
  const parsed = searchConfigSchema.safeParse(config)
  if (!parsed.success) throw new SearchError('needsConfig')
  const { engine, endpoint, enabled } = parsed.data
  if (!enabled) throw new SearchError('needsConfig', '搜索服务尚未启用。')
  if (engine === 'searxng') {
    searxSearchUrl(endpoint)
    return
  }
  if (endpoint.trim()) {
    throw new SearchError('needsConfig', '官方搜索引擎使用固定端点，不接受自定义地址。')
  }
}

function requireKey(key: string | undefined): string {
  const trimmed = key?.trim() ?? ''
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new SearchError('needsConfig', '缺少或无效的搜索服务 API 密钥。')
  }
  return trimmed
}

function cleanText(value: string, limit: number): string {
  const text = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g, char =>
      /\s/.test(char) ? ' ' : '',
    )
    .replace(/\s+/gu, ' ')
    .trim()
  return text
    .slice(0, limit)
    .replace(/[\uD800-\uDBFF]$/u, '')
    .trimEnd()
}

function plainText(value: string | undefined, limit: number): string {
  if (!value) return ''
  if (!/[<&]/.test(value)) return cleanText(value, limit)
  const doc = parseDocument(value)
  const parts: string[] = []
  const stack: Array<(typeof doc.children)[number]> = doc.children.slice().reverse()
  while (stack.length) {
    const node = stack.pop()
    if (node?.type === ElementType.Text) parts.push(node.data)
    else if (node && (node.type === ElementType.Tag || node.type === ElementType.CDATA)) {
      if (node.type === ElementType.Tag && (node.name === 'script' || node.name === 'style')) continue
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i])
    }
  }
  return cleanText(parts.join(''), limit)
}

function parseTimestamp(value: string | null | undefined, now: number): number | undefined {
  if (!value) return undefined
  const text = value.trim()
  if (!text) return undefined
  const iso =
    /^(\d{4})-(\d{2})-(\d{2})(?:[Tt]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:?\d{2})?)?$/.exec(text)
  const rfc =
    /^(?:[a-z]{3},?\s+)?(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+(\d{4})\s+\d{1,2}:\d{2}(?::\d{2})?\s+(?:[+-]\d{4}|[a-z]{1,5})$/i.exec(
      text,
    )
  if (!iso && !rfc) return undefined
  const parsed = Date.parse(text)
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > now + maxFutureSkewMs) return undefined
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  const year = iso ? Number(iso[1]) : Number(rfc![3])
  const month = iso ? Number(iso[2]) : months.indexOf(rfc![2].toLowerCase()) + 1
  const day = iso ? Number(iso[3]) : Number(rfc![1])
  const calendar = new Date(0)
  calendar.setUTCFullYear(year, month - 1, day)
  if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return undefined
  return parsed
}

function matchesSite(hostname: string, site: string | undefined): boolean {
  if (!site) return true
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return host === site || host.endsWith(`.${site}`)
}

function safeImage(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  try {
    return publicUrl(value.trim()).href
  } catch {
    return undefined
  }
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new SearchError('failed', '搜索请求已取消。')
}

function mapNetworkError(error: unknown): SearchError {
  if (error instanceof SearchError) return error
  if (error instanceof NetworkError) {
    if (error.code === 'offline' || error.code === 'timeout') return new SearchError('offline')
    if (error.code === 'blocked') return new SearchError('needsConfig')
    if (error.code === 'aborted') return new SearchError('failed', '搜索请求已取消。')
    return new SearchError('failed')
  }
  return new SearchError('failed')
}

function checkStatus(result: HttpResult): void {
  if (redirectStatuses.has(result.status)) {
    throw new SearchError('failed', '搜索服务发生未授权的重定向。')
  }
  if (result.status === 429) throw new SearchError('limited')
  if (result.status === 401 || result.status === 403) throw new SearchError('denied')
  if (result.status < 200 || result.status >= 300) throw new SearchError('failed')
}

function parseJsonBody(result: HttpResult): unknown {
  const contentType = result.headers['content-type']?.toLowerCase() ?? ''
  if (contentType && !contentType.includes('json')) {
    throw new SearchError('failed', '搜索服务未返回 JSON 结果。')
  }
  const text = result.text()
  if (text.length > maxResponseBytes) throw new SearchError('failed')
  try {
    return JSON.parse(text)
  } catch {
    throw new SearchError('failed', '搜索服务 JSON 格式无效。')
  }
}

async function fetchJson(
  url: string,
  options: RequestOptions,
  httpRequest: (url: string, options?: RequestOptions) => Promise<HttpResult>,
): Promise<unknown> {
  let result: HttpResult
  try {
    result = await httpRequest(url, {
      ...options,
      timeoutMs,
      maxBytes: maxResponseBytes,
      maxRedirects: 0,
      allowLoopback: false,
    })
  } catch (error) {
    throwIfCancelled(options.signal)
    throw mapNetworkError(error)
  }
  throwIfCancelled(options.signal)
  checkStatus(result)
  return parseJsonBody(result)
}

function effectiveQuery(query: string, site: string | undefined): string {
  if (!site) return query
  const operator = `site:${site}`
  if (query.toLowerCase().includes(operator)) return query
  return `${query} ${operator}`
}

function braveFreshness(days: number): string {
  if (days <= 1) return 'pd'
  if (days <= 7) return 'pw'
  if (days <= 31) return 'pm'
  return 'py'
}

function rangeFromDays(days: number): 'day' | 'week' | 'month' | 'year' {
  if (days <= 1) return 'day'
  if (days <= 7) return 'week'
  if (days <= 31) return 'month'
  return 'year'
}

function searxTimeRange(days: number): 'day' | 'month' | 'year' {
  if (days <= 1) return 'day'
  if (days <= 31) return 'month'
  return 'year'
}

function withinDays(timestamp: number | undefined, days: number, now: number): boolean {
  if (timestamp === undefined) return true
  return timestamp >= now - days * dayMs && timestamp <= now + maxFutureSkewMs
}

function parseBingPubDate(value: string): number | undefined {
  const text = value.trim()
  const zh =
    /^(?:周[一二三四五六日天],\s*)?(\d{1,2})\s+(\d{1,2})月\s+(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?\s+GMT$/i.exec(
      text,
    )
  if (!zh) return undefined
  const day = Number(zh[1])
  const month = Number(zh[2])
  const year = Number(zh[3])
  const hour = Number(zh[4])
  const minute = Number(zh[5])
  const second = Number(zh[6] ?? '0')
  const timestamp = Date.UTC(year, month - 1, day, hour, minute, second)
  const check = new Date(timestamp)
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return undefined
  }
  return timestamp
}

type Candidate = {
  title: string
  url: string
  excerpt: string
  publishedAt?: number
  image?: string
  language?: string
  author?: string
  filterDate?: number
}

function makeCandidate(input: {
  title?: string
  url: string
  excerpt?: string
  publishedAt?: number
  filterDate?: number
  image?: string | null
  language?: string
  author?: string
}): Candidate | undefined {
  let canonical: string
  try {
    canonical = canonicalUrl(input.url.trim())
  } catch {
    return undefined
  }
  const excerpt = plainText(input.excerpt, maxExcerptLength)
  const title = plainText(input.title, maxTitleLength) || excerpt.slice(0, maxTitleLength)
  if (!title) return undefined
  return {
    title,
    url: canonical,
    excerpt,
    publishedAt: input.publishedAt,
    filterDate: input.filterDate ?? input.publishedAt,
    image: safeImage(input.image),
    language: input.language ? cleanText(input.language, 40) || undefined : undefined,
    author: input.author ? cleanText(input.author, 160) || undefined : undefined,
  }
}

function isBingSearchUrl(url: URL): boolean {
  return bingSearchOrigins.has(url.origin) && url.pathname === '/search' && !url.username && !url.password
}

async function runBing(
  query: string,
  site: string | undefined,
  signal: AbortSignal | undefined,
  httpRequest: (url: string, options?: RequestOptions) => Promise<HttpResult>,
  now: number,
): Promise<Candidate[]> {
  const url = new URL(bingEndpoint)
  url.searchParams.set('q', effectiveQuery(query, site))
  url.searchParams.set('format', 'rss')

  let result: HttpResult
  try {
    result = await httpRequest(url.href, {
      method: 'GET',
      headers: { accept: 'application/rss+xml, application/xml, text/xml;q=0.9' },
      timeoutMs,
      maxBytes: maxResponseBytes,
      // Bing web RSS may redirect www.bing.com -> cn.bing.com with no credentials attached.
      maxRedirects: 1,
      redirectAllowed: isBingSearchUrl,
      allowLoopback: false,
      signal,
    })
  } catch (error) {
    throwIfCancelled(signal)
    throw mapNetworkError(error)
  }
  throwIfCancelled(signal)
  const finalUrl = (() => {
    try {
      return publicUrl(result.url)
    } catch {
      throw new SearchError('failed', 'Bing 搜索返回了不安全的地址。')
    }
  })()
  if (!isBingSearchUrl(finalUrl)) {
    throw new SearchError('failed', 'Bing 搜索跳转到非预期的地址。')
  }
  checkStatus(result)
  const contentType = result.headers['content-type']?.toLowerCase() ?? ''
  if (contentType && !contentType.includes('xml') && !contentType.includes('rss')) {
    throw new SearchError('failed', 'Bing 未返回 RSS 结果。')
  }
  const body = result.text()
  if (/^\s*(?:<!doctype\s+html|<html\b)/i.test(body)) {
    throw new SearchError('failed', 'Bing 返回了网页而非 RSS 结果。')
  }
  let parsed: FeedItem[]
  try {
    parsed = parseFeed(body, finalUrl.href, now)
  } catch {
    throw new SearchError('failed', 'Bing RSS 结果格式无效。')
  }

  // Bing China RSS emits localized pubDate strings (e.g. "周五, 01 1月 2027 07:37:00 GMT")
  // that generic RFC822 parsers skip; extract them only for recency filtering, never as publishedAt.
  const localizedDates = new Map<string, number>()
  const rssDoc = parseDocument(body, { xmlMode: true })
  const findChildText = (children: typeof rssDoc.children, tag: string): string | undefined => {
    const node = children.find(child => child.type === ElementType.Tag && child.name === tag)
    if (!node || node.type !== ElementType.Tag) return undefined
    const text = node.children
      .map(part => (part.type === ElementType.Text ? part.data : ''))
      .join('')
      .trim()
    return text || undefined
  }
  const rssStack = rssDoc.children.slice()
  while (rssStack.length) {
    const node = rssStack.pop()
    if (!node || node.type !== ElementType.Tag) continue
    if (node.name === 'item') {
      const rawLink = findChildText(node.children, 'link')
      const rawDate = findChildText(node.children, 'pubDate')
      if (rawLink && rawDate) {
        const timestamp = parseBingPubDate(rawDate)
        if (timestamp !== undefined) {
          try {
            localizedDates.set(canonicalUrl(rawLink), timestamp)
          } catch {
            // Ignore malformed item links; parseFeed already handles item filtering.
          }
        }
      }
      continue
    }
    for (const child of node.children) rssStack.push(child)
  }

  const candidates: Candidate[] = []
  for (const item of parsed) {
    let filterDate = item.publishedAt
    if (filterDate === undefined) {
      try {
        filterDate = localizedDates.get(canonicalUrl(item.url))
      } catch {
        filterDate = undefined
      }
    }
    // Bing Web RSS pubDate often reflects crawl/index time rather than article publication time.
    const candidate = makeCandidate({
      title: item.title,
      url: item.url,
      excerpt: item.excerpt,
      publishedAt: undefined,
      filterDate,
      image: item.image,
      // Bing may set the entire channel to the search UI language, even when
      // individual hits are in another language. Prefer the text of each hit.
      language: inferLanguage(item.title + ' ' + item.excerpt) ?? item.language,
      author: item.author,
    })
    if (candidate) candidates.push(candidate)
  }
  return candidates
}

async function runBrave(
  config: SearchConfig,
  key: string,
  query: string,
  site: string | undefined,
  signal: AbortSignal | undefined,
  httpRequest: (url: string, options?: RequestOptions) => Promise<HttpResult>,
  now: number,
): Promise<Candidate[]> {
  const url = new URL(braveEndpoint)
  url.searchParams.set('q', effectiveQuery(query, site))
  url.searchParams.set('count', String(maxResults))
  url.searchParams.set('freshness', braveFreshness(config.days))
  url.searchParams.set('text_decorations', 'false')

  const raw = await fetchJson(
    url.href,
    {
      method: 'GET',
      headers: {
        accept: 'application/json',
        'x-subscription-token': key,
      },
      signal,
    },
    httpRequest,
  )

  const parsed = braveResponseSchema.safeParse(raw)
  if (!parsed.success) throw new SearchError('failed', 'Brave 搜索结果格式无效。')
  const rows = parsed.data.web?.results ?? []
  const candidates: Candidate[] = []
  for (const row of rows) {
    // Prefer page_age; never fall back to page_fetched / fetched_content_timestamp.
    const publishedAt = parseTimestamp(row.page_age, now)
    const candidate = makeCandidate({
      title: row.title,
      url: row.url,
      excerpt: row.description,
      publishedAt,
      image: row.thumbnail?.src,
      language: row.language,
    })
    if (candidate) candidates.push(candidate)
  }
  return candidates
}

async function runTavily(
  config: SearchConfig,
  key: string,
  query: string,
  site: string | undefined,
  signal: AbortSignal | undefined,
  httpRequest: (url: string, options?: RequestOptions) => Promise<HttpResult>,
  now: number,
): Promise<Candidate[]> {
  const body: Record<string, unknown> = {
    query: effectiveQuery(query, site),
    search_depth: 'basic',
    max_results: maxResults,
    time_range: rangeFromDays(config.days),
  }
  if (site) body.include_domains = [site]

  const raw = await fetchJson(
    tavilyEndpoint,
    {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal,
    },
    httpRequest,
  )

  const parsed = tavilyResponseSchema.safeParse(raw)
  if (!parsed.success) throw new SearchError('failed', 'Tavily 搜索结果格式无效。')
  const candidates: Candidate[] = []
  for (const row of parsed.data.results) {
    const candidate = makeCandidate({
      title: row.title,
      url: row.url,
      excerpt: row.content,
      publishedAt: parseTimestamp(row.published_date, now),
    })
    if (candidate) candidates.push(candidate)
  }
  return candidates
}

async function runSearxng(
  config: SearchConfig,
  query: string,
  site: string | undefined,
  signal: AbortSignal | undefined,
  httpRequest: (url: string, options?: RequestOptions) => Promise<HttpResult>,
  now: number,
): Promise<Candidate[]> {
  const url = searxSearchUrl(config.endpoint)
  url.searchParams.set('q', effectiveQuery(query, site))
  url.searchParams.set('format', 'json')
  url.searchParams.set('time_range', searxTimeRange(config.days))

  const raw = await fetchJson(
    url.href,
    {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal,
    },
    httpRequest,
  )

  const parsed = searxResponseSchema.safeParse(raw)
  if (!parsed.success) throw new SearchError('failed', 'SearXNG 搜索结果格式无效。')
  const candidates: Candidate[] = []
  for (const row of parsed.data.results) {
    const candidate = makeCandidate({
      title: row.title,
      url: row.url,
      excerpt: row.content,
      publishedAt: parseTimestamp(row.publishedDate ?? row.pubdate, now),
      image: row.thumbnail,
    })
    if (candidate) candidates.push(candidate)
  }
  return candidates
}

async function finalizeCandidates(
  candidates: Candidate[],
  site: string | undefined,
  days: number,
  now: number,
  signal: AbortSignal | undefined,
  verifyPublicUrl: NonNullable<SearchDeps['verifyPublicUrl']>,
): Promise<FeedItem[]> {
  throwIfCancelled(signal)
  const filtered: Candidate[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    if (seen.has(candidate.url)) continue
    let parsed: URL
    try {
      parsed = publicUrl(candidate.url)
    } catch {
      continue
    }
    if (!matchesSite(parsed.hostname, site)) continue
    if (!withinDays(candidate.filterDate, days, now)) continue
    seen.add(candidate.url)
    filtered.push(candidate)
    if (filtered.length >= maxCandidates) break
  }
  if (filtered.length === 0) return []

  // All DNS workers share one deadline, including candidates that have not started yet.
  const dnsDeadline = AbortSignal.timeout(timeoutMs)
  const dnsSignal = signal ? AbortSignal.any([signal, dnsDeadline]) : dnsDeadline
  const verified: Array<FeedItem | undefined> = new Array(filtered.length)
  let nextIndex = 0
  let dnsUnavailable = false
  const workerCount = Math.min(maxVerifyConcurrency, filtered.length)
  const workers = Array.from({ length: workerCount }, async () => {
    while (!dnsSignal.aborted) {
      const index = nextIndex++
      if (index >= filtered.length) return
      const candidate = filtered[index]
      try {
        await verifyPublicUrl(candidate.url, dnsSignal)
      } catch (error) {
        if (error instanceof NetworkError && (error.code === 'offline' || error.code === 'timeout')) {
          dnsUnavailable = true
        }
        continue
      }
      const item: FeedItem = {
        title: candidate.title,
        url: candidate.url,
        externalId: candidate.url,
        excerpt: candidate.excerpt,
      }
      if (candidate.publishedAt !== undefined) item.publishedAt = candidate.publishedAt
      if (candidate.image) item.image = candidate.image
      if (candidate.language) item.language = candidate.language
      if (candidate.author) item.author = candidate.author
      verified[index] = item
    }
  })

  await Promise.all(workers)
  throwIfCancelled(signal)
  const items = verified.filter((item): item is FeedItem => item !== undefined).slice(0, maxResults)
  if (items.length === 0 && (dnsUnavailable || dnsDeadline.aborted)) {
    throw new SearchError('offline', '无法验证搜索结果链接，或验证超时。')
  }
  return items
}

export async function search(
  config: SearchConfig,
  key: string | undefined,
  query: string,
  site: string | undefined,
  signal?: AbortSignal,
  deps?: SearchDeps,
): Promise<FeedItem[]> {
  validateSearch(config)
  throwIfCancelled(signal)
  const normalizedQuery = normalizeQuery(query)
  const normalizedSite = normalizeSite(site)
  const now = deps?.now ?? Date.now()
  const httpRequest = deps?.request ?? defaultRequest
  const verifyPublicUrl = deps?.verifyPublicUrl ?? defaultVerifyPublicUrl

  let candidates: Candidate[]
  switch (config.engine) {
    case 'bing':
      candidates = await runBing(normalizedQuery, normalizedSite, signal, httpRequest, now)
      break
    case 'brave': {
      const apiKey = requireKey(key)
      candidates = await runBrave(config, apiKey, normalizedQuery, normalizedSite, signal, httpRequest, now)
      break
    }
    case 'tavily': {
      const apiKey = requireKey(key)
      candidates = await runTavily(config, apiKey, normalizedQuery, normalizedSite, signal, httpRequest, now)
      break
    }
    case 'searxng':
      candidates = await runSearxng(config, normalizedQuery, normalizedSite, signal, httpRequest, now)
      break
  }

  return finalizeCandidates(candidates, normalizedSite, config.days, now, signal, verifyPublicUrl)
}
