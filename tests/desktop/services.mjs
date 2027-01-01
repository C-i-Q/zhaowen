import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// Run only in a fresh, isolated desktop profile, with the 模型服务 page open.
export async function checkServices(win) {
  const initial = await win.evaluate(async () => {
    const { prefs, keys } = await window.zhaowen.state()
    return {
      autoRefresh: prefs.autoRefresh,
      ai: prefs.ai.enabled,
      fast: prefs.fast.enabled,
      search: prefs.search.enabled,
      keys,
    }
  })
  assert.deepEqual(
    initial,
    {
      autoRefresh: false,
      ai: false,
      fast: false,
      search: false,
      keys: { ai: 'missing', fast: 'missing', search: 'missing' },
    },
    '服务设置验收需要关闭自动刷新并使用无密钥的隔离配置',
  )

  const settings = win.getByRole('dialog', { name: '阅读偏好' })
  const main = settings.getByRole('region', { name: '主要模型' })
  const model = main.getByLabel('模型 ID', { exact: true })
  const address = main.getByLabel('服务地址（Base URL）', { exact: true })

  assert.equal(await model.inputValue(), 'ecnu-plus')
  assert.equal(await address.inputValue(), 'https://chat.ecnu.edu.cn/open/api/v1')
  assert.equal(await main.getByLabel('启用主要模型').isChecked(), false)
  await main.getByText('未保存密钥', { exact: true }).waitFor()
  await settings.getByText(/订阅描述、主题规则/).waitFor()
  await main.getByText(/测试只发送固定测试提示/).waitFor()

  await main.getByLabel('本机回环服务').check()
  await address.fill('http://127.0.0.1:11434/v1')
  await model.fill('zhaowen-isolated-test')
  await main.getByRole('button', { name: '保存主要模型' }).click()
  await main.getByText('已保存主要模型', { exact: true }).waitFor()
  const configured = await win.evaluate(async () => {
    const {
      prefs: { ai },
      keys,
    } = await window.zhaowen.state()
    return { ai, keyStatus: keys.ai }
  })
  assert.deepEqual(configured.ai, {
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'zhaowen-isolated-test',
    local: true,
    enabled: false,
  })
  assert.equal(configured.keyStatus, 'missing')

  const fakeKey = `desktop-settings-fixture-${randomUUID()}`
  const keyInput = main.getByLabel('主要模型 API 密钥', { exact: true })
  await keyInput.fill(fakeKey)
  await main.getByRole('button', { name: '保存主要模型' }).click()
  await main.getByText('已保存主要模型', { exact: true }).waitFor()
  const publicState = await win.evaluate(() => window.zhaowen.state())
  assert.equal(publicState.keys.ai, publicState.secure ? 'encrypted' : 'memory')
  assert.equal(JSON.stringify(publicState).includes(fakeKey), false)
  assert.equal(await keyInput.inputValue(), '')
  await main.getByRole('button', { name: '清除密钥并停用' }).click()
  await main.getByText('已清除主要模型密钥并停用服务', { exact: true }).waitFor()
  assert.equal(await win.evaluate(async () => (await window.zhaowen.state()).keys.ai), 'missing')

  await settings.getByLabel('为初筛单独配置模型').check()
  const fast = settings.getByRole('region', { name: '初筛模型' })
  const saveAllocation = settings.getByRole('button', { name: '保存任务分配与预算' })
  assert.equal(await saveAllocation.isDisabled(), true)
  // The primary model stays disabled; enabling this loopback draft sends no request.
  await fast.getByLabel('本机回环服务').check()
  await fast.getByLabel('服务地址（Base URL）', { exact: true }).fill('http://127.0.0.1:11434/v1')
  await fast.getByLabel('模型 ID', { exact: true }).fill('zhaowen-isolated-screen-test')
  await fast.getByLabel('启用初筛模型').check()
  await fast.getByRole('button', { name: '保存初筛模型' }).click()
  await fast.getByText('已保存初筛模型', { exact: true }).waitFor()
  const limit = settings.getByLabel('每轮深度解读上限')
  await limit.fill('0')
  await saveAllocation.click()
  await settings.getByText('已保存任务分配与预算', { exact: true }).waitFor()
  assert.equal(
    await win.evaluate(async () => {
      const { prefs } = await window.zhaowen.state()
      return prefs.split && prefs.analyzeLimit === 0
    }),
    true,
  )

  const searchName = /^(搜索设置|搜索服务|主动搜索)$/
  await settings
    .getByRole('button', { name: searchName })
    .or(settings.getByRole('tab', { name: searchName }))
    .first()
    .click()
  const engine = settings.getByRole('combobox', { name: '搜索引擎', exact: true })
  const days = settings.getByLabel('搜索时间范围', { exact: true })
  const endpoint = settings.getByLabel('自建 HTTPS 地址', { exact: true })
  const save = settings.getByRole('button', { name: '保存搜索设置' })

  assert.equal(await engine.inputValue(), 'bing')
  assert.equal(await days.inputValue(), '7')
  await settings.getByText(/索引时间.*发布时间/).waitFor()
  await settings.getByText(/检索词、站点限制/).waitFor()
  await settings.getByText(/测试只发送固定检索词/).waitFor()
  await engine.selectOption('brave')
  await settings.getByText(/Brave.*可能付费/).waitFor()
  await settings.getByLabel('搜索 API 密钥', { exact: true }).waitFor()
  await engine.selectOption('tavily')
  await settings.getByText(/Tavily.*可能付费/).waitFor()

  await engine.selectOption('searxng')
  await endpoint.fill('https://search.example.org')
  await days.fill('365')
  await save.click()
  await settings.getByText('已保存搜索设置', { exact: true }).waitFor()
  assert.deepEqual(await win.evaluate(async () => (await window.zhaowen.state()).prefs.search), {
    engine: 'searxng',
    endpoint: 'https://search.example.org',
    enabled: false,
    days: 365,
  })
  await engine.selectOption('bing')
  await endpoint.waitFor({ state: 'hidden' })
  await days.fill('1')
  await save.click()
  await settings.getByText('已保存搜索设置', { exact: true }).waitFor()
  assert.deepEqual(await win.evaluate(async () => (await window.zhaowen.state()).prefs.search), {
    engine: 'bing',
    endpoint: '',
    enabled: false,
    days: 1,
  })
}
