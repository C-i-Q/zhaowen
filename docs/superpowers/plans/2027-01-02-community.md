# 社区阅读 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新装和升级后无需配置即可阅读国内外公开帖子与可获取的评论。

**Architecture:** D/E 目录接入 Collector；阅读时用来源 UUID 加载受限的公开讨论，SQLite 独立缓存。复用现有调度、IPC 和居中阅读器。

**Tech Stack:** Electron、TypeScript、React、SQLite、Node Test Runner、Playwright Electron。

**Spec:** [默认开启社区阅读](../specs/2027-01-02-community-design.md)

## Global Constraints

默认免费，不登录、不传用户主题或凭据、不改用户的模型或付费搜索设置。保留来源、采集状态、原站和实际评论出处。测试使用隔离资料库。

## Review Focus

- 老库升级后用户再次停用，重启仍停用。
- 索引返回主页、相似域名、非帖文地址或带凭据链接。
- 转帖不冒充原作者；评论来源准确，错误帖子 ID 不可串帖。
- 断网、限流和已停用的来源只读已有快照，评论不挤入新闻流。
- 合并来源后按平台分页筛选，关闭阅读层恢复位置。

---

### Task 1: 默认目录、迁移和采集

**Files:** `src/main/{catalog,storage,feeds,sync,community-feeds}.ts`、`tests/{feeds,community}.test.ts`、`tests/desktop/catalog.mjs`。

**Interfaces:** `Collector.run(list: Source[])` 产出普通 `FeedItem`，转帖保留 HN 数字 ID，本地论坛和项目由固定源 ID 限定。

- [x] 写新装、模拟升级、重启停用、合格地址、跨站及失败用例；`npm.cmd test -- community` 观察缺少新来源导致失败。
- [x] 加入内置目录、一次性设置标记及解析器，限定公开站点索引。验证 `npm.cmd test -- community feeds sync` 全通过并按路径提交。

### Task 2: 读帖与评论缓存

**Files:** `src/main/{discussion,index,library}.ts`、`src/shared/{contract,types}.ts`、`tests/discussion.test.ts`。

**Interfaces:** `Library.stories({ mode: 'community', sourceId? })`，`discussion(id: string)` 和 `openDiscussion(id: string)` 只接受已存出处 UUID。

- [x] 写按平台查询、IPC 拒绝任意地址、真实响应结构、纯文字、离线、停用、限流及缓存用例。`npm.cmd test -- discussion` 观察不支持社区查询或评论。
- [x] 实现分页、白名单端点、讨论快照和外链校验；`npm.cmd test -- discussion community` 通过后按路径提交。按追加要求验证本机代理，固定 X 与 V2EX 端点使用域名路由。

### Task 3: 真实窗口和交付

**Files:** `src/renderer/{App,Reader,Subscriptions}.tsx`、`src/renderer/styles.css`、`tests/desktop/{community,run,packaged}.mjs`、版本与交接文档。

**Interfaces:** 消费任务 2 的方法与类型，复用 `StoryCard` 和 `Reader`。

- [x] 先在 Electron 验证缺失的入口，再实现社区筛选、原帖和评论、加载失败提示；验证离线重启和窄窗。
- [x] 复核：先复现错帖、限流、停用、缓存共用、Reddit 链接和分页漏帖，再核对修订后的 `tests/discussion.test.ts`、`tests/community.test.ts`、`tests/desktop/community.mjs`。
- [x] 追加自动翻译：`tests/translation.test.ts`、`tests/desktop/community-translation.mjs` 验证打开时翻译、原文切换、缓存和隐私。实现 `src/main/discussion-translation.ts` 与按 UUID 的业务方法。
- [x] 追加更新时双并发：`tests/news-update.test.ts` 先验证原有版本关闭翻译时并发为 0，修订 `services.ts`、`scheduler.ts` 及设置后实测峰值为 2，独立任务仍能在另一组失败时保存。测试使用模拟模型。
- [x] `npm.cmd test`、`npm.cmd run typecheck`、`npm.cmd run format:check`、`npm.cmd run build`、`npm.cmd run test:desktop`、`npm.cmd run test:windows`，核对实际联网结果，升级到 1.0.2、构建和验证 Windows 产物，记录限制及交接。
- [x] 核对安装包和完整 ZIP 的 SHA-256 与内嵌文件、验证 1.0.1 升级和再次启动；备份本机阅读库，退出旧版、切换桌面快捷方式，核对 1.0.2 正在运行和原有数据完整。详见[验收记录](../../verification.md)。
