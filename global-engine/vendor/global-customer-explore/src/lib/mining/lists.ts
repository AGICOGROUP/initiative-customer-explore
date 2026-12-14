import type { IndustryProfile } from "../../data/industries"
import type { CountryHit } from "../gazetteer"

const VAGUE = new Set([
  "company",
  "companies",
  "plant",
  "plants",
  "factory",
  "factories",
  "group",
  "industry",
  "manufacturer",
  "manufacturers",
  "enterprise",
  "business",
  "usine",
  "usines",
  "entreprise",
  "societe",
  "société",
  "公司",
  "企业",
  "集团",
  "工厂",
])

export function industrySweepWords(industry: IndustryProfile): string[] {
  return collectIndustryWords(industry).slice(0, 8)
}

export function industrySearchWords(industry: IndustryProfile, limit: number): string[] {
  const cap = limit >= 200 ? 6 : 4
  return collectIndustryWords(industry).slice(0, cap)
}

function collectIndustryWords(industry: IndustryProfile): string[] {
  const pool = [...industry.fr, ...industry.en, ...industry.zh, ...industry.es, ...industry.generic, industry.label]
  const seen = new Set<string>()
  const out: string[] = []
  const add = (word: string) => {
    const trimmed = word.trim()
    const key = trimmed.toLowerCase()
    if (trimmed.length < 3 || VAGUE.has(key) || seen.has(key)) return
    seen.add(key)
    out.push(trimmed)
  }
  for (const phrase of pool) {
    for (const part of phrase.split(/[\s,/]+/)) add(part)
  }
  for (const phrase of pool) {
    if (phrase.includes(" ") && !VAGUE.has(phrase.trim().toLowerCase())) add(phrase)
  }
  return out
}

function headingTitle(raw: string): string {
  return raw.replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, "$1").replace(/[{}]/g, "").trim()
}

function titleHits(title: string, names: string[]): boolean {
  const folded = title.toLowerCase()
  return names.some((name) => {
    const needle = name.trim().toLowerCase()
    if (needle.length < 4) return false
    if (/[\u4e00-\u9fff]/.test(needle)) return folded.includes(needle)
    return new RegExp(`(^|[^a-z0-9])${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(folded)
  })
}

export function countrySection(wikitext: string, names: string[]): string {
  const lines = wikitext.split("\n")
  let capturing = false
  let level = 0
  const out: string[] = []
  for (const line of lines) {
    const heading = /^(={2,5})\s*(.*?)\s*\1\s*$/.exec(line)
    if (!heading) {
      if (capturing) out.push(line)
      continue
    }
    const thisLevel = heading[1].length
    if (capturing && thisLevel <= level) break
    if (!capturing && titleHits(headingTitle(heading[2]), names)) {
      capturing = true
      level = thisLevel
    }
  }
  return out.join("\n")
}

function linkLabel(target: string, label?: string): string {
  return (label || target).replace(/#.*/, "").trim()
}

export function listedCompany(inner: string): string {
  const cleaned = inner.replace(/<ref[\s\S]*?<\/ref>/gi, " ").replace(/\{\{[^}]*\}\}/g, " ").trim()
  const link = /\[\[(?::?[a-z]{2,3}:)?([^\]|#]+)(?:\|([^\]]+))?\]\]/.exec(cleaned)
  if (!link) return cleaned.replace(/\[\[|\]\]/g, "").replace(/\s+/g, " ").trim()
  const target = link[1].replace(/_/g, " ").trim()
  const label = (link[2] || "").trim()
  if (/group$/i.test(target) && label) return label
  if (label && label.length <= 6 && target.length > label.length + 3) return target
  return label || target
}

export function plantsFromSection(section: string): { company: string; city: string }[] {
  const rows: { company: string; city: string }[] = []
  const seen = new Set<string>()
  for (const line of section.split("\n")) {
    if (!/^\*/.test(line.trim())) continue
    const cityMatch = /^\*\s*\[\[([^\]|#]+)(?:\|([^\]]+))?\]\]\s*\((.+)\)\s*$/.exec(line.trim())
    if (!cityMatch) continue
    const city = linkLabel(cityMatch[1], cityMatch[2])
    const inner = cityMatch[3]
    const company = listedCompany(inner)
    if (!company || !city || /^(ref|cite|http)/i.test(company)) continue
    const key = `${company.toLowerCase()}|${city.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({ company, city })
  }
  return rows
}

export function countryNames(country: CountryHit): string[] {
  return [country.en, country.fr, country.zh, country.es, country.ar]
}
