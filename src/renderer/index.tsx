import { createRoot } from 'react-dom/client'
import { Component, type ReactNode } from 'react'
import { App } from './App.tsx'
import './styles.css'

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <section className="startup">
        <img src="./mark.svg" alt="" />
        <h1>阅读窗口未能显示</h1>
        <p>本机资料会保留。请重新载入，或退出后再打开。</p>
        <button className="primary" onClick={() => location.reload()}>
          重新载入
        </button>
      </section>
    ) : (
      this.props.children
    )
  }
}
createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
)
