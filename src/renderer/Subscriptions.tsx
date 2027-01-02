import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  ArrowDown,
  ChevronRight,
  GraduationCap,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from 'lucide-react'
import type { PanelProps } from './panel-types.ts'
import type { Output } from '../shared/contract.ts'
import { kinds } from '../shared/types.ts'
import { chineseOnly } from '../shared/interest.ts'
import type { Inspection, Kind, Platform, Rule, Source, SourceStatus, Topic } from '../shared/types.ts'
import './subscriptions.css'

type Feedback = { scope: string; message: string; error?: boolean }

function useAction() {
  const lock = useRef(false)
  const [pending, setPending] = useState('')
  const [feedback, setFeedback] = useState<Feedback>()

  async function run(scope: string, task: () => Promise<string | void>) {
    if (lock.current) return
    lock.current = true
    setPending(scope)
    setFeedback(undefined)
    try {
      const message = await task()
      if (message) setFeedback({ scope, message })
    } catch (error) {
      setFeedback({
        scope,
        message: error instanceof Error ? error.message : '操作未完成，请重试。',
        error: true,
      })
    } finally {
      lock.current = false
      setPending('')
    }
  }

  return { pending, feedback, run, clear: () => setFeedback(undefined) }
}

type PanelAction = ReturnType<typeof useAction>

function Message({ action, scope }: { action: PanelAction; scope: string }) {
  const status = action.feedback
  return status?.scope === scope ? (
    <p className={`sub-note${status.error ? ' sub-error' : ''}`} role={status.error ? 'alert' : 'status'}>
      {status.message}
    </p>
  ) : null
}

const listFields = [
  ['include', '重点实体与关键词', '如：固态电池、储能'],
  ['exclude', '排除词', '如：营销软文、招聘'],
  ['eventTypes', '事件类型', '如：发布、降价'],
  ['regions', '地域', '如：中国、欧洲'],
  ['languages', '报道语言', '如：中文、en'],
] as const

type ListField = (typeof listFields)[number][0]
type TopicDraft = Pick<Rule, 'name' | 'prompt' | 'sourceIds'> &
  Record<ListField, string> & {
    intervalMinutes: string
    enabled: boolean
    includeTranslatedPosts: boolean
  }

function topicDraft(rule: Rule & Pick<Topic, 'includeTranslatedPosts'>, enabled: boolean): TopicDraft {
  return {
    name: rule.name,
    prompt: rule.prompt,
    sourceIds: rule.sourceIds,
    enabled,
    includeTranslatedPosts: Boolean(rule.includeTranslatedPosts),
    intervalMinutes: String(rule.intervalMinutes),
    include: rule.include.join('、'),
    exclude: rule.exclude.join('、'),
    eventTypes: rule.eventTypes.join('、'),
    regions: rule.regions.join('、'),
    languages: rule.languages.join('、'),
  }
}

function listValues(text: string, label: string) {
  const values = [
    ...new Set(
      text
        .split(/[、，,；;\r\n]+/u)
        .map(term => term.trim())
        .filter(Boolean),
    ),
  ]
  if (values.length > 50 || values.some(term => term.length > 100)) {
    throw new Error(`${label}最多填写 50 项，每项不超过 100 字。`)
  }
  return values
}

type Editor = { topic?: Topic; prompt?: string }

function TopicEditor({
  editor,
  sources,
  modelEnabled,
  action,
  onSave,
  onCancel,
}: {
  editor: Editor
  sources: Source[]
  modelEnabled: boolean
  action: PanelAction
  onSave: (topic: Omit<Topic, 'id'> & { id?: string }) => Promise<void>
  onCancel: () => void
}) {
  const [draft, setDraft] = useState<TopicDraft>(() =>
    topicDraft(
      editor.topic ?? {
        name: '',
        prompt: editor.prompt ?? '',
        include: [],
        exclude: [],
        eventTypes: [],
        regions: [],
        languages: [],
        sourceIds: [],
        intervalMinutes: 60,
      },
      editor.topic?.enabled ?? true,
    ),
  )
  const [showRules, setShowRules] = useState(Boolean(editor.topic))
  const [parsed, setParsed] = useState<Output<'parse'> & { input: string }>()
  const nameInput = useRef<HTMLInputElement>(null)
  const promptInput = useRef<HTMLTextAreaElement>(null)
  const focusRules = useRef(false)
  const missingSources = draft.sourceIds.filter(id => !sources.some(source => source.id === id))
  const canIncludeTranslations = chineseOnly(
    draft.languages
      .split(/[、，,；;\r\n]+/u)
      .map(s => s.trim())
      .filter(Boolean),
  )

  useEffect(() => {
    if (editor.topic) nameInput.current?.focus()
    else promptInput.current?.focus()
  }, [editor])

  useEffect(() => {
    if (showRules && focusRules.current) {
      nameInput.current?.focus()
      focusRules.current = false
    }
  }, [showRules])

  function change<K extends keyof TopicDraft>(key: K, value: TopicDraft[K]) {
    setDraft(current => ({ ...current, [key]: value }))
  }

  function toggleSource(id: string, selected: boolean) {
    change('sourceIds', selected ? [...draft.sourceIds, id] : draft.sourceIds.filter(value => value !== id))
  }

  function parse() {
    const prompt = draft.prompt.trim()
    if (!prompt) return
    void action.run('editor', async () => {
      const result = await window.zhaowen.parse(prompt)
      setDraft(current => ({
        ...topicDraft(result.rule, current.enabled),
        prompt: current.prompt,
        sourceIds:
          result.rule.sourceIds.length || /来源|信源|sources?/i.test(prompt)
            ? result.rule.sourceIds
            : current.sourceIds,
      }))
      setParsed({ ...result, input: prompt })
      setShowRules(true)
    })
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!showRules) return
    void action.run('editor', async () => {
      const name = draft.name.trim()
      if (!name) throw new Error('请填写主题名称。')
      const reference = parsed?.rule ?? editor.topic
      const lists = Object.fromEntries(
        listFields.map(([key, label]) => [
          key,
          reference && reference[key].join('、') === draft[key]
            ? reference[key]
            : listValues(draft[key], label),
        ]),
      ) as Pick<Rule, ListField>
      await onSave({
        ...lists,
        manualIncludes: lists.include.filter(
          term =>
            !reference?.include.includes(term) || (!parsed && editor.topic?.manualIncludes?.includes(term)),
        ),
        name,
        prompt: draft.prompt.trim(),
        sourceIds: draft.sourceIds,
        includeTranslatedPosts: canIncludeTranslations && draft.includeTranslatedPosts,
        intervalMinutes: Number(draft.intervalMinutes),
        enabled: draft.enabled,
        id: editor.topic?.id,
      })
      return '主题已保存，现有内容已按规则重新评估。'
    })
  }

  return (
    <form className="sub-editor" aria-label={editor.topic ? '编辑主题' : '新增主题'} onSubmit={save}>
      <fieldset className="sub-fields" disabled={Boolean(action.pending)}>
        <legend>{editor.topic ? '编辑主题' : '新增主题'}</legend>
        <label className="field">
          想关注什么
          <textarea
            ref={promptInput}
            rows={3}
            maxLength={2000}
            value={draft.prompt}
            placeholder="例如：关注固态电池的发布和降价，过滤营销软文，每两小时更新"
            onChange={event => {
              change('prompt', event.target.value)
              action.clear()
            }}
          />
        </label>
        <p className="hint">
          {modelEnabled ? '点击解析会将这段描述发送给已配置的模型服务。' : '模型服务未启用，描述将在本机解析。'}
        </p>
        <div className="row sub-actions">
          <button
            type="button"
            className={showRules ? 'secondary' : 'primary'}
            onClick={parse}
            disabled={!draft.prompt.trim()}
          >
            <SlidersHorizontal aria-hidden="true" size={15} />
            解析需求
          </button>
          {!showRules && (
            <button
              type="button"
              className="quiet"
              onClick={() => {
                focusRules.current = true
                setShowRules(true)
              }}
            >
              手动填写规则
            </button>
          )}
        </div>
        {action.pending === 'editor' && (
          <p className="hint" role="status">
            正在处理主题…
          </p>
        )}
        {parsed && parsed.input === draft.prompt.trim() && (
          <p className="sub-note" role="status">
            <strong>{parsed.method === 'ai' ? 'AI 解析' : '本地解析'}</strong>
            {parsed.message && <>：{parsed.message}</>}
          </p>
        )}
        {showRules && (
          <div className="sub-rule">
            <h3>确认订阅规则</h3>
            <p className="hint">每项可用顿号或逗号分隔。报道语言按原稿判断，留空可同时收录中文和外文。</p>
            <div className="sub-grid">
              <label className="field">
                主题名称
                <input
                  ref={nameInput}
                  required
                  maxLength={80}
                  value={draft.name}
                  onChange={event => change('name', event.target.value)}
                />
              </label>
              <label className="field">
                更新间隔（分钟）
                <input
                  type="number"
                  min={15}
                  max={43200}
                  step={1}
                  required
                  value={draft.intervalMinutes}
                  onChange={event => change('intervalMinutes', event.target.value)}
                />
              </label>
              {listFields.map(([key, label, placeholder]) => (
                <label className="field" key={key}>
                  {label}
                  <input
                    value={draft[key]}
                    placeholder={placeholder}
                    onChange={event => change(key, event.target.value)}
                  />
                </label>
              ))}
            </div>
            {canIncludeTranslations && (
              <label className="sub-check">
                <input
                  type="checkbox"
                  checked={draft.includeTranslatedPosts}
                  onChange={event => change('includeTranslatedPosts', event.target.checked)}
                />
                同时收录已有中文译文的外文社区帖
              </label>
            )}
            <details className="sub-select-sources">
              <summary>
                来源范围：{draft.sourceIds.length ? `已选 ${draft.sourceIds.length} 个来源` : '所有来源'}
              </summary>
              <p className="hint">默认从新闻和社区中一起筛选。勾选后只匹配选中的来源，取消全部勾选可恢复。</p>
              {sources.length === 0 && missingSources.length === 0 && (
                <p className="hint">当前没有可选来源。</p>
              )}
              <div className="sub-grid">
                {sources.map(source => (
                  <label className="sub-check" key={source.id}>
                    <input
                      type="checkbox"
                      checked={draft.sourceIds.includes(source.id)}
                      onChange={event => toggleSource(source.id, event.target.checked)}
                    />
                    <span>
                      {source.name}
                      {!source.enabled && <small>（已停用）</small>}
                    </span>
                  </label>
                ))}
                {missingSources.map(id => (
                  <label className="sub-check" key={id}>
                    <input type="checkbox" checked onChange={() => toggleSource(id, false)} />
                    <span>已移除的来源（{id}）</span>
                  </label>
                ))}
              </div>
            </details>
            <label className="sub-check">
              <input
                className="switch"
                type="checkbox"
                checked={draft.enabled}
                onChange={event => change('enabled', event.target.checked)}
              />
              启用主题
            </label>
          </div>
        )}
        <Message action={action} scope="editor" />
        <div className="row sub-actions sub-form-end">
          {showRules && (
            <button className="primary" type="submit">
              保存主题
            </button>
          )}
          <button className="quiet" type="button" onClick={onCancel}>
            取消
          </button>
        </div>
      </fieldset>
    </form>
  )
}

export function TopicsPanel(props: PanelProps) {
  return <TopicManager key={props.topicId ?? ''} {...props} />
}

function TopicManager({ state, topicId, refresh, jump }: PanelProps) {
  const [editor, setEditor] = useState<Editor>(() => {
    if (topicId?.startsWith('prompt:'))
      return { prompt: topicId.slice('prompt:'.length, 'prompt:'.length + 2000) }
    return { topic: state.topics.find(topic => topic.id === topicId) }
  })
  const [editorOpen, setEditorOpen] = useState(
    () =>
      !!topicId &&
      (topicId === 'new' || topicId.startsWith('prompt:') || state.topics.some(topic => topic.id === topicId)),
  )
  const [confirmId, setConfirmId] = useState('')
  const action = useAction()

  function openEditor(topic?: Topic) {
    action.clear()
    setConfirmId('')
    setEditor({ topic })
    setEditorOpen(true)
  }

  async function saveTopic(topic: Omit<Topic, 'id'> & { id?: string }) {
    await window.zhaowen.putTopic(topic)
    setEditorOpen(false)
    await refresh(true)
  }

  return (
    <section className="sub-panel" aria-labelledby="sub-topics-title">
      <div className="between sub-title-row">
        <h2 className="panel-title" id="sub-topics-title">
          关注领域
        </h2>
        <button
          type="button"
          className="primary"
          onClick={() => openEditor()}
          disabled={editorOpen || Boolean(action.pending)}
        >
          <Plus size={16} aria-hidden="true" />
          新增主题
        </button>
      </div>
      <p className="hint">订阅想持续了解的领域。调整规则后，已有资讯会按新的条件重新评估。</p>
      {editorOpen && (
        <TopicEditor
          key={editor.topic?.id ?? 'new'}
          editor={editor}
          sources={state.sources}
          modelEnabled={(state.prefs.split ? state.prefs.fast : state.prefs.ai).enabled}
          action={action}
          onSave={saveTopic}
          onCancel={() => {
            setEditorOpen(false)
            action.clear()
          }}
        />
      )}
      {!editorOpen && <Message action={action} scope="editor" />}
      <div className="sub-topic-list">
        {state.topics.length === 0 && !editorOpen && (
          <p className="sub-note">还没有主题。写下你想关注的内容，或先阅读公开更新。</p>
        )}
        {state.topics.map(topic => (
          <article className="sub-topic" key={topic.id}>
            <div className="row sub-topic-heading">
              <h3>{topic.name}</h3>
              <span className="sub-tag" data-tone={topic.enabled ? 'good' : 'muted'}>
                {topic.enabled ? '已启用' : '已暂停'}
              </span>
            </div>
            {topic.include.length > 0 && <p className="hint sub-keywords">{topic.include.join('、')}</p>}
            <p className="hint">
              每 {topic.intervalMinutes} 分钟更新 ·{' '}
              {topic.sourceIds.length ? `限定 ${topic.sourceIds.length} 个来源` : '所有来源'}
            </p>
            {confirmId === topic.id ? (
              <div className="sub-note sub-confirm">
                <p>删除「{topic.name}」？关联的主动搜索也会移除，已采集的资讯仍会保留。</p>
                <div className="row sub-actions">
                  <button
                    type="button"
                    className="danger"
                    disabled={Boolean(action.pending)}
                    onClick={() =>
                      void action.run(topic.id, async () => {
                        await window.zhaowen.deleteTopic(topic.id)
                        setConfirmId('')
                        await refresh(true)
                      })
                    }
                  >
                    确认删除
                  </button>
                  <button
                    type="button"
                    className="quiet"
                    disabled={Boolean(action.pending)}
                    onClick={() => setConfirmId('')}
                  >
                    取消删除
                  </button>
                </div>
              </div>
            ) : (
              <div className="row sub-actions">
                <button
                  type="button"
                  className="quiet"
                  disabled={Boolean(action.pending) || editorOpen}
                  onClick={() => openEditor(topic)}
                >
                  编辑
                </button>
                <button
                  type="button"
                  className="quiet"
                  disabled={Boolean(action.pending) || editorOpen}
                  onClick={() =>
                    void action.run(topic.id, async () => {
                      await window.zhaowen.putTopic({ ...topic, enabled: !topic.enabled })
                      await refresh(true)
                    })
                  }
                >
                  {topic.enabled ? '暂停' : '恢复'}
                </button>
                {topic.enabled && (
                  <button
                    type="button"
                    className="quiet"
                    disabled={Boolean(action.pending) || editorOpen}
                    onClick={() => jump('sources', topic.id)}
                  >
                    添加主动搜索
                  </button>
                )}
                <button
                  type="button"
                  className="danger"
                  disabled={Boolean(action.pending) || editorOpen}
                  onClick={() => setConfirmId(topic.id)}
                >
                  删除
                </button>
              </div>
            )}
            <Message action={action} scope={topic.id} />
          </article>
        ))}
      </div>
      <button
        type="button"
        className="quiet sub-text-link"
        onClick={() => jump('sources')}
        disabled={Boolean(action.pending) || editorOpen}
      >
        查看来源与限制
        <ChevronRight size={15} aria-hidden="true" />
      </button>
    </section>
  )
}

const sourceStatuses: Record<SourceStatus, string> = {
  ready: '待刷新',
  success: '已更新',
  unchanged: '没有新增',
  empty: '无结果',
  limited: '已限流',
  denied: '访问受限',
  offline: '离线或连接超时',
  failed: '刷新失败',
  needsConfig: '需要配置',
  disabled: '已停用',
}
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

function AttemptTime({ timestamp }: { timestamp?: number }) {
  const date = new Date(timestamp ?? Number.NaN)
  return Number.isFinite(date.valueOf()) ? (
    <time dateTime={date.toISOString()}>{dateTime.format(date)}</time>
  ) : (
    <>尚无记录</>
  )
}

function searchBlockReason(state: PanelProps['state'], topicId?: string) {
  if (!state.prefs.search.enabled) return '搜索服务尚未启用。'
  const { engine, endpoint } = state.prefs.search
  if ((engine === 'brave' || engine === 'tavily') && !['memory', 'encrypted'].includes(state.keys.search)) {
    return '当前搜索服务需要先配置 API 密钥。'
  }
  if (engine === 'searxng' && !endpoint.trim()) return '请先配置 SearXNG 服务地址。'
  if (topicId && !state.topics.some(topic => topic.id === topicId && topic.enabled))
    return '关联主题已暂停或不存在。'
  return ''
}

function SourceEntry({
  source,
  state,
  action,
  refresh,
  confirming,
  onConfirm,
}: {
  source: Source
  state: PanelProps['state']
  action: PanelAction
  refresh: PanelProps['refresh']
  confirming: boolean
  onConfirm: (id: string) => void
}) {
  const topic = state.topics.find(item => item.id === source.topicId)
  const blocked = source.kind === 'H' ? searchBlockReason(state, source.topicId) : ''
  const limited = source.retryAt !== undefined && source.retryAt > Date.now()
  let status = source.status
  if (!source.enabled) status = 'disabled'
  else if (blocked) status = 'needsConfig'
  const tone =
    status === 'success' || status === 'unchanged'
      ? 'good'
      : ['failed', 'offline', 'denied', 'limited', 'needsConfig'].includes(status)
        ? 'warn'
        : 'muted'
  const disabled = Boolean(action.pending) || state.runtime.busy

  return (
    <article className="sub-source">
      <div className="between sub-source-heading">
        <div className="row sub-topic-heading">
          <h4>{source.name}</h4>
          <span className="sub-tag" data-tone={tone}>
            {sourceStatuses[status]}
          </span>
        </div>
        <label className="sub-check sub-source-switch">
          <input
            type="checkbox"
            className="switch"
            checked={source.enabled}
            disabled={disabled}
            aria-label={`启用 ${source.name}`}
            onChange={event => {
              const enabled = event.target.checked
              void action.run(source.id, async () => {
                await window.zhaowen.setSource({ id: source.id, enabled })
                await refresh(true)
              })
            }}
          />
        </label>
      </div>
      <p className="hint">{source.description}</p>
      <p className="hint sub-address">
        {source.academic
          ? `检索词：${source.academic.query}`
          : source.kind === 'H'
            ? `范围：${topic?.name ?? '关联主题'} / ${source.site || '全网公开索引'}`
            : source.url}
      </p>
      <dl className="sub-source-stats">
        <div>
          <dt>上次尝试</dt>
          <dd>
            <AttemptTime timestamp={source.lastAttempt} />
          </dd>
        </div>
        <div>
          <dt>上次成功</dt>
          <dd>
            <AttemptTime timestamp={source.lastSuccess} />
          </dd>
        </div>
        <div>
          <dt>最近抓取</dt>
          <dd>{source.count} 条</dd>
        </div>
      </dl>
      {source.message && <p className="hint">最近诊断：{source.message}</p>}
      {blocked && source.enabled && <p className="hint">{blocked}</p>}
      {limited && (
        <p className="hint">
          限流至 <AttemptTime timestamp={source.retryAt} />
        </p>
      )}
      {confirming ? (
        <div className="sub-note sub-confirm">
          <p>移除「{source.name}」？已采集的资讯仍会保留。</p>
          <div className="row sub-actions">
            <button
              type="button"
              className="danger"
              disabled={disabled}
              onClick={() =>
                void action.run(source.id, async () => {
                  await window.zhaowen.removeSource(source.id)
                  onConfirm('')
                  await refresh(true)
                })
              }
            >
              确认移除
            </button>
            <button type="button" className="quiet" disabled={disabled} onClick={() => onConfirm('')}>
              取消移除
            </button>
          </div>
        </div>
      ) : (
        <div className="row sub-actions">
          <button
            type="button"
            className="secondary"
            disabled={disabled || !source.enabled || !!blocked || state.runtime.offline}
            onClick={() =>
              void action.run(source.id, async () => {
                const report = await window.zhaowen.refresh(source.id)
                await refresh(true)
                return report?.message
              })
            }
          >
            <RefreshCw size={14} aria-hidden="true" />
            {action.pending === source.id && state.runtime.busy ? '正在刷新' : '刷新此来源'}
          </button>
          {source.custom && (
            <button type="button" className="danger" disabled={disabled} onClick={() => onConfirm(source.id)}>
              移除
            </button>
          )}
        </div>
      )}
      <Message action={action} scope={source.id} />
    </article>
  )
}

function FeedForm({ action, refresh }: { action: PanelAction; refresh: PanelProps['refresh'] }) {
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [inspection, setInspection] = useState<Inspection>()
  const [alternatives, setAlternatives] = useState<string[]>([])

  function inspect(target: string) {
    void action.run('feed', async () => {
      setInspection(undefined)
      if (!/^https?:\/\//i.test(target)) throw new Error('请输入以 https:// 或 http:// 开头的公开地址。')
      const result = await window.zhaowen.inspect(target)
      setInspection(result)
      setAlternatives(previous => [...new Set([...previous, result.url, ...result.alternatives])])
    })
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!inspection || !name.trim()) return
    const verifiedUrl = inspection.url
    void action.run('feed', async () => {
      await window.zhaowen.addFeed({ name: name.trim(), url: verifiedUrl })
      setInspection(undefined)
      setAlternatives([])
      setUrl('')
      setName('')
      await refresh(true)
      return '订阅已添加。可在下方刷新此来源。'
    })
  }

  return (
    <form className="sub-box" aria-label="添加公开订阅" onSubmit={save}>
      <fieldset className="sub-fields" disabled={Boolean(action.pending)}>
        <legend>添加公开订阅</legend>
        <p className="hint">
          支持 RSS、Atom 和 JSON Feed。也可粘贴 GitHub 项目或发布页、博客或网站首页，试读其公开订阅。
        </p>
        <label className="field">
          公开订阅或网页地址
          <input
            type="url"
            required
            maxLength={4096}
            value={url}
            placeholder="https://…"
            onChange={event => {
              setUrl(event.target.value)
              setInspection(undefined)
              setAlternatives([])
              action.clear()
            }}
          />
        </label>
        <div className="row sub-actions">
          <button
            className="secondary"
            type="button"
            disabled={!url.trim()}
            onClick={() => inspect(url.trim())}
          >
            试读订阅
          </button>
          {action.pending === 'feed' && (
            <span className="hint" role="status">
              正在处理订阅…
            </span>
          )}
        </div>
        {inspection && (
          <div className="sub-note" role="status">
            <strong>{inspection.message}</strong>
            <p className="sub-address">{inspection.url}</p>
            {inspection.sample && <p>样例：{inspection.sample}</p>}
          </div>
        )}
        {alternatives.some(item => item !== inspection?.url) && (
          <div className="sub-alternatives">
            <p className="hint">可选订阅地址，点击会重新试读：</p>
            <ul>
              {alternatives
                .filter(item => item !== inspection?.url)
                .map(item => (
                  <li key={item}>
                    <button className="quiet sub-address" type="button" onClick={() => inspect(item)}>
                      {item}
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        )}
        {inspection && (
          <>
            <label className="field">
              来源名称
              <input required maxLength={80} value={name} onChange={event => setName(event.target.value)} />
            </label>
            <button className="primary" type="submit" disabled={!name.trim()}>
              <Plus size={15} aria-hidden="true" />
              添加订阅
            </button>
          </>
        )}
        <Message action={action} scope="feed" />
      </fieldset>
    </form>
  )
}

function AcademicForm({ action, refresh }: { action: PanelAction; refresh: PanelProps['refresh'] }) {
  const [engine, select] = useState<'openalex' | 'arxiv'>('openalex')
  const [query, setQuery] = useState('')
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void action.run('academic', async () => {
      if (/["\\]/.test(query)) throw Error('检索词不需要引号或反斜杠。')
      await window.zhaowen.addAcademic({ engine, query: query.trim() })
      setQuery('')
      await refresh(true)
      return '已订阅论文。下方可手动刷新，也可等待定时更新。'
    })
  }
  return (
    <form className="sub-box" onSubmit={save} aria-label="订阅论文">
      <fieldset className="sub-fields" disabled={!!action.pending}>
        <legend>按关键词订阅论文</legend>
        <div className="sub-grid">
          <label className="field">
            学术服务
            <select
              aria-label="学术服务"
              value={engine}
              onChange={e => select(e.target.value as typeof engine)}
            >
              <option value="openalex">OpenAlex · 近期发表</option>
              <option value="arxiv">arXiv · 预印本</option>
            </select>
          </label>
          <label className="field">
            论文检索词
            <input
              placeholder="例如：solar cells"
              maxLength={120}
              minLength={2}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </label>
        </div>
        <p className="hint">
          {engine === 'openalex'
            ? '将关键词发给 OpenAlex，获取近 30 天带 DOI 的论文。'
            : '将关键词发给 arXiv，按提交时间收录预印本。论文可能尚未经过同行评议。'}
          每次最多 10 篇，英文关键词通常覆盖更广。
        </p>
        <button type="submit" className="secondary" disabled={query.trim().length < 2}>
          <Plus size={15} />
          添加论文搜索
        </button>
        <Message action={action} scope="academic" />
      </fieldset>
    </form>
  )
}

const sourceKinds = Object.keys(kinds) as Kind[]

export function SourcesPanel(props: PanelProps) {
  return <SourceManager key={props.topicId ?? ''} {...props} />
}

function SourceManager({ state, topicId, refresh, jump }: PanelProps) {
  const [platforms, setPlatforms] = useState<Platform[]>()
  const [platformError, setPlatformError] = useState(false)
  const [confirmId, setConfirmId] = useState('')
  const [selectedTopic, setSelectedTopic] = useState(topicId ?? '')
  const [scope, setScope] = useState('all')
  const [site, setSite] = useState('')
  const action = useAction()
  const searchHeading = useRef<HTMLHeadingElement>(null)
  const feedHeading = useRef<HTMLHeadingElement>(null)
  const academicHeading = useRef<HTMLHeadingElement>(null)
  const activeTopics = state.topics.filter(topic => topic.enabled)
  const currentTopic = activeTopics.some(topic => topic.id === selectedTopic) ? selectedTopic : ''
  const searchBlocked = searchBlockReason(state)
  const targetSite =
    scope === 'all' ? undefined : scope === 'custom' ? site.trim().toLowerCase().replace(/\.$/, '') : scope

  useEffect(() => {
    let active = true
    void window.zhaowen.platforms().then(
      result => {
        if (active) setPlatforms(result)
      },
      () => {
        if (active) setPlatformError(true)
      },
    )
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (topicId) searchHeading.current?.focus()
  }, [topicId])

  function selectPlatform(platform: Platform) {
    setScope(platform.site)
    action.clear()
    searchHeading.current?.focus()
  }

  function saveSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (searchBlocked || !currentTopic) return
    void action.run('search', async () => {
      if (
        scope !== 'all' &&
        (!targetSite || targetSite.length > 253 || !/^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/i.test(targetSite))
      ) {
        throw new Error('请输入公开站点域名，例如 example.org，不含协议或路径。')
      }
      await window.zhaowen.addSearch({ topicId: currentTopic, site: targetSite })
      await refresh(true)
      return '主动搜索已添加，本次未执行搜索。可在下方刷新此来源。'
    })
  }

  return (
    <section className="sub-panel" aria-labelledby="sub-sources-title">
      <div className="between sub-title-row">
        <h2 className="panel-title" id="sub-sources-title">
          来源管理
        </h2>
        <div className="row sub-actions">
          <button type="button" className="secondary" onClick={() => academicHeading.current?.focus()}>
            <GraduationCap size={16} />
            订阅论文
          </button>
          <button type="button" className="secondary" onClick={() => feedHeading.current?.focus()}>
            <Plus size={15} aria-hidden="true" />
            添加公开订阅
          </button>
          <button type="button" className="quiet sub-text-link" onClick={() => searchHeading.current?.focus()}>
            前往主动搜索
            <ArrowDown size={15} aria-hidden="true" />
          </button>
        </div>
      </div>
      <p className="hint">查看各来源上次更新的结果。可启停公开订阅，或按领域添加主动搜索。</p>
      {state.runtime.offline && (
        <p className="sub-note" role="status">
          当前离线。可查看已保存的来源，联网后再刷新。
        </p>
      )}
      {sourceKinds.map(kind => {
        const sources = state.sources.filter(source => source.kind === kind)
        const restricted = kind === 'D' || kind === 'E'
        const entries = platforms?.filter(platform => platform.kind === kind) ?? []
        return (
          <section key={kind} className="sub-source-group block" aria-labelledby={`sub-kind-${kind}`}>
            <h3
              id={`sub-kind-${kind}`}
              className="sub-group-title"
              ref={
                kind === 'H'
                  ? searchHeading
                  : kind === 'G'
                    ? feedHeading
                    : kind === 'F'
                      ? academicHeading
                      : undefined
              }
              tabIndex={['F', 'G', 'H'].includes(kind) ? -1 : undefined}
            >
              <span className="sub-kind" aria-hidden="true">
                {kind}
              </span>
              {kinds[kind]}
            </h3>
            {restricted && (
              <div className="sub-platforms">
                <p className="hint">
                  社区帖子会按主题出现在关注领域，来源默认开启。「按站点搜索」只查公开索引。
                </p>
                {platformError ? (
                  <p className="hint" role="alert">
                    暂时无法读取平台列表。重新打开来源管理可重试。
                  </p>
                ) : (
                  !platforms && (
                    <p className="hint" role="status">
                      正在读取平台范围…
                    </p>
                  )
                )}
                {entries.length > 0 && (
                  <ul>
                    {entries.map(platform => (
                      <li key={platform.site}>
                        <div className="between sub-platform-heading">
                          <div className="row sub-topic-heading">
                            <strong>{platform.name}</strong>
                            <small>{platform.site}</small>
                          </div>
                          <button
                            type="button"
                            className="quiet sub-text-link"
                            disabled={Boolean(action.pending)}
                            onClick={() => selectPlatform(platform)}
                          >
                            按站点搜索
                            <ChevronRight size={14} aria-hidden="true" />
                          </button>
                        </div>
                        <p className="hint">{platform.note}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {kind === 'F' && <AcademicForm action={action} refresh={refresh} />}
            {kind === 'G' && <FeedForm action={action} refresh={refresh} />}
            {kind === 'H' && (
              <form className="sub-box" aria-label="添加主动搜索" onSubmit={saveSearch}>
                <fieldset className="sub-fields" disabled={Boolean(action.pending)}>
                  <legend>按主题添加搜索</legend>
                  <p className="hint">
                    使用已配置的搜索服务检索公开索引；执行搜索时将发送主题查询，并可能按服务商规则计费。
                  </p>
                  {searchBlocked && (
                    <div className="sub-note sub-prerequisite">
                      <p>{searchBlocked} 启用并配置搜索服务后才能添加。</p>
                      <button className="secondary" type="button" onClick={() => jump('search')}>
                        配置搜索服务
                      </button>
                    </div>
                  )}
                  {!activeTopics.length && (
                    <div className="sub-note sub-prerequisite">
                      <p>当前没有启用的主题。可以新建主题，或在关注领域恢复已暂停的主题。</p>
                      <button className="secondary" type="button" onClick={() => jump('topics', 'new')}>
                        新建主题
                      </button>
                    </div>
                  )}
                  <div className="sub-grid">
                    <label className="field">
                      启用的主题
                      <select
                        required
                        value={currentTopic}
                        onChange={event => setSelectedTopic(event.target.value)}
                        disabled={!activeTopics.length}
                      >
                        <option value="">选择主题</option>
                        {activeTopics.map(topic => (
                          <option key={topic.id} value={topic.id}>
                            {topic.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      搜索范围
                      <select value={scope} onChange={event => setScope(event.target.value)}>
                        <option value="all">全网公开索引</option>
                        <option value="custom">自定义站点</option>
                        {platforms?.map(platform => (
                          <option key={platform.site} value={platform.site}>
                            {platform.name}（{platform.site}）
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {scope === 'custom' && (
                    <label className="field">
                      站点域名
                      <input
                        required
                        maxLength={253}
                        value={site}
                        placeholder="example.org"
                        onChange={event => setSite(event.target.value)}
                      />
                    </label>
                  )}
                  <Message action={action} scope="search" />
                  <div className="row sub-actions">
                    <button
                      className="primary"
                      type="submit"
                      disabled={!!searchBlocked || !currentTopic || (scope === 'custom' && !site.trim())}
                    >
                      <Search size={15} aria-hidden="true" />
                      添加主动搜索
                    </button>
                    <span className="hint">添加后可手动刷新。自动刷新已开启时，也会按主题定期查询。</span>
                  </div>
                </fieldset>
              </form>
            )}
            {sources.length === 0 && (
              <p className="hint sub-empty">
                {restricted && entries.length ? '暂无直连来源。' : '当前没有已添加的来源。'}
              </p>
            )}
            {sources.map(source => (
              <SourceEntry
                key={source.id}
                source={source}
                state={state}
                action={action}
                refresh={refresh}
                confirming={confirmId === source.id}
                onConfirm={setConfirmId}
              />
            ))}
          </section>
        )
      })}
    </section>
  )
}
