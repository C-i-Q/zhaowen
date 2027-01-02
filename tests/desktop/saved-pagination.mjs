import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Library } from '../../src/main/library.ts'
import { launch } from './reading.mjs'

const parentTitle = '星云书架 3.2 正式发布，新增离线阅读'
const followUpTitle = '星云书架 3.3 正式发布，新增离线阅读'
const fillerTitle = number => `收藏分页夹具 ${number} 号`

function seedSaved(profile, count) {
  const db = new Library(join(profile, 'news.sqlite'))
  try {
    db.updatePrefs({
      onboarded: true,
      autoRefresh: false,
      autoTranslate: false,
      images: false,
      learning: false,
    })
    const now = Date.now() - 10_000
    const item = (externalId, title, publishedAt) => ({
      externalId,
      title,
      publishedAt,
      excerpt: '仅用于隔离窗口的收藏分页验证。',
      url: `https://example.org/saved-pagination/${externalId}`,
    })
    const [parent] = db.ingest('ithome', [item('parent', parentTitle, now)], now).newIds
    db.act(parent, 'track', true, now + 1000)
    const [followUp] = db.ingest('chinanews', [item('follow-up', followUpTitle, now + 2000)], now + 2000).newIds
    assert.equal(db.story(parent).progress.at(-1)?.storyId, followUp, 'A 应可从后续进展打开 B')
    const filler = db.ingest(
      'ithome',
      Array.from({ length: count - 2 }, (_, index) =>
        item(`card-${index + 1}`, fillerTitle(index + 1), now - (count - index) * 60_000),
      ),
      now,
    ).newIds
    const ids = [parent, followUp, ...filler]
    assert.equal(new Set(ids).size, count, '每篇收藏夹具应为独立事件')
    ids.forEach((id, index) => db.act(id, 'save', true, now + 3000 - index))
    return ids
  } finally {
    db.close()
  }
}

async function cancelFromFollowUp({ win, ids, cards, card, more }) {
  const [parent, followUp] = ids
  const last = ids.at(-1)
  const reader = title =>
    win.getByRole('dialog', { name: '阅读文章', exact: true }).filter({
      has: win.getByRole('heading', { name: title, exact: true }),
    })
  const parentReader = reader(parentTitle)
  const followUpReader = reader(followUpTitle)

  await card(parent).click()
  await parentReader.getByRole('button', { name: followUpTitle }).click()
  await followUpReader.getByRole('button', { name: '取消收藏', exact: true }).click()
  await followUpReader.getByRole('button', { name: '收藏', exact: true }).waitFor()

  await win.keyboard.press('Escape')
  await followUpReader.waitFor({ state: 'hidden' })
  await parentReader.waitFor()
  await win.keyboard.press('Escape')
  await parentReader.waitFor({ state: 'hidden' })
  const followUpVisibleOnReturn = await card(followUp).isVisible()

  if (await more.isVisible()) {
    await more.click()
    await more.waitFor({ state: 'hidden' })
  }
  const shown = await cards.evaluateAll(elements => elements.map(element => element.dataset.story))
  assert.deepEqual(
    {
      followUpVisibleOnReturn,
      followUpStillListed: shown.includes(followUp),
      lastStoryListed: shown.includes(last),
      duplicateCount: shown.length - new Set(shown).size,
    },
    { followUpVisibleOnReturn: false, followUpStillListed: false, lastStoryListed: true, duplicateCount: 0 },
    '从后续文章取消收藏并两层返回后，B 应消失，继续加载应能读到最后一篇且不重复',
  )
  assert.deepEqual(new Set(shown), new Set(ids.filter(id => id !== followUp)))
  await card(last).click()
  await reader(fillerTitle(ids.length - 2)).waitFor()
}

async function cancelFromSecondPage({ ids, cards, card, more }) {
  const [removed, remaining] = ids.slice(-2)
  await more.click()
  await card(removed).waitFor()
  await card(remaining).waitFor()
  await card(removed).locator('..').getByRole('button', { name: '取消收藏', exact: true }).click()
  await card(removed).waitFor({ state: 'detached' })

  const shown = await cards.evaluateAll(elements => elements.map(element => element.dataset.story))
  assert.deepEqual(
    { remainingSecondPageStoryListed: shown.includes(remaining), count: shown.length },
    { remainingSecondPageStoryListed: true, count: 81 },
    '在第二页取消收藏时，应保留同页的另一篇，无需再次加载',
  )
  assert.deepEqual(new Set(shown), new Set(ids.filter(id => id !== removed)))
}

async function runCase(executablePath, count, verify) {
  const profile = mkdtempSync(resolve('test-results', '朝闻 收藏分页回归 '))
  let app
  try {
    const ids = seedSaved(profile, count)
    const launched = await launch(profile, executablePath)
    app = launched.app
    const { win, errors } = launched
    await app.context().setOffline(true)
    await win.evaluate(() => window.zhaowen.online(false))

    await win.getByRole('button', { name: '我的收藏', exact: true }).click()
    const main = win.getByRole('main')
    const cards = main.locator('[data-story]')
    const card = id => main.locator(`[data-story="${id}"]`)
    const more = main.getByRole('button', { name: '加载更多', exact: true })
    await more.waitFor()
    assert.equal(await cards.count(), 80, '夹具应先显示一页，末尾收藏留待加载')
    assert.equal(await card(ids.at(-1)).count(), 0)
    await verify({ win, ids, cards, card, more })
    assert.deepEqual(errors, [])
  } finally {
    try {
      await app?.close()
    } finally {
      rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
    }
  }
}

export async function runSavedPagination(executablePath) {
  const failures = []
  for (const [count, verify] of [
    [81, cancelFromFollowUp],
    [82, cancelFromSecondPage],
  ]) {
    try {
      await runCase(executablePath, count, verify)
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length) throw new AggregateError(failures, '收藏分页窗口回归失败')
}

if (import.meta.main) await runSavedPagination(process.argv[2])
