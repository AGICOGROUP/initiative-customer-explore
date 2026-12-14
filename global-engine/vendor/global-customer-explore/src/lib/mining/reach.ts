import { extractPageFacts } from "../extract"
import { dedupeContacts } from "../extract"
import { scoreCompany } from "../merge"
import type { Company, Contact } from "../types"
import { clipQuery, deepseekSearch } from "./deepseek"
import { contactFromLinkedIn } from "./linkedin"
import { needsContactFill } from "../contacts"
import { publicHttpUrl } from "../http"
import { operatorName } from "./enrich"

const SWITCH = /总机|转接|前台|接待|switchboard|reception|pabx|pbx|central|standard|main line|主号|电话总机/i
const GENERIC_EMAIL = /^(info|contact|contato|sales|comercial|hello|office|reception|atendimento|sac|vendas)@/i

export { needsContactFill }

export function annotatePhone(phone: string, text: string): string {
  const digits = phone.replace(/\D/g, "")
  if (digits.length < 8) return phone
  const pattern = new RegExp(digits.split("").join("\\D{0,3}"))
  const match = text.match(pattern)
  if (!match || match.index === undefined) return phone
  const start = Math.max(0, match.index - 48)
  const window = text.slice(start, match.index + match[0].length + 24)
  if (!SWITCH.test(window)) return phone
  return phone.startsWith("总机转接") ? phone : `总机转接 ${phone}`
}

export function annotateEmail(email: string): string {
  const clean = email.trim().toLowerCase()
  if (!GENERIC_EMAIL.test(clean)) return clean
  return clean.startsWith("公共邮箱") ? clean : `公共邮箱 ${clean}`
}

export async function fillContacts(input: Company): Promise<Company> {
  const company: Company = structuredClone(input)
  if (!needsContactFill(company)) return company
  const operator = operatorName(company.name).replace(/["“”]/g, "").slice(0, 70)
  const site = (() => {
    const url = publicHttpUrl(company.website)
    if (!url) return ""
    try {
      const host = new URL(url).hostname.replace(/^www\./, "")
      if (!host) return ""
      return clipQuery(`site:${host} contact email phone`)
    } catch {
      return ""
    }
  })()
  const queries = [
    `"${operator}" email phone contact`,
    `"${operator}" director sales email`,
    `site:linkedin.com/in "${operator}"`,
    `"${operator}" telephone switchboard`,
    `"${operator}" directeur giám đốc gerente`,
    `"${operator}" tender annual report contact`,
    site,
  ].filter(Boolean)
  const packets: string[] = []
  const people: Contact[] = []
  for (const query of queries) {
    const hits = await deepseekSearch(clipQuery(query), 8, true)
    for (const hit of hits || []) {
      packets.push([hit.title, hit.snippet, hit.summary, hit.content].filter(Boolean).join("\n"))
      const person = contactFromLinkedIn(hit)
      if (person) people.push(person)
    }
  }
  const packet = packets.join("\n")
  if (!packet.trim()) {
    company.notes = ["补齐联系人：公开网页里没有找到可联系的方式", ...company.notes].slice(0, 4)
    return company
  }
  const facts = extractPageFacts(packet, "https://api.deepseek.com")
  const phones = facts.phones.map((phone) => annotatePhone(phone, packet))
  const emails = facts.emails.map((email) => annotateEmail(email))
  const named = dedupeContacts([...people, ...company.contacts, ...facts.contacts]).slice(0, 5)
  const reachable = named.filter((contact) => contact.phone || contact.email)
  const phone = phones[0] || ""
  const email = emails[0] || ""
  let chosen: Contact | null = reachable[0] || named[0] || null
  if (!chosen && (phone || email)) {
    chosen = {
      name: phone.startsWith("总机转接") ? "公司总机" : "公司联系",
      title: phone.startsWith("总机转接") ? "总机转接" : "公开联系方式",
      phone,
      email,
      source: "DeepSeek 搜索",
    }
  }
  if (chosen && !chosen.phone && !chosen.email && (phone || email)) {
    chosen = { ...chosen, phone, email }
  }
  if (!chosen || (!chosen.phone && !chosen.email)) {
    company.notes = ["补齐联系人：公开网页里没有找到可联系的方式", ...company.notes].slice(0, 4)
    return company
  }
  const others = named
    .filter((contact) => contact.name !== chosen.name)
    .map((contact) => ({
      ...contact,
      phone: contact.phone || "",
      email: contact.email || "",
    }))
  company.contacts = dedupeContacts([chosen, ...others]).slice(0, 5)
  const kind = chosen.phone.startsWith("总机转接") || chosen.email.startsWith("公共邮箱") ? "含转接或公共联系方式" : "含直连联系方式"
  company.notes = [`补齐联系人：${kind}`, ...company.notes.filter((note) => !note.startsWith("补齐联系人："))].slice(0, 4)
  if (!company.sources.some((source) => source.label === "联系人补齐")) {
    company.sources = [...company.sources, { label: "联系人补齐", url: "https://api.deepseek.com" }].slice(0, 8)
  }
  company.completeness = scoreCompany(company)
  return company
}
