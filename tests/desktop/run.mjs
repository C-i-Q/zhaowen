import { runReading } from './reading.mjs'
import { runSavedPagination } from './saved-pagination.mjs'
import { runTrackedSearch } from './tracked-search.mjs'
import { runSearchReturn } from './search-return.mjs'
import { runUnread } from './unread.mjs'
import { runBatchRefresh } from './batch-refresh.mjs'
import { runCommunity } from './community.mjs'
import { runCommunityTranslation } from './community-translation.mjs'
import { runPreferences } from './preferences.mjs'
import { runTopic } from './topic.mjs'
import { runModelContract } from './curate.mjs'
import { runExtra } from './extra.mjs'
import { runTranslation, runBilingualDigest } from './translation.mjs'
import { runUpdates, runUpdateBadge } from './updates.mjs'
import { runSlowTranslation } from './stream-translation.mjs'

await runReading()
await runSavedPagination()
await runTrackedSearch()
await runSearchReturn()
await runUnread()
await runBatchRefresh()
await runCommunity()
await runCommunityTranslation()
await runPreferences()
await runTopic()
await runModelContract()
await runTranslation()
await runTranslation(undefined, false)
await runTranslation(undefined, true, 'article')
await runTranslation(undefined, true, 'budget')
await runBilingualDigest()
await runSlowTranslation()
await runSlowTranslation(true)
await runExtra()
await runUpdates()
await runUpdateBadge()
await import('./provision.mjs')
