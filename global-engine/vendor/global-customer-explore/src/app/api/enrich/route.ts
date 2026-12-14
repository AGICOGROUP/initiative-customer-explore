import { enrichCompany } from "@/lib/mining/enrich"
import { SITE_LIMIT } from "@/lib/merge"
import type { Company, Contact, Development, SourceRef } from "@/lib/types"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"
export const maxDuration = 60

let active = 0
const waiters: (() => void)[] = []

function acquire(): Promise<void> {
  if (active < 4) {
    active += 1
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    waiters.push(() => {
      active += 1
      resolve()
    })
  })
}

function release() {
  active = Math.max(0, active - 1)
  const next = waiters.shift()
  if (next) next()
}

function strings(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean).slice(0, max)
}

function asCompany(value: unknown): Company | null {
  if (!value || typeof value !== "object") return null
  const row = value as Record<string, unknown>
  const name = typeof row.name === "string" ? row.name.trim() : ""
  if (!name || name.length > 160) return null
  const contacts: Contact[] = Array.isArray(row.contacts)
    ? row.contacts.slice(0, 5).map((item) => {
        const contact = item as Record<string, unknown>
        return {
          name: typeof contact?.name === "string" ? contact.name.slice(0, 80) : "",
          title: typeof contact?.title === "string" ? contact.title.slice(0, 80) : "",
          phone: typeof contact?.phone === "string" ? contact.phone.slice(0, 40) : "",
          email: typeof contact?.email === "string" ? contact.email.slice(0, 80) : "",
          source: typeof contact?.source === "string" ? contact.source.slice(0, 300) : "",
        }
      }).filter((contact) => contact.name)
    : []
  const developments: Development[] = Array.isArray(row.developments)
    ? row.developments.slice(0, 6).map((item) => {
        const news = item as Record<string, unknown>
        return {
          date: typeof news?.date === "string" ? news.date.slice(0, 20) : "",
          title: typeof news?.title === "string" ? news.title.slice(0, 240) : "",
          publisher: typeof news?.publisher === "string" ? news.publisher.slice(0, 80) : "",
          url: typeof news?.url === "string" ? news.url.slice(0, 500) : "",
        }
      }).filter((item) => item.title)
    : []
  const sources: SourceRef[] = Array.isArray(row.sources)
    ? row.sources.slice(0, 8).map((item) => {
        const source = item as Record<string, unknown>
        return {
          label: typeof source?.label === "string" ? source.label.slice(0, 40) : "来源",
          url: typeof source?.url === "string" ? source.url.slice(0, 500) : "",
        }
      })
    : []
  return {
    id: typeof row.id === "string" ? row.id.slice(0, 80) : name.slice(0, 40),
    name,
    country: typeof row.country === "string" ? row.country.slice(0, 40) : "",
    countryCode: typeof row.countryCode === "string" ? row.countryCode.slice(0, 4) : "",
    industry: typeof row.industry === "string" ? row.industry.slice(0, 40) : "",
    address: typeof row.address === "string" ? row.address.slice(0, 300) : "",
    sites: strings(row.sites, SITE_LIMIT).map((item) => item.slice(0, 300)),
    website: typeof row.website === "string" ? row.website.slice(0, 300) : "",
    phones: strings(row.phones, 6),
    emails: strings(row.emails, 6),
    contacts,
    developments,
    sources,
    notes: strings(row.notes, 4),
    completeness: typeof row.completeness === "number" ? row.completeness : 0,
  }
}

export async function POST(request: Request) {
  let body: { company?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ message: "请求格式不对。" }, { status: 400 })
  }
  const company = asCompany(body.company)
  if (!company) return NextResponse.json({ message: "缺少要补全的公司。" }, { status: 400 })
  await acquire()
  try {
    const enriched = await enrichCompany(company)
    return NextResponse.json({ company: enriched })
  } catch {
    return NextResponse.json({ message: "这家公司的补全没有完成。", company }, { status: 200 })
  } finally {
    release()
  }
}
