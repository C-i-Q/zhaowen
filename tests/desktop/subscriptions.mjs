import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// The caller opens 阅读偏好 → 关注领域 in an isolated profile with network services off.
export async function checkSubscriptions(win) {
  const initial = await win.evaluate(() => window.zhaowen.state())
  assert.equal(initial.prefs.ai.enabled, false, '主题验收使用本地解析')
  assert.equal(initial.prefs.fast.enabled, false, '主题验收不调用云端初筛')
  assert.equal(initial.prefs.search.enabled, false, '来源验收不启动搜索服务')

  const name = '桌面验收主题'
  const revisedName = '桌面验收主题（已编辑）'
  const topicNamed = topicName =>
    win.getByRole('article').filter({
      has: win.getByRole('heading', { name: topicName, exact: true }),
    })

  await win.getByRole('button', { name: '新增主题', exact: true }).click()
  await win.getByLabel('想关注什么', { exact: true }).fill('关注固态电池；排除广告；每两小时更新')
  await win.getByRole('button', { name: '解析需求', exact: true }).click()
  await win.getByText('本地解析', { exact: true }).waitFor()
  assert.equal(await win.getByLabel('重点实体与关键词').inputValue(), '固态电池')
  assert.equal(await win.getByLabel('更新间隔（分钟）').inputValue(), '120')
  await win.getByLabel('主题名称').fill(name)
  await win.getByRole('button', { name: '保存主题', exact: true }).click()

  const topic = topicNamed(name)
  await topic.waitFor()
  await topic.getByRole('button', { name: '编辑', exact: true }).click()
  assert.equal(await win.getByLabel('排除词').inputValue(), '广告')
  await win.getByLabel('主题名称').fill(revisedName)
  await win.getByLabel('排除词').fill('广告、传闻')
  await win.getByRole('button', { name: '保存主题', exact: true }).click()

  const revised = topicNamed(revisedName)
  await revised.waitFor()
  const stored = await win.evaluate(async topicName => {
    return (await window.zhaowen.state()).topics.find(entry => entry.name === topicName)
  }, revisedName)
  assert.deepEqual(stored.exclude, ['广告', '传闻'])

  await revised.getByRole('button', { name: '暂停', exact: true }).click()
  await revised.getByText('已暂停', { exact: true }).waitFor()
  assert.equal(
    await win.evaluate(
      async id => (await window.zhaowen.state()).topics.find(entry => entry.id === id)?.enabled,
      stored.id,
    ),
    false,
  )
  await revised.getByRole('button', { name: '恢复', exact: true }).click()
  await revised.getByText('已启用', { exact: true }).waitFor()
  assert.equal(
    await win.evaluate(
      async id => (await window.zhaowen.state()).topics.find(entry => entry.id === id)?.enabled,
      stored.id,
    ),
    true,
  )

  await revised.getByRole('button', { name: '删除', exact: true }).click()
  await revised.getByText(/关联的主动搜索也会移除/).waitFor()
  await revised.getByRole('button', { name: '取消删除', exact: true }).click()
  await revised.getByRole('button', { name: '删除', exact: true }).click()
  await revised.getByRole('button', { name: '确认删除', exact: true }).click()
  await revised.waitFor({ state: 'detached' })
  assert.equal(
    await win.evaluate(
      async id => (await window.zhaowen.state()).topics.some(entry => entry.id === id),
      stored.id,
    ),
    false,
  )

  await win.getByRole('button', { name: '查看来源与限制', exact: true }).click()
  await win.getByRole('heading', { name: '来源管理', exact: true }).waitFor()
  for (const name of ['X', 'Reddit', 'B站', '知乎', '微博', '小红书', '公众号']) {
    const platform = win.getByRole('listitem').filter({ has: win.getByText(name, { exact: true }) })
    await platform.getByText(/公开索引页面/).waitFor()
  }
  const officialAccounts = win.getByRole('listitem').filter({ has: win.getByText('公众号', { exact: true }) })
  await officialAccounts.getByRole('button', { name: '按站点搜索', exact: true }).click()
  assert.equal(
    await win.getByRole('combobox', { name: '搜索范围', exact: true }).inputValue(),
    'mp.weixin.qq.com',
  )
  await win.getByRole('button', { name: '配置搜索服务', exact: true }).waitFor()
  assert.equal(await win.getByRole('button', { name: '添加主动搜索', exact: true }).isEnabled(), false)
}

if (import.meta.main) {
  assert.ok(
    existsSync(new URL('../../src/renderer/Subscriptions.tsx', import.meta.url)),
    '主题与来源面板尚未实现',
  )
  assert.equal(typeof checkSubscriptions, 'function')
  const { build } = await import('esbuild')
  const { metafile } = await build({
    absWorkingDir: fileURLToPath(new URL('../../', import.meta.url)),
    entryPoints: ['src/renderer/Subscriptions.tsx'],
    outdir: 'out',
    bundle: true,
    format: 'esm',
    metafile: true,
    write: false,
  })
  const outputs = Object.entries(metafile.outputs)
  assert.deepEqual(outputs.find(([path]) => path.endsWith('/Subscriptions.js'))?.[1].exports.toSorted(), [
    'SourcesPanel',
    'TopicsPanel',
  ])
  assert.ok(
    outputs.some(([path, output]) => path.endsWith('.css') && output.bytes > 0),
    '两个面板的样式应随组件打包',
  )
  console.log('桌面订阅验收入口和面板构建检查通过（未启动窗口）')
}
