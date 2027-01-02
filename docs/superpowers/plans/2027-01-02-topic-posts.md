# 社区按关注领域混排 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 取消独立社区导航，按主题丰富普通列表和新简报，原路径替换 1.0.2。

**Architecture:** 所有来源共用 Library，按出处匹配后以事件显示；列表和阅读器复用现有组件，讨论仅随阅读按需加载。保留个人资料与原有语言规则。

**Tech Stack:** Electron、TypeScript、React、SQLite、Node Test Runner、Playwright Electron。

**Spec:** [把社区内容融入已有栏目](../specs/2027-01-02-community-design.md)

## Global Constraints

- 版本 1.0.2；不上传私人规则给社区，保留启停、翻译额度与双并发，不改旧版资料格式；不推送、不发布。

## Review Focus

- 主题相关讨论漏收与商品、抽奖误收；任意自定义主题都适用。
- 翻译前后不越过原稿语言、来源、排除和暂停限制。
- 仅次要社区出处命中时保留整件事和全部来源，各条评论仍归属原帖。
- 无关热帖及隐藏项不抢占分页；搜索仍可查，未订阅时有公开内容。
- 同版本替换按内容验证，旧数据和停用选择保留。

---

### Task 1: 按主题识别和翻译帖子

**Files:** `src/shared/{interest,ai-topic,contract}.ts`、`src/main/{feeds,storage,library}.ts`、`tests/topic-posts.test.ts`。

**Interfaces:** `Topic.includeTranslatedPosts?: boolean` 独立存于 settings；`evaluate` 只对已译 D/E 允许此选项。`Library.pendingTranslations(ids, limit)` 优先选匹配主题的原稿。

- [x] 在内存库验证 AI 实测、故障、非 AI 订阅、原稿语言、译文选项与翻译队列；`npm.cmd test -- topic-posts` 应先因漏收、顺序失败。
- [x] 修正社区语境与 HN 中文原稿识别；确保开关关闭时 `assert.deepEqual(story.topicIds, [])`，有译文开启后只收符合其余规则的帖子。
- [x] `npm.cmd test -- topic-posts interest translation community` 全通过后按路径提交。

### Task 2: 一份资讯列表和单栏阅读

**Files:** `src/shared/{types,contract}.ts`、`src/main/library.ts`、`src/renderer/{App,Community,Reader,Subscriptions,common}.tsx`、`src/renderer/styles.css`、`tests/discussion.test.ts`、`tests/desktop/community*.mjs`。

**Interfaces:** `Library.stories({mode:'home', topicId?})`，`StoryCard` 和 `Reader` 共用事件 ID、出处与讨论缓存。编辑器消费任务 1 的选项。

- [x] 改用关注领域验收；在改代码前运行 `node.exe tests/desktop/community.mjs` 与 `npm.cmd test -- discussion`，确认旧入口存在、未匹配帖占位、隐藏第 70 条后缺第 81 条。
- [x] 删除旧的 community 模式、来源过滤和导航，混排前按规则过滤；标识社区及合并出处，恢复焦点和分页。原稿语言选项仅对限定中文的主题可用。
- [x] `npm.cmd run build`、`npm.cmd run test:desktop`、`npm.cmd test` 应通过，覆盖主题内翻译与离线缓存、无关项、交叉来源及 `assert.equal(await nav.count(), 0)`，按路径提交。

### Task 3: 同版本构建与替换

**Files:** `README.md`、`AGENTS.md`、`docs/{sources,verification,development}.md`、`release/1.0.2/`。

**Interfaces:** 版本号、快捷方式与运行目录不变，绑定 `ZHAOWEN_REPOSITORY=C-i-Q/zhaowen`。

- [x] 核对以上 5 项风险，执行 `npm.cmd run typecheck`、`npm.cmd run format:check`、`npm.cmd run test:windows`，在隔离目录运行 `npm.cmd ci`、`npm.cmd test`、`npm.cmd run dist:win`、`npm.cmd run test:packaged`，确认两种包解出后通过混排验收。打包程序检查真实公开来源，列出未命中与受限项。
- [x] 复核 SHA-256 与 ASAR，正常退出原进程，备份程序和 SQLite，按原路径切换。原快捷方式启动后核验新进程、栏目与资料，记录实测和限制，按路径提交。结果见[验收记录](../../verification.md)。
