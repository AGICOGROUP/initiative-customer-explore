import { z } from "zod";
import { discoveryUrl } from "./company-discovery";
import { companyWebsiteCandidate } from "./customer-summary";
import { disclosureSourceKey, matchesExcerpt } from "./disclosures";
import type { Disclosure, Dossier } from "./domain";
import type { PublicPage } from "./historical-research/evidence";

export const proChannel = z.object({
  value: z.string(), owner: z.string(), sourceUrl: z.string(), quote: z.string(),
  scope: z.enum(["company", "group", "directory", "person", "unknown"]),
});
export type ProChannel = z.infer<typeof proChannel>;
type Pages = ReadonlyMap<string, PublicPage>;
const words = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const legal = (value: string) => words(value)
  .replace(/(?:\s+(?:s a r l|s a|sarl|sas|sa|inc|ltd|limited|c o|gmbh|llc|plc))+$/u, "");
const containsCompany = (quote: string, owner: string) => {
  const name = legal(owner);
  const normalized = ` ${words(quote)} `;
  if (name.length < 4) return false;
  if (words(owner) !== name && normalized.includes(` ${words(owner)} `)) return true;
  return normalized.split(` ${name} `).slice(1).some(after =>
    /^(?:\d|referenciel\b|tous droits\b|all rights\b|copyright\b|siege\b|contact\b|headquarters\b|registered office\b|address\b|adresse\b|$)/u.test(after.trim()));
};
const host = (value: string) => URL.canParse(value) ? new URL(value).hostname.replace(/^www\./iu, "") : "";
const sameHost = (a: string, b: string) => !!host(a) && host(a) === host(b);
const domainLabel = (value: string) => {
  const labels=host(value).split(".");
  const countryNamespace=/^(?:co|com|org|net|gov|ac|edu)$/u.test(labels.at(-2) ?? "") && labels.at(-1)?.length === 2;
  return (labels.at(countryNamespace ? -3 : -2) ?? "").replace(/[^\p{L}\p{N}]/gu,"");
};
const officeMailbox = /^(?:contact(?:us)?|info|office|commercial|comercial|sales|vendas|accueil|reception|secretariat|atendimento|contato|general|enquiries|inquiries)(?:[._-](?:office|commercial|sales|service|general|maroc))?@[\p{L}\p{N}.-]+\.[a-z]{2,}$/iu;
const officialContext = /raison sociale|si[eè]ge(?: social)?|mentions l[eé]gales|official website|registered office|legal notice|copyright|©|contact(?:ez|s?\b)|company office|\bcompany website\b|\bcorporate headquarters\b|官网|总部|公司联系|办公邮箱/iu;
const restricted = /(?:recrut\w*|careers?|privac\w*|confidentialit\w*|investisseurs?|investor|presse|journalist\w*|press enquiries|m[eé]dias?|whistleblow\w*|former|historical|shared group|group[- ]wide|招聘|隐私|投资者|媒体|历史|集团共用)/iu;
const personalMailHost = /^(?:gmail\.com|outlook\.com|hotmail\.[a-z.]+|yahoo\.[a-z.]+|aol\.com|icloud\.com|proton(?:mail)?\.com|live\.com|gmx\.[a-z.]+|qq\.com|163\.com|126\.com|foxmail\.com)$/iu;

function evidence(item: ProChannel | null | undefined, d: Dossier, pages: Pages, mail = false) {
  if (!item || item.scope !== "company" || !legal(item.owner) || words(item.owner) !== words(d.name)) return;
  const sourceUrl = discoveryUrl(item.sourceUrl);
  let quote = item.quote.trim();
  const page = sourceUrl && (pages.get(sourceUrl) ?? pages.get(disclosureSourceKey(sourceUrl)));
  if (!page || quote.length < 16 || quote.length > 1300 ||
      !containsCompany(quote, d.name) || !sameHost(page.url ?? sourceUrl, sourceUrl)) return;
  if (!matchesExcerpt(page, quote)) {
    // A tool may put a mailto label inline while the local parser places the
    // address further down the same contact block. Require the exact URI and
    // the exact company/address anchor in the reopened original.
    const email = item.value.toLowerCase().trim();
    if (!mail || !page.links.some(link => link.toLowerCase() === "mailto:" + email) ||
        !sameHost(sourceUrl,"https://" + email.split("@").at(-1))) return;
    const compact = (text: string) => text.replace(/\s+/gu," ").trim();
    const anchor = compact(quote.split(/\r?\n/u).filter(line=>!line.toLowerCase().includes(email)).join(" "));
    const body = compact(page.text);
    const start = body.toLowerCase().indexOf(anchor.toLowerCase());
    const end = start < 0 ? -1 : body.toLowerCase().indexOf(email, start + anchor.length);
    if (anchor.length < 30 || !containsCompany(anchor,d.name) || !officialContext.test(anchor) ||
        end < 0 || end - start - anchor.length > 750) return;
    quote = body.slice(start,end+email.length);
    if (restricted.test(quote) || /copyright|©/iu.test(quote)) return;
  }
  return {sourceUrl, quote};
}

function channelDisclosure(d: Dossier, field: "website" | "office", value: string,
  proof: {sourceUrl: string; quote: string}): Disclosure {
  return {...proof, field, value, name: field === "office" ? d.name : "", subject: d.name,
    purpose: field === "office" ? "公司公开办公邮箱" : "官网主体已核",
    date: "", originalRead: true, ...(field === "office" ? { officialCompanyChannel: true } : {})};
}

export function applyProCompanyChannels(d: Dossier, data: {
  website?: ProChannel | null; company_email?: ProChannel | null;
}, pages: Pages): Dossier {
  const next = {...d, disclosures: [...(d.disclosures ?? [])]};
  const site = companyWebsiteCandidate(discoveryUrl(data.website?.value ?? ""));
  const siteProof = evidence(data.website, d, pages);
  const brand = legal(d.name).replace(/\s+/gu,"");
  const label = domainLabel(site);
  const localHeadquarters = label.length >= 5 && brand.includes(label) && /\.[a-z]{2}$/iu.test(host(site)) &&
    /^(?:si[eè]ge(?: social)?|registered office|(?:corporate )?headquarters|总部)\b/iu.test(siteProof?.quote ?? "") &&
    !/\b(?:subsidiary|group|directory|listing|member profile)\b|集团|名录/iu.test(siteProof?.quote ?? "");
  const brandedHost = label.length >= 5 && (brand === label || localHeadquarters);
  const issuerLink = Boolean(siteProof && siteProof.quote.toLowerCase().includes(host(site)) &&
    /\b(?:EPD (?:commissioner|owner)|document issuer|declara(?:nt|tion owner))\b/iu.test(siteProof.quote));
  if (site && siteProof && sameHost(site, siteProof.sourceUrl) && (officialContext.test(siteProof.quote) || issuerLink) &&
      brandedHost &&
      (!next.website || sameHost(next.website, site))) {
    if (!next.websiteEvidence || !next.website) {
      next.website ||= site;
      next.websiteEvidence = siteProof;
    }
    if (!next.disclosures.some(item => item.field === "website" && item.value === next.website && !item.scope))
      next.disclosures.push(channelDisclosure(next, "website", next.website, siteProof));
    next.unverifiedWebsite = undefined;
  } else if (site && data.website?.scope === "company" && legal(data.website.owner) === legal(d.name) &&
      discoveryUrl(data.website.sourceUrl) && !next.website && !next.unverifiedWebsite) {
    next.unverifiedWebsite = {url:site, sourceUrl:discoveryUrl(data.website.sourceUrl), reason:"官网线索尚未独立核实法人归属"};
  }
  const mail = data.company_email?.value.trim() ?? "";
  const mailProof = evidence(data.company_email, d, pages,true);
  const mailDomain = mail.split("@").at(-1) ?? "";
  const sharedWithPerson = next.contacts.some(contact => contact.kind === "person" && contact.channel.toLowerCase() === mail.toLowerCase());
  const officialSite = next.disclosures.find(item => item.field === "website" && !item.scope &&
    legal(item.subject) === legal(d.name) && sameHost(item.value, item.sourceUrl));
  if (mailProof && officeMailbox.test(mail) && !personalMailHost.test(mailDomain) && !sharedWithPerson &&
      officialContext.test(mailProof.quote) && !restricted.test(mailProof.quote) &&
      mailProof.quote.match(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[a-z]{2,}/giu)?.some(value => value.toLowerCase() === mail.toLowerCase()) &&
      (!!officialSite && sameHost(officialSite.value, mailProof.sourceUrl)
        || sameHost("https://" + mailDomain, mailProof.sourceUrl) &&
          (legal(d.name).replace(/\s+/gu,"") === domainLabel(mailProof.sourceUrl)))) {
    if (!next.disclosures.some(item => item.field === "office" && item.officialCompanyChannel &&
        item.value.toLowerCase() === mail.toLowerCase()))
      next.disclosures.push(channelDisclosure(next, "office", mail, mailProof));
  } else if (mail && officeMailbox.test(mail) && !personalMailHost.test(mailDomain) && data.company_email?.scope === "company" &&
      legal(data.company_email.owner) === legal(d.name) && discoveryUrl(data.company_email.sourceUrl) && !sharedWithPerson &&
      !restricted.test(data.company_email.quote) && !next.disclosures.some(item=>item.field === "office" && item.value.toLowerCase() === mail.toLowerCase())) {
    const channels = next.unverifiedContacts ?? [];
    if (!channels.some(item=>item.channel.toLowerCase() === mail.toLowerCase()))
      next.unverifiedContacts = [...channels,{kind:"department",name:d.name,role:"企业邮箱归属待核",
        channel:mail,sourceUrl:discoveryUrl(data.company_email.sourceUrl),status:"当前有效性待核实"}];
  }
  return next;
}

export const proChannelSources = (data: {website?: ProChannel | null; company_email?: ProChannel | null}) =>
  [...new Set([data.website?.sourceUrl, data.company_email?.sourceUrl].filter((url): url is string => Boolean(url))
    .map(disclosureSourceKey).filter(Boolean))];
