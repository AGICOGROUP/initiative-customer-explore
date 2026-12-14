import { looksLikeHeadline, looksLikeJunkName, obviouslyNotCompany } from "../mining/news"

export type QualifyInput = {
  name: string
  description?: string
  kinds?: string[]
  fromCategory?: boolean
  fromMap?: boolean
  industryHit?: boolean
}

export type QualifyVerdict =
  | { keep: true; kind: "company" | "plant"; reason: string }
  | { keep: false; kind: "drop"; reason: string }

const ORG_IDS = new Set([
  "Q4830453",
  "Q783794",
  "Q6881511",
  "Q891723",
  "Q167037",
  "Q161726",
  "Q83405",
])

const DENY_IDS = new Set([
  "Q5",
  "Q515",
  "Q3957",
  "Q532",
  "Q486972",
  "Q11424",
  "Q482994",
  "Q4167836",
  "Q13442814",
  "Q16521",
  "Q3918",
  "Q33506",
  "Q16970",
])

const DENY_TEXT =
  /\b(museum|musée|musee|disambiguation|machine gun|weapon|album|film|song by|species|university|college|football club|soccer club|video game|television series|river|mountain|asteroid|artwork|memorial|tourism)\b|消歧义|博物馆|大学/i

const CITY_TEXT = /\b(city|town|village|commune|municipality) (in|of)\b|\bcapital city\b/i

const PERSON_TEXT = /\b(born|né|née|footballer|politician|singer|actor|actress|businessman|businesswoman)\b/i

const ORG_TEXT =
  /\b(company|companies|manufacturer|factory|factories|plant|mill|enterprise|corporation|business|firm|subsidiary|dealer|distributor|group|joint[- ]stock|société|societe|entreprise|usine|fabrique|cimenterie|gmbh|sarl|ltd\.?|plc|ag|công ty)\b|公司|企业|集团|工厂|厂/i

const PLANT_TEXT = /\b(industrial|factory|works|plant|mill|usine|cimenterie|quarry|man_made|craft)\b|厂|车间/i

function hasKind(kinds: string[] | undefined, set: Set<string>): boolean {
  return (kinds || []).some((kind) => set.has(kind))
}

export function rejectDirectoryTitle(name: string, description: string): boolean {
  const title = name.trim()
  if (!title) return true
  const titledCompany = /ciment|cement|ciments|holcim|company|société|societe|集团|公司|水泥/i.test(title)
  if (/\b(born|né |née |entrepreneur|homme d'affaires|businessman|politician|footballer)\b/i.test(description) && !titledCompany) {
    return true
  }
  if (title.split(/\s+/).length === 1 && !titledCompany) return true
  const words = title.split(/\s+/).filter((word) => !/^(de|du|des|la|le|les|of|the|and)$/i.test(word))
  const personal = words.length >= 2 && words.length <= 3 && words.every((word) => /^[\p{Lu}][\p{Ll}À-ÿ'’.-]{1,24}$/u.test(word))
  if (personal && !titledCompany) return true
  return false
}

export function qualifyRecord(input: QualifyInput): QualifyVerdict {
  const name = input.name.trim()
  const description = input.description || ""
  const blob = `${name} ${description}`
  if (!name || looksLikeJunkName(name)) return { keep: false, kind: "drop", reason: "这是年份、数字或碎片，不是公司名" }
  if (obviouslyNotCompany(name) || looksLikeHeadline(name)) return { keep: false, kind: "drop", reason: "这是新闻、排行榜、表头或报告，不是公司名" }
  if (/^(category:|list of|liste des|列表)/i.test(name)) return { keep: false, kind: "drop", reason: "这是分类或列表，不是一家公司" }
  if (hasKind(input.kinds, DENY_IDS) && !hasKind(input.kinds, ORG_IDS)) {
    return { keep: false, kind: "drop", reason: "条目类型是人物、城市、作品或机构，不是企业" }
  }
  if (DENY_TEXT.test(blob) && !ORG_TEXT.test(name)) return { keep: false, kind: "drop", reason: "这是博物馆、武器、院校或作品" }
  if (PERSON_TEXT.test(description) && !ORG_TEXT.test(blob)) return { keep: false, kind: "drop", reason: "这是人物条目" }
  if (CITY_TEXT.test(description) && !ORG_TEXT.test(blob)) return { keep: false, kind: "drop", reason: "这是城市或行政区" }
  if (hasKind(input.kinds, ORG_IDS) || ORG_TEXT.test(blob)) {
    return { keep: true, kind: "company", reason: "规则判定为企业" }
  }
  if (input.fromMap && input.industryHit && !DENY_TEXT.test(blob)) {
    return { keep: true, kind: "plant", reason: "地图上对得上行业的厂区或场所" }
  }
  if (input.fromMap && PLANT_TEXT.test(blob) && input.industryHit) {
    return { keep: true, kind: "plant", reason: "地图上的工厂" }
  }
  if (input.fromCategory) return { keep: true, kind: "company", reason: "百科该行业公司分类中的条目" }
  return { keep: false, kind: "drop", reason: "对不上企业或工厂" }
}
