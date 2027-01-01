import { ipcMain } from 'electron'
import type { BrowserWindow } from 'electron'
import { methods, validateInput, validateOutput, type Handlers, type Method } from '../shared/contract.ts'
import { NetworkError } from './network.ts'
import { ProviderError } from './providers.ts'
import { SearchError } from './search.ts'
import { PublicError } from './sync.ts'
import { UpdateError } from './updates.ts'

export function registerHandlers(window: BrowserWindow, localUrl: string, handlers: Handlers) {
  for (const method of Object.keys(methods) as Method[]) {
    ipcMain.handle(`zhaowen:${method}`, async (event, value: unknown) => {
      try {
        const sender = event.senderFrame
        if (
          window.isDestroyed() ||
          event.sender !== window.webContents ||
          !sender ||
          sender !== event.sender.mainFrame ||
          sender.url !== localUrl
        ) {
          return { ok: false, error: '调用来源不受信任。' }
        }
        const parsed = validateInput(method, value)
        const handler = handlers[method] as (arg: unknown) => unknown
        return { ok: true, data: validateOutput(method, await handler(parsed)) }
      } catch (e) {
        const safe =
          e instanceof PublicError ||
          e instanceof ProviderError ||
          e instanceof SearchError ||
          e instanceof NetworkError ||
          e instanceof UpdateError
        // Electron propagates thrown main errors (and sometimes stack traces) to the caller.
        return { ok: false, error: safe ? e.message : '操作未完成，请检查填写的信息或稍后再试。' }
      }
    })
  }
}
