import { useCallback, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { Search, X } from 'lucide-react'
import type { Story } from '../shared/types.ts'
import { api, Empty, messageOf, StoryCard, type Actions } from './common.tsx'

export type SearchControls = {
  select: () => void
  replace: (story: Story) => void
  reload: () => void
}

const pageSize = 80

/** Search has a separate lifetime from the edition underneath. Keep the active
 * query and the result list in sync even while a previous IPC call is in flight. */
export function SearchView({
  actions,
  close,
  ref,
}: {
  actions: Actions
  close: () => void
  ref: Ref<SearchControls>
}) {
  const input = useRef<HTMLInputElement>(null)
  const serial = useRef(0)
  const cursor = useRef<{ id: string; sort: number } | undefined>(undefined)
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<Story[]>([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [more, setMore] = useState(false)
  const load = useCallback(
    async (append = false) => {
      const request = ++serial.current
      setBusy(true)
      setError('')
      try {
        const list = await api.list({
          mode: 'search',
          q: query.trim(),
          limit: pageSize,
          after: append ? cursor.current : undefined,
        })
        if (serial.current !== request) return
        setItems(previous =>
          append ? [...new Map([...previous, ...list].map(s => [s.id, s])).values()] : list,
        )
        const last = list.at(-1)
        cursor.current = last ? { id: last.id, sort: last.time } : undefined
        setMore(list.length === pageSize)
      } catch (e) {
        if (serial.current === request) setError(messageOf(e))
      } finally {
        if (serial.current === request) setBusy(false)
      }
    },
    [query],
  )

  useImperativeHandle(
    ref,
    () => ({
      select: () => input.current?.select(),
      replace: story => setItems(list => list.map(s => (s.id === story.id ? story : s))),
      reload: () => void load(),
    }),
    [load],
  )
  useLayoutEffect(() => {
    const timer = window.setTimeout(() => void load(), query ? 160 : 0)
    return () => {
      window.clearTimeout(timer)
      serial.current++
    }
  }, [load, query])

  return (
    <>
      <div className="search-box">
        <Search size={19} />
        <input
          type="search"
          maxLength={300}
          ref={input}
          autoFocus
          value={query}
          placeholder="搜索标题、摘要或来源"
          aria-label="搜索本机资讯"
          onChange={e => {
            setQuery(e.target.value)
            setItems([])
            setMore(false)
            setError('')
            setBusy(true)
          }}
        />
        <button className="icon" title="关闭搜索" onClick={close}>
          <X size={18} />
        </button>
      </div>
      <div className="reading-list" aria-busy={busy}>
        <p className="hint" role="status">
          {busy && !items.length
            ? '正在检索本机资讯…'
            : query.trim()
              ? `搜索“${query.trim()}”`
              : '已收录的全部资讯'}{' '}
          · 包括已隐藏或被规则过滤的报道
        </p>
        {items.map(s => (
          <div key={s.id} className="library-entry">
            <StoryCard story={s} actions={actions} />
          </div>
        ))}
        {error ? (
          <div className="error-line" role="alert">
            {error}{' '}
            <button className="quiet" onClick={() => void load(!!items.length)}>
              重试
            </button>
          </div>
        ) : more ? (
          <button className="secondary load-more" disabled={busy} onClick={() => void load(true)}>
            加载更多
          </button>
        ) : (
          !busy &&
          !items.length && (
            <Empty title="没有匹配的报道" detail="试着缩短关键词，或搜索原文标题、来源和摘要。" />
          )
        )}
      </div>
    </>
  )
}
