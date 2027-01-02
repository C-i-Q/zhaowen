import { useState } from 'react'
import {
  BookOpen,
  Check,
  ChevronRight,
  ExternalLink,
  Languages,
  Radio,
  Sparkles,
  Sunrise,
  Sunset,
  ThumbsDown,
  Undo2,
} from 'lucide-react'
import type { Brief, Claim, Origin, Story } from '../shared/types.ts'
import { kinds } from '../shared/types.ts'
import {
  api,
  BookmarkButton,
  Byline,
  Close,
  Cover,
  dateText,
  messageOf,
  Modal,
  SourceMark,
  summary,
  when,
  type Actions,
} from './common.tsx'
import { clock, shortExcerpt } from '../shared/edition.ts'
import { isForeign } from '../shared/language.ts'
import { communityOrigins, PostDiscussion } from './Community.tsx'

function Referenced({ claim, origins }: { claim: Claim; origins: Origin[] }) {
  return (
    <p>
      {claim.text}
      {claim.refs.map(id => {
        const index = origins.findIndex(o => o.id === id)
        if (index < 0) return null
        return (
          <button
            key={id}
            className="reference"
            aria-label={`查看出处 ${index + 1}`}
            title={origins[index].sourceName}
            onClick={e =>
              e.currentTarget
                .closest('dialog')
                ?.querySelector<HTMLButtonElement>(`[data-ref="${index}"]`)
                ?.focus()
            }
          >
            [{index + 1}]
          </button>
        )
      })}
    </p>
  )
}

export function Reader({
  story: s,
  topicId,
  actions,
  close,
  replace,
  configure,
}: {
  story: Story
  topicId?: string
  actions: Actions
  close: () => void
  replace: (s: Story) => void
  configure: () => void
}) {
  const { act, state } = actions
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [highlight, setHighlight] = useState<number>()
  const [originals, setOriginals] = useState<string[]>([])
  const [translating, setTranslating] = useState('')
  const matches = state.topics.filter(t => s.topicIds.includes(t.id))
  const topic = (matches.find(t => t.id === topicId) ?? matches[0])?.name
  const origin = s.origins[0]
  const discussions = communityOrigins(s.origins)
  const hasExcerpt = s.origins.length > 1 || !!origin.excerpt || !discussions.length || !!s.digest
  const image = s.origins.find(o => o.id === s.imageId)
  const d = s.digest
  const translated = (o: Origin) => (o.translation && !originals.includes(o.id) ? o.translation : undefined)
  const showingOriginal = originals.includes(origin.id)
  const localTitle = showingOriginal ? origin.title : s.title
  const lead = showingOriginal ? shortExcerpt(origin.excerpt) : summary(s)
  async function toggle(o: Origin) {
    if (o.translation) {
      setOriginals(ids => (ids.includes(o.id) ? ids.filter(id => id !== o.id) : [...ids, o.id]))
      return
    }
    if (!state.prefs.ai.enabled) {
      configure()
      return
    }
    if (translating) return
    setTranslating(o.id)
    setError('')
    try {
      replace(await api.translate(o.id))
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setTranslating('')
    }
  }
  function translateButton(o: Origin) {
    if (!o.translation && !isForeign(o)) return null
    const reading = translated(o)
    const label =
      translating === o.id
        ? '正在翻译…'
        : reading
          ? '查看原文'
          : o.translation
            ? '查看译文'
            : state.prefs.ai.enabled
              ? '译为中文'
              : '配置翻译'
    const help = o.translation
      ? `译文已保存在本机 · ${o.translation.model}`
      : !state.prefs.ai.enabled
        ? '启用主要模型即可翻译'
        : state.runtime.offline
          ? '恢复联网后可翻译'
          : `将本篇标题和摘录发送给 ${state.prefs.ai.model}，使用一次模型额度`
    return (
      <button
        className="quiet translate"
        title={help}
        aria-label={label}
        onClick={() => void toggle(o)}
        disabled={
          !o.translation && (Boolean(translating) || busy || (state.runtime.offline && state.prefs.ai.enabled))
        }
      >
        <Languages size={16} />
        {label}
      </button>
    )
  }
  async function open(o: Origin) {
    setError('')
    try {
      await api.openOriginal(o.id)
    } catch (e) {
      setError(messageOf(e))
    }
  }
  async function analyze() {
    setBusy(true)
    setNotice('')
    setError('')
    try {
      replace(await api.analyze(s.id))
    } catch (e) {
      setNotice(`${messageOf(e)} 原文摘录仍可阅读。`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal label="阅读文章" close={close} className="reader">
      <header className="modal-tools">
        <div className="modal-name">
          <Sparkles size={17} />
          <b>{topic || d?.category || kinds[origin.kind]}</b>
        </div>
        <div className="tool-buttons">
          <button
            className={'follow' + (s.trackedAt ? ' active' : '')}
            aria-label={s.trackedAt ? '已追踪' : '追踪'}
            aria-pressed={!!s.trackedAt}
            title={s.trackedAt ? '停止追踪此事件' : '追踪后续进展'}
            onClick={() => void act(s.id, 'track', !s.trackedAt)}
          >
            {s.trackedAt ? <Check size={15} /> : <Radio size={15} />}
            {s.trackedAt ? '已追踪' : '追踪'}
          </button>
          <BookmarkButton story={s} act={act} />
          <button
            className="icon"
            aria-label="打开首篇原文"
            title="用系统浏览器打开首篇原文"
            onClick={() => void open(origin)}
          >
            <ExternalLink size={17} />
          </button>
          <span className="thin-rule" />
          <Close onClick={close} />
        </div>
      </header>
      {error && (
        <div className="error-line" role="alert">
          {error}
        </div>
      )}
      <div className={`reading-scroll size-${state.prefs.textSize}`} tabIndex={0}>
        <div className="article-content">
          <div className="between bilingual-meta">
            <Byline story={s} date />
            {translateButton(origin)}
          </div>
          <h1>{localTitle}</h1>
          {!showingOriginal && (d || (s.snippet && !origin.translation)) ? (
            <div className="lead">
              <Referenced claim={(d || s.snippet)!.summary} origins={s.origins} />
            </div>
          ) : (
            !discussions.length &&
            (d || s.origins.length > 1) &&
            lead &&
            lead !== localTitle && <p className="lead">{lead}</p>
          )}
          {translated(origin) && !d && (
            <p className="attribution translation-info">中文译文 · {origin.translation?.model}　已保存到本机</p>
          )}
          {(s.uncertain || s.conflicting) && (
            <p className="source-warning">
              {s.conflicting
                ? '不同来源的说法有出入，请对照下方原文。'
                : '报道含推测或尚未确认的信息，请留意后续。'}
            </p>
          )}
          {image && state.prefs.images && <Cover id={image.id} source={image.sourceName} large />}
          {hasExcerpt && (
            <div className="reading-section">
              <h2>
                <Sparkles size={17} />
                {d ? '读懂这件事' : '来源摘录'}
              </h2>
              {d ? (
                <>
                  {d.context.map((c, i) => (
                    <Referenced key={i} claim={c} origins={s.origins} />
                  ))}
                  {d.impact.length > 0 && <h3>可能的影响</h3>}
                  {d.impact.map((c, i) => (
                    <Referenced key={i} claim={c} origins={s.origins} />
                  ))}
                  <p className="attribution">由 {d.model} 根据所列材料整理，推断与翻译请对照原文。</p>
                </>
              ) : null}
              {d && <h2 className="original-excerpts">来源摘录</h2>}
              {s.origins.map((o, i) => {
                const display = translated(o) ?? o
                return (
                  <div key={o.id} className="source-text">
                    {(s.origins.length > 1 || d) && (
                      <div className="between">
                        <h3>{o.sourceName}</h3>
                        {i > 0 && translateButton(o)}
                      </div>
                    )}
                    {(s.origins.length > 1 || d) && <p className="quoted-title">{display.title}</p>}
                    {display.excerpt ? (
                      <p className="excerpt">{display.excerpt}</p>
                    ) : (
                      <p>此来源只提供了标题和链接。请点下方原文查看完整内容。</p>
                    )}
                    {translated(o) && (d || i > 0) && (
                      <p className="attribution">中文译文 · {o.translation?.model}　已保存到本机</p>
                    )}
                  </div>
                )
              })}
              {!d && !translated(origin) && (
                <p className="attribution">
                  {s.snippet
                    ? `标题与一句话由 ${s.snippet.model} 整理，以上为来源原文。`
                    : '本地整理 · 保留来源原文，未使用模型解读。'}
                </p>
              )}
              {state.prefs.ai.enabled && (
                <>
                  <button
                    className="secondary analyze"
                    disabled={
                      busy ||
                      !!translating ||
                      state.runtime.offline ||
                      !s.origins.some(o => o.excerpt.trim().length >= 12)
                    }
                    onClick={() => void analyze()}
                  >
                    <Sparkles size={15} />
                    {busy ? '正在核对材料…' : d ? '重新生成中文解读' : '生成中文解读'}
                  </button>
                  <p className="attribution">
                    {s.origins.some(o => o.excerpt.trim().length >= 12)
                      ? `将原文摘录和关注规则交给 ${state.prefs.ai.model}，使用一次模型额度。`
                      : '现有摘录不足以生成解读，请打开原文。'}
                  </p>
                </>
              )}
              {notice && (
                <p className="hint" role="status">
                  {notice}
                </p>
              )}
            </div>
          )}
          {discussions.map(o => (
            <PostDiscussion
              key={o.id}
              origin={o}
              offline={state.runtime.offline}
              automatic={state.prefs.ai.enabled && state.prefs.autoTranslate}
            />
          ))}
          {s.progress.length > 0 && (
            <section className="reading-section">
              <h2>
                <Radio size={17} />
                后续进展
              </h2>
              {s.progress
                .slice()
                .reverse()
                .map(p => (
                  <button
                    className="progress-link"
                    key={p.changeId}
                    onClick={() => {
                      if (p.storyId !== s.id) actions.open(p.storyId)
                      else {
                        const i = s.origins.findIndex(o => o.id === p.originId)
                        if (i >= 0) {
                          setHighlight(i)
                          document
                            .querySelectorAll('dialog[open]')
                            [
                              document.querySelectorAll('dialog[open]').length - 1
                            ]?.querySelector<HTMLButtonElement>(`[data-ref="${i}"]`)
                            ?.focus()
                        }
                      }
                    }}
                  >
                    <time>{dateText(p.time)}</time>
                    <b>{p.title}</b>
                    <ChevronRight size={15} />
                  </button>
                ))}
            </section>
          )}
          <section className="reading-section sources-read">
            <h2>原文与出处</h2>
            {s.origins.map((o, i) => (
              <button
                data-ref={i}
                key={o.id}
                className={'original' + (i === highlight ? ' selected' : '')}
                title={`打开 ${new URL(o.url).hostname} 的原文`}
                onClick={() => void open(o)}
              >
                <SourceMark origin={o} />
                <div>
                  <div className="origin-meta">
                    <b>{o.sourceName}</b>
                    <span>{kinds[o.kind]}</span>
                    {o.language && <span>{o.language.toUpperCase()}</span>}
                    <time>
                      {o.publishedAt
                        ? `${dateText(o.publishedAt)} ${o.dateOnly ? '' : clock(o.publishedAt)}`
                        : when(o)}
                    </time>
                  </div>
                  <div className="origin-title">{o.title}</div>
                  <small>
                    {new URL(o.url).hostname}
                    {o.author ? `　${o.author}` : ''}
                  </small>
                </div>
                <ExternalLink size={15} />
              </button>
            ))}
            {s.origins.length > 1 && (
              <p className="attribution">可能包含转载，同一材料的重复报道不代表多方证实。</p>
            )}
          </section>
          <div className="reason">
            <h3>为什么推荐</h3>
            <p>{[d?.reason, ...s.reasons].filter(Boolean).join('；')}</p>
            <button className="quiet" onClick={() => void act(s.id, 'dismiss', !s.dismissedAt)}>
              {s.dismissedAt ? <Undo2 size={15} /> : <ThumbsDown size={15} />}
              {s.dismissedAt ? '撤销不感兴趣' : '不感兴趣'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  )
}

export function BriefReader({
  brief,
  open,
  close,
}: {
  brief: Brief
  open: (id: string) => void
  close: () => void
}) {
  const morning = brief.slot === 'morning'
  const primary = brief.entries.slice(0, 3),
    others = brief.entries.slice(3)
  function entries(list: Brief['entries'], preview: boolean) {
    return list.map(entry => (
      <button className="brief-row" key={entry.id} data-brief-story={entry.id} onClick={() => open(entry.id)}>
        <div>
          <b>{entry.title}</b>
          {preview && entry.summary && entry.summary !== entry.title && <p>{entry.summary}</p>}
          {(entry.model || entry.discovered) && (
            <small>
              {[
                entry.model && `${entry.translated ? '中文译文' : 'AI 整理'} · ${entry.model}`,
                entry.discovered && '近期发现，发布时间未知',
              ]
                .filter(Boolean)
                .join('　')}
            </small>
          )}
        </div>
        <ChevronRight size={16} />
      </button>
    ))
  }
  return (
    <Modal label="每日简报" close={close} className="reader brief-reader">
      <header className="modal-tools">
        <div className="modal-name">
          <BookOpen size={17} />
          <b>每日简报</b>
        </div>
        <Close onClick={close} />
      </header>
      <div className="reading-scroll" tabIndex={0}>
        <div className="brief-head">
          <div className="hero-date">
            {morning ? <Sunrise size={19} /> : <Sunset size={19} />}
            {dateText(brief.createdAt, true)}
          </div>
          <h1>{morning ? '晨间简报' : '晚间简报'}</h1>
          <p>{brief.lead}</p>
          {brief.refs?.length && (
            <div className="row">
              <small>导语依据</small>
              {brief.refs.map(id => (
                <button key={id} className="reference" onClick={() => open(id)}>
                  [{brief.entries.findIndex(e => e.id === id) + 1}]
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="brief-content">
          <h2>先看这{['', '一', '两', '三'][primary.length]}件事</h2>
          {entries(primary, true)}
          {others.length > 0 && (
            <>
              <h2>其他更新</h2>
              {entries(others, false)}
            </>
          )}
          <p className="attribution">
            {brief.model ? `导语由 ${brief.model} 整理` : '本地编排 · 点击报道可核对原文'}　
            {clock(brief.createdAt)} 生成
          </p>
        </div>
      </div>
    </Modal>
  )
}
