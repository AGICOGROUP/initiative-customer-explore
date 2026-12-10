import { protectResearchText } from "./research-privacy";
import { disclosureSourceKey, matchingPublicPage, matchesExcerpt, sourceRecordSupports } from "./disclosures";
import { legalName } from "./company-identity";
import { researchDossierSchema, type ContactFollowup, type FirstCompanyReport, type ResearchInput, type ResearchSubmission, type ReviewedReportEntry } from "./domain";
import type { Candidate } from "./company-queue";

function numbers(value: string) {
  const normalized = value.normalize("NFKC")
    .replace(/[٠-٩]/gu, char => String(char.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/gu, char => String(char.charCodeAt(0) - 0x6f0));
  return (normalized.match(/\d+(?:[.,٫٬]\d+)*/gu) ?? []).map(token =>
    token.replace(/[,٫](?=\d{1,2}$)/u, "."));
}

// Formal rows can retain the source numbers without endorsing a translation,
// exchange rate, period, or arithmetic transformation the excerpt doesn't prove.
export function numberSupport(text: string, original: string) {
  const source = new Set(numbers(original));
  return numbers(text).every(number => source.has(number)) &&
    (!/[万億亿]/u.test(text) || /[万億亿]/u.test(original));
}

const offerSource = /\b(?:devis (?:estimatif|quantitatif)|quotation|pro forma invoice|supplier offer|offre (?:commerciale|technique)|cotac[aã]o|presupuesto comercial)\b|报价单|预算报价/u;
const commissioned = /\b(?:commissioned|purchase order issued|order awarded|mis en service|march[eé] attribu[eé]|bon de commande sign[eé])\b|正式投产|订单已签|合同已授标/iu;

const companyForms = (value: string) => normalizedPhrase(value).replace(/\b(?:ctcp|cong ty cp)\b/gu, "cong ty co phan")
  .replace(/\btnhh\b/gu, "trach nhiem huu han").replace(/\bmtv\b/gu, "mot thanh vien");

export function equivalentCompany(a: string, b: string) {
  const comparable = (name: string) => companyForms(name.normalize("NFKC").replace(/\([^)]*\)/gu, "")
    .replace(/\b(?:s[ .]*a[ .]*r[ .]*l|s[ .]*a[ .]*s|s[ .]*a|limited|ltd|llc)\.?$/iu, ""));
  if (comparable(a) && comparable(a) === comparable(b)) return true;
  const core = (name: string) => comparable(name).split(/[^\p{L}\p{N}]+/u)
    .filter(word => word && !/^(?:de|du|des|da|do|la|del)$/iu.test(word));
  const left = core(a), right = core(b);
  return left.length >= 2 && left.join(" ") === right.join(" ");
}

const workChannel = /^(?:[^\s@]+@[^\s@]+\.[^\s@]+|\+?[\d ().–-]{7,})$/u;
const officeCue = /\b(?:telephone|t[eé]l|phone|switchboard|contact|courriel|e-?mail|reception|telefone|telefon)\b|总机|电话|企业邮箱|电子邮件|هاتف|اتصل/iu;
const referralCue = /\b(?:investor relations|relations investisseurs|contact ir|ir@|inquiries from shareholders)\b|投资者关系|集团转介/iu;
const registryCue = /\b(?:registered contact number|filing phone|telephone declare|t[eé]l[eé]phone d[eé]clar[eé])\b|备案电话|登记电话/iu;
const contactLabels = /\b(?:fax|facsimil[eé]|t[eé]l[eé]copie|telephone|t[eé]l|phone|contact)\b|传真|总机|电话/giu;
const normalizedPhrase = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const namesCompany = (quote: string, company: string) =>
  !!companyForms(company) && (" " + companyForms(quote) + " ").includes(" " + companyForms(company) + " ");

export function contactUse(quote: string, value: string, purpose: string) {
  const position = quote.indexOf(value);
  const previousLabels = position >= 0 ? [...quote.slice(0,position).matchAll(contactLabels)] : [];
  if (/fax|facsimil|copie|传真/iu.test(previousLabels.at(-1)?.[0] ?? "")) return "机构刊载传真（非总机）";
  if (registryCue.test(quote)) return "备案电话（用途以刊载原文为准）";
  if (referralCue.test(quote + " " + purpose)) return "投资者关系或集团转介（非采购）";
  return "";
}

export function projectFirstReport(report: FirstCompanyReport, candidate: Candidate, input: ResearchInput): ResearchSubmission {
  const sameCompany = equivalentCompany(report.name, candidate.name);
  const read = new Set(report.reviews.filter(item => item.outcome === "read" &&
    !/search snippet|摘要|snippet|trecho do resultado/iu.test(item.detail)).map(item => disclosureSourceKey(item.url)).filter(Boolean));
  const admitted = [];
  for (const item of report.findings) {
    if (!sameCompany || !equivalentCompany(item.subject, report.name) || !item.claim.trim() || !item.quote.trim() ||
        !read.has(disclosureSourceKey(item.sourceUrl))) continue;
    const original = [item.quote, item.contextQuote].filter(Boolean).join(" ");
    if (item.category === "项目与采购角色" && offerSource.test(original.toLowerCase()) && !commissioned.test(original)) continue;
    admitted.push(item);
  }
  const disclosures = admitted.flatMap(item => {
    const field = item.disclosure;
    if (!field || item.scope === "group" && field.field !== "relatedOffice") return [];
    const nature = field.field === "office" ? contactUse(item.quote, field.value, field.purpose) : "";
    return [{ ...field,
      field: nature.includes("传真") || nature.includes("备案") ? "profileFact" as const : field.field,
      purpose: [nature, field.purpose].filter(Boolean).join(" · "),
      quote: item.quote, entityQuote: item.entityQuote, contextQuote: item.contextQuote,
      recordKey: item.recordKey, sourceUrl: item.sourceUrl, subject: item.subject, originalRead: true as const }];
  });
  const contacts = disclosures.flatMap(item => {
    if (item.field !== "office" || !workChannel.test(item.value.trim()) ||
        !item.quote.includes(item.value.trim()) || !namesCompany(item.quote,item.subject) ||
        !officeCue.test(item.quote) || referralCue.test(item.quote + " " + item.purpose)) return [];
    return [{ name: "", role: item.purpose, channel: item.value, kind: "general" as const,
      sourceUrl: item.sourceUrl, status: "机构刊载渠道 · 未实拨或未测送达" }];
  });
  const factCandidates = new Map<string, { fact: ResearchSubmission["facts"][number]; supported: boolean }>();
  for (const item of admitted) {
    const {category,claim,sourceUrl,quote,eventDate,entityQuote,contextQuote,recordKey,scope,period} = item;
    const original = [quote,entityQuote,contextQuote].filter(Boolean).join(" / ");
    const supported = numberSupport(claim, original);
    const verifiedPeriod = period && numberSupport(period, original) ? period : "";
    const scopeLabel = { legal_entity: "法人", group: "集团口径", facility: "厂站口径", project: "项目口径" }[scope];
    const key = JSON.stringify([category, sourceUrl, quote, scope, contextQuote ?? ""]);
    if (factCandidates.get(key)?.supported) continue;
    const rawValue = item.disclosure?.value;
    const sourceValue = rawValue && original.includes(rawValue) && !claim.includes(rawValue) ? "来源原值 " + rawValue : "";
    const statement = supported ? [claim, sourceValue] : ["数值或解释待复核", "来源原文 " + quote];
    const fact = {
      category, claim: [...statement, scopeLabel, verifiedPeriod && !claim.includes(verifiedPeriod) ? "期间 " + verifiedPeriod : ""]
        .filter(Boolean).join(" · "), sourceUrl, quote,
      eventDate: eventDate && numberSupport(eventDate, original) ? eventDate : "",
      entityQuote, contextQuote, recordKey, kind: "fact" as const,
    };
    if (!factCandidates.has(key) || supported) factCandidates.set(key, {fact,supported});
  }
  const facts = [...factCandidates.values()].map(({fact}) => fact);
  const people = disclosures.filter(item => item.field === "role" && item.name.trim()).map(item =>
    ({ name: item.name, role: item.value, sourceUrl: item.sourceUrl, quote: item.quote }));
  const addresses = disclosures.filter(item => item.field === "address").map(item =>
    ({ type: item.purpose, address: item.value, sourceUrl: item.sourceUrl }));
  const website = disclosures.find(item => item.field === "website");
  return researchDossierSchema.parse({
    name: sameCompany ? report.name : candidate.name, aliases: sameCompany ? report.aliases : [],
    city: sameCompany && admitted.some(item => item.category === "主体与地点") ? report.city : "",
    country: input.country, fit: "",
    match: "pending", depth: "incomplete", identityEvidence: "", business: "", size: "", activity: "", lastActivityDate: "",
    website: website?.value ?? "", websiteEvidence: { sourceUrl: website?.sourceUrl ?? "", quote: website?.quote ?? "" },
    addresses, contacts, people, facts, disclosures, gaps: report.gaps, sourceReads: report.reviews,
    procurementRole: "", opportunity: "", opportunityBasis: null, score: null, grade: "待评估", assessmentQuotes: [],
    reasons: [], tags: [], suggestion: "", publicReport: report,
  });
}

type ReportPage = { text: string; title?: string; url?: string };

export function reviewCompanyReport(report: FirstCompanyReport, candidate: Candidate,
  pages: ReadonlyMap<string, ReportPage>): ReviewedReportEntry[] {
  if (!equivalentCompany(report.name, candidate.name)) return [];
  const reads = new Set(report.reviews.filter(item => item.outcome === "read" &&
    !/search snippet|摘要|snippet|trecho do resultado/iu.test(item.detail)).map(item => disclosureSourceKey(item.url)));
  const seen = new Set<string>();
  return report.findings.flatMap((item,index) => {
    const key = disclosureSourceKey(item.sourceUrl);
    const sameSubject = equivalentCompany(item.subject, report.name);
    if (!key || !reads.has(key) || (!sameSubject && item.scope !== "group")) return [];
    const page = matchingPublicPage(pages, item.sourceUrl);
    if (!item.quote.trim() || !page || !matchesExcerpt({ text: page.text }, item.quote)) return [];
    const context = item.contextQuote?.trim() ?? "";
    const quotedRow = context.split(/\r?\n/u).some(line => namesCompany(line,item.subject) &&
      normalizedPhrase(line).includes(normalizedPhrase(item.quote)));
    const sharedRecord = item.recordKey?.trim() && item.entityQuote?.includes(item.recordKey) &&
      item.quote.includes(item.recordKey);
    const samePassage = context && item.entityQuote?.trim() && (quotedRow || sharedRecord) &&
      namesCompany(item.entityQuote, item.subject) && matchesExcerpt({ text: page.text }, context) &&
      normalizedPhrase(context).includes(normalizedPhrase(item.entityQuote)) &&
      normalizedPhrase(context).includes(normalizedPhrase(item.quote));
    const quoteText = normalizedPhrase(item.quote);
    const subjectNames = (value: string) => namesCompany(value,item.subject) || namesCompany(value,candidate.name);
    const actualSentence = quoteText.length >= 16 ? page.text.split(/(?<=[.!?。;])\s+|[\r\n]+/u).find(sentence =>
      sentence.length <= 760 && subjectNames(sentence) &&
      namesCompany(sentence,candidate.name) && normalizedPhrase(sentence).includes(quoteText)) : undefined;
    if (!sameSubject && (!actualSentence || !namesCompany(actualSentence,item.subject))) return [];
    const role = item.disclosure?.field === "role" ? item.disclosure : undefined;
    const anchoredRole = role && role.name.trim() && item.entityQuote &&
      normalizedPhrase(item.quote).includes(normalizedPhrase(role.name)) &&
      normalizedPhrase(item.quote).includes(normalizedPhrase(role.value)) &&
      sourceRecordSupports(page, item.sourceUrl, item.subject, item.quote, item.entityQuote, context, item.recordKey);
    if (!namesCompany(item.quote,item.subject) && !namesCompany(item.quote,candidate.name) &&
        !samePassage && !actualSentence && !anchoredRole) return [];
    const original = samePassage ? context : actualSentence ?? item.quote;
    const jointScope = /\b(?:et de|ainsi que|and of)\b/iu.test(original) &&
      /acqui|transaction|contr[oô]le|cession|joint|combined/iu.test(original);
    if (/\b(?:private address|home address|passport|Num[eé]ro de passeport|domicile priv[eé])\b|私人住址|私人证件/iu.test(original)) return [];
    if (item.category === "项目与采购角色" && offerSource.test(original.toLowerCase()) && !commissioned.test(original)) return [];
    const kind = item.disclosure;
    const channelField = kind && ["office","relatedOffice","workPhone","workEmail"].includes(kind.field);
    // Individual channels and group referrals still need the stricter dedicated field rules.
    if (channelField && (kind.field !== "office" || item.scope !== "legal_entity")) return [];
    const value = kind?.value.trim();
    if (kind?.field === "office" &&
        (!value || !workChannel.test(value) || !original.includes(value) || !officeCue.test(original))) return [];
    const nature = kind?.field === "office" && value ? contactUse(original,value,kind.purpose) : "";
    const phrase = normalizedPhrase(item.quote);
    const identity = [key,phrase,item.scope,kind?.field??"",value??""].join("|");
    if (seen.has(identity)) return [];
    seen.add(identity);
    const {disclosure: _raw,...entry} = item;
    const claim = !jointScope && item.claim.trim() && numberSupport(item.claim,original) ?
      item.claim : "来源原文 " + original.trim();
    return [{...entry,claim,finding:index+1,reviewBasis:"executor" as const,scope:jointScope ? "group" as const : entry.scope,
      period:item.period && numberSupport(item.period,original) ? item.period : "",
      eventDate:item.eventDate && numberSupport(item.eventDate,original) ? item.eventDate : "",
      field:jointScope ? undefined : kind?.field,value:!jointScope && value && original.includes(value) ? value : undefined,
      purpose:[jointScope ? "联合交易原文，不归为单一法人数值" : "",nature,kind?.purpose].filter(Boolean).join(" · ")}];
  });
}



/** Preserve the researcher's attributed narrative independently of typed field extraction. */
export function citedCompanyReport(report: FirstCompanyReport, companyName: string) {
  if (!equivalentCompany(report.name, companyName)) return [];
  const read = new Set(report.reviews.filter(review => review.outcome === "read" &&
    !/search snippet|摘要|snippet|trecho do resultado/iu.test(review.detail)).map(review => disclosureSourceKey(review.url)));
  const anchored = new Set(report.findings.filter(item => item.quote.trim() &&
    (equivalentCompany(item.subject, report.name) ||
     item.scope === "project" && item.entityQuote && namesCompany(item.entityQuote, item.subject) &&
       namesCompany(item.claim, report.name)))
    .map(item => disclosureSourceKey(item.sourceUrl)).filter(key => key && read.has(key)));
  const markdownLink = /\[([^\]\r\n]{1,220})\]\((https?:\/\/[^\s)]+)\)/gu;
  return report.report.split(/\r?\n[ \t]*\r?\n/u).flatMap(paragraph => {
    const sources = new Map<string, { sourceUrl: string; title: string }>();
    for (const [, title, sourceUrl] of paragraph.matchAll(markdownLink)) {
      const key = disclosureSourceKey(sourceUrl);
      if (key && read.has(key) && protectResearchText(sourceUrl) === sourceUrl)
        sources.set(key, { sourceUrl, title: protectResearchText(title) });
    }
    if (![...sources.keys()].some(key => anchored.has(key))) return [];
    // Only the dedicated contact fields may expose a specific work email or phone.
    const text = protectResearchText(paragraph.replace(markdownLink, ""))
      .replace(/https?:\/\/[^\s，。；]+/giu, "").replace(/[^\s,;，；：、<>()]+@[^\s,;，；：、<>()]+/gu, "[邮箱见联系字段]")
      .replace(/(?<![\p{L}\d])(?:\+\d{1,3}[ .-]*[\d ().-]{7,18}\d|0[1-9](?:[ .-]*\d){8})(?!\d)/gu, "[电话见联系字段]")
      .trim();
    return text ? [{ text, sources: [...sources.values()] }] : [];
  });
}


export function citedCompanyFollowup(first: FirstCompanyReport, followup: ContactFollowup, companyName: string) {
  if (!followup.narrative?.trim()) return [];
  return citedCompanyReport({
    ...first,
    report: followup.narrative,
    reviews: [...first.reviews, ...followup.reviews],
    findings: [...first.findings, ...followup.facts.filter(fact => fact.kind === "fact" &&
      namesCompany([fact.quote, fact.entityQuote, fact.contextQuote].filter(Boolean).join(" "), companyName)).map(({ kind: _kind, ...fact }) => ({
      ...fact, subject: first.name, scope: "legal_entity" as const, period: "", disclosure: null,
    })), ...(followup.disclosures ?? []).filter(item => item.originalRead).map(item => ({
      ...item, claim: item.purpose || item.value, category: "主体与地点" as const, eventDate: item.eventDate ?? "",
      scope: "legal_entity" as const, period: "", disclosure: item,
    }))],
  }, companyName);
}


export function sourceReportedOffice(report: FirstCompanyReport, companyName: string): ReviewedReportEntry[] {
  if (!equivalentCompany(report.name, companyName)) return [];
  const reads = new Set(report.reviews.filter(item => item.outcome === "read" &&
    !/摘要|snippet/iu.test(item.detail)).map(item => disclosureSourceKey(item.url)));
  const groupContext = report.findings.filter(item => equivalentCompany(item.subject, report.name) &&
    item.category === "主体与地点" && reads.has(disclosureSourceKey(item.sourceUrl)) &&
    /控股|母公司|收购|holdings|subsidiary|acqui|filiale/iu.test(item.claim));
  const offices = report.findings.flatMap(item => {
    const field = item.disclosure;
    if (!field || !["office","workPhone","workEmail"].includes(field.field) ||
        !reads.has(disclosureSourceKey(item.sourceUrl)) || !item.quote.includes(field.value.trim()) ||
        !field.value.trim() || !(workChannel.test(field.value.trim()) ||
          /^\+[\d .-]{8,20}\s*(?:à|–|to)\s*\d{1,4}$/iu.test(field.value.trim()))) return [];
    const original = [item.quote,item.entityQuote,item.contextQuote].filter(Boolean).join(" ");
    const context = [original,field.purpose].join(" ");
    if (protectResearchText(context) !== context || /recrut|privacy|priv[eé]|emploi|postuler|招聘|求职|隐私|传真|fax/iu.test(context)) return [];
    const own = equivalentCompany(item.subject, report.name) && item.scope === "legal_entity";
    const affiliated = item.scope === "group" && groupContext.some(row =>
      namesCompany(row.claim,item.subject) && namesCompany([row.quote,row.contextQuote,row.entityQuote].filter(Boolean).join(" "),report.name));
    if ((!own && !affiliated) || field.name.trim() && !equivalentCompany(field.name,item.subject)) return [];
    const roleLabel = /企业|机构|公开|总部|集团|部门|通用|客服|商业|投资者|投资关系|switchboard|investor relations|head office|general inquiries|commercial|standard|si[eè]ge|contact/iu;
    const origin = item.quote.includes("@") ? item.quote.slice(0,item.quote.indexOf("@")) : "";
    const genericMailbox = /(?:^|\b)(?:contact|office|info|sales|support|service|hello|commercial|export|ri-contact)$/iu.test(origin.trim());
    if (!roleLabel.test(field.purpose) || (!officeCue.test(original) && !genericMailbox)) return [];
    const {disclosure: _field, ...base}=item;
    return [{...base,field:own?"office" as const:"relatedOffice" as const,value:field.value.trim(),
      purpose:[affiliated ? item.subject : "",field.purpose, "来源刊载，未实拨或未测送达"].filter(Boolean).join(" · "),
      reviewBasis:"source-report" as const}];
  });
  const groupPages = new Map<string, ReviewedReportEntry>();
  for (const item of offices) {
    if (item.field !== "relatedOffice" || !namesCompany(item.entityQuote ?? "",item.subject)) continue;
    const url = disclosureSourceKey(item.sourceUrl);
    if (url) groupPages.set(url,{...item, value:url, purpose:item.subject+" · 集团公开联系原页"});
  }
  return [...offices, ...groupPages.values()];
}
