import type { Bridge } from '../shared/contract.ts'
import type { State } from '../shared/types.ts'

declare global {
  interface Window {
    zhaowen: Bridge
  }
}
export type Panel = 'general' | 'topics' | 'sources' | 'learning' | 'models' | 'search' | 'about'
export type PanelProps = {
  state: State
  refresh: (reload?: boolean) => Promise<void>
  perform: <T>(task: Promise<T>, success?: string) => Promise<T | undefined>
  jump: (panel: Panel, topicId?: string) => void
  close: () => void
  topicId?: string
}
