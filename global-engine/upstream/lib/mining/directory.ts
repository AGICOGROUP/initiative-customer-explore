import type { Draft } from "../merge"
import { fetchText } from "../http"
import { mentionsCountry, mentionsIndustry, type SearchPlan } from "../gazetteer"
import { countryNames, countrySection, industrySearchWords, plantsFromSection } from "./lists"
import { qualifyRecord, rejectDirectoryTitle } from "../workflow/qualify"
import type { SourceReport } from "../types"

type WdEntity = {
  labels?: Record<string, { value?: string }>
  descriptions?: Record<string, { value?: string }>
  claims?: Record<string, { mainsnak?: { datavalue?: { value?: unknown } } }[]>
}

const qidCache = new Map<string, string>()

function stripTags(value: string): string {
  return value
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim()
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

function labelOf(entity: WdEntity | undefined): string {
  if (!entity?.labels) return ""
  for (const lang of ["zh", "en", "fr", "es", "de", "vi", "ar"]) {
    const value = entity.labels[lang]?.value
    if (value) return value
  }
  return Object.values(entity.labels)[0]?.value || ""
}

function descriptionOf(entity: WdEntity | undefined): string {
  if (!entity?.descriptions) return ""
  return ["zh", "en", "fr", "es", "de", "vi"]
    .map((lang) => entity.descriptions?.[lang]?.value || "")
    .filter(Boolean)
    .join(" ")
}

function claimIds(entity: WdEntity, pid: string): string[] {
  return (entity.claims?.[pid] || [])
    .map((claim) => {
      const value = claim.mainsnak?.datavalue?.value
      if (value && typeof value === "object" && "id" in value) return String((value as { id?: string }).id || "")
      return ""
    })
    .filter(Boolean)
}

function claimString(entity: WdEntity, pid: string): string {
  for (const claim of entity.claims?.[pid] || []) {
    const value = claim.mainsnak?.datavalue?.value
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return ""
}

async function resolveCountryQid(plan: SearchPlan): Promise<string> {
  const cached = qidCache.get(plan.country.iso2)
  if (cached) return cached
  const response = await fetchText(
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(plan.country.en)}&language=en&type=item&limit=6&format=json`,
    { accept: "application/json", timeoutMs: 12000 },
  )
  if (!response) return ""
  const data = JSON.parse(response.text) as { search?: { id?: string; label?: string; description?: string }[] }
  const wanted = plan.country.en.trim().toLowerCase()
  const hits = data.search || []
  const exact = hits.filter((hit) => (hit.label || "").trim().toLowerCase() === wanted)
  const countryLike = exact.find((hit) => /country|sovereign|territory|island nation/i.test(hit.description || ""))
  const qid = countryLike?.id || exact[0]?.id || ""
  if (qid) qidCache.set(plan.country.iso2, qid)
  return qid
}

async function wikidataSearch(query: string, limit: number, offset = 0): Promise<{ qid: string; snippet: string }[]> {
  const response = await fetchText(
    `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&utf8=1&format=json&srlimit=${Math.min(50, limit)}&sroffset=${offset}`,
    { accept: "application/json", timeoutMs: 12000 },
  )
  if (!response) return []
  const data = JSON.parse(response.text) as { query?: { search?: { title?: string; snippet?: string }[] } }
  return (data.query?.search || [])
    .filter((hit) => hit.title && /^Q\d+$/.test(hit.title))
    .map((hit) => ({ qid: hit.title || "", snippet: stripTags(hit.snippet || "") }))
}

async function loadEntities(qids: string[]): Promise<Record<string, WdEntity>> {
  const entities: Record<string, WdEntity> = {}
  for (let index = 0; index < qids.length; index += 40) {
    const chunk = qids.slice(index, index + 40)
    const response = await fetchText(
      `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${chunk.join("|")}&props=labels|descriptions|claims&languages=zh|en|fr|es|de|vi|ar&format=json`,
      { accept: "application/json", timeoutMs: 15000 },
    )
    if (!response) continue
    const data = JSON.parse(response.text) as { entities?: Record<string, WdEntity> }
    Object.assign(entities, data.entities || {})
  }
  return entities
}

async function discoverRegistry(plan: SearchPlan, limit: number): Promise<{ drafts: Draft[]; dropped: number; report: SourceReport }> {
  try {
    const qid = await resolveCountryQid(plan)
    if (!qid) {
      return { drafts: [], dropped: 0, report: { source: "企业库", ok: false, count: 0, detail: "没有对上这个国家的企业库条目" } }
    }
    const terms = industrySearchWords(plan.industry, limit)
    const pages = limit >= 200 ? [0, 50, 100, 150] : limit >= 100 ? [0, 50] : [0]
    const found = await Promise.all(
      terms.flatMap((term) => pages.map((offset) => wikidataSearch(`haswbstatement:P17=${qid} ${term}`, limit, offset))),
    )
    const snippets = new Map<string, string>()
    for (const hit of found.flat()) {
      if (!snippets.has(hit.qid)) snippets.set(hit.qid, hit.snippet)
    }
    const ids = [...snippets.keys()].slice(0, limit)
    const entities = await loadEntities(ids)
    const drafts: Draft[] = []
    let dropped = 0
    const seen = new Set<string>()
    for (const [id, entity] of Object.entries(entities)) {
      const name = labelOf(entity)
      const description = descriptionOf(entity)
      const snippet = snippets.get(id) || ""
      const blob = `${name} ${description} ${snippet}`
      const countries = claimIds(entity, "P17")
      if (countries.length > 0 && !countries.includes(qid)) {
        dropped += 1
        continue
      }
      const verdict = qualifyRecord({
        name,
        description: `${description} ${snippet}`,
        kinds: claimIds(entity, "P31"),
        industryHit: mentionsIndustry(blob, plan.industry),
      })
      if (!verdict.keep || !mentionsIndustry(blob, plan.industry)) {
        dropped += 1
        continue
      }
      const key = name.toLowerCase()
      if (!name || seen.has(key)) continue
      seen.add(key)
      const draft = blank(name)
      const website = claimString(entity, "P856")
      if (/^https?:\/\//i.test(website)) draft.website = website
      const phone = claimString(entity, "P1329").replace(/^tel:/i, "")
      if (phone) draft.phones.push(phone)
      draft.address = claimString(entity, "P6375")
      draft.sources.push({ label: "维基数据", url: `https://www.wikidata.org/wiki/${id}` })
      draft.notes.push(`判定：${verdict.reason}`)
      drafts.push(draft)
    }
    return {
      drafts,
      dropped,
      report: {
        source: "企业库",
        ok: true,
        count: drafts.length,
        detail: drafts.length ? `该国企业库找到 ${drafts.length} 家` : "该国企业库里没有对上这个领域的公司",
      },
    }
  } catch {
    return { drafts: [], dropped: 0, report: { source: "企业库", ok: false, count: 0, detail: "企业库查询没有完成" } }
  }
}

export async function discoverRegistrySlice(plan: SearchPlan, word: string, offset: number): Promise<Draft[]> {
  try {
    const qid = await resolveCountryQid(plan)
    if (!qid || !word.trim()) return []
    const hits = await wikidataSearch(`haswbstatement:P17=${qid} ${word}`, 20, offset)
    const snippets = new Map(hits.map((hit) => [hit.qid, hit.snippet]))
    const entities = await loadEntities([...snippets.keys()])
    const drafts: Draft[] = []
    for (const [id, entity] of Object.entries(entities)) {
      const name = labelOf(entity)
      const description = descriptionOf(entity)
      const snippet = snippets.get(id) || ""
      const blob = `${name} ${description} ${snippet}`
      const countries = claimIds(entity, "P17")
      if (!name || (countries.length > 0 && !countries.includes(qid))) continue
      const verdict = qualifyRecord({
        name,
        description: `${description} ${snippet}`,
        kinds: claimIds(entity, "P31"),
        industryHit: mentionsIndustry(blob, plan.industry),
      })
      if (!verdict.keep || !mentionsIndustry(blob, plan.industry)) continue
      const draft = blank(name)
      const website = claimString(entity, "P856")
      if (/^https?:\/\//i.test(website)) draft.website = website
      const phone = claimString(entity, "P1329").replace(/^tel:/i, "")
      if (phone) draft.phones.push(phone)
      draft.address = claimString(entity, "P6375")
      draft.sources.push({ label: "维基数据", url: `https://www.wikidata.org/wiki/${id}` })
      draft.notes.push(`判定：${verdict.reason}`)
      drafts.push(draft)
    }
    return drafts
  } catch {
    return []
  }
}

export async function discoverArticleSlice(plan: SearchPlan, word: string, offset: number): Promise<Draft[]> {
  const queries = [
    { lang: "en", country: plan.country.en },
    { lang: "fr", country: plan.country.fr },
  ]
  const found = await Promise.all(
    queries.map(async (item) => {
      const response = await fetchText(
        `https://${item.lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(`${word} ${item.country}`)}&srlimit=10&sroffset=${offset}&utf8=1&format=json`,
        { accept: "application/json", timeoutMs: 12000 },
      )
      if (!response) return []
      const data = JSON.parse(response.text) as { query?: { search?: { title?: string; snippet?: string }[] } }
      return (data.query?.search || []).map((hit) => ({
        title: hit.title || "",
        snippet: stripTags(hit.snippet || ""),
        lang: item.lang,
      }))
    }),
  )
  const drafts: Draft[] = []
  const seen = new Set<string>()
  for (const hit of found.flat()) {
    const name = hit.title.trim()
    const key = name.toLowerCase()
    if (!name || seen.has(key) || /^(category:|list of|liste des|列表)/i.test(name)) continue
    if (rejectDirectoryTitle(name, hit.snippet)) continue
    const blob = `${name} ${hit.snippet}`
    if (!mentionsCountry(blob, plan.country) || !mentionsIndustry(blob, plan.industry)) continue
    const verdict = qualifyRecord({ name, description: hit.snippet, industryHit: true })
    if (!verdict.keep) continue
    seen.add(key)
    const draft = blank(name)
    draft.notes.push(`判定：${verdict.reason}`)
    draft.sources.push({
      label: "维基百科",
      url: `https://${hit.lang}.wikipedia.org/wiki/${encodeURIComponent(name.replace(/ /g, "_"))}`,
    })
    drafts.push(draft)
  }
  return drafts
}

async function categoryTitles(lang: string, query: string): Promise<string[]> {
  const response = await fetchText(
    `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srnamespace=14&srsearch=${encodeURIComponent(query)}&srlimit=6&utf8=1&format=json`,
    { accept: "application/json", timeoutMs: 12000 },
  )
  if (!response) return []
  const data = JSON.parse(response.text) as { query?: { search?: { title?: string }[] } }
  return (data.query?.search || []).map((hit) => hit.title || "").filter(Boolean)
}

async function categoryMembers(lang: string, title: string, limit: number): Promise<string[]> {
  const response = await fetchText(
    `https://${lang}.wikipedia.org/w/api.php?action=query&list=categorymembers&cmtitle=${encodeURIComponent(title)}&cmtype=page&cmlimit=${Math.min(500, limit)}&format=json`,
    { accept: "application/json", timeoutMs: 12000 },
  )
  if (!response) return []
  const data = JSON.parse(response.text) as { query?: { categorymembers?: { title?: string }[] } }
  return (data.query?.categorymembers || []).map((item) => item.title || "").filter((item) => item && !/^(list of|liste|列表)/i.test(item))
}

type WikiPage = { title: string; description: string; qid: string; lang: string }

async function wikiPages(lang: string, titles: string[]): Promise<WikiPage[]> {
  const pages: WikiPage[] = []
  for (let index = 0; index < titles.length; index += 20) {
    const chunk = titles.slice(index, index + 20)
    const response = await fetchText(
      `https://${lang}.wikipedia.org/w/api.php?action=query&prop=description|pageprops&ppprop=wikibase_item&redirects=1&format=json&titles=${chunk.map((title) => encodeURIComponent(title)).join("|")}`,
      { accept: "application/json", timeoutMs: 12000 },
    )
    if (!response) continue
    const data = JSON.parse(response.text) as {
      query?: { pages?: Record<string, { title?: string; description?: string; pageprops?: { wikibase_item?: string } }> }
    }
    pages.push(
      ...Object.values(data.query?.pages || {})
        .filter((page) => page.title)
        .map((page) => ({
          title: page.title || "",
          description: page.description || "",
          qid: page.pageprops?.wikibase_item || "",
          lang,
        })),
    )
  }
  return pages
}

async function discoverCategories(plan: SearchPlan, limit: number): Promise<{ drafts: Draft[]; dropped: number; report: SourceReport }> {
  try {
    const words = industrySearchWords(plan.industry, limit)
    const queries = [
      { lang: "en", query: `${words[0] || plan.industry.label} ${plan.country.en}` },
      { lang: "fr", query: `${words[0] || plan.industry.label} ${plan.country.fr}` },
      { lang: "zh", query: `${plan.industry.zh[0] || plan.industry.label} ${plan.country.zh}` },
    ]
    const found = await Promise.all(queries.map((item) => categoryTitles(item.lang, item.query).then((titles) => ({ lang: item.lang, titles }))))
    const chosen: { lang: string; title: string }[] = []
    for (const group of found) {
      for (const title of group.titles) {
        if (!mentionsCountry(title, plan.country) || !mentionsIndustry(title, plan.industry)) continue
        chosen.push({ lang: group.lang, title })
        if (chosen.length >= (limit >= 200 ? 6 : limit >= 100 ? 4 : 2)) break
      }
      if (chosen.length >= (limit >= 200 ? 6 : limit >= 100 ? 4 : 2)) break
    }
    const pages: WikiPage[] = []
    for (const category of chosen) {
      if (pages.length >= limit) break
      const members = await categoryMembers(category.lang, category.title, limit)
      pages.push(...(await wikiPages(category.lang, members.slice(0, limit - pages.length))))
    }
    const entities = await loadEntities([...new Set(pages.map((page) => page.qid).filter(Boolean))].slice(0, limit))
    const drafts: Draft[] = []
    let dropped = 0
    const seen = new Set<string>()
    for (const page of pages) {
      const entity = page.qid ? entities[page.qid] : undefined
      const name = labelOf(entity) || page.title
      const description = [page.description, descriptionOf(entity)].filter(Boolean).join(" ")
      const verdict = qualifyRecord({
        name,
        description,
        kinds: entity ? claimIds(entity, "P31") : [],
        fromCategory: true,
        industryHit: true,
      })
      if (!verdict.keep || rejectDirectoryTitle(name, description)) {
        dropped += 1
        continue
      }
      const key = name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const draft = blank(name)
      if (entity) {
        const website = claimString(entity, "P856")
        if (/^https?:\/\//i.test(website)) draft.website = website
        const phone = claimString(entity, "P1329").replace(/^tel:/i, "")
        if (phone) draft.phones.push(phone)
        draft.address = claimString(entity, "P6375")
      }
      draft.sources.push({
        label: "维基百科",
        url: `https://${page.lang}.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, "_"))}`,
      })
      draft.notes.push(`判定：${verdict.reason}`)
      drafts.push(draft)
    }
    return {
      drafts,
      dropped,
      report: {
        source: "百科分类",
        ok: true,
        count: drafts.length,
        detail: drafts.length ? `百科分类找到 ${drafts.length} 家` : "百科里没有这个国家加这个行业的公司分类",
      },
    }
  } catch {
    return { drafts: [], dropped: 0, report: { source: "百科分类", ok: false, count: 0, detail: "百科分类没有读完" } }
  }
}

function listRank(title: string, plan: SearchPlan): number {
  const folded = title.toLowerCase()
  if (folded.includes(plan.country.en.toLowerCase())) return 3
  if (plan.country.region && folded.includes(plan.country.region.toLowerCase())) return 2
  return 1
}

async function discoverLists(plan: SearchPlan, limit: number): Promise<{ drafts: Draft[]; dropped: number; report: SourceReport }> {
  try {
    const words = industrySearchWords(plan.industry, limit)
    const english =
      (plan.industry.en[0] || "").split(/[\s,/]+/).find((part) => part.length >= 4 && !/^(plant|plants|company|factory|factories)$/i.test(part)) ||
      words[0] ||
      plan.industry.label
    const queries = [
      `${english} companies`,
      `list of ${english}`,
      `companies and cities ${plan.country.region} manufacture ${english}`,
    ]
    const found = await Promise.all(
      queries.map((query) =>
        fetchText(
          `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=5&utf8=1&format=json`,
          { accept: "application/json", timeoutMs: 12000 },
        ),
      ),
    )
    const titles = [
      ...new Set(
        found.flatMap((response) => {
          if (!response) return []
          const data = JSON.parse(response.text) as { query?: { search?: { title?: string }[] } }
          return (data.query?.search || []).map((hit) => hit.title || "")
        }),
      ),
    ]
      .filter((title) => /^list of /i.test(title) && mentionsIndustry(title, plan.industry))
      .sort((left, right) => listRank(right, plan) - listRank(left, plan))
      .slice(0, 3)
    const drafts: Draft[] = []
    const seen = new Set<string>()
    for (const title of titles) {
      if (drafts.length >= limit) break
      const parsed = await fetchText(
        `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(title)}&prop=wikitext&format=json`,
        { accept: "application/json", timeoutMs: 12000, maxBytes: 1_500_000 },
      )
      if (!parsed) continue
      const wikitext = (JSON.parse(parsed.text) as { parse?: { wikitext?: { "*"?: string } } }).parse?.wikitext?.["*"] || ""
      const section = countrySection(wikitext, countryNames(plan.country))
      for (const plant of plantsFromSection(section)) {
        const name = `${plant.company}（${plant.city}）`
        const key = name.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        const draft = blank(name)
        draft.address = plant.city
        draft.notes.push(`判定：公开名录里的厂区，运营方 ${plant.company}`)
        draft.sources.push({
          label: "维基百科",
          url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`,
        })
        drafts.push(draft)
        if (drafts.length >= limit) break
      }
    }
    return {
      drafts,
      dropped: 0,
      report: {
        source: "行业名录",
        ok: true,
        count: drafts.length,
        detail: drafts.length ? `行业名录里列出 ${drafts.length} 处` : "行业名录里没有这个国家的分厂清单",
      },
    }
  } catch {
    return { drafts: [], dropped: 0, report: { source: "行业名录", ok: false, count: 0, detail: "行业名录没有读完" } }
  }
}

export async function discoverDirectory(plan: SearchPlan, limit: number): Promise<{ drafts: Draft[]; dropped: number; reports: SourceReport[] }> {
  const [registry, categories, lists] = await Promise.all([
    discoverRegistry(plan, limit),
    discoverCategories(plan, limit),
    discoverLists(plan, limit),
  ])
  return {
    drafts: [...registry.drafts, ...categories.drafts, ...lists.drafts],
    dropped: registry.dropped + categories.dropped + lists.dropped,
    reports: [registry.report, categories.report, lists.report],
  }
}

export type DirectoryFacts = {
  website: string
  phones: string[]
  emails: string[]
}

export async function lookupDirectoryContact(name: string): Promise<DirectoryFacts> {
  const empty: DirectoryFacts = { website: "", phones: [], emails: [] }
  const query = name.trim()
  if (query.length < 3) return empty
  const response = await fetchText(
    `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=1&prop=pageprops|description&ppprop=wikibase_item&format=json`,
    { accept: "application/json", timeoutMs: 8000 },
  )
  if (!response) return empty
  const data = JSON.parse(response.text) as {
    query?: { pages?: Record<string, { title?: string; pageprops?: { wikibase_item?: string } }> }
  }
  const page = Object.values(data.query?.pages || [])[0]
  const qid = page?.pageprops?.wikibase_item
  const title = page?.title || ""
  const token = query.split(/\s+/).find((part) => part.length >= 4)?.toLowerCase()
  if (!qid || (token && !title.toLowerCase().includes(token))) return empty
  const entities = await loadEntities([qid])
  const entity = entities[qid] || {}
  const website = claimString(entity, "P856")
  const phone = claimString(entity, "P1329").replace(/^tel:/i, "")
  const email = claimString(entity, "P968").replace(/^mailto:/i, "")
  return {
    website: /^https?:\/\//i.test(website) ? website : "",
    phones: phone ? [phone] : [],
    emails: email.includes("@") ? [email] : [],
  }
}

export async function lookupCompanyRecord(name: string): Promise<DirectoryFacts> {
  const fromWikidata = await wikidataFacts(name)
  if (fromWikidata.website || fromWikidata.phones.length || fromWikidata.emails.length) return fromWikidata
  return lookupDirectoryContact(name)
}

async function wikidataFacts(name: string): Promise<DirectoryFacts> {
  const empty: DirectoryFacts = { website: "", phones: [], emails: [] }
  const query = name
    .replace(/\b(co\.?|ltd\.?|limited|llc|inc|gmbh|company|plant|factory)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (query.length < 3) return empty
  const response = await fetchText(
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(query)}&language=en&type=item&limit=5&format=json`,
    { accept: "application/json", timeoutMs: 8000 },
  )
  if (!response) return empty
  const data = JSON.parse(response.text) as { search?: { id?: string; label?: string; description?: string }[] }
  const token = query
    .split(/\s+/)
    .filter((part) => part.length >= 5)
    .sort((a, b) => b.length - a.length)[0]
    ?.toLowerCase()
  const hit = (data.search || []).find((item) => {
    const label = (item.label || "").toLowerCase()
    const description = item.description || ""
    if (!item.id || (token && !label.includes(token))) return false
    if (/heritage|former site|album|film|song|article|disambiguation|旧址|遗址|消歧/i.test(description)) return false
    return /company|cement|manufacturer|subsidiary|集团|企业|工厂|corporation|ltd|ciment/i.test(`${label} ${description}`)
  })
  if (!hit?.id) return empty
  const entities = await loadEntities([hit.id])
  const entity = entities[hit.id] || {}
  const website = claimString(entity, "P856")
  const phone = claimString(entity, "P1329").replace(/^tel:/i, "")
  const email = claimString(entity, "P968").replace(/^mailto:/i, "")
  return {
    website: /^https?:\/\//i.test(website) ? website : "",
    phones: phone ? [phone] : [],
    emails: email.includes("@") ? [email] : [],
  }
}

const LOCAL_LANG: Record<string, string> = {
  CN: "zh",
  TW: "zh",
  HK: "zh",
  MO: "zh",
  MA: "fr",
  FR: "fr",
  DZ: "fr",
  TN: "fr",
  BR: "pt",
  PT: "pt",
  VN: "vi",
  DE: "de",
  ES: "es",
  MX: "es",
  AR: "es",
  SA: "ar",
  EG: "ar",
  JP: "ja",
  KR: "ko",
  IT: "it",
  TR: "tr",
  ID: "id",
  TH: "th",
  RU: "ru",
}

export function directoryLanguage(iso2: string): string {
  return LOCAL_LANG[iso2.toUpperCase()] || "en"
}

export async function lookupOperatorProfile(
  name: string,
  lang: string,
): Promise<{ name: string; website: string; phones: string[]; emails: string[] }> {
  const original = name.replace(/（[^）]*）/g, " ").replace(/\s+/g, " ").trim()
  const empty = { name: original || name, website: "", phones: [], emails: [] }
  const query = original
    .replace(/\b(co\.?|ltd\.?|limited|llc|inc|gmbh|company|plant|factory|sa)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (query.length < 3) return empty
  const response = await fetchText(
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(query)}&language=en&type=item&limit=5&format=json`,
    { accept: "application/json", timeoutMs: 8000 },
  )
  if (!response) return empty
  const data = JSON.parse(response.text) as { search?: { id?: string; label?: string; description?: string }[] }
  const token = query
    .split(/\s+/)
    .filter((part) => part.length >= 5)
    .sort((a, b) => b.length - a.length)[0]
    ?.toLowerCase()
  const hit = (data.search || []).find((item) => {
    const label = (item.label || "").toLowerCase()
    const description = item.description || ""
    if (!item.id || (token && !label.includes(token))) return false
    if (/heritage|former site|album|film|song|article|disambiguation|旧址|遗址|消歧/i.test(`${label} ${description}`)) return false
    return /company|cement|manufacturer|subsidiary|集团|企业|工厂|corporation|ltd|ciment/i.test(`${label} ${description}`)
  })
  if (!hit?.id) return empty
  const entities = await loadEntities([hit.id])
  const entity = entities[hit.id] || {}
  const local = entity.labels?.[lang]?.value?.trim() || ""
  const website = claimString(entity, "P856")
  const phone = claimString(entity, "P1329").replace(/^tel:/i, "")
  const email = claimString(entity, "P968").replace(/^mailto:/i, "")
  const badLocal = /旧址|遗址|消歧|former site|heritage/i.test(local)
  const display = lang !== "en" && local && !badLocal ? local : original
  return {
    name: display || original,
    website: /^https?:\/\//i.test(website) ? website : "",
    phones: phone ? [phone] : [],
    emails: email.includes("@") ? [email] : [],
  }
}

export async function findOfficialWebsite(name: string): Promise<string> {
  return (await lookupCompanyRecord(name)).website
}
