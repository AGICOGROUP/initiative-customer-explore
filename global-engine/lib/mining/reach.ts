import { readCompanyPages } from "./read"
import { dedupeContacts } from "../extract"
import { hostOf } from "../http"
import { applyHit,hasDirect,possibleHomepage,related } from "./attribution"
import { scoreCompany } from "../merge"
import type { Company } from "../types"
import { clipQuery, deepseekSearch } from "./deepseek"
import { needsContactFill } from "../contacts"
import { publicHttpUrl } from "../http"
import { operatorName } from "./enrich"
import { officialWebsite } from "../../upstream/lib/site"
import { isNamedPerson, usableContacts } from "../contact-quality"

const SWITCH = /总机|转接|前台|接待|switchboard|reception|pabx|pbx|central|standard|main line|主号|电话总机/i
const GENERIC_EMAIL = /^(info|contact|contato|sales|comercial|hello|office|reception|atendimento|sac|vendas)@/i

export { needsContactFill }

export function annotatePhone(phone: string, text: string): string {
  const digits = phone.replace(/\D/g, "")
  if (digits.length < 8) return phone
  const pattern = new RegExp(digits.split("").join("\\D{0,3}"))
  const match = text.match(pattern)
  if (!match || match.index === undefined) return phone
  const start = Math.max(0, match.index - 48)
  const window = text.slice(start, match.index + match[0].length + 24)
  if (!SWITCH.test(window)) return phone
  return phone.startsWith("总机转接") ? phone : `总机转接 ${phone}`
}

export function annotateEmail(email: string): string {
  const clean = email.trim().toLowerCase()
  if (!GENERIC_EMAIL.test(clean)) return clean
  return clean.startsWith("公共邮箱") ? clean : `公共邮箱 ${clean}`
}

export async function fillContacts(input: Company): Promise<Company> {
  const company: Company = structuredClone(input)
  company.contacts = usableContacts(company.contacts)
  if (company.contacts.some(hasDirect) && company.website && company.emails.length) return company
  const operator = operatorName(company.name).replace(/["“”]/g, "").slice(0, 70)
  const site = (() => {
    const url = publicHttpUrl(officialWebsite(company.website))
    if (!url) return ""
    try {
      const host = new URL(url).hostname.replace(/^www\./, "")
      if (!host) return ""
      return clipQuery(`site:${host} contact email phone`)
    } catch {
      return ""
    }
  })()
  const queries = [
    ...(!company.website ? [`"${operator}" ${company.country} official website contact`] : []),
    `"${operator}" email phone contact`,
    `"${operator}" director sales email`,
    `site:linkedin.com/in "${operator}"`,
    `"${operator}" telephone switchboard`,
    `"${operator}" directeur giám đốc gerente`,
    `"${operator}" tender annual report contact`,
    site,
  ].filter(Boolean)
  company.contacts=dedupeContacts(company.contacts)
  const leadershipPages=new Map<string,string>()
  for(const query of queries){
    const hits=await deepseekSearch(clipQuery(query),8,true)
    for(const hit of hits||[]){
      if (!officialWebsite(company.website) && related({ ...company, website: "" }, hit) && possibleHomepage(operator, hit.url) && officialWebsite(hit.url)) {
        company.website = publicHttpUrl(hit.url)
      }
      applyHit(company, hit, officialWebsite(company.website))
      if(officialWebsite(company.website) && hostOf(hit.url)===hostOf(company.website) && /leadership|direction|board|équipe|management|team|governance|directeur/i.test(hit.url+" "+hit.title)){
        const key=hit.url.split("#")[0], passage=[hit.title,hit.snippet,hit.summary,hit.content].filter(Boolean).join("\n")
        if(passage.length>(leadershipPages.get(key)?.length||0))leadershipPages.set(key,passage)
      }
    }
  }
  for(const [url,passage] of [...leadershipPages].slice(0,2)){
    const read=await readCompanyPages(operator,passage)
    const named=read.facts.contacts.filter(p => isNamedPerson(p.name)).map(p=>({...p,phone:"",email:"",source:url}))
    company.contacts=dedupeContacts([...named,...company.contacts]).slice(0,8)
    company.emails=[...new Set([...company.emails,...read.facts.emails])].slice(0,8)
    company.phones=[...new Set([...company.phones,...read.facts.phones])].slice(0,8)
    applyHit(company,{url,title:"",summary:"",snippet:"",content:passage})
  }
  company.completeness=scoreCompany(company)
  return company
}
