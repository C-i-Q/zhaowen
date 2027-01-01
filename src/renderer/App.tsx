import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Atom,
  Bell,
  BookOpen,
  Bookmark,
  Camera,
  Check,
  ChevronRight,
  CloudOff,
  CodeXml,
  Globe2,
  History,
  PanelLeft,
  PanelsTopLeft,
  Plus,
  Radio,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Square,
  Sunrise,
  Sunset,
  Undo2,
  X,
} from 'lucide-react'
import type { Brief, FocusTarget, Mode, Notice, Query, Runtime, State, Story } from '../shared/types.ts'
import { clock, localDay } from '../shared/edition.ts'
import type { Panel } from './panel-types.ts'
import { api, Close, dateText, Empty, messageOf, Modal, shortDate, StoryCard, type Actions } from './common.tsx'
import { Home } from './Home.tsx'
import { Reader, BriefReader } from './Reader.tsx'
import { Preferences } from './Preferences.tsx'
import { Curate } from './Curate.tsx'
import { VersionButton } from './Updates.tsx'

type Page = Mode | 'briefs'
type Route = { page: Page; topicId?: string }
type Layer =
  | { kind: 'story'; story: Story }
  | { kind: 'brief'; brief: Brief }
  | { kind: 'inbox' }
  | { kind: 'curate' }
  | { kind: 'settings'; panel: Panel; topicId?: string }
const sections = [
  ['home', '今日速览', PanelsTopLeft],
  ['briefs', '每日简报', BookOpen],
  ['tracked', '持续追踪', Radio],
  ['saved', '我的收藏', Bookmark],
  ['history', '阅读历史', History],
] as const
const topicIcons = [Sparkles, Atom, Camera, CodeXml, Globe2]
const empties: Record<Exclude<Page, 'home' | 'briefs'>, [string, string]> = {
  tracked: ['还没有追踪的事件', '打开报道，点“追踪”。有新进展时，会和原事件一起保存在这里。'],
  saved: ['把想回看的报道留在这里', '在列表或文章顶部点击书签，离线也能读。'],
  history: ['还没有阅读记录', '读过的报道会按最近打开的时间排列。'],
  search: ['没有匹配的报道', '试着缩短关键词，或搜索原文标题、来源和摘要。'],
  dismissed: ['没有已隐藏的报道', '标记为“不感兴趣”的报道可在这里恢复。'],
}

function Sidebar({
  state,
  route,
  go,
  settings,
  collapse,
}: {
  state: State
  route: Route
  go: (page: Page, topicId?: string) => void
  settings: (p: Panel, id?: string) => void
  collapse: () => void
}) {
  const compact = state.prefs.collapsed
  return (
    <aside className="sidebar">
      <div className="brand-row">
        <button className="brand" onClick={() => go('home')} title="回到今日速览">
          <img src="./mark.svg" alt="" />
          <span>朝闻</span>
        </button>
        <button
          className="icon fold"
          aria-label={compact ? '展开导航' : '收起导航'}
          title={compact ? '展开导航' : '收起导航'}
          onClick={collapse}
        >
          <PanelLeft size={17} />
        </button>
      </div>
      <button
        className="search-nav"
        title="搜索资讯（Ctrl+K）"
        aria-label="搜索资讯"
        onClick={() => go('search')}
      >
        <Search size={16} />
        <span>搜索资讯</span>
        <kbd>Ctrl K</kbd>
      </button>
      <nav aria-label="阅读导航">
        {sections.map(([id, title, Icon]) => (
          <button
            key={id}
            aria-label={title}
            title={title}
            className={route.page === id && !route.topicId ? 'selected' : ''}
            onClick={() => go(id)}
          >
            <Icon size={17} />
            <span>{title}</span>
          </button>
        ))}
      </nav>
      <div className="divider" />
      <div className="topics-label">
        <button title="管理关注领域" onClick={() => settings('topics')}>
          关注领域
        </button>
        <button
          className="icon"
          title="添加关注领域"
          aria-label="添加关注领域"
          onClick={() => settings('topics', 'new')}
        >
          <Plus size={16} />
        </button>
      </div>
      <nav className="topics-list" aria-label="关注领域">
        {state.topics.map((t, i) => {
          const Icon = topicIcons[i % topicIcons.length]
          return (
            <button
              title={t.name + (t.enabled ? '' : '（已暂停）')}
              key={t.id}
              className={`topic-${i % 5} ${route.topicId === t.id ? 'selected' : ''} ${t.enabled ? '' : 'paused'}`}
              aria-label={t.name}
              onClick={() => (t.enabled ? go('home', t.id) : settings('topics', t.id))}
            >
              <Icon size={17} />
              <span>{t.name}</span>
              {!t.enabled && <small>暂停</small>}
            </button>
          )
        })}
        {!state.topics.length && (
          <button className="add-topic" onClick={() => settings('topics', 'new')}>
            <Sparkles size={16} />
            <span>添加感兴趣的领域</span>
          </button>
        )}
      </nav>
      <button className="pref-nav" aria-label="阅读偏好" title="阅读偏好" onClick={() => settings('general')}>
        <SlidersHorizontal size={17} />
        <span>阅读偏好</span>
      </button>
      <VersionButton version={state.version} go={() => settings('about')} />
    </aside>
  )
}

function Inbox({
  notices,
  close,
  select,
  readAll,
}: {
  notices: Notice[]
  close: () => void
  select: (n: Notice) => void
  readAll: () => void
}) {
  const text = { quiet: '免打扰', inbox: '应用内', failed: '系统未送达', sent: '已请求系统提醒' }
  return (
    <Modal label="提醒中心" close={close} className="inbox">
      <header className="modal-tools">
        <div className="modal-name">
          <Bell size={17} />
          提醒中心
        </div>
        <div className="row">
          <button className="quiet" disabled={!notices.some(n => !n.read)} onClick={readAll}>
            全部已读
          </button>
          <Close onClick={close} />
        </div>
      </header>
      <div className="reading-scroll">
        {notices.length ? (
          notices.map(n => (
            <button className={`notice-item ${n.read ? '' : 'unread'}`} key={n.id} onClick={() => select(n)}>
              <div>
                <b>{n.title}</b>
                <p>{n.message}</p>
                <small>
                  {dateText(n.time)} {clock(n.time)}　{text[n.delivery]}
                </small>
              </div>
              <ChevronRight size={16} />
            </button>
          ))
        ) : (
          <Empty title="暂时没有提醒" detail="新简报和追踪进展会汇集在这里。" />
        )}
      </div>
    </Modal>
  )
}

function Archive({
  state,
  read,
  make,
}: {
  state: State
  read: (b: Brief) => void
  make: (slot: Brief['slot']) => void
}) {
  return (
    <div className="archive">
      <div className="between archive-preface">
        <span>
          {state.prefs.ai.enabled
            ? '手动整理会用一次模型额度生成导语，更新当期简报。'
            : '手动整理会更新当期简报，以往各期仍可回看。'}
        </span>
        <div className="row">
          <button className="secondary" onClick={() => make('morning')}>
            <Sunrise size={16} />
            整理晨报
          </button>
          <button className="secondary" onClick={() => make('evening')}>
            <Sunset size={16} />
            整理晚报
          </button>
        </div>
      </div>
      {state.briefs.map(b => (
        <button className="archive-item" key={b.id} onClick={() => read(b)}>
          <div className="archive-date">
            <b>{new Date(b.createdAt).getDate()}</b>
            <span>
              {new Date(b.createdAt).getFullYear()} 年 {new Date(b.createdAt).getMonth() + 1} 月
            </span>
          </div>
          <div>
            <h2>{b.slot === 'morning' ? '晨间简报' : '晚间简报'}</h2>
            <p>{b.entries[0]?.title}</p>
            <small>
              {b.entries.length} 件事　{b.sourceCount} 篇报道　{clock(b.createdAt)} 整理
            </small>
          </div>
          <ChevronRight size={18} />
        </button>
      ))}
      {!state.briefs.length && (
        <Empty
          title="第一份简报将在这里归档"
          detail={`本地时间 ${state.prefs.morning} 整理晨报，电脑关机时会在下次打开后补做。你也可以现在整理。`}
        />
      )}
    </div>
  )
}

export function App() {
  const [state, setState] = useState<State>()
  const [route, setRoute] = useState<Route>({ page: 'home' })
  const [stories, setStories] = useState<Story[]>([])
  const [loading, setLoading] = useState(true)
  const [canLoad, setCanLoad] = useState(false)
  const [layers, setLayers] = useState<Layer[]>([])
  const [search, setSearch] = useState('')
  const [toast, setToast] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [confirmHistory, setConfirmHistory] = useState(false)
  const [making, setMaking] = useState(false)
  const main = useRef<HTMLElement>(null),
    input = useRef<HTMLInputElement>(null)
  const offset = useRef(0),
    querySerial = useRef(0),
    serial = useRef(0)
  const routeRef = useRef(route)
  routeRef.current = route
  const searchRef = useRef(search)
  searchRef.current = search
  const itemsRef = useRef(stories)
  itemsRef.current = stories
  const layersRef = useRef(layers)
  layersRef.current = layers
  const back = useRef<Route>({ page: 'home' })
  const timer = useRef<number | undefined>(undefined)
  const message = useCallback((text: string) => {
    clearTimeout(timer.current)
    setToast(text)
    timer.current = window.setTimeout(() => setToast(''), 4200)
  }, [])
  const perform = useCallback(
    async <T,>(task: Promise<T>, success?: string) => {
      try {
        const value = await task
        if (success) message(success)
        return value
      } catch (e) {
        message(messageOf(e))
        return undefined
      }
    },
    [message],
  )
  const load = useCallback(
    async (append = false) => {
      const current = ++querySerial.current
      const r = routeRef.current
      if (r.page === 'briefs') {
        setLoading(false)
        return
      }
      const limit = r.page === 'home' && !r.topicId ? 300 : 80
      const q: Query = {
        mode: r.page,
        topicId: r.topicId,
        q: r.page === 'search' ? searchRef.current.trim() : undefined,
        limit,
        offset: append ? offset.current : 0,
      }
      const list = await perform(api.list(q))
      if (current !== querySerial.current) return
      if (list) {
        setStories(prev => (append ? [...new Map([...prev, ...list].map(s => [s.id, s])).values()] : list))
        offset.current = (q.offset ?? 0) + list.length
        setCanLoad(list.length === limit)
        setPending(false)
      }
      setLoading(false)
    },
    [perform],
  )
  const refresh = useCallback(
    async (reload = false) => {
      const version = ++serial.current
      try {
        const data = await api.state()
        if (version !== serial.current) return
        setState(data)
        setError('')
        if (reload) await load()
      } catch (e) {
        setError(messageOf(e))
      }
    },
    [load],
  )
  const go = useCallback((page: Page, topicId?: string) => {
    if (page === 'search' && routeRef.current.page !== 'search') back.current = routeRef.current
    setSearch('')
    setConfirmHistory(false)
    setStories([])
    setLoading(true)
    setRoute({ page, topicId })
    setPending(false)
    main.current?.scrollTo({ top: 0 })
  }, [])
  const push = useCallback((layer: Layer) => setLayers(l => [...l, layer]), [])
  const close = useCallback(() => setLayers(l => l.slice(0, -1)), [])
  const settings = useCallback((panel: Panel, topicId?: string) => {
    setLayers(l => [
      ...(l.at(-1)?.kind === 'settings' ? l.slice(0, -1) : l),
      { kind: 'settings', panel, topicId },
    ])
  }, [])
  const replace = useCallback((story: Story) => {
    // Keep the rendered edition stable: new learned scores are applied on the next explicit load.
    setStories(list =>
      list.map(s =>
        s.id === story.id
          ? {
              ...s,
              savedAt: story.savedAt,
              readAt: story.readAt,
              origins: story.origins,
              digest: story.digest,
              snippet: story.snippet,
              title: story.title,
              excerpt: story.excerpt,
            }
          : s,
      ),
    )
    setLayers(prev =>
      prev.map(l => (l.kind === 'story' && l.story.id === story.id ? { kind: 'story', story } : l)),
    )
  }, [])
  const act: Actions['act'] = useCallback(
    async (id, action, active) => {
      const updated = await perform(api.act({ id, action, active }))
      if (!updated) return
      replace(updated)
      if (action !== 'read') void refresh()
      if (!active && action === 'save' && routeRef.current.page === 'saved' && !layersRef.current.length)
        void load()
    },
    [perform, replace, refresh, load],
  )
  const open = useCallback(
    async (id: string) => {
      const story = await perform(api.act({ id, action: 'read', active: true }))
      if (!story) return
      replace(story)
      push({ kind: 'story', story })
    },
    [perform, push, replace],
  )
  const target = useCallback(
    async (focus: FocusTarget) => {
      if (focus.storyId) await open(focus.storyId)
      else if (focus.briefId) {
        const b = (await api.state()).briefs.find(x => x.id === focus.briefId)
        if (b) push({ kind: 'brief', brief: b })
      } else if (focus.inbox) {
        await refresh()
        push({ kind: 'inbox' })
      } else if (focus.update) settings('about')
    },
    [open, push, refresh, settings],
  )
  useEffect(() => {
    if (!api) {
      setError('本地阅读服务未连接，请重新启动应用。')
      return
    }
    void refresh()
    let busy = false
    const updateOpenStory = () => {
      const visible = layersRef.current.findLast(l => l.kind === 'story')
      if (visible?.kind !== 'story') return
      const id = visible.story.id
      void api
        .story(id)
        .then(item => {
          const top = layersRef.current.findLast(l => l.kind === 'story')
          if (
            item &&
            top?.kind === 'story' &&
            top.story.id === id &&
            item.origins.some(o => o.translation && !top.story.origins.find(x => x.id === o.id)?.translation)
          )
            replace(item)
        })
        .catch(() => {})
    }
    const progress = api.onProgress((runtime: Runtime) => {
      setState(s => (s ? { ...s, runtime } : s))
      const empty = itemsRef.current.length === 0
      const viewingModels = layersRef.current.every(l => l.kind === 'settings' && l.panel === 'models')
      const waiting = !viewingModels || (main.current?.scrollTop ?? 0) > 5
      // Show local results as soon as a source commits. Preserve the current edition while the reader scrolls.
      if (
        runtime.busy &&
        runtime.done > 0 &&
        !waiting &&
        (empty ||
          runtime.label === '整理内容' ||
          runtime.label === '正在翻译外文' ||
          runtime.label === '中文译文已保存')
      )
        void load()
      if (runtime.busy && runtime.label === '正在翻译外文') updateOpenStory()
      if (!runtime.busy) {
        if (busy) updateOpenStory()
        if (
          busy &&
          runtime.report &&
          (runtime.report.added > 0 || runtime.report.succeeded > 0) &&
          waiting &&
          !empty
        )
          setPending(true)
        void refresh(empty || (busy && !waiting))
      }
      busy = runtime.busy
    })
    const focus = api.onFocus(value => void target(value))
    const connectivity = () => void perform(api.online(navigator.onLine))
    window.addEventListener('online', connectivity)
    window.addEventListener('offline', connectivity)
    return () => {
      progress()
      focus()
      window.removeEventListener('online', connectivity)
      window.removeEventListener('offline', connectivity)
      clearTimeout(timer.current)
    }
  }, [refresh, perform, target, load, replace])
  useLayoutEffect(() => {
    if (!api) return
    if (route.page === 'search') input.current?.focus()
    const timer = window.setTimeout(() => void load(), route.page === 'search' && search ? 160 : 0)
    return () => {
      window.clearTimeout(timer)
      querySerial.current++
    }
  }, [route, search, load])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (layersRef.current.length) return
      if (e.ctrlKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (routeRef.current.page === 'search') input.current?.select()
        else go('search')
      }
      if (e.key === 'Escape' && routeRef.current.page === 'search' && !e.isComposing)
        go(back.current.page, back.current.topicId)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [go])
  useEffect(() => {
    if (route.topicId && state && !state.topics.some(t => t.id === route.topicId && t.enabled)) go('home')
  }, [state?.topics, route, go])
  if (!state)
    return (
      <section className="startup">
        <img src="./mark.svg" alt="" />
        <h1>朝闻</h1>
        {error ? (
          <>
            <p role="alert">{error}</p>
            <button className="primary" onClick={() => location.reload()}>
              重新载入
            </button>
          </>
        ) : (
          <p>正在打开本机阅读库…</p>
        )}
      </section>
    )

  const actions: Actions = { state, open: id => void open(id), act }
  const runtime = state.runtime
  const topic = state.topics.find(t => t.id === route.topicId)
  const page = route.page
  const label =
    topic?.name || sections.find(([id]) => id === page)?.[1] || (page === 'dismissed' ? '不感兴趣' : '搜索资讯')
  const unread = state.notices.filter(n => !n.read).length
  const report = runtime.report
  const failed = state.sources.filter(
    s => s.enabled && ['failed', 'offline', 'limited', 'denied', 'needsConfig'].includes(s.status),
  ).length
  const update = async () => {
    if (runtime.busy) {
      await perform(api.cancelRefresh())
      return
    }
    const r = await perform(api.refresh())
    if (r) message(r.message)
    await refresh(false)
  }
  const done = async () => {
    const data = await perform(api.preferences({ onboarded: true }))
    if (data) setState(data)
  }
  const make = async (slot: Brief['slot']) => {
    if (making) return
    setMaking(true)
    try {
      const b = await api.makeBrief(slot)
      if (b) {
        await refresh()
        push({ kind: 'brief', brief: b })
      } else message('近一天暂无可整理的报道，更新来源后再试。')
    } catch (e) {
      message(messageOf(e))
    } finally {
      setMaking(false)
    }
  }
  const read = (brief?: Brief) => {
    if (brief) push({ kind: 'brief', brief })
    else if (!stories.length) void update()
    else void make('morning')
  }
  const finish = () => {
    const top = layers.at(-1)
    close()
    if (top?.kind === 'story' && layers.length === 1) {
      const s = top.story
      if (
        (page === 'saved' && !s.savedAt) ||
        (page === 'tracked' && !s.trackedAt) ||
        (page === 'dismissed' && !s.dismissedAt) ||
        (page === 'home' && s.dismissedAt)
      ) {
        setStories(l => l.filter(x => x.id !== s.id))
      }
      if (page === 'home' && s.dismissedAt) message('已从推荐中隐藏，可在阅读偏好里恢复。')
    }
    if (top?.kind === 'settings') void refresh()
  }
  return (
    <div className={'shell' + (state.prefs.collapsed ? ' narrow' : '')}>
      <Sidebar
        state={state}
        route={route}
        go={go}
        settings={settings}
        collapse={() =>
          void perform(api.preferences({ collapsed: !state.prefs.collapsed })).then(value => {
            if (value) setState(value)
          })
        }
      />
      <main ref={main}>
        <div className="page">
          <header className="topbar">
            <div className="row">
              <h1>{label}</h1>
              {topic && (
                <button className="icon" title="编辑关注规则" onClick={() => settings('topics', topic.id)}>
                  <SquarePen size={16} />
                </button>
              )}
            </div>
            <div className="top-actions">
              {page === 'home' && (state.prefs.split ? state.prefs.fast : state.prefs.ai).enabled && (
                <button
                  className="quiet ai-action"
                  aria-label="AI 整理"
                  title="整理本页报道并核对原文"
                  onClick={() => push({ kind: 'curate' })}
                >
                  <Sparkles size={15} />
                  AI 整理
                </button>
              )}
              <button
                className="updated"
                onClick={() => settings('sources')}
                title={report?.message || '查看来源与刷新状态'}
              >
                {runtime.offline ? (
                  <>
                    <CloudOff size={15} />
                    离线阅读
                  </>
                ) : runtime.busy ? (
                  <>
                    {runtime.label} {runtime.total > 0 ? `${runtime.done}/${runtime.total}` : ''}
                  </>
                ) : failed ? (
                  <span className="warning">{failed} 个来源待检查</span>
                ) : runtime.lastSuccess ? (
                  `${localDay(runtime.lastSuccess) === localDay(Date.now()) ? '' : shortDate(runtime.lastSuccess) + ' '}${clock(runtime.lastSuccess)} 更新`
                ) : (
                  '来源管理'
                )}
              </button>
              <button
                className="icon"
                aria-label={runtime.busy ? '停止刷新' : '立即刷新'}
                title={runtime.busy ? '停止刷新' : '立即刷新'}
                onClick={() => void update()}
              >
                {runtime.busy ? <Square size={14} /> : <RefreshCw size={16} />}
              </button>
              <span className="thin-rule" />
              <button
                className={'icon bell' + (unread ? ' has-unread' : '')}
                title={`提醒中心 · ${unread} 条未读`}
                aria-label="提醒中心"
                onClick={() => push({ kind: 'inbox' })}
              >
                <Bell size={18} />
              </button>
            </div>
          </header>
          {error && (
            <div className="error-line" role="alert">
              {error}
            </div>
          )}
          {pending && (
            <button
              className="pending"
              onClick={() => {
                void load()
                main.current?.scrollTo({ top: 0 })
              }}
            >
              {report?.added ? `有 ${report.added} 件新事` : '来源已刷新'}，点击载入
            </button>
          )}
          {page === 'search' && (
            <div className="search-box">
              <Search size={19} />
              <input
                type="search"
                maxLength={300}
                ref={input}
                value={search}
                placeholder="搜索标题、摘要或来源"
                aria-label="搜索本机资讯"
                onChange={e => setSearch(e.target.value)}
              />
              <button
                className="icon"
                title="关闭搜索"
                onClick={() => go(back.current.page, back.current.topicId)}
              >
                <X size={18} />
              </button>
            </div>
          )}
          {page === 'home' && !topic ? (
            <Home
              actions={actions}
              stories={stories}
              openPanel={settings}
              read={read}
              onboardingDone={done}
              refresh={update}
              more={() => void load(true)}
              canLoad={canLoad}
            />
          ) : page === 'briefs' ? (
            <Archive state={state} read={read} make={make} />
          ) : (
            <div className="reading-list">
              {page === 'history' && stories.length > 0 && (
                <div className="history-actions">
                  {confirmHistory ? (
                    <>
                      <span>确认清空阅读历史？收藏和追踪会保留。</span>
                      <button className="secondary" onClick={() => setConfirmHistory(false)}>
                        取消
                      </button>
                      <button
                        className="danger"
                        onClick={async () => {
                          await perform(api.clearHistory())
                          setConfirmHistory(false)
                          void load()
                        }}
                      >
                        确认清空
                      </button>
                    </>
                  ) : (
                    <button className="quiet" onClick={() => setConfirmHistory(true)}>
                      清空阅读历史
                    </button>
                  )}
                </div>
              )}
              {page === 'search' && (
                <p className="hint">
                  {search ? `搜索“${search}”` : '已收录的全部资讯'} · 包括已隐藏或被规则过滤的报道
                </p>
              )}
              {topic && (
                <div className="topic-summary">
                  <Sparkles size={16} />
                  <span>{topic.prompt || topic.include.join('、') || topic.name}</span>
                  <button className="quiet" onClick={() => settings('topics', topic.id)}>
                    调整规则
                  </button>
                </div>
              )}
              {stories
                .filter(s => !topic || (!s.dismissedAt && !s.excluded))
                .map(s => (
                  <div key={s.id} className="library-entry">
                    <StoryCard
                      story={s}
                      actions={actions}
                      hint={
                        page === 'history' && s.readAt
                          ? `${shortDate(s.readAt)} 阅读`
                          : page === 'saved' && s.savedAt
                            ? `${shortDate(s.savedAt)} 收藏`
                            : undefined
                      }
                    />
                    {page === 'dismissed' && (
                      <button
                        className="quiet"
                        onClick={async () => {
                          await act(s.id, 'dismiss', false)
                          void load()
                        }}
                      >
                        <Undo2 size={15} />
                        恢复推荐
                      </button>
                    )}
                    {page === 'tracked' && s.progress.at(-1) && (
                      <button className="latest-progress" onClick={() => void open(s.id)}>
                        <Radio size={15} />
                        最新进展：{s.progress.at(-1)?.title}
                      </button>
                    )}
                  </div>
                ))}
              {canLoad && (
                <button className="secondary load-more" onClick={() => void load(true)}>
                  加载更多
                </button>
              )}
              {!loading &&
                !stories.length &&
                (page === 'home' ? (
                  <Empty title="尚未找到匹配的报道" detail="可以扩大规则范围，或启用主动搜索来查找公开报道。">
                    <button className="secondary" onClick={() => settings('sources')}>
                      管理来源
                    </button>
                  </Empty>
                ) : (
                  <Empty title={empties[page][0]} detail={empties[page][1]} />
                ))}
            </div>
          )}
        </div>
      </main>
      {layers.map((l, i) =>
        l.kind === 'curate' ? (
          <Curate
            key={i}
            state={state}
            stories={stories}
            close={finish}
            configure={() => {
              close()
              settings('models')
            }}
            finish={text => {
              if (layersRef.current.at(-1)?.kind === 'curate') {
                close()
                void refresh(true)
                message(text)
              } else {
                setPending(true)
                void refresh()
              }
            }}
          />
        ) : l.kind === 'story' ? (
          <Reader
            key={i}
            story={l.story}
            actions={actions}
            close={finish}
            replace={story => {
              replace(story)
              void refresh()
            }}
            configure={() => settings('models')}
          />
        ) : l.kind === 'brief' ? (
          <BriefReader
            key={i}
            brief={state.briefs.find(b => b.id === l.brief.id && b.createdAt === l.brief.createdAt) ?? l.brief}
            open={open}
            close={finish}
          />
        ) : l.kind === 'inbox' ? (
          <Inbox
            key={i}
            notices={state.notices}
            close={finish}
            readAll={async () => {
              await perform(api.markNotices())
              await refresh()
            }}
            select={async n => {
              await perform(api.markNotices(n.id))
              await refresh()
              await target(n)
            }}
          />
        ) : (
          <Preferences
            key={i}
            panel={l.panel}
            state={state}
            close={finish}
            perform={perform}
            refresh={refresh}
            jump={settings}
            topicId={l.topicId}
            toast={toast}
            dismissed={() => {
              close()
              go('dismissed')
            }}
          />
        ),
      )}
      {(toast || making) && !layers.length && (
        <div className="toast" role="status">
          {making ? <Sparkles size={16} /> : <Check size={16} />}
          {making ? '正在整理简报…' : toast}
        </div>
      )}
    </div>
  )
}
