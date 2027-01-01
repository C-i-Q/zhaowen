import { app, safeStorage } from 'electron'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Library } from '../src/main/library.ts'
import { Services } from '../src/main/services.ts'
import { Vault } from '../src/main/secrets.ts'
import { defaultProvider, ecnuBase } from '../src/shared/types.ts'
import { request } from '../src/main/network.ts'
import { ModelClient } from '../src/main/providers.ts'
import { parseFeed } from '../src/main/feeds.ts'

app.setName('朝闻')
app.disableHardwareAcceleration()
const profile = app.commandLine.getSwitchValue('user-data-dir')
if (!profile || !app.requestSingleInstanceLock()) app.exit(1)
app.setPath('userData', profile)
mkdirSync(profile, { recursive: true })
app.setPath('sessionData', join(profile, 'session'))

async function setup() {
  const selfTest = process.argv.includes('--self-test')
  const verify = process.argv.includes('--verify')
  const db = new Library(join(profile, 'news.sqlite'))
  const vault = new Vault(join(profile, 'credentials'), safeStorage)
  const svc = new Services(db, vault)
  try {
    if (!vault.secure || process.platform !== 'win32') throw Error()
    const current = db.prefs()
    if (current.ai.model !== defaultProvider.model || current.ai.local || current.ai.baseUrl !== ecnuBase)
      throw Error()
    if (verify) {
      if (!(await svc.verifyECNU())) throw Error()
      return 'verified'
    }
    if (process.argv.includes('--check-translation')) {
      if (!current.autoTranslate || !current.ai.enabled || !(await svc.verifyECNU())) throw Error()
      const news = await request('https://www.nasa.gov/feed/', { timeoutMs: 18000 })
      const example = parseFeed(news.text(), news.url).find(
        row => row.excerpt.length > 60 && row.excerpt.length < 340 && !row.title.includes('APOD'),
      )
      if (!example) throw Error()
      const isolated = new Library(':memory:')
      try {
        const id = isolated.ingest('nasa', [example]).newIds[0]
        const source = isolated.story(id)!.origins[0]
        const client = new ModelClient(current.ai, vault.read('ai', ecnuBase), request, u => db.addUsage(u))
        const translated = await client.translateBatch([source])
        if (
          translated.length !== 1 ||
          !isolated.saveTranslation(source, translated[0]) ||
          !/[\u4e00-\u9fff]/.test(isolated.story(id)!.excerpt)
        )
          throw Error()
        return 'translated 1 public article'
      } finally {
        isolated.close()
      }
    }
    const key = readFileSync(0, 'utf8').trim()
    if (!key) throw Error()
    if (svc.keys().ai !== 'missing') {
      if (vault.read('ai', ecnuBase) !== key) throw Error()
      return 'preserved'
    }
    if (!selfTest) {
      const result = await request(`${ecnuBase}/models`, {
        headers: { authorization: `Bearer ${key}` },
        maxRedirects: 0,
        maxBytes: 524288,
      })
      if (
        result.status !== 200 ||
        !JSON.parse(result.text()).data.some((m: { id: string }) => m.id === 'ecnu-plus')
      )
        throw Error()
    }
    if (current.split || current.search.enabled || db.sources().some(s => s.kind === 'H' && s.enabled))
      throw Error()
    db.transaction(() => {
      db.updatePrefs({ analyzeLimit: 0, ...(selfTest ? { autoRefresh: false } : {}) })
      svc.saveProvider({ slot: 'ai', config: { ...defaultProvider, enabled: true }, key })
    })
    if (
      vault.status('ai', ecnuBase) !== 'encrypted' ||
      new Vault(join(profile, 'credentials'), safeStorage).read('ai', ecnuBase) !== key
    )
      throw Error()
    return selfTest ? 'self-test' : 'configured'
  } finally {
    svc.close()
    db.close()
  }
}
void app
  .whenReady()
  .then(setup)
  .then(
    status => {
      // Chromium commits its Windows-protected profile key during normal shutdown.
      process.stdout.write(`ecnu-plus: ${status}\n`, () => app.quit())
    },
    () => app.exit(1),
  )
