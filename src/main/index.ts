import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  safeStorage,
  screen,
  session,
  shell,
  Tray,
} from 'electron'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdirSync } from 'node:fs'
import { Library } from './library.ts'
import { Collector, PublicError, sourceUrl } from './sync.ts'
import { Discussions, discussionUrl } from './discussion.ts'
import { quiet, Scheduler } from './scheduler.ts'
import { Updater, launchInstaller } from './updates.ts'
import { Services } from './services.ts'
import { Vault } from './secrets.ts'
import { MediaCache } from './media.ts'
import { verifyPublicUrl, publicUrl } from './network.ts'
import { createPublicRequest } from './public-network.ts'
import { platforms } from './search.ts'
import { registerHandlers } from './ipc.ts'
import type { Handlers } from '../shared/contract.ts'
import type { FocusTarget, Notice, State } from '../shared/types.ts'

const appId = 'cn.zhaowen.reader'
declare const __ZHAOWEN_REPOSITORY__: string
app.setName('朝闻')
app.setAppUserModelId(appId)
const customProfile = app.commandLine.getSwitchValue('user-data-dir')
const profile = customProfile ? resolve(customProfile) : join(app.getPath('appData'), '朝闻')
mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)
app.setPath('sessionData', join(profile, 'session'))
app.setAppLogsPath(join(profile, 'logs'))
let tray: Tray | undefined
let window: BrowserWindow | undefined
let quitting = false
let shutdown: (() => void) | undefined
const file = join(__dirname, 'ui', 'index.html')
const icon = join(__dirname, 'icon256.png')

function show(target?: FocusTarget) {
  if (!window || window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
  if (target) window.webContents.send('zhaowen:focus', target)
}

function createWindow() {
  const work = screen.getPrimaryDisplay().workAreaSize
  const win = new BrowserWindow({
    title: '朝闻',
    width: Math.min(1420, work.width),
    height: Math.min(940, work.height),
    minWidth: Math.min(780, work.width),
    minHeight: Math.min(565, work.height),
    backgroundColor: '#ffffff',
    show: false,
    autoHideMenuBar: true,
    icon,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
      navigateOnDragDrop: false,
      devTools: !app.isPackaged,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.on('will-frame-navigate', e => e.preventDefault())
  win.webContents.on('will-attach-webview', e => e.preventDefault())
  win.webContents.on('render-process-gone', (_e, details) => {
    if (quitting || details.reason === 'clean-exit' || win.isDestroyed()) return
    void dialog
      .showMessageBox(win, {
        type: 'warning',
        title: '朝闻',
        message: '阅读窗口已停止响应。',
        detail: '本机资料仍保留在阅读库中。',
        buttons: ['重新载入', '退出'],
      })
      .then(r => (r.response === 0 ? win.reload() : app.quit()))
  })
  const allowed = new Set(
    ['index.html', 'app.js', 'app.css', 'mark.svg', 'dawn.svg'].map(
      f => pathToFileURL(join(__dirname, 'ui', f)).href,
    ),
  )
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  session.defaultSession.on('will-download', e => e.preventDefault())
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const good =
      allowed.has(details.url) ||
      (details.resourceType === 'image' && /^data:image\/(?:jpeg|webp|png);base64,/i.test(details.url))
    callback({ cancel: !good })
  })
  return win
}

async function start() {
  nativeTheme.themeSource = 'light'
  Menu.setApplicationMenu(null)
  const db = new Library(join(profile, 'news.sqlite'))
  const previousVisit = db.get<number>('lastVisit')
  const vault = new Vault(join(profile, 'credentials'), safeStorage)
  const publicRequest = createPublicRequest(
    () => db.prefs().publicProxy,
    origin => session.defaultSession.resolveProxy(origin),
  )
  const services = new Services(db, vault, undefined, publicRequest)
  const media = new MediaCache(join(profile, 'media'), publicRequest)
  const controller = new AbortController()
  const discussions = new Discussions(db, publicRequest, controller.signal)
  const collector = new Collector(db, publicRequest, (s, signal) => services.searchFor(s, signal))
  const win = (window = createWindow())
  const activeNotifications = new Set<Notification>()
  const notify = (n: Notice) => {
    if (!Notification.isSupported()) return false
    const toast = new Notification({ title: n.title, body: n.message.slice(0, 150), icon, silent: false })
    activeNotifications.add(toast)
    toast.on('click', () => {
      if (!quitting) {
        db.markNotices(n.id)
        show({ storyId: n.storyId, briefId: n.briefId, update: n.update })
      }
    })
    toast.on('close', () => activeNotifications.delete(toast))
    toast.on('failed', () => {
      activeNotifications.delete(toast)
      if (!quitting) db.saveNotice({ ...n, delivery: 'failed' })
    })
    toast.show()
    return true
  }
  const scheduler = new Scheduler(db, {
    time: Date.now,
    modelRevision: () => services.modelRevision,
    connectivity: online => services.setOnline(online),
    collect: (sources, now, progress, signal) => collector.run(sources, now, progress, signal),
    enhance: (result, progress, signal) => services.enhance(result, progress, signal),
    translate: (ids, progress, signal) => services.translatePending(ids, progress, signal),
    writeLead: (brief, signal) => services.writeLead(brief, signal),
    notify,
    progress: runtime => {
      if (!quitting && !win.isDestroyed()) win.webContents.send('zhaowen:progress', runtime)
    },
  })
  const loginAvailable = process.platform === 'win32' && app.isPackaged && !customProfile
  const updater = new Updater(db, {
    current: app.getVersion(),
    repository: __ZHAOWEN_REPOSITORY__,
    directory: join(profile, 'updates'),
    packaged: loginAvailable,
    launch: async path => {
      await launchInstaller(path)
      setImmediate(() => app.quit())
    },
    changed: update => {
      if (!quitting && !win.isDestroyed()) win.webContents.send('zhaowen:update', update)
    },
    available: version => {
      const prefs = db.prefs(),
        time = Date.now()
      const note: Notice = {
        id: `update:${version}`,
        time,
        update: true,
        read: false,
        title: `朝闻 v${version} 已发布`,
        message: '点击查看更新说明，确认后即可安装并重启。',
        delivery: !prefs.notifications ? 'inbox' : quiet(time, prefs) ? 'quiet' : 'failed',
      }
      if (note.delivery === 'failed') {
        try {
          if (notify(note)) note.delivery = 'sent'
        } catch {
          /* Still show the badge and inbox entry. */
        }
      }
      db.saveNotice(note)
      if (!quitting && !win.isDestroyed()) win.webContents.send('zhaowen:progress', scheduler.runtime)
    },
  })
  const checkAutomatically = () => {
    if (loginAvailable && net.isOnline()) void updater.check(false)
  }
  const loginOptions = { path: process.execPath, args: ['--at-login'] }
  const login = () => loginAvailable && app.getLoginItemSettings(loginOptions).openAtLogin
  const state = (): State => ({
    prefs: db.prefs(),
    sources: db.sources(),
    topics: db.topics(),
    signals: db.signals(),
    usage: db.usage(),
    briefs: db.briefs(),
    notices: db.notices(),
    secure: services.secure,
    keys: services.keys(),
    loginAvailable,
    login: login(),
    runtime: scheduler.runtime,
    previousVisit,
    count: Number(db.stats().events),
    version: app.getVersion(),
    aiStatus: db.get('aiStatus'),
  })
  const handlers: Handlers = {
    state,
    list: q => db.stories(q),
    story: id => db.story(id),
    act: ({ id, action, active }) => {
      db.act(id, action, active)
      return db.story(id)!
    },
    preferences: changes => {
      const previous = db.prefs()
      if (changes.split && !previous.fast.enabled) throw new PublicError('请先启用独立的初筛服务。')
      const next = { ...previous, ...changes }
      if (next.eveningEnabled && next.morning >= next.evening) throw new PublicError('晚报时间应晚于晨报。')
      db.updatePrefs(changes)
      if (!previous.autoTranslate && next.autoTranslate && next.ai.enabled) void scheduler.run('translation')
      return state()
    },
    clearHistory: () => {
      db.clearHistory()
    },
    markNotices: id => {
      db.markNotices(id)
    },
    refresh: id => scheduler.run(id ? 'source' : 'manual', Date.now(), id),
    cancelRefresh: () => {
      scheduler.cancel()
    },
    discussion: id => discussions.read(id, !scheduler.runtime.offline),
    translateDiscussion: async id =>
      services.translateDiscussion(id, await discussions.read(id, false), !scheduler.runtime.offline),
    openDiscussion: async id => {
      const origin = db.origin(id)
      if (!origin || !['D', 'E'].includes(origin.kind)) throw new PublicError('找不到这条社区帖子。')
      const url = await verifyPublicUrl(discussionUrl(origin), controller.signal)
      await shell.openExternal(url.href)
    },
    openOriginal: async id => {
      const origin = db.origin(id)
      if (!origin) throw new PublicError('本机未找到原文地址。')
      const url = await verifyPublicUrl(origin.url, controller.signal)
      await shell.openExternal(url.href)
    },
    image: async id => {
      if (!db.prefs().images) return
      const url = db.origin(id)?.image
      if (url) return media.load(url, !scheduler.runtime.offline)
    },
    clearImages: async () => {
      await media.clear()
    },
    discardImage: async id => {
      const url = db.origin(id)?.image
      if (url) await media.discard(url)
    },
    setLogin: value => {
      if (!loginAvailable) throw new PublicError('请从固定位置启动正式版，再设置登录自启。')
      app.setLoginItemSettings({ ...loginOptions, openAtLogin: value, enabled: value })
      if (login() !== value) throw new PublicError('Windows 未应用自启选项，请在“启动应用”中检查权限。')
      return value
    },
    parse: prompt => services.parse(prompt),
    putTopic: input => {
      if (input.sourceIds.some(id => !db.source(id))) throw new PublicError('所选来源已移除，请重新选择。')
      if (input.id && !db.topics().some(t => t.id === input.id)) throw new PublicError('关注领域已移除。')
      const topic = db.putTopic(input)
      if (!db.prefs().onboarded) db.updatePrefs({ onboarded: true })
      return topic
    },
    deleteTopic: id => {
      db.deleteTopic(id)
    },
    editSignal: ({ key, weight }) => {
      db.editSignal(key, weight)
    },
    resetSignals: () => {
      db.resetSignals()
    },
    inspect: url => collector.inspect(sourceUrl(url), controller.signal),
    addAcademic: ({ engine, query }) => {
      try {
        return db.addAcademic(engine, query)
      } catch {
        throw new PublicError('无法添加论文搜索，请检查关键词是否重复。')
      }
    },
    addFeed: async ({ url, name }) => {
      const input = sourceUrl(url)
      const result = await collector.inspect(input, controller.signal)
      try {
        return db.addSource({ name, url: result.url, kind: 'G' })
      } catch {
        throw new PublicError('订阅已存在或无法保存，请检查来源列表。')
      }
    },
    setSource: ({ id, enabled }) => {
      db.changeSource(id, { enabled })
    },
    removeSource: id => {
      try {
        db.removeSource(id)
      } catch {
        throw new PublicError('无法移除此来源，内置来源请直接停用。')
      }
    },
    platforms: () => platforms,
    addSearch: ({ topicId, site }) => {
      const topic = db.topics().find(x => x.id === topicId && x.enabled)
      if (!topic) throw new PublicError('请先添加或启用关注领域。')
      if (!db.prefs().search.enabled) throw new PublicError('请先启用搜索服务。')
      if (site) site = publicUrl(`https://${site}`).hostname
      try {
        return db.addSource({
          name: `${topic.name} · ${site || '全网搜索'}`,
          url: '',
          kind: 'H',
          topicId,
          site,
        })
      } catch {
        throw new PublicError('此主题的搜索范围已添加或无法保存。')
      }
    },
    saveProvider: input => {
      const previous = db.prefs()
      services.saveProvider(input)
      if (input.slot === 'ai' && !previous.ai.enabled && input.config.enabled && previous.autoTranslate)
        void scheduler.run('translation')
      return state()
    },
    testProvider: input => services.testProvider(input),
    saveSearch: input => {
      services.saveSearch(input)
      return state()
    },
    testSearch: input => services.testSearch(input),
    clearKey: slot => {
      services.clearKey(slot)
    },
    analyze: id => services.analyze(id),
    makeBrief: slot => scheduler.makeBrief(slot),
    translate: id => services.translate(id, controller.signal),
    curate: ({ ids, depth }) => services.curate(ids, depth, () => {}, controller.signal),
    updateState: () => updater.state(),
    checkUpdate: () => updater.check(true),
    openReleases: async () => {
      const page = publicUrl(updater.releasePage())
      if (page.origin !== 'https://github.com') throw new PublicError('无法确认发布页地址。')
      try {
        await shell.openExternal(page.href)
      } catch {
        throw new PublicError('无法打开发布页，请检查系统默认浏览器。')
      }
    },
    setUpdates: ({ repository, automatic, trust }) => {
      const original = updater.state()
      if (!trust && repository && repository !== original.repository)
        throw new PublicError('请确认你信任此更新来源。')
      const updated = updater.configure(repository, automatic)
      if (automatic && updated.repository) checkAutomatically()
      return updated
    },
    cancelUpdate: () => {
      updater.cancel()
    },
    installUpdate: async version => {
      await updater.install(version)
    },
    online: isOnline => {
      scheduler.setOnline(isOnline)
      if (isOnline) checkAutomatically()
    },
    quit: () => {
      setImmediate(() => app.quit())
    },
  }
  registerHandlers(win, pathToFileURL(file).href, handlers)
  try {
    tray = new Tray(nativeImage.createFromPath(join(__dirname, 'icon32.png')))
    tray.setToolTip('朝闻 · 个人资讯阅读器')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开朝闻', click: () => show() },
        {
          label: '立即刷新',
          click: () => {
            void scheduler.run('manual')
          },
        },
        { label: '查看提醒', click: () => show({ inbox: true }) },
        { type: 'separator' },
        { label: '退出朝闻', click: () => app.quit() },
      ]),
    )
    tray.on('click', () => show())
    tray.on('double-click', () => show())
  } catch {
    tray = undefined
  }
  win.on('close', e => {
    if (!quitting && tray && db.prefs().toTray) {
      e.preventDefault()
      win.hide()
    }
  })
  win.on('show', () => {
    if (!quitting) db.set('lastVisit', Date.now())
  })
  const resume = () => {
    scheduler.setOnline(net.isOnline())
    void scheduler.run('resume')
    checkAutomatically()
  }
  powerMonitor.on('resume', resume)
  const interval = setInterval(() => {
    scheduler.setOnline(net.isOnline())
    void scheduler.run('timer')
    checkAutomatically()
  }, 60_000)
  shutdown = () => {
    clearInterval(interval)
    powerMonitor.off('resume', resume)
    scheduler.stop()
    services.close()
    media.close()
    controller.abort()
    updater.close()
    for (const n of activeNotifications) n.close()
    tray?.destroy()
    tray = undefined
    db.close()
  }
  await win.loadFile(file)
  if (!process.argv.includes('--at-login') || !tray || !db.prefs().toTray) show()
  scheduler.setOnline(net.isOnline())
  void scheduler.run('startup')
  checkAutomatically()
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => show())
  app.on('activate', () => show())
  app.on('before-quit', () => {
    quitting = true
  })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => {
    shutdown?.()
    shutdown = undefined
  })
  void app
    .whenReady()
    .then(start)
    .catch(() => {
      dialog.showErrorBox(
        '朝闻启动失败',
        '未能打开本机资料或阅读窗口。请检查用户目录读写权限、磁盘空间和应用版本。原有资料不会被重置。',
      )
      app.quit()
    })
}
