import { related } from './attribution'
import type { Contact } from "../types"
import { clipQuery, deepseekSearch, type SearchHit } from "./deepseek"

export function contactFromLinkedIn(hit: SearchHit): Contact | null {
  if (!/linkedin\.com\/(in|pub)\//i.test(hit.url)) return null
  const cleaned = hit.title.replace(/\s*\|\s*LinkedIn.*$/i, "").replace(/\s+/g, " ").trim()
  const parts = cleaned.split(/\s+[-–—|]\s+/).map((part) => part.trim()).filter(Boolean)
  const name = parts[0] || ""
  const title = parts.find((part, index) => index > 0 && !/linkedin/i.test(part)) || ""
  if (name.length < 3 || name.length > 80) return null
  if (/linkedin|followers|employees|公司|company page/i.test(name)) return null
  if (!hit.title.toLowerCase().includes(name.toLowerCase())) return null
  return { name, title: title.slice(0, 80), phone: "", email: "", source: hit.url }
}

export async function lookupLinkedIn(operator: string): Promise<{ contacts: Contact[]; portrait: string; checked: boolean }> {
  const name = operator.replace(/["“”]/g, "").replace(/\s+/g, " ").trim()
  if (name.length < 2 || !process.env.DEEPSEEK_API_KEY?.trim()) {
    return { contacts: [], portrait: "", checked: false }
  }
  const [people, company] = await Promise.all([
    deepseekSearch(clipQuery(`site:linkedin.com/in "${name.slice(0, 70)}"`), 8, false),
    deepseekSearch(clipQuery(`site:linkedin.com/company "${name.slice(0, 60)}"`), 3, false),
  ])
  const contacts: Contact[] = []
  const seen = new Set<string>()
  for (const hit of people || []) {
    if (!related({name,website:""},hit))continue
    const contact = contactFromLinkedIn(hit)
    if (!contact) continue
    const key = contact.name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    contacts.push(contact)
    if (contacts.length >= 5) break
  }
  const page = (company || []).find((hit) => /linkedin\.com\/company\//i.test(hit.url) && related({name,website:""},hit))
  const portrait = (page?.summary || page?.snippet || "").replace(/\s+/g, " ").trim().slice(0, 180)
  return { contacts, portrait, checked: true }
}
