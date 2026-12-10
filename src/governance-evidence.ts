import type { PublicPage } from "./evidence";

export const reportedAppointment = "职务披露（任期现状待核）";
const mandate = /(?:liste des mandats des administrateurs|mandats exerc[ée]s|directorships held|directors.{0,35}(?:other boards|external appointments))/iu;
const reportPeriod = /(?:rapport financier annuel|rapport de gestion|annual financial report|annual report|exercice(?:\s+clos\s+au\s+31\s+d[ée]cembre)?|financial year(?: ended.{0,20})?)\s*[:–-]?\s*((?:19|20)\d{2})\b/giu;
const rowLabel = /\s+Mandat occup[ée] dans d.autres Conseils d.administration ou Conseils de surveillance\s*$/iu;
const personName = (value: string) => value.replace(rowLabel,"").trim();
const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function period(page: PublicPage) {
  const titleYears = [...page.title.matchAll(reportPeriod)];
  const years = new Set((titleYears.length ? titleYears : [...page.text.matchAll(reportPeriod)]).map(match => match[1]));
  return years.size === 1 ? [...years][0] : "";
}

export function appointmentPages(page: PublicPage, company: string): PublicPage[] {
  const url = new URL(page.url);
  if (!/\.pdf$/iu.test(url.pathname) || /^#page=\d+$/iu.test(url.hash) || !mandate.test(page.text)) return [];
  const year = period({...page,text:page.text.split("\n",1)[0].replace(/\b((?:19|20)\d)\s+(\d)\b/gu,"$1$2")}) || period(page);
  const subject = normalize(company);
  if (!subject) return [];
  return page.text.split("\n").flatMap((text, index) => {
    if (!mandate.test(text) || !(" " + normalize(text) + " ").includes(" " + subject + " ")) return [];
    const address = new URL(url);
    address.hash = "page=" + (index + 1);
    return [{...page, url:address.href, text, title:year ? "Annual report " + year : page.title}];
  }).slice(0, 3);
}

export function reportAppointmentPeriod(page: PublicPage, company: string, quote: string, name: string, role: string) {
  if (!/\.pdf$/iu.test(new URL(page.url).pathname) || !name || !role) return "";
  const compact = (value: string) => value.normalize("NFKC").replace(/\s+/gu, " ").trim();
  const original = compact(page.text);
  const record = compact(quote);
  if (!original.includes(record) || !normalize(record).includes(normalize(name))) return "";
  const target = normalize(company) + " " + normalize(role);
  if (mandate.test(original)) {
    // A mandate table may list several subsidiaries after one director heading.
    // Bind the actual bullet to the last named heading, without crossing another row.
    const index = original.indexOf(record);
    const headings = [...original.matchAll(/(?:^|\s)(?:M\.|Mme\.?|Mr\.|Ms\.)\s+([\p{L}\p{M}][\p{L}\p{M}'’ -]{2,95}?)\s*(?=[*•●▪]|$)/gu)];
    const bullets = [...original.matchAll(/[•●▪]\s*([^•●▪]{2,170})/gu)];
    const targetBullet = bullets.find(bullet => normalize(bullet[1]).startsWith(target) &&
      bullet.index >= index && bullet.index < index + record.length);
    const heading = targetBullet && headings.filter(entry => entry.index < targetBullet.index).at(-1);
    if (heading && normalize(personName(heading[1])) === normalize(name)) return period(page);
  }
  // Related-party report: a single explicitly labelled record states both the
  // named person and the target role. This is a dated report, not a current title.
  if (/rapport sp[ée]cial|special report/iu.test(page.title + " " + original) &&
      /entit[ée]s et personnes concern[ée]es|related parties/iu.test(record) &&
      normalize(record).includes(normalize(company)) && normalize(record).includes(normalize(role)) &&
      /administrateur(?:\s+commun|\s+des deux soci[ée]t[ée]s)|director of both companies/iu.test(record)) return period(page);
  return "";
}

export function disclosedAppointmentRows(page: PublicPage, company: string) {
  const text = page.text.replace(/\s+/gu, " ").trim();
  if (!mandate.test(text)) return [];
  const results: {name:string; role:string; quote:string; year:string}[] = [];
  for (const heading of text.matchAll(/(?:^|\s)(?:M\.|Mme\.?|Mr\.|Ms\.)\s+([\p{L}\p{M}][\p{L}\p{M}'’ -]{2,95}?)\s*\**\s*(?=[•●▪])/gu)) {
    const name = personName(heading[1]);
    const end = text.slice(heading.index + heading[0].length).search(/\s(?:M\.|Mme\.?|Mr\.|Ms\.)\s/u);
    const section = text.slice(heading.index, end < 0 ? heading.index + 2500 : heading.index + heading[0].length + end);
    for (const bullet of section.matchAll(/[•●▪]\s*([^•●▪:]+?)\s*:\s*([^•●▪]{2,130})(?=[•●▪]|$)/gu)) {
      const role = bullet[2].trim();
      if (normalize(bullet[1]) !== normalize(company) ||
          !/^(?:pr[ée]sident|chair|directeur|managing director|administrateur|director|g[ée]rant|manager|board member)\b/iu.test(role)) continue;
      const quote = section.slice(0, bullet.index + bullet[0].length).trim();
      if (quote.length > 1000) continue;
      const year = reportAppointmentPeriod(page, company, quote, name, role);
      if (year) results.push({name, role, quote, year});
    }
  }
  return results;
}

export function governanceReportLinks(pages: PublicPage[]) {
  const paths = pages.flatMap(page => {
    if (!/(?:rapports? financiers? annuels?|annual reports?|relations investisseurs|investor relations|rapports? annuels?)/iu.test(page.title + " " + page.url.replace(/[-_]/gu," ") + " " + page.text.slice(0,900))) return [];
    const origin = new URL(page.url).origin;
    return page.links.flatMap(link => {
      if (!URL.canParse(link,page.url)) return [];
      const target = new URL(link,page.url);
      if (target.origin !== origin || !/\.pdf$/iu.test(target.pathname)) return [];
      const name = decodeURIComponent(target.pathname.split("/").at(-1) ?? "").replace(/[-_]/gu," ");
      if (!/(?:rapport (?:financier )?annuel|annual (?:financial )?report|\brfa\b)/iu.test(name)) return [];
      const year = Math.max(0,...[...name.matchAll(/(?<!\d)(?:19|20)\d{2}(?!\d)/gu)].map(match=>Number(match[0])));
      return [{url:target.href,year}];
    });
  });
  return [...new Set(paths.sort((a,b)=>b.year-a.year).map(item=>item.url))];
}
