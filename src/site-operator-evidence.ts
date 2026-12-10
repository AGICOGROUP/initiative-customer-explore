import { hostname, normalized, registration } from "./company-identity";
import { companyWebsiteCandidate } from "./customer-summary";
import type { Dossier } from "./domain";
import type { PublicPage } from "./evidence";

const legalPath = /(?:^|[\/_-])(?:about-this-site|impressum|imprint|legal(?:[-_]notice|[-_]information)?|mentions[-_]l[eé]gales|aviso[-_]legal)(?=[\/_-]|$)/iu;
const words = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu," ").trim();
const contains = (text: string, name: string) => Boolean(words(name) && (" "+words(text)+" ").includes(" "+words(name)+" "));

export function operatorNoticeLinks(pages: PublicPage[]) {
  return [...new Set(pages.flatMap(page => {
    if (!companyWebsiteCandidate(page.url)) return [];
    return page.links.flatMap(link => {
      if (!URL.canParse(link,page.url)) return [];
      const url = new URL(link,page.url);
      if (!/^https?:$/u.test(url.protocol) || url.username || url.password ||
          hostname(url.href)!==hostname(page.url) || !legalPath.test(url.pathname)) return [];
      url.hash = "";
      return [url.href];
    });
  }))];
}

export function declaredSiteOperator(d: Dossier, page: PublicPage, labelledProvider = false) {
  if (!companyWebsiteCandidate(page.url) || !legalPath.test(new URL(page.url).pathname)) return;
  const text = page.text.replace(/\s+/gu," ").trim();
  const name = d.name.trim();
  if (words(name).length < 6) return;
  const owner = name.replace(/[.*+?^${}()|[\]\\]/gu,"\\$&");
  const publisher = new RegExp(
    "(?:provider and therefore responsible for (?:the|this) .{0,75}website is|responsible for (?:the|this) .{0,40}website is|" +
    "anbieter und somit verantwortlich .{0,80}(?:ist|ist die)|" +(labelledProvider ? "anbieter(?=\\s*:)|" : "")+
    "[eé]diteur du site(?: internet)?(?: est)?|site (?:est )?[eé]dit[eé] par)" +
    "\\s*[:–-]?\\s*(?:die\\s+|the\\s+|la\\s+)?" + owner +
    "(?![\\p{L}\\p{N}]|\\s*(?:&|and\\s+co\\b|et\\s+c(?:ie|o)\\b|limited\\b|ltd\\b|gmbh\\b|sarl\\b|inc\\b|kg\\b|llc\\b))","iu");
  const match = publisher.exec(text);
  if (!match) return;
  const nearby = text.slice(match.index,match.index+match[0].length+420);
  const reg = registration(d).split(":").at(-1) ?? "";
  const registrySignal = /\b(?:HR[AB]\s*\d{3,}|commercial register|registered office|registre du commerce|handelsregister|registration number)\b/iu.test(nearby);
  const identity = reg.length >= 7 && normalized(nearby).includes(normalized(reg)) ||
    d.addresses.some(item => words(item.address).length > 12 && contains(nearby,item.address)) ||
    Boolean(d.city && contains(nearby,d.city) && (registrySignal || /\b\d{4,6}\b/u.test(nearby))) ||
    Boolean(!d.city && registrySignal && contains(nearby,d.country));
  if (!identity) return;
  return { value:new URL("/",page.url).href, quote:nearby, sourceUrl:page.url };
}
