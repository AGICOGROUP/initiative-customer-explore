import type { Candidate } from "./company-queue";
import { companyDiscoveryEvidence, discoveryUrl } from "./company-discovery";
import { disclosedDossier, matchingPublicPage, matchesExcerpt, sameName } from "./disclosures";
import { dossierPeople, contactNeedsVerification, contactPriority } from "./dossier-presentation";
import type { Dossier } from "./domain";
import { companyRegistrationAnchors } from "./profile-gap-plan";
import { hostname } from "./company-identity";
import type { PublicPage } from "./historical-research/evidence";
import { companySwitchboardRecord, datedPastRole, expiredContactNotice, namedWorkPhone, sourceMarksSwitchboard } from "./contact-record-evidence";

const shared = /^(?:info|office|contact|contato|atendimento|sac|reception|receptionist|support|service|helpdesk|customer|general|sales|vendas|comercial|procurement|purchasing|compras|licens\w*|licenc\w*|permit\w*|ambiental|environment\w*|fiscal|finance|recrut\w*|recrute|rh|hr|admin)(?:[._+-][^@]*|[0-9]+)?@/iu;
const restricted = /permit (?:helpdesk|office|inquiries)|licen[cç]a(?:mento)?(?:\s+ambiental)?\s+(?:central|helpdesk|contato)|regulatory helpline|environmental permits? only|exclusively for (?:environmental )?permits?|exclusiv[oa] para licenciamento|受理许可|许可证咨询|审批机关|仅供(?:报批|许可)|政府客服|招聘|隐私|shared|switchboard|总机|former|历史|外部代理/iu;
const words = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const includes = (value: string, target: string) => Boolean(words(target)) &&
  (" " + words(value) + " ").includes(" " + words(target) + " ");
const valueKey = (value: string) => value.includes("@") ? value.trim().toLowerCase() : value.replace(/\D/gu, "");

export function corroboratedWorkContacts(dossier: Dossier, pages: ReadonlyMap<string, PublicPage>,
  proposals: Dossier["contacts"] = []) {
  const view = disclosedDossier(dossier);
  const blocked = new Map<string,string>();
  const offices = new Set(view.contacts.filter(item => item.kind !== "person").map(item => valueKey(item.channel)));
  const ownerHost = hostname(dossier.website);
  const ownerPath = URL.canParse(dossier.website) ? new URL(dossier.website).pathname.replace(/\/$/u, "") : "";
  const registry = companyRegistrationAnchors(dossier);
  const ownsPage = (url: string, title: string) => Boolean(dossier.websiteEvidence && ownerHost &&
    hostname(url) === ownerHost && URL.canParse(url) &&
    (ownerPath ? new URL(url).pathname.startsWith(ownerPath + "/") || new URL(url).pathname === ownerPath :
      includes(title, dossier.name)));
  const scoped = (record: string, url: string, title: string) =>
    includes(record, dossier.name) || registry.some(anchor => includes(record, anchor)) ||
    ownsPage(url, title);
  const available = (name: string, channel: string, url: string) => {
    const key = valueKey(channel);
    if (!key || shared.test(channel.trim()) || offices.has(key)) return false;
    const page = matchingPublicPage(pages, url) as PublicPage | undefined;
    const lines = page?.text.split(/[;；。\r\n]+/u).map(line => line.trim()).filter(Boolean) ?? [];
    const containsChannel = (value: string) => channel.includes("@") ? value.toLowerCase().includes(channel.toLowerCase()) :
      [...value.matchAll(/\+?\d[\d ().–-]{6,24}\d/gu)].some(hit => valueKey(hit[0]) === key);
    if (page && (sourceMarksSwitchboard(page,channel) || expiredContactNotice(page)) || lines.some((line, index) => containsChannel(line) && (restricted.test(line) ||
        /^(?:channel purpose|contact purpose|finalidade|uso do canal|渠道用途)\s*[:：]/iu.test(lines[index + 1] ?? "") &&
        restricted.test(lines[index + 1])))) {
      blocked.set(JSON.stringify([url,key]),url);
      return false;
    }
    const matches = (quote: string, originalTitle: string, sourceUrl: string) =>
      !restricted.test(quote) && includes(quote, name) &&
      containsChannel(quote) &&
      scoped(quote, sourceUrl, originalTitle);
    const declarations = (dossier.disclosures ?? []).filter(item => !item.scope &&
      (item.field === "workPhone" || item.field === "workEmail") && sameName(item.name, name) &&
      valueKey(item.value) === key && sameName(item.subject, dossier.name) &&
      item.sourceUrl === url && !restricted.test(item.purpose));
    if (declarations.some(item => matches(item.quote, page?.title ?? "", page?.url ?? url) ||
        page && item.entityQuote && matchesExcerpt(page, item.entityQuote) && includes(item.entityQuote, dossier.name) &&
        matchesExcerpt(page, item.quote) && matches(item.entityQuote + "\n" + item.quote, page.title ?? "", page.url ?? url))) return true;
    if (!page) return false;
    if (page.personCards?.some(card => sameName(card.company, dossier.name) && sameName(card.name, name) &&
        card.channels.some(value => valueKey(value) === key))) return true;
    return lines.some(line => matches(line, page.title ?? "", page.url ?? url));
  };
  const safe = (contact: Dossier["contacts"][number]) => contact.kind !== "person" ||
    !datedPastRole(dossier, contact) && !restricted.test(contact.role + " " + contact.status) &&
    (available(contact.name, contact.channel, contact.sourceUrl) ||
      !blocked.has(JSON.stringify([contact.sourceUrl,valueKey(contact.channel)])) && !offices.has(valueKey(contact.channel)) &&
      namedWorkPhone(dossier, contact, contact.channel, pages));
  const disclosures = dossier.disclosures?.filter(item =>
    !["workPhone", "workEmail"].includes(item.field) || available(item.name, item.value, item.sourceUrl));
  const contacts = dossier.contacts.filter(safe);
  for (const contact of [...dossier.contacts,...dossier.unverifiedContacts ?? [], ...proposals]) {
    const key = valueKey(contact.channel);
    if (contacts.some(other => other.kind !== "person" && valueKey(other.channel) === key) ||
        !companySwitchboardRecord(dossier,contact.channel,contact.sourceUrl,pages)) continue;
    offices.add(key);
    contacts.push({...contact, name:"", role:"公司共享总机", kind:"general",
      status:"已核实原文列为公司共享总机（未实拨）"});
  }
  for (const contact of dossier.unverifiedContacts ?? []) {
    if (contact.kind !== "person" || offices.has(valueKey(contact.channel)) ||
        (dossier.unverifiedContacts ?? []).some(other => valueKey(other.channel) === valueKey(contact.channel) &&
          (other.kind !== "person" || !sameName(other.name, contact.name))) ||
        restricted.test(contact.role + " " + contact.status) ||
        !namedWorkPhone(dossier, contact, contact.channel, pages) ||
        contacts.some(other => valueKey(other.channel) === valueKey(contact.channel))) continue;
    contacts.push({ ...contact, status: "已核实同一公开联络区块列为本人工作电话（原公告业务用途，未实拨）" });
  }
  const unverifiedContacts = dossier.unverifiedContacts?.filter(item => !contacts.some(confirmed =>
    (confirmed.kind === item.kind && sameName(confirmed.name, item.name) ||
      confirmed.kind === "general" && confirmed.role === "公司共享总机" && confirmed.sourceUrl === item.sourceUrl) &&
    valueKey(confirmed.channel) === valueKey(item.channel)));
  const keyContacts = dossier.keyContacts && {
    ...dossier.keyContacts,
    people: dossier.keyContacts.people.map(person => ({ ...person, channels: person.channels.filter(safe) })),
  };
  if (keyContacts?.directStatus === "verified" && !keyContacts.people.some(person => person.channels.length))
    keyContacts.directStatus = "unknown";
  const detail = "原文标明渠道仅供专项事务、共享用途、历史任职或公告已过明确截止日期，不能作为该负责人当前工作直联";
  const missing = [...new Set(blocked.values())].filter(url => !dossier.gaps.some(gap =>
    gap.detail === detail && gap.attempts.includes(url)));
  return { ...dossier, contacts, unverifiedContacts, disclosures, keyContacts, gaps: [
    ...dossier.gaps,
    ...missing.map(url => ({ category: "联系渠道" as const, status: "待更新" as const, detail, attempts: [url] })),
  ] };
}

/** Assemble the scoped inputs for the existing specialist instead of launching another round. */
export function contactSearchPlan(candidate: Candidate, dossier: Dossier) {
  const displayed = disclosedDossier(dossier);
  const distinct = (entries: string[]) => [...new Set(entries.filter(Boolean))];
  const sites = (candidate.discoveryRecord?.relationships ?? []).filter(item => item.kind === "site");
  const related = (candidate.discoveryRecord?.relationships ?? []).filter(item => item.kind === "brand" || item.kind === "group");
  const subjects = [dossier.name, candidate.name, ...dossier.aliases].slice(0, 6);
  const people = dossierPeople(displayed).filter(person => person.name && person.role).slice(0, 3).map(person => ({
    name: person.name, role: person.role, positionSource: person.sourceUrl,
    hasDirect: person.channels.some(channel => !contactNeedsVerification(channel) && contactPriority(channel) < 3),
  }));
  const locations = distinct([candidate.location ?? "", dossier.city, ...sites.map(item => item.name)]).slice(0, 5);
  const originals = distinct([
    displayed.website,
    ...people.map(person => person.positionSource),
    ...sites.map(item => item.sourceUrl),
    ...companyDiscoveryEvidence(candidate).filter(item => item.basis === "original").map(item => item.sourceUrl),
  ].map(discoveryUrl)).slice(0, 6);
  const registration = distinct([...companyRegistrationAnchors(dossier),
    candidate.discoveryRecord?.registrationId ?? ""]).slice(0, 4);
  return {
    subjects: distinct(subjects), locations, registration, originals, people,
    relatedScopes: related.slice(0, 4).map(({kind, name, sourceUrl}) => ({kind, name, sourceUrl})),
    sequence: [
      people.length ? "以在任人选的姓名＋同主体或同厂站＋当地联系方式术语优先补本人电话或邮件；先复读岗位来源，若已查明无需再次打开。" :
        "用法人名或登记号＋实际厂址，查企业团队、厂站资料、公告、签署文件和年报中的实际任职人。",
      "依次核对采购/设备/维保、生产运营/厂务、高管或法定董事。普通员工、历史和项目专属权责注明范围。",
      "沿有据的分支、集团或关联法人页反查目标公司人员；确认签署方、任期及业务用途。集团共享、代办或外部供应商资料分开记录。",
      "本人需在原文具名对应工作电话或邮箱，分别核对。缺直联继续保留明确的企业/分支转接；历史或用途受限渠道留待核。",
    ],
  };
}
