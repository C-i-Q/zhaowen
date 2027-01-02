import { DatabaseSync } from 'node:sqlite'
import type { Brief, Notice, Preferences, Signal, Source, Topic, Usage } from '../shared/types.ts'
import { defaults } from '../shared/types.ts'
import { chineseOnly } from '../shared/interest.ts'
import { randomUUID } from 'node:crypto'
import { catalog } from './catalog.ts'
import { canonicalUrl } from './network.ts'
import { arxivUrl } from './academic.ts'

const migrations = [
  `CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE sources (id TEXT PRIMARY KEY, url TEXT NOT NULL, data TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE cursors (id TEXT PRIMARY KEY REFERENCES sources(id), value TEXT NOT NULL);
   CREATE TABLE topics (id TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE signals (key TEXT PRIMARY KEY, weight REAL NOT NULL);
   CREATE TABLE events (id TEXT PRIMARY KEY, title TEXT NOT NULL, time INTEGER NOT NULL,
     updated INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1, digest TEXT, screen TEXT);
   CREATE INDEX events_time ON events(time DESC);
   CREATE TABLE origins (id TEXT PRIMARY KEY, event TEXT NOT NULL REFERENCES events(id), source TEXT NOT NULL REFERENCES sources(id),
     external TEXT NOT NULL, canonical TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(source,canonical));
   CREATE INDEX origin_events ON origins(event);
   CREATE INDEX origin_url ON origins(canonical);
   CREATE INDEX origin_external ON origins(source,external);
   CREATE TABLE marks (event TEXT PRIMARY KEY REFERENCES events(id), saved INTEGER, read INTEGER, tracked INTEGER, dismissed INTEGER);
   CREATE TABLE feedback (event TEXT REFERENCES events(id), action TEXT NOT NULL, delta TEXT NOT NULL, PRIMARY KEY(event,action));
   CREATE TABLE progress (event TEXT REFERENCES events(id), target TEXT REFERENCES events(id), origin TEXT REFERENCES origins(id),
     time INTEGER NOT NULL, title TEXT NOT NULL, PRIMARY KEY(event,origin));
   CREATE TABLE briefs (id TEXT PRIMARY KEY, time INTEGER NOT NULL, data TEXT NOT NULL);
   CREATE TABLE notices (id TEXT PRIMARY KEY, time INTEGER NOT NULL, data TEXT NOT NULL);
   CREATE TABLE usage (model TEXT PRIMARY KEY, calls INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, unknown INTEGER NOT NULL);`,
  `CREATE INDEX origin_time ON origins(json_extract(data, '$.discoveredAt'));
   CREATE INDEX marks_saved ON marks(saved) WHERE saved IS NOT NULL;
   CREATE INDEX marks_read ON marks(read) WHERE read IS NOT NULL;
   CREATE INDEX marks_tracked ON marks(tracked) WHERE tracked IS NOT NULL;
   CREATE INDEX notices_order ON notices(time DESC);
    CREATE INDEX briefs_order ON briefs(time DESC);`,
  `CREATE TABLE aliases (id TEXT PRIMARY KEY, target TEXT NOT NULL REFERENCES events(id));`,
  `ALTER TABLE progress RENAME TO old_progress;
   CREATE TABLE progress (event TEXT NOT NULL REFERENCES events(id),target TEXT NOT NULL REFERENCES events(id),
     origin TEXT NOT NULL REFERENCES origins(id),time INTEGER NOT NULL,title TEXT NOT NULL,
     change_id TEXT NOT NULL,PRIMARY KEY(event,change_id));
   INSERT OR IGNORE INTO progress SELECT event,target,origin,time,title,origin FROM old_progress;
   DROP TABLE old_progress;
   CREATE INDEX progress_recent ON progress(time DESC);
   CREATE INDEX progress_target ON progress(target);`,
]

export type Cursor = { etag?: string; modified?: string; latest?: number; checked: number }
type Row = Record<string, unknown>
export const decode = <T>(value: unknown) => JSON.parse(String(value)) as T

/** The connection and migration boundary belong exclusively to the main process. */
export class Storage {
  protected readonly db: DatabaseSync
  constructor(path: string) {
    this.db = new DatabaseSync(path, { enableForeignKeyConstraints: true, allowExtension: false })
    try {
      this.db.exec(
        'PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA trusted_schema=OFF;',
      )
      const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version)
      if (version > migrations.length) throw new Error('数据由较新版本创建，请使用新版朝闻。')
      this.transaction(() => {
        for (let i = version; i < migrations.length; i++) {
          this.db.exec(migrations[i])
          this.db.exec(`PRAGMA user_version=${i + 1}`)
        }
        // Older builds persisted disabled defaults without recording user interaction.
        // Apply the requested opt-in once, without resetting other source choices on restart.
        const firstCommunityRun = !this.get<boolean>('communityDefaults')
        for (const entry of catalog) {
          const stored = this.source(entry.id)
          const activate = firstCommunityRun && (entry.kind === 'D' || entry.kind === 'E')
          if (
            !activate &&
            stored?.url === entry.url &&
            stored.name === entry.name &&
            stored.description === entry.description
          )
            continue
          const moved = stored && stored.url !== entry.url
          if (moved) this.db.prepare('DELETE FROM cursors WHERE id=?').run(entry.id)
          this.writeSource({
            status: 'ready',
            message: '尚未刷新',
            count: 0,
            ...(moved ? undefined : stored),
            ...entry,
            enabled: activate || (stored?.enabled ?? entry.enabled),
          })
        }
        if (firstCommunityRun) this.set('communityDefaults', true)
      })
    } catch (error) {
      this.db.close()
      throw error
    }
  }
  close() {
    this.db.close()
  }
  transaction<T>(work: () => T): T {
    if (this.db.isTransaction) return work()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = work()
      this.db.exec('COMMIT')
      return value
    } catch (e) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw e
    }
  }
  get<T>(name: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM settings WHERE name=?').get(name)
    return row ? decode<T>(row.value) : undefined
  }
  set(name: string, value: unknown) {
    if (value === undefined) this.db.prepare('DELETE FROM settings WHERE name=?').run(name)
    else this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(name, JSON.stringify(value))
  }
  prefs(): Preferences {
    const saved = this.get<Partial<Preferences>>('prefs')
    return {
      ...defaults,
      ...saved,
      publicProxy: this.get<Preferences['publicProxy']>('publicProxy') ?? defaults.publicProxy,
      ecnuQuick: this.get<boolean>('ecnuQuick') ?? defaults.ecnuQuick,
      ai: { ...defaults.ai, ...saved?.ai },
      fast: { ...defaults.fast, ...saved?.fast },
      search: { ...defaults.search, ...saved?.search },
    }
  }
  updatePrefs(changes: Partial<Preferences>) {
    const next = { ...this.prefs(), ...changes }
    // The previous release validates the entire prefs object with a closed schema.
    const { publicProxy, ecnuQuick, ...legacy } = next
    this.transaction(() => {
      this.set('prefs', legacy)
      if (changes.publicProxy !== undefined) this.set('publicProxy', publicProxy)
      if (changes.ecnuQuick !== undefined) this.set('ecnuQuick', ecnuQuick)
    })
    return next
  }
  sources(): Source[] {
    return this.db
      .prepare('SELECT data FROM sources WHERE removed=0 ORDER BY rowid')
      .all()
      .map(row => decode(row.data))
  }
  source(id: string): Source | undefined {
    const row = this.db.prepare('SELECT data FROM sources WHERE id=? AND removed=0').get(id)
    return row ? decode(row.data) : undefined
  }
  private writeSource(s: Source) {
    this.db
      .prepare(
        `INSERT INTO sources(id,url,data) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET
      url=excluded.url, data=excluded.data, removed=0`,
      )
      .run(s.id, s.url, JSON.stringify(s))
  }
  addSource(input: Pick<Source, 'name' | 'url' | 'kind' | 'site' | 'topicId'>): Source {
    const url = input.kind === 'H' ? `search:${input.topicId}:${input.site || '*'}` : canonicalUrl(input.url)
    const found = this.db.prepare('SELECT id,removed FROM sources WHERE url=?').get(url)
    if (found && !found.removed) throw new Error('此来源已在订阅列表。')
    const s: Source = {
      ...input,
      id: found ? String(found.id) : randomUUID(),
      custom: true,
      enabled: true,
      url,
      description: input.kind === 'H' ? '按主题检索公开索引，仅保留有出处的结果。' : '自行添加的公开订阅',
      count: 0,
      status: 'ready',
      message: '尚未刷新',
    }
    this.writeSource(s)
    return s
  }
  changeSource(id: string, changes: Partial<Source>) {
    const current = this.source(id)
    if (!current) return
    this.writeSource({ ...current, ...changes, id })
  }
  addAcademic(engine: 'openalex' | 'arxiv', input: string): Source {
    const query = input.trim().replace(/\s+/g, ' ')
    if (query.length < 2 || query.length > 120 || /["\\]/.test(query))
      throw Error('请填写 2 到 120 字的检索词。')
    const name = (engine === 'openalex' ? 'OpenAlex' : 'arXiv') + ' · ' + query
    const url =
      engine === 'openalex'
        ? `https://api.openalex.org/works?search=${encodeURIComponent(query)}`
        : arxivUrl(query)
    return this.transaction(() => {
      const source = this.addSource({ name, url, kind: 'F' })
      const full = {
        ...source,
        academic: { engine, query },
        description:
          engine === 'openalex'
            ? 'OpenAlex 近 30 天的论文，以 DOI 链接到出版页。'
            : 'arXiv 预印本按提交时间倒序，打开论文摘要页。',
      }
      this.writeSource(full)
      return full
    })
  }
  removeSource(id: string) {
    if (!this.source(id)?.custom) throw new Error('内置来源可停用。')
    this.transaction(() => {
      this.db.prepare('UPDATE sources SET removed=1 WHERE id=?').run(id)
      this.db.prepare('DELETE FROM cursors WHERE id=?').run(id)
      for (const t of this.topics())
        if (t.sourceIds.includes(id)) this.putTopic({ ...t, sourceIds: t.sourceIds.filter(x => x !== id) })
    })
  }
  cursor(id: string): Cursor | undefined {
    const row = this.db.prepare('SELECT value FROM cursors WHERE id=?').get(id)
    return row ? decode(row.value) : undefined
  }
  setCursor(id: string, cursor: Cursor) {
    this.db.prepare('INSERT OR REPLACE INTO cursors VALUES(?,?)').run(id, JSON.stringify(cursor))
  }
  topics(): Topic[] {
    return this.db
      .prepare(
        `SELECT t.value, p.value AS translated, k.value AS manual FROM topics t
        LEFT JOIN settings p ON p.name='translatedPosts:'||t.id
        LEFT JOIN settings k ON k.name='manualIncludes:'||t.id ORDER BY t.rowid`,
      )
      .all()
      .map(row => {
        const topic = decode<Topic>(row.value)
        if (row.translated === 'true' && chineseOnly(topic.languages)) topic.includeTranslatedPosts = true
        if (row.manual)
          topic.manualIncludes = decode<string[]>(row.manual).filter(term => topic.include.includes(term))
        return topic
      })
  }
  putTopic(input: Omit<Topic, 'id'> & { id?: string }): Topic {
    // Older builds validate the topic JSON with a closed schema. Store this option separately.
    const { includeTranslatedPosts, manualIncludes, ...rule } = input
    const t: Topic = { ...rule, id: input.id || randomUUID() }
    this.transaction(() => {
      this.db
        .prepare('INSERT INTO topics VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value')
        .run(t.id, JSON.stringify(t))
      if (includeTranslatedPosts && chineseOnly(t.languages)) t.includeTranslatedPosts = true
      this.set(`translatedPosts:${t.id}`, t.includeTranslatedPosts)
      const manual = t.include.filter(term => manualIncludes?.includes(term))
      if (manual.length) t.manualIncludes = manual
      this.set(`manualIncludes:${t.id}`, t.manualIncludes)
      for (const s of this.sources())
        if (s.topicId === t.id) {
          this.db.prepare('DELETE FROM cursors WHERE id=?').run(s.id)
          this.changeSource(s.id, {
            name: `${t.name} · ${s.site || '全网搜索'}`,
            status: 'ready',
            message: '等待按新规则刷新',
            count: 0,
            lastSuccess: undefined,
            lastAttempt: undefined,
          })
        }
    })
    return t
  }
  deleteTopic(id: string) {
    this.transaction(() => {
      this.db.prepare('DELETE FROM topics WHERE id=?').run(id)
      this.set(`translatedPosts:${id}`, undefined)
      this.set(`manualIncludes:${id}`, undefined)
      for (const source of this.sources()) if (source.topicId === id) this.removeSource(source.id)
    })
  }
  signals(): Signal[] {
    return this.db.prepare('SELECT key,weight FROM signals ORDER BY abs(weight) DESC').all() as Signal[]
  }
  protected writeSignals(signals: Signal[]) {
    this.db.exec('DELETE FROM signals')
    const put = this.db.prepare('INSERT OR REPLACE INTO signals VALUES (?,?)')
    for (const s of signals) if (Math.abs(s.weight) > 0.0001) put.run(s.key, s.weight)
  }
  editSignal(key: string, weight: number) {
    this.transaction(() => {
      if (weight) this.db.prepare('INSERT OR REPLACE INTO signals VALUES (?,?)').run(key, weight)
      else this.db.prepare('DELETE FROM signals WHERE key=?').run(key)
      // A manual choice supersedes the earlier automatic contribution to this key.
      for (const row of this.db.prepare('SELECT * FROM feedback').all()) {
        const delta = decode<Signal[]>(row.delta).filter(s => s.key !== key)
        this.db
          .prepare('UPDATE feedback SET delta=? WHERE event=? AND action=?')
          .run(JSON.stringify(delta), row.event, row.action)
      }
    })
  }
  resetSignals() {
    this.transaction(() => this.db.exec('DELETE FROM feedback; DELETE FROM signals;'))
  }
  clearHistory() {
    this.transaction(() =>
      this.db.exec(
        'UPDATE marks SET read=NULL; DELETE FROM marks WHERE saved IS NULL AND tracked IS NULL AND dismissed IS NULL;',
      ),
    )
  }
  addUsage(u: Usage) {
    this.db
      .prepare(
        `INSERT INTO usage VALUES (?,?,?,?,?) ON CONFLICT(model) DO UPDATE SET calls=calls+excluded.calls,
      input=input+excluded.input,output=output+excluded.output,unknown=unknown+excluded.unknown`,
      )
      .run(u.model, u.calls, u.input, u.output, u.unknown)
  }
  usage(): Usage[] {
    return this.db.prepare('SELECT * FROM usage').all() as Usage[]
  }
  briefs(): Brief[] {
    return this.db
      .prepare('SELECT data FROM briefs ORDER BY time DESC')
      .all()
      .map(r => decode(r.data))
  }
  brief(id: string): Brief | undefined {
    const row = this.db.prepare('SELECT data FROM briefs WHERE id=?').get(id)
    return row ? decode(row.data) : undefined
  }
  saveBrief(brief: Brief) {
    this.db
      .prepare('INSERT OR REPLACE INTO briefs VALUES(?,?,?)')
      .run(brief.id, brief.createdAt, JSON.stringify(brief))
  }
  notices(): Notice[] {
    return this.db
      .prepare('SELECT data FROM notices ORDER BY time DESC LIMIT 200')
      .all()
      .map(r => decode(r.data))
  }
  notice(id: string): Notice | undefined {
    const row = this.db.prepare('SELECT data FROM notices WHERE id=?').get(id)
    return row ? decode(row.data) : undefined
  }
  saveNotice(n: Notice) {
    this.db.prepare('INSERT OR REPLACE INTO notices VALUES(?,?,?)').run(n.id, n.time, JSON.stringify(n))
  }
  markNotices(id?: string) {
    if (id) this.db.prepare("UPDATE notices SET data=json_set(data,'$.read',json('true')) WHERE id=?").run(id)
    else
      this.db.exec(
        "UPDATE notices SET data=json_set(data,'$.read',json('true')) WHERE NOT json_extract(data,'$.read')",
      )
  }
  stats(): Row {
    return this.db
      .prepare('SELECT (SELECT count(*) FROM events) events,(SELECT count(*) FROM origins) origins')
      .get()!
  }
}
