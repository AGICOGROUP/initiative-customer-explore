import type { Draft } from "../merge"
import type { SearchPlan } from "../gazetteer"
import type { SourceReport } from "../types"
import { recordSearch, failedSearches, recordEntity } from "../../events"
import { searchEntities, type SearchHit } from "./search-entities"
export type { SearchHit } from "./search-entities"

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

export function draftFromSearchHit(hit: SearchHit, plan: SearchPlan): Draft | null {
  return searchEntities(hit,plan,"DeepSeek 搜索").drafts[0] ?? null
}

export function sourceDrafts(hits: SearchHit[], plan: SearchPlan, label: string): Draft[] {
  const seen = new Set<string>()
  return hits.flatMap(hit => {
    if (seen.has(hit.url)) return []
    seen.add(hit.url)
    const {drafts,reason} = searchEntities(hit,plan,label)
    recordEntity({source:label,title:hit.title,url:hit.url,entities:drafts.map(draft=>draft.name),reason})
    return drafts
  })
}

export async function deepseekSearch(query: string, count = 8, needContent = false): Promise<SearchHit[] | null> {
  const key = process.env.DEEPSEEK_API_KEY?.trim()
  if (!key) return null
  const clipped = clipQuery(query)
  if (clipped.length < 2) return []
  try {
    const response = await fetch("https://api.deepseek.com/v1/tools/search", {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: clipped, count: Math.min(15, Math.max(1, count)), need_content: needContent }),
      signal: AbortSignal.timeout(20000),
    })
    if (!response.ok) {
      recordSearch({query:clipped,count:0,http:response.status,error:response.status === 402 ? "网页搜索账户余额不足" : "网页搜索请求失败"})
      return []
    }
    const body = await response.json()
    if (!Array.isArray(body?.results)) throw Error("搜索回执格式无效")
    const hits=hitsFromSearchBody(body)
    recordSearch({query:clipped,count:hits.length,http:response.status})
    return hits
  } catch (error) {
    recordSearch({query:clipped,count:0,error:error instanceof Error ? error.name : "读取异常"})
    return []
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

export function nextDryStreak(streak: number, added: number): number {
  return added > 0 ? 0 : streak + 1
}

export function coverageQueries(plan: SearchPlan): string[] {
  const country = plan.country.en
  const local = plan.country.fr || country
  const zh = plan.country.zh
  if(plan.industry.id!=="cement"){
    const term=plan.industry.en[0]||plan.industry.label
    return ["industry association","manufacturers directory","registry","operating permit","project tender"].map(type=>clipQuery(`${term} ${type} ${country}`))
  }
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

export async function searchQueryList(plan: SearchPlan, queries: string[], signal?: AbortSignal): Promise<Draft[]> {
  const hits: SearchHit[] = []
  let cursor = 0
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
      hits.push(...(page || []))
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, Math.max(queries.length, 1)) }, () => worker()))
  return sourceDrafts(hits,plan,"DeepSeek 搜索")
}

export async function searchReviewRound(plan: SearchPlan, regions: string[], round: number, signal?: AbortSignal): Promise<Draft[]> {
  return searchQueryList(plan, reviewRoundQueries(plan, regions, round), signal)
}

export async function discoverDeepseek(plan: SearchPlan): Promise<{ drafts: Draft[]; report: SourceReport }> {
  const queries = [
    ...new Set(
      [
        `${plan.industry.en[0] || plan.industry.label} ${plan.country.en}`,
        `${plan.industry.fr[0] || plan.industry.label} ${plan.country.fr}`,
        `${plan.industry.label} ${plan.country.zh}`,
        ...(plan.industry.id==="cement"?[`fábrica de cimento ${plan.country.en}`,`cimenteira ${plan.country.en}`,`cement grinding plant ${plan.country.en}`]:[`${plan.industry.es[0]||plan.industry.label} ${plan.country.es}`]),
      ].map(clipQuery),
    ),
  ].filter((query) => query.length >= 2)
  if (!process.env.DEEPSEEK_API_KEY?.trim()) {
    return { drafts: [], report: { source: "DeepSeek 搜索", ok: true, count: 0, detail: "未配置 DeepSeek，网页搜索已跳过" } }
  }
  const before=failedSearches()
  const pages = await Promise.all(queries.slice(0, 6).map((query) => deepseekSearch(query, 15, false)))
  if (pages.every((page) => page === null)) {
    return { drafts: [], report: { source: "DeepSeek 搜索", ok: true, count: 0, detail: "未配置 DeepSeek，网页搜索已跳过" } }
  }
  const drafts = sourceDrafts(pages.flatMap(page=>page || []),plan,"DeepSeek 搜索")
  return {
    drafts,
    report: {
      source: "DeepSeek 搜索",
      ok: failedSearches()===before,
      count: drafts.length,
      detail: drafts.length ? `用同一个 DeepSeek 密钥补充 ${drafts.length} 条网页结果` : "DeepSeek 搜索没有新增公司",
    },
  }
}
