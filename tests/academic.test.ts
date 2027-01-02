import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { Library } from '../src/main/library.ts'
import { Collector } from '../src/main/sync.ts'

const now = new Date(2027, 0, 2, 10).getTime()
test('内置人工智能分类使用 arXiv 公开 Atom，按提交时间请求近期十篇预印本并保留原页', async t => {
  const db = new Library(':memory:')
  t.after(() => db.close())
  db.changeSource('arxiv-cs-ai', { enabled: true })
  const source = db.source('arxiv-cs-ai')!
  const endpoint = new URL(source.url)
  assert.equal(endpoint.origin, 'https://export.arxiv.org')
  assert.equal(endpoint.searchParams.get('search_query'), 'cat:cs.AI')
  assert.equal(endpoint.searchParams.get('sortBy'), 'submittedDate')
  assert.equal(endpoint.searchParams.get('sortOrder'), 'descending')
  assert.equal(endpoint.searchParams.get('max_results'), '10')
  const xml =
    '<feed xmlns="http://www.w3.org/2005/Atom"><title>arXiv</title><entry><title>Research in AI</title><id>https://arxiv.org/abs/2612.00001</id><published>2026-12-31T03:00:00Z</published><link rel="alternate" href="https://arxiv.org/abs/2612.00001"/><summary>Example abstract.</summary></entry></feed>'
  const collector = new Collector(db, async url => ({
    url,
    status: 200,
    headers: {},
    bytes: Buffer.from(xml),
    text: () => xml,
  }))
  await collector.run([source], now)
  assert.equal(db.stories()[0].origins[0].url, 'https://arxiv.org/abs/2612.00001')
  assert.equal(db.stories()[0].time, Date.parse('2026-12-31T03:00:00Z'))
})
const valid = {
  id: 'https://openalex.org/W123456',
  doi: 'https://doi.org/10.1234/example',
  title: 'A solar cell study',
  language: 'en',
  publication_date: '2026-12-27',
  authorships: [{ author: { display_name: 'Example A' } }],
  abstract_inverted_index: { Solar: [0], test: [1, 3], cell: [2] },
}
test('按研究词检索近期论文，保留 DOI、发布日期和作者，并过滤无效、未来和缺来源的记录', async () => {
  assert.ok(existsSync('src/main/academic.ts'), '没有可核对的学术搜索')
  const { parseWorks, academicUrl } = await import('../src/main/academic.ts')
  const url = new URL(academicUrl('solar cells', now))
  assert.equal(url.origin, 'https://api.openalex.org')
  assert.equal(url.searchParams.get('search'), 'solar cells')
  assert.match(url.searchParams.get('filter')!, /to_publication_date:2027-01-02/)
  assert.equal(url.searchParams.get('api_key'), null)
  const result = parseWorks(
    JSON.stringify({
      results: [
        valid,
        { ...valid, doi: 'file:///c:/a' },
        { ...valid, doi: 'https://doi.org/10.1234/future', publication_date: '2027-01-03' },
        { ...valid, doi: 'https://doi.org/10.1234/old', publication_date: '2025-01-01' },
        { ...valid, doi: 'https://doi.org/10.1234/bad', publication_date: '2026-12-32' },
      ],
    }),
    now,
  )
  assert.equal(result.length, 1)
  assert.equal(result[0].url, valid.doi)
  assert.equal(result[0].excerpt, 'Solar test cell test')
  assert.equal(result[0].author, 'Example A')
  assert.equal(result[0].publishedAt, new Date(2026, 11, 27).getTime())
  assert.throws(() => parseWorks('{"error":"example"}', now))
  assert.deepEqual(parseWorks('{"results":[]}', now), [])
})
test('OpenAlex 与 arXiv 检索地址由本机生成，正常走同一同步队列和收藏库', async t => {
  assert.ok(existsSync('src/main/academic.ts'), '未接入论文来源')
  const { arxivUrl } = await import('../src/main/academic.ts')
  const arxiv = new URL(arxivUrl('solar cells'))
  assert.equal(arxiv.hostname, 'export.arxiv.org')
  assert.equal(arxiv.searchParams.get('search_query'), 'all:"solar cells"')
  assert.equal(arxiv.searchParams.get('sortBy'), 'submittedDate')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const source = db.addAcademic('openalex', 'solar cells')
  assert.equal(source.kind, 'F')
  assert.ok(source.custom)
  const urls: string[] = []
  const job = new Collector(db, async url => {
    urls.push(url)
    const text = JSON.stringify({ results: [valid] })
    return { headers: {}, status: 200, url, bytes: Buffer.from(text), text: () => text }
  })
  const result = await job.run([source], now)
  assert.equal(result.added, 1)
  const [story] = db.stories()
  assert.equal(story.origins[0].url, valid.doi)
  assert.equal(new URL(urls[0]).searchParams.get('search'), 'solar cells')
  db.act(story.id, 'save', true)
  db.removeSource(source.id)
  assert.equal(db.stories({ mode: 'saved' })[0].title, valid.title)
  assert.throws(() => db.addAcademic('arxiv', ''))
})
