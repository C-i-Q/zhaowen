import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Library } from '../src/main/library.ts'
import { Services } from '../src/main/services.ts'
import { Vault } from '../src/main/secrets.ts'
import { ModelClient } from '../src/main/providers.ts'
import { defaultProvider } from '../src/shared/types.ts'
import { validateInput, validateOutput } from '../src/shared/contract.ts'
import type { HttpResult, RequestOptions } from '../src/main/network.ts'

const sample = {
  externalId: 'translation-id',
  title: 'An atlas of the southern summer sky',
  url: 'https://science.example.org/test',
  language: 'en',
  excerpt:
    'The image shows southern summer constellations. ' + 'The survey was published in two parts. '.repeat(22),
  publishedAt: Date.now(),
}
const cn = {
  title: '南半球夏季星空图集',
  excerpt: '图片展示了南半球夏季的星座。' + '此次巡天的研究结果分两部分发表。'.repeat(22),
}
const memory = {
  isEncryptionAvailable: () => false,
  encryptString: () => Buffer.alloc(0),
  decryptString: () => '',
}
function response(url: string, output: unknown): HttpResult {
  const text = JSON.stringify({
    choices: [{ message: { role: 'assistant', content: JSON.stringify(output) }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 29, completion_tokens: 30 },
  })
  return { status: 200, url, headers: {}, text: () => text, bytes: Buffer.from(text) }
}

test('手动翻译仅发送一篇已收录的标题、全文摘录和语言，不发送链接和关注记录；缓存可在重启后离线检索', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'cw-translate-'))
  const path = join(folder, 'test.sqlite')
  let db = new Library(path)
  t.after(() => {
    db.close()
    rmSync(folder, { recursive: true, force: true })
  })
  const id = db.ingest('nasa', [sample]).newIds[0]
  const original = db.story(id)!.origins[0]
  const calls: RequestOptions[] = []
  const svc = new Services(db, new Vault(folder, memory), async (url, opts) => {
    calls.push(opts!)
    return response(url, { ...cn, ref: original.id })
  })
  assert.equal(typeof svc.translate, 'function', '尚无逐篇翻译')
  await assert.rejects(() => svc.translate(original.id), /启用/)
  assert.equal(calls.length, 0)
  svc.saveProvider({ slot: 'ai', config: { ...defaultProvider, enabled: true }, key: randomUUID() })
  db.act(id, 'save', true)
  db.putTopic({
    name: '图集',
    include: ['星空图集'],
    exclude: [],
    languages: ['en'],
    sourceIds: [],
    prompt: '个人关注描述',
    regions: [],
    eventTypes: [],
    enabled: true,
    intervalMinutes: 60,
  })
  const [story] = await Promise.all([svc.translate(original.id), svc.translate(original.id)])
  assert.equal(calls.length, 1)
  const payload = JSON.parse(calls[0].body!)
  assert.deepEqual(JSON.parse(payload.messages[1].content), {
    id: original.id,
    title: sample.title,
    excerpt: sample.excerpt.trim(),
    language: 'en',
  })
  assert.doesNotMatch(calls[0].body!, /science\.example|个人关注描述|savedAt|trackedAt|sourceName/)
  assert.equal(story.origins[0].title, sample.title)
  assert.equal(story.origins[0].excerpt, sample.excerpt.trim())
  assert.equal(story.origins[0].translation?.excerpt, cn.excerpt)
  assert.equal(story.origins[0].translation?.ref, original.id)
  assert.equal(story.title, cn.title)
  assert.equal(story.topicIds.length, 1)
  assert.equal(validateOutput('translate', story).origins[0].translation?.model, 'ecnu-plus')
  assert.equal(validateInput('translate', original.id), original.id)
  assert.throws(() => validateInput('translate', 'https://example.org'))
  svc.close()
  db.close()
  db = new Library(path)
  db.updatePrefs({ ai: { ...defaultProvider } })
  const offline = new Services(db, new Vault(folder, memory), async () => {
    throw Error('不应重新联网')
  })
  assert.equal((await offline.translate(original.id)).origins[0].translation?.title, cn.title)
  assert.equal(db.stories({ mode: 'search', q: '南半球' })[0].id, id)
  assert.equal(db.stories({ mode: 'search', q: 'summer' })[0].id, id)
  assert.equal(db.stories({ mode: 'saved' })[0].origins[0].translation?.model, 'ecnu-plus')
  db.ingest('nasa', [{ ...sample, excerpt: 'Updated by its original source.' }])
  assert.equal(db.story(id)?.origins[0].translation, undefined)
  assert.equal(db.stories({ mode: 'search', q: '南半球' }).length, 0)
})
test('翻译拒绝跨篇编号、空译文、网址、无关工具输出和误作摘要的截断内容；标题源不捏造正文', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const id = db.ingest('nasa', [sample]).newIds[0]
  const o = db.story(id)!.origins[0]
  const clientFor = (output: unknown) =>
    new ModelClient(
      { ...defaultProvider, enabled: true },
      randomUUID(),
      async url => response(url, output),
      () => {},
    )
  assert.equal(typeof clientFor({}).translate, 'function', '缺少翻译校验')
  for (const change of [
    { ref: 'other' },
    { excerpt: '' },
    { excerpt: '请看 https://example.org' },
    { title: 'Not translated', excerpt: 'Not translated' },
    { tool_calls: ['bad'] },
    { excerpt: '仅示例。' },
  ]) {
    await assert.rejects(() => clientFor({ ...cn, ref: o.id, ...change }).translate(o))
  }
  const short = { ...o, excerpt: '' }
  await assert.rejects(() => clientFor({ ...cn, ref: o.id }).translate(short))
  assert.equal((await clientFor({ title: cn.title, excerpt: '', ref: o.id }).translate(short)).excerpt, '')
})
test('译文写入之前原文发生修订时不错误关联，过期译文不替代新内容', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const id = db.ingest('nasa', [sample]).newIds[0]
  const origin = db.story(id)!.origins[0]
  assert.equal(typeof db.saveTranslation, 'function', '译文尚未绑定到原始材料')
  db.ingest('nasa', [{ ...sample, title: 'Changed title after analysis began' }])
  assert.equal(
    db.saveTranslation(origin, { ...cn, ref: origin.id, model: 'test', generatedAt: Date.now() }),
    false,
  )
  assert.equal(db.story(id)?.origins[0].translation, undefined)
})

test('补译已收录的外文时同步简报标题和速览，不重排简报、不改写修订前的快照', async t => {
  const { buildBrief } = await import('../src/shared/edition.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const now = sample.publishedAt
  const id = db.ingest('nasa', [sample], now).newIds[0]
  const early = buildBrief([db.story(id, now)!], now, 'morning', now - 1000)!
  db.saveBrief(early)
  const snapshot = db.brief(early.id)
  const revised = { ...sample, excerpt: sample.excerpt + 'The final sentence has been revised.' }
  db.ingest('nasa', [revised], now + 2000)
  const story = db.story(id, now + 3000)!
  const current = buildBrief([story], now + 3000, 'evening', now - 1000)!
  db.saveBrief(current)
  const original = story.origins[0]
  assert.ok(db.saveTranslation(original, { ...cn, ref: original.id, model: 'test', generatedAt: now + 4000 }))
  const translated = db.brief(current.id)!
  assert.equal(translated.entries[0].title, cn.title)
  assert.equal(translated.entries[0].summary, '图片展示了南半球夏季的星座。')
  assert.equal(translated.entries[0].model, 'test')
  assert.equal(translated.entries[0].id, id)
  assert.equal(translated.createdAt, current.createdAt)
  assert.deepEqual(db.brief(early.id), snapshot)
})

test('主模型启用后自动翻译默认开启，零解读预算仍按批翻译；不重复发送已有译文或中文', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  assert.equal(db.prefs().autoTranslate, true)
  const folder = mkdtempSync(join(tmpdir(), 'cw-zh-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const calls: string[][] = []
  const svc = new Services(db, new Vault(folder, memory), async (url, options) => {
    const { messages } = JSON.parse(options!.body!)
    const lines = JSON.parse(messages[1].content).items as { id: string; title: string }[]
    calls.push(lines.map(x => x.id))
    return response(url, {
      items: lines.toReversed().map(x => ({
        ref: x.id,
        title: `中文译题 ${x.title.slice(-1)}`,
        excerpt: '公开研究提供了一项可核对的新结果。',
      })),
    })
  })
  svc.saveProvider({ slot: 'ai', config: cloudConfig(), key: randomUUID() })
  db.updatePrefs({ analyzeLimit: 0 })
  const ids = db.ingest(
    'nasa',
    Array.from({ length: 8 }, (_, i) => ({
      ...sample,
      excerpt: 'An example of public science findings.',
      title: `A test case ${i}`,
      externalId: `item-${i}`,
      url: `https://example.org/t/${i}`,
    })),
  ).newIds
  db.ingest('ithome', [{ ...sample, title: '中文新闻条目', excerpt: '中文科技发布', language: 'zh-cn' }])
  const report = await svc.translatePending(ids, () => {}, new AbortController().signal)
  assert.equal(report.translated, 8)
  assert.equal(report.failed, 0)
  assert.ok(calls.length >= 2 && calls.length < 8)
  assert.equal(new Set(calls.flat()).size, 8)
  for (let i = 0; i < ids.length; i++) {
    const s = db.story(ids[i])!
    assert.equal(s.title, `中文译题 ${i}`)
    assert.equal(s.origins[0].translation?.ref, s.origins[0].id)
  }
  const cached = await svc.translatePending(ids, () => {}, new AbortController().signal)
  assert.equal(cached.translated, 0)
  assert.equal(calls.flat().length, 8)
  db.updatePrefs({ autoTranslate: false })
  const next = db.ingest('nasa', [{ ...sample, url: 'https://example.org/new', externalId: 'new' }]).newIds
  await svc.translatePending(next, () => {}, new AbortController().signal)
  assert.equal(calls.flat().length, 8)
})
function cloudConfig() {
  return { ...defaultProvider, enabled: true }
}

test('首批单稿译文无效，后批仍可入库，失败条目保留原稿且不立即重试', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const folder = mkdtempSync(join(tmpdir(), 'cw-skip-zh-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const bad = db.ingest('nasa', [{ ...sample, excerpt: 'Invalid source text. '.repeat(140) }]).newIds[0]
  db.act(bad, 'save', true)
  const good = db.ingest('nasa', [
    {
      ...sample,
      title: 'Scientists publish measured results',
      url: 'https://example.org/report',
      externalId: 'report',
      excerpt: 'A review of the results. '.repeat(100),
    },
  ]).newIds[0]
  const failedRef = db.story(bad)!.origins[0].id
  const sent: string[] = []
  const svc = new Services(db, new Vault(folder, memory), async (url, o) => {
    const input = JSON.parse(JSON.parse(o!.body!).messages[1].content).items
    sent.push(...input.map((i: { id: string }) => i.id))
    return response(url, {
      items: input.map(({ id }: { id: string }) =>
        id === failedRef
          ? { ref: id, title: '错误输出', excerpt: 'https://example.org/forged' }
          : { ref: id, title: '科学家公布测量结果', excerpt: '对测量结果的复核。'.repeat(100) },
      ),
    })
  })
  svc.saveProvider({ slot: 'ai', config: cloudConfig(), key: randomUUID() })
  const translate = () => svc.translatePending([], () => {}, new AbortController().signal)
  const first = await translate()
  assert.equal(first.translated, 1)
  assert.equal(first.failed, 1)
  assert.equal(db.story(good)?.title, '科学家公布测量结果')
  assert.equal(db.story(bad)?.title, sample.title)
  await translate()
  assert.deepEqual(sent, [failedRef, db.story(good)!.origins[0].id])
})

test('批译按原文编号校验，个别异常不丢其他译文；限流不自动重复请求', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const folder = mkdtempSync(join(tmpdir(), 'cw-safe-zh-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  let calls = 0
  const svc = new Services(db, new Vault(folder, memory), async (url, o) => {
    calls++
    const input = JSON.parse(JSON.parse(o!.body!).messages[1].content).items
    if (calls > 1) return { ...response(url, {}), status: 429 }
    return response(url, {
      items: [
        { ref: input[0].id, title: '这条保留', excerpt: '仅供本机验证的中文译文。' },
        { ref: input[1].id, title: '错误链接', excerpt: '原文 https://example.org/forged' },
        { ref: 'invented', title: '未知来源', excerpt: '不能保留。' },
      ],
    })
  })
  assert.equal(typeof svc.translatePending, 'function')
  svc.saveProvider({ slot: 'ai', config: cloudConfig(), key: randomUUID() })
  const ids = db.ingest(
    'nasa',
    Array.from({ length: 16 }, (_, i) => ({
      ...sample,
      title: `Sample ${i}`,
      excerpt: 'An example sentence.',
      externalId: `f${i}`,
      url: `https://example.org/f${i}`,
    })),
  ).newIds
  const summary = await svc.translatePending(ids, () => {}, new AbortController().signal)
  assert.equal(calls, 2)
  assert.equal(summary.translated, 1)
  assert.ok(summary.failed > 0)
  assert.match(summary.message, /限流/)
  assert.equal(db.stories().filter(s => !!s.origins[0].translation).length, 1)
  assert.ok(!JSON.stringify(db.stories()).includes('forged'))
  await svc.translatePending(ids, () => {}, new AbortController().signal)
  assert.equal(calls, 2)
})

test('调度先入库再译文，晨报使用中文条目，离线和关闭翻译时不再调用', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const now = new Date(2027, 0, 3, 10).getTime()
  db.updatePrefs({ ai: cloudConfig(), analyzeLimit: 0 })
  let count = 0
  const job = new Scheduler(db, {
    collect: async () => ({
      ...db.ingest('nasa', [{ ...sample, publishedAt: now - 3000 }], now),
      succeeded: 1,
      failed: 0,
    }),
    notify: () => false,
    translate: async ids => {
      count++
      const o = db.story(ids[0])!.origins[0]
      db.saveTranslation(o, { ...cn, ref: o.id, model: 'test', generatedAt: now })
      return { translated: 1, failed: 0, message: '翻译完成' }
    },
  })
  await job.run('startup', now)
  assert.equal(count, 1)
  assert.equal(db.briefs()[0].entries[0].title, cn.title)
  job.setOnline(false)
  await job.run('manual', now + 60_000)
  assert.equal(count, 1)
  db.updatePrefs({ autoTranslate: false })
  job.setOnline(true)
  await job.run('manual', now + 120_000)
  assert.equal(count, 1)
})
