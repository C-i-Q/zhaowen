import { htmlText as plainText, type FeedItem } from './feeds.ts'

type SourceId = 'bilibili' | 'v2ex'
type JsonObject = Record<string, unknown>
type Reply = { author: string; text: string; time?: number }

const maxExcerptLength = 1200
const maxAuthorLength = 80

function jsonObject(value: unknown): JsonObject | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : undefined
}

function invalidResponse(): never {
  throw new Error('社区接口拒绝请求或返回了无效内容。')
}

function parseRows(sourceId: SourceId, text: string, key: 'list' | 'replies'): unknown[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    invalidResponse()
  }
  if (sourceId === 'v2ex') return Array.isArray(parsed) ? parsed : invalidResponse()

  const envelope = jsonObject(parsed)
  if (envelope?.code !== 0) invalidResponse()
  const rows = jsonObject(envelope.data)?.[key]
  if (key === 'replies' && rows === null) return []
  return Array.isArray(rows) ? rows : invalidResponse()
}

function collect<T>(rows: unknown[], limit: number, parseRow: (row: JsonObject) => T | undefined): T[] {
  const results: T[] = []
  for (const row of rows) {
    const object = jsonObject(row)
    if (!object) continue
    const result = parseRow(object)
    if (result !== undefined) results.push(result)
    if (results.length === limit) break
  }
  if (rows.length && !results.length) invalidResponse()
  return results
}

function unixMilliseconds(seconds: unknown): number | undefined {
  if (typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 8.64e12) {
    return seconds * 1000
  }
}

export function parseChinesePosts(sourceId: SourceId, text: string): FeedItem[] {
  const isBilibili = sourceId === 'bilibili'
  return collect(parseRows(sourceId, text, 'list'), 20, row => {
    const id = isBilibili ? row.aid : row.id
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return
    const bvid = row.bvid
    if (isBilibili && (typeof bvid !== 'string' || !/^BV[0-9A-Za-z]{10}$/.test(bvid))) return
    const title = plainText(row.title, 300)
    if (!title) return

    const item: FeedItem = {
      url: isBilibili ? `https://www.bilibili.com/video/${bvid}` : `https://www.v2ex.com/t/${id}`,
      externalId: String(id),
      title,
      excerpt: isBilibili
        ? plainText(row.desc, maxExcerptLength)
        : plainText(row.content_rendered, maxExcerptLength) || plainText(row.content, maxExcerptLength),
    }
    const author = plainText(
      isBilibili ? jsonObject(row.owner)?.name : jsonObject(row.member)?.username,
      maxAuthorLength,
    )
    const time = unixMilliseconds(isBilibili ? row.pubdate : row.created)
    if (author) item.author = author
    if (time !== undefined) item.publishedAt = time
    return item
  })
}

export function parseChineseReplies(sourceId: SourceId, text: string, expectedId?: string): Reply[] {
  const isBilibili = sourceId === 'bilibili'
  return collect(parseRows(sourceId, text, 'replies'), 10, row => {
    const parent = isBilibili ? row.oid : row.topic_id
    if (expectedId && parent != null && String(parent) !== expectedId) invalidResponse()
    const member = jsonObject(row.member)
    const author = plainText(isBilibili ? member?.uname : member?.username, maxAuthorLength)
    const body = isBilibili
      ? plainText(jsonObject(row.content)?.message, maxExcerptLength)
      : plainText(row.content_rendered, maxExcerptLength) || plainText(row.content, maxExcerptLength)
    if (!author || !body) return
    const time = unixMilliseconds(isBilibili ? row.ctime : row.created)
    return time === undefined ? { author, text: body } : { author, text: body, time }
  })
}
