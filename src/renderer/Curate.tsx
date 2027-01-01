import { useMemo, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { edition } from '../shared/edition.ts'
import type { State, Story } from '../shared/types.ts'
import { api, Close, messageOf, Modal } from './common.tsx'

export function Curate({
  state,
  stories,
  close,
  finish,
  configure,
}: {
  state: State
  stories: Story[]
  close: () => void
  finish: (s: string) => void
  configure: () => void
}) {
  const prefs = state.prefs
  const model = prefs.split ? prefs.fast : prefs.ai
  const [depth, setDepth] = useState(prefs.ai.enabled ? Math.min(3, prefs.analyzeLimit || 2) : 0)
  const [count, setCount] = useState(10)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [auto, setAuto] = useState(false)
  const list = useMemo(() => {
    const { featured, quick, more } = edition(stories)
    return [...featured, ...quick, ...more].filter(s => !s.digest).slice(0, count)
  }, [stories, count])
  const maxDepth = Math.min(list.length, 5)
  const chosenDepth = Math.min(depth, maxDepth)
  async function run() {
    if (working) return
    setWorking(true)
    setError('')
    try {
      const text = await api.curate({ ids: list.map(s => s.id), depth: chosenDepth })
      if (auto && chosenDepth > 0) await api.preferences({ analyzeLimit: chosenDepth })
      finish(text)
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setWorking(false)
    }
  }
  return (
    <Modal label="AI 整理" close={close} className="curate-dialog">
      <header className="modal-tools">
        <div className="modal-name">
          <Sparkles size={18} />
          AI 整理
        </div>
        <Close onClick={close} />
      </header>
      <section className="curate-body">
        <h2>先读中文速览，再看重点解读</h2>
        <p>从当前列表中选取还没有深入解读的报道，翻译外文、合并重复内容并标明出处。</p>
        <label className="setting-row">
          <b>候选报道上限</b>
          <select
            aria-label="候选报道上限"
            value={count}
            disabled={working}
            onChange={e => setCount(Number(e.target.value))}
          >
            {[5, 10, 15, 20].map(n => (
              <option key={n} value={n}>
                {n} 件
              </option>
            ))}
          </select>
        </label>
        <label className="setting-row">
          <b>深度解读篇数</b>
          <select
            aria-label="深度解读篇数"
            value={chosenDepth}
            disabled={working || !prefs.ai.enabled}
            onChange={e => setDepth(Number(e.target.value))}
          >
            {Array.from({ length: maxDepth + 1 }, (_, i) => (
              <option key={i} value={i}>
                {i ? `最多 ${i} 篇` : '仅快讯'}
              </option>
            ))}
          </select>
        </label>
        {prefs.analyzeLimit === 0 && chosenDepth > 0 && (
          <label className="setting-row">
            <div>
              <b>今后刷新时自动整理</b>
              <p className="hint">
                开启后每轮最多解读 {chosenDepth} 篇，并为新简报生成导语。可在模型服务里关闭。
              </p>
            </div>
            <input
              className="switch"
              type="checkbox"
              aria-label="今后刷新时自动整理"
              checked={auto}
              onChange={e => setAuto(e.target.checked)}
              disabled={working}
            />
          </label>
        )}
        <div className="model-terms">
          <b>
            {list.length ? `本次 ${list.length} 件，最多请求 ${chosenDepth + 1} 次` : '当前没有待整理的资讯'}
          </b>
          <p>
            将标题、摘要、来源与启用的主题规则发送给 {model.model}
            {prefs.split && chosenDepth ? ` 和 ${prefs.ai.model}` : ''}。会消耗服务额度，结果请对照原文。
          </p>
          {working && <p role="status">正在整理。关闭窗口后，本次请求仍会继续。</p>}
        </div>
        {error && (
          <p role="alert" className="error-line">
            {error}
          </p>
        )}
        <div className="between">
          <button className="quiet" disabled={working} onClick={configure}>
            模型服务
          </button>
          <button
            className="primary"
            disabled={!list.length || working || state.runtime.offline}
            onClick={() => void run()}
          >
            {working ? '整理中…' : '开始整理'}
          </button>
        </div>
      </section>
    </Modal>
  )
}
