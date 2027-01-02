import type { Rule, Signal, Topic } from './interest.ts'
export type { Rule, Signal, Topic }

export type Kind = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H'
export const kinds: Record<Kind, string> = {
  A: '官方发布',
  B: '国内媒体',
  C: '海外媒体',
  D: '海外社区',
  E: '国内社区',
  F: '学术与技术',
  G: '自定义订阅',
  H: '主动搜索',
}
export type SourceStatus =
  | 'ready'
  | 'success'
  | 'unchanged'
  | 'empty'
  | 'limited'
  | 'denied'
  | 'offline'
  | 'failed'
  | 'needsConfig'
  | 'disabled'
export type Source = {
  id: string
  name: string
  kind: Kind
  url: string
  enabled: boolean
  description: string
  custom?: boolean
  status: SourceStatus
  message: string
  count: number
  lastAttempt?: number
  lastSuccess?: number
  topicId?: string
  site?: string
  retryAt?: number
  academic?: { engine: 'openalex' | 'arxiv'; query: string }
}
export type Translation = { ref: string; title: string; excerpt: string; model: string; generatedAt: number }
export type Origin = {
  id: string
  sourceId: string
  sourceName: string
  kind: Kind
  url: string
  canonical: string
  title: string
  excerpt: string
  language?: string
  author?: string
  publishedAt?: number
  discoveredAt: number
  image?: string
  externalId: string
  dateOnly?: boolean
  translation?: Translation
}
export type Claim = { text: string; refs: string[] }
export type Snippet = { title: string; summary: Claim; model: string }
export type Digest = {
  title: string
  summary: Claim
  context: Claim[]
  impact: Claim[]
  reason: string
  category: string
  importance: number
  relevance: number
  uncertain: boolean
  model: string
  generatedAt: number
}
export type Progress = { storyId: string; title: string; time: number; originId: string; changeId: string }
export type Story = {
  id: string
  title: string
  excerpt: string
  time: number
  updatedAt: number
  revision: number
  origins: Origin[]
  savedAt?: number
  readAt?: number
  trackedAt?: number
  dismissedAt?: number
  topicIds: string[]
  score: number
  reasons: string[]
  excluded: boolean
  uncertain: boolean
  conflicting: boolean
  progress: Progress[]
  digest?: Digest
  snippet?: Snippet
  imageId?: string
}
export type Action = 'read' | 'save' | 'track' | 'dismiss'
export type Mode = 'home' | 'saved' | 'history' | 'tracked' | 'search' | 'dismissed'
export type Query = {
  mode?: Mode
  q?: string
  topicId?: string
  unreadOnly?: boolean
  after?: { id: string; sort: number }
  offset?: number
  limit?: number
}
export type Reply = { author: string; text: string; time?: number }
export type Discussion = {
  platform: string
  status: 'ready' | 'external' | 'offline' | 'disabled' | 'limited' | 'denied' | 'failed'
  comments: Reply[]
  post?: { author: string; text: string }
  fetchedAt?: number
  message?: string
}
export type Edition = { featured: Story[]; quick: Story[]; more: Story[] }
export type BriefEntry = {
  id: string
  title: string
  summary: string
  originIds: string[]
  model?: string
  translated?: boolean
  discovered?: boolean
}
export type Brief = {
  id: string
  day: string
  slot: 'morning' | 'evening'
  createdAt: number
  lead: string
  entries: BriefEntry[]
  sourceCount: number
  model?: string
  refs?: string[]
}
export type Notice = {
  id: string
  time: number
  title: string
  message: string
  storyId?: string
  briefId?: string
  update?: boolean
  read: boolean
  delivery: 'inbox' | 'sent' | 'quiet' | 'failed'
}
export type Provider = { baseUrl: string; model: string; enabled: boolean; local: boolean }
export type SearchConfig = {
  engine: 'bing' | 'brave' | 'tavily' | 'searxng'
  endpoint: string
  enabled: boolean
  days: number
}
export type Preferences = {
  onboarded: boolean
  learning: boolean
  intervalMinutes: number
  toTray: boolean
  autoRefresh: boolean
  publicProxy: 'direct' | 'fallback' | 'system'
  morning: string
  evening: string
  eveningEnabled: boolean
  quietStart: string
  quietEnd: string
  notifications: boolean
  important: boolean
  images: boolean
  collapsed: boolean
  textSize: number
  ai: Provider
  split: boolean
  fast: Provider
  search: SearchConfig
  analyzeLimit: number
  ecnuQuick: boolean
  autoTranslate: boolean
}
export const ecnuBase = 'https://chat.ecnu.edu.cn/open/api/v1'
export const isEcnuPlus = (cfg: Provider) =>
  !cfg.local && cfg.baseUrl.trim().replace(/\/+$/, '') === ecnuBase && cfg.model.trim() === 'ecnu-plus'
export const defaultProvider: Provider = { baseUrl: ecnuBase, model: 'ecnu-plus', enabled: false, local: false }
export const defaults: Preferences = {
  onboarded: false,
  learning: true,
  intervalMinutes: 60,
  toTray: true,
  autoRefresh: true,
  publicProxy: 'fallback',
  morning: '08:00',
  evening: '18:00',
  eveningEnabled: false,
  quietStart: '22:00',
  quietEnd: '08:00',
  notifications: false,
  important: false,
  images: true,
  collapsed: false,
  textSize: 16,
  ai: { ...defaultProvider },
  split: false,
  fast: { ...defaultProvider },
  analyzeLimit: 0,
  ecnuQuick: true,
  autoTranslate: true,
  search: { engine: 'bing', endpoint: '', enabled: false, days: 7 },
}
export type Service = 'ai' | 'fast' | 'search'
export type KeyStatus = 'encrypted' | 'memory' | 'missing' | 'unavailable'
export type Usage = { model: string; calls: number; input: number; output: number; unknown: number }
export type SyncReason = 'manual' | 'startup' | 'resume' | 'online' | 'timer' | 'source' | 'translation'
export type SyncReport = {
  startedAt: number
  finishedAt: number
  reason: SyncReason
  added: number
  succeeded: number
  failed: number
  message: string
  aiMessage?: string
}
export type Runtime = {
  busy: boolean
  label: string
  done: number
  total: number
  report?: SyncReport
  lastSuccess?: number
  offline: boolean
  /** Transient notifications for committed data, never part of the saved report. */
  collected?: boolean
  translatedIds?: string[]
}
export type State = {
  prefs: Preferences
  sources: Source[]
  topics: Topic[]
  signals: Signal[]
  briefs: Brief[]
  notices: Notice[]
  keys: Record<Service, KeyStatus>
  secure: boolean
  usage: Usage[]
  login: boolean
  loginAvailable: boolean
  runtime: Runtime
  version: string
  previousVisit?: number
  count: number
  aiStatus?: string
}
export type FocusTarget = { storyId?: string; briefId?: string; inbox?: boolean; update?: boolean }
export type Inspection = {
  url: string
  count: number
  sample?: string
  alternatives: string[]
  message: string
}
export type Platform = { name: string; site: string; kind: 'D' | 'E'; note: string }
