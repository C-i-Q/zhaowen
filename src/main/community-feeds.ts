import { z } from 'zod'
import { contentUrl } from './network.ts'
import { parseFeed, type FeedItem } from './feeds.ts'
import { parseChinesePosts } from './chinese-posts.ts'
import { xStatus } from './x-post.ts'

const issue = z.object({
  number: z.number().int().positive(),
  title: z.string().trim().min(1),
  body: z.string().nullish(),
  user: z.object({ login: z.string() }).nullish(),
  html_url: z.string(),
  created_at: z.string(),
  pull_request: z.unknown().optional(),
})

function githubIssues(text: string): FeedItem[] {
  // The issues endpoint also returns pull requests with a different shape.
  const entries = z.array(z.union([z.object({ pull_request: z.object({}) }), issue])).parse(JSON.parse(text))
  return entries
    .flatMap(entry => {
      if ('pull_request' in entry) return []
      const url = `https://github.com/openai/codex/issues/${entry.number}`
      if (entry.html_url !== url) return []
      return [
        {
          title: entry.title.slice(0, 300),
          url,
          externalId: String(entry.number),
          excerpt:
            entry.body
              ?.replace(/<!--[\s\S]*?-->/g, '')
              .trim()
              .slice(0, 1200) ?? '',
          author: entry.user?.login?.slice(0, 80),
          publishedAt: Date.parse(entry.created_at),
        },
      ]
    })
    .slice(0, 15)
}

export const forumHosts = new Map([
  ['emacs-china', 'emacs-china.org'],
  ['opensuse-cn', 'forum.suse.org.cn'],
])
export function forumTopic(sourceId: string, url: URL) {
  if (url.origin !== `https://${forumHosts.get(sourceId)}`) return
  return /^\/t\/(?:[^/]+\/)?([1-9]\d{0,14})\/?$/.exec(url.pathname)?.[1]
}

export function postUrl(id: string, url: URL): string | undefined {
  if (url.protocol !== 'https:' || url.port) return
  const host = url.hostname.replace(/^www\./, '')
  const path = url.pathname
  switch (id) {
    case 'x':
      return xStatus(url.href)
    case 'reddit':
      if (host === 'reddit.com' && /^\/r\/\w+\/(?:comments\/[a-z\d]+(?:\/[\w%\-]+)?|s\/[\w-]+)\/?$/i.test(path))
        return url.origin + path
      break
    case 'youtube': {
      const video = url.searchParams.get('v')
      if (host === 'youtube.com' && path === '/watch' && video && /^[\w-]{11}$/.test(video))
        return `https://www.youtube.com/watch?v=${video}`
      break
    }
    case 'zhihu':
      if (
        (host === 'zhihu.com' && /^\/question\/\d+(?:\/answer\/\d+)?\/?$/.test(path)) ||
        (host === 'zhuanlan.zhihu.com' && /^\/p\/\d+\/?$/.test(path))
      )
        return url.origin + path
      break
    case 'weibo':
      if (
        (host === 'weibo.com' && /^\/\d+\/[a-zA-Z0-9]+\/?$/.test(path)) ||
        (host === 'm.weibo.cn' && /^\/(?:status|detail)\/[a-zA-Z0-9]+\/?$/.test(path))
      )
        return url.origin + path
      break
    case 'xiaohongshu':
      if (host === 'xiaohongshu.com' && /^\/(?:explore|discovery\/item)\/[a-f0-9]{24}\/?$/i.test(path))
        return url.origin + path
      break
    case 'wechat':
      if (host === 'mp.weixin.qq.com' && /^\/s\/[\w-]+\/?$/.test(path)) return url.origin + path
      break
  }
}

export function communityFeed(id: string, text: string, url: string): FeedItem[] {
  if (id === 'github-issues') return githubIssues(text)
  if (id === 'bilibili' || id === 'v2ex') return parseChinesePosts(id, text)
  const items = parseFeed(text, url)
  if (['hacker-news', 'oschina', 'sspai'].includes(id)) return items
  const share = ['x', 'reddit', 'youtube'].includes(id)
  const accepted: FeedItem[] = []
  for (const item of items) {
    let link: URL
    try {
      link = contentUrl(item.url)
    } catch {
      continue
    }
    if (forumHosts.has(id)) {
      if (forumTopic(id, link)) accepted.push(item)
    } else {
      const direct = postUrl(id, link)
      if (!direct || accepted.some(i => i.url === direct)) continue
      if (share) {
        if (!/^\d+$/.test(item.externalId)) continue
        accepted.push({
          ...item,
          url: direct,
          author: `Hacker News 分享${item.author ? '：' + item.author : ''}`,
        })
      } else {
        // The search index date is not the publication date of the post.
        accepted.push({ title: item.title, url: direct, excerpt: item.excerpt, externalId: direct })
      }
    }
    if (accepted.length === 15) break
  }
  return accepted
}
