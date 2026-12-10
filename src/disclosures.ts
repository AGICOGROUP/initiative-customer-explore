import type { Disclosure, Dossier, ResearchSubmission } from "./domain";
import { contactNeedsVerification, contactPriority, genericMailbox, legacyPerson } from "./dossier-presentation";
import { protectResearchText } from "./research-privacy";
import rules from "./presentation-rules.json";
import { receiptProof, receiptProofKey } from "./profile-receipts";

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
const businessContext = /commerci[ae]|comercial|compras?|vendas?|suprimentos|engenharia|opera[cç]|atendimento|obras?|gerente|diretor|director|directeu[rs]|responsable|achats?|exploitation|manager|sales|procurement|purchas|business|plant|office|contact|contato|work (?:tel|phone|email)|商务|销售|采购|业务|厂务|工程|运营/iu;
const publicOfficeContext = /\b(?:standard|t[ée]l[ée]phone|tel[ée]fono|phone|telefone|courriel|e[- ]?mail|correo electr[oó]nico)\s*[:：]|\b(?:switchboard|standard t[ée]l[ée]phonique|central telef[oô]nica)\b|(?:企业|公司|商务)(?:电话|邮箱)|总机|الهاتف\s*[:：]/iu;
const faxLabel = /\b(?:fax|t[ée]l[ée]copie|telefax)\s*[:：]|传真\s*[:：]/iu;
const recruitmentContext = /envoyez[-\s]*(?:nous\s+)?votre\s+cv|postuler|candidatures?|recrutement|envi[ae]\w*\s+(?:seu\s+)?curr[ií]culo|submit (?:your )?(?:resume|cv)|招聘|简历投递/iu;
export const profileDisclosureLabels = {
  registration: "工商与登记",
  ownership: "股权与法律事件",
  finance: "财务披露",
  relatedOffice: "关联机构公开渠道",
  profileFact: "其他公开来源事实",
  size: "厂站与规模",
  business: "主营业务",
} as const;
const profileClassifiers = {
  registration: /\b(?:company registration|registered capital|legal form|business status|forme juridique|sarl|soci[eé]t[eé] anonyme|soci[eé]t[eé] [àa] responsabilit[eé] limit[eé]e|statut juridique|incorporat\w+|trade register|registre du commerce|immatricul\w+|capital social|cr[eé][eé]e? en|corporate tax|tax identifi\w+|cnpj|nif|ice|rc|identifiant fiscal|registro mercantil|constitu[ií]da)\b|注册|成立|法定登记|资本|税号|工商|在业|存续|法律形式|السجل التجاري|رأس المال|تأسيس/iu,
  ownership: /\b(?:sharehold\w+|shares|subsidiar\w+|share capital|ownership|acqui\w+|joint venture|actionnariat|actionnaires?|d[ée]tient|d[ée]tenu(?:e)? par|pourcentage de d[ée]tention|filiale|rachat|participa\w+|acionista\w*|a[cç][oõ]es|adquiri\w+)\b|\bholds?\s+\d{1,3}(?:[.,]\d+)?\s*%|\d+(?:[.,]\d+)?\s*% du capital|股东|股权|持股|收购|合资|控股|أسهم|مساهم|استحواذ/iu,
  finance: /\b(?:revenue|turnover|net sales|profits?|losses|ebitda|net income|chiffre d’affaires|chiffre d.affaires|b[eé]n[eé]fice|r[eé]sultat net|rec[eí]ita|faturamento|lucro|ingresos)\b|营收|营业收入|利润|亏损|财务|رقم المعاملات|الإيرادات|الأرباح/iu,
};
function businessFactField(quote: string) {
  if (profileClassifiers.ownership.test(quote)) return "ownership";
  if (profileClassifiers.finance.test(quote)) return "finance";
  if (profileClassifiers.registration.test(quote)) return "registration";
}
const completedOperation = new RegExp(rules.actualProduction, "iu");
const development = /\b(?:second|new|proposed|planned|nouvelle?|novo|nova)\b.{0,85}\b(?:plant|factory|facility|works|usine|f[aá]brica|unidade)\b[\s\S]{0,250}\b(?:foundation|construction|permitting|commissioning|licen[cç]|mise en service)\w*/iu;
const plantContext = /sede|f[aá]brica|usina|central|unidade|endere[cç]o comercial|filial|escrit[oó]rio|canteiro|estabelecimento|si[eè]ge social|usine|centre de broyage|site industriel|adresse|commune|route nationale|office|headquarters|plant|location|branch|总部|办公室|办公|厂站|公司地址|分支|项目厂址/iu;
const physicalAddress = /\b(?:route|rue|street|road|estrada|rua|avenue|avenida|port|km)\b|^\s*\d{1,6}\s*,?\s+\p{L}/iu;
const typedBusinessAddress = /总部|办公|营业|生产|厂(?:站|址|区)|认证(?:范围|地点|所列|地址)|商业地址|注册(?:地|址)|si[eè]ge|plant|office|registered|certifi/iu;
const registeredOfficeLabel = /^(?:registered office address|adresse du si[eè]ge social|注册地址)\s*[:：]?$/iu;
const registeredOfficePurpose = /注册地址|注册地|registered (?:office|address)|si[eè]ge social/iu;
const roadReferences = (value: string) => [...value.matchAll(/\b(?:r\.?[pn]\.?|d|a)\s*-?\d{2,5}\b/giu)].map(match => words(match[0]).replace(/\s/gu, ""));
const historical = /former|previous|ex[- ]|antigo|exerceu|hist[oó]ric|曾任|前任|历史/iu;
const legalWebsiteContext = /cnpj|copyright|legal notice|impressum|raz[aã]o social|raison sociale|d[ée]nomination sociale|mentions l[ée]gales|registre du commerce|\b(?:r\.?\s*c\.?|ice)\s*[:n°º]*\s*\d{4,}|统一社会信用代码/iu;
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
const dateForm = /^\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/u;
const linkedDocumentSection = /\b(?:company profile|financial (?:statement|results)|operating (?:results|data)|rapport de gestion|chiffres cl[ée]s|donn[ée]es (?:financi[eè]res|techniques)|fiche (?:entreprise|technique)|r[eé]sultats|exercice|site industriel|entidade|relat[oó]rio|resultados|ficha)\b|经营数据|财务报告|工厂资料|公司概况/iu;
const identityConflict = /同名异主体|近名非目标|误认(?:其他|另一)|两个(?:不同)?(?:法人|主体)|不同(?:法人|运营主体)|(?:主体|法人|运营商)(?:身份|归属)?(?:冲突|不一致|无法对应)|(?:注册号|登记号|统一识别号|税号)(?:冲突|不一致)|different (?:legal entit|compan)|identity conflict|another (?:company|registrant)|homonym/iu;
const conflictingRecord = /\b(?:s a r l|s a s|s a|sarl|gmbh|ltda|ltd|llc|inc|corp)\b/giu;
const namedRecord = /(?:^|[\n|;])\s*(?:legal name|company name|raison sociale|d[ée]nomination sociale|nombre legal|nome empresarial|企业名称|单位名称)\s*[:：]\s*([^|;\n]{3,90})/giu;


/**
 * Quote and issuer anchors must share a recoverable local publication record.
 * A number in a neighboring row cannot borrow a different issuer's heading.
 */
export function sourceRecordSupports(
  page: Page | undefined, sourceUrl: string, subject: string, quote: string,
  issuerQuote: string, contextQuote: string, recordKey = "", confirmedReceipt = false,
) {
  if (!quote.trim() || !issuerQuote.trim() || !exact(issuerQuote, subject)) return false;
  if (recordKey && (!/^[\p{L}\p{N}./-]{5,40}$/u.test(recordKey) || !/\d/u.test(recordKey) || /^\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?$/u.test(recordKey))) return false;
  const namedAnother = (text: string) => [...text.matchAll(namedRecord)].some(m => !exact(m[1], subject));
  const legalSubject = words(subject).replace(/\s+(?:s a r l|s a s|s a|sarl|gmbh|ltda|ltd|llc|inc|corp)$/iu, "");
  const otherLegal = (text: string) => {
    const normalized = words(text);
    return [...normalized.matchAll(conflictingRecord)].some(match => {
      const localName = normalized.slice(0, match.index).trimEnd();
      return localName !== legalSubject && !localName.endsWith(" " + legalSubject);
    });
  };
  if (namedAnother(quote) || otherLegal(quote) || namedAnother(issuerQuote)) return false;
  const requestedPage = /#page=(\d+)$/iu.exec(sourceUrl)?.[1];
  const returnedPage = /#page=(\d+)$/iu.exec(page?.url ?? "")?.[1];
  if (requestedPage && returnedPage && requestedPage !== returnedPage) return false;
  const boundRecord = recordKey && exact(issuerQuote, recordKey) && exact(quote, recordKey);
  if (page) {
    if (![issuerQuote, quote, contextQuote].filter(Boolean).every(excerpt => matchesExcerpt(page, excerpt))) return false;
    if (boundRecord) return true;
  }
  if (!page && confirmedReceipt && boundRecord) return true;
  if (contextQuote && exact(contextQuote, issuerQuote) && exact(contextQuote, quote))
    return !namedAnother(contextQuote) && !otherLegal(contextQuote);
  if (!page) return false;
  if (!requestedPage && !contextQuote) return false;
  const body = words(page.text);
  const competingHeaders = [...page.text.matchAll(namedRecord)].filter(match => !exact(match[1], subject));
  const entity = words(issuerQuote), value = words(quote), header = words(contextQuote);
  let issuer = body.indexOf(entity);
  for (let attempt = 0; issuer >= 0 && attempt < 12; attempt++, issuer = body.indexOf(entity, issuer + entity.length)) {
    const start = Math.max(0, issuer - 300);
    const end = issuer + entity.length + 1100;
    const span = body.slice(start, end);
    const valueIndex = span.indexOf(value);
    if (valueIndex < 0 || header && !span.includes(header)) continue;
    const issuerIndex = issuer - start;
    const excerpt = span.slice(Math.min(issuerIndex, valueIndex),
      Math.max(issuerIndex + entity.length, valueIndex + value.length));
    if (!otherLegal(excerpt) && !competingHeaders.some(match => exact(excerpt, match[0]))) return true;
  }
  return false;
}
function reportedGrowth(item: Disclosure, quote: string, heading: string) {
  if (item.field !== "finance" || !item.comparison) return;
  const { period, priorPeriod, amount, priorAmount, unit, metric } = item.comparison;
  if (!/^\d{4}$/u.test(period) || Number(period) - Number(priorPeriod) !== 1 || !/^\d{4}$/u.test(priorPeriod) ||
      !unit.trim() || !metric.trim() || amount === priorAmount ||
      ![period, priorPeriod, unit, metric].every(value => exact(heading, value)) ||
      ![amount, priorAmount].every(value => exact(quote, value))) return;
  const columns = words(heading);
  const row = words(quote);
  const at = (text: string, query: string) => (" " + text + " ").indexOf(" " + words(query) + " ");
  if (Math.sign(at(columns, period) - at(columns, priorPeriod)) !== Math.sign(at(row, amount) - at(row, priorAmount))) return;

  const numeric = (value: string) => {
    const text = value.replace(/[\s\u00a0\u202f]/gu, "");
    if (!/^[+-]?\d+(?:[.,]\d+)*$/u.test(text)) return null;
    const separator = text.lastIndexOf(",") > text.lastIndexOf(".") ? "," : ".";
    const parts = text.split(separator);
    const priorParts = parts.slice(0, -1);
    const last = parts.at(-1)!;
    if (parts.length === 1) return { amount: Number(text), format: "whole" };
    const both = text.includes(",") && text.includes(".");
    if (!both && last.length === 3) {
      if (parts.slice(1).some(piece => piece.length !== 3)) return null;
      return { amount: Number(parts.join("")), format: parts.length > 2 ? "whole" : "ambiguous:" + separator };
    }
    if (!both && parts.length !== 2) return null;
    return { amount: Number(priorParts.join("").replace(/[.,]/gu, "") + "." + last), format: "decimal:" + separator };
  };
  const newer = numeric(amount), older = numeric(priorAmount);
  if (!newer || !older || older.amount <= 0 ||
      (newer.format.startsWith("ambiguous:") || older.format.startsWith("ambiguous:")) && newer.format !== older.format) return;
  const growth = (newer.amount / older.amount - 1) * 100;
  if (!Number.isFinite(growth)) return;
  return `${metric} ${period} 较 ${priorPeriod} ${growth >= 0 ? "+" : ""}${growth.toFixed(1)}%（据报告数值计算，单位：${unit}）`;
}
function conflictingDisclosedValue(page: Page, item: Disclosure, quote: string) {
  if (!["registration", "ownership", "finance", "size"].includes(item.field) ||
      !/\d/u.test(item.value) || !exact(page.text, item.subject) || exact(page.text, item.value)) return false;
  const beforeValue = words(quote).split(words(item.value))[0]?.trim();
  const heading = beforeValue?.split(" ").slice(-4).join(" ") ?? "";
  if (heading.length < 8 || heading.split(" ").length < 2) return false;
  const excerpt = words(page.text);
  const start = excerpt.indexOf(heading);
  return start >= 0 && /^\s*\d/u.test(excerpt.slice(start + heading.length));
}
const olderDatedRole = (date: string) =>
  !!date && /^\d{4}-\d{2}-\d{2}$/u.test(date) && Date.now() - Date.parse(date) > 366 * 86_400_000;
export function admitDisclosures(d: Dossier, proposals: readonly Disclosure[],
  pages: ReadonlyMap<string, Page>, rejected?: (check: DisclosureCheck) => void, anchoredShortName = "",
  confirmedReceipts: ReadonlySet<string> = new Set()) {
  const accepted = new Map<string, Disclosure>();
  const entities = [d.name, ...d.aliases].map(words).filter((name) => name.length >= 4 || name === anchoredShortName);
  const stableName = words(d.name);
  const conflicts = d.gaps.filter(gap => gap.status === "信息冲突" && gap.category === "主体与地点");
  const addressOnly = (detail: string) =>
    (/道路编号|门牌|邮编|街道号码|street number|road number|num[ée]ro de (?:route|voie)/iu.test(detail) ||
      new Set(roadReferences(detail)).size > 1) &&
    !/(?:法人|公司|运营主体|登记号|legal (?:entity|name)|registre du commerce).{0,16}(?:不一致|冲突|待核|conflict|different)/iu.test(detail);
  // Inconsistent reported values, periods or document versions do not themselves identify another company.
  const recordDifference = /日期|年份|时点|资本|份额|持股|股权|股东|金额|地址|门牌|道路|公报|拼写|注册号|登记号|同名登记|分支登记|财务|口径|异文|date|period|capital|ownership|sharehold|address|registration number|registre du commerce|montant|pourcentage/iu;
  const conflicted = conflicts.some(gap => identityConflict.test(gap.detail) ||
    !addressOnly(gap.detail) && !recordDifference.test(gap.detail));
  const registrationConflict = /注册号|登记号|税号|资本|成立|登记日|registration|tax id|capital|incorporat|registre du commerce|immatricul/iu;
  const ownershipConflict = /股权|股份|股东|份额|持股|ownership|stake|sharehold|actionnaires?|participation/iu;
  const addressConflict = /地址|门牌|道路|address|adresse|num[ée]ro de (?:la )?route/iu;
  const uncertainRegistration = conflicts.filter(gap =>
    /同名(?:登记|条目)|分支登记|alternate (?:registry|registration)|alternate company record/iu.test(gap.detail));
  const channels = [...proposals.filter((p) => ["workPhone", "workEmail", "office"].includes(p.field))
    .map(p => ({ name: p.name, channel: p.value, kind: p.field === "office" ? "department" : "person" })), ...d.contacts];
  const scoped = proposals.map(item => item.field === "website" &&
    /集团(?:网站|官网|域名)|共用域名|共享(?:网站|域名)|site du groupe|shared (?:website|domain)/iu.test(item.purpose)
    ? { ...item, field: "brandWebsite" as const } : item);
  const priority = (field: Disclosure["field"]) => field === "brandWebsite" ? 2 : field === "ownership" ? 1 : 0;
  for (const item of scoped.sort((a, b) => priority(b.field) - priority(a.field))) {
    const source = publicUrl(item.sourceUrl);
    const quote = item.quote.trim();
    const value = item.value.trim();
    const header = item.contextQuote?.trim() ?? "";
    const issuer = item.entityQuote?.trim() ?? "";
    const recordKey = item.recordKey?.trim() ?? "";
    const supplementalContext = ["registration", "ownership", "finance", "profileFact", "size", "business",
      "activity", "project", "address", "office"].includes(item.field);
    const context = [quote, header, issuer, recordKey, item.purpose, item.name, value, item.subject, item.sourceUrl].join("\n");
    const reject = (reason: string) => rejected?.({ field: item.field, url: source?.href || "", reason });
    const siteField = item.field === "website" || item.field === "brandWebsite";
    if (!item.originalRead || !source || quote.length > 1800 || !value ||
        (quote.length < 16 && (!issuer || quote.length < 4 || issuer.length + header.length + quote.length < 24)) ||
        !item.subject.trim() || (!siteField && privatePurpose.test(context)) || protectResearchText(context) !== context ||
        /\[(?:dado pessoal|endere[cç]o pessoal|contato pessoal) removido\]/iu.test(context) ||
        (item.date && !dateForm.test(item.date)) || (item.eventDate && !dateForm.test(item.eventDate)) ||
        header.length > 1500 || issuer.length > 850 || ((header || issuer || recordKey) && !supplementalContext) ||
        (recordKey && !issuer)) {
      reject("出处、摘录格式或隐私限制"); continue;
    }
    const reopened = matchingPublicPage(pages, item.sourceUrl);
    const independentlyReviewed = confirmedReceipts.has(receiptProofKey(item.sourceUrl, quote));
    const aligns = reopened && matchesExcerpt(reopened, quote) && (!header || matchesExcerpt(reopened, header));
    if (reopened && !aligns && (!independentlyReviewed || conflictingDisclosedValue(reopened, item, quote))) {
      reject("原文可读但数值摘录或同页主体与表头未对齐"); continue;
    }
    const page = aligns ? reopened : undefined;
    const heading = issuer || (header && exact(quote, item.subject) ? quote : header);
    const headingNamesSubject = !!heading && exact(heading, item.subject) && (
      !!issuer || heading === quote || linkedDocumentSection.test(heading) ||
      heading.split(/\r?\n/u).some(line => sameName(line, item.subject)));
    const headerAnchorsSubject = headingNamesSubject &&
      sourceRecordSupports(page, item.sourceUrl, item.subject, quote, heading, header, recordKey, independentlyReviewed);
    // Direct transaction announcements can name more than one legal party.
    // Keep this as relationship evidence rather than attributing the total to one company.
    const jointTransaction = (item.field === "ownership" || item.field === "finance") && exact(quote, item.subject) &&
      /(?:joint|combined|together with|total (?:transaction|price)|acquisition (?:of|d[’'])|acquisition .{0,160} et de|合计|两家|共同收购)/iu.test(quote) &&
      /acqui|transaction|cession|purchase|收购|交易/iu.test(quote);
    if ((issuer || recordKey) && !headerAnchorsSubject && !jointTransaction) {
      reject("主体抬头和数值原文未能独立定位在同一局部记录"); continue;
    }
    const metricContext = quote + (headerAnchorsSubject ? "\n" + header : "");
    const directoryMobile = item.field === "workPhone" &&
      Boolean(companyDirectoryMobile(page, source, item.subject, item.name, value));
    const namedSubject = words(item.subject);
    const parentOffice = item.field === "relatedOffice";
    const parentName = words(item.name);
    if (parentOffice && (!parentName || entities.includes(parentName) || ![...accepted.values()].some(ownership =>
      ownership.field === "ownership" && sameName(ownership.subject, item.subject) &&
      exact(ownership.quote, item.name)) ||
      !(exact(quote, item.name) || !!page?.title && sameName(page.title, item.name)) ||
      !(publicOfficeContext.test(quote) || plantContext.test(quote) || businessContext.test(quote)))) {
      reject("关联机构或渠道归属缺少可追溯的关系与联系原文"); continue;
    }
    const brandScope = item.field === "brandWebsite" ||
      (["office", "business", "size"].includes(item.field) && [...accepted.values()].some(
        declared => declared.field === "brandWebsite" && words(declared.subject) === namedSubject &&
          publicUrl(declared.value)?.hostname.replace(/^www\./u, "") === source.hostname.replace(/^www\./u, "")));
    const ownPage = !!d.website && !!page?.title && exact(page.title, item.subject) &&
      publicUrl(d.website)?.hostname.replace(/^www\./u, "") === source.hostname.replace(/^www\./u, "");
    const ownContactPage = (item.field === "address" || item.field === "office" || supplementalContext) && [...accepted.values()].some(
      website => website.field === "website" && sameName(website.subject, item.subject) &&
        disclosureSourceKey(website.sourceUrl) === disclosureSourceKey(item.sourceUrl) &&
        publicUrl(website.value)?.hostname.replace(/^www\./u, "") === source.hostname.replace(/^www\./u, ""));
    const roadConflicts = item.field === "address" ? conflicts.filter(gap => addressOnly(gap.detail)) : [];
    const pageSpecificRoad = roadConflicts.length > 0 && roadConflicts.every(gap =>
      new Set(roadReferences(gap.detail)).size > 1 && roadReferences(value).some(code => roadReferences(gap.detail).includes(code))) &&
      roadConflicts.some(gap => gap.attempts.some(url => disclosureSourceKey(url) === disclosureSourceKey(item.sourceUrl))) &&
      /认证|产品名录|certifi/iu.test(item.purpose);
    const titledBrandSite = item.field === "brandWebsite" && !!page?.title &&
      exact(page.title, brand(item.subject)) &&
      publicUrl(value)?.hostname.replace(/^www\./u, "") === source.hostname.replace(/^www\./u, "") &&
      exact(quote, source.hostname.replace(/^www\./u, ""));
    if ((conflicted && !brandScope) || (roadConflicts.length > 0 && !pageSpecificRoad) ||
        !(brandScope ? entities.some(entity => brand(entity) === brand(namedSubject)) : entities.includes(namedSubject)) ||
        !(parentOffice || headerAnchorsSubject || exact(quote, item.subject) || titledBrandSite || (!siteField && ownPage) || ownContactPage || directoryMobile)) {
      reject("源内主体或法人归属不足"); continue;
    }
    if (item.field === "website" || item.field === "brandWebsite") {
      const target = publicUrl(value);
      if (!target) { reject("无有效官网地址"); continue; }
      const host = target.hostname.replace(/^www\./u, "");
      if (brandScope) {
        if (host !== source.hostname.replace(/^www\./u, "") ||
            !/concret|hormig|beton|cimentos?|ciments?|cement|precast|clinker|broyage|grinding|混凝土|搅拌站/iu.test(quote) &&
              !titledBrandSite && !businessContext.test(quote)) {
          reject("品牌与目标域名或业务未对应"); continue;
        }
      } else if (!exact(quote, host) && !(namedSubject === stableName &&
        host === source.hostname.replace(/^www\./u, "") && legalWebsiteContext.test(quote))) {
        reject("未明确说明目标法人与域名关系"); continue;
      }
    } else if (item.field === "workPhone" || item.field === "workEmail" || item.field === "office") {
      const isPhone = phone.test(value);
      const key = isPhone ? numbers(value) : clean(value);
      const literalChannel = (s: string) => isPhone
        ? [numbers(s), ...[...s.matchAll(/\+?\d[\d ().–-]{5,26}\d/gu)].map(m => numbers(m[0]))].some(c => c === key)
        : emailFromQuote(s, value);
      const recruitment = item.field === "office" && recruitmentContext.test(quote);
      const publicOffice = item.field === "office" && publicOfficeContext.test(quote);
      const afterFaxLabel = isPhone && quote.split(faxLabel).slice(1).some(chunk =>
        literalChannel(chunk.split(publicOfficeContext, 1)[0]));
      if ((!isPhone && !email.test(value)) || !literalChannel(quote) || afterFaxLabel ||
          !(businessContext.test(quote) || recruitment || publicOffice)) {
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
    } else if (!exact(quote, value) || (item.field === "address" && !plantContext.test(quote) &&
      !(typedBusinessAddress.test(item.purpose) && (physicalAddress.test(value) ||
        page && headerAnchorsSubject && registeredOfficeLabel.test(header) && registeredOfficePurpose.test(item.purpose)))) ||
        (item.field === "activity" && (!item.date && !item.eventDate || !completedOperation.test(quote))) ||
        (item.field === "project" && !/\b(?:plant|works|facility|construction|construc|project|projeto|usine|equipment|licen)\w*\b|厂|站|设备|工程|项目/iu.test(quote))) {
      reject("值或营业地址用途未能在原文中对应"); continue;
    }
    if ((item.field === "registration" || item.field === "ownership" || item.field === "finance") &&
        !profileClassifiers[item.field].test(metricContext)) {
      reject("原文未明确工商类型、持股关系或财务指标"); continue;
    }
    const eventKey = (item.field === "activity" || item.field === "project") && [...accepted].find(
      ([, prior]) => prior.field === item.field && prior.date === item.date &&
        disclosureSourceKey(prior.sourceUrl) === disclosureSourceKey(item.sourceUrl) &&
        (exact(quote, prior.quote) || exact(prior.quote, quote)))?.[0];
    const period = item.field in profileDisclosureLabels ? [item.date, item.eventDate, clean(item.purpose)] : [];
    const key = eventKey || [item.field, words(item.name), clean(value), ...period].join("|");
    const previous = accepted.get(key);
    const uncertainNamedRecord = item.field === "registration" && uncertainRegistration.some(gap =>
      (value.match(/\d{3,}/gu) ?? []).some(id => exact(gap.detail, id)) &&
      gap.attempts.some(url => disclosureSourceKey(url) === disclosureSourceKey(item.sourceUrl)));
    const disagreement = !pageSpecificRoad && conflicts.some(gap =>
      item.field === "registration" && registrationConflict.test(gap.detail) ||
      item.field === "ownership" && ownershipConflict.test(gap.detail) ||
      item.field === "address" && addressConflict.test(gap.detail));
    if (!previous || (page && !pages.has(previous.sourceUrl)) || (eventKey && quote.length > previous.quote.length))
      accepted.set(key, { ...item, value, officialCompanyChannel: undefined,
      computedGrowth: jointTransaction ? undefined : reportedGrowth(item, quote, headerAnchorsSubject && header ? header : quote),
      reviewBasis: !page && independentlyReviewed ? "independent-receipt" : undefined,
      purpose: [
        item.field === "office" && recruitmentContext.test(quote) && !recruitmentContext.test(item.purpose) ? "招聘" : "",
        item.purpose,
        jointTransaction ? "按原文保留共同交易范围，不归为单一法人数值" : "",
        uncertainNamedRecord ? "同名或分支登记与目标法人关系待核" : "",
        pageSpecificRoad ? "道路编号各来源有出入" : disagreement ? "按此来源和时期记录，各来源口径待比对" : "",
      ].filter(Boolean).join(" · "),
      scope: brandScope ? "brand" : undefined });
  }
  d.disclosures = [...accepted.values()];
  return d;
}

export function retainSourceFacts(
  d: Dossier, receipt: ResearchSubmission, pages: ReadonlyMap<string, Page>,
  rejected?: (check: DisclosureCheck) => void,
  confirmedReceipts = receiptProof(receipt),
) {
  if (d.gaps.some(gap => gap.category === "主体与地点" && gap.status === "信息冲突" && identityConflict.test(gap.detail)))
    return d;
  const subjects = [...new Set([d.name, ...d.aliases])];
  const reads = new Set((receipt.sourceReads ?? []).filter(item => item.outcome === "read" &&
    !/search snippet|摘要|snippet|trecho do resultado/iu.test(item.detail)).map(item => disclosureSourceKey(item.url)));
  const sources = [...receipt.facts.filter(f => f.kind === "fact" && f.category === "主体与地点"),
    ...(d.disclosures ?? []).filter(item => ["registration", "business", "size"].includes(item.field))];
  const normalizedKey = (item: Pick<Dossier["facts"][number], "sourceUrl" | "quote" | "claim" | "eventDate">) =>
    [disclosureSourceKey(item.sourceUrl), clean(item.claim), clean(item.quote), item.eventDate].join("|");
  const kept = new Map((d.sourceFacts ?? []).map(item => [normalizedKey(item), item]));
  const independentlyRead = new Set(d.facts.filter(f => f.kind === "fact").map(normalizedKey));
  for (const fact of receipt.facts) {
    if (fact.kind !== "fact" || fact.category === "联系渠道" || !fact.claim.trim() || !fact.quote.trim()) continue;
    const url = disclosureSourceKey(fact.sourceUrl);
    const privacyContext = [fact.quote, fact.claim, fact.entityQuote ?? "", fact.contextQuote ?? "", fact.sourceUrl].join("\n");
    if (!url || privatePurpose.test(privacyContext) || protectResearchText(privacyContext) !== privacyContext ||
        /\[(?:dado pessoal|endere[cç]o pessoal|contato pessoal) removido\]/iu.test(privacyContext)) continue;
    const key = normalizedKey(fact);
    if (independentlyRead.has(key) || kept.has(key)) continue;
    const reopened = matchingPublicPage(pages, fact.sourceUrl);
    const align = reopened && matchesExcerpt(reopened, fact.quote);
    const independentlyReviewed = confirmedReceipts.has(receiptProofKey(fact.sourceUrl, fact.quote));
    const page = align ? reopened : undefined;
    const emit = (reason: string) => rejected?.({ field: "profileFact", url, reason });
    if (!independentlyReviewed && (reopened ? !align : !reads.has(url))) {
      emit(reopened ? "已读原件，但原文摘录未对齐" : "缺同一原文实际读取记录");
      continue;
    }
    const subject = subjects.find(name => name.trim() && (
      (fact.entityQuote ? sourceRecordSupports(page, fact.sourceUrl, name, fact.quote,
        fact.entityQuote, fact.contextQuote ?? "", fact.recordKey, independentlyReviewed) : exact(fact.quote, name)) ||
      (!fact.entityQuote && page && sources.some(anchor => disclosureSourceKey(anchor.sourceUrl) === url &&
        sourceRecordSupports(page, fact.sourceUrl, name, fact.quote, anchor.quote, fact.contextQuote ?? "")))));
    if (!subject) { emit("原文已取到，尚不能绑定目标公司或局部表行"); continue; }
    kept.set(key, { ...fact, kind: "fact", subject });
  }
  d.sourceFacts = [...kept.values()];
  return d;
}

export function receiptDisclosures(d: Dossier, receipt: ResearchSubmission,
  pages: ReadonlyMap<string, Page>, rejected?: (check: DisclosureCheck) => void,
  confirmedReceipts = receiptProof(receipt)): Disclosure[] {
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
    return confirmedReceipts.has(receiptProofKey(url, quote)) ||
      (page ? matchesExcerpt(page, quote) : reads.has(disclosureSourceKey(url)));
  };
  const receiptSite = { url: receipt.website, ...receipt.websiteEvidence };
  const siteFacts = receipt.facts.filter(f => f.kind === "fact" && f.category === "主体与地点" &&
    /\b(?:website oficial|site oficial|official website|sitio oficial|site institucional)\b|官网/iu.test(f.quote))
    .flatMap(f => (f.quote.match(/https?:\/\/[^\s<>，；]+/giu) ?? []).map(url =>
      ({ url: url.replace(/[),.;]+$/u, ""), sourceUrl: f.sourceUrl, quote: f.quote })));
  for (const site of [...(receipt.websiteReceipts ?? []), receiptSite, ...siteFacts]) {
    if (!site.url || !site.sourceUrl || !site.quote) continue;
    const full = subjects.find(name => exact(site.quote, name));
    const page = matchingPublicPage(pages, site.sourceUrl);
    const brandSubject = subjects.map(brand).find(name => name.length >= 4 &&
      (exact(site.quote, name) || page?.title && exact(page.title, name)));
    const target = publicUrl(site.url), source = publicUrl(site.sourceUrl);
    const selfPage = target && source && target.hostname.replace(/^www\./u, "") === source.hostname.replace(/^www\./u, "");
    const legal = full && (exact(site.quote, target?.hostname.replace(/^www\./u, "") || "") ||
      selfPage && legalWebsiteContext.test(site.quote));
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
    const ownSite = (field === "office" || field === "address") && derived.find(item => item.field === "website" &&
      disclosureSourceKey(item.sourceUrl) === disclosureSourceKey(sourceUrl) &&
      publicUrl(item.value)?.hostname.replace(/^www\./u, "") === publicUrl(sourceUrl)?.hostname.replace(/^www\./u, ""));
    const snippet = onSource.find(q => includesValue(q.quote) && (!name || exact(q.quote, name)) &&
      (subjects.some(entity => exact(q.quote, entity)) || ownSite) && wasRead(sourceUrl, q.quote));
    if (snippet) {
      derived.push({ field, value, name, purpose, sourceUrl, quote: snippet.quote, date: snippet.date,
        subject: subjects.find(entity => exact(snippet.quote, entity)) ?? (ownSite ? ownSite.subject : ""), originalRead: true });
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
    if (c.kind !== "person" && /具体用途待核|完整号码.{0,12}待核|实际用途待核/u.test(c.status)) continue;
    const values = c.channel.split(/\s+(?:\/|\||;)\s+|[;\n]/u).map(v => v.trim());
    for (const value of values) {
      if (d.contacts.some(v => !contactNeedsVerification(v) && sameChannel(v.channel, value) &&
        (c.kind !== "person" || sameName(v.name, c.name)))) continue;
      if (email.test(value) || phone.test(value))
        recover(c.kind === "person" ? email.test(value) ? "workEmail" : "workPhone" : "office",
          value, c.sourceUrl, c.kind === "person" ? c.name : "", c.kind === "person" ? "" : c.role);
    }
  }
  for (const office of receipt.disclosures?.filter(item => item.field === "office" && phone.test(item.value)) ?? []) {
    if (businessContext.test(office.quote)) continue;
    const block = originals.find(item => disclosureSourceKey(item.sourceUrl) === disclosureSourceKey(office.sourceUrl) &&
      exact(item.quote, office.quote) && businessContext.test(item.quote) && wasRead(item.sourceUrl, item.quote));
    if (block) derived.push({ ...office, quote: block.quote, purpose: "企业公开联络号码（原文同列）" });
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
  for (const fact of receipt.facts) {
    const activity = fact.category === "相关业务活跃";
    const field = (fact.category === "主体与地点" || fact.category === "体量与设施" || activity
      ? businessFactField(fact.quote) : undefined) ??
      (fact.category === "业务与设备场景" ? "business" : fact.category === "体量与设施" ? "size" :
      fact.category === "项目与采购角色" || (activity && development.test(fact.quote)) ? "project" :
      activity && completedOperation.test(fact.quote) ? "activity" :
      fact.category !== "联系渠道" ? "profileFact" : undefined);
    if (!field || fact.kind !== "fact" || !wasRead(fact.sourceUrl, fact.quote)) continue;
    const subject = subjects.find(entity => exact(fact.quote, entity) ||
      !!fact.entityQuote && sourceRecordSupports(matchingPublicPage(pages, fact.sourceUrl), fact.sourceUrl, entity,
        fact.quote, fact.entityQuote, fact.contextQuote ?? "", fact.recordKey));
    if (subject && !d.facts.some(item => item.kind === "fact" && field !== "project" && item.quote === fact.quote) &&
        !receipt.disclosures?.some(item => item.field === field && sameName(item.subject, subject) &&
        item.quote.trim() === fact.quote.trim())) {
      derived.push({ field, value: fact.quote.trim(), subject, sourceUrl: fact.sourceUrl, quote: fact.quote,
        date: "", eventDate: fact.eventDate, name: field === "profileFact" ? fact.category : "",
        entityQuote: fact.entityQuote, contextQuote: fact.contextQuote, recordKey: fact.recordKey,
        purpose: fact.claim.replace(/^补查：/u, ""), originalRead: true });
    }
  }
  return derived;
}

/** Keep registry activity distinct from the company's present operation. */
export function retainRegisteredActivity(d: Dossier, pages: ReadonlyMap<string, Page>) {
  if (d.facts.some(fact => fact.kind === "fact" && fact.category === "业务与设备场景")) return;
  const anchors = d.facts.filter(fact => fact.kind === "fact" && fact.category === "体量与设施");
  for (const anchor of anchors) {
    const page = matchingPublicPage(pages, anchor.sourceUrl);
    if (!page || !matchesExcerpt(page, anchor.quote)) continue;
    const entities = [d.name, ...d.aliases].filter(name => words(name).length >= 5);
    const registrationLabels = [...page.text.matchAll(/\b(?:raz[aã]o social|registered (?:company )?name|denominaci[oó]n social)\s*[:：]?\s*(.{4,140})/giu)];
    if (registrationLabels.length !== 1 || !entities.some(name => exact(anchor.quote, name) &&
        exact(registrationLabels[0][1], name))) continue;
    const main = page.text.match(/\b(?:CNAE (?:principal|prim[aá]rio)|primary (?:business |economic )?activity|actividad econ[oó]mica principal)\s*[:：]?\s*(?:[\d./-]+\s+)?([\p{L}][^\n.;]{5,130}?)(?=\s+(?:CNAEs? secund[aá]ri[oa]s?|secondary activities|actividades secundarias)\b|[\n.;]|$)/iu);
    if (!main) continue;
    d.facts.push({ category: "业务与设备场景", kind: "fact", claim: "登记主营活动：" + main[1].trim(),
      sourceUrl: anchor.sourceUrl, quote: main[0].trim(), eventDate: "" });
    break;
  }
}

export function disclosureLabel(item: Disclosure) {
  return [item.reviewBasis === "indexed-cross-reference" ? "公开索引线索" :
    item.reviewBasis === "independent-receipt" ? "来源报告（执行器未独立复读）" : "来源已披露", item.field === "relatedOffice" ? "关联机构：" + item.name : "", item.field === "brandWebsite" ? "品牌官网・法人归属待确认" : "",
    item.scope === "brand" && item.field !== "brandWebsite" ? "品牌渠道・法人归属待确认" : "",
    item.purpose, item.computedGrowth, item.eventDate ? "事件日期 " + item.eventDate : "", item.date ? "来源日期 " + item.date : ""].filter(Boolean).join(" · ");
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
      const contact = { name: item.name, channel: item.value, role: kind === "department" ? item.purpose : "", kind,
        status: item.reviewBasis === "independent-receipt" ? "来源报告（执行器未独立复读）；未试通" : "来源已披露；未试通",
        sourceUrl: item.sourceUrl } as const;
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
