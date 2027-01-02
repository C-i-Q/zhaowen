import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Library } from '../../src/main/library.ts'
import { launch } from './reading.mjs'

function seedTracked(profile) {
  const db = new Library(join(profile, 'news.sqlite'))
  try {
    db.updatePrefs({
      onboarded: true,
      autoRefresh: false,
      autoTranslate: false,
      images: false,
      learning: false,
    })
    const now = Date.now()
    const titles = [
      ...Array.from({ length: 83 }, (_, index) => `追踪分页夹具 ${index + 1} 号`),
      '潮汐电站离线调度复核',
    ]
    const events = titles.map((title, index) => {
      const externalId = `tracked-search-${index + 1}`
      // 追踪列表按事件的抓取更新时间排序，每次只入库一篇以避免时间并列。
      const updatedAt = now - (index + 1) * 60_000
      const publishedAt = now - (index === 83 ? 2 : 1) * 86_400_000
      const { newIds } = db.ingest(
        'ithome',
        [
          {
            externalId,
            title,
            publishedAt,
            excerpt: '隔离追踪分页测试。',
            url: `https://example.org/${externalId}`,
          },
        ],
        updatedAt,
      )
      assert.equal(newIds.length, 1, `${title}应是独立事件`)
      return { id: newIds[0], title }
    })
    for (const { id } of events.slice(0, 83)) db.act(id, 'track', true, now)
    return events
  } finally {
    db.close()
  }
}

export async function runTrackedSearch(executablePath) {
  const profile = mkdtempSync(resolve('test-results', '朝闻 搜索追踪分页 '))
  let app
  try {
    const events = seedTracked(profile)
    const oldest = events.at(-1)
    const launched = await launch(profile, executablePath)
    app = launched.app
    const { win, errors } = launched
    await app.context().setOffline(true)
    await win.evaluate(() => window.zhaowen.online(false))

    const main = win.getByRole('main')
    const more = main.getByRole('button', { name: '加载更多', exact: true })
    const search = main.getByRole('searchbox')
    const reader = win.getByRole('dialog', { name: '阅读文章', exact: true })
    const shownIds = () =>
      main.locator('[data-story]:visible').evaluateAll(cards => cards.map(card => card.dataset.story))

    await win.getByRole('button', { name: '持续追踪', exact: true }).click()
    await more.waitFor()
    assert.deepEqual(
      await shownIds(),
      events.slice(0, 80).map(({ id }) => id),
      '持续追踪应按抓取时间显示首批 80 条',
    )

    await win.keyboard.press('Control+k')
    await search.fill(oldest.title)
    await main.locator(`[data-story="${oldest.id}"]:visible`).click()
    await reader.getByRole('heading', { name: oldest.title, exact: true }).waitFor()
    await reader.getByRole('button', { name: '追踪', exact: true }).click()
    await reader.getByRole('button', { name: '已追踪', exact: true }).waitFor()

    await win.keyboard.press('Escape')
    await reader.waitFor({ state: 'detached' })
    await search.waitFor()
    await win.keyboard.press('Escape')
    await search.waitFor({ state: 'detached' })
    await main.getByRole('heading', { name: '持续追踪', exact: true }).waitFor()
    await more.click()
    await more.waitFor({ state: 'hidden' })

    const shown = await shownIds()
    const unique = new Set(shown)
    assert.deepEqual(
      {
        count: shown.length,
        missing: events.filter(({ id }) => !unique.has(id)).map(({ title }) => title),
        duplicateCount: shown.length - unique.size,
      },
      { count: 84, missing: [], duplicateCount: 0 },
      '从搜索追踪更早的稿件并返回后，加载更多应覆盖全部 84 条（包括原第 81 条），不重不漏',
    )
    assert.deepEqual(errors, [])
  } finally {
    try {
      await app?.close()
    } finally {
      rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
    }
  }
}

if (import.meta.main) await runTrackedSearch(process.argv[2])
