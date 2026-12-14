import { isArticleUrl } from "./mining/news"

export function isSourceDocument(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false
  const path = url.pathname.toLowerCase()
  if (/\.(pdf|docx?|xlsx?|pptx?|csv|txt)$/i.test(path)) return true
  if ((raw.match(/#/g) || []).length > 1) return true
  if (/(^|\.)(?:usgs\.gov|gem\.wiki|morningstar\.com)$/i.test(url.hostname)) return true
  return false
}

export function officialWebsite(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || isSourceDocument(trimmed) || isArticleUrl(trimmed)) return ""
  return trimmed
}

export function sourceHost(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, "")
  } catch {
    return ""
  }
}
