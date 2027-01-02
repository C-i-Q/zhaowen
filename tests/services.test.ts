import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Library } from '../src/main/library.ts'
import { Vault } from '../src/main/secrets.ts'
import { ecnuBase } from '../src/shared/types.ts'
import { parseRule } from '../src/shared/interest.ts'
import { Services } from '../src/main/services.ts'
import { Collector } from '../src/main/sync.ts'
import { NetworkError, type HttpResult } from '../src/main/network.ts'
import type { TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'

const secure = {
  isEncryptionAvailable: () => false,
  encryptString: () => Buffer.alloc(0),
  decryptString: () => '',
}

function serviceFixture(t: TestContext, send: ConstructorParameters<typeof Services>[2]) {
  const db = new Library(':memory:')
  const dir = mkdtempSync(join(tmpdir(), 'cw-topics-'))
  const svc = new Services(db, new Vault(dir, secure), send)
  t.after(() => {
    svc.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { db, svc }
}

function response(url: string, data: string | object, status = 200): HttpResult {
  const text =
    typeof data === 'string'
      ? data
      : JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(data) } }] })
  return { url, status, headers: {}, bytes: Buffer.from(text), text: () => text }
}

test('中文写的关注没有要求中文原稿，模型猜测的 zh 不得挡住外文；明确的语种沿用原指令', async t => {
  const { svc, db } = serviceFixture(t, async url =>
    response(url, { name: 'AI 资讯', include: ['科技', '产品'], languages: ['zh'] }),
  )
  svc.saveProvider({ slot: 'ai', config: { ...db.prefs().ai, enabled: true }, key: randomUUID() })
  const parsed = await svc.parse('AI领域的东西')
  assert.equal(parsed.method, 'ai')
  assert.deepEqual(parsed.rule.languages, [])
  assert.deepEqual(parsed.rule.include, ['AI'])
  assert.deepEqual((await svc.parse('关注 AI，只看英文报道')).rule.languages, ['en'])
  assert.deepEqual((await svc.parse('关注 AI，只看中文报道')).rule.languages, ['zh'])
  assert.deepEqual((await svc.parse('关注海上风电')).rule.languages, [])
  assert.deepEqual((await svc.parse('关注 AI，外文翻译成中文')).rule.languages, [])
  assert.deepEqual((await svc.parse('关注大模型在中文教育中的应用')).rule.languages, [])
})

test('明确指定的其他原稿语言可由模型识别', async t => {
  const { svc, db } = serviceFixture(t, async url =>
    response(url, { name: '技术', include: ['技术'], languages: ['it'] }),
  )
  svc.saveProvider({ slot: 'ai', config: { ...db.prefs().ai, enabled: true }, key: randomUUID() })
  assert.deepEqual((await svc.parse('关注技术，只看意大利语新闻')).rule.languages, ['it'])
})

const rss = (extra = '') => `<rss version="2.0"><channel><title>Bing</title>
  <item><title>大模型团队开源新模型</title><link>https://8.8.8.8/report</link></item>
  <item><title>耳机新品发布</title><link>https://8.8.8.8/buds</link><description>具备 AI 降噪</description></item>
  <item><title>登录 ChatGPT</title><link>https://8.8.8.8/login</link><description>OpenAI released a new model.</description></item>
  <item><title>AI工具集官网 | 国内外AI工具集导航大全</title><link>https://8.8.8.8/directory</link></item>
  <item><title>云端全能 AI 助手</title><link>https://8.8.8.8/</link></item>
  <item><title>Research: Truly open breakthrough AI</title><link>https://1.1.1.1/</link></item>
  ${extra}</channel></rss>`

test('AI 主题免密中英双查后去重并过滤导航和无关商品，英文原稿无需翻译即可入选', async t => {
  const queries: string[] = []
  const { db, svc } = serviceFixture(t, async url => {
    queries.push(new URL(url).searchParams.get('q')!)
    return response(
      url,
      rss(
        queries.length === 2
          ? '<item><title>OpenAI releases new language model</title><link>https://8.8.8.8/new</link></item>'
          : '',
      ),
    )
  })
  svc.saveSearch({ config: { ...db.prefs().search, enabled: true } })
  const topic = db.putTopic({ ...parseRule('AI领域的东西'), enabled: true })
  const source = db.addSource({ name: '测试检索', url: '', kind: 'H', topicId: topic.id })
  const { items } = await svc.searchFor(source)
  assert.equal(queries.length, 2)
  assert.match(queries[0], /人工智能|大模型/)
  assert.match(queries[1], /\bAI\b|artificial intelligence/i)
  assert.doesNotMatch(queries[1], /\p{Script=Han}/u)
  assert.deepEqual(items.map(x => x.url).sort(), ['https://8.8.8.8/new', 'https://8.8.8.8/report'])
  db.ingest(source.id, items)
  assert.equal(db.stories({ topicId: topic.id }).length, 2)
  for (const [language, expected] of [
    ['中文', /人工智能|大模型/],
    ['en-US', /\bAI\b|artificial intelligence/i],
  ] as const) {
    queries.length = 0
    db.putTopic({ ...topic, languages: [language] })
    await svc.searchFor(source)
    assert.equal(queries.length, 1)
    assert.match(queries[0], expected)
  }
})

test('同一轮只调用一次模型生成两种语言的检索词；每次保留站点范围，付费搜索不增加请求', async t => {
  const calls: string[] = []
  const { db, svc } = serviceFixture(t, async url => {
    const target = new URL(url)
    if (target.hostname === 'chat.ecnu.edu.cn') {
      calls.push('model')
      return response(url, { query: '海上风电 中标', englishQuery: 'offshore wind contracts' })
    }
    calls.push(target.searchParams.get('q')!)
    if (target.hostname === 'api.search.brave.com') return response(url, '{"web":{"results":[]}}')
    return response(url, '<rss version="2.0"><channel><title>Bing</title></channel></rss>')
  })
  svc.saveProvider({ slot: 'ai', config: { ...db.prefs().ai, enabled: true }, key: randomUUID() })
  const topic = db.putTopic({ ...parseRule('关注海上风电'), enabled: true })
  const source = db.addSource({ name: '测试检索', url: '', kind: 'H', topicId: topic.id, site: 'example.org' })
  svc.saveSearch({ config: { ...db.prefs().search, enabled: true } })
  await svc.searchFor(source)
  assert.deepEqual(calls, [
    'model',
    '海上风电 中标 site:example.org',
    'offshore wind contracts site:example.org',
  ])
  calls.length = 0
  svc.saveSearch({ config: { ...db.prefs().search, engine: 'brave' }, key: randomUUID() })
  await svc.searchFor(source)
  assert.equal(calls.length, 2)
})

test('双语检索在限流或暂停时终止，第二次连接失败仍可保留首批合格结果', async t => {
  let attempts = 0
  let mode = 'partial'
  const { db, svc } = serviceFixture(t, async url => {
    attempts++
    if (mode === 'limited') return response(url, '', 429)
    if (mode === 'pause') db.putTopic({ ...topic, enabled: false })
    if (attempts === 2) throw new NetworkError('timeout')
    return response(url, rss())
  })
  svc.saveSearch({ config: { ...db.prefs().search, enabled: true } })
  const topic = db.putTopic({ ...parseRule('人工智能'), enabled: true })
  const source = db.addSource({ name: '测试检索', url: '', kind: 'H', topicId: topic.id })
  assert.equal((await svc.searchFor(source)).items.length, 1)
  assert.equal(attempts, 2)
  for (mode of ['limited', 'pause']) {
    attempts = 0
    await assert.rejects(svc.searchFor(source), { code: mode === 'pause' ? 'needsConfig' : 'limited' })
    assert.equal(attempts, 1)
  }
})

test('首个检索短暂超时后可用第二种语言，两个检索都失败时明确报告失败', async t => {
  let attempts = 0
  const { db, svc } = serviceFixture(t, async url => {
    if (++attempts === 2) return response(url, rss())
    throw new NetworkError('timeout')
  })
  svc.saveSearch({ config: { ...db.prefs().search, enabled: true } })
  const topic = db.putTopic({ ...parseRule('AI 领域'), enabled: true })
  const source = db.addSource({ name: '测试检索', url: '', kind: 'H', topicId: topic.id })
  assert.equal((await svc.searchFor(source)).items.length, 1)
  await assert.rejects(svc.searchFor(source), { code: 'offline' })
  assert.equal(attempts, 4)
})

test('Bing 的频道语言不能把英文新闻标成中文', async t => {
  const { db, svc } = serviceFixture(t, async url =>
    response(
      url,
      '<rss version="2.0"><channel><language>zh-CN</language><item><title>OpenAI releases a new language model</title><link>https://8.8.8.8/report</link></item></channel></rss>',
    ),
  )
  svc.saveSearch({ config: { ...db.prefs().search, enabled: true } })
  const topic = db.putTopic({ ...parseRule('AI'), enabled: true, languages: ['zh'] })
  const source = db.addSource({ kind: 'H', url: '', topicId: topic.id, name: '检索' })
  assert.equal((await svc.searchFor(source)).items.length, 0)
  db.putTopic({ ...topic, languages: ['en'] })
  const { items: hits } = await svc.searchFor(source)
  db.ingest(source.id, hits)
  assert.equal(db.stories({ topicId: topic.id })[0]?.origins[0].language, 'en')
})

test('第二次检索返回 429 时，保留首批报道并让该任务退避', async t => {
  let attempts = 0
  const { db, svc } = serviceFixture(t, async url =>
    ++attempts === 1 ? response(url, rss()) : response(url, '', 429),
  )
  svc.saveSearch({ config: { ...db.prefs().search, enabled: true } })
  const topic = db.putTopic({ ...parseRule('AI'), enabled: true })
  const source = db.addSource({ kind: 'H', url: '', topicId: topic.id, name: '检索' })
  const collector = new Collector(db, undefined, (s, signal) => svc.searchFor(s, signal))
  const now = Date.now()
  const report = await collector.run([source], now)
  assert.equal(report.added, 1)
  assert.equal(db.stories({ topicId: topic.id }).length, 1)
  assert.equal(db.source(source.id)?.status, 'limited')
  assert.equal(db.source(source.id)?.count, 1)
  assert.ok(db.source(source.id)!.retryAt! > now)
  await collector.run([source], now + 1000)
  assert.equal(attempts, 2)
})

test('首种语言达到数量上限时，第二种语言仍有名额', async t => {
  let attempts = 0
  const { db, svc } = serviceFixture(t, async url =>
    response(
      url,
      '<rss version="2.0"><channel><title>Bing</title>' +
        (++attempts === 1
          ? Array.from(
              { length: 20 },
              (_, i) => `<item><title>大模型进展 ${i}</title><link>https://8.8.8.8/zh/${i}</link></item>`,
            ).join('')
          : '<item><title>OpenAI releases new language model</title><link>https://8.8.8.8/en</link></item>') +
        '</channel></rss>',
    ),
  )
  svc.saveSearch({ config: { ...db.prefs().search, enabled: true } })
  const topic = db.putTopic({ ...parseRule('AI'), enabled: true })
  const source = db.addSource({ kind: 'H', url: '', topicId: topic.id, name: '检索' })
  const { items: hits } = await svc.searchFor(source)
  assert.equal(hits.length, 20)
  assert.equal(new Set(hits.map(x => x.url)).size, 20)
  assert.ok(hits.some(x => x.url.endsWith('/en')))
})
test('ECNU Plus 预设默认不产生推理，配置返回值脱敏；已启用且输出有效才保存解读', async t => {
  assert.ok(existsSync('src/main/services.ts'), '缺少主进程模型接入')
  const { Services } = await import('../src/main/services.ts')
  const dir = mkdtempSync(join(tmpdir(), 'cw-model-'))
  const db = new Library(':memory:')
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const key = randomUUID(),
    vault = new Vault(dir, secure)
  let requests = 0,
    valid = false
  const id = db.ingest('ithome', [
    {
      title: '本地模型验收用条目',
      excerpt: '仅用于离线测试生成摘要与验证引用。',
      url: 'https://example.org/a',
      externalId: 'a',
      publishedAt: Date.now(),
    },
  ]).newIds[0]
  const origin = db.story(id)!.origins[0]
  const svc = new Services(db, vault, async (url, opts) => {
    requests++
    assert.equal(url, ecnuBase + '/chat/completions')
    assert.equal(opts?.headers?.authorization, `Bearer ${key}`)
    const content = JSON.stringify({
      title: '本地测试',
      summary: { text: '这是一条测试用摘录。', refs: [valid ? origin.id : 'invented'] },
      context: [],
      impact: [],
      category: '测试',
      reason: '供本机验证',
      importance: 70,
      relevance: 70,
      uncertain: false,
    })
    const text = JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 100, completion_tokens: 10 },
    })
    return { url, status: 200, headers: {}, bytes: Buffer.from(text), text: () => text }
  })
  assert.equal(db.prefs().ai.model, 'ecnu-plus')
  assert.equal(db.prefs().ai.baseUrl, ecnuBase)
  const parsed = await svc.parse('我想关注天文望远镜，排除广告')
  assert.equal(parsed.method, 'local')
  assert.equal(requests, 0)
  await assert.rejects(() => svc.analyze(id))
  assert.equal(requests, 0)
  svc.saveProvider({ slot: 'ai', config: { ...db.prefs().ai, enabled: true }, key })
  assert.equal(svc.keys().ai, 'memory')
  assert.ok(!JSON.stringify([db.prefs(), svc.keys()]).includes(key))
  await assert.rejects(() => svc.analyze(id))
  assert.ok(!db.story(id)?.digest)
  valid = true
  const story = await svc.analyze(id)
  assert.equal(story.digest?.summary.refs[0], origin.id)
  assert.equal(db.usage()[0].input, 200)
  assert.equal(db.usage()[0].output, 20)
  assert.throws(() =>
    svc.saveProvider({ slot: 'ai', config: { ...db.prefs().ai, baseUrl: 'https://example.org/v1' } }),
  )
  svc.clearKey('ai')
  assert.equal(svc.keys().ai, 'missing')
  assert.equal(db.prefs().ai.enabled, false)
})
test('无效模型回复不伪造内容，按原话降级成可编辑本地规则；未启用搜索时不发起请求', async t => {
  assert.ok(existsSync('src/main/services.ts'), '缺少降级逻辑')
  const { Services } = await import('../src/main/services.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const dir = mkdtempSync(join(tmpdir(), 'cw-model-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const vault = new Vault(dir, secure)
  let count = 0
  const svc = new Services(db, vault, async () => {
    count++
    throw new Error('private server message')
  })
  svc.saveProvider({ slot: 'ai', config: { ...db.prefs().ai, enabled: true }, key: randomUUID() })
  const result = await svc.parse('关注天文，排除广告')
  assert.equal(result.method, 'local')
  assert.deepEqual(result.rule.exclude, ['广告'])
  assert.doesNotMatch(result.message, /private/)
  assert.equal(count, 1)
  const topic = db.putTopic({ ...result.rule, enabled: true })
  const source = db.addSource({ kind: 'H', name: '检索', url: '', topicId: topic.id })
  await assert.rejects(() => svc.searchFor(source), /启用|配置/)
  assert.equal(count, 1)
})

test('可单独启用初筛来分解需求，模型与本机都能提取来源范围', async t => {
  const { Services } = await import('../src/main/services.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const dir = mkdtempSync(join(tmpdir(), 'cw-model-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const vault = new Vault(dir, secure)
  const svc = new Services(db, vault, async url => {
    const content = JSON.stringify({
      name: '新品',
      include: ['相机'],
      eventTypes: ['发布'],
      intervalMinutes: 60,
    })
    const text = JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] })
    return { url, status: 200, headers: {}, bytes: Buffer.from(text), text: () => text }
  })
  const prompt = '关注相机发布，来源：IT之家'
  assert.deepEqual((await svc.parse(prompt)).rule.sourceIds, ['ithome'])
  svc.saveProvider({ slot: 'fast', config: { ...db.prefs().fast, enabled: true }, key: randomUUID() })
  db.updatePrefs({ split: true, analyzeLimit: 1 })
  const parsed = await svc.parse(prompt)
  assert.equal(parsed.method, 'ai')
  assert.deepEqual(parsed.rule.sourceIds, ['ithome'])
  assert.equal(db.usage().length, 1)
})

test('在生成检索词期间暂停主题，禁止发出下一次搜索请求，重设关键词也清理旧游标', async t => {
  const { Services } = await import('../src/main/services.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const dir = mkdtempSync(join(tmpdir(), 'cw-query-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const vault = new Vault(dir, secure)
  const requests: string[] = []
  const topic = db.putTopic({
    name: '文献',
    prompt: '关注文献',
    include: ['文献'],
    exclude: [],
    eventTypes: [],
    regions: [],
    sourceIds: [],
    languages: [],
    intervalMinutes: 60,
    enabled: true,
  })
  const source = db.addSource({ name: '测试搜索', url: '', kind: 'H', topicId: topic.id })
  const svc = new Services(db, vault, async url => {
    requests.push(new URL(url).hostname)
    db.putTopic({ ...topic, enabled: false })
    const text = JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ query: '文献整理' }) } }],
    })
    return { url, status: 200, headers: {}, bytes: Buffer.from(text), text: () => text }
  })
  svc.saveProvider({ slot: 'ai', config: { ...db.prefs().ai, enabled: true }, key: randomUUID() })
  svc.saveSearch({ config: { ...db.prefs().search, enabled: true } })
  await assert.rejects(() => svc.searchFor(source))
  assert.deepEqual(requests, ['chat.ecnu.edu.cn'])
  db.setCursor(source.id, { latest: Date.now(), checked: Date.now() })
  db.changeSource(source.id, { lastAttempt: Date.now() })
  db.putTopic({ ...topic, name: '第二个范围', include: ['软件'] })
  assert.equal(db.cursor(source.id), undefined)
  assert.equal(db.source(source.id)?.lastAttempt, undefined)
})
