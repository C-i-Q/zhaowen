import { useEffect, useState } from 'react'
import { ArrowUpCircle, Download, ExternalLink, RefreshCw, ShieldCheck } from 'lucide-react'
import type { UpdateState } from '../shared/release.ts'
import { api, dateText, messageOf } from './common.tsx'
import { clock } from '../shared/edition.ts'

export function useUpdate() {
  const [data, set] = useState<UpdateState>()
  useEffect(() => {
    const off = api.onUpdate(set)
    void api
      .updateState()
      .then(set)
      .catch(() => {})
    return off
  }, [])
  return data
}

export function VersionButton({ go, version }: { go: () => void; version: string }) {
  const update = useUpdate()
  const found = update?.latest
  const state = update?.status === 'downloading' ? `${update.percent ?? 0}%` : found ? '有新版' : ''
  return (
    <button
      className={'version-entry' + (found ? ' available' : '')}
      aria-label={`检查更新，当前版本 v${version}${found ? `，新版 v${found}` : ''}`}
      onClick={go}
      title={found ? `朝闻 v${found} 已发布` : '版本与更新'}
    >
      <span>v{version}</span>
      {state && (
        <strong>
          <ArrowUpCircle size={14} />
          <span>{state}</span>
        </strong>
      )}
    </button>
  )
}

export function Updates() {
  const data = useUpdate()
  const [input, setInput] = useState<string>()
  const [trust, setTrust] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  if (!data) return <p className="hint">正在读取版本信息…</p>
  const repo = input ?? data.repository
  const changed = repo.trim() !== data.repository
  const busy = ['checking', 'downloading', 'installing', 'verifying'].includes(data.status) || saving
  const check = async () => {
    setError('')
    if (!data.repository) {
      setError('请先填写准备接收更新的 GitHub 公开仓库。')
      return
    }
    try {
      await api.checkUpdate()
    } catch (e) {
      setError(messageOf(e))
    }
  }
  async function save(value: string, automatic: boolean) {
    setError('')
    setSaving(true)
    try {
      await api.setUpdates({ repository: value, automatic, trust })
      setInput(undefined)
      setTrust(false)
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className="block update-block">
      <h3>软件更新</h3>
      <div className="between update-actions">
        <div>
          <b>{data.latest ? `新版本 v${data.latest}` : `当前版本 v${data.current}`}</b>
          <p className="hint" role="status">
            {data.message}
          </p>
        </div>
        {['downloading', 'checking'].includes(data.status) ? (
          <button className="secondary" onClick={() => void api.cancelUpdate()}>
            取消
          </button>
        ) : (
          <button className="secondary" disabled={busy || changed} onClick={() => void check()}>
            <RefreshCw size={15} />
            检查更新
          </button>
        )}
      </div>
      {data.status === 'downloading' && <progress max={100} value={data.percent ?? 0} aria-label="下载进度" />}
      {data.checkedAt && (
        <p className="hint">
          上次检查：{dateText(data.checkedAt)} {clock(data.checkedAt)}
        </p>
      )}
      {data.latest && (
        <div className="release-note">
          <h4>更新说明</h4>
          <p>{data.notes || '此版本未提供更新说明。'}</p>
          {data.canInstall && (
            <>
              <p className="hint">
                来自 github.com/{data.repository}，下载约 {Math.ceil((data.size ?? 0) / 1048576)} MB。将核对
                GitHub 提供的
                SHA-256。安装后自动重启，保留本机资料。免安装版会转为当前用户安装版，原文件夹仍保留。
              </p>
              <button
                className="primary"
                disabled={busy || changed}
                onClick={() => {
                  setError('')
                  void api.installUpdate(data.latest!).catch(e => setError(messageOf(e)))
                }}
              >
                <Download size={16} />
                安装并重启
              </button>
            </>
          )}
        </div>
      )}
      {data.repository && (data.latest || data.status === 'error') && (
        <div className="release-help">
          <button
            className="quiet"
            disabled={busy || changed}
            title={`在默认浏览器查看 github.com/${data.repository} 的最新正式版`}
            onClick={() => {
              setError('')
              void api.openReleases().catch(e => setError(messageOf(e)))
            }}
          >
            <ExternalLink size={15} /> 打开 GitHub 发布页
          </button>
          <p className="hint">手动下载时请用同一版本的 SHA256SUMS.txt 核对文件。</p>
        </div>
      )}
      <label className="setting-row">
        <div>
          <b>自动检查新版本</b>
          <p className="hint">每天查看一次正式版，有更新时在左下角和提醒中心提示。安装前由你确认。</p>
        </div>
        <input
          type="checkbox"
          aria-label="自动检查新版本"
          className="switch"
          checked={data.automatic}
          disabled={busy || changed || !data.repository}
          onChange={e => void save(repo, e.target.checked)}
        />
      </label>
      {data.locked ? (
        <p className="hint row">
          <ShieldCheck size={16} />
          更新仓库：github.com/{data.repository}
        </p>
      ) : (
        <div className="update-origin">
          <label className="field">
            GitHub 仓库
            <input
              aria-label="GitHub 仓库"
              value={repo}
              disabled={busy}
              placeholder="用户名/仓库名 或 https://github.com/用户名/仓库名"
              spellCheck={false}
              maxLength={200}
              onChange={e => {
                setInput(e.target.value)
                setTrust(false)
                setError('')
              }}
            />
          </label>
          <p className="hint">仅填写朝闻作者公布的仓库。该仓库的发布者可以为此电脑提供可执行更新。</p>
          {changed && repo.trim() && (
            <label className="row">
              <input type="checkbox" checked={trust} onChange={e => setTrust(e.target.checked)} />
              我信任此仓库发布的安装程序
            </label>
          )}
          <div>
            <button
              className="secondary"
              disabled={busy || !changed || (!!repo.trim() && !trust)}
              onClick={() => void save(repo, data.automatic)}
            >
              保存更新来源
            </button>
          </div>
        </div>
      )}
      {error && error !== data.message && (
        <p role="alert" className="error-line">
          {error}
        </p>
      )}
    </section>
  )
}
