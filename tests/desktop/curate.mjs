import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { launch, seed } from './reading.mjs'

// A disposable OpenAI-compatible JSON endpoint exercises the desktop stack without credentials or external calls.
export async function runModelContract(executablePath) {
  const folder = mkdtempSync(resolve('test-results', '模型契约 隔离 '))
  seed(folder)
  const calls = []
  const server = createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST' || req.headers.authorization) {
      res.writeHead(400)
      res.end()
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const instruction = body.messages[0].content
    const raw = body.messages[1].content
    calls.push(
      instruction.includes('初筛')
        ? 'screen'
        : instruction.includes('检索词')
          ? 'query'
          : instruction.includes('简报') || instruction.includes('晨报')
            ? 'brief'
            : 'digest',
    )
    const payload = JSON.parse(raw)
    const origin = payload.story?.origins[0]?.id
    const data = payload.stories
      ? {
          items: payload.stories.map((s, i) => ({
            id: s.id,
            importance: 90 - i,
            relevance: 90,
            category: '测试分类',
            shortTitle: `本地模型快讯第 ${i + 1} 条`,
            line: '测试接口仅用于自动验证。',
            ref: s.originId,
          })),
        }
      : Array.isArray(payload)
        ? { text: '仅供隔离测试的简报导语。', ids: [payload[0].id] }
        : {
            title: '本地模型解读测试',
            summary: { text: '该条目仅用于验证引用关系。', refs: [origin] },
            context: [{ text: '测试上下文，与原文对应。', refs: [origin] }],
            impact: [{ text: '仅为测试推断。', refs: [origin] }],
            reason: '用于检验客户端',
            category: '测试分类',
            importance: 90,
            relevance: 91,
            uncertain: false,
          }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: JSON.stringify(data) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 50, completion_tokens: 20 },
      }),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let running
  try {
    const { app, win } = await launch(folder, executablePath)
    running = app
    const endpoint = `http://127.0.0.1:${server.address().port}/v1`
    await win.evaluate(async baseUrl => {
      await window.zhaowen.preferences({ analyzeLimit: 0 })
      await window.zhaowen.saveProvider({
        slot: 'ai',
        config: { enabled: true, local: true, model: 'contract-test', baseUrl },
      })
    }, endpoint)
    await win.reload()
    await win.locator('[data-story]').first().waitFor()
    assert.equal(calls.length, 0)
    await win.getByRole('button', { name: 'AI 整理', exact: true }).click()
    const panel = win.getByRole('dialog', { name: 'AI 整理' })
    await panel.getByLabel('深度解读篇数').selectOption('1')
    assert.equal(calls.length, 0)
    await panel.getByRole('button', { name: '开始整理' }).click()
    await win.getByText('本地模型解读测试', { exact: true }).first().waitFor({ timeout: 12000 })
    assert.deepEqual(calls, ['screen', 'digest'])
    await win.getByText('本地模型解读测试', { exact: true }).first().click()
    const reader = win.getByRole('dialog', { name: '阅读文章' })
    await reader.getByText('可能的影响').waitFor()
    await reader.getByRole('button', { name: '查看出处 1' }).first().click()
    assert.equal(await win.evaluate(() => document.activeElement?.getAttribute('data-ref')), '0')
    await win.keyboard.press('Escape')
    await win.getByRole('button', { name: '每日简报', exact: true }).click()
    await win.getByRole('button', { name: '整理晨报', exact: true }).click()
    await win.getByText('仅供隔离测试的简报导语。', { exact: true }).waitFor()
    assert.deepEqual(calls, ['screen', 'digest', 'brief'])
    const stats = await win.evaluate(async () => (await window.zhaowen.state()).usage)
    assert.deepEqual(stats, [{ model: 'contract-test', calls: 3, input: 150, output: 60, unknown: 0 }])
    console.log('模型契约：真实 Electron → 本机隔离接口 → 批量快讯、中文解读、出处、简报与用量验证通过。')
  } finally {
    await running?.close().catch(() => {})
    server.closeAllConnections()
    server.close()
    rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}
if (import.meta.main) await runModelContract()
