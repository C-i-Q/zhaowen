import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Library } from '../../src/main/library.ts'
import { Discussions } from '../../src/main/discussion.ts'
import { buildBrief } from '../../src/shared/edition.ts'
import { launch } from './reading.mjs'

const topic = {
  name: '海上风电',
  prompt: '关注海上风电的项目进展和实地经验',
  include: ['海上风电', 'offshore wind'],
  exclude: [],
  eventTypes: [],
  regions: [],
  languages: [],
  sourceIds: [],
  intervalMinutes: 60,
  enabled: true,
}
const fixtureTime = Date.UTC(2026, 11, 31, 12)
const xPost = {
  externalId: '123',
  title: 'Offshore wind: field notes from a floating turbine inspection',
  url: 'https://x.com/sample/status/123456',
  excerpt: '',
  publishedAt: fixtureTime - 60_000,
}
const media = {
  externalId: 'wind-grid',
  title: '海上风电新项目完成并网测试',
  url: 'https://example.org/grid-test',
  excerpt: '首批机组通过并网测试。',
  publishedAt: fixtureTime - 120_000,
}
const mergedMedia = {
  externalId: 'sea-trial',
  title: '澄湾试点完成首轮海试',
  url: 'https://example.org/sea-trial',
  excerpt: '项目组公布了首轮海试结果。',
  publishedAt: fixtureTime - 180_000,
}
const mergedPost = {
  ...mergedMedia,
  externalId: '42',
  title: 'Offshore wind: discussion of the Chengwan sea trial',
  excerpt: '',
}
const domesticPost = {
  externalId: '987',
  title: '海上风电运维仪表盘：开源插件试用记录',
  url: 'https://www.v2ex.com/t/987',
  excerpt: '讨论值班时如何显示机组数据。',
  publishedAt: fixtureTime - 240_000,
}
const unrelatedPost = {
  externalId: '321',
  title: 'Board game club shares tournament results',
  url: 'https://x.com/sample/status/654321',
  excerpt: 'The tournament ran over the weekend.',
  publishedAt: fixtureTime,
}

async function seedMixedTopic(db) {
  assert.equal(db.ingest('chinanews', [media], fixtureTime).added, 1)
  assert.equal(db.ingest('v2ex', [domesticPost], fixtureTime).added, 1)
  assert.equal(db.ingest('x', [unrelatedPost], fixtureTime).added, 1)
  const {
    newIds: [xId],
  } = db.ingest('x', [xPost], fixtureTime)
  assert.ok(xId, 'X 原帖应独立入库')
  const lead = db.ingest('chinanews', [mergedMedia], fixtureTime)
  const secondary = db.ingest('hacker-news', [mergedPost], fixtureTime)
  assert.equal(lead.added, 1)
  assert.equal(secondary.added, 0)
  assert.deepEqual(secondary.changed, lead.newIds, '媒体与 HN 投稿须合并成同一事件')

  const responses = new Map([
    [
      `https://publish.x.com/oembed?url=${encodeURIComponent(xPost.url)}&omit_script=true`,
      {
        url: xPost.url,
        author_name: 'Example',
        html: '<blockquote class="twitter-tweet"><p>Cached original post.</p></blockquote>',
      },
    ],
    [
      'https://hn.algolia.com/api/v1/items/123',
      {
        id: 123,
        type: 'story',
        url: xPost.url,
        children: Array.from({ length: 6 }, (_, i) => ({
          id: i + 200,
          type: 'comment',
          author: `reader${i}`,
          parent_id: 123,
          text: `<p>测试回复 ${i}</p><script>bad()</script>`,
          created_at_i: 1700000000 + i,
        })),
      },
    ],
  ])
  const service = new Discussions(db, async url => {
    assert.ok(responses.has(url), `测试没有为此讨论地址提供夹具：${url}`)
    const body = JSON.stringify(responses.get(url))
    return { status: 200, headers: {}, url, bytes: Buffer.from(body), text: () => body }
  })
  const cache = await service.read(db.story(xId).origins[0].id, true)
  assert.equal(cache.comments.length, 6, 'X 的分享站回复应写入缓存')
  assert.ok(cache.post, 'X 原帖正文应写入缓存')
}

async function mixedTopic(executablePath) {
  await withTopicWindow(executablePath, seedMixedTopic, async (win, main, app) => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(800, 600))
    const cards = main.locator('[data-story]')
    const card = title => cards.filter({ has: win.getByRole('heading', { name: title, exact: true }) })
    await card(media.title).waitFor()
    assert.deepEqual(
      await cards.getByRole('heading').allTextContents(),
      [xPost.title, media.title, mergedMedia.title, domesticPost.title],
      '同一关注领域须按时间混排国内外帖子、新闻和仅次出处命中的合并事件，并剔除更晚的无关帖',
    )
    const target = card(xPost.title)
    const xId = await target.getAttribute('data-story')
    await target.focus()
    await target.press('Enter')
    const reader = win.getByRole('dialog', { name: '阅读文章' })
    await reader.getByText('Cached original post.', { exact: true }).waitFor()
    await reader.getByText('测试回复 0', { exact: true }).waitFor()
    await reader.getByText(/来自 Hacker News/).waitFor()
    await reader.getByText(/离线.*已保存/).waitFor()
    assert.equal(await reader.getByText('测试回复 5', { exact: true }).count(), 0)
    await reader.getByRole('button', { name: /展开其余.*条评论/ }).click()
    await reader.getByText('测试回复 5', { exact: true }).waitFor()
    assert.equal(await reader.getByText('bad()').count(), 0)
    assert.ok(await reader.locator('.reading-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await win.screenshot({ path: resolve('test-results', 'community-reader.png') })
    await win.keyboard.press('Escape')
    await reader.waitFor({ state: 'hidden' })
    await win.waitForFunction(id => document.activeElement?.getAttribute('data-story') === id, xId)
    assert.ok(await main.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await win.screenshot({ path: resolve('test-results', 'community-list.png') })

    const merged = card(mergedMedia.title)
    const showsHN = await merged
      .getByText(/Hacker News/)
      .first()
      .isVisible()
    const showsPostTitle = (await merged.innerText()).includes(mergedPost.title)
    await merged.click()
    await reader.getByRole('heading', { name: mergedMedia.title, exact: true }).waitFor()
    const sources = reader.locator('.sources-read')
    await sources.getByRole('heading', { name: '原文与出处', exact: true }).waitFor()
    assert.deepEqual(
      (await sources.locator('.origin-title').allTextContents()).sort(),
      [mergedMedia.title, mergedPost.title].sort(),
      '仅次出处命中的事件在阅读层仍须保留两篇原文',
    )
    await win.keyboard.press('Escape')
    await reader.waitFor({ state: 'hidden' })

    const nav = win.getByRole('navigation', { name: '阅读导航', exact: true })
    assert.deepEqual(
      {
        独立社区入口: await nav.getByRole('button', { name: '社区', exact: true }).count(),
        X社区帖标识: await target.getByText('社区帖', { exact: true }).isVisible(),
        国内社区帖标识: await card(domesticPost.title).getByText('社区帖', { exact: true }).isVisible(),
        合并卡片次出处可见: showsHN,
        合并帖原题可见: showsPostTitle,
      },
      {
        独立社区入口: 0,
        X社区帖标识: true,
        国内社区帖标识: true,
        合并卡片次出处可见: true,
        合并帖原题可见: true,
      },
    )
  })
  console.log('关注领域：帖子和新闻按时间混排，保留合并来源；窄窗离线可读 X 原帖和评论，返回后恢复焦点。')
}

async function currentTopic(executablePath) {
  await withTopicWindow(
    executablePath,
    db => {
      db.putTopic({ ...topic, name: '开源插件', include: ['开源插件'] })
      db.ingest('v2ex', [domesticPost], fixtureTime)
    },
    async (win, main) => {
      await win.getByRole('navigation', { name: '关注领域' }).getByRole('button', { name: '开源插件' }).click()
      await main.getByRole('heading', { name: '开源插件', level: 1 }).waitFor()
      await main.getByRole('heading', { name: domesticPost.title }).click()
      const reader = win.getByRole('dialog', { name: '阅读文章' })
      assert.equal(await reader.locator('.modal-name').innerText(), '开源插件', '多领域帖子应保留当前栏目名')
    },
  )
}

async function withTopicWindow(executablePath, seed, verify) {
  const profile = mkdtempSync(resolve('test-results', '朝闻 主题社区回归 '))
  let app
  try {
    const db = new Library(join(profile, 'news.sqlite'))
    try {
      db.updatePrefs({ autoRefresh: false, autoTranslate: false, onboarded: true, images: false })
      db.putTopic(topic)
      await seed(db)
    } finally {
      db.close()
    }
    const launched = await launch(profile, executablePath)
    app = launched.app
    const { win, errors } = launched
    await app.context().setOffline(true)
    await win.evaluate(() => window.zhaowen.online(false))
    await win
      .getByRole('navigation', { name: '关注领域', exact: true })
      .getByRole('button', { name: topic.name, exact: true })
      .click()
    const main = win.getByRole('main')
    await main.getByRole('heading', { level: 1, name: topic.name, exact: true }).waitFor()
    await verify(win, main, app)
    assert.deepEqual(errors, [])
  } finally {
    await app?.close()
    rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}

const paginationTitle = number => `海上风电模拟稿 · 第 ${number} 条`

async function topicPagination(executablePath) {
  await withTopicWindow(
    executablePath,
    db => {
      const result = db.ingest(
        'sspai',
        Array.from({ length: 82 }, (_, i) => ({
          externalId: `pagination-${i + 1}`,
          title: paginationTitle(i + 1),
          url: `https://example.org/sspai/${i + 1}`,
          excerpt: '',
          publishedAt: fixtureTime - i * 86400_000,
        })),
        fixtureTime,
      )
      assert.equal(result.added, 82, '模拟稿必须分别入库')
    },
    async (win, main) => {
      const more = main.getByRole('button', { name: '加载更多', exact: true })
      await more.waitFor()
      const cards = main.locator('[data-story]')
      assert.equal(await cards.count(), 80)
      const target = cards.filter({ has: win.getByRole('heading', { name: paginationTitle(70), exact: true }) })
      const targetId = await target.getAttribute('data-story')
      await target.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await target.focus()
      const beforeY = await main.evaluate(el => el.scrollTop)
      assert.ok(beforeY > 0, '打开第 70 条前必须已向下滚动')
      const reader = win.getByRole('dialog', { name: '阅读文章' })
      await target.press('Enter')
      await reader.getByRole('heading', { name: paginationTitle(70), exact: true }).waitFor()
      await win.keyboard.press('Escape')
      await reader.waitFor({ state: 'hidden' })
      await win.waitForFunction(id => document.activeElement?.getAttribute('data-story') === id, targetId)
      const afterY = await main.evaluate(el => el.scrollTop)
      assert.ok(afterY > 0 && Math.abs(beforeY - afterY) < 3, `主题列表返回滚动偏差：${beforeY} → ${afterY}`)

      await target.press('Enter')
      await reader.getByRole('button', { name: '不感兴趣', exact: true }).click()
      await reader.getByRole('button', { name: '撤销不感兴趣', exact: true }).waitFor()
      await win.keyboard.press('Escape')
      await reader.waitFor({ state: 'hidden' })
      await target.waitFor({ state: 'hidden' })
      await more.click()
      await more.waitFor({ state: 'hidden' })
      const lastTitles = [paginationTitle(81), paginationTitle(82)]
      assert.deepEqual(
        (await cards.getByRole('heading').allTextContents()).slice(-2),
        lastTitles,
        '隐藏第 70 条后翻页漏帖',
      )
      for (const title of lastTitles) {
        await cards.getByRole('heading', { name: title, exact: true }).click()
        await reader.getByRole('heading', { name: title, exact: true }).waitFor()
        await win.keyboard.press('Escape')
        await reader.waitFor({ state: 'hidden' })
      }
    },
  )
}

async function homeBriefPagination(executablePath) {
  const profile = mkdtempSync(resolve('test-results', '朝闻 简报隐藏回归 '))
  let app
  try {
    const db = new Library(join(profile, 'news.sqlite'))
    try {
      const now = Date.now()
      db.updatePrefs({
        autoRefresh: false,
        autoTranslate: false,
        onboarded: true,
        images: false,
        learning: false,
      })
      db.putTopic(topic)
      const post = db.ingest('v2ex', [{ ...domesticPost, publishedAt: now - 60_000 }], now)
      assert.equal(post.added, 1)
      const older = db.ingest(
        'chinanews',
        Array.from({ length: 301 }, (_, i) => ({
          externalId: `home-pagination-${i + 1}`,
          title: paginationTitle(i + 1),
          url: `https://example.org/home-pagination/${i + 1}`,
          excerpt: '',
          publishedAt: now - (8 + i) * 86400_000,
        })),
        now,
      )
      assert.equal(older.added, 301)
      const issue = buildBrief(db.stories({}, now), now, 'morning', now - 86400_000)
      assert.ok(issue, '相关社区帖应进入今天的简报')
      assert.deepEqual(
        issue.entries.map(entry => entry.id),
        post.newIds,
      )
      db.saveBrief(issue)
    } finally {
      db.close()
    }

    const launched = await launch(profile, executablePath)
    app = launched.app
    const { win, errors } = launched
    await app.context().setOffline(true)
    await win.evaluate(() => window.zhaowen.online(false))

    const main = win.getByRole('main')
    const cards = main.locator('[data-story]')
    const target = cards.getByRole('heading', { name: domesticPost.title, exact: true })
    const brief = win.getByRole('dialog', { name: '每日简报' })
    const reader = win.getByRole('dialog', { name: '阅读文章' })
    const dismiss = reader.getByRole('button', { name: '不感兴趣', exact: true })
    const undo = reader.getByRole('button', { name: '撤销不感兴趣', exact: true })
    const openFromBrief = async () => {
      await main.getByRole('button', { name: '阅读简报', exact: true }).click()
      await brief.getByRole('button', { name: domesticPost.title }).click()
      await reader.getByRole('heading', { name: domesticPost.title, exact: true }).waitFor()
    }
    const returnHome = async () => {
      await win.keyboard.press('Escape')
      await reader.waitFor({ state: 'hidden' })
      await brief.waitFor()
      await win.keyboard.press('Escape')
      await brief.waitFor({ state: 'hidden' })
    }

    await target.waitFor()
    await main.getByRole('button', { name: '还有 299 条动态', exact: true }).waitFor()
    await openFromBrief()
    await dismiss.click()
    await undo.click()
    await dismiss.waitFor()
    await returnHome()
    await target.waitFor()

    await openFromBrief()
    await dismiss.click()
    await undo.waitFor()
    await returnHome()

    await main.getByRole('button', { name: /^还有 \d+ 条动态$/ }).click()
    const more = main.getByRole('button', { name: '继续阅读', exact: true })
    // Reveal the locally loaded cards before requesting the next 300-story page.
    for (let shown = 25; shown < 299; shown += 25) await more.click()
    const targetStillOnHome = await target.isVisible()
    const boundary = number => cards.getByRole('heading', { name: paginationTitle(number), exact: true })
    await boundary(299).waitFor()
    assert.equal(await boundary(301).count(), 0, '第 301 篇旧稿应留待下一页')
    await more.click()
    await more.waitFor({ state: 'hidden' })
    assert.deepEqual(
      {
        hiddenPostVisibleOnReturn: targetStillOnHome,
        hiddenPostVisibleAfterPaging: await target.isVisible(),
        firstOlderPageBoundaryVisible: await boundary(300).isVisible(),
        lastOlderStoryVisible: await boundary(301).isVisible(),
      },
      {
        hiddenPostVisibleOnReturn: false,
        hiddenPostVisibleAfterPaging: false,
        firstOlderPageBoundaryVisible: true,
        lastOlderStoryVisible: true,
      },
      '从简报隐藏社区帖后，今日速览应移除该帖且继续阅读不漏掉第 300 篇旧稿',
    )
    assert.equal(await cards.count(), 301)
    assert.deepEqual(errors, [])
  } finally {
    await app?.close()
    rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}

export async function runCommunity(executablePath) {
  const failures = []
  for (const test of [mixedTopic, topicPagination, currentTopic, homeBriefPagination]) {
    try {
      await test(executablePath)
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length) throw new AggregateError(failures, '关注领域社区帖窗口验收失败')
  console.log('关注领域：长列表返回原位，隐藏第 70 条后仍可翻页阅读第 81、82 条。')
  console.log('多主题帖子沿用当前栏目；简报内撤销隐藏和确认隐藏均已核对，首页续读未跳过第 300 篇旧稿。')
}

if (import.meta.main) await runCommunity(process.argv[2])
