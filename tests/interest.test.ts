import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import type { Candidate, Signal, Topic } from '../src/shared/interest.ts'

async function interest() {
  assert.ok(existsSync(new URL('../src/shared/interest.ts', import.meta.url)), '尚无本地兴趣规则与评分模块')
  return import('../src/shared/interest.ts')
}

const now = Date.parse('2026-10-22T09:00:00Z')
const hour = 3_600_000
const current: Candidate = {
  title: 'Vestas wins offshore wind contract in Europe',
  excerpt: 'The developer published the contract notice.',
  sourceId: 'vestas',
  sourceName: 'Vestas',
  kind: 'A',
  publishedAt: now - hour,
  discoveredAt: now,
  language: 'en-GB',
}

function topic(overrides: Partial<Topic> = {}): Topic {
  return {
    id: 'wind',
    enabled: true,
    name: '海上风电',
    prompt: '',
    include: ['offshore wind'],
    exclude: [],
    eventTypes: [],
    regions: [],
    languages: [],
    sourceIds: [],
    intervalMinutes: 60,
    ...overrides,
  }
}

test('从中文混排订阅分出任意主题、实体、事件、排除项、地区、语言和频率', async () => {
  const { parseRule } = await interest()
  const prompt =
    '我想关注海上风电和固态电池，重点关注 Vestas、CATL 的中标、投产；排除带货和招聘；仅看欧洲和中国的中文及英文报道；每 2 小时更新'
  const rule = parseRule(prompt)
  assert.equal(rule.prompt, prompt)
  assert.equal(rule.name, '海上风电')
  assert.deepEqual(rule.include, ['海上风电', '固态电池', 'Vestas', 'CATL'])
  assert.deepEqual(rule.eventTypes, ['中标', '投产'])
  assert.deepEqual(rule.exclude, ['带货', '招聘'])
  assert.deepEqual(rule.regions, ['欧洲', '中国'])
  assert.deepEqual(rule.languages, ['zh', 'en'])
  assert.deepEqual(rule.sourceIds, [])
  assert.equal(rule.intervalMinutes, 120)
})

test('按英文自然语言和显式字段提取短语，保留未知事件类型', async () => {
  const { parseRule } = await interest()
  const rule = parseRule(
    'Follow carbon capture (CCS) and direct air capture, focus on Climeworks and Heirloom; events: policy changes, board departures; exclude sponsored posts; regions: Europe, US; languages: en-GB, zh-CN; update every 3 hours.',
  )
  assert.equal(rule.name, 'carbon capture (CCS)')
  assert.deepEqual(rule.include, ['carbon capture (CCS)', 'direct air capture', 'Climeworks', 'Heirloom'])
  assert.deepEqual(rule.eventTypes, ['政策', 'board departures'])
  assert.deepEqual(rule.exclude, ['sponsored posts'])
  assert.deepEqual(rule.regions, ['欧洲', '美国'])
  assert.deepEqual(rule.languages, ['en', 'zh'])
  assert.equal(rule.intervalMinutes, 180)
})

test('支持项目订阅示例、标点和留空字段，不猜来源或语言', async () => {
  const { parseRule } = await interest()
  const prompt = '关注能实际使用的 AI 编程工具和降价，过滤营销软文'
  assert.deepEqual(parseRule(prompt), {
    name: 'AI 编程工具',
    prompt,
    include: ['AI 编程工具'],
    exclude: ['营销软文'],
    eventTypes: ['降价'],
    regions: [],
    languages: [],
    sourceIds: [],
    intervalMinutes: 60,
  })
  assert.deepEqual(parseRule('  \n  '), {
    name: '',
    prompt: '',
    include: [],
    exclude: [],
    eventTypes: [],
    regions: [],
    languages: [],
    sourceIds: [],
    intervalMinutes: 60,
  })
  assert.deepEqual(parseRule('主题：明代陶瓷；语言：日语、fr；来源：博物馆；每半小时刷新').include, [
    '明代陶瓷',
  ])
  assert.deepEqual(parseRule('主题：明代陶瓷；语言：日语、fr；来源：博物馆；每半小时刷新').languages, [
    'ja',
    'fr',
  ])
  assert.equal(parseRule('主题：明代陶瓷；每半小时刷新').intervalMinutes, 30)
  assert.equal(parseRule('每 0 分钟更新').intervalMinutes, 60)
  assert.deepEqual(parseRule('关注足球转会，不要转会传闻').exclude, ['转会传闻'])
})

test('中文连词只拆分独立词，不拆坏任意领域名内部的汉字', async () => {
  const { parseRule } = await interest()
  const rule = parseRule('主题：和田玉与和平研究；排除：共和国史、短视频')
  assert.deepEqual(rule.include, ['和田玉', '和平研究'])
  assert.deepEqual(rule.exclude, ['共和国史', '短视频'])
})

test('常见口语表达分离语言和主题，无法推出的刷新频率不进入关键词', async () => {
  const { parseRule } = await interest()
  const rule = parseRule('我想看 PostgreSQL 和 DuckDB 的新版本，忽略教程及招聘，仅中文或英文，刷新频率：看情况')
  assert.deepEqual(rule.include, ['PostgreSQL', 'DuckDB'])
  assert.deepEqual(rule.eventTypes, ['更新'])
  assert.deepEqual(rule.exclude, ['教程', '招聘'])
  assert.deepEqual(rule.languages, ['zh', 'en'])
  assert.equal(rule.intervalMinutes, 60)
  assert.deepEqual(parseRule('Follow only Go and Rust').include, ['Go', 'Rust'])
  assert.deepEqual(parseRule('只看 Go').languages, [])
  assert.deepEqual(parseRule('Languages: sw').languages, ['sw'])
})

test('同时匹配多个启用主题，语言、来源、地域、事件为主题约束', async () => {
  const { evaluate } = await interest()
  const topics = [
    topic({ languages: ['en'], sourceIds: ['vestas'], regions: ['欧洲'], eventTypes: ['中标'] }),
    topic({ id: 'projects', include: ['Vestas'] }),
    topic({ id: 'wrong-source', sourceIds: ['other'] }),
    topic({ id: 'wrong-language', languages: ['zh'] }),
    topic({ id: 'wrong-region', regions: ['日本'] }),
    topic({ id: 'wrong-event', eventTypes: ['召回'] }),
    topic({ id: 'paused', enabled: false, exclude: ['Vestas'] }),
  ]
  const result = evaluate(current, topics, [], now)
  assert.deepEqual(result.topicIds, ['wind', 'projects'])
  assert.equal(result.excluded, false)
  assert.ok(result.reasons.some(reason => reason.includes('标题') && reason.includes('offshore wind')))
  const noLanguage: Candidate = { ...current }
  delete noLanguage.language
  assert.deepEqual(evaluate(noLanguage, topics.slice(0, 1), [], now).topicIds, [])
})

test('中标事件可匹配不同领域的英文合同报道', async () => {
  const { evaluate } = await interest()
  const project = { ...current, title: 'Contractor wins high-speed rail maintenance contract' }
  const rule = topic({ include: ['rail maintenance'], eventTypes: ['中标'] })
  assert.deepEqual(evaluate(project, [rule], [], now).topicIds, ['wind'])
  assert.deepEqual(
    evaluate({ ...project, title: 'Contractor wins prize for rail maintenance work' }, [rule], [], now)
      .topicIds,
    [],
  )
})

test('排除覆盖已匹配主题和正偏好，停用主题的排除词不起作用', async () => {
  const { evaluate } = await interest()
  const topics = [topic(), topic({ id: 'negative', include: ['nuclear'], exclude: ['contract notice'] })]
  const result = evaluate(current, topics, [{ key: 'Vestas', weight: 10 }], now)
  assert.equal(result.excluded, true)
  assert.equal(result.score, 0)
  assert.deepEqual(result.topicIds, [])
  assert.ok(result.reasons.some(reason => reason.includes('contract notice')))
  assert.equal(evaluate(current, [{ ...topics[1]!, enabled: false }], [], now).excluded, false)
})

test('公开流无需主题，非相关内容降权可保留，短英词不匹配单词内部', async () => {
  const { evaluate } = await interest()
  const item = { ...current, title: 'Sailing ships return to port' }
  const baseline = evaluate(item, [], [], now)
  const irrelevant = evaluate(item, [topic({ include: ['AI'] })], [], now)
  assert.ok(baseline.score >= 45)
  assert.ok(irrelevant.score > 0 && irrelevant.score < baseline.score)
  assert.deepEqual(irrelevant.topicIds, [])
  assert.equal(irrelevant.excluded, false)
  assert.deepEqual(
    evaluate({ ...item, title: '微软ＡＩ 编程工具发布' }, [topic({ include: ['AI编程工具'] })], [], now)
      .topicIds,
    ['wind'],
  )
  assert.deepEqual(
    evaluate(
      { ...item, title: 'A team released a carbon capture project' },
      [topic({ include: ['carbon capture (CCS)'] })],
      [],
      now,
    ).topicIds,
    ['wind'],
  )
})

test('标题比摘录高，官方比社区高，旧稿和未标发布日期不能被当作刚发布', async () => {
  const { evaluate } = await interest()
  const score = (item: Candidate) => evaluate(item, [topic()], [], now).score
  const undated = { ...current }
  delete undated.publishedAt
  const bodyOnly = { ...current, title: 'Vestas wins a contract', excerpt: current.title }
  assert.ok(score(current) > score(bodyOnly))
  assert.ok(score(current) > score({ ...current, kind: 'D' }))
  assert.ok(
    evaluate({ ...current, kind: 'D' }, [topic()], [], now).reasons.some(reason => reason.includes('社区')),
  )
  assert.ok(score(current) > score({ ...current, publishedAt: now - 365 * 24 * hour }))
  assert.ok(score(current) > score(undated))
  assert.ok(score(current) > score({ ...current, publishedAt: now + 24 * hour }))
})

test('明确的未确认传闻在强匹配和强偏好下也低于速览阈值', async () => {
  const { evaluate } = await interest()
  const signals = [
    { key: 'Vestas', weight: 100 },
    { key: 'offshore wind', weight: 10 },
  ]
  for (const title of ['Unconfirmed: Vestas offshore wind contract', '传闻：Vestas 海上风电招标']) {
    const result = evaluate({ ...current, title }, [topic({ include: ['Vestas'] })], signals, now)
    assert.ok(result.score >= 0 && result.score < 45)
    assert.ok(result.reasons.some(reason => reason.includes('传闻')))
  }
  assert.ok(
    evaluate(
      { ...current, title: 'Vestas offshore wind contract confirms technical details' },
      [topic()],
      signals,
      now,
    ).score > 44,
  )
})

test('阅读为弱信号、收藏为强信号，取消反馈可恢复未触及上限的状态', async () => {
  const { evaluate, learn } = await interest()
  const previous = [{ key: 'Vestas', weight: 1 }]
  Object.freeze(previous[0])
  Object.freeze(previous)
  const read = learn(previous, current, 'read', 1)
  const saved = learn(previous, current, 'save', 1)
  const dismissed = learn(previous, current, 'dismiss', 1)
  assert.deepEqual(previous, [{ key: 'Vestas', weight: 1 }])
  assert.deepEqual(learn(saved, current, 'save', -1), previous)
  const item = { ...current, title: 'Vestas offshore wind project reaches milestone' }
  const score = (signals: Signal[]) => evaluate(item, [topic()], signals, now).score
  assert.ok(score(dismissed) < score(previous))
  assert.ok(score(previous) < score(read))
  assert.ok(score(read) < score(saved))
})

test('学习记录条目数和权重有限，忽略无效权重，支持中文关键词', async () => {
  const { evaluate, learn } = await interest()
  const item = { ...current, title: '火星探测任务获得新影像', language: 'zh' }
  const initial: Signal[] = Array.from({ length: 90 }, (_, index) => ({ key: `其他关键词${index}`, weight: 1 }))
  initial.push({ key: '火星', weight: Number.NaN }, { key: '', weight: 8 })
  let updated = learn(initial, item, 'save', 1)
  for (let trial = 0; trial < 15; trial += 1) updated = learn(updated, item, 'save', 1)
  assert.ok(updated.length <= 40)
  assert.ok(updated.every(signal => signal.key.length > 0 && Math.abs(signal.weight) <= 10))
  assert.ok(updated.some(signal => signal.key.includes('火星')))
  assert.ok(evaluate(item, [], updated, now).score > evaluate(item, [], [], now).score)
})

test('斜杠分隔语言限制，同时保留主题和其他包含短语中的斜杠', async () => {
  const { parseRule } = await interest()
  const rule = parseRule('关注 PostgreSQL，只看中文/英文')
  assert.deepEqual(rule.languages, ['zh', 'en'])
  assert.deepEqual(rule.include, ['PostgreSQL'])
  assert.deepEqual(parseRule('Languages: en / zh-CN').languages, ['en', 'zh'])
  assert.deepEqual(parseRule('关注 CI/CD').include, ['CI/CD'])
})

test('“只看加拿大”产生独立地域约束，匹配中英地名', async () => {
  const { parseRule, evaluate } = await interest()
  const rule = parseRule('只看加拿大')
  assert.deepEqual(rule.regions, ['加拿大'])
  assert.deepEqual(rule.include, [])
  const canada = topic(rule)
  assert.deepEqual(
    evaluate({ ...current, title: 'Canada announces a rail upgrade' }, [canada], [], now).topicIds,
    ['wind'],
  )
  assert.deepEqual(evaluate(current, [canada], [], now).topicIds, [])
})

test('地名不在别名表时，仍保留带明确语种的地区限定', async () => {
  const { parseRule } = await interest()
  const rule = parseRule('只看不丹的中文报道')
  assert.deepEqual(rule.regions, ['不丹'])
  assert.deepEqual(rule.languages, ['zh'])
  assert.deepEqual(rule.include, [])
})

test('地域限定的复合订阅拆出实体和事件、各自约束匹配', async () => {
  const { parseRule, evaluate } = await interest()
  const rule = topic(parseRule('仅看欧洲的海上风电中标新闻'))
  assert.deepEqual(rule.regions, ['欧洲'])
  assert.deepEqual(rule.include, ['海上风电'])
  assert.deepEqual(rule.eventTypes, ['中标'])
  assert.deepEqual(
    evaluate({ ...current, title: 'Vestas 获欧洲海上风电项目中标通知' }, [rule], [], now).topicIds,
    ['wind'],
  )
  assert.deepEqual(
    evaluate({ ...current, title: 'Vestas 获加拿大海上风电项目中标通知' }, [rule], [], now).topicIds,
    [],
  )
  assert.deepEqual(evaluate({ ...current, title: '欧洲海上风电设备开始维修' }, [rule], [], now).topicIds, [])
})

test('多层“的”分别限定地域、主题和报道语种', async () => {
  const { parseRule } = await interest()
  const rule = parseRule('只看欧洲的海上风电的英文报道')
  assert.deepEqual(rule.languages, ['en'])
  assert.deepEqual(rule.regions, ['欧洲'])
  assert.deepEqual(rule.include, ['海上风电'])
  assert.deepEqual(rule.eventTypes, [])
})

test('同一句保留并列地区、主题、事件和语种约束', async () => {
  const { parseRule, evaluate } = await interest()
  const rule = topic(parseRule('只看欧洲和加拿大的海上风电和固态电池的中标、投产的中文/英文报道'))
  assert.deepEqual(rule.regions, ['欧洲', '加拿大'])
  assert.deepEqual(rule.include, ['海上风电', '固态电池'])
  assert.deepEqual(rule.eventTypes, ['中标', '投产'])
  assert.deepEqual(rule.languages, ['zh', 'en'])
  const news = { ...current, title: '加拿大固态电池项目投产', language: 'zh-CN' }
  assert.deepEqual(evaluate(news, [rule], [], now).topicIds, ['wind'])
  assert.deepEqual(evaluate({ ...news, language: 'fr-CA' }, [rule], [], now).topicIds, [])
})

test('美国地域限制识别 US 缩写和全称，不匹配人称代词 us', async () => {
  const { parseRule, evaluate } = await interest()
  const rule = topic(parseRule('Follow PostgreSQL; regions: US'))
  assert.deepEqual(rule.regions, ['美国'])
  for (const title of [
    'US agency adopts PostgreSQL',
    'Agency in the United States adopts PostgreSQL',
    'U.S. agency adopts PostgreSQL',
  ]) {
    assert.deepEqual(evaluate({ ...current, title }, [rule], [], now).topicIds, ['wind'], title)
  }
  const title = 'Tell us which PostgreSQL extension you use'
  assert.deepEqual(evaluate({ ...current, title }, [rule], [], now).topicIds, [])
})

test('英文转述或泄露声称降到折叠层，已确认报道及数据泄露新闻不降级', async () => {
  const { evaluate } = await interest()
  const rules = [topic({ include: ['PostgreSQL'] })]
  for (const title of ['PostgreSQL 19 reportedly drops X', 'A leak claims PostgreSQL 19 will drop X']) {
    const result = evaluate({ ...current, title }, rules, [], now)
    assert.ok(result.score < 45, `${title}: ${result.score}`)
    assert.ok(result.reasons.some(reason => reason.includes('传闻')))
  }
  for (const title of [
    'PostgreSQL 19 release notes confirm removal of X',
    'A PostgreSQL data leak exposes test records',
  ]) {
    assert.ok(evaluate({ ...current, title }, rules, [], now).score >= 45, title)
  }
})

test('手工词与学习关键词统一计权，读取反馈更新同一条并可逆向恢复', async () => {
  const { evaluate, learn } = await interest()
  const item = { ...current, title: 'PostgreSQL adds better query planning' }
  const legacy = { key: 'PostgreSQL', weight: 3 }
  const learned = { key: '关键词：postgresql', weight: 5 }
  const baseline = evaluate(item, [], [learned], now)
  assert.deepEqual(evaluate(item, [], [legacy, learned], now), baseline)
  assert.deepEqual(learn([legacy, learned], item, 'read', 1), [{ ...learned, weight: 6 }])
  assert.deepEqual(learn([legacy], item, 'read', 1), [{ ...legacy, weight: 4 }])
  assert.deepEqual(learn(learn([legacy], item, 'read', 1), item, 'read', -1), [legacy])
})
