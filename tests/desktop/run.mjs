import { runReading } from './reading.mjs'
import { runPreferences } from './preferences.mjs'
import { runModelContract } from './curate.mjs'
import { runExtra } from './extra.mjs'
import { runTranslation, runBilingualDigest } from './translation.mjs'
import { runUpdates, runUpdateBadge } from './updates.mjs'
import { runSlowTranslation } from './stream-translation.mjs'

await runReading()
await runPreferences()
await runModelContract()
await runTranslation()
await runTranslation(undefined, false)
await runTranslation(undefined, true, 'article')
await runTranslation(undefined, true, 'budget')
await runBilingualDigest()
await runSlowTranslation()
await runExtra()
await runUpdates()
await runUpdateBadge()
await import('./provision.mjs')
