type Headline = { title: string; time: number }
export type Relation = 'same' | 'related' | 'different'

const hour = 3600_000
const uncertain =
  /传闻|网传|爆料|据传|传出|或将|疑似|未经证实|消息称|尚未确认|据悉|有望|可能|预计|\b(rumou?rs?|allegedly|reportedly|leaks?|may|might|could|unconfirmed)\b/i
const denial = /否认|不属实|并未|没有|辟谣|澄清|不实|尚未|取消|\b(denies|denied|false|not|refutes?|debunked)\b/i
export const speculative = (text: string) => uncertain.test(text)
export const conflict = (titles: string[]) =>
  titles.some(t => denial.test(t)) && titles.some(t => !denial.test(t))

const normalize = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^(?:快讯|最新消息|独家|刚刚|重磅|图文|一图看懂)[：:!\s]*/, '')
    .replace(/正式|重磅|全新|最新|宣布|今日|终于|率先|近日/g, '')
    .replace(/[^\p{L}\d]+/gu, '')

// Count overlapping Chinese bigrams and complete Latin words. Version numbers
// are compared separately so that a release never absorbs the next one.
function tokens(s: string) {
  const parts =
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\bv?\d+(?:\.\d+)*\b/g, ' ')
      .match(/[\p{Script=Han}]+|[a-z][a-z0-9+#-]+/gu) ?? []
  const out = new Set<string>()
  for (const p of parts) {
    if (/^[a-z]/.test(p)) {
      if (!/^(?:in|of|on|for|with|the|and|are|to|new|open|source|update|releases?)$/.test(p)) out.add(p)
    } else
      for (let i = 0; i < p.length - 1; i++) {
        const pair = p.substring(i, i + 2)
        if (!/^(?:正式|发布|更新|支持|新增|上线|宣布|最新|推出|今日|消息|升级|实现|首次|官方)$/.test(pair))
          out.add(pair)
      }
  }
  return out
}

function fingerprint(head: Headline) {
  const title = head.title.normalize('NFKC').toLowerCase()
  return {
    ...head,
    clean: normalize(title),
    words: tokens(title),
    numbers: (title.match(/\d+(?:\.\d+)*/g) ?? []).join('/'),
    action: title.match(
      /发布|上市|收购|融资|涨价|降价|封禁|裁员|停产|暂停|回应|召回|\b(?:launch|acquire|close|ban|funding)\w*/i,
    )?.[0],
  }
}
type Print = ReturnType<typeof fingerprint>

function relation(a: Print, b: Print): Relation {
  const gap = Math.abs(a.time - b.time)
  if (gap > 24 * 32 * hour) return 'different'
  const versionsDiffer = a.numbers && b.numbers && a.numbers !== b.numbers
  if (!versionsDiffer && a.clean.length >= 5 && a.clean === b.clean && gap <= 24 * 10 * hour) return 'same'
  let same = 0
  for (const word of a.words) if (b.words.has(word)) same++
  if (same < 2) return 'different'
  const overlap = (2 * same) / (a.words.size + b.words.size)
  const changed = versionsDiffer || (a.action && b.action && a.action !== b.action)
  if (!changed && overlap >= 0.78 && gap <= 96 * hour && (same >= 4 || overlap === 1)) return 'same'
  if (overlap >= 0.58 && (same >= 4 || overlap >= 0.9)) return 'related'
  return 'different'
}

export function compare(a: Headline, b: Headline): Relation {
  return relation(fingerprint(a), fingerprint(b))
}

/** Inverted token index keeps large feeds from comparing every pair of headlines. */
export class StoryIndex {
  private prints = new Map<string, Print>()
  private byWord = new Map<string, Set<string>>()
  add(id: string, item: Headline) {
    const previous = this.prints.get(id)
    if (previous) {
      for (const word of [...previous.words, `=${previous.clean}`]) {
        const ids = this.byWord.get(word)
        ids?.delete(id)
        if (!ids?.size) this.byWord.delete(word)
      }
    }
    const print = fingerprint(item)
    this.prints.set(id, print)
    for (const word of [...print.words, `=${print.clean}`]) {
      if (!this.byWord.has(word)) this.byWord.set(word, new Set())
      this.byWord.get(word)!.add(id)
    }
  }
  find(item: Headline) {
    const print = fingerprint(item)
    const hits = new Map<string, number>()
    for (const word of [...print.words, `=${print.clean}`]) {
      for (const id of this.byWord.get(word) ?? [])
        hits.set(id, (hits.get(id) ?? 0) + (word.startsWith('=') ? 50 : 1))
    }
    const related: string[] = []
    let same: string | undefined
    for (const [id, count] of [...hits].sort((a, b) => b[1] - a[1])) {
      if (count < 2) break
      const r = relation(print, this.prints.get(id)!)
      if (r === 'same' && !same) same = id
      if (r === 'related' && related.length < 4) related.push(id)
    }
    return { same, related }
  }
}

/** Only a lower-bound aid for ranking; never label counts as corroboration. */
export function independent(origins: { canonical: string; title: string; excerpt: string }[]) {
  const hosts = new Set<string>(),
    texts = new Set<string>()
  let total = 0
  for (const item of origins) {
    const host = new URL(item.canonical).hostname.replace(/^(?:m|www)\./, '')
    const text = normalize(item.excerpt || item.title).slice(0, 80)
    if (!hosts.has(host) && !texts.has(text)) total++
    hosts.add(host)
    texts.add(text)
  }
  return total
}
