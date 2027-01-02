import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test, type TestContext } from 'node:test'
import { Library } from '../src/main/library.ts'
import { Services } from '../src/main/services.ts'
import { Vault } from '../src/main/secrets.ts'
import { Scheduler } from '../src/main/scheduler.ts'
import { defaultProvider } from '../src/shared/types.ts'
import { validateInput } from '../src/shared/contract.ts'

function fixture(
  t: TestContext,
  options: {
    depth?: number
    failOne?: boolean
    foreign?: boolean
    otherEndpoint?: boolean
    count?: number
    onScreen?: () => void
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'cw-news-parallel-'))
  const db = new Library(join(dir, 'test.sqlite'))
  const vault = new Vault(dir, {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => '',
  })
  let active = 0,
    peak = 0
  const calls: string[] = []
  const sent: string[][] = []
  const svc = new Services(db, vault, async (url, opts) => {
    const { messages, model } = JSON.parse(opts!.body!)
    assert.equal(model, 'ecnu-plus')
    const input = JSON.parse(messages[1].content)
    const kind = input.stories ? 'screen' : input.story ? 'digest' : 'translate'
    calls.push(kind)
    if (input.stories) sent.push(input.stories.map((s: { id: string }) => s.id))
    if (input.stories && calls.length === 2) queueMicrotask(() => options.onScreen?.())
    const no = calls.length
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    const claim = { text: '最新实验数据已发表。', refs: [input.story?.origins[0].id] }
    const data = input.stories
      ? {
          items: input.stories.map((s: { id: string; originId: string }) => ({
            id: s.id,
            importance: 80,
            relevance: 82,
            category: '科技',
            shortTitle: '研究进展',
            line: '实验室公布进展。',
            ref: s.originId,
          })),
        }
      : input.story
        ? {
            title: '实验进展',
            summary: claim,
            context: [claim],
            impact: [],
            category: '研究',
            reason: '技术进展',
            importance: 88,
            relevance: 79,
            uncertain: false,
          }
        : {
            items: input.items.map((item: { id: string }) => ({
              ref: item.id,
              title: '研究成果',
              excerpt: '实验室发布了最新的研究结果。',
            })),
          }
    const text = JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }],
    })
    return {
      url,
      status: options.failOne && no === 1 ? 429 : 200,
      headers: {},
      bytes: Buffer.from(text),
      text: () => text,
    }
  })
  svc.saveProvider({
    slot: 'ai',
    config: {
      ...defaultProvider,
      enabled: true,
      ...(options.otherEndpoint ? { baseUrl: 'https://example.org/v1' } : {}),
    },
    key: randomUUID(),
  })
  db.updatePrefs({ autoTranslate: !!options.foreign, analyzeLimit: options.depth ?? 0, morning: '23:59' })
  const now = new Date()
  now.setHours(9, 0, 0, 0)
  const scheduler = new Scheduler(db, {
    collect: async () => ({
      ...db.ingest(
        'ithome',
        Array.from({ length: options.count ?? 10 }, (_, i) => ({
          title: options.foreign ? `Launch ${i} for science` : `科研动态 ${i} 期`,
          excerpt: options.foreign
            ? 'The laboratory announced new results.'
            : '中国研究团队在当天发表了一项可复核的实验结果。',
          url: `https://example.org/news/${i}`,
          externalId: `story-${i}`,
          publishedAt: now.getTime() - i * 1000,
        })),
      ),
      succeeded: 1,
      failed: 0,
    }),
    translate: (ids, progress, signal) => svc.translatePending(ids, progress, signal),
    enhance: (result, progress, signal) => svc.enhance(result, progress, signal),
    connectivity: online => svc.setOnline(online),
    notify: () => false,
  })
  t.after(() => {
    scheduler.stop()
    svc.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { db, sent, calls, scheduler, peak: () => peak, run: () => scheduler.run('manual', now.getTime()) }
}

test('首轮筛选未结束时转离线，不再发送排队的自动翻译', async t => {
  const f = fixture(t, { foreign: true, onScreen: () => f.scheduler.setOnline(false) })
  await f.run()
  assert.deepEqual(f.calls, ['screen', 'screen'])
})

test('刷新只初筛本轮变更，即使它不在全库最近 500 件中', async t => {
  const f = fixture(t, { count: 1 })
  const stamp = new Date().setHours(9, 0, 0, 0)
  f.db.ingest(
    'chinanews',
    Array.from({ length: 501 }, (_, i) => ({
      title: `其他资料 ${i} 号`,
      excerpt: '旧库内的其他内容。',
      url: `https://example.org/earlier/${i}`,
      externalId: `earlier-${i}`,
      publishedAt: stamp + i + 1,
    })),
    stamp + 1000,
  )
  await f.run()
  const [changed] = f.db.stories({ mode: 'search', q: '科研动态' })
  assert.deepEqual(f.sent, [[changed.id]])
  assert.ok(changed.snippet)
})

test('整轮更新即使关闭翻译、深度解读为零，两个 ecnu-plus 也同时筛不同新闻，不重复生成', async t => {
  const f = fixture(t)
  const report = await f.run()
  assert.equal(f.peak(), 2)
  assert.deepEqual(f.calls, ['screen', 'screen'])
  assert.deepEqual(
    f.sent.map(group => group.length),
    [5, 5],
  )
  assert.equal(new Set(f.sent.flat()).size, 10)
  assert.equal(report?.added, 10)
  for (const story of f.db.stories()) assert.deepEqual(story.snippet?.summary.refs, [story.origins[0].id])
  await f.run()
  assert.equal(f.calls.length, 2)
})

test('新闻初筛优先启动，与外文翻译、逐稿解读共用两个名额；解读不超过上限', async t => {
  const f = fixture(t, { depth: 3, foreign: true })
  await f.run()
  assert.deepEqual(f.calls.slice(0, 2), ['screen', 'screen'])
  assert.equal(f.peak(), 2)
  assert.equal(f.calls.filter(c => c === 'digest').length, 3)
  assert.equal(f.db.stories().filter(s => s.digest).length, 3)
  assert.equal(f.db.stories().filter(s => s.origins[0].translation).length, 10)
})

test('一组初筛被限流时另一组正常入库，未处理稿保留原文', async t => {
  const f = fixture(t, { failOne: true })
  const report = await f.run()
  assert.equal(f.db.stories().filter(s => s.snippet).length, 5)
  assert.equal(f.db.stories().length, 10)
  assert.match(report?.aiMessage ?? '', /限流/)
})

test('只有一篇只提交一次；可关掉零解读时的快讯，其他兼容模型不自动增发', async t => {
  const single = fixture(t, { count: 1 })
  await single.run()
  assert.deepEqual(single.calls, ['screen'])
  const off = fixture(t)
  off.db.updatePrefs(validateInput('preferences', { ecnuQuick: false }))
  assert.equal(off.db.prefs().ecnuQuick, false)
  assert.ok(!Object.hasOwn(off.db.get<object>('prefs')!, 'ecnuQuick'))
  await off.run()
  assert.equal(off.calls.length, 0)
  const custom = fixture(t, { otherEndpoint: true })
  await custom.run()
  assert.equal(custom.calls.length, 0)
})
