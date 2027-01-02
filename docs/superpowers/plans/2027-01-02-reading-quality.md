# 朝闻阅读质量 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 提高关注内容命中质量，加快稀疏主题查询，保证读过、搜索和返回后的列表连续。

**Architecture:** 本地规则、SQLite 查询与调度由主进程控制；类型化 IPC 传递未读选项，React 维护当前阅读位置。测试使用独立资料库和真实 Electron 窗口。

**Tech Stack:** Electron、React、TypeScript strict、SQLite、Node Test Runner、Playwright Electron。

**Spec:** [阅读质量设计](../specs/2027-01-02-reading-quality-design.md)

## Global Constraints

- 在 `improve/topic-relevance` 上延续 1.0.2，保留现有数据格式、晨光布局、原题和多出处。新测试不启用真实模型、计费搜索或个人设置。最初仅计划本地打包，用户随后明确要求在验收后更新 GitHub 正式版。

## Review Focus

- 应用案例、含版本号模型和中英混排与软件更新、视频署名的区别；明确订阅的细分词不被宽泛主题吞掉。
- 冷门主题遍历多页仍不漏稿，原稿修订、译文、规则编辑和合并后归属立即有效，搜索不匹配模型元数据。
- 近期大量无关消息不挤掉简报、初筛或提醒，取消、离线和切换服务不继续消耗排队额度。
- 嵌套阅读和直接取消收藏后不漏页；搜索切词不误开旧稿，两种退出方式均返回原位。
- 未读过滤在分页前生效，读完最后一篇能回看全部；窄窗、键盘、空库与旧版资料可用。

---

### Task 1: 主题主旨和原稿

**Files:** `src/shared/{ai-topic,interest}.ts`、`src/main/{feeds,services}.ts`、`tests/{interest,topic-posts,feeds}.test.ts`。

**Interfaces:** `aiFocus(title, excerpt, item)` 和 `evaluate(item, topics, signals, now)` 保持调用约定；`parseFeed` 只交付实际可读摘录。

- [x] 在中英文应用、Qwen3.5、编程 Agent、功能列表、署名、并列关键词及 HN 短标题上断言 `topicIds` 和 `language`，运行 `npm.cmd test -- interest topic-posts feeds` 观察误判。
- [x] 调整主旨证据与语种判定；用本轮匿名公开源样本复查新增和消失的结果。检查纯引流文案与实质摘录的取舍。
- [x] 运行 `npm.cmd test`、类型检查，按文件记录改动。

### Task 2: 查询、筛选和分页

**Files:** `src/main/library.ts`、`src/shared/interest.ts`、`tests/library.test.ts`、`tests/desktop/library-benchmark.mjs`。

**Interfaces:** `Library.stories(query, now): Story[]` 保持原顺序，内部负上限取全部；只对有效候选计算展示分数。`Query.unreadOnly?: boolean` 由任务 5 接入。

- [x] 复现有主题时 `limit: -1` 意外只返回一条、搜索匹配隐藏字段与冷门主题全库评分。以 12000 条、24 个偏好、两项主题对比查询时间和结果数。
- [x] 先过滤再分页，覆盖多出处、变更、隐藏、排序、旧稿与搜索短词；核实非可见模型字段不命中，真实译文仍可搜。
- [x] `npm.cmd test -- library news discussion topic-posts` 与 `npm.cmd test` 应通过。重跑基准，按文件提交。

### Task 3: 刷新、翻译和简报

**Files:** `src/main/{library,scheduler,services,sync}.ts`、`tests/{scheduler,news-update,translation,sync}.test.ts`。

**Interfaces:** `Scheduler.makeBrief` 按实际时间窗取候选，`Services.enhance` 只处理变更事件，`translatePending` 与采集遵守当下开关。

- [x] 复现目标报道前已有 500 条无关新闻时漏报，补上排队取消、在途修改和服务停用的回归，断言来源、译文和模型发送范围。
- [x] 在 SQLite 查询中先应用时间和事件范围，再进行分层；对待发工作重查授权，保留已保存成果及限流策略。
- [x] 运行 `npm.cmd test -- scheduler news-update translation sync` 和 `npm.cmd test`，核对模拟服务请求数，按文件提交。

### Task 4: 搜索返回和收藏分页

**Files:** `src/renderer/{App,Home}.tsx`、`tests/desktop/{run,reading,saved-pagination,search-return}.mjs`。

**Interfaces:** `App` 按当前栏目判断阅读后的列表项归属；搜索保留进入前的阅读位置。`runSavedPagination(executablePath)`、`runSearchReturn(executablePath)` 运行独立窗口。

- [x] 用 `node.exe tests/desktop/saved-pagination.mjs`、`node.exe tests/desktop/search-return.mjs` 先观察嵌套取消残留、旧查询可点、第二页位置丢失。
- [x] 修复直接和嵌套操作后的成员及偏移同步；搜索换词时清除旧结果，返回保留展开、焦点及滚动位置，验证历史时间顺序。
- [x] `npm.cmd run build` 后重跑上述用例、`npm.cmd run test:desktop` 和 `npm.cmd test`，按文件提交。

### Task 5: 只看未读

**Files:** `src/shared/{types,contract}.ts`、`src/main/library.ts`、`src/renderer/{App,Home}.tsx`、`src/renderer/styles.css`、`tests/{library,ipc}.test.ts`、`tests/desktop/{unread,windows,run,packaged}.mjs`。

**Interfaces:** `Query.unreadOnly?: boolean`，未传时保留行为；`runUnread(executablePath)` 用同一套步骤检查开发与打包窗口。

- [x] 在 80 条边界、全已读、部分已读与合并报道上先验证筛选缺失，在真实窗口看到控件尚不存在。
- [x] 查询先判 `m.read IS NULL`，在今日速览和主题增加默认关闭的筛选与返回全部入口；阅读、隐藏和搜索后保持正确偏移和下一项焦点。
- [x] 重跑 `npm.cmd test`、`npm.cmd run build`、`npm.cmd run test:desktop`、`npm.cmd run test:windows`，检查长标题与 780×565，按文件提交。

### Task 6: 云端推理时的本机开销

**Files:** `src/main/{scheduler,services}.ts`、`src/shared/{contract,types}.ts`、`src/renderer/{App,common}.tsx`、`tests/translation.test.ts`、`tests/desktop/{batch-refresh,resources}.mjs`。

**Interfaces:** 每批提交后只通知保存成功的原稿编号。纯补译在顶部只需一次收尾查询，已展开多页和正在阅读时保持位置。使用 Windows 专用工作集和 CPU 时间差测量应用自身占用。

- [x] 复现自动翻译 48 条时每篇重取详情、已加载的第二页回到第一页。模拟接口提供同样的批量回复，记录调用数，并核实在途手动翻译继续复用。
- [x] 按真实保存结果更新打开的文章、合并列表刷新，已翻页时保留现有列表和准确的更新提示。运行 `npm.cmd test`、桌面测试并按文件提交。
- [x] 补充空简报重复扫描和旧标题归并回归，测量重复采集，检查实际窗口中的重复摘要和小窗报道时间。
- [x] 使用隔离的打包窗口对比静置、模拟服务批译与托盘的资源占用，声明测量时间和限制。

### Task 7: 更新中断后的手动入口

**Files:** `src/main/{updates,index}.ts`、`src/shared/contract.ts`、`src/renderer/Updates.tsx`、`tests/{ipc,updates}.test.ts`、`tests/desktop/updates.mjs`。

**Interfaces:** `openReleases()` 不接收地址，只允许用户点击后打开已绑定仓库的正式版页面；下载和验证仍由原有逻辑负责。

- [x] 用现有下载夹具复现安装包已接收部分字节后连接中断或超时，验证旧界面缺失手动入口；核实参数中不能带任意 URL。
- [x] 保留版本和校验约束，给出超时提示与手动查看发布页的入口，不自动打开页面或重复下载大文件。
- [x] 运行更新、IPC 和 Electron 更新提醒用例（拦截外部打开），整套离线测试通过后按路径提交。

### Task 8: 交付核对

**Files:** `README.md`、`docs/{development,verification}.md`、`AGENTS.md`、`release/1.0.2/`。

**Interfaces:** 同版本原路径，构建绑定 `ZHAOWEN_REPOSITORY=C-i-Q/zhaowen`；继续用系统快捷方式。

- [x] 核对 `npm.cmd run typecheck`、`npm.cmd run format:check`、`npm.cmd test`、`npm.cmd run build`，进行独立代码复核与真实公开源抽查。
- [x] 复现并修复复核发现的换服务继续推理、搜索更改追踪后的翻页、补译时原稿修订、晨晚报时间窗、手编关键词与嵌套稿件译文问题，补测大库取消和已隐藏快讯。详见[验收记录](../../verification.md)。
- [x] 隔离构建 `npm.cmd ci`、`npm.cmd run dist:win` 和 `npm.cmd run test:packaged`，核验两种包、ASAR、旧库与离线重启；如原路径程序未占用，保留回退备份并替换。
- [x] 按证据更新交接、使用和验证说明，记录限制。原计划为本地交付，用户验收阶段追加了 GitHub 更新要求，正式版使用同一份已验收产物，按[发布流程](../../releasing.md)单独执行。
- [x] `main` 和 `v1.0.2` 同步提交 `4da3d28`，先核验草稿再正式发布。匿名重新下载三份附件，逐项核对 SHA-256。详见[发布记录](../../development.md)。
