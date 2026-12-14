import raw from "../data/countries.json" with { type: "json" }
import { industryTerms, resolveIndustry, type IndustryProfile } from "../data/industries"

export type CountryHit = {
  iso2: string
  en: string
  zh: string
  fr: string
  es: string
  ar: string
  region: string
  calling: string
  aliases: string[]
  demonyms: string[]
}

const COUNTRIES = raw as CountryHit[]

function fold(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.'’]/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

const INDEX = new Map<string, CountryHit>()
for (const country of COUNTRIES) {
  const keys = [country.iso2, country.en, country.zh, country.fr, country.es, country.ar, ...country.aliases, ...country.demonyms]
  for (const key of keys) {
    const folded = fold(key)
    if (folded.length < 2) continue
    if (!INDEX.has(folded)) INDEX.set(folded, country)
  }
}

export function resolveCountry(input: string): CountryHit | null {
  const folded = fold(input)
  if (!folded) return null
  const exact = INDEX.get(folded)
  if (exact) return exact

  let best: { country: CountryHit; length: number } | null = null
  for (const [alias, country] of INDEX) {
    if (alias.length < 2) continue
    const cjk = /[\u4e00-\u9fff]/.test(alias)
    if (!cjk && alias.length < 4) continue
    const bounded = cjk
      ? folded.includes(alias)
      : new RegExp(`(^|[^a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(folded)
    if (!bounded) continue
    if (!best || alias.length > best.length) best = { country, length: alias.length }
  }
  return best?.country ?? null
}

export function countryNeedles(country: CountryHit): string[] {
  const pool = [country.zh, country.en, country.fr, country.es, country.ar, ...country.demonyms, ...country.aliases]
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of pool) {
    const folded = fold(item)
    const cjk = /[\u4e00-\u9fff]/.test(item)
    if (!folded) continue
    if (!cjk && folded.length < 4) continue
    if (seen.has(folded)) continue
    seen.add(folded)
    out.push(item)
  }
  return out
}

export function mentionsCountry(text: string, country: CountryHit): boolean {
  const folded = fold(text)
  return countryNeedles(country).some((needle) => {
    const alias = fold(needle)
    const cjk = /[\u4e00-\u9fff]/.test(needle)
    if (cjk) return folded.includes(alias)
    return new RegExp(`(^|[^a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(folded)
  })
}

export function mentionsIndustry(text: string, industry: IndustryProfile): boolean {
  const folded = fold(text)
  const needles = [...industry.match, ...industry.generic, ...industryTerms(industry)]
  return needles.some((needle) => {
    const alias = fold(needle)
    if (alias.length < 3 && !/[\u4e00-\u9fff]/.test(needle)) return false
    return folded.includes(alias)
  })
}

export type SearchPlan = {
  country: CountryHit
  industry: IndustryProfile
  wiki: { lang: "fr" | "en" | "zh"; query: string }[]
  nominatim: string[]
  wikidata: string[]
  news: string
  terms: string[]
}

export function planSearch(countryInput: string, industryInput: string): SearchPlan | null {
  const country = resolveCountry(countryInput)
  if (!country) return null
  const industry = resolveIndustry(industryInput)
  const fr = industry.fr[0] || industry.en[0] || industry.label
  const en = industry.en[0] || industry.label
  const zh = industry.zh[0] || industry.label
  const wiki: SearchPlan["wiki"] = [
    { lang: "fr", query: `${fr} ${country.fr}` },
    { lang: "en", query: `${en} ${country.en}` },
    { lang: "zh", query: `${zh} ${country.zh}` },
  ]
  return {
    country,
    industry,
    wiki,
    nominatim: [`${fr} ${country.fr}`, en],
    wikidata: [
      `${headword([...industry.fr, ...industry.generic], "latin")} ${country.fr}`,
      `${headword([...industry.en, ...industry.generic], "latin")} ${country.en}`,
    ],
    news: `${fr} ${country.fr}`,
    terms: industryTerms(industry).slice(0, 8),
  }
}

function headword(terms: string[], script: "latin" | "cjk"): string {
  const singles = terms.map((term) => term.trim()).filter((term) => term && !/\s/.test(term))
  const pool = singles.filter((term) => (/[\u4e00-\u9fff]/.test(term) ? script === "cjk" : script === "latin"))
  pool.sort((a, b) => a.length - b.length)
  return pool[0] || singles[0] || terms[0] || ""
}

export { resolveIndustry }
