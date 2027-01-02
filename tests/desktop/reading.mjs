import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import { Library } from '../../src/main/library.ts'

const root = resolve('test-results')
mkdirSync(root, { recursive: true })
const failLog = e => console.error(e.name, e.message.slice(0, 180))

export async function launch(profile, executablePath, scale = 1, hardwareAcceleration = false) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  if (executablePath) {
    // Launch the standalone app without access to developer tools via PATH or NODE_PATH.
    for (const key of Object.keys(env)) if (/^(?:path$|node_|npm_)/i.test(key)) delete env[key]
    env.PATH = join(process.env.SystemRoot, 'System32')
  }
  const app = await electron.launch({
    executablePath,
    env,
    timeout: 35000,
    args: [
      `--user-data-dir=${profile}`,
      `--force-device-scale-factor=${scale}`,
      ...(hardwareAcceleration ? [] : ['--disable-gpu']),
      ...(executablePath ? [] : ['.']),
    ],
  })
  try {
    const win = await app.firstWindow({ timeout: 20000 })
    win.setDefaultTimeout(9000)
    const errors = []
    win.on('pageerror', e => {
      failLog(e)
      errors.push(e.name)
    })
    await win.waitForLoadState('domcontentloaded')
    assert.equal(new URL(win.url()).protocol, 'file:')
    if (executablePath) {
      const runtime = await app.evaluate(({ app }) => ({
        packaged: app.isPackaged,
        version: app.getVersion(),
        systemOnly:
          (process.env.PATH ?? '').toLowerCase() === `${process.env.SystemRoot}\\System32`.toLowerCase(),
      }))
      assert.ok(runtime.systemOnly, '验收发行包时应用 PATH 应仅包含 Windows System32')
      assert.ok(runtime.packaged)
      assert.equal(runtime.version, JSON.parse(readFileSync('package.json', 'utf8')).version)
    }
    assert.equal(
      (await app.evaluate(({ app }) => app.getPath('userData'))).toLowerCase(),
      profile.toLowerCase(),
    )
    const safe = await win.evaluate(() => ({
      node: typeof window.require,
      process: typeof window.process,
      api: typeof window.zhaowen?.state,
    }))
    assert.deepEqual(safe, { node: 'undefined', process: 'undefined', api: 'function' })
    const webPreferences = await app.evaluate(({ BrowserWindow }) => {
      const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences()
      return [p.contextIsolation, p.sandbox, p.nodeIntegration, p.webSecurity]
    })
    assert.deepEqual(webPreferences, [true, true, false, true])
    await win.getByRole('heading', { level: 1, name: '今日速览' }).waitFor()
    return { app, win, errors }
  } catch (error) {
    await app.close().catch(() => {})
    throw error
  }
}

export function seed(profile, live = false) {
  mkdirSync(profile, { recursive: true })
  const db = new Library(join(profile, 'news.sqlite'))
  try {
    // Always exercise a due brief, including CI runners whose local clock is before the default 08:00.
    db.updatePrefs({ onboarded: true, autoRefresh: live, images: live, toTray: true, morning: '00:00' })
    if (live) return
    const source = db.sources().find(s => s.kind === 'B')
    db.ingest(
      source.id,
      Array.from({ length: 50 }, (_, i) => ({
        title: `离线验收专用资料 ${i + 1} 号：本地阅读和窗口定位`,
        externalId: `desk-${i}`,
        excerpt: `隔离测试 · 第 ${i + 1} 项。仅用于验证窗口操作及离线保存。`,
        url: `https://example.org/check/${i + 1}`,
        publishedAt: Date.now() - (i + 1) * 60000,
      })),
    )
  } finally {
    db.close()
  }
}

export async function runReading({ executablePath, live = false, label = 'desktop' } = {}) {
  assert.ok(existsSync(executablePath ?? 'out/main.cjs'), '桌面程序尚未构建')
  const profile = mkdtempSync(join(root, '朝闻 隔离用户 '))
  seed(profile, live)
  let closing
  try {
    const { app, win, errors } = await launch(profile, executablePath)
    closing = app
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1388, 830))
    if (live) {
      await win.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              stop()
              reject(Error('刷新没有结束'))
            }, 120_000)
            function onStatus(r) {
              if (!r.busy && r.report) {
                clearTimeout(timer)
                stop()
                resolve(true)
              }
            }
            const stop = window.zhaowen.onProgress(onStatus)
            void window.zhaowen.state().then(s => onStatus(s.runtime), reject)
          }),
      )
      const s = await win.evaluate(() => window.zhaowen.state())
      console.log(
        '实际采集',
        s.sources.filter(s => s.enabled).map(s => [s.name, s.status, s.count]),
      )
      assert.ok(s.sources.some(s => s.kind === 'B' && s.lastSuccess))
      assert.ok(s.sources.some(s => (s.kind === 'A' || s.kind === 'C') && s.lastSuccess))
      await win.evaluate(() => window.zhaowen.preferences({ autoRefresh: false }))
    }
    const first = win.locator('[data-story]').first()
    await first.waitFor()
    if (live)
      await win
        .locator('.news-image img')
        .first()
        .waitFor({ timeout: 15000 })
        .catch(() => {})
    await win.screenshot({ path: join(root, `${label}-home.png`) })
    await win.getByRole('button', { name: '阅读简报', exact: true }).click()
    const brief = win.getByRole('dialog', { name: '每日简报' })
    await brief.waitFor()
    await win.screenshot({ path: join(root, `${label}-brief.png`) })
    await brief.locator('[data-brief-story]').first().click()
    const reader = win.getByRole('dialog', { name: '阅读文章' })
    await reader.waitFor()
    await win.keyboard.press('Escape')
    await brief.waitFor()
    await win.keyboard.press('Escape')
    await brief.waitFor({ state: 'hidden' })
    if (!live) {
      const extra = win.getByRole('button', { name: /展开其余.*条速览/ })
      await extra.click()
      assert.equal(await win.locator('.edition [data-story],.quick-overflow [data-story]').count(), 17)
    }
    const target = live ? first : win.locator('[data-story]').nth(7)
    await target.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await target.focus()
    const beforeY = await win.locator('main').evaluate(el => el.scrollTop)
    if (!live) assert.ok(beforeY > 0)
    const storyId = await target.getAttribute('data-story')
    await target.press('Enter')
    await reader.waitFor()
    const frame = await reader.boundingBox()
    const width = await win.evaluate(() => innerWidth)
    assert.ok(frame.width <= 724 && Math.abs(frame.x + frame.width / 2 - width / 2) < 3, '阅读层须为居中单栏')
    await reader.getByText('原文与出处', { exact: true }).waitFor()
    if (!live) {
      const excerpt = await reader.locator('.source-text .excerpt').innerText()
      assert.match(excerpt, /仅用于验证窗口操作及离线保存/)
      assert.equal(
        (await reader.locator('.article-content').innerText()).split('隔离测试 · 第').length - 1,
        1,
        '同一段来源摘录只展示一次',
      )
    }
    await reader.getByRole('button', { name: '收藏', exact: true }).click()
    await reader.getByRole('button', { name: '取消收藏', exact: true }).waitFor()
    await reader.getByRole('button', { name: '追踪', exact: true }).click()
    await reader.getByRole('button', { name: '已追踪', exact: true }).waitFor()
    await win.screenshot({ path: join(root, `${label}-article.png`) })
    await win.keyboard.press('Escape')
    await reader.waitFor({ state: 'hidden' })
    await win.waitForFunction(id => document.activeElement?.getAttribute('data-story') === id, storyId)
    const afterY = await win.locator('main').evaluate(el => el.scrollTop)
    assert.ok(Math.abs(beforeY - afterY) < 3, `返回滚动偏差 ${afterY - beforeY}`)
    await win.keyboard.press('Control+k')
    const search = win.getByRole('searchbox')
    await search.waitFor()
    await search.fill(live ? '之家' : '隔离测试')
    await win.locator('.reading-list[aria-busy="false"] [data-story]').first().waitFor()
    await win.keyboard.press('Escape')
    await search.waitFor({ state: 'detached' })
    assert.equal(await win.evaluate(() => document.activeElement?.getAttribute('data-story')), storyId)
    assert.deepEqual(errors, [])
    assert.equal(
      await win.evaluate(() => performance.getEntriesByType('resource').some(e => /^https?:/i.test(e.name))),
      false,
    )
    await app.close()
    closing = undefined
    const again = await launch(profile, executablePath)
    closing = again.app
    const p = again.win
    await again.app.context().setOffline(true)
    await p.evaluate(() => window.zhaowen.online(false))
    await p.locator('.top-actions').getByText('离线阅读', { exact: true }).waitFor()
    await p.getByRole('button', { name: '我的收藏', exact: true }).click()
    await p.locator(`[data-story="${storyId}"]`).click()
    await p
      .getByRole('dialog', { name: '阅读文章' })
      .getByRole('button', { name: '已追踪', exact: true })
      .waitFor()
    const saved = await p.evaluate(id => window.zhaowen.story(id), storyId)
    assert.ok(saved.savedAt && saved.readAt && saved.trackedAt && saved.origins[0].url.startsWith('http'))
    if (!live) assert.match(saved.origins[0].excerpt, /隔离测试/)
    await p.keyboard.press('Escape')
    await again.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    assert.equal(
      await again.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
      false,
    )
    await again.app.evaluate(({ app }) => app.emit('activate'))
    await p.waitForFunction(() => document.visibilityState === 'visible')
    assert.deepEqual(again.errors, [])
    await again.app.close()
    closing = undefined
    console.log(
      `${label}：文件加载、隔离、简报、单栏、滚动与焦点、收藏、追踪、离线重启和托盘隐藏恢复均已核对。`,
    )
  } finally {
    if (closing) await closing.close().catch(() => {})
    rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}

if (import.meta.main) {
  const live = process.argv.includes('--live')
  await runReading({ live, label: live ? 'live' : 'desktop' })
}
