import { useState } from 'react'
import { Brain, CircleHelp, Cpu, Globe2, Rss, Settings2, SlidersHorizontal, Sparkles } from 'lucide-react'
import type { Preferences as Prefs } from '../shared/types.ts'
import { api, Close, Modal } from './common.tsx'
import { ModelsPanel, SearchPanel } from './ServicesPanel.tsx'
import { TopicsPanel, SourcesPanel } from './Subscriptions.tsx'
import { Updates } from './Updates.tsx'
import type { Panel, PanelProps } from './panel-types.ts'

const pages = [
  ['general', '常规与提醒', Settings2],
  ['topics', '关注领域', Sparkles],
  ['sources', '来源管理', Rss],
  ['learning', '偏好学习', Brain],
  ['models', '模型服务', Cpu],
  ['search', '主动搜索', Globe2],
  ['about', '关于与更新', CircleHelp],
] as const
type SettingsProps = PanelProps & { panel: Panel; toast: string; dismissed: () => void }

function Toggle({
  label,
  detail,
  checked,
  onChange,
  disabled = false,
}: {
  label: string
  detail?: string
  checked: boolean
  disabled?: boolean
  onChange: (v: boolean) => Promise<unknown>
}) {
  const [pending, setPending] = useState<boolean>()
  return (
    <label className="setting-row">
      <div>
        <b>{label}</b>
        {detail && <p className="hint">{detail}</p>}
      </div>
      <input
        className="switch"
        aria-label={label}
        type="checkbox"
        disabled={disabled || pending !== undefined}
        checked={pending ?? checked}
        onChange={e => {
          const v = e.target.checked
          setPending(v)
          void onChange(v).finally(() => setPending(undefined))
        }}
      />
    </label>
  )
}
function General({ state, perform, refresh }: PanelProps) {
  const p = state.prefs
  const [clear, setClear] = useState(false)
  const save = async (
    changes: Partial<
      Pick<
        Prefs,
        | 'morning'
        | 'evening'
        | 'eveningEnabled'
        | 'quietStart'
        | 'quietEnd'
        | 'intervalMinutes'
        | 'toTray'
        | 'autoRefresh'
        | 'publicProxy'
        | 'notifications'
        | 'important'
        | 'images'
        | 'textSize'
      >
    >,
  ) => {
    await perform(api.preferences(changes))
    await refresh()
  }
  return (
    <>
      <h2 className="panel-title">常规与提醒</h2>
      <div className="block">
        <h3>更新与启动</h3>
        <Toggle
          label="自动刷新"
          detail="启动、唤醒和恢复联网后，补抓到期的来源。"
          checked={p.autoRefresh}
          onChange={autoRefresh => save({ autoRefresh })}
        />
        <label className="setting-row">
          <div>
            <b>默认刷新间隔</b>
            <p className="hint">已关联主题的来源按最短主题间隔刷新。</p>
          </div>
          <select
            aria-label="默认刷新间隔"
            value={p.intervalMinutes}
            onChange={e => void save({ intervalMinutes: Number(e.target.value) })}
          >
            {[15, 30, 60, 120, 180, 360, 720, 1440].map(n => (
              <option value={n} key={n}>
                {n < 60 ? n + ' 分钟' : n / 60 + ' 小时'}
              </option>
            ))}
          </select>
        </label>
        <label className="setting-row">
          <div>
            <b>公开资讯连接方式</b>
            <p className="hint">
              HTTPS 订阅、社区帖子与评论、配图和 Bing 可使用 Windows 设置的本机 HTTP
              代理。模型和付费搜索保持直连。
            </p>
          </div>
          <select
            aria-label="公开资讯连接方式"
            value={p.publicProxy}
            onChange={e => void save({ publicProxy: e.target.value as Prefs['publicProxy'] })}
          >
            <option value="fallback">直连失败时用代理</option>
            <option value="system">优先用系统代理</option>
            <option value="direct">仅直连</option>
          </select>
        </label>
        <Toggle
          label="登录 Windows 时启动"
          checked={state.login}
          disabled={!state.loginAvailable}
          detail={
            state.loginAvailable
              ? '启用托盘时，登录后在后台启动。'
              : '需从固定路径运行正式版，隔离测试时不可用。'
          }
          onChange={v => perform(api.setLogin(v)).then(() => refresh())}
        />
        <Toggle
          label="关闭窗口时留在托盘"
          detail="右键托盘图标可立即刷新或彻底退出。"
          checked={p.toTray}
          onChange={toTray => save({ toTray })}
        />
      </div>
      <div className="block">
        <h3>简报和提醒</h3>
        <label className="setting-row">
          <b>晨报时间</b>
          <input
            type="time"
            aria-label="晨报时间"
            value={p.morning}
            onChange={e => {
              if (e.target.value) void save({ morning: e.target.value })
            }}
          />
        </label>
        <Toggle
          label="增加晚报"
          checked={p.eveningEnabled}
          onChange={eveningEnabled => save({ eveningEnabled })}
        />
        {p.eveningEnabled && (
          <label className="setting-row">
            <b>晚报时间</b>
            <input
              type="time"
              aria-label="晚报时间"
              value={p.evening}
              onChange={e => {
                if (e.target.value) void save({ evening: e.target.value })
              }}
            />
          </label>
        )}
        <Toggle
          label="Windows 桌面通知"
          detail="简报和追踪进展始终保存在提醒中心。"
          checked={p.notifications}
          onChange={notifications => save({ notifications })}
        />
        <Toggle
          label="提醒重要报道"
          detail="仅提醒近期发布、与关注领域高度相关的可靠报道。"
          checked={p.important}
          onChange={important => save({ important })}
        />
        <div className="setting-row">
          <div>
            <b>免打扰时段</b>
            <p className="hint">两端时间相同则全天允许提醒。</p>
          </div>
          <div className="row">
            <input
              type="time"
              aria-label="免打扰开始"
              value={p.quietStart}
              onChange={e => {
                if (e.target.value) void save({ quietStart: e.target.value })
              }}
            />
            至
            <input
              type="time"
              aria-label="免打扰结束"
              value={p.quietEnd}
              onChange={e => {
                if (e.target.value) void save({ quietEnd: e.target.value })
              }}
            />
          </div>
        </div>
      </div>
      <div className="block">
        <h3>阅读</h3>
        <label className="setting-row">
          <b>正文字号</b>
          <select
            aria-label="正文字号"
            value={p.textSize}
            onChange={e => void save({ textSize: Number(e.target.value) })}
          >
            {[14, 16, 18, 20, 22].map(n => (
              <option value={n} key={n}>
                {n} 像素
              </option>
            ))}
          </select>
        </label>
        <Toggle
          label="加载新闻配图"
          detail="阅读时连接来源的图片服务器，最多缓存 100 MB。关闭后只显示文字。"
          checked={p.images}
          onChange={images => save({ images })}
        />
        {clear ? (
          <div className="row">
            <span>仅清理图片，原文和收藏会保留。</span>
            <button
              className="danger"
              onClick={async () => {
                await perform(api.clearImages(), '已清理配图缓存')
                setClear(false)
              }}
            >
              确认清理
            </button>
            <button className="quiet" onClick={() => setClear(false)}>
              取消
            </button>
          </div>
        ) : (
          <button className="secondary" onClick={() => setClear(true)}>
            清理配图缓存
          </button>
        )}
      </div>
    </>
  )
}

function Learning({ state, perform, refresh, dismissed }: SettingsProps) {
  const [confirm, ask] = useState(false)
  return (
    <>
      <h2 className="panel-title">偏好学习</h2>
      <div className="block">
        <Toggle
          label="根据阅读反馈调整排序"
          checked={state.prefs.learning}
          detail="收藏使相似内容靠前，阅读仅作弱参考。不感兴趣会隐藏该条。明确的排除规则始终优先。"
          onChange={async learning => {
            await perform(api.preferences({ learning }))
            await refresh(true)
          }}
        />
        <button className="secondary" onClick={dismissed}>
          管理不感兴趣的报道
        </button>
      </div>
      <div className="block">
        <h3>已学到的偏好</h3>
        <p className="hint">
          正值提高优先级，负值降低优先级，设为 0 可移除。最多保留 40 项。
          {!state.prefs.learning && '学习已暂停，现有偏好不会影响推荐。'}
        </p>
        {state.signals.length ? (
          state.signals.map(s => {
            const name = s.key.startsWith('来源：')
              ? `来源：${state.sources.find(x => x.id === s.key.slice(3))?.name || '已移除来源'}`
              : s.key
            return (
              <label className="setting-row signal" key={s.key}>
                <b>{name}</b>
                <select
                  aria-label={`权重 ${name}`}
                  value={s.weight}
                  onChange={async e => {
                    await perform(api.editSignal({ key: s.key, weight: Number(e.target.value) }))
                    await refresh(true)
                  }}
                >
                  {Array.from({ length: 21 }, (_, i) => 10 - i).map(n => (
                    <option key={n} value={n}>
                      {n > 0 ? '+' + n : n === 0 ? '0 · 移除' : n}
                    </option>
                  ))}
                </select>
              </label>
            )
          })
        ) : (
          <p className="hint learning-empty">暂无记录。阅读或收藏感兴趣的报道后，可以在这里调整。</p>
        )}
      </div>
      {confirm ? (
        <div>
          <p>重置只清除学习结果，保留订阅、收藏、阅读记录和追踪。</p>
          <div className="row">
            <button
              className="danger"
              onClick={async () => {
                await perform(api.resetSignals())
                ask(false)
                await refresh(true)
              }}
            >
              确认重置
            </button>
            <button className="quiet" onClick={() => ask(false)}>
              取消
            </button>
          </div>
        </div>
      ) : (
        <button className="danger" disabled={!state.signals.length} onClick={() => ask(true)}>
          重置偏好学习
        </button>
      )}
    </>
  )
}
function About({ state }: PanelProps) {
  return (
    <>
      <div className="row about-brand">
        <img src="./mark.svg" alt="" />
        <h2>朝闻</h2>
        <small>Windows x64　{state.version}</small>
      </div>
      <Updates />
      <div className="block">
        <h3>在本机阅读</h3>
        <p>
          已收录 {state.count} 件事。数据库、偏好和配图保存在当前 Windows
          用户的应用数据目录。无须服务器，关机或退出后暂停采集。
        </p>
        <p>
          来源提供的摘录、发布时间和链接可在文章页核对。无发布时间的条目只显示发现时间。主题匹配和归并可能有误，模型解读也可能遗漏信息。
        </p>
      </div>
      <div className="block">
        <h3>快捷操作</h3>
        <div className="setting-row">
          <span>搜索本机资讯</span>
          <kbd>Ctrl + K</kbd>
        </div>
        <div className="setting-row">
          <span>逐层返回</span>
          <kbd>Esc</kbd>
        </div>
      </div>
      <button className="secondary" onClick={() => void api.quit()}>
        退出朝闻
      </button>
    </>
  )
}

export function Preferences(props: SettingsProps) {
  const { panel, jump, close, toast } = props
  return (
    <Modal label="阅读偏好" close={close} className="settings">
      <header className="modal-tools">
        <div className="modal-name">
          <SlidersHorizontal size={17} />
          阅读偏好
        </div>
        <Close onClick={close} />
      </header>
      <div className="settings-grid">
        <nav aria-label="设置分类">
          {pages.map(([key, title, Icon]) => (
            <button className={panel === key ? 'selected' : ''} key={key} onClick={() => jump(key)}>
              <Icon size={16} />
              {title}
            </button>
          ))}
        </nav>
        <div key={panel} className="settings-content">
          {panel === 'general' ? (
            <General {...props} />
          ) : panel === 'topics' ? (
            <TopicsPanel {...props} />
          ) : panel === 'sources' ? (
            <SourcesPanel {...props} />
          ) : panel === 'learning' ? (
            <Learning {...props} />
          ) : panel === 'models' ? (
            <ModelsPanel {...props} />
          ) : panel === 'search' ? (
            <SearchPanel {...props} />
          ) : (
            <About {...props} />
          )}
        </div>
      </div>
      {toast && (
        <div role="status" className="toast">
          {toast}
        </div>
      )}
    </Modal>
  )
}
