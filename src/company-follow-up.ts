import { createHash, randomUUID } from "node:crypto";
import type { DB } from "./db";
import type { Dossier } from "./domain";
import { hostname, registration } from "./company-identity";
import { datedPastRole, expiredContactNotice, soleExecutiveRole, sourceMarksSwitchboard } from "./contact-record-evidence";
import { companyWebsiteCandidate, customerContactFill, customerHasDirectContact as hasDirect, customerSummaries, sameBusinessHost, type ContactFillField } from "./customer-summary";
import { disclosedDossier } from "./disclosures";
import { displayedKeyContacts } from "./dossier-presentation";
import { protectResearchText } from "./research-privacy";
import { enterpriseRating } from "./enterprise-rating";
import { declaredSiteOperator, operatorNoticeLinks } from "./site-operator-evidence";
import { disclosedAppointmentRows, reportAppointmentPeriod, reportedAppointment } from "./governance-evidence";
import type { FollowUpGrade } from "./company-follow-up-protocol";
import { FollowUpError, model, type Finding, type FollowUpReceipt } from "./deepseek-follow-up";
import { contactCodexBudgetMs, contactCodexModel, ContactExecutorUnavailable, researchContactsWithCodex, type CodexContactReceipt } from "./codex-contact-follow-up";

export type FollowUpCard = { id: string; run_id: string; dossier: Dossier };
type Accepted = Omit<Finding, "page" | "field"> & {
  field: Finding["field"] | "rating"; sourceUrl: string; workbenchFill?: boolean; specialistUse?: string; reportedYear?: string;
  siteKind?: "portal" | "directory";
  officialCompanyChannel?: true;
  indexedOfficeEmail?: {url:string;quote:string};
};
type RoundLog = {
  id: string; fields: ContactFillField[]; status: "started" | "settled" | "interrupted";
  attempted: string[]; read: string[]; searches: number; models: number; changed?: string[]; reason?: string;
  opened?: string[]; queries?: string[];
  transport?: FollowUpReceipt["transport"]; failed?: boolean; recoveryClass?: "transient" | "protocol";
  fieldDecisions?: Partial<Record<Finding["field"], { rejectedEvidence: number; unchanged: number; conflict: number }>>;
  sourceRejections?: CodexContactReceipt["sourceRejections"];
  responseShape?: Parameters<NonNullable<import("./deepseek-follow-up").ContactSearchRound["observeResponse"]>>[0];
};
type ContactProgress = {
  startedAt: number; rounds: RoundLog[]; missing: ContactFillField[];
  spentMs?: number; activeSince?: number; requeuedAt?: number; plannedRounds?: number;
  evidence?: FollowUpReceipt["pages"];
};
const roundsPerTurn = 3;
const contactBudgetMs = 145_000;
// The existing six directions per each of three fields define six scheduling slices.
const maxContactActiveMs = 6 * contactBudgetMs;
const missingLabels: Record<ContactFillField,string> = {website:"公司官网",officeEmail:"官方企业邮箱",keyContact:"现任关键人本人工作直联"};
const queryRoutes: Record<ContactFillField, string[]> = {
  website:["official company website legal notice", "registered corporate domain business register", "official operator imprint company profile",
    "company legal address official homepage", "industrial association company website regulatory filing", "corporate disclosure official web address"],
  officeEmail:["company contact corporate general email", "official contact email legal notice", "head office address business email",
    "official corporate contact sales inquiry", "company reception email trade association", "contact us company mailbox procurement office"],
  keyContact:["management procurement operations official team", "mandats exercés administrateurs rapport annuel filetype:pdf",
    "annual report board directorships investor relations filetype:pdf", "registre légal annonce gérance gouvernance",
    "industry directory plant management named business contact", "company register board appointment corporate report"],
};

type Contact = Dossier["contacts"][number];
type ContactBatch = { id: string; job_ids: string[]; created_at: string; accepted_before: Record<string,number> };
type Purpose = "full" | "contacts";
type Job = {
  id: string; run_id: string; company_id: string; request_id: string; base_hash: string;
  purpose: Purpose; status: "queued" | "running" | "completed" | "incomplete" | "failed"; started_at: string | null; finished_at: string | null;
  error: string | null; accepted: Accepted[]; changed_fields: string[]; contact_progress: ContactProgress | null;
  audit: { attempted: number; read: number; returned: number; accepted: number; conflicts: Accepted[]; transport?: FollowUpReceipt["transport"] } | null;
};
type FindCard = (companyId: string, runId?: string) => Promise<FollowUpCard | undefined>;
const isActive = (job?: {status:string} | null) => job?.status === "queued" || job?.status === "running";
const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const phone = /^\+?[\d(). .–-]{7,30}$/u;
const generalMailbox = /^(?:info|office|contact|contato|admin|support|sales|procurement|achats?|recrute|hr|finance|marketing|service|privacy|press)(?:[._+-]\w+)?@/iu;
const restricted = /recrut|career|privacy|dpo\b|hotline.{0,20}(?:whistle|ethic)|whistle|cv@|résumé|candidatur|招聘|隐私|举报/iu;
const oldRole = /\b(?:former|previous|formerly|retired|ex[- ]|antigo|ancien(?:ne|nes|s)?|a quitté|a cessé|démissionnaire|exerceu)\b|前任|曾任|离任|退休/iu;
const nonOffice = /registered agent|attorney|service provider|third.party|consultant|avocat|residen|residên|personal|private|home address|住宅|代理人/iu;
const norm = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
const words = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const contains = (text: string, value: string) => {
  const needle = words(value);
  return Boolean(needle && (" " + words(text) + " ").includes(" " + needle + " "));
};
const channelKey = (value: string) => phone.test(value) ? value.replace(/\D/gu, "") : norm(value);
const isPhone = (value: string) => phone.test(value) && channelKey(value).length >= 7;
const quotePhone = (quote: string, value: string) => [...quote.matchAll(/\+?\d[\d ().–-]{6,24}\d/gu)]
  .some(match => channelKey(match[0]) === channelKey(value));
const fieldLabels: Record<Accepted["field"], string> = {
  website: "官网", address: "地址", officeEmail: "企业邮箱", officePhone: "企业电话",
  person: "关键负责人姓名及职位", personEmail: "本人工作直联", personPhone: "本人工作直联", profile: "企业画像", scale: "企业规模", rating: "企业初评",
};

function companyBound(text: string, d: Dossier) {
  return contains(text, d.name);
}

export function verifyStaffBlocks(d: Dossier, pages: FollowUpReceipt["pages"]): Accepted[] {
  const site = hostname(d.website) || hostname(verifiedSiteOperator(d,pages)?.value ?? "");
  const brand = words(d.name).replace(/(?:\s+(?:s a|s a r l|sa|sarl|ltd|limited|inc|llc|gmbh))+$/u,"");
  const result: Accepted[] = [];
  for (const page of pages) {
    const host = hostname(page.url);
    if (!host || !companyWebsiteCandidate(page.url) || !page.staffBlocks?.length) continue;
    const branded = brand.length >= 5 && contains(page.title,brand) &&
      host.split(".")[0] === brand.replaceAll(" ","-");
    const legal = words(d.name).replace(/\bs a\b/gu,"sa");
    const legalPage = branded && pages.some(source => sameBusinessHost(hostname(source.url),host) &&
      /conditions|terms|about-this-site|impressum|mentions[-_]legales|legal/iu.test(new URL(source.url).pathname) &&
      (" " + words(source.text).replace(/\bs a\b/gu,"sa") + " ").includes(" " + legal + " "));
    const operatorBound = sameBusinessHost(host,site);
    if (!operatorBound && !legalPage) continue;
    for (const block of page.staffBlocks) {
      const {name,role,quote,scope} = block;
      if (![name,role,quote,scope].every(value=>protectResearchText(value)===value) ||
          !contains(quote,name) || !contains(quote,role) ||
          oldRole.test(quote) || oldRole.test(scope) || restricted.test(quote) || nonOffice.test(role) ||
          /\b(?:subsidiary|representative|distributor|dealer|partner company|filiale|revendeur)\b/iu.test(scope) ||
          /\b(?:gmbh|sarl|llc|ltd|inc|corp)\b/iu.test(scope.replace(d.name,"")) ||
          datedPastRole(d,{name,role,sourceUrl:page.url}) || expiredContactNotice(page) ||
          !displayedKeyContacts({...d,facts:[],contacts:[],keyContacts:undefined,people:[{name,role,quote,sourceUrl:page.url}]}).length) continue;
      const tokens = words(name).split(" ");
      const ownEmail = block.channels.find(value=>{
        const [local,domain] = value.toLowerCase().split("@");
        return email.test(value) && !generalMailbox.test(value) && domain === host &&
          words(local).split(" ").includes(tokens[0]) && words(local).split(" ").includes(tokens.at(-1)!);
      });
      const governance = /about|a-propos|gouvernance|leadership|management|directors|team|comit[eé][-_]de[-_]direction/iu.test(new URL(page.url).pathname);
      const roster = governance && (contains(page.title,brand) || page.organizations?.some(org=>
        words(org.name) === brand && sameBusinessHost(hostname(org.url),host)));
      if (!ownEmail && !roster && !companyBound(scope,d)) continue;
      const base = {name,role,quote,entityQuote:d.name,sourceUrl:page.url};
      result.push({...base,field:"person",value:name});
      if (!operatorBound || /media|press|presse|relations publiques/iu.test(role)) continue;
      if (ownEmail && quote.toLowerCase().includes(ownEmail.toLowerCase()))
        result.push({...base,field:"personEmail",value:ownEmail});
      if (!ownEmail && (!companyBound(scope,d) ||
          !/\b(?:direct (?:line|phone|dial)|ligne directe|t[eé]l[eé]phone direct|durchwahl)\b|本人直线/iu.test(quote))) continue;
      for (const value of block.channels.filter(isPhone)) {
        if (quote.includes(value) &&
            !sourceMarksSwitchboard({text:page.contactText ?? page.text},value) &&
            !sourceMarksSwitchboard({text:page.footerText ?? ""},value) &&
            !page.staffBlocks.some(other=>words(other.name)!==words(name) &&
              other.channels.some(channel=>channelKey(channel)===channelKey(value))))
          result.push({...base,field:"personPhone",value});
      }
    }
  }
  const rank = (role:string) => /procurement|purchasing|achats|采购|plant manager|directeur d.usine/iu.test(role) ? 1 : 0;
  return result.sort((a,b)=>rank(b.role)-rank(a.role));
}

export function verifiedSiteOperator(d:Dossier,pages: FollowUpReceipt["pages"]): Accepted | undefined {
  if (d.website) return;
  const matches = pages.flatMap(page => {
    const found = declaredSiteOperator(d,page);
    return found ? [found] : [];
  });
  const hosts = new Set(matches.map(item=>hostname(item.value)));
  if (hosts.size !== 1) return;
  return {...matches[0],field:"website",entityQuote:d.name,name:"",role:""};
}

export function verifiedCodexHeadOffice(d:Dossier,pages:FollowUpReceipt["pages"]): Accepted[] {
  const core=words(d.name).replace(/(?:\s+(?:s a|sa|s a r l|sarl|ltd|limited|inc|llc|gmbh|ag))+$/u,"");
  if (!d.city || core.length < 6) return [];
  const city=words(d.city);
  const declared=pages.filter(page=>companyWebsiteCandidate(page.url) && page.footerText &&
    contains(page.footerText,core) &&
    new RegExp("(?:about us|a propos de nous|uber uns) "+core.replace(/[.*+?^${}()|[\]\\]/gu,"\\$&")+" (?:est|is|ist) ","u").test(words(page.footerText)));
  for (const page of declared) {
    const host=hostname(page.url);
    if (new Set(declared.filter(other=>hostname(other.url)===host).map(other=>other.url)).size < 2) continue;
    const office=[...page.text.matchAll(/(?:si[eè]ge\s+[àa]|head office(?:\s+in)?|registered office(?:\s+in)?|hauptsitz\s+in)\s+[^\n]{6,210}/giu)]
      .map(match=>match[0].split(/nos sites|production sites|our factories|usine/iu)[0]).find(line=>{
        const normalized=words(line);
        return new RegExp("^(?:siege a|head office(?: in)?|registered office(?: in)?|hauptsitz in) "+city+"(?: |$)","u").test(normalized) &&
          /adresse|address|anschrift/iu.test(line);
      });
    if (!office || !page.footerText || protectResearchText(office)!==office) continue;
    const entityQuote=page.footerText.slice(0,230);
    const base={name:"",role:"",entityQuote,sourceUrl:page.url,quote:office};
    const website={...base,field:"website" as const,value:new URL("/",page.url).href};
    const tel=office.match(/(?:t[eé]l\.?|phone|telefon)\s*:\s*(\+?[\d .()-]{7,28}\d)/iu)?.[1]?.trim();
    return tel && isPhone(tel) ? [website,{...base,field:"officePhone",value:tel}] : [website];
  }
  return [];
}

function corporateProfileEvidence(d: Dossier, pages: FollowUpReceipt["pages"]): Accepted[] {
  const legalName = words(d.name);
  const brand = legalName.replace(/ (?:s a|sa)$/u, "");
  if (brand.length < 6 || !d.city) return [];
  const organization = (page: FollowUpReceipt["pages"][number]) => page.organizations?.some(org =>
    words(org.name) === brand && sameBusinessHost(hostname(org.url), hostname(page.url)));
  const result: Accepted[] = [];
  for (const page of pages) {
    const host = hostname(page.url);
    if (!companyWebsiteCandidate(page.url) || !organization(page) || !contains(page.title, brand)) continue;
    const declared = /\b(?:nom|company name)\s*:?\s+([^\n]{2,130}?)(?:\s+(?:directeur g[eé]n[eé]ral|chief executive)\b[^\n]{0,160}?)?\s+(?:si[eè]ge social|registered office)\s*:?\s+([^\n]{10,170}?)\s+(?:site web|website)\s*:?\s+(https?:\/\/[^\s]+)\s+(?:forme(?: juridique)?|legal form)\s*:?\s+(?:soci[eé]t[eé] anonyme|public limited company)\b/iu.exec(page.text);
    if (!declared) continue;
    const [quote, name, address, url] = declared;
    if (words(name) !== brand || !contains(address,d.city) || !/\b(?:\d{4,6}|\d{2}\s+\d{3})\b/u.test(address) ||
        !sameBusinessHost(hostname(url),host) || protectResearchText(quote)!==quote) continue;
    const value = new URL("/",page.url).href;
    result.push({field:"website",value,quote,entityQuote:name,sourceUrl:page.url,name:"",role:""});
    for (const contact of pages) {
      if (!sameBusinessHost(hostname(contact.url),host) || !organization(contact)) continue;
      const office = /\b(?:si[eè]ge social|registered office|head office)\s*:?\s+([^\n]{1,260})/giu;
      for (const record of contact.text.matchAll(office)) {
        const end = words(record[0]).indexOf(words(address));
        if (end < 0) continue;
        const mailbox = record[1].match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu)?.[0];
        if (!mailbox || !generalMailbox.test(mailbox) ||
            !contact.links.some(link=>link.toLowerCase() === "mailto:"+mailbox.toLowerCase())) continue;
        const mailboxAt=words(record[0]).indexOf(words(mailbox));
        const employerAt=words(record[0]).indexOf(brand,mailboxAt+words(mailbox).length);
        if (mailboxAt<0 || employerAt<0 || employerAt>=end || end-employerAt>brand.length+18) continue;
        const quoteEnd=record[0].match(new RegExp(address.trim().split(/\s+/u)
          .map(token=>token.replace(/[.*+?^$${}()|[\]\\]/gu,"\\$&")).join("\\s+"),"iu"));
        if (quoteEnd?.index===undefined) continue;
        const officeQuote=record[0].slice(0,quoteEnd.index+quoteEnd[0].length);
        if (protectResearchText(officeQuote)!==officeQuote || restricted.test(officeQuote)) continue;
        result.push({field:"officeEmail",value:mailbox,quote:officeQuote,entityQuote:name,sourceUrl:contact.url,name:"",role:"",
          officialCompanyChannel:true});
        break;
      }
    }
    const firstParty = pages.filter(source => sameBusinessHost(hostname(source.url),host) && organization(source));
    result.push(...verifiedGovernanceContacts(d,firstParty,page.url));
    break;
  }
  return result;
}

function declaredCompanyNotice(d: Dossier, pages: FollowUpReceipt["pages"]): Accepted | undefined {
  const legal = words(d.name).replace(/ (?:s a|sa)$/u,"");
  if (!d.city || legal.length < 6 || legal === words(d.name)) return;
  for (const page of pages) {
    const host = hostname(page.url);
    if (!companyWebsiteCandidate(page.url) || !/\.pdf$/iu.test(new URL(page.url).pathname) ||
        !/assembl[eé]e g[eé]n[eé]rale|general meeting/iu.test(page.title)) continue;
    const identity = page.text.match(/\b(?:les actionnaires de la soci[eé]t[eé])\s+([^,]{3,120}),\s*soci[eé]t[eé]\s+anonyme\b[^.]{0,330}?\bsi[eè]ge\s+social\s+est\s+au\s+[^.]{10,175}\b(?:registre de\s+commerce)\s+de\s+[^.]{3,75}/iu);
    const header = page.text.slice(0,identity?.index);
    if (!identity || words(identity[1]) !== legal || !contains(identity[0],d.city) || !contains(header,host) ||
        !pages.some(site=>sameBusinessHost(host,hostname(site.url)) && site.organizations?.some(org=>
          words(org.name) === legal && sameBusinessHost(host,hostname(org.url))))) continue;
    const quote = page.text.slice(Math.max(0,(identity.index ?? 0)-260),(identity.index ?? 0)+identity[0].length);
    if (!contains(quote,host) || protectResearchText(quote)!==quote) continue;
    return {field:"website",value:new URL("/",page.url).href,sourceUrl:page.url,quote,entityQuote:identity[1],name:"",role:""};
  }
}

function publicCompanyChannels(d: Dossier, pages: FollowUpReceipt["pages"], verifiedWebsite: string): Accepted[] {
  const brand = words(d.name).replace(/(?:\s+(?:s a|sa|s a r l|sarl|ltd|limited|inc|llc|gmbh|ag|plc))+$/u, "");
  if (brand.length < 6) return [];
  const businessDomain = (host: string) => {
    const labels = host.split(".");
    const suffixLength = /^(?:co|com|org|net|ac|edu)\.[a-z]{2}$/u.test(labels.slice(-2).join(".")) ? 2 : 1;
    return labels.slice(-suffixLength-1).join(".");
  };
  const onBrandDomain = (host: string) => words(businessDomain(host).split(".")[0]).replaceAll(" ","") === brand.replaceAll(" ","");
  const declaredTitle = (page: FollowUpReceipt["pages"][number]) => contains(page.title,brand);
  const local = (page: FollowUpReceipt["pages"][number]) => d.city.length >= 4 && declaredTitle(page) &&
    (contains(page.title,d.city) || contains(page.text.slice(0,1400),d.city));
  const hasLocalTitle = pages.some(page=>d.city.length >= 4 && declaredTitle(page) && contains(page.title,d.city));
  const results: Accepted[] = [];
  const accept = (page: FollowUpReceipt["pages"][number], finding: Pick<Accepted,"field"|"value"|"quote"|"siteKind"|"routing">) => {
    if (protectResearchText(finding.quote) !== finding.quote) return;
    results.push({...finding,entityQuote:d.name,sourceUrl:page.url,name:"",role:""});
  };
  for (const page of pages) {
    const host = hostname(page.url);
    if (!host) continue;
    if (hasLocalTitle && /nos adh[eé]rents|our members|member directory|annuaire des membres/iu.test(page.title)) {
      for (const link of page.links) {
        const url = companyWebsiteCandidate(link);
        const target = hostname(url);
        if (!target || target !== businessDomain(target) || !onBrandDomain(target)) continue;
        const prefix = brand.split(" ").map(word=>word.replace(/[.*+?^${}()|[\]\\]/gu,"\\$&")).join(" ");
        const quote = page.text.match(new RegExp("\\b"+prefix+"\\s+https?://(?:www\\.)?"+target.replaceAll(".","\\.")+"(?=[/\\s]|$)","iu"))?.[0];
        if (quote) accept(page,{field:"website",value:url,quote,siteKind:"directory"});
      }
    }
    const portal = onBrandDomain(host) && declaredTitle(page) &&
      /espace client|customer portal|customer area|área de cliente/iu.test(page.text) &&
      new RegExp("(?:^| )by "+brand+"(?: |$)","u").test(words(page.title));
    if (portal) {
      const value = new URL("/",page.url).href;
      if (!d.website && !results.some(item=>item.field === "website" && sameBusinessHost(hostname(item.value),host)))
        accept(page,{field:"website",value,quote:page.title.trim(),siteKind:"portal"});
      const commercial = page.text.match(/(?:service commercial|sales department)\s*:\s*(\+?\d[\d ().–-]{6,24}\d)/iu);
      const number = commercial?.[1]?.trim();
      const dial = number && page.links.filter(link=>link.startsWith("tel:")).map(link=>link.slice(4))
        .find(link=>isPhone(link) && [number,number.replace(/\(0(\d*)\)/u,"$1")].some(value=>channelKey(value) === channelKey(link)));
      if (commercial && dial)
        accept(page,{field:"officePhone",value:dial,quote:commercial[0],
          routing:{owner:d.name,instruction:"公司商务部（可请求转接）"}});
    }
    const namedPublisher = onBrandDomain(host) && declaredTitle(page);
    if (sameBusinessHost(host,hostname(verifiedWebsite)) && declaredTitle(page) &&
        !/\b(?:filiale|subsidiary|distributor|revendeur)\b/iu.test(page.title)) {
      for (const match of page.text.matchAll(/(?:contactez (?:notre |le )?service commercial|sales department|commercial department)\s*:?\s+([\w.+-]+@[\w.-]+\.[a-z]{2,})/giu)) {
        const value=match[1];
        if (page.links.some(link=>link.toLowerCase().split("?")[0] === "mailto:"+value.toLowerCase()))
          accept(page,{field:"officeEmail",value,quote:match[0],routing:{owner:d.name,instruction:"公司商务部（可请求转接）"}});
      }
    }
    if (!namedPublisher && !local(page)) continue;
    for (const match of page.text.matchAll(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu)) {
      const value = match[0];
      const domain = value.split("@")[1].toLowerCase();
      if (!onBrandDomain(domain)) continue;
      const quote = page.text.slice(Math.max(0,match.index-120), match.index+value.length+45);
      if (/^(?:recrut\w*|careers?|emploi|hr|jobs?)@/iu.test(value) &&
          /recrut|emploi|candidature|career/iu.test(quote) &&
          page.links.some(link=>link.toLowerCase().split("?")[0] === "mailto:"+value.toLowerCase())) {
        accept(page,{field:"officeEmail",value,quote,routing:{owner:d.name,instruction:"招聘邮箱（招聘专用）"}});
      } else if (generalMailbox.test(value) && !restricted.test(quote) &&
          (namedPublisher || /(?:e-?mail|courriel|contact)\s*:?\s*$/iu.test(quote.slice(0,quote.indexOf(value)))) &&
          !/directory.*contact|contacter l.annuaire/iu.test(quote)) {
        accept(page,{field:"officeEmail",value,quote});
      }
    }
  }
  return results;
}

function verifiedGovernanceContacts(d: Dossier, pages: FollowUpReceipt["pages"], website: string): Accepted[] {
  const brand = words(d.name).replace(/(?:\s+(?:s a|sa|s a r l|sarl|ltd|limited|inc|llc|gmbh|ag|plc))+$/u, "");
  if (brand.length < 5 || !website) return [];
  const firstParty = pages.filter(page=>sameBusinessHost(hostname(website),hostname(page.url)) &&
    (contains(page.title,brand) || page.organizations?.some(org=>words(org.name)===brand &&
      sameBusinessHost(hostname(org.url),hostname(page.url)))));
  const teams=firstParty.filter(page=>/comit[eé] de direction|management team|executive committee|leadership team/iu.test(page.title));
  return firstParty.flatMap(bio=>{
    const name=bio.title.split("|")[0].trim();
    if (!/^[\p{L}][\p{L}\p{M}'’.-]+(?: +[\p{L}][\p{L}\p{M}'’.-]+){1,5}$/u.test(name) || !contains(bio.text,name)) return [];
    const appointment=/\b(?:il est nomm[eé]|elle est nomm[eé]e|was appointed)\s+([^.!?]{5,210})[.!?]/giu;
    for (const match of bio.text.matchAll(appointment)) {
      const [,statement]=match;
      const employer=[...statement.matchAll(/\s+(?:de|of)\s+/giu)]
        .find(part=>words(statement.slice(part.index+part[0].length))===brand);
      const role=employer ? statement.slice(0,employer.index).trim() : "";
      if (!role || oldRole.test(role) || nonOffice.test(role) ||
          datedPastRole(d,{name,role,sourceUrl:bio.url})) continue;
      const pattern=(name+" "+role).split(/\s+/u).map(token=>token.replace(/[.*+?^${}()|[\]\\]/gu,"\\$&")).join("[\\s,]+");
      for (const team of teams) {
        const quote=team.text.match(new RegExp(pattern,"iu"))?.[0];
        if (quote && protectResearchText(quote)===quote &&
            displayedKeyContacts({...d,facts:[],contacts:[],keyContacts:undefined,people:[{name,role,quote,sourceUrl:team.url}]}).length)
          return [{field:"person" as const,value:name,name,role,quote,entityQuote:d.name,sourceUrl:team.url}];
      }
    }
    return [];
  });
}

export function verifyContactOriginals(d:Dossier,pages:FollowUpReceipt["pages"],codex = false): Accepted[] {
  const operator = verifiedSiteOperator(d,pages);
  const headOffice = codex ? verifiedCodexHeadOffice(d,pages) : [];
  const corporate = codex ? corporateProfileEvidence(d,pages) : [];
  const notice = codex && !d.website && !operator && ![...headOffice,...corporate].some(item=>item.field==="website")
    ? declaredCompanyNotice(d,pages) : undefined;
  const scopedWebsite = d.website || operator?.value || [...headOffice,...corporate].find(item=>item.field==="website")?.value || notice?.value || "";
  const staff = verifyStaffBlocks({...d,website:scopedWebsite},pages);
  if (codex) {
    const relevance = (item:Accepted) => /industrial|industriel|operations|operaciones|plant|usine|equipment|équipement|procure|achats|生产|设备|采购/iu.test(item.role) ? 1 : 0;
    staff.sort((a,b)=>relevance(b)-relevance(a));
  }
  return [...(operator ? [operator] : []),...headOffice,...corporate,...(notice ? [notice] : []),
    ...(codex ? verifiedGovernanceContacts(d,pages,scopedWebsite) : []),...staff,...verifiedReportAppointments(d,pages),
    ...(codex ? publicCompanyChannels(d,pages,scopedWebsite) : [])];
}

export function verifyFollowUp(d: Dossier, receipt: FollowUpReceipt): Accepted[] {
  const facts = disclosedDossier(d);
  const canonical = customerSummaries([{id:"verify",dossier:d}])[0].contactFillWebsite;
  const canonicalHost = hostname(receipt.transport?.skill ? canonical : facts.website);
  const officeDomains = new Set((d.disclosures ?? []).flatMap(item =>
    item.field === "office" && item.officialCompanyChannel && !item.scope &&
    companyBound(item.subject,d) && sameBusinessHost(hostname(item.sourceUrl),canonicalHost) &&
    item.value.includes("@") ? [hostname("https://" + item.value.split("@").at(-1))] : []));
  const reg = registration(d).split(":").at(-1) ?? "";
  const found: Accepted[] = [];
  if (receipt.transport?.skill) for (const page of receipt.pages) {
    found.push(...verifiedReportAppointments(d,[page]));
  }
  for (const item of receipt.findings) {
    const page = receipt.pages[item.page - 1];
    if (!page || ![item.quote, item.value, item.entityQuote, item.name, item.role].every(v => protectResearchText(v) === v)) continue;
    if (item.field === "person" && receipt.transport?.skill) {
      const reportedYear = reportAppointmentPeriod(page,d.name,item.quote,item.name,item.role);
      if (reportedYear) {
        found.push({...item,sourceUrl:page.url,reportedYear});
        continue;
      }
    }
    const body = norm(page.text);
    const records = (page.contactRecords ?? []).map(norm);
    const quote = norm(item.quote);
    const entity = norm(item.entityQuote);
    const blocks = page.text.split(/\r?\n\s*\r?\n/u).map(norm);
    const inRecord = records.some(record => record.includes(quote) && record.includes(entity));
    const local = quote.includes(entity) || inRecord ||
      (!item.field.startsWith("person") && blocks.some(block => block.length <= 1400 && block.includes(quote) && block.includes(entity)));
    if (!body.includes(quote) && !records.some(record => record.includes(quote))) continue;
    if (item.field.startsWith("person") && /\b(?:ltda|pty ltd|limited|corp|inc|plc|sarl|gmbh|llc|s\.a)\b/iu.test(
      quote.replace(entity,""))) continue;
    const domain = hostname(page.url);
    const knownSite = sameBusinessHost(domain, canonicalHost);
    const officialOrg = Boolean(companyWebsiteCandidate(page.url) &&
      page.organizations?.some(org => contains(org.name,d.name) && contains(d.name,org.name) && sameBusinessHost(hostname(org.url),domain)));
    const brandName = words(d.name).replace(/(?:\s+(?:s a|s a r l|sa|sarl|ltd|limited|inc|llc|gmbh))+$/u,"");
    const ownTitleOnly = item.field === "person" && knownSite && brandName.length >= 5 &&
      /about|a-propos|equipe|team|gouvernance|leadership|comite-de-direction|management|directors/iu.test(new URL(page.url).pathname) &&
      contains(page.title,brandName) && contains(page.footerText ?? "",brandName) && contains(item.entityQuote,brandName) &&
      quote.length <= 230 && contains(item.quote,item.name) && contains(item.quote,item.role);
    const ownTeamRecord = item.field.startsWith("person") && knownSite && companyWebsiteCandidate(page.url) &&
      /equipes?|team|leadership|gouvernance|comite-de-direction|management|directors|contact/iu.test(new URL(page.url).pathname) &&
      (officialOrg || contains(page.title,d.name) || contains(page.footerText ?? "",d.name)) &&
      records.some(record=>record.includes(quote) && record.includes(norm(item.name)) && record.includes(norm(item.role)));
    if ((!companyBound(item.entityQuote,d) && !ownTitleOnly) || (!local && !ownTeamRecord && !ownTitleOnly)) continue;
    const hostLabels=domain.split(".");
    const siteLabel=hostLabels.at(-2) ?? "";
    const ownNamedOffice=hostLabels.length === 2 && words(siteLabel)===brandName &&
      /contact|contacts|sales|imprint/iu.test(new URL(page.url).pathname) && quote.includes(entity) &&
      !!d.city && contains(item.quote,d.city) && contains(page.title,brandName) &&
      page.links.some(link=>/impressum|imprint|legal-notice|mentions-legales|privacy-policy/iu.test(link) &&
        URL.canParse(link,page.url) && hostname(new URL(link,page.url).href)===domain);
    const inferredFirstParty = Boolean(receipt.transport?.skill && companyWebsiteCandidate(page.url) &&
      customerSummaries([{id:"candidate",dossier:{...d,website:page.url,websiteEvidence:undefined}}])[0].contactFillWebsite &&
      (contains(page.title,d.name) || contains(page.footerText ?? "",d.name) || ownNamedOffice));
    const location = [d.city, d.country].some(value => words(value).length > 2 && contains(item.entityQuote + " " + item.quote, value));
    const registrationMatch = reg.length >= 7 && words(item.entityQuote).replaceAll(" ", "").includes(words(reg).replaceAll(" ", ""));
    if (!knownSite && !officialOrg && !inferredFirstParty && !location && !registrationMatch) continue;
    // External multi-company documents must give the entity in the quoted record.
    if (!knownSite && !officialOrg && !quote.includes(entity) && !inRecord) continue;
    if (item.field === "website") {
      if (!(knownSite || officialOrg || inferredFirstParty) || !companyWebsiteCandidate(item.value) ||
          !sameBusinessHost(hostname(item.value),domain)) continue;
      const target = new URL(item.value);
      const source = new URL(page.url);
      if (target.pathname !== "/" && source.pathname !== target.pathname &&
          !source.pathname.startsWith(target.pathname.replace(/\/$/u, "") + "/")) continue;
      found.push({ ...item, value: target.href, sourceUrl: page.url });
      continue;
    }
    if (!(item.field.endsWith("Phone") ? quotePhone(item.quote, item.value) : quote.includes(norm(item.value)))) continue;
    if (item.field === "address" && (item.value.length < 10 || nonOffice.test(item.quote))) continue;
    if (item.field === "profile" && (item.value.length < 28 || /under construction|proposed plant|在建|拟建/u.test(quote))) continue;
    if (item.field.endsWith("Email") && !email.test(item.value)) continue;
    if (item.field.endsWith("Phone") && !isPhone(item.value)) continue;
    if (item.field.startsWith("office") && (restricted.test(item.quote) || nonOffice.test(item.quote))) continue;
    if (item.routing && receipt.transport?.executor === "codex" && local &&
        contains(item.quote,item.routing.owner) && !restricted.test(item.quote)) {
      found.push({...item,sourceUrl:page.url});
      continue;
    }
    if (item.field === "officeEmail" && receipt.transport?.skill &&
        (!companyWebsiteCandidate(page.url) || !(knownSite || officialOrg || inferredFirstParty) ||
         !sameBusinessHost(hostname("https://" + item.value.split("@").at(-1)),domain) ||
         /[＊*•]|xxx|group wide|group shared|parent company|集团共用|母公司|集团共享/iu.test(item.quote))) continue;
    if (item.field.startsWith("office") && receipt.transport?.skill &&
        !(item.field === "officePhone" ? sourceMarksSwitchboard(page, item.value) ||
          /switchboard|reception|main office|central|standard|总机|公司电话|转接/iu.test(item.quote) :
          generalMailbox.test(item.value) || /department|company e-mail|service commercial|部门|公邮/iu.test(item.quote))) continue;
    if (item.field.startsWith("person")) {
      const specialistUse = item.field !== "person" &&
        /relations?\s+m[ée]dias?|media (?:contact|enquiries)|press (?:contact|enquiries)|联系人.{0,8}(?:媒体|新闻)|媒体联系/iu.test(item.quote)
        ? "媒体联系（仅供该用途）" : "";
      const reportedHistory = item.field === "person" && item.roleStatus === "historical";
      if (!contains(item.quote, item.name) || !contains(item.quote, item.role) ||
          !reportedHistory && oldRole.test(item.quote) || restricted.test(item.quote) || nonOffice.test(item.role) ||
          !reportedHistory && datedPastRole(d, { name: item.name, role: item.role, sourceUrl: page.url }) ||
          item.field !== "person" && !specialistUse && expiredContactNotice(page)) continue;
      const person = { name: item.name, role: item.role, sourceUrl: page.url, quote: item.quote };
      if (!displayedKeyContacts({ ...d, facts: [], contacts: [], keyContacts: undefined, people: [person] }).length &&
          !reportedHistory) continue;
      if (item.field === "person" && norm(item.name) !== norm(item.value)) continue;
      const directSource = knownSite || officialOrg || inferredFirstParty && quote.includes(entity);
      if (item.field === "personEmail") {
        const emailDomain=hostname("https://" + item.value.split("@").at(-1));
        if (generalMailbox.test(item.value) || /[＊*•]|xxx/iu.test(item.value) || !directSource ||
            emailDomain !== domain && !(knownSite && officeDomains.has(emailDomain))) continue;
      }
      if (item.field === "personPhone" && (!directSource || sourceMarksSwitchboard(page, item.value))) continue;
      if (specialistUse) {
        const {field,value,name,role,entityQuote}=item;
        found.push({field,value,name,role,entityQuote,quote:item.quote,sourceUrl:page.url,specialistUse});
        continue;
      }
    }
    const {field, value, name, role, entityQuote,roleStatus,publishedAt,routing} = item;
    found.push({field, value, name, role, entityQuote, roleStatus, publishedAt, routing, quote: item.quote, sourceUrl: page.url});
  }
  return found;
}

export function verifiedReportAppointments(d: Dossier, pages: FollowUpReceipt["pages"]): Accepted[] {
  return pages.flatMap(page => disclosedAppointmentRows(page, d.name).filter(row =>
    [row.name,row.role,row.quote].every(value=>protectResearchText(value)===value)).map(row => ({
    field:"person" as const,value:row.name,name:row.name,role:row.role,quote:row.quote,
    entityQuote:d.name,sourceUrl:page.url,reportedYear:row.year,
  })));
}

export function completeness(card: FollowUpCard) {
  const row = customerSummaries([card])[0];
  const present = [
    [fieldLabels.website, row.website], [fieldLabels.address, row.addresses.length || row.sites.length],
    [fieldLabels.officeEmail, row.officeEmails.length], [fieldLabels.officePhone, row.officePhones.length],
    [fieldLabels.person, row.contacts.length], [fieldLabels.personEmail, row.contacts.some(c => c.emails.length || c.phones.length)],
    [fieldLabels.profile, row.profile],
  ] as const;
  const missing = present.filter(([, filled]) => !filled).map(([name]) => name);
  const filled = present.length - missing.length;
  return { filled, total: present.length, percent: Math.round(100 * filled / present.length), missing };
}

export function applyFollowUp(card: FollowUpCard, values: Accepted[], suggestedRating?: FollowUpGrade | null) {
  const d = structuredClone(card.dossier);
  const current = customerSummaries([card])[0];
  const conflicts: Accepted[] = [];
  const changed = new Set<string>();
  const applied: Accepted[] = [];
  const people = displayedKeyContacts(disclosedDossier(d)).map(p => ({ ...p, reason: "原档已有具名负责人" }));
  const channels = new Set(d.contacts.filter(c => c.kind !== "person").map(c => channelKey(c.channel)));
  for (const value of values.filter(v => v.field.startsWith("office"))) channels.add(channelKey(value.value));
  const addContact = (value: Accepted, kind: Contact["kind"], name = "", role = "") => {
    const key = channelKey(value.value);
    const existing = d.contacts.find(c => channelKey(c.channel) === key);
    if (existing) return null;
    const contact: Contact = { name, role, channel: value.value, kind, sourceUrl: value.sourceUrl, status: "来源已披露（公开工作渠道）" };
    d.contacts.push(contact);
    return contact;
  };

  const websiteValues = values.filter(item=>item.field === "website");
  const hasConflictingValues = (field: "website" | "address") => field === "website"
    ? websiteValues.some(item=>websiteValues.some(other=>!sameBusinessHost(hostname(item.value),hostname(other.value))))
    : new Set(values.filter(item=>item.field === field).map(item=>words(item.value))).size > 1;
  const conflicting = new Set((["website", "address"] as const).filter(hasConflictingValues));
  for (const item of [...values.filter(v=>v.field !== "rating" && v.siteKind !== "portal"),...values.filter(v=>v.siteKind === "portal")]) {
    const { field, value, sourceUrl, quote, name, role } = item;
    if ((field === "website" || field === "address") && conflicting.has(field)) { conflicts.push(item); continue; }
    let appliedField = false;
    if (item.routing) {
      const hiring = field === "officeEmail" && /^(?:recrut\w*|careers?|emploi|hr|jobs?)@/iu.test(value);
      const purpose="企业公开转接 · "+(hiring ? "招聘邮箱（招聘专用）" : item.routing.instruction);
      if (!d.disclosures?.some(record=>record.field==="relatedOffice" && companyBound(record.subject,d) &&
          channelKey(record.value)===channelKey(value) && words(record.name)===words(item.routing!.owner) &&
          words(record.purpose)===words(purpose))) {
        d.disclosures=[...(d.disclosures??[]),{field:"relatedOffice",subject:d.name,name:item.routing.owner,value,purpose,date:"",
          sourceUrl,quote,entityQuote:item.entityQuote,originalRead:true,
          ...(item.indexedOfficeEmail ? {reviewBasis:"indexed-cross-reference" as const,
            recordKey:item.indexedOfficeEmail.url,contextQuote:item.indexedOfficeEmail.quote} : {})}];
        applied.push(item);changed.add("公开转接线索");
      }
      continue;
    }
    if (field === "person" && item.roleStatus && item.roleStatus !== "current" && !item.reportedYear) {
      const purpose = item.roleStatus === "historical" ? "历史职务披露" : "职务披露（任期现状待核）";
      const date = item.publishedAt && /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/u.test(item.publishedAt) &&
        contains(quote,item.publishedAt) ? item.publishedAt : "";
      if (!d.disclosures?.some(record=>record.field === "profileFact" && record.purpose === purpose &&
          words(record.name) === words(name) && words(record.value) === words(role) && record.sourceUrl === sourceUrl)) {
        d.disclosures = [...(d.disclosures ?? []),{field:"profileFact",subject:d.name,name,value:role,purpose,date,sourceUrl,quote,
          entityQuote:item.entityQuote,originalRead:true}];
        applied.push(item); changed.add(purpose);
      }
      continue;
    }
    if (item.reportedYear) {
      if (!d.disclosures?.some(record=>record.field === "profileFact" && record.purpose === reportedAppointment &&
          words(record.name) === words(name) && words(record.value) === words(role) && record.date === item.reportedYear)) {
        d.disclosures = [...(d.disclosures ?? []),{field:"profileFact",subject:d.name,name,value:role,
          purpose:reportedAppointment,date:item.reportedYear,sourceUrl,quote,entityQuote:item.entityQuote,originalRead:true}];
        applied.push(item);
        changed.add(reportedAppointment);
      }
      continue;
    }
    if (field === "website") {
      const existing = d.website !== card.dossier.website ? d.website :
        (item.workbenchFill ? current.contactFillWebsite : current.website || d.website);
      if (existing) {
        if (!sameBusinessHost(hostname(existing),hostname(value))) conflicts.push(item);
        continue;
      }
      if (d.website && d.website !== value && item.workbenchFill) {
        d.unverifiedWebsite ??= {url:d.website,sourceUrl:d.websiteEvidence?.sourceUrl ?? "",reason:"旧网址未证实为该法人的官网"};
      }
      d.website = value;
      d.websiteEvidence = { sourceUrl, quote };
      if (item.siteKind) d.disclosures = [...(d.disclosures ?? []),{
        field:"website",subject:d.name,name:d.name,value,sourceUrl,quote,entityQuote:item.entityQuote,
        purpose:item.siteKind === "portal" ? "企业客户入口" : "协会名录披露官网",date:"",originalRead:true,
      }];
      appliedField = true;
    } else if (field === "address") {
      if (current.addresses.some(existing => words(existing) === words(value)) ||
        d.addresses.some(existing => words(existing.address) === words(value))) continue;
      if (current.addresses.length || current.sites.length) { conflicts.push(item); continue; }
      d.addresses.push({ type: "公开联系地址", address: value, sourceUrl });
      appliedField = true;
    } else if (field === "scale") {
      if (d.facts.some(f => f.category === "体量与设施" && words(f.quote) === words(quote))) continue;
      d.facts.push({ category: "体量与设施", claim: value, kind: "fact", sourceUrl, quote, entityQuote: item.entityQuote, eventDate: "" });
      appliedField = true;
    } else if (field === "profile") {
      if (current.profile) { if (words(current.profile) !== words(value)) conflicts.push(item); continue; }
      if (d.facts.some(f => f.category === "业务与设备场景" && words(f.quote) === words(quote))) continue;
      d.facts.push({ category: "业务与设备场景", claim: value, kind: "fact", sourceUrl, quote, entityQuote: item.entityQuote, eventDate: "" });
      appliedField = true;
    } else if (field.startsWith("office")) {
      appliedField = Boolean(addContact(item, "general", "", item.role ? "企业公开转接 · " + item.role : "企业公开转接"));
      if (!appliedField && d.contacts.some(c => c.kind === "person" && channelKey(c.channel) === channelKey(value))) conflicts.push(item);
      if (field === "officeEmail" && item.workbenchFill &&
          !d.contacts.some(c => c.kind === "person" && channelKey(c.channel) === channelKey(value)) &&
          !current.contactFillOfficeEmails.some(email=>channelKey(email)===channelKey(value))) {
        const records = d.disclosures ??= [];
        const prior = records.findIndex(record=>record.field === "office" && !record.scope &&
          channelKey(record.value) === channelKey(value) && record.subject === d.name);
        const official = item.officialCompanyChannel && sameBusinessHost(hostname(d.website),hostname(sourceUrl));
        if (prior < 0 || official && !records[prior].officialCompanyChannel) {
          const disclosure = {field:"office" as const,subject:d.name,value,name:d.name,sourceUrl,quote,entityQuote:item.entityQuote,
            purpose:official ? "官方企业邮箱" : "企业公开联络",date:"",originalRead:true as const,
            ...(official ? {officialCompanyChannel:true as const} : {})};
          if (prior < 0) records.push(disclosure);
          else records[prior] = disclosure;
          if (official) {
            const shared = d.contacts.find(contact=>contact.kind!=="person" && channelKey(contact.channel)===channelKey(value));
            if (shared) { shared.sourceUrl=sourceUrl; shared.role="官方企业邮箱"; }
          }
          appliedField = true;
        }
      }
    } else if (item.specialistUse) {
      const pending=d.unverifiedContacts ?? [];
      if (pending.some(c=>words(c.name)===words(name) && channelKey(c.channel)===channelKey(value) && c.sourceUrl===sourceUrl)) continue;
      d.unverifiedContacts=[...pending,{kind:"person",name,role:role+" · "+item.specialistUse,
        channel:value,sourceUrl,status:"来源已披露，专项渠道当前有效性待核实"}];
      appliedField=true;
    } else {
      let person = people.find(p => words(p.name) === words(name));
      if (person && words(person.role) !== words(role)) { conflicts.push(item); continue; }
      if (!person && soleExecutiveRole(role) && people.some(p => words(p.role) === words(role))) {
        conflicts.push(item);
        continue;
      }
      if (!person && people.length >= 2) continue;
      if (field !== "person" && (channels.has(channelKey(value)) ||
        d.contacts.some(c => channelKey(c.channel) === channelKey(value) && words(c.name) !== words(name)))) {
        conflicts.push(item);
        continue;
      }
      if (!person) {
        person = {name, role, sourceUrl, quote, reason: "二次背调原文披露", channels: []};
        people.push(person);
        changed.add(fieldLabels.person);
        appliedField = true;
      }
      if (field !== "person") {
        const contact = addContact(item, "person", name, role);
        if (contact) {
          person.channels.push(contact);
          appliedField = true;
        }
      }
      if (appliedField && !d.people?.some(p => words(p.name) === words(name)))
        d.people = [...(d.people ?? []), {name, role, sourceUrl, quote}];
      if (appliedField && people.every(p => p.quote)) d.keyContacts = {
        ...d.keyContacts, status: "found", specialist: "completed", people: people.map(p => ({...p, quote: p.quote!})),
        directStatus: people.some(p => p.channels.length) ? "verified" : d.keyContacts?.directStatus,
      };
    }
    if (appliedField) {
      changed.add(item.specialistUse ? "有用途限制的公开工作渠道" : fieldLabels[field]);
      applied.push(item);
    }
  }
  const existingRating = values.find(value => value.field === "rating");
  const proposed = existingRating?.value ?? suggestedRating;
  if (proposed && !d.enterpriseRating) {
    const calculated = enterpriseRating(disclosedDossier(d));
    const source = (existingRating ?? applied.find(value => value.field === "scale"));
    const supportedGrade = calculated.grade !== "C1" || calculated.reason.startsWith("相关业务存在停业或退出证据");
    if (source && calculated.grade === proposed && supportedGrade &&
        calculated.sources.includes(source.sourceUrl)) {
      d.enterpriseRating = calculated;
      applied.push({ ...source, field: "rating", value: calculated.grade });
      changed.add(fieldLabels.rating);
    }
  }
  return { card: { ...card, dossier: d }, changedFields: [...changed], applied, conflicts };
}

const hash = (d: Dossier) => createHash("sha256").update(JSON.stringify(d)).digest("hex");

export class CompanyFollowUp {
  private running = 0;
  private readonly controller = new AbortController();

  constructor(private readonly db: DB, private readonly findCard: FindCard, private readonly research = researchContactsWithCodex,
    private readonly available = async () => true, private readonly findRunCards?: (runId: string) => Promise<FollowUpCard[]>) {}

  async recover() {
    await this.db.query("UPDATE company_followups SET status='queued',started_at=CASE WHEN purpose='contacts' THEN started_at ELSE NULL END WHERE status='running'");
  }

  stop() { this.controller.abort(); }

  private state(card: FollowUpCard, revision: number, enabled: boolean, latest?: Job) {
    return { companyId: card.id, runId: card.run_id, revision, enabled, completeness: completeness(card),
      contactFill: customerContactFill(customerSummaries([card])[0]), job: latest ? {
      id: latest.id, status: latest.status, startedAt: latest.started_at ?? undefined,
      finishedAt: latest.finished_at ?? undefined, error: latest.error ?? undefined,
      changedFields: latest.changed_fields,
      rounds: latest.contact_progress?.rounds.filter(round=>round.status !== "started").length,
      maxRounds: latest.contact_progress?.plannedRounds ?? (latest.contact_progress ? roundsPerTurn : undefined),
      autoContinuing: latest.status === "queued" && Boolean(latest.contact_progress?.requeuedAt),
      progress: latest.contact_progress?.rounds.map(({id,status,fields,searches,models,reason,read,responseShape}) =>
        ({id,status,fields,searches,models,reason,read:read.length,responseShape})),
      audit: latest.audit ? {
        attempted: latest.audit.attempted, read: latest.audit.read, accepted: latest.audit.accepted, conflicts: latest.audit.conflicts.length,
          ...latest.audit.transport,
      } : undefined,
    } : null };
  }

  async project<T extends FollowUpCard>(cards: T[]) {
    if (!cards.length) return cards.map(card => ({ ...card, followUp: undefined as ReturnType<CompanyFollowUp["state"]> | undefined }));
    const { rows } = await this.db.query<Job>(
      "SELECT * FROM company_followups WHERE company_id=ANY($1::text[]) ORDER BY revision",
      [cards.map(c => c.id)]);
    const updates = new Map<string, Job[]>();
    for (const row of rows) {
      if (!updates.has(row.company_id)) updates.set(row.company_id, []);
      updates.get(row.company_id)!.push(row);
    }
    const enabled = await this.available();
    const projected = cards.map(card => {
      const jobs = updates.get(card.id) ?? [];
      const accepted = jobs.filter(job => (job.status === "completed" || job.contact_progress) && job.accepted.length);
      const current = accepted.reduce<FollowUpCard>((acc, job) => applyFollowUp(acc, job.accepted).card, card);
      const revision = accepted.reduce((total, job) => total + job.accepted.length, 0);
      return { ...card, dossier: current.dossier, followUp: this.state(current, revision, enabled, jobs.at(-1)) };
    });
    const labels = new Map(customerSummaries(projected).flatMap(group => {
      const fill = customerContactFill(group);
      return group.cardIds.map(id=>[id,fill] as const);
    }));
    return projected.map(card=>({...card,followUp:{...card.followUp,contactFill:labels.get(card.id) ?? card.followUp.contactFill}}));
  }

  async status(card: FollowUpCard, job?: Job) {
    const all = this.findRunCards ? await this.findRunCards(card.run_id) : [card];
    const current = (await this.project(all)).find(row=>row.id === card.id);
    if (!current?.followUp) return this.state(card,0,await this.available(),job);
    if (!job) return current.followUp;
    return {...this.state(current,current.followUp.revision,current.followUp.enabled,job),
      contactFill:current.followUp.contactFill};
  }

  private async requestedJob(card: FollowUpCard, requestId: string) {
    return (await this.db.query<Job>(
      "SELECT * FROM company_followups f WHERE (f.run_id=$1 AND f.company_id=$2 AND f.request_id=$3) OR f.id=(SELECT job_id FROM company_followup_requests WHERE run_id=$1 AND company_id=$2 AND request_id=$3)",
      [card.run_id, card.id, requestId])).rows[0];
  }

  private async rememberRequest(card: FollowUpCard, requestId: string, jobId: string) {
    await this.db.query(
      "INSERT INTO company_followup_requests(run_id,company_id,request_id,job_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
      [card.run_id,card.id,requestId,jobId]);
  }

  async submit(card: FollowUpCard, requestId: string, purpose: Purpose = "full") {
    const existing = await this.requestedJob(card,requestId);
    if (existing) return this.status(card, existing);
    const inserted = (await this.db.query<Job>(
      "INSERT INTO company_followups(id,run_id,company_id,request_id,base_hash,purpose) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING *",
      [randomUUID(), card.run_id, card.id, requestId, hash(card.dossier),purpose])).rows[0];
    if (!inserted) {
      const active = (await this.db.query<Job>(
        "SELECT * FROM company_followups WHERE company_id=$2 AND ((run_id=$1 AND request_id=$3) OR status IN ('queued','running')) ORDER BY (request_id=$3) DESC, revision DESC LIMIT 1",
        [card.run_id, card.id, requestId])).rows[0];
      if (active) {
        await this.rememberRequest(card,requestId,active.id);
        return this.status(card, active);
      }
      return this.status(card);
    }
    return this.status(card, inserted);
  }

  async contactSingle(card: FollowUpCard, requestId: string, cards: FollowUpCard[]) {
    const previous = await this.requestedJob(card,requestId);
    if (previous) return this.status(card,previous);
    const projected = await this.project(cards);
    const summary = customerSummaries(projected).find(row=>row.cardIds.includes(card.id));
    if (!summary) return this.status(card);
    const active = projected.find(entry=>summary.cardIds.includes(entry.id) && isActive(entry.followUp?.job))?.followUp?.job;
    if (active) {
      await this.rememberRequest(card,requestId,active.id);
      return this.status(card,await this.requestedJob(card,requestId));
    }
    if (!customerContactFill(summary).eligible) return this.status(card);
    const target = cards.find(entry=>entry.id === summary.card.id)!;
    const submitted = await this.submit(target,requestId,"contacts");
    if (target.id !== card.id && submitted.job)
      await this.rememberRequest(card,requestId,submitted.job.id);
    return submitted;
  }

  async contactsInRun(runId: string, cards: FollowUpCard[], requestId?: string) {
    const projected = await this.project(cards);
    const companies = customerSummaries(projected);
    const needs = companies.filter(row=>customerContactFill(row).eligible);
    const sites = companies.reduce((count,row)=>count+row.facilities.length,0);
    const enabled = await this.available();
    const lookup = async (key?: string) => (await this.db.query<ContactBatch>(
      "SELECT * FROM company_contact_batches WHERE run_id=$1 AND ($2::text IS NULL OR request_id=$2) ORDER BY created_at DESC,id DESC LIMIT 1",
      [runId,key ?? null])).rows[0];
    const jobsFor = async (batch?: ContactBatch) => batch?.job_ids.length ? (await this.db.query<Job>(
      "SELECT * FROM company_followups WHERE id=ANY($1::text[])",[batch.job_ids])).rows : [];
    const requested = requestId ? await lookup(requestId) : undefined;
    let batch = requested ?? await lookup();
    let jobs = await jobsFor(batch);
    if (requestId && !requested && enabled) {
      if (batch && jobs.some(isActive)) {
        await this.db.query(
          "INSERT INTO company_contact_batches(id,run_id,request_id,job_ids,created_at,accepted_before) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
          [batch.id,runId,requestId,JSON.stringify(batch.job_ids),batch.created_at,JSON.stringify(batch.accepted_before)]);
      } else if (needs.length) {
        const originals = new Map(cards.map(card=>[card.id,card]));
        const activeByCompany = new Map(projected.flatMap(card=>isActive(card.followUp?.job)
          ? [[card.id,card.followUp!.job!.id] as const] : []));
        const candidates = needs.map(row=>({
          company_id: row.card.id, id: randomUUID(), base_hash: hash(originals.get(row.card.id)!.dossier),
          existing_job: row.cardIds.map(id=>activeByCompany.get(id)).find(Boolean) ?? null,
        }));
        // Store admission and batch membership together before the existing
        // single-company worker can take any of the newly queued jobs.
        batch = (await this.db.query<ContactBatch>(`
          WITH candidates AS (
            SELECT * FROM jsonb_to_recordset($4::jsonb) AS c(company_id text,id text,base_hash text,existing_job text)
          ), added AS (
            INSERT INTO company_followups(id,run_id,company_id,request_id,base_hash,purpose)
            SELECT id,$1,company_id,$2,base_hash,'contacts' FROM candidates WHERE existing_job IS NULL
            ON CONFLICT DO NOTHING RETURNING id,company_id
          ), membership AS (
            SELECT DISTINCT COALESCE(c.existing_job,a.id,f.id) AS job_id FROM candidates c
            LEFT JOIN added a USING(company_id)
            LEFT JOIN company_followups f ON f.company_id=c.company_id AND
              ((f.run_id=$1 AND f.request_id=$2) OR f.status IN ('queued','running'))
          )
          INSERT INTO company_contact_batches(id,run_id,request_id,job_ids,accepted_before)
          SELECT $3,$1,$2,COALESCE(jsonb_agg(m.job_id) FILTER (WHERE m.job_id IS NOT NULL),'[]'::jsonb),
            COALESCE(jsonb_object_agg(m.job_id,jsonb_array_length(f.accepted)) FILTER (WHERE f.id IS NOT NULL),'{}'::jsonb)
          FROM membership m LEFT JOIN company_followups f ON f.id=m.job_id
          ON CONFLICT DO NOTHING RETURNING *
        `,[runId,requestId,randomUUID(),JSON.stringify(candidates)])).rows[0] ?? await lookup(requestId);
        jobs = await jobsFor(batch);
      }
    }
    const completed = jobs.filter(job=>job.status === "completed");
    const qualified = new Map(companies.flatMap(group=>group.cardIds.map(id=>[id,!customerContactFill(group).eligible] as const)));
    const finished = jobs.filter(job => !isActive(job));
    const succeeded = finished.filter(job => job.status !== "failed");
    const newFields = (job:Job) => job.changed_fields.length>0 &&
      job.accepted.length>(batch?.accepted_before?.[job.id] ?? 0);
    const updated = succeeded.filter(newFields).length;
    const incomplete = succeeded.filter(job => !qualified.get(job.company_id));
    const partial = incomplete.filter(newFields).length;
    return { enabled, eligible:needs.length, metrics:{
      companies:companies.length, sites, named:companies.filter(row=>row.contacts.length).length,
      direct:companies.filter(hasDirect).length,
    }, batch:batch ? {
      id:batch.id,total:jobs.length,queued:jobs.filter(job=>job.status === "queued").length,
      running:jobs.filter(job=>job.status === "running").length,completed:completed.length,
      updated,unchanged:succeeded.length-updated,failed:jobs.filter(job=>job.status === "failed").length,
      filled:succeeded.filter(job=>qualified.get(job.company_id)).length,incomplete:incomplete.length,partial,
    } : null };
  }
  private async fillContacts(job: Job, card: FollowUpCard) {
    const load = async () => this.project(this.findRunCards ? await this.findRunCards(job.run_id) : [card]);
    const turnStarted = Date.now();
    const primaryEnabled = this.research === researchContactsWithCodex;
    const progress: ContactProgress = job.contact_progress ?? {startedAt:turnStarted,rounds:[],missing:[]};
    // An interrupted lease might have issued a billable request, so its route stays
    // reserved. Account conservatively for up to the length of that work slice.
    progress.spentMs = (progress.spentMs ?? 0) + (progress.activeSince ?
      Math.min(contactBudgetMs, Math.max(0,turnStarted - progress.activeSince)) : 0);
    progress.activeSince = turnStarted;
    delete progress.requeuedAt;
    const turnFirstRound = progress.rounds.length;
    for (const round of progress.rounds) {
      if (round.status === "started") {
        round.status = "interrupted";
        round.reason = "上次执行中断，保留已记录的路线和来源";
      }
    }
    const history = (await this.db.query<{contact_progress:ContactProgress}>(
      "SELECT contact_progress FROM company_followups WHERE run_id=$1 AND company_id=$2 AND base_hash=$3 AND id<>$4 AND contact_progress IS NOT NULL ORDER BY revision",
      [job.run_id,job.company_id,job.base_hash,job.id])).rows.flatMap(row=>row.contact_progress.rounds);
    const allRounds = [...history,...progress.rounds];
    const accepted = [...job.accepted];
    const changed = new Set(job.changed_fields);
    const conflicts = [...(job.audit?.conflicts ?? [])];
    let transport = job.audit?.transport;
    let returned = job.audit?.returned ?? 0;
    let projected = await load();
    let stop = "";
    let failure = "";
    const consecutiveFailureCount = (failureClass: NonNullable<RoundLog["recoveryClass"]>) => {
      let count = 0;
      for (const round of [...progress.rounds].reverse()) {
        if (round.recoveryClass !== failureClass) break;
        count++;
      }
      return count;
    };
    const summary = () => customerSummaries(projected).find(group=>group.cardIds.includes(card.id));
    const save = async (status = "running", reason?: string) => {
      const audit = {
        model:transport?.model ?? (primaryEnabled ? contactCodexModel : model), attempted:new Set(progress.rounds.flatMap(round=>round.attempted)).size,
        read:new Set(progress.rounds.flatMap(round=>round.read)).size,
        returned, accepted:accepted.length, conflicts, transport,
      };
      await this.db.query(`
        UPDATE company_followups SET status=$2,accepted=$3,changed_fields=$4,audit=$5,contact_progress=$6,
        error=$7,finished_at=CASE WHEN $2 IN ('running','queued') THEN NULL ELSE now() END
        WHERE id=$1 AND status='running'`,
      [job.id,status,JSON.stringify(accepted),JSON.stringify([...changed]),JSON.stringify(audit),JSON.stringify(progress),reason ?? null]);
    };
    const finishSlice = () => {
      progress.spentMs = (progress.spentMs ?? 0) + Math.max(0,Date.now()-turnStarted);
      delete progress.activeSince;
    };
    while (!this.controller.signal.aborted) {
      const group = summary();
      const current = projected.find(entry=>entry.id === card.id);
      if (!group || !current) throw new FollowUpError("原档案已变化，请刷新后重试");
      progress.missing = customerContactFill(group).missing;
      if (!progress.missing.length) {
        finishSlice();
        await save("completed");
        return;
      }
      const elapsed = Date.now() - turnStarted;
      const totalLeft = maxContactActiveMs - (progress.spentMs ?? 0) - elapsed;
      if (totalLeft <= 0) { stop = "本次作业累计执行预算已用完，部分路线尚未查完"; break; }
      const focused = progress.missing.map(field => ({
        field,
        used: allRounds.filter(round=>round.id.startsWith(field + ":")).length,
        index: queryRoutes[field].findIndex((_,i)=>!allRounds.some(round=>round.id===field+":"+i)),
      })).filter(route=>route.index >= 0).sort((a,b)=>a.used-b.used)[0];
      if (primaryEnabled) {
        progress.plannedRounds = 2;
      } else if (progress.plannedRounds === undefined) {
        progress.plannedRounds = progress.rounds.length + progress.missing.reduce((count,field)=>
          count + queryRoutes[field].filter((_,index)=>!allRounds.some(round=>round.id===field+":"+index)).length,0);
      }
      if (!focused && !primaryEnabled) {
        stop = "剩余缺项的可用检索路线已查过";
        break;
      }
      const primaryRoute = primaryEnabled;
      const remaining = Math.min(totalLeft,(primaryRoute ? contactCodexBudgetMs + 50_000 : contactBudgetMs)-elapsed);
      if (remaining <= 0 || progress.rounds.length-turnFirstRound >= roundsPerTurn) {
        finishSlice();
        progress.requeuedAt = Date.now();
        await save("queued");
        return;
      }
      if (primaryRoute && progress.rounds.some(round=>round.status==="interrupted")) {
        stop = "上次联系人调查因执行中断，需重新提交";
        break;
      }
      const fallback = primaryRoute && progress.rounds.some(round=>round.id==="contact-research");
      if (fallback && progress.rounds.some(round=>round.id==="contact-fallback")) break;
      const {field,index} = focused ?? {field:progress.missing[0],index:0};
      const round: RoundLog = { id:primaryRoute ? (fallback ? "contact-fallback" : "contact-research") : field+":"+index,fields:primaryRoute ? [...progress.missing] : [field],status:"started",
        attempted:[],read:[],searches:0,models:0 };
      const priorUrls = [...new Set(allRounds.flatMap(old=>[...old.attempted,...old.read]))];
      progress.rounds.push(round);
      allRounds.push(round);
      await save();
      const dossier = disclosedDossier(current.dossier);
      // Use verified alias evidence for the same legal group, retaining the canonical subject for attribution.
      dossier.website = group.contactFillWebsite;
      const existingPerson = field === "keyContact" ? group.contacts.find(person=>!person.phones.length && !person.emails.length) : undefined;
      const query = (existingPerson ? '"' + existingPerson.name.replace(/"/gu,"").slice(0,35) + '" ' : "") + queryRoutes[field][index];
      const targetMissing = field === "keyContact" ? [
        ...(!group.contacts.length ? [fieldLabels.person] : []), fieldLabels.personEmail, fieldLabels.personPhone,
      ] : [missingLabels[field]];
      const writeChecked = (checked: Accepted[]) => {
        const shared = new Set(checked.filter(item=>item.field.startsWith("office")).map(item=>channelKey(item.value)));
        const relevant = checked.filter(item=>
          Boolean(item.routing) ||
          primaryRoute && item.field === "officePhone" && !summary()?.officePhones.length ||
          item.field === "website" && progress.missing.includes("website") ||
          item.field === "officeEmail" && progress.missing.includes("officeEmail") ||
          primaryRoute && item.field === "person" ||
          item.field.startsWith("person") && progress.missing.includes("keyContact") &&
            !shared.has(channelKey(item.value)));
        const candidates = relevant.map(item=>({...item,workbenchFill:true}));
        const result = applyFollowUp(current,candidates);
        for (const item of candidates) {
          if (item.field === "rating" || result.applied.includes(item)) continue;
          const decision = (round.fieldDecisions ??= {})[item.field] ??=
            {rejectedEvidence:0,unchanged:0,conflict:0};
          if (result.conflicts.includes(item)) decision.conflict++;
          else decision.unchanged++;
        }
        accepted.push(...result.applied);
        result.changedFields.forEach(value=>changed.add(value));
        conflicts.push(...result.conflicts);
        projected = projected.map(item=>item.id===current.id ? {...item,dossier:result.card.dossier} : item);
        progress.missing = customerContactFill(summary()!).missing;
        return result.changedFields;
      };
      const localEvidence = (newPages: FollowUpReceipt["pages"] = []) => {
        const pages = [...new Map([...(progress.evidence ?? []),...newPages].map(page=>[page.url,page])).values()];
        return verifyContactOriginals(dossier,pages,primaryRoute);
      };
      try {
        const receipt = await this.research(current.id,dossier,targetMissing,
          AbortSignal.any([this.controller.signal,AbortSignal.timeout(remaining)]),true,{
            id:round.id,query,fields:[...progress.missing],priorUrls,
            priorOpenedUrls:allRounds.filter(item=>item!==round).flatMap(item=>item.opened ?? []),
            priorReadUrls:allRounds.filter(item=>!item.id.startsWith("keyContact:")).flatMap(item=>item.read),
            reusedContactUrls:allRounds.filter(item=>item.id.startsWith("keyContact:")).flatMap(item=>item.attempted),
            evidence:progress.evidence,
            observe:async (observation,pages)=>{
              Object.assign(round,observation);
              if(pages?.length) {
                const unique=new Map((progress.evidence??[]).map(page=>[page.url,page]));
                for(const page of pages) if(!unique.has(page.url)) unique.set(page.url,
                  {...page,text:page.text.slice(0,18000),contactRecords:page.contactRecords?.slice(0,30),
                    links:[...new Set([...operatorNoticeLinks([page]).slice(0,4),...page.links])].slice(0,180)});
                progress.evidence=[...unique.values()].slice(-24);
              }
              await save();
            },
            observeResponse:async trace=>{round.responseShape=trace; await save();},
          });
        if (this.controller.signal.aborted) return;
        const fresh = await this.findCard(job.company_id,job.run_id);
        if (!fresh || hash(fresh.dossier) !== job.base_hash) { stop = "原档案已变化，请刷新后重试"; break; }
        const originals = localEvidence(receipt.pages);
        const modelFindings = verifyFollowUp(dossier,receipt);
        round.sourceRejections = receipt.sourceRejections;
        for (const item of receipt.findings) {
          if (modelFindings.some(checked=>checked.field===item.field && checked.value===item.value &&
              checked.name===item.name && checked.quote===item.quote)) continue;
          const decision = (round.fieldDecisions ??= {})[item.field] ??=
            {rejectedEvidence:0,unchanged:0,conflict:0};
          decision.rejectedEvidence++;
        }
        const checked = [...originals,...modelFindings];
        const publicMail = receipt.officeEmailReport;
        const candidateSite = group.contactFillWebsite || checked.find(item=>item.field === "website")?.value || "";
        if (publicMail && progress.missing.includes("officeEmail") &&
            sameBusinessHost(hostname(candidateSite),publicMail.value.split("@")[1]) &&
            !checked.some(item=>item.field==="officeEmail" && !item.routing)) {
          checked.push({field:"officeEmail",value:publicMail.value,sourceUrl:publicMail.sourceUrl,quote:publicMail.quote,
            entityQuote:dossier.name,name:"",role:"",indexedOfficeEmail:{url:publicMail.corroborationUrl,quote:publicMail.corroborationQuote},
            routing:{owner:dossier.name,instruction:"公邮线索（公开索引双来源，原页待复核）"}});
        }
        round.changed = writeChecked(checked);
        transport = receipt.transport ?? transport;
        returned += receipt.findings.length;
        round.transport = receipt.transport;
        round.read = [...new Set([...round.read,...receipt.pages.map(page=>page.url)])];
        round.status = "settled";
        round.reason = round.changed.length ? "已写入同主体证据" : receipt.findings.length && !modelFindings.length ? "回执有字段，但归属、时效或原文校验未通过" : round.read.length ? "已检索，未获可新增的证据" : "公开来源未读到可核对正文";
        if (receipt.warnings?.length) round.reason += "；" + receipt.warnings.join("；");
        await save();
        const blockingWarning = receipt.warnings?.find(value=>/HTTP (?:400|401|402|403|429)|拒绝返回|校验器不可用|凭据|资源版本/u.test(value));
        if (blockingWarning) { stop = blockingWarning; break; }
        if (primaryRoute && progress.missing.length) {
          stop = receipt.contactResearchComplete ? "公开调查已交卷，仍有缺项" : "规定的公开人员来源检索尚未完成，保留已核资料";
          if (fallback) break;
          finishSlice();
          progress.requeuedAt = Date.now();
          await save("queued");
          return;
        }
      } catch (error) {
        if (this.controller.signal.aborted) return;
        failure = error instanceof FollowUpError ? error.message :
          error instanceof Error && error.name === "TimeoutError" ? "联系人调查超时" : "本轮回执未完成";
        round.status = "settled";
        round.failed = true;
        round.reason = failure;
        round.recoveryClass = /连接失败|超时|Timeout|HTTP 5[0-9]{2}/iu.test(failure) ? "transient" :
          /\[(?:provider-envelope|provider-status|provider-content|response-json|response-schema|python-validator)\]/u.test(failure) ? "protocol" : undefined;
        if (round.recoveryClass === "protocol" || round.recoveryClass === "transient" ||
            error instanceof ContactExecutorUnavailable || /\[source-binding\]/u.test(failure)) {
          const fresh = await this.findCard(job.company_id,job.run_id);
          if (fresh && hash(fresh.dossier) === job.base_hash) {
            const evidence = localEvidence();
            if (evidence.length) round.changed = writeChecked(evidence);
          }
        }
        await save();
        if (!progress.missing.length) {
          finishSlice();
          await save("completed");
          return;
        }
        if (primaryRoute) {
          console.warn("联系人执行失败",JSON.stringify({jobId:job.id,executor:"codex",reason:failure}));
          if (!fallback && (round.recoveryClass === "protocol" || round.recoveryClass === "transient")) {
            finishSlice();
            progress.requeuedAt = Date.now();
            await save("queued");
            return;
          }
          stop = failure; break;
        }
        if (round.recoveryClass === "transient" && consecutiveFailureCount("transient") >= 2) {
          stop = "连续两条独立路线遇到临时服务故障，其余路线尚未查完";
          break;
        }
        if (/HTTP (?:400|401|402|403|429)|拒绝|校验器不可用|凭据|资源版本/u.test(failure)) {
          stop = failure;
          break;
        }
      }
    }
    finishSlice();
    const state = failure && !accepted.length && progress.rounds.every(round=>round.failed) ? "failed" : "incomplete";
    const diagnostic = failure && stop && stop !== failure ? "存在未通过的回执：" + failure : "";
    if (!this.controller.signal.aborted) await save(state, [stop || failure || "仍缺可核实的公开资料",
      diagnostic, progress.missing.length ? "缺少" + progress.missing.map(field=>missingLabels[field]).join("、") : ""].filter(Boolean).join("；"));
  }

  async tick() {
    if (this.controller.signal.aborted) return;
    const available = 5 - this.running;
    await Promise.all(Array.from({ length: available }, () => this.processNext()));
  }

  private async processNext() {
    this.running += 1;
    try {
      const job = (await this.db.query<Job>(
        `UPDATE company_followups SET status='running',started_at=COALESCE(started_at,now())
          WHERE id=(SELECT id FROM company_followups WHERE status='queued'
            ORDER BY (contact_progress->>'requeuedAt') IS NOT NULL, (contact_progress->>'requeuedAt')::bigint NULLS FIRST, revision LIMIT 1 FOR UPDATE SKIP LOCKED)
          AND status='queued' RETURNING *`)).rows[0];
      if (!job || this.controller.signal.aborted) return;
      try {
        const card = await this.findCard(job.company_id, job.run_id);
        if (!card || hash(card.dossier) !== job.base_hash) throw new FollowUpError("原档案已变化，请刷新后重试");
        if (job.purpose === "contacts") {
          await this.fillContacts(job, card);
          return;
        }
        if (this.research === researchContactsWithCodex) throw new FollowUpError("该调查类型暂不可用");
        const [current] = await this.project([card]);
        const receipt = await this.research(current.id, disclosedDossier(current.dossier), completeness(current).missing,
          AbortSignal.any([this.controller.signal, AbortSignal.timeout(contactBudgetMs)]));
        const fresh = await this.findCard(job.company_id, job.run_id);
        if (!fresh || hash(fresh.dossier) !== job.base_hash) throw new FollowUpError("原档案已变化，请刷新后重试");
        if (this.controller.signal.aborted) return;
        const result = applyFollowUp(current, verifyFollowUp(current.dossier,receipt), receipt.rating);
        const audit = { model, attempted: receipt.attempted, read: receipt.pages.length,
          returned: receipt.findings.length, accepted: result.applied.length, conflicts: result.conflicts,
          transport: receipt.transport, suggestedRating: receipt.rating };
        await this.db.query("UPDATE company_followups SET status='completed',finished_at=now(),accepted=$2,changed_fields=$3,audit=$4 WHERE id=$1 AND status='running'",
          [job.id, JSON.stringify(result.applied), JSON.stringify(result.changedFields), JSON.stringify(audit)]);
      } catch (error) {
        if (this.controller.signal.aborted) return;
        await this.db.query("UPDATE company_followups SET status='failed',finished_at=now(),error=$2 WHERE id=$1 AND status='running'",
          [job.id, error instanceof FollowUpError ? error.message : "二次背调未完成，原档案已保留"]);
      }
    } finally { this.running -= 1; }
  }
}
