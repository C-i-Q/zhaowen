import type {
  Brief,
  Notice,
  Preferences,
  Runtime,
  Source,
  Story,
  SyncReason,
  SyncReport,
  Topic,
} from '../shared/types.ts'
import { buildBrief, clock, localDay } from '../shared/edition.ts'
import { isEcnuPlus } from '../shared/types.ts'
import type { Collection } from './sync.ts'
import type { Library } from './library.ts'

type Slot = Brief['slot']
type Progress = (label: string, done: number, total: number, translatedIds?: string[]) => void
type Hooks = {
  time?: () => number
  modelRevision?: () => number
  connectivity?: (online: boolean) => void
  collect: (sources: Source[], now: number, progress: Progress, signal: AbortSignal) => Promise<Collection>
  notify: (notice: Notice) => boolean
  progress?: (runtime: Runtime) => void
  enhance?: (result: Collection, progress: Progress, signal: AbortSignal) => Promise<string | undefined>
  translate?: (
    ids: string[],
    progress: Progress,
    signal: AbortSignal,
  ) => Promise<{ translated: number; failed: number; message: string }>
  writeLead?: (issue: Brief, signal: AbortSignal) => Promise<Brief>
}
const day = 86_400_000
function timeToday(time: number, hhmm: string) {
  const [hour, minute] = hhmm.split(':').map(Number)
  return new Date(time).setHours(hour, minute, 0, 0)
}
export function quiet(now: number, p: Preferences) {
  const time = clock(now),
    start = p.quietStart,
    end = p.quietEnd
  return start <= end ? time >= start && time < end : time >= start || time < end
}
export function dueSlots(now: number, p: Preferences): Slot[] {
  const due: Slot[] = []
  if (clock(now) >= p.morning) due.push('morning')
  if (p.eveningEnabled && clock(now) >= p.evening) due.push('evening')
  return due
}
export function isDue(s: Source, topics: Topic[], p: Preferences, now: number, reason: SyncReason) {
  if (reason === 'translation' || !s.enabled || (s.retryAt && s.retryAt > now)) return false
  const linked = s.topicId ? topics.find(t => t.id === s.topicId) : undefined
  if (s.topicId && !linked?.enabled) return false
  if (reason === 'manual' || reason === 'source') return true
  if (!p.autoRefresh) return false
  if (!s.lastAttempt || (reason === 'online' && s.status === 'offline')) return true
  const users = topics.filter(t => t.enabled && (!t.sourceIds.length || t.sourceIds.includes(s.id)))
  const interval =
    linked?.intervalMinutes ??
    (users.length ? Math.min(...users.map(t => t.intervalMinutes)) : p.intervalMinutes)
  const retry = s.status === 'failed' || s.status === 'offline' ? Math.min(15, interval) : interval
  return now < s.lastAttempt - 60_000 || now - s.lastAttempt >= retry * 60_000
}

function notifyWorthy(s: Story, now: number) {
  return (
    !s.excluded &&
    !s.dismissedAt &&
    !s.uncertain &&
    !s.conflicting &&
    s.origins.some(
      o =>
        o.publishedAt &&
        o.publishedAt <= now + 60_000 &&
        now - o.publishedAt < day &&
        !['D', 'E', 'H'].includes(o.kind),
    )
  )
}

/** A single in-flight refresh owns network, analysis and delivery; power and timer events join it. */
export class Scheduler {
  private db: Library
  private hooks: Hooks
  private current?: Promise<SyncReport | undefined>
  private planned = new Set<string>()
  private remainder = new Set<string>()
  private translationRequested = false
  private translating = false
  private translationInterrupted = false
  private controller?: AbortController
  private stopped = false
  private issues = new Map<string, Promise<Brief | undefined>>()
  private emptyIssues = new Map<Slot, { id: string; version: string; checked: number; next: number }>()
  runtime: Runtime
  constructor(db: Library, hooks: Hooks) {
    this.db = db
    this.hooks = hooks
    this.runtime = {
      busy: false,
      label: '',
      done: 0,
      total: 0,
      offline: false,
      report: db.get('report'),
      lastSuccess: db.get('lastSuccess'),
    }
  }
  private publish(values: Partial<Runtime>, change?: Pick<Runtime, 'translatedIds' | 'collected'>) {
    this.runtime = { ...this.runtime, ...values }
    if (!this.stopped) this.hooks.progress?.(change ? { ...this.runtime, ...change } : this.runtime)
  }
  setOnline(online: boolean) {
    const wasOffline = this.runtime.offline
    if (online === !wasOffline) return
    if (!online && this.translating) this.translationInterrupted = true
    this.hooks.connectivity?.(online)
    this.publish({ offline: !online })
    if (online && wasOffline) void this.run('online')
  }
  cancel() {
    this.controller?.abort()
  }
  stop() {
    this.stopped = true
    this.cancel()
  }
  run(
    reason: SyncReason,
    now = this.hooks.time?.() ?? Date.now(),
    sourceId?: string,
  ): Promise<SyncReport | undefined> {
    if (this.stopped) return Promise.resolve(undefined)
    if (this.current) {
      if (reason === 'translation') this.translationRequested = true
      if (reason === 'manual' || reason === 'online' || reason === 'resume' || sourceId) {
        const prefs = this.db.prefs(),
          topics = this.db.topics()
        for (const s of this.db.sources()) {
          if (
            !this.planned.has(s.id) &&
            (!sourceId || s.id === sourceId) &&
            isDue(s, topics, prefs, now, reason)
          )
            this.remainder.add(s.id)
        }
      }
      return this.current
    }
    this.planned.clear()
    this.remainder.clear()
    this.translationRequested = false
    const controller = (this.controller = new AbortController())
    this.current = this.drain(reason, now, controller.signal, sourceId)
      .catch(() => {
        if (this.stopped) return undefined
        const report: SyncReport = {
          reason,
          startedAt: now,
          finishedAt: Date.now(),
          succeeded: 0,
          failed: 1,
          added: 0,
          message: controller.signal.aborted
            ? '刷新已停止，保留已保存的结果。'
            : '本次整理未完成，已保留原有内容。',
        }
        this.publish({ report })
        return report
      })
      .finally(() => {
        this.current = undefined
        this.controller = undefined
        if (this.runtime.busy) this.publish({ busy: false, label: '', done: 0, total: 0 })
      })
    return this.current
  }
  private async drain(reason: SyncReason, now: number, signal: AbortSignal, sourceId?: string) {
    let report = await this.execute(reason, now, signal, sourceId ? new Set([sourceId]) : undefined)
    while ((this.remainder.size || this.translationRequested) && !signal.aborted) {
      if (!this.remainder.size) {
        this.translationRequested = false
        await this.execute('translation', this.hooks.time?.() ?? now, signal)
        continue
      }
      const scope = new Set(this.remainder)
      this.remainder.clear()
      const next = await this.execute('manual', this.hooks.time?.() ?? now, signal, scope)
      if (!next) continue
      if (!report) {
        report = next
        continue
      }
      const added = report.added + next.added,
        failed = report.failed + next.failed
      report = {
        ...next,
        startedAt: report.startedAt,
        added,
        failed,
        succeeded: report.succeeded + next.succeeded,
        message: `合并刷新：新增 ${added} 件事${failed ? `，${failed} 个来源未能更新` : ''}。`,
      }
      this.db.set('report', report)
      this.publish({ report })
    }
    return report
  }
  private async execute(reason: SyncReason, now: number, signal: AbortSignal, scope?: Set<string>) {
    const prefs = this.db.prefs(),
      topics = this.db.topics()
    const revision = this.hooks.modelRevision?.()
    const sameService = () => {
      if (signal.aborted || this.stopped || revision !== this.hooks.modelRevision?.()) return false
      const current = this.db.prefs()
      return (
        current.split === prefs.split &&
        JSON.stringify(current.ai) === JSON.stringify(prefs.ai) &&
        (!current.split || JSON.stringify(current.fast) === JSON.stringify(prefs.fast))
      )
    }
    const enabled = this.db.sources().filter(s => s.enabled && (!scope || scope.has(s.id)))
    const sources = enabled.filter(s => isDue(s, topics, prefs, now, reason))
    if (!this.runtime.offline) for (const s of sources) this.planned.add(s.id)
    const manual = reason === 'manual' || reason === 'source'
    const missing =
      reason === 'translation'
        ? []
        : dueSlots(now, prefs).filter(slot => {
            const id = `${localDay(now)}-${slot}`
            if (this.db.brief(id)) return false
            const empty = this.emptyIssues.get(slot)
            // Recheck after collection and on explicit refresh. A quiet minute with no
            // changes cannot create new material until the next scheduled publication.
            return (
              reason !== 'timer' ||
              (sources.length > 0 && !this.runtime.offline) ||
              !empty ||
              empty.id !== id ||
              now < empty.checked ||
              now >= empty.next ||
              empty.version !== this.db.changeToken()
            )
          })
    const retryAt = this.db.get<number>('translationRetry') ?? 0
    const resumeTranslation = this.translationInterrupted && now >= retryAt
    const translate =
      !!this.hooks.translate &&
      prefs.ai.enabled &&
      prefs.autoTranslate &&
      !this.runtime.offline &&
      (resumeTranslation ||
        sources.length > 0 ||
        manual ||
        ['startup', 'online', 'resume', 'translation'].includes(reason))
    if (!sources.length && !manual && !missing.length && !translate) return
    const progress: Progress = (label, done, total, translatedIds) =>
      this.publish({ busy: true, label, done, total }, translatedIds?.length ? { translatedIds } : undefined)
    const offline = this.runtime.offline
    let result: Collection = { succeeded: 0, failed: 0, added: 0, changed: [], newIds: [] }
    let aiMessage: string | undefined
    if (sources.length && !offline) {
      progress('正在更新', 0, sources.length)
      result = await this.hooks.collect(sources, now, progress, signal)
      if (result.changed.length || result.metadataChanged) this.publish({}, { collected: true })
      signal.throwIfAborted()
    }
    const enhance = async () => {
      if (
        !sources.length ||
        offline ||
        this.runtime.offline ||
        !result.changed.length ||
        !this.hooks.enhance ||
        !sameService() ||
        !(prefs.ai.enabled || (prefs.split && prefs.fast.enabled))
      )
        return
      try {
        return await this.hooks.enhance(result, progress, signal)
      } catch {
        return '模型暂时不可用，已保留来源摘录。'
      }
    }
    // Submit the news batches first. The shared model queue can start a translation
    // as soon as either batch finishes. A brief still waits for all saved results.
    const concurrent = isEcnuPlus(prefs.split ? prefs.fast : prefs.ai) && isEcnuPlus(prefs.ai)
    const news = concurrent ? enhance() : undefined
    if (translate && this.hooks.translate && !this.runtime.offline && sameService()) {
      this.translationRequested = false
      this.translating = true
      if (resumeTranslation) this.translationInterrupted = false
      try {
        const batch = await this.hooks.translate(result.changed, progress, signal)
        if (!batch.failed && now >= retryAt) this.translationInterrupted = false
        aiMessage = batch.message || undefined
      } catch {
        aiMessage = '翻译未完成，原文已保留。'
      } finally {
        this.translating = false
        if (signal.aborted) this.translationInterrupted = false
      }
    }
    if (reason === 'translation') return
    if (sources.length && !offline) {
      const summary = await (news ?? (signal.aborted ? undefined : enhance()))
      aiMessage = [summary, aiMessage].filter(Boolean).join(' ') || undefined
      if (!this.stopped && summary && aiMessage) this.db.set('aiStatus', aiMessage)
      if (!this.stopped) this.deliverUpdates(result, this.hooks.time?.() ?? now)
      signal.throwIfAborted()
    }
    if (!this.stopped && !sources.length) this.deliverUpdates(result, this.hooks.time?.() ?? now)
    for (const slot of missing) {
      signal.throwIfAborted()
      await this.makeBrief(slot, now, false, signal, sameService())
    }
    signal.throwIfAborted()
    if (!manual && (!sources.length || offline)) return
    const lastSuccess =
      Math.max(0, ...this.db.sources().map(s => s.lastSuccess ?? 0)) || this.runtime.lastSuccess
    const message = offline
      ? '当前离线，仍可阅读本机内容。'
      : !enabled.length
        ? '还没有启用的来源。'
        : !sources.length
          ? '暂时没有可更新的来源，请检查限流或主题状态。'
          : result.failed && !result.succeeded
            ? '本次来源均未更新，请查看来源状态。'
            : result.failed
              ? `新增 ${result.added} 件事，${result.failed} 个来源未能更新。`
              : result.added
                ? `新增 ${result.added} 件事`
                : result.changed.length
                  ? `更新了 ${result.changed.length} 件事`
                  : '没有发现新消息'
    const report: SyncReport = {
      reason,
      startedAt: now,
      finishedAt: Date.now(),
      added: result.added,
      succeeded: result.succeeded,
      failed: offline ? sources.length : result.failed,
      message,
      aiMessage,
    }
    this.db.set('report', report)
    this.db.set('lastSuccess', lastSuccess)
    this.publish({ report, lastSuccess })
    return report
  }
  private send(n: Omit<Notice, 'delivery' | 'read'>, allow = true) {
    if (this.db.notice(n.id)) return
    const p = this.db.prefs()
    const deliveryTime = this.hooks.time?.() ?? n.time
    const notice: Notice = {
      ...n,
      time: deliveryTime,
      read: false,
      delivery: !allow || !p.notifications ? 'inbox' : quiet(deliveryTime, p) ? 'quiet' : 'failed',
    }
    this.db.saveNotice(notice)
    if (notice.delivery === 'failed') {
      try {
        if (this.hooks.notify(notice)) notice.delivery = 'sent'
      } catch {
        /* keep an in-app copy */
      }
      this.db.saveNotice(notice)
    }
  }
  private deliverUpdates(result: Collection, now: number) {
    const important = this.db.prefs().important
    const progresses = new Set<string>()
    for (const s of this.db.stories({ mode: 'tracked', limit: 500 }, now)) {
      for (const update of s.progress) {
        if (update.time < (s.trackedAt ?? 0) || now - update.time >= day || update.time > now + 60_000) continue
        const id = `progress:${s.id}:${update.changeId}`
        progresses.add(update.storyId)
        if (this.db.notice(id)) continue
        const target = update.storyId === s.id ? s : this.db.story(update.storyId, now)
        if (!target || target.dismissedAt || target.excluded || target.uncertain || target.conflicting) continue
        this.send(
          { id, storyId: s.id, time: now, title: '追踪的事件有进展', message: update.title },
          notifyWorthy(target, now),
        )
      }
    }
    if (!important) return
    const candidates = this.db
      .candidates(now, now - 3 * 3600_000, now + 60_000, result.newIds)
      .filter(
        s =>
          !progresses.has(s.id) &&
          s.score >= 85 &&
          s.topicIds.length &&
          notifyWorthy(s, now) &&
          now - s.time < 3 * 3600_000,
      )
    for (const s of candidates.sort((a, b) => b.score - a.score).slice(0, 3)) {
      this.send({ id: `news:${s.id}`, time: now, storyId: s.id, title: '关注领域有重要更新', message: s.title })
    }
  }
  makeBrief(
    slot: Slot,
    now = Date.now(),
    manual = true,
    signal = new AbortController().signal,
    allowModel = true,
  ): Promise<Brief | undefined> {
    const id = `${localDay(now)}-${slot}`
    const pending = this.issues.get(id)
    if (pending) return pending
    const task = this.issue(id, slot, now, manual, signal, allowModel).finally(() => this.issues.delete(id))
    this.issues.set(id, task)
    return task
  }
  private async issue(
    id: string,
    slot: Slot,
    now: number,
    manual: boolean,
    signal: AbortSignal,
    allowModel: boolean,
  ) {
    const previous = this.db.brief(id)
    if (previous && !manual) return previous
    const prefs = this.db.prefs()
    const morning = timeToday(now, prefs.morning)
    const split = prefs.eveningEnabled && now >= timeToday(now, prefs.evening)
    const until = slot === 'morning' && split && !manual ? morning : now
    const since = slot === 'evening' && now > morning ? morning : until - day
    const covered = new Set(
      slot === 'evening' ? this.db.brief(`${localDay(now)}-morning`)?.entries.map(e => e.id) : [],
    )
    const candidates = this.db
      .candidates(now, since, until)
      .filter(
        s => !covered.has(s.id) && (slot === 'morning' && split && !manual ? s.time < morning : s.time <= now),
      )
    let issue = buildBrief(candidates, now, slot, since)
    if (!issue) {
      if (!manual)
        this.emptyIssues.set(slot, {
          id,
          version: this.db.changeToken(),
          checked: now,
          next: Math.min(
            this.db.nextPublication(now),
            slot === 'morning' && prefs.eveningEnabled && !split ? timeToday(now, prefs.evening) : Infinity,
          ),
        })
      return previous
    }
    this.emptyIssues.delete(slot)
    if (
      allowModel &&
      !this.runtime.offline &&
      this.hooks.writeLead &&
      prefs.ai.enabled &&
      (manual || prefs.analyzeLimit > 0)
    ) {
      try {
        issue = await this.hooks.writeLead(issue, signal)
      } catch {
        /* a locally assembled issue has no model attribution */
      }
    }
    if (this.stopped || signal.aborted) return
    this.db.saveDraft(issue, candidates)
    if (!manual)
      this.send({
        id: `brief:${id}`,
        briefId: id,
        time: now,
        title: slot === 'morning' ? '晨间简报已备好' : '晚间简报已备好',
        message: issue.lead,
      })
    this.publish({})
    return issue
  }
}
