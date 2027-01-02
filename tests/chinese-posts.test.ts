import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'

async function parsers() {
  assert.ok(existsSync(new URL('../src/main/chinese-posts.ts', import.meta.url)), '缺少中文社区解析模块')
  return import('../src/main/chinese-posts.ts')
}

const biliVideo = {
  aid: 28391792,
  bvid: 'BV1xx411c7mD',
  title: ' 新工具 &amp; 实测 ',
  desc: '<p>第一段</p><script>隐藏脚本</script><p>第二段</p>',
  owner: { name: '视频作者' },
  pubdate: 1_700_000_000,
  ctime: 1_699_990_000,
  short_link_v2: 'https://elsewhere.example/unsafe',
}

const v2Topic = {
  id: 123456,
  title: '讨论开发工具',
  content: '[原文](https://example.com/)',
  content_rendered: '<p>讨论 <a href="https://example.com/">开源工具</a></p><img src="https://example.com/p">',
  member: { username: '话题作者' },
  created: 1_700_000_001,
  last_modified: 1_700_010_000,
  url: 'https://elsewhere.example/unsafe',
}

const biliReply = {
  member: { uname: '评论作者' },
  content: { message: '试过了<br>可以使用' },
  ctime: 1_700_000_004,
  replies: [{ member: { uname: '楼中楼作者' }, content: { message: '楼中楼' }, ctime: 1_700_000_005 }],
}

const v2Reply = {
  member: { username: '回复作者' },
  content: '[参考](https://example.com/)',
  content_rendered: '<p>参考 &amp; 验证</p><style>隐藏样式</style>',
  created: 1_700_000_006,
}

test('B 站热门帖子使用固定视频地址、数字 aid 和发布时间，摘录提取纯文本', async () => {
  const { parseChinesePosts } = await parsers()
  const [item] = parseChinesePosts('bilibili', JSON.stringify({ code: 0, data: { list: [biliVideo] } }))
  assert.equal(item.url, 'https://www.bilibili.com/video/BV1xx411c7mD')
  assert.equal(item.externalId, '28391792')
  assert.equal(item.title, '新工具 & 实测')
  assert.equal(item.author, '视频作者')
  assert.equal(item.excerpt, '第一段 第二段')
  assert.equal(item.publishedAt, 1_700_000_000_000)
})

test('V2EX 热门话题使用固定话题地址、数字 id、发表时间和正文纯文本', async () => {
  const { parseChinesePosts } = await parsers()
  const [item, plain] = parseChinesePosts(
    'v2ex',
    JSON.stringify([v2Topic, { ...v2Topic, id: 123457, content: '没有 HTML', content_rendered: undefined }]),
  )
  assert.equal(item.url, 'https://www.v2ex.com/t/123456')
  assert.equal(item.externalId, '123456')
  assert.equal(item.title, '讨论开发工具')
  assert.equal(item.author, '话题作者')
  assert.equal(item.excerpt, '讨论 开源工具')
  assert.equal(item.publishedAt, 1_700_000_001_000)
  assert.equal(plain.excerpt, '没有 HTML')
})

test('只取 B 站顶层评论的纯文本，保留公开署名和毫秒时间', async () => {
  const { parseChineseReplies } = await parsers()
  const replies = parseChineseReplies('bilibili', JSON.stringify({ code: 0, data: { replies: [biliReply] } }))
  assert.deepEqual(replies, [{ author: '评论作者', text: '试过了 可以使用', time: 1_700_000_004_000 }])
})

test('V2EX 回复提取纯文本，缺失或不合法的时间保持缺省', async () => {
  const { parseChineseReplies } = await parsers()
  const replies = parseChineseReplies(
    'v2ex',
    JSON.stringify([v2Reply, { member: { username: '另一位' }, content: '备用正文', created: 9e12 }]),
  )
  assert.deepEqual(replies, [
    { author: '回复作者', text: '参考 & 验证', time: 1_700_000_006_000 },
    { author: '另一位', text: '备用正文' },
  ])
})

test('帖子和回复按原顺序限制条数、文本长度，截断不留半个表情符号', async () => {
  const { parseChinesePosts, parseChineseReplies } = await parsers()
  const author = '署'.repeat(81)
  const text = '文'.repeat(1201)
  const topics = Array.from({ length: 21 }, (_, index) => ({
    id: index + 1,
    title: '题'.repeat(299) + '🙂多余',
    content: text,
    member: { username: author },
  }))
  const posts = parseChinesePosts('v2ex', JSON.stringify(topics))
  assert.equal(posts.length, 20)
  assert.equal(posts[19].externalId, '20')
  assert.equal(posts[0].title, '题'.repeat(299))
  assert.equal(posts[0].excerpt, '文'.repeat(1200))
  assert.equal(posts[0].author, '署'.repeat(80))

  const rows = Array.from({ length: 11 }, (_, index) => ({
    member: { uname: author },
    content: { message: `${index}${text}` },
  }))
  const replies = parseChineseReplies('bilibili', JSON.stringify({ code: 0, data: { replies: rows } }))
  assert.equal(replies.length, 10)
  assert.deepEqual(replies[9], { author: '署'.repeat(80), text: `9${'文'.repeat(1199)}` })
})

test('不安全的帖子 ID 或路径不会生成链接，仍可保留其他有效结果', async () => {
  const { parseChinesePosts } = await parsers()
  const list = [
    { ...biliVideo, bvid: 'BV1xx411c7mD/../../elsewhere' },
    { ...biliVideo, bvid: 'BV1xx411c7mD\n' },
    { ...biliVideo, aid: 9_007_199_254_740_992 },
    { ...biliVideo, aid: '28391792' },
    biliVideo,
  ]
  const videos = parseChinesePosts('bilibili', JSON.stringify({ code: 0, data: { list } }))
  assert.deepEqual(
    videos.map(item => item.url),
    ['https://www.bilibili.com/video/BV1xx411c7mD'],
  )

  const topics = parseChinesePosts('v2ex', JSON.stringify([{ ...v2Topic, id: '../other' }, v2Topic]))
  assert.deepEqual(
    topics.map(item => item.url),
    ['https://www.v2ex.com/t/123456'],
  )
})

test('明确的空列表和 B 站的 null 评论列表均有效', async () => {
  const { parseChinesePosts, parseChineseReplies } = await parsers()
  assert.deepEqual(parseChinesePosts('bilibili', '{"code":0,"data":{"list":[]}}'), [])
  assert.deepEqual(parseChineseReplies('bilibili', '{"code":0,"data":{"replies":[]}}'), [])
  assert.deepEqual(parseChineseReplies('bilibili', '{"code":0,"data":{"replies":null}}'), [])
  assert.deepEqual(parseChinesePosts('v2ex', '[]'), [])
  assert.deepEqual(parseChineseReplies('v2ex', '[]'), [])
})

test('接口拒绝、损坏 JSON、缺字段和无可读条目的响应抛出相同的脱敏错误', async () => {
  const { parseChinesePosts, parseChineseReplies } = await parsers()
  const responseText = '这里是不得透传的上游响应'
  const assertConstantError = (calls: (() => unknown)[]) => {
    let message: string | undefined
    for (const run of calls) {
      assert.throws(run, (error: unknown) => {
        if (!(error instanceof Error) || error.message.includes(responseText)) return false
        assert.ok(error.message)
        message ??= error.message
        return error.message === message
      })
    }
  }
  assertConstantError([
    () => parseChinesePosts('bilibili', `{"code":-412,"message":"${responseText}","data":{"list":[]}}`),
    () => parseChinesePosts('bilibili', '{"code":0,"data":{"list":null}}'),
    () => parseChinesePosts('bilibili', '{"code":"0","data":{"list":[]}}'),
    () => parseChinesePosts('bilibili', '{"code":0,"data":{"list":[{}]}}'),
    () => parseChineseReplies('bilibili', '{"code":0,"data":{}}'),
    () => parseChineseReplies('bilibili', '{"code":0,"data":{"replies":{}}}'),
    () => parseChineseReplies('bilibili', `{"code":-412,"message":"${responseText}"}`),
    () => parseChinesePosts('v2ex', `<html>${responseText}</html>`),
    () => parseChinesePosts('v2ex', `{"status":"error","message":"${responseText}"}`),
    () => parseChineseReplies('v2ex', JSON.stringify([{ content: responseText }])),
  ])
})
