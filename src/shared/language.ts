import type { Origin } from './types.ts'

export function inferLanguage(text: string) {
  if (/[\u3040-\u30ff]/.test(text)) return 'ja'
  if (/\p{Script=Han}/u.test(text)) {
    // A Chinese name in an English sentence is not enough to mark the piece as Chinese.
    const words = text.match(/[a-z]+/gi) ?? []
    if (words.length >= 5 && (text.match(/\p{Script=Han}/gu)?.length ?? 0) * 4 < words.join('').length)
      return 'en'
    return 'zh'
  }
  if (/[a-z]{3}/i.test(text)) return 'en'
}

/** Some feeds report the site's language even for translated or bilingual entries. */
export function isForeign(origin: Pick<Origin, 'title' | 'excerpt' | 'language'>) {
  const lang = origin.language?.toLowerCase().split(/[-_]/)[0]
  const text = (origin.title + ' ' + origin.excerpt.slice(0, 350)).normalize('NFKC')
  if (/[\u3041-\u30ff\uac00-\ud7af]/u.test(text)) return true
  if ((lang === 'zh' || lang === '中文' || lang === 'chinese') && /\p{Script=Han}/u.test(text)) return false
  const cjk = text.match(/\p{Script=Han}/gu)?.length ?? 0
  const letters = text.match(/\p{L}/gu)?.length ?? 0
  if (!letters) return false
  if (cjk >= 4 && cjk / letters > 0.28) return false
  if (cjk === 0) return true
  return cjk / letters < 0.25 || lang === 'ja' || lang === 'ko'
}
