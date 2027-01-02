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

const broad = topic({
  id: 'ai',
  name: 'AI 领域资讯',
  prompt: 'AI领域的东西',
  include: ['人工智能', 'AI', '机器学习', '深度学习', '大模型', '自然语言处理', '计算机视觉', '生成式AI'],
})

test('关注 AI 能找到具体应用、带版本的模型研究和编程智能体进展', async () => {
  const { evaluate } = await interest()
  const stories = [
    '医院用 AI 读片识别早期肺癌',
    'AI-powered system spots pancreatic cancer in routine scans',
    'AI 系统测试：新场景下的同源技术',
    '面向 AI 原生的语言与框架，用于构建跨平台应用',
    '用少量参数修改将 Qwen3.5 重复作答率从 86.6% 降至 2.1%',
    '开源模型训练流水线，4B 编程 Agent 再现突破',
    'How a team scales coding agents across 15,000 repositories',
    'OpenAI models speed up inference on custom chips',
    'How a research team used GPT-5 to analyze telescope images',
    'New AI assistant cuts photo retouching time in half',
    'AI 助手升级，新增图片识别、语音输入和离线问答',
    'AI 代理进入值班工程师的故障排查流程',
    'Google opens its Gemini 3 model to developers',
    '研究者公布 DeepSeek 新模型，支持英文、中文和阿拉伯文',
    'GPT-Ada helps physicists make progress on a decades-old problem',
    'From better models to faster inference with custom chips',
    '研究团队发布肺癌筛查工具：支持离线运行、通过机器学习降低误诊率',
    '研究团队新增 CT 影像样本、利用 AI 诊断肺结节，准确率达 92%',
  ]
  const misses = stories.filter(
    title => !evaluate({ ...current, title, excerpt: '' }, [broad], [], now).topicIds.length,
  )
  assert.deepEqual(misses, [])
})

test('关注 AI 不会把更新清单、视频制作署名和普通设备宣传当成主题', async () => {
  const { evaluate } = await interest()
  const examples = [
    ['图片编辑器更新：新增导出格式、批量裁切和 AI 助手', ''],
    ['Photo editor update adds faster export, new filters, and an AI assistant', ''],
    ['办公套件新增文档合并、表格导出、AI 写作助手等功能', '新增表格、文档、AI 助手和更多功能。'],
    ['手机新品开售，AI 驱动的拍照系统支持夜景增强', ''],
    ['AI-powered headphones detect speech and block wind noise', ''],
    ['How to get the AI pop-ups in your editor to go away', ''],
    ['Linux releases a fix for GPT/MBR partition validation', ''],
    ['磁盘管理工具发布更新，修复 GPT 分区表读取错误', ''],
    ['Gemini 2.0 launches crypto exchange trading service', ''],
    ['A quiet walk by the lake', 'Video credits: AI-powered tool to improve audio quality', 'youtube'],
    ['港口散步随拍', '制作说明：使用 AI 优化画质。', 'bilibili'],
    ['闯关记【AI 动画挑战赛】', '视频由 GPT 6.3 和剪辑工具生成，故事纯属虚构。', 'bilibili'],
    [
      '《海岛》第二回，用 GPT6.3 做了 20 分钟【动画剧场】',
      '本集剧本、图片生成和后期均由 GPT6.3 完成。',
      'bilibili',
    ],
  ]
  const hits = examples.filter(([title, excerpt, sourceId]) => {
    const item = { ...current, title, excerpt, kind: sourceId ? 'E' : 'B', sourceId: sourceId ?? 'ithome' }
    return evaluate(item, [broad], [], now).topicIds.length
  })
  assert.deepEqual(hits, [])
  const tutorial = {
    ...current,
    kind: 'E',
    sourceId: 'bilibili',
    title: 'AI 动画挑战赛：实测两款大模型的生成速度',
  }
  assert.deepEqual(evaluate(tutorial, [broad], [], now).topicIds, ['ai'])
  assert.deepEqual(
    evaluate({ ...tutorial, title: 'AI 新闻周报第 2 集：开源语言大模型发布' }, [broad], [], now).topicIds,
    ['ai'],
  )
})

test('并列的明确 AI 细分兴趣仍可匹配，旧主题自动扩展的同义词不放宽入选条件', async () => {
  const { evaluate, parseRule } = await interest()
  const item = { ...current, title: '耳机开售', excerpt: '支持 AI 通话降噪。' }
  const rules = [
    topic({ ...parseRule('关注 AI 和 AI 通话降噪'), id: 'mixed' }),
    topic({ ...parseRule('关注 AI 通话降噪'), id: 'specific' }),
    broad,
    { ...broad, id: 'expanded', include: [...broad.include, 'AI 通话降噪'] },
  ]
  assert.deepEqual(evaluate(item, rules, [], now).topicIds, ['mixed', 'specific'])
})

test('宽泛的 AI 订阅只收主体进展，标题卖点、型号和摘录里的提及均不足以入选', async () => {
  const { evaluate } = await interest()
  const examples = [
    ['耳夹式耳机下周开售，售价 259 元', '支持空间音频，配备四麦克风 AI 通话降噪。'],
    ['新款主板板载内存', '这款“AI 极客旗舰”搭载锐龙 AI 处理器，配备两个网口。'],
    ['笔记本防啸叫专利曝光', '系统检测到噪声后，由机器学习或规则逻辑调整电流。'],
    ['直播骗局围猎老年人', '培训班以“学 AI 剪辑，月入过万”诱导报名。'],
    ['新品发布：AI 降噪耳机，首发价 299 元', '耳机支持 AI 通话降噪与无线充电。'],
    ['新款 AI 手机正式开售，内置大模型助手', '手机升级屏幕和拍照功能。'],
    ['某品牌手机开售，搭载 AI 芯片，支持端侧推理', '新机有两款配色可选。'],
    ['Gemini launches a Bitcoin credit card', 'The crypto exchange announced a new rewards program.'],
    ['新车上市，支持接入 DeepSeek 大模型', '车机新增 AI 语音助手。'],
    ['Ryzen AI 9 laptop launches with AI noise cancellation', 'Battery lasts 10 hours.'],
    ['AI 成了年会热词，员工晒出新耳机', '现场还提到了人工智能。'],
    ['某公司公布年报', '主营物流和运输。公司还会关注大模型、人工智能的发展。'],
    ['服装品牌发布冬季新品，现场也提到了大模型', '走秀展示了多套服装。'],
    ['厂商公布新财报', '公司发布全年业绩，同时提到会关注 AI 模型的进展。'],
    ['在线登录与注册 ChatGPT', 'ChatGPT is a language model.'],
    ['Train sailing teams with better equipment', 'The main issue is retail pricing.'],
  ]
  const failures = examples.filter(
    ([title, excerpt]) =>
      evaluate({ ...current, title, excerpt }, [broad], [{ key: '耳机', weight: 10 }], now).topicIds.length,
  )
  assert.deepEqual(failures, [])
})

test('中英文模型、基础设施、研究、监管与部署可从标题或导语识别，耳机上的模型突破仍属 AI', async () => {
  const { evaluate, parseRule } = await interest()
  const rule = topic({ ...parseRule('我想了解 AI 领域的最新资讯'), id: 'ai' })
  assert.deepEqual(rule.include, ['AI'])
  for (const [title, excerpt] of [
    ['运营商采购加速卡，加码 AI 服务器', '采购文件已发布。'],
    ['AI 基建需求带动半导体出口增长', ''],
    ['新型语音大模型在耳机上实现离线实时翻译', '研究者介绍模型量化方法。'],
    ['新款耳机发布，可在本地运行语音模型', '团队首次将语音模型部署到端侧，实时推理速度提高一倍。'],
    ['Claude Code is now available on the web', ''],
    ['Google launches Gemini for enterprise customers', ''],
    ['研究团队开源多模态大模型', ''],
    ['欧盟发布人工智能监管新规', ''],
    ['OpenAI releases GPT-5.2 for developers', ''],
    ['Anthropic introduces Claude Code', ''],
    ['New benchmarks for large language models', ''],
    ['DeepSeek 发布新一代推理模型', ''],
    ['研究团队公布最新成果', '团队发布了开源大语言模型，推理成本降低三成。'],
    ['New research from the lab', 'Researchers trained a new machine learning model for protein design.'],
    ['Grok 5 生成了一款新游戏', '这项演示使用了数百个 AI 智能体。'],
    ['AI is helping mathematicians discover new proofs', ''],
    ['Physical AI’s big year comes with signs of a slowdown', ''],
    ['Introducing GPT-Live with full-duplex video', ''],
    ['How we built a new interface in ChatGPT', ''],
    ['A world model for long-horizon planning', ''],
    ['全程使用 AI 生成视频，电视台尝试新的制作流程', ''],
  ]) {
    const hit = evaluate({ ...current, title, excerpt }, [rule, { ...broad, id: 'old' }], [], now)
    assert.deepEqual(hit.topicIds, ['ai', 'old'], title)
    assert.ok(hit.reasons.some(reason => /标题|导语/.test(reason)))
  }
})

test('专门的 AI 论文分类可独立作为学科证据，综合科技来源不能', async () => {
  const { evaluate } = await interest()
  const paper = { ...current, kind: 'F', title: 'Long-term memory for planning', excerpt: '' }
  assert.deepEqual(evaluate({ ...paper, sourceId: 'arxiv-cs-ai' }, [broad], [], now).topicIds, ['ai'])
  assert.deepEqual(evaluate(paper, [broad], [], now).topicIds, [])
})

test('已收录的主动搜索结果中，AI 产品主页、登录与导航不算新闻', async () => {
  const { evaluate } = await interest()
  const result = (title: string, url: string) => {
    const entry = { ...current, kind: 'H', url, title, excerpt: 'OpenAI announced a model.' }
    return evaluate(entry, [broad], [], now).topicIds
  }
  assert.deepEqual(result('云端 AI 助手', 'https://example.org/'), [])
  assert.deepEqual(result('AI 工具集导航大全', 'https://example.org/tools'), [])
  assert.deepEqual(result('ChatGPT - Sign in', 'https://example.org/accounts/login'), [])
  assert.deepEqual(result('AI 助手上线新能力', 'https://example.org/?p=123'), ['ai'])
})

test('宽泛 AI 判断不放宽细分兴趣、语种、事件、来源或排除规则', async () => {
  const { evaluate, parseRule } = await interest()
  const item = { ...current, title: 'OpenAI releases a new language model', excerpt: 'New research' }
  for (const change of [
    { sourceIds: ['other'] },
    { languages: ['zh'] },
    { eventTypes: ['融资'] },
    { exclude: ['research'] },
  ]) {
    assert.deepEqual(evaluate(item, [{ ...broad, ...change }], [], now).topicIds, [])
  }
  assert.deepEqual(evaluate(item, [topic(parseRule('关注 AI 编程工具'))], [], now).topicIds, [])
  const product = { ...item, title: '耳机开售', excerpt: '支持 AI 通话降噪' }
  assert.deepEqual(evaluate(product, [broad, topic(parseRule('关注 AI 通话降噪'))], [], now).topicIds, ['wind'])
  assert.deepEqual(evaluate(product, [topic(parseRule('关注 AI 和耳机'))], [], now).topicIds, ['wind'])
})

test('旧规则若把 AI 编程工具拆成两个关键词，仍保留编程范围和并列兴趣的区别', async () => {
  const { evaluate } = await interest()
  const coding = topic({ prompt: '关注 AI 编程工具', include: ['AI', '编程工具'] })
  const matches = (title: string) => evaluate({ ...current, title, excerpt: '' }, [coding], [], now).topicIds
  assert.deepEqual(matches('OpenAI launches an image generator'), [])
  assert.deepEqual(matches('热门编程工具排行榜'), [])
  assert.deepEqual(matches('新款 AI 编程工具正式发布'), ['wind'])
  assert.deepEqual(matches('Claude Code is now available on the web'), ['wind'])
  const specific = topic({ prompt: '关注开源 AI 编程工具', include: ['开源 AI 编程工具'] })
  assert.deepEqual(evaluate({ ...current, title: '一款 AI 编程工具上线' }, [specific], [], now).topicIds, [])
  const mixed = topic({ prompt: '关注 AI 编程工具和耳机', include: ['AI', '编程工具', '耳机'] })
  assert.deepEqual(evaluate({ ...current, title: '无线耳机开售' }, [mixed], [], now).topicIds, ['wind'])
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
