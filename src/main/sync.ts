import { setTimeout as delay } from 'node:timers/promises'
import type { Inspection, Source, SourceStatus } from '../shared/types.ts'
import { discoverFeeds, parseFeed, type FeedItem } from './feeds.ts'
import {
  anonymousUrl,
  canonicalUrl,
  contentUrl,
  publicUrl,
  request,
  NetworkError,
  type HttpResult,
} from './network.ts'
import { SearchError } from './search.ts'
import type { Library } from './library.ts'
import type { Cursor } from './storage.ts'
import { academicUrl, parseWorks } from './academic.ts'
import { communityFeed } from './community-feeds.ts'
import { repositoryName } from '../shared/release.ts'

/** Only deliberate, user-facing messages may cross the IPC boundary. */
export class PublicError extends Error {}
export class SourceError extends PublicError {
  status: SourceStatus
  retryAt?: number
  constructor(status: SourceStatus, message: string, retryAt?: number) {
    super(message)
    this.status = status
    this.retryAt = retryAt
  }
}
function checkHttp(r: HttpResult, now: number) {
  if (r.status === 429) {
    const header = r.headers['retry-after']
    const retry = header && /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header)
    const retryAt = Math.min(
      now + 86400_000,
      Math.max(now + 60_000, Number.isFinite(retry) ? retry : now + 15 * 60_000),
    )
    throw new SourceError('limited', '请求过于频繁，稍后再试。', retryAt)
  }
  if ([401, 403, 407, 451].includes(r.status))
    throw new SourceError('denied', `来源限制访问（HTTP ${r.status}），可改用获授权的订阅。`)
  if (r.status < 200 || r.status >= 300) throw new SourceError('failed', `来源返回 HTTP ${r.status}。`)
  if (!r.bytes.length) throw new SourceError('failed', '响应为空，已保留上次成功记录。')
}

function failed(error: unknown, now: number): Pick<Source, 'status' | 'message' | 'retryAt'> {
  if (error instanceof SourceError)
    return { status: error.status, message: error.message, retryAt: error.retryAt }
  if (error instanceof SearchError)
    return {
      status: error.code,
      message: error.message,
      retryAt: error.code === 'limited' ? now + 900_000 : undefined,
    }
  if (error instanceof NetworkError)
    return { status: error.code === 'offline' ? 'offline' : 'failed', message: error.message }
  if (error instanceof PublicError) return { status: 'failed', message: error.message }
  return { status: 'failed', message: '来源内容无法读取，请检查订阅格式和访问权限。' }
}
type Progress = (label: string, done: number, total: number) => void
export type SearchBatch = { items: FeedItem[]; partial?: SearchError }
type TopicSearch = (source: Source, signal?: AbortSignal) => Promise<SearchBatch>
export type Collection = {
  succeeded: number
  failed: number
  added: number
  changed: string[]
  newIds: string[]
  metadataChanged?: boolean
}

/** Serialize calls per host (including discovery) and keep arXiv requests at least 3 s apart. */
class HostQueue {
  private next = new Map<string, number>()
  private jobs = new Map<string, Promise<void>>()
  async use<T>(input: string, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    const host = publicUrl(input).hostname
    const key = /(^|\.)arxiv\.org$/.test(host) ? 'arxiv.org' : host
    const before = this.jobs.get(key) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(resolve => {
      release = resolve
    })
    this.jobs.set(key, current)
    try {
      await before
      const ms = (this.next.get(key) ?? 0) - Date.now()
      if (ms > 0) await delay(ms, undefined, { signal })
      signal?.throwIfAborted()
      this.next.set(key, Date.now() + (key === 'arxiv.org' ? 3100 : 450))
      return await work()
    } finally {
      release()
      if (this.jobs.get(key) === current) this.jobs.delete(key)
    }
  }
}

const hosts = new HostQueue()

/** Apply the same host cooldown to a community feed and its on-demand replies. */
export function communityRequest(
  db: Library,
  id: string,
  url: string,
  now: number,
  signal: AbortSignal | undefined,
  work: () => Promise<HttpResult>,
) {
  return hosts.use(url, signal, async () => {
    const key = `communityRetry:${new URL(url).hostname}`
    const enabled = () => db.source(id)?.enabled
    if (!enabled()) throw new SourceError('disabled', '来源已停用。')
    const until = db.get<number>(key)
    if (until && until > now) throw new SourceError('limited', '平台正在限流，请稍后再试。', until)
    const response = await work()
    signal?.throwIfAborted()
    if (!enabled()) throw new SourceError('disabled', '来源已停用。')
    if (response.status === 429) {
      try {
        checkHttp(response, now)
      } catch (error) {
        if (error instanceof SourceError) db.set(key, error.retryAt)
        throw error
      }
    }
    return response
  })
}

function isCommunity(s: Source) {
  return s.kind === 'D' || s.kind === 'E'
}
export class Collector {
  private db: Library
  private send: typeof request
  private search?: TopicSearch
  constructor(db: Library, send: typeof request = request, search?: TopicSearch) {
    this.db = db
    this.send = send
    this.search = search
  }
  private fetch(url: string, cursor?: Cursor, signal?: AbortSignal, source?: Source, now = Date.now()) {
    const headers: Record<string, string> = {
      Accept:
        'application/rss+xml, application/atom+xml, application/feed+json, application/json, application/xml, text/xml, text/html;q=0.7, */*;q=0.2',
    }
    if (new URL(url).origin === 'https://api.github.com') {
      headers.Accept = 'application/vnd.github+json'
      headers['X-GitHub-Api-Version'] = '2022-11-28'
    }
    if (cursor?.etag) headers['If-None-Match'] = cursor.etag
    if (cursor?.modified) headers['If-Modified-Since'] = cursor.modified
    contentUrl(url)
    const work = () => {
      if (source && !this.db.source(source.id)?.enabled) throw new SourceError('disabled', '来源已停用。')
      return this.send(url, {
        headers,
        signal,
        timeoutMs: new URL(url).origin === 'https://www.v2ex.com' ? 5500 : 15_000,
        maxBytes: 4 * 1024 * 1024,
        redirectAllowed: anonymousUrl,
      })
    }
    return source && isCommunity(source)
      ? communityRequest(this.db, source.id, url, now, signal, work)
      : hosts.use(url, signal, work)
  }
  async inspect(input: string, signal?: AbortSignal): Promise<Inspection> {
    const url = publicUrl(input.trim()).href
    if (!anonymousUrl(new URL(url))) throw new PublicError('仅支持公开订阅，请勿在网址中填写密钥或登录信息。')
    const r = await this.fetch(url, undefined, signal)
    checkHttp(r, Date.now())
    const text = r.text()
    let options = [url]
    const html =
      /<(?:!doctype\s+html|html[ >]|head[ >])/i.test(text.slice(0, 1024)) &&
      !/<(?:rss|feed|rdf:RDF)\b/i.test(text.slice(0, 1024))
    if (html) {
      options = discoverFeeds(text, r.url)
        .filter(link => {
          try {
            contentUrl(link)
            return true
          } catch {
            return false
          }
        })
        .slice(0, 4)
      if (!options.length)
        throw new PublicError('网页没有声明公开订阅。可粘贴 RSS / Atom 链接，或为主题添加站点搜索。')
    }
    for (const link of options) {
      try {
        const res = html ? await this.fetch(link, undefined, signal) : r
        checkHttp(res, Date.now())
        const feed = parseFeed(res.text(), res.url)
        return {
          url: link,
          count: feed.length,
          sample: feed[0]?.title,
          alternatives: options.filter(other => other !== link),
          message: feed.length ? `读取到 ${feed.length} 条内容` : '订阅格式有效，暂时没有内容',
        }
      } catch (e) {
        if (e instanceof NetworkError || e instanceof SourceError) {
          if (options.length === 1) throw e
        }
      }
    }
    throw new PublicError('未找到可读取的 RSS、Atom 或 JSON Feed，建议改用站点搜索。')
  }
  private async update(s: Source, now: number, signal?: AbortSignal) {
    const previous = this.db.cursor(s.id)
    let items: FeedItem[]
    let partial: SearchError | undefined
    let response: HttpResult | undefined
    if (s.kind === 'H') {
      if (!this.search) throw new SourceError('needsConfig', '请先配置搜索服务。')
      const batch = await this.search(s, signal)
      items = batch.items
      partial = batch.partial
    } else {
      const openalex = s.academic?.engine === 'openalex'
      const url = openalex ? academicUrl(s.academic!.query, now) : s.url
      response = await this.fetch(url, openalex ? undefined : previous, signal, s, now)
      signal?.throwIfAborted()
      if (!this.db.source(s.id)?.enabled) throw new SourceError('disabled', '来源已停用。')
      if (response.status === 304 && (previous?.etag || previous?.modified)) {
        this.db.transaction(() => {
          this.db.setCursor(s.id, { ...previous, checked: now })
          this.db.changeSource(s.id, {
            status: 'unchanged',
            message: '订阅未变化',
            lastSuccess: now,
            count: 0,
            retryAt: undefined,
          })
        })
        return
      }
      checkHttp(response, now)
      items = openalex
        ? parseWorks(response.text(), now)
        : s.kind === 'D' || s.kind === 'E'
          ? communityFeed(s.id, response.text(), response.url)
          : parseFeed(response.text(), response.url, now)
    }
    signal?.throwIfAborted()
    if (!this.db.source(s.id)?.enabled) throw new SourceError('disabled', '来源已停用。')
    if (!items.length) {
      this.db.changeSource(s.id, {
        status: 'empty',
        message: '没有符合条件的内容',
        count: 0,
        retryAt: undefined,
      })
      return
    }
    // Limit backfill to a two-day overlap; earlier corrections to known articles are still relevant.
    const latest = previous?.latest
    const batch = latest ? this.db.withinWindow(s.id, items, latest - 2 * 86400_000) : items
    if (!batch.length) {
      this.db.changeSource(s.id, {
        status: 'empty',
        message: '订阅只返回了更早的报道',
        count: 0,
        retryAt: undefined,
      })
      return
    }
    return this.db.transaction(() => {
      const result = this.db.ingest(s.id, batch, now)
      if (!result.accepted) throw new SourceError('failed', '没有可用的公开原文链接。')
      const dates = batch.flatMap(i => (i.publishedAt && i.publishedAt <= now + 300_000 ? [i.publishedAt] : []))
      const cursor: Cursor = {
        etag: response?.headers.etag?.slice(0, 512),
        modified: response?.headers['last-modified']?.slice(0, 100),
        latest: Math.max(latest ?? 0, ...dates) || undefined,
        checked: now,
      }
      if (!partial) this.db.setCursor(s.id, cursor)
      const message =
        result.added > 0
          ? `新增 ${result.added} 件事`
          : result.changed.length
            ? `更新 ${result.changed.length} 件事`
            : '没有新增内容'
      this.db.changeSource(
        s.id,
        partial
          ? {
              ...failed(partial, now),
              message: `已保留 ${result.accepted} 条，部分检索未完成。${partial.message}`,
              count: result.accepted,
            }
          : {
              status: result.changed.length ? 'success' : 'unchanged',
              message,
              lastSuccess: now,
              count: result.accepted,
              retryAt: undefined,
            },
      )
      return result
    })
  }
  async run(list: Source[], now = Date.now(), progress?: Progress, signal?: AbortSignal): Promise<Collection> {
    const out: Collection = { succeeded: 0, failed: 0, added: 0, changed: [], newIds: [] }
    const todo = [...new Map(list.map(s => [s.id, s])).values()]
    let done = 0
    const total = todo.length
    const worker = async () => {
      while (todo.length && !signal?.aborted) {
        const source = todo.shift()!
        const current = this.db.source(source.id)
        if (!current?.enabled) {
          done++
          continue
        }
        progress?.(current.name, done, total)
        if (current.retryAt && current.retryAt > now) {
          out.failed++
          done++
          continue
        }
        this.db.changeSource(current.id, { lastAttempt: now })
        try {
          const result = await this.update(current, now, signal)
          if (result) {
            if (result.metadataChanged) out.metadataChanged = true
            out.added += result.added
            out.changed.push(...result.changed)
            out.newIds.push(...result.newIds)
          }
          out.succeeded++
        } catch (error) {
          if (signal?.aborted) break
          if (
            (error instanceof SourceError && error.status === 'disabled') ||
            !this.db.source(current.id)?.enabled
          )
            continue
          this.db.changeSource(current.id, { ...failed(error, now), count: 0 })
          out.failed++
        } finally {
          done++
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, todo.length) }, worker))
    progress?.('整理内容', done, total)
    out.changed = [...new Set(out.changed)]
    return out
  }
}

export function sourceUrl(input: string) {
  const url = contentUrl(input.trim())
  if (url.hostname === 'github.com') {
    const project = /^\/([\w.-]+\/[\w.-]+)(?:\/releases(?:\/latest|\/tag\/.+)?)?\/?$/.exec(url.pathname)
    if (project) return `https://api.github.com/repos/${repositoryName(project[1])}/releases?per_page=20`
  }
  return canonicalUrl(url.href)
}
