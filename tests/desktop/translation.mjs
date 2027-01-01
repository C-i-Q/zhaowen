import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Library } from '../../src/main/library.ts'
import { launch } from './reading.mjs'

export async function runTranslation(executablePath, automatic = true, enableFrom) {
  const dir = mkdtempSync(resolve('test-results', '双语阅读 '))
  const logs = []
  const englishTitle = 'Isolated translation example'
  const englishBody = 'This sentence belongs to a local test case. It is not a news report.'
  const chineseTitle = '独立翻译示例'
  const chineseBody = '本句来自本地测试用例，不是新闻报道。'
  const http = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const input = JSON.parse(body.messages[1].content)
    logs.push(...(input.items ?? [input]))
    const translated = { ref: logs.at(-1).id, title: chineseTitle, excerpt: chineseBody }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify(input.items ? { items: [translated] } : translated),
            },
          },
        ],
      }),
    )
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const db = new Library(join(dir, 'news.sqlite'))
  db.updatePrefs({
    onboarded: true,
    morning: '00:00',
    images: false,
    autoRefresh: false,
    autoTranslate: automatic && enableFrom !== 'budget',
    analyzeLimit: 0,
    ai: {
      enabled: enableFrom !== 'article',
      local: true,
      model: 'local-test',
      baseUrl: `http://127.0.0.1:${http.address().port}/v1`,
    },
  })
  const id = db.ingest('nasa', [
    {
      externalId: 'demo',
      title: englishTitle,
      excerpt: englishBody,
      language: 'en',
      publishedAt: Date.now(),
      url: 'https://example.org/demo',
    },
  ]).newIds[0]
  const origin = db.story(id).origins[0]
  db.act(id, 'save', true)
  db.close()
  let running
  try {
    const { win, app } = await launch(dir, executablePath)
    running = app
    const modal = win.getByRole('dialog', { name: '阅读文章' })
    if (enableFrom) {
      await win.locator('[data-story]').getByText(englishTitle, { exact: true }).waitFor()
      assert.equal(logs.length, 0)
      const prefs = win.getByRole('dialog', { name: '阅读偏好' })
      if (enableFrom === 'article') {
        await win.locator('[data-story]').first().click()
        await modal.getByRole('button', { name: '配置翻译', exact: true }).click()
        await prefs.getByLabel('启用主要模型').check()
        await prefs.getByRole('button', { name: '保存主要模型' }).click()
        await prefs.getByText('已保存主要模型', { exact: true }).waitFor()
      } else {
        await win.getByRole('button', { name: '阅读偏好' }).click()
        await prefs.getByRole('button', { name: '模型服务' }).click()
        await prefs.getByLabel('外文自动翻译为中文').check()
        await prefs.getByRole('button', { name: '保存任务分配与预算' }).click()
        await prefs.getByText('已保存任务分配与预算', { exact: true }).waitFor()
      }
      await prefs.getByText(/已翻译 1 篇/).waitFor({ timeout: 4000 })
      assert.ok((await win.evaluate(() => window.zhaowen.state())).sources.every(s => !s.lastAttempt))
      await win.keyboard.press('Escape')
    }
    if (enableFrom !== 'article') {
      if (automatic) await win.locator('[data-story]').getByText(chineseTitle, { exact: true }).waitFor()
      await win.locator('[data-story]').first().click()
    }
    if (!automatic) await modal.getByRole('button', { name: '译为中文', exact: true }).click()
    await modal.getByRole('heading', { name: chineseTitle, exact: true }).waitFor()
    await modal.getByText(chineseBody, { exact: true }).first().waitFor()
    assert.deepEqual(logs, [{ id: origin.id, title: englishTitle, excerpt: englishBody, language: 'en' }])
    await modal.getByRole('button', { name: '查看原文', exact: true }).click()
    await modal.getByRole('heading', { name: englishTitle, exact: true }).waitFor()
    await modal.getByText(englishBody, { exact: true }).first().waitFor()
    await modal.getByRole('button', { name: '查看译文', exact: true }).click()
    await modal.getByRole('heading', { name: chineseTitle, exact: true }).waitFor()
    assert.equal(logs.length, 1)
    await win.keyboard.press('Escape')
    await win.getByRole('button', { name: '阅读简报', exact: true }).click()
    const issue = win.getByRole('dialog', { name: '每日简报' })
    await issue.getByText(chineseTitle, { exact: true }).waitFor({ timeout: 4000 })
    await issue.getByText(chineseBody, { exact: true }).waitFor()
    await issue.getByText('中文译文 · local-test', { exact: true }).waitFor()
    http.closeAllConnections()
    http.close()
    await app.close()
    running = undefined
    const next = await launch(dir, executablePath)
    running = next.app
    await next.win.evaluate(() => window.zhaowen.online(false))
    await next.win.getByRole('button', { name: '我的收藏' }).click()
    await next.win.getByText(chineseTitle, { exact: true }).click()
    const reader = next.win.getByRole('dialog', { name: '阅读文章' })
    await reader.getByRole('heading', { name: chineseTitle, exact: true }).waitFor()
    await reader.getByText(chineseBody, { exact: true }).first().waitFor()
    await reader.getByRole('button', { name: '查看原文', exact: true }).click()
    await reader.getByRole('heading', { name: englishTitle, exact: true }).waitFor()
    const label =
      enableFrom === 'article'
        ? '文章内启用主要模型'
        : enableFrom
          ? '重新启用自动翻译'
          : automatic
            ? '自动翻译'
            : '手动翻译'
    console.log(`${label}：原文/译文切换、缓存复用、关闭服务后重启离线阅读通过。`)
  } finally {
    http.closeAllConnections()
    if (http.listening) http.close()
    await running?.close().catch(() => {})
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}

export async function runBilingualDigest(executablePath) {
  const dir = mkdtempSync(resolve('test-results', '对照原题 '))
  const db = new Library(join(dir, 'news.sqlite'))
  db.updatePrefs({ onboarded: true, autoRefresh: false, images: false })
  const now = Date.now()
  const original = {
    title: 'An English-language example',
    excerpt: 'The original version before translation.',
    externalId: 'original',
    url: 'https://example.org/original',
    language: 'en',
    publishedAt: now,
  }
  const id = db.ingest('nasa', [original], now).newIds[0]
  const item = db.story(id)
  const source = item.origins[0]
  db.saveTranslation(source, {
    ref: source.id,
    title: '英文示例',
    excerpt: '翻译之前的原文。',
    model: 'test',
    generatedAt: now,
  })
  db.saveDigest(id, item.revision, {
    title: '示例的中文解读',
    summary: { text: '带有来源的解读。', refs: [source.id] },
    context: [{ text: '可对照的背景。', refs: [source.id] }],
    impact: [],
    reason: '隔离测试',
    category: '科学',
    importance: 80,
    relevance: 90,
    uncertain: false,
    model: 'test',
    generatedAt: now,
  })
  db.close()
  let running
  try {
    const { app, win } = await launch(dir, executablePath)
    running = app
    await win.locator('[data-story]').first().click()
    const article = win.getByRole('dialog', { name: '阅读文章' })
    await article.getByRole('heading', { name: '示例的中文解读', exact: true }).waitFor()
    await article.getByRole('button', { name: '查看原文', exact: true }).click()
    await article.getByRole('button', { name: '查看译文', exact: true }).waitFor()
    assert.equal(await article.locator('h1').innerText(), original.title)
    assert.equal(await article.locator('.lead').innerText(), original.excerpt)
    assert.equal(await article.locator('.source-text .excerpt').innerText(), original.excerpt)
    await article.getByRole('button', { name: '查看译文', exact: true }).click()
    await article.getByRole('heading', { name: '示例的中文解读', exact: true }).waitFor()
    assert.equal(await article.locator('.source-text .excerpt').innerText(), '翻译之前的原文。')
    console.log('已解读的文章切换原文时，主标题、导语和来源摘录可一并核对。')
  } finally {
    await running?.close().catch(() => {})
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}
if (import.meta.main) await runTranslation()
