import type { Dossier, ResearchSubmission } from "./domain";
import { disclosureSourceKey } from "./disclosures";
import { protectResearchText } from "./research-privacy";

const routes = [
  { group: "登记与法律状态",
    cue: /注册|商事|登记|存续|在业|公报|税号|资本|registry|register|incorporat|legal form|bulletin officiel|immatricul|statut|actif|raz[aã]o social|registre/iu,
    demand: "核对同一登记主体、法定类型、成立/创设/变更各自日期、登记识别号和目录状态；实际经营单独取证。" },
  { group: "母子公司与股权交易",
    cue: /股东|股权|控股|收购|交割|增资|ownership|shareholder|stake|acquisition|actionnaire|share capital|d[ée]tien|rachat/iu,
    demand: "沿交易通稿、披露报告及相关页补最终集团、具体子公司比例或合计金额、签约和交割时点。" },
  { group: "法人财务与历年产能",
    cue: /财报|营收|利润|产能|吨|水泥线|厂址|财务|financial|annual report|report annuel|rapport annuel|chiffre d.aff|capacity|capacit|tonne|clinker/iu,
    demand: "从同一报告核目标法人财务项目、期间/单位及规模；不同工厂、不同产品和年代的产能分别写。" },
  { group: "项目设备与采购角色",
    cue: /项目|采购|设备|产线|工厂|扩建|改造|许可|招标|project|equipment|commission|tender|permi|travaux|usine|construction/iu,
    demand: "找实际项目号、现场产线及设备细目，分开许可、签约、投产和开口采购，记录本企业在其中的职责。" },
  { group: "企业与集团公开渠道",
    cue: /官网|联系|邮箱|电话|总机|母公司|部门|contact|switchboard|commercial|investor relations|standard|mail|t[ée]l[ée]phone|annuaire/iu,
    demand: "复核已知企业或集团联系页、协会和公开名录，按主体、部门、日期辨认每一项电话和邮箱，个人直联另核。" },
] as const;

const observedText = (claim: string, quote: string) => [claim, quote].filter(Boolean).join(" ");
const publicOriginal = (value: string) => {
  const key = disclosureSourceKey(value);
  if (!key) return "";
  const url = new URL(key);
  return /(?:^|\.)(?:google|bing|yahoo)\.[a-z.]+$/iu.test(url.hostname) && /^\/search(?:\/|$)/iu.test(url.pathname) ? "" : key;
};

/** Find actionable lookups for missing public fields, not evidence or an admission test. */
export function profileGapRoutes(dossier: Dossier, receipt: ResearchSubmission) {
  const positiveFacts = [...dossier.facts.filter(f => f.kind === "fact"), ...(dossier.sourceFacts ?? [])];
  const visibleFields = new Set((dossier.disclosures ?? []).map(item => item.field));
  const visibleText = [...positiveFacts.map(fact => observedText(fact.claim, fact.quote)),
    ...(dossier.disclosures ?? []).map(item => observedText(item.purpose, item.quote))].join(" ");
  const corpChannels = dossier.contacts.filter(c => c.kind !== "person").map(c => c.channel.trim());
  const sourceReviews = (receipt.sourceReads ?? []).filter(item => !/摘要|snippet|trecho do resultado/iu.test(item.detail));
  const read = new Set(sourceReviews.filter(item => item.outcome === "read").map(item => publicOriginal(item.url)));
  const hints = [
    ...receipt.facts.filter(fact => fact.kind === "fact" && read.has(publicOriginal(fact.sourceUrl)))
      .map(fact => ({url: fact.sourceUrl, clue: observedText(fact.claim, fact.quote)})),
    ...(receipt.disclosures ?? []).filter(item => read.has(publicOriginal(item.sourceUrl)))
      .map(item => ({url: item.sourceUrl, clue: observedText(item.purpose, item.quote)})),
    ...sourceReviews.map(item => ({url: item.url, clue: item.detail})),
    ...[...receipt.gaps, ...dossier.gaps].flatMap(gap => gap.attempts.map(url => ({url, clue: gap.category + " " + gap.detail}))),
  ];
  const available = (route: (typeof routes)[number]) => {
    switch (route.group) {
      case "登记与法律状态":
        return (visibleFields.has("registration") || /\b(?:rc|ice|registry|nif)\s*[:#–-]?\s*\d{3,}|登记号/iu.test(visibleText)) &&
          /法律形式|成立|创设|登记日期|statut|en activité|immatricul|incorporat|registration date/iu.test(visibleText);
      case "母子公司与股权交易":
        return visibleFields.has("ownership") && /\d(?:[.,]\d+)?\s*%/u.test(visibleText);
      case "法人财务与历年产能":
        return visibleFields.has("finance") && (visibleFields.has("size") || /产能|capacit|tonnes par an/iu.test(visibleText));
      case "项目设备与采购角色":
        return visibleFields.has("project") || Boolean(dossier.projectSignals?.length);
      case "企业与集团公开渠道":
        return (visibleFields.has("office") || corpChannels.length > 0) &&
          (!visibleFields.has("ownership") || visibleFields.has("relatedOffice"));
    }
  };
  return routes.flatMap(route => {
    if (available(route)) return [];
    const originalLinks = [...new Set(hints.filter(item => route.cue.test(item.clue)).map(item => publicOriginal(item.url)).filter(Boolean))].slice(0, 3);
    return originalLinks.length ? [{ group: route.group, demand: route.demand, originalLinks }] : [];
  });
}

export function companyRegistrationAnchors(dossier: Dossier) {
  const facts = [...dossier.facts.filter(fact => fact.kind === "fact" && fact.category === "主体与地点"), ...dossier.sourceFacts ?? []];
  const records = [...facts, ...(dossier.disclosures ?? []).filter(item => item.field === "registration" && item.scope !== "brand")];
  const pattern = /(?:\b(?:rc|ice|cnpj|nipc|nif|company registration|registre du commerce)\b|(?:商业)?登记号|企业注册号)\s*(?:[:：#–-]|n[º°o.]?)?\s*([A-Z]{0,4}[-./]?\d[\d./-]{2,22})/giu;
  return [...new Set(records.flatMap(item => [...protectResearchText(item.quote).matchAll(pattern)].map(match => match[0])))].slice(0, 4);
}

export function profileGapPrompt(dossier: Dossier, receipt: ResearchSubmission) {
  const planned = profileGapRoutes(dossier, receipt);
  return planned.length ? "按本轮已知原件定向核对以下缺口（仅补可公开查明的项目）：" +
    protectResearchText(JSON.stringify({ planned, publicRegistrationAnchors: companyRegistrationAnchors(dossier) })) : "";
}
