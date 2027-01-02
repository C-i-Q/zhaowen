import { createHash, randomUUID } from 'node:crypto'
import type { Discussion } from '../shared/types.ts'
import type { Output } from '../shared/contract.ts'
import { isForeign, inferLanguage } from '../shared/language.ts'
import type { Library } from './library.ts'
import { ProviderError, type ModelClient, type TranslationInput } from './providers.ts'
import { activeDiscussionOrigin } from './discussion.ts'

type Result = Output<'translateDiscussion'>
const cacheKey = (text: string) => `discussion-zh:${createHash('sha256').update(text).digest('base64url')}`

/** Only the public text from the main-process snapshot is eligible for translation. */
export class DiscussionTranslator {
  private db: Library
  private signal: AbortSignal
  private model: (allowed: () => boolean) => Pick<ModelClient, 'translateBatch'>
  private pending = new Map<string, { key: string; work: Promise<Result> }>()
  constructor(
    db: Library,
    signal: AbortSignal,
    model: (allowed: () => boolean) => Pick<ModelClient, 'translateBatch'>,
  ) {
    this.db = db
    this.signal = signal
    this.model = model
  }
  async translate(id: string, data: Discussion, online: boolean): Promise<Result> {
    const origin = this.db.origin(id)
    if (!origin || !['D', 'E'].includes(origin.kind)) return { translations: [] }
    const texts = [
      ...new Set([...(data.post ? [data.post.text] : []), ...data.comments.slice(0, 10).map(c => c.text)]),
    ]
    const read = (): Result => ({
      translations: texts.flatMap(original => {
        const text = this.db.get<string>(cacheKey(original))
        return text ? [{ original, text }] : []
      }),
    })
    const active = activeDiscussionOrigin(this.db, origin)
    if (!active) return read()
    const prefs = this.db.prefs()
    const allowed = () => {
      this.signal.throwIfAborted()
      const p = this.db.prefs()
      return (
        online &&
        p.autoTranslate &&
        p.ai.enabled &&
        !!this.db.source(active.sourceId)?.enabled &&
        p.ai.baseUrl === prefs.ai.baseUrl &&
        p.ai.model === prefs.ai.model
      )
    }
    if (!allowed()) return read()
    const key = cacheKey(JSON.stringify([id, ...texts]))
    const existing = this.pending.get(id)
    if (existing) {
      if (existing.key === key) return existing.work
      // A refreshed snapshot can contain both old replies and a few new ones.
      // Wait for the first batch to populate the cache, then translate only the delta.
      await existing.work
      if (!allowed()) return read()
      return this.translate(id, data, online)
    }
    const run = async () => {
      const originals = new Map<string, string>()
      const batches: TranslationInput[][] = []
      let size = 0
      for (const original of texts) {
        if (active.id !== origin.id && original === data.post?.text) continue
        if (this.db.get<string>(cacheKey(original))) continue
        const excerpt = original.replace(/(?:https?:\/\/|www\.|pic\.twitter\.com\/)\S+/gi, ' ').trim()
        if (!isForeign({ title: '', excerpt })) continue
        const input = {
          id: randomUUID(),
          title: original === data.post?.text ? '社区原帖' : '社区评论',
          excerpt,
          language: inferLanguage(excerpt),
        }
        if (!batches.length || batches.at(-1)!.length >= 6 || size + excerpt.length > 4700) {
          batches.push([])
          size = 0
        }
        batches.at(-1)!.push(input)
        size += excerpt.length
        originals.set(input.id, original)
      }
      let translated = 0
      for (const batch of batches) {
        if (!allowed()) break
        if ((this.db.get<number>('discussionTranslationRetry') ?? 0) > Date.now())
          return { ...read(), message: '模型暂时限流，保留未翻译的原文。' }
        try {
          const results = await this.model(allowed).translateBatch(batch)
          if (!allowed()) break
          this.db.transaction(() => {
            for (const row of results) {
              const original = originals.get(row.ref)
              if (!original || !/[\p{Script=Han}]/u.test(row.excerpt)) continue
              this.db.set(cacheKey(original), row.excerpt)
              translated++
            }
          })
        } catch (error) {
          this.signal.throwIfAborted()
          if (error instanceof ProviderError && error.code === 'rateLimit')
            this.db.set('discussionTranslationRetry', Date.now() + 15 * 60_000)
          return { ...read(), message: '讨论翻译暂时不可用，已保留原文。' }
        }
      }
      return translated === originals.size ? read() : { ...read(), message: '部分内容未能翻译，已保留原文。' }
    }
    const work = run().finally(() => this.pending.delete(id))
    this.pending.set(id, { key, work })
    return work
  }
}
