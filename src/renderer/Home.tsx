import { useMemo, useState, type ReactNode } from 'react'
import { ArrowRight, Check, ChevronDown, Plus, Sparkles, Sunrise, Sunset, Zap } from 'lucide-react'
import { briefHeadline, edition, localDay, sentence } from '../shared/edition.ts'
import type { Brief, Story } from '../shared/types.ts'
import type { Panel } from './panel-types.ts'
import { dateText, Empty, StoryCard, type Actions } from './common.tsx'

type Props = {
  actions: Actions
  stories: Story[]
  openPanel: (panel: Panel, topicId?: string) => void
  read: (issue?: Brief) => void
  onboardingDone: () => void
  refresh: () => void
  more: () => void
  canLoad: boolean
  empty: ReactNode
  loading: boolean
}

export function Home({
  actions,
  stories,
  openPanel,
  read,
  onboardingDone,
  refresh,
  more,
  canLoad,
  empty,
  loading,
}: Props) {
  const { state } = actions
  const [expanded, expand] = useState(false)
  const [fullQuick, toggleQuick] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [limit, show] = useState(25)
  const group = useMemo(() => edition(stories), [stories])
  const issue = state.briefs.find(b => b.day === localDay(Date.now()))
  const top = issue?.entries[0]?.title || group.featured[0]?.title || group.quick[0]?.title
  const line = issue
    ? briefHeadline(issue)
    : top
      ? sentence(top, 42)
      : state.runtime.busy
        ? '正在从公开来源收集最新报道。'
        : '从你感兴趣的领域，开始今天的阅读。'
  const minutes = issue
    ? Math.max(1, Math.round(issue.entries.reduce((n, s) => n + s.title.length + s.summary.length, 0) / 370))
    : 0
  const count = group.featured.length + group.quick.length + group.more.length
  const enabled = state.sources.some(s => s.enabled)
  const suggested = () => openPanel('topics', prompt.trim() ? `prompt:${prompt.trim()}` : 'new')
  const moreStories = group.more.slice(0, limit)
  const quickCount = Math.max(3, group.featured.length)
  const extraQuick = group.quick.slice(quickCount)
  const totalFresh = state.previousVisit
    ? stories.filter(
        s => s.origins[0].publishedAt && s.time > state.previousVisit! && !s.dismissedAt && !s.excluded,
      ).length
    : 0
  return (
    <>
      <section className="hero" aria-label="今天的简报">
        <div className="hero-date">
          {issue?.slot === 'evening' ? <Sunset size={18} /> : <Sunrise size={18} />}
          {dateText(Date.now(), true)}
        </div>
        <h2>{issue?.slot === 'evening' ? '晚间简报' : '晨间简报'}</h2>
        <p>{line}</p>
        <div className="hero-actions">
          <button
            className="primary"
            onClick={() => read(issue)}
            disabled={!issue && !count && state.runtime.busy}
          >
            {issue ? '阅读简报' : count ? '整理简报' : state.runtime.busy ? '正在更新' : '获取公开资讯'}{' '}
            <ArrowRight size={16} />
          </button>
          {minutes > 0 ? (
            <span>约 {minutes} 分钟</span>
          ) : count > 0 && state.prefs.ai.enabled ? (
            <span>使用一次模型额度</span>
          ) : null}
          {totalFresh > 0 && <span className="new-since">上次打开后 {totalFresh} 件新事</span>}
        </div>
      </section>
      {!state.prefs.onboarded && (
        <section className="welcome">
          <div className="between">
            <h2>你想了解什么？</h2>
            <button className="quiet" onClick={onboardingDone}>
              先读公开资讯 <Check size={15} />
            </button>
          </div>
          <div className="row">
            <input
              value={prompt}
              aria-label="想关注的内容"
              maxLength={2000}
              onChange={e => setPrompt(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) suggested()
              }}
              placeholder="例如：关注能实际使用的 AI 编程工具和降价，过滤营销软文"
            />
            <button className="primary" onClick={suggested}>
              <Plus size={16} />
              添加关注
            </button>
          </div>
          <div className="welcome-options">
            任何领域都可以，下一步可调整规则。<button onClick={() => openPanel('sources')}>选择来源</button>
            <span>·</span>
            <button onClick={() => openPanel('models')}>配置模型</button>
          </div>
        </section>
      )}
      {count > 0 ? (
        <>
          <section className="edition">
            <div className="featured">
              <h2 className="section-title">
                <Sparkles size={19} />
                重点精选 <span>{group.featured.length}</span>
              </h2>
              {group.featured.map(s => (
                <StoryCard key={s.id} actions={actions} story={s} />
              ))}
              {!group.featured.length && (
                <p className="no-highlights">
                  {state.topics.some(t => t.enabled)
                    ? '暂时没有匹配关注领域的重点报道。'
                    : '近期没有足够材料整理为重点。'}
                  先看看速览和其余动态。
                </p>
              )}
            </div>
            <div className="quick-list">
              <h2 className="section-title">
                <Zap size={18} />
                一句话速览 <span>{group.quick.length}</span>
              </h2>
              {group.quick.slice(0, quickCount).map(s => (
                <StoryCard key={s.id} actions={actions} variant="quick" story={s} />
              ))}
              {extraQuick.length > 0 && (
                <button
                  className="expand-list expand-quick"
                  aria-expanded={fullQuick}
                  onClick={() => toggleQuick(!fullQuick)}
                >
                  {fullQuick ? '收起更多速览' : `展开其余 ${extraQuick.length} 条速览`}
                  <ChevronDown size={15} />
                </button>
              )}
              {!group.quick.length && <p className="no-highlights">暂时没有其他短讯。</p>}
            </div>
          </section>
          {fullQuick && extraQuick.length > 0 && (
            <section className="quick-overflow" aria-label="更多速览">
              {extraQuick.map(s => (
                <StoryCard key={s.id} actions={actions} variant="quick" story={s} />
              ))}
            </section>
          )}
          {(group.more.length > 0 || canLoad) && (
            <section className="more-section">
              <button className="expand-list" aria-expanded={expanded} onClick={() => expand(!expanded)}>
                {expanded
                  ? '收起其他动态'
                  : group.more.length
                    ? `还有 ${group.more.length} 条动态`
                    : '查看更早的报道'}
                <ChevronDown size={16} />
              </button>
              {expanded && (
                <>
                  {moreStories.map(s => (
                    <StoryCard key={s.id} story={s} actions={actions} variant="compact" />
                  ))}
                  {(limit < group.more.length || canLoad) && (
                    <button
                      className="secondary load-more"
                      onClick={() => {
                        if (limit >= group.more.length) more()
                        show(v => v + 25)
                      }}
                    >
                      继续阅读
                    </button>
                  )}
                </>
              )}
            </section>
          )}
          <footer className="home-note">
            {stories.some(s => s.digest || s.snippet || s.origins[0].translation)
              ? '译文和 AI 解读由模型整理，其他内容为来源摘录。'
              : '本地整理 · 原题与摘录来自所列来源，未生成 AI 解读。'}
          </footer>
        </>
      ) : loading ? null : (
        (empty ?? (
          <Empty
            title={
              state.runtime.busy
                ? '正在收集公开报道'
                : !enabled
                  ? '还没有启用来源'
                  : state.runtime.offline
                    ? '当前处于离线状态'
                    : state.runtime.report?.failed
                      ? '本次未获取到可读内容'
                      : '还没有可显示的报道'
            }
            detail={
              state.runtime.busy
                ? '更新会在后台继续，你可以先设置关注领域。'
                : !enabled
                  ? '从官方发布、媒体、社区或自定义订阅中选择。'
                  : '可以检查来源状态，或稍后再次刷新。'
            }
          >
            {!state.runtime.busy && (
              <div className="row">
                <button className="secondary" onClick={() => openPanel('sources')}>
                  查看来源
                </button>
                {enabled && (
                  <button className="primary" onClick={refresh}>
                    立即刷新
                  </button>
                )}
              </div>
            )}
          </Empty>
        ))
      )}
    </>
  )
}
