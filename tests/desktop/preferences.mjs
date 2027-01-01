import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launch, seed } from './reading.mjs'
import { checkSubscriptions } from './subscriptions.mjs'
import { checkServices } from './services.mjs'

export async function runPreferences(executablePath) {
  const dir = resolve('test-results')
  const profile = mkdtempSync(join(dir, '朝闻 首选项 '))
  seed(profile)
  const { app, win, errors } = await launch(profile, executablePath)
  try {
    await win.getByRole('button', { name: '阅读偏好' }).click()
    const dialog = win.getByRole('dialog', { name: '阅读偏好' })
    const nav = dialog.getByRole('navigation', { name: '设置分类' })
    await dialog.getByLabel('增加晚报').check()
    await dialog.getByLabel('晚报时间', { exact: true }).waitFor()
    assert.equal(await win.evaluate(async () => (await window.zhaowen.state()).prefs.eveningEnabled), true)
    await dialog.getByLabel('正文字号').selectOption('18')
    assert.equal(await win.evaluate(async () => (await window.zhaowen.state()).prefs.textSize), 18)
    await nav.getByRole('button', { name: '关注领域' }).click()
    await checkSubscriptions(win)
    await nav.getByRole('button', { name: '模型服务' }).click()
    await checkServices(win)
    await nav.getByRole('button', { name: '偏好学习' }).click()
    await dialog.getByLabel('根据阅读反馈调整排序').uncheck()
    assert.equal(await win.evaluate(async () => (await window.zhaowen.state()).prefs.learning), false)
    await win.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.deepEqual(errors, [])
    console.log('桌面设置：常规偏好、主题增改与暂停、来源限制、模型、系统凭据和搜索均已核对。')
  } finally {
    await app.close().catch(() => {})
    rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}
if (import.meta.main) await runPreferences()
