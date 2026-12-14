import type { Draft } from "../merge"
import { fetchText } from "../http"
import { mentionsIndustry, type SearchPlan } from "../gazetteer"
import { qualifyRecord } from "../workflow/qualify"
import { paceNominatim } from "./nominatim"

export type SearchSlot = { region: string; word: string; offset: number }

const DROP_TYPES = new Set([
  "bus_stop",
  "highway",
  "traffic_signals",
  "peak",
  "river",
  "stream",
  "administrative",
  "locality",
  "hamlet",
  "village",
  "town",
  "city",
  "suburb",
  "neighbourhood",
  "postcode",
  "county",
  "state",
])

export function deepSearchSlots(regions: string[], words: string[], minimum = 110, cap = 120): SearchSlot[] {
  const phrases = [...new Set(words.map((word) => word.trim()).filter((word) => word.length >= 3))].slice(0, 4)
  const areas = [...new Set(regions.map((region) => region.trim()).filter(Boolean))].slice(0, 36)
  const bases = areas.length ? areas : [""]
  const usable = phrases.length ? phrases : ["company"]
  const slots: SearchSlot[] = []
  const push = (offset: number) => {
    for (const word of usable) {
      for (const region of bases) {
        if (slots.length >= cap) return
        slots.push({ region, word, offset })
      }
    }
  }
  for (const offset of [0, 20, 40]) {
    push(offset)
    if (slots.length >= minimum) break
  }
  let extra = 60
  while (slots.length < minimum && slots.length < cap && extra <= 4000) {
    push(extra)
    extra += 20
  }
  return slots.slice(0, cap)
}

function blank(name: string): Draft {
  return {
    name,
    address: "",
    website: "",
    phones: [],
    emails: [],
    contacts: [],
    developments: [],
    sources: [],
    sites: [],
    notes: [],
  }
}

export async function loadRegions(plan: SearchPlan): Promise<string[]> {
  try {
    return await loadRegionNames(plan)
  } catch {
    return []
  }
}

async function loadRegionNames(plan: SearchPlan): Promise<string[]> {
  const search = await fetchText(
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(plan.country.en)}&language=en&type=item&limit=6&format=json`,
    { accept: "application/json", timeoutMs: 12000 },
  )
  if (!search) return fallbackRegions(plan)
  const found = JSON.parse(search.text) as { search?: { id?: string; label?: string; description?: string }[] }
  const wanted = plan.country.en.trim().toLowerCase()
  const hits = found.search || []
  const exact = hits.filter((hit) => (hit.label || "").trim().toLowerCase() === wanted)
  const countryLike = exact.find((hit) => /country|sovereign|territory|island nation/i.test(hit.description || ""))
  const qid = countryLike?.id || exact[0]?.id || ""
  if (!qid) return fallbackRegions(plan)
  const entity = await fetchText(
    `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(qid)}&props=claims&format=json`,
    { accept: "application/json", timeoutMs: 12000 },
  )
  if (!entity) return fallbackRegions(plan)
  const claims = (JSON.parse(entity.text) as { entities?: Record<string, { claims?: { P150?: { mainsnak?: { datavalue?: { value?: { id?: string } } } }[] } }> }).entities?.[qid]?.claims
  const ids = (claims?.P150 || [])
    .map((claim) => claim.mainsnak?.datavalue?.value?.id || "")
    .filter(Boolean)
    .slice(0, 36)
  if (!ids.length) return fallbackRegions(plan)
  const names: string[] = []
  for (let index = 0; index < ids.length; index += 20) {
    const chunk = ids.slice(index, index + 20)
    const labels = await fetchText(
      `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(chunk.join("|"))}&props=labels&languages=en|zh|fr|es&format=json`,
      { accept: "application/json", timeoutMs: 12000 },
    )
    if (!labels) continue
    const data = JSON.parse(labels.text) as { entities?: Record<string, { labels?: Record<string, { value?: string }> }> }
    for (const id of chunk) {
      const labelSet = data.entities?.[id]?.labels || {}
      const name = labelSet.en?.value || labelSet.fr?.value || labelSet.es?.value || labelSet.zh?.value || ""
      if (!name || name.trim().toLowerCase() === wanted) continue
      if (name.length > 48) continue
      names.push(name.trim())
    }
  }
  const unique = [...new Set(names)]
  if (unique.length) return unique
  return fallbackRegions(plan)
}

function fallbackRegions(plan: SearchPlan): string[] {
  return FALLBACK_REGIONS[plan.country.iso2] || []
}

const FALLBACK_REGIONS: Record<string, string[]> = {
  BR: [
    "Acre",
    "Alagoas",
    "Amapá",
    "Amazonas",
    "Bahia",
    "Ceará",
    "Distrito Federal",
    "Espírito Santo",
    "Goiás",
    "Maranhão",
    "Mato Grosso",
    "Mato Grosso do Sul",
    "Minas Gerais",
    "Pará",
    "Paraíba",
    "Paraná",
    "Pernambuco",
    "Piauí",
    "Rio de Janeiro",
    "Rio Grande do Norte",
    "Rio Grande do Sul",
    "Rondônia",
    "Roraima",
    "Santa Catarina",
    "São Paulo",
    "Sergipe",
    "Tocantins",
  ],
  MA: [
    "Tanger-Tétouan-Al Hoceïma",
    "Oriental",
    "Fès-Meknès",
    "Rabat-Salé-Kénitra",
    "Béni Mellal-Khénifra",
    "Casablanca-Settat",
    "Marrakech-Safi",
    "Drâa-Tafilalet",
    "Souss-Massa",
    "Guelmim-Oued Noun",
    "Laâyoune-Sakia El Hamra",
    "Dakhla-Oued Ed-Dahab",
  ],
}

function draftFromPlace(plan: SearchPlan, region: string, place: { name?: string; display_name?: string; osm_type?: string; osm_id?: number; type?: string; class?: string }): Draft | null {
  if (!place.osm_type || !place.osm_id) return null
  if (place.class === "highway" || (place.type && DROP_TYPES.has(place.type))) return null
  const name = (place.name || "").trim()
  if (!name || /^(route|avenue|rue|boulevard|street|road|chemin)\b/i.test(name)) return null
  const blob = `${name} ${place.display_name || ""} ${place.class || ""} ${place.type || ""}`
  const industryHit = mentionsIndustry(blob, plan.industry) || /industrial|man_made|works|factory|plant|usine|ciment/i.test(blob)
  const verdict = qualifyRecord({ name, description: blob, fromMap: true, industryHit })
  if (!verdict.keep) return null
  const draft = blank(name)
  draft.address = place.display_name || region
  draft.sources.push({ label: "分区深搜", url: `https://www.openstreetmap.org/${place.osm_type}/${place.osm_id}` })
  draft.notes.push(region ? `在${region}按行业检索到的场所` : "在全国范围按行业翻页检索到的场所")
  draft.notes.push(`判定：${verdict.reason}`)
  return draft
}

export async function searchSlot(plan: SearchPlan, slot: SearchSlot): Promise<Draft[]> {
  try {
    return await searchSlotOnce(plan, slot)
  } catch {
    return []
  }
}

async function searchSlotOnce(plan: SearchPlan, slot: SearchSlot): Promise<Draft[]> {
  const query = [slot.word, slot.region].filter(Boolean).join(" ")
  const placeList = await paceNominatim(async () => {
    const response = await fetchText(
      `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=jsonv2&addressdetails=0&countrycodes=${plan.country.iso2.toLowerCase()}&limit=20&offset=${slot.offset}&accept-language=en`,
      { timeoutMs: 15000, accept: "application/json" },
    )
    if (!response) return []
    return JSON.parse(response.text) as { name?: string; display_name?: string; osm_type?: string; osm_id?: number; type?: string; class?: string }[]
  })
  if (!Array.isArray(placeList)) return []
  const drafts: Draft[] = []
  for (const place of placeList) {
    const draft = draftFromPlace(plan, slot.region, place)
    if (draft) drafts.push(draft)
  }
  return drafts
}

export async function searchOverpass(plan: SearchPlan): Promise<Draft[]> {
  const word = (plan.industry.en[0] || plan.industry.label).replace(/[^\p{L}\p{N} ]/gu, " ").trim()
  if (word.length < 3) return []
  const query = `[out:json][timeout:25];area["ISO3166-1"="${plan.country.iso2}"][admin_level=2]->.a;(nwr["name"~"${word}",i](area.a););out tags center 60;`
  try {
    const posted = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "User-Agent": "HuanqiuTuoke/1.0 (public company research)",
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: AbortSignal.timeout(35000),
    })
    if (!posted.ok) return []
    const data = (await posted.json()) as { elements?: { type?: string; id?: number; tags?: Record<string, string> }[] }
    return overpassDrafts(plan, data.elements || [])
  } catch {
    return []
  }
}

function overpassDrafts(plan: SearchPlan, elements: { type?: string; id?: number; tags?: Record<string, string> }[]): Draft[] {
  const drafts: Draft[] = []
  for (const element of elements) {
    const tags = element.tags || {}
    const name = tags.name || tags.operator || ""
    if (!name || !element.type || !element.id) continue
    const blob = `${name} ${tags.industrial || ""} ${tags.man_made || ""}`
    if (!mentionsIndustry(blob, plan.industry) && !/industrial|factory|plant|usine|ciment|works/i.test(blob)) continue
    const verdict = qualifyRecord({ name, description: blob, fromMap: true, industryHit: true })
    if (!verdict.keep) continue
    const draft = blank(name)
    draft.address = [tags["addr:street"], tags["addr:city"], tags["addr:state"]].filter(Boolean).join(", ")
    const website = tags.website || tags["contact:website"] || ""
    if (/^https?:/i.test(website)) draft.website = website
    if (tags.phone || tags["contact:phone"]) draft.phones.push(tags.phone || tags["contact:phone"] || "")
    draft.sources.push({ label: "分区深搜", url: `https://www.openstreetmap.org/${element.type}/${element.id}` })
    draft.notes.push("地图分区查询对上的厂区")
    drafts.push(draft)
    if (drafts.length >= 60) break
  }
  return drafts
}
