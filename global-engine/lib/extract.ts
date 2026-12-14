import * as cheerio from "cheerio"
import type { Contact } from "./types"

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const BAD_EMAIL_HOST = /(example\.com|sentry\.io|wixpress\.com|schema\.org|cloudflare\.com|gstatic\.com|googleapis\.com|w3\.org|png|jpe?g|gif|webp|svg)$/i

const ROLE_PATTERNS: { title: string; re: RegExp }[] = [
  { title: "董事长", re: /董事长(?:\s*[:：|]\s*|\s+)([\u4e00-\u9fff]{2,4})/g },
  { title: "总经理", re: /总经理(?:\s*[:：|]\s*|\s+)([\u4e00-\u9fff]{2,4})/g },
  { title: "销售总监", re: /销售总监(?:\s*[:：|]\s*|\s+)([\u4e00-\u9fff]{2,4})/g },
  { title: "总裁", re: /总裁(?:\s*[:：|]\s*|\s+)([\u4e00-\u9fff]{2,4})/g },
  { title: "PDG", re: /(?:PDG|Président-directeur général|President-directeur general)\s*[:：|,\-–—]?\s*([A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,24}(?:\s+[A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,24}){1,3})/giu },
  { title: "Directeur général", re: /Direct(?:eur|rice)\s+général(?:e)?\s*[:：|,\-–—]?\s*([A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,24}(?:\s+[A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,24}){1,3})/giu },
  { title: "CEO", re: /(?:Chief Executive Officer|CEO)\s*[:：|,\-–—]?\s*([A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,24}(?:\s+[A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,24}){1,3})/giu },
  { title: "Managing Director", re: /(?:Managing Director|General Manager)\s*[:：|,\-–—]?\s*([A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,24}(?:\s+[A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,24}){1,3})/giu },
  { title: "Directeur commercial", re: /(?:Direct(?:eur|rice)\s+commercial(?:e)?|Responsable\s+commercial(?:e)?|Sales Director|Commercial Director)\s*[:：|,\-–—]?\s*([A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,24}(?:\s+[A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,24}){1,3})/giu },
]

const NAME_THEN_ROLE =
  /([A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,24}(?:\s+[A-ZÀ-ÖØ-Þ][\p{L}'’-]{1,24}){1,3})\s*[,，|\-–—]\s*(PDG|CEO|Directeur général|Directrice générale|Managing Director|General Manager|Directeur commercial|Directrice commerciale|Sales Director)/giu

const BAD_NAME =
  /\b(contact|email|phone|accueil|home|read|click|menu|page|société|societe|company|group|groupe|maroc|morocco|ciment|cement|nous|notre|the|and|des|du)\b/i

export type PageFacts = {
  emails: string[]
  phones: string[]
  addresses: string[]
  contacts: Contact[]
}

function cleanEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase().replace(/^mailto:/, "")
  if (!email.includes("@")) return null
  const host = email.split("@")[1] || ""
  if (BAD_EMAIL_HOST.test(host) || BAD_EMAIL_HOST.test(email)) return null
  if (host.split(".").length < 2) return null
  return email
}

function cleanPhone(raw: string): string | null {
  let trimmed = raw.replace(/^tel:/i, "").trim()
  try {
    trimmed = decodeURIComponent(trimmed)
  } catch {
    // Keep the original text when the link is not valid percent-encoding.
  }
  trimmed = trimmed.replace(/\s*(?:à|a|to|ext\.?)\s*\d{1,5}\s*$/i, "").replace(/\s+/g, " ").trim()
  if (/[A-Za-z\u00C0-\u024F\u4e00-\u9fff]/.test(trimmed)) return null
  const digits = trimmed.replace(/\D/g, "")
  if (digits.length < 8 || digits.length > 15) return null
  if (/^(19|20)\d{2}$/.test(digits)) return null
  return trimmed
}

function pushUnique(list: string[], value: string | null) {
  if (!value) return
  const key = value.toLowerCase()
  if (list.some((item) => item.toLowerCase() === key)) return
  list.push(value)
}

function walkJsonLd(node: unknown, facts: PageFacts, pageUrl: string) {
  if (!node || typeof node !== "object") return
  if (Array.isArray(node)) {
    for (const item of node) walkJsonLd(item, facts, pageUrl)
    return
  }
  const record = node as Record<string, unknown>
  const type = Array.isArray(record["@type"]) ? record["@type"].join(" ") : String(record["@type"] || "")
  if (/Person/i.test(type) && typeof record.name === "string") {
    facts.contacts.push({
      name: record.name.trim(),
      title: typeof record.jobTitle === "string" ? record.jobTitle.trim() : "",
      phone: typeof record.telephone === "string" ? cleanPhone(record.telephone) || "" : "",
      email: typeof record.email === "string" ? cleanEmail(record.email) || "" : "",
      source: pageUrl,
    })
  }
  if (typeof record.email === "string") pushUnique(facts.emails, cleanEmail(record.email))
  if (typeof record.telephone === "string") pushUnique(facts.phones, cleanPhone(record.telephone))
  if (Array.isArray(record.telephone)) {
    for (const phone of record.telephone) {
      if (typeof phone === "string") pushUnique(facts.phones, cleanPhone(phone))
    }
  }
  const address = record.address
  if (address && typeof address === "object" && !Array.isArray(address)) {
    const postal = address as Record<string, unknown>
    const parts = [postal.streetAddress, postal.postalCode, postal.addressLocality, postal.addressRegion, postal.addressCountry]
      .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    if (parts.length >= 2) pushUnique(facts.addresses, parts.join(", "))
  } else if (typeof address === "string" && address.trim().length > 8) {
    pushUnique(facts.addresses, address.trim())
  }
  for (const value of Object.values(record)) {
    if (value && typeof value === "object") walkJsonLd(value, facts, pageUrl)
  }
}

export function acceptableName(name: string): boolean {
  const trimmed = name.replace(/\s+/g, " ").trim()
  if (trimmed.length < 2 || trimmed.length > 48) return false
  if (/^(?:of|at|with|for|from|de la|formerly|is|was)\b|\b(?:is|was|has|leads|joined|previously|as|at|since|director|chief|officer|manager|responsable|senior|head|executive)\b/i.test(trimmed)) return false
  if (BAD_NAME.test(trimmed)) return false
  if (/^\d+$/.test(trimmed)) return false
  return true
}

export function extractPageFacts(html: string, pageUrl: string): PageFacts {
  const $ = cheerio.load(html)
  const facts: PageFacts = { emails: [], phones: [], addresses: [], contacts: [] }

  $("script[type='application/ld+json']").each((_, element) => {
    const raw = $(element).text()
    try {
      walkJsonLd(JSON.parse(raw), facts, pageUrl)
    } catch {
      // Ignore broken structured data blocks.
    }
  })

  $("a[href]").each((_, element) => {
    const href = $(element).attr("href") || ""
    if (href.toLowerCase().startsWith("mailto:")) pushUnique(facts.emails, cleanEmail(href.slice(7).split("?")[0]))
    if (href.toLowerCase().startsWith("tel:")) pushUnique(facts.phones, cleanPhone(decodeURIComponent(href.slice(4))))
  })

  const mailText = $("body").text()
  for (const match of mailText.match(EMAIL_RE) || []) pushUnique(facts.emails, cleanEmail(match))

  $("br").replaceWith("\n")
  $("p, li, tr, h1, h2, h3, address").append("\n")
  const text = $("body").text().replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n")

  const labeledPhone =
    /(?:tél(?:éphone)?|telephone|phone|mobile|gsm|fax|hotline|电话|傳真|传真)\s*[:：]?\s*(\+?\d[\d\s().-]{6,}\d)/gi
  for (const match of text.matchAll(labeledPhone)) pushUnique(facts.phones, cleanPhone(match[1]))
  for (const match of text.matchAll(/\+\d{1,3}(?:[\s().-]*\d){7,14}/g)) pushUnique(facts.phones, cleanPhone(match[0]))

  const labeledAddress =
    /(?:^|[^\p{L}])(?:adresse(?!\s+[eé]l?ectronique)(?!\s+e-?mail)|address(?!\s+e-?mail)|siège social|siege social|地址)\s*[:：]\s*([^\n]{8,140})/giu
  for (const match of text.matchAll(labeledAddress)) pushUnique(facts.addresses, match[1].trim())
  const flatAddress = text.replace(/\s+/g, " ")
  const street = /((?:\d{1,5}\s*,\s*)?(?:boulevard|bd\.?|rue|avenue|av\.?|route)\s+\S.{8,160})/gi
  for (const match of flatAddress.matchAll(street)) {
    const line = trimAddress(match[1])
    if (/\d/.test(line)) pushUnique(facts.addresses, line)
  }

  for (const line of text.split("\n")) {
    for (const role of ROLE_PATTERNS) for (const match of line.matchAll(role.re)) {
      const name = match[1]?.trim()
      if (!name || !acceptableName(name) || /[兼首席执行董事经理总裁总监职务]/.test(name)) continue
      facts.contacts.push({ name, title: role.title, phone: "", email: "", source: pageUrl })
    }
    for (const match of line.matchAll(NAME_THEN_ROLE)) {
      const name = match[1]?.trim()
      const title = match[2]?.trim() || ""
      if (!name || !acceptableName(name)) continue
      facts.contacts.push({ name, title, phone: "", email: "", source: pageUrl })
    }
  }

  facts.contacts = dedupeContacts(facts.contacts).slice(0, 5)
  facts.emails = facts.emails.slice(0, 8)
  facts.phones = preferPhones(facts.phones).slice(0, 6)
  facts.addresses = facts.addresses.filter(usableAddress).slice(0, 3)
  return facts
}

const ADDRESS_STOP = new Set([
  "vous",
  "aucun",
  "aucune",
  "pour",
  "les",
  "nos",
  "the",
  "this",
  "our",
  "tous",
  "toute",
  "contact",
  "email",
  "e-mail",
])

function trimAddress(raw: string): string {
  const words = raw.replace(/\s+/g, " ").trim().split(" ")
  const kept: string[] = []
  for (const word of words) {
    const bare = word.toLowerCase().replace(/[.,;:]+$/g, "")
    if (kept.length >= 4 && ADDRESS_STOP.has(bare)) break
    if (/[.!?]/.test(word) && kept.length >= 3) {
      kept.push(word.replace(/[.!?].*$/, ""))
      break
    }
    kept.push(word)
  }
  return kept.join(" ").replace(/[.,;:]+$/g, "").trim()
}

export function usableAddress(value: string): boolean {
  const trimmed = value.replace(/\s+/g, " ").trim()
  if (trimmed.length < 8 || trimmed.length > 180) return false
  if (trimmed.includes("@") || /https?:\/\//i.test(trimmed)) return false
  if (/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(trimmed)) return false
  return true
}

function preferPhones(phones: string[]): string[] {
  const ranked = new Map<string, string>()
  for (const phone of phones) {
    const key = phone.replace(/\D/g, "")
    const current = ranked.get(key)
    if (!current || (phone.includes(" ") && !current.includes(" "))) ranked.set(key, phone)
  }
  return [...ranked.values()]
}

export function dedupeContacts(contacts: Contact[]): Contact[] {
  const map = new Map<string, Contact>()
  for (const contact of contacts) {
    const key = contact.name.trim().toLowerCase()
    if (!key || !acceptableName(contact.name)) continue
    const prev = map.get(key)
    if (!prev) {
      map.set(key, { ...contact })
      continue
    }
    map.set(key, {
      name: prev.name,
      title: prev.title || contact.title,
      phone: prev.phone || contact.phone,
      email: prev.email || contact.email,
      source: prev.source || contact.source,
    })
  }
  return [...map.values()]
}

const INTERESTING = /contact|nous-contacter|contactez|about|a-propos|propos|mention|legal|impressum|equipe|équipe|management|gouvernance|leadership|team|imprint|kontakt|联系/i

export function interestingLinks(html: string, pageUrl: string): string[] {
  let base: URL
  try {
    base = new URL(pageUrl)
  } catch {
    return []
  }
  const $ = cheerio.load(html)
  const found: string[] = []
  const seen = new Set<string>()
  $("a[href]").each((_, element) => {
    const href = $(element).attr("href") || ""
    const label = `${href} ${$(element).text()}`
    if (!INTERESTING.test(label)) return
    let next: URL
    try {
      next = new URL(href, base)
    } catch {
      return
    }
    if (next.protocol !== "http:" && next.protocol !== "https:") return
    if (next.hostname.replace(/^www\./, "") !== base.hostname.replace(/^www\./, "")) return
    if (/\.(pdf|jpg|jpeg|png|zip|webp|svg)$/i.test(next.pathname)) return
    next.hash = ""
    const key = next.toString()
    if (seen.has(key) || key === pageUrl) return
    seen.add(key)
    found.push(key)
  })
  return found.slice(0, 3)
}
