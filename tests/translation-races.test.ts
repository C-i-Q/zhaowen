import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Library } from '../src/main/library.ts'
import { Scheduler } from '../src/main/scheduler.ts'
import type { Brief } from '../src/shared/types.ts'
import { Services } from '../src/main/services.ts'
import { Vault } from '../src/main/secrets.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const now = new Date(2027, 0, 2, 9).getTime()
const report = {
  externalId: 'tidal-trial',
  title: 'Tidal generator completes a trial',
  excerpt: 'Operators reported stable output. The first test lasted one hour.',
  url: 'https://example.org/tidal-trial',
  language: 'en',
  publishedAt: now - 60_000,
}
const translation = {
  title: '潮汐发电机完成试运行',
  excerpt: '运行人员报告产量稳定。首次试运行持续一小时。',
  model: 'test-translator',
  generatedAt: now + 2000,
}

class BacklogLibrary extends Library {
  seedChineseBacklog() {
    const item = {
      externalId: 'chinese-report',
      title: '设备运行情况通报',
      excerpt: '设备运行正常。',
      url: 'https://example.org/chinese-report',
      language: 'zh',
      publishedAt: now,
    }
    const id = this.ingest('ithome', [item], now).newIds[0]
    const seed = this.story(id, now)!.origins[0]
    const insertEvent = this.db.prepare('INSERT INTO events (id,title,time,updated) VALUES (?,?,?,?)')
    const insertOrigin = this.db.prepare(
      'INSERT INTO origins (id,event,source,external,canonical,data) VALUES (?,?,?,?,?,?)',
    )
    // Unrelated Chinese rows only fill the queue; bypass approximate clustering for these fixtures.
    this.transaction(() => {
      for (let i = 1; i < 2500; i++) {
        const eventId = `backlog-event-${i}`
        const id = `backlog-origin-${i}`
        const url = `${item.url}/${i}`
        insertEvent.run(eventId, item.title, now, now)
        const origin = { ...seed, id, externalId: id, canonical: url, url }
        insertOrigin.run(id, eventId, origin.sourceId, id, url, JSON.stringify(origin))
      }
    })
  }
}

test('旧外文仍能进入补译队列，即使前面有 2500 篇不需翻译的中文报道', async t => {
  const db = new BacklogLibrary(':memory:')
  t.after(() => db.close())
  const id = db.ingest('nasa', [report], report.publishedAt).newIds[0]
  const origin = db.story(id, now)!.origins[0]
  db.seedChineseBacklog()

  assert.deepEqual(
    (await db.pendingTranslations([])).map(item => item.id),
    [origin.id],
  )
})

test('筛查大量本地原稿时允许主进程中途处理停止指令，不等待扫描完成才取消', async t => {
  const db = new BacklogLibrary(':memory:')
  db.ingest('nasa', [report], report.publishedAt)
  db.seedChineseBacklog()
  const folder = mkdtempSync(join(tmpdir(), 'cw-yield-'))
  const ctrl = new AbortController()
  let requests = 0
  const service = new Services(
    db,
    new Vault(folder, {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.alloc(0),
      decryptString: () => '',
    }),
    async () => {
      requests++
      throw Error('不应发请求')
    },
  )
  t.after(() => {
    service.close()
    db.close()
    rmSync(folder, { recursive: true, force: true })
  })
  service.saveProvider({
    slot: 'ai',
    config: { model: 'test-only', baseUrl: 'http://127.0.0.1:11222/v1', local: true, enabled: true },
  })
  setImmediate(() => ctrl.abort())
  await assert.rejects(
    service.translatePending([], () => {}, ctrl.signal),
    { name: 'AbortError' },
  )
  assert.equal(requests, 0)
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => {
    resolve = done
  })
  return { promise, resolve }
}

async function writeBriefWithWaitingLead(db: Library, duringLead: (draft: Brief) => void) {
  db.updatePrefs({ ai: { ...db.prefs().ai, enabled: true } })
  const started = deferred<Brief>()
  const release = deferred<void>()
  const scheduler = new Scheduler(db, {
    collect: async () => assert.fail('手动生成简报不应抓取来源'),
    notify: () => false,
    writeLead: async draft => {
      started.resolve(draft)
      await release.promise
      return { ...draft, model: 'test-lead', lead: '本期导语。' }
    },
  })
  const writing = scheduler.makeBrief('morning', now)
  try {
    duringLead(await Promise.race([started.promise, writing.then(() => assert.fail('简报没有等待导语'))]))
  } finally {
    release.resolve()
    await writing
  }
  const brief = await writing
  assert.ok(brief)
  return db.brief(brief.id)!
}

for (const existing of [false, true]) {
  test(`等待导语期间到达的同版本译文保留在${existing ? '重新生成' : '首次生成'}的简报中`, async t => {
    const db = new Library(':memory:')
    t.after(() => db.close())
    const id = db.ingest('nasa', [report], report.publishedAt).newIds[0]
    const origin = db.story(id, now)!.origins[0]
    if (existing) {
      const scheduler = new Scheduler(db, {
        collect: async () => assert.fail('手动生成简报不应抓取来源'),
        notify: () => false,
      })
      assert.ok(await scheduler.makeBrief('morning', now - 1000))
    }

    const brief = await writeBriefWithWaitingLead(db, draft => {
      assert.equal(draft.entries[0].title, report.title)
      assert.ok(db.saveTranslation(origin, { ...translation, ref: origin.id }))
      if (existing) assert.equal(db.brief(draft.id)?.entries[0].title, translation.title)
    })

    const entry = brief.entries[0]
    assert.equal(entry.id, id)
    assert.equal(entry.title, translation.title)
    assert.equal(entry.summary, '运行人员报告产量稳定。')
    assert.equal(entry.model, translation.model)
    assert.equal(entry.translated, true)
    assert.equal(brief.lead, '本期导语。')
  })
}

test('等待导语期间原摘录修订，旧简报不使用新修订的译文', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const id = db.ingest('nasa', [report], report.publishedAt).newIds[0]
  const original = db.story(id, now)!.origins[0]

  const brief = await writeBriefWithWaitingLead(db, () => {
    // Keep both the title and visible summary identical; only the full excerpt reveals the edit.
    const excerpt = 'Operators reported stable output. The second test lasted two hours.'
    db.ingest('nasa', [{ ...report, excerpt }], now + 1000)
    const revised = db.story(id, now)!.origins[0]
    assert.equal(revised.id, original.id)
    assert.equal(revised.excerpt, excerpt)
    assert.ok(
      db.saveTranslation(revised, {
        ...translation,
        ref: revised.id,
        excerpt: '运行人员报告产量稳定。第二次试运行持续两小时。',
      }),
    )
    assert.equal(db.story(id, now)?.title, translation.title)
  })

  const entry = brief.entries[0]
  assert.equal(entry.title, report.title)
  assert.equal(entry.summary, 'Operators reported stable output.')
  assert.equal(entry.translated, false)
})
