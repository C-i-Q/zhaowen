import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { Library } from '../src/main/library.ts'
import { defaults } from '../src/shared/types.ts'
import { localDay } from '../src/shared/edition.ts'
import { parseRule } from '../src/shared/interest.ts'

const at = (hour: number, minute = 0, day = 3) => new Date(2027, 0, day, hour, minute).getTime()
const item = (i: number, time: number, prefix = '') => ({
  title: prefix + '隔离测试：天文台记录第 ' + i + ' 次观测',
  externalId: String(i),
  publishedAt: time,
  url: `https://news.example.org/${i}`,
  excerpt: '离线验证调度任务与提醒。',
})
test('跨午夜免打扰，早报到点及哨兵时间以本地日期计算', async () => {
  assert.ok(existsSync('src/main/scheduler.ts'), '尚无统一调度')
  const { quiet, dueSlots } = await import('../src/main/scheduler.ts')
  assert.ok(quiet(at(23), defaults))
  assert.ok(quiet(at(7, 59), defaults))
  assert.equal(quiet(at(8), defaults), false)
  assert.equal(quiet(at(12), defaults), false)
  assert.equal(quiet(at(23), { ...defaults, quietStart: '08:00', quietEnd: '08:00' }), false)
  assert.deepEqual(dueSlots(at(7, 59), defaults), [])
  assert.deepEqual(dueSlots(at(8, 1), defaults), ['morning'])
  assert.deepEqual(dueSlots(at(19), { ...defaults, eveningEnabled: true }), ['morning', 'evening'])
  assert.equal(localDay(at(0, 1)), '2027-01-03')
})

test('没有可编排内容时同一期不每分钟扫描，规则或原文改变后立即补报', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  db.updatePrefs({ autoRefresh: false })
  const topic = db.putTopic({ ...parseRule('海上风电'), enabled: true })
  db.ingest('ithome', [item(1, at(8))], at(9))
  const task = new Scheduler(db, {
    collect: async () => assert.fail('没有启用自动抓取'),
    notify: () => false,
  })
  const calls = t.mock.method(db, 'candidates')
  for (let minute = 0; minute < 30; minute++) await task.run('timer', at(9, minute))
  assert.equal(calls.mock.callCount(), 1)
  assert.deepEqual(db.briefs(), [])
  db.putTopic({ ...topic, include: ['天文台'] })
  await task.run('timer', at(9, 31))
  assert.equal(db.briefs().length, 1)
  assert.equal(calls.mock.callCount(), 2)
  await task.run('timer', at(9, 32))
  assert.equal(db.notices().length, 1)
  await task.run('timer', at(10, 0, 4))
  assert.equal(db.briefs().length, 1)
  db.ingest('ithome', [item(7, at(10, 1, 4))], at(10, 1, 4))
  await task.run('timer', at(10, 1, 4))
  assert.equal(db.briefs().length, 2)
})

test('空简报缓存不能错过几分钟后才到发布时间的文章，也不挡手动整理', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  db.updatePrefs({ autoRefresh: false })
  db.ingest('ithome', [item(1, at(9, 3))], at(9))
  const task = new Scheduler(db, { collect: async () => assert.fail('不抓取'), notify: () => false })
  const calls = t.mock.method(db, 'candidates')
  await task.run('timer', at(9))
  await task.run('timer', at(9, 1))
  assert.equal(calls.mock.callCount(), 1)
  assert.equal(await task.makeBrief('morning', at(9, 2)), undefined)
  assert.equal(calls.mock.callCount(), 2)
  await task.run('timer', at(9, 3))
  assert.equal(db.briefs()[0].entries.length, 1)
})

test('晚报时刻改变晨报补抓时间窗，空简报应重新评估', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  db.updatePrefs({ autoRefresh: false, eveningEnabled: true, morning: '08:00', evening: '18:00' })
  db.ingest('ithome', [item(1, at(10, 0, 2))], at(14))
  const task = new Scheduler(db, { notify: () => false, collect: async () => assert.fail('不会自动刷新') })
  await task.run('timer', at(14))
  assert.equal(db.briefs().length, 0)
  await task.run('timer', at(18))
  assert.deepEqual(
    db.briefs().map(b => b.slot),
    ['morning'],
  )
})

test('一部分来源已经提交后点停止，依然通知阅读界面取回已保存的内容', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  let updates = 0
  const task = new Scheduler(db, {
    collect: async (_sources, now) => {
      const result = db.ingest('ithome', [item(5, now)], now)
      task.cancel()
      return { ...result, succeeded: 1, failed: 0 }
    },
    notify: () => false,
    progress: r => {
      if (r.collected) updates++
    },
  })
  const report = await task.run('manual', at(10))
  assert.match(report!.message, /停止/)
  assert.equal(updates, 1)
  assert.equal(db.stories().length, 1)
  assert.equal(task.runtime.busy, false)
})

test('采集进行中切换服务，当前刷新不再将后续初筛、翻译和导语送到新服务', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  db.updatePrefs({ ai: { ...defaults.ai, enabled: true }, analyzeLimit: 2, autoTranslate: true })
  const calls: string[] = []
  const task = new Scheduler(db, {
    notify: () => false,
    collect: async (_sources, now) => {
      db.updatePrefs({ ai: { ...defaults.ai, enabled: true, baseUrl: 'https://new.example.org/v1' } })
      return { ...db.ingest('ithome', [item(92, now)], now), succeeded: 1, failed: 0 }
    },
    enhance: async () => {
      calls.push('screen')
      return ''
    },
    translate: async () => {
      calls.push('translate')
      return { translated: 0, failed: 0, message: '' }
    },
    writeLead: async b => {
      calls.push('brief')
      return b
    },
  })
  await task.run('manual', at(10))
  assert.deepEqual(calls, [])
  assert.equal(db.briefs()[0].entries.length, 1)
})
test('开机、唤醒、手动与联网恢复竞争，只补抓一次；错过简报后只保留当期一份', async t => {
  assert.ok(existsSync('src/main/scheduler.ts'), '缺少合并队列')
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const source = db.sources().find(s => s.kind === 'B')!
  let runs = 0
  const scheduler = new Scheduler(db, {
    collect: async (sources, now) => {
      runs++
      assert.ok(sources.length)
      for (const s of sources) db.changeSource(s.id, { lastAttempt: now, lastSuccess: now })
      const result = db.ingest(source.id, [item(1, at(8))], now)
      return { ...result, succeeded: sources.length, failed: 0 }
    },
    notify: () => {
      throw new Error('未开启系统通知')
    },
  })
  await Promise.all([
    scheduler.run('startup', at(9)),
    scheduler.run('manual', at(9)),
    scheduler.run('resume', at(9)),
    scheduler.run('online', at(9)),
  ])
  assert.equal(runs, 1)
  assert.equal(db.briefs().length, 1)
  assert.equal(db.briefs()[0].entries.length, 1)
  await scheduler.run('resume', at(9, 2))
  assert.equal(runs, 1)
  await scheduler.run('timer', at(10, 5))
  assert.equal(runs, 2)
  assert.equal(db.briefs().length, 1)
  assert.equal(db.notices().filter(n => n.briefId).length, 1)
  assert.equal(db.notices()[0].delivery, 'inbox')
  scheduler.stop()
  await scheduler.run('resume', at(11, 10))
  assert.equal(runs, 2)
})

test('本期简报和重要提醒不会被 500 条时间更近的无关资讯挤掉', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const now = at(9)
  db.putTopic({ ...parseRule('海上风电'), enabled: true })
  db.updatePrefs({ important: true, morning: '08:00' })
  db.ingest(
    'ithome',
    Array.from({ length: 501 }, (_, i) => item(i, now - i * 1000)),
    now,
  )
  const task = new Scheduler(db, {
    notify: () => false,
    collect: async () => ({
      ...db.ingest('ithome', [item(700, at(8), '海上风电：')], now),
      succeeded: 1,
      failed: 0,
    }),
  })
  await task.run('manual', now)
  const id = db.stories({ mode: 'search', q: '海上风电' })[0].id
  assert.deepEqual(
    db.briefs().flatMap(b => b.entries.map(e => e.id)),
    [id],
  )
  assert.deepEqual(
    db
      .notices()
      .filter(n => n.storyId)
      .map(n => n.storyId),
    [id],
  )
})

test('翻译途中断网后又联网，退避结束后只恢复一次，不重复抓取来源', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  db.updatePrefs({ autoRefresh: false, ai: { ...defaults.ai, enabled: true }, morning: '23:59' })
  let now = at(9),
    calls = 0,
    grabs = 0
  let resolveStart!: () => void, resolveRelease!: () => void
  const start = new Promise<void>(resolve => {
    resolveStart = resolve
  })
  const release = new Promise<void>(resolve => {
    resolveRelease = resolve
  })
  const task = new Scheduler(db, {
    time: () => now,
    notify: () => false,
    collect: async () => {
      grabs++
      return { changed: [], newIds: [], added: 0, succeeded: 1, failed: 0 }
    },
    translate: async () => {
      calls++
      if (calls === 1) {
        resolveStart()
        await release
        db.set('translationRetry', at(9, 15))
        return { translated: 0, failed: 1, message: '连接中断' }
      }
      return { translated: 1, failed: 0, message: '已补译' }
    },
  })
  const running = task.run('translation')
  await start
  task.setOnline(false)
  task.setOnline(true)
  resolveRelease()
  await running
  assert.equal(calls, 1)
  now = at(9, 14)
  await task.run('timer')
  assert.equal(calls, 1)
  now = at(9, 16)
  await task.run('timer')
  await task.run('timer', at(9, 17))
  assert.deepEqual({ calls, grabs }, { calls: 2, grabs: 0 })
})
test('追踪后新版本产生一条进展提醒；免打扰、传闻及重复同步不弹窗', async t => {
  assert.ok(existsSync('src/main/scheduler.ts'), '缺少提醒调度')
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const s = db.sources().find(s => s.kind === 'B')!
  db.updatePrefs({ notifications: true, important: true })
  const initial = db.ingest(s.id, [item(1, at(17))], at(17))
  const id = initial.newIds[0]
  db.act(id, 'track', true, at(17))
  const sent: string[] = []
  let version = 2
  const scheduler = new Scheduler(db, {
    collect: async (_sources, now) => {
      const result = db.ingest(s.id, [item(version, now, version === 4 ? '网传' : '')], now)
      return { ...result, succeeded: 1, failed: 0 }
    },
    notify: n => {
      if (n.storyId) sent.push(n.storyId)
      return true
    },
  })
  await scheduler.run('manual', at(18))
  assert.deepEqual(sent, [id])
  await scheduler.run('manual', at(18, 1))
  assert.deepEqual(sent, [id])
  version = 3
  await scheduler.run('manual', at(23))
  assert.equal(sent.length, 1)
  assert.ok(db.notices().some(n => n.storyId === id && n.delivery === 'quiet'))
  version = 4
  await scheduler.run('manual', at(10, 0, 4))
  assert.equal(sent.length, 1)
})

test('晚间开机补齐晨报和晚报，按配置时刻分段，不让迟到的晨报拿走下午内容', async () => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  try {
    db.updatePrefs({ autoRefresh: false, eveningEnabled: true })
    db.ingest('ithome', [item(1, at(7)), item(2, at(16))], at(20))
    const task = new Scheduler(db, {
      collect: async () => {
        throw Error('禁止采集')
      },
      notify: () => false,
    })
    await task.run('startup', at(20))
    await task.run('resume', at(21))
    assert.equal(db.briefs().length, 2)
    assert.deepEqual(
      db.brief('2027-01-03-morning')?.entries.map(x => x.title),
      [item(1, at(7)).title],
    )
    assert.deepEqual(
      db.brief('2027-01-03-evening')?.entries.map(x => x.title),
      [item(2, at(16)).title],
    )
  } finally {
    db.close()
  }
})

test('实际投递时判断免打扰，单次多进展分别记录，同一后续的转载不重复提醒', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  db.updatePrefs({ notifications: true, important: true })
  const id = db.ingest('ithome', [item(1, at(14))], at(14)).newIds[0]
  db.act(id, 'track', true, at(15))
  const sent: string[] = []
  let n = 0
  const task = new Scheduler(db, {
    time: () => at(22, 1),
    collect: async (_s, now) => {
      const r =
        n++ === 0
          ? db.ingest('ithome', [item(2, at(16)), item(3, at(17))], now)
          : db.ingest('infoq-cn', [{ ...item(3, at(17)), url: 'https://other.example.org/third' }], now)
      return { ...r, succeeded: 1, failed: 0 }
    },
    notify: notice => {
      sent.push(notice.id)
      return true
    },
  })
  await task.run('manual', at(21, 59))
  await task.run('manual', at(22, 1))
  const notes = db.notices().filter(n => n.storyId === id)
  assert.equal(notes.length, 2)
  assert.equal(
    notes.every(n => n.delivery === 'quiet'),
    true,
  )
  assert.equal(sent.length, 0)
})

test('已入库的进展在停止 AI 阶段后仍能提醒，同一 URL 的多次实质修订分别可见', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  db.updatePrefs({ ai: { ...defaults.ai, enabled: true }, notifications: true, analyzeLimit: 1 })
  const original = item(1, at(13))
  const id = db.ingest('ithome', [original], at(13)).newIds[0]
  db.act(id, 'track', true, at(14))
  let turn = 0
  const task = new Scheduler(db, {
    collect: async (_s, now) => {
      const result = db.ingest(
        'ithome',
        [{ ...original, title: `天文台观测修订 ${turn}：公开说明及补充结果` }],
        now,
      )
      return { ...result, succeeded: 1, failed: 0 }
    },
    notify: () => true,
    enhance: async () => {
      if (!turn) task.cancel()
      return undefined
    },
  })
  await task.run('manual', at(15))
  await task.run('manual', at(15, 5))
  assert.equal(db.notices().filter(n => n.storyId === id).length, 1)
  turn++
  await task.run('manual', at(16))
  assert.equal(db.story(id)?.progress.length, 2)
  assert.equal(db.notices().filter(n => n.storyId === id).length, 2)
})

test('定时任务运行时的手动刷新补足其余来源，已抓来源不重复', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const targets = db
    .sources()
    .filter(s => s.enabled)
    .map(s => s.id)
  for (const id of targets.slice(1)) db.changeSource(id, { lastSuccess: at(8, 56), lastAttempt: at(8, 56) })
  const visited: string[] = []
  const job = new Scheduler(db, {
    collect: async list => {
      visited.push(...list.map(s => s.id))
      return { succeeded: list.length, failed: 0, added: 0, changed: [], newIds: [] }
    },
    notify: () => false,
  })
  await Promise.all([job.run('timer', at(9)), job.run('manual', at(9)), job.run('manual', at(9))])
  assert.deepEqual(visited.sort(), targets.sort())
})

test('刷新中恢复联网，只补抓未在队列中的离线来源，保留最近成功及限流来源的间隔', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const now = at(10)
  const [active, offline, limited, ...recent] = db.sources().filter(s => s.enabled)
  db.changeSource(offline.id, { status: 'offline', lastAttempt: at(9, 59) })
  db.changeSource(limited.id, { status: 'limited', retryAt: at(11) })
  for (const s of recent) db.changeSource(s.id, { lastSuccess: at(9, 59), lastAttempt: at(9, 59) })
  const visited: string[][] = []
  const task = new Scheduler(db, {
    time: () => now,
    collect: async sources => {
      visited.push(sources.map(s => s.id))
      return { succeeded: sources.length, failed: 0, added: 0, changed: [], newIds: [] }
    },
    notify: () => false,
  })
  const running = task.run('timer', now)
  task.setOnline(false)
  task.setOnline(true)
  await running
  assert.deepEqual(visited, [[active.id], [offline.id]])
})

test('离线启动期间恢复网络时，未联网请求的来源不能算作已抓取', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const visited: string[] = []
  const task = new Scheduler(db, {
    time: () => at(9),
    collect: async sources => {
      visited.push(...sources.map(s => s.id))
      return { succeeded: sources.length, failed: 0, added: 0, changed: [], newIds: [] }
    },
    notify: () => false,
  })
  task.setOnline(false)
  const running = task.run('startup', at(9))
  task.setOnline(true)
  await running
  assert.deepEqual(
    visited.sort(),
    db
      .sources()
      .filter(s => s.enabled)
      .map(s => s.id)
      .sort(),
  )
})

test('抓取时才启用自动翻译，随后只补译一次且不触发额外抓取，离线时延后', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  let requests = 0,
    translated = 0
  const task = new Scheduler(db, {
    collect: async sources => {
      requests++
      return { succeeded: sources.length, failed: 0, added: 0, changed: [], newIds: [] }
    },
    notify: () => false,
    translate: async () => {
      translated++
      return { translated: 1, failed: 0, message: '完成' }
    },
  })
  const running = task.run('startup', at(8))
  db.updatePrefs({ ai: { ...defaults.ai, enabled: true } })
  await Promise.all([running, task.run('translation', at(8)), task.run('translation', at(8))])
  assert.equal(translated, 1)
  assert.equal(requests, 1)
  await task.run('translation', at(9))
  assert.equal(translated, 2)
  assert.equal(requests, 1)
  task.setOnline(false)
  await task.run('translation', at(10))
  assert.equal(translated, 2)
})

test('追踪稿件只更正摘录也有一次进展和提醒；标点、空白与重复同步不重复提醒', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const original = { ...item(3, at(10)), excerpt: '故障仍在排查。' }
  const id = db.ingest('ithome', [original], at(10)).newIds[0]
  db.act(id, 'track', true, at(10, 10))
  let text = '故障仍在排查！'
  const job = new Scheduler(db, {
    collect: async (_sources, now) => ({
      ...db.ingest('ithome', [{ ...original, excerpt: text }], now),
      succeeded: 1,
      failed: 0,
    }),
    notify: () => false,
  })
  await job.run('manual', at(11))
  assert.equal(db.story(id)?.progress.length, 0)
  text = '服务已恢复。'
  await job.run('manual', at(12))
  await job.run('manual', at(12, 30))
  text = '服务已恢复。  '
  await job.run('manual', at(13))
  const revisions = db.story(id)!.progress
  assert.equal(revisions.length, 1)
  assert.equal(revisions[0].time, at(12))
  assert.match(revisions[0].title, /服务已恢复/)
  assert.equal(db.notices().filter(n => n.storyId === id).length, 1)
})

test('手动生成与自动补报分开授权，零预算禁止自动推理，跨过两期没有重复内容', async t => {
  const { Scheduler } = await import('../src/main/scheduler.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  db.updatePrefs({
    ai: { ...defaults.ai, enabled: true },
    autoRefresh: false,
    analyzeLimit: 0,
    eveningEnabled: true,
  })
  db.ingest('ithome', [item(1, at(7)), item(2, at(10)), item(3, at(15))], at(16))
  let calls = 0
  const task = new Scheduler(db, {
    collect: async () => {
      throw Error('not expected')
    },
    notify: () => true,
    writeLead: async issue => {
      calls++
      return { ...issue, model: 'test', lead: '用于验收的导语。' }
    },
  })
  await task.run('resume', at(12))
  await task.run('timer', at(19))
  assert.equal(calls, 0)
  const morning = db.brief('2027-01-03-morning')!,
    evening = db.brief('2027-01-03-evening')!
  assert.equal(
    new Set([...morning.entries, ...evening.entries].map(i => i.id)).size,
    morning.entries.length + evening.entries.length,
  )
  await task.makeBrief('morning', at(19))
  assert.equal(calls, 1)
})
