export type CatalogSource = {
  id: string
  name: string
  kind: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H'
  url: string
  enabled: boolean
  description: string
}

function shares(id: string, name: string, domain: string): CatalogSource {
  return {
    id,
    name: `${name} · HN 分享`,
    kind: 'D',
    enabled: true,
    url: `https://hn.algolia.com/api/v1/search_by_date?query=${domain}&restrictSearchableAttributes=url&tags=story&hitsPerPage=50`,
    description: `Hacker News 分享的 ${name} 链接，标题、日期和讨论来自分享页。${id === 'x' ? '打开时尝试读取 X 公开嵌入文字。' : ''}原站评论请到原帖查看。`,
  }
}

function indexed(id: string, name: string, site: string): CatalogSource {
  return {
    id,
    name: `${name} · 公开索引`,
    kind: 'E',
    enabled: true,
    url: `https://www.bing.com/search?q=${encodeURIComponent(`site:${site} 人工智能 科技`)}&format=rss`,
    description: `通过 Bing 公开索引查找${name}科技内容，仅保留帖子链接和搜索摘录。可能没有结果，评论需到原站查看。`,
  }
}

export const catalog: CatalogSource[] = [
  {
    id: 'openai',
    name: 'OpenAI News',
    kind: 'A',
    url: 'https://openai.com/news/rss.xml',
    enabled: false,
    description: 'OpenAI 发布的产品、研究与公司动态，英文官方 RSS。',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare 博客',
    kind: 'A',
    url: 'https://blog.cloudflare.com/rss/',
    enabled: false,
    description: 'Cloudflare 官方工程与安全博客，英文 RSS。',
  },
  {
    id: 'un-news-zh',
    name: '联合国新闻',
    kind: 'A',
    url: 'https://news.un.org/feed/subscribe/zh/news/all/rss.xml',
    enabled: true,
    description: '联合国中文新闻，覆盖国际事务、气候、教育与人道援助。',
  },
  {
    id: 'nasa',
    name: 'NASA',
    kind: 'A',
    url: 'https://www.nasa.gov/feed/',
    enabled: true,
    description: '美国国家航空航天局官方 RSS，含太空任务、研究及天文图片。',
  },
  {
    id: 'who',
    name: '世界卫生组织',
    kind: 'A',
    url: 'https://www.who.int/rss-feeds/news-english.xml',
    enabled: false,
    description: '世界卫生组织公开新闻与公告，英文 RSS，部分条目更新较慢。',
  },
  {
    id: 'ithome',
    name: 'IT 之家',
    kind: 'B',
    url: 'https://www.ithome.com/rss/',
    enabled: true,
    description: '国内科技、消费电子与软件新闻，中文 RSS。',
  },
  {
    id: 'infoq-cn',
    name: 'InfoQ 中文',
    kind: 'B',
    url: 'https://www.infoq.cn/feed.xml',
    enabled: false,
    description: '国内软件工程、云计算和人工智能报道，中文 RSS。',
  },
  {
    id: 'chinanews',
    name: '中国新闻网',
    kind: 'B',
    url: 'https://www.chinanews.com.cn/rss/scroll-news.xml',
    enabled: true,
    description: '中文滚动新闻，覆盖社会、财经、文化、体育和国际动态。',
  },
  {
    id: 'ars-technica',
    name: 'Ars Technica',
    kind: 'C',
    url: 'https://feeds.arstechnica.com/arstechnica/index',
    enabled: true,
    description: '科技、科学与产业报道，英文 RSS。',
  },
  {
    id: 'the-verge',
    name: 'The Verge',
    kind: 'C',
    url: 'https://www.theverge.com/rss/index.xml',
    enabled: false,
    description: '海外科技与消费电子报道，英文 Atom。',
  },
  {
    id: 'sciencedaily',
    name: 'ScienceDaily',
    kind: 'C',
    url: 'https://www.sciencedaily.com/rss/top/science.xml',
    enabled: false,
    description: '自然科学、心理学、医学和工程研究的英文新闻订阅。',
  },
  {
    id: 'espn',
    name: 'ESPN',
    kind: 'C',
    url: 'https://www.espn.com/espn/rss/news',
    enabled: false,
    description: '多项目体育新闻，英文 RSS，主要覆盖北美赛事。',
  },
  {
    id: 'techcrunch',
    name: 'TechCrunch',
    kind: 'C',
    url: 'https://techcrunch.com/feed/',
    enabled: false,
    description: '创业公司、投融资和科技产业，英文 RSS。',
  },
  {
    id: 'hacker-news',
    name: 'Hacker News',
    kind: 'D',
    url: 'https://hn.algolia.com/api/v1/search_by_date?tags=front_page&hitsPerPage=30',
    enabled: true,
    description: 'Hacker News 首页与公开讨论，保留投稿指向的原文。',
  },
  shares('x', 'X', 'x.com'),
  shares('reddit', 'Reddit', 'reddit.com'),
  shares('youtube', 'YouTube', 'youtube.com'),
  {
    id: 'github-issues',
    name: 'GitHub · Codex 讨论',
    kind: 'D',
    enabled: true,
    url: 'https://api.github.com/repos/openai/codex/issues?state=open&sort=updated&per_page=50',
    description: 'OpenAI Codex 项目近期更新的公开问题和使用反馈，打开可读部分回复。',
  },
  {
    id: 'bilibili',
    name: 'B 站 · 热门',
    kind: 'E',
    enabled: true,
    url: 'https://api.bilibili.com/x/web-interface/popular?ps=20&pn=1',
    description: '公开视频标题、简介及可见热评，评论数量受平台限制。',
  },
  {
    id: 'v2ex',
    name: 'V2EX · 热门',
    kind: 'E',
    enabled: true,
    url: 'https://www.v2ex.com/api/topics/hot.json',
    description: '热门话题及公开回复，访问受网络和站点限制。',
  },
  {
    id: 'emacs-china',
    name: 'Emacs China',
    kind: 'E',
    enabled: true,
    url: 'https://emacs-china.org/latest.rss',
    description: '中文开发者论坛的新主题、帖子摘录与公开回复。',
  },
  {
    id: 'opensuse-cn',
    name: 'openSUSE 中文论坛',
    kind: 'E',
    enabled: true,
    url: 'https://forum.suse.org.cn/latest.rss',
    description: 'Linux 中文社区的新主题、帖子摘录与公开回复。',
  },
  indexed('zhihu', '知乎', 'zhihu.com'),
  indexed('weibo', '微博', 'weibo.com'),
  indexed('xiaohongshu', '小红书', 'xiaohongshu.com'),
  indexed('wechat', '公众号', 'mp.weixin.qq.com'),
  {
    id: 'oschina',
    name: '开源中国 · 开源资讯',
    kind: 'E',
    url: 'https://www.oschina.net/news/rss',
    enabled: true,
    description: '开源中国社区发布的中文技术资讯 RSS，范围为资讯频道。',
  },
  {
    id: 'sspai',
    name: '少数派 · 精选',
    kind: 'E',
    url: 'https://sspai.com/feed',
    enabled: true,
    description: '少数派公开订阅的精选中文社区文章，范围为订阅所列条目。',
  },
  {
    id: 'arxiv-cs-ai',
    name: 'arXiv · 人工智能',
    kind: 'F',
    url: 'https://export.arxiv.org/api/query?search_query=cat%3Acs.AI&sortBy=submittedDate&sortOrder=descending&start=0&max_results=10',
    enabled: false,
    description: 'arXiv 公开接口，按提交时间读取人工智能分类的 10 篇预印本，打开论文摘要页。',
  },
  {
    id: 'github-node-releases',
    name: 'GitHub · Node.js 发布',
    kind: 'F',
    url: 'https://api.github.com/repos/nodejs/node/releases?per_page=20',
    enabled: false,
    description: '通过 GitHub 公开接口读取 Node.js 仓库的 20 条近期发布，打开版本原页。',
  },
]
