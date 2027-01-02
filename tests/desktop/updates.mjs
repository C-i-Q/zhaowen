import { mkdtempSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { Library } from '../../src/main/library.ts'
import { launch, seed } from './reading.mjs'
import assert from 'node:assert/strict'

export async function runUpdates(executablePath) {
  const folder = mkdtempSync(resolve('test-results', '更新控制 '))
  seed(folder)
  const { app, win } = await launch(folder, executablePath)
  try {
    const version = await app.evaluate(({ app }) => app.getVersion())
    const badge = win.locator('.sidebar').getByRole('button', { name: /检查更新/ })
    assert.match(await badge.innerText(), new RegExp('v' + version.replaceAll('.', '\\.')))
    await badge.click()
    const dialog = win.getByRole('dialog', { name: '阅读偏好' })
    await dialog.getByRole('heading', { name: '软件更新' }).waitFor()
    const value = await win.evaluate(() => window.zhaowen.updateState())
    if (!value.locked) {
      await dialog.getByLabel('GitHub 仓库', { exact: true }).fill('https://example.org/untrusted/repo')
      await dialog.getByLabel('我信任此仓库发布的安装程序').check()
      await dialog.getByRole('button', { name: '保存更新来源' }).click()
      await dialog.getByRole('alert').waitFor()
      assert.equal((await win.evaluate(() => window.zhaowen.updateState())).repository, '')
    } else assert.ok(value.repository)
    assert.equal(await dialog.getByRole('button', { name: '安装并重启' }).count(), 0)
    await win.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await win.getByRole('button', { name: '收起导航' }).click()
    await win.getByRole('button', { name: '展开导航' }).waitFor()
    assert.ok(await badge.isVisible())
    await badge.click()
    await dialog.getByRole('heading', { name: '软件更新' }).waitFor()
    await win.screenshot({ path: resolve('test-results', 'about-updates.png') })
    console.log('版本入口、未绑定状态、来源校验和折叠导航通过。')
  } finally {
    await app.close()
    rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}

export async function runUpdateBadge(executablePath) {
  const folder = mkdtempSync(resolve('test-results', '版本提醒 '))
  seed(folder)
  const repo = process.env.ZHAOWEN_REPOSITORY || process.env.GITHUB_REPOSITORY || 'sample/zhaowen'
  const store = new Library(join(folder, 'news.sqlite'))
  store.set('release-settings', {
    repository: repo,
    automatic: false,
    knownVersion: '999.2.0',
    notified: '999.2.0',
    lastSuccess: Date.now(),
    notes: '隔离测试：<strong>新版本说明</strong>。',
    size: 10000000,
    expectedHash: '1'.repeat(64),
  })
  store.saveNotice({
    id: 'update:999.2.0',
    update: true,
    time: Date.now(),
    message: '点击打开更新面板',
    title: '朝闻 v999.2.0 已发布',
    delivery: 'inbox',
    read: false,
  })
  store.close()
  const { app, win } = await launch(folder, executablePath)
  try {
    await win.locator('.sidebar').getByText('有新版', { exact: true }).waitFor()
    await win.getByRole('button', { name: '收起导航' }).click()
    await win.getByRole('button', { name: '展开导航' }).waitFor()
    const badge = win.locator('.sidebar').getByRole('button', { name: /检查更新/ })
    assert.ok(await badge.getByText('有新版', { exact: true }).isVisible(), '折叠导航仍需明示有新版')
    assert.ok(
      await badge.evaluate(
        el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight,
      ),
    )
    await win.getByRole('button', { name: '提醒中心', exact: true }).click()
    await win.getByText('朝闻 v999.2.0 已发布', { exact: true }).click()
    const dialog = win.getByRole('dialog', { name: '阅读偏好' })
    await dialog.getByText('新版本 v999.2.0', { exact: true }).waitFor()
    await dialog.getByText('隔离测试：<strong>新版本说明</strong>。', { exact: true }).waitFor()
    assert.equal(await dialog.locator('.release-note strong').count(), 0)
    const manual = dialog.getByRole('button', { name: '打开 GitHub 发布页', exact: true })
    assert.equal(await manual.count(), 1, '已确认有新版本时应能手动查看绑定仓库的发布页')
    // Intercept the system boundary in this disposable app. Do not open a browser.
    await app.evaluate(({ shell }) => {
      const opened = []
      const intercept = async url => {
        opened.push(url)
      }
      shell.openExternal = intercept
      if (shell.openExternal !== intercept) throw Error('未能隔离系统打开操作')
      globalThis.testReleaseUrls = opened
    })
    await manual.click()
    assert.deepEqual(await app.evaluate(() => globalThis.testReleaseUrls), [
      `https://github.com/${repo}/releases/latest`,
    ])
    assert.equal((await win.evaluate(() => window.zhaowen.state())).notices.find(n => n.update).read, true)
    await win.keyboard.press('Escape')
    await win.getByRole('dialog', { name: '提醒中心' }).waitFor()
    console.log('新版提示可见，收件箱点击定位，发布说明按纯文本展示。')
  } finally {
    await app.close()
    rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}
if (import.meta.main) {
  await runUpdates()
  await runUpdateBadge()
}
