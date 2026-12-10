import { hostname, legalName, mergeDossiers, normalized, sameEntity } from "./company-identity";
import { discoveryIdentity, discoveryUrl } from "./company-discovery";
import type { Candidate } from "./company-queue";
import { admitDisclosures, disclosureSourceKey, matchesExcerpt, matchingPublicPage, receiptDisclosures, retainSourceFacts, type DisclosureCheck } from "./disclosures";
import { receiptProof, receiptProofKey } from "./profile-receipts";
import { validateDossier, type Disclosure, type Dossier, type ResearchInput, type ResearchSubmission } from "./domain";

export const contactPurpose = "本轮对目标公司做完整公开背调，并补全商务联系信息。联系字段优先是官方站点、实际营业或厂站地址、企业业务邮箱、具名在任负责人和可证实归属其个人的公开工作邮箱或电话。优先当地语言的采购、运营、设备或厂站负责人，找不到该岗位时可记其他相关工作联系人。公司总机、分机、部门转接与个人直联按原文归属。同步归档原文已表明的主营业务、员工或厂站数、产能、覆盖区域或规模分级，以及经营动态；给出实际日期和主体范围。未核实的采购机会、规模和近期动态留缺，联系资料缺项照常交付。";

export function contactTargets(cards: readonly unknown[]) {
  return cards.map(card => validateDossier((card as { dossier: unknown }).dossier))
    .filter(d => d.match !== "excluded").map(d => ({
    name: d.name,
    location: d.city,
    website: d.website || d.unverifiedWebsite?.url || "",
  }));
}

export function buildContactCandidates(targets: NonNullable<ResearchInput["contactCompanies"]>) {
  const known = new Set<string>();
  const ambiguous = new Set(targets.filter(item => item.location || item.website).map(item => legalName(item.name)));
  return targets.flatMap(item => {
    const website = discoveryUrl(item.website ?? "");
    const named = legalName(item.name);
    const location = item.location ?? "";
    const key = [named, normalized(location), website ? new URL(website).hostname : ""].join("|");
    if (!named || known.has(key) || !location && !website && ambiguous.has(named)) return [];
    known.add(key);
    return [{ name: item.name, location, website, reason: "指定补全公开商务联系方式",
      discoveryKey: "contact:" + key }];
  });
}

export function contactBaseline(candidate: Candidate, cards: { dossier: Dossier }[]) {
  const named = cards.map(card => card.dossier).filter(d => legalName(d.name) === legalName(candidate.name));
  const city = normalized(candidate.location ?? "");
  const matching = city ? named.filter(d => normalized(d.city) === city) : named;
  return matching.length === 1 ? matching[0] : undefined;
}

const label = (value: string) => value.normalize("NFKC").split(/\s*\(/u)[0].trim();
const tokens = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const mentions = (text: string, name: string) => {
  const term = tokens(name);
  return term.length >= 4 && (" " + tokens(text) + " ").includes(" " + term + " ");
};
const locationParts = (value: string) => value.normalize("NFKC")
  .split(/[;、｜|。\/／\n]/u)
  .flatMap(location => {
    const usable = (part: string) => tokens(part).length >= 3 &&
      !/^(?:rodovia|estrada|rua|avenida|fazenda|f[aá]brica|km|cep|zona rural|bairro|industrial zone|headquarters|厂址|登记)\b/iu.test(part);
    const city = location.split(/[,()]/u).map(part => part.trim()
      .replace(/\s*(?:厂址|厂区|工厂|项目|总部|注册地|办公地址|联系地址)\s*$/u, "")).find(usable);
    return city ? [city] : [];
  });
const aliasCue = /nome fantasia|nome empresarial|denomina[cç][aã]o|tamb[eé]m conhecid|trading as|formerly known|legal name|operates as|raz[aã]o social|d[ée]nomination sociale|anciennement|raison sociale|品牌名|公司旧名|法定名称/iu;
const legalForm = /\s+(?:s a r l|s a|s a s|sarl|sas|sa|soci[eé]t[eé] anonyme|limited|ltda|ltd|llc)$/iu;
const cnpjRoot = (value: string) => /^\s*(?:CNPJ\s*[:#–-]?\s*)?(\d{2})\.?(\d{3})\.?(\d{3})(?!\d)/iu.exec(value)?.slice(1).join("");

export function contactSubjectStatus(candidate: Candidate, fresh: Dossier, baseline?: Dossier,
  raw?: Pick<ResearchSubmission, "facts" | "disclosures" | "sourceReads">): "matched" | "pending" | "conflict" {
  const wanted = label(candidate.name);
  const actual = label(fresh.name);
  const expectedRoot = /\bCNPJ\s*[:#–-]?\s*([\d.]+)/iu.exec(candidate.name)?.[1];
  const quotes = [...fresh.facts.filter(f => f.kind === "fact" && f.category === "主体与地点"),
    ...(fresh.disclosures ?? []).filter(item => ["website", "address"].includes(item.field))].map(item => item.quote);
  const readUrls = new Set((raw?.sourceReads ?? []).filter(read => read.outcome === "read" &&
    !/search snippet|摘要|snippet|trecho do resultado/iu.test(read.detail)).map(read => discoveryUrl(read.url)));
  for (const item of raw?.facts ?? []) {
    if (item.kind === "fact" && item.category === "主体与地点" && readUrls.has(discoveryUrl(item.sourceUrl)))
      quotes.push(item.quote);
  }
  if (expectedRoot) {
    const wantedRoot = cnpjRoot(expectedRoot);
    const roots = new Set(quotes.filter(quote => mentions(quote, actual)).flatMap(quote =>
      [...quote.matchAll(/\bCNPJ\s*[:#–-]?\s*([\d.]+(?:\/\d{4}-?\d{2})?)/giu)]
        .flatMap(match => cnpjRoot(match[1]) ?? [])));
    if (wantedRoot && roots.size === 1) return roots.has(wantedRoot) ? "matched" : "conflict";
    if (wantedRoot && roots.size !== 1) return "pending";
  }
  const discovery = discoveryIdentity(candidate);
  const originalRegistration = candidate.discoveryRecord?.registrationId;
  if (discovery.registration && originalRegistration) {
    const identityQuotes = quotes.filter(quote => mentions(quote, actual));
    if (discovery.registration.startsWith("cnpj:")) {
      const roots = new Set(identityQuotes.flatMap(quote =>
        [...quote.matchAll(/\bCNPJ\s*(?:\(MF\)\s*)?(?:n[º°o.]\s*)?[:#–-]?\s*(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})\b/giu)]
          .flatMap(match => cnpjRoot(match[1]) ?? [])));
      const wantedRoot = discovery.registration.slice(5);
      if (roots.size === 1 && (roots.has(wantedRoot) || explicitSameLabel(wanted, actual)))
        return roots.has(wantedRoot) ? "matched" : "conflict";
      if (roots.size > 1) return "pending";
    }
    const nipc = /\bNIPC\b/iu.test(candidate.discoveryRecord?.registry ?? "");
    const explicitIds = new Set(nipc ? identityQuotes.flatMap(quote =>
      [...quote.matchAll(/\bNIPC\s*[:#–-]?\s*(\d{9})(?!\d)/giu)].map(match => match[1])) : []);
    if (explicitIds.size === 1 && !explicitIds.has(normalized(originalRegistration))) return "conflict";
    if (identityQuotes.some(quote => mentions(quote, originalRegistration))) return "matched";
  }
  const record = candidate.discoveryRecord;
  const discoveryNamesLegal = Boolean(record?.legalName && legalName(record.legalName) === legalName(actual) &&
    record.evidence.some(item => item.basis === "original" && item.supports !== "fit" && mentions(item.quote, actual)) &&
    fresh.aliases.some(alias => legalName(label(alias)) === legalName(wanted)) &&
    quotes.some(quote => mentions(quote, actual)));
  const explicitNamesEqual = legalName(candidate.name) === legalName(fresh.name);
  const oneAnnotated = (candidate.name.normalize("NFKC").includes("(") !== fresh.name.normalize("NFKC").includes("("));
  const compatibleLabel = oneAnnotated && legalName(wanted) === legalName(actual);
  const sameName = explicitNamesEqual || compatibleLabel || discoveryNamesLegal || discovery.legal === legalName(actual) ||
    Boolean(baseline && sameEntity(baseline, fresh));
  const returnedAlias = fresh.aliases.some(alias => legalName(label(alias)) === legalName(wanted));
  const sourcedAlias = returnedAlias &&
    quotes.some(quote => aliasCue.test(quote) && mentions(quote, wanted) && mentions(quote, actual));
  const leftName = tokens(wanted), rightName = tokens(actual);
  const nameBeforeForm = leftName.replace(legalForm, "");
  const sourcedLegalForm = returnedAlias && nameBeforeForm.length >= 6 &&
    nameBeforeForm === rightName.replace(legalForm, "") && (leftName === nameBeforeForm || rightName === nameBeforeForm) &&
    quotes.some(quote => mentions(quote, nameBeforeForm));
  if (!sameName && !sourcedAlias && !sourcedLegalForm) return "pending";
  const expected = candidate.location ?? "";
  if (!expected || normalized(fresh.city) === normalized(expected)) return "matched";
  const actualPlaces = locationParts(fresh.city);
  const sourcedLocations = [...fresh.addresses.map(item => item.address), ...quotes];
  const expectedPlaces = locationParts(expected);
  return actualPlaces.some(place => expectedPlaces.some(wantedPlace => normalized(place) === normalized(wantedPlace))) ||
    expectedPlaces.some(place => sourcedLocations.some(value => mentions(value, place))) ? "matched" : "pending";
}

const explicitSameLabel = (left: string, right: string) => legalName(left) === legalName(right);

export function preserveContactBaseline(fresh: Dossier, baseline: Dossier): Dossier {
  const merged = mergeDossiers(baseline, fresh);
  const conflict = fresh.gaps.some(gap => gap.status === "信息冲突" &&
    (gap.category === "主体与地点" || gap.category === "业务与设备场景"));
  const match = conflict ? "pending" : baseline.match === "matched" ? baseline.match : fresh.match;
  return { ...merged, name: baseline.name, city: baseline.city || fresh.city,
    country: baseline.country, candidateName: fresh.candidateName,
    researchStatus: fresh.researchStatus ?? baseline.researchStatus,
    keyContacts: fresh.keyContacts ?? baseline.keyContacts,
    discoveryResult: baseline.discoveryResult && { ...baseline.discoveryResult,
      status: match === "matched" ? "source-supported" : "pending" }, depth: fresh.depth,
    fieldAudit: fresh.fieldAudit ?? baseline.fieldAudit,
    opportunity: baseline.opportunity, procurementRole: baseline.procurementRole,
    projectSignals: fresh.projectSignals?.length ? fresh.projectSignals : baseline.projectSignals,
    unverifiedProjectSignals: [...new Map([...(baseline.unverifiedProjectSignals ?? []), ...(fresh.unverifiedProjectSignals ?? [])]
      .map(signal => [JSON.stringify(signal), signal])).values()],
    purchaseAssessment: baseline.purchaseAssessment, projectRating: baseline.projectRating,
    enterpriseRating: baseline.enterpriseRating, score: baseline.score, reasons: baseline.reasons,
    grade: baseline.grade, match };
}

/** Save field-level disclosure even if the run's entity/site classification is still pending. */
export function retainPendingContactEvidence(
  baseline: Dossier, fresh: Dossier, receipt: ResearchSubmission, candidate: Candidate,
  pages: ReadonlyMap<string, { text: string; title?: string; url?: string }>,
  rejected?: (check: DisclosureCheck) => void,
): Dossier {
  const subjectStatus = contactSubjectStatus(candidate, fresh, baseline, receipt);
  if (subjectStatus === "conflict") return baseline;
  const name = tokens(label(candidate.name));
  const actual = tokens(label(fresh.name));
  const company = name.replace(legalForm, "");
  const sourceReads = new Set((receipt.sourceReads ?? []).filter(read => read.outcome === "read" &&
    !/search snippet|摘要|snippet|trecho do resultado/iu.test(read.detail)).map(read => disclosureSourceKey(read.url)));
  const original = (url: string, quote: string) => {
    const page = matchingPublicPage(pages, url);
    return receiptProof(receipt).has(receiptProofKey(url, quote)) ||
      (page ? matchesExcerpt(page, quote) : sourceReads.has(disclosureSourceKey(url)));
  };
  const combinedName = company.length >= 6 && receipt.aliases.some(alias => name === [actual, tokens(alias)].join(" ")) &&
    [...receipt.facts, ...(receipt.disclosures ?? [])].some(item =>
      mentions(item.quote, candidate.name) && original(item.sourceUrl, item.quote));
  const returnedNameBound = !!company && (company === actual.replace(legalForm, "") || combinedName);

  const spelling = (value: string) => tokens(value).replace(/^(?:st[eé]|societe|company)\s+/u, "")
    .replace(/\s+(?:ste|societe)$/u, "").replace(legalForm, "");
  const annotation = /\(([\p{L}\p{N}]{4,12})\)\s*$/u.exec(candidate.name.normalize("NFKC"))?.[1];
  const specifiedAbbreviation = annotation && !/^(?:sarl|ltda|eireli|limited|company|societe|society)$/iu.test(tokens(annotation))
    ? annotation : undefined;
  const scopedAliases = fresh.aliases.filter(alias => spelling(alias) === spelling(candidate.name) ||
    spelling(alias) === company || !!specifiedAbbreviation && spelling(alias) === spelling(specifiedAbbreviation) ||
    [...receipt.facts, ...(receipt.disclosures ?? [])].some(item => aliasCue.test(item.quote) &&
      mentions(item.quote, fresh.name) && mentions(item.quote, alias) && original(item.sourceUrl, item.quote)));
  const gap = fresh.gaps.filter(item => item.category === "主体与地点" && item.status === "信息冲突");
  const fields = new Set<Disclosure["field"]>(["website", "address", "office", "person", "role", "business",
    "registration", "ownership", "finance", "relatedOffice", "profileFact", "size", "activity", "project"]);
  const scoped = { ...baseline, addresses: [], contacts: [], facts: [], people: [], website: "",
    aliases: [...new Set([label(candidate.name), ...baseline.aliases,
      ...(returnedNameBound ? [fresh.name, ...scopedAliases] : [])])], gaps: gap };
  const boundReceipt = { ...receipt, aliases: scoped.aliases };
  const proposed = [...(receipt.disclosures ?? []), ...receiptDisclosures(scoped, boundReceipt, pages, rejected, receiptProof(receipt))]
    .filter(item => {
      if (!fields.has(item.field)) return false;
      if (original(item.sourceUrl, item.quote)) return true;
      rejected?.({ field: item.field, url: item.sourceUrl, reason: "未取得同条可追溯原文或摘录未对齐" });
      return false;
    });
  const expectedHost = hostname(candidate.website);
  const supported = admitDisclosures(scoped, proposed, pages, rejected, name, receiptProof(receipt)).disclosures?.filter(item => item.scope !== "brand") ?? [];
  const reported = retainSourceFacts({ ...scoped, disclosures: supported }, boundReceipt, pages, rejected, receiptProof(receipt)).sourceFacts ?? [];
  // Test the stable requested company's individual evidence, independently of the proposed dossier name.
  const anchors = [...supported, ...reported.map(item => ({ ...item, field: "profileFact" as const, value: "" }))];
  if ((!returnedNameBound || name.length < 4 || candidate.location && fresh.city && subjectStatus === "pending") &&
      !anchors.some(item =>
        item.field === "website" && !!expectedHost && hostname(item.value) === expectedHost ||
        locationParts(candidate.location ?? "").some(place => mentions(item.quote, place)) ||
        candidate.discoveryRecord?.evidence.some(evidence =>
          evidence.basis === "original" && evidence.supports !== "fit" &&
          disclosureSourceKey(evidence.sourceUrl) === disclosureSourceKey(item.sourceUrl) &&
          (" " + tokens(evidence.quote) + " ").includes(" " + tokens(item.subject) + " ")) ||
        subjectStatus === "matched" && !!discoveryIdentity(candidate).registration &&
          mentions(item.quote, candidate.discoveryRecord?.registrationId ?? ""))) {
    for (const item of anchors) rejected?.({ field: item.field, url: item.sourceUrl,
      reason: "该字段证据尚不能回连原候选的法人、官网或厂址" });
    return baseline;
  }
  const key = (item: Disclosure) => [item.field, normalized(item.value), disclosureSourceKey(item.sourceUrl),
    ...(["registration", "ownership", "finance", "relatedOffice", "profileFact", "size", "activity", "project"].includes(item.field)
      ? [item.date, normalized(item.purpose)] : [])].join("|");
  const disclosures = new Map((baseline.disclosures ?? []).map(item => [key(item), item]));
  for (const item of supported) if (!disclosures.has(key(item))) disclosures.set(key(item), item);
  const gaps = [...baseline.gaps];
  for (const finding of fresh.gaps) {
    if (!["主体与地点", "联系渠道", "体量与设施", "项目与采购角色", "相关业务活跃"].includes(finding.category) ||
        !finding.attempts.some(url => disclosureSourceKey(url)) ||
        gaps.some(prior => prior.category === finding.category && prior.detail === finding.detail)) continue;
    gaps.push(finding);
  }
  return { ...baseline, gaps, disclosures: [...disclosures.values()], sourceFacts: reported,
    sourceReviews: fresh.sourceReviews ?? baseline.sourceReviews };
}
