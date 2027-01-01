import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Library } from '../../src/main/library.ts'
import { launch } from './reading.mjs'

export async function runExtra(executablePath) {
  const dir = mkdtempSync(resolve('test-results', '空白与离线 '))
  const db = new Library(join(dir, 'news.sqlite'))
  db.updatePrefs({ autoRefresh: false, images: false })
  db.close()
  const { app, win, errors } = await launch(dir, executablePath)
  try {
    await win.getByLabel('想关注的内容').fill('想看绿色能源，排除广告')
    await win.getByRole('button', { name: '添加关注', exact: true }).click()
    const dialog = win.getByRole('dialog', { name: '阅读偏好' })
    assert.equal(await dialog.getByLabel('想关注什么').inputValue(), '想看绿色能源，排除广告')
    await dialog.getByRole('button', { name: '解析需求' }).click()
    await dialog.getByText('本地解析', { exact: true }).waitFor()
    await dialog.getByRole('button', { name: '保存主题' }).click()
    await dialog.getByRole('heading', { name: '绿色能源', exact: true }).waitFor()
    await win.keyboard.press('Escape')
    assert.equal(await win.getByLabel('想关注的内容').count(), 0)
    await win.getByRole('button', { name: '绿色能源', exact: true }).click()
    await win.getByRole('heading', { name: '尚未找到匹配的报道' }).waitFor()
    await win.getByRole('button', { name: '今日速览', exact: true }).click()
    await win.evaluate(() => window.zhaowen.online(false))
    await win.getByText('当前处于离线状态', { exact: true }).waitFor()
    await win.locator('.top-actions').getByRole('button', { name: '立即刷新' }).click()
    await win.getByText(/当前离线，仍可阅读/).waitFor()
    await win.evaluate(() => window.zhaowen.online(true))
    await win.getByRole('button', { name: '阅读偏好' }).click()
    await dialog.getByRole('button', { name: '来源管理' }).click()
    await dialog.getByRole('button', { name: '订阅论文', exact: true }).click()
    await dialog.getByLabel('论文检索词').fill('solar cells')
    await dialog.getByRole('button', { name: '添加论文搜索' }).click()
    const papers = dialog
      .getByRole('article')
      .filter({ has: win.getByRole('heading', { name: 'OpenAlex · solar cells' }) })
    await papers.getByText('待刷新', { exact: true }).waitFor()
    await papers.getByRole('button', { name: '移除', exact: true }).click()
    await papers.getByRole('button', { name: '确认移除', exact: true }).click()
    await papers.waitFor({ state: 'detached' })
    await dialog.getByRole('button', { name: '添加公开订阅', exact: true }).click()
    const form = dialog.getByRole('form', { name: '添加公开订阅' })
    await form.getByLabel('公开订阅或网页地址').fill('http://127.0.0.1:12345/feed')
    await form.getByRole('button', { name: '试读订阅' }).click()
    await form.getByRole('alert').waitFor()
    assert.equal(await form.getByRole('button', { name: '添加订阅' }).count(), 0)
    await win.keyboard.press('Escape')
    await win.keyboard.press('Control+k')
    await win.getByRole('searchbox').fill('不存在的结果')
    await win.getByRole('heading', { name: '没有匹配的报道' }).waitFor()
    await win.keyboard.press('Escape')
    await win.getByRole('heading', { name: '今日速览' }).waitFor()
    const isolated = await win.evaluate(async () => {
      let denied = 0
      for (const fn of [
        () => window.zhaowen.openOriginal('file:///example.txt'),
        () => window.zhaowen.preferences({ ai: { key: 'dummy' } }),
        () => window.zhaowen.putTopic({ name: '', enabled: true }),
        () => window.zhaowen.list({ mode: 'invalid' }),
      ]) {
        try {
          await fn()
        } catch {
          denied++
        }
      }
      return { denied, storage: localStorage.length, foreign: window.open('https://example.org/') === null }
    })
    assert.deepEqual(isolated, { denied: 4, storage: 0, foreign: true })
    assert.equal(app.windows().length, 1)
    assert.deepEqual(errors, [])
    console.log('初次使用：本地订阅、零结果、离线、非法地址、受限 IPC 和新窗口拦截通过。')
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}
if (import.meta.main) await runExtra()
