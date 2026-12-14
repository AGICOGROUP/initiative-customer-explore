import { load } from "cheerio";
import { createHash } from "node:crypto";
import type { z } from "zod";
import type { Candidate } from "./company-queue";
import { companyDiscoveryEvidence, discoverySourceKey, discoveryUrl } from "./company-discovery";
import { normalized } from "./company-identity";
import type { discoverySourceReport } from "./domain";
import { protectResearchText } from "./research-privacy";
import { staticDirectoryRows } from "./static-directory";

type Source = z.infer<typeof discoverySourceReport>;
type Page = Omit<Source, "outcome"> & { root: string; operatingSiteScope?: boolean };
type Document = { kind: "html"; url: string; html: string } |
  { kind: "table"; url: string; rows: string[][]; next: string[]; totalPages: number };
export type DirectoryReader = (url: string, signal: AbortSignal) => Promise<Document>;
type Role = "operator" | "brand" | "group" | "site";
export type DirectoryRow = { page: string; sourceUrl: string; quote: string; roles?: Partial<Record<Role, string>>;
  leadOnly?: boolean };
export type DirectoryState = {
  pending: Page[];
  rows: DirectoryRow[];
  pages: Record<string, { root: string; url: string; status: "read" | "unsupported" | "unavailable" | "restricted"; rows: number; reviewed: number; duplicates?: number; newCompanies?: number; totalPages?: number; reason?: string }>;
  fingerprints?: Record<string, string[]>;
};

const listing = /registr|directory|listing|roster|dataset|catalog|associa|member|certif|licen[cs]|permit|\bmap|table|lista|cadastro|relaci[oó]n|n[oó]mina|verzeichnis|名录|名单|登记|注册|认证|许可|地图|协会|台账/iu;
const marketListing = /directory|listing|roster|dataset|catalog|\bregister\b|index|listagem|lista|cadastro|名录|名单|目录|清册|台账|汇编|行业协会|分类/u;
const singleFiling = /installation permit|operating permi[st]|operati(?:on|ng) licen[cs]|licen[cç]a (?:de )?(?:opera[cç][aã]o|instala[cç][aã]o)|安装许可|运营许可|申请附件|登记卡/u;
const roleHeaders: Record<Role, RegExp> = {
  operator: /legal name|registered name|company name|operator|operating company|corporate name|permit holder|raz[aã]o social|raz[oó]n social|denominaci[oó]n social|empresa operadora|titular|firmenname|exploitant|raison sociale|法人名称|经营主体|运营企业|企业名称/iu,
  brand: /^(?:brand|marca|marque|marke|品牌)$/iu,
  group: /^(?:parent group|parent company|group|grupo|groupe|集团|母公司)$/iu,
  site: /^(?:site(?: name| address)?|facility(?: name| address)?|plant(?: name| address)?|factory|planta|usina|f[aá]brica|[eé]tablissement|werk|厂站|厂址|工厂)$/iu,
};
const privateHeader = /cpf|^rg$|passport|personal|resid[eê]ncia|domicilio particular|出生|身份证|私人|住宅|contact|e-?mail|phone|telefone|tel[eé]fono/iu;
const clean = (value: string) => protectResearchText(value.replace(/\s+/gu, " ").trim()).slice(0, 500);
const pageKey = (url: string) => discoverySourceKey(url).replace(/#page=1$/u, "");

export function publicationGroup(sourceUrl: string) {
  const segments = new URL(sourceUrl).hostname.toLowerCase().split(".");
  const countrySuffix = segments.at(-1)?.length === 2 && /^(?:com|co|net|org|gov|ac|edu)$/u.test(segments.at(-2) ?? "");
  return segments.slice(countrySuffix ? -3 : -2).join(".");
}

export const directoryFingerprint = (row: DirectoryRow) =>
  createHash("sha256").update(normalized(row.quote)).digest("hex");

export function directoryFingerprints(row: DirectoryRow) {
  const operator = normalized(row.roles?.operator ?? "");
  const content = directoryFingerprint(row);
  return operator.length >= 4 ? [content, "operator:" + createHash("sha256").update(operator).digest("hex")] : [content];
}

export function addDirectorySources(state: DirectoryState | undefined, reports: readonly Source[], operatingSiteScope = false): DirectoryState {
  const next: DirectoryState = state ? { ...state, pending: [...state.pending], rows: [...state.rows], pages: { ...state.pages } }
    : { pending: [], rows: [], pages: {} };
  for (const { outcome, ...source } of reports) {
    const sourceUrl = discoveryUrl(source.sourceUrl);
    const key = pageKey(sourceUrl);
    const type = source.sourceType.toLowerCase();
    if (!key || !listing.test(type) || singleFiling.test(type) && !marketListing.test(type)) continue;
    if (outcome === "restricted") {
      if (!next.pages[key]) next.pages[key] = { root: key, url: sourceUrl, status: "restricted", rows: 0, reviewed: 0 };
      next.pending = next.pending.filter(page => pageKey(page.sourceUrl) !== key);
    } else if (!next.pages[key] && !next.pending.some(page => pageKey(page.sourceUrl) === key)) {
      next.pending.push({ ...source, sourceUrl, root: key, ...(operatingSiteScope ? { operatingSiteScope } : {}) });
    }
  }
  return next;
}

export function extractDirectoryPage(document: Document, key: string, operatingSiteScope = false) {
  const rows: DirectoryRow[] = [];
  const links: string[] = [];
  const append = (cells: string[], headers: string[] = []) => {
    const values = cells.map((value, index) => privateHeader.test(headers[index] ?? "") ? "" : clean(value));
    if (values.filter(Boolean).length < 2 && !headers.some(header => roleHeaders.operator.test(header))) return;
    const quote = values.filter(Boolean).join(" | ").slice(0, 1800);
    const roles: DirectoryRow["roles"] = {};
    for (const [role, label] of Object.entries(roleHeaders)) {
      const index = headers.findIndex(header => label.test(header));
      if (index >= 0 && values[index]) roles[role as Role] = values[index];
    }
    rows.push({ page: key, sourceUrl: document.url, quote, roles });
  };
  if (document.kind === "table") {
    let headers: string[] = [];
    for (const cells of document.rows) {
      if (cells.some(value => roleHeaders.operator.test(value)) && cells.length > 1) headers = cells;
      else append(cells, headers.length === cells.length ? headers : []);
    }
    links.push(...document.next);
  } else {
    const $ = load(document.html);
    if (operatingSiteScope) $("script:not([src])").each((_, script) => {
      for (const row of staticDirectoryRows($(script).text())) {
        const { region, group, site } = row;
        rows.push({ page: key, sourceUrl: document.url, quote: [region, group, site].map(clean).join(" | "),
          roles: { group: clean(group), site: clean(site) }, leadOnly: true });
      }
    });
    $("script[type='application/ld+json']").each((_, script) => {
      try {
        const data = JSON.parse($(script).text());
        const roots = Array.isArray(data) ? data : [data, ...(Array.isArray(data?.["@graph"]) ? data["@graph"] : [])];
        for (const root of roots) {
          if (root?.["@type"] !== "ItemList" || !Array.isArray(root.itemListElement)) continue;
          for (const entry of root.itemListElement) {
            const item = entry?.item ?? entry;
            const types = [item?.["@type"]].flat();
            if (!types.some(type => type === "Organization" || type === "LocalBusiness")) continue;
            const fields = [item.legalName ?? item.name, item.address?.addressLocality, item.description];
            if (typeof fields[0] === "string")
              append(fields.map(field => typeof field === "string" ? field : ""), [item.legalName ? "Legal name" : "", "", ""]);
          }
        }
      } catch { /* A malformed metadata block is not a listing. */ }
    });
    $("script, style, template, noscript, [hidden], [aria-hidden=true]").remove();
    // Many national directories put the operator in an expander heading and sites in its panel.
    const addPanel = (heading:string, html:string) => {
      const name=clean(heading); if(!name) return;
      const panel=load(html);
      panel("br,li,p,tr").after("\n");
      for(const line of panel.root().text().split(/\r?\n/)){
        const value=clean(line); if(value && value!==name) append([name,value]);
      }
    };
    $("details").each((_,node)=>{
      const box=$(node).clone(), heading=box.children("summary").first();
      const title=heading.text(); heading.remove(); addPanel(title,box.html()||"");
    });
    $("button[aria-controls],button[data-bs-target],a[aria-controls]").each((_,node)=>{
      const id=($(node).attr("aria-controls")||$(node).attr("data-bs-target")||"").replace(/^#/,"");
      if(!id||!/^[\w:.-]+$/u.test(id))return;
      const panel=$.root().find("[id]").filter((_,el)=>$(el).attr("id")===id).first();
      if(panel.length) addPanel($(node).text(),panel.html()||"");
    });
    $("table").each((_, table) => {
      let headers: string[] = [];
      $(table).find("tr").each((_, row) => {
        if ($(row).closest("table").get(0) !== table) return;
        const cells = $(row).children("td, th").map((_, cell) => $(cell).text().trim()).get();
        if (!cells.length) return;
        if ($(row).children("th").length === cells.length) headers = cells;
        else append(cells, headers.length === cells.length ? headers : []);
      });
    });
    $("[itemtype$='/Organization'], [itemtype$='/LocalBusiness']").each((_, node) => {
      const name = $(node).find("[itemprop=name]").first().text().trim();
      const location = $(node).find("[itemprop=addressLocality]").first().text().trim();
      const activity = $(node).find("[itemprop=description]").first().text().trim();
      if (name && (location || activity)) append([name, location, activity], ["", "", ""]);
    });
    $("a[rel~=next][href], .pagination a[href], nav[aria-label] a[href]").each((_, anchor) => {
      const nav = $(anchor).closest("nav[aria-label]").attr("aria-label");
      if (nav && !/pag/i.test(nav) && !$(anchor).is("a[rel~=next], .pagination a")) return;
      const href = $(anchor).attr("href");
      if (href) links.push(href);
    });
  }
  const base = new URL(document.url);
  const next = [...new Set(links.flatMap(href => {
    try {
      const url = new URL(href, base);
      return url.origin === base.origin && discoveryUrl(url.href) && pageKey(url.href) !== key ? [url.href] : [];
    } catch { return []; }
  }))];
  return { rows: [...new Map(rows.map(row => [row.quote, row])).values()], next };
}

export async function prepareDirectory(state: DirectoryState, read: DirectoryReader, signal: AbortSignal) {
  if (!state.pending.length) return state;
  const availableGroups = new Set(state.rows.map(row => publicationGroup(row.sourceUrl)));
  if (state.rows.length >= 12 && availableGroups.size > 1) return state;
  const origins = new Set<string>();
  const pending = [...state.pending].sort((left, right) =>
    Number(marketListing.test(right.sourceType.toLowerCase())) - Number(marketListing.test(left.sourceType.toLowerCase())),
  ).filter(page => {
    if (state.rows.length >= 12 && availableGroups.has(publicationGroup(page.sourceUrl))) return false;
    const origin = new URL(page.sourceUrl).hostname.replace(/^www\./u, "");
    if (origins.size >= 3 || origins.has(origin)) return false;
    origins.add(origin);
    return true;
  });
  const results = await Promise.all(pending.map(async page => {
    const key = pageKey(page.sourceUrl);
    try {
      const doc = await read(page.sourceUrl, signal);
      return { page, key, doc, ...extractDirectoryPage(doc, key, page.operatingSiteScope), reason: "" };
    } catch (error) {
      const message = String(error);
      return { page, key, doc: undefined, rows: [], next: [], reason:
        /\bHTTP \d{3}\b/u.exec(message)?.[0] ?? (/timeout/i.test(message) ? "读取超时" : "无法读取公开原文") };
    }
  }));
  signal.throwIfAborted();
  const updated: DirectoryState = {
    pending: state.pending.filter(page => !pending.includes(page)), rows: [...state.rows], pages: { ...state.pages },
    fingerprints: { ...state.fingerprints },
  };
  const newRows: DirectoryRow[][] = [];
  for (const result of results) {
    const { page, key, doc, rows, next, reason } = result;
    updated.pages[key] = { root: page.root, url: doc?.url ?? page.sourceUrl,
      status: !doc ? "unavailable" : rows.length ? "read" : "unsupported", rows: rows.length, reviewed: 0,
      totalPages: doc?.kind === "table" ? doc.totalPages : undefined, reason: reason || undefined };
    const canonical = pageKey(doc?.url ?? page.sourceUrl);
    const sameDocument = Object.entries(updated.pages).some(([id, scan]) => id !== key &&
      scan.status === "read" && pageKey(scan.url) === canonical);
    const seen = new Set(updated.fingerprints?.[page.root]);
    const unique = rows.filter(row => {
      if (sameDocument) return false;
      const fingerprint = createHash("sha256").update(row.quote).digest("hex").slice(0, 24);
      if (seen.has(fingerprint)) return false;
      seen.add(fingerprint);
      return true;
    });
    updated.fingerprints![page.root] = [...seen];
    updated.pages[key].duplicates = rows.length - unique.length;
    newRows.push(unique);
    updated.pending.push(...next.filter(url => {
      const id = pageKey(url);
      return id !== canonical && !updated.pages[id] && !updated.pending.some(entry => pageKey(entry.sourceUrl) === id);
    }).map(sourceUrl => ({ ...page, sourceUrl })));
  }
  // Interleave independent publications, so one large table cannot stall all others.
  for (let i = 0; newRows.some(rows => i < rows.length); i++)
    for (const rows of newRows) if (rows[i]) updated.rows.push(rows[i]);
  return updated;
}

export function reviewDirectoryRows(state: DirectoryState, reviewed: readonly DirectoryRow[], newSources: ReadonlyMap<string, Set<string>>) {
  const pages = { ...state.pages };
  for (const row of reviewed) {
    const page = pages[row.page];
    pages[row.page] = { ...page, reviewed: page.reviewed + 1 };
  }
  for (const key of new Set(reviewed.map(row => row.page))) {
    const page = pages[key];
    pages[key] = { ...page, newCompanies: (page.newCompanies ?? 0) +
      (newSources.get(discoverySourceKey(page.url))?.size ?? 0) };
  }
  const completed = new Set(reviewed);
  return { ...state, pages, rows: state.rows.filter(row => !completed.has(row)) };
}

export function bindDirectoryCandidate(candidate: Candidate, rows: readonly DirectoryRow[]): Candidate {
  const evidence = companyDiscoveryEvidence(candidate).filter(item => {
    const quote = normalized(item.quote);
    return quote.length >= 4 && rows.some(row => pageKey(row.sourceUrl) === pageKey(item.sourceUrl) &&
      normalized(row.quote).includes(quote) &&
      [candidate.name, candidate.discoveryRecord?.legalName].some(name => name &&
        normalized(name).length >= 3 && normalized(row.quote).includes(normalized(name))));
  });
  const website = discoveryUrl(candidate.website);
  const lead = candidate.lead;
  return { ...candidate,
    website: website && rows.some(row => row.quote.includes(new URL(website).hostname)) ? website : "",
    lead: lead && evidence.some(item => pageKey(item.sourceUrl) === pageKey(lead.sourceUrl) &&
      normalized(item.quote).includes(normalized(lead.quote))) ? lead : null,
    discoveryRecord: candidate.discoveryRecord && { ...candidate.discoveryRecord, evidence },
  };
}

export function directoryCoverage(state: DirectoryState) {
  const pages = Object.values(state.pages);
  return {
    readPages: pages.filter(page => page.status === "read").length,
    unsupportedPages: pages.filter(page => page.status === "unsupported").length,
    unavailablePages: pages.filter(page => page.status === "unavailable" || page.status === "restricted").length,
    pendingPages: state.pending.length,
    extractedRows: pages.reduce((sum, page) => sum + page.rows, 0),
    reviewedRows: pages.reduce((sum, page) => sum + page.reviewed, 0),
    pendingRows: state.rows.length,
    duplicateRows: pages.reduce((sum, page) => sum + (page.duplicates ?? 0), 0),
    newCompanies: pages.reduce((sum, page) => sum + (page.newCompanies ?? 0), 0),
    sourcesWithDeclaredPages: pages.filter(page => page.totalPages && pageKey(page.url) === page.root)
      .map(page => ({ url: page.url, pages: page.totalPages })),
  };
}

export function attachDirectoryRelationships(candidate: Candidate, rows: readonly DirectoryRow[]): Candidate {
  const record = candidate.discoveryRecord;
  if (!record) return candidate;
  const company = [normalized(candidate.name), normalized(record.legalName)].filter(Boolean);
  const evidence = record.evidence.flatMap(item => {
    const id = pageKey(item.sourceUrl);
    const matching = rows.filter(row => id && (id === row.page || id === pageKey(row.sourceUrl)));
    const quote = normalized(item.quote);
    if (!matching.length) return [item];
    const row = matching.find(row => quote && normalized(row.quote).includes(quote));
    const operator = normalized(row?.roles?.operator ?? "");
    if (operator && !company.includes(operator) &&
        [row?.roles?.brand, row?.roles?.group, row?.roles?.site].some(value => value && company.includes(normalized(value))))
      return [];
    return [row ? { ...item, sourceUrl: row.sourceUrl, basis: row.leadOnly ? "lead" as const : item.basis } :
      { ...item, basis: "lead" as const }];
  });
  const original = companyDiscoveryEvidence({ ...candidate, discoveryRecord: { ...record, evidence } })
    .filter(item => item.basis === "original");
  const relationships = [...(record.relationships ?? []).filter(item => {
    const name = normalized(item.name);
    return name.length > 2 && original.some(entry => pageKey(entry.sourceUrl) === pageKey(item.sourceUrl) &&
      normalized(entry.quote).includes(name) && company.some(entity => normalized(entry.quote).includes(entity)));
  }), ...rows.flatMap(row => {
    const operator = normalized(row.roles?.operator ?? "");
    if (!operator || !company.includes(operator) ||
        !original.some(item => pageKey(item.sourceUrl) === row.page ||
          pageKey(item.sourceUrl) === pageKey(row.sourceUrl))) return [];
    return (["brand", "group", "site"] as const).flatMap(kind => {
      const name = row.roles?.[kind];
      return name ? [{ kind, name, sourceUrl: row.sourceUrl }] : [];
    });
  })];
  return { ...candidate, discoveryRecord: { ...record, evidence, relationships } };
}
