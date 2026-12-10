import type { Dossier } from "./domain";
import { disclosedDossier } from "./disclosures";
import { hostname, legalName, normalized, registration, sameEntity } from "./company-identity";
import { contactNeedsVerification, contactPriority, displayedKeyContacts } from "./dossier-presentation";
import { reportedAppointment } from "./governance-evidence";

const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const phone = /^\+?[\d .()–-]{7,}(?:\s*(?:转|ext\.?|x)\s*\d+)?$/iu;
const unique = (values: string[]) => [...new Set(values.map(value => value.trim()).filter(Boolean))];
const identity = (value: string) => value.trim().normalize("NFC").toLowerCase();

type Card = { id: string; dossier: Dossier; created_at?: string | Date };
const grades = new Set(["AA", "A", "B", "C", "C1"]);
function savedGrade(d: Dossier) {
  const options = [d.enterpriseRating?.grade, d.projectRating?.grade, d.grade];
  return options.find((value) => typeof value === "string" && grades.has(value)) ?? "";
}
export type CustomerContact = { name: string; role: string; emails: string[]; phones: string[] };

const sharedMailbox = /^(?:info|office|contact(?:us)?|contato|admin|support|sales|procurement|achats?|recrute|hr|finance|marketing|service|privacy|press)(?:[._+-]\w+)?@/iu;
const realWorkEmail = (value: string) => email.test(value) && !sharedMailbox.test(value) && !/[＊*•]|xxx/iu.test(value);
const realWorkPhone = (value: string) => {
  const size = value.split(/\s*(?:转|ext\.?|x)\s*/iu)[0].replace(/\D/gu, "").length;
  return phone.test(value) && size >= 7 && size <= 15;
};
export function customerHasDirectContact({ contacts }: { contacts: CustomerContact[] }) {
  return contacts.some(person => person.emails.some(realWorkEmail) || person.phones.some(realWorkPhone));
}

function website(value: string) {
  if (!URL.canParse(value)) return "";
  const url = new URL(value);
  return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? value : "";
}

export type ContactFillField = "website" | "officeEmail" | "keyContact";
const otherScope = /集团共享|关联主体|子公司专用|母公司|品牌渠道|仅供|历史|曾用|集团转接|third.party|parent company|group shared|group.?wide|brand only|former website|historical/iu;
const externalHosts = /(?:^|\.)(?:linkedin\.com|facebook\.com|instagram\.com|dnb\.com|kompass\.com|crunchbase\.com|opencorporates\.com|google\.[a-z.]+)$/iu;
export const sameBusinessHost = (a: string, b: string) => Boolean(a && b &&
  (a === b || a.endsWith("." + b) || b.endsWith("." + a)));
export function companyWebsiteCandidate(value: string) {
  const url = website(value);
  if (!url) return "";
  const parsed = new URL(url);
  return !externalHosts.test(parsed.hostname) && !/^(?:\/[^/]+){0,2}\/(?:directory|companies|company-profile|annuaire|directories)(?:\/|$)/iu.test(parsed.pathname) ? url : "";
}
function scopedCompanyWebsite(d: Dossier) {
  const legalDisclosure = d.disclosures?.find(item => item.field === "website" && !item.scope &&
    normalized(item.subject) === normalized(d.name) && item.originalRead && item.quote && website(item.sourceUrl) &&
    companyWebsiteCandidate(item.value) && !otherScope.test(item.purpose + " " + item.quote));
  if (legalDisclosure) return legalDisclosure.value;
  const target = companyWebsiteCandidate(d.website || "");
  if (!target) return "";
  const host = hostname(target);
  if (d.disclosures?.some(item=>item.field === "brandWebsite" && item.value === target) ||
      otherScope.test(d.websiteEvidence?.quote ?? "")) return "";
  const evidence = d.websiteEvidence;
  if (evidence?.quote && evidence.sourceUrl && sameBusinessHost(host, hostname(evidence.sourceUrl))) return target;
  const company = normalized(d.name.replace(/(?:\b(?:ltd|limited|inc|plc|sarl|llc|gmbh|corp|co|s\.?a\.?)\.?\s*)+$/iu,"").trim());
  const label = normalized(host.split(".")[0]);
  return d.website && label.length >= 5 && company === label ? target : "";
}

const customerDisclosureFields = new Set(["website", "brandWebsite", "business", "address", "office",
  "person", "role", "workEmail", "workPhone"]);

function customerDossier(d: Dossier) {
  const disclosures = d.disclosures?.filter(item => !customerDisclosureFields.has(item.field) ||
    (!item.scope && (!item.subject.trim() || normalized(item.subject) === normalized(d.name))));
  return disclosedDossier({...d, disclosures});
}

export function customerContactFill({contactFillWebsite,contactFillOfficeEmails,contacts}:
  {contactFillWebsite:string;contactFillOfficeEmails:string[];contacts:CustomerContact[]}) {
  const missing: ContactFillField[] = [];
  if (!contactFillWebsite) missing.push("website");
  if (!contactFillOfficeEmails.length) missing.push("officeEmail");
  if (!customerHasDirectContact({contacts})) missing.push("keyContact");
  return {missing,eligible:missing.length > 0};
}

function profile(d: Dossier) {
  const business = d.business?.trim() ?? "";
  const fromFacts = (d.facts ?? []).filter(fact => fact.kind === "fact" && fact.sourceUrl &&
    ["业务与设备场景", "体量与设施", "相关业务活跃"].includes(fact.category) &&
    !/^(?:数值或解释待复核|未核实|待核)/u.test(fact.claim))
    .slice(0, 3).map(fact => fact.claim).join(" ");
  const source = (business && !/^(?:相关)?业务(?:情况)?待核实[。.]?$/u.test(business) ? business : fromFacts)
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/gu, "$1");
  const text = source.replace(/\s+/gu, " ").trim();
  const sentences = text.match(/[^。！？]+[。！？]?\s*/gu) ?? [];
  const preview = sentences.slice(0, 3).join("").trim();
  return preview.length > 420 ? preview.slice(0, 419).trimEnd().toWellFormed() + "…" : preview;
}

const legalSuffix = /(?:\bltd\.?|\blimited|\binc\.?|\bllc|\bgmbh|\bs\.?\s*a\.?|\bs\.?\s*a\.?\s*r\.?\s*l\.?|\bplc)$/iu;
const sourceKey = (url: string) => website(url) ? new URL(url).href : "";
function comparableSources(d: Dossier) {
  return new Set([
    ...(d.discoveryResult?.evidence ?? []).map(item=>item.sourceUrl),
    ...(d.discoveryResult?.facilities ?? []).map(item=>item.sourceUrl),
    ...d.facts.filter(item=>item.kind==="fact").map(item=>item.sourceUrl),
  ].map(sourceKey).filter(Boolean));
}
function conflictingRegistration(a: Dossier, b: Dossier) {
  const first = registration(a), second = registration(b);
  return Boolean(first && second && first !== second);
}
const words = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "")
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const mentions = (quote: string, name: string) => (" " + words(quote) + " ").includes(" " + name + " ");
const detailedNumbers = (quote: string) => (quote.match(/\d(?:[ . ]?\d){4,}/gu) ?? []).map(n => n.replace(/\D/gu, ""));

function sameDisclosedEntity(a: Dossier, b: Dossier) {
  const records = (d: Dossier) => (d.discoveryResult?.evidence ?? [])
    .filter(e => e.supports !== "fit" && e.quote.trim() && sourceKey(e.sourceUrl));
  const left = records(a), right = records(b);
  const first = words(a.name), second = words(b.name);
  if (first.length < 7 || second.length < 7) return false;
  const shared = left.flatMap(x => right.filter(y => sourceKey(x.sourceUrl) === sourceKey(y.sourceUrl))
    .map(y => ({url: sourceKey(x.sourceUrl), first: x.quote, second: y.quote})));
  if (first === second) {
    const named = shared.filter(x => mentions(x.first, first) && mentions(x.second, first));
    // Two separate records with the named subject, including the same substantive passage.
    return new Set(named.map(x => x.url)).size >= 2 &&
      named.some(x => words(x.first).length >= 38 && words(x.first) === words(x.second));
  }
  const [short, full, fullRecords] = first.length < second.length
    ? [first, second, right] as const : [second, first, left] as const;
  const fullName = (first.length < second.length ? b.name : a.name).trim();
  const city = normalized(a.city);
  if (!city || city !== normalized(b.city) || !full.startsWith(short + " ") || !legalSuffix.test(fullName)) return false;
  const expandedName = words(fullName.replace(legalSuffix, ""));
  if (expandedName === short) return false;
  return shared.some(named => {
    if (!mentions(named.first, short) && !mentions(named.second, short)) return false;
    const domain = new URL(named.url).hostname;
    return fullRecords.some(x => new URL(x.sourceUrl).hostname === domain && mentions(x.quote, expandedName)) &&
      shared.some(other => other.url !== named.url && new URL(other.url).hostname === domain &&
        detailedNumbers(other.first).some(n => detailedNumbers(other.second).includes(n)));
  });
}

function sameCardEntity(a: Dossier, b: Dossier) {
  if (normalized(a.country) !== normalized(b.country) || conflictingRegistration(a,b)) return false;
  if (sameEntity(a,b) || sameDisclosedEntity(a,b)) return true;
  const name=legalName(a.name);
  if (name.length < 7 || name !== legalName(b.name)) return false;
  if ((!a.city.trim() || !b.city.trim()) && legalSuffix.test(a.name.trim()) && legalSuffix.test(b.name.trim())) return true;
  const sources=comparableSources(a);
  // An exact source record supplements a differing old address. Shared general
  // material alone does not merge disconnected companies with short names.
  return [...comparableSources(b)].some(url=>sources.has(url)) &&
    (legalSuffix.test(a.name.trim()) || a.discoveryResult?.facilities?.some(first=>
      first.site.trim() && b.discoveryResult?.facilities?.some(second=>normalized(first.site)===normalized(second.site))) ||
      !a.city.trim() || !b.city.trim() ||
      normalized(a.city).includes(normalized(b.city)) || normalized(b.city).includes(normalized(a.city)));
}

function groupFacilities(dossiers: Dossier[]) {
  type Facility = NonNullable<NonNullable<Dossier["discoveryResult"]>["facilities"]>[number];
  const entries: {facility:Facility; dossier:Dossier}[]=[];
  for (const dossier of dossiers) for (const facility of dossier.discoveryResult?.facilities ?? []) {
    if (!facility.site.trim()) continue;
    const existing=entries.find(entry=>{
      const a=entry.facility, oldCity=normalized(entry.dossier.city), city=normalized(dossier.city);
      if(a.id && a.id===facility.id) return true;
      const name=normalized(facility.site);
      if(!name || normalized(a.site)!==name) return false;

      const oldPlace=oldCity && name.includes(oldCity), newPlace=city && name.includes(city);
      const relatedPlaces=oldCity && city && (oldCity.includes(city) || city.includes(oldCity));
      const left=comparableSources(entry.dossier), right=comparableSources(dossier);
      const sharedRef=Boolean(a.sourceUrl && right.has(sourceKey(a.sourceUrl)) ||
        facility.sourceUrl && left.has(sourceKey(facility.sourceUrl)));
      return sharedRef && (oldPlace || newPlace || relatedPlaces);
    });
    if (!existing) entries.push({facility,dossier});
    // A newer observation may be incomplete. Retain the last conclusive
    // observation when both records have already been bound to this site.
    else if (existing.facility.status === "pending" && facility.status !== "pending" && facility.sourceUrl && facility.quote) {
      existing.facility = facility;
      existing.dossier = dossier;
    }
  }
  return entries.map(entry=>entry.facility);
}
export function customerSummaries<T extends Card>(cards: T[]) {
  const groups: T[][] = [];
  for (const card of cards) {
    const compatible = groups.filter(group =>
      group.every(entry => !conflictingRegistration(entry.dossier,card.dossier)) &&
      group.some(entry => entry.id === card.id || sameCardEntity(entry.dossier,card.dossier)));
    // An ambiguous backward alias cannot bridge two groups with different identities.
    if (compatible.length === 1) compatible[0].push(card);
    else groups.push([card]);
  }

  return groups.map(entries => {
    const card = entries[0];
    const rawDossiers = [...entries].sort((a, b) => (Date.parse(String(b.created_at ?? "")) || 0) - (Date.parse(String(a.created_at ?? "")) || 0))
      .map(entry => entry.dossier);
    const explicitProfile = rawDossiers.map(d => d.disclosures?.find(item =>
      item.field === "business" && item.purpose === "公开企业画像" && item.originalRead && item.value.trim() &&
      !item.scope && normalized(item.subject) === normalized(d.name) && item.quote && website(item.sourceUrl))?.value.trim()).find(Boolean) ?? "";
    const dossiers = rawDossiers.map(customerDossier);
    const contactFillWebsite = rawDossiers.map(scopedCompanyWebsite).find(Boolean) ?? "";
    const scopedDisclosures = rawDossiers.flatMap(d => (d.disclosures ?? []).filter(item =>
      !item.scope && normalized(item.subject) === normalized(d.name)));
    const websiteKind = scopedDisclosures.find(item => item.originalRead && item.field === "website" && item.value === contactFillWebsite &&
      ["企业客户入口","协会名录披露官网"].includes(item.purpose))?.purpose ?? "";
    const contactLeads = [...new Map(scopedDisclosures.filter(item => item.originalRead && item.field === "profileFact" &&
      [reportedAppointment,"历史职务披露"].includes(item.purpose)).map(item =>
      [JSON.stringify([identity(item.name),identity(item.value),item.purpose,item.date]), item])).values()];
    const officialHost = hostname(contactFillWebsite);
    const contactFillOfficeEmails = unique(dossiers.flatMap(d => (d.contacts ?? []).filter(contact => {
      const channel = contact.channel.trim();
      if (contact.kind === "person" || !email.test(channel) || /[＊*•]|xxx/iu.test(channel) ||
          contactNeedsVerification(contact) || contactPriority(contact) >= 3 || otherScope.test(contact.role + " " + contact.status)) return false;
      const domain = channel.split("@").at(-1)?.toLowerCase() ?? "";
      const source = hostname(contact.sourceUrl);
      const declared = (d.disclosures ?? []).find(item => item.field === "office" && !item.scope &&
        normalized(item.subject) === normalized(d.name) && identity(item.value) === identity(channel) &&
        item.sourceUrl === contact.sourceUrl && !otherScope.test(item.purpose));
      return (declared?.officialCompanyChannel === true && sameBusinessHost(officialHost, source)) ||
        (sameBusinessHost(officialHost, domain) && (sameBusinessHost(officialHost, source) || Boolean(declared))) ||
        (!officialHost && sameBusinessHost(domain, source) && (declared ||
          normalized(contact.name) === normalized(d.name) && scopedCompanyWebsite({...d,website:contact.sourceUrl}) !== ""));
    }).map(contact => contact.channel)));
    const routingChannels = [...new Map(scopedDisclosures.filter(item => item.originalRead && item.field === "relatedOffice" &&
      item.purpose.startsWith("企业公开转接 · "))
      .map(item => [identity(item.value),item])).values()].filter(item =>
      item.reviewBasis !== "indexed-cross-reference" || !contactFillOfficeEmails.includes(item.value));
    const addressRecords = [...new Map(dossiers.flatMap(d => d.addresses ?? []).filter(a => a.address.trim())
      .map(a => [JSON.stringify([a.address, a.type, a.sourceUrl]), a])).values()];
    const addresses = unique(addressRecords.map(a => a.address));
    const facilities = groupFacilities(dossiers);
    const sites = unique(facilities.map(facility=>facility.site));
    const office = dossiers.flatMap(d => d.contacts ?? [])
      .filter(c => c.kind !== "person" && !contactNeedsVerification(c) && contactPriority(c) < 3)
      .sort((a, b) => contactPriority(a) - contactPriority(b));
    type KeyPerson = ReturnType<typeof displayedKeyContacts>[number];
    const people = new Map<string, CustomerContact>();
    const personEvidence = new Map<string, KeyPerson>();
    for (const d of dossiers) {
      for (const person of displayedKeyContacts(d)) {
        const name = identity(person.name);
        const current = people.get(name);
        if (current && identity(current.role) !== identity(person.role)) continue;
        if (!current && people.size >= 2) continue;
        const existing = personEvidence.get(name);
        personEvidence.set(name, existing ? {...existing, channels:[...existing.channels, ...person.channels]} : person);
        const values = person.channels.map(c => c.channel.trim());
        people.set(name, {
          name: person.name, role: person.role,
          emails: unique([...(current?.emails ?? []), ...values.filter(realWorkEmail)]),
          phones: unique([...(current?.phones ?? []), ...values.filter(realWorkPhone)]),
        });
      }
    }
    const officeEmails = unique(office.map(c => c.channel.trim()).filter(v => email.test(v)));
    const officePhones = unique(office.map(c => c.channel.trim()).filter(v => phone.test(v)));
    const resultOfficeEmails = contactFillOfficeEmails.length ? contactFillOfficeEmails :
      unique(office.filter(c => !otherScope.test(c.role + " " + c.status)).map(c => c.channel.trim()).filter(v => email.test(v)));
    const companyChannels = office.filter((channel, index) =>
      office.findIndex(candidate => identity(candidate.channel) === identity(channel.channel)) === index);
    const sharedEmail = new Set(officeEmails.map(identity));
    const sharedPhone = new Set(officePhones.map(n => n.replace(/\D/gu, "")));
    for (const item of routingChannels) {
      if (email.test(item.value)) sharedEmail.add(identity(item.value));
      if (phone.test(item.value)) sharedPhone.add(item.value.replace(/\D/gu,""));
    }
    const peopleForCompany = [...people.values()];
    const contacts = peopleForCompany.map(person => ({
      ...person,
      emails: person.emails.filter(v => !sharedEmail.has(identity(v)) && !peopleForCompany.some(other => other !== person && other.emails.some(email => identity(email) === identity(v)))),
      phones: person.phones.filter(v => !sharedPhone.has(v.replace(/\D/gu, "")) && !peopleForCompany.some(other => other !== person && other.phones.some(phone => phone.replace(/\D/gu, "") === v.replace(/\D/gu, "")))),
    }));
    const keyPeople = contacts.flatMap(person => {
      const proof = personEvidence.get(identity(person.name));
      if (!proof) return [];
      const approved = new Set([...person.emails, ...person.phones]);
      const channels = new Map<string, KeyPerson["channels"][number]>();
      for (const channel of proof.channels) {
        const value = channel.channel.trim();
        if (approved.has(value) && !channels.has(value)) channels.set(value, channel);
      }
      return [{...proof, channels:[...channels.values()]}];
    });
    const websiteLead = dossiers.map(d => website(d.website || "")).find(Boolean) ?? "";
    return {
      card, cardIds: entries.map(entry => entry.id), name: card.dossier.name, addresses, addressRecords, sites, facilities,
      grade: dossiers.map(savedGrade).find(Boolean) ?? "",
      region: unique([card.dossier.country || "", card.dossier.city || ""]).join(" / "),
      website: websiteLead, resultWebsite: contactFillWebsite || websiteLead,
      explicitProfile, profile: explicitProfile || dossiers.map(profile).find(Boolean) || "",
      officeEmails, officePhones, companyChannels, contacts, keyPeople, contactFillWebsite, contactFillOfficeEmails,
      resultOfficeEmails, websiteKind, routingChannels, contactLeads,
    };
  });
}
