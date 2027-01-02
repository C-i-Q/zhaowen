import assert from 'node:assert/strict'
import { catalog } from '../../src/main/catalog.ts'
import { Library } from '../../src/main/library.ts'
import { contentUrl } from '../../src/main/network.ts'
import { Collector } from '../../src/main/sync.ts'
import { kinds } from '../../src/shared/types.ts'

const categories = ['A', 'B', 'C', 'D', 'E', 'F']
const unavailable = new Set(['empty', 'limited', 'denied', 'offline', 'failed'])

function validLink(origin, engine) {
  try {
    // Validate locally with the application's public-link policy; do not visit article URLs.
    const url = contentUrl(origin.url)
    contentUrl(origin.canonical)
    if (engine === 'openalex')
      return url.origin === 'https://doi.org' && /^\/10\.\d{4,9}\/.+/.test(url.pathname)
    if (engine === 'arxiv') return /(^|\.)arxiv\.org$/.test(url.hostname) && /^\/abs\/.+/.test(url.pathname)
    return true
  } catch {
    return false
  }
}

async function checkCatalog(db) {
  assert.ok(
    catalog.length === 30 && new Set(catalog.map(source => source.id)).size === catalog.length,
    '内置来源应有 30 个不同 ID。',
  )
  const sources = catalog.map(entry => {
    const source = db.source(entry.id)
    assert.ok(
      source && Object.entries(entry).every(([key, value]) => source[key] === value),
      `内置来源 ${entry.id} 未按目录原配置写入。`,
    )
    assert.ok(
      categories.includes(source.kind) && !source.academic,
      `内置来源 ${entry.id} 的类别或检索配置异常。`,
    )
    return source
  })
  for (const engine of ['openalex', 'arxiv']) {
    const source = db.addAcademic(engine, 'solar cells')
    assert.ok(
      source.kind === 'F' && source.academic?.engine === engine && source.academic.query === 'solar cells',
      `论文检索 ${engine} 未按预期注册。`,
    )
    sources.push(source)
  }

  // This is an in-memory acceptance database. Enable all entries here only.
  for (const s of sources) if (!s.enabled) db.changeSource(s.id, { enabled: true })
  const now = Date.now()
  const collection = await new Collector(db).run(sources, now)
  const origins = db.stories({ limit: -1 }, now).flatMap(story => story.origins)
  const bySource = Map.groupBy(origins, origin => origin.sourceId)
  const failures = []
  const assertions = []
  const results = []

  console.log('来源 ID\t分类\t采集状态\t校验入库条数')
  for (const expected of sources) {
    const { id, kind, name, academic } = expected
    const label = `${id}${academic ? `（论文检索 ${academic.engine}）` : ''}`
    const current = db.source(id)
    const stored = bySource.get(id) ?? []
    const verified = stored.filter(
      origin =>
        origin.sourceId === id &&
        origin.kind === kind &&
        origin.sourceName === name &&
        validLink(origin, academic?.engine),
    ).length
    const status = current?.status ?? 'missing'
    console.log(`${label}\t${kind} ${kinds[kind]}\t${status}\t${verified}`)

    if (unavailable.has(status)) failures.push(`${label} [${status}] ${current.message}`)
    let problem
    if (current?.lastAttempt !== now) problem = '未记录本轮采集。'
    else if (verified !== stored.length) problem = '部分入库条目的公开链接或来源信息校验失败。'
    else if (status === 'success') {
      // Collector counts accepted items; storage can merge the same source's canonical URL.
      if (
        !verified ||
        !Number.isSafeInteger(current.count) ||
        current.count < verified ||
        current.lastSuccess !== now
      ) {
        problem = '成功状态与入库记录不一致。'
      }
    } else if (!unavailable.has(status) || current.count !== 0 || stored.length !== 0) {
      problem = '空库首轮的采集状态与入库记录不一致。'
    }
    if (problem) assertions.push(`${label} [${status}] ${problem}`)
    results.push({ kind, academic: Boolean(academic), status, available: status === 'success' && !problem })
  }

  const knownIds = new Set(sources.map(source => source.id))
  if (origins.length !== db.stats().origins || [...bySource.keys()].some(id => !knownIds.has(id))) {
    assertions.push('入库条目总数或归属来源不一致。')
  }
  const expectedSucceeded = results.filter(
    result => result.status === 'success' || result.status === 'empty',
  ).length
  if (
    collection.succeeded !== expectedSucceeded ||
    collection.succeeded + collection.failed !== sources.length
  ) {
    assertions.push('Collector 汇总与逐源状态不一致。')
  }

  console.log('\n各类可用数（通过验收 / 检查数，F 含论文检索）：')
  for (const kind of categories) {
    const group = results.filter(result => result.kind === kind)
    console.log(`${kind} ${kinds[kind]}：${group.filter(result => result.available).length}/${group.length}`)
  }
  const academic = results.filter(result => result.academic)
  console.log(`其中论文检索：${academic.filter(result => result.available).length}/${academic.length}`)

  console.log(`\n采集不可用（网络、访问、格式或空结果）：${failures.length}`)
  for (const failure of failures) console.log(`- ${failure}`)
  console.log(`程序断言失败：${assertions.length}`)
  for (const failure of assertions) console.log(`- ${failure}`)
  return assertions.length ? 1 : failures.length ? 2 : 0
}

// Manual network acceptance: node.exe tests/desktop/catalog.mjs
// Exit codes: 0 all available, 1 program/assertion failure, 2 one or more sources unavailable.
if (import.meta.main) {
  try {
    const db = new Library(':memory:')
    try {
      process.exitCode = await checkCatalog(db)
    } finally {
      db.close()
    }
  } catch (error) {
    console.error(
      error instanceof assert.AssertionError ? `程序断言失败：${error.message}` : '程序异常，无法完成验收。',
    )
    process.exitCode = 1
  }
}
