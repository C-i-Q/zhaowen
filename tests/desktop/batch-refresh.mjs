import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Library } from '../../src/main/library.ts'
import { parseRule } from '../../src/shared/interest.ts'
import { launch } from './reading.mjs'

// This server only returns fixed test translations. No inference, personal data
// or external service is involved, even for the resource measurement script.
export async function batchFixture(executablePath, latency, run) {
  const dir = mkdtempSync(resolve('test-results', '朝闻 批译 '))
  const refs = []
  let app
  const server = createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions' || req.headers.authorization) {
      res.writeHead(400).end()
      return
    }
    const data = []
    for await (const chunk of req) data.push(chunk)
    const request = JSON.parse(Buffer.concat(data).toString())
    const input = JSON.parse(request.messages[1].content)
    const items = input.items.map(({ id, title }) => ({
      ref: id,
      title: `海上风电试验 ${title.split(' ').at(-1)} 号`,
      excerpt: '观测站记录了风机试运行数据。',
    }))
    refs.push(items.map(item => item.ref))
    if (latency) await delay(latency)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [
          { finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ items }) } },
        ],
      }),
    )
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const db = new Library(join(dir, 'news.sqlite'))
    try {
      db.updatePrefs({
        onboarded: true,
        autoRefresh: false,
        autoTranslate: true,
        images: false,
        morning: '00:00',
        analyzeLimit: 0,
        toTray: true,
      })
      db.putTopic({ ...parseRule('海上风电'), include: ['海上风电', 'wind'], enabled: true })
      const now = Date.now()
      for (const [source, start, end] of [
        ['nasa', 0, 48],
        ['ithome', 48, 300],
      ]) {
        const rows = Array.from({ length: end - start }, (_, n) => {
          const i = n + start
          return {
            title: i < 48 ? `Offshore wind trial ${i}` : `海上风电 ${i} 号机组`,
            excerpt:
              i < 48 ? 'A station recorded the wind turbine test results.' : '观测站记录了试运行的结果。',
            publishedAt: now - i * 60000,
            externalId: String(i),
            language: i < 48 ? 'en' : 'zh',
            url: `https://example.org/batch/${i}`,
          }
        })
        assert.equal(db.ingest(source, rows, now).added, rows.length)
      }
    } finally {
      db.close()
    }
    const started = performance.now()
    const launched = await launch(dir, executablePath, 1, true)
    app = launched.app
    const { win, errors } = launched
    await win.locator('[data-story]').first().waitFor()
    const startupMs = performance.now() - started
    const translate = async () => {
      const batches = await win.evaluate(async port => {
        const seen = []
        let busy = false
        const finished = new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            stop()
            reject(Error('补译未结束'))
          }, 30000)
          const stop = window.zhaowen.onProgress(r => {
            if (r.translatedIds) seen.push(...r.translatedIds)
            if (r.busy) busy = true
            else if (busy) {
              stop()
              clearTimeout(timer)
              resolve(seen)
            }
          })
        })
        await window.zhaowen.saveProvider({
          slot: 'ai',
          config: { enabled: true, local: true, baseUrl: `http://127.0.0.1:${port}/v1`, model: 'batch-test' },
        })
        return finished
      }, server.address().port)
      assert.equal(refs.length, 8)
      assert.equal(new Set(refs.flat()).size, 48)
      const count = await win.evaluate(
        async () =>
          (await window.zhaowen.list({ mode: 'search', limit: 50 })).filter(s => s.origins[0].translation)
            .length,
      )
      assert.equal(count, 48)
      return batches
    }
    await run({ app, win, translate, startupMs })
    assert.deepEqual(errors, [])
  } finally {
    await app?.close()
    server.closeAllConnections()
    server.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}

export async function runBatchRefresh(executablePath) {
  await batchFixture(executablePath, 20, async ({ win, translate }) => {
    await win.getByRole('button', { name: '海上风电', exact: true }).click()
    const main = win.getByRole('main')
    await main.getByRole('button', { name: '加载更多' }).click()
    const cards = main.locator('[data-story]')
    await cards.nth(159).waitFor()
    await main.evaluate(el => el.scrollTo({ top: 0 }))
    const ids = await translate()
    await main.getByRole('button', { name: '立即刷新', exact: true }).waitFor()
    assert.equal(await cards.count(), 160, '整批翻译结束时原来加载的第二页仍可读')
    assert.equal(new Set(ids).size, 48, '每一条已保存译文应能通知打开的阅读器')
    const prompt = main.getByRole('button', { name: '译文已更新，点击载入' })
    await prompt.click()
    await main.locator('[data-story]').first().getByText('中文译文').waitFor()
    assert.equal(await cards.count(), 80)
    console.log('批译：48 篇分 8 批入库，保留已展开的两页和译文更新入口。')
  })
  await batchFixture(executablePath, 20, async ({ win, translate }) => {
    const main = win.getByRole('main')
    await win.getByRole('button', { name: '海上风电', exact: true }).click()
    await main.getByRole('button', { name: '加载更多', exact: true }).click()
    const cards = main.locator('[data-story]:visible')
    await cards.nth(159).waitFor()
    await cards.nth(110).focus()
    const y = await main.evaluate(el => el.scrollTop)
    await win.keyboard.press('Control+k')
    await main.getByRole('searchbox').fill('风电试验')
    await main.getByRole('heading', { name: '没有匹配的报道' }).waitFor()
    await translate()
    await main.getByRole('button', { name: '译文已更新，点击载入' }).click()
    await cards.first().getByText('中文译文').waitFor()
    assert.equal(await cards.count(), 48)
    await win.keyboard.press('Escape')
    await main.getByRole('searchbox').waitFor({ state: 'detached' })
    assert.equal(await cards.count(), 160, '搜索重查不重载原来的主题列表')
    assert.ok(Math.abs(y - (await main.evaluate(el => el.scrollTop))) < 3)
    await main.getByRole('button', { name: '译文已更新，点击载入' }).waitFor()
  })
}
if (import.meta.main) await runBatchRefresh(process.argv[2])
