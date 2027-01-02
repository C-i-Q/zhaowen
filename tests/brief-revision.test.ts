import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Library } from '../src/main/library.ts'
import type { HttpResult } from '../src/main/network.ts'
import { Scheduler } from '../src/main/scheduler.ts'
import { Collector } from '../src/main/sync.ts'

const refreshAt = new Date(2027, 0, 2, 9).getTime()
const manualBriefAt = refreshAt + 1000
const publishedAt = refreshAt - 60_000
const title = 'Tidal generator completes a trial'
const summary = 'Operators reported stable output.'
const originalExcerpt = `${summary} The test lasted one hour.`
const revisedExcerpt = `${summary} The test lasted two hours.`
const translatedTitle = '潮汐发电机完成试运行'
const translatedSummary = '运行人员报告发电稳定。'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => {
    resolve = done
  })
  return { promise, resolve }
}

function rss(url: string, excerpt: string): HttpResult {
  const text = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Tidal test notes</title><link>https://example.org/</link>
  <description>Notes from the generator trials</description><language>en</language>
  <item>
    <guid isPermaLink="false">tidal-trial</guid><link>https://example.org/tidal-trial</link>
    <title>${title}</title><description>${excerpt}</description>
    <pubDate>${new Date(publishedAt).toUTCString()}</pubDate>
  </item>
</channel></rss>`
  return { url, status: 200, headers: {}, bytes: Buffer.from(text), text: () => text }
}

for (const [name, revised] of [
  ['刷新返回未修订原稿时，自动补译会更新等待期间手动生成的简报', false],
  ['刷新返回仅修订第二句的原稿时，自动补译保留等待期间生成的旧版简报', true],
] as const) {
  test(name, async t => {
    const db = new Library(':memory:')
    t.after(() => db.close())
    const source = db.addSource({ kind: 'G', name: 'Tidal test notes', url: 'https://example.org/trials.rss' })
    db.updatePrefs({ ai: { ...db.prefs().ai, enabled: true }, autoTranslate: true })
    const requestStarted = deferred<void>()
    const reply = deferred<void>()
    let holdResponse = false
    const latestExcerpt = revised ? revisedExcerpt : originalExcerpt
    const collector = new Collector(db, async url => {
      if (!holdResponse) return rss(url, originalExcerpt)
      requestStarted.resolve()
      await reply.promise
      return rss(url, latestExcerpt)
    })

    const seeded = await collector.run([source], publishedAt)
    assert.equal(seeded.added, 1)
    const [id] = seeded.newIds
    const original = db.story(id, refreshAt)?.origins[0]
    assert.ok(original)
    const translation = {
      ref: original.id,
      title: translatedTitle,
      excerpt: translatedSummary + (revised ? '试运行持续两小时。' : '试运行持续一小时。'),
      model: 'test-translator',
      generatedAt: manualBriefAt + 1000,
    }
    const scheduler = new Scheduler(db, {
      collect: (sources, now, progress, signal) => collector.run(sources, now, progress, signal),
      notify: () => false,
      translate: async ids => {
        const pending = await db.pendingTranslations(ids)
        const translated = pending.filter(origin => db.saveTranslation(origin, translation)).length
        return { translated, failed: pending.length - translated, message: '' }
      },
    })

    holdResponse = true
    const refreshing = scheduler.run('source', refreshAt, source.id)
    try {
      await Promise.race([requestStarted.promise, refreshing.then(() => assert.fail('刷新没有等待 RSS 响应'))])
      const brief = await scheduler.makeBrief('morning', manualBriefAt)
      assert.ok(brief)
      const before = db.brief(brief.id)
      assert.ok(before)
      assert.equal(before.createdAt, manualBriefAt)
      assert.deepEqual(
        before.entries.map(entry => [entry.id, entry.title, entry.summary, entry.translated]),
        [[id, title, summary, false]],
      )

      reply.resolve()
      const report = await refreshing
      assert.equal(report?.succeeded, 1)
      assert.equal(report?.added, 0)
      const current = db.story(id, manualBriefAt)
      assert.ok(current)
      assert.equal(current.updatedAt, revised ? refreshAt : publishedAt)
      assert.equal(current.origins[0].id, original.id)
      assert.equal(current.origins[0].excerpt, latestExcerpt)
      assert.deepEqual(current.origins[0].translation, translation)

      const after = db.brief(brief.id)
      assert.ok(after)
      if (revised) {
        assert.deepEqual(after, before)
      } else {
        assert.equal(after.createdAt, manualBriefAt)
        assert.deepEqual(
          after.entries.map(entry => [entry.id, entry.title, entry.summary, entry.translated]),
          [[id, translatedTitle, translatedSummary, true]],
        )
      }
    } finally {
      reply.resolve()
      await refreshing
    }
  })
}
