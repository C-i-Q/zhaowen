import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import electron from 'electron'

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('请在 Windows x64 中构建。')
if (resolve(electron) !== resolve('node_modules/electron/dist/electron.exe') || !existsSync(electron)) {
  throw Error('未找到锁定的 Electron 运行时。请确认依赖与下载设置。')
}
