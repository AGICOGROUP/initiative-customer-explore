import { mergeDrafts, normalizeName, scoreCompany, type Draft } from "../merge"
import { allowWebsite, fetchText } from "../http"
import { mentionsIndustry, planSearch, type SearchPlan } from "../gazetteer"
import { deepSearchSlots, loadRegions, searchOverpass, searchSlot } from "./deep"
import { coverageQueries, discoverDeepseek, nextDryStreak, readSearchHit, searchNewsLeads, searchQueryList, searchReviewRound, type NewsLead } from "./deepseek"
import { directoryLanguage, discoverArticleSlice, discoverDirectory, discoverRegistrySlice, lookupOperatorProfile } from "./directory"
import { discoverIndustryBase } from "./gem"
import { industrySearchWords, industrySweepWords } from "./lists"
import { paceNominatim } from "./nominatim"
import { takeNew } from "./rounds"
import { obviouslyNotCompany } from "./news"
import { screenCompanies } from "./screen"
import { qualifyRecord } from "../workflow/qualify"
import { workflowFromFind } from "../workflow/graph"
import type { Company, DiscoverResponse, SourceReport } from "../types"

function leadKey(draft: Draft): string {
  const plant = draft.notes.find((note) => note.startsWith("厂区编号："))
  return plant || normalizeName(draft.name)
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
      const name = tags.name || tags.operator || tags.brand || place.name || plan.industry.shortZh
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
      if (!verdict.keep) {
        dropped += 1
        continue
      }
      const draft = blank(name)
      draft.address = tags["addr:full"] || [tags["addr:street"], tags["addr:city"] || tags["addr:town"] || tags["addr:village"], tags["addr:state"]].filter(Boolean).join(", ") || place.display
      const website = tags.website || tags["contact:website"] || tags.url || ""
      if (/^https?:/i.test(website)) draft.website = website
      const phone = tags.phone || tags["contact:phone"] || tags["phone:mobile"] || ""
      const email = tags.email || tags["contact:email"] || ""
      if (phone) draft.phones.push(phone)
      if (email) draft.emails.push(email)
      if (tags.operator && tags.operator !== name) draft.notes.push(`地图标注运营方：${tags.operator}`)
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

async function discoverBrave(plan: SearchPlan): Promise<{ drafts: Draft[]; leads: NewsLead[]; report: SourceReport }> {
  const key = process.env.BRAVE_SEARCH_API_KEY
  if (!key) {
    return { drafts: [], leads: [], report: { source: "网页搜索", ok: true, count: 0, detail: "未配置搜索密钥，已跳过" } }
  }
  try {
    const query = `${plan.industry.en[0] || plan.industry.label} ${plan.country.en}`
    const response = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=10`, {
      headers: { Accept: "application/json", "X-Subscription-Token": key },
    })
    if (!response.ok) return { drafts: [], leads: [], report: { source: "网页搜索", ok: false, count: 0, detail: "搜索接口没有成功" } }
    const data = (await response.json()) as { web?: { results?: { title?: string; url?: string; description?: string }[] } }
    const blocked = /(wikipedia|wikidata|facebook|linkedin|youtube|instagram|google|bing)\./i
    const drafts: Draft[] = []
    const leads: NewsLead[] = []
    for (const result of data.web?.results || []) {
      if (!result.url || !result.title || blocked.test(result.url)) continue
      const read = readSearchHit(
        { title: result.title, url: result.url, snippet: result.description || "", summary: "", content: "" },
        plan,
      )
      leads.push(...read.leads)
      if (!read.draft) continue
      read.draft.sources = [{ label: "网页搜索", url: result.url }]
      drafts.push(read.draft)
      if (drafts.length >= 8) break
    }
    return {
      drafts,
      leads,
      report: { source: "网页搜索", ok: true, count: drafts.length, detail: drafts.length ? `补充 ${drafts.length} 条网页结果` : "没有可用的网页结果" },
    }
  } catch {
    return { drafts: [], leads: [], report: { source: "网页搜索", ok: false, count: 0, detail: "搜索没有完成" } }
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
      if (!company?.name) continue
      if (company.current_status && /dissolved|inactive|removed|closed/i.test(company.current_status)) continue
      const draft = blank(company.name)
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

export type DiscoverProgress = { stage:"directory"|"regional"|"identity"|"review"; message: string; found: number; done: number; total: number }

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
      if (profile.name && profile.name !== company.name) {
        const place = /（[^）]+）/.exec(company.name)?.[0] || ""
        next.notes = [`亦称：${company.name}`, ...next.notes.filter((note) => !note.startsWith("亦称："))]
        next.name = place && !profile.name.includes("（") ? `${profile.name}${place}` : profile.name
      }
      if (!next.website && profile.website) next.website = profile.website
      for (const phone of profile.phones) {
        if (!next.phones.includes(phone)) next.phones.push(phone)
      }
      for (const email of profile.emails) {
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
  options?: { onProgress?: (progress: DiscoverProgress) => void; signal?: AbortSignal },
): Promise<DiscoverResponse> {
  const plan = planSearch(country, industry)
  if (!plan) {
    throw new Error("没有识别出国家或地区。可以换用中文、英文或两位国家代码，例如摩洛哥、Morocco、MA。")
  }
  let stage:DiscoverProgress["stage"]="directory"
  const reportProgress = (message: string, found: number, done = 0, total = 0) => {
    options?.onProgress?.({ stage,message, found, done, total })
  }
  reportProgress("先读厂区底表和名录。这一步还不是最终数量，接着会按行政区深入搜索，大约要几分钟。", 0)
  const [directory, map, plants] = await Promise.all([
    discoverDirectory(plan, limit),
    discoverMap(plan, limit),
    discoverIndustryBase(plan, limit),
  ])
  const extra: { drafts: Draft[]; report: SourceReport }[] = []
  const newsLeads: NewsLead[] = []
  reportProgress("公开名录读完后，用 DeepSeek 网页搜索补公司。同一个密钥，不另接搜索服务。", 0)
  const deepseek = await discoverDeepseek(plan)
  extra.push(deepseek)
  newsLeads.push(...deepseek.leads)
  if (process.env.BRAVE_SEARCH_API_KEY) {
    const brave = await discoverBrave(plan)
    extra.push(brave)
    newsLeads.push(...brave.leads)
  }
  if (process.env.OPENCORPORATES_API_TOKEN) extra.push(await discoverRegistry(plan))
  const reports = [...directory.reports, plants.report, map.report, ...extra.map((item) => item.report)]
  const dropped = directory.dropped + map.dropped
  const seen = new Set<string>()
  const drafts = takeNew(
    seen,
    [...plants.drafts, ...directory.drafts, ...map.drafts, ...extra.flatMap((item) => item.drafts)],
    leadKey,
  )
  const mergedCount = () => mergeDrafts(drafts, plan.industry, plan.country, limit).length
  reportProgress(`底表和名录先看到 ${mergedCount()} 家。开始按行政区逐个搜，搜完才确定数量。`, mergedCount())
  stage="regional"
  const regions = await loadRegions(plan)
  const words = [...industrySweepWords(plan.industry).slice(0, 2), ...plan.industry.en.slice(0, 2)]
  const slots = deepSearchSlots(regions, words.slice(0, 1), Math.max(regions.length, 8), 36)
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
    const fresh = takeNew(seen, found, leadKey)
    deepKept += fresh.length
    drafts.push(...fresh)
    deepDone += 1
    const where = slot.region || plan.country.zh
    reportProgress(
      `深入搜索 ${deepDone}/${slots.length}：${where} · ${slot.word}。暂计 ${mergedCount()} 家，名单还没定，补全还没开始。`,
      mergedCount(),
      deepDone,
      slots.length,
    )
  }
  const overpassDrafts = await overpass
  const overpassFresh = takeNew(seen, overpassDrafts, leadKey)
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
    const fresh = takeNew(seen, pages.flat(), leadKey)
    sweeps = sweep + 1
    if (fresh.length === 0) {
      reason = "dry"
      break
    }
    drafts.push(...fresh)
    reason = mergedCount() >= limit ? "limit" : sweep === maxSweeps ? "paused" : "dry"
  }
  stage="review"
  const beforeReview = mergedCount()
  let dryRounds = 0
  let reviewRound = 0
  let reviewCompanies = 0
  let reviewPlaces = 0
  let foundFailed = 0
  const maxReviewRounds = 12
  const roster = () => mergeDrafts(drafts, plan.industry, plan.country, Math.max(limit, drafts.length, 1))
  const placeCount = (companies: { address: string; sites: string[] }[]) =>
    companies.reduce((sum, company) => sum + (company.address ? 1 : 0) + company.sites.length, 0)
  if (!process.env.DEEPSEEK_API_KEY?.trim()) {
    reports.push({ source: "多轮搜索复查", ok: true, count: 0, detail: "未配置 DeepSeek，多轮搜索复查已跳过" })
    reports.push({ source: "新闻线索", ok: true, count: 0, detail: "未配置 DeepSeek，新闻线索已跳过" })
  } else {
    reportProgress(`合并后暂计 ${beforeReview} 家。先查协会、监管、认证、粉磨、许可、工商登记、执照和招标，再按地区复查。`, beforeReview)
    const covered = await searchQueryList(plan, coverageQueries(plan), options?.signal)
    foundFailed += covered.failed
    newsLeads.push(...covered.leads)
    const coveredFresh = takeNew(seen, covered.drafts, leadKey)
    const coveredBefore = roster()
    if (coveredFresh.length > 0) drafts.push(...coveredFresh)
    const coveredAfter = roster()
    const coveredCompanies = Math.max(0, coveredAfter.length - coveredBefore.length)
    const coveredPlaces = Math.max(0, placeCount(coveredAfter) - placeCount(coveredBefore))
    reviewCompanies += coveredCompanies
    reviewPlaces += coveredPlaces
    reportProgress(
      `协会、监管、认证和粉磨来源新并入 ${coveredCompanies} 家、${coveredPlaces} 处厂址，暂计 ${mergedCount()} 家。`,
      mergedCount(),
    )
    while (dryRounds < 3 && reviewRound < maxReviewRounds) {
      if (options?.signal?.aborted) {
        const aborted = new Error("aborted")
        aborted.name = "AbortError"
        throw aborted
      }
      const found = await searchReviewRound(plan, regions, reviewRound, options?.signal)
      foundFailed += found.failed
      newsLeads.push(...found.leads)
      const fresh = takeNew(seen, found.drafts, leadKey)
      const before = roster()
      if (fresh.length > 0) drafts.push(...fresh)
      const after = roster()
      const addedCompanies = Math.max(0, after.length - before.length)
      const addedPlaces = Math.max(0, placeCount(after) - placeCount(before))
      dryRounds = nextDryStreak(dryRounds, addedCompanies + addedPlaces, found.failed)
      reviewCompanies += addedCompanies
      reviewPlaces += addedPlaces
      reviewRound += 1
      reportProgress(
        `多轮搜索复查第 ${reviewRound} 轮：${found.failed ? `检索失败 ${found.failed} 次，这轮不计入连续未新增。` : ""}本轮新增 ${addedCompanies} 家公司、${addedPlaces} 处厂址，连续 ${dryRounds} 轮没有新增。暂计 ${mergedCount()} 家。`,
        mergedCount(),
        reviewRound,
        maxReviewRounds,
      )
    }
    const failedNote = foundFailed > 0 ? "，其中有检索失败，没有把失败当成已经搜完" : ""
    const stopped = dryRounds >= 3 ? `连续 3 轮没有新增公司或厂址后结束${failedNote}` : `复查 ${maxReviewRounds} 轮后先停${failedNote}`
    reports.push({
      source: "多轮搜索复查",
      ok: true,
      count: reviewCompanies,
      detail: `先查协会、监管、认证、粉磨和许可，再复查 ${reviewRound} 轮，新并入 ${reviewCompanies} 家、${reviewPlaces} 处厂址，${stopped}`,
    })
    const leadNames = newsLeads.filter((lead, index, list) => list.findIndex((item) => item.name.toLowerCase() === lead.name.toLowerCase()) === index)
    reportProgress(
      leadNames.length
        ? `新闻不进名单。从标题里抽出 ${leadNames.length} 个公司名，再搜一轮。`
        : "没有从新闻标题里抽出公司名。",
      mergedCount(),
    )
    const chased = await searchNewsLeads(plan, leadNames, options?.signal)
    const chasedFresh = takeNew(seen, chased, leadKey)
    const beforeNews = mergedCount()
    if (chasedFresh.length > 0) drafts.push(...chasedFresh)
    const addedFromNews = Math.max(0, mergedCount() - beforeNews)
    reports.push({
      source: "新闻线索",
      ok: true,
      count: addedFromNews,
      detail: leadNames.length
        ? `新闻和研报没有进名单。抽出 ${leadNames.length} 个公司名再搜一轮，新并入 ${addedFromNews} 家`
        : "这一轮的新闻标题里没有抽出公司名",
    })
  }
  reportProgress(`新闻线索已并入名单，暂计 ${mergedCount()} 家。先按规则去掉新闻和表头，再用模型甄别。`, mergedCount())
  const pooled = mergeDrafts(drafts, plan.industry, plan.country, Math.max(limit, drafts.length)).filter((company) => !obviouslyNotCompany(company.name))
  reportProgress(`规则甄别后剩 ${pooled.length} 家。正在用模型把不是公司的剔掉。`, pooled.length)
  const screened = await screenCompanies(pooled, plan.industry.label, plan.country.zh, options?.signal)
  const removedByModel = screened.removed
  reports.push({
    source: "模型甄别",
    ok: true,
    count: removedByModel,
    detail: screened.skipped
      ? "未配置 DeepSeek 或 GLM，模型甄别已跳过"
      : removedByModel > 0
        ? `模型剔除 ${removedByModel} 条新闻、排行榜、表头或报告，留下 ${screened.kept.length} 家`
        : `模型看过 ${screened.kept.length} 家，没有需要剔除的`,
  })
  const named = screened.kept.filter((company) => !/^(水泥厂|工厂|cimenterie)(（|\s|$)/i.test(company.name.trim()))
  const rest = screened.kept.filter((company) => /^(水泥厂|工厂|cimenterie)(（|\s|$)/i.test(company.name.trim()))
  reportProgress(`名单里有 ${named.length} 家有名称的公司。正在核对公开名称和官网，核对完才定最终名单。`, named.length)
  stage="identity"
  const identified = await identifyOperators(named.slice(0, 120), directoryLanguage(plan.country.iso2), (done, total) => {
    reportProgress(`核对公开名称 ${done}/${total}。这一步还在找公司本身，补全电话和联系人还没开始。`, named.length, done, total)
  }, options?.signal)
  const companies = [...identified, ...named.slice(120), ...rest]
    .sort((a, b) => b.completeness - a.completeness || a.name.localeCompare(b.name, "zh"))
    .slice(0, limit)
  for (const company of companies) allowWebsite(company.website)
  const terms = plan.terms.slice(0, 4).join("、")
  const loopText = `合并后又做了多轮搜索复查，新闻标题没有算进名单，抽出的公司名再搜了一轮，去重后确认 ${companies.length} 家。数量确定之后才补全电话、邮箱和联系人。`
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
