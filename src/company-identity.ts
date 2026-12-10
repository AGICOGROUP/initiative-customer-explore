import type { Dossier } from "./domain";
import { contactNeedsVerification } from "./dossier-presentation";
import { enterpriseRating } from "./enterprise-rating";

export const normalized = (s: string) =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const legalStatus = /\s*(?:[-–—,(]\s*)?(?:em\s+(?:recupera[cç][aã]o\s+judicial|liquida[cç][aã]o)|in\s+(?:judicial\s+reorganization|liquidation))\s*\)?\s*$/iu;
const legalForm = /\b(?:s[./]?\s*a\.?|ltda\.?|eireli|ltd\.?|limited|llc|inc\.?|anonim şirketi|a\.ş\.|gmbh|sarl)(?:\s+de\s+c\.?v\.?)?\s*$/iu;
export const legalName = (name: string) => normalized(name.replace(legalStatus, ""));
export const hasLegalStatus = (name: string) => legalStatus.test(name);
const fullLegalName = (name: string) => legalForm.test(name.replace(legalStatus, ""));
const cite = (text: string, name: string) => {
  const tokenize = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return (" " + tokenize(text) + " ").includes(" " + tokenize(name.replace(legalStatus, "")) + " ");
};
export const hostname = (value: string) => URL.canParse(value) ? new URL(value).hostname.replace(/^www\./iu, "") : "";

export function registration(d: Dossier) {
  const discoveryRegistration = d.discoveryResult?.registrationKey;
  if (discoveryRegistration) {
    const cnpj = /^cnpj:(\d{8})(?:\d{6})?$/u.exec(discoveryRegistration);
    return cnpj ? "cnpj:" + cnpj[1] : "discovery:" + discoveryRegistration;
  }
  const sources = d.facts.filter(f => f.kind === "fact" && f.category === "主体与地点" && f.sourceUrl &&
    cite(f.quote, d.name) && /cnpj|cin(?:\s+no)?|company registration|registro (?:mercantil|fiscal)|税号|注册号/iu.test(f.quote));
  const candidates = new Set<string>();
  const brazil = /巴西|brasil|brazil/iu.test(d.country);
  for (const f of sources) {
    for (const m of f.quote.matchAll(brazil
      ? /\bCNPJ\s*(?:\(MF\)\s*)?(?:n[º°o.]\s*)?[:–-]?\s*(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})\b/giu
      : /\b(?:CIN(?:\s+no\.?)?|company registration(?: number)?)\s*[:#-]?\s*([a-z0-9]{7,24})\b/giu))
      candidates.add(brazil ? "cnpj:" + m[1].replace(/\D/gu, "").slice(0, 8) : "reg:" + normalized(m[1]));
  }
  return candidates.size === 1 ? [...candidates][0] : "";
}

export function sameEntity(a: Dossier, b: Dossier) {
  const first = registration(a), second = registration(b);
  if (first && second && first.startsWith("discovery:") === second.startsWith("discovery:")) return first === second;
  const left = legalName(a.name), right = legalName(b.name);
  if (left.length < 4 || right.length < 4) return false;
  const address = a.addresses.some(x => b.addresses.some(y =>
    normalized(x.address).length > 12 && normalized(x.address) === normalized(y.address)));
  const city = normalized(a.city) && normalized(a.city) === normalized(b.city);
  const domain = hostname(a.website) && hostname(a.website) === hostname(b.website) &&
    (!a.city || !b.city || Boolean(city));
  if (left === right) {
    if (fullLegalName(a.name) && fullLegalName(b.name) &&
        (legalStatus.test(a.name) || legalStatus.test(b.name))) return true;
    return Boolean(city || address || domain) ||
      (!normalized(a.city) && !normalized(b.city) && !hostname(a.website) && !hostname(b.website));
  }
  const alias = (x: Dossier, y: Dossier) => x.aliases.some(name => legalName(name) === legalName(y.name)) &&
    x.facts.some(f => f.kind === "fact" && f.category === "主体与地点" && f.sourceUrl &&
      /tamb[eé]m conhecid|nome fantasia|denomina[cç][aã]o anterior|formerly known|trading as|legal name changed|原名|更名|品牌名/iu.test(f.quote) &&
      cite(f.quote, x.name) && cite(f.quote, y.name));
  return alias(a, b) || alias(b, a);
}

export function uniqueEligibleDossiers(dossiers: Dossier[]) {
  const result: Dossier[] = [];
  for (const d of dossiers) {
    if (d.match === "excluded") continue;
    if (d.name && result.some(existing => existing.name && existing.country === d.country && sameEntity(existing, d))) continue;
    result.push(d);
  }
  return result;
}

export function countTargetDossiers(dossiers: Dossier[]) {
  return uniqueEligibleDossiers(dossiers.filter(d => d.discoveryResult?.status !== "pending")).length;
}

export function countConfirmedTargetDossiers(dossiers: Dossier[], requireTwoRounds: boolean) {
  return countTargetDossiers(dossiers.filter(d =>
    d.match === "matched" && (!requireTwoRounds || d.researchStatus === "两轮完成")));
}

export function mergeDossiers(a: Dossier, b: Dossier): Dossier {
  const rank = (d: Dossier) => ({matched: 2, pending: 1, excluded: 0}[d.match] * 100 +
    Number(d.depth === "complete") * 10 + Math.min(9, d.facts.filter(f => f.kind === "fact").length));
  const [better, other] = rank(b) >= rank(a) ? [b, a] : [a, b];
  const merge = <T>(a: T[] | undefined, b: T[] | undefined, key: (v: T) => string) =>
    [...new Map([...(b ?? []), ...(a ?? [])].map(x => [key(x), x])).values()];
  const contactKey = (c: Dossier["contacts"][number]) => [c.kind, normalized(c.name), normalized(c.channel)].join("|");
  const contacts = merge([...(better.contacts.filter(c => !contactNeedsVerification(c))), ...other.contacts.filter(c => !contactNeedsVerification(c))],
    [...better.contacts, ...other.contacts], contactKey);
  const addressKey = (p: Dossier["addresses"][number]) => normalized(p.address);
  const facts = merge(better.facts, other.facts, f => [f.kind, f.category, f.sourceUrl, f.quote, f.eventDate].join("|"));
  const people = merge(better.people, other.people, p => [normalized(p.name), p.role, p.sourceUrl].join("|"));
  const disclosures = merge(better.disclosures, other.disclosures, item =>
    [item.field, normalized(item.name), normalized(item.value), item.sourceUrl,
      ...(["registration", "ownership", "finance", "relatedOffice", "profileFact", "size", "activity", "project"].includes(item.field)
        ? [item.date, normalized(item.purpose)] : [])].join("|"));
  const website = better.website || other.website;
  const websites = merge(better.otherWebsites, other.otherWebsites, s => s.url);
  for (const d of [better, other])
    if (d.website && d.website !== website && d.websiteEvidence && !websites.some(s => s.url === d.website))
      websites.push({ url: d.website, ...d.websiteEvidence });
  const d: Dossier = {
    ...better,
    name: [a.name, b.name].find(n => fullLegalName(n) && !legalStatus.test(n)) || better.name,
    aliases: [...new Set([...better.aliases, ...other.aliases, a.name, b.name])],
    candidateNames: [...new Set([...(better.candidateNames ?? []), ...(other.candidateNames ?? []),
      better.candidateName, other.candidateName].filter((s): s is string => Boolean(s)))],
    website, websiteEvidence: better.website ? better.websiteEvidence ?? (better.website === other.website ? other.websiteEvidence : undefined) : other.websiteEvidence,
    otherWebsites: websites,
    unverifiedWebsite: website || disclosures.some(x => ["website", "brandWebsite"].includes(x.field)) ? undefined : better.unverifiedWebsite ?? other.unverifiedWebsite,
    addresses: merge(better.addresses, other.addresses, addressKey), people, contacts, facts, disclosures,
    sourceFacts: merge(better.sourceFacts, other.sourceFacts, f => [f.sourceUrl, f.quote, f.claim, f.eventDate].join("|")),
    discoveryResult: better.discoveryResult?.facilities || other.discoveryResult?.facilities ? {
      ...(better.discoveryResult ?? other.discoveryResult!),
      evidence: merge(better.discoveryResult?.evidence, other.discoveryResult?.evidence, item => JSON.stringify(item)),
      relationships: merge(better.discoveryResult?.relationships, other.discoveryResult?.relationships, item => JSON.stringify(item)),
      facilities: merge(better.discoveryResult?.facilities, other.discoveryResult?.facilities, item => item.id),
      registrationKey: better.discoveryResult?.registrationKey ?? other.discoveryResult?.registrationKey,
    } : better.discoveryResult ?? other.discoveryResult,
    keyContacts: better.keyContacts?.status === "found" ? better.keyContacts :
      other.keyContacts?.status === "found" ? other.keyContacts : better.keyContacts ?? other.keyContacts,
    business: useful(better.business, other.business),
    size: useful(better.size, other.size),
    activity: useful(better.activity, other.activity),
    lastActivityDate: [better.lastActivityDate, other.lastActivityDate].sort().at(-1) ?? "",
    sourceReviews: merge(better.sourceReviews, other.sourceReviews, r => [r.url, r.checkedByExecutor, r.outcome].join("|")),
    fieldAudit: merge(better.fieldAudit, other.fieldAudit, x => x.field).map((r) => {
      const records = [...(better.fieldAudit ?? []), ...(other.fieldAudit ?? [])].filter(x => x.field === r.field);
      return records.find(x => x.status === "已核实") ?? records.find(x => x.status === "来源已披露") ?? r;
    }),
    gaps: merge(better.gaps, other.gaps, g => [g.category, g.status, g.detail].join("|"))
      .filter(g => better.depth !== "complete" || g.status !== "未调查"),
    unverifiedAddresses: merge(better.unverifiedAddresses, other.unverifiedAddresses, addressKey)
      .filter(p => ![...better.addresses, ...other.addresses].some(x => addressKey(x) === addressKey(p))),
    unverifiedContacts: merge(better.unverifiedContacts, other.unverifiedContacts, contactKey)
      .filter(p => !contacts.some(c => contactKey(c) === contactKey(p) && !contactNeedsVerification(c))),
    unverifiedPeople: merge(better.unverifiedPeople, other.unverifiedPeople, p => [normalized(p.name), p.role, p.sourceUrl].join("|"))
      .filter(p => !people.some(x => normalized(x.name) === normalized(p.name) && (!p.role || p.role === x.role))),
  };
  if (a.enterpriseRating || b.enterpriseRating) d.enterpriseRating = enterpriseRating(d);
  return d;
}

const useful = (value: string, alternative: string) =>
  value && !/^(?:主营业务|体量与设施|业务场景|经营状态)?(?:尚)?(?:待核实|未核实)$/u.test(value) ? value : alternative || value;
