import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Library } from '../src/main/library.ts'
import type { HttpResult, request } from '../src/main/network.ts'
import { Vault } from '../src/main/secrets.ts'
import { Services } from '../src/main/services.ts'
import { defaultProvider } from '../src/shared/types.ts'

function fixture(t: TestContext, send: typeof request) {
  const db = new Library(':memory:')
  const dir = mkdtempSync(join(tmpdir(), 'cw-model-queue-'))
  const vault = new Vault(dir, {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => '',
  })
  const svc = new Services(db, vault, send)
  t.after(() => {
    svc.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const useProvider = (hostname: string) =>
    svc.saveProvider({
      slot: 'ai',
      config: {
        ...defaultProvider,
        enabled: true,
        baseUrl: `https://${hostname}/v1`,
        model: 'compatible-model',
      },
      key: randomUUID(),
    })
  return { db, svc, useProvider }
}

function reply(url: string, data: object): HttpResult {
  const text = JSON.stringify({
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(data) } }],
  })
  return { url, status: 200, headers: {}, bytes: Buffer.from(text), text: () => text }
}

test('兼容云端模型首批补译在途时转为离线，首批译文保留且后续批次不发送', async t => {
  const calls: Array<{ hostname: string; refs: string[] }> = []
  const translation = { title: '研究成果发布', excerpt: '研究团队公布了最新成果。' }
  const { db, svc, useProvider } = fixture(t, async (url, options) => {
    const body = JSON.parse(options!.body!)
    const { items } = JSON.parse(body.messages[1].content) as { items: Array<{ id: string }> }
    const refs = items.map(item => item.id)
    calls.push({ hostname: new URL(url).hostname, refs })
    if (calls.length === 1) svc.setOnline(false)
    return reply(url, { items: refs.map(ref => ({ ref, ...translation })) })
  })
  useProvider('translator.example.org')
  db.updatePrefs({ autoTranslate: true })
  const now = Date.now()
  const titles = [
    'Tidal generator completes a trial',
    'City council approves a cycling route',
    'Astronomers identify a distant comet',
    'Museum restores an ancient tapestry',
    'Railway workers agree a new contract',
    'Researchers map a coral reef',
    'Orchard tests drought-resistant apples',
  ]
  const { newIds } = db.ingest(
    'ithome',
    titles.map((title, i) => ({
      title,
      excerpt: 'The team published new findings.',
      url: `https://example.org/translation/${i}`,
      externalId: `translation-${i}`,
      language: 'en',
      publishedAt: now - i * 1000,
    })),
    now,
  )
  assert.equal(newIds.length, 7)
  const origins = newIds.map(id => db.story(id)!.origins[0])

  await svc.translatePending(newIds, () => {}, new AbortController().signal)

  assert.equal(calls[0]?.refs.length, 6)
  for (const ref of calls[0].refs) {
    const saved = db.origin(ref)?.translation
    assert.equal(saved?.title, translation.title)
    assert.equal(saved?.excerpt, translation.excerpt)
  }
  assert.deepEqual(
    calls.map(call => call.hostname),
    ['translator.example.org'],
  )
  const queued = origins.filter(origin => !calls[0].refs.includes(origin.id))
  assert.equal(queued.length, 1)
  assert.equal(db.origin(queued[0].id)?.translation, undefined)
})

test('服务 A 初筛在途时切换到服务 B，保留快讯且不向 B 发送原稿解读', async t => {
  const calls: Array<{ hostname: string; task: 'screen' | 'digest' }> = []
  const title = '潮汐发电机完成试运行'
  const line = '团队公布了潮汐发电机的试运行结果。'
  const { db, svc, useProvider } = fixture(t, async (url, options) => {
    const body = JSON.parse(options!.body!)
    const input = JSON.parse(body.messages[1].content) as
      { stories: Array<{ id: string; originId: string }> } | { story: { origins: Array<{ id: string }> } }
    const hostname = new URL(url).hostname
    if ('stories' in input) {
      calls.push({ hostname, task: 'screen' })
      useProvider('service-b.example.org')
      const [{ id, originId }] = input.stories
      return reply(url, {
        items: [
          { id, importance: 80, relevance: 75, category: '能源', shortTitle: title, line, ref: originId },
        ],
      })
    }
    calls.push({ hostname, task: 'digest' })
    return reply(url, {
      title,
      summary: { text: line, refs: [input.story.origins[0].id] },
      context: [],
      impact: [],
      category: '能源',
      reason: '可再生能源技术进展',
      importance: 80,
      relevance: 75,
      uncertain: false,
    })
  })
  useProvider('service-a.example.org')
  db.updatePrefs({ analyzeLimit: 1 })
  const ingest = db.ingest('ithome', [
    {
      title: '实验团队开展潮汐发电试验',
      excerpt: '研究团队在海湾完成首轮潮汐发电机试运行，并公布了设备输出结果。',
      url: 'https://example.org/tidal-trial',
      externalId: 'tidal-trial',
      language: 'zh',
      publishedAt: Date.now(),
    },
  ])
  const [id] = ingest.newIds
  const origin = db.story(id)!.origins[0]

  await svc.enhance({ ...ingest, succeeded: 1, failed: 0 }, () => {}, new AbortController().signal)

  assert.deepEqual(calls, [{ hostname: 'service-a.example.org', task: 'screen' }])
  const saved = db.story(id)
  assert.equal(saved?.snippet?.title, title)
  assert.deepEqual(saved?.snippet?.summary, { text: line, refs: [origin.id] })
  assert.equal(saved?.digest, undefined)
})
