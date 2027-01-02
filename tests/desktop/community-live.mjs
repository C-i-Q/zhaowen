import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import { catalog } from '../../src/main/catalog.ts'
import { Library } from '../../src/main/library.ts'
import { xStatus } from '../../src/main/x-post.ts'
import { parseRule } from '../../src/shared/interest.ts'

const sampleIds = [
  'hacker-news',
  'x',
  'reddit',
  'youtube',
  'github-issues',
  'bilibili',
  'v2ex',
  'emacs-china',
  'opensuse-cn',
]
const unavailable = new Set(['empty', 'limited', 'denied', 'offline', 'failed'])
const discussionStatuses = new Set(['ready', 'external', 'offline', 'limited', 'denied', 'failed'])
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const topicName = '人工智能'

// Keep the reading test's profile isolation without logging renderer error messages.
function launch(profile, executablePath) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  return electron.launch({
    executablePath: executablePath ? resolve(executablePath) : undefined,
    env,
    timeout: 35_000,
    args: [`--user-data-dir=${profile}`, '--disable-gpu', ...(executablePath ? [] : ['.'])],
  })
}

async function readEvents(win, query) {
  const events = new Map()
  const limit = 500
  for (let offset = 0; ; offset += limit) {
    const page = await win
      .evaluate(
        async query => {
          const stories = await window.zhaowen.list(query)
          return stories.map(({ id, topicIds, excluded, dismissedAt, origins }) => ({
            id,
            topicIds,
            excluded,
            dismissedAt,
            origins: origins.map(({ id, sourceId, kind, url, externalId }) => ({
              id,
              sourceId,
              kind,
              url,
              externalId,
            })),
          }))
        },
        { ...query, limit, offset },
      )
      .catch(() => assert.fail(`${query.mode} 列表调用失败（偏移 ${offset}）。`))
    assert.ok(page.length <= limit, `${query.mode} 列表超出分页上限。`)
    for (const event of page) {
      assert.ok(!events.has(event.id), `${query.mode} 列表分页返回重复事件。`)
      events.set(event.id, event)
    }
    if (page.length < limit) return events
  }
}

async function reportTopic(win, topicId, searchEvents) {
  const events = await readEvents(win, { mode: 'home', topicId })
  const matches = [...searchEvents.values()].filter(
    event => event.topicIds.includes(topicId) && !event.excluded && !event.dismissedAt,
  )
  assert.equal(events.size, matches.length, '主题列表与全库的匹配事件数量不符。')
  const categories = {
    新闻: { count: 0, sources: new Set() },
    社区: { count: 0, sources: new Set() },
  }
  let mixed = 0
  for (const match of matches) {
    const event = events.get(match.id)
    assert.ok(event?.topicIds.includes(topicId), '主题列表漏掉已匹配的事件。')
    const origins = new Set(event.origins.map(origin => origin.id))
    assert.ok(
      origins.size === match.origins.length && match.origins.every(origin => origins.has(origin.id)),
      '主题列表未保留事件的全部出处。',
    )
    const groups = new Set()
    for (const origin of event.origins) {
      const group = origin.kind === 'D' || origin.kind === 'E' ? '社区' : '新闻'
      groups.add(group)
      categories[group].sources.add(origin.sourceId)
    }
    for (const group of groups) categories[group].count++
    if (groups.size === 2) mixed++
  }
  console.log(`${topicName}主题\t去重事件\t${events.size}\t其中新闻与社区合并\t${mixed}`)
  for (const [group, { count, sources }] of Object.entries(categories)) {
    console.log(`${topicName}主题\t${group}\t${count}\t来源 ID\t${[...sources].sort().join(', ') || '无'}`)
  }
  return { 主题新闻: categories.新闻.count, 主题社区: categories.社区.count }
}

async function checkCommunities(win, topicId) {
  await win.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          stop()
          reject(Error('首次刷新超时'))
        }, 180_000)
        function ready(runtime) {
          if (runtime.busy || (!runtime.report && !runtime.offline)) return
          clearTimeout(timer)
          stop()
          resolve(true)
        }
        const stop = window.zhaowen.onProgress(ready)
        void window.zhaowen.state().then(s => ready(s.runtime), reject)
      }),
  )
  const { prefs, sources, runtime, topics } = await win.evaluate(() => window.zhaowen.state())
  assert.ok(
    prefs.autoRefresh &&
      !prefs.images &&
      !prefs.autoTranslate &&
      !prefs.ai.enabled &&
      !prefs.fast.enabled &&
      !prefs.search.enabled,
    '隔离库的刷新或服务设置不符。',
  )
  const topic = topics.find(topic => topic.id === topicId)
  assert.ok(topic?.enabled && topic.name === topicName && !topic.languages.length, '隔离库的主题配置不符。')
  await win.evaluate(() => window.zhaowen.preferences({ autoRefresh: false }))
  const communities = new Map(sources.map(source => [source.id, source]))
  console.log('采集\t来源 ID\t状态\t条数')
  for (const expected of catalog.filter(s => s.enabled && (s.kind === 'D' || s.kind === 'E'))) {
    const source = communities.get(expected.id)
    console.log(`采集\t${expected.id}\t${source?.status ?? 'missing'}\t${source?.count ?? 0}`)
    assert.ok(source?.enabled && source.kind === expected.kind, `${expected.id} 默认来源配置不符。`)
    if (!runtime.offline) {
      assert.ok(source.lastAttempt, `${expected.id} 未记录首次采集。`)
      assert.ok(
        source.status === 'success' ? source.count > 0 : unavailable.has(source.status) && source.count === 0,
        `${expected.id} 采集状态与条数不符。`,
      )
    }
  }

  const events = await readEvents(win, { mode: 'search' })
  const topicCoverage = await reportTopic(win, topicId, events)
  const samples = new Map()
  for (const { origins } of events.values()) {
    for (const origin of origins) {
      if (!samples.has(origin.sourceId)) samples.set(origin.sourceId, origin)
    }
  }

  const coverage = { D: 0, E: 0, comments: 0, x: 0, xText: 0, ...topicCoverage }
  console.log('讨论\t来源 ID\t状态\t原帖数\t评论数')
  for (const sourceId of sampleIds) {
    const source = communities.get(sourceId)
    const origin = samples.get(sourceId)
    if (!origin) {
      console.log(`讨论\t${sourceId}\tskipped\t0\t0`)
      assert.ok(source.count === 0, `${sourceId} 已入库但全库搜索没有出处。`)
      continue
    }
    assert.ok(
      uuid.test(origin.id) && origin.kind === source.kind && /^https?:\/\//i.test(origin.url),
      `${sourceId} 帖子出处无效。`,
    )
    coverage[origin.kind]++
    if (sourceId === 'x') {
      assert.ok(xStatus(origin.url) && /^\d+$/.test(origin.externalId), 'x 出处不是 HN 分享的公开帖文。')
      coverage.x++
    }

    const summary = await win
      .evaluate(async originId => {
        const result = await window.zhaowen.discussion(originId)
        const hasText = value => typeof value === 'string' && Boolean(value.trim())
        const isTextEntry = entry => hasText(entry?.author) && hasText(entry?.text)
        return {
          status: result?.status,
          valid:
            hasText(result?.platform) &&
            (result.post === undefined || isTextEntry(result.post)) &&
            Array.isArray(result.comments) &&
            result.comments.every(
              entry => isTextEntry(entry) && (entry.time === undefined || Number.isFinite(entry.time)),
            ),
          posts: Number(Boolean(result?.post)),
          comments: result?.comments?.length,
        }
      }, origin.id)
      .catch(() => assert.fail(`${sourceId} 讨论调用失败。`))
    assert.ok(summary.valid && discussionStatuses.has(summary.status), `${sourceId} 讨论返回结构或状态无效。`)
    console.log(`讨论\t${sourceId}\t${summary.status}\t${summary.posts}\t${summary.comments}`)
    coverage.comments += summary.comments
    if (sourceId === 'x') coverage.xText += summary.posts
  }

  const missing = Object.entries(coverage).filter(([, count]) => count === 0)
  for (const [id, count] of missing) console.error(`公开来源或主题匹配覆盖不足\t${id}\tmissing\t${count}`)
  return missing.length ? 2 : 0
}

// Manual: node.exe tests/desktop/community-live.mjs [path/to/朝闻.exe]
// Exit codes: 0 coverage met, 1 program/assertion failure, 2 public source or topic coverage insufficient.
if (import.meta.main) {
  try {
    assert.ok(existsSync(process.argv[2] ?? 'out/main.cjs'), '桌面程序尚未构建。')
    const root = resolve('test-results')
    mkdirSync(root, { recursive: true })
    const profile = mkdtempSync(join(root, '朝闻 社区联网 '))
    let app
    try {
      const db = new Library(join(profile, 'news.sqlite'))
      let topicId
      try {
        db.updatePrefs({ onboarded: true, autoRefresh: true, images: false, autoTranslate: false })
        const { ai, fast, search } = db.prefs()
        assert.ok(!ai.enabled && !fast.enabled && !search.enabled, '隔离库不应启用模型或主动搜索。')
        topicId = db.putTopic({
          ...parseRule('AI 领域的东西'),
          name: topicName,
          languages: [],
          enabled: true,
        }).id
      } finally {
        db.close()
      }
      app = await launch(profile, process.argv[2])
      const userData = await app.evaluate(({ app }) => app.getPath('userData'))
      assert.ok(userData.toLowerCase() === profile.toLowerCase(), 'Electron 用户资料目录未隔离。')
      const win = await app.firstWindow({ timeout: 20_000 })
      let rendererErrors = 0
      win.on('pageerror', () => rendererErrors++)
      await win.waitForLoadState('domcontentloaded')
      assert.ok(new URL(win.url()).protocol === 'file:', '窗口未加载本地界面。')
      await win.waitForFunction(() => typeof window.zhaowen?.state === 'function')
      process.exitCode = await checkCommunities(win, topicId)
      assert.ok(rendererErrors === 0, '阅读窗口发生渲染异常。')
    } finally {
      try {
        await app?.close()
      } finally {
        rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
      }
    }
  } catch (error) {
    console.error(
      error instanceof assert.AssertionError ? `程序断言失败：${error.message}` : '程序异常，无法完成验收。',
    )
    process.exitCode = 1
  }
}
