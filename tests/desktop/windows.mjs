import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launch, seed } from './reading.mjs'
import assert from 'node:assert/strict'

export async function runWindows(executablePath) {
  const root = resolve('test-results')
  for (const [width, height, scale] of [
    [1280, 720, 1],
    [1440, 900, 1],
    [1024, 576, 1.25],
    [854, 570, 1.5],
    [780, 565, 1],
  ]) {
    const profile = mkdtempSync(join(root, '窗口缩放 '))
    seed(profile)
    const { app, win, errors } = await launch(profile, executablePath, scale)
    try {
      await app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
        [width, height],
      )
      const first = win.locator('[data-story]').first()
      await first.waitFor()
      await win.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
      const layout = await win.evaluate(() => ({
        viewport: innerWidth,
        dh: innerHeight,
        scale: devicePixelRatio,
        light: getComputedStyle(document.documentElement).colorScheme,
        over: document.querySelector('main').scrollWidth - document.querySelector('main').clientWidth,
        artwork: getComputedStyle(document.querySelector('.hero')).backgroundImage,
        visible: document.querySelector('.sidebar .pref-nav').getBoundingClientRect().bottom <= innerHeight,
        width: document.querySelector('.story-hit').clientWidth,
      }))
      assert.ok(Math.abs(layout.scale - scale) < 0.05)
      assert.equal(layout.light, 'light')
      assert.ok(layout.over < 2)
      assert.equal(layout.visible, true)
      assert.match(layout.artwork, /dawn\.svg/)
      assert.ok(layout.width > 260)
      assert.ok(await first.locator('.story-date').isVisible(), '窄窗口仍需显示报道时间')
      const meta = await first.locator('.meta-row').evaluate(el => el.scrollWidth - el.clientWidth)
      assert.ok(meta <= 1, '报道时间不挤出来源栏')
      const name = `${width}-${height}-${scale}`
      await win.screenshot({ path: join(root, 'home-' + name + '.png') })
      await first.click()
      const reader = win.getByRole('dialog', { name: '阅读文章' })
      const bounds = await reader.boundingBox()
      assert.ok(bounds?.width <= 722 && Math.abs(layout.viewport - 2 * bounds.x - bounds.width) < 4)
      assert.ok(await reader.locator('.reading-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      await win.keyboard.press('Escape')
      await reader.waitFor({ state: 'hidden' })
      await win.getByRole('button', { name: '阅读偏好' }).click()
      const settings = win.getByRole('dialog', { name: '阅读偏好' })
      for (const tab of ['常规与提醒', '模型服务', '来源管理', '主动搜索', '关注领域', '偏好学习']) {
        await settings.getByRole('navigation').getByRole('button', { name: tab, exact: true }).click()
        await settings.getByRole('heading', { name: tab, exact: true }).first().waitFor()
        const over = await settings.locator('.settings-content').evaluate(el => el.scrollWidth - el.clientWidth)
        assert.ok(over <= 1, `${tab} 超出窗口 ${over}px`)
      }
      await win.keyboard.press('Escape')
      await settings.waitFor({ state: 'hidden' })
      await win.getByRole('button', { name: '收起导航' }).click()
      await win.getByRole('button', { name: '展开导航' }).waitFor()
      await win.getByRole('button', { name: '我的收藏' }).click()
      await win.getByRole('heading', { name: '我的收藏' }).waitFor()
      await win.emulateMedia({ forcedColors: 'active' })
      assert.equal(await win.evaluate(() => matchMedia('(forced-colors: active)').matches), true)
      await win.getByRole('button', { name: '今日速览', exact: true }).click()
      await first.waitFor()
      assert.deepEqual(errors, [])
      console.log(
        `窗口 ${layout.viewport}x${layout.dh} @${layout.scale}：无横向溢出，单栏详情、六个设置页与折叠导航通过。`,
      )
    } finally {
      await app.close()
      rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
    }
  }
}
if (import.meta.main) await runWindows()
