import { XMLValidator } from 'fast-xml-parser'
import { ElementType, parseDocument } from 'htmlparser2'
import { inferLanguage } from '../shared/language.ts'

export type FeedItem = {
  title: string
  url: string
  externalId: string
  excerpt: string
  publishedAt?: number
  dateOnly?: boolean
  image?: string
  language?: string
  author?: string
}

type Node = ReturnType<typeof parseDocument>['children'][number]
type Element = Extract<Node, { attribs: Record<string, string> }>
type JsonObject = Record<string, unknown>

const maxFeedLength = 4 * 1024 * 1024
const maxItems = 150
const maxTitleLength = 300
const maxExcerptLength = 1200
const maxUrlLength = 4096
const maxXmlElements = 200_000
const maxXmlDepth = 128
const maxMediaNodes = 256
const atomNamespace = 'http://www.w3.org/2005/Atom'
const rdfNamespace = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const rssNamespace = 'http://purl.org/rss/1.0/'
const mediaNamespace = 'http://search.yahoo.com/mrss/'
const contentNamespace = 'http://purl.org/rss/1.0/modules/content/'
const dcNamespace = 'http://purl.org/dc/elements/1.1/'
const dcTermsNamespace = 'http://purl.org/dc/terms/'
const xmlEntities = /&(?:amp|lt|gt|apos|quot|#\d+|#x[\da-fA-F]+);|&/g
const xmlDeclaration =
  /^<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(['"])1\.\d+\1(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(['"])[a-zA-Z][a-zA-Z\d._-]*\2)?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(['"])(?:yes|no)\3)?[ \t\r\n]*\?>$/
const hiddenTags = new Set([
  'script',
  'style',
  'template',
  'noscript',
  'iframe',
  'object',
  'svg',
  'math',
  'head',
])
const blockTags = new Set([
  'article',
  'blockquote',
  'br',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'li',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'td',
  'th',
  'tr',
  'ul',
])

function isElement(node: Node): node is Element {
  return node.type === ElementType.Tag || node.type === ElementType.Script || node.type === ElementType.Style
}

function localName(element: Element): string {
  return element.name.slice(element.name.lastIndexOf(':') + 1)
}

function inheritedAttribute(element: Element, name: string): string | undefined {
  for (let ancestor: Node | null = element; ancestor && isElement(ancestor); ancestor = ancestor.parent) {
    if (Object.hasOwn(ancestor.attribs, name)) return ancestor.attribs[name]
  }
  return undefined
}

function namespace(element: Element): string | undefined | null {
  const colon = element.name.indexOf(':')
  if (colon === -1) return inheritedAttribute(element, 'xmlns') || undefined
  return inheritedAttribute(element, `xmlns:${element.name.slice(0, colon)}`) || null
}

function xmlChild(
  element: Element | undefined,
  name: string,
  ...uris: Array<string | undefined>
): Element | undefined {
  return element?.children.find(
    (node): node is Element =>
      isElement(node) && localName(node) === name && uris.some(uri => namespace(node) === uri),
  )
}

function namespacedAttribute(element: Element, name: string, uri: string): string | undefined {
  for (const key of Object.keys(element.attribs)) {
    const colon = key.indexOf(':')
    if (colon < 1 || key.slice(colon + 1) !== name) continue
    if (inheritedAttribute(element, `xmlns:${key.slice(0, colon)}`) === uri) return element.attribs[key]
  }
  return undefined
}

function cleanText(value: string, limit: number): string {
  const text = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g, char =>
      /\s/.test(char) ? ' ' : '',
    )
    .replace(/\s+/gu, ' ')
    .trim()
  return text
    .slice(0, limit)
    .replace(/[\uD800-\uDBFF]$/u, '')
    .trimEnd()
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function httpUrl(value: string | undefined, base?: string): URL | undefined {
  const text = value?.trim()
  if (!text || text.length > maxUrlLength || /[\s\u0000-\u001f\u007f-\u009f\\]|%(?![\da-f]{2})/iu.test(text))
    return undefined
  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(text)
  if (hasScheme || text.startsWith('//')) {
    const authority = /^(?:https?:)?\/\/([^/?#]+)/i.exec(text)?.[1]
    // URL canonicalization discards an empty userinfo field, so inspect the authority too.
    if (!authority || /[@%]/.test(authority)) return undefined
  }
  try {
    const url = new URL(text, base)
    if (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username &&
      !url.password &&
      url.href.length <= maxUrlLength
    ) {
      return url
    }
  } catch {
    return undefined
  }
  return undefined
}

function elementBase(element: Element, base: string): string {
  const ancestors: Element[] = []
  for (let ancestor: Node | null = element; ancestor && isElement(ancestor); ancestor = ancestor.parent) {
    if (ancestor.attribs['xml:base']) ancestors.push(ancestor)
  }
  for (const ancestor of ancestors.reverse()) {
    base = httpUrl(ancestor.attribs['xml:base'], base)?.href ?? base
  }
  return base
}

function isHidden(attributes: Record<string, string>): boolean {
  return (
    Object.hasOwn(attributes, 'hidden') ||
    /(?:^|;)\s*display\s*:\s*none\s*(?:!\s*important\s*)?(?:;|$)/i.test(attributes.style ?? '')
  )
}

function picture(
  value: string | undefined,
  base: string,
  attributes: Record<string, string> = {},
): string | undefined {
  const url = httpUrl(value, base)
  if (!url || isHidden(attributes)) return undefined
  for (const dimension of ['width', 'height']) {
    const declared = attributes[dimension]?.trim()
    if (declared && /^\d+(?:\.\d+)?(?:px)?$/i.test(declared) && Number.parseFloat(declared) <= 1)
      return undefined
  }
  const dimensions =
    /(?:^|;)\s*(?:width|height)\s*:\s*(\d+(?:\.\d+)?|\.\d+)(?:px)?\s*(?:!\s*important\s*)?(?=;|$)/gi
  for (const [, value] of (attributes.style ?? '').matchAll(dimensions)) {
    if (Number(value) <= 1) return undefined
  }
  if (
    /(?:^|\/)(?:tracking[-_]?pixel|tracking|pixel|beacon|spacer|blank)(?:\.[a-z0-9]+)?(?:\/|$)/i.test(
      url.pathname,
    )
  )
    return undefined
  if (/(?:^|\.)feedburner\.com$/i.test(url.hostname) && url.pathname.startsWith('/~')) return undefined
  return url.href
}

function visible(nodes: Node[], base: string, omitCode = false): { text: string; image?: string } {
  const parts: string[] = []
  let image: string | undefined
  const stack: Array<Node | null> = nodes.slice().reverse()
  while (stack.length) {
    const node = stack.pop()
    if (node === null) parts.push(' ')
    else if (node?.type === ElementType.Text) parts.push(node.data)
    else if (node?.type === ElementType.CDATA) {
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i])
    } else if (node && isElement(node)) {
      const name = localName(node).toLowerCase()
      if (omitCode && (name === 'pre' || name === 'code')) continue
      if (hiddenTags.has(name) || isHidden(node.attribs)) continue
      if (blockTags.has(name)) {
        parts.push(' ')
        stack.push(null)
      }
      if (name === 'img' && !image) image = picture(node.attribs.src, base, node.attribs)
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i])
    }
  }
  return { text: parts.join(''), image }
}

function fromHtml(value: string, base: string): { text: string; image?: string } {
  return visible(parseDocument(value).children, base)
}

export function htmlText(value: unknown, limit = 1500): string {
  return typeof value === 'string' ? cleanText(fromHtml(value, 'https://example.org/').text, limit) : ''
}

function readText(element: Element | undefined, base: string): string {
  return element ? visible(element.children, base).text.trim() : ''
}

function readContent(
  element: Element | undefined,
  base: string,
  htmlByDefault: boolean,
): { text: string; image?: string } {
  if (!element) return { text: '' }
  const url = elementBase(element, base)
  const content = visible(element.children, url)
  const type = element.attribs.type?.toLowerCase()
  if (element.children.some(isElement) || type === 'xhtml') return content
  if (
    type === 'html' ||
    type === 'text/html' ||
    (htmlByDefault && /<[!?/]?[a-z]|&(?:#\d|[a-z]+;)/i.test(content.text))
  ) {
    return fromHtml(content.text, url)
  }
  return content
}

function readRssTitle(element: Element | undefined, base: string): string {
  const type = element?.attribs.type?.toLowerCase()
  if (!element || type || !element.children.some(node => node.type === ElementType.CDATA)) {
    return readContent(element, base, false).text
  }
  return element.children
    .map(node => {
      const { text } = visible([node], base)
      if (node.type !== ElementType.CDATA) return text
      // Only infer HTML inside CDATA and when a familiar tag has an explicit closing tag.
      // Ordinary XML text may contain literal type parameters and entity names.
      const tags =
        /<(\/?)(a|b|bdi|bdo|cite|code|del|div|em|i|ins|mark|p|s|small|span|strong|sub|sup|u)(?=[\s>])[^<>]*>/gi
      const opened = new Set<string>()
      for (const [tag, closing, name] of text.matchAll(tags)) {
        const key = name.toLowerCase()
        if (closing && opened.has(key)) return fromHtml(text, base).text
        if (!closing && !tag.endsWith('/>')) opened.add(key)
      }
      return text
    })
    .join('')
}

function publishedDate(value: string): number | undefined {
  const text = value.trim()
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?([Zz]|[+-]\d{2}:?\d{2}))?$/.exec(
    text,
  )
  const rfc =
    /^(?:[a-z]{3},?\s+)?(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+(\d{2}|\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s+([+-]\d{4}|[a-z]{1,5})$/i.exec(
      text,
    )
  const parts = iso ?? rfc
  if (!parts || Number(parts[4]) > 23 || Number(parts[5]) > 59 || Number(parts[6]) > 59) return undefined
  const offset = /^[+-](\d{2}):?(\d{2})$/.exec(parts[7] ?? '')
  if (offset && (Number(offset[1]) > 23 || Number(offset[2]) > 59)) return undefined
  const date = Date.parse(text)
  if (!Number.isFinite(date)) return undefined
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  const year = iso ? Number(iso[1]) : Number(rfc?.[3])
  const month = iso ? Number(iso[2]) : months.indexOf(rfc?.[2].toLowerCase() ?? '') + 1
  const day = iso ? Number(iso[3]) : Number(rfc?.[1])
  const longYear = rfc && rfc[3].length === 2 ? (year < 50 ? 2000 : 1900) + year : year
  const calendar = new Date(0)
  calendar.setUTCFullYear(longYear, month - 1, day)
  if (calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return undefined
  const weekday = rfc && /^[a-z]{3}(?=,?\s)/i.exec(text)?.[0].toLowerCase()
  const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
  if (weekday && weekday !== weekdays[calendar.getUTCDay()]) return undefined
  return date
}

function feedExcerpt(...texts: string[]) {
  for (const raw of texts) {
    const text = raw.trim()
    if (
      text &&
      !/^(?:(?:点击)?(?:查看|阅读)(?:原文|全文)|read more|continue reading)\s*[>›»→…\.]*$/iu.test(text)
    )
      return text
  }
  return ''
}

function makeItem(url: URL | undefined, data: Omit<FeedItem, 'url'>): FeedItem | undefined {
  if (!url) return undefined
  const excerpt = cleanText(data.excerpt, maxExcerptLength)
  const title = cleanText(data.title || excerpt, maxTitleLength)
  if (!title) return undefined
  const externalId = data.externalId.trim()
  const item: FeedItem = {
    title,
    url: url.href,
    externalId: externalId && externalId.length <= maxUrlLength ? externalId : url.href,
    excerpt,
  }
  const language = cleanText(data.language ?? '', 40)
  const author = cleanText(data.author ?? '', 160)
  if (language) item.language = language
  if (author) item.author = author
  if (data.image) item.image = data.image
  if (data.publishedAt !== undefined) item.publishedAt = data.publishedAt
  return item
}

function xmlImage(entry: Element, base: string): string | undefined {
  const groups = [entry]
  const entryNamespace = namespace(entry)
  let remaining = maxMediaNodes
  for (const group of groups) {
    for (const node of group.children) {
      if (remaining-- === 0) return undefined
      if (!isElement(node) || isHidden(node.attribs)) continue
      const name = localName(node)
      const attributes = node.attribs
      const uri = namespace(node)
      if (name === 'group' && uri === mediaNamespace) groups.push(node)
      const isImage = attributes.type?.toLowerCase().startsWith('image/') || attributes.medium === 'image'
      let value: string | undefined
      if (
        (uri === mediaNamespace && (name === 'thumbnail' || (name === 'content' && isImage))) ||
        (name === 'enclosure' && uri === entryNamespace && isImage)
      ) {
        value = attributes.url
      } else if (name === 'link' && uri === entryNamespace && attributes.rel === 'enclosure' && isImage) {
        value = attributes.href
      }
      if (!value) continue
      const url = picture(value, elementBase(node, base), attributes)
      if (url) return url
    }
  }
  return undefined
}

function rssItem(
  entry: Element,
  uri: string | undefined,
  channelLanguage: string,
  base: string,
): FeedItem | undefined {
  const entryBase = elementBase(entry, base)
  const field = (name: string) => xmlChild(entry, name, uri)
  const link = field('link')
  const guid = field('guid')
  const about = namespacedAttribute(entry, 'about', rdfNamespace)
  const id = readText(guid, base) || about || ''
  const url =
    httpUrl(readText(link, base), link ? elementBase(link, base) : entryBase) ??
    (guid?.attribs.isPermaLink !== 'false'
      ? httpUrl(id, /^https?:\/\//i.test(id) ? entryBase : undefined)
      : undefined) ??
    httpUrl(about, entryBase)
  const summary = readContent(field('description'), base, true)
  const contentNode = xmlChild(entry, 'encoded', contentNamespace)
  const content = contentNode ? readContent(contentNode, base, true) : { text: '' }
  const title = readRssTitle(field('title'), base)
  const date =
    publishedDate(readText(field('pubDate'), base)) ??
    publishedDate(readText(xmlChild(entry, 'date', dcNamespace, dcTermsNamespace), base)) ??
    publishedDate(readText(xmlChild(entry, 'issued', dcTermsNamespace), base))
  return makeItem(url, {
    title,
    externalId: id,
    excerpt: feedExcerpt(summary.text, content.text),
    publishedAt: date,
    language: inheritedAttribute(entry, 'xml:lang') || channelLanguage,
    author: readText(xmlChild(entry, 'creator', dcNamespace, dcTermsNamespace) ?? field('author'), base),
    image: xmlImage(entry, base) ?? summary.image ?? content.image,
  })
}

function atomItem(
  entry: Element,
  uri: string | undefined,
  feedAuthor: string,
  base: string,
): FeedItem | undefined {
  const field = (name: string) => xmlChild(entry, name, uri)
  const links = entry.children.filter(
    (node): node is Element =>
      isElement(node) &&
      localName(node) === 'link' &&
      namespace(node) === uri &&
      (!node.attribs.rel || node.attribs.rel === 'alternate'),
  )
  const htmlLinks = links.filter(link =>
    /^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(link.attribs.type ?? ''),
  )
  const url =
    htmlLinks.map(link => httpUrl(link.attribs.href, elementBase(link, base))).find(Boolean) ??
    links.map(link => httpUrl(link.attribs.href, elementBase(link, base))).find(Boolean)
  const summary = readContent(field('summary'), base, false)
  const content = readContent(field('content'), base, false)
  const author = readText(xmlChild(field('author'), 'name', uri), base) || feedAuthor
  return makeItem(url, {
    title: readContent(field('title'), base, false).text,
    externalId: readText(field('id'), base),
    excerpt: feedExcerpt(summary.text, content.text),
    publishedAt: publishedDate(readText(field('published'), base)),
    language: inheritedAttribute(entry, 'xml:lang'),
    author,
    image: xmlImage(entry, base) ?? summary.image ?? content.image,
  })
}

function collectItems<T>(entries: T[], normalize: (entry: T) => FeedItem | undefined): FeedItem[] {
  const items: FeedItem[] = []
  const ids = new Set<string>()
  const urls = new Set<string>()
  for (const entry of entries.slice(0, maxItems * 4)) {
    const item = normalize(entry)
    if (!item || ids.has(item.externalId) || urls.has(item.url)) continue
    ids.add(item.externalId)
    urls.add(item.url)
    items.push(item)
    if (items.length === maxItems) break
  }
  if (entries.length && !items.length) throw new Error('订阅未包含可读取的条目。')
  return items
}

function checkXmlEntities(text: string): void {
  for (const [token] of text.matchAll(xmlEntities)) {
    if (token === '&') throw new Error('订阅包含无效的 XML 实体。')
    if (token.startsWith('&#')) {
      const hex = token.startsWith('&#x')
      const code = Number.parseInt(token.slice(hex ? 3 : 2, -1), hex ? 16 : 10)
      if (
        (code < 32 && code !== 9 && code !== 10 && code !== 13) ||
        (code >= 0xd800 && code <= 0xdfff) ||
        code === 0xfffe ||
        code === 0xffff ||
        code > 0x10ffff
      )
        throw new Error('订阅包含无效的 XML 字符。')
    }
  }
}

function xmlMarkup(text: string): string {
  const sections = ['<!--', '<![CDATA[', '<?']
  const endings = ['-->', ']]>', '?>']
  const tags = /<[^<>\s'"](?:[^<>"']|"[^"]*"|'[^']*')*>/uy
  const parts: string[] = []
  let offset = 0
  let elements = 0
  let depth = 0
  while (offset < text.length) {
    const index = text.indexOf('<', offset)
    const plain = index === -1 ? text.slice(offset) : text.slice(offset, index)
    if (plain.includes(']]>')) throw new Error('订阅 XML 文本无效。')
    parts.push(plain)
    if (index === -1) break
    const section = sections.findIndex(prefix => text.startsWith(prefix, index))
    if (section !== -1) {
      const end = text.indexOf(endings[section], index + sections[section].length)
      if (end === -1) throw new Error('订阅 XML 格式无效。')
      offset = end + endings[section].length
      if (section === 0 && text.slice(index + 4, end + 1).includes('--')) throw new Error('订阅 XML 注释无效。')
      if (section === 2) {
        const value = text.slice(index, offset)
        const instruction = /^<\?([\p{L}_:][\p{L}\p{N}_.:-]*)(?:\s|\?>)/u.exec(value)
        if (
          !instruction ||
          (instruction[1].toLowerCase() === 'xml' && (index !== 0 || !xmlDeclaration.test(value)))
        ) {
          throw new Error('订阅 XML 声明无效。')
        }
      }
      parts.push(' ')
      continue
    }
    if (text.startsWith('<!', index)) throw new Error('订阅包含不安全的 XML 声明。')
    tags.lastIndex = index
    const tag = tags.exec(text)?.[0]
    if (!tag || tag.indexOf('<', 1) !== -1) throw new Error('订阅 XML 标签或属性无效。')
    if (tag.startsWith('</')) depth--
    else {
      elements++
      if (elements > maxXmlElements) throw new Error('订阅 XML 节点过多。')
      if (!tag.endsWith('/>') && ++depth > maxXmlDepth) throw new Error('订阅 XML 嵌套过深。')
    }
    parts.push(tag)
    offset = tags.lastIndex
  }
  return parts.join('')
}

function xmlEntries(parent: Element, name: string, uri: string | undefined, hasTitle: boolean): Element[] {
  const entries: Element[] = []
  let wrongNamespace = false
  for (const node of parent.children) {
    if (!isElement(node) || localName(node) !== name) continue
    if (namespace(node) === uri) entries.push(node)
    else wrongNamespace = true
    if (entries.length === maxItems * 4) break
  }
  if (!entries.length && (!hasTitle || wrongNamespace)) throw new Error('订阅结构不完整，无法确认没有更新。')
  return entries
}

function parseXmlFeed(text: string, base: string): FeedItem[] {
  // The validator handles nesting and attributes; this pass disallows DTDs and
  // checks literal delimiters and entity names that the validator accepts.
  const markup = xmlMarkup(text)
  checkXmlEntities(markup)
  if (
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(text) ||
    XMLValidator.validate(text) !== true
  ) {
    throw new Error('订阅 XML 格式无效。')
  }
  const document = parseDocument(text, { xmlMode: true })
  const roots = document.children.filter(isElement)
  if (
    roots.length !== 1 ||
    document.children.some(
      node => node.type === ElementType.CDATA || (node.type === ElementType.Text && node.data.trim()),
    )
  )
    throw new Error('订阅 XML 格式无效。')
  const root = roots[0]
  const name = localName(root)
  const ns = namespace(root)
  if (name === 'feed' && (ns === atomNamespace || ns === undefined)) {
    const feedAuthor = readText(xmlChild(xmlChild(root, 'author', ns), 'name', ns), base)
    const entries = xmlEntries(root, 'entry', ns, Boolean(readText(xmlChild(root, 'title', ns), base)))
    return collectItems(entries, entry => atomItem(entry, ns, feedAuthor, base))
  }
  const isRss = name === 'rss' && ns === undefined
  const isRdf = name === 'RDF' && ns === rdfNamespace
  if (isRss || isRdf) {
    const uri = isRdf ? rssNamespace : undefined
    const channels = root.children.filter(
      (node): node is Element => isElement(node) && localName(node) === 'channel' && namespace(node) === uri,
    )
    if (channels.length === 1) {
      const channel = channels[0]
      const entries = xmlEntries(
        isRdf ? root : channel,
        'item',
        uri,
        Boolean(readText(xmlChild(channel, 'title', uri), base)),
      )
      if (isRdf && !entries.length) {
        const sequence = xmlChild(xmlChild(channel, 'items', rssNamespace), 'Seq', rdfNamespace)
        const hasReferences = sequence?.children.some(
          node =>
            isElement(node) &&
            namespace(node) === rdfNamespace &&
            /^(?:li|_[1-9]\d*)$/.test(localName(node)) &&
            namespacedAttribute(node, 'resource', rdfNamespace)?.trim(),
        )
        if (hasReferences) throw new Error('订阅目录引用了文章，但响应未包含对应条目。')
      }
      const language =
        inheritedAttribute(channel, 'xml:lang') ||
        readText(xmlChild(channel, 'language', uri, dcNamespace, dcTermsNamespace), base)
      return collectItems(entries, entry => rssItem(entry, uri, language, base))
    }
  }
  throw new Error('不支持此订阅格式。')
}

function jsonObject(value: unknown): JsonObject | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : undefined
}

function jsonAuthor(object: JsonObject): string {
  const authors: unknown[] = Array.isArray(object.authors) ? object.authors : []
  return asString(jsonObject(authors[0] ?? object.author)?.name)
}

function githubReleases(rows: unknown[], project: string): FeedItem[] {
  const prefix = `/${project}/releases/tag/`
  return collectItems(rows, row => {
    const item = jsonObject(row)
    if (!item || item.draft !== false || typeof item.prerelease !== 'boolean' || !Number.isSafeInteger(item.id))
      return
    const page = httpUrl(asString(item.html_url))
    const tag = asString(item.tag_name).trim()
    if (
      !page ||
      !tag ||
      page.origin !== 'https://github.com' ||
      page.search ||
      page.hash ||
      !page.pathname.toLowerCase().startsWith(prefix.toLowerCase())
    )
      return
    try {
      if (decodeURIComponent(page.pathname.slice(prefix.length)) !== tag) return
    } catch {
      return
    }
    const name = asString(item.name).trim() || tag
    const body = asString(item.body)
      .slice(0, 20_000)
      .replace(/!\[[^\]\n]{0,300}\]\([^\n)]{1,2048}\)/g, '')
      .replace(/\[([^\]\n]{1,300})\]\([^\n)]{1,2048}\)/g, '$1')
      .replace(/^\s{0,4}(?:#{1,6}|[-+*])\s+/gm, '')
      .replace(/\*\*|`|https?:\/\/[^\s<>()]+/gi, '')
    return makeItem(page, {
      title: `${item.prerelease ? '预发布 · ' : ''}${project.split('/')[1]} · ${name}`,
      externalId: `release:${item.id}`,
      author: asString(jsonObject(item.author)?.login),
      excerpt: fromHtml(body, page.href).text,
      publishedAt: publishedDate(asString(item.published_at)),
    })
  })
}

function hnLanguage(title: string, excerpt: string, story: Node[], base: string) {
  const language = inferLanguage(title)
  if (language !== 'zh') return language ?? inferLanguage(excerpt)

  // A short parenthetical alias is weaker evidence than the rest of the title.
  const withoutAlias = title.normalize('NFKC').replace(/(?<=[a-z\d])\s*\(\p{Script=Han}{2,8}\)/giu, ' ')
  if (/\p{Script=Han}/u.test(withoutAlias) || (withoutAlias.match(/[a-z]{2,}/gi)?.length ?? 0) < 2)
    return language

  // Require English prose rather than treating code or a product name as an English body.
  const lead = visible(story, base, true).text.slice(0, maxExcerptLength)
  const proseWords = lead.match(/\b(?:the|this|that|and|with|from|for|of|is|are|was|were)\b/gi)
  if ((proseWords?.length ?? 0) >= 2 && !/\p{Script=Han}/u.test(lead) && inferLanguage(lead) === 'en')
    return 'en'
  return language
}

function parseJsonFeed(text: string, base: URL): FeedItem[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('订阅 JSON 格式无效。')
  }
  const project = /^\/repos\/([\w.-]+\/[\w.-]+)\/releases\/?$/.exec(base.pathname)
  if (base.origin === 'https://api.github.com' && project && Array.isArray(parsed))
    return githubReleases(parsed, project[1])
  const feed = jsonObject(parsed)
  if (
    feed &&
    /^https:\/\/jsonfeed\.org\/version\/1(?:\.1)?$/.test(asString(feed.version)) &&
    Array.isArray(feed.items)
  ) {
    if (!feed.items.length && !asString(feed.title).trim())
      throw new Error('订阅结构不完整，无法确认没有更新。')
    return collectItems(feed.items, value => {
      const item = jsonObject(value)
      if (!item) return undefined
      const html = fromHtml(asString(item.content_html), base.href)
      const url = httpUrl(asString(item.url), base.href) ?? httpUrl(asString(item.external_url), base.href)
      return makeItem(url, {
        title: asString(item.title),
        externalId: asString(item.id),
        excerpt: feedExcerpt(asString(item.summary), asString(item.content_text), html.text),
        publishedAt: publishedDate(asString(item.date_published)),
        language: asString(item.language) || asString(feed.language),
        author: jsonAuthor(item) || jsonAuthor(feed),
        image:
          picture(asString(item.image), base.href) ??
          picture(asString(item.banner_image), base.href) ??
          html.image,
      })
    })
  }
  if (
    feed &&
    base.hostname === 'hn.algolia.com' &&
    /^\/api\/v1\/search(?:_by_date)?$/.test(base.pathname) &&
    Array.isArray(feed.hits) &&
    typeof feed.nbHits === 'number' &&
    Number.isSafeInteger(feed.nbHits) &&
    feed.nbHits >= 0
  ) {
    const requestedPage = Number(base.searchParams.get('page') ?? 0)
    const pageHasResults =
      typeof feed.nbPages === 'number' && Number.isSafeInteger(feed.nbPages) && requestedPage < feed.nbPages
    const isLaterPage =
      Number.isSafeInteger(requestedPage) &&
      requestedPage > 0 &&
      (feed.page === undefined || feed.page === requestedPage)
    if (!feed.hits.length && (pageHasResults || (feed.nbHits > 0 && !isLaterPage))) {
      throw new Error('订阅返回的条目数不一致。')
    }
    return collectItems(feed.hits, value => {
      const item = jsonObject(value)
      const id = asString(item?.objectID)
      const title = asString(item?.title)
      if (!item || !/^\d+$/.test(id) || !title) return undefined
      const url = httpUrl(asString(item.url)) ?? new URL(`https://news.ycombinator.com/item?id=${id}`)
      const storyNodes = parseDocument(asString(item.story_text)).children
      const story = visible(storyNodes, url.href)
      const timestamp =
        typeof item.created_at_i === 'number' &&
        Number.isSafeInteger(item.created_at_i) &&
        item.created_at_i > 0 &&
        item.created_at_i <= 8.64e12
          ? item.created_at_i * 1000
          : undefined
      return makeItem(url, {
        title,
        externalId: id,
        excerpt: story.text,
        author: asString(item.author),
        language: hnLanguage(title, story.text, storyNodes, url.href),
        publishedAt: publishedDate(asString(item.created_at)) ?? timestamp,
        image: story.image,
      })
    })
  }
  throw new Error('不支持此订阅格式。')
}

export function parseFeed(text: string, baseUrl: string, _now?: number): FeedItem[] {
  const base = httpUrl(baseUrl)
  if (!base) throw new Error('订阅地址必须是无账号信息的 HTTP(S) 链接。')
  if (text.length > maxFeedLength) throw new Error('订阅内容过大。')
  const body = text.trim()
  if (body.startsWith('<')) return parseXmlFeed(body, base.href)
  if (body.startsWith('{') || body.startsWith('[')) return parseJsonFeed(body, base)
  throw new Error('不支持此订阅格式。')
}

export function discoverFeeds(html: string, baseUrl: string): string[] {
  const base = httpUrl(baseUrl)
  if (!base) return []
  const document = parseDocument(html.slice(0, maxFeedLength))
  const root = document.children.find((node): node is Element => isElement(node) && node.name === 'html')
  const top = (root ?? document).children.filter(isElement)
  const head = top.find(element => element.name === 'head')
  const tags = head?.children.filter(isElement) ?? top
  const declaredBase = tags.find(element => element.name === 'base' && element.attribs.href !== undefined)
  const pageBase = httpUrl(declaredBase?.attribs.href, base.href)?.href ?? base.href
  const feedTypes = ['application/rss+xml', 'application/atom+xml', 'application/feed+json']
  const urls = new Set<string>()
  for (const element of tags) {
    if (element.name === 'body') break
    if (element.name !== 'link' || !element.attribs.rel?.toLowerCase().split(/\s+/).includes('alternate'))
      continue
    if (!feedTypes.includes(element.attribs.type?.split(';')[0].trim().toLowerCase())) continue
    const url = httpUrl(element.attribs.href, pageBase)
    if (!url) continue
    url.hash = ''
    urls.add(url.href)
    if (urls.size === 12) break
  }
  return [...urls]
}
