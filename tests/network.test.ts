import assert from 'node:assert/strict'
import type { LookupAddress, LookupOptions } from 'node:dns'
import dns from 'node:dns/promises'
import { existsSync } from 'node:fs'
import http from 'node:http'
import { test, type TestContext } from 'node:test'
import { brotliCompressSync, gzipSync } from 'node:zlib'

type Network = typeof import('../src/main/network.ts')

async function network(): Promise<Network> {
  assert.ok(existsSync(new URL('../src/main/network.ts', import.meta.url)), '尚未实现安全网络层')
  return import('../src/main/network.ts')
}

function mockLookup(t: TestContext, resolver: (hostname: string) => Promise<LookupAddress[]>) {
  const lookupAll = async (hostname: string, options?: LookupOptions) => {
    assert.equal(options?.all, true)
    return resolver(hostname)
  }
  return t.mock.method(dns, 'lookup', lookupAll as unknown as typeof dns.lookup)
}

async function startServer(t: TestContext, handler: http.RequestListener, host: string, port: number) {
  const server = http.createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        if (!server.listening) {
          resolve()
          return
        }
        server.close(error => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      }),
  )
  return server
}

async function serve(t: TestContext, handler: http.RequestListener, host = '127.0.0.1') {
  const server = await startServer(t, handler, host, 0)
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return `http://${host === '::1' ? '[::1]' : host}:${address.port}`
}

async function publicNetwork() {
  assert.ok(existsSync('src/main/public-network.ts'), '公开来源仍然只能直连')
  return import('../src/main/public-network.ts')
}

test('系统代理只接受 Windows 选中的本机 HTTP 代理，遵守 DIRECT 和代理优先级', async () => {
  const { localProxy } = await publicNetwork()
  assert.deepEqual(localProxy('PROXY 127.0.0.1:7890; DIRECT'), { host: '127.0.0.1', port: 7890 })
  assert.deepEqual(localProxy('PROXY [::1]:65532'), { host: '::1', port: 65532 })
  assert.deepEqual(localProxy('PROXY localhost:3128'), { host: '127.0.0.1', port: 3128 })
  for (const proxy of [
    'DIRECT; PROXY 127.0.0.1:7890',
    'PROXY 192.168.1.2:80',
    'PROXY user@127.0.0.1:80',
    'PROXY other.org:443',
    'PROXY localhost:0',
    'PROXY localhost:65536',
    'SOCKS5 127.0.0.1:7890',
    'PROXY 127.0.0.1:80/path',
  ]) {
    assert.equal(localProxy(proxy), undefined)
  }
})

test('仅公开 HTTPS 连接超时或离线后重试一次，拒绝访问、取消、密钥和本机模型都不转发', async () => {
  const { createPublicRequest } = await publicNetwork()
  const { NetworkError } = await network()
  const url = 'https://news.example.org/feed'
  const paths: boolean[] = []
  let mode: 'fallback' | 'direct' | 'system' = 'fallback'
  let failure: 'offline' | 'timeout' | 'blocked' | 'invalid' | 'aborted' | 'tooLarge' | undefined
  const send = createPublicRequest(
    () => mode,
    async () => 'PROXY 127.0.0.1:7890',
    async (url, options) => {
      paths.push(Boolean(options?.proxy))
      if (failure) throw new NetworkError(failure)
      return { url, status: 403, headers: {}, bytes: Buffer.from(''), text: () => '' }
    },
  )
  assert.equal((await send(url)).status, 403)
  assert.deepEqual(paths.splice(0), [false])
  for (failure of ['timeout', 'offline', 'blocked', 'invalid', 'aborted', 'tooLarge'] as const) {
    await assert.rejects(send(url), { code: failure })
    assert.deepEqual(paths.splice(0), ['timeout', 'offline'].includes(failure) ? [false, true] : [false])
  }
  mode = 'direct'
  failure = 'offline'
  await assert.rejects(send(url))
  assert.deepEqual(paths.splice(0), [false])
  mode = 'system'
  failure = undefined
  await send(url)
  assert.deepEqual(paths.splice(0), [true])
  await send(url, { headers: { authorization: 'fixture' } })
  await send(url, { headers: { 'X-Subscription-Token': 'fixture' } })
  await send(url, { method: 'POST', body: '{}' })
  await send('http://127.0.0.1:11434/v1', { allowLoopback: true })
  await send('http://news.example.org/feed')
  assert.deepEqual(paths, [false, false, false, false, false])
})

test('回环代理只接收已校验的公网 IP 和端口，隧道不含查询、原文、凭据；DNS 拒绝仍生效', async t => {
  const { createPublicRequest } = await publicNetwork()
  const requests: string[] = []
  const proxy = await startServer(t, (_req, res) => res.writeHead(400).end(), '127.0.0.1', 0)
  const address = proxy.address()
  assert.ok(address && typeof address !== 'string')
  proxy.on('connect', (req, socket) => {
    requests.push(`${req.method} ${req.url}`)
    socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n')
  })
  mockLookup(t, async hostname => [
    { address: hostname === 'news.example.org.' ? '8.8.8.8' : '127.0.0.1', family: 4 },
  ])
  const lookups: string[] = []
  const send = createPublicRequest(
    () => 'system',
    async origin => {
      lookups.push(origin)
      return `PROXY 127.0.0.1:${address.port}`
    },
  )
  await assert.rejects(send('https://news.example.org:8443/rss?q=private-query'), { code: 'offline' })
  await assert.rejects(send('https://private.example.org/'), { code: 'blocked' })
  await assert.rejects(send('https://127.0.0.1/'), { code: 'blocked' })
  assert.deepEqual(requests, ['CONNECT 8.8.8.8:8443'])
  assert.deepEqual(lookups, ['https://news.example.org:8443'])
})

test('仅固定社区接口可用本机代理的按域名路由，拒绝内网 DNS，其他请求保持地址固定', async t => {
  const { createPublicRequest } = await publicNetwork()
  const connections: string[] = []
  const proxy = await startServer(t, (_req, res) => res.writeHead(400).end(), '127.0.0.1', 0)
  const address = proxy.address()
  assert.ok(address && typeof address !== 'string')
  proxy.on('connect', (req, socket) => {
    connections.push(req.url!)
    socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n')
  })
  let blocked = false
  mockLookup(t, async () => [{ address: blocked ? '127.0.0.1' : '8.8.8.8', family: 4 }])
  const send = createPublicRequest(
    () => 'system',
    async () => `PROXY 127.0.0.1:${address.port}`,
  )
  for (const url of [
    'https://publish.x.com/oembed?url=https%3A%2F%2Fx.com%2Ftest%2Fstatus%2F1',
    'https://www.v2ex.com/api/topics/hot.json',
    'https://publish.x.com.evil.org/oembed',
    'https://publish.x.com/untrusted',
    'https://publish.x.com:444/oembed',
  ]) {
    await assert.rejects(send(url), { code: 'offline' })
  }
  blocked = true
  await assert.rejects(send('https://publish.x.com/oembed'), { code: 'blocked' })
  assert.deepEqual(connections, [
    'publish.x.com:443',
    'www.v2ex.com:443',
    '8.8.8.8:443',
    '8.8.8.8:443',
    '8.8.8.8:444',
  ])
})

test('系统代理解析和 CONNECT 等待都可被超时或取消中止', async t => {
  const { createPublicRequest } = await publicNetwork()
  const hung = createPublicRequest(
    () => 'system',
    () => new Promise(() => {}),
  )
  await assert.rejects(hung('https://8.8.8.8/', { timeoutMs: 45 }), { code: 'timeout' })
  const controller = new AbortController()
  const proxy = await startServer(t, (_req, res) => res.writeHead(400).end(), '127.0.0.1', 0)
  const address = proxy.address()
  assert.ok(address && typeof address !== 'string')
  proxy.on('connect', (_req, socket) => {
    socket.on('end', () => socket.destroy())
    controller.abort()
  })
  const send = createPublicRequest(
    () => 'system',
    async () => `PROXY 127.0.0.1:${address.port}`,
  )
  await assert.rejects(send('https://8.8.8.8/', { signal: controller.signal, timeoutMs: 2000 }), {
    code: 'aborted',
  })
})

test('首跳 DIRECT 且跨站重定向后直连失败，只对失败目标走回环代理，不重复请求首跳', async t => {
  const { createPublicRequest } = await publicNetwork()
  const https = (await import('node:https')).default
  const routes: string[] = []
  const paths: string[] = []
  const tunnels: string[] = []
  const proxy = await startServer(t, (_req, res) => res.writeHead(400).end(), '127.0.0.1', 0)
  const address = proxy.address()
  assert.ok(address && typeof address !== 'string')
  proxy.on('connect', (req, socket) => {
    tunnels.push(`${req.method} ${req.url}`)
    socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n')
  })
  const local = new URL(
    await serve(t, (req, res) => {
      paths.push(req.url!)
      if (req.url === '/start') res.writeHead(302, { Location: 'https://1.1.1.1/feed' }).end()
      else res.destroy()
    }),
  )
  t.mock.method(https, 'request', ((
    options: http.RequestOptions,
    callback: (res: http.IncomingMessage) => void,
  ) =>
    http.request(
      { ...options, protocol: 'http:', hostname: local.hostname, port: local.port },
      callback,
    )) as typeof https.request)
  const send = createPublicRequest(
    () => 'fallback',
    async origin => {
      routes.push(origin)
      return origin === 'https://1.1.1.1' ? `PROXY 127.0.0.1:${address.port}` : 'DIRECT'
    },
  )
  await assert.rejects(send('https://8.8.8.8/start', { maxRedirects: 1 }), { code: 'offline' })
  assert.deepEqual(routes, ['https://1.1.1.1'])
  assert.deepEqual(paths, ['/start', '/feed'])
  assert.deepEqual(tunnels, ['CONNECT 1.1.1.1:443'])
})

test('流式更新下载按顺序写入，禁止重复将整个响应收集到内存，越界时终止', async t => {
  const { request } = await network()
  const bytes = Buffer.alloc(256 * 1024, 61)
  bytes[bytes.length - 1] = 128
  const url = await serve(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/octet-stream' })
    response.end(bytes)
  })
  const received: Uint8Array[] = []
  const reply = await request(url, {
    allowLoopback: true,
    maxBytes: bytes.length,
    onChunk: async data => {
      received.push(data)
    },
  })
  assert.equal(reply.status, 200)
  assert.equal(reply.bytes.length, 0)
  assert.equal(reply.text(), '')
  assert.deepEqual(Buffer.concat(received), bytes)
  let size = 0
  await assert.rejects(
    () =>
      request(url, {
        allowLoopback: true,
        maxBytes: 4095,
        onChunk: async data => {
          size += data.length
        },
      }),
    { code: 'tooLarge' },
  )
  assert.ok(size <= 4095)
})

test('仅接受严格的公开 HTTP(S) 地址，拒绝保留域名与非公网 IPv4/IPv6', async () => {
  const { publicUrl, NetworkError } = await network()
  for (const url of [
    'file:///etc/hosts',
    'ftp://example.com/',
    'https:example.com',
    'https:/example.com',
    'https:///example.com',
    ' http://example.com',
    'http://example.com/\nnext',
    'http://example.com/空 格',
    'https://example.com\\path',
    'https://@example.com',
    'https://fixture:fixture@example.com',
    'http://localhost.',
    'http://alias.localhost',
    'http://server',
    'http://router.home.arpa',
    'http://metadata.internal',
    'http://device.local',
    'http://example.invalid',
    'http://foo_bar.example.net',
    'http://0.0.0.0',
    'http://127.1',
    'http://0x7f000001',
    'http://10.0.0.1',
    'http://100.64.0.1',
    'http://169.254.169.254',
    'http://172.16.0.1',
    'http://192.0.0.8',
    'http://192.168.1.1',
    'http://192.0.2.1',
    'http://198.18.0.1',
    'http://224.0.0.1',
    'http://255.255.255.255',
    'http://[::]',
    'http://[::1]',
    'http://[::ffff:127.0.0.1]',
    'http://[fe80::1]',
    'http://[fc00::1]',
    'http://[ff02::1]',
    'http://[2001:db8::1]',
    'http://[3fff::1]',
    'http://[64:ff9b::a00:1]',
    'http://[2002:a00:1::1]',
  ]) {
    assert.throws(() => publicUrl(url), NetworkError, url)
  }
  assert.equal(publicUrl('HTTPS://ExAmPlE.COM.:443/feed').href, 'https://example.com/feed')
  assert.equal(publicUrl('https://例子.com/消息').hostname, 'xn--fsqu00a.com')
  assert.equal(publicUrl('https://8.8.8.8/').hostname, '8.8.8.8')
  assert.equal(publicUrl('https://[2606:4700::1111]/').hostname, '[2606:4700::1111]')
})

test('URL 去掉已知追踪字段，保留业务参数原始编码、顺序、重复键及 hash 路由', async () => {
  const { canonicalUrl } = await network()
  assert.equal(
    canonicalUrl('HTTPS://EXAMPLE.COM:443/a/../feed?id=1&UTM_Source=rss&id=2&ref=a%20b&%66bclid=x#/reader/5'),
    'https://example.com/feed?id=1&id=2&ref=a%20b#/reader/5',
  )
  assert.equal(canonicalUrl('https://example.com/?gclid=fixture'), 'https://example.com/')
  assert.throws(() => canonicalUrl('javascript:alert(0)'), { name: 'NetworkError' })
})

test('DNS 的任意非公网记录均拒绝；DNS 失败采用脱敏错误', async t => {
  const { verifyPublicUrl } = await network()
  mockLookup(t, async hostname => {
    if (hostname === 'failure.example.com.') throw new Error('不应显示的解析器详情')
    const second = hostname === 'mixed.example.com.' ? '::ffff:10.1.2.3' : '2606:4700::1111'
    return [
      { address: '8.8.8.8', family: 4 },
      { address: second, family: 6 },
    ]
  })

  assert.equal((await verifyPublicUrl('https://public.example.com')).hostname, 'public.example.com')
  await assert.rejects(verifyPublicUrl('https://mixed.example.com'), { code: 'blocked' })
  await assert.rejects(verifyPublicUrl('https://failure.example.com'), {
    name: 'NetworkError',
    code: 'offline',
    message: /^(?!.*解析器详情).+$/,
  })
})

for (const [dnsCode, expected] of [
  ['ENOTFOUND', 'invalid'],
  ['ENODATA', 'invalid'],
  ['EAI_AGAIN', 'offline'],
] as const) {
  test(`DNS ${dnsCode} 在校验和请求中归为 ${expected}，不泄露解析详情`, async t => {
    const { request, verifyPublicUrl } = await network()
    const url = 'https://stale.example.com/?fixture=private-query'
    const detail = '解析器私密信息'
    mockLookup(t, async hostname => {
      throw Object.assign(new Error(`${detail}: ${hostname}`), { code: dnsCode, hostname })
    })

    for (const operation of [verifyPublicUrl, request]) {
      await assert.rejects(operation(url), (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.equal(error.name, 'NetworkError')
        assert.equal((error as NodeJS.ErrnoException).code, expected)
        assert.doesNotMatch(error.message, /解析器私密信息|stale\.example\.com|private-query/)
        assert.equal(error.cause, undefined)
        assert.equal('hostname' in error, false)
        return true
      })
    }
  })
}

test('DNS 查询迟滞时可超时和主动取消', async t => {
  const { request } = await network()
  mockLookup(t, () => new Promise(() => {}))
  await assert.rejects(request('http://slow.example.com/', { timeoutMs: 40 }), { code: 'timeout' })
  const abort = new AbortController()
  const task = request('http://slow.example.com/', { signal: abort.signal })
  abort.abort(new Error('不应显示的取消原因'))
  await assert.rejects(task, { code: 'aborted', message: /^(?!.*取消原因).+$/ })
})

test('verifyPublicUrl 可取消正在等待的 DNS 查询，并且预先取消时不启动 DNS', async t => {
  const { verifyPublicUrl } = await network()
  const lookup = mockLookup(
    t,
    () =>
      new Promise(resolve => {
        setImmediate(() => resolve([{ address: '8.8.8.8', family: 4 }]))
      }),
  )
  const controller = new AbortController()
  const pending = verifyPublicUrl('https://public.example.com/', controller.signal)
  controller.abort(new Error('不应显示的取消原因'))
  await assert.rejects(pending, { name: 'NetworkError', code: 'aborted', message: /^(?!.*取消原因).+$/ })
  await assert.rejects(verifyPublicUrl('https://public.example.com/', controller.signal), { code: 'aborted' })
  assert.equal(lookup.mock.callCount(), 1)
})

test('连接使用已验证 DNS 地址，保留 HTTP 主机，不做第二次系统解析', async t => {
  const { request } = await network()
  const local = new URL(await serve(t, (req, res) => res.end(req.headers.host)))
  const fakeAddress = '8.8.8.8'
  const lookup = mockLookup(t, async () => [{ address: fakeAddress, family: 4 }])
  const realRequest = http.request
  t.mock.method(http, 'request', ((
    options: http.RequestOptions,
    callback: (res: http.IncomingMessage) => void,
  ) => {
    const pinnedLookup = options.lookup
    assert.ok(pinnedLookup)
    return realRequest(
      {
        ...options,
        port: local.port,
        lookup(hostname, settings, complete) {
          assert.equal(hostname, 'public.example.com')
          pinnedLookup(hostname, settings, (error, address, family) => {
            assert.ifError(error)
            if (settings.all) {
              assert.deepEqual(address, [{ address: fakeAddress, family: 4 }])
              complete(null, [{ address: '127.0.0.1', family: 4 }])
            } else {
              assert.equal(address, fakeAddress)
              assert.equal(family, 4)
              complete(null, '127.0.0.1', 4)
            }
          })
        },
      },
      callback,
    )
  }) as typeof http.request)
  const result = await request('http://public.example.com/')
  assert.match(result.text(), /^public\.example\.com(?::\d+)?$/)
  assert.equal(lookup.mock.callCount(), 1)
})

test('显式回环请求返回 HTTP 状态、响应头和条件请求结果', async t => {
  const { request } = await network()
  const base = await serve(t, (req, res) => {
    res.setHeader('ETag', '"fictional-v1"')
    if (req.headers['if-none-match'] === '"fictional-v1"') {
      res.writeHead(304, { 'Content-Encoding': 'gzip' }).end()
    } else {
      res.writeHead(429, { 'Retry-After': '12', 'Content-Type': 'text/plain; charset=UTF-8' }).end('稍后重试')
    }
  })
  await assert.rejects(request(base), { code: 'blocked' })
  const first = await request(base, { allowLoopback: true })
  assert.equal(first.status, 429)
  assert.equal(first.headers['retry-after'], '12')
  assert.equal(first.text(), '稍后重试')
  const cached = await request(base, { allowLoopback: true, headers: { 'If-None-Match': first.headers.etag } })
  assert.equal(cached.status, 304)
  assert.equal(cached.bytes.byteLength, 0)
  assert.equal(cached.text(), '')
  const head = await request(base, { allowLoopback: true, method: 'HEAD' })
  assert.equal(head.status, 429)
  assert.equal(head.bytes.byteLength, 0)
})

test('显式回环可使用 IPv6', async t => {
  const { request } = await network()
  const base = await serve(t, (_req, res) => res.end('IPv6'), '::1')
  assert.equal((await request(base, { allowLoopback: true })).text(), 'IPv6')
})

test('localhost 重定向不会在初始 IPv6 服务停止后切换至同端口的 IPv4 服务', async t => {
  const { request } = await network()
  const first = await startServer(
    t,
    (_req, res) => {
      res.writeHead(307, { Location: '/target' }).end()
      first.close()
    },
    '::1',
    0,
  )
  const address = first.address()
  assert.ok(address && typeof address !== 'string')
  let secondContacted = false
  await startServer(
    t,
    (_req, res) => {
      secondContacted = true
      res.end('另一个回环服务')
    },
    '127.0.0.1',
    address.port,
  )
  await assert.rejects(request(`http://localhost:${address.port}/`, { allowLoopback: true }), {
    code: 'offline',
  })
  assert.equal(secondContacted, false)
})

test('POST 同源 307 保留请求内容，回环重定向不能改变地址或端口', async t => {
  const { request } = await network()
  let contactedOther = false
  const other = await serve(t, (_req, res) => {
    contactedOther = true
    res.end()
  })
  const base = await serve(t, async (req, res) => {
    if (req.url === '/same') {
      res.writeHead(307, { Location: '/echo' }).end()
      return
    }
    if (req.url === '/different') {
      res.writeHead(302, { Location: other }).end()
      return
    }
    if (req.url === '/outside') {
      res.writeHead(302, { Location: 'https://public.example.com' }).end()
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    res.end(`${req.method}:${Buffer.concat(chunks).toString()}`)
  })
  const response = await request(`${base}/same`, { allowLoopback: true, method: 'POST', body: '数据' })
  assert.equal(response.url, `${base}/echo`)
  assert.equal(response.text(), 'POST:数据')
  await assert.rejects(request(`${base}/different`, { allowLoopback: true }), { code: 'redirect' })
  await assert.rejects(request(`${base}/outside`, { allowLoopback: true }), { code: 'redirect' })
  assert.equal(contactedOther, false)
})

test('公开重定向逐跳校验 DNS，跨源不转发自定义头且拒绝 POST', async t => {
  const { request } = await network()
  mockLookup(t, async host => [
    {
      address: host === 'private.example.com.' ? '192.168.1.1' : '8.8.8.8',
      family: 4,
    },
  ])
  const received: http.IncomingHttpHeaders[] = []
  const local = new URL(
    await serve(t, (req, res) => {
      if (req.url === '/cross') res.writeHead(302, { Location: 'http://second.example.com/target' }).end()
      else if (req.url === '/private')
        res.writeHead(302, { Location: 'http://private.example.com/target' }).end()
      else {
        received.push(req.headers)
        res.end('当前内容')
      }
    }),
  )
  const realRequest = http.request
  t.mock.method(http, 'request', ((
    options: http.RequestOptions,
    callback: (res: http.IncomingMessage) => void,
  ) =>
    realRequest({ ...options, hostname: local.hostname, port: local.port }, callback)) as typeof http.request)
  const headers = {
    Authorization: 'Bearer fixture',
    Cookie: 'fixture=1',
    'X-API-Key': 'fixture',
    'X-Other': 'fixture',
  }
  const response = await request('http://first.example.com/cross', { headers })
  assert.equal(response.url, 'http://second.example.com/target')
  for (const name of Object.keys(headers)) assert.equal(received[0]?.[name.toLowerCase()], undefined)
  await assert.rejects(request('http://first.example.com/cross', { method: 'POST', body: 'fixture' }), {
    code: 'redirect',
  })
  await assert.rejects(request('http://first.example.com/private'), { code: 'blocked' })
  assert.equal(received.length, 1)
})

test('拒绝 HTTPS 降级并限制重定向次数', async t => {
  const { request } = await network()
  const https = (await import('node:https')).default
  const local = new URL(
    await serve(t, (_req, res) => res.writeHead(302, { Location: 'http://8.8.8.8/' }).end()),
  )
  const realRequest = http.request
  t.mock.method(https, 'request', ((
    options: http.RequestOptions,
    callback: (res: http.IncomingMessage) => void,
  ) =>
    realRequest(
      { ...options, protocol: 'http:', hostname: local.hostname, port: local.port },
      callback,
    )) as typeof https.request)
  await assert.rejects(request('https://8.8.8.8/'), { code: 'redirect' })
  const loop = await serve(t, (_req, res) => res.writeHead(302, { Location: '/again' }).end())
  await assert.rejects(request(loop, { allowLoopback: true, maxRedirects: 1 }), { code: 'redirect' })
})

test('redirectAllowed 按域名和路径检查每一跳，拒绝后不解析 DNS 或发送请求', async t => {
  const { request } = await network()
  const locations = new Map([
    ['/start-domain', '/search?fixture=domain'],
    ['/start-path', '/search?fixture=path'],
    ['/search?fixture=domain', 'http://other.example.com/search'],
    ['/search?fixture=path', '/other'],
  ])
  const resolved: string[] = []
  mockLookup(t, async hostname => {
    resolved.push(hostname)
    return [{ address: '8.8.8.8', family: 4 }]
  })
  const requested: string[] = []
  const local = new URL(
    await serve(t, (req, res) => {
      const path = req.url ?? ''
      requested.push(path)
      const location = locations.get(path)
      if (location) res.writeHead(302, { Location: location })
      res.end()
    }),
  )
  const realRequest = http.request
  t.mock.method(http, 'request', ((
    options: http.RequestOptions,
    callback: (res: http.IncomingMessage) => void,
  ) =>
    realRequest({ ...options, hostname: local.hostname, port: local.port }, callback)) as typeof http.request)

  for (const [kind, rejected] of [
    ['domain', 'http://other.example.com/search'],
    ['path', 'http://public.example.com/other'],
  ]) {
    const checked: string[] = []
    await assert.rejects(
      request(`http://public.example.com/start-${kind}`, {
        redirectAllowed: (url: URL) => {
          checked.push(url.href)
          return url.hostname === 'public.example.com' && url.pathname === '/search'
        },
      }),
      { name: 'NetworkError', code: 'redirect' },
    )
    assert.deepEqual(checked, [`http://public.example.com/search?fixture=${kind}`, rejected])
  }
  assert.deepEqual(requested, [
    '/start-domain',
    '/search?fixture=domain',
    '/start-path',
    '/search?fixture=path',
  ])
  assert.deepEqual(resolved, Array(4).fill('public.example.com.'))
})

test('redirectAllowed 修改收到的 URL 不会改变最终请求；规则异常时拒绝跟随', async t => {
  const { request } = await network()
  const base = await serve(t, (req, res) => {
    if (req.url === '/start') res.writeHead(302, { Location: '/target' }).end()
    else res.end(req.url)
  })
  const result = await request(`${base}/start`, {
    allowLoopback: true,
    redirectAllowed: (url: URL) => {
      url.pathname = '/changed'
      return true
    },
  })
  assert.equal(result.text(), '/target')
  await assert.rejects(
    request(`${base}/start`, {
      allowLoopback: true,
      redirectAllowed: () => {
        throw new Error('不应显示的规则详情')
      },
    }),
    { code: 'redirect', message: /^(?!.*规则详情).+$/ },
  )
})

test('解码压缩和常见字符集，按解压后的字节数限制响应', async t => {
  const { request } = await network()
  const base = await serve(t, (req, res) => {
    if (req.url === '/gzip') {
      res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Type': 'text/plain; charset="gb2312"' })
      res.end(gzipSync(Buffer.from([0xd6, 0xd0, 0xce, 0xc4])))
    } else if (req.url === '/large') {
      res.writeHead(200, { 'Content-Encoding': 'br' }).end(brotliCompressSync('x'.repeat(10_000)))
    } else {
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('x'.repeat(1024))
    }
  })
  const result = await request(`${base}/gzip`, { allowLoopback: true, maxBytes: 4 })
  assert.deepEqual([...result.bytes], [0xd6, 0xd0, 0xce, 0xc4])
  assert.equal(result.text(), '中文')
  await assert.rejects(request(`${base}/large`, { allowLoopback: true, maxBytes: 512 }), { code: 'tooLarge' })
  await assert.rejects(request(base, { allowLoopback: true, maxBytes: 512 }), { code: 'tooLarge' })
})

test('损坏的 Brotli 响应归为格式错误', async t => {
  const { request } = await network()
  const base = await serve(t, (_req, res) => res.writeHead(200, { 'Content-Encoding': 'br' }).end('not-brotli'))
  await assert.rejects(request(base, { allowLoopback: true }), { name: 'NetworkError', code: 'invalid' })
})

test('拒绝不安全请求头和错误选项，内部错误不包含上游数据', async t => {
  const { request } = await network()
  const base = await serve(t, (_req, res) =>
    res.writeHead(200, { 'Content-Encoding': 'gzip' }).end('不是 gzip'),
  )
  await assert.rejects(request(base, { allowLoopback: true, headers: { Host: 'fixture.example.com' } }), {
    code: 'invalid',
  })
  await assert.rejects(request(base, { allowLoopback: true, headers: { 'X-Token': 'fixture\r\nTest: 1' } }), {
    code: 'invalid',
  })
  await assert.rejects(request(base, { allowLoopback: true, timeoutMs: 0 }), { code: 'invalid' })
  await assert.rejects(request(base, { allowLoopback: true }), { name: 'NetworkError', code: 'invalid' })
})

test('等待响应及持续传输均受总超时约束，取消时连接会关闭', async t => {
  const { request } = await network()
  let onClosed!: () => void
  const closed = new Promise<void>(resolve => {
    onClosed = resolve
  })
  const controller = new AbortController()
  const base = await serve(t, (req, res) => {
    if (req.url === '/headers') return
    const interval = setInterval(() => res.write('x'), 10)
    res.on('close', () => {
      clearInterval(interval)
      if (req.url === '/abort') onClosed()
    })
    res.write('x')
    if (req.url === '/abort') setImmediate(() => controller.abort())
  })
  await assert.rejects(request(`${base}/headers`, { allowLoopback: true, timeoutMs: 70 }), { code: 'timeout' })
  await assert.rejects(request(base, { allowLoopback: true, timeoutMs: 70 }), { code: 'timeout' })
  await assert.rejects(request(`${base}/abort`, { allowLoopback: true, signal: controller.signal }), {
    code: 'aborted',
  })
  await closed
})
