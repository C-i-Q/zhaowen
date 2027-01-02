import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Library } from '../src/main/library.ts'
import { ModelClient } from '../src/main/providers.ts'
import { Vault } from '../src/main/secrets.ts'
import { Services } from '../src/main/services.ts'
import { defaultProvider } from '../src/shared/types.ts'
import { validateOutput } from '../src/shared/contract.ts'
import { parseRule } from '../src/shared/interest.ts'

const cloud = { ...defaultProvider, enabled: true }
const reply = (url: string, obj: unknown) => {
  const text = JSON.stringify({
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(obj) } }],
    usage: { prompt_tokens: 88, completion_tokens: 45 },
  })
  return { url, status: 200, headers: {}, bytes: Buffer.from(text), text: () => text }
}
const article = {
  url: 'https://example.org/story',
  externalId: 'technical',
  title: 'A new edition of the research findings',
  excerpt: 'The test laboratory shared a second edition of its findings.',
  publishedAt: Date.now(),
}
test('ECNU JSON 任务显式使用已支持的结构化输出，未知兼容服务仍按常规协议请求', async () => {
  for (const [baseUrl, structured] of [
    [defaultProvider.baseUrl, true],
    ['https://example.org/v1', false],
  ] as const) {
    let body: Record<string, unknown> = {}
    const client = new ModelClient(
      { ...cloud, baseUrl },
      randomUUID(),
      async (url, o) => {
        body = JSON.parse(o!.body!)
        return reply(url, { name: '试验', include: ['研究'] })
      },
      () => {},
    )
    await client.parse('关注研究')
    assert.deepEqual(body.response_format, structured ? { type: 'json_object' } : undefined)
  }
})
test('手动整理仅处理选中范围：批量翻译有来源的标题与一句话，保存后可搜中文并保留原题', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const dir = mkdtempSync(join(tmpdir(), 'cw-curate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const id = db.ingest('ars-technica', [article]).newIds[0]
  db.ingest('ithome', [
    { ...article, url: 'https://example.org/unrelated', title: '第二个事件', externalId: 'not-in-batch' },
  ])
  const o = db.story(id)!.origins[0]
  const vault = new Vault(dir, {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => '',
  })
  const svc = new Services(db, vault, async (url, opts) => {
    const body = JSON.parse(opts!.body!)
    const input = JSON.parse(body.messages[1].content)
    assert.equal(input.stories.length, 1)
    assert.equal(input.stories[0].originId, o.id)
    assert.equal(input.stories[0].id, id)
    return reply(url, {
      items: [
        {
          id,
          importance: 77,
          relevance: 92,
          category: '科研',
          shortTitle: '研究结果第二版发布',
          line: '实验室发布了更新的研究结果。',
          ref: o.id,
        },
      ],
    })
  })
  svc.saveProvider({ slot: 'ai', config: cloud, key: randomUUID() })
  db.updatePrefs({ analyzeLimit: 0 })
  assert.equal(typeof svc.curate, 'function')
  await svc.curate([id], 0, () => {}, new AbortController().signal)
  const story = db.story(id)!
  assert.equal(story.title, '研究结果第二版发布')
  assert.equal(story.origins[0].title, article.title)
  assert.equal(story.excerpt, '实验室发布了更新的研究结果。')
  assert.deepEqual(story.snippet?.summary.refs, [o.id])
  assert.equal(db.stories({ q: '研究结果', mode: 'search' }).length, 1)
  assert.equal(db.usage()[0].calls, 1)
  assert.deepEqual(validateOutput('story', story)?.snippet, story.snippet)
})
test('快讯必须引用自己的出处，拒绝把另一条消息的来源移过来', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  db.ingest('ars-technica', [
    article,
    { ...article, url: 'https://example.org/second', title: 'Another case', externalId: 'second' },
  ])
  const [a, b] = db.stories()
  const client = new ModelClient(
    cloud,
    randomUUID(),
    async url =>
      reply(url, {
        items: [
          {
            id: a.id,
            importance: 80,
            relevance: 90,
            category: '研究',
            shortTitle: '测试标题',
            line: '这是错误的来源。',
            ref: b.origins[0].id,
          },
        ],
      }),
    () => {},
  )
  await assert.rejects(() => client.screen([a, b], []), /快讯.*出处/)
})

test('模型可逐主题指出顺带提及，保留其他匹配；改规则或原稿后重新评估', async t => {
  const db = new Library(':memory:')
  const dir = mkdtempSync(join(tmpdir(), 'cw-relevance-'))
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const ai = db.putTopic({ ...parseRule('AI'), enabled: true })
  const other = db.putTopic({ ...parseRule('音乐节'), enabled: true })
  const item = { ...article, title: '音乐节围绕大模型打造舞台布景', language: 'zh' }
  const [id] = db.ingest('ithome', [item]).newIds
  const vault = new Vault(dir, {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => '',
  })
  const svc = new Services(db, vault, async url =>
    reply(url, {
      items: [{ id, category: '文化', importance: 60, relevance: 75, offTopic: [ai.id] }],
    }),
  )
  svc.saveProvider({ slot: 'ai', config: cloud, key: randomUUID() })
  assert.deepEqual(db.story(id)?.topicIds, [ai.id, other.id])
  const run = () => svc.curate([id], 0, () => {}, new AbortController().signal)
  await run()
  assert.deepEqual(db.story(id)?.topicIds, [other.id])
  assert.equal(db.stories({ topicId: ai.id }).length, 0)
  assert.equal(db.stories({ mode: 'search', q: '大模型' })[0].id, id)
  db.putTopic({ ...ai, include: ['AI', '舞台布景'] })
  assert.equal(db.stories({ topicId: ai.id }).length, 1)
  await run()
  assert.equal(db.stories({ topicId: ai.id }).length, 0)
  db.ingest('ithome', [{ ...item, title: '音乐节发布开源大模型' }])
  assert.equal(db.stories({ topicId: ai.id }).length, 1)
})

test('初筛不得否决未知或停用的关注领域', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const [id] = db.ingest('ithome', [article]).newIds
  const topic = db.putTopic({ ...parseRule('AI'), enabled: false })
  const client = new ModelClient(
    cloud,
    randomUUID(),
    async url =>
      reply(url, {
        items: [{ id, importance: 44, relevance: 8, category: '其他', offTopic: [topic.id] }],
      }),
    () => {},
  )
  await assert.rejects(() => client.screen(db.stories(), db.topics()), /主题编号/)
})

test('模型只审查首稿时，弱相关判断不影响同一事件下另一来源的独立匹配', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const ai = db.putTopic({ ...parseRule('AI'), enabled: true, sourceIds: ['ars-technica'] })
  const [id] = db.ingest('ithome', [{ ...article, title: '科技企业介绍业务进展' }]).newIds
  db.ingest('ars-technica', [{ ...article, title: 'OpenAI releases a new language model' }])
  const story = db.story(id)!
  assert.equal(story.origins.length, 2)
  assert.deepEqual(story.topicIds, [ai.id])
  const dir = mkdtempSync(join(tmpdir(), 'cw-screen-origin-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const vault = new Vault(dir, {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => '',
  })
  const svc = new Services(db, vault, async (url, opts) => {
    const { stories } = JSON.parse(JSON.parse(opts!.body!).messages[1].content)
    assert.equal(stories[0].originId, story.origins[0].id)
    return reply(url, { items: [{ id, category: '企业', importance: 55, relevance: 12, offTopic: [ai.id] }] })
  })
  svc.saveProvider({ slot: 'ai', config: cloud, key: randomUUID() })
  await svc.curate([id], 0, () => {}, new AbortController().signal)
  assert.deepEqual(db.story(id)?.topicIds, [ai.id])
  assert.equal(db.stories({ topicId: ai.id })[0].id, id)
})
