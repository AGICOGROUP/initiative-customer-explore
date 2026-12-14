export function repeatedNames(titles: string[]): string[] {
  const counts = new Map<string, number>()
  for (const rawTitle of titles) {
    const headline = rawTitle.split(" - ")[0]?.replace(/[«»"“”]/g, "").trim() || ""
    const words = headline.split(/\s+/).filter(Boolean)
    const seen = new Set<string>()
    for (let size = 2; size <= 5; size += 1) {
      for (let index = 0; index + size <= words.length; index += 1) {
        const last = words[index + size - 1].replace(/[.,:;!?)]$/g, "")
        const gramWords = words.slice(index, index + size - 1).concat(last)
        const gram = gramWords.join(" ").trim()
        if (gram.length < 6 || gram.length > 48) continue
        if (!/^[\p{Lu}0-9]/u.test(gram)) continue
        if (/^(les|des|une|dans|pour|avec|après|apres|cette|selon)\b/i.test(gram)) continue
        seen.add(gram)
      }
    }
    for (const gram of seen) counts.set(gram, (counts.get(gram) || 0) + 1)
  }

  const ranked = [...counts.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)

  const picked: string[] = []
  for (const [name] of ranked) {
    if (picked.some((existing) => existing.includes(name) || name.includes(existing))) continue
    picked.push(name)
    if (picked.length >= 6) break
  }
  return picked
}

export function splitHeadline(title: string): { title: string; publisher: string } {
  const parts = title.split(" - ")
  if (parts.length < 2) return { title: title.trim(), publisher: "" }
  const publisher = parts.pop()?.trim() || ""
  return { title: parts.join(" - ").trim(), publisher }
}

export function decodeXml(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim()
}

export function parseRssItems(xml: string): { title: string; date: string; link: string }[] {
  return xml
    .split(/<item\b/i)
    .slice(1)
    .map((block) => {
      const pick = (tag: string) => {
        const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"))
        return match ? decodeXml(match[1]) : ""
      }
      return { title: pick("title"), date: pick("pubDate"), link: pick("link") }
    })
    .filter((item) => item.title && !/google\s*(news|actualités|actualites)/i.test(item.title))
}

const SHANGHAI = "Asia/Shanghai"

export function formatNewsDate(raw: string): string {
  if (!raw) return ""
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return ""
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: SHANGHAI,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date)
}

export function withinRecentYears(raw: string, years = 4, now = new Date()): boolean {
  if (!raw) return true
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return true
  const cutoff = new Date(now)
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years)
  return date >= cutoff
}
