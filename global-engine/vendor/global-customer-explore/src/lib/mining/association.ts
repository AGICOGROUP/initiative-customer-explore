import type { Draft } from "../merge"
import { fetchText } from "../http"
import type { SearchPlan } from "../gazetteer"
import { obviouslyNotCompany } from "./news"

const PAGES: Record<string, { url: string; label: string }> = {
  MA: { url: "https://apc.ma/membres/", label: "摩洛哥水泥协会" },
}

const SKIP = /accueil|contact|actualit|partenair|historique|norme|marché|marche|santé|sante|environnement|facebook|copyright|téléphone|telephone|e-mail|suivez|industrie cimentière|roadmap|conjoncture|consommation/i

export function associationMembers(text: string): { name: string; website: string; address: string }[] {
  const lines = text
    .split(/\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
  const found: { name: string; website: string; address: string }[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (SKIP.test(line) || obviouslyNotCompany(line)) continue
    if (!/^[A-ZÀ-Ý][A-ZÀ-Ý0-9 '&’.-]{3,}$/.test(line)) continue
    if (line.split(" ").length > 8) continue
    let website = ""
    let address = ""
    for (let look = index + 1; look < Math.min(lines.length, index + 8); look += 1) {
      const next = lines[look]
      if (/^https?:\/\/|^www\./i.test(next)) {
        website = next.startsWith("http") ? next.trim() : `https://${next.trim()}`
        break
      }
      if (!address && /route|boulevard|bd\.|rue |casablanca|témara|temara|mekka/i.test(next)) address = next
    }
    if (found.some((item) => item.name.toLowerCase() === line.toLowerCase())) continue
    found.push({ name: line, website, address })
  }
  return found
}

function pageLines(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&[a-z#0-9]+;/gi, " ")
}

export async function discoverAssociationMembers(plan: SearchPlan): Promise<Draft[]> {
  if (plan.industry.id !== "cement") return []
  const page = PAGES[plan.country.iso2]
  if (!page) return []
  const response = await fetchText(page.url, { timeoutMs: 15000 })
  if (!response) return []
  return associationMembers(pageLines(response.text)).map((member) => ({
    name: member.name,
    address: member.address,
    website: member.website,
    phones: [],
    emails: [],
    contacts: [],
    developments: [],
    sources: [{ label: page.label, url: page.url }],
    sites: [],
    notes: ["水泥协会会员页列出的运营公司"],
  }))
}
