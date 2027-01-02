// Windows-only manual measurement. Run on an unpacked application, with no
// other desktop acceptance jobs running, for a repeatable short sample.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cpus } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { batchFixture } from './batch-refresh.mjs'

const run = promisify(execFile)
const processors = cpus().length
const sample = async app => {
  const pids = await app.evaluate(({ app }) =>
    app
      .getAppMetrics()
      .map(({ pid, creationTime }) => [pid, creationTime])
      .sort((a, b) => a[0] - b[0]),
  )
  assert.ok(pids.length && pids.every(([id]) => Number.isSafeInteger(id) && id > 0))
  const query = pids.map(([pid]) => `IDProcess=${pid}`).join(' OR ')
  const { stdout } = await run(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter '${query}' | Select-Object IDProcess,WorkingSetPrivate,PercentProcessorTime,Timestamp_Sys100NS | ConvertTo-Json -Compress`,
    ],
    { windowsHide: true, timeout: 12000 },
  )
  const rows = [JSON.parse(stdout)].flat()
  assert.deepEqual(
    rows.map(r => r.IDProcess).sort((a, b) => a - b),
    pids.map(([pid]) => pid),
  )
  return {
    pids,
    time: rows[0].Timestamp_Sys100NS / 1e7,
    cpu: rows.reduce((n, r) => n + r.PercentProcessorTime, 0) / 1e7,
    memoryMiB: rows.reduce((n, r) => n + r.WorkingSetPrivate, 0) / 1048576,
  }
}

async function profile(app, label, work) {
  const first = await sample(app)
  const points = [first]
  let done = false
  const job = work().finally(() => {
    done = true
  })
  do {
    await delay(1000)
    const point = await sample(app)
    assert.deepEqual(point.pids, first.pids, '本段进程发生切换，应重测')
    points.push(point)
  } while (!done)
  await job
  const last = points.at(-1)
  const seconds = last.time - first.time
  const cpu = (100 * (last.cpu - first.cpu)) / seconds / processors
  assert.ok(seconds > 0 && cpu >= 0 && cpu <= 100 && points.every(p => p.memoryMiB > 0))
  console.log(
    label,
    JSON.stringify({
      processes: first.pids.length,
      seconds: +seconds.toFixed(2),
      cpuPercent: +cpu.toFixed(3),
      privateMiB: points.map(p => +p.memoryMiB.toFixed(1)),
    }),
  )
}

assert.equal(process.platform, 'win32')
assert.ok(process.argv[2], '请指定待测的朝闻.exe')
await batchFixture(resolve(process.argv[2]), 1100, async ({ app, win, translate, startupMs }) => {
  console.log('启动至可见报道毫秒', Math.round(startupMs), '逻辑处理器', processors)
  await win.getByRole('button', { name: '阅读简报', exact: true }).waitFor()
  await profile(app, '首页静置', () => delay(12000))
  await profile(app, '模拟批译', translate)
  const hidden = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.close()
    return !window.isDestroyed() && !window.isVisible()
  })
  assert.ok(hidden, '托盘采样需要确认原生窗口已隐藏且进程仍在')
  await profile(app, '托盘静置', () => delay(14000))
})
