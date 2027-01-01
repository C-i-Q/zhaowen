import { localDay } from '../shared/edition.ts'
import type { FeedItem } from './feeds.ts'
import { contentUrl } from './network.ts'

const day = 86400_000
const clean = (value: unknown) =>
  typeof value === 'string'
    ? value
        .replace(/<[^>]{1,300}>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : ''

export function academicUrl(query: string, now: number) {
  const endpoint = new URL('https://api.openalex.org/works')
  endpoint.searchParams.set('search', query)
  endpoint.searchParams.set(
    'filter',
    `from_publication_date:${localDay(now - 30 * day)},to_publication_date:${localDay(now)},has_doi:true`,
  )
  endpoint.searchParams.set('sort', 'publication_date:desc,relevance_score:desc')
  endpoint.searchParams.set('per_page', '10')
  endpoint.searchParams.set(
    'select',
    'id,doi,title,language,publication_date,abstract_inverted_index,authorships',
  )
  return endpoint.href
}
export function arxivUrl(query: string) {
  const endpoint = new URL('https://export.arxiv.org/api/query')
  endpoint.searchParams.set('search_query', `all:"${query.replace(/["\\]/g, ' ').trim()}"`)
  endpoint.searchParams.set('sortBy', 'submittedDate')
  endpoint.searchParams.set('sortOrder', 'descending')
  endpoint.searchParams.set('start', '0')
  endpoint.searchParams.set('max_results', '10')
  return endpoint.href
}
function abstract(index: unknown) {
  if (!index || typeof index !== 'object' || Array.isArray(index)) return ''
  const tokens = new Array<string>(220)
  for (const [term, positions] of Object.entries(index).slice(0, 3000)) {
    if (!Array.isArray(positions) || term.length > 160) continue
    for (const position of positions.slice(0, tokens.length)) {
      if (Number.isInteger(position) && position >= 0 && position < tokens.length) tokens[position] = term
    }
  }
  const end = tokens.findIndex(x => x === undefined)
  return clean(tokens.slice(0, end === -1 ? tokens.length : end).join(' ')).slice(0, 1200)
}

/** OpenAlex publication dates have day resolution. Only retain records with a validated DOI. */
export function parseWorks(text: string, now: number): FeedItem[] {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw Error('学术检索返回格式无效。')
  }
  if (!data || typeof data !== 'object' || !('results' in data) || !Array.isArray(data.results))
    throw Error('学术检索返回格式无效。')
  const result: FeedItem[] = []
  const seen = new Set<string>()
  for (const row of data.results.slice(0, 30)) {
    if (
      !row ||
      typeof row !== 'object' ||
      typeof row.doi !== 'string' ||
      typeof row.publication_date !== 'string'
    )
      continue
    const date = row.publication_date
    const title = clean(row.title).slice(0, 300)
    if (!title || !/^https:\/\/doi\.org\/10\.\d{4,9}\/\S+$/i.test(row.doi) || seen.has(row.doi)) continue
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < localDay(now - 30 * day) || date > localDay(now)) continue
    const publishedAt = Date.parse(`${date}T00:00:00`)
    if (!Number.isFinite(publishedAt) || localDay(publishedAt) !== date) continue
    let url: string
    try {
      url = contentUrl(row.doi).href
    } catch {
      continue
    }
    const authors = Array.isArray(row.authorships)
      ? row.authorships
          .slice(0, 3)
          .map((a: unknown) => {
            if (
              !a ||
              typeof a !== 'object' ||
              !('author' in a) ||
              !a.author ||
              typeof a.author !== 'object' ||
              !('display_name' in a.author)
            )
              return ''
            return clean(a.author.display_name)
          })
          .filter(Boolean)
          .join('、')
      : ''
    seen.add(row.doi)
    result.push({
      url,
      externalId: url,
      title,
      excerpt: abstract(row.abstract_inverted_index),
      publishedAt,
      dateOnly: true,
      author: authors.slice(0, 140) || undefined,
      language: clean(row.language).slice(0, 10) || undefined,
    })
  }
  if (data.results.length && !result.length) throw Error('学术检索没有可用的论文记录。')
  return result
}
