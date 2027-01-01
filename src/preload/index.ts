import { contextBridge, ipcRenderer } from 'electron'
import {
  focusTarget,
  methods,
  runtime,
  updateState,
  validateInput,
  validateOutput,
  type Bridge,
  type Method,
} from '../shared/contract.ts'

const api = Object.fromEntries(
  (Object.keys(methods) as Method[]).map(key => [
    key,
    async (input?: unknown) => {
      let value: unknown
      try {
        value = validateInput(key, input)
      } catch {
        throw new Error('填写的数据格式不对，请检查后再试。')
      }
      const reply = await ipcRenderer.invoke(`zhaowen:${key}`, value)
      if (!reply?.ok) throw new Error(typeof reply?.error === 'string' ? reply.error : '操作未完成，请重试。')
      try {
        return validateOutput(key, reply.data)
      } catch {
        throw new Error('无法读取本机数据，请重试。')
      }
    },
  ]),
)

function listen<T>(name: string, validate: (data: unknown) => T, listener: (value: T) => void) {
  if (typeof listener !== 'function') throw new Error('无效的监听器。')
  const handler = (_e: unknown, data: unknown) => listener(validate(data))
  ipcRenderer.on(name, handler)
  return () => {
    ipcRenderer.removeListener(name, handler)
  }
}
const subscriptions: Pick<Bridge, 'onFocus' | 'onProgress' | 'onUpdate'> = {
  onProgress: fn => listen('zhaowen:progress', data => runtime.parse(data), fn),
  onUpdate: fn => listen('zhaowen:update', data => updateState.parse(data), fn),
  onFocus: fn => listen('zhaowen:focus', data => focusTarget.parse(data), fn),
}
contextBridge.exposeInMainWorld('zhaowen', Object.freeze({ ...api, ...subscriptions }))
