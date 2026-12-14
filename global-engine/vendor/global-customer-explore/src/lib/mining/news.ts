const HEADLINE =
  /[?？]|哪些|为何|硬性要求|收购|巨亏|敲定|拟以|拟超|投产|万吨|深度研究|国别研究|出海国别|喜报|开公司|证券交易委员会|FORM\s*6-?K|研报|大手笔|争相|系列：|排行榜|TOP\s*\d|数据[:：]|mg\s*\/\s*Nm3|NOx|fumées|Raison Sociale|Capacité Annuelle|rejoint|renforç|Acquisition d|consolide son|recrute|recrutement|offre d.?emploi|\bemploi\b|招聘|招工|\bcareers?\b|we.?re hiring|job opening|association professionnelle|协会会员|设备商|fournisseur d/i

const NEWS_HOST =
  /(^|\.)((?:mp\.)?weixin\.qq\.com|qq\.com|36kr\.com|sina\.com\.cn|sina\.cn|10jqka\.com\.cn|futunn\.com|eastmoney\.com|sohu\.com|163\.com|thepaper\.cn|caixin\.com|zcqtz\.com|cei\.cn|wabei\.cn|dcment\.cn)$/i

const ARTICLE_PATH = /\/(news|article|articles|bulletin|story|stories|notice|reports?|defaultsite|item|items|roll|zh\/p)\b/i

const CEMENT_NAME =
  /(?<![A-Za-z])((?:Cimento|Cimentos|Cementos|Cement|Ciment|Holcim|Lafarge(?:Holcim)?|Votorantim|InterCement|Polimix|Brennand)(?:\s+[A-Z][\p{Script=Latin}'’.-]{1,}){0,3})(?![A-Za-z])/gu

const LATIN_PAIR = /(?<![A-Za-z])([A-Z][\p{Script=Latin}'’.-]{2,}(?:\s+[A-Z][\p{Script=Latin}'’.-]{2,}){1,3})(?![A-Za-z])/gu

const ZH_NAME = /[\u4e00-\u9fff]{2,8}(?:集团|股份|有限公司|建材)/g

const DROP_LATIN = /^(Brazil|Brasil|Brazilian|Cement|Cimento|Cimentos|Cementos|The|And|Av|Ave|Tel|Fax|Title|Form|News|Home)$/i

const STREET = /^(Av|Ave|Rua|Road|Street|Avenue|Presidente|Eng|Engenheiro)\b/i

const ZH_NOISE = /研究|系列|出海|行业|条件|需要|收购|哪些|证券|银行|基金/

const OPERATOR = /水泥|集团|股份|公司|建材|cimento|cement|ciment|holcim|lafarge|votorantim|intercement/i

const BLOCK_OPERATOR = /证券|银行|基金|微信|喜报|研报|研究|国泰|海通|大摩|摩根|高盛|中信/

export function looksLikeJunkName(name: string): boolean {
  const text = name.trim()
  if (text.length < 2) return true
  if (/^(19|20)\d{2}$/.test(text)) return true
  if (/^\d[\d\s./:-]*$/.test(text)) return true
  if (!/[\p{L}]{2,}/u.test(text)) return true
  if (/^(19|20)\d{2}\b/.test(text) && /年|报告|法律|环境|report|law|news|pdf/i.test(text)) return true
  if (/^(report|pdf|news|untitled|首页|年报|报告|文件|page)$/i.test(text)) return true
  return false
}

export function obviouslyNotCompany(name: string): boolean {
  const text = name.trim()
  if (!text || looksLikeJunkName(text)) return true
  if (HEADLINE.test(text)) return true
  if (/[:：]/.test(text) && text.length > 28) return true
  if (text.split(/\s+/).length >= 14) return true
  return false
}

export function looksLikeHeadline(title: string): boolean {
  const name = title.split(/[|\-–—]/)[0]?.replace(/\s+/g, " ").trim() || ""
  if (!name) return false
  if (HEADLINE.test(name)) return true
  const han = name.match(/[\u4e00-\u9fff]/g)?.length || 0
  return han >= 18
}

export function isArticleUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false
  const host = url.hostname.replace(/^www\./, "")
  if (NEWS_HOST.test(host)) return true
  if (ARTICLE_PATH.test(url.pathname)) return true
  if (/\/(wp-content|uploads|files|fileadmin|default\/files)\//i.test(url.pathname)) return true
  if (/\/n\/\d+\.html/i.test(url.pathname)) return true
  const slug = url.pathname.split("/").pop() || ""
  if (/\.html?$/i.test(slug) && (slug.match(/-/g) || []).length >= 4) return true
  if (/\/(jobs?|careers?|emploi|recrutement|offres?-emploi)\b/i.test(url.pathname)) return true
  if (/(^|\.)(rekrute\.com|indeed\.com|glassdoor\.com|emploi\.ma|linkedin\.com)$/i.test(host)) return true
  return false
}

export function isJobPost(title: string, url: string): boolean {
  return /recrute|recrutement|offre d.?emploi|\bemploi\b|招聘|招工|\bcareers?\b|hiring|job opening/i.test(title) || /\/(jobs?|careers?|emploi|recrutement)\b/i.test(url)
}

export function isNewsMaterial(title: string, url: string): boolean {
  return looksLikeHeadline(title) || isArticleUrl(url)
}

function remember(found: string[], name: string) {
  const trimmed = name.replace(/\s+/g, " ").replace(/[，。,.]+$/g, "").trim()
  if (trimmed.length < 4 || trimmed.length > 60) return
  if (found.some((item) => item.toLowerCase() === trimmed.toLowerCase())) return
  found.push(trimmed)
}

export function leadsFromNews(title: string, extra = ""): string[] {
  const found: string[] = []
  const text = `${title}\n${extra}`
  for (const match of text.matchAll(CEMENT_NAME)) {
    const name = match[1].trim()
    if (!DROP_LATIN.test(name)) remember(found, name)
  }
  for (const match of title.matchAll(LATIN_PAIR)) {
    const name = match[1].trim()
    if (STREET.test(name) || DROP_LATIN.test(name)) continue
    remember(found, name)
  }
  for (const match of title.matchAll(ZH_NAME)) {
    const name = match[0]
    if (ZH_NOISE.test(name)) continue
    remember(found, name)
  }
  return found
    .sort((a, b) => b.length - a.length)
    .filter((name, index, list) => !list.slice(0, index).some((longer) => longer.toLowerCase().includes(name.toLowerCase())))
}

export function operatorLike(name: string): boolean {
  const trimmed = name.trim()
  if (trimmed.length < 4 || BLOCK_OPERATOR.test(trimmed)) return false
  if (/^(水泥|水泥厂|水泥商|水泥企业|建材|公司|企业|集团)$/.test(trimmed)) return false
  return OPERATOR.test(trimmed)
}
