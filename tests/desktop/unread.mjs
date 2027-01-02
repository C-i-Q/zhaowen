import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Library } from '../../src/main/library.ts'
import { parseRule } from '../../src/shared/interest.ts'
import { launch } from './reading.mjs'

const name = '海上风电与海洋工程运行维护技术更新及装备行业观察'

function seedUnread(dir) {
  const db = new Library(join(dir, 'news.sqlite'))
  try {
    const now = Date.now()
    db.updatePrefs({
      autoRefresh: false,
      autoTranslate: false,
      learning: false,
      images: false,
      onboarded: true,
    })
    db.putTopic({ ...parseRule('海上风电'), name, enabled: true })
    db.putTopic({ ...parseRule('机组检修'), enabled: true })
    db.ingest(
      'ithome',
      Array.from({ length: 163 }, (_, i) => ({
        externalId: String(i),
        title: `海上风电 ${i + 1} 号机组`,
        url: `https://example.org/unread/${i}`,
        excerpt: i === 161 ? '机组检修，试运行已完成。' : '第一个测试阶段已完成。',
        publishedAt: now - i * 60000,
      })),
      now,
    )
    const ids = db.stories({ limit: 200 }).map(s => s.id)
    assert.equal(ids.length, 163)
    for (const id of ids.slice(0, 80)) db.act(id, 'read', true, now - 2000)
    db.act(ids[0], 'save', true, now - 1000)
    return ids
  } finally {
    db.close()
  }
}

export async function runUnread(executablePath) {
  const dir = mkdtempSync(resolve('test-results', '朝闻 未读 '))
  let app
  try {
    const ids = seedUnread(dir)
    const launched = await launch(dir, executablePath)
    app = launched.app
    const { win, errors } = launched
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(780, 565))
    const main = win.getByRole('main')
    const button = name => win.getByRole('button', { name, exact: true })
    const toggle = button('只看未读')
    const card = id => main.locator(`[data-story="${id}"]:visible`)
    const cards = main.locator('[data-story]:visible')
    const reader = win.getByRole('dialog', { name: '阅读文章' })
    await card(ids[0]).waitFor()
    assert.equal(await toggle.count(), 1, '今日速览应能只看未读')
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
    await toggle.click()
    await card(ids[80]).waitFor()
    assert.equal(await card(ids[0]).count(), 0)
    await button(name).click()
    await card(ids[0]).waitFor()
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
    await toggle.click()
    await card(ids[80]).waitFor()
    assert.equal(await cards.count(), 80)
    assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    assert.ok(
      await main.evaluate(
        el =>
          el.querySelector('.topbar h1').getBoundingClientRect().bottom <
          el.querySelector('.topic-summary').getBoundingClientRect().top,
      ),
    )
    await win.screenshot({ path: resolve('test-results', 'unread-topic.png') })
    const current = card(ids[101])
    await current.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await current.focus()
    const y = await current.evaluate(el => el.getBoundingClientRect().top)
    await current.press('Enter')
    await reader.waitFor()
    await win.keyboard.press('Escape')
    await reader.waitFor({ state: 'detached' })
    assert.equal(await current.count(), 0)
    const next = card(ids[102])
    await win.waitForFunction(id => document.activeElement?.dataset.story === id, ids[102])
    assert.ok(Math.abs(y - (await next.evaluate(el => el.getBoundingClientRect().top))) < 3)
    await button('加载更多').click()
    await card(ids[162]).waitFor()
    assert.deepEqual(
      await cards.evaluateAll(els => els.map(el => el.dataset.story)),
      ids.slice(80).filter(id => id !== ids[101]),
    )
    await win.keyboard.press('Control+k')
    await win.getByRole('searchbox').fill('机组检修')
    await cards.filter({ hasText: '机组检修' }).click()
    await reader.waitFor()
    await win.keyboard.press('Escape')
    await reader.waitFor({ state: 'detached' })
    await win.keyboard.press('Escape')
    await toggle.waitFor()
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
    assert.equal(await card(ids[161]).count(), 0)
    await button('机组检修').click()
    await card(ids[161]).waitFor()
    await toggle.click()
    await main.getByRole('heading', { name: '暂无未读资讯' }).waitFor()
    await button('查看全部').click()
    await card(ids[161]).waitFor()
    await button('我的收藏').click()
    await card(ids[0]).waitFor()
    assert.equal(await toggle.count(), 0)
    assert.deepEqual(errors, [])
    console.log('未读：先筛后分页、键盘续读、跨搜索更新、空列表回看和窄窗长标题均已核对。')
  } finally {
    await app?.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}

if (import.meta.main) await runUnread(process.argv[2])
