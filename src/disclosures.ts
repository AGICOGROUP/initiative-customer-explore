import type { Disclosure, Dossier, ResearchSubmission } from "./domain";
import { contactNeedsVerification, contactPriority, genericMailbox, legacyPerson } from "./dossier-presentation";
import { protectResearchText } from "./research-privacy";

const words = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const exact = (a: string, b: string) => !!words(b) && (" " + words(a) + " ").includes(" " + words(b) + " ");
const brand = (s: string) => words(s)
  .replace(/\s+(?:ltda|eireli|s a(?: de c v)?|sa(?: de cv)?|inc|llc|limited|private limited|pvt ltd|a s)$/u, "");
const clean = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
const numbers = (s: string) => s.replace(/\D/gu, "");
const email = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/iu;
const phone = /^\+?[\d ().–-]{7,24}$/u;
const privatePurpose = /privac|privad|pessoal|personal|particular|residen|domicili|\bdpo\b|\blgpd\b|\bgdpr\b|encarregado de dados|私人|住宅|住址|隐私|证件/iu;
const businessContext = /comercial|compras?|vendas?|suprimentos|engenharia|opera[cç]|atendimento|obras?|gerente|diretor|director|manager|sales|procurement|purchas|business|plant|office|contact|contato|work (?:tel|phone|email)|商务|销售|采购|业务|厂务|工程|运营/iu;
const plantContext = /sede|f[aá]brica|usina|central|unidade|endere[cç]o comercial|filial|escrit[oó]rio|canteiro|estabelecimento|office|headquarters|plant|location|branch|总部|办公室|办公|厂站|公司地址|分支|项目厂址/iu;
const historical = /former|previous|ex[- ]|antigo|exerceu|hist[oó]ric|曾任|前任|历史/iu;
function publicUrl(raw: string) {
  try {
    const u = new URL(raw);
    if (["http:", "https:"].includes(u.protocol) && !u.username && !u.password &&
        /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/iu.test(u.hostname) &&
        !/^\d|\.(?:local|localhost|internal|lan|invalid)$/iu.test(u.hostname)) return u;
  } catch {}
}

type Page = { text: string; title?: string; url?: string };
export type DisclosureCheck = { field: Disclosure["field"]; url: string; reason: string };
export const disclosureSourceKey = (value: string) => {
  const url = publicUrl(value);
  if (!url) return "";
  if (!/^#page=\d+$/iu.test(url.hash)) url.hash = "";
  return url.href;
};
export const matchingPublicPage = (pages: ReadonlyMap<string, Page>, url: string) =>
  pages.get(url) ?? pages.get(disclosureSourceKey(url));
export const matchesExcerpt = (page: Page, quote: string) =>
  [page.text, page.title ?? ""].some(text => clean(text).includes(clean(quote)) || exact(text, quote));
// This directory separates the self-reported legal name and commercial card.
// Only the explicitly named commercial mobile in that card is attributable.
function companyDirectoryMobile(page: Page | undefined, source: URL, subject: string, name: string, value: string) {
  if (!page || !["pdfmaranhao.com.br", "www.pdfmaranhao.com.br"].includes(source.hostname) ||
      words(page.title?.split(" - ")[0] ?? "") !== words(subject) ||
      !/preenchidas pela pr[oó]pria empresa/iu.test(page.text) || !phone.test(value)) return "";
  const section = /Contato Comercial\s+Atendimento comercial ([^\n]+?)(?=\s+(?:E-mail|Telefone|Celular) comercial)(?:(?!Localizaç[aã]o\b|Atendimento comercial)[\s\S]){0,350}?Celular comercial\s+(?:WhatsApp\s+)?(\(?\d{2}\)?\s*\d{4,5}-\d{4})/iu.exec(page.text);
  return section && sameName(section[1], name) && sameChannel(section[2], value) ? section[0] : "";
}
export const sameChannel = (a: string, b: string) => phone.test(a) && phone.test(b)
  ? numbers(a) === numbers(b) : clean(a) === clean(b);
export const sameName = (a: string, b: string) => words(a) === words(b);
const periodHistorical = (date: string) => !!date && Number(date.slice(0, 4)) < new Date().getUTCFullYear() - 2;
const emailFromQuote = (quote: string, value: string) => [...quote
  .replace(/\s*[@＠]\s*/gu, "@")
  .matchAll(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu)].some(m => sameChannel(m[0], value));
const olderDatedRole = (date: string) =>
  !!date && /^\d{4}-\d{2}-\d{2}$/u.test(date) && Date.now() - Date.parse(date) > 366 * 86_400_000;
export function admitDisclosures(d: Dossier, proposals: readonly Disclosure[],
  pages: ReadonlyMap<string, Page>, rejected?: (check: DisclosureCheck) => void) {
  const accepted = new Map<string, Disclosure>();
  const entities = [d.name, ...d.aliases].map(words).filter((name) => name.length >= 4);
  const stableName = words(d.name);
  const conflicted = d.gaps.some(gap => gap.status === "信息冲突" && gap.category === "主体与地点");
  const channels = [...proposals.filter((p) => ["workPhone", "workEmail", "office"].includes(p.field))
    .map(p => ({ name: p.name, channel: p.value, kind: p.field === "office" ? "department" : "person" })), ...d.contacts];
  for (const item of [...proposals].sort((a, b) => Number(b.field === "brandWebsite") - Number(a.field === "brandWebsite"))) {
    const source = publicUrl(item.sourceUrl);
    const quote = item.quote.trim();
    const value = item.value.trim();
    const context = [quote, item.purpose, item.name, value, item.subject, item.sourceUrl].join("\n");
    const reject = (reason: string) => rejected?.({ field: item.field, url: source?.href || "", reason });
    const siteField = item.field === "website" || item.field === "brandWebsite";
    if (!item.originalRead || !source || quote.length < 16 || quote.length > 1800 || !value ||
        !item.subject.trim() || (!siteField && privatePurpose.test(context)) || protectResearchText(context) !== context ||
        /\[(?:dado pessoal|endere[cç]o pessoal|contato pessoal) removido\]/iu.test(context) ||
        (item.date && !/^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/u.test(item.date))) {
      reject("出处、摘录格式或隐私限制"); continue;
    }
    const page = matchingPublicPage(pages, item.sourceUrl);
    if (page && !matchesExcerpt(page, quote)) { reject("原文可读但摘录未对齐"); continue; }
    const directoryMobile = item.field === "workPhone" &&
      Boolean(companyDirectoryMobile(page, source, item.subject, item.name, value));
    const namedSubject = words(item.subject);
    const brandScope = item.field === "brandWebsite" ||
      (["office", "business", "size"].includes(item.field) && [...accepted.values()].some(
        declared => declared.field === "brandWebsite" && words(declared.subject) === namedSubject &&
          publicUrl(declared.value)?.hostname.replace(/^www\./u, "") === source.hostname.replace(/^www\./u, "")));
    const ownPage = !!d.website && !!page?.title && exact(page.title, item.subject) &&
      publicUrl(d.website)?.hostname.replace(/^www\./u, "") === source.hostname.replace(/^www\./u, "");
    if ((conflicted && !brandScope) ||
        !(brandScope ? entities.some(entity => brand(entity) === namedSubject) : entities.includes(namedSubject)) ||
        !(exact(quote, item.subject) || (!siteField && ownPage) || directoryMobile)) {
      reject("源内主体或法人归属不足"); continue;
    }
    if (item.field === "website" || item.field === "brandWebsite") {
      const target = publicUrl(value);
      if (!target) { reject("无有效官网地址"); continue; }
      const host = target.hostname.replace(/^www\./u, "");
      if (brandScope) {
        if (host !== source.hostname.replace(/^www\./u, "") ||
            !/concret|hormig|beton|cimentos?|cement|precast|混凝土|搅拌站/iu.test(quote) && !businessContext.test(quote)) {
          reject("品牌与目标域名或业务未对应"); continue;
        }
      } else if (!exact(quote, host) && !(namedSubject === stableName &&
        host === source.hostname.replace(/^www\./u, "") && /cnpj|copyright|legal notice|impressum|raz[aã]o social|统一社会信用代码/iu.test(quote))) {
        reject("未明确说明目标法人与域名关系"); continue;
      }
    } else if (item.field === "workPhone" || item.field === "workEmail" || item.field === "office") {
      const isPhone = phone.test(value);
      const key = isPhone ? numbers(value) : clean(value);
      const literalChannel = (s: string) => isPhone
        ? [numbers(s), ...[...s.matchAll(/\+?\d[\d ().–-]{5,26}\d/gu)].map(m => numbers(m[0]))].some(c => c === key)
        : emailFromQuote(s, value);
      if ((!isPhone && !email.test(value)) || !literalChannel(quote) || !businessContext.test(quote)) {
        reject("渠道值或工作用途未在摘录中明确"); continue;
      }
      if (item.field !== "office" && (!item.name.trim() || !exact(quote, item.name) ||
          genericMailbox.test(value) || historical.test(quote) ||
          /privacidade|recrutamento|recursos humanos|den[uú]ncia|ouvidoria|prote[cç][aã]o de dados|telefone geral|telefonista|recep[cç][aã]o|switchboard|shared (?:phone|line)|总机|共用/iu.test(quote) ||
          contactPriority({ name: item.name, role: item.purpose, kind: "person", channel: value }) === 3 ||
          channels.some(c => (c.kind !== "person" || words(c.name) !== words(item.name)) &&
            (isPhone ? numbers(c.channel) : clean(c.channel)) === key) ||
          (item.field === "workPhone") !== isPhone)) {
        reject("姓名、工作用途、历史或共用渠道冲突"); continue;
      }
    } else if (item.field === "role" && (!item.name || !exact(quote, item.name) || !exact(quote, value) ||
      !businessContext.test(value) || historical.test(quote) || periodHistorical(item.date) || olderDatedRole(item.date))) {
      reject("职位未绑定同一人、用途不明或任职证据过旧"); continue;
    } else if (!exact(quote, value) || (item.field === "address" && !plantContext.test(quote))) {
      reject("值或营业地址用途未能在原文中对应"); continue;
    }
    const key = [item.field, words(item.name), clean(value)].join("|");
    const previous = accepted.get(key);
    if (!previous || (page && !pages.has(previous.sourceUrl))) accepted.set(key, { ...item, value,
      scope: brandScope ? "brand" : undefined });
  }
  d.disclosures = [...accepted.values()];
  return d;
}

export function receiptDisclosures(d: Dossier, receipt: ResearchSubmission,
  pages: ReadonlyMap<string, Page>, rejected?: (check: DisclosureCheck) => void): Disclosure[] {
  const reads = new Set((receipt.sourceReads ?? []).filter(r => r.outcome === "read" &&
    !/search snippet|摘要|snippet|trecho do resultado/iu.test(r.detail)).map(r => disclosureSourceKey(r.url)));
  const originals = [
    ...receipt.facts.filter(f => f.kind === "fact").map(f =>
      ({ sourceUrl: f.sourceUrl, quote: f.quote, date: f.eventDate })),
    ...receipt.people.map(p => ({ sourceUrl: p.sourceUrl, quote: p.quote, date: "" })),
  ];
  const derived: Disclosure[] = [];
  const subjects = [...new Set([d.name, ...d.aliases, ...receipt.aliases])];
  const wasRead = (url: string, quote: string) => {
    const page = matchingPublicPage(pages, url);
    return page ? matchesExcerpt(page, quote) : reads.has(disclosureSourceKey(url));
  };
  const receiptSite = { url: receipt.website, ...receipt.websiteEvidence };
  const siteFacts = receipt.facts.filter(f => f.kind === "fact" && f.category === "主体与地点" &&
    /\b(?:website oficial|site oficial|official website|sitio oficial|site institucional)\b|官网/iu.test(f.quote))
    .flatMap(f => (f.quote.match(/https?:\/\/[^\s<>，；]+/giu) ?? []).map(url =>
      ({ url: url.replace(/[),.;]+$/u, ""), sourceUrl: f.sourceUrl, quote: f.quote })));
  for (const site of [...(receipt.websiteReceipts ?? []), receiptSite, ...siteFacts]) {
    if (!site.url || !site.sourceUrl || !site.quote) continue;
    const full = subjects.find(name => exact(site.quote, name));
    const brandSubject = subjects.map(brand).find(name => name.length >= 4 && exact(site.quote, name));
    const target = publicUrl(site.url), source = publicUrl(site.sourceUrl);
    const selfPage = target && source && target.hostname.replace(/^www\./u, "") === source.hostname.replace(/^www\./u, "");
    const legal = full && (exact(site.quote, target?.hostname.replace(/^www\./u, "") || "") ||
      selfPage && /cnpj|copyright|legal notice|impressum|raz[aã]o social|统一社会信用代码/iu.test(site.quote));
    const field = legal ? "website" : "brandWebsite";
    if ((legal || selfPage && brandSubject) && wasRead(site.sourceUrl, site.quote)) {
      derived.push({ field, value: site.url, subject: legal ? full! : brandSubject!, sourceUrl: site.sourceUrl,
        quote: site.quote, date: "", name: "", purpose: "", originalRead: true });
    } else if (!d.website && !receipt.disclosures?.some(x => ["website", "brandWebsite"].includes(x.field) && x.value === site.url)) {
      rejected?.({ field, url: disclosureSourceKey(site.sourceUrl),
        reason: !matchingPublicPage(pages, site.sourceUrl) && !reads.has(disclosureSourceKey(site.sourceUrl))
          ? "未取得可追溯正文，且回执未标实际读到" : "官网摘录与法人或品牌关系不足" });
    }
  }
  const recover = (field: Disclosure["field"], value: string, sourceUrl: string, name = "", purpose = "", ownQuote = "") => {
    if (!value.trim() || !disclosureSourceKey(sourceUrl)) return;
    if (field === "workPhone") {
      const source = publicUrl(sourceUrl)!;
      for (const subject of [d.name, ...d.aliases]) {
        const quote = companyDirectoryMobile(matchingPublicPage(pages, sourceUrl), source, subject, name, value);
        if (!quote) continue;
        derived.push({field, value, name, purpose: "企业自行披露的商务手机；当前任职和有效性待核",
          sourceUrl, quote, date: "", subject, originalRead: true});
        return;
      }
    }
    const onSource = [...(ownQuote ? [{sourceUrl, quote: ownQuote, date: ""}] : []), ...originals.filter(q =>
      disclosureSourceKey(q.sourceUrl) === disclosureSourceKey(sourceUrl))];
    const includesValue = (quote: string) => phone.test(value) ? [...quote.matchAll(/\+?\d[\d ().–-]{5,26}\d/gu)]
      .some(m => sameChannel(m[0], value)) : email.test(value) ? emailFromQuote(quote, value) : exact(quote, value);
    const supplied = receipt.disclosures?.some(item => item.field === field &&
      sameName(item.name, name) && sameChannel(item.value, value));
    const snippet = onSource.find(q => includesValue(q.quote) && (!name || exact(q.quote, name)) &&
      subjects.some(entity => exact(q.quote, entity)) && wasRead(sourceUrl, q.quote));
    if (snippet && !supplied) {
      derived.push({ field, value, name, purpose, sourceUrl, quote: snippet.quote, date: snippet.date,
        subject: subjects.find(entity => exact(snippet.quote, entity))!, originalRead: true });
    } else if (!snippet && !supplied) {
      rejected?.({ field, url: disclosureSourceKey(sourceUrl),
        reason: !matchingPublicPage(pages, sourceUrl) && !reads.has(disclosureSourceKey(sourceUrl))
          ? "未取得可追溯正文，且回执未标实际读到" : "同源摘录未同时定位值、人员或主体" });
    }
  };
  for (const p of receipt.people) {
    if (!d.people?.some(person => sameName(person.name, p.name)))
      recover("person", p.name, p.sourceUrl, "", "", p.quote);
    if (!d.people?.some(person => sameName(person.name, p.name) && person.role) && p.role &&
      !receipt.facts.some(f => f.category === "联系渠道" && disclosureSourceKey(f.sourceUrl) === disclosureSourceKey(p.sourceUrl) &&
        exact(f.quote, p.name) && (historical.test(f.quote + " " + f.claim) || periodHistorical(f.eventDate) ||
          olderDatedRole(f.eventDate))))
      recover("role", p.role, p.sourceUrl, p.name, "", p.quote);
  }
  for (const c of receipt.contacts) {
    const values = c.channel.split(/\s+(?:\/|\||;)\s+|[;\n]/u).map(v => v.trim());
    for (const value of values) {
      if (d.contacts.some(v => !contactNeedsVerification(v) && sameChannel(v.channel, value) &&
        (c.kind !== "person" || sameName(v.name, c.name)))) continue;
      if (email.test(value) || phone.test(value))
        recover(c.kind === "person" ? email.test(value) ? "workEmail" : "workPhone" : "office",
          value, c.sourceUrl, c.kind === "person" ? c.name : "", c.kind === "person" ? "" : c.role);
    }
  }
  const knownPeople = [...receipt.people, ...receipt.facts.flatMap(legacyPerson)];
  for (const fact of receipt.facts.filter(f => f.kind === "fact" && f.category === "联系渠道")) {
    const named = [...new Set(knownPeople.map(p => p.name))].filter(name => exact(fact.quote, name));
    if (named.length !== 1 || !wasRead(fact.sourceUrl, fact.quote)) continue;
    const [name] = named;
    for (const [field, expression] of [
      ["workEmail", /[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu],
      ["workPhone", /\+?\d[\d ().–-]{5,26}\d/gu],
    ] as const) {
      const values = [...fact.quote.matchAll(expression)].map(match => match[0]);
      if (values.length !== 1 || !businessContext.test(fact.quote) ||
          field === "workPhone" && !/telefone|\btel\b|f[oô]ne|whatsapp|mobile|phone|电话/iu.test(fact.quote)) continue;
      const [value] = values;
      if (!d.contacts.some(c => sameName(c.name, name) && sameChannel(c.channel, value) && !contactNeedsVerification(c)))
        recover(field, value, fact.sourceUrl, name);
    }
  }
  for (const a of receipt.addresses)
    if (!d.addresses.some(v => sameName(a.address, v.address)))
      recover("address", a.address, a.sourceUrl, "", a.type);
  return derived;
}

export function disclosureLabel(item: Disclosure) {
  return ["来源已披露", item.field === "brandWebsite" ? "品牌官网・法人归属待确认" : "",
    item.scope === "brand" && item.field !== "brandWebsite" ? "品牌渠道・法人归属待确认" : "",
    item.purpose, item.date ? "来源日期 " + item.date : ""].filter(Boolean).join(" · ");
}

export function disclosedDossier(d: Dossier): Dossier {
  const site = d.disclosures?.find(item => item.field === "website") ??
    d.disclosures?.find(item => item.field === "brandWebsite");
  const addresses = [...(d.addresses ?? [])];
  const contacts = [...(d.contacts ?? [])];
  const people = [...(d.people ?? [])];
  const verifiedPeople = new Set(people.filter(p => p.role).map(p => words(p.name)));
  for (const item of d.disclosures ?? []) {
    if (item.field === "address" && !addresses.some(a => words(a.address) === words(item.value)))
      addresses.push({ address: item.value, type: disclosureLabel(item), sourceUrl: item.sourceUrl });
    if (item.field === "person" && !people.some(p => words(p.name) === words(item.value)))
      people.push({ name: item.value, role: "", quote: item.quote, sourceUrl: item.sourceUrl });
    if (item.field === "role" && !verifiedPeople.has(words(item.name))) {
      verifiedPeople.add(words(item.name));
      people.push({ name: item.name, role: item.value, quote: item.quote, sourceUrl: item.sourceUrl });
    }
    if (["office", "workPhone", "workEmail"].includes(item.field)) {
      const kind = item.field === "office" ? "department" : "person";
      const i = contacts.findIndex(c => (c.kind === "person") === (kind === "person") &&
        (kind !== "person" || sameName(c.name, item.name)) && sameChannel(c.channel, item.value));
      const contact = { name: item.name, channel: item.value, role: "", kind,
        status: "来源已披露；未试通", sourceUrl: item.sourceUrl } as const;
      if (i < 0) contacts.push(contact);
      else if (contactNeedsVerification(contacts[i])) contacts[i] = contact;
    }
  }
  return { ...d, website: d.website || site?.value || "", addresses, contacts, people,
    websiteEvidence: d.website ? d.websiteEvidence : site && { sourceUrl: site.sourceUrl, quote: site.quote },
    business: d.facts?.some(f => f.kind === "fact" && f.category === "业务与设备场景") ? d.business :
      d.disclosures?.find(item => item.field === "business")?.value || d.business,
    size: d.facts?.some(f => f.kind === "fact" && f.category === "体量与设施") ? d.size :
      d.disclosures?.find(item => item.field === "size")?.value || d.size,
  };
}
