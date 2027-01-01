# 朝闻 Windows 桌面版 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建成可以直接运行的个人新闻阅读器，在真实 Windows 窗口完成从关注、采集、去重、摘要到阅读与后续追踪的全过程。

**Architecture:** Electron 主进程调度抓取、处理、SQLite 和 Windows 集成，隔离的渲染进程呈现 A 版界面。内容来源与模型分别适配，公开阅读路径无需购买服务器或模型。主进程直接加载构建后的本地资源。

**Tech Stack:** 建议 Electron、React、TypeScript（strict）、Node SQLite、Vitest 或 Node Test Runner、Playwright Electron、electron-builder。文件名和接口是实施建议；若当前代码已经确立等价边界，请沿用并同步本清单，不要再建一套工程。

**Spec:** [朝闻设计](../specs/2027-01-01-chaowen-design.md) · [项目约定](../../../AGENTS.md)

## Global Constraints

- 只实现已选定的浅色「晨光画报」，正文和简报居中单栏。不要再写预览网页，不需要网站服务器。以 `docs/visual/` 和 `resources/art/dawn.svg` 为准。
- Windows x64 本机运行，启动与恢复补抓，关机期间不运行。云端模型按需调用，服务商与模型 ID 均可改。不得默认消费付费服务。
- 真实来源、真实时间、完整原文链接；所有 A–H 类型有对应任务，逐源明示实际连接状态。禁止把测试夹具、无依据摘要和失效来源当成实时内容。
- 资料与密钥留在用户数据目录，凭据由系统保护，不落明文、不回传。测试隔离用户目录，阻止链接及重定向进入非预期地址。
- 每项先观察目标行为的失败，再实现与复测。验证后更新勾选项和证据；已有 Git 时按功能限定路径记录变更，不为本清单初始化、推送或发布仓库。

## Review Focus

1. 重启、重复同步、两家转载和一个事件的新版本：旧收藏仍可读，同一事件只提醒一次，新进展不丢失（任务 1、4、6）。
2. 单源 429、异常 XML、旧日期和缺少日期：其他源继续工作，失败源不推进同步位置（任务 2、6）。
3. 模型超时、错误 JSON、伪造网址或无凭据：保留可验证摘录，禁止假装生成简报或泄漏密钥（任务 3、4）。
4. 夜间休眠越过当地简报时间，启动、唤醒与网络恢复同时到达：只补一次，免打扰不响（任务 6）。
5. 中文空格路径、离线重启、高 DPI、无开发服务器、无全局 Node 的桌面环境：本地 UI、读写和托盘可工作（任务 1、7）。

---

## 目录与边界

`src/main/` 拥有系统资源与网络；`src/preload/` 为受限桥接；`src/shared/` 只放数据类型和验证逻辑；`src/renderer/` 放界面和交互；`tests/` 放隔离测试、夹具、桌面冒烟用例。`resources/` 仅收运行时素材，`docs/` 保存设计和验收结果，`release/` 输出交付物。现有工程有相应目录时可直接映射。

### 任务 1：本地数据与真正的桌面窗口

**文件：** `package.json`、锁文件、`tsconfig.json`、`src/main/index.ts`、`src/main/store.ts`、`src/shared/types.ts`、`src/preload/index.ts`、`src/renderer/App.tsx`、`tests/store.test.ts`。

**接口：** `openStore(path: string): Store`；`Store.upsert(items: RawItem[]): number`、`Store.list(): NewsEvent[]`、`Store.setSaved(id: string, saved: boolean): void`、`Store.close(): void`。原始条目标识与聚合事件标识独立。桥接 API 返回结构化对象，禁止暴露原始 IPC、文件路径和 SQL 执行能力。

- [ ] 建立最小构建和测试命令。在隔离临时目录写 `store.test.ts`：同一条目连续写两遍后 `expect(store.list()).toHaveLength(1)`；收藏并关闭、重开后 `expect(reopened.list()[0].saved).toBe(true)`。
- [ ] 运行 `npm.cmd test -- store`，确认失败来自尚未实现的持久化行为。优先核对 Electron 实际内置 Node 的 SQLite 可用性，不以系统 Node 代替。
- [ ] 实现数据库、版本化迁移、用户数据隔离及主进程窗口。渲染端从受限桥接读取快照。首次无内容时可添加关注、更新公开源或配置 AI。只加载本地构建文件。
- [ ] 运行 `npm.cmd test -- store`、`npm.cmd run typecheck`、`npm.cmd run build` 并启动应用。核实数据库重开和 Electron 离线启动；无预览服务器、不打开浏览器。

### 任务 2：接入可直接使用的真实来源

**文件：** `src/main/sources/{http,feed,catalog,community,custom}.ts`、`src/main/sync.ts`、`src/renderer/Sources.tsx`、`tests/sources.test.ts`。

**接口：** `fetchSource(source: Source, cursor: Cursor | null, signal: AbortSignal): Promise<FetchResult>`；返回规范条目、可选游标和状态。`sync(reason: SyncReason): Promise<SyncReport>` 逐源调用并通过任务 1 入库。区分成功、未变、无结果、限流、无权限与失败。

- [ ] 使用本地夹具覆盖 RSS 2.0、Atom、JSON、HTML 摘要、带时区日期、无日期、重复项、恶意协议、内网重定向和超时。部分失败测试断言 `expect(report.succeeded).toBe(1)`、`expect(after.failedSource.cursor).toEqual(before.failedSource.cursor)`。运行 `npm.cmd test -- sources` 观察失败。
- [ ] 实现有超时、体积限制、重定向校验、条件请求和取消机制的请求器。设定每源限速与合理的默认上限；去除危险标记。让 A、B、C、D、F 类型公开源先工作，接入下表实测候选。完成 G 的自定义订阅、站点 feed 发现、作者/发布源、测试连接与增删启停，并接入首页手动刷新。
- [ ] 为 D、E 等受限社区实现可用的公开/授权接口、用户合法订阅或明确标记的站点搜索路径。逐个平台说明覆盖方式，不让无实际采集能力的开关显示已连接。F 还需能追踪技术项目发布页和论文原页。
- [ ] 复跑 `npm.cmd test -- sources`；应用内实际刷新至少一个中文和一个外文源，核对原题、时间和链接，记录环境受限与失败源。完成首个真实可收藏、重启离线可读的桌面流程后继续后续任务。

2027-01-01 交接时匿名读取到有效内容的种子来源（当日可访问不保证将来可用）：

| 类别 | 公开入口 | 处理要求 |
| --- | --- | --- |
| A | [OpenAI News](https://openai.com/news/rss.xml) | RSS，条目多，按日期分批处理 |
| B | [IT 之家](https://www.ithome.com/rss/) | RSS，提取纯文本与来源 |
| C | [Ars Technica](https://feeds.arstechnica.com/arstechnica/index) | RSS，保留公开条目链接 |
| D | [Hacker News](https://hacker-news.firebaseio.com/v0/topstories.json) | JSON ID 列表，按需读取 `v0/item/{id}.json`，区别讨论页与原始站点 |
| F | [arXiv 示例](https://export.arxiv.org/api/query?search_query=cat%3Acs.AI&start=0&max_results=1) | Atom，同站单连接、至少间隔 3 秒，遵循[现行条款](https://info.arxiv.org/help/api/tou.html) |

### 任务 3：模型、搜索与关注设置

**文件：** `src/main/ai/{providers,secrets,search,topics}.ts`、`src/renderer/{Settings,Topics}.tsx`、`tests/providers.test.ts`。

**接口：** `parseInterest(text: string): Promise<TopicRule>`；`searchTopic(rule: TopicRule, signal: AbortSignal): Promise<RawItem[]>`；`testProvider(id: string): Promise<ConnectionStatus>`。规则提供实体、包含/排除项、来源、语言和更新间隔。公开配置只返回是否配置凭据。

- [ ] 写入测试：`expect(JSON.stringify(publicSettings)).not.toContain(fakeKey)`；无设置走本地路径；401、429、响应超时、格式错误和搜索无链接均可见、可恢复；搜索成功后 `expect(items.every(item => Boolean(item.url))).toBe(true)`。运行 `npm.cmd test -- providers` 见失败。
- [ ] 实现设置、清除、测试、任务选模与用量说明。支持自定义 OpenAI 兼容接口，Windows 用 `safeStorage`；仅明示选择时启用付费搜索、云端请求及其数据范围。H 主动搜索必须取回可信来源，不能从生成文本猜网址。
- [ ] 支持可编辑的自然语言解析结果、多主题管理、按主题查询与更新；API 不可用时仍能手动录入规则。通过确定性模拟响应跑 `npm.cmd test -- providers`，实际接口无授权时只说明未测。

### 任务 4：合并、分层、摘要和学习

**文件：** `src/main/news/{cluster,rank,digest,feedback}.ts`、`tests/news.test.ts`。

**接口：** `cluster(items: RawItem[]): NewsEvent[]`；`rank(events: NewsEvent[], rules: TopicRule[], signals: Feedback[]): Edition`；`summarize(event: NewsEvent): Promise<Summary>`。`Edition` 含 `featured`、`quick`、`more` 三层，摘要引用必须是已有来源 ID。

- [ ] 构造同稿转载、标题相近但版本不同、互相矛盾、模型伪造引用和空结果夹具。断言 `expect(merged.sources).toHaveLength(2)`、`expect(distinct).toHaveLength(2)`、`expect(empty.featured).toHaveLength(0)`；重置偏好后原始订阅和收藏不变。运行 `npm.cmd test -- news` 见失败。
- [ ] 规范化 URL、精确去重、检测语义近似和后续进展，维护来源与事件的多对一关系。实现可解释排序、三层动态摘要、外文中文处理、事实与推测区分、无效引用回退。默认上限为重点 5 条和速览 15 条，剩余可展开。
- [ ] 持久化学习信号，显式排除优先，允许纠正、关闭、重置和解释推荐；追踪后续变化，低可信传闻不发高优先级提醒。复跑 `npm.cmd test -- news` 并核对所有展示链接都来自输入资料。

### 任务 5：A 版阅读、简报和资料管理

**文件：** `src/renderer/{Home,Reader,Brief,Library,Preferences}.tsx`、相应样式、`tests/desktop/reading.spec.ts`。

**接口：** 主进程提供 `getEdition(): Promise<Edition>`、`getEvent(id: string): Promise<NewsEvent>`、`setSaved(id: string, value: boolean): Promise<void>`、`setTracking(id: string, value: boolean): Promise<void>` 和检索、历史、反馈操作。文章视图以事件 ID 定位，保存返回位置。

- [ ] 用 Playwright 直接启动 Electron，测试“滚动 → 点开单栏详情 → 收藏并追踪 → Esc → 原位 → 重启后收藏仍在”。断言 `expect(Math.abs(afterY - beforeY)).toBeLessThan(3)`，核实焦点恢复和单栏，运行 `npm.cmd run test:desktop` 见缺失行为。
- [ ] 对照 3 张参考图实现浅色导航、插画晨报、精选、短讯与折叠；正文支持全部原文、配图来源、影响与推荐理由。补齐简报归档、阅读历史、搜索、收藏、追踪、偏好反馈及真实的零状态。实现导航焦点、无图布局与主题编辑。
- [ ] 重跑 `npm.cmd run test:desktop`。检查常见分辨率和缩放下真实窗口截图，确认文字层级、返回行为、键盘、加载、空状态和离线体验。检查没有暗色或双栏阅读入口。

### 任务 6：补抓、托盘与提醒

**文件：** `src/main/{scheduler,windows,notifications}.ts`、`tests/scheduler.test.ts`。

**接口：** `runDue(now: Date, reason: SyncReason): Promise<SyncReport>`；`shouldNotify(event: NewsEvent, now: Date, prefs: NotificationPrefs): boolean`；按事件版本去重，简报以当地日期与时段唯一。

- [ ] 用假时钟验证 22:00–08:00 跨午夜免打扰、手动刷新与唤醒竞争、睡过简报时间、失败游标、重复启动和新增进展。断言 `expect(syncCount).toBe(1)`、`expect(dailyIssues).toHaveLength(1)`、`expect(quietAlerts).toHaveLength(0)`。先跑 `npm.cmd test -- scheduler`。
- [ ] 用任务 2 的同一调度入口实现增量与可配置周期、错过补抓、每日简报与晚报、免打扰和点击通知定位。单实例、托盘恢复、真正退出与登录启动分开；用户能控制并查询启动状态。Windows 安装程序与应用使用一致的 AppUserModelID，检验通知注册。
- [ ] 复跑 `npm.cmd test -- scheduler` 和桌面用例；区分系统级实测、隔离模拟和无法验证项，不擅自写入日常自启设置。

### 任务 7：独立构建与交付

**文件：** `package.json`、构建配置、Windows 图标、`tests/desktop/packaged.spec.ts`、`README.md`、`docs/verification.md`、`release/`。

**接口：** `npm.cmd run dist:win` 生成 x64 NSIS 安装文件、完整免安装 ZIP；冒烟测试接收已解压的应用 EXE 和独立用户目录。构建采用白名单，排除测试、原型、工作目录、凭据和用户数据。

- [ ] 先写针对实际发行目录的检查，缺失产物时明确失败；断言打包窗口加载本地资源，离线重启后 `expect(savedIds).toContain(knownId)`，不存在对开发服务器的请求。
- [ ] 实现打包脚本和图标。检查锁文件后在安全的干净目录用 `npm.cmd ci` 重建，依次跑 `npm.cmd run typecheck`、`npm.cmd test`、`npm.cmd run build`、`npm.cmd run test:desktop`、`npm.cmd run dist:win`。
- [ ] 在含中文和空格的路径解压并启动 EXE，核验实际窗口、收藏重启、SQLite、离线、托盘、退出以及安装包完整性。记录已测环境、散列、限制、首次配置及可执行文件路径。未实际安装、未签名、凭据缺失或未实测的系统功能分别披露。确认所有要求都有证据或明确的阻塞记录。
