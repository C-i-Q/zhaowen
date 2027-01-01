# 朝闻 Zhaowen · Windows 个人资讯阅读器

面向 Windows 的中文新闻阅读器。用一句话告诉它自己想了解什么，先看少量重点和一句话速览，再决定是否读解读、查原文或追踪后续。收藏、历史与简报保存在本机。

**[下载最新正式版](https://github.com/C-i-Q/zhaowen/releases/latest)** · [全部版本](https://github.com/C-i-Q/zhaowen/releases) · [来源与覆盖范围](docs/sources.md) · [开发与发布记录](docs/development.md)

![朝闻的晨光山水插画](resources/art/dawn.svg)

## 直接运行

适用于 Windows x64。发布包自带 Electron、SQLite 和本地界面，不需要单独安装 Node.js、浏览器或 Python。

| 用法 | 打开方式 |
| --- | --- |
| 安装使用 | 运行 [Zhaowen-Setup-1.0.0-x64.exe](https://github.com/C-i-Q/zhaowen/releases/download/v1.0.0/Zhaowen-Setup-1.0.0-x64.exe)，选择安装目录，完成后从开始菜单打开「朝闻」 |
| 免安装 | 完整解压 [Zhaowen-1.0.0-x64.zip](https://github.com/C-i-Q/zhaowen/releases/download/v1.0.0/Zhaowen-1.0.0-x64.zip) 到可写目录，运行其中的 `朝闻.exe`；保留旁边所有 DLL、语言和资源文件 |
| 已在本机构建 | 在项目里运行 `release\win-unpacked\朝闻.exe`。重新打包之前请从托盘退出这一份 |

在 GitHub Releases 的 **Assets** 中选择安装程序或完整 ZIP。GitHub 自动生成的 `Source code` 是开发用源码。当前版本未做 Windows 代码签名。请从本仓库下载，用 `Get-FileHash -Algorithm SHA256 '文件路径'` 与同一次发布的 [SHA256SUMS.txt](https://github.com/C-i-Q/zhaowen/releases/download/v1.0.0/SHA256SUMS.txt) 对照。

正式版已绑定 `C-i-Q/zhaowen`。点击左下角版本号即可检查更新。启用自动检查后，发现新版会显示提醒，由你决定是否安装并重启。维护者请阅读[版本发布流程](docs/releasing.md)。

## 第一次打开

1. **先读新闻**：启动自动读取 5 个公开订阅。点击「先读公开资讯」可收起引导。不需要注册朝闻账号或购买服务。已保存在本机的资料可以离线打开。
2. **添加关注**：输入自然语言，如「关注海上风电和储能，排除广告，每两小时更新」。点「解析需求」，核对名称、关键词、事件类型、语种、地区、来源与间隔后保存。点击侧边栏的主题可查看匹配内容。明确的排除优先，未命中的内容仍可在全库搜索中找到。
3. **扩展覆盖**：「阅读偏好 → 来源管理」有 18 个可启停的内置来源，支持添加 RSS、Atom、JSON Feed、公开网站、GitHub 项目发布和论文搜索。关注领域匹配本机已获取的数据。如需为冷门领域查找其他报道，可另行启用「主动搜索」并为该领域添加检索任务。[逐源能力与限制](docs/sources.md)
4. **读简报或正文**：点击标题打开单栏。`Esc` 逐层返回，`Ctrl + K` 搜索原题、摘录、来源和已翻译的文字。收藏、阅读历史和追踪独立保存。点击「原文与出处」中的链接才会调用系统浏览器。来源只提供标题或节选时，离线可读内容也限于这些材料。
5. **控制推荐**：收藏增加相关内容权重，普通阅读只施加较弱影响。「不感兴趣」可以撤销。阅读偏好中可查看、修改、关闭或重置学习结果，重置不会删除已保存的资讯和订阅。

## 模型和翻译

默认配置地址为 `https://chat.ecnu.edu.cn/open/api/v1`，模型 ID 为 `ecnu-plus`，也可以改用兼容 OpenAI Chat Completions 的服务。**发行包没有内置任何人的密钥。** 使用者在「阅读偏好 → 模型服务」填写自己的密钥后启用；云端仅接受 HTTPS。明确选择本机模式时可用 `http://127.0.0.1:11434/v1` 等回环 API，模型名需与本机服务实际一致。可以将订阅解析、检索词生成和初筛交给单独配置的模型。

- **外文自动翻译为简体中文**。自动翻译默认打开，启用主要模型并保存后即开始补译。每批最多 6 篇，每轮最多 48 篇，优先处理新收录的外文标题与摘录，其余在后续运行中处理。需要控制用量时，可在「模型服务 → 任务分配与预算」先关闭自动翻译并保存，再启用模型。
- 译文按出处保存，可切换原文、离线重读和检索。先生成简报、后启用翻译时，同一版本的本地简报条目也会补上译文。原稿发生变更后重新翻译。翻译失败或尚未完成时保留原文，也可在文章里点「译为中文」。
- 「AI 整理」可按需选取 5–20 条候选，生成中文快讯、筛选重复稿、对重点做进一步解读。每轮自动深度解读上限默认为 0，设置为 1–12 后可在刷新时自动处理。**上限 0 只关闭自动筛选、深度解读和简报导语，翻译开关单独控制**。提取订阅规则、生成检索词、手动整理、手动生成简报和测试连接也可能消耗额度。
- 模型结论只引用已知的来源编号，原链接由本机映射。模型生成与事件归并均可能有误，不同版本、传闻与冲突信息建议对照原文。模型响应不合格时保留本地摘录。令牌用量以服务端返回值为准，缺失部分标记为未知。参见 [ChatECNU 模型](https://developer.ecnu.edu.cn/vitepress/llm/model.html) 和 [配额](https://developer.ecnu.edu.cn/vitepress/llm/limit.html)。

## 本机运行、隐私与更新

- 默认每 60 分钟更新，晨报时间 08:00，可另启晚报。登录自启和 Windows 桌面通知默认关闭。关闭窗口会留在托盘；右键托盘可打开、立即刷新、查看提醒或彻底退出。休眠、关机或彻底退出期间不采集，启动或唤醒时合并到期的任务，补抓范围受来源历史长度限制。免打扰默认 22:00–08:00。
- 数据位于 `%APPDATA%\朝闻\`。`news.sqlite` 存储阅读库与设置，`media/` 缓存配图（约 100 MiB），`credentials/` 存放系统保护的密钥，`session/` 含 Windows 保护的解密信息。SQLite 本身未加密。请在退出后备份整个目录，不要公开分享。跨机器或更换 Windows 用户后可能需要重新填写密钥。Windows 加密不可用时只在内存中保留密钥。
- 订阅和配图会访问对应站点；可在常规设置关闭配图。启用模型会按任务发送原题、摘录、来源编号或关注规则。翻译只发送文章编号、题目、摘录和语种。主动搜索会发送检索词及站点范围。程序不会导入浏览器登录态，不绕过平台限制。
- 点击左下角版本号进入「关于与更新」。已绑定 GitHub 仓库的正式版默认每天检查一次；有新版时显示提示，点击「安装并重启」下载并校验后安装。免安装版使用此操作会切换到当前用户安装版。仓库尚未绑定的本地构建，可以随后填写可信地址。[GitHub 发布流程](docs/releasing.md)

## 项目入口

| 文件 | 用途 |
| --- | --- |
| [AGENTS.md](AGENTS.md) | 开发约定、范围、安全与交付要求 |
| [产品与设计](docs/superpowers/specs/2027-01-01-chaowen-design.md) | 功能、数据流、视觉、技术取舍与验收边界 |
| [实施清单](docs/superpowers/plans/2027-01-01-chaowen-windows.md) | 按可验收能力拆分的任务与测试命令 |
| [单栏阅读](docs/visual/article.png) · [每日简报](docs/visual/brief.png) | 正文与简报的尺寸、层级和交互参考 |
| [晨间插画](resources/art/dawn.svg) | 随应用分发的原创矢量素材 |
| [验证记录](docs/verification.md) | 实测内容、证据与限制；设计图只用于排版比对 |

## 开发环境

推荐 Windows x64、Node.js 24.20+ 与 npm 11。在 PowerShell 执行：

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
npm.cmd run test:desktop
npm.cmd run test:windows
npm.cmd run dist:win
npm.cmd run test:packaged
npm.cmd run dist:source
```

`npm.cmd start` 会构建并启动真正的 Electron 窗口。初次安装和打包需要连接 npm 和 GitHub 获取锁定的依赖、Electron 与 NSIS 工具。日常桌面测试使用临时目录和受控回环接口，不使用本机模型密钥。`npm.cmd run format:check` 检查代码排版。

| 额外验收 | 用途 |
| --- | --- |
| `npm.cmd run test:live` | 在真实窗口中采集五个默认公开源、收藏追踪、重启离线阅读 |
| `npm.cmd run test:catalog` | 单独检查全部内置来源与两种论文检索，仅使用内存数据库；报告每项结果和程序断言，区分外站不可用与程序错误 |
| `npm.cmd run test:sources` | 在真实窗口中从网站发现订阅，试读、添加和移除，并验证 Bing 的免密检索 |
| `node.exe scripts/verify-clean.mjs --dist` | 在隔离目录重装依赖、模拟标签和仓库绑定、重新构建两种分发包并启动验收，不发布 |

前三项显式联网访问公开来源，均不启用模型或付费搜索。`dist:source` 在 Windows 上用项目自带的 7-Zip 和系统 PowerShell，按路径和文件类型生成源码包，重新打包会替换同版本的源码 ZIP。

### 排查

- **没有新内容**：检查是否离线、来源开关、最后成功时间、主题状态或排除词。出现 429 时等待限流结束；订阅失败不会清空旧内容。抓取使用主进程直连，受本机网络、DNS 和站点访问策略影响。
- **模型没有响应**：确认模型服务开关、接口基址、准确的模型 ID、授权和额度。基址不要带 `/chat/completions`。服务商更换后重新填写密钥。用量和最近诊断见模型服务页。
- **双击没有新窗口**：检查系统托盘，现有实例会被唤回。安装和解压包共用同一 Windows 用户数据。更新前先退出正在运行的其他副本。
- **构建或打包失败**：检查锁文件是否完整，Windows 路径是否可写，GitHub 的公开发布附件能否下载。遇到文件占用先从托盘退出 `release/win-unpacked` 中的程序。请勿在源码、配置、截图或问题报告中粘贴密钥。
