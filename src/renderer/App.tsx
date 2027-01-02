import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
  ListFilter,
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
} from 'lucide-react'
import type { Action, Brief, FocusTarget, Mode, Notice, Query, Runtime, State, Story } from '../shared/types.ts'
import { clock, localDay } from '../shared/edition.ts'
import type { Panel } from './panel-types.ts'
import { api, Close, dateText, Empty, messageOf, Modal, shortDate, StoryCard, type Actions } from './common.tsx'
import { Home } from './Home.tsx'
import { Reader, BriefReader } from './Reader.tsx'
import { Preferences } from './Preferences.tsx'
import { Curate } from './Curate.tsx'
import { VersionButton } from './Updates.tsx'
import { SearchView, type SearchControls } from './SearchView.tsx'

type Page = Mode | 'briefs'
type Route = { page: Page; topicId?: string; unreadOnly?: boolean }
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
const empties: Record<Exclude<Page, 'home' | 'briefs' | 'search'>, [string, string]> = {
  tracked: ['还没有追踪的事件', '打开报道，点“追踪”。有新进展时，会和原事件一起保存在这里。'],
  saved: ['把想回看的报道留在这里', '在列表或文章顶部点击书签，离线也能读。'],
  history: ['还没有阅读记录', '读过的报道会按最近打开的时间排列。'],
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

function visibleStories(stories: Story[], route: Route) {
  switch (route.page) {
    case 'home':
      return stories.filter(s => !s.dismissedAt && !s.excluded && (!route.unreadOnly || !s.readAt))
    case 'saved':
      return stories.filter(s => s.savedAt).sort((a, b) => b.savedAt! - a.savedAt!)
    case 'tracked':
      return stories.filter(s => s.trackedAt).sort((a, b) => b.updatedAt - a.updatedAt)
    case 'dismissed':
      return stories.filter(s => s.dismissedAt).sort((a, b) => b.dismissedAt! - a.dismissedAt!)
    case 'history':
      return stories.filter(s => s.readAt).sort((a, b) => b.readAt! - a.readAt!)
    default:
      return stories
  }
}

export function App() {
  const [state, setState] = useState<State>()
  const [route, setRoute] = useState<Route>({ page: 'home' })
  const [stories, setStories] = useState<Story[]>([])
  const visible = useMemo(() => visibleStories(stories, route), [stories, route])
  const [loading, setLoading] = useState(true)
  const [canLoad, setCanLoad] = useState(false)
  const [layers, setLayers] = useState<Layer[]>([])
  const [searching, setSearching] = useState(false)
  const [toast, setToast] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState('')
  const [confirmHistory, setConfirmHistory] = useState(false)
  const [making, setMaking] = useState(false)
  const main = useRef<HTMLElement>(null)
  const cursor = useRef<Query['after']>(undefined),
    querySerial = useRef(0),
    serial = useRef(0)
  const routeRef = useRef(route)
  routeRef.current = route
  const searchRef = useRef<SearchControls>(null)
  const itemsRef = useRef(stories)
  itemsRef.current = visible
  const layersRef = useRef(layers)
  layersRef.current = layers
  const back = useRef<{ scroll: number; focus: HTMLElement | null } | undefined>(undefined)
  const [searchRefreshed, setSearchRefreshed] = useState(false)
  const resume = useRef<{ index: number; top: number; route: Route } | undefined>(undefined)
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
        unreadOnly: r.unreadOnly,
        limit,
        after: append ? cursor.current : undefined,
      }
      const list = await perform(api.list(q))
      if (current !== querySerial.current) return
      if (list) {
        setStories(prev => (append ? [...new Map([...prev, ...list].map(s => [s.id, s])).values()] : list))
        const last = list.at(-1)
        if (last) {
          const sort =
            r.page === 'history'
              ? last.readAt
              : r.page === 'saved'
                ? last.savedAt
                : r.page === 'dismissed'
                  ? last.dismissedAt
                  : r.page === 'tracked'
                    ? last.updatedAt
                    : last.time
          cursor.current = { id: last.id, sort: sort ?? last.time }
        } else cursor.current = undefined
        setCanLoad(list.length === limit)
        if (!append) setPending('')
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
  const go = useCallback((page: Page, topicId?: string, unreadOnly = false) => {
    if (page === 'search') {
      if (searchRef.current) return searchRef.current.select()
      back.current = {
        scroll: main.current?.scrollTop ?? 0,
        focus: document.activeElement as HTMLElement | null,
      }
      main.current?.scrollTo({ top: 0 })
      setSearchRefreshed(false)
      setSearching(true)
      return
    }
    back.current = undefined
    setSearching(false)
    setConfirmHistory(false)
    setStories([])
    setCanLoad(false)
    setLoading(true)
    setRoute({ page, topicId, unreadOnly })
    setPending('')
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
  const replace = useCallback((story: Story, action?: Action) => {
    // Keep the rendered edition stable: new learned scores are applied on the next explicit load.
    searchRef.current?.replace(story)
    const page = routeRef.current.page
    setStories(list => {
      if (!list.some(s => s.id === story.id)) {
        if (
          (action === 'read' && page === 'history') ||
          (action === 'save' && page === 'saved' && story.savedAt) ||
          (action === 'track' && page === 'tracked' && story.trackedAt) ||
          (action === 'dismiss' && page === 'dismissed' && story.dismissedAt)
        )
          return [story, ...list]
        return list
      }
      return list.map(s =>
        s.id === story.id
          ? {
              ...s,
              savedAt: story.savedAt,
              readAt: story.readAt,
              // Tracking affects the front-page ranking. Keep this edition in place
              // until its next load so the reader can return to the same headline.
              trackedAt: page === 'home' && !routeRef.current.topicId ? s.trackedAt : story.trackedAt,
              dismissedAt: story.dismissedAt,
              origins: story.origins,
              digest: story.digest,
              snippet: story.snippet,
              title: story.title,
              excerpt: story.excerpt,
            }
          : s,
      )
    })
    setLayers(prev =>
      prev.map(l => (l.kind === 'story' && l.story.id === story.id ? { kind: 'story', story } : l)),
    )
  }, [])
  const act: Actions['act'] = useCallback(
    async (id, action, active) => {
      const updated = await perform(api.act({ id, action, active }))
      if (!updated) return
      replace(updated, action)
      if (action !== 'read') void refresh()
    },
    [perform, replace, refresh],
  )
  const open = useCallback(
    async (id: string) => {
      const current = routeRef.current
      if (current.unreadOnly && !searchRef.current && !layersRef.current.length && main.current) {
        const cards = [...main.current.querySelectorAll<HTMLElement>('[data-story]')]
        const index = cards.findIndex(el => el.dataset.story === id)
        if (index >= 0)
          resume.current = { index, top: cards[index].getBoundingClientRect().top, route: current }
      }
      const story = await perform(api.act({ id, action: 'read', active: true }))
      if (!story) {
        resume.current = undefined
        return
      }
      replace(story, 'read')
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
    let busy = false,
      collected = false,
      translated = false
    const updateOpenStory = (saved: string[]) => {
      const ids = new Set(
        layersRef.current.flatMap(l =>
          l.kind === 'story' && l.story.origins.some(o => saved.includes(o.id)) ? [l.story.id] : [],
        ),
      )
      for (const id of ids)
        void api
          .story(id)
          .then(item => {
            const top = layersRef.current.find(l => l.kind === 'story' && l.story.id === id)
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
      const r = routeRef.current
      const paged = itemsRef.current.length > (r.page === 'home' && !r.topicId ? 300 : 80)
      const waiting =
        paged || Boolean(searchRef.current) || !viewingModels || (main.current?.scrollTop ?? 0) > 5
      if (runtime.translatedIds) {
        translated = true
        updateOpenStory(runtime.translatedIds)
      }
      if (runtime.collected) collected = true
      // While fetching, surface the first local results or the completed source
      // batch. Translation progress need not retrieve all 300 stories again.
      if (
        runtime.busy &&
        !waiting &&
        (runtime.collected || (empty && runtime.done > 0 && !translated && !collected))
      )
        void load()
      if (!runtime.busy) {
        if (busy && waiting && (!empty || searchRef.current) && (collected || translated)) {
          setSearchRefreshed(false)
          setPending(
            collected
              ? runtime.report?.added
                ? `有 ${runtime.report.added} 件新事`
                : '来源已刷新'
              : '译文已更新',
          )
        }
        void refresh((empty && !searchRef.current) || (busy && !waiting && (collected || translated)))
        collected = false
        translated = false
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
    const timer = window.setTimeout(() => void load(), 0)
    return () => {
      window.clearTimeout(timer)
      querySerial.current++
    }
  }, [route, load])
  useLayoutEffect(() => {
    if (searching || !back.current) return
    const { scroll, focus } = back.current
    back.current = undefined
    main.current?.scrollTo({ top: scroll })
    if (focus?.isConnected) focus.focus({ preventScroll: true })
    else main.current?.querySelector<HTMLElement>('[data-story],button')?.focus({ preventScroll: true })
  }, [searching])
  useLayoutEffect(() => {
    if (layers.length || !resume.current || !main.current) return
    const { index, top, route: previous } = resume.current
    resume.current = undefined
    if (route !== previous || searching) return
    // The article just read has left the unread list. Put its successor where it
    // was so that keyboard reading can continue without returning to the toolbar.
    const cards = main.current.querySelectorAll<HTMLElement>('[data-story]')
    const next = cards[Math.min(index, cards.length - 1)]
    if (next) {
      next.focus({ preventScroll: true })
      main.current.scrollBy({ top: next.getBoundingClientRect().top - top })
    } else main.current.querySelector<HTMLElement>('.load-more,.empty button,.unread-filter')?.focus()
  }, [layers.length, route, searching])
  useEffect(() => {
    if (route.unreadOnly && !loading && !searching && !layers.length && !visible.length && canLoad)
      void load(true)
  }, [route, loading, searching, layers.length, visible.length, canLoad, load])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (layersRef.current.length) return
      if (e.ctrlKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        go('search')
      }
      if (e.key === 'Escape' && searchRef.current && !e.isComposing && !e.repeat) {
        e.preventDefault()
        setSearching(false)
      }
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

  const actions: Actions = { state, open, act }
  const runtime = state.runtime
  const topic = state.topics.find(t => t.id === route.topicId)
  const page = route.page
  const unreadEmpty =
    route.unreadOnly && !loading && !canLoad && !visible.length ? (
      <Empty title="暂无未读资讯" detail="可以回看已读的内容，或稍后刷新。">
        <button className="secondary" onClick={() => go('home', route.topicId)}>
          查看全部
        </button>
      </Empty>
    ) : null
  const label = searching ? '搜索资讯' : topic?.name || sections.find(([id]) => id === page)?.[1] || '不感兴趣'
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
    else if (!visible.length) void update()
    else void make('morning')
  }
  const finish = () => {
    const top = layers.at(-1)
    close()
    if (top?.kind === 'story' && layers.length === 1 && page === 'home' && !searching && top.story.dismissedAt)
      message('已从推荐中隐藏，可在阅读偏好里恢复。')
    if (top?.kind === 'settings') void refresh()
  }
  return (
    <div className={'shell' + (state.prefs.collapsed ? ' narrow' : '')}>
      <Sidebar
        state={state}
        route={searching ? { page: 'search' } : route}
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
              <h1 title={label}>{label}</h1>
              {!searching && topic && (
                <button className="icon" title="编辑关注规则" onClick={() => settings('topics', topic.id)}>
                  <SquarePen size={16} />
                </button>
              )}
            </div>
            <div className="top-actions">
              {!searching && page === 'home' && (
                <button
                  className="quiet unread-filter"
                  aria-pressed={!!route.unreadOnly}
                  title={route.unreadOnly ? '显示已读和未读资讯' : '仅显示尚未打开的资讯'}
                  onClick={() => go('home', route.topicId, !route.unreadOnly)}
                >
                  {route.unreadOnly ? <Check size={15} /> : <ListFilter size={15} />}
                  只看未读
                </button>
              )}
              {!searching &&
                page === 'home' &&
                (state.prefs.split ? state.prefs.fast : state.prefs.ai).enabled && (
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
          {pending && (!searching || !searchRefreshed) && (
            <button
              className="pending"
              onClick={() => {
                if (searchRef.current) {
                  setSearchRefreshed(true)
                  searchRef.current.reload()
                } else void load()
                main.current?.scrollTo({ top: 0 })
              }}
            >
              {pending}，点击载入
            </button>
          )}
          {searching && <SearchView ref={searchRef} actions={actions} close={() => setSearching(false)} />}
          <div hidden={searching}>
            {page === 'home' && !topic ? (
              <Home
                actions={actions}
                stories={visible}
                openPanel={settings}
                read={read}
                onboardingDone={done}
                refresh={update}
                more={() => void load(true)}
                canLoad={canLoad}
                empty={unreadEmpty}
                loading={loading}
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
                {topic && (
                  <div className="topic-summary">
                    <Sparkles size={16} />
                    <span>{topic.prompt || topic.include.join('、') || topic.name}</span>
                    <button className="quiet" onClick={() => settings('topics', topic.id)}>
                      调整规则
                    </button>
                  </div>
                )}
                {visible.map(s => (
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
                      <button className="quiet" onClick={() => void act(s.id, 'dismiss', false)}>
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
                  !visible.length &&
                  (unreadEmpty ??
                    (page === 'home' ? (
                      <Empty title="尚未找到匹配的报道或帖子" detail="可以调整关键词、报道语言或来源范围。">
                        <button className="secondary" onClick={() => settings('sources')}>
                          管理来源
                        </button>
                      </Empty>
                    ) : (
                      page !== 'search' && <Empty title={empties[page][0]} detail={empties[page][1]} />
                    )))}
              </div>
            )}
          </div>
        </div>
      </main>
      {layers.map((l, i) =>
        l.kind === 'curate' ? (
          <Curate
            key={i}
            state={state}
            stories={visible}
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
                setPending('整理已完成')
                void refresh()
              }
            }}
          />
        ) : l.kind === 'story' ? (
          <Reader
            key={i}
            story={l.story}
            topicId={searching ? undefined : route.topicId}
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
