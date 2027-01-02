import type { Brief, Edition, Story } from './types.ts'

const dayMs = 86400_000
const pad = (n: number) => String(n).padStart(2, '0')
export function localDay(time: number) {
  const d = new Date(time)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
export function clock(time: number) {
  const d = new Date(time)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
export function sentence(text: string, max = 105) {
  const clean = text.replace(/\s+/g, ' ').trim()
  let first = clean
  for (const end of clean.matchAll(/[。！？][”」』）]?|[.!?][”"]?(?=\s|$)/gu)) {
    const part = clean.slice(0, end.index + end[0].length)
    if (
      /(?:\b(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|Mr|Mrs|Dr|Prof|St|No|Jr|Sr|Inc)|\b[A-Z]|(?:\b[A-Z]\.)+[A-Z])\.$/i.test(
        part,
      )
    )
      continue
    first = part
    break
  }
  if (first.length <= max) return first
  const cut = first
    .slice(0, max)
    .replace(/[\uD800-\uDBFF]$/u, '')
    .trimEnd()
  const words = cut.replace(/\s+[a-zA-Z0-9'’-]+$/, '')
  return (words.length >= max * 0.7 ? words : cut).replace(/[，、,:：；;。…]+$/u, '') + '…'
}
export function shortExcerpt(text: string, max = 105) {
  const withoutWireHeader = text
    .replace(/^(?:IT之家|IT 之家)\s*\d+\s*月\s*\d+\s*日(?:消息|讯)[，,：:]?\s*/, '')
    .replace(/^中新网[\p{Script=Han}]{0,10}\s*\d{1,2}月\d{1,2}日电\s*(?:[（(][^)）]{1,60}[）)])?\s*/u, '')
    .trim()
  return sentence(withoutWireHeader || text, max)
}

/** On a list or brief, the title has already been shown. Prefer a new sentence
 * over repeating a wire headline. The source text remains intact in the reader. */
export function previewText({ title, excerpt }: Pick<Story, 'title' | 'excerpt'>) {
  const clean = excerpt.replace(/\s+/gu, ' ').trim()
  if (/^(?:(?:点击)?(?:查看|阅读)(?:原文|全文)|read more|continue reading)\s*[>›»→….]*$/iu.test(clean))
    return ''
  const source = clean.replace(/^新华社快讯[：:]\s*/u, '')
  const first = shortExcerpt(source, source.length)
  const comparable = (s: string) =>
    s
      .normalize('NFKC')
      .trim()
      .replace(/[。.!?]+$/gu, '')
      .replace(/(?<=\p{Script=Han}) +| +(?=\p{Script=Han})/gu, '')
  if (first && comparable(first) === comparable(title)) {
    const end = source.indexOf(first) + first.length
    return sentence(source.slice(end))
  }
  return sentence(first)
}
const menuText = (s: Story) =>
  /Archive Submissions Search|Calendar RSS Education|Skip to (?:main )?content|跳转到主要内容|网站导航\s+首页/i.test(
    s.excerpt,
  )
const chinese = (s: Story) =>
  Boolean(s.digest || s.snippet || s.origins[0].translation) ||
  /^zh\b/i.test(s.origins[0].language || '') ||
  (!s.origins[0].language && /\p{Script=Han}/u.test(s.title))
export function briefHeadline(brief: Brief) {
  if (brief.model) return brief.lead
  return (
    brief.entries.slice(0, 6).find(e => e.title.length <= 39 && /\p{Script=Han}/u.test(e.title))?.title ||
    brief.lead
  )
}
export function edition(input: Story[], now = Date.now()): Edition {
  const all = input.filter(s => !s.excluded && !s.dismissedAt)
  const weights = new Map(
    all.map(s => [
      s.id,
      s.score -
        Math.min(30, Math.max(0, (now - s.time) / dayMs) * 5) +
        (s.trackedAt ? 5 : 0) +
        (chinese(s) ? 5 : 0) +
        (s.imageId ? 1 : 0),
    ]),
  )
  all.sort((a, b) => weights.get(b.id)! - weights.get(a.id)! || b.time - a.time)
  const featured: Story[] = [],
    quick: Story[] = [],
    more: Story[] = []
  const firstFromSource = new Set<string>()
  const otherPicks: Story[] = []
  // Give fresh public reporting space even before any personal topics exist.
  const personal = all.some(s => s.topicIds.length > 0)
  for (const story of all) {
    const o = story.origins[0]
    const qualify =
      !story.uncertain &&
      !story.conflicting &&
      now - story.time < 3 * dayMs &&
      story.score >= (personal ? 70 : 51) &&
      Boolean(story.excerpt) &&
      Boolean(o.publishedAt) &&
      !menuText(story)
    if (!qualify) continue
    if (!firstFromSource.has(o.sourceId) && featured.length < 5) {
      featured.push(story)
      firstFromSource.add(o.sourceId)
    } else otherPicks.push(story)
  }
  const seenSecond = new Set<string>()
  for (const s of otherPicks) {
    if (featured.length >= 5) break
    const key = s.origins[0].sourceId
    if (!seenSecond.has(key) || s.score >= 80 || all.length <= 5) {
      featured.push(s)
      seenSecond.add(key)
    }
  }
  for (const story of all) {
    if (featured.includes(story)) continue
    if (quick.length < 15 && story.score >= 40 && now - story.time < 7 * dayMs && !menuText(story))
      quick.push(story)
    else more.push(story)
  }
  return { featured, quick, more }
}
export function buildBrief(input: Story[], now: number, slot: Brief['slot'], since: number): Brief | undefined {
  const fresh = input.filter(s => s.time >= since && s.time <= now + 300_000 && !s.excluded && !s.dismissedAt)
  const { featured, quick, more } = edition(fresh, now)
  const stories = [...featured, ...quick, ...more.filter(s => s.score >= 40 && !menuText(s))].slice(0, 18)
  if (!stories.length) return undefined
  const entries = stories.map(s => ({
    id: s.id,
    title: s.title,
    summary: previewText(s),
    originIds: s.origins.map(o => o.id),
    model: s.digest?.model ?? s.origins[0].translation?.model ?? s.snippet?.model,
    translated: Boolean(!s.digest && s.origins[0].translation),
    discovered: !s.origins[0].publishedAt,
  }))
  const day = localDay(now)
  const sourceCount = stories.reduce((n, s) => n + s.origins.length, 0)
  return {
    day,
    id: `${day}-${slot}`,
    createdAt: now,
    slot,
    sourceCount,
    entries,
    lead: `从 ${sourceCount} 篇报道里，整理了 ${entries.length} 件值得一看的事。`,
  }
}
