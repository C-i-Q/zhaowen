import { test } from 'node:test'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import type { HttpResult } from '../src/main/network.ts'

export function response(
  url: string,
  status: number,
  text: string,
  headers: Record<string, string> = {},
): HttpResult {
  return { url, status, headers, bytes: Buffer.from(text), text: () => text }
}
const rss =
  '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>测试订阅</title><item><title>仅供测试的文章</title><link>https://example.org/press</link><description>可供本地测试的来源正文。</description></item></channel></rss>'

test('普通订阅在排队或返回期间停用后不再请求、写入或推进游标', async t => {
  const { Library } = await import('../src/main/library.ts')
  const { Collector } = await import('../src/main/sync.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const a = db.addSource({ kind: 'G', name: '订阅甲', url: 'https://example.org/a.rss' })
  const b = db.addSource({ kind: 'G', name: '订阅乙', url: 'https://example.org/b.rss' })
  const requests: string[] = []
  const collector = new Collector(db, async url => {
    requests.push(url)
    db.changeSource(a.id, { enabled: false })
    db.changeSource(b.id, { enabled: false })
    return response(url, 200, rss, { etag: 'new' })
  })
  const result = await collector.run([a, b])
  assert.deepEqual(requests, [a.url])
  assert.deepEqual(
    [result.added, result.succeeded, result.failed, db.cursor(a.id), db.cursor(b.id), db.stories().length],
    [0, 0, 0, undefined, undefined, 0],
  )
})

test('GitHub 项目、发布目录和发布页可直接试读公开 REST 列表；手动提供的 Atom 原址保留', async () => {
  const { sourceUrl } = await import('../src/main/sync.ts')
  const api = 'https://api.github.com/repos/nodejs/node/releases?per_page=20'
  for (const path of ['', '/', '.git', '/releases', '/releases/', '/releases/tag/v24.0.0', '/releases/latest'])
    assert.equal(sourceUrl('https://github.com/nodejs/node' + path), api)
  const atom = 'https://github.com/nodejs/node/releases.atom'
  assert.equal(sourceUrl(atom), atom)
  assert.equal(sourceUrl(api), api)
})
test('部分失败不影响其他来源，无效正文与限流均不推进同步游标，304 保留已有条目', async t => {
  assert.ok(existsSync('src/main/sync.ts'), '还不能按来源更新')
  const { Library } = await import('../src/main/library.ts')
  const { Collector } = await import('../src/main/sync.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const [a, b] = db.sources().filter(s => s.enabled && (s.kind === 'B' || s.kind === 'C'))
  const now = Date.now()
  const collect = new Collector(db, async url =>
    response(url, url === a.url ? 200 : 429, rss, { etag: '"123"', 'retry-after': '60' }),
  )
  const result = await collect.run([a, b], now)
  assert.equal(result.succeeded, 1)
  assert.equal(result.failed, 1)
  assert.equal(result.added, 1)
  assert.equal(db.source(a.id)?.lastSuccess, now)
  assert.equal(db.source(b.id)?.status, 'limited')
  assert.equal(db.source(b.id)?.lastSuccess, undefined)
  assert.equal(db.cursor(a.id)?.etag, '"123"')
  const broken = new Collector(db, async url => response(url, 200, '<rss><item>oops', { etag: '"456"' }))
  await broken.run([db.source(a.id)!], now + 600_000)
  assert.equal(db.source(a.id)?.status, 'failed')
  assert.equal(db.source(a.id)?.lastSuccess, now)
  assert.equal(db.cursor(a.id)?.etag, '"123"')
  const unchanged = new Collector(db, async (url, options) =>
    response(url, options?.headers?.['If-None-Match'] === '"123"' ? 304 : 412, ''),
  )
  await unchanged.run([db.source(a.id)!], now + 1200_000)
  assert.equal(db.source(a.id)?.status, 'unchanged')
  assert.equal(db.source(a.id)?.lastSuccess, now + 1200_000)
  assert.equal(db.stories().length, 1)
})
test('网站发现并实际试抓订阅；非订阅网页有可操作的错误信息', async t => {
  assert.ok(existsSync('src/main/sync.ts'), '未实现发现和试抓')
  const { Library } = await import('../src/main/library.ts')
  const { Collector } = await import('../src/main/sync.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const collector = new Collector(db, async url =>
    response(
      url,
      200,
      url.endsWith('.rss')
        ? rss
        : url.endsWith('empty')
          ? '<html><head></head></html>'
          : '<html><head><link rel="alternate" type="application/rss+xml" href="/feed.rss"></head></html>',
    ),
  )
  const found = await collector.inspect('https://example.org/')
  assert.equal(found.url, 'https://example.org/feed.rss')
  assert.equal(found.count, 1)
  assert.equal(db.stories().length, 0)
  await assert.rejects(() => collector.inspect('https://example.org/empty'), /订阅|RSS|搜索/)
})

test('重叠时间窗外的已知旧稿仍可修订，保留收藏和原时间，不导入无关旧稿或倒退游标', async t => {
  const { Library } = await import('../src/main/library.ts')
  const { Collector } = await import('../src/main/sync.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const source = db.source('nasa')!
  const article = (id: string, day: number, excerpt: string) =>
    `<item><title>观测记录 ${id}</title><link>https://example.org/record/${id}</link><description>${excerpt}</description><pubDate>${new Date(Date.UTC(2027, 0, day)).toUTCString()}</pubDate></item>`
  let feed = article('1', 1, '待复核') + article('2', 5, '最近的内容')
  const collector = new Collector(db, async url =>
    response(url, 200, `<rss version="2.0"><channel>${feed}</channel></rss>`),
  )
  await collector.run([source], Date.UTC(2027, 0, 5))
  const original = db.stories().find(s => s.excerpt === '待复核')!
  db.act(original.id, 'save', true)
  feed = article('1', 1, '复核已完成') + article('3', 1, '历史归档')
  const revision = await collector.run([source], Date.UTC(2027, 0, 6))
  assert.deepEqual(revision.changed, [original.id])
  assert.equal(db.stories({ mode: 'saved' })[0].excerpt, '复核已完成')
  assert.equal(db.story(original.id)?.time, Date.UTC(2027, 0, 1))
  assert.equal(db.stories().length, 2)
  assert.equal(db.cursor(source.id)?.latest, Date.UTC(2027, 0, 5))
})
