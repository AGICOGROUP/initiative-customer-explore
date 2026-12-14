import type { Company, Development } from "./types"

type PortraitCompany = Pick<Company, "country" | "industry" | "address" | "sites" | "notes" | "developments">

const factLabel = /^(企业画像|主营业务|主营|主要业务|主要产品|成立时间|产能|经营状态|运营状态|运营方|全球水泥与混凝土追踪)\s*[:：]\s*/
const missing = /^(?:[-—]+|待核实|未核实|未找到|暂无(?:资料|公开资料)?|不详|N\/?A)[。.]?$/i
const significant = /扩建|投产|停产|复产|关停|并购|收购|技改|(?:expan[ds]|commission|acqui[rs]|merger|shutdown|reopen|invest|upgrade|production|moderniz|modernis|acquisiti|investisse|mise en service|fermeture|expans[aã]o|aquisiç[aã]o)/i

function known(value: string): string {
  const text = value.replace(/\s+/g, " ").trim()
  return missing.test(text) ? "" : text
}

function compact(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max - 1).trimEnd() + "…"
}

export function companyOverview(company: PortraitCompany): string {
  const facts: string[] = []
  const location = known(company.address) || company.sites.map(known).find(Boolean)
  if (known(company.industry)) facts.push("行业 " + known(company.industry))
  if (location) facts.push("地点 " + compact(location, 65))
  else if (known(company.country)) facts.push("所在国家 " + known(company.country))

  const details = company.notes.flatMap(note => {
    const match = factLabel.exec(note)
    if (!match) return []
    const value = known(note.slice(match[0].length)).replace(/[。；;]+$/, "")
    if (!value) return []
    return [match[1] === "企业画像" ? value : match[1] + " " + value]
  })
  return [...facts, ...[...new Set(details)].slice(0, 2).map(value => compact(value, 90))].join("；")
}

export function recentDevelopments<T extends Pick<Development, "date" | "title">>(items: T[], now = new Date()): T[] {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(now)
  const cutoffYear = Number(today.slice(0, 4)) - 4
  const cutoff = cutoffYear + today.slice(4)
  const candidates = items.flatMap(item => {
    const date = item.date.trim()
    const title = known(item.title)
    if (!title || !/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(date)) return []
    const firstDay = (date + "-01-01").slice(0, 10)
    const parsed = new Date(firstDay + "T00:00:00Z")
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== firstDay) return []
    // A year or month is kept when any part of it overlaps the reporting window.
    if (firstDay > today || cutoff.slice(0, date.length) > date) return []
    return [{ item: { ...item, date, title }, key: title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ""), priority: Number(significant.test(title)) }]
  })
  candidates.sort((a, b) => b.item.date.localeCompare(a.item.date))
  const unique = new Map<string, (typeof candidates)[number]>()
  for (const candidate of candidates) {
    if (candidate.key && !unique.has(candidate.key)) unique.set(candidate.key, candidate)
  }
  return [...unique.values()]
    .sort((a, b) => b.priority - a.priority).slice(0, 3).map(({ item }) => item)
    .sort((a, b) => b.date.localeCompare(a.date))
}

export function companyPortrait(company: PortraitCompany, now = new Date()): string {
  const events = recentDevelopments(company.developments, now)
  return [
    companyOverview(company),
    events.length ? "近四年关键动态" : "近四年暂无已记录的关键动态。",
    ...events.map(item => item.date + " " + compact(item.title, 105)),
  ].filter(Boolean).join("\n")
}
