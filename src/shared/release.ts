export type UpdateState = {
  status:
    | 'unconfigured'
    | 'idle'
    | 'checking'
    | 'current'
    | 'available'
    | 'downloading'
    | 'verifying'
    | 'installing'
    | 'error'
  current: string
  repository: string
  locked: boolean
  automatic: boolean
  message: string
  checkedAt?: number
  latest?: string
  notes?: string
  size?: number
  percent?: number
  canInstall: boolean
}
export function repositoryName(value: string) {
  const input = value
    .trim()
    .replace(/^https:\/\/github\.com\//i, '')
    .replace(/\/$/, '')
    .replace(/\.git$/i, '')
  if (
    !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?\/[A-Za-z0-9_.-]{1,100}$/.test(input) ||
    /\/\.{1,2}$/.test(input)
  ) {
    throw new Error('请填写 GitHub 公开仓库，格式为“用户名/仓库名”。')
  }
  return input
}
export function stableVersion(value: string): string {
  const match = /^v?((?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5}))$/.exec(value)
  if (!match) throw new Error('需要三段数字的正式版本。')
  return match[1]
}
export function newer(version: string, current: string) {
  const a = stableVersion(version).split('.').map(Number),
    b = stableVersion(current).split('.').map(Number)
  const part = a.findIndex((v, i) => v !== b[i])
  return part >= 0 && a[part] > b[part]
}
