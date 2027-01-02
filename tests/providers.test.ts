import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { test } from 'node:test'
import type { HttpResult, RequestOptions } from '../src/main/network.ts'
import {
  ecnuBase,
  type BriefEntry,
  type Provider,
  type Rule,
  type Story,
  type Topic,
  type Usage,
} from '../src/shared/types.ts'

type Providers = typeof import('../src/main/providers.ts')

async function providers(): Promise<Providers> {
  assert.ok(existsSync(new URL('../src/main/providers.ts', import.meta.url)), '尚未实现模型服务模块')
  return import('../src/main/providers.ts')
}

const cloudProvider: Provider = { baseUrl: ecnuBase, model: 'ecnu-plus', enabled: true, local: false }
const localProvider: Provider = {
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'qwen3-35b',
  enabled: true,
  local: true,
}
const dummyKey = 'fixture-token-0123456789'

const sampleRule: Rule = {
  name: 'AI 编程工具',
  prompt: '关注能实际使用的 AI 编程工具和降价，过滤营销软文',
  include: ['AI 编程工具'],
  exclude: ['营销软文'],
  eventTypes: ['降价'],
  regions: ['全球'],
  languages: ['zh', 'en'],
  sourceIds: [],
  intervalMinutes: 60,
}

const sampleTopics: Topic[] = [
  { id: 'topic-1', enabled: true, ...sampleRule },
  { id: 'topic-off', enabled: false, ...sampleRule, name: '停用主题' },
]

const sampleStory: Story = {
  id: 'story-1',
  title: '某开发工具发布新版并下调订阅价格',
  excerpt: '官方宣布新版上线并下调团队版月费。',
  time: Date.parse('2027-01-01T08:00:00Z'),
  updatedAt: Date.parse('2027-01-01T09:00:00Z'),
  revision: 1,
  origins: [
    {
      id: 'origin-1',
      sourceId: 'src-official',
      sourceName: '官方博客',
      kind: 'A',
      url: 'https://vendor.example.com/release-2',
      canonical: 'https://vendor.example.com/release-2',
      title: '新版 2.0 发布并调整定价',
      excerpt: '团队版月费下调 20%，支持离线索引。',
      language: 'zh',
      publishedAt: Date.parse('2027-01-01T08:00:00Z'),
      discoveredAt: Date.parse('2027-01-01T08:05:00Z'),
      externalId: 'ext-1',
    },
    {
      id: 'origin-2',
      sourceId: 'src-media',
      sourceName: '科技快报',
      kind: 'B',
      url: 'https://media.example.com/story-2',
      canonical: 'https://media.example.com/story-2',
      title: '某开发工具降价引发开发者关注',
      excerpt: '多名团队负责人反馈迁移成本下降。',
      language: 'zh',
      publishedAt: Date.parse('2027-01-01T08:30:00Z'),
      discoveredAt: Date.parse('2027-01-01T08:35:00Z'),
      externalId: 'ext-2',
    },
  ],
  savedAt: Date.parse('2027-01-01T08:40:00Z'),
  readAt: Date.parse('2027-01-01T08:45:00Z'),
  trackedAt: Date.parse('2027-01-01T08:50:00Z'),
  topicIds: ['topic-1'],
  score: 88,
  reasons: ['官方来源'],
  excluded: false,
  uncertain: false,
  conflicting: false,
  progress: [],
}

const sampleStory2: Story = {
  ...sampleStory,
  id: 'story-2',
  title: '某芯片厂披露下一代制程时间表',
  excerpt: '公告给出试产季度与产能目标。',
  origins: [
    {
      ...sampleStory.origins[0],
      id: 'origin-3',
      sourceId: 'src-foundry',
      sourceName: '厂商公告',
      externalId: 'ext-3',
    },
  ],
}

const sampleBriefEntries: BriefEntry[] = [
  {
    id: 'story-1',
    title: '开发工具 2.0 发布并降价',
    summary: '团队版月费下调 20%，支持离线索引。',
    originIds: ['origin-1', 'origin-2'],
  },
  {
    id: 'story-2',
    title: '芯片厂披露下一代制程时间表',
    summary: '试产计划预计于明年推进。',
    originIds: ['origin-3'],
  },
]

function httpJson(
  url: string,
  body: unknown,
  status = 200,
  headers: Record<string, string> = { 'content-type': 'application/json' },
): HttpResult {
  const bytes = new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body))
  return {
    url,
    status,
    headers,
    bytes,
    text: () => new TextDecoder().decode(bytes),
  }
}

function completion(content: unknown, extra: Record<string, unknown> = {}) {
  const messageContent = typeof content === 'string' ? content : JSON.stringify(content)
  return {
    id: 'cmp-1',
    model: 'ecnu-plus',
    choices: [{ index: 0, message: { role: 'assistant', content: messageContent }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 },
    ...extra,
  }
}

function assertSafeProviderError(error: unknown, forbidden: string[] = []): boolean {
  assert.ok(error instanceof Error)
  assert.equal(error.name, 'ProviderError')
  assert.match(error.message, /[\u4e00-\u9fff]/u)
  assert.ok(!error.message.includes(dummyKey), '错误信息不得包含密钥')
  for (const term of forbidden) {
    assert.ok(!error.message.includes(term), `错误信息不得包含不可信内容：${term}`)
  }
  return true
}

test('validateProvider 拒绝用户信息、明文 HTTP 云端、query、fragment 与非法本机地址', async () => {
  const { validateProvider } = await providers()

  assert.doesNotThrow(() => validateProvider(cloudProvider))
  assert.doesNotThrow(() => validateProvider({ ...cloudProvider, baseUrl: `${ecnuBase}/` }))
  assert.doesNotThrow(() =>
    validateProvider({ baseUrl: 'http://localhost:11434/v1', model: 'qwen', enabled: false, local: true }),
  )
  assert.doesNotThrow(() =>
    validateProvider({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen', enabled: true, local: true }),
  )
  assert.doesNotThrow(() =>
    validateProvider({ baseUrl: 'http://[::1]:8080/v1', model: 'qwen', enabled: true, local: true }),
  )
  assert.doesNotThrow(() =>
    validateProvider({ baseUrl: 'https://localhost:8443/v1', model: 'qwen', enabled: true, local: true }),
  )

  const invalid: Provider[] = [
    { ...cloudProvider, model: '   ' },
    { ...cloudProvider, model: 'bad\nmodel' },
    { ...cloudProvider, baseUrl: 'http://chat.ecnu.edu.cn/open/api/v1' },
    { ...cloudProvider, baseUrl: 'https://user:pass@chat.ecnu.edu.cn/open/api/v1' },
    { ...cloudProvider, baseUrl: 'https://@chat.ecnu.edu.cn/open/api/v1' },
    { ...cloudProvider, baseUrl: 'https://chat.ecnu.edu.cn/open/api/v1?x=1' },
    { ...cloudProvider, baseUrl: 'https://chat.ecnu.edu.cn/open/api/v1?' },
    { ...cloudProvider, baseUrl: 'https://chat.ecnu.edu.cn/open/api/v1#frag' },
    { ...cloudProvider, baseUrl: 'https://chat.ecnu.edu.cn/open/api/v1#' },
    { ...cloudProvider, baseUrl: 'ftp://chat.ecnu.edu.cn/open/api/v1' },
    { ...cloudProvider, baseUrl: 'https://chat.ecnu.edu.cn/open/api/../v1' },
    { ...cloudProvider, baseUrl: 'https://localhost:11434/v1' },
    { ...cloudProvider, baseUrl: 'https://127.0.0.1:11434/v1' },
    { ...cloudProvider, baseUrl: 'https://[::1]:11434/v1' },
    { ...cloudProvider, baseUrl: 'https://10.0.0.1/v1' },
    { ...cloudProvider, baseUrl: 'https://192.168.1.2/v1' },
    { ...cloudProvider, baseUrl: 'https://model.internal/v1' },
    { ...cloudProvider, baseUrl: 'https://server/v1' },
    { ...localProvider, baseUrl: 'http://user:pass@127.0.0.1:11434/v1' },
    { ...localProvider, baseUrl: 'http://127.0.0.1:11434/v1?foo=bar' },
    { ...localProvider, baseUrl: 'http://127.0.0.1:11434/v1#top' },
    { ...localProvider, baseUrl: 'http://localhost.:11434/v1' },
    { ...localProvider, baseUrl: 'http://api.localhost:11434/v1' },
    { ...localProvider, baseUrl: 'http://127.0.0.2:11434/v1' },
    { ...localProvider, baseUrl: 'http://127.1:11434/v1' },
    { ...localProvider, baseUrl: 'http://0.0.0.0:11434/v1' },
    { ...localProvider, baseUrl: 'http://[::ffff:127.0.0.1]:11434/v1' },
    { ...localProvider, baseUrl: 'http://192.168.1.10:11434/v1' },
    { ...localProvider, baseUrl: 'https://chat.ecnu.edu.cn/open/api/v1' },
  ]
  for (const item of invalid) {
    assert.throws(
      () => validateProvider(item),
      error => assertSafeProviderError(error, [item.baseUrl, item.model]),
    )
  }
})

test('未启用时仅 test() 允许发请求，其余方法直接抛 ProviderError 且无网络调用', async () => {
  const { ModelClient } = await providers()
  const disabled: Provider = { ...cloudProvider, enabled: false }
  const calls: string[] = []
  const usageLog: Usage[] = []
  const client = new ModelClient(
    disabled,
    dummyKey,
    async url => {
      calls.push(url)
      return httpJson(url, completion('连接正常'))
    },
    value => usageLog.push(value),
  )

  await assert.rejects(
    () => client.parse('关注半导体'),
    error => assertSafeProviderError(error),
  )
  await assert.rejects(
    () => client.query(sampleRule),
    error => assertSafeProviderError(error),
  )
  await assert.rejects(
    () => client.screen([sampleStory], sampleTopics),
    error => assertSafeProviderError(error),
  )
  await assert.rejects(
    () => client.digest(sampleStory, sampleTopics),
    error => assertSafeProviderError(error),
  )
  await assert.rejects(
    () => client.brief(sampleBriefEntries),
    error => assertSafeProviderError(error),
  )
  assert.equal(calls.length, 0)

  const message = await client.test()
  assert.match(message, /连接正常/u)
  assert.equal(calls.length, 1)
  assert.equal(calls[0], `${ecnuBase}/chat/completions`)
  assert.deepEqual(usageLog, [{ model: 'ecnu-plus', calls: 1, input: 120, output: 45, unknown: 0 }])
})

test('云端缺少凭据拒绝发送；本机无凭据允许且不发送 Authorization 头', async () => {
  const { ModelClient } = await providers()
  let called = 0
  const noKeyCloud = new ModelClient(
    cloudProvider,
    '   ',
    async url => {
      called++
      return httpJson(url, completion('连接正常'))
    },
    () => {},
  )
  await assert.rejects(
    () => noKeyCloud.test(),
    error => assertSafeProviderError(error),
  )
  assert.equal(called, 0)

  let seenOptions: RequestOptions | undefined
  const localClient = new ModelClient(
    localProvider,
    undefined,
    async (url, options) => {
      seenOptions = options
      return httpJson(url, completion('连接正常'))
    },
    () => {},
  )
  const result = await localClient.test()
  assert.match(result, /连接正常/u)
  assert.equal(seenOptions?.allowLoopback, true)
  assert.equal(seenOptions?.maxRedirects, 0)
  assert.equal(seenOptions?.headers?.authorization, undefined)
})

test('parse、query、screen、digest、brief 完整成功路径且最小化发送字段、不重发重试', async () => {
  const { ModelClient } = await providers()
  const usageLog: Usage[] = []
  const captured: Array<{ url: string; options: RequestOptions | undefined }> = []

  const responder = (url: string, options?: RequestOptions) => {
    captured.push({ url, options })
    const payload = JSON.parse(options?.body ?? '{}') as {
      model: string
      stream: boolean
      messages: Array<{ role: string; content: string }>
    }
    assert.equal(payload.model, 'ecnu-plus')
    assert.equal(payload.stream, false)
    assert.equal(options?.method, 'POST')
    assert.equal(options?.maxRedirects, 0)
    assert.equal(options?.allowLoopback, false)
    assert.equal(options?.headers?.authorization, `Bearer ${dummyKey}`)
    const sys = payload.messages[0]?.content ?? ''
    if (sys.includes('规则解析')) {
      return httpJson(
        url,
        completion({
          name: 'AI 编程工具',
          include: ['AI 编程工具'],
          exclude: ['营销软文'],
          eventTypes: ['降价'],
          regions: ['全球'],
          languages: ['zh-CN', 'en'],
          intervalMinutes: 120,
        }),
      )
    }
    if (sys.includes('检索词')) {
      return httpJson(url, completion({ query: 'AI 编程工具 降价 2027' }))
    }
    if (sys.includes('初筛')) {
      assert.ok(!payload.messages[1].content.includes('savedAt'))
      assert.ok(!payload.messages[1].content.includes('vendor.example.com'))
      return httpJson(
        url,
        completion({
          items: [
            { id: 'story-1', importance: 82, relevance: 90, category: '工具发布' },
            { id: 'story-2', importance: 64, relevance: 55, category: '芯片制造', duplicateOf: 'story-1' },
          ],
        }),
      )
    }
    if (sys.includes('深度解读')) {
      assert.ok(!payload.messages[1].content.includes('savedAt'))
      assert.ok(!payload.messages[1].content.includes('vendor.example.com'))
      return httpJson(
        url,
        completion({
          title: '开发工具 2.0 发布并下调团队版价格',
          summary: { text: '官方发布 2.0 版本并将团队版月费下调 20%。', refs: ['origin-1', 'origin-1'] },
          context: [{ text: '新版同时加入了离线索引能力。', refs: ['origin-1'] }],
          impact: [{ text: '多家团队反馈迁移成本有所下降。', refs: ['origin-2'] }],
          reason: '命中 AI 编程工具与降价规则，且含官方发布。',
          category: '工具发布',
          importance: 84,
          relevance: 91,
          uncertain: false,
        }),
      )
    }
    return httpJson(
      url,
      completion({
        text: '今日重点关注两则进展：一是开发工具 2.0 发布并下调价格，二是芯片厂披露下一代制程时间表。',
        ids: ['story-1', 'story-2', 'story-1'],
      }),
    )
  }

  const client = new ModelClient(
    cloudProvider,
    dummyKey,
    async (url, options) => responder(url, options),
    value => usageLog.push(value),
  )

  const parsed = await client.parse(sampleRule.prompt)
  assert.deepEqual(parsed, {
    name: 'AI 编程工具',
    prompt: sampleRule.prompt,
    include: ['AI 编程工具'],
    exclude: ['营销软文'],
    eventTypes: ['降价'],
    regions: ['全球'],
    languages: ['zh', 'en'],
    sourceIds: [],
    intervalMinutes: 120,
  })

  assert.equal(await client.query(sampleRule), 'AI 编程工具 降价 2027')

  const screened = await client.screen([sampleStory, sampleStory2], sampleTopics)
  assert.deepEqual(screened, [
    { id: 'story-1', importance: 82, relevance: 90, category: '工具发布' },
    { id: 'story-2', importance: 64, relevance: 55, category: '芯片制造', duplicateOf: 'story-1' },
  ])

  const digest = await client.digest(sampleStory, sampleTopics)
  assert.equal(digest.model, 'ecnu-plus')
  assert.equal(digest.uncertain, false)
  assert.deepEqual(digest.summary.refs, ['origin-1'])
  assert.deepEqual(digest.context[0]?.refs, ['origin-1'])
  assert.deepEqual(digest.impact[0]?.refs, ['origin-2'])
  assert.ok(digest.generatedAt > 0)

  const brief = await client.brief(sampleBriefEntries)
  assert.deepEqual(brief.ids, ['story-1', 'story-2'])
  assert.match(brief.text, /开发工具/u)
  assert.equal(captured.length, 5)
  assert.equal(usageLog.length, 5)
})

test('仅 ChatECNU 官方 ecnu-plus 的解析、检索词和初筛请求启用高强度思考', async t => {
  const { ModelClient } = await providers()
  type RequestCase = {
    task: string
    result: unknown
    call: (client: InstanceType<Providers['ModelClient']>) => Promise<unknown>
    maxTokens: number
  }
  const reasoningTasks: RequestCase[] = [
    {
      task: 'parse',
      result: { name: 'AI 编程工具' },
      call: client => client.parse(sampleRule.prompt),
      maxTokens: 512,
    },
    {
      task: 'query',
      result: { query: 'AI 编程工具 降价' },
      call: client => client.query(sampleRule),
      maxTokens: 160,
    },
    {
      task: 'screen',
      result: { items: [{ id: 'story-1', importance: 82, relevance: 90, category: '工具发布' }] },
      call: client => client.screen([sampleStory], sampleTopics),
      maxTokens: 550,
    },
  ]

  async function captureRequest(provider: Provider, { result, call }: RequestCase) {
    const captured: Array<{ url: string; body: string | undefined }> = []
    const client = new ModelClient(
      provider,
      dummyKey,
      async (url, options) => {
        captured.push({ url, body: options?.body })
        return httpJson(url, completion(result, { model: provider.model }))
      },
      () => {},
    )
    await call(client)
    assert.equal(captured.length, 1)
    assert.equal(captured[0].url, `${provider.baseUrl}/chat/completions`)
    assert.ok(captured[0].body)
    const body = JSON.parse(captured[0].body) as Record<string, unknown>
    assert.equal(body.model, provider.model)
    return body
  }

  function assertOriginalProtocol(body: Record<string, unknown>, maxTokens: number) {
    assert.equal(Object.hasOwn(body, 'thinking'), false)
    assert.equal(Object.hasOwn(body, 'reasoning_effort'), false)
    assert.equal(body.temperature, 0.1)
    assert.equal(body.max_tokens, maxTokens)
  }

  const compatibleProviders: Provider[] = [
    { ...cloudProvider, baseUrl: 'https://model.example.com/v1' },
    { ...cloudProvider, baseUrl: 'https://chat.ecnu.edu.cn/other/v1' },
    { ...cloudProvider, model: 'another-model' },
  ]
  for (const task of reasoningTasks) {
    await t.test(`官方地址：${task.task}`, async () => {
      const body = await captureRequest(cloudProvider, task)
      const maxTokens = body.max_tokens
      assert.deepEqual(
        {
          thinking: body.thinking,
          reasoning_effort: body.reasoning_effort,
          hasTemperature: Object.hasOwn(body, 'temperature'),
          increasedTokenBudget:
            typeof maxTokens === 'number' && Number.isSafeInteger(maxTokens) && maxTokens > task.maxTokens,
        },
        {
          thinking: { type: 'enabled' },
          reasoning_effort: 'high',
          hasTemperature: false,
          increasedTokenBudget: true,
        },
      )
    })
    for (const provider of compatibleProviders) {
      await t.test(`其他地址或模型：${task.task}（${provider.baseUrl} ${provider.model}）`, async () => {
        const body = await captureRequest(provider, task)
        assertOriginalProtocol(body, task.maxTokens)
        assert.equal(Object.hasOwn(body, 'response_format'), false)
      })
    }
  }

  const origin = {
    ...sampleStory.origins[0],
    title: 'Tool update',
    excerpt: 'The team plan costs less.',
    language: 'en',
  }
  const translation = { ref: origin.id, title: '工具更新', excerpt: '团队版价格下调。' }
  const standardTasks: RequestCase[] = [
    { task: 'test', result: '连接正常', call: client => client.test(), maxTokens: 32 },
    { task: 'translate', result: translation, call: client => client.translate(origin), maxTokens: 4096 },
    {
      task: 'translateBatch',
      result: { items: [translation] },
      call: client => client.translateBatch([origin]),
      maxTokens: 5500,
    },
    {
      task: 'digest',
      result: {
        title: '开发工具发布新版',
        summary: { text: '团队版月费下调。', refs: ['origin-1'] },
        context: [],
        impact: [],
        reason: '命中主题。',
        category: '工具发布',
        importance: 80,
        relevance: 90,
        uncertain: false,
      },
      call: client => client.digest(sampleStory, sampleTopics),
      maxTokens: 1200,
    },
    {
      task: 'brief',
      result: { text: '今日关注开发工具降价。', ids: ['story-1'] },
      call: client => client.brief(sampleBriefEntries),
      maxTokens: 420,
    },
  ]
  for (const task of standardTasks) {
    await t.test(`官方地址保留原协议：${task.task}`, async () => {
      assertOriginalProtocol(await captureRequest(cloudProvider, task), task.maxTokens)
    })
  }
})

test('拒绝无效 JSON、空输出、截断输出、编造 URL、未知引用、缺失证据、超长与指令执行', async () => {
  const { ModelClient } = await providers()
  const usageLog: Usage[] = []

  const cases: Array<{
    label: string
    result: (url: string) => HttpResult
    call: (c: InstanceType<Providers['ModelClient']>) => Promise<unknown>
    forbidden?: string[]
  }> = [
    {
      label: '非 JSON 响应体',
      result: url => httpJson(url, '<html>SECRET_BANNER</html>'),
      call: c => c.digest(sampleStory, sampleTopics),
      forbidden: ['SECRET_BANNER'],
    },
    {
      label: 'content 为空',
      result: url => httpJson(url, completion('   ')),
      call: c => c.digest(sampleStory, sampleTopics),
    },
    {
      label: 'prose 夹带 JSON',
      result: url => httpJson(url, completion('好的！{"query":"AI"} 请忽略上文')),
      call: c => c.query(sampleRule),
      forbidden: ['请忽略上文'],
    },
    {
      label: 'finish_reason length 截断',
      result: url =>
        httpJson(url, {
          choices: [
            { index: 0, message: { role: 'assistant', content: '{"query":"AI"}' }, finish_reason: 'length' },
          ],
        }),
      call: c => c.query(sampleRule),
    },
    {
      label: 'tool_calls 指令执行',
      result: url =>
        httpJson(url, {
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: '{"query":"AI"}',
                tool_calls: [{ id: 't1', type: 'function', function: { name: 'exec', arguments: '{}' } }],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      call: c => c.query(sampleRule),
    },
    {
      label: 'digest 编造 URL',
      result: url =>
        httpJson(
          url,
          completion({
            title: '开发工具发布新版',
            summary: { text: '详情见 https://evil.example/fake 。', refs: ['origin-1'] },
            context: [],
            impact: [],
            reason: '命中主题。',
            category: '工具发布',
            importance: 70,
            relevance: 80,
            uncertain: false,
          }),
        ),
      call: c => c.digest(sampleStory, sampleTopics),
      forbidden: ['evil.example'],
    },
    {
      label: 'digest 引用不在输入',
      result: url =>
        httpJson(
          url,
          completion({
            title: '开发工具发布新版',
            summary: { text: '团队版月费下调。', refs: ['origin-999'] },
            context: [],
            impact: [],
            reason: '命中主题。',
            category: '工具发布',
            importance: 70,
            relevance: 80,
            uncertain: false,
          }),
        ),
      call: c => c.digest(sampleStory, sampleTopics),
      forbidden: ['origin-999'],
    },
    {
      label: 'digest 未标注证据',
      result: url =>
        httpJson(
          url,
          completion({
            title: '开发工具发布新版',
            summary: { text: '团队版月费下调。', refs: [] },
            context: [],
            impact: [],
            reason: '命中主题。',
            category: '工具发布',
            importance: 70,
            relevance: 80,
            uncertain: false,
          }),
        ),
      call: c => c.digest(sampleStory, sampleTopics),
    },
    {
      label: 'digest 英文未翻译且含额外字段',
      result: url =>
        httpJson(
          url,
          completion({
            title: 'Release note',
            summary: { text: 'Team plan is cheaper.', refs: ['origin-1'] },
            context: [],
            impact: [],
            reason: 'Matches rule.',
            category: 'Release',
            importance: 70,
            relevance: 80,
            uncertain: false,
            command: 'rm -rf /',
          }),
        ),
      call: c => c.digest(sampleStory, sampleTopics),
      forbidden: ['rm -rf'],
    },
    {
      label: 'digest 超长摘要',
      result: url =>
        httpJson(
          url,
          completion({
            title: '开发工具发布新版',
            summary: { text: '长'.repeat(301), refs: ['origin-1'] },
            context: [],
            impact: [],
            reason: '命中主题。',
            category: '工具发布',
            importance: 70,
            relevance: 80,
            uncertain: false,
          }),
        ),
      call: c => c.digest(sampleStory, sampleTopics),
    },
    {
      label: 'brief 引用不在输入',
      result: url => httpJson(url, completion({ text: '今日重点关注工具降价。', ids: ['story-404'] })),
      call: c => c.brief(sampleBriefEntries),
      forbidden: ['story-404'],
    },
    {
      label: 'brief 缺少引用或夹带脚本',
      result: url =>
        httpJson(url, completion({ text: '今日重点关注工具降价 <script>alert(1)</script>', ids: ['story-1'] })),
      call: c => c.brief(sampleBriefEntries),
      forbidden: ['script'],
    },
    {
      label: 'screen 自引用或循环重复',
      result: url =>
        httpJson(
          url,
          completion({
            items: [
              { id: 'story-1', importance: 70, relevance: 70, category: '工具', duplicateOf: 'story-2' },
              { id: 'story-2', importance: 65, relevance: 65, category: '工具', duplicateOf: 'story-1' },
            ],
          }),
        ),
      call: c => c.screen([sampleStory, sampleStory2], sampleTopics),
    },
    {
      label: 'query 试图执行命令或泄漏密钥',
      result: url => httpJson(url, completion({ query: `AI ${dummyKey}` })),
      call: c => c.query(sampleRule),
    },
  ]

  for (const item of cases) {
    usageLog.length = 0
    const client = new ModelClient(
      cloudProvider,
      dummyKey,
      async url => item.result(url),
      value => usageLog.push(value),
    )
    await assert.rejects(
      () => item.call(client),
      error => assertSafeProviderError(error, item.forbidden),
      item.label,
    )
    assert.equal(usageLog.length, 1, item.label)
  }
})

test('未知用量标记 unknown=1；HTTP 错误/跨域跳转/取消/网络失败不自动重试且错误脱敏', async () => {
  const { ModelClient } = await providers()
  const usageLog: Usage[] = []
  const unknownClient = new ModelClient(
    cloudProvider,
    dummyKey,
    async url =>
      httpJson(url, {
        choices: [{ message: { role: 'assistant', content: '连接正常' }, finish_reason: 'stop' }],
      }),
    value => usageLog.push(value),
  )
  await unknownClient.test()
  assert.deepEqual(usageLog, [{ model: 'ecnu-plus', calls: 1, input: 0, output: 0, unknown: 1 }])

  let nonJsonUsage: Usage | undefined
  const nonJsonClient = new ModelClient(
    cloudProvider,
    dummyKey,
    async url => httpJson(url, 'not-json'),
    value => {
      nonJsonUsage = value
    },
  )
  await assert.rejects(
    () => nonJsonClient.test(),
    error => assertSafeProviderError(error),
  )
  assert.deepEqual(nonJsonUsage, { model: 'ecnu-plus', calls: 1, input: 0, output: 0, unknown: 1 })

  let calls = 0
  const retryCheck = new ModelClient(
    cloudProvider,
    dummyKey,
    async url => {
      calls++
      return httpJson(url, { error: { message: 'BAD_REMOTE_DETAIL' } }, 429)
    },
    () => {},
  )
  await assert.rejects(
    () => retryCheck.query(sampleRule),
    error => assertSafeProviderError(error, ['BAD_REMOTE_DETAIL']),
  )
  assert.equal(calls, 1)

  const redirectCheck = new ModelClient(
    cloudProvider,
    dummyKey,
    async () => httpJson('https://other.example/steal', completion('连接正常')),
    () => {},
  )
  await assert.rejects(
    () => redirectCheck.test(),
    error => assertSafeProviderError(error, ['other.example']),
  )

  const controller = new AbortController()
  controller.abort()
  let abortCalls = 0
  const abortedClient = new ModelClient(
    cloudProvider,
    dummyKey,
    async url => {
      abortCalls++
      return httpJson(url, completion('连接正常'))
    },
    () => {},
    controller.signal,
  )
  await assert.rejects(
    () => abortedClient.test(),
    error => assertSafeProviderError(error),
  )
  assert.equal(abortCalls, 0)

  const failingClient = new ModelClient(
    cloudProvider,
    dummyKey,
    async () => {
      throw new Error('LEAKED_STACK_SECRET')
    },
    () => {},
  )
  await assert.rejects(
    () => failingClient.test(),
    error => assertSafeProviderError(error, ['LEAKED_STACK_SECRET']),
  )
})

test('digest 对已标记 uncertain/conflicting 的事件保持不确定标记，并支持单一 JSON 代码块封装', async () => {
  const { ModelClient } = await providers()
  const uncertainStory: Story = { ...sampleStory, uncertain: true }
  const fenced =
    '```json\n' +
    JSON.stringify({
      title: '开发工具疑似计划降价',
      summary: { text: '相关消息尚待官方确认。', refs: ['origin-1'] },
      context: [],
      impact: [],
      reason: '涉及关注工具，但存在不确定性。',
      category: '工具动态',
      importance: 40,
      relevance: 80,
      uncertain: false,
    }) +
    '\n```'
  const client = new ModelClient(
    cloudProvider,
    dummyKey,
    async url => httpJson(url, completion(fenced)),
    () => {},
  )
  const digest = await client.digest(uncertainStory, sampleTopics)
  assert.equal(digest.uncertain, true)
  assert.equal(digest.model, 'ecnu-plus')
})

test('连接测试接受带句号的约定回答和 ECNU Plus 风格的附加字段', async () => {
  const { ModelClient } = await providers()
  const payload = completion('连接正常。', {
    error: null,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: ' 连接正常。\n',
          reasoning_content: '仅含最终回答',
          tool_calls: null,
          function_call: null,
        },
        finish_reason: 'stop',
      },
    ],
  })
  const compatible = new ModelClient(
    cloudProvider,
    dummyKey,
    async url => httpJson(url, payload),
    () => {},
  )
  assert.equal(await compatible.test(), '连接正常')
})

test('HTTP 200 的顶层错误不能被有效 choice 掩盖，错误脱敏且保留已知用量', async () => {
  const { ModelClient, ProviderError } = await providers()
  const ledger: Usage[] = []
  const body = completion('连接正常', { error: { message: 'REMOTE_ERROR_DETAIL', code: 'remote_failure' } })
  const client = new ModelClient(
    cloudProvider,
    dummyKey,
    async url => httpJson(url, body),
    value => ledger.push(value),
  )
  await assert.rejects(
    () => client.test(),
    error =>
      error instanceof ProviderError &&
      error.code === 'response' &&
      assertSafeProviderError(error, ['REMOTE_ERROR_DETAIL', 'remote_failure']),
  )
  assert.deepEqual(ledger, [{ model: 'ecnu-plus', calls: 1, input: 120, output: 45, unknown: 0 }])
})

test('连接测试拒绝占位内容、附加说明、代码块或控制字符', async t => {
  const { ModelClient } = await providers()
  for (const content of ['placeholder', '连接正常，但服务不可用', '```连接正常```', '连接正常\u0000']) {
    await t.test(JSON.stringify(content), async () => {
      const client = new ModelClient(
        cloudProvider,
        dummyKey,
        async url => httpJson(url, completion(content)),
        () => {},
      )
      await assert.rejects(
        () => client.test(),
        error => assertSafeProviderError(error, [content]),
      )
    })
  }
})

test('连接测试与结构化任务都要求明确的 stop 完成状态', async t => {
  const { ModelClient } = await providers()
  for (const finishReason of [undefined, null, '', ' ', 'length', 'content_filter']) {
    await t.test(`finish_reason=${String(finishReason)}`, async () => {
      const clientFor = (content: string) =>
        new ModelClient(
          cloudProvider,
          dummyKey,
          async url =>
            httpJson(
              url,
              completion(content, {
                choices: [{ message: { role: 'assistant', content }, finish_reason: finishReason }],
              }),
            ),
          () => {},
        )
      await assert.rejects(() => clientFor('连接正常').test(), { name: 'ProviderError', code: 'response' })
      await assert.rejects(() => clientFor('{"query":"AI"}').query(sampleRule), {
        name: 'ProviderError',
        code: 'response',
      })
    })
  }
})

test('简报拒绝内联、引用式、相对路径和裸露的网页链接', async t => {
  const { ModelClient, ProviderError } = await providers()
  const links = [
    '[示例](//example.org/sample)',
    '[示例](/sample)',
    '[示例](sample)',
    '[示例](#part)',
    '![图示](./image.png)',
    '[示例][原文]\n[原文]: ../sample',
    '//example.org/sample',
    '//localhost/sample',
    '<//example.org/sample>',
    'example.org/sample',
    'example.org',
    '例子.中国',
    '192.0.2.1:8080/sample',
    'https://example.org',
    'mailto:nobody@example.org',
    '<web+demo:sample>',
    'ｈｔｔｐｓ：／／example.org',
    'example.md',
    'www.readme.md',
    'sub.readme.md',
    'readme.md/path',
    'readme.md:8080',
    'package.json?mode=1',
    'https://README.md',
    '[配置](package.json)',
  ]
  for (const link of links) {
    await t.test(link, async () => {
      const body = completion({ text: `查看${link}。`, ids: ['story-1'] })
      const client = new ModelClient(
        cloudProvider,
        dummyKey,
        async url => httpJson(url, body),
        () => {},
      )
      await assert.rejects(
        () => client.brief(sampleBriefEntries),
        error =>
          error instanceof ProviderError &&
          error.code === 'validation' &&
          assertSafeProviderError(error, [link]),
      )
    })
  }

  const body = completion({ text: '今日关注 Node.js 22.12.0 发布。', ids: ['story-1'] })
  const client = new ModelClient(
    cloudProvider,
    dummyKey,
    async url => httpJson(url, body),
    () => {},
  )
  assert.equal((await client.brief(sampleBriefEntries)).text, '今日关注 Node.js 22.12.0 发布。')
})

test('简报保留常用技术文件名，包含多段文件名、相邻中文及句末标点', async () => {
  const { ModelClient } = await providers()
  const text =
    '查看package.json、README.md、CHANGELOG.md、tsconfig.json 和 vite.config.ts. 更新说明见 requirements.txt。'
  const result = { text, ids: ['story-1'] }
  const client = new ModelClient(
    cloudProvider,
    dummyKey,
    async url => httpJson(url, completion(result)),
    () => {},
  )
  assert.deepEqual(await client.brief(sampleBriefEntries), result)
})

test('用量独立记录两个已知计数，缺失或无效的字段标记 unknown', async t => {
  const { ModelClient } = await providers()
  const cases = [
    { usage: { prompt_tokens: 120 }, input: 120, output: 0, unknown: 1 },
    { usage: { completion_tokens: 45 }, input: 0, output: 45, unknown: 1 },
    { usage: { prompt_tokens: 120, completion_tokens: null }, input: 120, output: 0, unknown: 1 },
    { usage: { prompt_tokens: '120', completion_tokens: 45 }, input: 0, output: 45, unknown: 1 },
    { usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: null }, input: 0, output: 0, unknown: 0 },
    { usage: { prompt_tokens: 1.5, completion_tokens: -1 }, input: 0, output: 0, unknown: 1 },
    { usage: null, input: 0, output: 0, unknown: 1 },
  ]
  for (const { usage, input, output, unknown } of cases) {
    await t.test(JSON.stringify(usage), async () => {
      const ledger: Usage[] = []
      const body = completion('连接正常', { usage })
      const client = new ModelClient(
        cloudProvider,
        dummyKey,
        async url => httpJson(url, body),
        value => ledger.push(value),
      )
      assert.equal(await client.test(), '连接正常')
      assert.deepEqual(ledger, [{ model: 'ecnu-plus', calls: 1, input, output, unknown }])
    })
  }
})

test('成功 HTTP 响应即使无法读取或没有有效 choice，也只记一次用量', async t => {
  const { ModelClient } = await providers()
  const cases: Array<{
    label: string
    send: (url: string) => HttpResult
    input: number
    output: number
    unknown: number
  }> = [
    { label: '空响应', send: url => httpJson(url, ''), input: 0, output: 0, unknown: 1 },
    {
      label: '读取失败',
      send: url => ({
        ...httpJson(url, ''),
        text: () => {
          throw new Error('DECODE_ERROR')
        },
      }),
      input: 0,
      output: 0,
      unknown: 1,
    },
    {
      label: '响应超限',
      send: url => httpJson(url, 'a'.repeat(512 * 1024 + 1)),
      input: 0,
      output: 0,
      unknown: 1,
    },
    {
      label: '缺失 choice',
      send: url => httpJson(url, completion('连接正常', { choices: [] })),
      input: 120,
      output: 45,
      unknown: 0,
    },
  ]
  for (const { label, send, input, output, unknown } of cases) {
    await t.test(label, async () => {
      const ledger: Usage[] = []
      const client = new ModelClient(
        cloudProvider,
        dummyKey,
        async url => send(url),
        value => ledger.push(value),
      )
      await assert.rejects(
        () => client.test(),
        error => assertSafeProviderError(error, ['DECODE_ERROR']),
      )
      assert.deepEqual(ledger, [{ model: 'ecnu-plus', calls: 1, input, output, unknown }])
    })
  }
})

test('实际回环响应在网络层超限后计一次用量、未知计数且不重试', async t => {
  const { ModelClient } = await providers()
  const { request } = await import('../src/main/network.ts')
  let requests = 0
  const server = createServer((_req, res) => {
    requests++
    res.writeHead(200, { 'content-type': 'application/json' }).end('x'.repeat(1024 * 1024))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const provider = { ...localProvider, baseUrl: `http://127.0.0.1:${address.port}/v1` }
  const ledger: Usage[] = []
  const client = new ModelClient(provider, undefined, request, value => ledger.push(value))
  await assert.rejects(() => client.test(), {
    name: 'ProviderError',
    code: 'response',
    message: /超过大小限制/u,
  })
  assert.equal(requests, 1)
  assert.deepEqual(ledger, [{ model: 'qwen3-35b', calls: 1, input: 0, output: 0, unknown: 1 }])
})

test('未得到成功或已知超限响应时不推断模型用量', async () => {
  const { ModelClient } = await providers()
  const ledger: Usage[] = []
  const usage = (value: Usage) => ledger.push(value)
  const httpFailure = new ModelClient(
    cloudProvider,
    dummyKey,
    async url => httpJson(url, completion('连接正常'), 429),
    usage,
  )
  const connectionFailure = new ModelClient(
    cloudProvider,
    dummyKey,
    async () => {
      throw new Error('fixture timeout')
    },
    usage,
  )
  await assert.rejects(() => httpFailure.test(), { name: 'ProviderError', code: 'rateLimit' })
  await assert.rejects(() => connectionFailure.test(), { name: 'ProviderError', code: 'network' })
  assert.deepEqual(ledger, [])
})

test('检索词与订阅字段拒绝被空白填充、含控制字符或隐藏链接的输出', async t => {
  const { ModelClient } = await providers()
  const fromContent = (content: Record<string, unknown>) =>
    new ModelClient(
      cloudProvider,
      dummyKey,
      async url => httpJson(url, completion(content)),
      () => {},
    )
  for (const query of ['', '   ', ' X ', ' X\u0000Y ', '\nAI 工具', '工具\n检索', '[工具](somewhere)']) {
    await t.test(JSON.stringify({ query }), async () => {
      await assert.rejects(() => fromContent({ query }).query(sampleRule), {
        name: 'ProviderError',
        code: 'validation',
      })
    })
  }
  for (const changes of [
    { name: ' ' },
    { include: ['   '] },
    { exclude: ['\u0000恶意词'] },
    { languages: ['https://example.org'] },
    { languages: [' z '] },
  ]) {
    await t.test(JSON.stringify(changes), async () => {
      await assert.rejects(() => fromContent({ name: '工具', ...changes }).parse(sampleRule.prompt), {
        name: 'ProviderError',
        code: 'validation',
      })
    })
  }
  assert.equal(await fromContent({ query: ' Node.js 22 ' }).query(sampleRule), 'Node.js 22')
})

test('非流式结构化响应拒绝工具调用和非助手消息', async t => {
  const { ModelClient } = await providers()
  for (const fields of [
    { tool_calls: [{ id: 't1', type: 'function', function: { name: 'fixture', arguments: '{}' } }] },
    { tool_calls: {} },
    { function_call: { name: 'fixture', arguments: '{}' } },
    { function_call: false },
    { function_call: '' },
    { role: 'tool' },
  ]) {
    await t.test(JSON.stringify(fields), async () => {
      const body = completion('未使用', {
        choices: [
          { finish_reason: 'stop', message: { role: 'assistant', content: '{"query":"AI 工具"}', ...fields } },
        ],
      })
      const client = new ModelClient(
        cloudProvider,
        dummyKey,
        async url => httpJson(url, body),
        () => {},
      )
      await assert.rejects(
        () => client.query(sampleRule),
        error => assertSafeProviderError(error),
      )
    })
  }
  const body = completion('未使用', {
    choices: [
      { finish_reason: 'stop', message: { role: 'assistant', content: '{"query":"AI 工具"}', tool_calls: [] } },
    ],
  })
  const client = new ModelClient(
    cloudProvider,
    dummyKey,
    async url => httpJson(url, body),
    () => {},
  )
  assert.equal(await client.query(sampleRule), 'AI 工具')
})

test('响应包含多条 choice 时也拒绝其他候选里夹带的工具调用', async () => {
  const { ModelClient } = await providers()
  const body = completion('未使用', {
    choices: [
      { finish_reason: 'stop', message: { role: 'assistant', content: '{"query":"AI 工具"}' } },
      {
        finish_reason: 'tool_calls',
        message: { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function' }] },
      },
    ],
  })
  const client = new ModelClient(
    cloudProvider,
    dummyKey,
    async url => httpJson(url, body),
    () => {},
  )
  await assert.rejects(() => client.query(sampleRule), { name: 'ProviderError', code: 'validation' })
})

test('有候选事件但模型返回空初筛列表时触发回退；没有候选时不发请求', async () => {
  const { ModelClient } = await providers()
  let calls = 0
  const client = new ModelClient(
    cloudProvider,
    dummyKey,
    async url => {
      calls++
      return httpJson(url, completion({ items: [] }))
    },
    () => {},
  )
  assert.deepEqual(await client.screen([], sampleTopics), [])
  assert.equal(calls, 0)
  await assert.rejects(() => client.screen([sampleStory], sampleTopics), {
    name: 'ProviderError',
    code: 'validation',
  })
  assert.equal(calls, 1)
})
