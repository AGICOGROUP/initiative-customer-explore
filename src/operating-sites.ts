import type { Candidate } from "./company-queue";
import { normalized } from "./company-identity";
import { matchesExcerpt, matchingPublicPage } from "./disclosures";
import type { Dossier, OperatingFacility, ResearchInput } from "./domain";
import type { PublicPage } from "./historical-research/evidence";

const activeScope = /(?:实际|当前|目前|正在|现有|在产|在运|已投产).{0,26}(?:生产|运营|粉磨|生产商|厂站)|(?:生产|运营).{0,8}(?:水泥|熟料|粉磨)|\b(?:active cement manufacturers|currently operating|in production|operating (?:producers|plants|mills)|actual production|em opera[cç][aã]o)\b/iu;
const siteScope = /工厂|厂站|厂址|制造|生产|炼厂|粉磨|矿山|nhà máy|xi măng|trạm nghiền|\b(?:plants?|factor(?:y|ies)|manufactur\w*|refiner\w*|mills?|milling|f[aá]bricas?|moagem|usina|c[ei]ment\w*)\b/iu;
const operation = /\b(?:operates|operating|in operation|in production|currently produces|manufactures|commissioned|started production|resumed production|produced|manufactured|opera (?:a|o|uma|um)|em opera[cç][aã]o|em funcionamento|fabrica|produziu|entrou em opera[cç][aã]o|retomou a produ[cç][aã]o|produ[cç][aã]o (?:totalizou|atingiu)|en exploitation|en production|a produit|produce actualmente|operando|en operaci[oó]n)\b|đang (?:sản xuất|hoạt động)|(?:đã|chính thức) (?:vận hành|đi vào hoạt động)|sản lượng thực tế|(?:已|正在|实际|目前|持续|恢复|开始|当期)(?:投入运行|投产|生产|运营)|实际产量|在产|在运/iu;
const closed = /\b(?:no longer operating|is not operating|ceased (?:production|manufacturing)|closed permanently|production (?:suspended|ceased|halted)|(?:temporarily|permanently) closed|retired|mothballed|atividades suspensas|n[aã]o est[aá] em opera[cç][aã]o|desativad[ao]|paralisad[ao]|encerrad[ao])\b|已停产|停产|关停|ngừng (?:hoạt động|sản xuất)/iu;
const project = /\b(?:not yet (?:operating|in operation|in production|operational)|production has not yet begun|under construction|en construction|em constru[cç][aã]o|planned plant|proposed plant)\b|尚未投产|拟建|在建|đang xây dựng|chưa (?:hoạt động|đi vào)/iu;
const trade = /\b(?:only distributes|(?:solely|only) trades|trade only|packaging only|no manufacturing facilities|n[aã]o produz|[eé] distribuidor)\b|仅(?:转运|贸易|经销|分装)/iu;
const documentaryOnly = /\b(?:license|licen[cç]a|permit|licen[cs]e|certification|certificate|certificado|certifica[cç][aã]o|CNAE|company registry|estudo de impacto|proposed|planned)\b|许可|认证|登记|设计产能/iu;
const operationalRecord = /\b(?:actual production|production (?:totaled|reached|of \d)|produ[cç][aã]o (?:totalizou|atingiu)|commenced commercial operations|resumed production|retomou a produ[cç][aã]o|operating since|started production|produced \d|manufactured \d)\b|实际产量|正式投产|恢复生产/iu;
const foreignActor = /\b(?:neighboring|nearby|affiliate|another company)\b|邻厂|关联公司|姐妹公司/iu;
const roleSwitch = /[,，]\s*(?:and|e|et|y|và)\s+(?=[^,，]{0,90}\b(?:ltda|ltd|llc|inc|sarl|gmbh|sas|sa|limited)\b)|\b(?:where|whereas|while|whose|which|onde|enquanto|tandis que|trong khi)\b|实际由|另由|而由/iu;
const passiveOperator = /\b(?:operated by|operator (?:is|was)|operad[ao] por|operador [eé]|exploit[eé]e? par|vận hành bởi)\b|运营(?:方|单位)(?:为|是|[：:])/iu;
const ownerOnly = /\b(?:owns? (?:the )?(?:land|property|site)|land[- ]?owner|land belongs to|propriet[aá]ri[ao] do terreno|propri[eé]taire du terrain|chủ đất)\b|土地所有者|土地权属|拥有土地/iu;
const distinctOperator = /\b(?:and|e|et|y|và)\s+[^,，]{1,75}\b(?:ltda|ltd|llc|inc|sarl|gmbh|sas|sa|limited)\s*[.]?\s*$/iu;
const words = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const typedFacility = /\b(?:integrated|integrada|grinding|moagem|clinker|cl[ií]nquer|mills?|cement plant)\b|一体化|粉磨|熟料|trạm nghiền/iu;
const capacity = /(?:capacity|capacidade|capacit[eé]|产能|công suất)[^.;。；]{0,100}(?:t\/year|t\/ano|t\/a|toneladas? (?:por|ao) ano|tonnes? per year|tấn\/năm|吨[／/]年|万吨)/iu;

// Expand legal-form abbreviations without dropping the legal entity name or any
// differentiating subsidiary number. These tokens only aid matching in a bounded source record.
const legalWords = (name: string) => words(name)
  .replace(/\b(?:ctcp|cong ty cp)\b/gu, "cong ty co phan")
  .replace(/\btnhh\b/gu, "trach nhiem huu han")
  .replace(/\bmtv\b/gu, "mot thanh vien");
const hasPhrase = (text: string, phrase: string) => Boolean(phrase) && (" " + text + " ").includes(" " + phrase + " ");
const vnFacility = /\b(?:nhà máy(?:\s+xi măng)?|trạm nghiền(?:\s+xi măng)?)\s+([\p{L}\p{N}][\p{L}\p{N} -]{2,75}?)(?=\s+(?:thuộc|của|do|sản xuất|đã|hiện|đang|tiếp tục|vận hành|tại)(?=\s|[,.;。]|$)|[,.;。]|$)/iu;
const vnOperatorLink = /\b(?:thuộc|do|của)\s+(?=(?:công ty|ctcp)\b)|\b(?:operated by|operad[ao] por|exploit[eé]e? par)\s+/iu;
const vnConfirmedProduction = /(?<!\p{L})(?:sản xuất\s+(?:(?:được|hơn|gần|khoảng|trên|đạt)\s+)*[\d.,]+\s*(?:(?:nghìn|triệu)\s+)?tấn\s+(?:clinker|clanhke|xi măng)|(?:hiện|đang)\s+vận hành\s+(?:\d+\s+)?(?:dây chuyền|nhà máy|trạm nghiền)|(?:tiếp tục\s+)?duy trì sản xuất\s+ổn định|vận hành liên tục)(?!\p{L})/iu;
const projectedProduction = /\b(?:dự kiến|mục tiêu|kế hoạch sản xuất|sẽ sản xuất|thiết kế|giấy phép|chưa|không|tạm ngừng|dừng sản xuất|đã ngừng|expected to|design capacity|production target|forecast|not operating)\b|设计产能|计划生产|未投产|暂停生产/iu;
const productionMaterial = /\b(?:xi măng|clinker|clanhke|dây chuyền sản xuất|trạm nghiền|cement|grinding)\b|水泥|熟料|粉磨/iu;
const plantShutdown = /\b(?:(?:đã|hiện|tạm)\s+(?:ngừng|dừng)\s+(?:sản xuất|hoạt động)|(?:ngừng|dừng)\s+sản xuất|đóng cửa|ceased (?:production|operations)|stopped (?:production|operating)|(?:was|is)\s+(?:shut down|closed)|production (?:was )?(?:halted|suspended))\b|已停产|关停|停止生产/iu;
const prospectiveClosure = /\b(?:dự kiến|sẽ|có thể|đề xuất|không|will|planned to|may)\s+(?:[\p{L}]+\s+){0,2}(?:ngừng|dừng|đóng cửa|close|stop|shut down)\b|拟停产|计划停产|可能停产/iu;

function recordParts(text: string) {
  return text.split(/\n\s*\n/u).flatMap((paragraph, index) =>
    paragraph.split(/(?<=[.!?。！？])\s+|\n|[;；]\s*/u)
      .map(text => ({ text: text.trim(), paragraph: index })).filter(item => item.text));
}

function productionPeriod(text: string) {
  const years = new Set(text.match(/\b20\d{2}\b/gu));
  if (years.size !== 1) return "";
  const iso = /\b(20\d{2}-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)\b/u.exec(text)?.[1];
  if (iso) return iso;
  const month = /(?:(?:\bngày\s+(\d{1,2})\s+)?\btháng\s+(\d{1,2})|(\d{1,2})\s+tháng đầu)\s+năm\s+(20\d{2})\b/iu.exec(text);
  if (month) return month[4] + "-" + (month[2] ?? month[3]).padStart(2, "0") +
    (month[1] ? "-" + month[1].padStart(2, "0") : "");
  return [...years][0];
}

function compatiblePeriod(reported: string, original: string) {
  return !reported || !original || reported === original ||
    original.startsWith(reported + "-") || reported.startsWith(original + "-");
}

function plantOperator(text: string, plant: string) {
  if (words(vnFacility.exec(text)?.[0]?.trim() ?? "") !== words(plant)) return "";
  const link = vnOperatorLink.exec(text);
  return link ? legalWords(text.slice(link.index + link[0].length)
    .split(/[,.;。]|\s+(?:tiếp tục|hiện|đang|đã|duy trì|vận hành|tại|sản xuất)\s+/iu, 1)[0]) : "";
}

function currentProductionFacts(dossier: Dossier, pages: ReadonlyMap<string, PublicPage>,
  raw: readonly Dossier["facts"][number][]) {
  const eligible = (category: string) => ["相关业务活跃", "业务与设备场景"].includes(category);
  const direct = raw.filter(item => item.kind === "fact" && eligible(item.category) &&
    vnConfirmedProduction.test(item.quote) && (() => {
      const page = matchingPublicPage(pages, item.sourceUrl);
      return page && matchesExcerpt(page, item.quote);
    })());
  return [
    ...[...dossier.facts, ...direct].filter(item => item.kind === "fact" && eligible(item.category))
      .map(item => ({...item, verification: "executor" as const, reviewSubject: dossier.name})),
    ...(dossier.reportEvidence ?? []).filter(item => item.reviewBasis !== "source-report" && eligible(item.category) &&
      (item.scope === "legal_entity" || item.scope === "facility"))
      .map(item => ({...item, verification: item.reviewBasis as NonNullable<OperatingFacility["verification"]>, reviewSubject: item.subject})),
  ];
}

/** Reuse an already checked original and its local operator/plant record. No additional fetch here. */
function locallyAnchoredProduction(candidate: Candidate, dossier: Dossier, pages: ReadonlyMap<string, PublicPage>, asOf: Date,
  raw: readonly Dossier["facts"][number][]) {
  const names = [candidate.name, candidate.discoveryRecord?.legalName, dossier.name].filter(Boolean).map(name => legalWords(name!));
  const company = (text: string) => names.some(name => hasPhrase(legalWords(text), name));
  const siteAliases = (candidate.discoveryRecord?.relationships ?? []).filter(item => item.kind === "site").map(item => item.name);
  const locationParts = (candidate.location ?? "").normalize("NFKC").split(/[,;；、()\/]/u)
    .map(value => value.trim().replace(/^(?:phường|xã|tỉnh|thành phố)\s+/iu, ""))
    .filter(value => words(value).length >= 4 && !/旧址|原址|省$|地址|^(?:tỉnh|km|thôn|kcn)\s+/iu.test(value));
  const anchored: OperatingFacility[] = [];
  const byPage = new Map<string, ReturnType<typeof recordParts>>();
  const partsFor = (page: { url?: string; text: string }) => {
    const key = page.url ?? "";
    let parts = byPage.get(key);
    if (!parts) { parts = recordParts(page.text); byPage.set(key, parts); }
    return parts;
  };
  for (const item of currentProductionFacts(dossier, pages, raw)) {
    if (!company(item.reviewSubject) || !vnConfirmedProduction.test(item.quote) ||
        !productionMaterial.test(item.quote) || projectedProduction.test(item.quote)) continue;
    const page = matchingPublicPage(pages, item.sourceUrl);
    if (page && !matchesExcerpt(page, item.quote)) continue;
    const plant = vnFacility.exec(item.quote)?.[0]?.trim();
    const parts = page ? partsFor(page) : [];
    const matches = parts.map((part, index) => hasPhrase(words(part.text), words(item.quote)) ? index : -1).filter(i => i >= 0);
    if (matches.length > 1) continue;
    const at = matches[0] ?? -1;
    const productionRecord = parts[at];
    const nearby = at >= 0 ? parts.slice(Math.max(0, at - 2), at + 1)
      .filter(part => part.paragraph === productionRecord.paragraph).map(part => part.text) : [];
    const preceding = parts[at - 1];
    if (plant && preceding && !nearby.some(quote => plantOperator(quote, plant)) && plantOperator(preceding.text, plant))
      nearby.unshift(preceding.text);
    const submittedAnchor = "entityQuote" in item ? item.entityQuote : undefined;
    if (!page && submittedAnchor && item.verification === "executor")
      nearby.push(submittedAnchor);
    if (company(item.quote)) nearby.push(item.quote);
    // Resolve the operator before comparing its name to the candidate. Never
    // skip a nearer same-plant operator in search of the name we expected.
    const link = plant && [...nearby].reverse().map(quote => ({quote, entity: plantOperator(quote, plant)}))
      .find(entry => entry.entity);
    const entities = plant ? new Set(nearby.map(quote => plantOperator(quote, plant)).filter(Boolean)) : new Set<string>();
    const sameRecord = nearby.find(anchor => company(anchor) && locationParts.some(place => hasPhrase(words(anchor), words(place))) &&
      (plant ? hasPhrase(words(anchor), words(plant)) : company(item.quote) && anchor === item.quote));
    const conflict = Boolean(link && (!names.includes(link.entity) || entities.size > 1));
    const operatorQuote = link ? link.quote : sameRecord;
    const site = siteAliases.find(alias => hasPhrase(words(item.quote), words(alias))) || plant ||
      locationParts.find(place => operatorQuote && hasPhrase(words(operatorQuote), words(place)));
    if (!site || !operatorQuote) continue;
    const fromQuote = productionPeriod(item.quote);
    const fromRecord = productionRecord && productionPeriod(productionRecord.text);
    const originalDate = fromQuote || fromRecord || "";
    const reported = item.eventDate.split("/").at(-1) || "";
    const base = { id: normalized(site), site, date: originalDate, sourceUrl: item.sourceUrl,
      quote: item.quote, operatorQuote, verification: item.verification, process: item.quote.match(typedFacility)?.[0] ?? "",
      capacity: item.quote.match(capacity)?.[0] ?? "" };
    if (conflict || !originalDate || !compatiblePeriod(reported, originalDate)) {
      anchored.push({ ...base, status: "pending", statusReason: conflict ? "operator_conflict" : "production_date_conflict" });
      continue;
    }
    if (!/^20\d{2}(?:-\d{2}(?:-\d{2})?)?$/u.test(originalDate)) continue;
    const day = (originalDate + "-01-01").slice(0, 10);
    const checkedDate = new Date(day + "T00:00:00Z");
    if (!Number.isFinite(checkedDate.valueOf()) || checkedDate.toISOString().slice(0, 10) !== day) continue;
    const cutoff = (asOf.getUTCFullYear() - 2) + asOf.toISOString().slice(4, 10);
    if (day < cutoff || day > asOf.toISOString().slice(0, 10)) continue;
    const shutdowns = plant ? [...new Set(pages.values())].flatMap(original => partsFor(original).flatMap(({text}) => {
      const samePlant = words(vnFacility.exec(text)?.[0]?.trim() ?? "") === words(plant);
      if (!samePlant || !plantShutdown.test(text) || prospectiveClosure.test(text) ||
          (original !== page && !company(text) && !names.includes(plantOperator(text, plant)))) return [];
      const date = productionPeriod(text);
      const dateDay = date && (date + "-01-01").slice(0, 10);
      return !date || (dateDay <= asOf.toISOString().slice(0, 10) &&
        (date >= originalDate || compatiblePeriod(date, originalDate))) ?
        [{ ...base, status: "closed" as const, statusReason: "shutdown" as const, date, quote: text, sourceUrl: original.url }] : [];
    })) : [];
    anchored.push({ ...base, status: "operating" }, ...shutdowns);
  }
  return anchored;
}

export const requiresOperatingSites = (input: ResearchInput) => !input.workflow &&
  siteScope.test(input.product + " " + input.type) && activeScope.test(input.type + " " + input.notes);

function attributedOperation(quote: string, companyNames: string[]) {
  const clauses = quote.split(roleSwitch);
  return clauses.some(clause => {
    const action = operation.exec(clause);
    if (!action) return false;
    const actor = clause.slice(0, action.index);
    const ownership = ownerOnly.exec(actor);
    const before = words(ownership && distinctOperator.test(actor.slice(ownership.index))
      ? actor.slice(ownership.index) : actor);
    const after = words(clause.slice(action.index + action[0].length));
    const explicit = passiveOperator.exec(clause);
    if (explicit) {
      const operator = words(clause.slice(explicit.index + explicit[0].length));
      return companyNames.some(name => (" " + operator + " ").startsWith(" " + name + " "));
    }
    if (ownerOnly.test(clause) && companyNames.some(name => (" " + after + " ").includes(" " + name + " ")))
      return false;
    return companyNames.some(name => (" " + before + " ").includes(" " + name + " "));
  });
}

function facilityStatus(quote: string, companyNames: string[]): OperatingFacility["status"] {
  if (closed.test(quote)) return "closed";
  if (project.test(quote)) return "project";
  if (trade.test(quote)) return "non_production";
  if (attributedOperation(quote, companyNames) && !foreignActor.test(quote) &&
      (!documentaryOnly.test(quote) || operationalRecord.test(quote))) return "operating";
  return "pending";
}

export function facilityEvidence(candidate: Candidate, dossier?: Dossier, pages: ReadonlyMap<string, PublicPage> = new Map(),
  asOf = new Date(), raw: readonly Dossier["facts"][number][] = []): OperatingFacility[] {
  const roots = [candidate.name, candidate.discoveryRecord?.legalName, dossier?.name]
    .flatMap(value => value && normalized(value).length > 2 ? [normalized(value)] : []);
  const companyNames = [candidate.name, candidate.discoveryRecord?.legalName, dossier?.name]
    .flatMap(value => value && normalized(value).length > 2 ? [words(value)] : []);
  const named = (quote: string) => companyNames.some(name => (" " + words(quote) + " ").includes(" " + name + " "));
  const relationships = candidate.discoveryRecord?.relationships ?? [];
  const location = [...new Set([candidate.location, ...relationships.filter(item => item.kind === "site").map(item => item.name)]
    .filter((place): place is string => Boolean(place && normalized(place).length > 2)))];
  const evidence = [
    ...(candidate.discoveryRecord?.evidence ?? []).filter(item => item.basis === "original" && item.supports !== "identity"),
    ...(dossier?.facts ?? []).filter(item => item.kind === "fact" && ["相关业务活跃", "主体与地点", "业务与设备场景"].includes(item.category)),
    ...(dossier?.disclosures ?? []).filter(item => item.field === "activity" && !item.scope &&
      roots.includes(normalized(item.subject))),
  ];
  const registry = candidate.discoveryRecord?.registry ?? "";
  const identifier = candidate.discoveryRecord?.registrationId ?? "";
  const places = location.length ? location : [dossier?.city ?? ""];
  const records = new Map<string, OperatingFacility[]>();
  for (const item of evidence) {
    if (!item.sourceUrl || !named(item.quote)) continue;
    const clauses = item.quote.split(/(?:[。;；!?]|\n\s*\n|\.(?=\s+[A-ZÀ-ÖØ-Þ]\w{2,}))/u);
    for (const clause of clauses.filter(named)) {
      const status = facilityStatus(clause, companyNames);
      const matched = places.filter(place => place ? normalized(clause).includes(normalized(place)) : siteScope.test(clause));
      const namedSites = matched.filter(place => relationships.some(item => item.kind === "site" &&
        item.name === place && place !== candidate.location));
      const attributed = namedSites.length ? namedSites : matched;
      const bound = attributed.length ? attributed : status === "operating" ? [] : places.length === 1 ? places : [];
      for (const site of bound) {
        if (!site) continue;
        const date = "eventDate" in item ? item.eventDate ?? "" : "";
        const id = [normalized(registry), normalized(identifier).slice(0, /cnpj/iu.test(registry) ? 8 : undefined),
          normalized(site)].filter(Boolean).join(":") || normalized(site);
        const record = { id, site, status, date, process: clause.match(typedFacility)?.[0] ?? "", capacity: clause.match(capacity)?.[0] ?? "",
          sourceUrl: item.sourceUrl, quote: clause.trim() };
        const list = records.get(id) ?? [];
        list.push(record);
        records.set(id, list);
      }
    }
  }
  if (dossier) for (const site of locallyAnchoredProduction(candidate, dossier, pages, asOf, raw)) {
    const matching = [...records.entries()].find(([, items]) =>
      normalized(items[0].site) === normalized(site.site) ||
      items.some(item => item.sourceUrl === site.sourceUrl &&
        normalized(vnFacility.exec(item.quote)?.[0] ?? "") === normalized(site.site)));
    const key = matching?.[0] ?? site.id;
    records.set(key, [...(matching?.[1] ?? []), { ...site, id: key }]);
  }
  return [...records.values()].map(items => {
    const active = items.filter(item => item.status === "operating").sort((a, b) => b.date.localeCompare(a.date))[0];
    const boundBlock = items.filter(item => item.statusReason).sort((a, b) =>
      Number(b.status === "closed") - Number(a.status === "closed") || b.date.localeCompare(a.date))[0];
    if (boundBlock && (!active?.verification || !boundBlock.date || !active.date || active.date <= boundBlock.date)) return boundBlock;
    const held = items.filter(item => item.status !== "operating" && item.status !== "pending")
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    return active && (!held || Boolean(active.date && held.date && active.date > held.date)) ? active : held ?? items[0];
  });
}

export const operatingSites = (candidate: Candidate, dossier?: Dossier) =>
  facilityEvidence(candidate, dossier).filter(item => item.status === "operating");

export function operatingQualification(candidate: Candidate, dossier: Dossier,
  pages: ReadonlyMap<string, PublicPage>, allowRecovery: boolean, asOf = new Date(),
  raw: readonly Dossier["facts"][number][] = []) {
  const facilities = facilityEvidence(candidate, dossier, pages, asOf, raw);
  const operating = facilities.filter(item => item.status === "operating");
  const conflicting = dossier.gaps.some(gap => {
    if (gap.status !== "信息冲突") return false;
    if (gap.category === "相关业务活跃" || gap.category === "业务与设备场景") return true;
    if (gap.category !== "主体与地点") return false;
    const recordsOnly = /门牌|邮编|办公室|历史总部|登记地址|登记证版本|许可日期|postal code|street number|office address|registered address/iu.test(gap.detail);
    const disputedOperator = /同名|异主体|归属|运营商|不同法人|税号.{0,8}(?:冲突|不一致)|登记号.{0,8}(?:冲突|不一致)|different (?:operator|legal entit)|identity conflict|conflicting legal operator/iu.test(gap.detail);
    return !recordsOnly || disputedOperator;
  });
  const proved = operating.find(site => site.verification && site.operatorQuote);
  const namesMatch = legalWords(candidate.discoveryRecord?.legalName || candidate.name) === legalWords(dossier.name);
  const recovered = allowRecovery && namesMatch && !conflicting && dossier.match === "pending" && Boolean(proved);
  return { facilities, operating, recovered, proof: recovered ? proved : undefined };
}

export const operatingSiteInstructions = "按实际在产盘点。先查覆盖多个厂站的协会、主管机关或行业地图，再沿许可或当期认证的厂号/地址反查各厂实际运营原文。对照业主近期生产、交易所投产/复产、监管现场或有日期的产量。认证、登记、许可、设计能力各只证明原文所列内容；仅有这些时不能作实际在产依据。以厂址、城市、工艺和实际经营法人回传，列出法定主体、运营厂站、品牌、母集团、旧名或收购关系。不同厂站保留，按同一法人归并；另存转运、历史停产、在建及不明状态，某厂停产不能覆盖另一厂的证实运营。只读摘要或厂站归属不明则待核。";
