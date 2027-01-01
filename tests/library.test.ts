import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

test('内置来源更换官方入口时保留启停和阅读库，旧地址的游标不发给新地址', async t => {
  const { Library } = await import('../src/main/library.ts')
  const dir = mkdtempSync(join(tmpdir(), 'zhaowen-migrate-'))
  const path = join(dir, 'test.sqlite')
  const before = new Library(path)
  const id = 'github-node-releases'
  const previous = 'https://github.com/nodejs/node/releases.atom'
  before.changeSource(id, {
    url: previous,
    enabled: true,
    status: 'success',
    lastAttempt: now,
    lastSuccess: now,
    count: 2,
  })
  before.setCursor(id, { etag: 'old-endpoint', latest: now, checked: now })
  const saved = before.ingest(id, [make('old', 'Node.js version 24')]).newIds[0]
  before.act(saved, 'save', true)
  before.close()
  const after = new Library(path)
  t.after(() => {
    after.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert.equal(after.source(id)?.url, 'https://api.github.com/repos/nodejs/node/releases?per_page=20')
  assert.equal(after.source(id)?.enabled, true)
  assert.equal(after.source(id)?.lastAttempt, undefined)
  assert.equal(after.cursor(id), undefined)
  assert.equal(after.stories({ mode: 'saved' })[0].id, saved)
})

test('收藏与原文写入 SQLite，在中文空格目录重启后可以离线阅读', async t => {
  assert.ok(existsSync('src/main/library.ts'), '尚无持久化阅读库')
  const { Library } = await import('../src/main/library.ts')
  const dir = mkdtempSync(join(tmpdir(), '朝闻 阅读库 '))
  const path = join(dir, 'news.sqlite')
  const store = new Library(path)
  const source = store.sources().find(s => s.enabled && s.kind === 'B')!
  assert.ok(source)
  const now = Date.parse('2026-10-22T09:00:00Z')
  const item = {
    title: '测试专用的离线条目',
    url: 'https://news.example.org/item?a=2&utm_source=rss',
    excerpt: '测试专用摘录',
    externalId: 'test-1',
    publishedAt: now - 3600_000,
  }
  store.ingest(source.id, [item], now)
  store.ingest(source.id, [item], now + 1)
  assert.equal(store.stories().length, 1)
  const [story] = store.stories()
  assert.ok(story)
  store.act(story.id, 'save', true, now)
  store.act(story.id, 'read', true, now)
  store.close()

  const reopened = new Library(path)
  t.after(() => {
    reopened.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const stories = reopened.stories()
  assert.equal(stories.length, 1)
  assert.equal(stories[0].id, story.id)
  assert.equal(stories[0].savedAt, now)
  assert.equal(stories[0].readAt, now)
  assert.equal(stories[0].origins[0].url, item.url)
  assert.equal(stories[0].origins[0].canonical, 'https://news.example.org/item?a=2')
  assert.equal(stories[0].origins[0].excerpt, '测试专用摘录')
  assert.equal(stories[0].origins[0].publishedAt, now - 3600_000)
})

const now = Date.now()
const make = (id: string, title: string, publishedAt = now) => ({
  externalId: id,
  url: `https://example.org/${id}`,
  title,
  excerpt: '本条仅用于自动化测试，摘录保留在单独的内存数据库。',
  publishedAt,
})

test('合并多篇原文，重复抓取不改变版本，追踪保留新增进展', async t => {
  assert.ok(existsSync('src/main/library.ts'), '没有事件存储')
  const { Library } = await import('../src/main/library.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const [first, second] = db.sources()
  const item = make('a', '星云书架 3.2 正式发布，新增离线阅读')
  db.ingest(first.id, [item], now)
  const id = db.stories()[0].id
  db.act(id, 'track', true, now)
  const another = make('b', '星云书架 3.2 正式发布，新增离线阅读！')
  db.ingest(second.id, [another], now + 1000)
  const linked = db.story(id)!
  assert.equal(linked.origins.length, 2)
  db.ingest(second.id, [another], now + 2000)
  assert.equal(db.story(id)?.revision, linked.revision)
  db.ingest(second.id, [make('c', '星云书架 3.3 正式发布，新增离线阅读', now + 3000)], now + 3000)
  assert.equal(db.stories().length, 2)
  assert.equal(db.story(id)?.trackedAt, now)
  assert.equal(db.story(id)?.progress.at(-1)?.title, '星云书架 3.3 正式发布，新增离线阅读')
  assert.notEqual(db.story(id)?.progress.at(-1)?.storyId, id)
})

test('移除自定义源不会删除离线原文，规则重评、重置学习和清历史彼此独立', async t => {
  assert.ok(existsSync('src/main/library.ts'), '没有反馈与主题管理')
  const { Library } = await import('../src/main/library.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const source = db.addSource({ name: '测试订阅', url: 'https://example.net/test.rss', kind: 'G' })
  db.ingest(source.id, [make('x', '天文望远镜采集星云图像')], now)
  const id = db.stories()[0].id
  const topic = db.putTopic({
    name: '天文',
    prompt: '看天文',
    include: ['天文'],
    exclude: [],
    eventTypes: [],
    regions: [],
    languages: [],
    sourceIds: [],
    intervalMinutes: 60,
    enabled: true,
  })
  assert.deepEqual(db.story(id)?.topicIds, [topic.id])
  db.act(id, 'dismiss', true, now)
  assert.ok(db.story(id)?.dismissedAt)
  db.act(id, 'dismiss', false, now)
  assert.equal(db.signals().length, 0)
  db.act(id, 'save', true, now)
  db.act(id, 'read', true, now)
  assert.ok(db.signals().length)
  db.resetSignals()
  assert.deepEqual(db.signals(), [])
  assert.equal(db.topics().length, 1)
  db.clearHistory()
  db.removeSource(source.id)
  assert.ok(!db.sources().find(s => s.id === source.id))
  assert.equal(db.story(id)?.readAt, undefined)
  assert.equal(db.story(id)?.savedAt, now)
  assert.equal(db.story(id)?.origins[0].sourceName, '测试订阅')
  assert.equal(db.stories({ mode: 'search', q: '测试订阅' }).length, 1)
  db.putTopic({ ...topic, enabled: false })
  assert.deepEqual(db.story(id)?.topicIds, [])
  db.deleteTopic(topic.id)
  assert.equal(db.topics().length, 0)
})

test('非法地址不入库，缺日期保留发现时间，旧报道不冒充最新消息', async t => {
  assert.ok(existsSync('src/main/library.ts'), '没有条目过滤')
  const { Library } = await import('../src/main/library.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const s = db.sources()[0]
  db.ingest(
    s.id,
    [
      { ...make('bad', '非法地址'), url: 'javascript:alert(1)' },
      { ...make('nodate', '缺少时间的稿件'), publishedAt: undefined },
      make('old', '很早以前的稿件', now - 86400000 * 8),
    ],
    now,
  )
  assert.equal(db.stories().length, 2)
  assert.equal(db.stories()[0].origins[0].publishedAt, undefined)
  assert.equal(db.stories()[0].origins[0].discoveredAt, now)
  assert.equal(db.stories()[1].time, now - 86400000 * 8)
})

test('饱和的负反馈撤销后恢复旧权重；手动修改优先；关闭学习不生成新信号', async t => {
  const { Library } = await import('../src/main/library.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const id = db.ingest(db.sources()[0].id, [make('score', 'PostgreSQL 数据库更新')], now).newIds[0]
  db.editSignal('关键词：postgresql', -9)
  db.act(id, 'dismiss', true)
  assert.equal(db.signals().find(s => s.key === '关键词：postgresql')?.weight, -10)
  db.act(id, 'dismiss', false)
  assert.equal(db.signals().find(s => s.key === '关键词：postgresql')?.weight, -9)
  db.act(id, 'save', true)
  db.editSignal('关键词：postgresql', 1)
  db.act(id, 'save', false)
  assert.equal(db.signals().find(s => s.key === '关键词：postgresql')?.weight, 1)
  db.updatePrefs({ learning: false })
  db.resetSignals()
  db.act(id, 'save', true)
  assert.deepEqual(db.signals(), [])
})

test('模型合并必须保留所有来源，保护用户已操作的事件，并且不得合并版本冲突', async t => {
  const { Library } = await import('../src/main/library.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  assert.equal(typeof db.mergeSuggested, 'function', '尚未启用模型辅助合并')
  const [a, b, c] = db.sources()
  const first = db.ingest(a.id, [make('m1', 'Orchard editor version 3.2 launched with a new reader')], now)
    .newIds[0]
  const other = db.ingest(b.id, [make('m2', 'Orchard 3.2 推出新的编辑器阅读模式')], now).newIds[0]
  const next = db.ingest(c.id, [make('m3', 'Orchard 3.3 跨平台阅读功能开放')], now).newIds[0]
  db.act(first, 'save', true, now)
  assert.equal(db.mergeSuggested(first, other, now), false)
  assert.equal(db.mergeSuggested(next, first, now), false)
  assert.equal(db.mergeSuggested(other, first, now), true)
  assert.equal(db.stories().length, 2)
  assert.equal(db.story(first)?.origins.length, 2)
  assert.equal(db.story(first)?.savedAt, now)
  assert.equal(db.story(other)?.id, first)
})

test('稳定 GUID 的稿件迁移网址并修题时，保留原链接并沿用原收藏', async t => {
  const { Library } = await import('../src/main/library.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const a = make('guid-1', '资料发布记录')
  const id = db.ingest('ithome', [a], now).newIds[0]
  db.act(id, 'save', true, now)
  const b = { ...a, url: 'https://example.org/moved', title: '试验数据和补充说明' }
  db.ingest('ithome', [b], now + 1000)
  assert.equal(db.stories().length, 1)
  assert.equal(db.story(id)?.title, b.title)
  assert.equal(db.story(id)?.savedAt, now)
  assert.deepEqual(
    db
      .story(id)
      ?.origins.map(o => o.url)
      .sort(),
    [a.url, b.url].sort(),
  )
})

test('模型翻译的中文也能匹配主题；语言与排除仍按原主题生效', async t => {
  const { Library } = await import('../src/main/library.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const rule = db.putTopic({
    name: '天文望远镜',
    prompt: '关注望远镜',
    include: ['望远镜'],
    exclude: ['推广'],
    eventTypes: [],
    regions: [],
    languages: ['en'],
    sourceIds: [],
    intervalMinutes: 60,
    enabled: true,
  })
  const id = db.ingest(
    'nasa',
    [
      {
        ...make('translation', 'New orbiting telescope instrumentation'),
        language: 'en',
        excerpt: 'A telescope is in orbit.',
      },
    ],
    now,
  ).newIds[0]
  const base = db.story(id)!
  assert.equal(base.topicIds.length, 0)
  db.saveScreen(id, {
    category: '天文',
    importance: 90,
    relevance: 92,
    snippet: {
      model: 'test',
      title: '新望远镜开始观测',
      summary: { text: '望远镜正在轨道上。', refs: [base.origins[0].id] },
    },
  })
  assert.deepEqual(db.story(id)?.topicIds, [rule.id])
  db.putTopic({ ...rule, languages: ['zh'] })
  assert.deepEqual(db.story(id)?.topicIds, [])
  db.putTopic({ ...rule, exclude: ['轨道'] })
  assert.equal(db.story(id)?.excluded, true)
})

test('分主题翻页经过排除与隐藏筛选，不让前一页被隐藏的结果占用名额', async t => {
  const { Library } = await import('../src/main/library.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const topic = db.putTopic({
    name: '演示领域',
    prompt: '',
    include: ['领域'],
    exclude: [],
    eventTypes: [],
    regions: [],
    languages: [],
    sourceIds: [],
    intervalMinutes: 60,
    enabled: true,
  })
  const rows = Array.from({ length: 175 }, (_, i) => make(String(i), `${i} 号领域短讯`, now - i * 1000))
  db.ingest('ithome', rows, now)
  const first = db.stories({ topicId: topic.id, limit: 2 })
  db.act(first[0].id, 'dismiss', true)
  assert.deepEqual(
    db.stories({ mode: 'home', topicId: topic.id, limit: 2 }).map(s => s.title),
    ['1 号领域短讯', '2 号领域短讯'],
  )
  assert.deepEqual(
    db.stories({ mode: 'home', topicId: topic.id, offset: 133, limit: 2 }).map(s => s.title),
    ['134 号领域短讯', '135 号领域短讯'],
  )
  assert.equal(
    db.stories({ mode: 'search', q: '0 号领域短讯' }).some(s => s.id === first[0].id),
    true,
  )
})
