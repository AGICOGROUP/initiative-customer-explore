import { disclosureSourceKey, disclosedDossier, matchesExcerpt, matchingPublicPage, sameChannel, sameName } from "./disclosures";
import { contactNeedsVerification, contactPriority, displayedKeyContacts, dossierPeople, historicalPersonRole } from "./dossier-presentation";
import { keyContactFollowupSchema, type ContactFollowup, type Dossier, type KeyContactFollowup } from "./domain";
import { namesCompany } from "./profile-report-first";
import { companySwitchboardRecord, datedPastRole, labeledRepresentativeRoles, namedWorkPhone, positionDate, replacesOfficer, soleExecutiveRole, sourceMarksSwitchboard, unclearAppointmentSeats, workPhoneRecord } from "./contact-record-evidence";
import rules from "./presentation-rules.json";

type KeyContacts = NonNullable<Dossier["keyContacts"]>;
const fold = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const contains = (source: string, value: string) => Boolean(fold(value)) &&
  ` ${fold(source)} `.includes(` ${fold(value)} `);
const historical = new RegExp(rules.historicalRole + "|\\bancien(?:ne)?\\b|\\bex gerente\\b|nguyên (?:tổng giám đốc|giám đốc|chủ tịch)|từng giữ|đã thôi|miễn nhiệm|bãi nhiệm", "iu");
const placeholder = new RegExp(rules.notPerson, "iu");
const leadership = /\b(?:owner|founder|ceo|coo|president|chairman|chief executive|diretor\w*|directeur\w*|director\w*|geschaeftsfuehrer|geschaftsfuhrer|administrador\w*|gerant\w*|proprietario|socio administrador)\b|老板|创始人|董事长|总经理|总监|副总裁|执行董事|法定代表人/u;
const authority = /\b(?:head|chief|manager|director\w*|gerente|resp[oô]ns[aá]vel|responsable|chefe|leiter|encargado|jefe|leitung|superintendent|supervis[oó]r)\b|负责人|主管|经理|厂长/u;
const functionArea = /\b(?:procurement|purchasing|maintenance|operations?|equipment|production|manufacturing|plant|factory|projects?|engineering|commercial|sales|compras|suprimentos|manutencao|usina|producao|fabric\w*|operac\w*|engenharia|exploitation|achats|usine|mantenimiento|mecanica|equipos|projet\w*|produccion|einkauf|instandhaltung|betriebs\w*|comercial|ventas)\b|采购|设备|维修|生产|运营|工厂|厂务|工程|项目|商务|销售/u;
const linkedDirect = /^[^\s@]+@[^\s@]+\.[^\s@]+$|^\+?[\d ().–-]{7,}$/u;
const staffRole = /\b(?:assistant|trainee|intern|clerk|operator|operador|recepcionista|receptionist|estagiario|auxiliar|analista|analyst|technician|tecnico|technicien|operateur)\b|助理|实习|技术员|普通职员|操作员|موظف|متدرب/u;
const otherEntity = /(?:sister company|subsidiary|affiliate|filial|filiale|subsidiaria|关联公司|子公司|姐妹公司)/iu;
type Page = Parameters<typeof matchesExcerpt>[0] & { contactRecords?: string[] };
const competingLegalEntity = (text: string) =>
  /\b(?:Ltd|Limited|LLC|Ltda|Inc|GmbH|SARL|SAS)\.?\b/u.test(text);
const localExecutive = /\b(?:(?:pho |tong )?giam đoc|chu tich(?: hoi đong)?|thanh vien hoi đong quan tri)\b/u;
const localLead = /\b(?:truong|pho)\s+(?:phong|ban|bo phan)\s+(?:mua sam|vat tu|ke hoach|ky thuat|san xuat|bao tri|kinh doanh|van hanh|marketing)\b/u;

function reviewedPeople(dossier: Dossier) {
  const sameSubject = (name: string) => namesCompany(name, dossier.name) && namesCompany(dossier.name, name);
  const byReview = (dossier.reportEvidence ?? []).flatMap(evidence => {
    if ((evidence.reviewBasis !== "executor" && evidence.reviewBasis !== "independent-native") ||
        evidence.field !== "role" || evidence.scope === "group" || evidence.scope === "project" ||
        !evidence.finding || !sameSubject(evidence.subject)) return [];
    const finding = dossier.publicReport?.findings[evidence.finding - 1];
    if (!finding || finding.disclosure?.field !== "role" || !sameSubject(finding.subject) ||
        disclosureSourceKey(finding.sourceUrl) !== disclosureSourceKey(evidence.sourceUrl) ||
        fold(finding.quote) !== fold(evidence.quote)) return [];
    const {name, value: role} = finding.disclosure;
    return name.trim() && role.trim() && contains(evidence.quote, name) && contains(evidence.quote, role)
      ? [{name, role, quote: evidence.quote, sourceUrl: evidence.sourceUrl}] : [];
  });
  // A name-only disclosure may already contain the structured role quoted in
  // the report. Reuse it only when both records point to the same original row.
  const byDisclosure = (dossier.disclosures ?? []).flatMap(person => {
    if (person.field !== "person" || person.scope || !person.originalRead ||
        !sameSubject(person.subject)) return [];
    const field = dossier.publicReport?.findings.find(item => item.disclosure?.field === "role" &&
      item.scope !== "group" && item.scope !== "project" && sameSubject(item.subject) &&
      sameName(item.disclosure.name, person.value) && disclosureSourceKey(item.sourceUrl) === disclosureSourceKey(person.sourceUrl) &&
      fold(item.quote) === fold(person.quote))?.disclosure;
    return field && contains(person.quote, field.name) && contains(person.quote, field.value) ?
      [{name: field.name, role: field.value, quote: person.quote, sourceUrl: person.sourceUrl}] : [];
  });
  return [...byReview, ...byDisclosure];
}
function subjectAnchors(dossier: Dossier) {
  const identity = dossier.facts.filter(item => item.kind === "fact" && item.category === "主体与地点" &&
    contains(item.quote, dossier.name));
  return [dossier.name, ...dossier.aliases.filter(alias => fold(alias).length >= 5 &&
    identity.some(item => contains(item.quote, alias) &&
      /\b(?:trading as|known as|also called|nome fantasia|dba|abr[eé]g[eé]|nom commercial)\b|简称|又名|品牌名/iu.test(item.quote)))];
}

function officialCompanyPage(dossier: Dossier, url: string) {
  if (!dossier.websiteEvidence || !URL.canParse(dossier.website) || !URL.canParse(url)) return false;
  const website = new URL(dossier.website);
  const source = new URL(url);
  const host = (value: URL) => value.hostname.replace(/^www\./iu, "");
  const prefix = website.pathname.split("/").filter(Boolean)[0];
  return host(website) === host(source) && (!prefix || source.pathname.split("/").filter(Boolean)[0] === prefix);
}

export function responsiblePeople(dossier: Dossier, recommendations: ContactFollowup["keyContactRecommendations"] = [],
  pages: ReadonlyMap<string, Page> = new Map()) {
  const representatives = labeledRepresentativeRoles(dossier, pages);
  const reviewed = [...reviewedPeople(dossier), ...representatives];
  const retained = dossier.keyContacts?.people ?? [];
  const shown = disclosedDossier({ ...dossier, people: [...representatives, ...(dossier.people ?? []), ...reviewed, ...retained] });
  const anchors = subjectAnchors(dossier);
  const candidates = dossierPeople(shown).flatMap(person => {
    const { name, role, sourceUrl, quote } = person;
    const title = fold(role);
    if (!quote || !name.trim() || placeholder.test(name) || !contains(quote, name) ||
        !contains(quote, role) || historical.test(role + " " + quote) ||
        historicalPersonRole(dossier.facts, name, role, sourceUrl) || datedPastRole(dossier, person)) return [];
    const roleDisclosure = dossier.disclosures?.some(item => item.field === "role" && item.scope !== "brand" &&
      sameName(item.name, name) && item.sourceUrl === sourceUrl && sameName(item.value, role));
    const page = matchingPublicPage(pages, sourceUrl);
    const reviewedRole = reviewed.some(item => sameName(item.name, name) && sameName(item.role, role) &&
      item.sourceUrl === sourceUrl && item.quote === quote);
    const prior = retained.find(item => sameName(item.name, name) && sameName(item.role, role) &&
      item.sourceUrl === sourceUrl && item.quote === quote);
    if (!roleDisclosure && !reviewedRole && !prior && !anchors.some(anchor => contains(quote, anchor)) &&
        !person.channels.some(channel => namedWorkPhone(dossier, channel, channel.channel, pages)) &&
        !(page && matchesExcerpt(page, quote) && officialCompanyPage(dossier, sourceUrl) &&
          officialCompanyPage(dossier, page.url ?? sourceUrl) && !otherEntity.test(quote) &&
          !competingLegalEntity(quote) && anchors.some(anchor => contains(page.title ?? "", anchor)))) return [];
    const senior = leadership.test(title) || localExecutive.test(title) ||
      /厂长|plant manager|factory manager|gerente (?:industrial|geral)|managing director|general manager/u.test(title);
    const recommendation = recommendations.find(item => sameName(item.name, name) && item.sourceUrl === sourceUrl);
    const agentSupported = recommendation?.authority && recommendation.authority !== "none" &&
      recommendation.reason.trim() && recommendation.authorityQuote?.trim() &&
      contains(quote, recommendation.authorityQuote) && contains(recommendation.authorityQuote, role) &&
      !historical.test(recommendation.authorityQuote);
    if (recommendation?.authority === "none" ||
        !senior && (staffRole.test(title) || !(authority.test(title) && functionArea.test(title)) &&
          !localLead.test(title) && !agentSupported && !prior)) return [];
    const channels = person.channels.filter(contact => linkedDirect.test(contact.channel.trim()) &&
      contactPriority(contact) !== 3 && !shown.contacts.some(other =>
        (other.kind !== "person" || !sameName(other.name, name)) && sameChannel(other.channel, contact.channel)));
    return [{ name, role, sourceUrl, quote, channels, senior,
      relevance: functionArea.test(title), rank: recommendation ? recommendations.indexOf(recommendation) : Infinity,
      reason: recommendation?.reason.trim() || prior?.reason || (senior ? "公开原文列明企业管理或决策职务" : "公开原文列明相关业务职能的管理职责") }];
  });
  const retainedCandidates = candidates.filter(person =>
    !candidates.some(other => replacesOfficer(dossier, other, person, pages)));
  const current = retainedCandidates.filter(person => {
    if (retainedCandidates.some(other => unclearAppointmentSeats(dossier, person, other, pages))) return false;
    const office = soleExecutiveRole(person.role);
    if (!office) return true;
    const peers = retainedCandidates.filter(other => !sameName(person.name, other.name) && soleExecutiveRole(other.role) === office);
    if (!peers.length) return true;
    const date = positionDate(person.quote);
    return Number.isFinite(date) && peers.every(other => {
      const earlier = positionDate(other.quote);
      return Number.isFinite(earlier) && earlier < date;
    });
  });
  current.sort((a, b) => Number(b.relevance) - Number(a.relevance) ||
    (a.rank !== b.rank ? a.rank - b.rank : 0) || Number(b.senior) - Number(a.senior) ||
    b.channels.length - a.channels.length || a.name.localeCompare(b.name));
  return current.slice(0, 2).map(({ name, role, sourceUrl, quote, channels, reason }) =>
    ({ name, role, sourceUrl, quote, channels, reason }));
}

export function hasKeyContactDirect(dossier: Dossier, people: KeyContacts["people"]) {
  const view = disclosedDossier(dossier);
  return displayedKeyContacts({ ...view, keyContacts: { status: "found", specialist: "not_needed", people } })
    .some(person => person.channels.length > 0);
}

export function isRecoverableKeyContact(dossier: Dossier) {
  const selection = dossier.keyContacts;
  return selection && (selection.attempts ?? 1) < 2 &&
    ["interrupted", "timed_out", "format_error"].includes(selection.specialist) &&
    !hasKeyContactDirect(dossier, selection.people);
}

export function keyContactOutcome(people: KeyContacts["people"], specialist: KeyContacts["specialist"],
  dossier?: Dossier): KeyContacts {
  const transfer = dossier && disclosedDossier(dossier).contacts.some(contact =>
    contact.kind !== "person" && !contactNeedsVerification(contact) && contactPriority(contact) < 3 &&
    linkedDirect.test(contact.channel.trim()) &&
    /转接|转达|传达|总机|switchboard|standard téléphonique|reception desk|recepci[oó]n|central telef[oô]nica/iu.test(
      [contact.name, contact.role, contact.status].join(" ")));
  return {
    people, specialist,
    status: people.length ? "found" : specialist === "completed" ? "not_found" : "incomplete",
    directStatus: (dossier ? hasKeyContactDirect(dossier, people) : people.some(person => person.channels.length > 0)) ? "verified" : transfer ? "transfer" :
      specialist === "completed" ? "not_publicly_found" : "unknown",
  };
}

export function restoreMissingKeyContactSubject(output: object, expectedSubject: string) {
  if ("subject" in output || !expectedSubject.trim()) return;
  const candidate = keyContactFollowupSchema.safeParse({ ...output, subject: expectedSubject });
  if (!candidate.success) return;
  // A native child is scoped to one company. Recover an omitted label only
  // when the receipt cites an actual read with an excerpt naming that company.
  // The worker still verifies the original and applies its per-entry scope checks.
  const received = candidate.data;
  const read = new Set(received.reviews.filter(review => review.outcome === "read").map(review => review.url));
  if ([...received.facts, ...received.people].some(item => read.has(item.sourceUrl) &&
    contains(item.quote, expectedSubject) && !otherEntity.test(item.quote))) return received;
}

const contactPageHeading = /\b(?:contact(?:o|os|s|ez|e)?|contato|contatti|kontakt|iletisim|team|leadership|management|equipe|equipa|equipo|direction|dirigeants?|equipe dirigente|geschaftsleitung|amministrazione)\b|联系|团队|负责人|管理层|اتصل|تواصل|فريق|الادارة/u;
const contactBodyContext = /\b(?:telephone|telefon(?:e|o)?|phone|email|e mail|courriel|correo|mail|switchboard|central telefonica|formulaire de contact|contact form|linkedin)\b|电话|邮箱|联系表单|总机|هاتف|البريد الالكتروني|نموذج الاتصال/u;

const generalListingHeading = /\b(?:catalogue|catalogo|product list|liste des produits|annuaire|association directory)\b|产品目录|企业名录|دليل المنتجات/u;
const contactRoute = /[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+|\+?\d[\d ().–-]{6,}\d|contact form|formulaire de contact|联系表单|نموذج الاتصال/iu;

export function hasKeyContactReview(receipt: ContactFollowup, dossier: Dossier, pages: ReadonlyMap<string, Page>) {
  const names = subjectAnchors(dossier);
  const subjectIn = (text: string) => names.some(name => contains(text, name));
  return receipt.reviews.some(review => {
    if (review.outcome !== "read") return false;
    const url = disclosureSourceKey(review.url);
    const page = url && matchingPublicPage(pages, review.url);
    if (!page || !page.text.trim()) return false;
    const title = page.title ?? "";
    const titleWithoutSubject = names.reduce((remaining, name) => remaining.replace(fold(name), ""), fold(title));
    const titleNamesCompany = subjectIn(title) && !otherEntity.test(title) &&
      !/\b(?:ltd|limited|llc|ltda|inc|gmbh|sarl|sas)\b/u.test(titleWithoutSubject);
    const ownsPage = officialCompanyPage(dossier, review.url) &&
      officialCompanyPage(dossier, page.url ?? review.url);
    const sameSource = (source: string) => disclosureSourceKey(source) === url;
    const relevantExcerpt = (quote: string) =>
      quote.trim() && !otherEntity.test(quote) && matchesExcerpt(page, quote) &&
      (subjectIn(quote) || titleNamesCompany && !competingLegalEntity(quote));
    if (receipt.people.some(person => sameSource(person.sourceUrl) && relevantExcerpt(person.quote) &&
        contains(person.quote, person.name) && contains(person.quote, person.role) &&
        !historical.test(person.role + " " + person.quote))) return true;
    if (receipt.disclosures?.some(item => sameSource(item.sourceUrl) && item.scope !== "brand" &&
        names.some(name => sameName(name, item.subject)) && relevantExcerpt(item.quote) &&
        contains(item.quote, item.value) &&
        (["person", "role", "workPhone", "workEmail"].includes(item.field) ||
          item.field === "office" && contactBodyContext.test(fold(item.quote)) && contactRoute.test(item.quote)))) return true;
    if (receipt.facts.some(item => item.kind === "fact" && item.category === "联系渠道" &&
        sameSource(item.sourceUrl) && relevantExcerpt(item.quote) && contactBodyContext.test(fold(item.quote)) &&
        contactRoute.test(item.quote))) return true;
    // Titles and official URL paths identify the purpose of a dedicated page.
    // A mention on a product/association page or the agent's notes alone do not.
    const path = URL.canParse(page.url ?? review.url) ? new URL(page.url ?? review.url).pathname : "";
    return !generalListingHeading.test(fold(title)) &&
      (titleNamesCompany && contactPageHeading.test(fold(title)) ||
        ownsPage && !otherEntity.test(title) && contactPageHeading.test(fold(title + " " + path))) &&
      (contactBodyContext.test(fold(page.text)) || authority.test(fold(page.text)) ||
        leadership.test(fold(page.text)));
  });
}

/** The stored receipt is tied to this candidate. A displayed acronym is optional in its envelope. */
export function sameKeyContactSubject(a: string, b: string) {
  const legal = (name: string) => name.normalize("NFKC").replace(/\s*\([A-Z][A-Z0-9.-]{1,11}\)\s*$/u, "");
  const left = legal(a), right = legal(b);
  return sameName(a, b) || ((left !== a.normalize("NFKC") || right !== b.normalize("NFKC")) &&
    left.trim().includes(" ") && sameName(left, right));
}

/** Side findings need a same-company anchor, just like the main findings. */
export function scopedKeyContactReceipt(receipt: KeyContactFollowup, dossier: Dossier,
  pages: ReadonlyMap<string, Page> = new Map()): ContactFollowup | undefined {
  const subject = dossier.name;
  if (!sameKeyContactSubject(subject, receipt.subject)) return;
  const anchors = subjectAnchors(dossier);
  const subjectIn = (text: string) => anchors.some(anchor => contains(text, anchor));
  const scopedExcerpt = (url: string, quote: string) => {
    if (!quote.trim() || otherEntity.test(quote)) return false;
    if (subjectIn(quote)) return true;
    const page = matchingPublicPage(pages, url);
    return Boolean(page && matchesExcerpt(page, quote) && !competingLegalEntity(quote) && subjectIn(page.title ?? "") &&
      (!officialCompanyPage(dossier, url) || officialCompanyPage(dossier, page.url ?? url)));
  };
  const facts = receipt.facts.filter(item => scopedExcerpt(item.sourceUrl, item.quote));
  const people = receipt.people.filter(item => scopedExcerpt(item.sourceUrl, item.quote));
  const exactCompany = (receipt.disclosures ?? []).filter(item => anchors.some(anchor => sameName(item.subject, anchor)) && item.scope !== "brand");
  function channelExcerpt(contact: Dossier["contacts"][number]) {
    const page = matchingPublicPage(pages, contact.sourceUrl) as Page | undefined;
    if (!page || !linkedDirect.test(contact.channel.trim())) return;
    if (contact.kind === "person") {
      const record = workPhoneRecord(dossier, contact, contact.channel, pages);
      if (record) return record;
    }
    return (page.contactRecords ?? []).concat(page.text.split(/[\r\n。；]+/u)).find(line => {
      const values = line.match(/[^\s<>@]+@[^\s<>@]+\.[^\s<>@.,;]+|\+?\d[\d ().–-]{6,24}\d/gu) ?? [];
      return values.some(value => sameChannel(value, contact.channel)) && scopedExcerpt(contact.sourceUrl, line) &&
        (contact.kind === "person" ? contains(line, contact.name) : contactBodyContext.test(fold(line)) ||
          /\b(?:contact|contato|office)\b/iu.test(line));
    });
  }
  const shared = (contact: {sourceUrl: string; channel: string}) => {
    const page = matchingPublicPage(pages,contact.sourceUrl);
    return page && sourceMarksSwitchboard(page,contact.channel);
  };
  const rawChannels = receipt.contacts.flatMap(contact => {
    if (shared(contact)) {
      const quote = companySwitchboardRecord(dossier,contact.channel,contact.sourceUrl,pages);
      return quote ? [{contact:{...contact,name:"",role:"公司共享总机",kind:"general" as const,
        status:"已核实原文列为公司共享总机（未实拨）"},quote,old:false}] : [];
    }
    const quote = channelExcerpt(contact);
    if (!quote) return [];
    const old = contact.kind === "person" && historical.test(quote + " " + contact.status + " " + contact.role);
    const year = old && /\b20\d{2}\b/u.exec(quote)?.[0];
    return [{ contact: old && year ? { ...contact, status: "历史工作渠道；" + year + " 年公开文件，现任及有效性待核" } : contact,
      quote, old }];
  });
  for (const { contact, quote, old } of rawChannels) {
    if (old || exactCompany.some(item => item.sourceUrl === contact.sourceUrl &&
      sameChannel(item.value, contact.channel) && (contact.kind === "person" ? sameName(item.name, contact.name) : item.field === "office"))) continue;
    exactCompany.push({ value: contact.channel, quote, subject, sourceUrl: contact.sourceUrl, originalRead: true, date: "",
      name: contact.name, purpose: contact.role,
      field: contact.kind !== "person" ? "office" : contact.channel.includes("@") ? "workEmail" : "workPhone" });
  }
  const belongs = (url: string, value: string, person = "") =>
    [...facts, ...people].some(item => item.sourceUrl === url &&
      contains(item.quote, value) && (!person || contains(item.quote, person))) ||
    (!person && (() => {
      const page = matchingPublicPage(pages, url);
      return Boolean(page && officialCompanyPage(dossier, url) && officialCompanyPage(dossier, page.url ?? url) &&
        subjectIn(page.title ?? "") && contains(page.text, value));
    })());
  return {
    ...receipt,
    people, facts, disclosures: exactCompany.filter(item => item.field !== "workPhone" ||
      !shared({sourceUrl:item.sourceUrl,channel:item.value})),
    addresses: receipt.addresses.filter(item => belongs(item.sourceUrl, item.address)),
    contacts: [...rawChannels.map(item => item.contact), ...receipt.contacts.filter(item =>
      !rawChannels.some(raw => raw.contact === item || raw.contact.sourceUrl === item.sourceUrl && sameChannel(raw.contact.channel, item.channel)) &&
      !(item.kind === "person" && shared(item)) &&
      belongs(item.sourceUrl, item.channel, item.kind === "person" ? item.name : ""))],
    website: scopedExcerpt(receipt.websiteEvidence.sourceUrl, receipt.websiteEvidence.quote) ? receipt.website : "",
    projectSignals: receipt.projectSignals?.filter(item => !otherEntity.test(item.quote) &&
      (scopedExcerpt(item.sourceUrl, item.quote) || Boolean(item.entityQuote && subjectIn(item.entityQuote)))),
    reassessment: null,
    // Field audit records describe the two required baseline rounds.
    fieldReviews: undefined,
  };
}
