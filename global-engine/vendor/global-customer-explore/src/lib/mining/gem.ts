import type { Draft } from "../merge"
import { fetchText } from "../http"
import { mentionsIndustry, type SearchPlan } from "../gazetteer"
import { discoverAssociationMembers } from "./association"
import { looksLikeHeadline, looksLikeJunkName } from "./news"
import { qualifyRecord } from "../workflow/qualify"
import type { SourceReport } from "../types"

type GemOwner = {
  entity_id?: string
  name?: string
  ownership_share?: number
}

type GemAsset = {
  asset_id?: string
  asset_name?: string
  asset_type?: string
  operating_status?: string
  capacity_value?: number | null
  capacity_unit?: string | null
  state_province?: string | null
  wiki_url?: string | null
  owners?: GemOwner[]
}

const STATUS_ZH: Record<string, string> = {
  operating: "在产",
  construction: "在建",
  announced: "拟建",
  "pre-construction": "筹建",
  retired: "已退役",
  mothballed: "封存",
  cancelled: "已取消",
  shelved: "搁置",
}

function fold(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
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

export function cementPlantParts(assetName: string, owner: string): { name: string; place: string } {
  const company = owner.replace(/\s+(S\.?A\.?|Ltd\.?|Limited|GmbH|AG|PLC|SPA|SAS)$/i, "").trim()
  const stripped = assetName.replace(/\b(cement|clinker|grinding|concrete)\s+plant\b/gi, "").replace(/\s+/g, " ").trim()
  const fallback = stripped || assetName.trim()
  if (!company) return { name: fallback, place: "" }
  const assetFold = fold(stripped)
  const companyFold = fold(company)
  if (assetFold.startsWith(companyFold)) {
    const place = stripped.slice(company.length).replace(/^[\s,.-]+/, "").trim()
    if (place.length >= 2 && fold(place) !== companyFold) return { name: `${company}（${place}）`, place }
  }
  return { name: fallback, place: "" }
}

export function cementPlantName(assetName: string, owner: string): string {
  return cementPlantParts(assetName, owner).name
}

export function cleanOwnerName(owner: string): string {
  let name = owner.trim()
  for (let step = 0; step < 3; step += 1) {
    const next = name.replace(/\s+(S\.?A\.?|Ltd\.?|Limited|GmbH|AG|PLC|SPA|SAS|Co\.?|Company|Inc\.?)$/i, "").trim()
    if (next === name) break
    name = next
  }
  return name
}

export function cementPlantNote(status: string, capacity: number | null | undefined, unit: string | null | undefined, region: string): string {
  const state = STATUS_ZH[status] || status || "状态未标明"
  const amount = typeof capacity === "number" && Number.isFinite(capacity) ? `，水泥产能 ${capacity} ${unit || "Mtpa"}` : ""
  const where = region ? `，位于 ${region}` : ""
  return `全球水泥与混凝土追踪：${state}${amount}${where}`
}

function primaryOwner(owners: GemOwner[] | undefined): GemOwner | undefined {
  return [...(owners || [])].sort((a, b) => (b.ownership_share || 0) - (a.ownership_share || 0))[0]
}

async function loadAssets(country: string, status: string, limit: number): Promise<GemAsset[]> {
  const assets: GemAsset[] = []
  const pageSize = 50
  for (let offset = 0; assets.length < limit && offset < 1000; offset += pageSize) {
    const url = new URL("https://api.globalenergymonitor.org/assets")
    url.searchParams.set("q", "cement")
    url.searchParams.set("country", country)
    url.searchParams.set("limit", String(pageSize))
    url.searchParams.set("offset", String(offset))
    if (status) url.searchParams.set("status", status)
    const response = await fetchText(url.toString(), { accept: "application/json", timeoutMs: 15000 })
    if (!response) break
    const data = JSON.parse(response.text) as { results?: GemAsset[] }
    const page = (data.results || []).filter((asset) => asset.asset_type === "Cement or Concrete Plant" && asset.asset_name)
    if (page.length === 0) break
    assets.push(...page)
    if (page.length < pageSize) break
  }
  return assets.slice(0, limit)
}

async function ownerHomepages(ids: string[]): Promise<Map<string, string>> {
  const pages = new Map<string, string>()
  const capped = ids.slice(0, 120)
  for (let index = 0; index < capped.length; index += 8) {
    const chunk = capped.slice(index, index + 8)
    const found = await Promise.all(
      chunk.map(async (id) => {
        const response = await fetchText(`https://api.globalenergymonitor.org/entities/${encodeURIComponent(id)}`, {
          accept: "application/json",
          timeoutMs: 10000,
        })
        if (!response) return [id, ""] as const
        const data = JSON.parse(response.text) as { home_page?: string }
        const homepage = data.home_page || ""
        return [id, /^https?:\/\//i.test(homepage) ? homepage : ""] as const
      }),
    )
    for (const [id, homepage] of found) {
      if (homepage) pages.set(id, homepage)
    }
  }
  return pages
}

export async function discoverCementPlants(
  plan: SearchPlan,
  limit: number,
): Promise<{ drafts: Draft[]; dropped: number; report: SourceReport }> {
  if (plan.industry.id !== "cement") {
    return { drafts: [], dropped: 0, report: { source: "水泥厂底表", ok: true, count: 0, detail: "这个领域不用水泥厂底表" } }
  }
  try {
    const scan = Math.min(800, Math.max(500, limit))
    const operating = await loadAssets(plan.country.en, "operating", scan)
    const seen = new Set(operating.map((asset) => asset.asset_id).filter(Boolean))
    const extra =
      operating.length >= scan
        ? []
        : (await loadAssets(plan.country.en, "", scan)).filter((asset) => !asset.asset_id || !seen.has(asset.asset_id))
    const assets = [...operating, ...extra].slice(0, scan)
    const ownerIds = [
      ...new Set(assets.map((asset) => primaryOwner(asset.owners)?.entity_id).filter((id): id is string => Boolean(id))),
    ]
    const homepages = await ownerHomepages(ownerIds)
    const drafts: Draft[] = []
    for (const asset of assets) {
      const owner = primaryOwner(asset.owners)
      const ownerName = cleanOwnerName(owner?.name || "")
      const parts = cementPlantParts(asset.asset_name || "", owner?.name || "")
      const place = parts.place || asset.state_province || ""
      const draft = blank(ownerName && place ? `${ownerName}（${place}）` : ownerName || parts.name)
      draft.address = [place, asset.state_province || ""].filter((item, index, list) => item && list.indexOf(item) === index).join(", ")
      const homepage = owner?.entity_id ? homepages.get(owner.entity_id) || "" : ""
      if (homepage) draft.website = homepage
      if (asset.asset_id) draft.notes.push(`厂区编号：${asset.asset_id}`)
      if (ownerName) draft.notes.push(`运营方：${owner?.name?.trim() || ownerName}`)
      if (asset.asset_name) draft.notes.push(`厂站原名：${asset.asset_name}`)
      draft.notes.push(cementPlantNote(asset.operating_status || "", asset.capacity_value, asset.capacity_unit, asset.state_province || ""))
      if (asset.wiki_url) draft.sources.push({ label: "水泥厂底表", url: asset.wiki_url })
      drafts.push(draft)
    }
    return {
      drafts,
      dropped: 0,
      report: {
        source: "行业底表",
        ok: true,
        count: drafts.length,
        detail: drafts.length
          ? `全球水泥与混凝土追踪列出 ${drafts.length} 处厂区，合并时按运营公司记成一家`
          : "全球水泥与混凝土追踪里没有这个国家的水泥厂",
      },
    }
  } catch {
    return { drafts: [], dropped: 0, report: { source: "行业底表", ok: false, count: 0, detail: "水泥厂底表没有读完" } }
  }
}

export async function discoverIndustryBase(
  plan: SearchPlan,
  limit: number,
): Promise<{ drafts: Draft[]; dropped: number; report: SourceReport }> {
  if (plan.industry.id !== "cement") return discoverOpenIndustry(plan, limit)
  const plants = await discoverCementPlants(plan, limit)
  const members = await discoverAssociationMembers(plan)
  if (!members.length) return plants
  return {
    drafts: [...plants.drafts, ...members],
    dropped: plants.dropped,
    report: {
      ...plants.report,
      count: plants.drafts.length + members.length,
      detail: `${plants.report.detail}；协会会员页另列出 ${members.length} 家运营公司`,
    },
  }
}

async function discoverOpenIndustry(
  plan: SearchPlan,
  limit: number,
): Promise<{ drafts: Draft[]; dropped: number; report: SourceReport }> {
  const label = plan.industry.label
  const queries = [
    { lang: "en", query: `${plan.industry.en[0] || label} ${plan.country.en}` },
    { lang: "zh", query: `${plan.industry.zh[0] || label} ${plan.country.zh}` },
    { lang: "fr", query: `${plan.industry.fr[0] || plan.industry.en[0] || label} ${plan.country.fr}` },
  ]
  const drafts: Draft[] = []
  const seen = new Set<string>()
  try {
    for (const item of queries) {
      const response = await fetchText(
        `https://${item.lang}.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(item.query)}&limit=${Math.min(12, Math.max(limit, 1))}&namespace=0&format=json`,
        { accept: "application/json", timeoutMs: 12000 },
      )
      if (!response) continue
      const data = JSON.parse(response.text) as [string, string[], string[], string[]]
      const titles = data[1] || []
      const descriptions = data[2] || []
      const urls = data[3] || []
      titles.forEach((title, index) => {
        const name = title.trim()
        const key = name.toLowerCase()
        if (!name || seen.has(key) || looksLikeJunkName(name) || looksLikeHeadline(name)) return
        const description = descriptions[index] || ""
        const verdict = qualifyRecord({
          name,
          description,
          industryHit: mentionsIndustry(`${name} ${description}`, plan.industry),
        })
        if (!verdict.keep) return
        seen.add(key)
        const draft = blank(name)
        draft.notes.push(`判定：${verdict.reason}`)
        if (urls[index]) draft.sources.push({ label: "行业底表", url: urls[index] })
        drafts.push(draft)
      })
    }
    return {
      drafts,
      dropped: 0,
      report: {
        source: "行业底表",
        ok: true,
        count: drafts.length,
        detail: drafts.length
          ? `按「${label}」从公开名录找到 ${drafts.length} 家`
          : `按「${label}」查了公开名录，没有直接对上的公司`,
      },
    }
  } catch {
    return { drafts: [], dropped: 0, report: { source: "行业底表", ok: false, count: 0, detail: `按「${label}」查公开名录没有完成` } }
  }
}
