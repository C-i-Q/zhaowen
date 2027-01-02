import { z } from 'zod'
import type { Discussion, Origin, Reply } from '../shared/types.ts'
import type { Library } from './library.ts'
import { parseChineseReplies } from './chinese-posts.ts'
import { forumHosts, forumTopic, postUrl } from './community-feeds.ts'
import { htmlText } from './feeds.ts'
import { canonicalUrl, contentUrl, request, NetworkError } from './network.ts'
import { communityRequest, PublicError, SourceError } from './sync.ts'
import { parseXPost, xStatus } from './x-post.ts'

type Thread = { platform: string; url: string; parse: (text: string) => Reply[] }
type Cache = Pick<Discussion, 'comments' | 'fetchedAt'> & { target: string }
type Embed = Pick<Discussion, 'post' | 'message'> & { checked: number }
const hnSources = new Set(['hacker-news', 'x', 'reddit', 'youtube'])
const numeric = /^[1-9]\d{0,15}$/
const minute = 60_000

export function discussionUrl(origin: Origin) {
  if (hnSources.has(origin.sourceId) && numeric.test(origin.externalId))
    return `https://news.ycombinator.com/item?id=${origin.externalId}`
  return contentUrl(origin.url).href
}

/** A disabled share can still have an independently enabled copy of the same HN thread. */
export function activeDiscussionOrigin(db: Library, origin: Origin) {
  if (db.source(origin.sourceId)?.enabled) return origin
  if (
    !hnSources.has(origin.sourceId) ||
    origin.sourceId === 'hacker-news' ||
    !db.source('hacker-news')?.enabled
  )
    return
  return db
    .owner(origin.id)
    ?.origins.find(
      o =>
        o.sourceId === 'hacker-news' &&
        o.externalId === origin.externalId &&
        postUrl(origin.sourceId, contentUrl(o.url)) === origin.canonical,
    )
}

function reply(author: unknown, body: unknown, created: unknown): Reply[] {
  const name = htmlText(author, 80),
    text = htmlText(body, 1200)
  if (!name || !text) return []
  const time =
    typeof created === 'string' ? Date.parse(created) : typeof created === 'number' ? created * 1000 : NaN
  return [
    { author: name, text, time: Number.isSafeInteger(time) && time > 0 && time <= 8.64e15 ? time : undefined },
  ]
}

const rows = z.array(z.record(z.string(), z.unknown()))
function threadFor(origin: Origin): Thread | undefined {
  const { sourceId, externalId: id } = origin
  const link = contentUrl(origin.url)
  if (forumHosts.has(sourceId)) {
    const topic = forumTopic(sourceId, link)
    if (!topic) return
    return {
      platform: origin.sourceName,
      url: `${link.origin}/t/${topic}.json`,
      parse: text => {
        const data = z
          .object({ id: z.literal(Number(topic)), post_stream: z.object({ posts: rows }) })
          .parse(JSON.parse(text))
        return data.post_stream.posts
          .filter(
            r =>
              r.topic_id === Number(topic) &&
              r.post_type === 1 &&
              typeof r.post_number === 'number' &&
              r.post_number > 1 &&
              !r.deleted_at &&
              !r.hidden,
          )
          .flatMap(r => reply(r.username, r.cooked, r.created_at))
          .slice(0, 10)
      },
    }
  }
  if (!numeric.test(id)) return
  if (hnSources.has(sourceId)) {
    return {
      platform: 'Hacker News',
      url: `https://hn.algolia.com/api/v1/items/${id}`,
      parse: text => {
        const data = z
          .object({
            id: z.literal(Number(id)),
            type: z.literal('story'),
            children: rows,
            url: z.string().nullish(),
          })
          .parse(JSON.parse(text))
        if (data.url) {
          const linked = contentUrl(data.url)
          const actual = sourceId === 'hacker-news' ? canonicalUrl(linked.href) : postUrl(sourceId, linked)
          if (actual !== origin.canonical) throw new Unavailable('failed')
        }
        return data.children
          .filter(r => r.type === 'comment' && r.parent_id === Number(id) && !r.dead && !r.deleted)
          .slice(0, 60)
          .flatMap(r => reply(r.author, r.text, r.created_at_i))
          .slice(0, 10)
      },
    }
  }
  if (sourceId === 'github-issues' && link.href === `https://github.com/openai/codex/issues/${id}`) {
    const issue = `https://api.github.com/repos/openai/codex/issues/${id}`
    return {
      platform: 'GitHub',
      url: `${issue}/comments?per_page=10`,
      parse: text => {
        return rows
          .parse(JSON.parse(text))
          .filter(r => r.issue_url === issue)
          .slice(0, 10)
          .flatMap(r => {
            const user = z.object({ login: z.string() }).safeParse(r.user)
            return reply(user.data?.login, r.body, r.created_at)
          })
      },
    }
  }
  if (sourceId === 'bilibili' && /^https:\/\/www\.bilibili\.com\/video\/BV[0-9A-Za-z]{10}$/.test(link.href)) {
    return {
      platform: 'B 站',
      url: `https://api.bilibili.com/x/v2/reply?type=1&sort=2&pn=1&oid=${id}`,
      parse: text => parseChineseReplies('bilibili', text, id),
    }
  }
  if (sourceId === 'v2ex' && link.href === `https://www.v2ex.com/t/${id}`) {
    return {
      platform: 'V2EX',
      url: `https://www.v2ex.com/api/replies/show.json?topic_id=${id}`,
      parse: text => parseChineseReplies('v2ex', text, id),
    }
  }
}

class Unavailable extends Error {
  status: Discussion['status']
  constructor(status: Discussion['status']) {
    super()
    this.status = status
  }
}

/** Replies are separate from news and never affect ranking or alerts. */
export class Discussions {
  private db: Library
  private send: typeof request
  private signal?: AbortSignal
  private inflight = new Map<string, Promise<Discussion>>()
  constructor(db: Library, send: typeof request = request, signal?: AbortSignal) {
    this.db = db
    this.send = send
    this.signal = signal
  }
  async read(id: string, online: boolean, now = Date.now()): Promise<Discussion> {
    const origin = this.db.origin(id)
    if (!origin || !['D', 'E'].includes(origin.kind)) throw new PublicError('找不到这条社区帖子。')
    const thread = threadFor(origin)
    if (!thread) return { platform: origin.sourceName, status: 'external', comments: [] }
    const key = hnSources.has(origin.sourceId) ? `discussion:hn:${origin.externalId}` : `discussion:${id}`
    const x = origin.sourceId === 'x' ? xStatus(origin.url) : undefined
    const embedded = x ? this.db.get<Embed>(`embedded:${x}`) : undefined
    const cached = this.db.get<Cache>(key)
    const snapshot = cached?.target === thread.url ? cached : undefined
    const base: Discussion = {
      platform: thread.platform,
      status: 'ready',
      comments: snapshot?.comments ?? [],
      fetchedAt: snapshot?.fetchedAt,
      post: embedded?.post,
      message: embedded?.message,
    }
    const active = activeDiscussionOrigin(this.db, origin)
    if (!active) return { ...base, status: 'disabled' }
    if (active.id !== origin.id) {
      const discussion = await this.read(active.id, online, now)
      return {
        ...discussion,
        post: base.post,
        message: base.post ? '原帖来源已停用，显示已保存的文字。' : undefined,
      }
    }
    if (!online) return { ...base, status: 'offline' }
    const fresh = (time?: number) => !!time && now >= time && now - time < 10 * minute
    const fetchX = x && !fresh(embedded?.checked) ? x : undefined
    const fetchComments = !fresh(snapshot?.fetchedAt)
    if (!fetchComments && !fetchX) return base
    const pending = this.inflight.get(id)
    if (pending) return pending
    const work = this.load(origin, thread, base, key, now, fetchComments, fetchX).finally(() =>
      this.inflight.delete(id),
    )
    this.inflight.set(id, work)
    return work
  }
  private async get(id: string, url: string, now: number) {
    const result = await communityRequest(this.db, id, url, now, this.signal, () =>
      this.send(url, {
        headers: { accept: 'application/json' },
        timeoutMs: 5500,
        maxBytes: 2 * 1024 * 1024,
        maxRedirects: 0,
        signal: this.signal,
      }),
    )
    if ([401, 403, 451].includes(result.status)) throw new Unavailable('denied')
    if (result.status !== 200) throw new Unavailable('failed')
    return result.text()
  }
  private async load(
    origin: Origin,
    thread: Thread,
    base: Discussion,
    key: string,
    now: number,
    fetchComments: boolean,
    x?: string,
  ): Promise<Discussion> {
    const [comments, post] = await Promise.allSettled([
      fetchComments ? this.get(origin.sourceId, thread.url, now).then(thread.parse) : base.comments,
      x
        ? this.get(
            origin.sourceId,
            `https://publish.x.com/oembed?url=${encodeURIComponent(x)}&omit_script=true`,
            now,
          ).then(text => parseXPost(text, x))
        : undefined,
    ])
    this.signal?.throwIfAborted()
    if (!this.db.source(origin.sourceId)?.enabled) return { ...base, status: 'disabled' }
    const result = { ...base }
    if (x && post.status === 'fulfilled') {
      result.post = post.value
      result.message = undefined
    } else if (x) {
      result.message = base.post
        ? 'X 原帖更新失败，显示已保存的文字。'
        : '暂时读不到 X 原帖文字，可前往原帖查看。'
    }
    if (x)
      this.db.set(`embedded:${x}`, { post: result.post, message: result.message, checked: now } satisfies Embed)
    if (fetchComments && comments.status === 'fulfilled') {
      result.comments = comments.value
      result.fetchedAt = now
      this.db.set(key, { target: thread.url, comments: result.comments, fetchedAt: now } satisfies Cache)
    } else if (comments.status === 'rejected') {
      const reason: unknown = comments.reason
      result.status =
        reason instanceof SourceError && reason.status === 'limited'
          ? 'limited'
          : reason instanceof Unavailable
            ? reason.status
            : reason instanceof NetworkError && reason.code === 'offline'
              ? 'offline'
              : 'failed'
    }
    return result
  }
}
