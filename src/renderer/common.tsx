import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Bookmark, ChevronRight, MessageCircle, Newspaper, X } from 'lucide-react'
import type { Action, Story, Origin, State } from '../shared/types.ts'
import { localDay, previewText, clock } from '../shared/edition.ts'

export const api = window.zhaowen
export const monthDay = (time: number) => {
  const d = new Date(time)
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
}
export function dateText(time: number, weekday = false) {
  const d = new Date(time)
  return `${d.getFullYear()} 年 ${monthDay(time)}${weekday ? `　星期${'日一二三四五六'[d.getDay()]}` : ''}`
}
export function shortDate(time: number) {
  return localDay(Date.now()) === localDay(time)
    ? clock(time)
    : new Date().getFullYear() === new Date(time).getFullYear()
      ? monthDay(time)
      : localDay(time)
}
export const when = (o: Origin) =>
  o.publishedAt
    ? o.dateOnly
      ? monthDay(o.publishedAt)
      : shortDate(o.publishedAt)
    : `${shortDate(o.discoveredAt)} 发现`
export const summary = (s: Story) => previewText(s)
export function messageOf(e: unknown) {
  if (e instanceof Error || (e && typeof e === 'object' && 'message' in e))
    return String(e.message)
      .replace(/^(?:Error: )+/, '')
      .slice(0, 200)
  return '操作未能完成，请稍后重试。'
}
export type Actions = {
  state: State
  open: (id: string) => void
  act: (id: string, action: Action, active: boolean) => Promise<void>
}

export function Modal({
  label,
  close,
  className = '',
  children,
}: {
  label: string
  close: () => void
  className?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const latestClose = useRef(close)
  latestClose.current = close
  useLayoutEffect(() => {
    const dialog = ref.current!,
      source = document.activeElement as HTMLElement | null
    dialog.showModal()
    dialog.querySelector<HTMLElement>('[data-initial],.close-modal')?.focus({ preventScroll: true })
    // An asynchronously disabled or removed control can leave focus on the document body.
    // Handle Esc for the topmost dialog even while Chromium is transferring focus.
    const key = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' ||
        e.isComposing ||
        e.repeat ||
        e.defaultPrevented ||
        [...document.querySelectorAll('dialog[open]')].at(-1) !== dialog
      )
        return
      e.preventDefault()
      e.stopImmediatePropagation()
      latestClose.current()
    }
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      dialog.close()
      source?.focus({ preventScroll: true })
    }
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={label}
      className={'modal ' + className}
      onCancel={e => {
        e.preventDefault()
        close()
      }}
      onClick={e => {
        if (e.target === e.currentTarget) {
          const rect = e.currentTarget.getBoundingClientRect()
          if (
            e.clientX < rect.left ||
            e.clientX > rect.right ||
            e.clientY < rect.top ||
            e.clientY > rect.bottom
          )
            close()
        }
      }}
    >
      {children}
    </dialog>
  )
}
export function Close({ onClick }: { onClick: () => void }) {
  return (
    <button className="icon close-modal" title="关闭（Esc）" aria-label="关闭" onClick={onClick}>
      <X size={19} />
    </button>
  )
}
export function SourceMark({ origin }: { origin: Origin }) {
  const symbols: Record<string, string> = {
    openai: 'O',
    ithome: 'IT',
    'ars-technica': 'ars',
    'hacker-news': 'Y',
    oschina: 'OS',
    'the-verge': 'V',
    'infoq-cn': 'Q',
    sspai: 'π',
    'arxiv-cs-ai': 'χ',
  }
  return (
    <span className={`source-mark kind-${origin.kind} origin-${origin.sourceId}`} aria-hidden="true">
      {symbols[origin.sourceId] || origin.sourceName.slice(0, 1)}
    </span>
  )
}
export function Byline({ story, date = false }: { story: Story; date?: boolean }) {
  const o = story.origins[0]
  const count = new Set(story.origins.map(x => x.sourceId)).size
  return (
    <div className="byline">
      <SourceMark origin={o} />
      <span className="source-label">{o.sourceName}</span>
      {count > 1 && <span>等 {count} 个来源</span>}
      {(o.kind === 'D' || o.kind === 'E') && <span className="post-kind">社区帖</span>}
      {date && (
        <>
          <span className="thin-rule" />
          <span>
            {dateText(story.time)}
            {!o.publishedAt && ' 发现'}
          </span>
        </>
      )}
    </div>
  )
}
export function Cover({ id, large = false, source }: { id: string; large?: boolean; source: string }) {
  const [data, set] = useState<string>()
  const [hidden, hide] = useState(false)
  const [zoom, setZoom] = useState(false)
  const [retry, refresh] = useState(0)
  const anchor = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const online = () => {
      if (!data) {
        hide(false)
        refresh(n => n + 1)
      }
    }
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [data])
  useEffect(() => {
    let live = true
    const observer = new IntersectionObserver(
      entries => {
        if (!entries.some(e => e.isIntersecting)) return
        observer.disconnect()
        void api
          .image(id)
          .then(value => {
            if (live) {
              if (value) set(value)
              else hide(true)
            }
          })
          .catch(() => {
            if (live) hide(true)
          })
      },
      { rootMargin: '300px' },
    )
    if (anchor.current) observer.observe(anchor.current)
    return () => {
      live = false
      observer.disconnect()
    }
  }, [id, retry])
  if (hidden) return null
  return (
    <div ref={anchor} className={large ? 'article-image' : 'news-image'}>
      {data && (
        <img
          decoding="async"
          src={data}
          alt={`${source} 提供的配图`}
          onError={() => {
            hide(true)
            set(undefined)
            void api.discardImage(id).catch(() => {})
          }}
        />
      )}
      {data && large && (
        <>
          <button className="expand-photo" aria-label="放大配图" onClick={() => setZoom(true)}>
            ⛶
          </button>
          <small>图源：{source}</small>
        </>
      )}
      {zoom && data && (
        <Modal label="查看配图" className="photo-modal" close={() => setZoom(false)}>
          <Close onClick={() => setZoom(false)} />
          <img src={data} alt={source} />
        </Modal>
      )}
    </div>
  )
}
export function BookmarkButton({ story, act }: { story: Story; act: Actions['act'] }) {
  const label = story.savedAt ? '取消收藏' : '收藏'
  return (
    <button
      className={'icon save' + (story.savedAt ? ' chosen' : '')}
      title={label}
      aria-label={label}
      aria-pressed={Boolean(story.savedAt)}
      onClick={() => void act(story.id, 'save', !story.savedAt)}
    >
      <Bookmark size={18} fill={story.savedAt ? 'currentColor' : 'none'} />
    </button>
  )
}
type StoryCardProps = {
  story: Story
  actions: Actions
  variant?: 'full' | 'quick' | 'compact'
  hint?: string
}

// A progress tick updates the toolbar, not every visible story. Pass just the
// preferences and callbacks the row uses to avoid retaining full state snapshots.
export function StoryCard({ actions, ...props }: StoryCardProps) {
  return <StoryRow {...props} open={actions.open} act={actions.act} images={actions.state.prefs.images} />
}

const StoryRow = memo(function StoryRow({
  story,
  open,
  act,
  images,
  variant = 'full',
  hint,
}: Omit<StoryCardProps, 'actions'> & Pick<Actions, 'open' | 'act'> & { images: boolean }) {
  const origin = story.origins[0]
  const image = story.origins.find(o => o.id === story.imageId)
  const post = story.origins.find(o => o.sourceId !== origin.sourceId && (o.kind === 'D' || o.kind === 'E'))
  const postTitle = post?.translation?.title ?? post?.title
  const preview = summary(story)
  return (
    <article className={`story-item ${variant}${story.readAt ? ' was-read' : ''}`}>
      <button className="story-hit" data-story={story.id} onClick={() => open(story.id)}>
        {variant === 'full' && images && image && (
          <Cover key={image.id} id={image.id} source={image.sourceName} />
        )}
        <div className="story-body">
          <div className="meta-row">
            <Byline story={story} />
            <span className="story-date">{hint || when(origin)}</span>
          </div>
          <h3>{story.title}</h3>
          {preview && preview !== story.title && <p>{preview}</p>}
          {post && (
            <span className="post-source">
              <MessageCircle size={13} aria-hidden="true" />
              <span>
                {post.sourceName}
                {postTitle !== story.title && postTitle !== origin.title && `：${postTitle}`}
              </span>
            </span>
          )}
          {(story.digest || story.snippet || origin.translation) && (
            <span className="ai-note">
              {story.digest ? 'AI 解读' : origin.translation ? '中文译文' : 'AI 快讯'}
            </span>
          )}
          {story.conflicting ? (
            <span className="caution">来源说法不一</span>
          ) : story.uncertain ? (
            <span className="caution">含未确认信息</span>
          ) : null}
          {story.trackedAt && story.progress.length > 0 && (
            <span className="progress-note">{story.progress.length} 条后续</span>
          )}
        </div>
        {variant === 'compact' && <ChevronRight size={16} />}
      </button>
      {variant !== 'quick' && <BookmarkButton story={story} act={act} />}
    </article>
  )
})
export function Empty({ title, detail, children }: { title: string; detail: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Newspaper aria-hidden size={26} strokeWidth={1.4} />
      <h3>{title}</h3>
      <p>{detail}</p>
      {children}
    </div>
  )
}
