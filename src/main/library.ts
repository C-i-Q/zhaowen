import { randomUUID } from 'node:crypto'
import type { SQLInputValue } from 'node:sqlite'
import type {
  Action,
  Brief,
  Digest,
  Origin,
  Progress,
  Query,
  Signal,
  Snippet,
  Story,
  Topic,
  Translation,
} from '../shared/types.ts'
import { evaluate, learn } from '../shared/interest.ts'
import { isForeign } from '../shared/language.ts'
import { sentence, shortExcerpt } from '../shared/edition.ts'
import type { FeedItem } from './feeds.ts'
import { Storage, decode } from './storage.ts'
import { canonicalUrl, contentUrl } from './network.ts'
import { StoryIndex, conflict, independent, speculative } from './cluster.ts'

type EventRow = {
  id: string
  title: string
  time: number
  updated: number
  revision: number
  digest?: string
  screen?: string
  read: number | null
  saved: number | null
  tracked: number | null
  dismissed: number | null
  articles: string
  developments: string
}
type Screen = { importance: number; relevance: number; category: string; snippet?: Snippet }
const columns = { read: 'read', save: 'saved', track: 'tracked', dismiss: 'dismissed' } as const
const order = {
  home: 'e.time',
  search: 'e.time',
  tracked: 'e.updated',
  history: 'm.read',
  saved: 'm.saved',
  dismissed: 'm.dismissed',
}
const requireMark = {
  home: '1',
  search: '1',
  tracked: 'm.tracked IS NOT NULL',
  history: 'm.read IS NOT NULL',
  saved: 'm.saved IS NOT NULL',
  dismissed: 'm.dismissed IS NOT NULL',
}
const view = `SELECT e.*,m.read,m.saved,m.tracked,m.dismissed,
  (SELECT json_group_array(json(data) ORDER BY rowid) FROM origins o WHERE o.event=e.id) articles,
  (SELECT json_group_array(json_object('storyId',target,'originId',origin,'time',time,'title',title,'changeId',change_id) ORDER BY time)
    FROM progress p WHERE p.event=e.id) developments
  FROM events e LEFT JOIN marks m ON m.event=e.id`

function inferLanguage(text: string) {
  if (/[\u3040-\u30ff]/.test(text)) return 'ja'
  if (/\p{Script=Han}/u.test(text)) return 'zh'
  if (/[a-z]{3}/i.test(text)) return 'en'
}

function excerptChange(before: string, after: string) {
  const normalize = (value: string) => value.normalize('NFKC').replace(/[\s，。！？,!?、；;:：]+/gu, '')
  if (!after || normalize(before) === normalize(after)) return
  const lines = (text: string) =>
    text
      .split(/(?<=[。！？]|[.!?]\s)/u)
      .map(s => s.trim())
      .filter(Boolean)
  const old = new Set(lines(before).map(normalize))
  const revised = lines(after).find(line => !old.has(normalize(line)))
  return `摘录更新：${sentence(revised ?? after, 110)}`
}

function changeDelta(before: Signal[], after: Signal[]) {
  const a = new Map(before.map(s => [s.key, s.weight])),
    b = new Map(after.map(s => [s.key, s.weight]))
  return [...new Set([...a.keys(), ...b.keys()])]
    .map(key => ({ key, weight: (b.get(key) ?? 0) - (a.get(key) ?? 0) }))
    .filter(d => d.weight)
}

function ranked(row: EventRow, topics: Topic[], signals: Signal[], now: number): Story {
  const origins = decode<Origin[]>(row.articles)
  const headlineIndex = origins.findIndex(o => o.title === row.title)
  if (headlineIndex > 0) origins.unshift(...origins.splice(headlineIndex, 1))
  const digest = row.digest ? decode<Digest>(row.digest) : undefined
  const screen: Screen | undefined = digest ?? (row.screen ? decode<Screen>(row.screen) : undefined)
  const snippet = screen?.snippet
  const progress = decode<Progress[]>(row.developments)
  const translated = digest ?? snippet
  const assessments = origins
    .map(o => {
      const analysis = translated?.summary.refs.includes(o.id) ? translated : undefined
      if (!analysis && !o.translation) return evaluate(o, topics, signals, now)
      // The translation can match a Chinese topic; language restrictions still use the source language.
      const title = [o.title, o.translation?.title, analysis?.title].filter(Boolean).join(' / ')
      const excerpt = [o.excerpt, o.translation?.excerpt, analysis?.summary.text].filter(Boolean).join(' / ')
      return evaluate({ ...o, title, excerpt }, topics, signals, now)
    })
    .sort((a, b) => b.score - a.score)
  const best = assessments[0]
  const topicIds = [...new Set(assessments.flatMap(a => a.topicIds))]
  const excluded = assessments.some(a => a.excluded)
  const reasons = [...new Set(assessments.flatMap(a => a.reasons))]
  const uncertain =
    Boolean(digest?.uncertain) ||
    origins.some(o => speculative(o.title + ' ' + o.excerpt.slice(0, 160))) ||
    best.reasons.some(r => r.includes('未证实'))
  const conflicting = conflict(origins.map(o => o.title))
  const independentCount = origins.length > 1 ? independent(origins) : 1
  let score = best.score + Math.min(9, (independentCount - 1) * 3)
  if (independentCount > 1) reasons.push('有来自不同站点的材料，可对照阅读')
  if (screen) {
    score = Math.round(score * 0.58 + screen.importance * 0.28 + screen.relevance * 0.14)
    reasons.push(`AI 分类：${screen.category}`)
  }
  if (topics.some(t => t.enabled) && !topicIds.length) score = Math.min(39, score)
  if (uncertain || conflicting) score = Math.min(44, score)
  const first = origins[0]
  return {
    id: row.id,
    title: digest?.title || first.translation?.title || snippet?.title || row.title,
    excerpt: digest?.summary.text || first.translation?.excerpt || snippet?.summary.text || first.excerpt,
    time: row.time,
    updatedAt: row.updated,
    revision: row.revision,
    origins,
    readAt: row.read ?? undefined,
    savedAt: row.saved ?? undefined,
    trackedAt: row.tracked ?? undefined,
    dismissedAt: row.dismissed ?? undefined,
    topicIds,
    score: excluded ? 0 : Math.min(100, score),
    reasons,
    excluded,
    uncertain,
    conflicting,
    progress,
    digest,
    snippet,
    imageId: origins.find(o => o.image)?.id,
  }
}

export type Ingestion = { added: number; accepted: number; changed: string[]; newIds: string[] }
export class Library extends Storage {
  /** The overlap limits new discoveries, never corrections to an existing source item. */
  withinWindow(sourceId: string, items: FeedItem[], since: number) {
    const known = this.db.prepare('SELECT 1 FROM origins WHERE source=? AND canonical=?')
    const external = this.db.prepare('SELECT 1 FROM origins WHERE source=? AND external=?')
    return items.filter(item => {
      if (!item.publishedAt || item.publishedAt >= since) return true
      if (item.externalId && external.get(sourceId, item.externalId)) return true
      try {
        return !!known.get(sourceId, canonicalUrl(contentUrl(item.url).href))
      } catch {
        return false
      }
    })
  }
  ingest(sourceId: string, items: FeedItem[], now = Date.now()): Ingestion {
    const source = this.source(sourceId)
    if (!source) throw new Error('此来源已移除。')
    const index = new StoryIndex()
    const times = items.map(i => i.publishedAt ?? now).filter(t => t > 0 && t < now + 300_000)
    const min = Math.max(now - 90 * 86400_000, Math.min(now, ...times) - 32 * 86400_000)
    const existing = this.db
      .prepare(
        `SELECT id,title,time FROM events WHERE time>=? OR id IN
      (SELECT event FROM marks WHERE tracked IS NOT NULL) ORDER BY time DESC LIMIT 4000`,
      )
      .all(min)
    for (const e of existing) index.add(String(e.id), { title: String(e.title), time: Number(e.time) })
    const changed = new Set<string>(),
      newIds: string[] = []
    let accepted = 0
    return this.transaction(() => {
      const previous = this.db.prepare('SELECT event,data FROM origins WHERE source=? AND canonical=?')
      const byExternal = this.db.prepare(
        'SELECT event,data FROM origins WHERE source=? AND external=? ORDER BY rowid DESC LIMIT 1',
      )
      const byUrl = this.db.prepare('SELECT event FROM origins WHERE canonical=? LIMIT 1')
      const insertEvent = this.db.prepare('INSERT INTO events (id,title,time,updated) VALUES (?,?,?,?)')
      const insertOrigin = this.db.prepare('INSERT INTO origins VALUES(?,?,?,?,?,?)')
      const updateEvent = this.db.prepare(
        'UPDATE events SET revision=revision+1,updated=?,digest=NULL,screen=NULL WHERE id=?',
      )
      const insertProgress = this.db.prepare('INSERT OR IGNORE INTO progress VALUES(?,?,?,?,?,?)')
      const tracked = this.db.prepare('SELECT tracked FROM marks WHERE event=? AND tracked IS NOT NULL')
      const batch = [...items].sort((a, b) => (a.publishedAt ?? now) - (b.publishedAt ?? now))
      for (const item of batch) {
        if (!item.title?.trim() || !item.url || item.url.length > 4096) continue
        let canonical: string
        try {
          canonical = canonicalUrl(contentUrl(item.url).href)
        } catch {
          continue
        }
        let image: string | undefined
        try {
          if (item.image && item.image.length <= 4096) image = contentUrl(item.image).href
        } catch {
          /* keep the article */
        }
        const publishedAt =
          item.publishedAt && item.publishedAt <= now + 300_000 && item.publishedAt > 0
            ? item.publishedAt
            : undefined
        const time = publishedAt ?? now
        const title = item.title.trim().slice(0, 500)
        const prev = previous.get(sourceId, canonical)
        const old = prev ? decode<Origin>(prev.data) : undefined
        let externalId = (item.externalId || canonical).slice(0, 4096)
        if (/^https?:/i.test(externalId)) {
          try {
            contentUrl(externalId)
          } catch {
            externalId = canonical
          }
        }
        const origin: Origin = {
          id: old?.id ?? randomUUID(),
          sourceId,
          kind: source.kind,
          sourceName: source.name,
          externalId,
          canonical,
          url: old?.url ?? item.url,
          title,
          excerpt: (item.excerpt || old?.excerpt || '').trim().slice(0, 3000),
          publishedAt: publishedAt ?? old?.publishedAt,
          discoveredAt: old?.discoveredAt ?? now,
          image: image || old?.image,
          author: item.author?.slice(0, 150),
          language: item.language || inferLanguage(title + ' ' + item.excerpt),
          dateOnly: item.dateOnly,
        }
        accepted++
        if (prev && old) {
          // Preserve the first original link and discovery time even when campaign parameters rotate.
          const changedText = old.title !== title || old.excerpt !== origin.excerpt
          if (!changedText && old.translation) origin.translation = old.translation
          if (!changedText && old.image === origin.image && old.publishedAt === origin.publishedAt) continue
          const id = String(prev.event)
          this.db.prepare('UPDATE origins SET data=? WHERE id=?').run(JSON.stringify(origin), old.id)
          if (changedText) {
            updateEvent.run(now, id)
            if (old.title !== title)
              this.db.prepare('UPDATE events SET title=? WHERE id=? AND title=?').run(title, id, old.title)
            if (tracked.get(id)) {
              const revision = old.title !== title ? title : excerptChange(old.excerpt, origin.excerpt)
              if (revision) insertProgress.run(id, id, origin.id, now, revision, randomUUID())
            }
            changed.add(id)
          }
          if (!old.publishedAt && origin.publishedAt)
            this.db
              .prepare('UPDATE events SET time=? WHERE id=? AND time=?')
              .run(origin.publishedAt, id, old.discoveredAt)
          continue
        }
        const migration = item.externalId ? byExternal.get(sourceId, externalId) : undefined
        const known = migration ?? byUrl.get(canonical)
        const match = known ? { same: String(known.event), related: [] } : index.find({ title, time })
        const id = match.same ?? randomUUID()
        if (!match.same) {
          insertEvent.run(id, title, time, now)
          index.add(id, { title, time })
          newIds.push(id)
        } else {
          updateEvent.run(now, id)
          if (migration) {
            const previousTitle = decode<Origin>(migration.data).title
            this.db.prepare('UPDATE events SET title=? WHERE id=? AND title=?').run(title, id, previousTitle)
          }
        }
        const older =
          match.same && tracked.get(id)
            ? this.db
                .prepare('SELECT data FROM origins WHERE event=?')
                .all(id)
                .map(r => decode<Origin>(r.data))
            : []
        insertOrigin.run(origin.id, id, sourceId, origin.externalId, canonical, JSON.stringify(origin))
        changed.add(id)
        if (older.length && independent([...older, origin]) > independent(older) && !known && publishedAt) {
          insertProgress.run(id, id, origin.id, time, title, origin.id)
        }
        for (const parent of match.related) {
          const mark = tracked.get(parent)
          if (!mark || !publishedAt || publishedAt < Number(mark.tracked) || parent === id) continue
          if (!insertProgress.run(parent, id, origin.id, time, title, id).changes) continue
          this.db.prepare('UPDATE events SET revision=revision+1,updated=? WHERE id=?').run(now, parent)
          changed.add(parent)
        }
      }
      return { added: newIds.length, accepted, changed: [...changed], newIds }
    })
  }
  stories(query: Query = {}, now = Date.now()): Story[] {
    const mode = query.mode ?? 'home',
      parameters: SQLInputValue[] = []
    const where = [requireMark[mode]]
    if (mode === 'home') where.push('m.dismissed IS NULL')
    if (query.q?.trim()) {
      for (const word of query.q.trim().toLowerCase().split(/\s+/).slice(0, 10)) {
        where.push(`(instr(lower(e.title),?) OR instr(lower(coalesce(e.digest,'')||' '||coalesce(e.screen,'')),?) OR EXISTS
          (SELECT 1 FROM origins o WHERE o.event=e.id AND instr(lower(json_extract(o.data,'$.title')||' '||
          json_extract(o.data,'$.excerpt')||' '||json_extract(o.data,'$.sourceName')||' '||
          coalesce(json_extract(o.data,'$.translation.title'),'')||' '||coalesce(json_extract(o.data,'$.translation.excerpt'),'')),?)))`)
        parameters.push(word, word, word)
      }
    }
    const limit = query.limit ?? (mode === 'home' ? 500 : 200),
      offset = query.offset ?? 0
    const topics = this.topics(),
      signals = this.prefs().learning ? this.signals() : []
    const q = this.db.prepare(
      `${view} WHERE ${where.join(' AND ')} ORDER BY ${order[mode]} DESC, e.rowid DESC LIMIT ? OFFSET ?`,
    )
    if (!query.topicId) {
      const rows = q.all(...parameters, limit, offset) as unknown as EventRow[]
      return rows.map(row => ranked(row, topics, signals, now))
    }
    const topic = topics.find(t => t.id === query.topicId && t.enabled)
    if (!topic) return []
    const result: Story[] = []
    let skipped = 0
    // Stream topic matches; pagination must not materialize the whole archive on the UI thread.
    for (const row of q.iterate(...parameters, -1, 0)) {
      const event = row as unknown as EventRow
      const match = ranked(event, [topic], [], now)
      if (!match.topicIds.length) continue
      const full = ranked(event, topics, signals, now)
      if (mode === 'home' && full.excluded) continue
      if (skipped++ < offset) continue
      result.push(full)
      if (result.length >= limit) break
    }
    return result
  }
  story(id: string, now = Date.now()): Story | undefined {
    const row = this.db
      .prepare(`${view} WHERE e.id=coalesce((SELECT target FROM aliases WHERE id=?),?)`)
      .get(id, id) as unknown as EventRow | undefined
    if (!row) return undefined
    return ranked(row, this.topics(), this.prefs().learning ? this.signals() : [], now)
  }
  origin(id: string): Origin | undefined {
    const row = this.db.prepare('SELECT data FROM origins WHERE id=?').get(id)
    return row ? decode(row.data) : undefined
  }
  owner(originId: string): Story | undefined {
    const row = this.db.prepare('SELECT event FROM origins WHERE id=?').get(originId)
    return row ? this.story(String(row.event)) : undefined
  }
  saveTranslation(original: Origin, value: Translation) {
    if (original.id !== value.ref) return false
    return this.transaction(() => {
      const result = this.db
        .prepare(
          `UPDATE origins SET data=json_set(data,'$.translation',json(?))
        WHERE id=? AND json_extract(data,'$.title')=? AND json_extract(data,'$.excerpt')=?`,
        )
        .run(JSON.stringify(value), original.id, original.title, original.excerpt)
      if (result.changes !== 1) return false
      // An issue may have been assembled before the reader enabled translation. Only
      // local excerpts from this revision are eligible; keep prior editions intact.
      const issues = this.db
        .prepare(
          `SELECT b.data FROM origins o JOIN events e ON e.id=o.event
        JOIN briefs b ON b.time>=e.updated WHERE o.id=? AND instr(b.data,?)>0`,
        )
        .all(original.id, original.id)
      for (const row of issues) {
        const brief = decode<Brief>(row.data)
        const entry = brief.entries.find(e => e.originIds[0] === original.id)
        if (
          !entry ||
          entry.model ||
          entry.title !== original.title ||
          entry.summary !== shortExcerpt(original.excerpt)
        )
          continue
        entry.title = value.title
        entry.summary = shortExcerpt(value.excerpt)
        entry.model = value.model
        entry.translated = true
        this.saveBrief(brief)
      }
      return true
    })
  }
  pendingTranslations(ids: string[], limit = 48): Origin[] {
    const origins: Origin[] = []
    const seen = new Set<string>()
    const enabled = new Set(
      this.sources()
        .filter(s => s.enabled)
        .map(s => s.id),
    )
    const consider = (value: unknown) => {
      const item = decode<Origin>(value)
      if (seen.has(item.id) || !enabled.has(item.sourceId) || item.translation || !isForeign(item)) return
      seen.add(item.id)
      origins.push(item)
    }
    const changed = this.db.prepare(`SELECT data FROM origins o LEFT JOIN marks m ON m.event=o.event
      WHERE o.event=? AND m.dismissed IS NULL AND json_extract(data,'$.translation') IS NULL`)
    for (const id of ids.toReversed()) {
      for (const row of changed.iterate(id)) {
        consider(row.data)
        if (origins.length >= limit) return origins
      }
    }
    const rows = this.db
      .prepare(
        `SELECT o.data FROM origins o JOIN events e ON e.id=o.event LEFT JOIN marks m ON m.event=e.id
      WHERE m.dismissed IS NULL AND json_extract(o.data,'$.translation') IS NULL
      ORDER BY m.saved DESC, m.tracked DESC, e.time DESC LIMIT 2500`,
      )
      .iterate()
    for (const row of rows) {
      consider(row.data)
      if (origins.length >= limit) break
    }
    return origins
  }
  act(id: string, action: Action, active: boolean, now = Date.now()) {
    const column = columns[action]
    const item = this.story(id, now)
    if (!item || !column) throw new Error('找不到这条资讯。')
    id = item.id
    this.transaction(() => {
      const old = this.db.prepare(`SELECT ${column} stamp FROM marks WHERE event=?`).get(id)
      if (Boolean(old?.stamp) === active && action !== 'read') return
      this.db
        .prepare(
          `INSERT INTO marks(event,${column}) VALUES(?,?) ON CONFLICT(event) DO UPDATE SET ${column}=excluded.${column}`,
        )
        .run(id, active ? now : null)
      if (action === 'track') return
      const record = this.db.prepare('SELECT delta FROM feedback WHERE event=? AND action=?').get(id, action)
      const before = this.signals()
      if (!active && record) {
        const weights = new Map(before.map(s => [s.key, s.weight]))
        for (const d of decode<Signal[]>(record.delta))
          weights.set(d.key, Math.max(-10, Math.min(10, (weights.get(d.key) ?? 0) - d.weight)))
        this.writeSignals(
          [...weights]
            .map(([key, weight]) => ({ key, weight }))
            .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight))
            .slice(0, 40),
        )
        this.db.prepare('DELETE FROM feedback WHERE event=? AND action=?').run(id, action)
      } else if (active && !record && !old?.stamp && this.prefs().learning) {
        const next = learn(before, item.origins[0], action, 1)
        this.writeSignals(next)
        this.db
          .prepare('INSERT INTO feedback VALUES(?,?,?)')
          .run(id, action, JSON.stringify(changeDelta(before, next)))
      }
    })
  }
  saveDigest(id: string, revision: number, digest: Digest) {
    const current = this.story(id)
    if (!current || current.revision !== revision) return false
    const ids = new Set(current.origins.map(o => o.id))
    const claims = [digest.summary, ...digest.context, ...digest.impact]
    if (claims.some(c => !c.refs.length || c.refs.some(ref => !ids.has(ref)))) return false
    return Boolean(
      this.db
        .prepare('UPDATE events SET digest=? WHERE id=? AND revision=?')
        .run(JSON.stringify(digest), id, revision).changes,
    )
  }
  saveScreen(id: string, screen: Screen, revision?: number) {
    const { importance, relevance, category, snippet } = screen
    if (
      snippet &&
      (!snippet.summary.refs.length ||
        snippet.summary.refs.some(
          ref => !this.db.prepare('SELECT 1 FROM origins WHERE event=? AND id=?').get(id, ref),
        ))
    )
      return false
    return Boolean(
      this.db
        .prepare('UPDATE events SET screen=? WHERE id=? AND revision=coalesce(?,revision)')
        .run(JSON.stringify({ importance, relevance, category, snippet }), id, revision ?? null).changes,
    )
  }
  /** Accept a model's duplicate suggestion only with a shared named entity and no edition conflict.
   * A previously opened, saved or tracked story always keeps its own stable identity. */
  mergeSuggested(fromId: string, intoId: string, now = Date.now()) {
    const a = this.story(fromId),
      b = this.story(intoId)
    if (!a || !b || a.id !== fromId || a.id === b.id || Math.abs(a.time - b.time) > 3 * 86400_000) return false
    if (a.savedAt || a.readAt || a.trackedAt || a.dismissedAt || a.digest || a.progress.length) return false
    if (this.db.prepare('SELECT 1 FROM progress WHERE target=?').get(a.id)) return false
    const left = a.origins[0].title.normalize('NFKC'),
      right = b.origins[0].title.normalize('NFKC')
    const numbers = (s: string) => (s.match(/\d+(?:\.\d+)*/g) ?? []).join('/')
    if (numbers(left) !== numbers(right)) return false
    const words = left.match(/[A-Za-z][\w-]{2,}|[\p{Script=Han}]{3,}/gu) ?? []
    if (
      !words.some(
        w =>
          !/^(the|and|how|with|for|new|update|release|正式发布)$/i.test(w) &&
          right.toLowerCase().includes(w.toLowerCase()),
      )
    )
      return false
    return this.transaction(() => {
      this.db.prepare('UPDATE origins SET event=? WHERE event=?').run(b.id, a.id)
      this.db.prepare('UPDATE aliases SET target=? WHERE target=?').run(b.id, a.id)
      this.db.prepare('DELETE FROM marks WHERE event=?').run(a.id)
      this.db.prepare('DELETE FROM feedback WHERE event=?').run(a.id)
      this.db.prepare('DELETE FROM events WHERE id=?').run(a.id)
      this.db.prepare('INSERT INTO aliases VALUES (?,?)').run(a.id, b.id)
      this.db.prepare('UPDATE events SET updated=?,revision=revision+1,digest=NULL WHERE id=?').run(now, b.id)
      return true
    })
  }
}
