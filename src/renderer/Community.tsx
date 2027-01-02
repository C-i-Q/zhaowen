import { useEffect, useState } from 'react'
import { ExternalLink, Languages, MessagesSquare } from 'lucide-react'
import type { Discussion, Origin } from '../shared/types.ts'
import { api, messageOf, shortDate } from './common.tsx'

const statusText = {
  ready: '',
  external: '请前往原站阅读评论。',
  offline: '当前离线。',
  disabled: '来源已停用。',
  limited: '评论请求已限流，请稍后再看。',
  denied: '平台限制访问，暂时无法读取评论。',
  failed: '暂时无法更新评论。',
}
const shares = new Map([
  ['x', 'X'],
  ['reddit', 'Reddit'],
  ['youtube', 'YouTube'],
])

export function communityOrigins(origins: Origin[]) {
  const unique = new Map<string, Origin>()
  for (const o of origins) {
    if (o.kind !== 'D' && o.kind !== 'E') continue
    const key = o.sourceId === 'hacker-news' || shares.has(o.sourceId) ? `hn:${o.externalId}` : o.id
    if (!unique.has(key) || shares.has(o.sourceId)) unique.set(key, o)
  }
  return [...unique.values()]
}

export function PostDiscussion({
  origin,
  offline,
  automatic,
}: {
  origin: Origin
  offline: boolean
  automatic: boolean
}) {
  const [data, setData] = useState<Discussion>()
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [retry, setRetry] = useState(0)
  const [translations, setTranslations] = useState<Map<string, string>>(new Map())
  const [originals, setOriginals] = useState(false)
  const [translationStatus, setTranslationStatus] = useState('')
  const display = (text: string) => (originals ? text : (translations.get(text) ?? text))
  const share = shares.get(origin.sourceId)
  useEffect(() => {
    let active = true
    setError('')
    void api.discussion(origin.id).then(
      value => {
        if (active) setData(value)
      },
      e => {
        if (active) setError(messageOf(e))
      },
    )
    return () => {
      active = false
    }
  }, [origin.id, offline, retry])
  useEffect(() => {
    if (!data || (!data.post && !data.comments.length)) return
    let active = true
    setTranslationStatus(automatic && !offline ? '正在翻译讨论…' : '')
    void api.translateDiscussion(origin.id).then(
      result => {
        if (!active) return
        setTranslations(new Map(result.translations.map(row => [row.original, row.text])))
        setTranslationStatus(result.message ?? '')
      },
      () => {
        if (active) setTranslationStatus('译文暂时不可用，已保留原文。')
      },
    )
    return () => {
      active = false
    }
  }, [origin.id, data, automatic, offline])
  const comments = data?.comments ?? []
  const external = data?.status === 'external'
  const canRetry = !offline && (error || data?.status === 'failed' || data?.status === 'offline')
  async function open(original: boolean) {
    setError('')
    try {
      if (original) await api.openOriginal(origin.id)
      else await api.openDiscussion(origin.id)
    } catch (e) {
      setError(messageOf(e))
    }
  }
  return (
    <section className="reading-section discussion" aria-label={`${origin.sourceName} 讨论`}>
      {(translations.size > 0 || translationStatus) && (
        <div className="between discussion-translation">
          <span className="attribution" role="status">
            {translationStatus || (originals ? '讨论原文' : '简体中文译文 · 已保存到本机')}
          </span>
          {translations.size > 0 && (
            <button className="quiet translate" onClick={() => setOriginals(!originals)}>
              <Languages size={15} />
              {originals ? '查看讨论译文' : '查看讨论原文'}
            </button>
          )}
        </div>
      )}
      {data?.post && (
        <div className="embedded-post">
          <div className="between">
            <b>X 原帖 · {data.post.author}</b>
            <button className="quiet" onClick={() => void open(true)}>
              打开原帖 <ExternalLink size={14} />
            </button>
          </div>
          <p dir="auto">{display(data.post.text)}</p>
        </div>
      )}
      {data?.message && <p className="attribution">{data.message}</p>}
      <div className="between discussion-heading">
        <h2>
          <MessagesSquare size={17} />
          社区讨论
        </h2>
        <button className="quiet" onClick={() => void open(false)}>
          {external ? '前往原站' : share || origin.sourceId === 'hacker-news' ? '打开 HN 讨论' : '打开讨论'}{' '}
          <ExternalLink size={14} />
        </button>
      </div>
      {share && (
        <p className="attribution">
          标题和讨论来自 Hacker News。
          <button className="quiet" onClick={() => void open(true)}>
            查看 {share} 原帖及回复 <ExternalLink size={13} />
          </button>
        </p>
      )}
      {!data && !error && (
        <p className="attribution" role="status">
          正在读取公开讨论…
        </p>
      )}
      {error && (
        <p className="attribution" role="alert">
          {error}
        </p>
      )}
      {data && (
        <>
          {!share && !external && (
            <p className="attribution">
              来自 {data.platform}
              {data.fetchedAt ? ` · ${shortDate(data.fetchedAt)} 读取` : ''}
            </p>
          )}
          {data.status !== 'ready' && (
            <p className="attribution" role="status">
              {statusText[data.status]}
              {comments.length || data.post ? ' 显示已保存的内容。' : ''}
            </p>
          )}
          {data.status === 'ready' && !comments.length && <p className="attribution">本次没有读到公开评论。</p>}
          {comments.length > 0 && (
            <ol className="community-replies">
              {comments.slice(0, expanded ? 10 : 3).map((reply, i) => (
                <li key={i}>
                  <div>
                    <b dir="auto">{reply.author}</b>
                    {reply.time && <time>{shortDate(reply.time)}</time>}
                  </div>
                  <p dir="auto">{display(reply.text)}</p>
                </li>
              ))}
            </ol>
          )}
          {comments.length > 3 && (
            <button className="quiet" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? '收起评论' : `展开其余 ${comments.length - 3} 条评论`}
            </button>
          )}
        </>
      )}
      {canRetry && (
        <button
          className="quiet"
          onClick={() => {
            setData(undefined)
            setRetry(n => n + 1)
          }}
        >
          重新读取
        </button>
      )}
    </section>
  )
}
