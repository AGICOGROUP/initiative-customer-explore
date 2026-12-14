import { mentionsCountry, mentionsIndustry, type SearchPlan } from "../gazetteer"
import { possibleHomepage } from "./attribution"
import type { Draft } from "../merge"

export type SearchHit = { title: string; url: string; snippet: string; summary: string; content: string }

const legal = /(?:\s|^)(?:ltda\.?|s\.?a\.?r\.?l\.?|s\.?a\.?|limited|inc\.?|llc|plc|gmbh|sasu|sarl|sas)$/iu
export function plausibleEntityName(value: string): boolean {
  const name = value.trim()
  return name.length >= 2 && name.length <= 115 && /\p{L}/u.test(name) &&
    name.split(/\s+/u).length <= 12 && !/[?!？！？%|：:;/\x00-\x1f]/u.test(name) &&
    !/^(?:como|how to|what|why|quando|quanto|comment|pourquoi|quels?|list of|liste des|category|projeto|project|programme|press release|investimento)\b|^(?:列表|公告|报告|喜报|如何|什么|为什么)/iu.test(name)
}

const word = "[\\p{Lu}\\p{N}][\\p{L}\\p{N}.’'&-]*"
const named = `${word}(?:[ \t]+(?:${word}|de|da|do|das|dos|des|du|del|la|le|di|of|and|e|et)){0,8}`
// Each expression ties the named subject to what it makes or operates.
const verb = /^(?:is|are|é|est|es|produces?|manufactures?|operates?|owns? and operates?|produz|fabrica|opera|explora|possui|produit|exploite)\b/iu
const description = /\b(?:manufactur\w*|produc\w*|produz\w*|produ[cç][aã]o|produtor\w*|fabric\w*|operat\w*|opera|exploit\w*|moagem|grinding|broyage|usine|mill|plant|cimenterie)\b|生产|运营|制造|粉磨|工厂/iu
const futureOnly = /\b(?:plans? to|will build|proposed|planned|greenfield|pretende|planeja|será construíd[ao]|projet prévoit)\b|拟建|待建/iu
const unrelatedRole = /\b(?:supplier of|contractor for|contractor to|equipment supplier|distributor of|reseller|fornecedor de|distribuidor de|empreiteira|fournisseur de)\b|承包商|供应商|经销商/iu
const startSubject = new RegExp(`^(?:The |A |O |La |Le |L’entreprise |A empresa )?(${named})[ ,–—]+(.+)$`, "u")
const byOperator = new RegExp(`(?:[Oo]perated by|[Oo]wned and operated by|[Oo]perad[ao] (?:por|pela|pelo)|[Ee]xploit[ée]e? par)[ \t]+(${named})`, "gu")

function permittedUrl(value: string) {
  if (!URL.canParse(value)) return null
  const url = new URL(value)
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null
  return url
}

export function searchEntities(hit: SearchHit, plan: SearchPlan, label: string): { drafts: Draft[]; reason: string } {
  const url = permittedUrl(hit.url)
  if (!url) return { drafts: [], reason: "来源网址无效" }
  const body = [hit.snippet, hit.summary, hit.content.slice(0, 16000)].filter(Boolean).join("\n")
  const passages = body.split(/(?:[。！？!?\n]+|(?<!\b(?:S|A|L|Ltd|Inc))\.\s+|\s*[;；]\s*)/u)
    .map(text => text.replace(/\s+/g, " ").trim()).filter(Boolean)
  const found = new Map<string, Draft>()
  const add = (name: string, quote: string, homepage = "") => {
    if (!plausibleEntityName(name)) return
    const key = name.normalize("NFKC").toLocaleLowerCase()
    if (found.has(key)) return
    const project = /\b(?:invest|investment|expansion|nova linha|new line|amplia[cç][aã]o|projet)\w*\b|扩建|项目/iu.test(hit.title) ||
      /\bproject-detail\b/iu.test(url.pathname)
    const locality = /(?:headquartered in|sediad[ao] em|basée? à)\s+([^,.;]+)[,;]/iu.exec(quote)?.[1]?.trim()
    found.set(key, {
      name, address: "", website: homepage, phones: [], emails: [], contacts: [], sites: [], entity:{kind:"company",locality},
      developments: project && hit.title.trim() !== name ? [{title:hit.title,publisher:label,date:"",url:hit.url}] : [],
      sources: [{ label, url: hit.url }],
      notes: [`来源主体：${name} · ${quote.slice(0, 320)}`, `原始标题：${hit.title.slice(0, 240)}`],
    })
  }
  for (const quote of passages) {
    if (quote.length > 1600 || !mentionsIndustry(quote, plan.industry) || !mentionsCountry(quote, plan.country) ||
        futureOnly.test(quote)) continue
    const subject = startSubject.exec(quote)
    const chinese = /^([\p{Script=Han}\p{L}\p{N}（）()·-]{2,42}?)(?:在|于|是|运营|经营|生产|制造)(.+)$/u.exec(quote)
    const introduced = new RegExp(`(?:Founded|Established|Fundada|Fundado) (?:in|em) \\d{4},\\s*(${named})(?:\\s*\\([^)]*\\))?\\s+(.+)$`, "u").exec(quote)
    const namedSubject = introduced ?? subject
    if (namedSubject && verb.test(namedSubject[2]) && description.test(namedSubject[2]) && !unrelatedRole.test(namedSubject[2])) add(namedSubject[1], quote)
    if (chinese && !/^(?:根据|本文|报告|项目|记者|该公司|我们)/u.test(chinese[1]) &&
        description.test(quote.slice(chinese[1].length)) && !unrelatedRole.test(quote)) add(chinese[1], quote)
    for (const match of quote.matchAll(byOperator)) {
      if (description.test(quote)) add(match[1].replace(/[.,]+$/u,""), quote)
    }
  }
  const parts = hit.title.split(/\s+(?:[-–—]|\|)\s+|\s*\|\s*/u).map(part=>part.trim())
  for (const name of parts) {
    const identity = name.normalize("NFKD").replace(/\p{M}|[^\p{L}\p{N}]/gu,"").toLowerCase()
    const domainLabel = url.hostname.replace(/^www\./u,"").split(".")[0].replace(/-/gu,"").toLowerCase()
    const namedHomepage = identity === domainLabel || (legal.test(name) &&
      name.replace(legal,"").normalize("NFKD").replace(/\p{M}|[^\p{L}\p{N}]/gu,"").toLowerCase() === domainLabel)
    const home = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$/iu.test(url.pathname) && !url.search
    if (!namedHomepage || !home || !possibleHomepage(name, hit.url)) continue
    const quote = passages.find(text => mentionsIndustry(text,plan.industry) && mentionsCountry(text,plan.country) &&
      description.test(text) && !unrelatedRole.test(text) && !futureOnly.test(text))
    if (quote) add(name, quote, hit.url)
  }
  return { drafts:[...found.values()], reason:found.size ? "名称、运营角色、地区及行业均有来源文字" :
    mentionsIndustry(body, plan.industry) ? "行业相关线索，缺少同一原文中可归属的运营主体" : "未找到行业原文" }
}
