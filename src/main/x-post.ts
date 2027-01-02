import { ElementType, parseDocument } from 'htmlparser2'
import { contentUrl } from './network.ts'

const statusPattern =
  /^https:\/\/(?:www\.)?(?:x|twitter)\.com(?::443)?\/([a-z\d_]{1,15})\/status\/(\d+)(?:[?#]|$)/i
const hiddenTags = new Set([
  'script',
  'style',
  'iframe',
  'template',
  'noscript',
  'object',
  'svg',
  'math',
  'head',
  'title',
])

export function xStatus(input: string): string | undefined {
  // Check the raw URL so the URL parser cannot turn a different path into a valid status path.
  const match = statusPattern.exec(input)
  if (!match) return undefined
  const [, handle, id] = match
  const path = `/${handle}/status/${id}`
  try {
    if (contentUrl(input).pathname === path) return `https://x.com${path}`
  } catch {
    return undefined
  }
  return undefined
}

type Node = ReturnType<typeof parseDocument>['children'][number]
type Element = Extract<Node, { attribs: Record<string, string> }>

function hidden(attributes: Record<string, string>): boolean {
  const style = attributes.style?.replace(/\/\*[\s\S]*?\*\//g, '') ?? ''
  return (
    Object.hasOwn(attributes, 'hidden') ||
    attributes['aria-hidden']?.trim().toLowerCase() === 'true' ||
    /(?:^|;)\s*(?:display\s*:\s*none|(?:content-)?visibility\s*:\s*hidden|visibility\s*:\s*collapse)\s*(?:!\s*important\s*)?(?:;|$)/i.test(
      style,
    )
  )
}

function visibleText(nodes: Node[]): string {
  const parts: string[] = []
  const pending = nodes.slice().reverse()
  while (pending.length) {
    const node = pending.pop()!
    if (node.type === ElementType.Text) parts.push(node.data)
    else if (node.type === ElementType.Tag && !hiddenTags.has(node.name) && !hidden(node.attribs)) {
      if (node.name === 'br') parts.push(' ')
      for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i])
    }
  }
  return parts.join('')
}

function cleanText(value: string, limit: number): string {
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g, char =>
      /\s/.test(char) ? ' ' : '',
    )
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, limit)
    .replace(/[\uD800-\uDBFF]$/u, '')
    .trimEnd()
}

function invalidEmbed(): never {
  throw new Error('无法读取 X 的公开嵌入帖文。')
}

export function parseXPost(text: string, expectedUrl: string): { author: string; text: string } {
  const expected = xStatus(expectedUrl)
  if (!expected) invalidEmbed()

  let response: { url?: unknown; html?: unknown; author_name?: unknown } | null
  try {
    response = JSON.parse(text)
  } catch {
    invalidEmbed()
  }
  if (
    typeof response?.url !== 'string' ||
    xStatus(response.url)?.toLowerCase() !== expected.toLowerCase() ||
    typeof response.html !== 'string' ||
    typeof response.author_name !== 'string'
  ) {
    invalidEmbed()
  }

  const quote = parseDocument(response.html).children.find(
    (node): node is Element =>
      node.type === ElementType.Tag &&
      node.name === 'blockquote' &&
      (node.attribs.class ?? '').split(/[\t\n\f\r ]+/).includes('twitter-tweet'),
  )
  if (!quote || hidden(quote.attribs)) invalidEmbed()
  const paragraph = quote.children.find(
    (node): node is Element => node.type === ElementType.Tag && node.name === 'p',
  )
  if (!paragraph || hidden(paragraph.attribs)) invalidEmbed()

  const body = cleanText(visibleText(paragraph.children), 1500)
  const author = cleanText(response.author_name, 80)
  if (!body || !author) invalidEmbed()
  return { author, text: body }
}
