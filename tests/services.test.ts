import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Library } from '../src/main/library.ts'
import { Vault } from '../src/main/secrets.ts'
import { ecnuBase } from '../src/shared/types.ts'
import { randomUUID } from 'node:crypto'

const secure = {
  isEncryptionAvailable: () => false,
  encryptString: () => Buffer.alloc(0),
  decryptString: () => '',
}
test('ECNU Plus 预设默认不产生推理，配置返回值脱敏；已启用且输出有效才保存解读', async t => {
  assert.ok(existsSync('src/main/services.ts'), '缺少主进程模型接入')
  const { Services } = await import('../src/main/services.ts')
  const dir = mkdtempSync(join(tmpdir(), 'cw-model-'))
  const db = new Library(':memory:')
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const key = randomUUID(),
    vault = new Vault(dir, secure)
  let requests = 0,
    valid = false
  const id = db.ingest('ithome', [
    {
      title: '本地模型验收用条目',
      excerpt: '仅用于离线测试生成摘要与验证引用。',
      url: 'https://example.org/a',
      externalId: 'a',
      publishedAt: Date.now(),
    },
  ]).newIds[0]
  const origin = db.story(id)!.origins[0]
  const svc = new Services(db, vault, async (url, opts) => {
    requests++
    assert.equal(url, ecnuBase + '/chat/completions')
    assert.equal(opts?.headers?.authorization, `Bearer ${key}`)
    const content = JSON.stringify({
      title: '本地测试',
      summary: { text: '这是一条测试用摘录。', refs: [valid ? origin.id : 'invented'] },
      context: [],
      impact: [],
      category: '测试',
      reason: '供本机验证',
      importance: 70,
      relevance: 70,
      uncertain: false,
    })
    const text = JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 100, completion_tokens: 10 },
    })
    return { url, status: 200, headers: {}, bytes: Buffer.from(text), text: () => text }
  })
  assert.equal(db.prefs().ai.model, 'ecnu-plus')
  assert.equal(db.prefs().ai.baseUrl, ecnuBase)
  const parsed = await svc.parse('我想关注天文望远镜，排除广告')
  assert.equal(parsed.method, 'local')
  assert.equal(requests, 0)
  await assert.rejects(() => svc.analyze(id))
  assert.equal(requests, 0)
  svc.saveProvider({ slot: 'ai', config: { ...db.prefs().ai, enabled: true }, key })
  assert.equal(svc.keys().ai, 'memory')
  assert.ok(!JSON.stringify([db.prefs(), svc.keys()]).includes(key))
  await assert.rejects(() => svc.analyze(id))
  assert.ok(!db.story(id)?.digest)
  valid = true
  const story = await svc.analyze(id)
  assert.equal(story.digest?.summary.refs[0], origin.id)
  assert.equal(db.usage()[0].input, 200)
  assert.equal(db.usage()[0].output, 20)
  assert.throws(() =>
    svc.saveProvider({ slot: 'ai', config: { ...db.prefs().ai, baseUrl: 'https://example.org/v1' } }),
  )
  svc.clearKey('ai')
  assert.equal(svc.keys().ai, 'missing')
  assert.equal(db.prefs().ai.enabled, false)
})
test('无效模型回复不伪造内容，按原话降级成可编辑本地规则；未启用搜索时不发起请求', async t => {
  assert.ok(existsSync('src/main/services.ts'), '缺少降级逻辑')
  const { Services } = await import('../src/main/services.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const dir = mkdtempSync(join(tmpdir(), 'cw-model-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const vault = new Vault(dir, secure)
  let count = 0
  const svc = new Services(db, vault, async () => {
    count++
    throw new Error('private server message')
  })
  svc.saveProvider({ slot: 'ai', config: { ...db.prefs().ai, enabled: true }, key: randomUUID() })
  const result = await svc.parse('关注天文，排除广告')
  assert.equal(result.method, 'local')
  assert.deepEqual(result.rule.exclude, ['广告'])
  assert.doesNotMatch(result.message, /private/)
  assert.equal(count, 1)
  const topic = db.putTopic({ ...result.rule, enabled: true })
  const source = db.addSource({ kind: 'H', name: '检索', url: '', topicId: topic.id })
  await assert.rejects(() => svc.searchFor(source), /启用|配置/)
  assert.equal(count, 1)
})

test('可单独启用初筛来分解需求，模型与本机都能提取来源范围', async t => {
  const { Services } = await import('../src/main/services.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const dir = mkdtempSync(join(tmpdir(), 'cw-model-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const vault = new Vault(dir, secure)
  const svc = new Services(db, vault, async url => {
    const content = JSON.stringify({
      name: '新品',
      include: ['相机'],
      eventTypes: ['发布'],
      intervalMinutes: 60,
    })
    const text = JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] })
    return { url, status: 200, headers: {}, bytes: Buffer.from(text), text: () => text }
  })
  const prompt = '关注相机发布，来源：IT之家'
  assert.deepEqual((await svc.parse(prompt)).rule.sourceIds, ['ithome'])
  svc.saveProvider({ slot: 'fast', config: { ...db.prefs().fast, enabled: true }, key: randomUUID() })
  db.updatePrefs({ split: true, analyzeLimit: 1 })
  const parsed = await svc.parse(prompt)
  assert.equal(parsed.method, 'ai')
  assert.deepEqual(parsed.rule.sourceIds, ['ithome'])
  assert.equal(db.usage().length, 1)
})

test('在生成检索词期间暂停主题，禁止发出下一次搜索请求，重设关键词也清理旧游标', async t => {
  const { Services } = await import('../src/main/services.ts')
  const db = new Library(':memory:')
  t.after(() => db.close())
  const dir = mkdtempSync(join(tmpdir(), 'cw-query-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const vault = new Vault(dir, secure)
  const requests: string[] = []
  const topic = db.putTopic({
    name: '文献',
    prompt: '关注文献',
    include: ['文献'],
    exclude: [],
    eventTypes: [],
    regions: [],
    sourceIds: [],
    languages: [],
    intervalMinutes: 60,
    enabled: true,
  })
  const source = db.addSource({ name: '测试搜索', url: '', kind: 'H', topicId: topic.id })
  const svc = new Services(db, vault, async url => {
    requests.push(new URL(url).hostname)
    db.putTopic({ ...topic, enabled: false })
    const text = JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ query: '文献整理' }) } }],
    })
    return { url, status: 200, headers: {}, bytes: Buffer.from(text), text: () => text }
  })
  svc.saveProvider({ slot: 'ai', config: { ...db.prefs().ai, enabled: true }, key: randomUUID() })
  svc.saveSearch({ config: { ...db.prefs().search, enabled: true } })
  await assert.rejects(() => svc.searchFor(source))
  assert.deepEqual(requests, ['chat.ecnu.edu.cn'])
  db.setCursor(source.id, { latest: Date.now(), checked: Date.now() })
  db.changeSource(source.id, { lastAttempt: Date.now() })
  db.putTopic({ ...topic, name: '第二个范围', include: ['软件'] })
  assert.equal(db.cursor(source.id), undefined)
  assert.equal(db.source(source.id)?.lastAttempt, undefined)
})
