import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { z } from 'zod'
import type { Storage } from './storage.ts'
import { NetworkError, request } from './network.ts'
import { newer, repositoryName, stableVersion, type UpdateState } from '../shared/release.ts'
export { repositoryName }

export class UpdateError extends Error {}
const releaseSchema = z.object({
  tag_name: z.string(),
  draft: z.literal(false),
  prerelease: z.literal(false),
  body: z.string().nullish(),
  html_url: z.string(),
  assets: z.array(z.unknown()).max(1000),
})
const installerSchema = z.object({
  name: z.string(),
  browser_download_url: z.string(),
  state: z.literal('uploaded'),
  digest: z.string().regex(/^sha256:[\da-f]{64}$/i),
  size: z
    .number()
    .int()
    .min(1024 * 1024)
    .max(260 * 1024 * 1024),
})
type Installer = { url: string; size: number; sha256: string }
type Release = { version: string; notes: string; installer?: Installer }
const updateHosts = new Set([
  'https://release-assets.githubusercontent.com',
  'https://objects.githubusercontent.com',
  'https://github-releases.githubusercontent.com',
])
const trustedRedirect = (url: URL) => !url.username && !url.password && !url.hash && updateHosts.has(url.origin)

/** Trust the configured GitHub repository for both release metadata and the expected asset digest. */
export function parseRelease(input: unknown, repo: string, current: string): Release | undefined {
  const info = releaseSchema.safeParse(input)
  if (!info.success) throw new UpdateError('没有可识别的正式版发布信息。')
  const data = info.data
  let version: string
  try {
    version = stableVersion(data.tag_name)
  } catch {
    throw new UpdateError('发布标签应使用 v1.2.3 这样的正式版本号。')
  }
  const base = `https://github.com/${repositoryName(repo)}/releases`
  if (data.html_url.toLowerCase() !== `${base}/tag/${data.tag_name}`.toLowerCase())
    throw new UpdateError('发布页与所选仓库不一致。')
  if (!newer(version, current)) return
  const name = `Zhaowen-Setup-${version}-x64.exe`
  const url = `${base}/download/${data.tag_name}/${name}`
  const candidates = data.assets.filter(x => x && typeof x === 'object' && 'name' in x && x.name === name)
  const found = candidates.length === 1 ? installerSchema.safeParse(candidates[0]) : undefined
  const installer =
    found?.success && found.data.browser_download_url.toLowerCase() === url.toLowerCase()
      ? {
          url: found.data.browser_download_url,
          size: found.data.size,
          sha256: found.data.digest.slice(7).toLowerCase(),
        }
      : undefined
  const notes = (data.body ?? '')
    .replace(/[\x00-\x08\x0b-\x1f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\[([^\]]{1,200})\]\([^)]+\)/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*/g, '')
    .trim()
    .slice(0, 5000)
  return { version, notes, installer }
}

export const installerArgs = [
  '/S',
  '/currentuser',
  '--updated',
  '--force-run',
  '--no-desktop-shortcut',
] as const
export function launchInstaller(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(path, installerArgs, {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      shell: false,
    })
    child.once('error', () => reject(new UpdateError('安装程序无法启动，请检查 Windows 安全提示或文件权限。')))
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

type UpdaterOptions = {
  current: string
  repository: string
  directory: string
  packaged: boolean
  time?: () => number
  send?: typeof request
  changed: (state: UpdateState) => void
  available: (version: string) => void
  launch: (path: string) => Promise<void>
}
type UpdateSettings = {
  repository: string
  automatic: boolean
  lastAttempt?: number
  lastSuccess?: number
  notified?: string
  knownVersion?: string
  notes?: string
  size?: number
  expectedHash?: string
  installing?: string
}
const day = 86400000
const checkingText = '正在检查 GitHub 正式版…'
const disconnected = '此构建未绑定仓库。填写可信的 GitHub 仓库后即可检查更新。'
const cachedFile = /^zhaowen-[\da-f-]{36}\.(?:partial|exe)$/
function failure(e: unknown) {
  if (e instanceof Error && e.name === 'AbortError') return '已取消本次更新。'
  if (e instanceof UpdateError) return e.message
  if (e instanceof NetworkError) {
    if (e.code === 'aborted') return '已取消本次更新。'
    if (e.code === 'offline' || e.code === 'timeout') return '连接 GitHub 失败，联网后可再试。'
    if (e.code === 'tooLarge' || e.code === 'blocked' || e.code === 'redirect')
      return '更新来源或下载大小不符合要求，已停止。'
  }
  return '更新未完成，请检查网络连接、磁盘空间和目录权限。'
}

export class Updater {
  private db: Storage
  private opts: UpdaterOptions
  private data: UpdateSettings
  private view: UpdateState
  private checking?: Promise<UpdateState>
  private operation?: AbortController
  private closed = false
  constructor(db: Storage, options: UpdaterOptions) {
    this.db = db
    this.opts = options
    const stored = db.get<UpdateSettings>('release-settings')
    const repo = options.repository
      ? repositoryName(options.repository)
      : stored?.repository
        ? repositoryName(stored.repository)
        : ''
    this.data = stored && stored.repository === repo ? stored : { repository: repo, automatic: true }
    const pending = !!this.data.knownVersion && newer(this.data.knownVersion, options.current)
    const success = this.data.installing && this.data.installing === options.current
    this.view = {
      status: !repo ? 'unconfigured' : pending ? 'available' : 'idle',
      repository: repo,
      automatic: this.data.automatic,
      locked: !!options.repository,
      checkedAt: this.data.lastSuccess,
      current: options.current,
      canInstall: pending && options.packaged && !!this.data.size && !!this.data.expectedHash,
      message: !repo
        ? disconnected
        : success
          ? `已更新到 v${options.current}。`
          : pending
            ? `有新版 v${this.data.knownVersion} 可用。`
            : '可检查 GitHub 上的最新正式版。',
      ...(pending ? { latest: this.data.knownVersion, notes: this.data.notes, size: this.data.size } : {}),
    }
    if (this.data.installing) {
      this.data.installing = undefined
      this.persist()
    }
    void this.cleanOldFiles()
  }
  private now() {
    return this.opts.time?.() ?? Date.now()
  }
  private persist() {
    if (!this.closed) this.db.set('release-settings', this.data)
  }
  private publish(change: Partial<UpdateState>) {
    this.view = { ...this.view, ...change }
    if (!this.closed) this.opts.changed(this.state())
    return this.state()
  }
  state(): UpdateState {
    return { ...this.view }
  }
  releasePage(): string {
    if (this.closed || !this.data.repository) throw new UpdateError('请先设置可信的 GitHub 更新仓库。')
    // Only use the bound repository. Neither release notes nor the renderer
    // supply a URL, tag, redirect destination or executable file name.
    return `https://github.com/${repositoryName(this.data.repository)}/releases/latest`
  }
  close() {
    this.closed = true
    this.operation?.abort()
  }
  cancel() {
    if (this.view.status === 'downloading' || this.view.status === 'checking') this.operation?.abort()
  }
  configure(value: string, automatic: boolean) {
    if (this.operation || this.view.status === 'installing') throw new UpdateError('请等待当前更新操作结束。')
    let repo: string
    try {
      repo = value.trim() ? repositoryName(value) : ''
    } catch {
      throw new UpdateError('请填写有效的 GitHub 仓库地址，如 用户名/仓库名。')
    }
    if (this.view.locked && repo !== this.opts.repository)
      throw new UpdateError('发行版固定使用构建时绑定的仓库。')
    if (this.data.repository === repo) {
      this.data.automatic = automatic
      this.persist()
      return this.publish({ automatic })
    }
    this.data = { repository: repo, automatic }
    this.persist()
    return this.publish({
      repository: repo,
      automatic,
      status: repo ? 'idle' : 'unconfigured',
      checkedAt: undefined,
      latest: undefined,
      notes: undefined,
      size: undefined,
      percent: undefined,
      canInstall: false,
      message: repo ? '更新来源已保存。' : disconnected,
    })
  }
  private async latest(signal: AbortSignal) {
    const repo = this.data.repository
    const endpoint = `https://api.github.com/repos/${repo}/releases/latest`
    const response = await (this.opts.send ?? request)(endpoint, {
      maxRedirects: 0,
      timeoutMs: 18000,
      maxBytes: 2 * 1024 * 1024,
      signal,
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    })
    signal.throwIfAborted()
    if (response.status === 404) throw new UpdateError('仓库尚未公开，或还没有正式发布的版本。')
    if (response.status === 429 || response.status === 403)
      throw new UpdateError('GitHub 限流或拒绝访问，请稍后重试。')
    if (response.url !== endpoint || response.status !== 200)
      throw new UpdateError('未能读取 GitHub 发布信息。')
    let json: unknown
    try {
      json = JSON.parse(response.text())
    } catch {
      throw new UpdateError('GitHub 返回的发布信息无法解析。')
    }
    return parseRelease(json, repo, this.opts.current)
  }
  check(manual = true): Promise<UpdateState> {
    if (this.checking) return this.checking
    if (this.closed || !this.data.repository || this.operation || this.view.status === 'installing')
      return Promise.resolve(this.state())
    const since = this.now() - (this.data.lastAttempt ?? 0)
    const interval = this.data.lastSuccess === this.data.lastAttempt ? day : 3 * 3600000
    if (!manual && (!this.data.automatic || (this.data.lastAttempt && since >= 0 && since < interval)))
      return Promise.resolve(this.state())
    const task = (this.operation = new AbortController())
    this.data.lastAttempt = this.now()
    this.persist()
    this.publish({ status: 'checking', message: checkingText, canInstall: false })
    this.checking = this.latest(task.signal)
      .then(release => {
        this.data.expectedHash = release?.installer?.sha256
        this.data.lastSuccess = this.data.lastAttempt
        this.data.knownVersion = release?.version
        this.data.notes = release?.notes
        this.data.size = release?.installer?.size
        const first = release && this.data.notified !== release.version
        if (first) this.data.notified = release.version
        this.persist()
        const result = this.publish({
          checkedAt: this.data.lastSuccess,
          status: release ? 'available' : 'current',
          latest: release?.version,
          notes: release?.notes,
          percent: undefined,
          size: release?.installer?.size,
          canInstall: !!release?.installer && this.opts.packaged,
          message: !release
            ? '已是最新正式版。'
            : !release.installer
              ? '已发布新版，但缺少可验证的 Windows x64 安装包。'
              : this.opts.packaged
                ? `发现新版本 v${release.version}。`
                : '开发模式只检查版本，安装请使用正式版。',
        })
        if (first && !this.closed) this.opts.available(release.version)
        return result
      })
      .catch(e => this.publish({ status: 'error', message: failure(e), canInstall: false }))
      .finally(() => {
        this.operation = undefined
        this.checking = undefined
      })
    return this.checking
  }
  private async cleanOldFiles() {
    try {
      for (const item of await readdir(this.opts.directory, { withFileTypes: true })) {
        if (!item.isFile() || !cachedFile.test(item.name)) continue
        const path = join(this.opts.directory, item.name)
        if (Date.now() - (await stat(path)).mtimeMs > day) await rm(path, { force: true })
      }
    } catch {
      /* No prior staging area, or a previous installer is still using it. */
    }
  }
  private async stage(installer: Installer, signal: AbortSignal) {
    await mkdir(this.opts.directory, { recursive: true })
    const base = join(this.opts.directory, `zhaowen-${randomUUID()}`)
    const temp = base + '.partial',
      final = base + '.exe'
    const file = await open(temp, 'wx+', 0o600)
    let size = 0,
      percent = -1
    const sha = createHash('sha256')
    const chunk = async (data: Uint8Array) => {
      signal.throwIfAborted()
      size += data.length
      if (size > installer.size) throw new UpdateError('更新包体积校验失败。')
      sha.update(data)
      await file.writeFile(data)
      const next = Math.floor((100 * size) / installer.size)
      if (next !== percent) {
        percent = next
        this.publish({ status: 'downloading', percent, message: `正在下载 ${percent}%` })
      }
    }
    try {
      try {
        const response = await (this.opts.send ?? request)(installer.url, {
          maxBytes: installer.size,
          maxRedirects: 3,
          redirectAllowed: trustedRedirect,
          headers: { Accept: 'application/octet-stream', 'Accept-Encoding': 'identity' },
          timeoutMs: 600_000,
          signal,
          onChunk: chunk,
        })
        signal.throwIfAborted()
        if (
          response.status !== 200 ||
          (response.url !== installer.url && !trustedRedirect(new URL(response.url)))
        )
          throw new UpdateError('无法取得匹配的安装包。')
        if (!size && response.bytes.length) await chunk(response.bytes)
        this.publish({ status: 'verifying', message: '正在核对安装包和 GitHub 提供的 SHA-256…' })
        if (
          size !== installer.size ||
          sha.digest('hex') !== installer.sha256 ||
          (await file.stat()).size !== installer.size
        )
          throw new UpdateError('安装包完整性校验失败，已取消安装。')
        const head = Buffer.alloc(4096)
        await file.read(head, 0, head.length, 0)
        const offset = head.readUInt32LE(60)
        if (
          head.toString('ascii', 0, 2) !== 'MZ' ||
          offset < 64 ||
          offset > head.length - 6 ||
          head.readUInt32LE(offset) !== 0x4550 ||
          ![0x14c, 0x8664].includes(head.readUInt16LE(offset + 4))
        )
          throw new UpdateError('Windows 安装程序格式校验失败。')
        await file.sync()
      } finally {
        await file.close()
      }
      signal.throwIfAborted()
      await rename(temp, final)
      return final
    } catch (e) {
      await rm(temp, { force: true }).catch(() => {})
      if (e instanceof NetworkError && !signal.aborted) {
        if (e.code === 'timeout')
          throw new UpdateError('安装包下载超时，未安装更新。可重新检查，或在 GitHub 发布页手动下载。')
        if (e.code === 'offline') throw new UpdateError('安装包下载中断，未安装更新。网络恢复后可重新检查。')
      }
      throw e
    }
  }
  async install(version: string): Promise<void> {
    if (!this.opts.packaged) throw new UpdateError('请从 Windows 正式版安装更新。')
    if (
      this.closed ||
      this.operation ||
      !this.view.canInstall ||
      this.view.latest !== version ||
      !this.data.repository
    )
      throw new UpdateError('请重新检查更新后再安装。')
    const task = (this.operation = new AbortController())
    this.publish({ status: 'downloading', canInstall: false, percent: 0, message: '正在确认所选版本…' })
    let path: string | undefined
    try {
      const release = await this.latest(task.signal)
      if (
        !release?.installer ||
        release.version !== version ||
        release.installer.sha256 !== this.data.expectedHash ||
        release.installer.size !== this.data.size
      )
        throw new UpdateError('发布内容已经变化，请重新检查。')
      path = await this.stage(release.installer, task.signal)
      task.signal.throwIfAborted()
      this.data.installing = version
      this.persist()
      await this.opts.launch(path)
      this.publish({ status: 'installing', percent: 100, message: '正在安装，完成后朝闻会自动重新打开。' })
    } catch (e) {
      if (path) await rm(path, { force: true }).catch(() => {})
      this.data.installing = undefined
      this.persist()
      const message = failure(e)
      this.publish({ status: 'error', percent: undefined, message, canInstall: false })
      throw new UpdateError(message)
    } finally {
      this.operation = undefined
    }
  }
}
