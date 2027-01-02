import { useId, useRef, useState } from 'react'
import { ArrowRightLeft, Info, KeyRound } from 'lucide-react'
import { defaultProvider, isEcnuPlus } from '../shared/types.ts'
import type { KeyStatus, Provider, SearchConfig, State } from '../shared/types.ts'
import type { PanelProps } from './panel-types.ts'
import './services.css'

const keyLabels: Record<KeyStatus, string> = {
  encrypted: '已加密保存',
  memory: '已保存，仅本次运行',
  missing: '未保存密钥',
  unavailable: '已保存，当前无法解锁',
}

type Notice = { text: string; error?: boolean }
type Action = 'save' | 'test' | 'clear'

function Feedback({ notice }: { notice: Notice | null }) {
  if (!notice) return null
  return (
    <p className="sv-feedback" role={notice.error ? 'alert' : 'status'}>
      {notice.text}
    </p>
  )
}

function useFormAction() {
  const [pending, setPending] = useState<Action | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  async function run(action: Action, work: () => Promise<string>) {
    if (pending) return
    setPending(action)
    setNotice(null)
    try {
      setNotice({ text: await work() })
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : '操作未完成，请重试。', error: true })
    } finally {
      setPending(null)
    }
  }
  return { pending, notice, setNotice, run }
}

function KeyStorage({ secure }: { secure: boolean }) {
  return (
    <p className="hint sv-note">
      <KeyRound aria-hidden="true" size={15} />
      <span>
        {secure
          ? 'Windows 系统加密可用，密钥将加密保存在本机。'
          : 'Windows 系统加密不可用，密钥仅保留在本次运行的内存中。'}
        已保存的密钥不会显示，也无法读回。
      </span>
    </p>
  )
}

function ProviderForm({
  slot,
  state,
  refresh,
}: {
  slot: 'ai' | 'fast'
  state: State
  refresh: PanelProps['refresh']
}) {
  const saved = state.prefs[slot]
  const title = slot === 'ai' ? '主要模型' : '初筛模型'
  const id = useId()
  const [draft, setDraft] = useState<Partial<Provider>>({})
  const [custom, setCustom] = useState<boolean | null>(null)
  const secret = useRef<HTMLInputElement>(null)
  const { pending, notice, setNotice, run } = useFormAction()
  const config = { ...saved, ...draft }
  const isDefault =
    config.baseUrl === defaultProvider.baseUrl && config.model === defaultProvider.model && !config.local
  const keyStatus = state.keys[slot]
  const addressChanged =
    config.baseUrl.trim().replace(/\/+$/, '') !== saved.baseUrl.trim().replace(/\/+$/, '') ||
    config.local !== saved.local

  function change(changes: Partial<Provider>, clearInput = false) {
    if (clearInput && secret.current) secret.current.value = ''
    setDraft(current => ({ ...current, ...changes }))
    setNotice(null)
  }

  function submit(action: Action) {
    void run(action, async () => {
      if (action === 'clear') {
        if (secret.current) secret.current.value = ''
        await window.zhaowen.saveProvider({ slot, config: { ...saved, enabled: false }, clear: true })
        await refresh()
        setDraft(current => ({ ...current, enabled: false }))
        return `已清除${title}密钥并停用服务`
      }
      const key = secret.current?.value.trim() || undefined
      if (secret.current) secret.current.value = ''
      const value = { ...config, baseUrl: config.baseUrl.trim(), model: config.model.trim() }
      const availableKey = !addressChanged && (keyStatus === 'encrypted' || keyStatus === 'memory')
      if ((action === 'test' || value.enabled) && !value.local && !key && !availableKey) {
        throw new Error('请填写当前云端地址的密钥。只保存配置时，可先保持停用。')
      }
      const credentials = key ? { key } : addressChanged ? { clear: true } : {}
      if (action === 'test') {
        try {
          return await window.zhaowen.testProvider({ slot, config: value, ...credentials })
        } finally {
          await refresh().catch(() => {})
        }
      }
      await window.zhaowen.saveProvider({ slot, config: value, ...credentials })
      await refresh()
      setDraft({})
      return `已保存${title}`
    })
  }

  return (
    <section className="block sv-block" aria-labelledby={id}>
      <div className="between sv-section-heading">
        <h3 id={id}>{title}</h3>
        <span className="sv-state">{saved.enabled ? '已保存：启用' : '已保存：停用'}</span>
      </div>
      <form
        onSubmit={event => {
          event.preventDefault()
          submit('save')
        }}
      >
        <fieldset className="sv-fields" disabled={pending !== null}>
          <div className="sv-grid">
            <label className="field">
              服务类型
              <select
                value={(custom ?? !isDefault) ? 'custom' : 'ecnu'}
                onChange={event => {
                  const selectingCustom = event.target.value === 'custom'
                  setCustom(selectingCustom)
                  if (!selectingCustom) change({ ...defaultProvider, enabled: config.enabled }, !isDefault)
                }}
              >
                <option value="ecnu">ChatECNU（ecnu-plus）</option>
                <option value="custom">自定义 OpenAI 兼容服务</option>
              </select>
            </label>
            <label className="field">
              模型 ID
              <input
                value={config.model}
                required
                maxLength={120}
                spellCheck={false}
                onChange={event => {
                  setCustom(true)
                  change({ model: event.target.value })
                }}
              />
            </label>
          </div>
          <label className="field">
            服务地址（Base URL）
            <input
              type="url"
              value={config.baseUrl}
              required
              maxLength={512}
              spellCheck={false}
              placeholder={config.local ? 'http://127.0.0.1:11434/v1' : 'https://模型服务地址/v1'}
              onChange={event => {
                setCustom(true)
                change({ baseUrl: event.target.value }, true)
              }}
            />
          </label>
          <div className="sv-switches">
            <label className="row">
              <input
                className="switch"
                type="checkbox"
                checked={config.enabled}
                onChange={event => change({ enabled: event.target.checked })}
              />
              启用{title}
            </label>
            <label className="row">
              <input
                className="switch"
                type="checkbox"
                checked={config.local}
                onChange={event => {
                  setCustom(true)
                  change({ local: event.target.checked }, true)
                }}
              />
              本机回环服务
            </label>
          </div>
          <p className="hint sv-hint">
            {config.local
              ? '本机服务支持 HTTP 或 HTTPS，只允许 localhost、127.0.0.1 或 [::1]；密钥可留空。'
              : '云端服务必须使用公开的 HTTPS 地址。启用云端服务时需填写该地址的密钥。'}
          </p>
          <div className="sv-credential">
            <label className="field">
              {title} API 密钥
              <input
                ref={secret}
                type="password"
                autoComplete="new-password"
                maxLength={8192}
                placeholder="留空不填写新密钥"
              />
            </label>
            <p className="hint sv-hint">
              <span className="sv-key-state">{keyLabels[keyStatus]}</span>
              {addressChanged ? ' · 原地址的密钥不能用于新地址。保存新地址时，将替换或清除旧密钥。' : ''}
            </p>
          </div>
          {slot === 'ai' && config.enabled && !saved.enabled && state.prefs.autoTranslate && (
            <p className="hint sv-hint">
              保存后将开始翻译已收录的外文标题和摘录，每轮最多 48
              篇，会使用模型额度。可先在下方关闭自动翻译并保存。
            </p>
          )}
          <div className="sv-actions">
            <button className="primary" type="submit">
              {pending === 'save' ? '保存中…' : `保存${title}`}
            </button>
            <button className="secondary" type="button" onClick={() => submit('test')}>
              {pending === 'test' ? '测试中…' : '测试连接'}
            </button>
            {keyStatus !== 'missing' && (
              <button className="danger" type="button" onClick={() => submit('clear')}>
                清除密钥并停用
              </button>
            )}
          </div>
          <p className="hint sv-hint">
            测试只发送固定测试提示和模型
            ID；有密钥时用于认证，可能消耗模型额度。测试不保存修改，如有临时密钥，保存时需重新输入。
          </p>
        </fieldset>
      </form>
      <Feedback notice={notice} />
    </section>
  )
}

export function ModelsPanel({ state, refresh }: PanelProps) {
  const [split, setSplit] = useState<boolean | null>(null)
  const [limit, setLimit] = useState<string | null>(null)
  const [autoTranslate, setTranslate] = useState<boolean | null>(null)
  const [quick, setQuick] = useState<boolean | null>(null)
  const { pending, notice, setNotice, run } = useFormAction()
  const separate = split ?? state.prefs.split
  const usage = state.usage

  return (
    <div className="sv-panel">
      <h2 className="panel-title">模型服务</h2>
      <p className="hint sv-intro">
        用模型翻译外文、初筛资讯、生成中文解读和简报导语。停用后仍可阅读原文和已保存的译文。
      </p>
      <KeyStorage secure={state.secure} />
      <ProviderForm slot="ai" state={state} refresh={refresh} />
      <section className="block sv-block" aria-labelledby="sv-allocation">
        <div className="between sv-section-heading">
          <h3 id="sv-allocation">任务分配与预算</h3>
          <span className="sv-state">{state.prefs.split ? '已保存：独立初筛' : '已保存：共用模型'}</span>
        </div>
        <form
          onSubmit={event => {
            event.preventDefault()
            void run('save', async () => {
              await window.zhaowen.preferences({
                split: separate,
                autoTranslate: autoTranslate ?? state.prefs.autoTranslate,
                ecnuQuick: quick ?? state.prefs.ecnuQuick,
                analyzeLimit: limit === null ? state.prefs.analyzeLimit : Number(limit),
              })
              await refresh()
              setSplit(null)
              setLimit(null)
              setTranslate(null)
              setQuick(null)
              return '已保存任务分配与预算'
            })
          }}
        >
          <fieldset className="sv-fields" disabled={pending !== null}>
            <label className="row">
              <input
                type="checkbox"
                className="switch"
                checked={autoTranslate ?? state.prefs.autoTranslate}
                onChange={e => {
                  setTranslate(e.target.checked)
                  setNotice(null)
                }}
              />
              外文自动翻译为中文
            </label>
            <p className="hint sv-hint">
              启用主要模型和自动翻译后，立即开始分批翻译已收录的外文标题和摘录，每轮最多 48
              篇。打开社区帖子时还会翻译外文原帖与最多 10
              条评论。译文保存在本机，原文未变时不重复请求。自动翻译独立使用模型额度。
            </p>
            <label className="row">
              <input
                className="switch"
                type="checkbox"
                checked={separate}
                onChange={event => {
                  setSplit(event.target.checked)
                  setNotice(null)
                }}
              />
              为初筛单独配置模型
            </label>
            <p className="hint sv-hint">
              {separate
                ? '初筛、订阅解析和检索词生成交给初筛模型；主要模型仍负责解读和简报导语。'
                : '初筛、订阅解析、检索词生成、深度解读和简报导语共用主要模型。'}
              使用 ChatECNU 官方 ecnu-plus 或 ecnu-max
              时，解析、检索词生成和初筛采用高思考强度（high），会增加耗时和用量。
            </p>
            {separate && !state.prefs.fast.enabled && (
              <p className="hint sv-hint">保存独立初筛分配前，请先在下方启用并保存初筛模型。</p>
            )}
            {isEcnuPlus(separate ? state.prefs.fast : state.prefs.ai) && (
              <>
                <label className="row">
                  <input
                    type="checkbox"
                    className="switch"
                    checked={quick ?? state.prefs.ecnuQuick}
                    onChange={e => {
                      setQuick(e.target.checked)
                      setNotice(null)
                    }}
                  />
                  深度解读为 0 时仍自动生成快讯
                </label>
                <p className="hint sv-hint">
                  更新时，ecnu-plus 将有变化的新闻分成两组同时初筛，最多处理 10
                  条，使用模型额度。只有一条时只发一次。
                </p>
              </>
            )}
            <label className="field sv-numeric">
              每轮深度解读上限
              <input
                type="number"
                min={0}
                max={12}
                step={1}
                required
                value={limit ?? state.prefs.analyzeLimit}
                onChange={event => {
                  setLimit(event.target.value)
                  setNotice(null)
                }}
              />
            </label>
            <p className="hint sv-hint">
              可填 0–12。设为 0 会停止自动深度解读和简报导语，只有单独启用的 ecnu-plus
              快讯会继续初筛。自动翻译、手动整理和主题查询单独控制。
            </p>
            <div className="sv-actions">
              <button className="primary" type="submit" disabled={separate && !state.prefs.fast.enabled}>
                {pending ? '保存中…' : '保存任务分配与预算'}
              </button>
            </div>
          </fieldset>
        </form>
        <Feedback notice={notice} />
      </section>
      {separate && <ProviderForm slot="fast" state={state} refresh={refresh} />}
      <section className="block sv-block" aria-labelledby="sv-model-data">
        <h3 id="sv-model-data">发送给模型的数据</h3>
        <p className="hint">
          翻译向主要模型发送原题、摘录、语言和编号。社区讨论翻译发送外文文字、类型、语言和临时编号，不附加作者或原帖地址。官方
          ecnu-plus
          更新时最多同时处理两个请求，检索词生成、新闻初筛、翻译和解读共用。可随时切换原文与译文，离线阅读不再请求服务。
        </p>
        <p className="hint">
          按任务发送订阅描述、主题规则（名称、关键词、排除词、事件类型、地区、语言），或新闻标题、摘录、来源名称和编号、语言、日期、事件编号及不确定性标记。生成简报导语时发送入选事件的标题、摘要、编号和来源数量。请求包含所选模型
          ID；密钥仅用于认证。
        </p>
      </section>
      <section className="block sv-block" aria-labelledby="sv-model-usage">
        <h3 id="sv-model-usage">实际用量与最近运行</h3>
        <p className="hint">
          费用未知，由服务商计费。以下是本机按模型记录的调用和服务商返回的令牌数，包含连接测试；未返回完整用量的次数单独列出。
        </p>
        {usage.length === 0 ? (
          <p className="hint sv-hint">尚无模型调用记录。</p>
        ) : (
          <ul className="sv-usage">
            {usage.map(item => (
              <li key={item.model}>
                <strong>{item.model}</strong>
                <span>{item.calls.toLocaleString('zh-CN')} 次调用</span>
                <span>
                  输入 {item.input.toLocaleString('zh-CN')} ／ 输出 {item.output.toLocaleString('zh-CN')}
                </span>
                <span>用量不完整 {item.unknown.toLocaleString('zh-CN')} 次</span>
              </li>
            ))}
          </ul>
        )}
        <p className="sv-last">
          <strong>最近模型状态</strong>
          <span>{state.aiStatus ?? state.runtime.report?.aiMessage ?? '尚无运行结果或错误记录。'}</span>
        </p>
      </section>
    </div>
  )
}

const engineNotes: Record<SearchConfig['engine'], string> = {
  bing: 'Bing 免费检索公开网页索引，不需要密钥。结果时间可能只是索引时间，不能当作文章发布时间。',
  brave: 'Brave 搜索需要 API 密钥，可能付费。费用和额度以服务商为准。',
  tavily: 'Tavily 搜索需要 API 密钥，可能付费。费用和额度以服务商为准。',
  searxng: '使用你自建的公开 HTTPS 实例，需要实例开放 JSON 搜索，无需填写密钥。',
}

export function SearchPanel({ state, refresh }: PanelProps) {
  const saved = state.prefs.search
  const [draft, setDraft] = useState<Partial<SearchConfig>>({})
  const [days, setDays] = useState<string | null>(null)
  const secret = useRef<HTMLInputElement>(null)
  const { pending, notice, setNotice, run } = useFormAction()
  const config = { ...saved, ...draft }
  const keyStatus = state.keys.search
  const needsKey = config.engine === 'brave' || config.engine === 'tavily'
  const custom = config.engine === 'searxng'
  const endpoint = custom ? config.endpoint.trim() : ''
  const changedService = config.engine !== saved.engine || endpoint !== saved.endpoint
  const lastError = state.sources
    .filter(
      source =>
        source.kind === 'H' &&
        source.lastAttempt !== undefined &&
        ['needsConfig', 'limited', 'denied', 'offline', 'failed'].includes(source.status),
    )
    .sort((left, right) => (right.lastAttempt ?? 0) - (left.lastAttempt ?? 0))[0]

  function change(changes: Partial<SearchConfig>) {
    setDraft(current => ({ ...current, ...changes }))
    setNotice(null)
  }

  function submit(action: Action) {
    void run(action, async () => {
      if (action === 'clear') {
        if (secret.current) secret.current.value = ''
        await window.zhaowen.saveSearch({ config: { ...saved, enabled: false }, clear: true })
        await refresh()
        setDraft(current => ({ ...current, enabled: false }))
        return '已清除搜索密钥并停用服务'
      }
      const key = needsKey ? secret.current?.value.trim() || undefined : undefined
      if (secret.current) secret.current.value = ''
      const value = { ...config, endpoint, days: days === null ? config.days : Number(days) }
      if (custom && !/^https:\/\//i.test(endpoint)) throw new Error('请填写自建 SearXNG 实例的 HTTPS 地址。')
      const availableKey = !changedService && (keyStatus === 'encrypted' || keyStatus === 'memory')
      if ((action === 'test' || value.enabled) && needsKey && !key && !availableKey) {
        throw new Error('请填写所选搜索服务的 API 密钥。只保存配置时，可先保持停用。')
      }
      const credentials = key ? { key } : changedService ? { clear: true } : {}
      if (action === 'test') return await window.zhaowen.testSearch({ config: value, ...credentials })
      await window.zhaowen.saveSearch({ config: value, ...credentials })
      await refresh()
      setDraft({})
      setDays(null)
      return '已保存搜索设置'
    })
  }

  return (
    <div className="sv-panel">
      <h2 className="panel-title">主动搜索</h2>
      <p className="hint sv-intro">
        保存搜索设置后，在「关注领域」为主题添加主动搜索，刷新时才会检索。Bing
        支持中英文分开查询，每个任务每轮最多查两次。
      </p>
      <section className="block sv-block" aria-labelledby="sv-search-service">
        <div className="between sv-section-heading">
          <h3 id="sv-search-service">搜索服务</h3>
          <span className="sv-state">{saved.enabled ? '已保存：启用' : '已保存：停用'}</span>
        </div>
        <form
          onSubmit={event => {
            event.preventDefault()
            submit('save')
          }}
        >
          <fieldset className="sv-fields" disabled={pending !== null}>
            <label className="row">
              <input
                className="switch"
                type="checkbox"
                checked={config.enabled}
                onChange={event => change({ enabled: event.target.checked })}
              />
              启用主动搜索
            </label>
            <div className="sv-grid">
              <label className="field">
                搜索引擎
                <select
                  value={config.engine}
                  onChange={event => {
                    if (secret.current) secret.current.value = ''
                    const engine = event.target.value as SearchConfig['engine']
                    change({ engine, endpoint: engine === saved.engine ? saved.endpoint : '' })
                  }}
                >
                  <option value="bing">Bing 公开网页索引</option>
                  <option value="brave">Brave 搜索</option>
                  <option value="tavily">Tavily 搜索</option>
                  <option value="searxng">SearXNG 自建实例</option>
                </select>
              </label>
              <label className="field sv-numeric">
                搜索时间范围
                <input
                  aria-label="搜索时间范围"
                  aria-describedby="sv-search-days"
                  type="number"
                  min={1}
                  max={365}
                  step={1}
                  required
                  value={days ?? config.days}
                  onChange={event => {
                    setDays(event.target.value)
                    setNotice(null)
                  }}
                />
              </label>
            </div>
            <p className="hint sv-hint" id="sv-search-days">
              近 1–365 天。日期不明的结果仍可能出现。
            </p>
            <p className="hint sv-note">
              <Info aria-hidden="true" size={15} />
              <span>{engineNotes[config.engine]}</span>
            </p>
            {custom && (
              <label className="field">
                自建 HTTPS 地址
                <input
                  type="url"
                  value={config.endpoint}
                  required
                  maxLength={2048}
                  spellCheck={false}
                  onChange={event => change({ endpoint: event.target.value })}
                />
              </label>
            )}
            {needsKey && (
              <div className="sv-credential">
                <label className="field">
                  搜索 API 密钥
                  <input
                    ref={secret}
                    type="password"
                    autoComplete="new-password"
                    maxLength={8192}
                    placeholder="留空不填写新密钥"
                  />
                </label>
                <p className="hint sv-hint">
                  <span className="sv-key-state">{keyLabels[keyStatus]}</span>
                  {changedService ? ' · 已保存的旧密钥不能用于新服务。' : ''}
                </p>
              </div>
            )}
            {!needsKey && changedService && keyStatus !== 'missing' && (
              <p className="hint sv-hint">保存当前设置会清除原搜索服务的密钥。</p>
            )}
            <div className="sv-actions">
              <button className="primary" type="submit">
                {pending === 'save' ? '保存中…' : '保存搜索设置'}
              </button>
              <button className="secondary" type="button" onClick={() => submit('test')}>
                {pending === 'test' ? '测试中…' : '测试连接'}
              </button>
              {keyStatus !== 'missing' && (
                <button className="danger" type="button" onClick={() => submit('clear')}>
                  清除密钥并停用
                </button>
              )}
            </div>
            <p className="hint sv-hint">
              测试只发送固定检索词及必要的搜索参数；有密钥时用于认证，付费接口可能消耗额度。测试不保存修改，如有临时密钥，保存时需重新输入。
            </p>
          </fieldset>
        </form>
        <Feedback notice={notice} />
      </section>
      <section className="block sv-block" aria-labelledby="sv-search-data">
        <h3 id="sv-search-data">发送给搜索服务的数据</h3>
        <p className="hint sv-note">
          <ArrowRightLeft aria-hidden="true" size={15} />
          <span>
            按引擎发送检索词、站点限制和适用的时间范围；不发送新闻正文、收藏或阅读记录。Bing
            在本机按可用日期筛选。
          </span>
        </p>
        <KeyStorage secure={state.secure} />
        <p className="sv-last">
          <strong>最近记录的搜索错误</strong>
          <span>{lastError ? `${lastError.name}：${lastError.message}` : '尚无错误记录。'}</span>
        </p>
      </section>
    </div>
  )
}
