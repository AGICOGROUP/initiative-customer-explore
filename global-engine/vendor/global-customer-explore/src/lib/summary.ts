import { officialWebsite } from "./site"

type SummaryCompany = {
  address: string
  sites: string[]
  website: string
  emails: string[]
  contacts: { name: string; phone: string; email: string }[]
}

export function resultSummary(rows: SummaryCompany[]) {
  return {
    companies: rows.length,
    plants: rows.reduce((sum, row) => sum + (row.address.trim() ? 1 : 0) + row.sites.length, 0),
    websites: rows.filter((row) => officialWebsite(row.website)).length,
    emails: rows.filter((row) => row.emails.length > 0).length,
    people: rows.filter((row) => row.contacts.some((contact) => contact.name.trim())).length,
    reach: rows.filter((row) => row.contacts.some((contact) => contact.phone.trim() || contact.email.trim())).length,
  }
}
