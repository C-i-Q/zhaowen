import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { Discussions } from '../../src/main/discussion.ts'
import { Library } from '../../src/main/library.ts'
import { parseRule } from '../../src/shared/interest.ts'
import { launch } from './reading.mjs'

const topicName = '人工智能'
const shareTitle = 'OpenAI 发布新一代 GPT 模型 · 社区翻译验收'
const postUrl = 'https://x.com/desk_fixture/status/12345679'
const post = {
  author: 'fixture_post_author',
  original: 'The amber telescope tracks a paper satellite in the test workshop.',
  translated: '试验工坊内的琥珀色望远镜正在追踪一颗纸卫星。',
}
const reply = {
  author: 'fixture_english_reader',
  original: 'The copper notebook records a different orbit after lunch.',
  translated: '午饭后，铜色笔记本记录了另一条轨道。',
}
const chineseReply = { author: 'fixture_chinese_reader', original: '蓝色标尺仍然放在抽屉里。' }

async function seedCommunity(profile, port) {
  const db = new Library(join(profile, 'news.sqlite'))
  try {
    db.updatePrefs({
      onboarded: true,
      autoRefresh: false,
      images: false,
      analyzeLimit: 0,
      split: false,
      autoTranslate: true,
      ai: { enabled: true, local: true, model: 'local-test', baseUrl: `http://127.0.0.1:${port}/v1` },
    })
    db.putTopic({ ...parseRule('AI 领域的东西'), name: topicName, languages: [], enabled: true })
    const threadId = 12345678
    const { newIds } = db.ingest('x', [
      { externalId: String(threadId), title: shareTitle, excerpt: '', language: 'zh', url: postUrl },
    ])
    const origin = db.story(newIds[0]).origins[0]
    async function fixtureRequest(url) {
      const target = new URL(url)
      let fixture
      if (target.origin === 'https://publish.x.com' && target.pathname === '/oembed') {
        assert.equal(target.searchParams.get('url'), postUrl)
        fixture = {
          url: postUrl,
          author_name: post.author,
          html: `<blockquote class="twitter-tweet"><p>${post.original}</p></blockquote>`,
        }
      } else {
        assert.equal(url, `https://hn.algolia.com/api/v1/items/${threadId}`)
        fixture = {
          id: threadId,
          type: 'story',
          url: postUrl,
          children: [reply, chineseReply].map(({ author, original }, i) => ({
            id: threadId + i + 1,
            type: 'comment',
            parent_id: threadId,
            author,
            text: `<p>${original}</p>`,
            created_at_i: 1700000000 + i,
          })),
        }
      }
      const body = JSON.stringify(fixture)
      return { status: 200, headers: {}, url, bytes: Buffer.from(body), text: () => body }
    }
    const cached = await new Discussions(db, fixtureRequest).read(origin.id, true)
    assert.equal(cached.status, 'ready')
    assert.equal(cached.post?.text, post.original)
    assert.deepEqual(
      cached.comments.map(item => item.text),
      [reply.original, chineseReply.original],
    )
    return origin.id
  } finally {
    db.close()
  }
}

async function openDiscussion(win) {
  await win
    .getByRole('navigation', { name: '关注领域' })
    .getByRole('button', { name: topicName, exact: true })
    .click()
  const main = win.getByRole('main')
  await main.getByRole('heading', { name: topicName, level: 1 }).waitFor()
  await main.locator('[data-story]').getByText(shareTitle, { exact: true }).click()
  const reader = win.getByRole('dialog', { name: '阅读文章' })
  await reader.getByText(`X 原帖 · ${post.author}`, { exact: true }).waitFor()
  await reader.getByText(/标题和讨论来自 Hacker News/).waitFor()
  return reader
}

async function expectDiscussion(reader, translated) {
  for (const item of [post, reply]) {
    const shown = translated ? item.translated : item.original
    const hidden = translated ? item.original : item.translated
    await reader.getByText(shown, { exact: true }).waitFor()
    await reader.getByText(hidden, { exact: true }).waitFor({ state: 'hidden' })
  }
  await reader.getByText(chineseReply.original, { exact: true }).waitFor()
}

export async function runCommunityTranslation(executablePath) {
  const profile = mkdtempSync(resolve('test-results', '朝闻 社区翻译 '))
  const inputCounts = new Map([
    [post.original, 0],
    [reply.original, 0],
  ])
  let requests = 0
  let leakedAuthor = false
  let sentChineseReply = false
  let unexpectedInput = false
  let originId
  let app
  const http = createServer(async (req, res) => {
    requests++
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const raw = Buffer.concat(chunks).toString('utf8')
      leakedAuthor ||= [post, reply, chineseReply].some(({ author }) => raw.includes(author))
      sentChineseReply ||= raw.includes(chineseReply.original)
      const body = JSON.parse(raw)
      const input = JSON.parse(body.messages.find(message => message.role === 'user').content)
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || body.model !== 'local-test') {
        throw new Error('意外的模拟模型入口')
      }
      const items = []
      for (const { id, title, excerpt } of input.items) {
        const item = [post, reply].find(item => item.original === excerpt)
        if (!item || typeof id !== 'string' || !id || id === originId || !title || title === shareTitle) {
          unexpectedInput = true
          continue
        }
        inputCounts.set(excerpt, inputCounts.get(excerpt) + 1)
        items.push({ ref: id, title: '社区评论', excerpt: item.translated })
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          choices: [
            { finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ items }) } },
          ],
        }),
      )
    } catch {
      unexpectedInput = true
      res.writeHead(400).end()
    }
  })
  try {
    http.listen(0, '127.0.0.1')
    await once(http, 'listening')
    originId = await seedCommunity(profile, http.address().port)

    const first = await launch(profile, executablePath)
    app = first.app
    await first.win.evaluate(() => window.zhaowen.online(true))
    const reader = await openDiscussion(first.win)
    await reader.getByText(chineseReply.original, { exact: true }).waitFor()
    await expectDiscussion(reader, true)
    await reader.getByRole('button', { name: '查看讨论原文', exact: true }).click()
    await expectDiscussion(reader, false)
    await reader.getByRole('button', { name: '查看讨论译文', exact: true }).click()
    await expectDiscussion(reader, true)
    await app.close()
    app = undefined
    assert.equal(leakedAuthor, false, '模型请求包含讨论作者')
    assert.equal(sentChineseReply, false, '中文评论不应发给模型')
    assert.equal(unexpectedInput, false, '模型收到意外的待译数据')
    assert.deepEqual([...inputCounts.values()], [1, 1], '原帖和英文评论应各发送一次')
    const beforeRestart = requests

    const next = await launch(profile, executablePath)
    app = next.app
    await next.win.evaluate(() => window.zhaowen.online(false))
    assert.equal(await next.win.evaluate(async () => (await window.zhaowen.state()).runtime.offline), true)
    await expectDiscussion(await openDiscussion(next.win), true)
    const communityNavCount = await next.win.getByRole('button', { name: '社区', exact: true }).count()
    await app.close()
    app = undefined
    assert.equal(requests, beforeRestart, '重启后离线读取缓存译文不应调用模型')
    assert.equal(communityNavCount, 0, '仍有独立社区入口')
    console.log('关注领域翻译：X 原帖、Hacker News 评论、讨论原文切换与离线回读通过。')
  } finally {
    await app?.close().catch(() => {})
    http.closeAllConnections()
    await new Promise(done => http.close(done))
    rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}

if (import.meta.main) await runCommunityTranslation(process.argv[2])
