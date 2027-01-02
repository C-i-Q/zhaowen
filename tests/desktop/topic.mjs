import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Library } from '../../src/main/library.ts'
import { launch } from './reading.mjs'

const topicName = 'AI 领域资讯'
const serverTitle = '星槐实验室启动 AI 服务器采购'
const headphonesTitle = '青屿无线耳机明日开售'
const englishTitle = 'OpenAI releases GPT-5 for developers'
const postTitle = 'Claude 在长文档中的上下文测试'

function seedTopic(profile) {
  const db = new Library(join(profile, 'news.sqlite'))
  try {
    const { ai, fast, search } = db.prefs()
    db.updatePrefs({
      onboarded: true,
      autoRefresh: false,
      images: false,
      autoTranslate: false,
      ai: { ...ai, enabled: false },
      fast: { ...fast, enabled: false },
      search: { ...search, enabled: false },
    })
    db.putTopic({
      name: topicName,
      prompt: '关注 AI 领域资讯',
      include: ['AI', '人工智能', '大模型'],
      exclude: [],
      eventTypes: [],
      regions: [],
      languages: ['zh'],
      sourceIds: [],
      intervalMinutes: 60,
      enabled: true,
    })

    const source = db.sources().find(s => s.kind === 'B')
    const now = Date.now()
    const { added } = db.ingest(
      source.id,
      [
        {
          externalId: 'server-purchase',
          title: serverTitle,
          excerpt: '实验室计划采购一批服务器，用于训练和部署大模型。',
          language: 'zh',
        },
        {
          externalId: 'headphones-sale',
          title: headphonesTitle,
          excerpt: '耳机有两种配色，支持 AI 通话降噪，充满电可连续播放八小时。',
          language: 'zh',
        },
        {
          externalId: 'developer-release',
          title: englishTitle,
          excerpt: 'Developers can try the new model through the API.',
          language: 'en',
        },
      ].map((item, index) => ({
        ...item,
        url: `https://example.org/desktop-topic/${item.externalId}`,
        publishedAt: now - (index + 1) * 60_000,
      })),
    )
    assert.equal(added, 3, '隔离库应含三则不同报道')
    db.ingest('ithome', [
      {
        title: 'Claude 用户交流会地点安排',
        excerpt: '周末下午交流。',
        url: 'https://example.org/meetup',
        externalId: 'meetup',
        publishedAt: now - 50,
      },
    ])
    const { newIds } = db.ingest('hacker-news', [
      {
        title: 'Comparing Claude on long documents',
        url: 'https://example.org/comparison',
        externalId: '7762',
        excerpt: '',
        language: 'en',
        publishedAt: now - 1000,
      },
    ])
    const entry = db.story(newIds[0]).origins[0]
    db.saveTranslation(entry, { ref: entry.id, title: postTitle, excerpt: '', model: 'test', generatedAt: now })
  } finally {
    db.close()
  }
}

export async function runTopic(executablePath) {
  assert.ok(existsSync(executablePath ?? 'out/main.cjs'), '桌面程序尚未构建')
  const profile = mkdtempSync(resolve('test-results', '朝闻 主题 '))
  let app
  try {
    seedTopic(profile)
    const launched = await launch(profile, executablePath)
    app = launched.app
    const { win, errors } = launched
    const main = win.getByRole('main')
    const titles = main.locator('[data-story]').getByRole('heading', { level: 3 })
    await win
      .getByRole('navigation', { name: '关注领域', exact: true })
      .getByRole('button', { name: topicName, exact: true })
      .click()
    await main.getByRole('heading', { level: 1, name: topicName, exact: true }).waitFor()
    await main.getByRole('heading', { level: 3, name: serverTitle, exact: true }).waitFor()
    const before = (await titles.allTextContents()).sort()

    await main.getByRole('button', { name: '调整规则', exact: true }).click()
    const preferences = win.getByRole('dialog', { name: '阅读偏好', exact: true })
    const language = preferences.getByLabel('报道语言', { exact: true })
    assert.equal(await language.inputValue(), 'zh')
    const translated = preferences.getByRole('checkbox', { name: /已有中文译文的外文社区帖/ })
    assert.equal(await translated.count(), 1, '限定中文的主题需要独立的译帖选择')
    assert.equal(await translated.isChecked(), false)
    await translated.check()
    await preferences.getByRole('button', { name: '保存主题', exact: true }).click()
    await preferences.getByText('主题已保存，现有内容已按规则重新评估。', { exact: true }).waitFor()
    await preferences.getByRole('button', { name: '关闭', exact: true }).click()
    await preferences.waitFor({ state: 'hidden' })
    await main.getByRole('heading', { name: postTitle, exact: true }).waitFor()
    assert.deepEqual((await titles.allTextContents()).sort(), [serverTitle, postTitle].sort())
    await main.getByRole('button', { name: '调整规则', exact: true }).click()
    assert.equal(await language.inputValue(), 'zh')
    assert.equal(await translated.isChecked(), true)
    await language.fill('')
    await translated.waitFor({ state: 'hidden' })
    await preferences.getByRole('button', { name: '保存主题', exact: true }).click()
    await preferences.getByText('主题已保存，现有内容已按规则重新评估。', { exact: true }).waitFor()
    await preferences.getByRole('button', { name: '关闭', exact: true }).click()
    await preferences.waitFor({ state: 'hidden' })
    const after = (await titles.allTextContents()).sort()

    assert.deepEqual(
      { 限定中文: before, 清空语言后: after },
      { 限定中文: [serverTitle], 清空语言后: [serverTitle, englishTitle, postTitle].sort() },
      '普通 AI 主题应保留行业报道、排除附带 AI 卖点的耳机，并在解除语言限制后纳入英文稿',
    )
    assert.deepEqual(errors, [])
    await main.getByRole('button', { name: '调整规则', exact: true }).click()
    const terms = preferences.getByLabel('重点实体与关键词', { exact: true })
    await terms.fill((await terms.inputValue()) + '、Claude')
    await preferences.getByRole('button', { name: '保存主题', exact: true }).click()
    await preferences.getByText('主题已保存，现有内容已按规则重新评估。', { exact: true }).waitFor()
    await win.keyboard.press('Escape')
    await preferences.waitFor({ state: 'hidden' })
    assert.ok(
      (await titles.allTextContents()).includes('Claude 用户交流会地点安排'),
      '手动增加 Claude 后无需重写原来宽泛的自然语言需求',
    )
    console.log('桌面主题：旧订阅规则、行业相关性和报道语言编辑均已核对。')
  } finally {
    if (app) await app.close().catch(() => {})
    rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
  }
}

if (import.meta.main) await runTopic(process.argv[2])
