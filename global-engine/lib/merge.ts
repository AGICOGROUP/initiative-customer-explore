import type { IndustryProfile } from "../data/industries"
import type { CountryHit } from "./gazetteer"
import type { Company, Contact, Development, SourceRef } from "./types"

export type Draft = {
  name: string
  address: string
  website: string
  phones: string[]
  emails: string[]
  contacts: Contact[]
  developments: Development[]
  sources: SourceRef[]
  sites: string[]
  notes: string[]
  entity?: { kind:"company" | "plant"; id?:string; locality?:string }
}

const LEGAL =
  /\b(s\.?\s?a\.?|sarl|s\.?\s?a\.?\s?r\.?\s?l\.?|ltd|llc|inc|gmbh|plc|ag|bv|nv|spa|co|company|groupe|group|holding)\b/gi

const STRUCTURAL = new Set([
  "usine",
  "usines",
  "plant",
  "plants",
  "factory",
  "works",
  "quarry",
  "carriere",
  "the",
  "and",
  "des",
  "du",
  "de",
  "la",
  "le",
  "les",
  "of",
  "for",
  "sa",
  "sas",
  "sarl",
  "ltd",
  "llc",
  "inc",
  "gmbh",
  "plc",
  "co",
])

export function normalizeName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(LEGAL, " ")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function tokens(name: string): string[] {
  return normalizeName(name)
    .split(" ")
    .filter((token) => token.length >= 4 && !STRUCTURAL.has(token))
}

function operatorCore(name: string, placeStop: Set<string>, countryStop: Set<string>): string {
  const withoutPlace = name.replace(/（[^）]*）/g, " ").replace(/\([^)]*\)/g, " ")
  const parts = normalizeName(withoutPlace)
    .split(" ")
    .filter((token) => token.length >= 4 && !STRUCTURAL.has(token) && !placeStop.has(token) && !countryStop.has(token))
  if (!parts.some((token) => token.length >= 6)) return ""
  return parts.join(" ")
}

function compactCore(core: string): string {
  return core.replace(/\s+/g, "")
}

function anchorToken(core: string): string {
  return core.split(" ").find((token) => token.length >= 6) || ""
}

function withoutPlace(name: string): string {
  return normalizeName(name.replace(/（[^）]*）/g, " ").replace(/\([^)]*\)/g, " "))
}

function softName(name: string): string {
  return withoutPlace(name)
    .split(" ")
    .filter((token) => !["de", "du", "des", "la", "le", "les", "of", "the", "and"].includes(token))
    .map((token) => (token.length > 4 ? token.replace(/s$/, "") : token))
    .join(" ")
}

function sameOperator(a: string, b: string): boolean {
  if (!a || !b) return false
  if (a === b || compactCore(a) === compactCore(b)) return true
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a]
  if (longer.startsWith(`${shorter} `) || compactCore(longer).startsWith(compactCore(shorter))) return true
  const left = anchorToken(a)
  const right = anchorToken(b)
  return left.length >= 6 && left === right
}

function placeKey(draft: Draft): string {
  const marker = /（([^）]+)）|\(([^)]+)\)/.exec(draft.name)
  const fromName = normalizeName(marker?.[1] || marker?.[2] || "")
  if (fromName) return fromName
  return ""
}

function plantId(draft: Draft): string {
  const note = draft.notes.find((item) => item.startsWith("厂区编号："))
  return note ? note.slice("厂区编号：".length) : ""
}

export const SITE_LIMIT = 40

function companyKey(name: string, placeStop: Set<string>): string {
  if (!name.trim() || isGeneric(name, placeStop)) return ""
  const bare = withoutPlace(name)
  if (!bare || bare.length < 5 || isPlaceLabel(bare, placeStop)) return ""
  return bare
}

function sameCompanyName(a: string, b: string): boolean {
  if (!a || !b) return false
  if (a === b) return true
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a]
  const parts = shorter.split(" ")
  const distinctive = parts.length >= 2 || parts.some((token) => token.length >= 10)
  if (!distinctive) return false
  return longer.startsWith(`${shorter} `)
}

function namedKey(draft: Draft, placeStop: Set<string>): string {
  const note = draft.notes.find((item) => item.startsWith("运营方："))
  const fromNote = note ? companyKey(note.slice("运营方：".length), placeStop) : ""
  return fromNote || companyKey(draft.name, placeStop)
}

function placeText(name: string): string {
  const marker = /（([^）]+)）|\(([^)]+)\)/.exec(name)
  return (marker?.[1] || marker?.[2] || "").trim()
}

function locatedAddress(draft: Draft): string {
  return draft.address.trim() || placeText(draft.name)
}

function samePlace(a: string, b: string): boolean {
  const left = normalizeName(a)
  const right = normalizeName(b)
  if (!left || !right) return false
  if (left === right) return true
  const [shorter, longer] = left.length <= right.length ? [left, right] : [right, left]
  if (shorter.length < 4) return false
  return longer.startsWith(`${shorter} `)
}

function addPlace(primary: string, extras: string[], incoming: string): string {
  const next = incoming.trim()
  if (!next) return primary
  if (!primary) return next
  if (samePlace(primary, next)) return next.length > primary.length ? next : primary
  const index = extras.findIndex((item) => samePlace(item, next))
  if (index >= 0) {
    if (next.length > extras[index].length) extras[index] = next
    return primary
  }
  extras.push(next)
  return primary
}

function sameLead(a: Draft, b: Draft, placeStop: Set<string>, countryStop: Set<string>): boolean {
  if (a.entity?.id && b.entity?.id && a.entity.id.split(":")[0] === b.entity.id.split(":")[0])
    return a.entity.id === b.entity.id
  if (a.entity?.locality && b.entity?.locality && normalizeName(a.entity.locality) !== normalizeName(b.entity.locality)) return false
  if (a.entity?.kind === "company" && b.entity?.kind === "company") {
    const left = withoutPlace(a.name), right = withoutPlace(b.name)
    return Boolean(left && left === right)
  }
  if (sameCompanyName(namedKey(a, placeStop), namedKey(b, placeStop))) return true
  const idA = plantId(a)
  const idB = plantId(b)
  if (idA && idB && idA !== idB) return false
  const placeA = placeKey(a)
  const placeB = placeKey(b)
  if (placeA && placeB && placeA !== placeB) return false
  const left = normalizeName(a.name)
  const right = normalizeName(b.name)
  if (left && right && left === right) {
    const bothPlaces = isPlaceLabel(a.name, placeStop) && isPlaceLabel(b.name, placeStop)
    if (bothPlaces && a.address && b.address && a.address !== b.address) return false
    return true
  }
  if ((placeA && !placeB) || (!placeA && placeB)) return false
  const bareA = withoutPlace(a.name)
  const bareB = withoutPlace(b.name)
  if (bareA && bareB && bareA === bareB && bareA.length >= 5) return true
  const softA = softName(a.name)
  const softB = softName(b.name)
  if (softA && softB && softA === softB && softA.length >= 8 && softA.split(" ").some((token) => token.length >= 5)) return true
  return sameOperator(operatorCore(a.name, placeStop, countryStop), operatorCore(b.name, placeStop, countryStop))
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const trimmed = value.trim()
    const key = trimmed.toLowerCase()
    if (!trimmed || seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

function locality(address: string): string {
  const parts = address
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .filter((part) => !/^(avenue|rue|route|boulevard|bd|street|chemin|طريق)/i.test(part))
    .filter((part) => !/cimenterie|usine de ciment|cement plant|水泥厂/i.test(part))
  return parts[0] || ""
}

function isPlaceLabel(name: string, weak: Set<string>): boolean {
  if (/^(usine|usines|cimenterie|plant|factory|works|quarry|carriere|carrière|水泥厂|工厂)/i.test(name.trim())) return true
  return tokens(name).filter((token) => !weak.has(token)).length === 0
}

function isGeneric(name: string, weak: Set<string>): boolean {
  return isPlaceLabel(name, weak)
}

function hasPlaceMarker(name: string): boolean {
  return /（[^）]+）|\([^)]+\)/.test(name)
}

function noisyName(name: string): boolean {
  return /cimenterie|cement plant|usine|水泥厂/i.test(name)
}

function preferName(current: string, incoming: string, weak: Set<string>): string {
  if (!current) return incoming
  if (!incoming) return current
  const currentGeneric = isGeneric(current, weak)
  const incomingGeneric = isGeneric(incoming, weak)
  if (currentGeneric && !incomingGeneric) return incoming
  if (!currentGeneric && incomingGeneric) return current
  if (hasPlaceMarker(current) && !hasPlaceMarker(incoming)) return incoming
  if (!hasPlaceMarker(current) && hasPlaceMarker(incoming)) return current
  if (noisyName(current) && !noisyName(incoming)) return incoming
  if (!noisyName(current) && noisyName(incoming)) return current
  const currentSoft = softName(current)
  const incomingSoft = softName(incoming)
  if (currentSoft.length >= 8 && incomingSoft.startsWith(`${currentSoft} `)) return current
  if (incomingSoft.length >= 8 && currentSoft.startsWith(`${incomingSoft} `)) return incoming
  return incoming.length > current.length ? incoming : current
}

export function scoreCompany(company: Pick<Company, "name" | "address" | "website" | "phones" | "emails" | "contacts" | "developments">): number {
  let score = 0
  if (company.name) score += 10
  if (company.address) score += 15
  if (company.website) score += 15
  if (company.phones.length) score += 15
  if (company.emails.length) score += 15
  if (company.contacts.length) score += 15
  if (company.developments.length) score += 15
  return score
}

export function mergeDrafts(
  drafts: Draft[],
  industry: IndustryProfile,
  country: CountryHit,
  limit: number,
): Company[] {
  const words = (values: string[]) =>
    new Set(
      values
        .map((item) => normalizeName(item))
        .flatMap((item) => item.split(" "))
        .filter((item) => item.length >= 3),
    )
  const placeStop = words(industry.generic)
  const countryStop = words([country.en, country.fr, country.zh, country.es, ...country.aliases, ...country.demonyms])

  const ordered = drafts.filter(draft=>draft.entity?.kind !== "plant")
    .sort((a, b) => Number(Boolean(b.website)) - Number(Boolean(a.website)) || b.name.length - a.name.length)
  const clusters: Draft[][] = []
  for (const draft of ordered) {
    if (!draft.name.trim()) continue
    const compatible = clusters.filter(group => group.some(member=>sameLead(member,draft,placeStop,countryStop)) &&
      group.every(member=>!(draft.entity?.id && member.entity?.id && draft.entity.id.split(":")[0] === member.entity.id.split(":")[0] &&
        draft.entity.id !== member.entity.id) && !(draft.entity?.locality && member.entity?.locality &&
        normalizeName(draft.entity.locality) !== normalizeName(member.entity.locality))))
    if (compatible.length === 1) compatible[0].push(draft)
    else clusters.push([draft])
  }

  const companies: Company[] = []
  const usedIds = new Set<string>()
  for (const cluster of clusters) {
    let name = ""
    let address = ""
    let website = ""
    const phones: string[] = []
    const emails: string[] = []
    const contacts: Contact[] = []
    const developments: Development[] = []
    const sources: SourceRef[] = []
    const sites: string[] = []
    const notes: string[] = []
    for (const draft of cluster) {
      name = preferName(name, draft.name, placeStop)
      address = addPlace(address, sites, locatedAddress(draft))
      for (const site of draft.sites) address = addPlace(address, sites, site)
      if (!website && draft.website) website = draft.website
      phones.push(...draft.phones)
      emails.push(...draft.emails)
      contacts.push(...draft.contacts)
      developments.push(...draft.developments)
      sources.push(...draft.sources)
      notes.push(...draft.notes)
    }
    if (!cluster.some(draft=>draft.entity?.kind === "company") && isGeneric(name, placeStop)) {
      const place = locality(address)
      name = place ? `${industry.shortZh}（${place}）` : name
      notes.push("地图上的厂区或场所，公开来源没有给出运营公司名称")
    }
    const otherSites = uniqueStrings(sites).filter((site) => site !== address && !samePlace(site, address)).slice(0, SITE_LIMIT)
    const slug = normalizeName(name).replace(/\s+/g, "-").slice(0, 60) || "company"
    let id = `${country.iso2.toLowerCase()}-${slug}`
    let sequence = 2
    while (usedIds.has(id)) {
      id = `${country.iso2.toLowerCase()}-${slug}-${sequence}`
      sequence += 1
    }
    usedIds.add(id)
    const company: Company = {
      id,
      name,
      country: country.zh,
      countryCode: country.iso2,
      industry: industry.label,
      address,
      sites: otherSites,
      website,
      phones: uniqueStrings(phones).slice(0, 6),
      emails: uniqueStrings(emails).slice(0, 6),
      contacts: dedupeContacts(contacts).slice(0, 5),
      developments: dedupeDevelopments(developments).slice(0, 6),
      sources: dedupeSources(sources).slice(0, 8),
      notes: uniqueStrings(notes).slice(0, 4),
      completeness: 0,
    }
    if (otherSites.length > 0) {
      company.notes = [`另有 ${otherSites.length} 处厂址`, ...company.notes]
    }
    company.notes = uniqueStrings(company.notes).slice(0, 4)
    company.completeness = scoreCompany(company)
    companies.push(company)
  }

  return companies
    .sort((a, b) => Number(barePlant(a.name)) - Number(barePlant(b.name)) || b.completeness - a.completeness || a.name.localeCompare(b.name, "zh"))
    .slice(0, limit)
}

function barePlant(name: string): boolean {
  return /^(水泥厂|工厂|cimenterie|cement plant|usine)(（|\s|$)/i.test(name.trim())
}

function dedupeContacts(contacts: Contact[]): Contact[] {
  const map = new Map<string, Contact>()
  for (const contact of contacts) {
    const key = contact.name.trim().toLowerCase()
    if (!key) continue
    const prev = map.get(key)
    if (!prev) map.set(key, { ...contact })
    else {
      map.set(key, {
        name: prev.name,
        title: prev.title || contact.title,
        phone: prev.phone || contact.phone,
        email: prev.email || contact.email,
        source: prev.source || contact.source,
      })
    }
  }
  return [...map.values()]
}

function dedupeDevelopments(items: Development[]): Development[] {
  const seen = new Set<string>()
  const out: Development[] = []
  for (const item of items) {
    const key = item.title.trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

function dedupeSources(items: SourceRef[]): SourceRef[] {
  const seen = new Set<string>()
  const out: SourceRef[] = []
  for (const item of items) {
    const key = item.url || item.label
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

export function safeCell(value: string): string {
  if (/^[=+\-@]/.test(value)) return `'${value}`
  return value
}
