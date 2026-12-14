import type { Company } from "./types"

export function foldSearch(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
}

export function matchesLeadQuery(company: Company, query: string): boolean {
  const terms = foldSearch(query).split(/\s+/).filter(Boolean)
  if (terms.length === 0) return true
  const text = foldSearch(
    [
      company.name,
      company.address,
      company.website,
      company.country,
      company.industry,
      ...company.sites,
      ...company.phones,
      ...company.emails,
      ...company.contacts.flatMap((contact) => [contact.name, contact.title, contact.email, contact.phone]),
      ...company.notes,
      ...company.developments.flatMap((item) => [item.title, item.publisher, item.date]),
    ]
      .filter(Boolean)
      .join("\n"),
  )
  return terms.every((term) => text.includes(term))
}
