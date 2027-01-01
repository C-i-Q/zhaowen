# 朝闻的来源与覆盖范围

在「阅读偏好 → 来源管理」查看来源、启停订阅或刷新单个来源。下表的默认状态适用于全新用户目录；之后以你保存的开关为准。公开订阅可在未配置模型和搜索服务的情况下使用。列出的地址是朝闻读取的入口，上游可能调整地址、访问规则或提供的条目。

## A–H 支持表

| 类别 | 来源 / 地址 | 默认状态 | 接入方式与局限 |
| --- | --- | --- | --- |
| A 官方发布 | [OpenAI News](https://openai.com/news/rss.xml) | 停用 | 官方英文 RSS，覆盖产品、研究与公司动态。 |
| A 官方发布 | [Cloudflare 博客](https://blog.cloudflare.com/rss/) | 停用 | 官方英文 RSS，覆盖工程和安全博客。 |
| A 官方发布 | [联合国新闻](https://news.un.org/feed/subscribe/zh/news/all/rss.xml) | 启用 | 联合国中文 RSS，覆盖国际事务、气候、教育和人道援助等新闻。 |
| A 官方发布 | [NASA](https://www.nasa.gov/feed/) | 启用 | 官方 RSS，覆盖太空任务、研究及天文图片等更新。 |
| A 官方发布 | [世界卫生组织](https://www.who.int/rss-feeds/news-english.xml) | 停用 | 公开英文新闻 RSS，部分条目更新较慢。 |
| B 国内媒体 | [IT 之家](https://www.ithome.com/rss/) | 启用 | 中文科技新闻 RSS。 |
| B 国内媒体 | [InfoQ 中文](https://www.infoq.cn/feed.xml) | 停用 | 中文 RSS，覆盖软件工程、云计算和人工智能等报道。 |
| B 国内媒体 | [中国新闻网](https://www.chinanews.com.cn/rss/scroll-news.xml) | 启用 | 中文滚动新闻 RSS。 |
| C 海外媒体 | [Ars Technica](https://feeds.arstechnica.com/arstechnica/index) | 启用 | 英文 RSS，覆盖科技、科学与产业。 |
| C 海外媒体 | [The Verge](https://www.theverge.com/rss/index.xml) | 停用 | 英文 Atom，覆盖科技与消费电子。 |
| C 海外媒体 | [ScienceDaily](https://www.sciencedaily.com/rss/top/science.xml) | 停用 | 英文科学新闻 RSS。 |
| C 海外媒体 | [ESPN](https://www.espn.com/espn/rss/news) | 停用 | 英文体育新闻 RSS，主要覆盖北美赛事。 |
| C 海外媒体 | [TechCrunch](https://techcrunch.com/feed/) | 停用 | 英文 RSS，覆盖创业、投融资与科技产业。 |
| D 海外社区 | [Hacker News](https://hn.algolia.com/api/v1/search_by_date?tags=front_page&hitsPerPage=30) | 停用 | 读取 Algolia 的公开首页条目，单次请求最多 30 条；有外链时指向原文，否则指向讨论。 |
| D 海外社区 | [X](https://x.com/) | 未订阅 | 通过 H 限定 `x.com` 检索公开索引，时效与完整性受登录墙和索引覆盖限制。 |
| D 海外社区 | [Reddit](https://reddit.com/) | 未订阅 | 通过 H 限定 `reddit.com` 检索公开索引，无法直接获取实时帖文或私密版块。 |
| E 国内社区 | [开源中国 · 开源资讯](https://www.oschina.net/news/rss) | 停用 | 中文技术资讯 RSS，只覆盖资讯频道。 |
| E 国内社区 | [少数派 · 精选](https://sspai.com/feed) | 停用 | 中文 RSS，只覆盖公开订阅中的精选文章。 |
| E 国内社区 | [B站](https://bilibili.com/) | 未订阅 | 通过 H 限定 `bilibili.com` 检索公开索引，不保证视频信息、评论或最新动态的完整性。 |
| E 国内社区 | [知乎](https://zhihu.com/) | 未订阅 | 通过 H 限定 `zhihu.com` 检索公开索引，受登录墙及收录范围限制。 |
| E 国内社区 | [微博](https://weibo.com/) | 未订阅 | 通过 H 限定 `weibo.com` 检索公开索引，无法获取实时流或登录可见内容。 |
| E 国内社区 | [小红书](https://xiaohongshu.com/) | 未订阅 | 通过 H 限定 `xiaohongshu.com` 检索公开索引，正文及新笔记常受登录墙限制。 |
| E 国内社区 | [公众号](https://mp.weixin.qq.com/) | 未订阅 | 通过 H 限定 `mp.weixin.qq.com` 检索公开索引，无法稳定覆盖全部公众号或历史更新。 |
| F 学术与技术 | [arXiv · 人工智能](https://export.arxiv.org/api/query?search_query=cat%3Acs.AI&sortBy=submittedDate&sortOrder=descending&start=0&max_results=10) | 停用 | 通过公开 Atom 接口按提交时间倒序查询 `cs.AI` 分类的 10 条预印本，指向论文摘要页。 |
| F 学术与技术 | [GitHub · Node.js 发布](https://api.github.com/repos/nodejs/node/releases?per_page=20) | 停用 | 从 GitHub 公开接口取最近 20 条发布，使用 `published_at`，保留版本发布原页，标注预发布。 |
| F 学术与技术 | [arXiv 关键词](https://export.arxiv.org/api/query) | 未添加 | 按词查询公开预印本，按提交时间倒序取前 10 条，链接指向摘要页。预印本不等于正式发表。 |
| F 学术与技术 | [OpenAlex 关键词](https://api.openalex.org/works) | 未添加 | 查询近 30 天的论文，请求最多 10 条；保留有可用 DOI 的记录，按天显示出版日期，经 DOI 打开出版页。能否阅读全文取决于出版方。 |
| G 自定义订阅 | 公开订阅或网站；公开 GitHub 项目或发布页 | 无内置来源 | 支持 RSS、Atom、JSON Feed；可发现网页声明的订阅。GitHub 项目或发布页使用公开 Releases API；也可手动粘贴 `releases.atom` 地址。 |
| H 主动搜索 | Bing、Brave、Tavily、SearXNG（见下表） | 搜索停用；无内置订阅 | 按启用的主题查全网公开索引或限定域名。搜索结果受服务可用性、索引覆盖和日期字段限制。 |

X、Reddit、B站、知乎、微博、小红书和公众号的站点按钮只是公开索引入口。若另有你有权使用、无需登录或携带凭据的公开订阅，可通过 G 添加。朝闻不直连这七个平台的 API，也不会使用浏览器登录态或绕过访问限制。RSS、Atom 和搜索结果的正文或摘录范围取决于上游提供的内容。

订阅 GitHub 仓库只收录版本说明和发布页链接，不下载安装附件。它和朝闻本身的「关于与更新」分开。GitHub 的匿名访问受 IP 请求额度限制，订阅较多仓库时建议降低刷新频率。

## 添加和刷新

1. **启用内置来源**：在「阅读偏好 → 来源管理」找到条目，打开开关，然后点「刷新此来源」。内置来源可以停用；自定义来源可移除，移除后已采集的资讯仍保留。
2. **添加公开订阅（G）**：在「添加公开订阅」粘贴 RSS、Atom、JSON Feed、博客或站点首页、公开 GitHub 项目或发布页地址，点「试读订阅」。核对发现的地址和样例，填写名称并添加。网站没有声明订阅，或候选订阅无法读取时，可改用已知订阅链接，或为主题添加站点搜索。粘贴 GitHub 项目地址时，订阅的是版本发布。
3. **按词订阅论文（F）**：在「来源管理 → 订阅论文」选择 arXiv 或 OpenAlex，填写 2–120 字的检索词（不含双引号和反斜杠）。添加后可在 F 分类手动刷新。此功能独立于模型和网页搜索配置。
4. **添加主题搜索（H）**：在「阅读偏好 → 主动搜索」选引擎、启用并保存，可先「测试连接」。在「来源管理 → 前往主动搜索」选择启用的关注领域，再选全网、预设平台或填写自定义公开域名（不带协议和路径）。也可在平台旁点击「按站点搜索」。添加时不发起搜索；随后可以手动刷新，开启自动刷新后也会按主题定期查询。没有模型时用本地关键词生成查询。

| 搜索服务 | 实际入口 | 配置与局限 |
| --- | --- | --- |
| Bing | [公开网页搜索 RSS](https://www.bing.com/search?format=rss) | 默认选中但未启用。无需密钥；日期可用于筛选，但可能是抓取或索引时间，**不会作为文章发布时间**。条目显示本机发现时间。 |
| Brave | [Web Search API](https://api.search.brave.com/res/v1/web/search) | 需配置对应 API 密钥，日期采用服务返回的 `page_age`（可用时）。 |
| Tavily | [Search API](https://api.tavily.com/search) | 需配置对应 API 密钥，日期采用服务返回的 `published_date`（可用时）。 |
| SearXNG | 自建实例的 `/search` | 填写朝闻可访问的公开 HTTPS 基址（不带查询参数或片段），实例必须允许返回 JSON，不支持内网或回环端点。覆盖范围取决于实例及其上游。 |

搜索默认取近 7 天，可改为 1–365 天。日期未知的链接仍可能出现，这类条目显示发现时间；日期不明或新近发现，不代表文章最近发布。每次主动搜索最多保留 20 个通过站点范围、去重和公开链接检查的结果。

## 隐私、额度与排查

- **隐私**：公开订阅会连接来源地址；论文搜索会把检索词发给 arXiv 或 OpenAlex。H 向所选引擎发送检索词、站点限制和适用的时间范围，不发送新闻正文、收藏或阅读记录。若启用了用于查询生成的模型，主题信息还可能发给该模型。不要在检索词或订阅地址中填写私密信息，也不要在网址中附带密钥或登录信息。搜索密钥填在服务设置里，系统支持时加密保存，否则仅保留在本次运行的内存中。
- **额度与限流**：Brave、Tavily 等接口的测试和搜索可能消耗额度或计费，以服务商规则为准。「测试连接」使用固定检索词，不会保存配置。遇到 `429` 先等来源卡片上的「限流至」时间；限流期间重复刷新不会发起该来源的新请求。可延长刷新间隔，或减少同一站点的订阅数量。朝闻对订阅请求按站点排队，arXiv 请求至少间隔 3 秒。
- **没有新增 / 无结果**：前者表示订阅未变化或没有新增入库内容，后者表示本次没有合适条目。先核对来源是否启用；主动搜索再检查主题是否启用、关键词是否过窄、站点及时间范围是否合适。
- **需要配置 / 访问受限**：先看「最近诊断」。检查搜索服务开关、对应密钥或 SearXNG 的 HTTPS 地址与 JSON 权限；公开来源受限时可改用有权访问的公开订阅。搜索服务返回 `401` 或 `403` 时检查密钥、额度状态或实例权限。
- **离线 / 刷新失败**：对照「上次尝试」「上次成功」「最近抓取」及诊断，检查网络、地址、订阅格式或上游状态，再单独刷新该来源。失败不清除已保存的资讯，离线时仍可读本地内容。

实现依据：[内置目录](../src/main/catalog.ts)、[搜索与平台说明](../src/main/search.ts)、[学术接入](../src/main/academic.ts)、[订阅试读与刷新](../src/main/sync.ts)、[来源管理界面](../src/renderer/Subscriptions.tsx)及[产品设计](superpowers/specs/2027-01-01-chaowen-design.md)。当日联网测试结果和限制见[验收记录](verification.md)。
