import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Library } from '../src/main/library.ts'
import { Collector, sourceUrl } from '../src/main/sync.ts'
import { validateInput, validateOutput } from '../src/shared/contract.ts'
import { defaults } from '../src/shared/types.ts'

const xml =
  '<rss version="2.0"><channel><title>订阅测试</title><item><title>仅用于测试</title><link>https://example.org/item</link></item></channel></rss>'
const html =
  '<html><head><link rel="alternate" type="application/rss+xml" href="https://example.org/feed?secret=private"></head></html>'
test('不允许通过发现到的订阅 URL 带入凭据，试读在发起第二次请求前阻止', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  let calls = 0
  const collector = new Collector(db, async url => {
    const data = calls++ === 0 ? html : xml
    return { url, status: 200, headers: {}, bytes: Buffer.from(data), text: () => data }
  })
  await assert.rejects(() => collector.inspect('https://example.org/'), /订阅|凭据/)
  assert.equal(calls, 1)
  for (const field of [
    'access_token',
    'apikey',
    'api-key',
    'auth_token',
    'jwt',
    'key',
    'secret',
    'password',
    'sig',
    'x-amz-credential',
  ]) {
    assert.throws(() => sourceUrl(`https://news.example.org/feed?${field}=private`))
  }
})
test('带凭据的原文和图片不进入库或快照，正常业务参数仍可读取', t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  const item = {
    url: 'https://news.example.org/post?story=142',
    title: '普通业务参数',
    externalId: 'sample',
    excerpt: '摘录',
    image: 'https://example.org/cover.jpg?signature=private',
  }
  db.ingest('ithome', [
    item,
    {
      ...item,
      title: '含敏感参数',
      externalId: 'other',
      url: 'https://news.example.org/story?access_token=private',
    },
  ])
  const output = validateOutput('list', db.stories())
  assert.doesNotMatch(JSON.stringify(output), /private/)
  assert.equal(output.length, 1)
  assert.equal(output[0].origins[0].url, 'https://news.example.org/post?story=142')
  assert.equal(output[0].imageId, undefined)
})
test('偏好配置禁止夹带密钥，服务授权值不能成为普通模型名称或地址', () => {
  const key = 'this-is-only-a-test-credential'
  assert.throws(() =>
    validateInput('saveProvider', { key, slot: 'ai', config: { ...defaults.ai, model: key } }),
  )
  assert.throws(() =>
    validateInput('saveProvider', {
      key,
      slot: 'ai',
      config: { ...defaults.ai, baseUrl: `https://example.org/${key}/v1` },
    }),
  )
  assert.throws(() =>
    validateInput('saveSearch', {
      key,
      config: { ...defaults.search, engine: 'searxng', endpoint: `https://example.org/${key}` },
    }),
  )
  assert.throws(() => validateInput('preferences', { accessToken: key }))
})
