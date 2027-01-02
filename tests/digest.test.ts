import { test } from 'node:test'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import type { Story } from '../src/shared/types.ts'

const now = Date.parse('2026-12-01T09:05:00+08:00')
function event(i: number, score: number): Story {
  return {
    id: String(i),
    title: `设计文档测试 ${i}`,
    excerpt: '来源提供的一句摘要。以下是附加说明。',
    time: now - i * 3600_000,
    updatedAt: now,
    revision: 1,
    score,
    origins: [
      {
        title: `原题 ${i}`,
        id: `r${i}`,
        url: 'https://example.org/',
        sourceId: 'x',
        sourceName: '测试源',
        kind: 'B',
        canonical: 'https://example.org/',
        excerpt: '来源提供的一句摘要。以下是附加说明。',
        publishedAt: now - i * 3600_000,
        discoveredAt: now,
        externalId: `${i}`,
      },
    ],
    topicIds: [],
    reasons: [],
    excluded: false,
    uncertain: false,
    conflicting: false,
    progress: [],
  }
}
test('分层保留全部用户可见消息，低分和传闻不进精选，排除与跳过不出现在首页', async () => {
  assert.ok(existsSync('src/shared/edition.ts'), '缺少分层和简报生成')
  const { edition } = await import('../src/shared/edition.ts')
  const stories = Array.from({ length: 42 }, (_, i) => event(i, 92))
  stories[0].uncertain = true
  stories[2].excluded = true
  stories[3].dismissedAt = now
  const group = edition(stories, now)
  assert.equal(group.featured.length, 5)
  assert.equal(group.quick.length, 15)
  assert.equal(group.more.length, 20)
  assert.ok(!group.featured.find(s => s.id === '0'))
  assert.equal(edition([event(0, 0)], now).featured.length, 0)
  assert.deepEqual(edition([], now), { featured: [], quick: [], more: [] })
})
test('简报只保存窗口内的事实与可跳转的原文 ID，不将八天前的文章作为本日更新', async () => {
  assert.ok(existsSync('src/shared/edition.ts'), '尚无简报生成')
  const { buildBrief } = await import('../src/shared/edition.ts')
  const brief = buildBrief([event(0, 80), event(3, 75), event(8 * 24, 90)], now, 'morning', now - 86400000)
  assert.ok(brief)
  assert.deepEqual(
    brief.entries.map(x => x.id),
    ['0', '3'],
  )
  assert.deepEqual(brief.entries[0].originIds, ['r0'])
  assert.equal(brief.entries[0].summary, '来源提供的一句摘要。')
  assert.equal(brief.model, undefined)
  assert.equal(buildBrief([], now, 'morning', now - 86400000), undefined)
})

test('中文阅读优先兼顾来源多样性，拒绝将导航页文字放到重点或短讯', async () => {
  const { edition } = await import('../src/shared/edition.ts')
  const navigation = event(0, 60)
  navigation.excerpt = navigation.origins[0].excerpt =
    'APOD Science APOD Today’s APOD Archive Submissions Search APOD Calendar RSS Education About Discuss APOD Astronomy Picture of the Day'
  navigation.origins[0].language = 'en'
  const cn = event(2, 55),
    cn2 = event(3, 54),
    en = event(1, 57),
    last = event(4, 53)
  for (const s of [cn, cn2, last]) s.origins[0].language = 'zh-CN'
  last.origins[0].sourceId = 'different'
  en.origins[0].language = 'en'
  en.origins[0].sourceId = 'foreign'
  en.title = 'A genuine foreign title with useful details'
  const { featured, quick, more } = edition([navigation, cn, cn2, en, last], now)
  assert.equal(featured[0]?.id, cn.id)
  assert.notEqual(featured[1]?.origins[0].sourceId, cn.origins[0].sourceId)
  assert.ok(![...featured, ...quick].some(s => s.id === navigation.id))
  assert.ok(more.some(s => s.id === navigation.id))
})

test('本地速览清理电头与冗余引导，不把 Dec. 和人名首字母当作完整句', async () => {
  const edition = await import('../src/shared/edition.ts')
  assert.ok('shortExcerpt' in edition, '没有可复用速览摘录')
  assert.equal(
    edition.shortExcerpt('中新网广州1月1日电 (记者 测试)这是一条具有足够信息量的测试句子。其余内容。'),
    '这是一条具有足够信息量的测试句子。',
  )
  assert.equal(
    edition.shortExcerpt('IT之家 1 月 2 日消息，系统公开了详细的修订说明。附录。'),
    '系统公开了详细的修订说明。',
  )
  assert.equal(
    edition.sentence('On Dec. 30 the U.S. agency announced revised terms. More details follow.'),
    'On Dec. 30 the U.S. agency announced revised terms.',
  )
  assert.equal(
    edition.sentence('A. B. Smith spoke about the 2.5 percent increase. Other news.'),
    'A. B. Smith spoke about the 2.5 percent increase.',
  )
})

test('本地标题和首句相同则用第二句补充信息；仅有标题时不重复，保留数字差异', async () => {
  const { buildBrief } = await import('../src/shared/edition.ts')
  const story = event(0, 83)
  story.title = story.origins[0].title = '观测站新增 12 台望远镜'
  const summary = (excerpt: string) => {
    story.excerpt = story.origins[0].excerpt = excerpt
    return buildBrief([story], now, 'morning', now - 86400_000)!.entries[0].summary
  }
  assert.equal(
    summary('新华社快讯：观测站新增12台望远镜。首批设备已完成调试。说明三。'),
    '首批设备已完成调试。',
  )
  assert.equal(summary('IT之家 1 月 2 日消息，观测站新增 12 台望远镜！'), '')
  assert.equal(summary('观测站新增 13 台望远镜。后续还有说明。'), '观测站新增 13 台望远镜。')
  assert.equal(summary('点击查看原文>'), '')
})

test('上次访问后发现的历史资料不能被计入最新发布，首页简报导语选有出处的中文标题', async () => {
  const e = await import('../src/shared/edition.ts')
  assert.ok('briefHeadline' in e, '简报导语未按语言和语义完整度选择')
  const brief = e.buildBrief([event(0, 80), event(3, 75)], now, 'morning', now - 86400000)!
  brief.entries[0].title = 'A very long English news headline to avoid cutting off in the middle'
  brief.entries[1].title = '实验室公布春季观测时间表'
  assert.equal(e.briefHeadline(brief), '实验室公布春季观测时间表')
  brief.model = 'test'
  brief.lead = '有引用依据的导语。'
  assert.equal(e.briefHeadline(brief), '有引用依据的导语。')
})
