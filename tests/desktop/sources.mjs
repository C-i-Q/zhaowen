import { launch, seed } from './reading.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

// Intentionally opt-in: only public RSS and the unauthenticated Bing RSS endpoint are used.
export async function runPublicSources(executablePath) {
  const dir = mkdtempSync(resolve('test-results', '公开发现和检索 '))
  seed(dir)
  const { app, win } = await launch(dir, executablePath)
  try {
    const safe = await win.evaluate(async () => {
      const { prefs, keys } = await window.zhaowen.state()
      return (
        !prefs.ai.enabled &&
        !prefs.search.enabled &&
        !prefs.autoRefresh &&
        Object.values(keys).every(x => x === 'missing')
      )
    })
    assert.ok(safe)
    await win.locator('.pref-nav').click()
    const settings = win.getByRole('dialog', { name: '阅读偏好' })
    const nav = settings.getByRole('navigation')
    await nav.getByRole('button', { name: '来源管理' }).click()
    await settings.getByRole('button', { name: '添加公开订阅', exact: true }).click()
    const form = settings.getByRole('form', { name: '添加公开订阅' })
    await form.getByLabel('公开订阅或网页地址').fill('https://www.solidot.org/')
    await form.getByRole('button', { name: '试读订阅' }).click()
    await form.getByText(/读取到 \d+ 条内容/).waitFor({ timeout: 65000 })
    await form.getByLabel('来源名称').fill('公开试读')
    await form.getByRole('button', { name: '添加订阅', exact: true }).click()
    const added = settings.getByRole('article').filter({ has: win.getByRole('heading', { name: '公开试读' }) })
    await added.waitFor({ timeout: 30000 })
    const getSource = kind =>
      win.evaluate(async kind => (await window.zhaowen.state()).sources.find(s => s.kind === kind), kind)
    const g = await getSource('G')
    assert.equal(g.url, 'https://www.solidot.org/index.rss')
    await added.getByRole('button', { name: '刷新此来源' }).click()
    await added.getByText('已更新', { exact: true }).waitFor({ timeout: 30000 })
    const result = await getSource('G')
    assert.ok(result.lastSuccess && result.count > 0)
    const toggle = added.getByRole('checkbox')
    await toggle.click()
    await added.getByText('已停用', { exact: true }).waitFor()
    await toggle.click()
    await added.getByText('已更新', { exact: true }).waitFor()
    await added.getByRole('button', { name: '移除', exact: true }).click()
    await added.getByRole('button', { name: '确认移除' }).click()
    await added.waitFor({ state: 'detached' })
    assert.equal(await getSource('G'), undefined)
    assert.ok(
      await win.evaluate(async () => (await window.zhaowen.list({ mode: 'search', q: '公开试读' })).length > 0),
    )
    const topicId = await win.evaluate(async () => {
      const { rule } = await window.zhaowen.parse('关注 Node.js release')
      return (await window.zhaowen.putTopic({ ...rule, enabled: true })).id
    })
    await nav.getByRole('button', { name: '主动搜索' }).click()
    await settings.getByLabel('启用主动搜索').check()
    await settings.getByLabel('搜索时间范围', { exact: true }).fill('30')
    await settings.getByRole('button', { name: '保存搜索设置' }).click()
    await settings.getByText('已保存搜索设置', { exact: true }).waitFor()
    await nav.getByRole('button', { name: '来源管理' }).click()
    await settings.getByRole('button', { name: '前往主动搜索' }).click()
    await settings.getByRole('combobox', { name: '启用的主题' }).selectOption(topicId)
    await settings.getByRole('button', { name: '添加主动搜索', exact: true }).click()
    await settings.getByText(/主动搜索已添加/).waitFor()
    const h = await getSource('H')
    assert.ok(h)
    assert.equal(h.lastAttempt, undefined)
    const hForm = settings.getByRole('article').filter({ has: win.getByRole('heading', { name: /全网搜索/ }) })
    await hForm.getByRole('button', { name: '刷新此来源' }).click()
    await hForm.getByText('已更新', { exact: true }).waitFor({ timeout: 42000 })
    const refreshed = await getSource('H')
    assert.ok(refreshed.lastSuccess && refreshed.count > 0)
    const hits = await win.evaluate(
      async id =>
        (await window.zhaowen.list({ mode: 'search' })).flatMap(s => s.origins).filter(o => o.sourceId === id),
      h.id,
    )
    assert.ok(
      hits.length > 0 && hits.every(o => !o.publishedAt && o.discoveredAt > 0 && /^https?:\/\//.test(o.url)),
    )
    await win.evaluate(id => window.zhaowen.deleteTopic(id), topicId)
    assert.equal(await getSource('H'), undefined)
    console.log(
      `真实公开源：G 首页发现、试读、添加、入库 ${result.count} 条、停用、恢复和移除；H Bing 收到 ${refreshed.count} 条已校验链接并验证随主题删除。`,
    )
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}
if (import.meta.main) await runPublicSources()
