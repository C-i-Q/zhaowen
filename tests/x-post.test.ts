import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'

const status = 'https://x.com/sample_user/status/1234567890123456789'
const twitterStatus = 'https://twitter.com/sample_user/status/1234567890123456789'

async function xPost() {
  assert.ok(existsSync('src/main/x-post.ts'), '缺少 X 公开嵌入解析模块')
  return import('../src/main/x-post.ts')
}

const embed = {
  url: twitterStatus,
  author_name: '示例作者 🐦',
  author_url: 'https://twitter.com/sample_user',
  html: `<blockquote class="twitter-tweet"><p lang="en" dir="ltr">Hello &amp; <a href="https://t.co/test">world</a><br>Second &#x1F44B;</p> &mdash; Name (@sample_user) <a href="${twitterStatus}?ref_src=twsrc%5Etfw">January 2, 2027</a></blockquote>\n<script async src="https://platform.twitter.com/widgets.js" charset="utf-8"></script>`,
  type: 'rich',
  version: '1.0',
  provider_name: 'Twitter',
  provider_url: 'https://twitter.com',
  cache_age: '3153600000',
  width: 550,
  height: null,
}

test('X 与旧 Twitter 域名的公开原帖链接统一去掉查询和片段', async () => {
  const { xStatus } = await xPost()
  for (const url of [
    status,
    twitterStatus,
    'https://www.x.com/sample_user/status/1234567890123456789?s=20#post',
    'https://www.twitter.com/sample_user/status/1234567890123456789?s=20',
  ]) {
    assert.equal(xStatus(url), status, url)
  }
})

test('X 原帖校验拒绝伪域名、带凭据的 URL 和非原帖路径', async () => {
  const { xStatus } = await xPost()
  for (const url of [
    'http://x.com/sample_user/status/1',
    'https://x.com.evil.org/sample_user/status/1',
    'https://mobile.twitter.com/sample_user/status/1',
    'https://x.com./sample_user/status/1',
    'https://x.com:8443/sample_user/status/1',
    'https://user:password@x.com/sample_user/status/1',
    'https://@x.com/sample_user/status/1',
    'https://x.com/sample_user/status/1?%61ccess_token=secret',
    'https://x.com/sample_user/status/1#state?api-key=secret',
    'https://x.com/sample_user/status/1/photo/1',
    'https://x.com/sample_user/status/1/',
    'https://x.com/sample_user/status/NaN',
    'https://x.com/sample-user/status/1',
    'https://x.com/sample_user/status/%31',
    'https://x.com/not-a-post/../sample_user/status/1',
  ]) {
    assert.equal(xStatus(url), undefined, url)
  }
})

test('官方嵌入只提取第一段正文和作者，不把链接地址、署名行或脚本当正文', async () => {
  const { parseXPost } = await xPost()
  assert.deepEqual(parseXPost(JSON.stringify(embed), status), {
    author: '示例作者 🐦',
    text: 'Hello & world Second 👋',
  })
  assert.deepEqual(parseXPost(JSON.stringify(embed), status.replace('sample_user', 'Sample_User')), {
    author: '示例作者 🐦',
    text: 'Hello & world Second 👋',
  })
})

test('正文清除不可见节点并保留可见原文，不读取后续段落', async () => {
  const { parseXPost } = await xPost()
  const html = `<blockquote class="other twitter-tweet"><p>甲 <script>script</script><style>style</style>
    <iframe>iframe</iframe><span hidden>hidden</span><span aria-hidden="true">aria</span>
    <span style="color:red; display:none !important">none</span><span style="visibility: hidden">invisible</span>
    <template>template</template><b>乙</b>&lt;符号&gt;</p><p>丙</p></blockquote>`
  assert.equal(parseXPost(JSON.stringify({ ...embed, html }), status).text, '甲 乙<符号>')
})

test('解析拒绝错帖、错误格式和无正文，且所有失败使用同一固定错误', async () => {
  const { parseXPost } = await xPost()
  const privateInput = 'never-print-this-value'
  const invalid = [
    `${privateInput} invalid JSON`,
    'null',
    JSON.stringify({ ...embed, url: twitterStatus.replace(/\d$/, '0') }),
    JSON.stringify({ ...embed, url: twitterStatus.replace('sample_user', 'someone_else') }),
    JSON.stringify({ ...embed, url: `${twitterStatus}?token=${privateInput}` }),
    JSON.stringify({ ...embed, author_name: null }),
    JSON.stringify({ ...embed, html: `<p>${privateInput}</p>` }),
    JSON.stringify({
      ...embed,
      html: `<blockquote class="not-twitter-tweet"><p>${privateInput}</p></blockquote>`,
    }),
    JSON.stringify({
      ...embed,
      html: `<blockquote class="twitter-tweet" hidden><p>${privateInput}</p></blockquote>`,
    }),
    JSON.stringify({
      ...embed,
      html: `<blockquote class="twitter-tweet"><p hidden>${privateInput}</p></blockquote>`,
    }),
    JSON.stringify({ ...embed, html: '<blockquote class="twitter-tweet"><p> &nbsp; </p></blockquote>' }),
  ]
  const error = { name: 'Error', message: '无法读取 X 的公开嵌入帖文。' }
  for (const input of invalid) assert.throws(() => parseXPost(input, status), error)
  assert.throws(
    () => parseXPost(JSON.stringify(embed), 'https://example.org/post?token=' + privateInput),
    error,
  )
})

test('作者和正文分别限制为 80 和 1500，截断不留下半个 emoji', async () => {
  const { parseXPost } = await xPost()
  const author_name = '人'.repeat(79) + '🐦作者'
  const html = `<blockquote class="twitter-tweet"><p>${'文'.repeat(1499)}👋尾巴</p></blockquote>`
  assert.deepEqual(parseXPost(JSON.stringify({ ...embed, author_name, html }), status), {
    author: '人'.repeat(79),
    text: '文'.repeat(1499),
  })
})
