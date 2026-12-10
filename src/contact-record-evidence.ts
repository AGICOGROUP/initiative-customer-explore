import { disclosureSourceKey, matchesExcerpt, matchingPublicPage, sameName } from "./disclosures";
import type { Dossier } from "./domain";
import { namesCompany } from "./profile-report-first";

type Page = Parameters<typeof matchesExcerpt>[0];
export const contactWords = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export const contactIncludes = (text: string, value: string) => Boolean(contactWords(value)) &&
  ` ${contactWords(text)} `.includes(` ${contactWords(value)} `);
export const pastPosition = /历史(?:职务|任职|岗位)|当时(?:担任|任)|曾任|原任|前任|离任|\b(?:former|previously served as|ex gerente|ancien(?:ne)?)\b|nguyên (?:tổng giám đốc|giám đốc|chủ tịch)|từng giữ|đã thôi|miễn nhiệm|bãi nhiệm/iu;
const scopedEntity = /^\s*(?:[-•]\s*)?(?:tên chủ cơ sở|tên công ty|legal (?:entity|name)|company name|establishment owner|企业名称|法定名称)\s*:/iu;
const representative = /^\s*(?:[-•]\s*)?(?:người đại diện theo pháp luật(?: của chủ cơ sở)?|legal representative|法定代表人)\s*[:：]/iu;
const titleLabel = /^\s*(?:[-•]\s*)?(?:chức vụ|position|job title|职位|职务)\s*[:：]/iu;
const contactHeading = /^\s*(?:[-•]\s*)?(?:mọi thông tin xin liên hệ|thông tin liên hệ|for (?:more information|inquiries)(?: please contact)?|contact details|business contact(?:s)?|联系方式|业务联系)\s*[:：]/iu;
const dateToken = /\b(?:20\d{2}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/20\d{2})\b/u;

export function contactSubjectAnchors(dossier: Dossier, pages: ReadonlyMap<string, Page> = new Map()) {
  const identification = [...dossier.facts.filter(item => item.kind === "fact" && item.category === "主体与地点"),
    ...(dossier.publicReport?.findings ?? []).filter(item => item.category === "主体与地点" &&
      item.scope === "legal_entity" && sameCompany(item.subject, dossier.name))];
  return [dossier.name, ...dossier.aliases.filter(alias => contactWords(alias).length >= 5 &&
    identification.some(item => {
      const page = matchingPublicPage(pages, item.sourceUrl);
      if (!page || !item.quote.trim() || !matchesExcerpt(page, item.quote)) return false;
      return bodyLines(page).some(line => {
        const marker = /(?<!\p{L})(?:trading as|known as|also called|nome fantasia|dba|abr[eé]g[eé]|nom commercial|gọi tắt là)(?!\p{L})|简称|又名|品牌名/iu.exec(line);
        if (!marker || !contactIncludes(line,item.quote)) return false;
        return namesCompany(line.slice(0, marker.index), dossier.name) &&
          sameCompany(line.slice(marker.index + marker[0].length).split(/[)\r\n;；]/u)[0], alias);
      });
    }))];
}

const sameCompany = (a: string, b: string) => namesCompany(a, b) && namesCompany(b, a);
const bodyLines = (page: Page) => page.text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);

export function labeledRepresentativeRoles(dossier: Dossier, pages: ReadonlyMap<string, Page>) {
  return (dossier.publicReport?.findings ?? []).flatMap(finding => {
    const field = finding.disclosure;
    if (field?.field !== "role" || finding.scope !== "legal_entity" || !sameCompany(finding.subject, dossier.name) ||
        !field.name || !field.value || pastPosition.test(field.purpose + " " + finding.claim)) return [];
    const page = matchingPublicPage(pages, finding.sourceUrl);
    if (!page || !finding.quote.trim() || !matchesExcerpt({ text: page.text }, finding.quote)) return [];
    const lines = bodyLines(page);
    return lines.flatMap((line, index) => {
      const next = lines[index + 1] ?? "";
      if (!representative.test(line) || !contactIncludes(line, field.name) ||
          !titleLabel.test(next) || contactWords(next.replace(titleLabel, "").split(/[.;。]/u)[0]) !== contactWords(field.value)) return [];
      const identityRows = lines.slice(Math.max(0, index - 6), index);
      const identity = [...identityRows].reverse().find(item => scopedEntity.test(item));
      if (!identity) return [];
      const start = Math.max(0, index - 6) + identityRows.lastIndexOf(identity);
      if (!sameCompany(lines[start].replace(scopedEntity, "").trim(), dossier.name) ||
          lines.slice(start + 1, index).some(item => representative.test(item) || /^#+\s/u.test(item))) return [];
      const quote = [...lines.slice(start, index + 1), next.split(/\s+(?:Điện thoại|Telephone|Phone|电话)\s*[:：]/iu)[0]].join("\n");
      return [{ name: field.name, role: field.value, sourceUrl: finding.sourceUrl, quote }];
    });
  });
}

export function datedPastRole(dossier: Dossier, person: {name: string; role: string; sourceUrl: string}) {
  return dossier.publicReport?.findings.some(item => item.scope !== "group" && item.scope !== "project" &&
    item.disclosure?.field === "role" && sameCompany(item.subject, dossier.name) &&
    sameName(item.disclosure.name, person.name) && sameName(item.disclosure.value, person.role) &&
    disclosureSourceKey(item.sourceUrl) === disclosureSourceKey(person.sourceUrl) &&
    contactIncludes(item.quote + " " + (item.contextQuote ?? ""), person.name) &&
    (pastPosition.test(item.disclosure.purpose) ||
      pastPosition.test(item.quote) || /当时(?:任|为|是|的)/u.test(item.claim))) ?? false;
}

export function soleExecutiveRole(role: string) {
  const title = contactWords(role).replace(/\s+(?:cong ty|of the company)$/u, "");
  if (/^(?:tong giam đoc|ceo|chief executive officer|general manager|directeur general|diretor geral|总经理|首席执行官)$/u.test(title))
    return "executive";
  return "";
}

export function positionDate(quote: string) {
  const datedRecord = quote.split(/\r?\n/u).find(line =>
    /(?:\b(?:as of|effective|appointed on|nomm[eé] le)\b|ngày bổ nhiệm|có hiệu lực|截至|任命日期|生效日期)/iu.test(line));
  const date = datedRecord && dateToken.exec(datedRecord)?.[0];
  return date ? dateValue(date) : Infinity;
}

const phoneLabel = /^(?:[•*-]\s*)?(?:điện thoại|telephone|(?:work |business )?phone|t[eé]l[eé]phone|tel\.?|telefone|tel[eé]fono|telefon|电话|工作电话)\s*[:：]\s*/iu;
const switchboardLabel = /\b(?:switchboard|main (?:company )?(?:phone|line)|shared (?:company )?(?:phone|line|number)|reception desk|central telef[oô]nica|centralita|standard t[eé]l[eé]phonique)\b|tổng đài|số điện thoại chung|总机|公司共用电话|统一转接/iu;
const previousNumberLabel = /\b(?:(?:the |this )(?:phone|number|line)(?: above)?|the phone above|this number|num[eé]ro ci-dessus|n[uú]mero acima)\b|số (?:điện thoại )?trên|上述号码|该号码|此号码/iu;
const indexedLines = (page: Page) => page.text.split(/\r?\n/u)
  .map((line, index) => ({ text: line.trim(), index })).filter(line => line.text);
const containsPhone = (text: string, digits: string) => digits.length >= 7 &&
  [...text.matchAll(/\+?\d[\d ().–-]{6,24}\d/gu)].some(match => match[0].replace(/\D/gu, "") === digits);
const distinctReference = (line: string) => /\+?\d[\d ().–-]{6,24}\d/u.test(line);

function switchboardSourceIndex(lines: string[], index: number, digits: string) {
  if (!containsPhone(lines[index], digits)) return -1;
  if (switchboardLabel.test(lines[index])) return index;
  const next = lines[index + 1] ?? "";
  if (switchboardLabel.test(next) && previousNumberLabel.test(next) &&
      (!distinctReference(next) || containsPhone(next, digits))) return index + 1;
  return -1;
}

export function sourceMarksSwitchboard(page: Page, value: string) {
  if (!/^\+?[\d ().–-]+$/u.test(value.trim())) return false;
  const digits = value.replace(/\D/gu, "");
  const lines = bodyLines(page);
  return lines.some((_line,index) => switchboardSourceIndex(lines,index,digits) >= 0);
}

export function companySwitchboardRecord(dossier: Dossier, value: string, url: string, pages: ReadonlyMap<string, Page>) {
  const page = matchingPublicPage(pages, url);
  if (!page || !sourceMarksSwitchboard(page, value)) return;
  const digits = value.replace(/\D/gu, "");
  const anchors = contactSubjectAnchors(dossier,pages);
  const lines = bodyLines(page);
  for (const [index,line] of lines.entries()) {
    const end = switchboardSourceIndex(lines,index,digits);
    if (end < 0) continue;
    const namedLine = lines[index - 1] ?? "";
    const organization = lines[index - 2] ?? "";
    const heading = lines[index - 3] ?? "";
    const company = (text: string) => anchors.some(anchor => sameCompany(text,anchor));
    if (contactHeading.test(heading) && company(organization.split(/\s+[-–—]\s+/u).at(-1) ?? "") &&
        namedLine.split(/\s+[-–—]\s+/u).length === 2)
      return lines.slice(index - 3,end + 1).join("\n");
    if (company(namedLine.split(/\s+[-–—]\s+/u)[0]) &&
        namedLine.split(/\s+[-–—]\s+/u).length === 3)
      return lines.slice(index - 1,end + 1).join("\n");
    const label = line.search(switchboardLabel);
    if (label > 0 && company(line.slice(0,label).replace(/[ :–—-]+$/u,""))) return line;
  }
}
const dateValue = (value: string) => {
  const slash = /^(\d{1,2})\/(\d{1,2})\/(20\d{2})$/u.exec(value);
  const iso = slash ? `${slash[3]}-${slash[2].padStart(2,"0")}-${slash[1].padStart(2,"0")}` : value;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0,10) === iso ? parsed : Infinity;
};

export function expiredContactNotice(page: Page, now = Date.now()) {
  if (!bodyLines(page).some(line => contactHeading.test(line))) return false;
  return bodyLines(page).some(line => {
    if (!/(?:thời (?:gian|điểm) đóng thầu|hạn (?:nộp|chót)|deadline|closing date|date limite|prazo final|截止(?:时间|日期)?)/iu.test(line)) return false;
    const date = dateToken.exec(line)?.[0];
    return date && dateValue(date) + 86_400_000 <= now;
  });
}

export function workPhoneRecord(dossier: Dossier, person: {name: string; role: string; sourceUrl: string},
  channel: string, pages: ReadonlyMap<string, Page>) {
  const page = matchingPublicPage(pages, person.sourceUrl);
  const digits = channel.replace(/\D/gu, "");
  if (!page || digits.length < 7 || !/^\+?[\d ().–-]+$/u.test(channel.trim()) ||
      !person.name.trim() || !person.role.trim() || datedPastRole(dossier, person) ||
      sourceMarksSwitchboard(page, channel) || expiredContactNotice(page)) return;
  const anchors = contactSubjectAnchors(dossier, pages);
  const records = indexedLines(page);
  const lines = records.map(line => line.text);
  const distance = (left: number, right: number) => records[right] && records[left] ?
    records[right].index - records[left].index : 0;
  const matches = (employer: string, nameLabel: string, roleLabel: string, phone: string) => {
    const name = nameLabel.replace(/^(?:[•*-]\s*)?(?:mr\.?|ms\.?|mrs\.?|ông|bà|monsieur|madame|sr\.?|sra\.?)\s+/iu, "");
    return anchors.some(anchor => sameCompany(employer, anchor)) &&
      sameName(name, person.name) && contactWords(roleLabel) === contactWords(person.role) &&
      !pastPosition.test(roleLabel) && phoneLabel.test(phone) &&
      /^\+?[\d ().–-]+$/u.test(phone.replace(phoneLabel, "")) &&
      phone.replace(phoneLabel, "").replace(/\D/gu,"") === digits;
  };
  for (const [index, phone] of lines.entries()) {
    if (!phoneLabel.test(phone)) continue;
    const named = lines[index - 1] ?? "";
    const [left, middle, right, ...extra] = named.split(/\s+[-–—]\s+/u);
    const gap = distance(index - 1,index);
    if (right && !extra.length && gap === 1 && matches(left, middle, right, phone))
      return [named, phone].join("\n");
    const company = lines[index - 2] ?? "";
    const heading = lines[index - 3] ?? "";
    // The organization is the whole heading or the organization after the department separator.
    const employer = company.split(/\s+[-–—]\s+/u).at(-1) ?? "";
    // A formatted list may insert one blank line between every labeled row.
    // An isolated gap between a person and a phone can instead start a new paragraph.
    const uniformList = gap === 2 && distance(index - 3,index - 2) === gap &&
      distance(index - 2,index - 1) === gap && distance(index,index + 1) === gap &&
      /^(?:[-•*]\s*)?(?:e-?mail|courriel|correo|邮箱|电子邮件)\s*[:：]/iu.test(lines[index + 1] ?? "");
    if ((gap === 1 || uniformList) && contactHeading.test(heading) &&
        middle && !right && matches(employer, left, middle, phone))
      return [heading, company, named, phone].join("\n");
  }
}

export const namedWorkPhone = (...args: Parameters<typeof workPhoneRecord>) => Boolean(workPhoneRecord(...args));

type Position = { name: string; role: string; sourceUrl: string; quote: string };

export function unclearAppointmentSeats(dossier: Dossier, first: Position, second: Position,
  pages: ReadonlyMap<string, Page>) {
  if (!sameName(first.role, second.role) || sameName(first.name, second.name)) return false;
  const marker = (person: Position) => {
    const page = matchingPublicPage(pages, person.sourceUrl);
    if (!page || !matchesExcerpt({text:page.text},person.quote)) return "";
    const [subject,name,role,note,...rest] = person.quote.split(/\s+[-–—]\s+/u);
    if (rest.length || !note || !sameCompany(subject,dossier.name) ||
      !sameName(name,person.name) || !sameName(role,person.role) || !dateToken.test(note)) return "";
    const purpose = contactWords(note.replace(dateToken,""));
    if (/^(?:appointment|appointed|nomination|bo nhiem|任命)$/u.test(purpose)) return "appointment";
    if (/^(?:procurement notice|purchasing notice|public notice|avis de marche|采购公告)$/u.test(purpose)) return "notice";
    return "";
  };
  const one = marker(first), two = marker(second);
  return Boolean(one && two && (one === "appointment" || two === "appointment"));
}

export function replacesOfficer(dossier: Dossier,
  incoming: Position, previous: Position,
  pages: ReadonlyMap<string, Page>) {
  if (!sameName(incoming.role, previous.role) || sameName(incoming.name, previous.name)) return false;
  const page = matchingPublicPage(pages, incoming.sourceUrl);
  if (!page || !matchesExcerpt({text:page.text}, incoming.quote)) return false;
  return bodyLines(page).some(line => {
    const handover = /\b(?:replacing|in place of|succeeding|a remplac[eé]|en remplacement de|em substitui[cç][aã]o a|thay thế)\b|接替|取代/iu.exec(line);
    if (!handover || !contactIncludes(line,incoming.quote)) return false;
    const before = line.slice(0,handover.index);
    const after = line.slice(handover.index + handover[0].length);
    return namesCompany(before,dossier.name) && contactIncludes(before,incoming.name) &&
      contactIncludes(before,incoming.role) && contactIncludes(after,previous.name) &&
      /appoint|nomm|nomead|bổ nhiệm|任命|任为/iu.test(before) &&
      !/(?:nominated|proposed|expected|proposal|plans? to|dự kiến|đề xuất|拟任|计划任命|may replace|did not appoint|not appointed)/iu.test(line) &&
      positionDate(before) <= Date.now();
  });
}
