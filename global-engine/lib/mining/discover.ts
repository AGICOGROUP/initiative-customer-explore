import type { DiscoveryStage } from "../progress";
import { mergeDrafts, normalizeName, scoreCompany, type Draft } from "../merge"
import { allowWebsite, fetchText } from "../http"
import { mentionsIndustry, planSearch, type SearchPlan } from "../gazetteer"
import { deepSearchSlots, loadRegions, searchOverpass, searchSlot } from "./deep"
import { coverageQueries, discoverDeepseek, nextDryStreak, searchQueryList, searchReviewRound, sourceDrafts } from "./deepseek"
import { plausibleEntityName } from "./search-entities"
import { directoryLanguage, discoverArticleSlice, discoverDirectory, discoverRegistrySlice, lookupOperatorProfile } from "./directory"
import { discoverCementPlants } from "./gem"
import { industrySearchWords, industrySweepWords } from "./lists"
import { paceNominatim } from "./nominatim"
import { takeNew } from "./rounds"
import { qualifyRecord } from "../workflow/qualify"
import { workflowFromFind } from "../workflow/graph"
import type { Company, DiscoverResponse, SourceReport } from "../types"
import { failedSearches, recordEntity } from "../../events"

function leadKey(draft: Draft): string {
  const plant = draft.notes.find((note) => note.startsWith("厂区编号："))
  return plant || JSON.stringify([draft.entity?.id,normalizeName(draft.name),draft.entity?.locality,draft.sources[0]?.url,draft.address])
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

async function discoverMap(plan: SearchPlan, limit: number): Promise<{ drafts: Draft[]; dropped: number; report: SourceReport }> {
  const drafts: Draft[] = []
  let dropped = 0
  try {
    const places: { name: string; display: string; osmType: string; osmId: number; kind: string }[] = []
    for (const query of industrySearchWords(plan.industry, limit)) {
      const placeList = await paceNominatim(async () => {
        const response = await fetchText(
          `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=jsonv2&addressdetails=1&countrycodes=${plan.country.iso2.toLowerCase()}&limit=${Math.min(40, limit)}&accept-language=fr`,
          { timeoutMs: 15000, accept: "application/json" },
        )
        if (!response) return []
        return JSON.parse(response.text) as {
          name?: string
          display_name?: string
          osm_type?: string
          osm_id?: number
          type?: string
          class?: string
        }[]
      })
      if (!Array.isArray(placeList)) continue
      for (const place of placeList) {
        if (!place.osm_type || !place.osm_id) continue
        if (place.class === "highway" || (place.type && DROP_TYPES.has(place.type))) continue
        places.push({
          name: place.name || "",
          display: place.display_name || "",
          osmType: place.osm_type,
          osmId: place.osm_id,
          kind: `${place.class || ""} ${place.type || ""}`,
        })
      }
    }
    const uniquePlaces = places.filter((place, index) => places.findIndex((item) => item.osmId === place.osmId) === index).slice(0, Math.min(40, limit))
    for (const place of uniquePlaces) {
      const response = await fetchText(`https://www.openstreetmap.org/api/0.6/${place.osmType}/${place.osmId}.json`, {
        timeoutMs: 10000,
        accept: "application/json",
      })
      const tags = response
        ? ((JSON.parse(response.text) as { elements?: { tags?: Record<string, string> }[] }).elements?.[0]?.tags || {})
        : {}
      const operator = [tags.operator,tags.brand].find(name=>name && plausibleEntityName(name))
      const name = operator || tags.name || place.name || plan.industry.shortZh
      if (/^(route|avenue|rue|boulevard|street|road|chemin|fabrication|production|vente)\b/i.test(name)) {
        dropped += 1
        continue
      }
      const industryHit = mentionsIndustry(`${name} ${place.display} ${tags.industrial || ""} ${tags.craft || ""}`, plan.industry)
      const verdict = qualifyRecord({
        name,
        description: `${place.kind} ${tags.industrial || ""} ${tags.man_made || ""}`,
        fromMap: true,
        industryHit,
      })
      if (!industryHit || !verdict.keep) {
        dropped += 1
        continue
      }
      const draft = blank(name)
      draft.entity = {kind:operator ? "company" : "plant"}
      draft.address = tags["addr:full"] || [tags["addr:street"], tags["addr:city"] || tags["addr:town"] || tags["addr:village"], tags["addr:state"]].filter(Boolean).join(", ") || place.display
      const website = tags.website || tags["contact:website"] || tags.url || ""
      if (/^https?:/i.test(website)) draft.website = website
      const phone = tags.phone || tags["contact:phone"] || tags["phone:mobile"] || ""
      const email = tags.email || tags["contact:email"] || ""
      if (phone) draft.phones.push(phone)
      if (email) draft.emails.push(email)
      if (operator && tags.name && tags.name !== name) draft.sites.push(tags.name)
      draft.sources.push({
        label: "开放街道地图",
        url: `https://www.openstreetmap.org/${place.osmType}/${place.osmId}`,
      })
      draft.notes.push(`判定：${verdict.reason}`)
      drafts.push(draft)
    }
    return {
      drafts,
      dropped,
      report: {
        source: "开放地图",
        ok: true,
        count: drafts.length,
        detail: drafts.length ? `找到 ${drafts.length} 处相关场所` : "这个国家范围内没有对上的地图场所",
      },
    }
  } catch {
    return { drafts, dropped, report: { source: "开放地图", ok: false, count: drafts.length, detail: "地图查询没有完成" } }
  }
}

async function discoverBrave(plan: SearchPlan): Promise<{ drafts: Draft[]; report: SourceReport }> {
  const key = process.env.BRAVE_SEARCH_API_KEY
  if (!key) {
    return { drafts: [], report: { source: "网页搜索", ok: true, count: 0, detail: "未配置搜索密钥，已跳过" } }
  }
  try {
    const query = `${plan.industry.en[0] || plan.industry.label} ${plan.country.en}`
    const response = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=10`, {
      headers: { Accept: "application/json", "X-Subscription-Token": key },
    })
    if (!response.ok) return { drafts: [], report: { source: "网页搜索", ok: false, count: 0, detail: "搜索接口没有成功" } }
    const data = (await response.json()) as { web?: { results?: { title?: string; url?: string; description?: string }[] } }
    const blocked = /(wikipedia|wikidata|facebook|linkedin|youtube|instagram|google|bing)\./i
    const drafts = sourceDrafts((data.web?.results || []).flatMap(result=>result.url && result.title && !blocked.test(result.url)
      ? [{url:result.url,title:result.title,snippet:result.description || "",summary:"",content:""}] : []),plan,"网页搜索")
    return {
      drafts,
      report: { source: "网页搜索", ok: true, count: drafts.length, detail: drafts.length ? `补充 ${drafts.length} 条网页结果` : "没有可用的网页结果" },
    }
  } catch {
    return { drafts: [], report: { source: "网页搜索", ok: false, count: 0, detail: "搜索没有完成" } }
  }
}

async function discoverRegistry(plan: SearchPlan): Promise<{ drafts: Draft[]; report: SourceReport }> {
  const token = process.env.OPENCORPORATES_API_TOKEN
  if (!token) {
    return { drafts: [], report: { source: "公司注册库", ok: true, count: 0, detail: "未配置注册库密钥，已跳过" } }
  }
  try {
    const query = plan.industry.en[0] || plan.industry.label
    const url = new URL("https://api.opencorporates.com/v0.4/companies/search")
    url.searchParams.set("q", query)
    url.searchParams.set("jurisdiction_code", plan.country.iso2.toLowerCase())
    url.searchParams.set("per_page", "12")
    url.searchParams.set("api_token", token)
    const response = await fetchText(url.toString(), { accept: "application/json", timeoutMs: 15000 })
    if (!response) return { drafts: [], report: { source: "公司注册库", ok: false, count: 0, detail: "注册库没有返回" } }
    const data = JSON.parse(response.text) as {
      results?: { companies?: { company?: { name?: string; registered_address_in_full?: string; company_number?: string; jurisdiction_code?: string; current_status?: string; opencorporates_url?: string } }[] }
    }
    const drafts: Draft[] = []
    for (const row of data.results?.companies || []) {
      const company = row.company
      if (!company?.name || !plausibleEntityName(company.name) || !mentionsIndustry(company.name,plan.industry) ||
          company.jurisdiction_code?.split("_")[0] !== plan.country.iso2.toLowerCase()) continue
      if (company.current_status && /dissolved|inactive|removed|closed/i.test(company.current_status)) continue
      const draft = blank(company.name)
      draft.entity = {kind:"company",id:company.company_number ? `register:${company.jurisdiction_code}:${company.company_number}` : undefined}
      draft.address = company.registered_address_in_full || ""
      if (company.opencorporates_url) draft.sources.push({ label: "公司注册库", url: company.opencorporates_url })
      drafts.push(draft)
    }
    return {
      drafts,
      report: { source: "公司注册库", ok: true, count: drafts.length, detail: drafts.length ? `注册记录 ${drafts.length} 条` : "没有对上的在册公司" },
    }
  } catch {
    return { drafts: [], report: { source: "公司注册库", ok: false, count: 0, detail: "注册库查询没有完成" } }
  }
}

export type DiscoverProgress = { stage: DiscoveryStage; message: string; found: number; done: number; total: number }

async function identifyOperators(
  companies: Company[],
  lang: string,
  onProgress: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<Company[]> {
  const identified: Company[] = new Array(companies.length)
  let cursor = 0
  let done = 0
  const worker = async () => {
    while (cursor < companies.length) {
      if (signal?.aborted) {
        const aborted = new Error("aborted")
        aborted.name = "AbortError"
        throw aborted
      }
      const index = cursor
      cursor += 1
      const company = companies[index]
      const profile = await lookupOperatorProfile(company.name, lang)
      const next: Company = { ...company, phones: [...company.phones], emails: [...company.emails], notes: [...company.notes] }
      const same = profile.name && normalizeName(profile.name) === normalizeName(company.name.replace(/（[^）]+）/u,""))
      if (same && !next.website && profile.website) next.website = profile.website
      for (const phone of same ? profile.phones : []) {
        if (!next.phones.includes(phone)) next.phones.push(phone)
      }
      for (const email of same ? profile.emails : []) {
        if (!next.emails.includes(email)) next.emails.push(email)
      }
      next.phones = next.phones.slice(0, 6)
      next.emails = next.emails.slice(0, 6)
      next.notes = next.notes.slice(0, 4)
      next.completeness = scoreCompany(next)
      identified[index] = next
      done += 1
      if (done % 5 === 0 || done === companies.length) onProgress(done, companies.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, companies.length) }, () => worker()))
  return identified.filter((company): company is Company => Boolean(company))
}

export async function discoverCompanies(
  country: string,
  industry: string,
  limit: number,
  options?: { onProgress?: (progress: DiscoverProgress) => void; onRoster?: (companies:Company[])=>void; signal?: AbortSignal },
): Promise<DiscoverResponse> {
  const plan = planSearch(country, industry)
  if (!plan) {
    throw new Error("没有识别出国家或地区。可以换用中文、英文或两位国家代码，例如摩洛哥、Morocco、MA。")
  }
  const reportProgress = (stage: DiscoveryStage, message: string, found: number, done = 0, total = 0) => {
    options?.onProgress?.({ stage, message, found, done, total })
  }
  reportProgress("directory", "先读厂区底表和名录。这一步还不是最终数量，接着会按行政区深入搜索，大约要几分钟。", 0)
  const [directory, map, plants] = await Promise.all([
    discoverDirectory(plan, limit),
    discoverMap(plan, limit),
    discoverCementPlants(plan, limit),
  ])
  const extra = []
  reportProgress("directory", "公开名录读完后，用 DeepSeek 网页搜索补公司。同一个密钥，不另接搜索服务。", 0)
  extra.push(await discoverDeepseek(plan))
  if (process.env.BRAVE_SEARCH_API_KEY) extra.push(await discoverBrave(plan))
  if (process.env.OPENCORPORATES_API_TOKEN) extra.push(await discoverRegistry(plan))
  const reports = [...directory.reports, plants.report, map.report, ...extra.map((item) => item.report)]
  const dropped = directory.dropped + map.dropped
  const seen = new Set<string>()
  const newCandidates = (items: Draft[]) => takeNew(seen,items,leadKey).filter(draft=>{
    if (draft.entity?.kind !== "plant") return true
    const source = draft.sources[0]
    if (source) recordEntity({source:source.label,title:draft.name,url:source.url,entities:[],
      reason:"厂址或项目线索，尚无在营且具名运营主体"})
    return false
  })
  const drafts = newCandidates([...plants.drafts, ...directory.drafts, ...map.drafts, ...extra.flatMap(item=>item.drafts)])
  const mergedCount = () => mergeDrafts(drafts, plan.industry, plan.country, limit).length
  const checkpoint = () => options?.onRoster?.(mergeDrafts(drafts, plan.industry, plan.country, limit))
  checkpoint()
  reportProgress("regional", `底表和名录先看到 ${mergedCount()} 家。开始按行政区逐个搜，搜完才确定数量。`, mergedCount())
  const regions = await loadRegions(plan)
  const words = [...industrySweepWords(plan.industry).slice(0, 2), ...plan.industry.en.slice(0, 2)]
  const slots = deepSearchSlots(regions, words.slice(0, 1), Math.max(regions.length, 8), 36)
  reportProgress("regional", "正在按计划检索区域", mergedCount(), 0, slots.length)
  const overpass = searchOverpass(plan)
  let deepDone = 0
  let deepKept = 0
  for (const slot of slots) {
    if (options?.signal?.aborted) {
      const aborted = new Error("aborted")
      aborted.name = "AbortError"
      throw aborted
    }
    const found = await searchSlot(plan, slot)
    const fresh = newCandidates(found)
    deepKept += fresh.length
    drafts.push(...fresh)
    if (fresh.length) checkpoint()
    deepDone += 1
    const where = slot.region || plan.country.zh
    reportProgress(
      "regional", `深入搜索 ${deepDone}/${slots.length}：${where} · ${slot.word}。暂计 ${mergedCount()} 家，名单还没定，补全还没开始。`,
      mergedCount(),
      deepDone,
      slots.length,
    )
  }
  reportProgress("review", "正在合并区域线索并复查", mergedCount())
  const overpassDrafts = await overpass
  const overpassFresh = newCandidates(overpassDrafts)
  drafts.push(...overpassFresh)
  reports.push({
    source: "分区深搜",
    ok: true,
    count: deepKept + overpassFresh.length,
    detail: regions.length
      ? `核对 ${regions.length} 个行政区，检索 ${slots.length} 次，新找到 ${deepKept + overpassFresh.length} 家`
      : `没有读到行政区，改为全国翻页检索 ${slots.length} 次，新找到 ${deepKept + overpassFresh.length} 家`,
  })
  let sweeps = 1
  let reason: "limit" | "dry" | "paused" = mergedCount() >= limit ? "limit" : "dry"
  const maxSweeps = 2
  for (let sweep = 1; reason !== "limit" && sweep <= maxSweeps; sweep += 1) {
    const offset = (sweep - 1) * 10
    const registryOffset = 50 + (sweep - 1) * 20
    const pages = await Promise.all([
      ...words.map((word) => discoverArticleSlice(plan, word, offset)),
      ...words.map((word) => discoverRegistrySlice(plan, word, registryOffset)),
    ])
    const fresh = newCandidates(pages.flat())
    sweeps = sweep + 1
    if (fresh.length === 0) {
      reason = "dry"
      break
    }
    drafts.push(...fresh)
    reason = mergedCount() >= limit ? "limit" : sweep === maxSweeps ? "paused" : "dry"
  }
  const beforeReview = mergedCount()
  let dryRounds = 0
  let reviewRound = 0
  let reviewCompanies = 0
  let reviewPlaces = 0
  const maxReviewRounds = 12
  const roster = () => mergeDrafts(drafts, plan.industry, plan.country, Math.max(limit, drafts.length, 1))
  const placeCount = (companies: { address: string; sites: string[] }[]) =>
    companies.reduce((sum, company) => sum + (company.address ? 1 : 0) + company.sites.length, 0)
  const failureCountBeforeReview=failedSearches()
  if (!process.env.DEEPSEEK_API_KEY?.trim()) {
    reports.push({ source: "多轮搜索复查", ok: true, count: 0, detail: "未配置 DeepSeek，多轮搜索复查已跳过" })
  } else {
    reportProgress("review", `合并后暂计 ${beforeReview} 家。先查协会、监管、认证、粉磨、许可、工商登记、执照和招标，再按地区复查。`, beforeReview)
    const covered = await searchQueryList(plan, coverageQueries(plan), options?.signal)
    const coveredFresh = newCandidates(covered)
    const coveredBefore = roster()
    if (coveredFresh.length > 0) drafts.push(...coveredFresh)
    const coveredAfter = roster()
    const coveredCompanies = Math.max(0, coveredAfter.length - coveredBefore.length)
    const coveredPlaces = Math.max(0, placeCount(coveredAfter) - placeCount(coveredBefore))
    reviewCompanies += coveredCompanies
    reviewPlaces += coveredPlaces
    reportProgress(
      "review", `协会、监管、认证和粉磨来源新并入 ${coveredCompanies} 家、${coveredPlaces} 处厂址，暂计 ${mergedCount()} 家。`,
      mergedCount(),
    )
    while (dryRounds < 3 && reviewRound < maxReviewRounds) {
      if (options?.signal?.aborted) {
        const aborted = new Error("aborted")
        aborted.name = "AbortError"
        throw aborted
      }
      const failuresBefore = failedSearches()
      const found = await searchReviewRound(plan, regions, reviewRound, options?.signal)
      const fresh = newCandidates(found)
      const before = roster()
      if (fresh.length > 0) drafts.push(...fresh)
      const after = roster()
      const addedCompanies = Math.max(0, after.length - before.length)
      const addedPlaces = Math.max(0, placeCount(after) - placeCount(before))
      if (fresh.length) checkpoint()
      if (addedCompanies + addedPlaces > 0 || failedSearches() === failuresBefore) dryRounds = nextDryStreak(dryRounds, addedCompanies + addedPlaces)
      reviewCompanies += addedCompanies
      reviewPlaces += addedPlaces
      reviewRound += 1
      reportProgress(
        "review", `多轮搜索复查第 ${reviewRound} 轮：本轮新增 ${addedCompanies} 家公司、${addedPlaces} 处厂址，连续 ${dryRounds} 轮没有新增。暂计 ${mergedCount()} 家。`,
        mergedCount(),
      )
    }
    const stopped = dryRounds >= 3 ? "连续 3 轮没有新增公司或厂址后结束" : `复查 ${maxReviewRounds} 轮后先停`
    reports.push({
      source: "多轮搜索复查",
      ok: failedSearches()===failureCountBeforeReview,
      count: reviewCompanies,
      detail: `先查协会、监管、认证、粉磨和许可，再复查 ${reviewRound} 轮，新并入 ${reviewCompanies} 家、${reviewPlaces} 处厂址，${stopped}`,
    })
  }
  reportProgress("review", `多轮搜索复查已和前面的名单去重，暂计 ${mergedCount()} 家。接下来判定最终数量。`, mergedCount())
  const pooled = mergeDrafts(drafts, plan.industry, plan.country, Math.max(limit, drafts.length))
  const named = pooled.filter((company) => !/^(水泥厂|工厂|cimenterie)(（|\s|$)/i.test(company.name.trim()))
  const rest = pooled.filter((company) => /^(水泥厂|工厂|cimenterie)(（|\s|$)/i.test(company.name.trim()))
  reportProgress("identity", `名单里有 ${named.length} 家有名称的公司。正在核对公开名称和官网，核对完才定最终名单。`, named.length, 0, Math.min(named.length,120))
  const identified = await identifyOperators(named.slice(0, 120), directoryLanguage(plan.country.iso2), (done, total) => {
    reportProgress("identity", `核对公开名称 ${done}/${total}。这一步还在找公司本身，补全电话和联系人还没开始。`, named.length, done, total)
  }, options?.signal)
  const companies = [...identified, ...named.slice(120), ...rest]
    .sort((a, b) => b.completeness - a.completeness || a.name.localeCompare(b.name, "zh"))
    .slice(0, limit)
  for (const company of companies) allowWebsite(company.website)
  const terms = plan.terms.slice(0, 4).join("、")
  const loopText = `本次复查 ${reviewRound} 轮，连续 ${dryRounds} 轮未新增，去重后确认 ${companies.length} 家。数量确定之后才补全电话、邮箱和联系人。`
  return {
    resolved: {
      countryZh: plan.country.zh,
      countryEn: plan.country.en,
      countryFr: plan.country.fr,
      countryCode: plan.country.iso2,
      industry: plan.industry.label,
      terms: plan.terms,
      interpretation: `${loopText}${plan.industry.id === "cement" ? "水泥厂同时读了全球水泥与混凝土追踪的厂区底表。" : ""}检索词包括：${terms}。`,
    },
    companies,
    reports,
    dropped,
    workflow: workflowFromFind({
      country: plan.country.zh,
      industry: plan.industry.label,
      reports,
      kept: companies.length,
      dropped,
      sweeps,
      reason,
    }),
  }
}
