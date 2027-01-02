import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { Library } from '../src/main/library.ts'
import { parseFeed } from '../src/main/feeds.ts'
import { evaluate, parseRule, type Topic } from '../src/shared/interest.ts'
import { validateInput, validateOutput } from '../src/shared/contract.ts'

const now = Date.now()
const ai = { ...parseRule('关注 AI 领域'), enabled: true, id: 'ai' }
const original = (id: string, title: string) => ({
  title,
  excerpt: '',
  url: `https://example.org/posts/${id}`,
  externalId: id,
  publishedAt: now,
})

test('社区里的模型实测、使用问题和应用经验可进入 AI 领域，无需新闻发布措辞', () => {
  const examples = [
    ['v2ex', 'Claude 的长上下文实测：写代码时会漏掉哪些文件？'],
    ['hacker-news', 'Ask HN: Why does ChatGPT forget tool results?'],
    ['x', 'Comparing Claude and ChatGPT on long documents'],
    ['reddit', 'Codex on WSL: MCP tool calls time out'],
    ['github-issues', 'Codex App cannot archive a conversation'],
    ['github-issues', 'MCP tool calls fail after resuming a session'],
    ['oschina', '分享用 AI 搭建供应链平台的工程经验'],
    ['oschina', 'AI 为什么会编造不存在的接口？团队实测八款模型'],
    ['youtube', 'Testing AI assistants in the editor'],
    ['emacs-china', '在 Emacs 中集成 Codex 的经验'],
  ]
  for (const [sourceId, title] of examples) {
    const item = { title, sourceId, sourceName: sourceId, kind: 'D', excerpt: '', discoveredAt: now }
    assert.deepEqual(evaluate(item, [ai], [], now).topicIds, ['ai'], title)
  }
})

test('社区招聘要求、赠送额度、营销标签及商品卖点不充当 AI 主题内容', () => {
  for (const title of [
    'Hiring for payroll: familiarity with AI agents is a bonus',
    '评论抽奖送 Claude Code 使用额度',
    '蓝牙耳机开售，支持 AI 助手和通话降噪',
    '舞台剧剪辑【AI 整活放映厅】',
    '工作周报，顺带提到用 ChatGPT 做测试',
    'Gemini 交易所使用体验',
    'Ask HN: Detecting speech without AI',
    'MCP tool calls fail after resuming a session',
  ]) {
    const post = { title, kind: 'E', sourceName: 'V2EX', sourceId: 'v2ex', discoveredAt: now, excerpt: '' }
    assert.deepEqual(evaluate(post, [ai], [], now).topicIds, [], title)
  }
})

test('社区更新清单里顺带列举 AI 功能不入选，导语专门介绍模型实测可入选', () => {
  const match = (title: string, excerpt: string) =>
    evaluate(
      { title, excerpt, kind: 'E', sourceId: 'oschina', sourceName: '开源中国', discoveredAt: now },
      [ai],
      [],
      now,
    ).topicIds
  assert.deepEqual(
    match('开源的企业考试平台正式发布', '平台支持私有部署，集考试、题库、证书及 AI 辅助教学于一体。'),
    [],
  )
  assert.deepEqual(
    match(
      '开发工作台发布：新增插件市场',
      '正式发布：新增语言支持、插件市场，并扩充 AI Agent、Git、数据库等功能。',
    ),
    [],
  )
  assert.deepEqual(match('我的长文档测试记录', '我对比了 Claude 和 ChatGPT 的长上下文表现。'), ['ai'])
  assert.deepEqual(match('研究笔记', '团队开源了多模态大模型，支持文本、图像、视频。'), ['ai'])
})

test('HN 保留中英日文标题的语种，正文里的英文、代码不覆盖中文标题', () => {
  const stories = parseFeed(
    JSON.stringify({
      hits: [
        {
          objectID: '1',
          title: '用望远镜记录月面变化',
          story_text: 'I took several pictures of the moon with my telescope last night.',
        },
        { objectID: '2', title: 'A new telescope', story_text: '分享一次观测。' },
        {
          objectID: '3',
          title: 'DeepSeek（深度求索）与 ChatGPT 实测',
          story_text: '<pre><code>python benchmark.py --model deepseek --task coding</code></pre>',
        },
        {
          objectID: '4',
          title: '望遠鏡で月を見る',
          story_text: 'I took several pictures of the moon with my telescope last night.',
        },
        { objectID: '5', title: 'DeepSeek（深度求索） benchmarks' },
        {
          objectID: '6',
          title: 'DeepSeek（调用示例） JavaScript',
          story_text: '<pre><code>for (const item of this.models) this.test(item)</code></pre>',
        },
      ],
      nbHits: 6,
    }),
    'https://hn.algolia.com/api/v1/search_by_date?tags=front_page',
  )
  assert.deepEqual(
    stories.map(row => row.language),
    ['zh', 'en', 'zh', 'ja', 'zh', 'zh'],
  )
})

test('HN 短英文标题含中文专名、正文为英语时不能绕过中文原稿限制', t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const topic = db.putTopic({ ...ai, languages: ['zh'] })
  const entries = parseFeed(
    JSON.stringify({
      nbHits: 3,
      hits: [
        { objectID: '51', title: 'I tested DeepSeek (深度求索) on long documents' },
        { objectID: '52', title: 'DeepSeek 与 ChatGPT 的长文档实测' },
        {
          objectID: '53',
          title: 'DeepSeek (深度求索) benchmarks',
          story_text: 'I tested this language model on long documents and compared its output to ChatGPT.',
        },
      ],
    }),
    'https://hn.algolia.com/api/v1/search_by_date?tags=front_page',
  )
  db.ingest('hacker-news', entries)
  assert.deepEqual(
    db.stories({ topicId: topic.id }).map(s => s.origins[0].externalId),
    ['52'],
  )
  assert.deepEqual(
    entries.map(o => o.language),
    ['en', 'zh', 'en'],
  )
})

test('普通栏目不按抽奖赠品归类；保留真正的实测以及明确订阅抽奖的选择', () => {
  const telescope = {
    ...parseRule('关注望远镜'),
    id: 't',
    enabled: true,
    languages: ['zh'],
    includeTranslatedPosts: true,
  }
  const prizes = { ...parseRule('关注抽奖'), id: 'prize', enabled: true }
  const item = {
    kind: 'E',
    sourceId: 'v2ex',
    sourceName: 'V2EX',
    title: '摄影社周末聚会，抽奖送望远镜',
    excerpt: '',
    language: 'zh',
    discoveredAt: now,
  }
  assert.deepEqual(evaluate(item, [telescope, prizes], [], now).topicIds, ['prize'])
  assert.deepEqual(
    evaluate({ ...item, excerpt: '望远镜附带收纳包，活动当天领取。' }, [telescope], [], now).topicIds,
    [],
  )
  assert.deepEqual(
    evaluate(
      { ...item, title: '回馈读者，评论送 Claude 额度', excerpt: '可用于 Claude API 调用和工具测试。' },
      [ai],
      [],
      now,
    ).topicIds,
    [],
  )
  const translated = {
    ...item,
    language: 'en',
    title: 'Photography meetup with a telescope giveaway',
    translation: { title: item.title, excerpt: '' },
  }
  assert.deepEqual(evaluate(translated, [telescope, prizes], [], now).topicIds, ['prize'])
  assert.deepEqual(evaluate({ ...item, title: '望远镜实测，抽奖送支架' }, [telescope], [], now).topicIds, ['t'])
  assert.deepEqual(
    evaluate({ ...item, title: '摄影周末聚会', excerpt: '这次活动附赠望远镜。' }, [telescope], [], now)
      .topicIds,
    [],
  )
  assert.deepEqual(evaluate(translated, [{ ...telescope, include: ['telescope'] }], [], now).topicIds, [])
  const review = { ...item, language: 'en', title: 'Telescope field report with a mug giveaway' }
  assert.deepEqual(
    evaluate(review, [{ ...telescope, include: ['telescope'], languages: [] }], [], now).topicIds,
    ['t'],
  )
})

test('AI 主题纳入针对模型行为的问题，排除同名信用卡和以助手为卖点的耳机', () => {
  const titles = [
    'Why does Claude give me different answers every time?',
    'Gemini credit card privacy test',
    'New earbuds with an AI assistant',
  ]
  const hits = titles.map(
    title =>
      evaluate(
        {
          kind: 'D',
          sourceId: 'reddit',
          sourceName: 'Reddit',
          title,
          excerpt: '',
          language: 'en',
          discoveredAt: now,
        },
        [ai],
        [],
        now,
      ).topicIds,
  )
  assert.deepEqual(hits, [['ai'], [], []])
})

test('按主题选择中文译帖，原稿语种、出处、排除、暂停和模型否决仍有效', t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const topic = db.putTopic({ ...parseRule('关注望远镜'), enabled: true, languages: ['zh'] })
  const post = db.ingest('reddit', [original('a', 'Polar telescope setup')]).newIds[0]
  const media = db.ingest('ars-technica', [original('b', 'Observatory opens today')]).newIds[0]
  const opt = { ...topic, includeTranslatedPosts: true }
  db.putTopic(opt)
  const list = () => db.stories({ topicId: topic.id }).map(s => s.id)
  assert.deepEqual(list(), [])
  for (const id of [post, media]) {
    const o = db.story(id)!.origins[0]
    db.saveTranslation(o, { title: '极地望远镜', excerpt: '', model: 'test', ref: o.id, generatedAt: now })
  }
  assert.deepEqual(list(), [post])
  assert.deepEqual(db.story(media)?.topicIds, [])
  assert.deepEqual(db.story(post)?.topicIds, [topic.id])
  for (const changes of [
    { includeTranslatedPosts: false },
    { languages: ['ja'] },
    { sourceIds: ['v2ex'] },
    { exclude: ['极地'] },
    { eventTypes: ['召回'] },
    { regions: ['美国'] },
    { enabled: false },
  ]) {
    db.putTopic({ ...opt, ...changes })
    assert.deepEqual(list(), [], JSON.stringify(changes))
  }
  db.putTopic(opt)
  const screen = { importance: 50, relevance: 0, category: '其他', offTopic: [topic.id] }
  db.saveScreen(post, screen, 1, [opt])
  assert.deepEqual(list(), [])
  db.putTopic({ ...opt, include: ['极地望远镜'] })
  assert.deepEqual(list(), [post])
  db.ingest('reddit', [original('a', 'The new polar telescope setup')])
  assert.deepEqual(list(), [])
})

test('译帖选择可通过 IPC、重启和关闭，旧版的主题 JSON 保持兼容', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-topic-'))
  const file = join(dir, 'library.sqlite')
  let db = new Library(file)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const topic: Topic = { ...ai, languages: ['中文'], includeTranslatedPosts: true }
  const saved = db.putTopic(validateInput('putTopic', topic))
  assert.equal(validateOutput('putTopic', saved).includeTranslatedPosts, true)
  db.close()
  db = new Library(file)
  assert.equal(db.topics()[0].includeTranslatedPosts, true)
  const old = new DatabaseSync(file, { readOnly: true })
  try {
    assert.deepEqual(JSON.parse(String(old.prepare('select value from topics').get()?.value)), {
      ...ai,
      languages: ['中文'],
    })
  } finally {
    old.close()
  }
  db.putTopic({ ...topic, includeTranslatedPosts: false })
  assert.ok(!db.topics()[0].includeTranslatedPosts)
  db.putTopic(topic)
  db.deleteTopic(topic.id)
  db.putTopic({ ...ai, languages: ['zh'] })
  assert.ok(!db.topics()[0].includeTranslatedPosts)
})

test('新到的无关帖不会挤掉关注主题的待译原稿，补译同样优先且不绕过停用和隐藏', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  db.putTopic({ ...ai, languages: ['zh'], includeTranslatedPosts: true })
  const post = db.ingest('x', [original('x', 'OpenAI releases new model')]).newIds[0]
  const other = db.ingest('reddit', [original('r', 'An overview of coastal weather')]).newIds[0]
  const first = async (ids: string[]) => (await db.pendingTranslations(ids, 1)).map(o => o.externalId)
  assert.deepEqual(await first([post, other]), ['x'])
  assert.deepEqual(await first([other]), ['x'])
  db.changeSource('x', { enabled: false })
  assert.deepEqual(await first([post, other]), ['r'])
  db.changeSource('x', { enabled: true })
  db.act(post, 'dismiss', true)
  assert.deepEqual(await first([post, other]), ['r'])
})
