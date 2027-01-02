import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Library } from '../src/main/library.ts'
import { validateInput, validateOutput } from '../src/shared/contract.ts'
import { NetworkError } from '../src/main/network.ts'
import { createPublicRequest } from '../src/main/public-network.ts'
import { Collector } from '../src/main/sync.ts'
import { parseRule } from '../src/shared/interest.ts'
import { buildBrief, edition } from '../src/shared/edition.ts'

const now = Date.now()
async function service() {
  assert.ok(existsSync('src/main/discussion.ts'), '还不能读取社区评论')
  return import('../src/main/discussion.ts')
}
function add(db: Library, source: string, externalId: string, url: string, title: string, at = now) {
  const id = db.ingest(source, [{ externalId, title, url, excerpt: '', publishedAt: at }], now).changed[0]
  return db.story(id)!.origins.find(o => o.sourceId === source)!
}
function response(url: string, data: unknown, status = 200) {
  const body = JSON.stringify(data)
  return { url, status, bytes: Buffer.from(body), text: () => body, headers: {} }
}
const hn = {
  id: 12,
  type: 'story',
  children: [
    {
      id: 13,
      type: 'comment',
      author: 'alice',
      parent_id: 12,
      text: '<p>One &amp; two</p><script>unsafe</script>',
      created_at_i: 1600000000,
    },
    { id: 14, type: 'comment', parent_id: 12, author: 'bob', text: null },
  ],
}

test('关注主题混排时按出处匹配、按事件去重，分页和隐藏均在筛选后计算', t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const topic = db.putTopic({ ...parseRule('关注货运'), include: ['truck', '货运'], enabled: true })
  add(db, 'ithome', '11', 'https://example.org/press', '火箭升空')
  add(db, 'ithome', '12', 'https://example.org/original', '电动货车引进', now - 100)
  const merged = add(db, 'hacker-news', '12', 'https://example.org/original', 'New truck', now - 100)
  add(db, 'v2ex', '123', 'https://www.v2ex.com/t/123', '货运调度程序的使用经验', now - 200)
  const other = add(db, 'hacker-news', '16', 'https://example.org/day', 'Ocean report', now - 50)
  const query = validateInput('list', { mode: 'home', topicId: topic.id, limit: 1, offset: 1 })
  assert.deepEqual(
    db.stories(query).map(s => s.title),
    ['货运调度程序的使用经验'],
  )
  assert.equal(db.stories({ ...query, offset: 0 })[0].id, db.owner(merged.id)?.id)
  assert.deepEqual(
    db.stories({ mode: 'home', limit: 2, offset: 1 }).map(s => s.title),
    ['电动货车引进', '货运调度程序的使用经验'],
  )
  assert.equal(db.stories({ mode: 'search', q: 'Ocean' })[0].id, db.owner(other.id)?.id)
  db.act(db.owner(merged.id)!.id, 'dismiss', true)
  assert.deepEqual(
    db.stories({ topicId: topic.id }).map(s => s.title),
    ['货运调度程序的使用经验'],
  )
})

test('有关注时无关社区热帖不占首页名额，速览与新简报保留相关帖子；无关注可读公开更新', t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const older = add(db, 'v2ex', '12', 'https://www.v2ex.com/t/12', '电池回收技术实测', now - 6000)
  const other = add(db, 'v2ex', '15', 'https://www.v2ex.com/t/15', '热门摄影技巧')
  const relevant = db.owner(older.id)!.id
  const unrelated = db.owner(other.id)!.id
  assert.equal(db.stories({ limit: 1 })[0].id, unrelated)
  db.act(unrelated, 'save', true)
  db.putTopic({ ...parseRule('关注电池回收'), enabled: true })
  const stories = db.stories({ limit: 1 }, now)
  assert.deepEqual(
    edition(stories, now).quick.map(s => s.id),
    [relevant],
  )
  assert.deepEqual(
    buildBrief(stories, now, 'morning', now - 86400_000)?.entries.map(e => e.id),
    [relevant],
  )
  assert.equal(db.stories({ mode: 'saved' })[0].id, unrelated)
  assert.equal(db.stories({ mode: 'search' }).length, 2)
})

test('列表 IPC 拒绝已移除的独立社区查询与平台筛选', () => {
  assert.throws(() => validateInput('list', { mode: 'community' }))
  assert.throws(() => validateInput('list', { mode: 'home', sourceId: 'hacker-news' }))
})

test('社区 IPC 只接受本机出处 UUID，不接受网址、文件路径和额外参数', () => {
  const uuid = '806fc807-7ea4-48f2-9c95-ca0f95fb304b'
  for (const method of ['discussion', 'openDiscussion', 'translateDiscussion'] as const) {
    assert.equal(validateInput(method, uuid), uuid)
    for (const bad of ['https://example.org/', 'file:///test', '5', { id: uuid, url: 'https://example.org' }])
      assert.throws(() => validateInput(method, bad))
  }
})

test('同时打开同个 HN 讨论只读取一次，缓存支持离线重启与失败回退；回复不当作报道', async t => {
  const { Discussions, discussionUrl } = await service()
  const dir = mkdtempSync(join(tmpdir(), 'discuss-'))
  const file = join(dir, 'library.sqlite')
  let db = new Library(file)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const origin = add(db, 'hacker-news', '12', 'https://example.org/source', 'Report')
  assert.equal(discussionUrl(origin), 'https://news.ycombinator.com/item?id=12')
  const calls: string[] = []
  const reader = new Discussions(db, async url => {
    calls.push(url)
    return response(url, hn)
  })
  const [one, two] = await Promise.all([reader.read(origin.id, true, now), reader.read(origin.id, true, now)])
  assert.equal(one.status, 'ready')
  assert.deepEqual(validateOutput('discussion', two).comments, [
    { author: 'alice', text: 'One & two', time: 1600000000000 },
  ])
  assert.deepEqual(calls, ['https://hn.algolia.com/api/v1/items/12'])
  assert.equal(db.stories().length, 1)
  db.close()
  db = new Library(file)
  const reopened = new Discussions(db, async url => {
    calls.push(url)
    return response(url, { message: 'do not leak' }, 429)
  })
  const snapshot = await reopened.read(origin.id, false, now + 900000)
  assert.equal(snapshot.status, 'offline')
  assert.deepEqual(snapshot.comments, one.comments)
  db.changeSource('hacker-news', { enabled: false })
  assert.equal((await reopened.read(origin.id, true, now + 900000)).status, 'disabled')
  assert.equal(calls.length, 1)
  db.changeSource('hacker-news', { enabled: true })
  for (const time of [now + 900000, now + 910000]) {
    const limited = await reopened.read(origin.id, true, time)
    assert.equal(limited.status, 'limited')
    assert.deepEqual(limited.comments, one.comments)
    assert.doesNotMatch(JSON.stringify(limited), /do not leak/)
  }
  assert.equal(calls.length, 2)
})

test('X 原帖与分享区回复分开，直连失败后仅通过现有本机代理读取公开嵌入', async t => {
  const { Discussions } = await service()
  const db = new Library(':memory:')
  t.after(() => db.close())
  const origin = add(db, 'x', '12', 'https://x.com/test/status/9988', 'Sharing')
  const paths: string[] = []
  const send = createPublicRequest(
    () => 'fallback',
    async () => 'PROXY 127.0.0.1:7890',
    async (url, options) => {
      const u = new URL(url)
      if (u.hostname === 'hn.algolia.com') return response(url, hn)
      paths.push(u.hostname + ':' + Boolean(options?.proxy))
      if (!options?.proxy) throw new NetworkError('offline')
      return response(url, {
        url: origin.url,
        author_name: 'author',
        html: '<blockquote class="twitter-tweet"><p>Original</p></blockquote>',
      })
    },
  )
  const reader = new Discussions(db, send)
  const read = validateOutput('discussion', await reader.read(origin.id, true))
  assert.equal(read.platform, 'Hacker News')
  assert.deepEqual(read.post, { author: 'author', text: 'Original' })
  assert.equal(read.comments[0].author, 'alice')
  assert.deepEqual(paths, ['publish.x.com:false', 'publish.x.com:true'])
})

test('错帖及禁止访问不显示回复；不可用的公开嵌入不会丢掉第三方讨论', async t => {
  const { Discussions } = await service()
  const db = new Library(':memory:')
  t.after(() => db.close())
  const origin = add(db, 'x', '12', 'https://x.com/name/status/555', 'Interesting')
  const reader = new Discussions(db, async url =>
    url.includes('publish.x.com') ? response(url, {}, 403) : response(url, hn),
  )
  const partial = await reader.read(origin.id, true)
  assert.equal(partial.post, undefined)
  assert.equal(partial.comments.length, 1)
  assert.match(partial.message ?? '', /X/)
  const mismatch = add(db, 'hacker-news', '999', 'https://example.org/999', 'Different story')
  const wrong = await reader.read(mismatch.id, true)
  assert.equal(wrong.status, 'failed')
  assert.equal(wrong.comments.length, 0)
  const ordinary = add(db, 'zhihu', '14', 'https://www.zhihu.com/question/123', 'question')
  assert.equal((await reader.read(ordinary.id, true)).status, 'external')
  await assert.rejects(reader.read('806fc807-7ea4-48f2-9c95-ca0f95fb304b', true))
})

test('论坛只取同一主题的普通回复，保留前十条；项目评论及国内站点使用固定接口', async t => {
  const { Discussions } = await service()
  const db = new Library(':memory:')
  t.after(() => db.close())
  const forum = add(db, 'emacs-china', 'rss42', 'https://emacs-china.org/t/topic/42', '开发工具')
  const github = add(db, 'github-issues', '77', 'https://github.com/openai/codex/issues/77', 'Trouble report')
  const bili = add(db, 'bilibili', '45', 'https://www.bilibili.com/video/BV11v2CzwELh', '视频')
  const v2 = add(db, 'v2ex', '99', 'https://www.v2ex.com/t/99', '自由讨论')
  const data = new Map<string, unknown>([
    [
      'https://emacs-china.org/t/42.json',
      {
        id: 42,
        post_stream: {
          posts: Array.from({ length: 15 }, (_, i) => ({
            topic_id: 42,
            post_number: i + 1,
            post_type: i === 1 ? 2 : 1,
            username: 'user',
            cooked: `<p>楼层 ${i + 1}</p>`,
          })),
        },
      },
    ],
    [
      'https://api.github.com/repos/openai/codex/issues/77/comments?per_page=10',
      [
        {
          user: { login: 'dev' },
          body: 'Public reply',
          issue_url: 'https://api.github.com/repos/openai/codex/issues/77',
        },
      ],
    ],
    [
      'https://api.bilibili.com/x/v2/reply?type=1&sort=2&pn=1&oid=45',
      { code: 0, data: { replies: [{ member: { uname: '评论者' }, content: { message: '看过了' } }] } },
    ],
    [
      'https://www.v2ex.com/api/replies/show.json?topic_id=99',
      [{ member: { username: 'user' }, content: '谢谢' }],
    ],
  ])
  const reader = new Discussions(db, async url => response(url, data.get(url) ?? null))
  const discussion = await reader.read(forum.id, true)
  assert.equal(discussion.comments.length, 10)
  assert.equal(discussion.comments[0].text, '楼层 3')
  assert.equal((await reader.read(github.id, true)).comments[0].text, 'Public reply')
  assert.equal((await reader.read(bili.id, true)).comments[0].text, '看过了')
  assert.equal((await reader.read(v2.id, true)).comments[0].text, '谢谢')
})

test('拒绝明确指向其他文章或视频的评论，避免缓存到错误的出处', async t => {
  const { Discussions } = await service()
  const db = new Library(':memory:')
  t.after(() => db.close())
  const origins = [
    add(db, 'v2ex', '99', 'https://www.v2ex.com/t/99', '主题'),
    add(db, 'bilibili', '45', 'https://www.bilibili.com/video/BV11v2CzwELh', '视频'),
    add(db, 'hacker-news', '12', 'https://example.org/a', 'A post'),
  ]
  const reader = new Discussions(db, async url => {
    if (url.includes('v2ex'))
      return response(url, [{ topic_id: 100, member: { username: 'other' }, content: 'wrong' }])
    if (url.includes('bilibili'))
      return response(url, {
        code: 0,
        data: { replies: [{ oid: 46, member: { uname: 'other' }, content: { message: 'wrong' } }] },
      })
    return response(url, { ...hn, url: 'https://example.org/b' })
  })
  const out = await Promise.all(origins.map(o => reader.read(o.id, true)))
  assert.deepEqual(
    out.map(r => [r.status, r.comments.length]),
    [
      ['failed', 0],
      ['failed', 0],
      ['failed', 0],
    ],
  )
})

test('先读 HN 后合入 X，离线沿用同帖讨论，联网补 X 原文，原作者不会串到 HN', async t => {
  const { Discussions } = await service()
  const db = new Library(':memory:')
  t.after(() => db.close())
  const link = 'https://x.com/name/status/555'
  const first = add(db, 'hacker-news', '12', link, 'Sharing')
  const calls: string[] = []
  const reader = new Discussions(db, async url => {
    calls.push(new URL(url).hostname)
    return response(
      url,
      url.includes('publish.x.com')
        ? {
            url: link,
            author_name: 'Original',
            html: '<blockquote class="twitter-tweet"><p>Hello</p></blockquote>',
          }
        : { ...hn, url: link },
    )
  })
  await reader.read(first.id, true, now)
  const x = add(db, 'x', '12', link, 'Sharing')
  db.changeSource('x', { enabled: false })
  assert.equal((await reader.read(x.id, false, now + 1)).comments[0]?.author, 'alice')
  db.changeSource('x', { enabled: true })
  assert.equal((await reader.read(x.id, true, now + 2)).post?.text, 'Hello')
  assert.equal((await reader.read(first.id, false, now + 3)).post, undefined)
  assert.deepEqual(calls, ['hn.algolia.com', 'publish.x.com'])
})

test('同帖 X 停用后复用已存原帖，仅通过仍启用的 HN 出处读取和翻译评论', async t => {
  const { Discussions } = await service()
  const { DiscussionTranslator } = await import('../src/main/discussion-translation.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  db.updatePrefs({ ai: { ...db.prefs().ai, enabled: true }, autoTranslate: true })
  const link = 'https://x.com/sample/status/1234'
  const x = add(db, 'x', '12', link, 'Model updates')
  add(db, 'hacker-news', '12', link, 'Model updates')
  db.set(`embedded:${link}`, {
    checked: now - 86400000,
    post: { author: 'tester', text: 'Original cached text' },
  })
  db.changeSource('x', { enabled: false })
  const requests: string[] = []
  const reader = new Discussions(db, async url => {
    requests.push(url)
    return response(url, { ...hn, url: link })
  })
  const result = await reader.read(x.id, true, now)
  assert.equal(result.status, 'ready')
  assert.equal(result.post?.text, 'Original cached text')
  assert.equal(result.comments[0]?.author, 'alice')
  assert.deepEqual(requests, ['https://hn.algolia.com/api/v1/items/12'])
  const sent: string[] = []
  const translator = new DiscussionTranslator(db, new AbortController().signal, () => ({
    async translateBatch(inputs) {
      sent.push(...inputs.map(o => o.excerpt))
      return inputs.map(o => ({ ref: o.id, title: '评论', excerpt: '一和二', generatedAt: now, model: 'test' }))
    },
  }))
  const output = await translator.translate(x.id, await reader.read(x.id, false), true)
  assert.deepEqual(sent, ['One & two'])
  assert.deepEqual(output.translations, [{ original: 'One & two', text: '一和二' }])
  db.changeSource('hacker-news', { enabled: false })
  const disabled = await reader.read(x.id, true, now + 3600000)
  assert.equal(disabled.status, 'disabled')
  assert.equal(disabled.comments[0].author, 'alice')
  assert.equal(requests.length, 1)
})

test('地址相同但分享编号不同，停用的 X 帖不能借用别的讨论', async t => {
  const { Discussions } = await service()
  const db = new Library(':memory:')
  t.after(() => db.close())
  const link = 'https://x.com/sample/status/4567'
  const x = add(db, 'x', '12', link, 'First share')
  add(db, 'hacker-news', '13', link, 'Second share')
  db.changeSource('x', { enabled: false })
  let calls = 0
  const reader = new Discussions(db, async url => {
    calls++
    return response(url, hn)
  })
  assert.equal((await reader.read(x.id, true)).status, 'disabled')
  assert.equal(calls, 0)
})

test('帖子和评论在同站点共同遵守 429 的等待期，其他站点仍可读取', async t => {
  const { Discussions } = await service()
  const db = new Library(':memory:')
  t.after(() => db.close())
  const origin = add(db, 'v2ex', '99', 'https://www.v2ex.com/t/99', '主题')
  let calls = 0
  const send = async (url: string) => {
    calls++
    return response(url, {}, 429)
  }
  const reader = new Discussions(db, send)
  const c = new Collector(db, send)
  await c.run([db.source('v2ex')!], now)
  assert.equal((await reader.read(origin.id, true, now + 1000)).status, 'limited')
  assert.equal(calls, 1)
  const hnOrigin = add(db, 'hacker-news', '12', 'https://example.org/a', 'Report')
  await reader.read(hnOrigin.id, true, now + 1100)
  await c.run([db.source('x')!], now + 1200)
  assert.equal(calls, 2)
  assert.equal(db.source('x')?.status, 'limited')
})
