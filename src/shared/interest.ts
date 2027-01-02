import { aiField, aiFocus, codingTool, codingTopic, isBroadAI, separateInterests } from './ai-topic.ts'

export type Rule = {
  name: string
  prompt: string
  include: string[]
  exclude: string[]
  eventTypes: string[]
  regions: string[]
  languages: string[]
  sourceIds: string[]
  intervalMinutes: number
}

export type Topic = Rule & {
  id: string
  enabled: boolean
  includeTranslatedPosts?: boolean
  manualIncludes?: string[]
}
export type Signal = { key: string; weight: number }

export type Candidate = {
  title: string
  excerpt: string
  url?: string
  sourceId: string
  sourceName: string
  kind: string
  publishedAt?: number
  discoveredAt: number
  language?: string
  translation?: { title: string; excerpt: string }
  analysis?: { title: string; excerpt: string }
}

const EVENTS = {
  发布: ['推出', '上线', '首发', 'launch', 'launched', 'release', 'released', 'releases', 'unveils'],
  更新: ['升级', '新版本', 'update', 'updates', 'upgrade', 'upgrades', 'new version', 'new versions'],
  降价: ['价格下调', '下调价格', 'price cut', 'price cuts', 'price drop', 'price drops'],
  涨价: ['价格上涨', 'price hike', 'price increase', 'price increases'],
  政策: ['法规', '立法', '监管', 'policy', 'policy change', 'policy changes', 'regulation', 'legislation'],
  融资: ['募资', 'funding', 'funding round', 'funding rounds', 'fundraising', 'raises funds'],
  并购: ['收购', '合并', 'acquisition', 'acquires', 'merger'],
  合作: ['签约', 'partnership', 'partnerships', 'collaboration'],
  中标: ['招标结果', 'contract award', 'awarded a contract'],
  投产: ['投入运营', 'production begins', 'begins production', 'commissioned'],
  事故: ['incident', 'accident'],
  召回: ['recall', 'recalls', 'recalled'],
} satisfies Record<string, string[]>

const REGIONS = {
  中国: ['中国大陆', '大陆', '国内', 'China', 'mainland China', 'Chinese mainland'],
  美国: ['美国', 'US', 'U.S.', 'USA', 'United States', 'United States of America'],
  加拿大: ['Canada', 'Canadian'],
  欧洲: ['欧盟', '欧洲联盟', 'Europe', 'European', 'European Union', 'EU'],
  英国: ['UK', 'U.K.', 'Britain', 'United Kingdom'],
  日本: ['Japan'],
  韩国: ['South Korea', 'Republic of Korea'],
  东南亚: ['Southeast Asia'],
  亚洲: ['Asia'],
  国际: ['海外', '国外', '全球', 'international', 'global', 'overseas'],
} satisfies Record<string, string[]>

const LANGUAGE_NAMES: Record<string, string> = {
  中文: 'zh',
  汉语: 'zh',
  简体中文: 'zh',
  繁体中文: 'zh',
  chinese: 'zh',
  英语: 'en',
  英文: 'en',
  english: 'en',
  日语: 'ja',
  日文: 'ja',
  japanese: 'ja',
  韩语: 'ko',
  韩文: 'ko',
  korean: 'ko',
  法语: 'fr',
  法文: 'fr',
  french: 'fr',
  德语: 'de',
  德文: 'de',
  german: 'de',
  西班牙语: 'es',
  spanish: 'es',
  俄语: 'ru',
  russian: 'ru',
  阿拉伯语: 'ar',
  arabic: 'ar',
  葡萄牙语: 'pt',
  portuguese: 'pt',
  意大利语: 'it',
  意大利文: 'it',
  italian: 'it',
}
const knownLanguageCodes = new Set(Object.values(LANGUAGE_NAMES))

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const chineseConjunctions = new Set(['以及', '和', '与', '及', '或'])

function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .trim()
    .replace(/[\s_\p{Pd}]+/gu, ' ')
    .replace(/(?<=\p{Script=Han}) +| +(?=\p{Script=Han})/gu, '')
}

function fold(text: string): string {
  return normalize(text).toLowerCase()
}

function distinct(values: string[]): string[] {
  const seen = new Set<string>()
  return values.filter(value => {
    const key = fold(value)
    if (!key || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function lookup(groups: Record<string, string[]>): Map<string, string> {
  return new Map(
    Object.entries(groups).flatMap(([key, alternatives]) =>
      [key, ...alternatives].map(value => [fold(value), key] as const),
    ),
  )
}

const eventNames = lookup(EVENTS)
const regionNames = lookup(REGIONS)

function languageCode(value: string): string | undefined {
  const lower = value.trim().toLowerCase()
  if (Object.hasOwn(LANGUAGE_NAMES, lower)) return LANGUAGE_NAMES[lower]
  const match = /^([a-z]{2})(?:[-_][a-z\d]{2,8})*$/i.exec(lower)
  return match?.[1]
}

export function allowsLanguage(rule: Rule, language: string) {
  return !rule.languages.length || rule.languages.some(value => languageCode(value) === language)
}

export function chineseOnly(languages: string[]) {
  return languages.length > 0 && languages.every(value => languageCode(value) === 'zh')
}

function trimValue(value: string): string {
  return value.trim().replace(/^[\s:：'“”‘’"「」]+|[\s:：'“”‘’"「」]+$/gu, '')
}

function terms(text: string): string[] {
  const values: string[] = []
  for (const group of text.split(/\s*(?:[、,|]|\s[/&]\s|\b(?:and|or)\b)\s*/iu)) {
    let start = 0
    for (const { index, segment } of segmenter.segment(group)) {
      if (!chineseConjunctions.has(segment)) continue
      values.push(group.slice(start, index))
      start = index + segment.length
    }
    values.push(group.slice(start))
  }
  return values.map(trimValue).filter(Boolean)
}

function parseLanguages(text: string, explicit: boolean): string[] {
  const value = text.replace(/(?:的)?(?:报道|新闻|内容)$|\s+(?:reports?|news|coverage)$/iu, '').trim()
  if (/^(?:中英|英中)(?:文|语)$/u.test(value)) return ['zh', 'en']
  const entries = terms(value.replace(/\//gu, '、'))
  const recognized = entries.map(languageCode).filter((code): code is string => Boolean(code))
  if (!explicit && !recognized.every(code => knownLanguageCodes.has(code))) return []
  return entries.length === recognized.length ? recognized : []
}

function chineseNumber(text: string): number {
  if (text === '半') return 0.5
  const digits = '零一二三四五六七八九'
  const value = text.replace('两', '二').replace('〇', '零')
  if (value.length === 1 && value !== '十') return digits.indexOf(value)
  const parts = value.split('十')
  if (parts.length !== 2) return Number.NaN
  const [tens, units] = parts
  return (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0)
}

function parseInterval(text: string): number | undefined {
  if (/^(?:每小时|hourly\b)/iu.test(text)) return 60
  if (/^(?:每天|每日|daily\b)/iu.test(text)) return 1440
  if (/^(?:每周|每星期|weekly\b)/iu.test(text)) return 10_080
  if (/^(?:每月|monthly\b)/iu.test(text)) return 43_200
  const match =
    /^(?:每隔?\s*|(?:every|at intervals of)\s+)(\d+(?:\.\d+)?|[半零〇一二两三四五六七八九十]+|half)\s*(?:个)?\s*(分钟|分|小时|钟头|天|日|周|minutes?\b|mins?\b|hours?\b|hrs?\b|days?\b|weeks?\b)/iu.exec(
      text,
    )
  if (!match) return undefined
  const amount = match[1] ?? ''
  const unit = match[2] ?? ''
  const count = /^\d/u.test(amount)
    ? Number(amount)
    : amount.toLowerCase() === 'half'
      ? 0.5
      : chineseNumber(amount)
  const scale = /^(?:小时|钟头|h)/iu.test(unit)
    ? 60
    : /^(?:天|日|d)/iu.test(unit)
      ? 1440
      : /^(?:周|w)/iu.test(unit)
        ? 10_080
        : 1
  const minutes = Math.round(count * scale)
  return Number.isSafeInteger(minutes) && minutes > 0 ? minutes : undefined
}

type RuleList = 'include' | 'exclude' | 'eventTypes' | 'regions' | 'languages' | 'sourceIds'

const DIRECTIVES: ReadonlyArray<readonly [RuleList, RegExp]> = [
  [
    'exclude',
    /^(?:(?:请)?(?:排除|过滤(?:掉)?|忽略|屏蔽|不看|不关注|不要(?:看|关注)?)|(?:exclude|ignore|filter out|avoid)\b)\s*:?\s*/iu,
  ],
  ['eventTypes', /^(?:(?:重点|关注的)?事件(?:类型)?|动态类型|(?:event types?|events?)\b)\s*:?\s*/iu],
  ['regions', /^(?:(?:地域|区域|地区|地理范围)|(?:regions?|geography|locations?)\b)\s*:?\s*/iu],
  ['languages', /^(?:(?:语言|语种)|(?:languages?)\b)\s*:?\s*/iu],
  ['sourceIds', /^(?:(?:来源(?:范围)?|信源)|(?:sources?)\b)\s*:?\s*/iu],
  [
    'include',
    /^(?:(?:我(?:想|要|希望)\s*(?:了解|看看?|读|关注)|(?:我(?:想|要|希望))?(?:请)?(?:重点\s*关注|重点(?:实体|关键词)?|关注|订阅|追踪|跟踪|想看|想了解|主题|实体|关键词))|(?:follow|track|subscribe to|focus on|cover|topics?|entities|keywords?)\b)\s*:?\s*/iu,
  ],
]

function addRuleValues(rule: Rule, field: RuleList, text: string): void {
  const values = terms(text)
  if (field === 'sourceIds') return
  if (field === 'languages') {
    rule.languages.push(...parseLanguages(text, true))
    return
  }
  if (field === 'eventTypes' || field === 'regions') {
    const names = field === 'eventTypes' ? eventNames : regionNames
    rule[field].push(...values.map(value => names.get(fold(value)) ?? value))
    return
  }
  if (field === 'exclude') {
    rule.exclude.push(...values)
    return
  }
  const clean = text.replace(/^(?:能实际使用的|可以实际使用的|可实际使用的|有关|关于)/u, '')
  const possessive = clean.lastIndexOf('的')
  const suffix = possessive < 0 ? [] : terms(clean.slice(possessive + 1))
  const eventSuffix = suffix.length > 0 && suffix.every(value => eventNames.has(fold(value)))
  const entities = eventSuffix ? terms(clean.slice(0, possessive)) : terms(clean)
  for (const entity of [...entities, ...(eventSuffix ? suffix : [])]) {
    const event = eventNames.get(fold(entity))
    if (event) rule.eventTypes.push(event)
    else rule.include.push(aiField(entity) ?? entity)
  }
}

function knownRegions(text: string): string[] {
  const values = terms(text)
  const regions = values.map(value => regionNames.get(fold(value)))
  return regions.every(region => region !== undefined) ? regions : []
}

function addRegionalContent(rule: Rule, text: string): void {
  for (const phrase of terms(text)) {
    // Look for a named Chinese event at a word boundary, preserving the preceding subject.
    const suffix = [...segmenter.segment(phrase)].find(
      ({ index, segment }) =>
        index > 0 && /\p{Script=Han}/u.test(segment) && eventNames.has(fold(phrase.slice(index))),
    )
    if (suffix) {
      addRuleValues(rule, 'include', phrase.slice(0, suffix.index).replace(/的\s*$/u, ''))
      addRuleValues(rule, 'eventTypes', phrase.slice(suffix.index))
    } else {
      addRuleValues(rule, 'include', phrase)
    }
  }
}

function parseNarrowing(rule: Rule, text: string): boolean {
  const restriction =
    /^(?:仅看|只看|只要|仅限|限于|优先(?:看)?|只读|仅|only\s+(?:read\s+|cover\s+)?|in\s+)(.+)$/iu.exec(text)
  if (!restriction?.[1]) return false
  const value = restriction[1].replace(/(?:的)?(?:报道|新闻|内容)$/u, '').trim()
  const languageSeparator = value.lastIndexOf('的')
  const languages = parseLanguages(value.slice(languageSeparator + 1).trim(), false)
  let scope = value
  if (languages.length) {
    rule.languages.push(...languages)
    if (languageSeparator < 0) return true
    scope = value.slice(0, languageSeparator).trim()
  }

  const regionSeparator = scope.indexOf('的')
  const regions = knownRegions(regionSeparator < 0 ? scope : scope.slice(0, regionSeparator))
  if (regions.length) {
    rule.regions.push(...regions)
    if (regionSeparator >= 0) addRegionalContent(rule, scope.slice(regionSeparator + 1).trim())
  } else if (languages.length && regionSeparator < 0) {
    // Preserve the existing “地名的语种报道” fallback for unlisted place names.
    addRuleValues(rule, 'regions', scope)
  } else {
    addRuleValues(rule, 'include', scope)
  }
  return true
}

export function parseRule(prompt: string): Rule {
  const rule: Rule = {
    name: '',
    prompt: prompt.trim(),
    include: [],
    exclude: [],
    eventTypes: [],
    regions: [],
    languages: [],
    sourceIds: [],
    intervalMinutes: 60,
  }
  const parts = rule.prompt.normalize('NFKC').split(/[;。!?\n]/u)
  for (const part of parts) {
    let field: RuleList = 'include'
    for (const raw of part.split(',')) {
      const text = trimValue(raw.trim().replace(/\.$/u, ''))
      if (!text) continue
      const scheduleField =
        /^(?:刷新频率|更新频率|更新间隔|刷新间隔|refresh frequency|update frequency|frequency|interval)\s*:?\s*/iu
      const intervalText = text
        .replace(scheduleField, '')
        .replace(/^(?:刷新|更新|update\b|refresh\b)\s*:?\s*/iu, '')
      const interval = parseInterval(intervalText)
      if (
        interval !== undefined ||
        scheduleField.test(text) ||
        /^(?:每隔?\s*\d|every\s+\d)/iu.test(intervalText)
      ) {
        if (interval !== undefined) rule.intervalMinutes = interval
        continue
      }
      if (parseNarrowing(rule, text)) continue
      const directive = DIRECTIVES.find(([, pattern]) => pattern.test(text))
      if (directive) field = directive[0]
      const value = directive ? text.replace(directive[1], '') : text
      if (field !== 'include' || !directive || !parseNarrowing(rule, value)) addRuleValues(rule, field, value)
    }
  }
  rule.include = distinct(rule.include)
  rule.exclude = distinct(rule.exclude)
  rule.eventTypes = distinct(rule.eventTypes)
  rule.regions = distinct(rule.regions)
  rule.languages = distinct(rule.languages)
  rule.name = rule.include[0] ?? rule.eventTypes[0] ?? rule.regions[0] ?? ''
  return rule
}

const nonHanWord = /[\p{L}\p{M}\p{N}]/u
const han = /\p{Script=Han}/u

function isNonHanWord(character: string): boolean {
  return nonHanWord.test(character) && !han.test(character)
}

function contains(text: string, term: string, caseSensitive = false): boolean {
  return containsWord(text, caseSensitive ? normalize(term) : fold(term))
}

function containsWord(text: string, word: string): boolean {
  if (!word) return false
  const first = word[0] ?? ''
  const last = word[word.length - 1] ?? ''
  let index = text.indexOf(word)
  while (index !== -1) {
    const left = text[index - 1] ?? ''
    const right = text[index + word.length] ?? ''
    if (!(isNonHanWord(first) && isNonHanWord(left)) && !(isNonHanWord(last) && isNonHanWord(right)))
      return true
    index = text.indexOf(word, index + 1)
  }
  return false
}

function includesEntity(text: string, entity: string): boolean {
  const match = /^(.*?)\s*\(([\p{L}\p{N}]{2,})\)$/u.exec(entity)
  if (!match) return contains(text, entity)
  return contains(text, match[1] ?? '') || contains(text, match[2] ?? '')
}

const giveaway = /抽奖|评论送|转发送|附赠|赠品|奖品|\bgiveaway\b/iu

function withoutPrizes(text: string) {
  // Remove the prize from each language separately; keep the substantive title before it.
  const marker = giveaway.exec(text)
  if (!marker) return text
  const prefix = text.slice(0, marker.index)
  if (marker[0].toLowerCase() !== 'giveaway') return prefix
  const boundary = [...prefix.matchAll(/\b(?:with|and|plus)\b|[,;:.!?]/giu)].at(-1)
  return prefix.slice(0, boundary?.index ?? 0)
}

function matchesRegion(text: string, casePreserved: string, term: string): boolean {
  const name = regionNames.get(fold(term))
  if (!name) return contains(text, term)
  const aliases = REGIONS[name as keyof typeof REGIONS]
  // Lowercase “us” is a pronoun; only the uppercase abbreviation is a place.
  return [name, ...aliases].some(alias =>
    alias === 'US' ? contains(casePreserved, alias, true) : contains(text, alias),
  )
}

function matchesEvent(text: string, term: string): boolean {
  const name = eventNames.get(fold(term))
  if (!name) return contains(text, term)
  if ([name, ...EVENTS[name as keyof typeof EVENTS]].some(alias => contains(text, alias))) return true
  return name === '中标' && /\b(?:wins?|won|awarded)(?: [\p{L}\p{N}]+){0,5} contracts?\b/u.test(text)
}

const sourceQuality: Record<string, { points: number; label: string }> = {
  A: { points: 9, label: '官方来源' },
  B: { points: 6, label: '媒体来源' },
  C: { points: 6, label: '媒体来源' },
  D: { points: 0, label: '社区来源' },
  E: { points: 0, label: '社区来源' },
  F: { points: 8, label: '学术或技术来源' },
  G: { points: 3, label: '自定义来源' },
  H: { points: 1, label: '搜索发现' },
}

const rumorTerms = [
  '传闻',
  '传言',
  '网传',
  '据传',
  '疑似',
  '未经证实',
  '未证实',
  '尚未证实',
  '爆料',
  'rumor',
  'rumors',
  'rumour',
  'rumours',
  'rumored',
  'rumoured',
  'unconfirmed',
  'unverified',
  'allegedly',
  'reportedly',
]
const rumorAttribution = /\bleaks? (?:claims?|suggests?|alleges?)\b/u

const day = 24 * 60 * 60 * 1000

function freshness(item: Candidate, now: number): { points: number; reason: string } {
  const age = now - (item.publishedAt ?? Number.NaN)
  if (!Number.isFinite(age) || age < -5 * 60 * 1000 || (item.publishedAt ?? 0) <= 0) {
    const discoveryAge = now - item.discoveredAt
    return {
      points: discoveryAge >= 0 && discoveryAge <= day ? 4 : 0,
      reason: '无可信发布时间，仅参考发现时间',
    }
  }
  if (age <= day) return { points: 16, reason: '24 小时内发布' }
  if (age <= 3 * day) return { points: 10, reason: '3 天内发布' }
  if (age <= 7 * day) return { points: 4, reason: '7 天内发布' }
  if (age <= 30 * day) return { points: 0, reason: '30 天内发布' }
  return { points: -8, reason: '超过 30 天的旧闻' }
}

const keywordPrefix = '关键词：'
const sourcePrefix = '来源：'
const maxSignals = 40

function clamp(value: number, lower: number, upper: number): number {
  return Math.max(lower, Math.min(upper, value))
}

function keywordTerm(key: string): string {
  return key.replace(/^关键词\s*[:：]\s*/u, '')
}

function signalIdentity(key: string): string {
  if (key.startsWith(sourcePrefix)) return key
  const term = fold(keywordTerm(key))
  return term ? `${keywordPrefix}${term}` : ''
}

function signalValues(signals: Signal[]): Map<string, Signal> {
  const valid = new Map<string, Signal>()
  for (const signal of signals) {
    const key = signal.key.trim()
    if (!key || !Number.isFinite(signal.weight) || signal.weight === 0) continue
    const identity = signalIdentity(key)
    if (!identity) continue
    valid.set(identity, { key, weight: clamp(signal.weight, -10, 10) })
  }
  return valid
}

function prepareTopic(topic: Topic) {
  const broad = isBroadAI(topic)
  const coding = codingTopic(topic)
  const terms = broad
    ? separateInterests(topic)
    : coding
      ? topic.include.filter(term => !aiField(term) && term !== '编程工具')
      : topic.include
  return { topic, broad, coding, terms }
}

/** The same subscription rules govern list membership and the explanations in the reader. */
function matchTopics(
  item: Candidate,
  rules: ReturnType<typeof prepareTopic>[],
  offTopic?: ReadonlySet<string>,
) {
  const combine = (key: 'title' | 'excerpt', filterPrizes = false) =>
    normalize(
      [item[key], item.translation?.[key], filterPrizes ? undefined : item.analysis?.[key]]
        .filter((value): value is string => Boolean(value))
        .map(value => (filterPrizes ? withoutPrizes(value) : value))
        .join(' / '),
    )
  const originalTitle = combine('title')
  const originalExcerpt = combine('excerpt')
  const casePreserved = `${originalTitle} \n ${originalExcerpt}`
  const title = originalTitle.toLowerCase()
  const excerpt = originalExcerpt.toLowerCase()
  const text = `${title} \n ${excerpt}`
  const post = item.kind === 'D' || item.kind === 'E'
  const hasPrize = post && giveaway.test(text)
  for (const { topic } of rules) {
    const excludedTerm = topic.exclude.find(term => contains(text, term))
    if (excludedTerm)
      return {
        topicIds: [],
        text,
        strongestMatch: 0,
        excluded: true,
        reasons: [`命中「${topic.name || topic.id}」的排除词：${excludedTerm}`],
      }
  }

  const topicIds: string[] = []
  const reasons: string[] = []
  const itemLanguage = languageCode(item.language ?? '')
  let strongestMatch = 0
  for (const { topic, broad, coding, terms } of rules) {
    if (topic.sourceIds.length && !topic.sourceIds.includes(item.sourceId)) continue
    const translatedPost =
      topic.includeTranslatedPosts && post && item.translation && chineseOnly(topic.languages)
    if (!allowsLanguage(topic, itemLanguage ?? '') && !translatedPost) continue
    if (topic.regions.length && !topic.regions.some(region => matchesRegion(text, casePreserved, region)))
      continue
    const event = topic.eventTypes.find(type => matchesEvent(text, type))
    if (topic.eventTypes.length && !event) continue
    const filterPrizes = hasPrize && ![...topic.include, ...topic.eventTypes].some(term => giveaway.test(term))
    // A prize mentioned in the headline is often repeated throughout the offer.
    const headlineOnly = filterPrizes && giveaway.test(originalTitle)
    const field = (key: 'title' | 'excerpt') => normalize(filterPrizes ? withoutPrizes(item[key]) : item[key])
    // Generated summaries may promote a passing mention into a headline. Use the
    // actual headline/lead for this decision; retain translated text for other rules.
    const focus = broad ? aiFocus(field('title'), headlineOnly ? '' : field('excerpt'), item) : undefined
    const match = (text: string) =>
      (coding ? codingTool(text) : undefined) ?? terms.find(term => includesEntity(text, term))
    const titleHit = match(filterPrizes ? combine('title', true).toLowerCase() : title)
    const excerptHit =
      titleHit || headlineOnly
        ? undefined
        : match(filterPrizes ? combine('excerpt', true).toLowerCase() : excerpt)
    if ((broad || topic.include.length) && !focus && !titleHit && !excerptHit) continue
    if (offTopic?.has(topic.id)) {
      reasons.push(`AI 初筛：报道主旨与「${topic.name}」关联较弱`)
      continue
    }

    topicIds.push(topic.id)
    const name = `「${topic.name || topic.id}」`
    if (focus) reasons.push(`${name}${focus.location}主旨：${focus.term}`)
    else if (titleHit) reasons.push(`${name}标题命中：${titleHit}`)
    else if (excerptHit) reasons.push(`${name}摘要命中：${excerptHit}`)
    else reasons.push(`${name}符合订阅范围`)
    if (event) reasons.push(`${name}事件类型命中：${event}`)
    const entityPoints = titleHit || focus?.location === '标题' ? 35 : excerptHit || focus ? 29 : 12
    strongestMatch = Math.max(strongestMatch, entityPoints + (event ? 8 : 0))
  }

  return { text, topicIds, reasons, strongestMatch, excluded: false }
}

export function matchesTopic(topic: Topic) {
  const rules = [prepareTopic(topic)]
  return (item: Candidate) => topic.enabled && matchTopics(item, rules).topicIds.length > 0
}

/** Prepare the user's rules and preference terms once per query, never once per article. */
export function prepareEvaluation(topics: Topic[], signals: Signal[], now: number) {
  const rules = topics.filter(topic => topic.enabled).map(prepareTopic)
  const preferences = Array.from(signalValues(signals).values(), ({ key, weight }) => {
    const term = keywordTerm(key)
    return { key, weight, isSource: key.startsWith(sourcePrefix), term, word: fold(term) }
  })
  return (item: Candidate, offTopic?: ReadonlySet<string>) => {
    const { text, topicIds, reasons, strongestMatch, excluded } = matchTopics(item, rules, offTopic)
    if (excluded) return { topicIds, score: 0, excluded, reasons }
    const time = freshness(item, now)
    const quality = sourceQuality[item.kind.trim().toUpperCase()]
    let score = 32 + time.points + (quality?.points ?? 0) + strongestMatch
    score += Math.min(6, Math.max(0, topicIds.length - 1) * 3)
    if (quality) reasons.push(quality.label)
    reasons.push(time.reason)

    let preference = 0
    const positive: string[] = []
    const negative: string[] = []
    for (const { key, weight, isSource, term, word } of preferences) {
      const matches = isSource ? key.slice(sourcePrefix.length) === item.sourceId : containsWord(text, word)
      if (!matches) continue
      preference += weight
      const matched = isSource ? `${sourcePrefix}${item.sourceName || item.sourceId}` : term
      const list = weight > 0 ? positive : negative
      list.push(matched)
    }
    score += clamp(preference, -12, 12)
    if (positive.length) reasons.push(`偏好加权：${positive.slice(0, 3).join('、')}`)
    if (negative.length) reasons.push(`偏好降权：${negative.slice(0, 3).join('、')}`)

    if (!rules.length) reasons.push('公开更新，无启用订阅')
    else if (!topicIds.length) {
      score = Math.min(39, score - 15)
      reasons.push('未匹配启用订阅，降低排序')
    }
    if (
      /^(?:rumor|rumour|unconfirmed|传闻|未证实)$/iu.test(item.kind.trim()) ||
      rumorAttribution.test(text) ||
      rumorTerms.some(term => containsWord(text, term))
    ) {
      score = Math.min(44, score - 18)
      reasons.push('标题或摘要含传闻／未证实标记，降低排序')
    }
    return { topicIds, score: Math.round(clamp(score, 0, 100)), excluded: false, reasons }
  }
}

export function evaluate(
  item: Candidate,
  topics: Topic[],
  signals: Signal[],
  now: number,
  offTopic?: ReadonlySet<string>,
) {
  return prepareEvaluation(topics, signals, now)(item, offTopic)
}

const stopWords = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'news',
  'new',
  'this',
  'that',
  'in',
  'is',
  'of',
  'to',
  'by',
  'how',
  'what',
  'why',
  'latest',
  'more',
  'after',
  'about',
  'today',
  '最新',
  '一个',
  '今日',
  '首次',
  '有关',
  '以及',
  '消息',
  '报道',
  '计划',
])

export function learn(
  signals: Signal[],
  item: Candidate,
  action: 'read' | 'save' | 'dismiss',
  direction: 1 | -1,
): Signal[] {
  const previous = signalValues(signals)
  const amount = { read: 1, save: 3, dismiss: -4 }[action] * direction
  const keywords = distinct(
    Array.from(segmenter.segment(item.title))
      .filter(({ isWordLike }) => isWordLike)
      .map(({ segment }) => fold(segment))
      .filter(
        word =>
          word.length >= 2 &&
          word.length <= 32 &&
          /\p{L}/u.test(word) &&
          !stopWords.has(word) &&
          !eventNames.has(word),
      ),
  )
  const targets = keywords.slice(0, action === 'read' ? 1 : 3).map(word => `${keywordPrefix}${word}`)
  if (item.sourceId && (action === 'save' || targets.length === 0))
    targets.push(`${sourcePrefix}${item.sourceId}`)
  for (const key of targets) {
    const identity = signalIdentity(key)
    const previousSignal = previous.get(identity)
    const weight = clamp((previousSignal?.weight ?? 0) + amount, -10, 10)
    if (weight) previous.set(identity, { key: previousSignal?.key ?? key, weight })
    else previous.delete(identity)
  }
  // Keep insertion order for the editable list; when full, remove the weakest entries first.
  const values = [...previous.values()]
  if (values.length <= maxSignals) return values
  const retained = new Set(
    values.toSorted((left, right) => Math.abs(right.weight) - Math.abs(left.weight)).slice(0, maxSignals),
  )
  return values.filter(value => retained.has(value))
}
