import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { Library } from '../../src/main/library.ts'
import { parseRule } from '../../src/shared/interest.ts'
import { launch } from './reading.mjs'

function seedSearch(dir) {
  const db = new Library(join(dir, 'news.sqlite'))
  try {
    const now = Date.now()
    db.updatePrefs({
      autoRefresh: false,
      onboarded: true,
      images: false,
      autoTranslate: false,
      learning: false,
    })
    db.putTopic({ ...parseRule('海上风电'), enabled: true })
    db.ingest(
      'ithome',
      Array.from({ length: 115 }, (_, i) => ({
        externalId: String(i),
        url: `https://example.org/search/${i}`,
        title: `海上风电第 ${i + 1} 期`,
        excerpt: i === 0 ? '海港风机吊装。' : i === 1 ? '北岸运维。' : '隔离测试摘录。',
        publishedAt: now - i * 60000,
      })),
      now,
    )
    const ids = db.stories({ mode: 'search' }).map(s => s.id)
    assert.equal(ids.length, 115)
    db.act(ids[6], 'read', true, now - 2000)
    db.act(ids[7], 'read', true, now - 1000)
    return ids
  } finally {
    db.close()
  }
}

export async function runSearchReturn(executablePath) {
  const dir = mkdtempSync(resolve('test-results', '朝闻 搜索返回 '))
  let app
  try {
    const ids = seedSearch(dir)
    const launched = await launch(dir, executablePath)
    app = launched.app
    const { win, errors } = launched
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(880, 620))
    const nav = name => win.getByRole('button', { name, exact: true })
    const main = win.getByRole('main')
    const cards = main.locator('[data-story]:visible')
    const search = win.getByRole('searchbox')
    const scroll = () => main.evaluate(el => el.scrollTop)
    const checkReturn = async (card, byButton) => {
      await card.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await card.focus()
      const id = await card.getAttribute('data-story')
      const y = await scroll()
      assert.ok(y > 0)
      await win.keyboard.press('Control+k')
      await search.fill('海港风机')
      await win.waitForFunction(
        () =>
          document.querySelectorAll('main [data-story] h3').length > 0 &&
          [...document.querySelectorAll('main [data-story]')].filter(el => el.checkVisibility()).length === 1,
      )
      assert.equal(await cards.first().getAttribute('data-story'), ids[0])
      // Check after the input event but before the debounced database lookup. Never
      // click or record an old result under an already updated query.
      const stale = await search.evaluate(async el => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(el, '北岸运维')
        el.dispatchEvent(new Event('input', { bubbles: true }))
        await Promise.resolve()
        return [...document.querySelectorAll('main [data-story]')].some(
          btn => btn.checkVisibility() && btn.textContent.includes('海港风机'),
        )
      })
      await cards.filter({ hasText: '北岸运维' }).waitFor()
      assert.equal(await cards.count(), 1)
      if (byButton) await nav('关闭搜索').click()
      else await win.keyboard.press('Escape')
      await search.waitFor({ state: 'detached' })
      await main.locator('[data-story]:visible').first().waitFor()
      const actual = await main.evaluate(
        (el, id) => ({
          sameFocus: document.activeElement?.dataset.story === id,
          present: !!el.querySelector(`[data-story="${id}"]`),
          scrollTop: el.scrollTop,
        }),
        id,
      )
      assert.deepEqual(
        {
          stale,
          sameFocus: actual.sameFocus,
          present: actual.present,
          atPosition: Math.abs(y - actual.scrollTop) < 3,
        },
        { stale: false, sameFocus: true, present: true, atPosition: true },
        '换词隐藏旧稿，关闭搜索后恢复展开、分页、焦点和滚动位置',
      )
    }
    await nav('海上风电').click()
    await nav('加载更多').click()
    const secondPage = main.locator(`[data-story="${ids[91]}"]`)
    await secondPage.waitFor()
    await checkReturn(secondPage, false)
    assert.equal(await cards.count(), 115)
    await nav('今日速览').click()
    await main.getByRole('button', { name: /还有 \d+ 条动态/ }).click()
    await nav('继续阅读').click()
    await checkReturn(main.locator('.more-section [data-story]').nth(34), true)
    await nav('阅读历史').click()
    const reread = main.locator(`[data-story="${ids[6]}"]`)
    await reread.waitFor()
    assert.equal(await cards.first().getAttribute('data-story'), ids[7])
    await reread.click()
    const article = win.getByRole('dialog', { name: '阅读文章' })
    await article.waitFor()
    await win.keyboard.press('Escape')
    await article.waitFor({ state: 'detached' })
    assert.deepEqual(await cards.evaluateAll(els => els.map(el => el.dataset.story)), [ids[6], ids[7]])
    assert.deepEqual(errors, [])
    console.log('搜索返回：换词、Esc 与关闭按钮、主题第二页、首页展开、原滚动位置及历史重读均已核对。')
  } finally {
    await app?.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}
if (import.meta.main) await runSearchReturn(process.argv[2])
