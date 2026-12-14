import type { Company, Contact } from "../types";
import type { SearchHit } from "./deepseek";
import { dedupeContacts, extractPageFacts } from "../extract";
import { contactFromLinkedIn } from "./linkedin";
import { isNamedPerson } from "../contact-quality";

const fold = (s: string) =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const words = (s: string) => fold(s).match(/[\p{L}\p{N}]+/gu) || [];
const bland = new Set([
  "group",
  "grupo",
  "groupe",
  "sa",
  "sas",
  "ltd",
  "llc",
  "company",
  "factory",
  "cement",
  "cements",
  "ciment",
  "ciments",
  "cimenterie",
  "plant",
  "de",
  "du",
  "les",
  "the",
  "industrie",
  "maroc",
]);
export const sharedInbox = (s: string) =>
  /^(?:info|contact|sales|office|comercial|commercial|reception|geral|hello|support|hr|jobs|recrut\w*|admin|purchasing|procurement|service|vendas|contato)(?:[._+-][^@]+)?@/i.test(
    s.trim(),
  );
function host(raw: string) {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}
export function related(c: Pick<Company, "name" | "website">, h: SearchHit) {
  if (c.website && host(c.website) === host(h.url)) return true;
  const text = fold(
    [h.title, h.snippet, h.summary, h.content.slice(0, 500)].join(" "),
  );
  const name = fold(c.name.split(/[（(]/)[0].trim());
  if (name.length >= 3 && text.includes(name)) return true;
  const distinctive = words(name).filter((v) => v.length >= 3 && !bland.has(v));
  return distinctive.length > 0 && distinctive.every((v) => text.includes(v));
}
export function possibleHomepage(name: string, url: string) {
  const h = host(url);
  if (
    !h ||
    /(?:linkedin|wikipedia|bloomberg|facebook|youtube|crunchbase|kompass|industryabout|globalcement|reuters|opencorporates|gem\.wiki|google)/i.test(
      h,
    )
  )
    return false;
  const joined = words(name).join("");
  if (joined.length >= 6 && h.split(".").some((part) => part === joined))
    return true;
  return words(name).some(
    (v) => v.length >= 4 && !bland.has(v) && h.includes(v),
  );
}
export function applyHit(c: Company, hit: SearchHit, website = c.website) {
  if (!related({ name: c.name, website }, hit)) return;
  const text = [hit.title, hit.snippet, hit.summary, hit.content]
    .filter(Boolean)
    .join("\n");
  const facts = extractPageFacts(text, hit.url);
  const official = !!website && host(hit.url) === host(website);
  if (official) {
    c.emails = [...new Set([...c.emails, ...facts.emails])].slice(0, 8);
    c.phones = [...new Set([...c.phones, ...facts.phones])].slice(0, 8);
    if (!c.address && facts.addresses[0]) c.address = facts.addresses[0];
  }
  const linked = contactFromLinkedIn(hit);
  const namedOwner = fold(c.name.split(/[（(]/)[0].trim());
  // A third-party article may name a customer, its parent and an unrelated executive.
  // Retain the source; promote a person only when the same statement ties the role to this company.
  const roleLinked = (p: Contact) =>
    text.split(/[\n.!?。；;]/).some((part) => {
      const t = fold(part);
      const n = t.indexOf(fold(p.name)),
        r = t.indexOf(fold(p.title)),
        o = t.indexOf(namedOwner);
      if (n < 0 || r < 0 || o < 0 || !p.title) return false;
      const bridge = t
        .slice(
          Math.min(r + p.title.length, o + namedOwner.length),
          Math.max(r, o),
        )
        .trim();
      return (
        Math.abs(n - r) < 90 &&
        Math.abs(o - r) < 100 &&
        /^(?:of|at|de|du|chez|da|do|en|,|-|–|the|la|d['’]|\s)*$/i.test(bridge)
      );
    });
  const people = facts.contacts.filter((p) => isNamedPerson(p.name) && (official || roleLinked(p)));
  if (
    linked &&
    isNamedPerson(linked.name) &&
    (official || roleLinked(linked))
  )
    people.push(linked);
  for (const person of [...people, ...(official ? c.contacts : [])]) {
    const lines = text
      .split(/[\n;；|]/)
      .filter((s) => s.length <= 220 && fold(s).includes(fold(person.name)));
    for (const line of lines) {
      if (!person.name.trim()) continue;
      const direct = extractPageFacts(line, hit.url);
      const tokens = words(person.name).filter((t) => t.length >= 3);
      const email =
        direct.emails.find(
          (e) =>
            !sharedInbox(e) &&
            tokens.some((t) => fold(e.split("@")[0]).includes(t)),
        ) || "";
      const directLabel =
        /(?:mobile|direct|cell|portable|whatsapp|直线|手机)\s*[:.：]?\s*(\+?\d[\d(). -]{6,}\d)/i
          .exec(line)?.[1]
          ?.trim();
      const phone =
        direct.phones.find(
          (p) =>
            directLabel &&
            p.replace(/\D/g, "") === directLabel.replace(/\D/g, ""),
        ) || "";
      if (email || phone)
        people.unshift({ ...person, email, phone, source: hit.url });
    }
  }
  c.contacts = dedupeContacts([...people, ...c.contacts]).slice(0, 8);
  if ((people.length || official) && !c.sources.some((x) => x.url === hit.url))
    c.sources.push({
      label: official ? "公司网页" : "人员公开资料",
      url: hit.url,
    });
}
export function hasDirect(p: Contact) {
  return Boolean(
    p.name.trim() &&
    !/历史任职|任职冲突/.test(p.title) &&
    !/^(公司总机|公司联系)$/.test(p.name) &&
    ((p.email && !sharedInbox(p.email) && !p.email.includes("公共邮箱")) ||
      (p.phone && !/转接|总机/.test(p.phone))),
  );
}
