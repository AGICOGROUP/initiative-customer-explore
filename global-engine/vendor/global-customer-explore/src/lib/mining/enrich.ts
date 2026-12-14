import { lookupCompanyRecord } from "./directory"
import { pagePlain, readCompanyPages } from "./read"
import { clipQuery, deepseekSearch } from "./deepseek"
import { lookupLinkedIn } from "./linkedin"
import { dedupeContacts, extractPageFacts, interestingLinks, usableAddress } from "../extract"
import { allowWebsite, fetchText, publicHttpUrl, websiteAllowed } from "../http"
import { scoreCompany } from "../merge"
import { formatNewsDate, parseRssItems, splitHeadline, withinRecentYears } from "../names"
import type { Company, Contact, Development } from "../types"

function unique(values: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const trimmed = value.trim()
    const key = trimmed.toLowerCase()
    if (!trimmed || seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

function dedupeDevelopments(items: Development[]): Development[] {
  const seen = new Set<string>()
  const out: Development[] = []
  for (const item of items) {
    const key = item.title.trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

function applyFacts(company: Company, facts: ReturnType<typeof extractPageFacts>) {
  company.phones = unique([...company.phones, ...facts.phones])
  company.emails = unique([...company.emails, ...facts.emails])
  for (const address of facts.addresses) {
    if (!usableAddress(address)) continue
    if (!company.address || addressRank(address) > addressRank(company.address)) company.address = address
  }
  company.contacts = dedupeContacts([...company.contacts, ...facts.contacts])
}

function addressRank(value: string): number {
  let rank = Math.min(value.length, 40)
  if (/\d/.test(value)) rank += 20
  if (/boulevard|rue|avenue|route|street|bp\b|casablanca|区|路|街/i.test(value)) rank += 40
  if (value.includes("@")) rank -= 100
  return rank
}

function rememberSource(company: Company, label: string, url: string) {
  if (company.sources.some((source) => source.label === label)) return
  company.sources.push({ label, url })
}

export function operatorName(name: string): string {
  return name
    .replace(/（[^）]*）/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function newsToken(name: string): string {
  return operatorName(name)
    .split(/\s+/)
    .sort((a, b) => b.length - a.length)[0]
    ?.toLowerCase() || ""
}

const CONTACT_PATHS = ["/contact", "/contact-us", "/contato", "/contacto", "/impressum", "/about", "/en/contact", "/fr/contact"]

async function probeContactPaths(pageUrl: string) {
  let origin = ""
  try {
    origin = new URL(pageUrl).origin
  } catch {
    return []
  }
  const pages = await Promise.all(
    CONTACT_PATHS.slice(0, 4).map((path) => fetchText(`${origin}${path}`, { timeoutMs: 7000, maxBytes: 350_000 })),
  )
  return pages.filter((page) => page !== null)
}

export async function enrichCompany(input: Company): Promise<Company> {
  const company: Company = structuredClone(input)
  company.website = publicHttpUrl(company.website)
  const operator = operatorName(company.name)
  let directory: Awaited<ReturnType<typeof lookupCompanyRecord>> | null = null
  const directoryFacts = async () => {
    if (!directory) directory = await lookupCompanyRecord(operator)
    return directory
  }

  const filled: string[] = []
  const passages: string[] = []
  const keepPassage = (html: string) => {
    const plain = pagePlain(html)
    if (plain.length >= 40) passages.push(plain.slice(0, 5000))
  }
  if (!company.website) {
    const facts = await directoryFacts()
    if (publicHttpUrl(facts.website)) {
      company.website = publicHttpUrl(facts.website)
      allowWebsite(company.website)
      filled.push("官网由公开企业记录补上")
    }
  } else if (company.sources.some((source) => source.label === "水泥厂底表")) {
    filled.push("官网沿用水泥厂底表里的运营方主页")
  } else {
    filled.push("官网沿用已找到的网址")
  }

  if (company.website && websiteAllowed(company.website)) {
    let home = await fetchText(company.website, { timeoutMs: 10000, maxBytes: 500_000 })
    if (!home && company.website.startsWith("https://")) {
      const plain = publicHttpUrl(`http://${company.website.slice("https://".length)}`)
      if (plain && websiteAllowed(plain)) {
        home = await fetchText(plain, { timeoutMs: 8000, maxBytes: 500_000 })
        if (home) company.website = plain
      }
    }
    if (!home) {
      filled.push("官网这次没有打开")
    } else {
      const beforePhone = company.phones.length
      const beforeEmail = company.emails.length
      keepPassage(home.text)
      applyFacts(company, extractPageFacts(home.text, home.url))
      rememberSource(company, "企业官网", home.url)
      const linked = interestingLinks(home.text, home.url).slice(0, 4)
      const pages = await Promise.all(linked.map((link) => fetchText(link, { timeoutMs: 8000, maxBytes: 400_000 })))
      for (const page of pages) {
        if (!page) continue
        keepPassage(page.text)
        applyFacts(company, extractPageFacts(page.text, page.url))
      }
      if ((!company.phones.length || !company.emails.length) && company.contacts.length < 2) {
        const guessed = await probeContactPaths(home.url)
        for (const page of guessed) {
          keepPassage(page.text)
          applyFacts(company, extractPageFacts(page.text, page.url))
        }
      }
      if (company.phones.length > beforePhone || company.emails.length > beforeEmail) filled.push("电话或邮箱由官网和联系页补上")
      if (company.contacts.length) filled.push("联系人由官网背调补上")
    }
  }

  if (!company.phones.length || !company.emails.length) {
    const facts = await directoryFacts()
    if (!company.website && publicHttpUrl(facts.website)) {
      company.website = publicHttpUrl(facts.website)
      allowWebsite(company.website)
      filled.push("官网由公开企业记录补上")
    }
    if (!company.phones.length && facts.phones.length) {
      company.phones = facts.phones
      filled.push("电话由企业库补上")
    }
    if (!company.emails.length && facts.emails.length) {
      company.emails = facts.emails
      filled.push("邮箱由企业库补上")
    }
  }
  if (!company.phones.length || !company.emails.length) {
    const beforePhone = company.phones.length
    const beforeEmail = company.emails.length
    const hits = await deepseekSearch(clipQuery(`"${operator.replace(/["“”]/g, "")}" contact ${company.country}`), 5, true)
    const packet = (hits || []).map((hit) => [hit.title, hit.snippet, hit.summary, hit.content].filter(Boolean).join("\n")).join("\n")
    if (packet) {
      keepPassage(packet)
      const pageUrl = (hits || []).map((hit) => publicHttpUrl(hit.url)).find(Boolean) || company.website || "https://api.deepseek.com"
      applyFacts(company, extractPageFacts(packet, pageUrl))
      if (!company.website) {
        const site = (hits || [])
          .map((hit) => publicHttpUrl(hit.url))
          .find((url) => url && !/(wikipedia|wikidata|facebook|linkedin|youtube|google|bing)\./i.test(url))
        if (site) {
          company.website = site
          allowWebsite(site)
        }
      }
      rememberSource(company, "DeepSeek 搜索", pageUrl)
    }
    if (company.phones.length > beforePhone || company.emails.length > beforeEmail) filled.push("电话或邮箱由 DeepSeek 搜索到的页面原文补上")
  }
  const linkedin = await lookupLinkedIn(operator)
  if (!linkedin.checked) {
    filled.push("领英公开页必查因没有 DeepSeek 密钥而跳过")
  } else {
    company.contacts = dedupeContacts([...linkedin.contacts, ...company.contacts])
    if (linkedin.portrait) company.notes = [`企业画像：${linkedin.portrait}`, ...company.notes.filter((note) => !note.startsWith("企业画像："))]
    filled.push(
      linkedin.contacts.length
        ? `领英公开页找到 ${linkedin.contacts.length} 位关键联系人`
        : "已查领英公开页，没有解析出具名联系人",
    )
    rememberSource(company, "领英", linkedin.contacts[0]?.source || `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(operator)}`)
  }
  if (passages.length && (!company.phones.length || !company.emails.length || company.contacts.length < 1)) {
    const read = await readCompanyPages(operator, passages.join("\n"))
    const beforePhone = company.phones.length
    const beforeEmail = company.emails.length
    const beforeContacts = company.contacts.length
    company.phones = unique([...company.phones, ...read.facts.phones])
    company.emails = unique([...company.emails, ...read.facts.emails])
    company.contacts = dedupeContacts([
      ...company.contacts,
      ...read.facts.contacts.map((contact) => ({ ...contact, source: company.website || "页面原文" })),
    ])
    const label = read.provider === "deepseek" ? "DeepSeek" : read.provider === "glm" ? "GLM" : ""
    if (label && (company.phones.length > beforePhone || company.emails.length > beforeEmail || company.contacts.length > beforeContacts)) {
      filled.push(`${label} 只从已打开的页面原文读出联系方式`)
    } else if (label) {
      filled.push(`${label} 没有在已打开的页面里读到新的联系方式`)
    }
  }
  if (!company.phones.length && !company.emails.length && !filled.some((item) => item.startsWith("电话") || item.startsWith("邮箱"))) {
    filled.push("电话和邮箱换过来源后仍是空的")
  }

  const unnamed = company.notes.some((note) => note.includes("没有给出运营公司名称"))
  const token = newsToken(company.name)
  if (!unnamed && token.length >= 5 && company.developments.length < 3) {
    const query = operator.replace(/["“”]/g, "").slice(0, 80)
    for (const term of [`"${query}"`, query]) {
      const region = (company.countryCode || "US").toUpperCase()
      const rss = await fetchText(
        `https://news.google.com/rss/search?q=${encodeURIComponent(term)}&hl=en&gl=${region}&ceid=${region}:en`,
        { timeoutMs: 10000, accept: "application/rss+xml, application/xml, text/xml, */*", maxBytes: 500_000 },
      )
      if (!rss) continue
      const fresh = parseRssItems(rss.text).filter((item) => withinRecentYears(item.date)).slice(0, 5)
      for (const item of fresh) {
        const split = splitHeadline(item.title)
        if (!split.title.toLowerCase().includes(token)) continue
        company.developments.push({
          date: formatNewsDate(item.date),
          title: split.title,
          publisher: split.publisher,
          url: item.link,
        })
      }
      if (company.developments.length > 0) {
        rememberSource(company, "谷歌新闻", `https://news.google.com/search?q=${encodeURIComponent(query)}`)
        break
      }
    }
  }

  const newsStep = company.developments.length ? `近年动态 ${company.developments.length} 条` : "近四年没有对上公司名的公开动态"
  const waterfall = `逐家：${filled.join("；") || "没有可补的空字段"}；${newsStep}`
  const portrait = company.notes.find((note) => note.startsWith("企业画像："))
  company.notes = unique([portrait || "", waterfall, ...company.notes.filter((note) => !note.startsWith("逐家：") && !note.startsWith("企业画像："))]).slice(0, 4)
  company.phones = unique(company.phones).slice(0, 6)
  company.emails = unique(company.emails).slice(0, 6)
  company.contacts = dedupeContacts(company.contacts).slice(0, 5) as Contact[]
  company.developments = dedupeDevelopments(company.developments).slice(0, 6)
  company.notes = unique(company.notes).slice(0, 4)
  company.sources = company.sources.slice(0, 8)
  company.completeness = scoreCompany(company)
  return company
}
