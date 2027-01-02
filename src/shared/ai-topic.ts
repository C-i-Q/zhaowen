import type { Candidate, Rule } from './interest.ts'

// A broad field and a phrase such as “AI 编程工具” have different matching semantics.
export function aiField(value: string): string | undefined {
  return /^(ai|人工智能|artificial intelligence)\s*(?:领域|行业|产业|方面|相关)?(?:的)?(?:最新)?(?:东西|内容|新闻|动态|资讯|消息|进展|报道)?$/iu.exec(
    value.normalize('NFKC').replace(/\s+/g, ' ').trim(),
  )?.[1]
}

export function isBroadAI(rule: Rule): boolean {
  if (codingTopic(rule)) return false
  return rule.include.length
    ? rule.include.some(term => aiField(term))
    : Boolean(aiField(rule.prompt) || (!rule.prompt && aiField(rule.name)))
}

// Early model output sometimes split a compound phrase into two OR terms.
export function codingTopic(rule: Rule) {
  const phrase = /(?:\bai\b|人工智能)\s*(?:辅助)?编程工具/iu
  return (
    (rule.include.length === 1 && /^(?:ai|人工智能)\s*(?:辅助)?编程工具$/iu.test(rule.include[0])) ||
    (phrase.test(rule.prompt) && rule.include.some(term => aiField(term)) && rule.include.includes('编程工具'))
  )
}

export function codingTool(text: string) {
  return /(?:\bai\b|人工智能)(?:辅助)?编程工具|\b(?:claude code|github copilot|openai codex|ai coding (?:tools?|assistants?|agents?))\b/iu.exec(
    text,
  )?.[0]
}

// Older generated rules also list individual disciplines. Treat those as part of
// the same field, while retaining independent interests in a compound subscription.
export function separateInterests(rule: Rule & { manualIncludes?: string[] }): string[] {
  const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
  const prompt = compact(rule.prompt)
  return rule.include.filter(term => {
    if (aiField(term)) return false
    if (!discipline.test(term) && !entity.test(term) && !ai.test(term)) return true
    // A named sub-interest in the original request is deliberate, unlike synonyms
    // added by an old parser to a generic request such as “AI 领域的东西”.
    return !!rule.manualIncludes?.includes(term) || prompt.includes(compact(term))
  })
}

const entity =
  /\b(?:openai|anthropic|deepmind|chatgpt|gpt(?:[ -]?\d+(?:\.\d+)*[a-z]?|[ -](?!partition\b|disk\b|mbr\b)[a-z]+)|(?:deepseek|claude|gemini|grok|llama|qwen)(?:[ -]?\d+(?:\.\d+)*[a-z]?)?|mistral ai|codex|hugging face)\b|通义千问|文心一言|智谱|月之暗面|豆包大模型/iu
const discipline =
  /大(?:语言|视觉|规模语言)?模型|生成式(?:ai|人工智能)|(?:多模态|推理|语音|基础|基座|世界|扩散|视频生成|图像生成)模型|机器学习|深度学习|强化学习|神经网络|自然语言处理|计算机视觉|智能体|编程\s*agent\b|\b(?:llms?|large language models?|language models?|foundation models?|world models?|generative ai|physical ai|machine learning|deep learning|reinforcement learning|neural networks?|computer vision|natural language processing|(?:ai|coding) agents?)\b/iu
const industry =
  /(?:人工智能|\bai\b)\s*(?:服务器|加速卡|芯片|算力|数据中心|基础设施|基建|训练|推理|安全|监管|治理|立法|法案|政策|产业|行业|投资|融资|初创|创业|公司|实验室|研究|大会|编程|助手|智能体|模型|工具|应用|生成|驱动|系统|原生|代理|agents?\b|models?\b|training\b|inference\b|chips?\b|infrastructure\b|data centers?\b|safety\b|research\b|regulation\b|act\b|labs?\b|startups?\b|investments?\b|funding\b|assistants?\b|coding\b|tools?\b)/iu
const progress =
  /发布|推出|升级|开源|训练|蒸馏|微调|量化|推理|部署|评测|基准|突破|融资|收购|监管|立法|禁用|治理|研发|研究|生成|上线|落地|定价|降价|\b(?:launch\w*|releas\w*|introduc\w*|announc\w*|unveil\w*|train\w*|deploy\w*|benchmarks?|evaluat\w*|research\w*|reasoning|regulat\w*|funding|raises?|pricing|built|builds?|updates?|open source[ds]?)\b/iu
const subject =
  /^(?:(?:how|why|can|will|the) )?(?:artificial intelligence|ai) (?:is|has|can|will|could|helps?|changes?|transforms?|makes?|creates?)\b|^(?:人工智能|ai)(?:如何|正在|能否|助力|推动|驱动|改变|生成|重塑|取代)/iu
const aside =
  /(?:顺带|还|也|仅|只是|同时)?提(?:到|及)|作为卖点|营销噱头|号称|\b(?:also mentions?|in passing)\b/iu
const ai = /人工智能|\b(?:ai|artificial intelligence)\b/iu
const product =
  /耳机|音箱|手机|平板|手表|眼镜|笔记本|主板|电视|冰箱|新车|汽车|相机|显示器|\b(?:earbuds?|headphones?|laptops?|smartphones?|phones?|smartwatches|motherboards?|televisions?)\b/iu
const sales =
  /开售|首销|首发价|售价|预售|元起|上市|发布|推出|搭载|配备|支持|内置|续航|降噪|\b(?:launch\w*|sale|price\w*|features?|equipped|battery|noise cancell\w*|with (?:an? |built in )?ai)\b/iu
const technical =
  /蒸馏|量化|微调|部署|开源|突破|(?:模型|算法).{0,15}(?:评测|训练|研发|研究|实现)|(?:研发|训练|研究).{0,15}(?:模型|算法)|\b(?:distillation|quantiz\w*|research|benchmarks?|deploy\w*)\b/iu

// Posts often describe an experiment, question or failure without a release verb.
const promotion =
  /送.{0,12}额度|招聘[:：]|^\[?招聘|\b(?:we(?:'re| are) hiring|hiring for|is hiring|referral code)\b/iu
const otherGemini = /\b(?:crypto|bitcoin|exchange|credit card|zodiac|astrology)\b|加密货币|信用卡|交易所|星座/iu
const modelBehavior =
  /回答不一致|不同的回答|反复回答|答非所问|\b(?:different|inconsistent|contradictory|wrong) (?:answers?|responses?|outputs?)\b/iu
const experience =
  /实测|对比|测试|评测|体验|集成|分享.{0,24}经验|上下文|幻觉|编造|调用|报错|故障|不可用|失效|隐私|越界|限流|推理成本|\b(?:test(?:s|ed|ing)?|compar(?:e|ing|ison)|vs\.?|benchmarks?|context window|tool calls?|hallucinat\w*|fail\w*|tim(?:e|es|ed) out|timeout|cannot|regressions?|bugs?|latency|privacy|fingerprinting|tracking|refus\w*|forgets?|forg[oa]t\w*)\b/iu
const practicalAI =
  /(?:使用|利用|基于|用)\s*(?:人工智能|AI)\s*(?:搭建|开发|实现|重写|编写|构建|处理)|(?:人工智能|AI)\s*(?:平台|搜索|工作流|推理|为什么|实测|编程|幻觉)|\bAI (?:workflows?|lock in|inference|hallucinations?)\b/iu

const applied =
  /(?:使用|利用|借助|通过|用)\s*(?:人工智能|AI)\s*(?:读片|诊断|识别|检测|预测|筛查|分析|辅助|优化)|\bai[ -](?:powered|assisted) (?:system|model|algorithm|tool|software)s?\b.{0,45}\b(?:(?:spot|detect|predict|analyze|diagnose|reduce|improve)s?|identif(?:y|ies))\b/iu
const modelResult =
  /(?:准确率|错误率|作答率|通过率|幻觉率|召回率|推理速度|推理成本|响应延迟).{0,24}(?:[%％]|提高|降低|下降|提升)|\b(?:uses?|used|using) (?:chatgpt|gpt|codex|claude|gemini|deepseek|qwen)\b.{0,30}\bto \w+|\b(?:inference|reasoning) (?:speed|costs?|latency)\b|\bhelps? (?:scientists|physicists|researchers|doctors|developers|engineers)\b/iu

// An assistant added alongside unrelated editor features is weak evidence. Keep
// the beginning so a release of the assistant itself still qualifies.
function beforeFeatureList(text: string) {
  const list = /(?:新增|支持|扩充|集成|\badds?\b|\bfeatures?\b)[^。！？;；]{1,55}?(?:、|,\s)/iu.exec(text)
  if (!list) return text
  const end = list.index + list[0].length
  const rest = text.slice(end)
  if (
    applied.test(rest) ||
    /(?:通过|利用|借助|基于).{0,28}(?:降低|提高|提升|改善|识别|优化)|\b(?:using|with)\b.{1,48}\bto (?:improve|reduce|detect|identify)\b/iu.test(
      rest,
    )
  )
    return text
  return text.slice(0, end)
}

function postEvidence(title: string, item: Candidate) {
  const text = title.split(aside, 1)[0]
  const name = entity.exec(text)?.[0]
  if (name && /^gemini\b|^gemini\d/iu.test(name) && otherGemini.test(text)) return
  if (name && (experience.test(text) || modelBehavior.test(text))) return name
  if (
    item.sourceId === 'github-issues' &&
    /\b(?:MCP|agent|prompt|inference|reasoning|tool calls?)\b/i.test(text) &&
    experience.test(text)
  )
    return 'Codex'
  return practicalAI.exec(text)?.[0]
}

function evidence(text: string, lead: boolean): string | undefined {
  text = text.split(aside, 1)[0]
  const field = discipline.exec(text)?.[0]
  const name = entity.exec(text)?.[0]
  const sector = industry.exec(text)?.[0]
  // A lead has to describe an actual development. A headline can also be the
  // name of a research topic, but a bare “AI” never establishes relevance.
  if (subject.test(text)) return ai.exec(text)?.[0]
  if (applied.test(text)) return ai.exec(text)?.[0]
  if (name && /^gemini\b|^gemini\d/iu.test(name) && otherGemini.test(text)) return
  if (name && modelResult.test(text)) return name
  if (/\bmodels?\b.{0,40}\b(?:faster|cheaper|low latency) inference\b/iu.test(text)) return 'inference'
  const tool = !lead && codingTool(text)
  if (tool) return tool
  if (lead && !progress.test(text)) return
  if (field || sector) return field ?? sector
  if (name && (progress.test(text) || /模型|智能体|\b(?:models?|agents?|api)\b/iu.test(text))) return name
  const general = ai.exec(text)?.[0]
  if (
    general &&
    /监管|立法|治理|投资|融资|研究|开源|训练|\b(?:regulation|legislation|investment|research|advances|future)\b/iu.test(
      text,
    )
  )
    return general
}

export function aiFocus(title: string, excerpt: string, item: Candidate) {
  if (item.sourceId === 'arxiv-cs-ai') return { term: 'arXiv cs.AI', location: '论文分类' }
  const post = item.kind === 'D' || item.kind === 'E'
  if (post && promotion.test(title)) return
  if (
    (item.sourceId === 'bilibili' || item.sourceId === 'youtube') &&
    /动画.{0,10}(?:挑战赛|剧场)|AI全民制作人|原创短剧/iu.test(title) &&
    !/教程|实测|测评|评测|对比|训练|工作流|制作流程|技术解析/iu.test(title)
  )
    return
  if (item.kind === 'H' && item.url && URL.canParse(item.url)) {
    const url = new URL(item.url)
    if (url.pathname === '/' && !url.search && !url.hash) return
    if (
      /\/(?:login|signup|signin|register|sign-in)\/?$/iu.test(url.pathname) ||
      /导航大全|工具集官网|工具导航/iu.test(title)
    )
      return
  }
  if (
    /^(?:登录|注册|在线登录|\b(?:sign in|log in|create an account)\b)|百度百科|搜索 词典|是什么意思/iu.test(
      title,
    )
  )
    return
  // Product specifications and marketing slogans often mention several AI terms.
  // Only a technical development can outweigh a product launch in the headline.
  const lead = beforeFeatureList(excerpt.slice(0, 220).split(/[。！？；;]|[.!?]\s/u, 1)[0])
  if (
    product.test(title) &&
    sales.test(title) &&
    !technical.test(title) &&
    !(technical.test(lead) && evidence(lead, true))
  )
    return
  const mainTitle = beforeFeatureList(title)
  const headline = evidence(mainTitle, false) ?? (post ? postEvidence(mainTitle, item) : undefined)
  if (headline) return { term: headline, location: '标题' }
  if (
    post &&
    /^(?:(?:video |audio |production )?credits?|制作说明|制作工具|视频制作|视频由|本视频由)\s*[:：]?/iu.test(
      lead,
    )
  )
    return
  const subject = evidence(lead, true) ?? (post ? postEvidence(lead, item) : undefined)
  if (!subject) return
  // A feature buried in a changelog is weak evidence when the title is unrelated.
  if (
    post &&
    /新增|支持|扩充|功能|于一体/u.test(lead) &&
    lead.substring(0, lead.indexOf(subject)).includes('、')
  )
    return
  return { term: subject, location: '导语' }
}
