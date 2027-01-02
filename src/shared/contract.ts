import { z } from 'zod'
import type { State, Story, Topic, Rule, Runtime, Brief, FocusTarget, Discussion } from './types.ts'
import type { UpdateState } from './release.ts'

const object = z.strictObject
const bool = z.boolean(),
  num = z.number().finite(),
  whole = num.int().nonnegative(),
  str = z.string()
const id = str.regex(/^[a-zA-Z0-9][\w.:-]{0,185}$/)
const originalId = z.uuid()
const name = str.trim().min(1).max(80)
const url = str
  .trim()
  .min(1)
  .max(4096)
  .regex(/^https?:\/\//i)
const time = str.regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
const optionalTime = whole.optional()
const frequency = whole.min(15).max(43200)
const words = z.array(str.trim().min(1).max(100)).max(50)
const rule = object({
  name,
  prompt: str.max(2000),
  include: words,
  exclude: words,
  regions: words,
  eventTypes: words,
  languages: words,
  sourceIds: z.array(id).max(200),
  intervalMinutes: frequency,
}) satisfies z.ZodType<Rule>
const topic = rule.extend({
  enabled: bool,
  id,
  includeTranslatedPosts: bool.optional(),
  manualIncludes: words.optional(),
}) satisfies z.ZodType<Topic>
const kind = z.enum(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'])
const status = z.enum([
  'ready',
  'success',
  'unchanged',
  'empty',
  'limited',
  'denied',
  'offline',
  'failed',
  'needsConfig',
  'disabled',
])
const academic = object({
  engine: z.enum(['openalex', 'arxiv']),
  query: str
    .trim()
    .min(2)
    .max(120)
    .regex(/^[^"\\\x00-\x1F]+$/),
})
const source = object({
  id,
  name: str,
  kind,
  url: str,
  enabled: bool,
  description: str,
  custom: bool.optional(),
  status,
  message: str,
  count: whole,
  lastAttempt: optionalTime,
  lastSuccess: optionalTime,
  topicId: id.optional(),
  site: str.optional(),
  retryAt: optionalTime,
  academic: academic.optional(),
})
const provider = object({
  baseUrl: url.max(512),
  model: str.trim().min(1).max(160),
  local: bool,
  enabled: bool,
})
const search = object({
  engine: z.enum(['bing', 'brave', 'tavily', 'searxng']),
  endpoint: str.trim().max(2048),
  enabled: bool,
  days: whole.min(1).max(365),
})
const preferences = object({
  onboarded: bool,
  learning: bool,
  intervalMinutes: frequency,
  toTray: bool,
  autoRefresh: bool,
  publicProxy: z.enum(['direct', 'fallback', 'system']),
  morning: time,
  evening: time,
  eveningEnabled: bool,
  quietStart: time,
  quietEnd: time,
  notifications: bool,
  important: bool,
  images: bool,
  collapsed: bool,
  textSize: whole.min(14).max(22),
  ai: provider,
  split: bool,
  fast: provider,
  search,
  analyzeLimit: whole.max(12),
  ecnuQuick: bool,
  autoTranslate: bool,
})
const claim = object({ text: str, refs: z.array(id).min(1) })
const digest = object({
  title: str,
  summary: claim,
  context: z.array(claim),
  impact: z.array(claim),
  reason: str,
  category: str,
  importance: num,
  relevance: num,
  uncertain: bool,
  model: str,
  generatedAt: whole,
})
const translation = object({
  ref: originalId,
  title: str.min(1).max(600),
  excerpt: str.max(6000),
  model: str,
  generatedAt: whole,
})
const origin = object({
  id,
  sourceId: id,
  sourceName: str,
  kind,
  url,
  canonical: url,
  title: str,
  excerpt: str,
  language: str.optional(),
  author: str.optional(),
  publishedAt: num.optional(),
  discoveredAt: whole,
  image: url.optional(),
  externalId: str,
  dateOnly: bool.optional(),
  translation: translation.optional(),
})
const story = object({
  id,
  title: str,
  excerpt: str,
  time: num,
  updatedAt: whole,
  revision: whole,
  origins: z.array(origin).min(1),
  savedAt: optionalTime,
  readAt: optionalTime,
  trackedAt: optionalTime,
  dismissedAt: optionalTime,
  topicIds: z.array(id),
  score: num,
  reasons: z.array(str),
  excluded: bool,
  uncertain: bool,
  conflicting: bool,
  progress: z.array(object({ storyId: id, title: str, time: num, originId: id, changeId: id })),
  digest: digest.optional(),
  snippet: object({ title: str, summary: claim, model: str }).optional(),
  imageId: id.optional(),
}) satisfies z.ZodType<Story>
const query = object({
  mode: z.enum(['home', 'saved', 'history', 'tracked', 'search', 'dismissed']).optional(),
  q: str.max(300).optional(),
  topicId: id.optional(),
  unreadOnly: bool.optional(),
  after: object({ id, sort: whole }).optional(),
  offset: whole.max(10_000_000).optional(),
  limit: whole.min(1).max(500).optional(),
})
const post = object({ author: str.min(1).max(80), text: str.min(1).max(1500) })
const discussion = object({
  platform: str.min(1).max(100),
  status: z.enum(['ready', 'external', 'offline', 'disabled', 'limited', 'denied', 'failed']),
  comments: z.array(post.extend({ time: optionalTime })).max(10),
  post: post.optional(),
  fetchedAt: optionalTime,
  message: str.max(240).optional(),
}) satisfies z.ZodType<Discussion>
const keyStatus = z.enum(['encrypted', 'memory', 'missing', 'unavailable'])
const service = z.enum(['ai', 'fast', 'search'])
const report = object({
  startedAt: whole,
  finishedAt: whole,
  reason: z.enum(['manual', 'startup', 'resume', 'online', 'timer', 'source', 'translation']),
  added: whole,
  succeeded: whole,
  failed: whole,
  message: str,
  aiMessage: str.optional(),
})
export const runtime = object({
  busy: bool,
  label: str,
  done: whole,
  total: whole,
  report: report.optional(),
  lastSuccess: optionalTime,
  offline: bool,
  collected: bool.optional(),
  translatedIds: z.array(originalId).min(1).max(6).optional(),
}) satisfies z.ZodType<Runtime>
const brief = object({
  id,
  day: str,
  slot: z.enum(['morning', 'evening']),
  createdAt: whole,
  lead: str,
  sourceCount: whole,
  model: str.optional(),
  refs: z.array(id).optional(),
  entries: z.array(
    object({
      id,
      title: str,
      summary: str,
      originIds: z.array(id),
      model: str.optional(),
      translated: bool.optional(),
      discovered: bool.optional(),
    }),
  ),
}) satisfies z.ZodType<Brief>
const notice = object({
  id,
  time: whole,
  title: str,
  message: str,
  storyId: id.optional(),
  briefId: id.optional(),
  update: bool.optional(),
  read: bool,
  delivery: z.enum(['inbox', 'sent', 'quiet', 'failed']),
})
const signal = object({ key: str.trim().min(1).max(180), weight: num.min(-10).max(10) })
const state = object({
  prefs: preferences,
  sources: z.array(source),
  topics: z.array(topic),
  signals: z.array(signal),
  briefs: z.array(brief),
  notices: z.array(notice),
  keys: object({ ai: keyStatus, fast: keyStatus, search: keyStatus }),
  secure: bool,
  usage: z.array(object({ model: str, calls: whole, input: whole, output: whole, unknown: whole })),
  login: bool,
  loginAvailable: bool,
  runtime,
  version: str,
  previousVisit: optionalTime,
  count: whole,
  aiStatus: str.optional(),
}) satisfies z.ZodType<State>
const inspection = object({
  url,
  count: whole,
  sample: str.optional(),
  alternatives: z.array(url),
  message: str,
})
export const focusTarget = object({
  storyId: id.optional(),
  briefId: id.optional(),
  inbox: bool.optional(),
  update: bool.optional(),
}) satisfies z.ZodType<FocusTarget>
const version = str.regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/)
export const updateState = object({
  status: z.enum([
    'unconfigured',
    'idle',
    'checking',
    'current',
    'available',
    'downloading',
    'verifying',
    'installing',
    'error',
  ]),
  current: version,
  repository: str.max(150),
  locked: bool,
  automatic: bool,
  message: str.max(300),
  checkedAt: optionalTime,
  latest: version.optional(),
  notes: str.max(5000).optional(),
  size: whole.optional(),
  percent: whole.max(100).optional(),
  canInstall: bool,
}) satisfies z.ZodType<UpdateState>
const platform = object({ name: str, site: str, kind: z.enum(['D', 'E']), note: str })
const nothing = z.undefined()
const credentials = object({
  key: str.trim().min(1).max(8192).regex(/^\S+$/).optional(),
  clear: bool.optional(),
})
const providerChange = credentials
  .extend({ slot: z.enum(['ai', 'fast']), config: provider })
  .refine(
    ({ key, config, clear }) =>
      !key ||
      (!clear &&
        key !== config.model &&
        (key.length < 6 || ![config.model, config.baseUrl].some(value => value.includes(key)))),
  )
const searchChange = credentials
  .extend({ config: search })
  .refine(
    ({ key, config, clear }) =>
      !key || (!clear && ['brave', 'tavily'].includes(config.engine) && !config.endpoint.includes(key)),
  )
const site = str
  .trim()
  .min(3)
  .max(253)
  .regex(/^(?:[a-zA-Z0-9-]+\.)+[a-zA-Z0-9-]+$/)
  .optional()

/** Every method has a closed input and output schema. The preload exports only this vocabulary. */
export const methods = {
  state: [nothing, state],
  list: [query, z.array(story)],
  story: [id, story.optional()],
  act: [object({ id, action: z.enum(['read', 'save', 'track', 'dismiss']), active: bool }), story],
  preferences: [preferences.omit({ ai: true, fast: true, search: true }).partial(), state],
  clearHistory: [nothing, nothing],
  markNotices: [id.optional(), nothing],
  refresh: [id.optional(), report.optional()],
  cancelRefresh: [nothing, nothing],
  openOriginal: [originalId, nothing],
  discussion: [originalId, discussion],
  translateDiscussion: [
    originalId,
    object({
      translations: z.array(object({ original: str.min(1).max(1500), text: str.min(1).max(6000) })).max(11),
      message: str.max(240).optional(),
    }),
  ],
  openDiscussion: [originalId, nothing],
  image: [
    originalId,
    str
      .max(6 * 1024 * 1024)
      .regex(/^data:image\/(?:jpeg|png|webp);base64,/)
      .optional(),
  ],
  clearImages: [nothing, nothing],
  discardImage: [originalId, nothing],
  setLogin: [bool, bool],
  parse: [str.trim().min(1).max(2000), object({ rule, method: z.enum(['ai', 'local']), message: str })],
  putTopic: [topic.partial({ id: true }), topic],
  deleteTopic: [id, nothing],
  editSignal: [signal, nothing],
  resetSignals: [nothing, nothing],
  inspect: [url, inspection],
  addFeed: [object({ name, url }), source],
  addAcademic: [academic, source],
  setSource: [object({ id, enabled: bool }), nothing],
  removeSource: [id, nothing],
  platforms: [nothing, z.array(platform)],
  addSearch: [object({ topicId: id, site }), source],
  saveProvider: [providerChange, state],
  testProvider: [providerChange, str],
  saveSearch: [searchChange, state],
  testSearch: [searchChange, str],
  clearKey: [service, nothing],
  analyze: [id, story],
  translate: [originalId, story],
  curate: [object({ ids: z.array(originalId).min(1).max(20), depth: whole.max(12) }), str],
  makeBrief: [z.enum(['morning', 'evening']), brief.optional()],
  updateState: [nothing, updateState],
  checkUpdate: [nothing, updateState],
  openReleases: [nothing, nothing],
  setUpdates: [object({ repository: str.trim().max(200), automatic: bool, trust: bool }), updateState],
  installUpdate: [version, nothing],
  cancelUpdate: [nothing, nothing],
  online: [bool, nothing],
  quit: [nothing, nothing],
} as const
export type Method = keyof typeof methods
export type Input<K extends Method> = z.infer<(typeof methods)[K][0]>
export type Output<K extends Method> = z.infer<(typeof methods)[K][1]>
export type Handlers = { [K in Method]: (arg: Input<K>) => Output<K> | Promise<Output<K>> }
export type Bridge = {
  [K in Method]: (
    ...args: undefined extends Input<K> ? [arg?: Input<K>] : [arg: Input<K>]
  ) => Promise<Output<K>>
} & {
  onProgress: (listener: (value: Runtime) => void) => () => void
  onFocus: (listener: (value: FocusTarget) => void) => () => void
  onUpdate: (listener: (value: UpdateState) => void) => () => void
}
export function validateInput<K extends Method>(key: K, input: unknown): Input<K> {
  return methods[key][0].parse(input) as Input<K>
}
export function validateOutput<K extends Method>(key: K, output: unknown): Output<K> {
  return methods[key][1].parse(output) as Output<K>
}
