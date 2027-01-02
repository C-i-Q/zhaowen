import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { Library } from '../../src/main/library.ts'
import { launch } from './reading.mjs'

/** Prove that a slow translator does not block local reading and that opening a story joins the same work. */
export async function runSlowTranslation(nested = false, executablePath) {
  const dir = mkdtempSync(resolve('test-results', '翻译队列 '))
  let release
  const wait = new Promise(r => (release = r))
  const queued = Promise.withResolvers()
  let calls = 0
  const server = createServer(async (req, res) => {
    const body = []
    for await (const part of req) body.push(part)
    const messages = JSON.parse(Buffer.concat(body).toString()).messages
    const input = JSON.parse(messages[1].content)
    calls++
    queued.resolve()
    await wait
    const items = input.items.map(o => ({
      ref: o.id,
      title: '测试译文：同步后自动加载',
      excerpt: '这段自动翻译将出现在当前阅读页面。',
    }))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [
          { finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ items }) } },
        ],
      }),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const db = new Library(join(dir, 'news.sqlite'))
  db.updatePrefs({
    onboarded: true,
    images: false,
    autoRefresh: false,
    analyzeLimit: 0,
    autoTranslate: true,
    ai: {
      enabled: true,
      local: true,
      model: 'contract-test',
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    },
  })
  const original = nested
    ? 'Orchard IDE v2.3 releases local indexing'
    : 'Pending translation on an open article'
  const now = Date.now() - 10000
  const [parent] = db.ingest(
    'nasa',
    [
      {
        externalId: 'slow',
        title: original,
        excerpt: 'A local fixture for the article read during translation.',
        language: 'en',
        url: 'https://example.org/article-alpha',
        publishedAt: now,
      },
    ],
    now,
  ).newIds
  const child = 'Orchard IDE v2.4 releases local indexing'
  if (nested) {
    db.act(parent, 'track', true, now + 1000)
    const [id] = db.ingest(
      'ithome',
      [
        {
          externalId: 'other',
          title: child,
          excerpt: '已记录的后续材料。',
          language: 'en',
          publishedAt: now + 2000,
          url: 'https://example.org/next',
        },
      ],
      now + 2000,
    ).newIds
    db.changeSource('ithome', { enabled: false })
    assert.equal(db.story(parent).progress[0].storyId, id)
  }
  db.close()
  let running
  try {
    const { app, win } = await launch(dir, executablePath)
    running = app
    await queued.promise
    const first = win.locator(`[data-story="${parent}"]`)
    await first.click()
    const dialog = win.getByRole('dialog', { name: '阅读文章' })
    await dialog.getByRole('heading', { name: original }).waitFor()
    if (nested) {
      await dialog.getByRole('button', { name: new RegExp('v2.4') }).click()
      await win.locator('dialog[open]').last().getByRole('heading', { name: child }).waitFor()
    }
    release()
    if (nested) {
      await win.waitForFunction(async () => !(await window.zhaowen.state()).runtime.busy)
      await win.keyboard.press('Escape')
      await win.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 1)
    }
    await dialog.getByRole('heading', { name: '测试译文：同步后自动加载' }).waitFor({ timeout: 5000 })
    await dialog.getByText('这段自动翻译将出现在当前阅读页面。', { exact: true }).first().waitFor()
    assert.equal(calls, 1)
    await win.keyboard.press('Escape')
    await win.locator('[data-story]').getByText('测试译文：同步后自动加载', { exact: true }).waitFor()
    assert.equal(await win.evaluate(() => document.activeElement?.hasAttribute('data-story')), true)
    console.log('慢速翻译：阅读不中断，已打开的文章和原列表自动显示翻译，焦点保留且只请求一次。')
  } finally {
    release()
    await running?.close().catch(() => {})
    server.closeAllConnections()
    server.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 8 })
  }
}
if (import.meta.main) await runSlowTranslation(process.argv.includes('--nested'), process.argv[3])
