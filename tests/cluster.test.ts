import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

const sample = (title: string, hours = 0) => ({ title, time: 1_800_000_000_000 + hours * 3600_000 })

test('归并保留独立版本，辨别同稿、进展和无关标题', async () => {
  assert.ok(existsSync('src/main/cluster.ts'), '缺少事件关系判定')
  const { compare } = await import('../src/main/cluster.ts')
  const a = sample('测试星云编辑器 3.2 正式发布，新增离线补全')
  assert.equal(compare(a, sample('测试星云编辑器 3.2 发布：新增离线补全！', 5)), 'same')
  assert.equal(compare(a, sample('测试星云编辑器 3.3 正式发布，新增离线补全', 36)), 'related')
  assert.equal(compare(a, sample('测试山海浏览器 3.2 正式发布，新增离线阅读')), 'different')
  assert.notEqual(compare(a, sample(a.title, 24 * 40)), 'same')
  assert.equal(
    compare(
      sample('Orchard IDE v2.3 releases local indexing'),
      sample('Orchard IDE v2.4 releases local indexing'),
    ),
    'related',
  )
  assert.equal(compare(sample('Open source notes'), sample('Open source gardening')), 'different')
})

test('消息可信度与矛盾不能因为转载变成确证', async () => {
  assert.ok(existsSync('src/main/cluster.ts'), '缺少证据判定')
  const { conflict, speculative, independent } = await import('../src/main/cluster.ts')
  assert.equal(speculative('网传某厂商考虑推出新价格'), true)
  assert.equal(speculative('Rumor: product may ship sooner'), true)
  assert.equal(conflict(['星云发布更新', '官方否认已发布更新']), true)
  assert.equal(conflict(['升至 12 元', '升至 12 元']), false)
  const items = [
    { canonical: 'https://a.example.org/1', title: '测试稿件', excerpt: '相同的转载内容。'.repeat(12) },
    { canonical: 'https://b.test.com/2', title: '测试稿件', excerpt: '相同的转载内容。'.repeat(12) },
  ]
  assert.equal(independent(items), 1)
})
