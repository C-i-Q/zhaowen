import type { Origin } from './types.ts'

/** Some feeds report the site's language even for translated or bilingual entries. */
export function isForeign(origin: Pick<Origin, 'title' | 'excerpt' | 'language'>) {
  const lang = origin.language?.toLowerCase().split(/[-_]/)[0]
  const text = (origin.title + ' ' + origin.excerpt.slice(0, 350)).normalize('NFKC')
  if (/[\u3041-\u30ff\uac00-\ud7af]/u.test(text)) return true
  const cjk = text.match(/\p{Script=Han}/gu)?.length ?? 0
  const letters = text.match(/\p{L}/gu)?.length ?? 0
  if (!letters) return false
  if (cjk >= 4 && cjk / letters > 0.28) return false
  if (cjk === 0) return true
  if (lang === 'zh' || lang === '中文' || lang === 'chinese') return false
  return cjk / letters < 0.25 || lang === 'ja' || lang === 'ko'
}
