import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

const base = 'https://example.org/news/feed.xml'
const publishedAt = Date.parse('2026-12-20T01:30:00Z')
const now = Date.parse('2027-01-01T08:00:00Z')

async function feeds() {
  assert.ok(existsSync('src/main/feeds.ts'), '缺少来源解析模块')
  return import('../src/main/feeds.ts')
}

test('订阅把查看原文按钮当作摘要时优先使用实际内容，仅有跳转文案则保留标题', async () => {
  const { parseFeed } = await feeds()
  const rows = parseFeed(
    `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>站点</title>
      <item><title>应用测试</title><link>https://example.org/1</link>
      <description><![CDATA[<a href="https://example.org/1">点击查看原文&gt;</a>]]></description>
      <content:encoded><![CDATA[<p>这一段包含测试结论。</p>]]></content:encoded></item>
      <item><title>行业报道</title><link>https://example.org/2</link><description>点击查看原文&gt;</description></item>
      <item><title>原文对照</title><link>https://example.org/3</link><description>点击查看原文后可比对两份报告。</description></item>
    </channel></rss>`,
    base,
  )
  assert.deepEqual(
    rows.map(r => r.excerpt),
    ['这一段包含测试结论。', '', '点击查看原文后可比对两份报告。'],
  )
})

test('GitHub 项目发布使用该仓库公开发布页和实际发布时间，排除草稿、重复和其他项目', async () => {
  const { parseFeed } = await feeds()
  const source = 'https://api.github.com/repos/example/alpha/releases?per_page=20'
  const release = {
    id: 456,
    name: 'Alpha v1.0',
    tag_name: 'v1.0',
    html_url: 'https://github.com/example/alpha/releases/tag/v1.0',
    draft: false,
    prerelease: false,
    author: { login: 'sample' },
    published_at: '2026-12-20T01:30:00Z',
    created_at: '2026-12-18T01:30:00Z',
    body: '## Changes\n- Faster [reading](https://example.org/post) for everyone.\n<script>bad()</script>',
  }
  const rows = [
    release,
    release,
    { ...release, id: 457, draft: true, html_url: release.html_url + '-draft' },
    { ...release, id: 458, html_url: 'https://github.com/example/beta/releases/tag/v1.0' },
    { ...release, id: 459, html_url: 'https://github.example.org/example/alpha/releases/tag/v1.0' },
    {
      ...release,
      id: 460,
      html_url: 'https://github.com/example/alpha/releases/tag/v2.0-rc.1',
      name: null,
      tag_name: 'v2.0-rc.1',
      prerelease: true,
      published_at: null,
      body: null,
    },
  ]
  const list = parseFeed(JSON.stringify(rows), source)
  assert.equal(list.length, 2)
  assert.equal(list[0].url, release.html_url)
  assert.equal(list[0].publishedAt, publishedAt)
  assert.equal(list[0].author, 'sample')
  assert.match(list[0].title, /Alpha v1\.0/)
  assert.match(list[0].excerpt, /Faster reading for everyone/)
  assert.doesNotMatch(list[0].excerpt, /https:|bad\(\)|##/)
  assert.match(list[1].title, /预发布.*v2\.0-rc\.1/)
  assert.equal(list[1].publishedAt, undefined)
  assert.deepEqual(parseFeed('[]', source), [])
  assert.throws(() => parseFeed(JSON.stringify(rows), base))
  assert.throws(() =>
    parseFeed(
      JSON.stringify([{ ...release, html_url: 'https://github.com/example/alpha/releases/tag/v9.9' }]),
      source,
    ),
  )
})

test('RSS 保留来源链接、署名和带时区的发布日，清洗摘要与配图', async () => {
  const { parseFeed } = await feeds()
  const [item] = parseFeed(
    `<?xml version="1.0"?>
    <rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/">
      <channel><title>例站</title><language>zh-CN</language><item>
        <guid isPermaLink="false">post-01</guid><title>甲 &amp; 乙</title><link>posts/1?a=2&amp;b=3</link>
        <dc:creator>作者</dc:creator><pubDate>Sun, 20 Dec 2026 09:30:00 +0800</pubDate>
        <description><![CDATA[<p>第一段 &amp; 符号</p><script>不读这个</script><p>第二段</p>
          <img src="/beacon.gif" width="1" height="1"><img src="/assets/story.jpg">]]></description>
        <media:thumbnail url="/p.gif" width="1" height="1"/>
      </item></channel>
    </rss>`,
    base,
    now,
  )
  assert.deepEqual(item, {
    title: '甲 & 乙',
    url: 'https://example.org/news/posts/1?a=2&b=3',
    externalId: 'post-01',
    excerpt: '第一段 & 符号 第二段',
    publishedAt,
    language: 'zh-CN',
    author: '作者',
    image: 'https://example.org/assets/story.jpg',
  })
})

test('Atom 使用原文链接、继承 xml:base 和语言，按顺序提取 XHTML', async () => {
  const { parseFeed } = await feeds()
  const [item] = parseFeed(
    `
    <atom:feed xmlns:atom="http://www.w3.org/2005/Atom" xml:base="/atom/" xml:lang="en">
      <atom:author><atom:name>Newsroom</atom:name></atom:author>
      <atom:entry xml:base="articles/"><atom:id>urn:example:1</atom:id><atom:title>Atom entry</atom:title>
        <atom:link rel="self" href="entry.xml"/><atom:link rel="alternate" type="application/json" href="one.json"/>
        <atom:link rel="alternate" type="text/html" href="one"/>
        <atom:published>2026-12-20T09:30:00+08:00</atom:published><atom:updated>2026-12-22T00:00:00Z</atom:updated>
        <atom:content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">A <strong>real</strong> story<img src="story.png" /></div></atom:content>
      </atom:entry>
    </atom:feed>`,
    base,
    now,
  )
  assert.deepEqual(item, {
    title: 'Atom entry',
    url: 'https://example.org/atom/articles/one',
    externalId: 'urn:example:1',
    excerpt: 'A real story',
    publishedAt,
    language: 'en',
    author: 'Newsroom',
    image: 'https://example.org/atom/articles/story.png',
  })
})

test('RDF 原文从 RSS 1.0 条目获取；缺失或无效的发布时间不会用发现时间代替', async () => {
  const { parseFeed } = await feeds()
  const [item] = parseFeed(
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/"
      xmlns:dc="http://purl.org/dc/elements/1.1/">
      <channel rdf:about="https://example.org/news/"/><item rdf:about="https://example.org/item">
        <title>RDF 条目</title><link>https://example.org/item</link><description>摘录</description><dc:date>2026-02-31</dc:date>
      </item>
    </rdf:RDF>`,
    base,
    now,
  )
  assert.deepEqual(item, {
    title: 'RDF 条目',
    url: 'https://example.org/item',
    externalId: 'https://example.org/item',
    excerpt: '摘录',
  })
})

test('Atom 仅有更新时间时不会将它当作发布时间', async () => {
  const { parseFeed } = await feeds()
  const [item] = parseFeed(
    `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>new</id><title>条目</title>
    <link href="/item"/><updated>2026-12-20T00:00:00Z</updated></entry></feed>`,
    base,
    now,
  )
  assert.ok(item)
  assert.equal(item.publishedAt, undefined)
})

test('JSON Feed 支持 JSON 原文、配图和单条作者，避免重复和不安全链接', async () => {
  const { parseFeed } = await feeds()
  const [item, ...remaining] = parseFeed(
    JSON.stringify({
      version: 'https://jsonfeed.org/version/1.1',
      title: '例站',
      language: 'zh',
      items: [
        {
          id: 'j1',
          url: '/item/1',
          title: '原题',
          content_text: '2 < 3',
          image: '/story.jpg',
          authors: [{ name: '甲' }],
          date_published: '2026-12-20T01:30:00Z',
        },
        { id: 'j1', url: '/same-id', title: '重复 ID' },
        { id: 'j3', url: '/item/1', title: '重复 URL' },
        { id: 'j4', url: 'javascript:alert(1)', title: '应跳过' },
        { id: 'j5', url: 'https://account:password@example.org/', title: '应跳过' },
        { id: 'j6', url: 'https:///example.org/malformed', title: '应跳过' },
        { id: 'j7', url: '///example.org/malformed', title: '应跳过' },
      ],
    }),
    base,
    now,
  )
  assert.deepEqual(item, {
    title: '原题',
    url: 'https://example.org/item/1',
    externalId: 'j1',
    excerpt: '2 < 3',
    image: 'https://example.org/story.jpg',
    language: 'zh',
    author: '甲',
    publishedAt,
  })
  assert.deepEqual(remaining, [])
})

test('HN Algolia 区分外部原文与讨论链接，净化讨论摘要', async () => {
  const { parseFeed } = await feeds()
  const hnUrl = 'https://hn.algolia.com/api/v1/search_by_date?tags=front_page'
  const [external, discussion] = parseFeed(
    JSON.stringify({
      hits: [
        {
          objectID: '1234',
          title: '外链文章',
          url: 'https://project.example/read',
          author: 'reader1',
          created_at_i: 1797730200,
        },
        {
          objectID: '1235',
          title: 'Ask HN: Question',
          url: null,
          story_text: '<p>Hello &#38; welcome</p>',
          author: 'reader2',
        },
        { objectID: '1236', story_title: '评论不是独立报道', comment_text: '<p>Comment</p>' },
      ],
      nbHits: 3,
      page: 0,
    }),
    hnUrl,
    now,
  )
  assert.equal(external.url, 'https://project.example/read')
  assert.equal(external.publishedAt, publishedAt)
  assert.equal(discussion.url, 'https://news.ycombinator.com/item?id=1235')
  assert.equal(discussion.excerpt, 'Hello & welcome')
  assert.equal(discussion.author, 'reader2')
})

test('只接受可信格式的空订阅；畸形 XML、普通网页和任意 JSON 不会误报成功', async () => {
  const { parseFeed } = await feeds()
  for (const content of [
    '<rss version="2.0"><channel><title>Empty</title></channel></rss>',
    '<feed xmlns="http://www.w3.org/2005/Atom"><title>Empty</title></feed>',
    '{"version":"https://jsonfeed.org/version/1","title":"Empty","items":[]}',
  ])
    assert.deepEqual(parseFeed(content, base), [])
  for (const content of [
    '<html><head><title>限流</title></head></html>',
    '<rss><channel></rss>',
    '<rss><channel/></rss><feed/>',
    '<rss/>',
    '<feed/>',
    '{"hits":[]}',
    '{"items":[]}',
    '<rss><channel/></rss>',
    '<rss><channel><title>First</title></channel><channel/></rss>',
    '{"version":"https://jsonfeed.org/version/1.1","items":"not a collection"}',
    '',
  ])
    assert.throws(() => parseFeed(content, base), /订阅/)
})

test('Atom 空订阅需有本命名空间下的标题，外部命名空间的 entry 不能冒充有效空订阅', async () => {
  const { parseFeed } = await feeds()
  for (const body of [
    '',
    '<title>正常标题</title><foreign:entry/>',
    '<foreign:title>冒用标题</foreign:title>',
  ]) {
    assert.throws(
      () =>
        parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom" xmlns:foreign="urn:foreign">${body}</feed>`, base),
      /订阅/,
    )
  }
})

test('RDF 空订阅需有 RSS 标题，RSS 错误命名空间下的 item 不可当成空订阅', async () => {
  const { parseFeed } = await feeds()
  const rdf =
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/">'
  assert.throws(() => parseFeed(`${rdf}<channel/></rdf:RDF>`, base), /订阅/)
  assert.deepEqual(parseFeed(`${rdf}<channel><title>真实空源</title></channel></rdf:RDF>`, base), [])
  assert.throws(
    () => parseFeed('<rss><channel><title>RSS</title><item xmlns="urn:not-rss"/></channel></rss>', base),
    /订阅/,
  )
  assert.throws(
    () =>
      parseFeed(
        '<rss xmlns:other="urn:not-rss"><channel><title>RSS</title><other:item/></channel></rss>',
        base,
      ),
    /订阅/,
  )
})

test('RSS 1.0 目录有文章引用却没有对应条目时不能当成空订阅', async () => {
  const { parseFeed } = await feeds()
  const rdf = (items: string, entries = '') => `<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
    xmlns="http://purl.org/rss/1.0/"><channel><title>来源</title><items><r:Seq>${items}</r:Seq></items></channel>${entries}</r:RDF>`
  const reference = '<r:li r:resource="https://example.org/article"/>'
  assert.throws(() => parseFeed(rdf(reference), base), /订阅/)
  assert.deepEqual(parseFeed(rdf(''), base), [])
  assert.equal(
    parseFeed(rdf(reference, '<item r:about="https://example.org/article"><title>文章</title></item>'), base)[0]
      .title,
    '文章',
  )
})

test('JSON Feed 空订阅需有非空标题，HN 首页的 hits 必须与结果数一致', async () => {
  const { parseFeed } = await feeds()
  const info = { version: 'https://jsonfeed.org/version/1.1', items: [] }
  assert.throws(() => parseFeed(JSON.stringify(info), base), /订阅/)
  assert.throws(() => parseFeed(JSON.stringify({ ...info, title: '  ' }), base), /订阅/)
  const hn = 'https://hn.algolia.com/api/v1/search_by_date?tags=front_page'
  assert.throws(() => parseFeed('{"hits":[],"nbHits":10,"page":0}', hn), /订阅/)
  assert.throws(() => parseFeed('{"hits":[],"nbHits":10,"page":3}', hn), /订阅/)
  assert.deepEqual(parseFeed('{"hits":[],"nbHits":0,"page":0}', hn), [])
  assert.deepEqual(parseFeed('{"hits":[],"nbHits":10,"page":3}', `${hn}&page=3`), [])
})

test('HN 声明请求页仍在结果范围内时不能返回伪空页', async () => {
  const { parseFeed } = await feeds()
  const hn = 'https://hn.algolia.com/api/v1/search_by_date?tags=front_page'
  assert.throws(() => parseFeed('{"hits":[],"nbHits":100,"nbPages":10,"page":1}', `${hn}&page=1`), /订阅/)
  assert.deepEqual(parseFeed('{"hits":[],"nbHits":100,"nbPages":10,"page":10}', `${hn}&page=10`), [])
})

test('巨大 Media RSS 分组不会展开为参数，条目保留且不会穿透图片扫描上限', async () => {
  const { parseFeed } = await feeds()
  const [item] = parseFeed(
    `<rss xmlns:media="http://search.yahoo.com/mrss/"><channel><item>
    <title>大分组</title><link>/large</link><media:group>${'<noop/>'.repeat(135000)}
    <media:thumbnail url="/too-far.jpg"/></media:group></item></channel></rss>`,
    base,
  )
  assert.equal(item.title, '大分组')
  assert.equal(item.image, undefined)
})

test('XML 节点数过大时返回脱敏订阅错误', async () => {
  const { parseFeed } = await feeds()
  const xml = `<rss><channel><title>源</title><item><title>文章</title><link>/story</link></item>${'<x/>'.repeat(220000)}</channel></rss>`
  assert.throws(() => parseFeed(xml, base), /订阅.*过多/)
})

test('RSS 与 Atom 不收录会被 Date.parse 归一化的非法时刻或时区', async () => {
  const { parseFeed } = await feeds()
  const invalid = [
    'Sun, 20 Dec 2026 09:30:00 +0060',
    'Sun, 20 Dec 2026 09:30:00 +2500',
    '2026-12-20T09:30:00+00:60',
    '2026-12-20T24:00:00Z',
  ]
  const rss = invalid.map(
    (value, index) => `<item><title>${index}</title><link>/${index}</link><pubDate>${value}</pubDate></item>`,
  )
  const atom = invalid.map(
    (value, index) =>
      `<entry><title>${index}</title><link href="/${index}"/><published>${value}</published></entry>`,
  )
  for (const xml of [
    `<rss><channel>${rss.join('')}</channel></rss>`,
    `<feed xmlns="http://www.w3.org/2005/Atom">${atom.join('')}</feed>`,
  ]) {
    assert.deepEqual(
      parseFeed(xml, base).map(item => item.publishedAt),
      invalid.map(() => undefined),
    )
  }
})

test('RSS 纯文字标题中的尖括号和二级实体保持原样', async () => {
  const { parseFeed } = await feeds()
  const [item] = parseFeed(
    '<rss><channel><item><title>Type &lt;T&gt; &amp;copy;</title><link>/type</link></item></channel></rss>',
    base,
  )
  assert.equal(item.title, 'Type <T> &copy;')
})

test('RSS CDATA 标题去除常见成对 HTML 标签并保留正文', async () => {
  const { parseFeed } = await feeds()
  const [item] = parseFeed(
    `<rss><channel><item><title><![CDATA[<em>Story</em> <STRONG class="label">&amp; updates</STRONG>]]></title>
    <link>/story</link></item></channel></rss>`,
    base,
  )
  assert.equal(item.title, 'Story & updates')
})

test('RSS 星期需与订阅中的本地日期一致，无星期仍兼容', async () => {
  const { parseFeed } = await feeds()
  const dates = [
    'Mon, 20 Dec 2026 09:30:00 +0800',
    'Monday, 21 Dec 2026 09:30:00 +0800',
    'Fri, 29 Feb 2026 09:30:00 +0800',
    'Sun, 20 Dec 2026 00:30:00 +0800',
    '20 Dec 2026 09:30:00 +0800',
    'Sun 20 Dec 2026 09:30:00 +0800',
  ]
  const xml = `<rss><channel>${dates.map((date, index) => `<item><title>${index}</title><link>/${index}</link><pubDate>${date}</pubDate></item>`).join('')}</channel></rss>`
  assert.deepEqual(
    parseFeed(xml, base).map(item => item.publishedAt),
    [undefined, undefined, undefined, Date.parse('2026-12-19T16:30:00Z'), publishedAt, publishedAt],
  )
})

test('XML 拒绝普通字符数据中的 CDATA 终止符与条目内声明，允许属性和 CDATA 内的普通字面量', async () => {
  const { parseFeed } = await feeds()
  const rss = (text: string) =>
    `<rss><channel><item><title>先</title><link>/one</link>${text}</item></channel></rss>`
  assert.throws(() => parseFeed(rss('<description>plain ]]> text</description>'), base), /XML 文本/)
  assert.throws(() => parseFeed(rss('<?xml version="1.0"?>'), base), /XML 声明/)
  assert.throws(() => parseFeed(`<?xml?>${rss('')}`, base), /XML 声明/)
  const [item] = parseFeed(
    `<?xml version="1.0"?>${rss('<description example="]]>"><![CDATA[test <?xml version="1.0"?>]]></description>')}`,
    base,
  )
  assert.equal(item.title, '先')
})

test('XML 声明属性必须完整，接受合法编码和 standalone', async () => {
  const { parseFeed } = await feeds()
  const rss = '<rss><channel><title>空订阅</title></channel></rss>'
  assert.throws(() => parseFeed(`<?xml version="1.0" encoding?>${rss}`, base), /XML 声明/)
  assert.throws(() => parseFeed(`<?xml version="1.0" standalone="maybe"?>${rss}`, base), /XML 声明/)
  assert.deepEqual(parseFeed(`<?xml version='1.0' encoding="UTF-8" standalone='yes' ?>${rss}`, base), [])
})

test('未绑定前缀不能充当订阅结构，单纯附带的扩展不妨碍有效条目', async () => {
  const { parseFeed } = await feeds()
  assert.throws(() => parseFeed('<prefix:feed><prefix:title>错误</prefix:title></prefix:feed>', base), /订阅/)
  assert.throws(
    () => parseFeed('<rss><channel><title>标题</title><prefix:item/></channel></rss>', base),
    /订阅/,
  )
  const [item] = parseFeed(
    '<rss><channel><title>订阅</title><item><title>有效</title><link>/news</link><x:extension/></item></channel></rss>',
    base,
  )
  assert.equal(item.title, '有效')
})

test('RDF 属性和 Dublin Core 按命名空间 URI 识别任意别名', async () => {
  const { parseFeed } = await feeds()
  const [item] = parseFeed(
    `<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
    xmlns:n="http://purl.org/rss/1.0/" xmlns:meta="http://purl.org/dc/elements/1.1/"
    xmlns:issued="http://purl.org/dc/terms/" xmlns:dc="urn:unrelated">
    <n:channel><n:title>来源</n:title><meta:language>zh-CN</meta:language></n:channel>
    <n:item r:about="/story"><n:title>标题</n:title><dc:creator>不可信别名</dc:creator><meta:creator>作者</meta:creator>
    <issued:issued>2026-12-20T09:30:00+08:00</issued:issued></n:item></r:RDF>`,
    base,
  )
  assert.equal(item.externalId, '/story')
  assert.equal(item.url, 'https://example.org/story')
  assert.equal(item.author, '作者')
  assert.equal(item.language, 'zh-CN')
  assert.equal(item.publishedAt, publishedAt)
})

test('配图与摘录过滤 display:none；配图额外过滤 height:0px', async () => {
  const { parseFeed } = await feeds()
  const [item] = parseFeed(
    `<rss xmlns:media="http://search.yahoo.com/mrss/"><channel><item>
    <title>配图</title><link>/story</link><media:thumbnail url="/thumbnail.jpg" style="height:0px" />
    <description><![CDATA[<div style="display: none !important">隐藏文字<img src="/hidden.jpg"></div>
      <img style="max-height:200px; DISPLAY:none" src="/hidden-two.jpg">
      <img style="height: 0px;" src="/zero.jpg"><div>正文<img style="max-height:0px; display:block" src="/visible.jpg"></div>]]>
    </description></item></channel></rss>`,
    base,
  )
  assert.equal(item.excerpt, '正文')
  assert.equal(item.image, 'https://example.org/visible.jpg')
})

test('拒绝 XML 实体声明和危险的根级指令，不在错误里回显输入', async () => {
  const { parseFeed } = await feeds()
  const payload = '<!DOCTYPE rss SYSTEM "file:///sensitive"><rss><channel/></rss>'
  assert.throws(() => parseFeed(payload, base), { message: /^(?!.*sensitive).*订阅/ })
  assert.throws(() => parseFeed('garbage<rss><channel/></rss>', base), /订阅/)
  assert.throws(() => parseFeed('<rss><channel><title>&unknown;</title></channel></rss>', base), /订阅/)
  assert.throws(
    () => parseFeed('<rss><channel malformed="<element>"><title>feed</title></channel></rss>', base),
    /订阅/,
  )
  assert.throws(
    () => parseFeed('<rss><!-- not -- allowed --><channel><title>feed</title></channel></rss>', base),
    /订阅/,
  )
})

test('限制条目和文字长度，保留至少一页有效结果', async () => {
  const { parseFeed } = await feeds()
  const items = Array.from({ length: 320 }, (_, index) => ({
    id: String(index),
    title: '专栏'.repeat(500),
    url: `/story/${index}`,
    content_text: '内容'.repeat(2000),
  }))
  const normalized = parseFeed(
    JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title: '示例', items }),
    base,
  )
  assert.ok(normalized.length >= 10 && normalized.length < 320)
  assert.ok(normalized[0].title.length <= 500)
  assert.ok(normalized[0].excerpt.length <= 1600)
})

test('发现页面声明的 RSS、Atom 和 JSON Feed，去重并忽略不安全及伪造声明', async () => {
  const { discoverFeeds } = await feeds()
  assert.deepEqual(
    discoverFeeds(
      `<html><head><base href="/publisher/">
    <!-- <link rel="alternate" type="application/rss+xml" href="/not-a-feed"> -->
    <script>const s = '<link rel="alternate" type="application/rss+xml" href="/fake">'</script>
    <link href='rss.xml?one=1&amp;two=2' rel='ALTERNATE' type='application/rss+xml; charset=UTF-8'>
    <link rel="alternate" type="application/atom+xml" href="/atom.xml">
    <link rel="alternate" type="application/rss+xml" href="/atom.xml#same">
    <link rel="alternate" type="application/feed+json" href="//feeds.example.com/main.json">
    <link rel="alternate" type="application/rss+xml" href="https://user:pwd@example.org/feed">
    <link rel="alternate" type="application/rss+xml" href="data:text/plain,fake">
    <link rel="canonical" type="application/rss+xml" href="/not-alternate">
    </head><body><a type="application/rss+xml" href="/just-a-link">订阅</a></body></html>`,
      base,
    ),
    [
      'https://example.org/publisher/rss.xml?one=1&two=2',
      'https://example.org/atom.xml',
      'https://feeds.example.com/main.json',
    ],
  )
})

test('没有模型或付费搜索时，中文综合报道、天文、科学和体育也可通过公开目录订阅', async () => {
  const { catalog } = await import('../src/main/catalog.ts')
  const has = (host: string) => catalog.some(s => new URL(s.url).hostname === host)
  assert.ok(has('www.chinanews.com.cn'))
  assert.ok(has('news.un.org'))
  assert.ok(has('www.nasa.gov'))
  assert.ok(has('www.sciencedaily.com'))
  assert.ok(has('www.espn.com'))
})

test('公开目录有 A–F 各类可选入口和中外默认来源，不提供占位或重复来源', async () => {
  assert.ok(existsSync('src/main/catalog.ts'), '缺少公开来源目录')
  const { catalog } = await import('../src/main/catalog.ts')
  assert.deepEqual([...new Set(catalog.map(source => source.kind))].sort(), ['A', 'B', 'C', 'D', 'E', 'F'])
  assert.equal(new Set(catalog.map(source => source.id)).size, catalog.length)
  assert.equal(new Set(catalog.map(source => source.url)).size, catalog.length)
  const enabled = catalog.filter(source => source.enabled)
  assert.equal(enabled.filter(s => s.kind !== 'D' && s.kind !== 'E').length, 5)
  assert.ok(catalog.filter(s => s.kind === 'D' || s.kind === 'E').every(s => s.enabled))
  assert.ok(enabled.some(source => source.kind === 'B'))
  assert.ok(enabled.some(source => source.kind === 'C'))
  for (const { name, url, description } of catalog) {
    assert.ok(name.length > 0 && description.length > 0)
    assert.equal(new URL(url).protocol, 'https:')
    assert.doesNotMatch(url, /(?:example|localhost)\./)
  }
})
