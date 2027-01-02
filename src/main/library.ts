import { createHash, randomUUID } from 'node:crypto'
import { setImmediate as yieldToReader } from 'node:timers/promises'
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
import { chineseOnly, learn, matchesTopic, prepareEvaluation } from '../shared/interest.ts'
import { inferLanguage, isForeign } from '../shared/language.ts'
import { previewText, sentence, shortExcerpt } from '../shared/edition.ts'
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
type Screen = {
  importance: number
  relevance: number
  category: string
  snippet?: Snippet
  offTopic?: string[]
}

// Bind a negative judgement to the rule the model actually saw, even if the user
// edits it while screening. Avoid storing a copy of the rule in searchable text.
function ruleVersion(t: Topic) {
  const fields = [t.id, t.name, t.include, t.exclude, t.eventTypes, t.regions, t.languages, t.sourceIds]
  if (t.includeTranslatedPosts) fields.push('translatedPosts')
  if (t.manualIncludes?.length) fields.push(t.manualIncludes)
  return createHash('sha256').update(JSON.stringify(fields)).digest('base64url')
}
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
  home: 'm.dismissed IS NULL',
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

// Search the text a reader can actually see, not JSON field names, origin IDs,
// scores or the fingerprints of rejected subscription rules.
const analysisText = `CASE WHEN e.digest IS NOT NULL THEN concat_ws(' ',
  e.digest->>'$.title',e.digest->>'$.summary.text',e.digest->>'$.reason',e.digest->>'$.category',
  (SELECT group_concat(value->>'$.text',' ') FROM json_each(e.digest,'$.context')),
  (SELECT group_concat(value->>'$.text',' ') FROM json_each(e.digest,'$.impact')))
  WHEN e.screen IS NOT NULL THEN concat_ws(' ',e.screen->>'$.category',
    CASE WHEN (SELECT o.data->>'$.translation.title' FROM origins o WHERE o.event=e.id
      AND o.data->>'$.title'=e.title ORDER BY o.rowid LIMIT 1) IS NULL THEN
      concat_ws(' ',e.screen->>'$.snippet.title', e.screen->>'$.snippet.summary.text') END) END`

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

function translateEntry(entry: Brief['entries'][number], original: Origin, value: Translation) {
  if (
    entry.model ||
    entry.originIds[0] !== original.id ||
    entry.title !== original.title ||
    (entry.summary !== previewText(original) && entry.summary !== shortExcerpt(original.excerpt))
  )
    return false
  entry.title = value.title
  entry.summary = previewText(value)
  entry.model = value.model
  entry.translated = true
  return true
}

function ranked(row: EventRow, topics: Topic[], assess: ReturnType<typeof prepareEvaluation>): Story {
  const origins = decode<Origin[]>(row.articles)
  const headlineIndex = origins.findIndex(o => o.title === row.title)
  if (headlineIndex > 0) origins.unshift(...origins.splice(headlineIndex, 1))
  const digest = row.digest ? decode<Digest>(row.digest) : undefined
  const screened = row.screen ? decode<Screen>(row.screen) : undefined
  const offTopic = screened?.offTopic?.length
    ? new Set(topics.filter(t => screened.offTopic!.includes(ruleVersion(t))).map(t => t.id))
    : undefined
  const screen: Screen | undefined = digest ?? screened
  const snippet = screen?.snippet
  const progress = decode<Progress[]>(row.developments)
  const translated = digest ?? snippet
  const assessments = origins
    .map((o, index) => {
      const analysis = translated?.summary.refs.includes(o.id) ? translated : undefined
      const item = analysis ? { ...o, analysis: { title: analysis.title, excerpt: analysis.summary.text } } : o
      // The screener sees only the lead origin. Revisions invalidate this screen.
      return assess(item, index === 0 ? offTopic : undefined)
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

export type Ingestion = {
  added: number
  accepted: number
  changed: string[]
  newIds: string[]
  metadataChanged?: boolean
}
export class Library extends Storage {
  private topicPage?: { key: string; ids: string[] }

  changeToken() {
    return JSON.stringify(
      this.db.prepare('SELECT total_changes() local, data_version FROM pragma_data_version').get(),
    )
  }
  nextPublication(now: number) {
    const row = this.db.prepare('SELECT min(time) AS next FROM events WHERE time>?').get(now)
    return row?.next ? Number(row.next) : Infinity
  }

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
    // Unchanged feeds and exact link matches don't need to tokenize thousands
    // of existing headlines. Build the index on the first unfamiliar link only.
    let index: StoryIndex | undefined
    const headlines = () => {
      if (index) return index
      index = new StoryIndex()
      const times = items.map(i => i.publishedAt ?? now).filter(t => t > 0 && t < now + 300_000)
      const min = Math.max(now - 90 * 86400_000, Math.min(now, ...times) - 32 * 86400_000)
      const existing = this.db.prepare(
        `SELECT id,title,time FROM events WHERE time>=? OR id IN
          (SELECT event FROM marks WHERE tracked IS NOT NULL) ORDER BY time DESC LIMIT 4000`,
      )
      for (const e of existing.iterate(min))
        index.add(String(e.id), { title: String(e.title), time: Number(e.time) })
      return index
    }
    const changed = new Set<string>(),
      newIds: string[] = []
    let accepted = 0,
      metadataChanged = false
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
      const updateHeadline = this.db.prepare('UPDATE events SET title=? WHERE id=? AND title=? RETURNING time')
      const retitle = (id: string, previous: string, title: string) => {
        if (previous === title) return
        const row = updateHeadline.get(title, id, previous)
        if (row) index?.add(id, { title, time: Number(row.time) })
      }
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
          if (
            !changedText &&
            old.image === origin.image &&
            old.publishedAt === origin.publishedAt &&
            old.language === origin.language
          )
            continue
          const id = String(prev.event)
          this.db.prepare('UPDATE origins SET data=? WHERE id=?').run(JSON.stringify(origin), old.id)
          if (!changedText) metadataChanged = true
          if (changedText) {
            updateEvent.run(now, id)
            retitle(id, old.title, title)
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
        const match = known ? { same: String(known.event), related: [] } : headlines().find({ title, time })
        const id = match.same ?? randomUUID()
        if (!match.same) {
          insertEvent.run(id, title, time, now)
          headlines().add(id, { title, time })
          newIds.push(id)
        } else {
          updateEvent.run(now, id)
          if (migration) retitle(id, decode<Origin>(migration.data).title, title)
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
      return {
        added: newIds.length,
        accepted,
        changed: [...changed],
        newIds,
        ...(metadataChanged && { metadataChanged }),
      }
    })
  }
  stories(query: Query = {}, now = Date.now()): Story[] {
    return this.queryStories(query, now)
  }
  /** Background work has its own bounded time or ID range. The UI's first-page
   * size must not decide which items are eligible for a brief or notification. */
  candidates(now: number, since: number, until: number, ids?: string[]) {
    if (ids && !ids.length) return []
    return this.queryStories({ limit: -1 }, now, { since, until, ids })
  }
  private queryStories(
    query: Query,
    now: number,
    scope?: { since: number; until: number; ids?: string[] },
  ): Story[] {
    const mode = query.mode ?? 'home',
      parameters: SQLInputValue[] = []
    const where = [requireMark[mode]]
    if (query.unreadOnly) where.push('m.read IS NULL')
    if (query.after) {
      // Use the server's last sort value, even if that event was just marked
      // read or a search added another item at the other end of this list.
      where.push(
        `(${order[mode]},e.rowid) < (?,coalesce((SELECT rowid FROM events WHERE id=?),9223372036854775807))`,
      )
      parameters.push(query.after.sort, query.after.id)
    }
    if (scope) {
      where.push('e.time BETWEEN ? AND ?')
      parameters.push(scope.since, scope.until)
      if (scope.ids) {
        where.push('e.id IN (SELECT value FROM json_each(?))')
        parameters.push(JSON.stringify(scope.ids))
      }
    }
    if (query.q?.trim()) {
      for (const word of query.q.trim().toLowerCase().split(/\s+/).slice(0, 10)) {
        where.push(`(instr(lower(e.title),?) OR instr(lower(${analysisText}),?) OR EXISTS
          (SELECT 1 FROM origins o WHERE o.event=e.id AND instr(lower(json_extract(o.data,'$.title')||' '||
          json_extract(o.data,'$.excerpt')||' '||json_extract(o.data,'$.sourceName')||' '||
          coalesce(json_extract(o.data,'$.translation.title'),'')||' '||coalesce(json_extract(o.data,'$.translation.excerpt'),'')),?)))`)
        parameters.push(word, word, word)
      }
    }
    const limit = query.limit ?? (mode === 'home' ? 500 : 200),
      offset = query.offset ?? 0
    if (limit === 0) return []
    const topics = this.topics(),
      signals = this.prefs().learning ? this.signals() : []
    const assess = prepareEvaluation(topics, signals, now)
    const selected = topics.find(t => t.id === query.topicId && t.enabled)
    if (query.topicId && !selected) return []
    if (selected && mode === 'home' && !query.q?.trim()) {
      // Keep only a single page of IDs. Both changes on this connection and commits
      // by another connection invalidate it. Transactional reads never populate it.
      const key = JSON.stringify([this.changeToken(), query])
      const lookup = this.db.prepare(`${view} WHERE e.id=?`)
      const read = (id: string) => ranked(lookup.get(id) as unknown as EventRow, topics, assess)
      if (!this.db.isTransaction && this.topicPage?.key === key) return this.topicPage.ids.map(read)

      // A cold topic may have only a few matches in years of reporting. Screen
      // each origin with just this rule, then load all sources and apply global
      // exclusions, analysis, feedback and ranking only to candidate events.
      const match = matchesTopic(selected)
      // SQLite CROSS JOIN keeps the indexed event timeline as the outer loop.
      // Starting from origins would sort every excerpt before the first page.
      const scan = this.db.prepare(`SELECT e.id,o.data,e.digest IS NOT NULL OR e.screen IS NOT NULL AS analyzed
        FROM events e LEFT JOIN marks m ON m.event=e.id CROSS JOIN origins o ON o.event=e.id
        WHERE ${where.join(' AND ')} ORDER BY e.time DESC, e.rowid DESC`)
      const result: Story[] = []
      let skipped = 0,
        evaluated: string | undefined
      for (const row of scan.iterate(...parameters)) {
        if (row.id === evaluated || (!row.analyzed && !match(decode<Origin>(row.data)))) continue
        evaluated = String(row.id)
        const story = read(evaluated)
        if (story.excluded || !story.topicIds.includes(selected.id) || skipped++ < offset) continue
        result.push(story)
        if (limit > 0 && result.length >= limit) break
      }
      if (!this.db.isTransaction && result.length <= 500) this.topicPage = { key, ids: result.map(s => s.id) }
      return result
    }
    const q = this.db.prepare(
      `${view} WHERE ${where.join(' AND ')} ORDER BY ${order[mode]} DESC, e.rowid DESC LIMIT ? OFFSET ?`,
    )
    const personal = mode === 'home' && topics.some(t => t.enabled)
    if (!query.topicId && !personal) {
      const rows = q.all(...parameters, limit, offset) as unknown as EventRow[]
      return rows.map(row => ranked(row, topics, assess))
    }
    const result: Story[] = []
    let skipped = 0
    // Count matches after merging all origins. Unrelated hot posts remain searchable.
    for (const row of q.iterate(...parameters, -1, 0)) {
      const full = ranked(row as unknown as EventRow, topics, assess)
      if (query.topicId && !full.topicIds.includes(query.topicId)) continue
      if (mode === 'home' && full.excluded) continue
      if (personal && !full.topicIds.length && full.origins.every(o => o.kind === 'D' || o.kind === 'E'))
        continue
      if (skipped++ < offset) continue
      result.push(full)
      if (limit > 0 && result.length >= limit) break
    }
    return result
  }
  story(id: string, now = Date.now()): Story | undefined {
    const row = this.db
      .prepare(`${view} WHERE e.id=coalesce((SELECT target FROM aliases WHERE id=?),?)`)
      .get(id, id) as unknown as EventRow | undefined
    if (!row) return undefined
    const topics = this.topics()
    return ranked(row, topics, prepareEvaluation(topics, this.prefs().learning ? this.signals() : [], now))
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
          `SELECT b.data,e.revision FROM origins o JOIN events e ON e.id=o.event
        JOIN briefs b ON b.time>=e.updated WHERE o.id=? AND instr(b.data,?)>0`,
        )
        .all(original.id, original.id)
      for (const row of issues) {
        const brief = decode<Brief>(row.data)
        const entry = brief.entries.find(e => e.originIds[0] === original.id)
        if (!entry) continue
        const snapshot = this.get<{ time: number; revisions: Record<string, number> }>(
          `briefRevisions:${brief.id}`,
        )
        // Older snapshots are safe to fill only if the event has never changed.
        const revision = snapshot?.time === brief.createdAt ? snapshot.revisions[entry.id] : 1
        if (revision === row.revision && translateEntry(entry, original, value)) super.saveBrief(brief)
      }
      return true
    })
  }
  /** Keep the older release's closed Brief schema readable. Record revision
   * numbers alongside the snapshot, in the same transaction as the brief. */
  override saveBrief(brief: Brief, candidates?: Story[]) {
    const revision = this.db.prepare('SELECT revision FROM events WHERE id=?')
    const revisions = Object.fromEntries(
      brief.entries.map(entry => [
        entry.id,
        candidates
          ? candidates.find(story => story.id === entry.id)?.revision
          : revision.get(entry.id)?.revision,
      ]),
    )
    this.transaction(() => {
      super.saveBrief(brief)
      this.set(`briefRevisions:${brief.id}`, { time: brief.createdAt, revisions })
    })
  }
  /** A translation can finish while the brief's lead is being written. Never
   * substitute text from a newer revision, even if the first sentence is unchanged. */
  saveDraft(brief: Brief, candidates: Story[]) {
    const current = this.db.prepare(`SELECT o.data FROM origins o JOIN events e ON o.event=e.id
      WHERE e.id=? AND e.revision=? AND o.id=?`)
    for (const entry of brief.entries) {
      if (entry.model) continue
      const draft = candidates.find(s => s.id === entry.id)
      if (!draft) continue
      const row = current.get(entry.id, draft.revision, entry.originIds[0])
      if (!row) continue
      const original = decode<Origin>(row.data)
      if (original.translation) translateEntry(entry, original, original.translation)
    }
    this.saveBrief(brief, candidates)
  }
  async pendingTranslations(ids: string[], limit = 48, signal?: AbortSignal): Promise<Origin[]> {
    if (limit <= 0) return []
    const origins: Origin[] = []
    const later: Origin[] = []
    const topics = this.topics().filter(t => t.enabled)
    // Estimate priority from the original only. A restricted post still needs an
    // actual saved translation before it can enter the reader's topic.
    const postTopics = topics.map(t =>
      t.includeTranslatedPosts && chineseOnly(t.languages) ? { ...t, languages: [] } : t,
    )
    const now = Date.now()
    const postRating = prepareEvaluation(postTopics, [], now)
    const newsRating = prepareEvaluation(topics, [], now)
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
      const assess = item.kind === 'D' || item.kind === 'E' ? postRating : newsRating
      if (!topics.length || assess(item).topicIds.length) origins.push(item)
      else if (later.length < limit) later.push(item)
    }
    const changed = this.db.prepare(`SELECT data FROM origins o LEFT JOIN marks m ON m.event=o.event
      WHERE o.event=? AND m.dismissed IS NULL AND json_extract(data,'$.translation') IS NULL`)
    let scanned = 0
    for (const id of ids.toReversed()) {
      for (const row of changed.iterate(id)) {
        consider(row.data)
        if (origins.length >= limit) return origins
      }
      if (++scanned % 256 === 0) await yieldToReader(undefined, { signal })
    }
    // Sort only the small set of saved/tracked IDs. The rest follows the existing
    // time index in short pages, with no live SQLite iterator across an await.
    const marked = this.db
      .prepare(
        `SELECT m.event FROM marks m CROSS JOIN events e ON e.id=m.event
      WHERE m.dismissed IS NULL AND (m.saved IS NOT NULL OR m.tracked IS NOT NULL)
      ORDER BY m.saved DESC, m.tracked DESC, e.time DESC, e.rowid DESC`,
      )
      .all()
    const enough = () => origins.length >= limit || seen.size >= Math.max(limit, 2500)
    for (const mark of marked) {
      for (const row of changed.iterate(String(mark.event))) consider(row.data)
      if (enough()) break
      if (++scanned % 256 === 0) await yieldToReader(undefined, { signal })
    }
    const page = this.db.prepare(`WITH page AS MATERIALIZED (
      SELECT id,time,rowid AS seq FROM events WHERE (time,rowid)<(?,?)
      ORDER BY time DESC,rowid DESC LIMIT 256)
      SELECT p.time,p.seq,CASE WHEN m.dismissed IS NULL AND m.saved IS NULL AND m.tracked IS NULL THEN o.data END AS data
      FROM page p LEFT JOIN marks m ON m.event=p.id CROSS JOIN origins o ON o.event=p.id
      ORDER BY p.time DESC,p.seq DESC,o.rowid DESC`)
    let time = Number.MAX_SAFE_INTEGER,
      seq = Number.MAX_SAFE_INTEGER
    while (!enough()) {
      signal?.throwIfAborted()
      const rows = page.all(time, seq)
      for (const row of rows) {
        if (row.data) consider(row.data)
        if (enough()) break
      }
      const last = rows.at(-1)
      if (!last || rows.length < 256 || enough()) break
      time = Number(last.time)
      seq = Number(last.seq)
      await yieldToReader(undefined, { signal })
    }
    return origins.concat(later.slice(0, limit - origins.length))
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
  saveScreen(id: string, screen: Screen, revision?: number, screenedTopics: Topic[] = []) {
    const { importance, relevance, category, snippet } = screen
    const offTopic = screenedTopics.filter(t => t.enabled && screen.offTopic?.includes(t.id)).map(ruleVersion)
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
        .run(JSON.stringify({ importance, relevance, category, snippet, offTopic }), id, revision ?? null)
        .changes,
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
      this.db
        .prepare(
          "UPDATE events SET updated=?,revision=revision+1,digest=NULL,screen=json_remove(screen,'$.offTopic') WHERE id=?",
        )
        .run(now, b.id)
      return true
    })
  }
}
