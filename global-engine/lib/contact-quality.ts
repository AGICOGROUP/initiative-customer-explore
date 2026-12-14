import type { Company, Contact } from "./types"

const extractedFragment = /^(?:(?:said|says|of|in|has|represents|représente|atteste|disclaimer|undertaking)\s|net assets\b)|\b(?:head office|company page|live management)\b/i
const chiefExecutive = /^(?:CEO|Chief Executive Officer|PDG|Pr[ée]sident-directeur g[ée]n[ée]ral|Direct(?:eur|rice) g[ée]n[ée]ral(?:e)?|首席执行官)$/iu

export function isNamedPerson(name: string): boolean {
  const parts = name.trim().split(/\s+/)
  if (!name.trim() || extractedFragment.test(name.trim())) return false
  if (/^[\p{Script=Han}·]{2,8}$/u.test(name.trim())) return true
  const capitalized = parts.filter(part => /^\p{Lu}[\p{L}\p{M}'’.-]*$/u.test(part))
  return capitalized.length >= 2 && parts.length <= 6
    && parts.every(part => capitalized.includes(part) || /^(?:de|da|do|das|dos|del|di|du|la|le|van|von|bin|al)$/i.test(part))
}

export function usableContacts<T extends Contact>(contacts: T[]): T[] {
  return contacts.filter(person => {
    // Earlier batches used the provider endpoint as the source for a concatenation of unrelated hits.
    const source = URL.canParse(person.source) ? new URL(person.source).hostname : person.source.trim()
    return !/^(?:api\.deepseek\.com|deepseek\s+搜索)$/i.test(source)
      && !extractedFragment.test(person.name.trim())
  })
}

export function contactView<T extends Pick<Company, "contacts">>(company: T): T {
  const contacts = usableContacts(company.contacts)
  const executives = new Set(contacts.filter(person => chiefExecutive.test(person.title.trim()))
    .map(person => person.name.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")))
  return {
    ...company,
    contacts: executives.size < 2 ? contacts : contacts.map(person =>
      chiefExecutive.test(person.title.trim()) ? { ...person, title: person.title + "（现任待核）" } : person),
  }
}
