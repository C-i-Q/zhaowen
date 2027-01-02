// Manual, offline comparison. Record timings rather than asserting a particular
// machine speed. SQL only seeds the large fixture; queries use the actual Library.
import assert from 'node:assert/strict'
import { Library } from '../../src/main/library.ts'
import { parseRule } from '../../src/shared/interest.ts'

const now = Date.now()
const db = new Library(':memory:')
try {
  const rare = db.putTopic({ ...parseRule('海上风电'), enabled: true })
  const ai = db.putTopic({ ...parseRule('AI'), enabled: true })
  for (let i = 0; i < 24; i++) db.editSignal(`关键词：测试${i}`, 1)
  const events = db.db.prepare('INSERT INTO events(id,title,time,updated) VALUES(?,?,?,?)')
  const origins = db.db.prepare('INSERT INTO origins VALUES(?,?,?,?,?,?)')
  db.transaction(() => {
    for (let i = 1; i <= 12000; i++) {
      const id = String(i)
      const headline =
        i % 450 === 0
          ? '海上风电'
          : i % 8 === 0
            ? 'Claude Code releases new AI coding agent'
            : '端午节照片记录与天气'
      const title = `${headline} ${i}`
      const url = `https://example.org/story/${i}`
      const stamp = now - i * 60000
      const item = {
        id,
        sourceId: 'ithome',
        kind: 'B',
        sourceName: 'IT 之家',
        externalId: id,
        canonical: url,
        url,
        title,
        excerpt: '这是阅读性能测试专用的无关摘录。'.repeat(7),
        publishedAt: stamp,
        discoveredAt: stamp,
        language: 'zh',
      }
      events.run(id, title, stamp, stamp)
      origins.run(id, id, 'ithome', id, url, JSON.stringify(item))
    }
  })
  for (const [label, query, count] of [
    ['首页', { limit: 300 }, 300],
    ['AI', { limit: 80, topicId: ai.id }, 80],
    ['低频主题', { limit: 80, topicId: rare.id }, 26],
    ['搜索', { mode: 'search', q: '海上风电', limit: 80 }, 26],
    ['AI 第二页', { limit: 80, topicId: ai.id, offset: 80 }, 80],
  ]) {
    const samples = []
    for (let k = 0; k < 6; k++) {
      const start = performance.now()
      const rows = db.stories(query, now)
      samples.push(Number((performance.now() - start).toFixed(1)))
      assert.equal(rows.length, count)
      if (count === 26)
        assert.deepEqual(
          rows.map(row => row.id),
          Array.from({ length: 26 }, (_, i) => String(450 * (i + 1))),
        )
    }
    console.log(label, {
      count,
      firstMs: samples[0],
      repeatMedianMs: samples.slice(1).sort((a, b) => a - b)[2],
    })
  }
  const originals = db.stories({ mode: 'search', limit: 60 }, now).map(s => s.origins[0])
  const refresh = []
  for (let i = 0; i < 6; i++) {
    const start = performance.now()
    const result = db.ingest('ithome', originals, now)
    refresh.push(Number((performance.now() - start).toFixed(2)))
    assert.deepEqual([result.accepted, result.added, result.changed.length], [60, 0, 0])
  }
  console.log('重复收录 60 条', {
    firstMs: refresh[0],
    repeatMedianMs: refresh.slice(1).sort((a, b) => a - b)[2],
  })
} finally {
  db.close()
}
