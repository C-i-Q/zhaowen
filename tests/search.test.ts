import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import type { SearchConfig } from '../src/shared/types.ts'
import type { HttpResult, RequestOptions } from '../src/main/network.ts'
import { NetworkError } from '../src/main/network.ts'

type SearchModule = typeof import('../src/main/search.ts')
type MockRequest = (url: string, options?: RequestOptions) => Promise<HttpResult>

async function mod(): Promise<SearchModule> {
  assert.ok(existsSync(new URL('../src/main/search.ts', import.meta.url)), '尚未实现主动搜索模块')
  return import('../src/main/search.ts')
}

function response(url: string, body: string, status = 200, headers: Record<string, string> = {}): HttpResult {
  const bytes = new TextEncoder().encode(body)
  return {
    url,
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
    bytes,
    text: () => body,
  }
}

const bingConfig: SearchConfig = { engine: 'bing', endpoint: '', enabled: true, days: 7 }
const braveConfig: SearchConfig = { engine: 'brave', endpoint: '', enabled: true, days: 7 }
const tavilyConfig: SearchConfig = { engine: 'tavily', endpoint: '', enabled: true, days: 30 }
const searxConfig: SearchConfig = {
  engine: 'searxng',
  endpoint: 'https://search.example.org/app/',
  enabled: true,
  days: 7,
}

const verifyAll = async (url: string) => new URL(url)

function bingRss(items: string): string {
  return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Bing</title>${items}</channel></rss>`
}

test('platforms 覆盖主要受限社区并注明公开索引限制', async () => {
  const { platforms } = await mod()
  for (const name of ['X', 'Reddit', 'B站', '知乎', '微博', '小红书', '公众号']) {
    const entry = platforms.find(item => item.name === name)
    assert.ok(entry, `缺少平台 ${name}`)
    assert.ok(entry.site.includes('.'))
    assert.ok(entry.kind === 'D' || entry.kind === 'E')
    assert.match(entry.note, /公开索引/)
  }
  assert.equal(platforms.find(item => item.name === '公众号')?.site, 'mp.weixin.qq.com')
  assert.equal(platforms.find(item => item.name === 'X')?.kind, 'D')
  assert.equal(platforms.find(item => item.name === 'Reddit')?.kind, 'D')
  assert.equal(platforms.find(item => item.name === '知乎')?.kind, 'E')
})

test('validateSearch 校验引擎、启用状态、自建 HTTPS 地址与天数', async () => {
  const { validateSearch, SearchError } = await mod()
  assert.doesNotThrow(() => validateSearch(bingConfig))
  assert.doesNotThrow(() => validateSearch(braveConfig))
  assert.doesNotThrow(() => validateSearch(tavilyConfig))
  assert.doesNotThrow(() => validateSearch({ ...searxConfig, endpoint: 'https://search.example.org' }))
  assert.doesNotThrow(() =>
    validateSearch({ ...searxConfig, endpoint: 'https://search.example.org/sub/search' }),
  )

  for (const bad of [
    { ...bingConfig, enabled: false },
    { ...bingConfig, endpoint: 'https://evil.example.org' },
    { ...braveConfig, endpoint: 'https://evil.example.org' },
    { ...tavilyConfig, endpoint: 'https://evil.example.org' },
    { ...bingConfig, days: 0 },
    { ...bingConfig, days: 366 },
    { ...bingConfig, days: 1.5 },
    { ...searxConfig, endpoint: '' },
    { ...searxConfig, endpoint: 'http://search.example.org' },
    { ...searxConfig, endpoint: 'https://user:pass@search.example.org' },
    { ...searxConfig, endpoint: 'https://127.0.0.1/search' },
    { ...searxConfig, endpoint: 'https://192.168.1.10/' },
    { ...searxConfig, endpoint: 'https://search.example.org/?format=html' },
    { ...searxConfig, endpoint: 'https://search.example.org/#frag' },
    { engine: 'google', endpoint: '', enabled: true, days: 7 } as unknown as SearchConfig,
  ]) {
    assert.throws(
      () => validateSearch(bad),
      (error: unknown) => {
        assert.ok(error instanceof SearchError)
        assert.equal(error.code, 'needsConfig')
        assert.ok(!error.message.includes('evil.example.org'))
        assert.ok(!error.message.includes('user:pass'))
        return true
      },
    )
  }
})

test('search 拒绝禁用、缺少 API key 和不合法的查询或站点参数', async () => {
  const { search, SearchError } = await mod()
  const neverCalled: MockRequest = async () => {
    throw new Error('不应发起请求')
  }

  for (const [config, key, query, site] of [
    [{ ...bingConfig, enabled: false }, undefined, 'Node.js', undefined],
    [braveConfig, undefined, 'Node.js', undefined],
    [braveConfig, '   ', 'Node.js', undefined],
    [tavilyConfig, undefined, 'Node.js', undefined],
    [bingConfig, undefined, '   ', undefined],
    [bingConfig, undefined, 'a'.repeat(301), undefined],
    [bingConfig, undefined, 'line1\nline2', undefined],
    [bingConfig, undefined, 'Node.js', 'http://github.com'],
    [bingConfig, undefined, 'Node.js', 'localhost'],
    [bingConfig, undefined, 'Node.js', 'github.com/nodejs'],
    [bingConfig, undefined, 'Node.js', '127.0.0.1'],
    [bingConfig, undefined, 'Node.js', 'bad host'],
  ] as const) {
    await assert.rejects(
      () => search(config, key, query, site, undefined, { request: neverCalled, verifyPublicUrl: verifyAll }),
      (error: unknown) => error instanceof SearchError && error.code === 'needsConfig',
    )
  }
})

test('Bing 公开 RSS 使用固定端点、支持时间与站点过滤，且不把抓取日期当发布日期', async () => {
  const { search } = await mod()
  const seenUrls: string[] = []
  const seenOptions: RequestOptions[] = []
  const now = Date.parse('2027-01-01T08:00:00Z')
  const recentPub = new Date(now - 2 * 24 * 60 * 60 * 1000).toUTCString()
  const oldPub = new Date(now - 20 * 24 * 60 * 60 * 1000).toUTCString()

  const request: MockRequest = async (url, options = {}) => {
    seenUrls.push(url)
    seenOptions.push(options)
    return response(
      url,
      bingRss(`
      <item><title>Node 发布</title><link>https://github.com/nodejs/node/releases/tag/v24?utm_source=bing</link><description><![CDATA[<p>新版本发布</p>]]></description><pubDate>${recentPub}</pubDate></item>
      <item><title>子域名发布</title><link>https://gist.github.com/example/1</link><description>示例</description><pubDate>${recentPub}</pubDate></item>
      <item><title>重复链接</title><link>https://github.com/nodejs/node/releases/tag/v24</link><description>重复</description><pubDate>${recentPub}</pubDate></item>
      <item><title>站外结果</title><link>https://other.example.org/post</link><description>不应保留</description><pubDate>${recentPub}</pubDate></item>
      <item><title>过旧结果</title><link>https://github.com/nodejs/node/releases/tag/v18</link><description>超出天数</description><pubDate>${oldPub}</pubDate></item>
      <item><title>中文过旧结果</title><link>https://github.com/nodejs/node/releases/tag/v16</link><description>超出天数</description><pubDate>周四, 10 12月 2026 19:09:00 GMT</pubDate></item>
      <item><title>无日期结果</title><link>https://github.com/nodejs/node/releases/tag/latest</link><description>缺少日期</description></item>
      <item><title>私有地址</title><link>http://127.0.0.1/secret</link><description>拦截</description><pubDate>${recentPub}</pubDate></item>
    `),
      200,
      { 'content-type': 'text/xml; charset=utf-8' },
    )
  }
  const verifyPublicUrl = async (url: string) => {
    if (url.includes('127.0.0.1') || url.includes('other-private.example.org'))
      throw new NetworkError('blocked')
    return new URL(url)
  }

  const items = await search(bingConfig, 'unused-secret', 'Node release', 'github.com', undefined, {
    request,
    verifyPublicUrl,
    now,
  })
  assert.equal(seenUrls.length, 1)
  const parsed = new URL(seenUrls[0])
  assert.equal(parsed.origin + parsed.pathname, 'https://www.bing.com/search')
  assert.equal(parsed.searchParams.get('format'), 'rss')
  assert.equal(parsed.searchParams.get('q'), 'Node release site:github.com')
  assert.equal(seenOptions[0].maxRedirects, 1)
  assert.equal(seenOptions[0].headers?.authorization, undefined)

  assert.equal(items.length, 3)
  assert.deepEqual(
    items.map(item => item.url),
    [
      'https://github.com/nodejs/node/releases/tag/v24',
      'https://gist.github.com/example/1',
      'https://github.com/nodejs/node/releases/tag/latest',
    ],
  )
  // Bing RSS pubDate reflects index/crawl time, not guaranteed article publish time.
  for (const item of items) assert.equal(item.publishedAt, undefined)
  assert.equal(items[0].excerpt, '新版本发布')
  assert.equal(items[0].externalId, 'https://github.com/nodejs/node/releases/tag/v24')
})

test('Bing 跟随前仅允许 www/cn.bing.com 的标准 HTTPS 搜索地址', async () => {
  const { search } = await mod()
  let redirectAllowed: RequestOptions['redirectAllowed']
  const request: MockRequest = async (_url, options = {}) => {
    assert.equal(options.maxRedirects, 1)
    assert.equal(options.headers?.authorization, undefined)
    redirectAllowed = options.redirectAllowed
    return response(
      'https://cn.bing.com/search?q=Node+release&format=rss',
      bingRss(
        '<item><title>条目</title><link>https://example.org/a</link><description>摘要</description></item>',
      ),
      200,
      { 'content-type': 'text/xml; charset=utf-8' },
    )
  }

  const items = await search(bingConfig, undefined, 'Node release', undefined, undefined, {
    request,
    verifyPublicUrl: verifyAll,
  })
  assert.deepEqual(
    items.map(item => item.url),
    ['https://example.org/a'],
  )
  for (const [location, allowed] of [
    ['https://www.bing.com/search?format=rss', true],
    ['https://cn.bing.com/search?q=Node+release&format=rss', true],
    ['https://cn.bing.com:443/search?format=rss', true],
    ['https://cn.bing.com:8443/search?format=rss', false],
    ['http://cn.bing.com/search?format=rss', false],
    ['https://cn.bing.com/other?format=rss', false],
    ['https://cn.bing.com.example.org/search?format=rss', false],
    ['https://user@cn.bing.com/search?format=rss', false],
  ] as const) {
    assert.equal(redirectAllowed?.(new URL(location)), allowed, location)
  }
})

test('Bing 拒绝非白名单终址，包括非标准 HTTPS 端口', async () => {
  const { search, SearchError } = await mod()
  for (const badFinalUrl of [
    'https://evil.example.org/search?format=rss',
    'http://cn.bing.com/search?format=rss',
    'https://cn.bing.com/other?format=rss',
    'https://cn.bing.com:8443/search?format=rss',
  ]) {
    const evilRedirect: MockRequest = async () =>
      response(
        badFinalUrl,
        bingRss(
          '<item><title>条目</title><link>https://example.org/a</link><description>摘要</description></item>',
        ),
        200,
        { 'content-type': 'text/xml; charset=utf-8' },
      )
    await assert.rejects(
      () =>
        search(bingConfig, undefined, 'Node release', undefined, undefined, {
          request: evilRedirect,
          verifyPublicUrl: verifyAll,
        }),
      (error: unknown) => error instanceof SearchError && error.code === 'failed',
    )
  }
})

test('Brave API 使用官方端点和 X-Subscription-Token，保留可靠 page_age 并校验站点与去重', async () => {
  const { search } = await mod()
  let capturedUrl = ''
  let capturedOptions: RequestOptions = {}
  const now = Date.parse('2027-01-01T08:00:00Z')
  const key = 'brave-secret-token-value'
  const request: MockRequest = async (url, options = {}) => {
    capturedUrl = url
    capturedOptions = options
    return response(
      url,
      JSON.stringify({
        web: {
          results: [
            {
              title: '<b>AI</b> Tool',
              url: 'https://news.example.org/post-1?utm_medium=rss',
              description: 'First <strong>snippet</strong>',
              page_age: '2026-12-30T10:00:00Z',
              language: 'en',
              thumbnail: { src: 'https://cdn.example.org/thumb.jpg' },
            },
            {
              title: 'Dup',
              url: 'https://news.example.org/post-1',
              description: 'Dup',
            },
            {
              title: 'No date',
              url: 'https://sub.news.example.org/post-2',
              description: 'Undated item',
              page_fetched: '2027-01-01T07:00:00Z',
            },
            {
              title: 'Too old',
              url: 'https://news.example.org/old',
              description: 'Old item',
              page_age: '2026-11-01T00:00:00Z',
            },
            {
              title: 'Wrong site',
              url: 'https://wrong.example.com/a',
              description: 'Filtered out',
            },
          ],
        },
      }),
    )
  }

  const items = await search(braveConfig, key, 'AI tool', 'news.example.org', undefined, {
    request,
    verifyPublicUrl: verifyAll,
    now,
  })
  const url = new URL(capturedUrl)
  assert.equal(url.origin + url.pathname, 'https://api.search.brave.com/res/v1/web/search')
  assert.equal(url.searchParams.get('q'), 'AI tool site:news.example.org')
  assert.equal(url.searchParams.get('freshness'), 'pw')
  assert.equal(url.searchParams.get('text_decorations'), 'false')
  assert.equal(capturedOptions.method, 'GET')
  assert.equal(capturedOptions.maxRedirects, 0)
  assert.equal(capturedOptions.headers?.['x-subscription-token'], key)
  assert.equal(capturedOptions.headers?.authorization, undefined)

  assert.equal(items.length, 2)
  assert.equal(items[0].title, 'AI Tool')
  assert.equal(items[0].excerpt, 'First snippet')
  assert.equal(items[0].publishedAt, Date.parse('2026-12-30T10:00:00Z'))
  assert.equal(items[0].image, 'https://cdn.example.org/thumb.jpg')
  assert.equal(items[0].language, 'en')
  assert.equal(items[1].publishedAt, undefined)
})

test('Brave HTTP 200 的错误响应不能当作空结果，也不暴露上游错误内容', async () => {
  const { search, SearchError } = await mod()
  for (const payload of [
    { error: { type: 'fixture' } },
    { type: 'search', web: { results: [] }, error: { type: 'fixture' } },
    {},
  ]) {
    const request: MockRequest = async url => response(url, JSON.stringify(payload))
    await assert.rejects(
      () =>
        search(braveConfig, 'fixture-key', 'test', undefined, undefined, {
          request,
          verifyPublicUrl: verifyAll,
        }),
      (error: unknown) =>
        error instanceof SearchError && error.code === 'failed' && !error.message.includes('fixture'),
    )
  }
})

test('Brave 的有效空响应可不含 web 字段', async () => {
  const { search } = await mod()
  for (const payload of [
    { type: 'search', mixed: {} },
    { type: 'search', web: { results: [] } },
  ]) {
    const request: MockRequest = async url => response(url, JSON.stringify(payload))
    assert.deepEqual(await search(braveConfig, 'fixture-key', 'test', undefined, undefined, { request }), [])
  }
})

test('Tavily API 使用 Bearer 头、POST JSON、include_domains 与日期范围', async () => {
  const { search } = await mod()
  let capturedUrl = ''
  let capturedOptions: RequestOptions = {}
  const now = Date.parse('2027-01-01T08:00:00Z')
  const key = 'tvly-secret-value'
  const request: MockRequest = async (url, options = {}) => {
    capturedUrl = url
    capturedOptions = options
    return response(
      url,
      JSON.stringify({
        results: [
          {
            title: '发布公告',
            url: 'https://www.zhihu.com/question/123',
            content: '公开索引摘录',
            published_date: 'Wed, 30 Dec 2026 08:00:00 GMT',
          },
          {
            title: '旧帖',
            url: 'https://www.zhihu.com/question/1',
            content: '超过窗口',
            published_date: '2026-01-01T00:00:00Z',
          },
          {
            title: '伪造站',
            url: 'https://notzhihu.com/question/123',
            content: '不应通过后缀匹配',
          },
        ],
      }),
    )
  }

  const items = await search(tavilyConfig, key, 'AI 工具', 'zhihu.com', undefined, {
    request,
    verifyPublicUrl: verifyAll,
    now,
  })
  assert.equal(capturedUrl, 'https://api.tavily.com/search')
  assert.equal(capturedOptions.method, 'POST')
  assert.equal(capturedOptions.maxRedirects, 0)
  assert.equal(capturedOptions.headers?.authorization, `Bearer ${key}`)
  const payload = JSON.parse(capturedOptions.body ?? '{}') as Record<string, unknown>
  assert.equal(payload.query, 'AI 工具 site:zhihu.com')
  assert.equal(payload.time_range, 'month')
  assert.equal(payload.search_depth, 'basic')
  assert.deepEqual(payload.include_domains, ['zhihu.com'])
  assert.equal(payload.api_key, undefined)

  assert.equal(items.length, 1)
  assert.equal(items[0].url, 'https://www.zhihu.com/question/123')
  assert.equal(items[0].publishedAt, Date.parse('Wed, 30 Dec 2026 08:00:00 GMT'))
})

test('SearXNG 使用自建 HTTPS 基址追加 /search，并过滤无效时间与站点', async () => {
  const { search } = await mod()
  let capturedUrl = ''
  let capturedOptions: RequestOptions = {}
  const now = Date.parse('2027-01-01T08:00:00Z')
  const request: MockRequest = async (url, options = {}) => {
    capturedUrl = url
    capturedOptions = options
    return response(
      url,
      JSON.stringify({
        results: [
          {
            title: '结果一',
            url: 'https://reddit.com/r/programming/comments/1',
            content: '讨论摘要',
            publishedDate: '2026-12-31T00:00:00Z',
          },
          {
            title: '结果二',
            url: 'https://www.reddit.com/r/programming/comments/2',
            content: '无日期',
            publishedDate: null,
          },
          { title: '结果三', url: 'https://example.org/other', content: '站外' },
        ],
      }),
    )
  }

  const items = await search(searxConfig, 'optional-key', 'TypeScript', 'reddit.com', undefined, {
    request,
    verifyPublicUrl: verifyAll,
    now,
  })
  const url = new URL(capturedUrl)
  assert.equal(url.origin + url.pathname, 'https://search.example.org/app/search')
  assert.equal(url.searchParams.get('format'), 'json')
  assert.equal(url.searchParams.get('q'), 'TypeScript site:reddit.com')
  assert.equal(url.searchParams.get('time_range'), 'month')
  assert.equal(capturedOptions.maxRedirects, 0)
  assert.equal(capturedOptions.headers?.authorization, undefined)
  assert.equal(items.length, 2)
  assert.equal(items[0].publishedAt, Date.parse('2026-12-31T00:00:00Z'))
  assert.equal(items[1].publishedAt, undefined)
})

test('错误映射区分限流、无权限、离线、重定向和格式错误，且不泄露远程文本、查询或密钥', async () => {
  const { search, SearchError } = await mod()
  const secret = 'super-secret-key-999'
  const query = 'private-query-token-888'

  const cases: Array<[() => Promise<HttpResult>, string]> = [
    [async () => response('https://api.tavily.com/search', `rate limit ${secret} ${query}`, 429), 'limited'],
    [async () => response('https://api.tavily.com/search', `bad key ${secret} ${query}`, 401), 'denied'],
    [async () => response('https://api.tavily.com/search', `forbidden ${secret} ${query}`, 403), 'denied'],
    [
      async () =>
        response('https://api.tavily.com/search', '', 302, { location: 'https://attacker.example.org/' }),
      'failed',
    ],
    [
      async () =>
        response('https://api.tavily.com/search', `<html>${secret} ${query}</html>`, 200, {
          'content-type': 'text/html',
        }),
      'failed',
    ],
    [async () => response('https://api.tavily.com/search', '{"notResults":true}', 200), 'failed'],
    [
      async () => {
        throw new NetworkError('offline')
      },
      'offline',
    ],
    [
      async () => {
        throw new NetworkError('timeout')
      },
      'offline',
    ],
    [
      async () => {
        throw new NetworkError('aborted')
      },
      'failed',
    ],
    [
      async () => {
        throw new NetworkError('blocked')
      },
      'needsConfig',
    ],
    [async () => response('https://api.tavily.com/search', `boom ${secret} ${query}`, 500), 'failed'],
  ]

  for (const [handler, expectedCode] of cases) {
    await assert.rejects(
      () =>
        search(tavilyConfig, secret, query, undefined, undefined, {
          request: handler,
          verifyPublicUrl: verifyAll,
        }),
      (error: unknown) => {
        assert.ok(error instanceof SearchError)
        assert.equal(error.code, expectedCode)
        assert.ok(!error.message.includes(secret))
        assert.ok(!error.message.includes(query))
        assert.ok(!error.message.includes('attacker.example.org'))
        assert.ok(!error.message.includes('boom'))
        return true
      },
    )
  }
})

test('结果数量上限与并发限制生效，verifyPublicUrl 过滤掉私网解析域名', async () => {
  const { search } = await mod()
  let active = 0
  let maxActive = 0
  const items = Array.from({ length: 30 }, (_, index) => ({
    title: `Item ${index}`,
    url: `https://example-${index}.org/post`,
    content: `Snippet ${index}`,
  }))
  const request: MockRequest = async url => response(url, JSON.stringify({ results: items }))
  const verifyPublicUrl = async (url: string) => {
    active += 1
    maxActive = Math.max(maxActive, active)
    await new Promise(resolve => setTimeout(resolve, 10))
    active -= 1
    if (url.includes('example-0.org')) throw new NetworkError('blocked')
    return new URL(url)
  }

  const results = await search(tavilyConfig, 'tvly-test', 'test', undefined, undefined, {
    request,
    verifyPublicUrl,
  })
  assert.equal(results.length, 20)
  assert.ok(!results.some(item => item.url.includes('example-0.org')))
  assert.ok(maxActive <= 4, `并发过高: ${maxActive}`)
})

test('候选 DNS 全部因断网或超时无法校验时返回 offline', async () => {
  const { search, SearchError } = await mod()
  const request: MockRequest = async url =>
    response(
      url,
      JSON.stringify({
        results: [
          { title: '离线候选', url: 'https://one.example.org/a' },
          { title: '超时候选', url: 'https://two.example.org/a' },
        ],
      }),
    )
  const verifyPublicUrl = async (url: string) => {
    throw new NetworkError(url.includes('one.example.org') ? 'offline' : 'timeout')
  }

  await assert.rejects(
    () => search(searxConfig, undefined, 'test', undefined, undefined, { request, verifyPublicUrl }),
    (error: unknown) => error instanceof SearchError && error.code === 'offline',
  )
})

test('一条候选 DNS 离线时保留已验证结果，全部因安全规则拦截时返回空结果', async () => {
  const { search } = await mod()
  const request: MockRequest = async url =>
    response(
      url,
      JSON.stringify({
        results: [
          { title: '候选一', url: 'https://one.example.org/a' },
          { title: '候选二', url: 'https://two.example.org/a' },
        ],
      }),
    )
  const verifyPublicUrl = async (url: string) => {
    if (url.includes('one.example.org')) throw new NetworkError('offline')
    return new URL(url)
  }
  const results = await search(searxConfig, undefined, 'test', undefined, undefined, {
    request,
    verifyPublicUrl,
  })
  assert.deepEqual(
    results.map(item => item.url),
    ['https://two.example.org/a'],
  )

  assert.deepEqual(
    await search(searxConfig, undefined, 'test', undefined, undefined, {
      request,
      verifyPublicUrl: async () => {
        throw new NetworkError('blocked')
      },
    }),
    [],
  )
})

test('上游响应完成时即使没有候选也必须响应取消', async () => {
  const { search, SearchError } = await mod()
  const controller = new AbortController()
  const request: MockRequest = async url => {
    controller.abort()
    return response(url, '{"results":[]}')
  }
  await assert.rejects(
    () => search(searxConfig, undefined, 'test', undefined, controller.signal, { request }),
    (error: unknown) => error instanceof SearchError && error.code === 'failed' && /取消/.test(error.message),
  )
})

test('调用方取消时中止正在进行的候选 DNS 校验', async () => {
  const { search, SearchError } = await mod()
  const controller = new AbortController()
  const request: MockRequest = async url =>
    response(url, '{"results":[{"title":"条目","url":"https://example.org/a"}]}')
  let activeDnsSignal: AbortSignal | undefined
  const verifyPublicUrl = async (url: string, signal?: AbortSignal) => {
    activeDnsSignal = signal
    controller.abort()
    if (signal?.aborted) throw new NetworkError('aborted')
    return new URL(url)
  }
  await assert.rejects(
    () => search(searxConfig, undefined, 'test', undefined, controller.signal, { request, verifyPublicUrl }),
    (error: unknown) => error instanceof SearchError && error.code === 'failed' && /取消/.test(error.message),
  )
  assert.equal(activeDnsSignal?.aborted, true)
})

test('候选 DNS 共用同一个超时预算，到期后不校验下一批候选', async t => {
  const { search, SearchError } = await mod()
  const deadline = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal)
  const candidates = Array.from({ length: 8 }, (_, index) => ({
    title: `候选 ${index}`,
    url: `https://example-${index}.org/a`,
  }))
  const request: MockRequest = async url => response(url, JSON.stringify({ results: candidates }))
  const started: string[] = []
  const verifyPublicUrl = async (url: string, signal?: AbortSignal) => {
    started.push(url)
    if (!signal) throw new NetworkError('timeout')
    await new Promise<void>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new NetworkError('aborted')), { once: true })
      if (started.length === 4) deadline.abort()
    })
    return new URL(url)
  }

  await assert.rejects(
    () => search(searxConfig, undefined, 'test', undefined, undefined, { request, verifyPublicUrl }),
    (error: unknown) => error instanceof SearchError && error.code === 'offline',
  )
  assert.equal(started.length, 4)
})

test('Bing 遇到 HTML 或非 RSS 内容返回 failed，且不解析恶意 XML 实体', async () => {
  const { search, SearchError } = await mod()
  for (const body of [
    '<!doctype html><html><body>captcha</body></html>',
    '<!DOCTYPE rss [<!ENTITY xxe "boom">]><rss version="2.0"><channel><item><title>&xxe;</title><link>https://example.org/a</link></item></channel></rss>',
  ]) {
    const request: MockRequest = async url => response(url, body, 200, { 'content-type': 'text/xml' })
    await assert.rejects(
      () =>
        search(bingConfig, undefined, 'Node.js', undefined, undefined, { request, verifyPublicUrl: verifyAll }),
      (error: unknown) => error instanceof SearchError && error.code === 'failed',
    )
  }
})
