import type { Dossier } from "./domain";

type Page = { url: string; text: string; title?: string; links?: string[]; footerText?: string;
  organizations?: { name: string; url: string }[] };
function siteHost(raw: string) {
  try {
    const u = new URL(raw);
    if (["http:", "https:"].includes(u.protocol) && !u.username && !u.password)
      return u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {}
  return "";
}
const words = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const legalPath =
  /(?:legal[-_]?notice|impressum|aviso[-_]de[-_]privacidad|avisos?[-_]privacidad|privacy[-_]?policy|politicas?[-_]de[-_]privacidad|mentions[-_]legales|(?:^|[-_/])kvkk(?:[-_/.]|$))/i;
const contactPath =
  /(?:^|[-_/])(?:contact(?:-us)?|contato|contacto|iletisim|kurumsal|hakkimizda|firma-profili|about(?:-us)?|quienes-somos|sobre(?:-nos)?|investor(?:s|-relations)?)(?:[-_/.]|$)/i;
const literal = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const legalEntity = (name: string) =>
  words(name)
    .replace(/\bs\s*a\s+de\s+c\s*v\b/g, "sa de cv")
    .replace(/\bs\s*a\s*b\s+de\s+c\s*v\b/g, "sab de cv")
    .replace(/\bsa de c v\b/g, "sa de cv");

const turkishEntity = (s: string) =>
  words(s)
    .replace(/ı/g, "i")
    .replace(/\bins (?=san(?:ayi)?\b)/g, "insaat ")
    .replace(/\b(?:san|sanayi) (?:ve )?(?:tic|ticaret)\b/g, "sanayi ve ticaret")
    .replace(/\bltd sti\b/g, "limited sirketi")
    .replace(/\ba s\b/g, "anonim sirketi");

function turkishWebsiteQuote(d: Dossier, page: Page) {
  if (!/^(?:土耳其|turkey|türkiye)$/iu.test(d.country.trim())) return "";
  const path = new URL(page.url).pathname;
  const company = turkishEntity(d.name);
  if (company.split(" ").length < 2) return "";
  const titles = (page.title || "").split(/\s+[|–—-]\s+/u).map(turkishEntity);
  const tokens = [...page.text.matchAll(/[\p{L}\p{N}]+/gu)];
  const candidateQuotes = (start: number, end: number) =>
    tokens.filter((token) => token.index < start).slice(-24)
      .map((token) => page.text.slice(token.index, end).trim());
  if (legalPath.test(path) && /\b(?:limited|anonim) sirketi$/u.test(company)) {
    for (const marker of page.text.matchAll(/veri sorumlusu(?: olarak)?/giu)) {
      const end = marker.index + marker[0].length;
      const expected = turkishEntity(marker[0]);
      const before = candidateQuotes(marker.index, end).find((text) => turkishEntity(text) === company + " " + expected);
      if (before) return before;
      const companyTokens = tokens.filter((token) => token.index >= end).slice(0, 24);
      for (const token of companyTokens) {
        const quote = page.text.slice(marker.index, token.index + token[0].length).trim();
        if (turkishEntity(quote) === expected + " " + company) return quote;
      }
    }
  }
  if (/^\/(?:tr\/?|tr\/home-tr\/?|index\.html?)?$/i.test(path) && titles[0] === company) {
    // A site titled with the brand and explicitly presenting its own operation.
    for (const marker of page.text.matchAll(/;/gu)) {
      const description = page.text.slice(marker.index + 1, marker.index + 220);
      if (!/\b(?:uretim\w*|tesisi|hizmet vermekteyiz)\b/u.test(turkishEntity(description))) continue;
      const brand = candidateQuotes(marker.index, marker.index)
        .find((quote) => turkishEntity(quote) === company);
      if (brand) return brand + ";" + description.trimEnd();
    }
  }
  if (!contactPath.test(path))
    return "";
  // Corporate self-identification, including local legal abbreviations.
  const brandedTitle = titles.some((title) => {
    const brand = title.replace(/\s+(?:limited|anonim) sirketi$/u, "");
    return brand.split(" ").length >= 2 && (company === brand || company.startsWith(brand + " "));
  });
  if (!brandedTitle || !/\b(?:limited|anonim) sirketi$/u.test(company)) return "";
  for (const marker of page.text.matchAll(/üst yönetimi|olarak değiştirilmiştir/giu)) {
    const end = marker.index + marker[0].length;
    const quote = candidateQuotes(marker.index, end).find(
      (text) => turkishEntity(text) === company + " " + turkishEntity(marker[0]),
    );
    if (quote) return quote;
  }
  return "";
}

function indianWebsiteQuote(d: Dossier, page: Page, host: string) {
  if (!/^(?:印度(?:西部|东部|北部|南部)?|india(?: west| east| north| south)?)$/iu.test(d.country.trim())) return "";
  const entity = (s: string) => words(s).replace(/\bpvt\b/g, "private").replace(/\bltd\b/g, "limited");
  const company = entity(d.name);
  if (!/\b(?:limited|llp)$/u.test(company) || company.split(" ").length < 3) return "";
  // Use an identified company's own statutory letterhead. Keep the legal
  // name, company number and stated website together in one short record.
  for (const match of page.text.matchAll(/(?:\bCIN\b|\bCorporate Identity Number\b)\s*[:–-]?\s*[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}\b/gi)) {
    const block = page.text.slice(Math.max(0, match.index - 330), match.index + match[0].length + 180);
    const expected = new RegExp(String.raw`\b${literal(company)}\b`, "u");
    const websites = [...block.matchAll(/\b(?:website|w)\s*[:–-]\s*((?:https?:\/\/)?(?:www\.)?[a-z\d.-]+\.[a-z]{2,})(?=[\s,;|/)]|$)/gi)];
    if (!expected.test(entity(block)) || websites.length !== 1) continue;
    const website = websites[0][1];
    if (siteHost(website.startsWith("http") ? website : "https://" + website) !== host) continue;
    const legalNames = entity(block).match(/\b(?:private limited|limited|llp)\b/g) || [];
    if (legalNames.length === 1) return block.trim();
  }
  return "";
}

/** Limited same-host navigation, only from already read pages. */
export function websiteLegalLinks(
  website: string,
  pages: ReadonlyMap<string, Page>,
) {
  const host = siteHost(website);
  if (!host) return [];
  const legal = new Set<string>();
  const contacts = new Set<string>();
  for (const page of pages.values()) {
    if (siteHost(page.url) !== host) continue;
    for (const link of page.links ?? []) {
      try {
        const url = new URL(link, page.url);
        if (siteHost(url.href) !== host) continue;
        url.hash = "";
        if (legalPath.test(url.pathname)) legal.add(url.href);
        else if (contactPath.test(url.pathname)) contacts.add(url.href);
      } catch {}
    }
  }
  return [...legal, ...contacts].slice(0, 2);
}

function alternativeWebsiteEvidence(
  d: Dossier,
  pages: ReadonlyMap<string, Page>,
) {
  const host = siteHost(d.website);
  const company = legalEntity(d.name);
  if (!host || company.length < 5) return undefined;
  const subject = literal(company);
  const exactName = new RegExp(`\\b${subject}\\b`, "u");
  for (const [sourceUrl, page] of pages) {
    if (siteHost(page.url) !== host) continue;
    const metadata = page.organizations?.filter((organization) => siteHost(organization.url) === host) ?? [];
    if (metadata.length && metadata.every((organization) => legalEntity(organization.name) === company))
      return { sourceUrl, quote: `官网组织资料：${metadata[0].name} · ${metadata[0].url}` };
    const localQuote = turkishWebsiteQuote(d, page) || indianWebsiteQuote(d, page, host);
    if (localQuote) return { sourceUrl, quote: localQuote };
    const raw = page.text;
    if (/^(?:巴西|brasil|brazil)$/iu.test(d.country.trim())) {
      const linkedRegistration = new RegExp(`\\b${subject}\\s+cnpj\\b`, "u");
      for (const registration of raw.matchAll(/\bCNPJ\s*[:–-]?\s*\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/giu)) {
        const block = (page.footerText?.includes(registration[0]) ? page.footerText :
          raw.slice(Math.max(0, registration.index - 135), registration.index + registration[0].length + 135));
        if (block.length < 480 && linkedRegistration.test(legalEntity(block)) &&
            (block.match(/\bCNPJ\b/gi) ?? []).length === 1 &&
            (legalEntity(block).match(/\b(?:ltda|eireli|s a)\b/g) ?? []).length <= 1)
          return { sourceUrl, quote: block.trim() };
      }
    }
    const brazilianAbout = /^(?:巴西|brasil|brazil)$/iu.test(d.country.trim()) &&
      /^\/(?:sobre(?:-nos)?|quem-somos)\/?$/i.test(new URL(page.url).pathname) &&
      /\bltda$/u.test(company) && words(page.title || "") === company.replace(/ ltda$/u, "");
    if (brazilianAbout) {
      const naming = /passou a se denominar\s+([^.!?;\r\n]{5,150})/iu.exec(raw);
      if (naming && legalEntity(naming[1]) === company)
        return { sourceUrl, quote: naming[0] };
    }
    // A copyright holder or the expressly named website controller is
    // attributable. A group list, team page or a legal-name mention is not.
    for (const match of (page.footerText || raw).matchAll(
      /(?:©|copyright)\s*(?:\d{4}\s*)?[^©\n·|–—]{5,180}/giu,
    )) {
      const quote = match[0].trim();
      if (
        legalEntity(quote)
          .replace(/^copyright\s*/, "")
          .replace(/^\d{4}\s*/, "")
          .startsWith(company + " all rights reserved") ||
        legalEntity(quote)
          .replace(/^copyright\s*/, "")
          .replace(/^\d{4}\s*/, "") === company
      ) {
        return { sourceUrl, quote };
      }
    }
    if (!legalPath.test(new URL(page.url).pathname)) continue;
    const text = legalEntity(raw);
    if (
      !new RegExp(
        `(?:aviso de privacidad para sitio web|website privacy (?:notice|policy)) .{0,220}?(?:sociedad responsable del tratamiento sera|data controller is) ${subject}\\b`,
        "u",
      ).test(text)
    )
      continue;
    const start = raw.search(
      /aviso de privacidad para sitio web|website privacy (?:notice|policy)/iu,
    );
    if (start < 0) continue;
    const quote = raw.slice(start, start + 350).trim();
    if (exactName.test(legalEntity(quote))) return { sourceUrl, quote };
  }
  const readOfficialSite = [...pages.values()].some(
    (page) => siteHost(page.url) === host && page.text.trim(),
  );
  if (!readOfficialSite) return undefined;
  for (const [sourceUrl, page] of pages) {
    // A specific environmental product declaration registration contains an
    // identified declarant and its actual linked web address in the same record.
    if (
      siteHost(page.url) !== "labelingsustainability.com" ||
      !/\/epd-registry\//i.test(new URL(page.url).pathname) ||
      !/\b(?:epd status|declaration information)\b/i.test(page.text) ||
      !page.links?.some((url) => siteHost(url) === host)
    )
      continue;
    const info =
      /company\s+information\b[\s\S]{0,420}?(?=contact\s+person|products\s+covered)/i.exec(
        page.text,
      )?.[0];
    if (
      info &&
      new RegExp(
        `\\b${subject} (?:https www |https |www )?${literal(words(host))}\\b`,
        "u",
      ).test(legalEntity(info))
    )
      return { sourceUrl, quote: info.trim() };
  }
  return undefined;
}

export const hasWebsiteEvidence = (
  d: Dossier,
  pages: ReadonlyMap<string, Page>,
) => Boolean(d.website && reconcileWebsite({ ...d, gaps: [] }, pages));

/** The quote must establish who operates the site, or explicitly identify the company's domain. */
export function reconcileWebsite(d: Dossier, pages: ReadonlyMap<string, Page>) {
  if (!d.website) return;
  const { sourceUrl, quote } = d.websiteEvidence ?? {
    sourceUrl: "",
    quote: "",
  };
  const host = siteHost(d.website);
  const page = pages.get(sourceUrl);
  const normalized = words(quote);
  const matchesSubject = (text: string) =>
    new RegExp(`\\b${literal(legalEntity(d.name))}\\b`, "u").test(
      legalEntity(text),
    );
  const pageHost = page && siteHost(page.url);
  const sameSite = pageHost === host;
  const attributedLink = (
    quote.match(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}/gi) || []
  ).some(
    (link) =>
      siteHost(/^https?:/i.test(link) ? link : "https://" + link) === host,
  );
  const corporatePage =
    page &&
    /^(?:\/(?:[a-z]{2}\/)?(?:index\.[a-z]+|sobre(?:-nos)?|empresa|contato|contact(?:-us)?|about(?:-us)?|legal|impressum|mentions-legales|nosotros|quem-somos)?\/?)$/i.test(
      new URL(page.url).pathname,
    );
  const selfIdentifies =
    /©|copyright|todos os direitos|all rights reserved|somos (?:a |o |uma? )?|bienvenue chez|welcome to|官方网站|版权所有/i.test(
      quote,
    );
  const attributed =
    attributedLink &&
    /\b(?:site|website|homepage|sitio web|site web)\b|官网|官方网站/i.test(
      quote,
    );
  const supported =
    host &&
    page &&
    normalized &&
    words(page.text).includes(normalized) &&
    matchesSubject(normalized) &&
    ((attributed &&
      (sameSite ||
        [...pages.values()].some(
          (official) =>
            siteHost(official.url) === host &&
            matchesSubject(words(official.text)),
        ))) ||
      (sameSite &&
        (selfIdentifies ||
          (corporatePage && matchesSubject(words(page.title || ""))))));
  if (supported) {
    delete d.unverifiedWebsite;
    return true;
  }
  const alternative = alternativeWebsiteEvidence(d, pages);
  if (alternative) {
    d.websiteEvidence = alternative;
    delete d.unverifiedWebsite;
    return true;
  }
  const reason = page
    ? "来源正文尚未证实该域名与企业的归属"
    : "官网归属来源尚未复核";
  d.unverifiedWebsite = { url: d.website, sourceUrl, reason };
  d.gaps.push({
    category: "主体与地点",
    status: "已查未找到",
    detail: reason,
    attempts: [sourceUrl || d.website],
  });
  d.website = "";
  return false;
}
