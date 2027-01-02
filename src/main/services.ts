import { allowsLanguage, evaluate, parseRule } from '../shared/interest.ts'
import { aiField, codingTopic, isBroadAI, separateInterests } from '../shared/ai-topic.ts'
import { inferLanguage } from '../shared/language.ts'
import type { Input, Output } from '../shared/contract.ts'
import type {
  Brief,
  KeyStatus,
  Provider,
  Rule,
  SearchConfig,
  Service,
  Source,
  Story,
  Origin,
} from '../shared/types.ts'
import { ecnuBase, isEcnuPlus as plus } from '../shared/types.ts'
import type { Library } from './library.ts'
import { request } from './network.ts'
import { ModelClient, ProviderError, validateProvider } from './providers.ts'
import { search, SearchError, validateSearch } from './search.ts'
import type { FeedItem } from './feeds.ts'
import { PublicError, type Collection, type SearchBatch } from './sync.ts'
import type { Vault } from './secrets.ts'
import type { Discussion } from '../shared/types.ts'
import { DiscussionTranslator } from './discussion-translation.ts'

const serviceScope = (cfg: Provider | SearchConfig) =>
  'baseUrl' in cfg ? cfg.baseUrl.trim().replace(/\/+$/, '') : `${cfg.engine}:${cfg.endpoint}`
const safeModelError = (error: unknown) =>
  error instanceof ProviderError ? error.message : '模型未能完成本次任务。'

function modelRetryAt(header: string | undefined, now: number) {
  const value = header?.trim() ?? ''
  const retry = /^\d+$/.test(value) ? now + Number(value) * 1000 : /GMT$/i.test(value) ? Date.parse(value) : NaN
  return Number.isFinite(retry) && retry >= now
    ? Math.min(now + 86400_000, Math.max(now + 60_000, retry))
    : now + 15 * 60_000
}
const trimArray = (list: string[]) =>
  list
    .filter(s => s.trim())
    .slice(0, 50)
    .map(s => s.trim().slice(0, 100))
function editable(rule: Rule): Rule {
  return {
    ...rule,
    name: (rule.name || rule.prompt).slice(0, 80),
    intervalMinutes: Math.max(15, Math.min(rule.intervalMinutes, 43200)),
    include: trimArray(rule.include),
    exclude: trimArray(rule.exclude),
    regions: trimArray(rule.regions),
    languages: trimArray(rule.languages),
    eventTypes: trimArray(rule.eventTypes),
  }
}

function restrictsOriginalLanguage(prompt: string): boolean {
  const text = prompt.replace(
    /(?:翻译|译|转)(?:为|成|作)?\s*(?:简体)?中文|用中文(?:回复|总结|整理|显示|展示)/gu,
    '',
  )
  return /(?:语种|(?:报道|原稿|来源)语言|语言\s*[:：])|(?:只看|只读|仅看|仅限|只要|限于)\s*\p{Script=Han}{1,8}(?:文|语)(?:报道|新闻|原稿|内容|资讯|[，,。；;]|$)|(?:文|语)(?:的)?(?:报道|新闻|原稿|资讯)|\blanguages?\s*:|\b(?:only|in)\s+\w+\s+(?:news|reports?)\b/iu.test(
    text,
  )
}

// Interleave the candidates so a full first page cannot crowd out the other language.
function mergeSearchBatches(batches: FeedItem[][]) {
  const results = new Map<string, FeedItem>()
  for (let i = 0; i < Math.max(0, ...batches.map(batch => batch.length)); i++) {
    for (const batch of batches) {
      const item = batch[i]
      if (item && !results.has(item.url)) results.set(item.url, item)
      if (results.size === 20) return [...results.values()]
    }
  }
  return [...results.values()]
}

/** Settings and dispatch live here; no service credentials enter the SQLite database. */
export class Services {
  readonly db: Library
  private vault: Vault
  private send: typeof request
  private publicSend: typeof request
  private active = new Map<string, Promise<Story>>()
  private translations = new Map<string, Promise<void>>()
  private batchActive = false
  private curating = false
  private session = new AbortController()
  private plusActive = 0
  private plusQueue: Array<() => void> = []
  private plusRetry = 0
  private configuration = 0
  get modelRevision() {
    return this.configuration
  }
  private online = true
  private communityTranslator: DiscussionTranslator
  constructor(db: Library, vault: Vault, send: typeof request = request, publicSend: typeof request = send) {
    this.db = db
    this.plusRetry = db.get<number>('ecnuPlusRetry') ?? 0
    this.vault = vault
    this.send = send
    this.publicSend = publicSend
    this.communityTranslator = new DiscussionTranslator(db, this.session.signal, allowed =>
      this.model('ai', undefined, undefined, allowed),
    )
  }
  setOnline(online: boolean) {
    this.online = online
  }
  get secure() {
    return this.vault.secure
  }
  close() {
    this.session.abort()
  }
  private key(service: Service, cfg: Provider | SearchConfig) {
    return this.vault.read(service, serviceScope(cfg))
  }
  keys(): Record<Service, KeyStatus> {
    const p = this.db.prefs()
    return {
      ai: this.vault.status('ai', serviceScope(p.ai)),
      fast: this.vault.status('fast', serviceScope(p.fast)),
      search: this.vault.status('search', serviceScope(p.search)),
    }
  }
  clearKey(service: Service) {
    this.vault.clear(service)
    if (service !== 'search') this.configuration++
    const current = this.db.prefs()[service]
    this.db.updatePrefs({
      [service]: { ...current, enabled: false },
      ...(service === 'fast' ? { split: false } : {}),
    })
  }
  private keyChange(slot: Service, config: Provider | SearchConfig, key?: string, clear?: boolean) {
    const old = this.db.prefs()[slot]
    const scope = serviceScope(config)
    if (key && !clear) this.vault.save(slot, scope, key)
    else if (clear || scope !== serviceScope(old)) this.vault.clear(slot)
  }
  saveProvider({ slot, config, key, clear }: Input<'saveProvider'>) {
    validateProvider(config)
    if (config.enabled && !config.local && (clear || (!key && !this.key(slot, config))))
      throw new PublicError('请为当前云端地址填写密钥，或先关闭启用开关。')
    this.keyChange(slot, config, key, clear)
    this.configuration++
    this.db.updatePrefs({ [slot]: config, ...(slot === 'fast' && !config.enabled ? { split: false } : {}) })
    this.db.set('aiStatus', undefined)
  }
  saveSearch({ config, key, clear }: Input<'saveSearch'>) {
    validateSearch({ ...config, enabled: true })
    if (
      config.enabled &&
      ['brave', 'tavily'].includes(config.engine) &&
      (clear || (!key && !this.key('search', config)))
    )
      throw new PublicError('请先填写所选搜索服务的密钥。')
    this.keyChange('search', config, key, clear)
    this.db.updatePrefs({ search: config })
  }
  // All official ecnu-plus calls, including a reader opened mid-refresh, share two slots.
  private async sendPlus(url: string, options: Parameters<typeof request>[1], allowed: () => boolean) {
    if (this.plusActive >= 2) await new Promise<void>(resolve => this.plusQueue.push(resolve))
    else this.plusActive++
    try {
      if (!this.online || options?.signal?.aborted || !allowed()) throw new ProviderError('aborted')
      if (Date.now() < this.plusRetry) throw new ProviderError('rateLimit')
      const result = await this.send(url, options)
      if (result.status === 429 && !this.session.signal.aborted) {
        this.plusRetry = Math.max(this.plusRetry, modelRetryAt(result.headers['retry-after'], Date.now()))
        this.db.set('ecnuPlusRetry', this.plusRetry)
      }
      return result
    } finally {
      const next = this.plusQueue.shift()
      if (next) next()
      else this.plusActive--
    }
  }
  private model(
    slot: 'ai' | 'fast',
    signal?: AbortSignal,
    override?: Input<'testProvider'>,
    allowed?: () => boolean,
  ) {
    const cfg = override?.config ?? this.db.prefs()[slot]
    const key = override?.clear ? undefined : override?.key || this.key(slot, cfg)
    const revision = this.configuration
    const authorized = () => {
      if (
        !this.online ||
        this.session.signal.aborted ||
        signal?.aborted ||
        revision !== this.configuration ||
        (allowed && !allowed())
      )
        return false
      if (override) return true
      const current = this.db.prefs()[slot]
      return (
        current.enabled &&
        current.model === cfg.model &&
        current.local === cfg.local &&
        serviceScope(current) === serviceScope(cfg)
      )
    }
    return new ModelClient(
      cfg,
      key,
      (url, options) => {
        if (plus(cfg)) return this.sendPlus(url, options, authorized)
        if (!authorized()) throw new ProviderError('aborted')
        return this.send(url, options)
      },
      value => {
        if (!this.session.signal.aborted) this.db.addUsage(value)
      },
      signal ? AbortSignal.any([this.session.signal, signal]) : this.session.signal,
    )
  }
  private get fastSlot() {
    return this.db.prefs().split ? 'fast' : 'ai'
  }
  async testProvider(options: Input<'testProvider'>) {
    return this.model(options.slot, undefined, options).test()
  }
  async testSearch(options: Input<'testSearch'>) {
    const cfg = { ...options.config, enabled: true }
    const key = options.clear ? undefined : options.key || this.key('search', cfg)
    const items = await search(cfg, key, 'Node.js release', undefined, this.session.signal, {
      request: cfg.engine === 'bing' ? this.publicSend : this.send,
    })
    return items.length
      ? `连接正常，找到 ${items.length} 个可核对链接。`
      : '服务可以响应，本次没有符合时间及链接要求的结果。'
  }
  async parse(prompt: string): Promise<Output<'parse'>> {
    let message = '已按本地规则拆分，请确认关键词和范围。'
    let method: 'ai' | 'local' = 'local',
      result: Rule | undefined
    if (this.db.prefs()[this.fastSlot].enabled) {
      try {
        result = await this.model(this.fastSlot).parse(prompt)
        method = 'ai'
        message = '模型已解析，请核对规则后保存。'
      } catch (e) {
        message = `${safeModelError(e)} 已改用本地规则，可直接修改。`
      }
    }
    this.session.signal.throwIfAborted()
    const local = parseRule(prompt)
    const rule = editable(result ?? local)
    if (result) {
      // A Chinese request describes the reader's interest, not the article's language.
      if (local.languages.length) rule.languages = local.languages
      else if (!restrictsOriginalLanguage(prompt)) rule.languages = []
      if (local.include.length === 1 && aiField(local.include[0])) rule.include = local.include
    }
    const sources = this.db.sources()
    const names = prompt
      .match(/(?:来源|信源|sources?)\s*[:：]?\s*([^，。;；\n]+)/i)?.[1]
      ?.toLowerCase()
      .replace(/\s/g, '')
    if (names)
      rule.sourceIds = sources
        .filter(s => names.includes(s.name.toLowerCase().replace(/\s/g, '')))
        .map(s => s.id)
    return { rule, method, message }
  }
  async searchFor(source: Source, signal?: AbortSignal): Promise<SearchBatch> {
    const config = this.db.prefs().search
    validateSearch(config)
    const topic = this.db.topics().find(t => t.id === source.topicId && t.enabled)
    if (!topic) throw new SearchError('needsConfig', '关联的关注领域已暂停或移除。')
    const english = allowsLanguage(topic, 'en')
    const chinese = allowsLanguage(topic, 'zh')
    const bilingual = config.engine === 'bing' && english && chinese
    const ai = isBroadAI(topic) && !separateInterests(topic).length
    const local = (subject: string) =>
      [subject, topic.eventTypes[0], topic.regions[0]].filter(Boolean).join(' ').slice(0, 180)
    const englishAI = local('AI model releases research')
    let queries = [
      ai && (english || chinese)
        ? chinese
          ? local('大模型 人工智能 新进展')
          : englishAI
        : local(codingTopic(topic) ? 'AI 编程工具' : topic.include[0] || topic.name),
    ]
    if (this.db.prefs()[this.fastSlot].enabled) {
      try {
        const model = this.model(this.fastSlot, signal)
        queries = bilingual ? await model.queries(topic, true) : [await model.query(topic)]
      } catch (e) {
        this.session.signal.throwIfAborted()
        this.db.set('aiStatus', `${safeModelError(e)} 搜索使用本地关键词。`)
      }
    }
    const abort = signal ? AbortSignal.any([signal, this.session.signal]) : this.session.signal
    // Recheck authorization after each await. A topic can be suspended while an LLM is busy.
    const stillEnabled = () => {
      abort.throwIfAborted()
      if (
        !this.db.source(source.id)?.enabled ||
        JSON.stringify(this.db.prefs().search) !== JSON.stringify(config) ||
        JSON.stringify(this.db.topics().find(t => t.id === topic.id)) !== JSON.stringify(topic)
      )
        throw new SearchError('needsConfig', '搜索设置或主题已变更，请按新规则刷新。')
    }
    if (ai && bilingual && queries.length === 1)
      queries.push(/\p{Script=Han}/u.test(queries[0]) ? englishAI : local('大模型 人工智能 新进展'))
    const batches: FeedItem[][] = []
    let partial: SearchError | undefined
    const now = Date.now()
    for (const query of new Set(queries)) {
      stillEnabled()
      let batch: FeedItem[]
      try {
        batch = await search(config, this.key('search', config), query, source.site, abort, {
          request: config.engine === 'bing' ? this.publicSend : this.send,
        })
      } catch (error) {
        stillEnabled()
        if (!(error instanceof SearchError) || error.code === 'needsConfig') throw error
        partial = error
        if (error.code === 'limited' || error.code === 'denied') break
        continue
      }
      stillEnabled()
      batches.push(
        ai
          ? batch.filter(item => {
              const language = item.language || inferLanguage(item.title + ' ' + item.excerpt)
              const candidate = {
                ...item,
                language,
                sourceId: source.id,
                sourceName: source.name,
                kind: 'H',
                discoveredAt: now,
              }
              return evaluate(candidate, [topic], [], now).topicIds.length > 0
            })
          : batch,
      )
    }
    const items = mergeSearchBatches(batches)
    if (partial && !items.length) throw partial
    return { items, partial }
  }
  async translate(originId: string, signal?: AbortSignal): Promise<Story> {
    const pending = this.translations.get(originId)
    if (pending) {
      await pending
      return this.db.owner(originId)!
    }
    const source = this.db.origin(originId)
    if (!source) throw new PublicError('本机找不到对应的原文。')
    if (source.translation) return this.db.owner(originId)!
    if (!this.db.prefs().ai.enabled) throw new PublicError('请在模型服务中启用主要模型后翻译。')
    const job = this.model('ai', signal)
      .translate(source)
      .then(value => {
        this.session.signal.throwIfAborted()
        signal?.throwIfAborted()
        if (!this.db.saveTranslation(source, value))
          throw new PublicError('翻译期间报道已更新，请重新打开后再译。')
        this.db.set('aiStatus', `最近一篇译文使用 ${value.model}。`)
      })
      .catch(e => {
        if (!this.session.signal.aborted) this.db.set('aiStatus', safeModelError(e))
        throw e
      })
      .finally(() => this.translations.delete(originId))
    this.translations.set(originId, job)
    await job
    return this.db.owner(originId)!
  }
  translateDiscussion(id: string, discussion: Discussion, online: boolean) {
    return this.communityTranslator.translate(id, discussion, online)
  }
  async translatePending(
    ids: string[],
    progress: (label: string, done: number, total: number, translatedIds?: string[]) => void,
    signal: AbortSignal,
  ) {
    if (this.batchActive) return { translated: 0, failed: 0, message: '' }
    this.batchActive = true
    try {
      return await this.translateQueue(ids, progress, AbortSignal.any([this.session.signal, signal]))
    } finally {
      this.batchActive = false
    }
  }
  private async translateQueue(
    ids: string[],
    progress: (label: string, done: number, total: number, translatedIds?: string[]) => void,
    signal: AbortSignal,
  ) {
    let translated = 0,
      failed = 0
    const now = Date.now()
    const p = this.db.prefs()
    const revision = this.configuration
    const retry = this.db.get<number>('translationRetry') ?? 0
    if (!p.ai.enabled || !p.autoTranslate || retry > now)
      return { translated, failed, message: retry > now ? '翻译暂缓，保留原文。' : '' }
    const all = (await this.db.pendingTranslations(ids, 48, signal)).filter(o => !this.translations.has(o.id))
    signal.throwIfAborted()
    if (!all.length) return { translated, failed, message: '' }
    const pending: Origin[][] = []
    let size = 0
    for (const o of all) {
      const count = o.title.length + o.excerpt.length
      if (!pending.length || pending.at(-1)!.length >= 6 || size + count > 4800) {
        pending.push([])
        size = 0
      }
      pending.at(-1)!.push(o)
      size += count
    }
    let warning = '',
      stop = false,
      started = false
    const runBatch = async (batch: Origin[]) => {
      this.session.signal.throwIfAborted()
      signal.throwIfAborted()
      const prefs = this.db.prefs()
      if (
        revision !== this.configuration ||
        !prefs.autoTranslate ||
        !prefs.ai.enabled ||
        serviceScope(prefs.ai) !== serviceScope(p.ai) ||
        prefs.ai.model !== p.ai.model
      )
        return
      const items = batch.filter(
        o =>
          this.db.source(o.sourceId)?.enabled &&
          !this.translations.has(o.id) &&
          !this.db.origin(o.id)?.translation,
      )
      if (!items.length) return
      if (!started) {
        started = true
        progress('正在翻译外文', 0, all.length)
      }
      const request = this.model(
        'ai',
        signal,
        undefined,
        () => this.db.prefs().autoTranslate && items.every(o => this.db.source(o.sourceId)?.enabled),
      ).translateBatch(items)
      const work = request.then(results => {
        this.session.signal.throwIfAborted()
        signal.throwIfAborted()
        const saved = new Set<string>()
        this.db.transaction(() => {
          for (const result of results) {
            const origin = items.find(o => o.id === result.ref)
            if (origin && this.db.source(origin.sourceId)?.enabled && this.db.saveTranslation(origin, result))
              saved.add(origin.id)
          }
        })
        return saved
      })
      for (const o of items) {
        const joined = work.then(saved => {
          if (!saved.has(o.id)) throw new PublicError('此篇译文未通过校验，请稍后再试。')
        })
        // A manual request can join this in-flight batch without a second charge.
        void joined.catch(() => {})
        this.translations.set(o.id, joined)
      }
      try {
        const saved = await work
        translated += saved.size
        failed += items.length - saved.size
        if (saved.size) progress('正在翻译外文', translated + failed, all.length, [...saved])
        if (!saved.size && !stop) {
          // This response was valid JSON; rejected items must not starve the next batch.
          warning = '部分译文未通过校验，已保留原文。'
        }
      } catch (e) {
        this.session.signal.throwIfAborted()
        signal.throwIfAborted()
        failed += items.length
        if (!stop || (e instanceof ProviderError && e.code === 'rateLimit')) warning = safeModelError(e)
        stop = true
      } finally {
        for (const o of items) this.translations.delete(o.id)
      }
    }
    const width = plus(p.ai) ? 2 : 1
    for (let i = 0; i < pending.length && !stop; i += width) {
      const completed = await Promise.allSettled(pending.slice(i, i + width).map(runBatch))
      for (const job of completed) if (job.status === 'rejected') throw job.reason
    }
    const message = `已翻译 ${translated} 篇。${failed ? `${failed} 篇仍显示原文。` : ''}${warning}`
    if ((warning || failed) && revision === this.configuration && this.online && this.db.prefs().autoTranslate)
      this.db.set(
        'translationRetry',
        plus(p.ai) && this.plusRetry > Date.now() ? this.plusRetry : Date.now() + 15 * 60_000,
      )
    this.db.set('aiStatus', message)
    progress(translated ? '中文译文已保存' : '翻译未完成', translated + failed, all.length)
    return { translated, failed, message }
  }
  async analyze(id: string, signal?: AbortSignal): Promise<Story> {
    const pending = this.active.get(id)
    if (pending) return pending
    if (!this.db.prefs().ai.enabled) throw new PublicError('请先在模型服务中启用解读模型。')
    const story = this.db.story(id)
    if (!story) throw new PublicError('这条资讯已不在本机。')
    if (!story.origins.some(o => o.excerpt.trim().length >= 12))
      throw new PublicError('来源只提供了标题或很短的摘录，无法可靠解读。')
    const job = this.model('ai', signal)
      .digest({ ...story, title: story.origins[0].title }, this.db.topics())
      .then(digest => {
        this.session.signal.throwIfAborted()
        signal?.throwIfAborted()
        if (!this.db.saveDigest(story.id, story.revision, digest))
          throw new PublicError('报道已更新，请重新生成解读。')
        this.db.set('aiStatus', `最近一次解读使用 ${digest.model}。`)
        return this.db.story(story.id)!
      })
      .catch(e => {
        if (!this.session.signal.aborted) this.db.set('aiStatus', safeModelError(e))
        throw e
      })
      .finally(() => this.active.delete(id))
    this.active.set(id, job)
    return job
  }
  async curate(
    ids: string[],
    depth: number,
    progress: (label: string, done: number, total: number) => void,
    signal: AbortSignal,
  ) {
    if (this.curating) throw new PublicError('正在整理上一批报道。')
    if (!this.db.prefs()[this.fastSlot].enabled) throw new PublicError('请先在阅读偏好启用模型服务。')
    if (depth > 0 && !this.db.prefs().ai.enabled) throw new PublicError('请先启用主要模型，或选择只生成快讯。')
    const items = [...new Set(ids)]
      .slice(0, 20)
      .map(id => this.db.story(id))
      .filter((s): s is Story => Boolean(s && !s.excluded && !s.dismissedAt))
    if (!items.length) throw new PublicError('没有可供整理的报道。')
    const result: Collection = { added: 0, succeeded: 0, failed: 0, changed: ids, newIds: [] }
    return this.process(items, result, depth, progress, signal, true)
  }
  async enhance(
    result: Collection,
    progress: (label: string, done: number, total: number) => void,
    signal: AbortSignal,
  ) {
    const p = this.db.prefs()
    const fast = p[this.fastSlot]
    if (!fast.enabled || (p.analyzeLimit === 0 && !(p.ecnuQuick && plus(fast)))) return
    const now = Date.now()
    const candidates = this.db
      .candidates(now, now - 7 * 86400_000 + 1, now + 300_000, result.changed)
      .filter(s => !s.excluded && !s.dismissedAt && !s.digest)
      .sort((a, b) => b.score - a.score || b.time - a.time)
      .slice(0, Math.max(10, p.analyzeLimit))
      .slice(0, 16)
    if (!candidates.length) return
    return this.process(candidates, result, p.ai.enabled ? p.analyzeLimit : 0, progress, signal, false)
  }
  private async process(
    candidates: Story[],
    result: Collection,
    depth: number,
    progress: (label: string, done: number, total: number) => void,
    signal: AbortSignal,
    manual: boolean,
  ) {
    if (this.curating) throw new PublicError('正在整理上一批报道。')
    this.curating = true
    const slot = this.fastSlot
    const revision = this.configuration
    const authorized = () => revision === this.configuration && this.fastSlot === slot
    const parallel = !manual && plus(this.db.prefs()[slot]) && candidates.length > 1
    progress(parallel ? '并行筛选新闻' : '按关注领域筛选', 0, depth + 1)
    let count = 0
    try {
      const topics = this.db.topics()
      const pivot = Math.ceil(candidates.length / 2)
      const groups = parallel ? [candidates.slice(0, pivot), candidates.slice(pivot)] : [candidates]
      // Keep each model's IDs and duplicate suggestions scoped to its own batch.
      const settled = await Promise.allSettled(
        groups.map(group => this.model(slot, signal, undefined, authorized).screen(group, topics)),
      )
      signal.throwIfAborted()
      this.session.signal.throwIfAborted()
      const screening = settled.flatMap(batch => (batch.status === 'fulfilled' ? batch.value : []))
      const failure = settled.find(batch => batch.status === 'rejected')
      if (!screening.length && failure) throw failure.reason
      const merged = new Set<string>()
      let snippets = 0
      for (const item of screening) {
        const original = candidates.find(s => s.id === item.id)
        if (!original || !this.db.saveScreen(item.id, item, original.revision, topics)) continue
        if (item.snippet) snippets++
        if (
          item.duplicateOf &&
          (manual || result.newIds.includes(item.id)) &&
          this.db.mergeSuggested(item.id, item.duplicateOf)
        )
          merged.add(item.id)
      }
      result.added = Math.max(0, result.added - merged.size)
      result.newIds = result.newIds.filter(id => !merged.has(id))
      if (failure) throw failure.reason
      const picks = candidates
        .filter(s => !merged.has(s.id))
        .map(s => this.db.story(s.id)!)
        .filter(
          s =>
            (!topics.some(t => t.enabled) || s.topicIds.length) &&
            s.origins.some(o => o.excerpt.trim().length >= 12),
        )
        .sort((a, b) => b.score - a.score || b.time - a.time)
        .slice(0, depth)
      const width = !manual && plus(this.db.prefs().ai) ? 2 : 1
      for (let i = 0; i < picks.length; i += width) {
        signal.throwIfAborted()
        if (!authorized() || !this.online) throw new ProviderError('aborted')
        const remaining = manual ? picks.length : this.db.prefs().analyzeLimit
        if (i >= remaining) break
        const group = picks.slice(i, Math.min(i + width, remaining))
        progress(group.length > 1 ? '并行整理中文解读' : '整理中文解读', count + 1, picks.length + 1)
        const results = await Promise.allSettled(group.map(pick => this.analyze(pick.id, signal)))
        count += results.filter(job => job.status === 'fulfilled').length
        const rejected = results.find(job => job.status === 'rejected')
        if (rejected) throw rejected.reason
      }
      const status = `已筛选 ${screening.length} 件事，整理 ${snippets} 条快讯和 ${count} 篇解读。`
      this.db.set('aiStatus', status)
      return status
    } catch (e) {
      const message = `${safeModelError(e)} 已完成 ${count} 篇解读，其余保留来源摘录。`
      if (!this.session.signal.aborted) this.db.set('aiStatus', message)
      if (manual) throw new PublicError(message)
      return message
    } finally {
      this.curating = false
    }
  }
  async writeLead(brief: Brief, signal: AbortSignal) {
    const model = this.db.prefs().ai.model
    const lead = await this.model('ai', signal).brief(brief.entries)
    return { ...brief, lead: lead.text, refs: lead.ids, model }
  }
  /** Non-generative endpoint check, used by local provisioning and never by a timer. */
  async verifyECNU() {
    const ai = this.db.prefs().ai
    if (serviceScope(ai) !== ecnuBase || ai.model !== 'ecnu-plus' || ai.local) return false
    const key = this.key('ai', ai)
    if (!key) return false
    const response = await this.send(`${ecnuBase}/models`, {
      timeoutMs: 12000,
      maxBytes: 512 * 1024,
      maxRedirects: 0,
      headers: { authorization: `Bearer ${key}` },
      signal: this.session.signal,
    })
    if (response.status !== 200) return false
    const json = JSON.parse(response.text()) as { data?: Array<{ id: string }> }
    return Boolean(json.data?.some(m => m.id === ai.model))
  }
}
