import {recordSearch} from "../../../events"
import type { Draft } from "../merge"
import { mentionsIndustry, type SearchPlan } from "../gazetteer"
import { isArticleUrl, isJobPost, isNewsMaterial, leadsFromNews, looksLikeJunkName, obviouslyNotCompany, operatorLike } from "./news"
import { isSourceDocument } from "../site"
import { qualifyRecord } from "../workflow/qualify"
import type { SourceReport } from "../types"

export type NewsLead = { name: string; url: string; title: string }

export type SearchBatch = { drafts: Draft[]; leads: NewsLead[]; failed: number }

export type SearchHit = {
  title: string
  url: string
  snippet: string
  summary: string
  content: string
}

const BLOCKED = /(wikipedia|wikidata|facebook|linkedin|youtube|instagram|twitter|google|bing|baidu|deepseek)\./i

export function clipQuery(query: string): string {
  return query.replace(/\s+/g, " ").trim().slice(0, 128)
}

export function hitsFromSearchBody(body: unknown): SearchHit[] {
  if (!body || typeof body !== "object") return []
  const results = (body as { results?: unknown }).results
  if (!Array.isArray(results)) return []
  return results
    .map((item) => {
      const row = item as Record<string, unknown>
      const url = typeof row.url === "string" ? row.url : ""
      let parsed: URL | null = null
      try {
        parsed = new URL(url)
      } catch {
        parsed = null
      }
      if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null
      return {
        title: typeof row.title === "string" ? row.title : "",
        url,
        snippet: typeof row.snippet === "string" ? row.snippet : "",
        summary: typeof row.summary === "string" ? row.summary : "",
        content: typeof row.content === "string" ? row.content : "",
      }
    })
    .filter((hit): hit is SearchHit => Boolean(hit?.title || hit?.url))
}

function companyName(title: string): string {
  const cleaned = title.replace(/\s+/g, " ").trim()
  return cleaned.split(/\s+[|\-–—]\s+|[|–—]/)[0]?.trim() || ""
}

export function readSearchHit(hit: SearchHit, plan: SearchPlan): { draft: Draft | null; leads: NewsLead[] } {
  const blob = `${hit.title} ${hit.snippet} ${hit.summary}`
  if (isJobPost(hit.title, hit.url) || isNewsMaterial(hit.title, hit.url)) {
    const leads = leadsFromNews(hit.title, `${hit.snippet} ${hit.summary}`)
      .filter((name) => operatorLike(name))
      .map((name) => ({ name, url: hit.url, title: hit.title }))
    return { draft: null, leads }
  }
  const name = companyName(hit.title)
  if (!name || name.length < 2 || name.length > 120 || looksLikeJunkName(name) || obviouslyNotCompany(name)) return { draft: null, leads: [] }
  const titleHitsIndustry = mentionsIndustry(name, plan.industry)
  const pageHitsIndustry = mentionsIndustry(blob, plan.industry)
  const words = name.split(/\s+/).length
  if (words > 8) return { draft: null, leads: [] }
  if (!titleHitsIndustry && !pageHitsIndustry) return { draft: null, leads: [] }
  if (!titleHitsIndustry && words > 5) return { draft: null, leads: [] }
  const verdict = qualifyRecord({ name, description: hit.snippet, industryHit: titleHitsIndustry || pageHitsIndustry })
  if (!verdict.keep && !(words <= 6 && (titleHitsIndustry || pageHitsIndustry))) return { draft: null, leads: [] }
  const draft: Draft = {
    name,
    address: "",
    website: "",
    phones: [],
    emails: [],
    contacts: [],
    developments: [],
    sources: [{ label: "DeepSeek 搜索", url: hit.url }],
    sites: [],
    notes: [`判定：${verdict.reason}`],
  }
  if (!BLOCKED.test(hit.url) && !isArticleUrl(hit.url) && !isSourceDocument(hit.url)) draft.website = hit.url
  return { draft, leads: [] }
}

export function draftFromSearchHit(hit: SearchHit, plan: SearchPlan): Draft | null {
  return readSearchHit(hit, plan).draft
}

export async function deepseekSearch(query: string, count = 8, needContent = false): Promise<SearchHit[] | null> {
  const key = process.env.DEEPSEEK_API_KEY?.trim()
  if (!key) return null
  const clipped = clipQuery(query)
  if (clipped.length < 2) return []
  try {
    const response = await fetch("https://api.deepseek.com/v1/tools/search", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: clipped, count: Math.min(15, Math.max(1, count)), need_content: needContent }),
      signal: AbortSignal.timeout(20000),
    })
    if (!response.ok){recordSearch({query:clipped,count:0,http:response.status,error:"搜索异常"});return null}
    const hits=hitsFromSearchBody(await response.json());recordSearch({query:clipped,count:hits.length,http:response.status});return hits
  } catch {
    recordSearch({query:clipped,count:0,error:"网络异常"});return null
  }
}

const CEMENT_PHRASES = [
  "cement plant",
  "fábrica de cimento",
  "cimenteira",
  "cimenterie",
  "cement company",
  "clinker plant",
  "cement manufacturer",
  "usine de ciment",
  "fábrica de cemento",
  "cement factory",
  "cimento",
  "cement group",
  "nhà máy xi măng",
  "trạm nghiền xi măng",
  "licence exploitation cimenterie",
  "operating license cement",
]

export function nextDryStreak(streak: number, added: number, failed = 0): number {
  if (failed > 0 && added === 0) return streak
  return added > 0 ? 0 : streak + 1
}

export function coverageQueries(plan: SearchPlan): string[] {
  const country = plan.country.en
  const local = plan.country.fr || country
  const zh = plan.country.zh
  const templates = [
    `cement association annual report ${country}`,
    `association professionnelle ciment ${local}`,
    `competition authority cement market ${country}`,
    `conseil concurrence ciment ${local}`,
    `cement product certification ${country}`,
    `certification ciment ${local}`,
    `grinding station cement ${country}`,
    `centre de broyage clinker ${local}`,
    `unité de broyage ciment ${local}`,
    `environmental permit cement plant ${country}`,
    `enquête publique cimenterie ${local}`,
    `independent cement producer ${country}`,
    `ancienne cimenterie ${local}`,
    `${plan.industry.label} 协会 ${zh}`,
    `estação de moagem cimento ${country}`,
    `moagem de clínquer ${country}`,
    `company registry cement ${country}`,
    `registre commerce cimenterie ${local}`,
    `operating license cement plant ${country}`,
    `licence exploitation cimenterie ${local}`,
    `ministry industry cement list ${country}`,
    `nhà máy xi măng ${country}`,
    `trạm nghiền clinker ${country}`,
    `hiệp hội xi măng ${country}`,
    `contractor cement plant project ${country}`,
    `appel offres cimenterie ${local}`,
    `liste cimenteries membres ${country}`,
    `liste centres de broyage ciment ${local}`,
    `cement plant list by state ${country}`,
  ]
  const queries: string[] = []
  for (const template of templates) {
    const clipped = clipQuery(template)
    if (clipped.length >= 2 && !queries.includes(clipped)) queries.push(clipped)
  }
  return queries
}

export function reviewRoundQueries(plan: SearchPlan, regions: string[], round: number): string[] {
  const extras = plan.industry.id === "cement" ? CEMENT_PHRASES : []
  const phrases = [...new Set([plan.industry.en[0], plan.industry.fr[0], plan.industry.es[0], plan.industry.label, ...extras].filter((word): word is string => Boolean(word && word.trim())))]
  const phrase = phrases[round % phrases.length] || plan.industry.label
  const places = (regions.length ? regions : [plan.country.en, plan.country.fr, plan.country.es, plan.country.zh]).filter(Boolean)
  if (!places.length) return []
  const start = round % places.length
  const rotated = [...places.slice(start), ...places.slice(0, start)]
  const queries: string[] = []
  for (const place of rotated.slice(0, 16)) {
    const clipped = clipQuery(`${phrase} ${place} ${plan.country.en}`)
    if (clipped.length >= 2 && !queries.includes(clipped)) queries.push(clipped)
  }
  return queries
}

export function newsLeadQueries(plan: SearchPlan, names: string[]): string[] {
  const industry = plan.industry.en[0] || plan.industry.label
  const queries: string[] = []
  for (const name of names) {
    const clipped = clipQuery(`${name} ${industry} ${plan.country.en}`)
    if (clipped.length >= 2 && !queries.includes(clipped)) queries.push(clipped)
    if (queries.length >= 12) break
  }
  return queries
}

export async function searchQueryList(plan: SearchPlan, queries: string[], signal?: AbortSignal): Promise<SearchBatch> {
  const hits: SearchHit[] = []
  let cursor = 0
  let failed = 0
  const worker = async () => {
    while (cursor < queries.length) {
      if (signal?.aborted) {
        const aborted = new Error("aborted")
        aborted.name = "AbortError"
        throw aborted
      }
      const index = cursor
      cursor += 1
      const page = await deepseekSearch(queries[index], 15, false)
      if (page === null) failed += 1
      else hits.push(...page)
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, Math.max(queries.length, 1)) }, () => worker()))
  const seen = new Set<string>()
  const drafts: Draft[] = []
  const leads: NewsLead[] = []
  const seenLeads = new Set<string>()
  for (const hit of hits) {
    const read = readSearchHit(hit, plan)
    for (const lead of read.leads) {
      const key = lead.name.toLowerCase()
      if (seenLeads.has(key)) continue
      seenLeads.add(key)
      leads.push(lead)
    }
    if (!read.draft) continue
    const key = read.draft.name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    drafts.push(read.draft)
  }
  return { drafts, leads, failed }
}

export async function searchReviewRound(plan: SearchPlan, regions: string[], round: number, signal?: AbortSignal): Promise<SearchBatch> {
  return searchQueryList(plan, reviewRoundQueries(plan, regions, round), signal)
}

export async function searchNewsLeads(plan: SearchPlan, leads: NewsLead[], signal?: AbortSignal): Promise<Draft[]> {
  const names = leads
    .map((lead) => lead.name)
    .filter((name, index, list) => list.findIndex((item) => item.toLowerCase() === name.toLowerCase()) === index)
    .slice(0, 12)
  const queries = newsLeadQueries(plan, names)
  if (!queries.length) return []
  const found = await searchQueryList(plan, queries, signal)
  const drafts = [...found.drafts]
  for (const name of names) {
    const key = name.toLowerCase()
    if (drafts.some((draft) => {
      const other = draft.name.toLowerCase()
      return other.includes(key) || key.includes(other)
    })) continue
    if (!operatorLike(name) || looksLikeJunkName(name)) continue
    const source = leads.find((lead) => lead.name.toLowerCase() === key)
    drafts.push({
      name,
      address: "",
      website: "",
      phones: [],
      emails: [],
      contacts: [],
      developments: [],
      sources: source?.url ? [{ label: "新闻线索", url: source.url }] : [],
      sites: [],
      notes: ["从新闻标题抽出的公司名，新闻稿本身没有算作这家公司"],
    })
  }
  return drafts
}

export async function discoverDeepseek(plan: SearchPlan): Promise<{ drafts: Draft[]; leads: NewsLead[]; report: SourceReport }> {
  const queries = [
    ...new Set(
      [
        `${plan.industry.en[0] || plan.industry.label} ${plan.country.en}`,
        `${plan.industry.fr[0] || plan.industry.label} ${plan.country.fr}`,
        `${plan.industry.label} ${plan.country.zh}`,
        `fábrica de cimento ${plan.country.en}`,
        `cimenteira ${plan.country.en}`,
        `cement grinding plant ${plan.country.en}`,
      ].map(clipQuery),
    ),
  ].filter((query) => query.length >= 2)
  if (!process.env.DEEPSEEK_API_KEY?.trim()) {
    return { drafts: [], leads: [], report: { source: "DeepSeek 搜索", ok: true, count: 0, detail: "未配置 DeepSeek，网页搜索已跳过" } }
  }
  const pages = await Promise.all(queries.slice(0, 6).map((query) => deepseekSearch(query, 15, false)))
  if (pages.every((page) => page === null)) {
    return { drafts: [], leads: [], report: { source: "DeepSeek 搜索", ok: false, count: 0, detail: "DeepSeek 搜索没有成功，不能当成没有公司" } }
  }
  const batch = pages.flatMap((page) => page || []).reduce<SearchBatch>(
    (gathered, hit) => {
      const read = readSearchHit(hit, plan)
      gathered.leads.push(...read.leads)
      if (read.draft) gathered.drafts.push(read.draft)
      return gathered
    },
    { drafts: [], leads: [], failed: pages.filter((page) => page === null).length },
  )
  const seen = new Set<string>()
  const drafts = batch.drafts.filter((draft) => {
    const key = draft.name.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const seenLeads = new Set<string>()
  const leads = batch.leads.filter((lead) => {
    const key = lead.name.toLowerCase()
    if (seenLeads.has(key)) return false
    seenLeads.add(key)
    return true
  })
  return {
    drafts,
    leads,
    report: {
      source: "DeepSeek 搜索",
      ok: true,
      count: drafts.length,
      detail: drafts.length ? `用同一个 DeepSeek 密钥补充 ${drafts.length} 条网页结果` : "DeepSeek 搜索没有新增公司",
    },
  }
}
