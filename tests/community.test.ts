import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Library } from '../src/main/library.ts'
import { Collector } from '../src/main/sync.ts'
import { validateOutput } from '../src/shared/contract.ts'

const ids = [
  'hacker-news',
  'x',
  'reddit',
  'youtube',
  'github-issues',
  'bilibili',
  'v2ex',
  'emacs-china',
  'opensuse-cn',
  'sspai',
  'oschina',
  'weibo',
  'zhihu',
  'xiaohongshu',
  'wechat',
]
const now = Date.now()
function result(url: string, data: unknown) {
  const body = typeof data === 'string' ? data : JSON.stringify(data)
  return { url, status: 200, bytes: Buffer.from(body), text: () => body, headers: {} }
}

test('新库社区全部默认启用，升级补开旧默认值，此后停用不被重启覆盖', t => {
  const dir = mkdtempSync(join(tmpdir(), 'chaowen-community-'))
  const path = join(dir, 'app.sqlite')
  let db = new Library(path)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert.deepEqual(
    db
      .sources()
      .filter(s => ['D', 'E'].includes(s.kind) && s.enabled)
      .map(s => s.id)
      .sort(),
    [...ids].sort(),
  )
  for (const id of ['hacker-news', 'oschina', 'sspai', 'ithome']) db.changeSource(id, { enabled: false })
  db.set('communityDefaults', undefined)
  db.updatePrefs({ search: { enabled: false, endpoint: '', engine: 'brave', days: 5 } })
  db.close()
  db = new Library(path)
  assert.ok(ids.every(id => db.source(id)?.enabled))
  assert.equal(db.source('ithome')?.enabled, false)
  assert.equal(db.prefs().search.enabled, false)
  assert.equal(db.prefs().search.engine, 'brave')
  db.changeSource('hacker-news', { enabled: false })
  db.changeSource('x', { enabled: false })
  db.close()
  db = new Library(path)
  assert.equal(db.source('x')?.enabled, false)
  assert.equal(db.source('hacker-news')?.enabled, false)
})

test('不启用搜索或模型，X、Reddit、YouTube 只收真实分享链接，保留讨论 ID', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const links = [
    'https://x.com/OpenAI/status/12345',
    'https://www.reddit.com/r/MachineLearning/comments/abcd/post/',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://x.com/follow',
    'https://x.com.evil.org/user/status/124',
    'https://x.com/user/status/44?token=private',
    'https://www.reddit.com/r/News/',
    'https://www.reddit.com/r/News/comments/abc/story/def/',
    'https://www.reddit.com/r/News/comments/abc/archive.rss',
    'https://www.reddit.com/r/News/s/abc/tail',
    'https://www.youtube.com/@channel',
  ]
  const sources = ['x', 'reddit', 'youtube'].map(id => db.source(id)!)
  assert.ok(sources.every(s => s?.enabled))
  const c = new Collector(db, async url =>
    result(url, {
      nbHits: links.length,
      hits: links.map((link, i) => ({
        url: link,
        objectID: String(i + 1),
        title: `Shared article ${i}`,
        author: 'sharer',
        created_at_i: Math.floor(now / 1000),
      })),
    }),
  )
  await c.run(sources, now)
  const stories = validateOutput('list', db.stories())
  const items = stories.flatMap(s => s.origins).sort((a, b) => a.externalId.localeCompare(b.externalId))
  assert.deepEqual(
    items.map(o => [o.sourceId, o.url, o.externalId]),
    [
      ['x', links[0], '1'],
      ['reddit', links[1], '2'],
      ['youtube', links[2], '3'],
    ],
  )
  assert.ok(items.every(o => o.author?.includes('Hacker News') && !o.excerpt))
})

test('GitHub 只取指定项目公开 Issue；B 站与 V2EX 的数字 ID 可用于读回复', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const sources = ['github-issues', 'bilibili', 'v2ex'].map(id => db.source(id)!)
  assert.ok(sources.every(s => s?.enabled))
  const c = new Collector(db, async url => {
    if (url.includes('github.com'))
      return result(url, [
        {
          title: 'Launch on Windows',
          number: 12,
          html_url: 'https://github.com/openai/codex/issues/12',
          created_at: '2026-11-10T21:10:00Z',
          user: { login: 'somebody' },
          body: 'Steps to reproduce',
        },
        { title: 'PR', number: 2, pull_request: {}, html_url: 'https://github.com/openai/codex/pull/2' },
      ])
    if (url.includes('bilibili.com'))
      return result(url, {
        code: 0,
        data: {
          list: [
            {
              aid: 14,
              bvid: 'BV11v2CzwELh',
              title: '软件开发经验',
              desc: '简介',
              owner: { name: '作者' },
              pubdate: 1700000000,
            },
          ],
        },
      })
    return result(url, [
      { id: 31, title: '社区主题', content: '内容', member: { username: 'developer' }, created: 1700000000 },
    ])
  })
  await c.run(sources, now)
  assert.deepEqual(
    db
      .stories()
      .flatMap(s => s.origins.map(o => o.externalId))
      .sort(),
    ['12', '14', '31'],
  )
  assert.equal(
    db
      .stories()
      .flatMap(s => s.origins)
      .find(o => o.sourceId === 'github-issues')?.excerpt,
    'Steps to reproduce',
  )
})

test('中文平台按站点及帖子路径过滤公开索引，索引日期不当成发布日，错误页不推进游标', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const source = db.source('zhihu')
  assert.ok(source?.enabled)
  const links = [
    'https://www.zhihu.com/question/123/answer/456',
    'https://www.zhihu.com/',
    'https://zhihu.com.evil.org/question/11',
    'https://zhuanlan.zhihu.com/p/933',
    'https://www.zhihu.com/people/author',
  ]
  const rss = `<rss version="2.0"><channel><title>索引</title>${links.map((url, i) => `<item><title>问题 ${i}</title><link>${url}</link><pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate></item>`).join('')}</channel></rss>`
  const c = new Collector(db, async url => result(url, rss))
  await c.run([source], now)
  const origins = db.stories().flatMap(s => s.origins)
  assert.deepEqual(origins.map(o => o.url).sort(), [links[0], links[3]].sort())
  assert.ok(origins.every(o => !o.publishedAt))
  const bad = new Collector(db, async url => result(url, '<html>not a feed</html>'))
  await bad.run([source], now + 1000)
  assert.equal(db.source('zhihu')?.status, 'failed')
  assert.equal(db.cursor('zhihu')?.checked, now)
})

test('社区在等待请求和返回期间被关闭时，跳过请求或丢弃结果，不推进游标', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const source = db.source('v2ex')!
  let calls = 0
  const c = new Collector(db, async url => {
    calls++
    db.changeSource('v2ex', { enabled: false })
    return result(url, [{ id: 45, title: '停用后不应加入', content: '不要入库' }])
  })
  const report = await c.run([source], now)
  await c.run([source], now + 10)
  assert.deepEqual([calls, report.added, db.cursor('v2ex'), db.stories().length], [1, 0, undefined, 0])
})
