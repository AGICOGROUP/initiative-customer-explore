import type { Dossier } from "./domain";
import rules from "./presentation-rules.json";

type Contact = Dossier["contacts"][number];
type Fact = Dossier["facts"][number];
type Person = { name: string; role: string; sourceUrl: string; quote?: string };

const nameFirst = new RegExp(
  "^(" +
    rules.name +
    ")(?:\\s*[-–—|,，:：]\\s*|\\s*\\n\\s*|\\s+is (?:the )?)(" +
    rules.role +
    ")(?=$|\\s*[-–—|,，.;；])",
  "iu",
);
const roleFirst = new RegExp(
  "^(?:(?:neste ato representado\\(a\\) )?por seu )?(" +
    rules.role +
    ")\\s*[-–—|,，:：]\\s*(?:Sr\\(a\\)\\.\\s*)?(" +
    rules.name +
    ")(?=$|\\s*[-–—|,，.;；])",
  "iu",
);
const historicalRole = new RegExp(rules.historicalRole, "iu");
export const genericMailbox =
  /^(?:info|contact|contacto|contato|comercial|sales|ventas|vendas|sac|atendimento|office|compras)@/i;
const notPerson = new RegExp(rules.notPerson, "iu");
const priorityRole = new RegExp(rules.priorityRole, "iu");
const restricted = new RegExp(rules.restrictedContact, "iu");
const commercial = new RegExp(rules.commercialContact, "iu");
const normalize = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
const pendingChannel = new RegExp(rules.pendingChannel, "iu");
const untestedMailDelivery = new RegExp(rules.untestedMailDelivery, "giu");
export const contactNeedsVerification = (c: Contact) =>
  pendingChannel.test(c.role + " " + c.status) ||
  /待核|未核|未验证|unverified|pending/i.test(c.status.replace(untestedMailDelivery, ""));

const otherContactScope = new RegExp(rules.contactOtherScope, "iu");
const historicalLead = new RegExp(rules.contactHistoricalLead, "iu");
export function pendingContactLabel(c: Contact) {
  const context = c.role + " " + c.status;
  return c.kind === "person" && otherContactScope.test(context) ? "关联主体渠道，勿作该公司直联"
    : c.kind === "person" && historicalLead.test(context) ? "历史工作渠道，现任及有效性待核"
    : "联系渠道待核实";
}
export function historicalPersonRole(
  facts: Fact[],
  name: string,
  role: string,
  url: string,
) {
  if (!name.trim()) return false;
  return facts.some((f) => {
    if (
      f.kind !== "fact" ||
      f.category !== "联系渠道" ||
      !normalize(f.quote + " " + f.claim).includes(normalize(name))
    )
      return false;
    const dated =
      /^\d{4}/.test(f.eventDate) &&
      Number(f.eventDate.slice(0, 4)) < new Date().getUTCFullYear() - 2;
    return (
      (historicalRole.test(f.claim + " " + f.quote) || dated) &&
      (f.sourceUrl === url ||
        (!!role.trim() && normalize(f.quote).includes(normalize(role))))
    );
  });
}
const isDirect = (c: Contact) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$|^\+?[\d ().–-]{7,}$/u.test(c.channel.trim());

export function legacyPerson(f: Fact): (Person & { quote: string })[] {
  if (
    f.kind !== "fact" ||
    f.category !== "联系渠道" ||
    !/^核心人物\s*[:：]/u.test(f.claim) ||
    !f.sourceUrl ||
    historicalRole.test(f.claim + " " + f.quote)
  )
    return [];
  const quote = f.quote.trim();
  const pair = nameFirst.exec(quote);
  const reverse = pair ? null : roleFirst.exec(quote);
  if (!pair && !reverse) return [];
  const name = (pair?.[1] ?? reverse![2]).trim();
  const role = pair?.[2] ?? reverse![1];
  if (notPerson.test(name) || !normalize(f.claim).includes(normalize(name)))
    return [];
  if (
    name
      .split(/\s+/)
      .some(
        (word) =>
          !/^(?:[A-ZÀ-ÖØ-Þ一-龥]|d[aeo]s?$|van$|von$|del$|y$)/u.test(word),
      )
  )
    return [];
  return [{ name, role, sourceUrl: f.sourceUrl, quote }];
}

export function dossierPeople(
  d: Pick<Dossier, "contacts" | "facts"> & { people?: Person[] },
) {
  const entries = new Map<string, Person & { channels: Contact[] }>();
  for (const person of [
    ...(d.people ?? []),
    ...d.facts.flatMap(legacyPerson),
  ]) {
    if (
      person.name.trim() &&
      person.sourceUrl &&
      person.quote
    ) {
      const key = normalize(person.name);
      const role = historicalPersonRole(
        d.facts,
        person.name,
        person.role,
        person.sourceUrl,
      ) ? "" : person.role;
      const previous = entries.get(key);
      if (previous && (previous.role || !role)) continue;
      entries.set(key, {
        ...person,
        role,
        channels: [],
      });
    }
  }
  for (const c of d.contacts) {
    if (
      c.kind !== "person" ||
      !c.name.trim() ||
      !c.channel ||
      genericMailbox.test(c.channel.trim()) ||
      contactNeedsVerification(c) ||
      (!c.status.startsWith("来源已披露") && historicalPersonRole(d.facts, c.name, c.role, c.sourceUrl))
    )
      continue;
    const key = normalize(c.name);
    const entry = entries.get(key) ?? {
      name: c.name,
      role: c.role,
      sourceUrl: c.sourceUrl,
      channels: [],
    };
    if (!entry.role && c.role) {
      entry.role = c.role;
      entry.sourceUrl = c.sourceUrl;
    }
    if (!entry.channels.some((channel) => normalize(channel.channel) === normalize(c.channel)))
      entry.channels.push(c);
    entries.set(key, entry);
  }
  return [...entries.values()].sort(
    (a, b) =>
      Number(b.channels.some(isDirect)) - Number(a.channels.some(isDirect)) ||
      Number(priorityRole.test(b.role)) - Number(priorityRole.test(a.role)),
  );
}


const keyRole = /董事|总裁|首席|创始人|厂长|总经理|副总|负责人|经理|主管|总监|\b(?:CEO|COO|CFO|director|diretor|directeur|directrice|diretora|administrador[a]?|president|président|presidente|chairman|manager|gerente|(?:co[- ]?)?g[ée]rant(?:e|s|es)?|board member|managing member|legal representative|owner|founder|head|responsable|responsável)\b/iu;
const nonKeyRole = /助理|实习|前台|普通职员|技术员|操作员|\b(?:assistant|assistente|intern|trainee|receptionist|analyst|analista|technician|técnico|technicien|clerk|operator)\b/iu;

const sharedKeyMailbox = /^(?:admin|achats?|procurement|purchasing|support|recrute|hr|finance|marketing|service)[._+0-9-]*@/iu;
const contactValueKey = (value: string) => /^\+?[\d ().–-]{7,}$/u.test(value.trim())
  ? value.replace(/\D/gu, "") : normalize(value);

export function keyContactStatusLabel(d: Dossier) {
  const selected = d.keyContacts;
  if (!selected) return "";
  const state: Record<typeof selected.specialist, string> = {
    not_needed: "",
    completed: "",
    not_started: "专项待补查",
    timed_out: "专项到时限，保留已核资料",
    format_error: "专项回执格式或主体有误",
    interrupted: "专项未完成",
    policy_blocked: "专项受限，保留已核资料",
    unverified_sources: "专项已返回，来源或主体未能核实",
  };
  const evidence = displayedKeyContacts(d).some(person => person.channels.length)
    ? "已核实公开个人直联"
    : selected.directStatus === "transfer" ? "有明确企业转接渠道，暂无本人直联"
    : selected.directStatus === "not_publicly_found" ? "已核来源未见公开个人直联" : "";
  return [evidence, state[selected.specialist]].filter(Boolean).join(" · ");
}

export function displayedKeyContacts(d: Dossier) {
  const selection = d.keyContacts;
  const candidates = selection
    ? selection.status === "found" ? selection.people : []
    : dossierPeople(d);
  const officeChannels = new Set(d.contacts.filter(c => c.kind !== "person").map(c => contactValueKey(c.channel)));
  const seen = new Set<string>();
  const people = [];
  for (const person of candidates) {
    const name = normalize(person.name);
    if (!name || seen.has(name) || !person.role.trim() || nonKeyRole.test(person.role) ||
      historicalRole.test(person.role) ||
      (selection ? !person.sourceUrl || !person.quote : !keyRole.test(person.role))) continue;
    const channels = person.channels.filter(c =>
      c.kind === "person" && normalize(c.name) === name && c.sourceUrl &&
      isDirect(c) && !genericMailbox.test(c.channel.trim()) &&
      !sharedKeyMailbox.test(c.channel.trim()) && !contactNeedsVerification(c) &&
      !officeChannels.has(contactValueKey(c.channel)));
    people.push({...person, channels});
    seen.add(name);
    if (people.length === 2) break;
  }
  return people;
}

export function displayedOtherWorkContacts(d: Dossier) {
  const keys = new Set(displayedKeyContacts(d).flatMap(person =>
    person.channels.map(channel => normalize(person.name) + "|" + contactValueKey(channel.channel))));
  const offices = new Set(d.contacts.filter(c => c.kind !== "person").map(c => contactValueKey(c.channel)));
  return dossierPeople(d).flatMap(person => person.channels.filter(c =>
    isDirect(c) && c.sourceUrl && !contactNeedsVerification(c) && contactPriority(c) < 3 &&
    !sharedKeyMailbox.test(c.channel.trim()) && !offices.has(contactValueKey(c.channel)) &&
    !keys.has(normalize(person.name) + "|" + contactValueKey(c.channel)),
  ).map(channel => ({ ...channel, name: person.name, role: person.role })));
}

export function contactPriority(
  c: Pick<Contact, "role" | "name" | "channel" | "kind">,
) {
  const role =
    c.kind === "general" ? c.role.replace(/税务登记/g, "登记") : c.role;
  const context = [
    role,
    c.kind === "department" ? c.name : "",
    c.channel.split("@")[0],
  ].join(" ");
  if (
    restricted.test(context) ||
    /@[^/\s@]*(?:contab|accountan)/i.test(c.channel)
  )
    return 3;
  if (commercial.test(context) || commercial.test(c.channel)) return 0;
  return c.kind === "general" ? 1 : 2;
}

export function profileTags(tags: string[]) {
  const gradeTag =
    /^(?:(?:客户|开发)?(?:等级|评级|分级)\s*[:：]?\s*)?(?:(?:AA|A|B|C1|C)(?:\s*[级类档])?(?:客户)?(?:[\s(（：:/-]*(?:优先开发|常规开发|优先|重点|常规|观察|待评估|待核实|待核)[)）]?)?|(?:优先开发|常规开发|观察|待评估)(?:客户)?)$/i;
  return [
    ...new Set(
      tags.map((tag) => tag.trim()).filter((tag) => tag && !gradeTag.test(tag)),
    ),
  ];
}

const notOperating = new RegExp(rules.notOperating, "iu");
const projectClaim = new RegExp(rules.projectClaim, "iu");
const activityClaim = new RegExp(
  rules.projectClaim + "|" + rules.activityClaim + "|" + rules.actualProduction,
  "iu",
);
const genericWord = new RegExp(rules.genericCompanyWord, "iu");
const escapePattern = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const factoryQualityRecord = new RegExp(rules.factoryQualityRecord, "iu");
const factoryRecordMonth = new RegExp(rules.factoryRecordMonth, "iu");
const sourceHost = (source: string) => URL.canParse(source) ? new URL(source).hostname.replace(/^www\./u, "") : "";

function documentedFactoryOutput(fact: Dossier["facts"][number], identityFacts: Dossier["facts"]) {
  const code = factoryQualityRecord.exec(fact.quote)?.[1];
  const host = sourceHost(fact.sourceUrl);
  const month = factoryRecordMonth.exec(fact.quote);
  if (!code || !host || !month) return false;
  const number = rules.factoryRecordMonths.indexOf(normalize(month[1]).replace(/\p{M}/gu, "")) + 1;
  if (!number || !fact.eventDate.startsWith(`${month[2]}-${String(number).padStart(2, "0")}`)) return false;
  const facility = new RegExp(`\\b${code}\\s*[-–]\\s*F[ÁA]BRICA\\b`, "iu");
  return identityFacts.some(identity => identity.kind === "fact" && identity.category === "主体与地点" &&
    sourceHost(identity.sourceUrl) === host && facility.test(identity.quote));
}

export function recentOperatingFact(
  d: Pick<Dossier, "name" | "aliases" | "facts">,
  today = new Date(),
) {
  const day = today.toISOString().slice(0, 10);
  const cutoff = String(Number(day.slice(0, 4)) - 2) + day.slice(4);
  const names = [d.name, ...d.aliases].flatMap((name) => {
    const words = (name.match(/[A-Za-zÀ-ÿ一-龥]+/gu) ?? []).filter(
      (word) => !genericWord.test(word),
    );
    const brand = words.length === 1 && words[0].length >= 4 ? words[0] : "";
    return [name.trim(), brand].filter(Boolean).map(escapePattern);
  });
  const subject = "(?:" + names.join("|") + ")";
  const action = "(?:" + rules.projectQuote + ")";
  const namedEvent = new RegExp(
    "(?:^|[^A-Za-zÀ-ÿ])" +
      subject +
      rules.subjectToEvent +
      action +
      "|" +
      rules.passiveProject +
      subject +
      "(?![A-Za-zÀ-ÿ])",
    "iu",
  );
  return d.facts
    .filter((f) => {
      if (
        f.kind !== "fact" ||
        !f.sourceUrl ||
        !f.quote ||
        notOperating.test(f.claim + " " + f.quote)
      )
        return false;
      if (!/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/u.test(f.eventDate)) return false;
      const date = (f.eventDate + "-01-01").slice(0, 10);
      const parsed = new Date(date + "T00:00:00Z");
      if (
        Number.isNaN(parsed.valueOf()) ||
        parsed.toISOString().slice(0, 10) !== date ||
        date < cutoff ||
        date > day
      )
        return false;
      return (
        (f.category === "相关业务活跃" &&
          (activityClaim.test(f.claim + " " + f.quote) || documentedFactoryOutput(f, d.facts))) ||
        (f.category === "项目与采购角色" &&
          names.length > 0 &&
          projectClaim.test(f.claim) &&
          namedEvent.test(f.quote))
      );
    })
    .sort((a, b) => b.eventDate.localeCompare(a.eventDate))[0];
}

/** Publicly disclosed operations support display; independent scoring uses recentOperatingFact. */
export function displayedOperatingFact(d: Dossier, today = new Date()) {
  const actualProduction = new RegExp(rules.actualProduction, "iu");
  const reported = (d.disclosures ?? []).flatMap((item): Dossier["facts"] =>
    item.field === "activity" && actualProduction.test(item.quote) ? [{
      kind: "fact", category: "相关业务活跃", claim: item.purpose || item.value,
      quote: item.quote, eventDate: item.eventDate ?? item.date, sourceUrl: item.sourceUrl,
    }] : []);
  const independent = recentOperatingFact(d, today);
  const publicReport = recentOperatingFact({ ...d, facts: reported }, today);
  const activity = publicReport && (!independent || independent.eventDate < publicReport.eventDate)
    ? { ...publicReport, disclosed: true }
    : independent && { ...independent, disclosed: false };
  const day = today.toISOString().slice(0, 10);
  const cutoff = String(Number(day.slice(0, 4)) - 2) + day.slice(4);
  const site = d.discoveryResult?.facilities?.filter(item => item.status === "operating" &&
    item.verification && item.operatorQuote && item.sourceUrl &&
    /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/u.test(item.date) &&
    (item.date + "-01-01").slice(0, 10) >= cutoff &&
    (item.date + "-01-01").slice(0, 10) <= day)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  const challenged = d.discoveryResult?.facilities?.some(item => item.statusReason);
  if (challenged && !site) return undefined;
  return site && (challenged || !activity || site.date >= activity.eventDate)
    ? { kind: "fact" as const, category: "相关业务活跃" as const, claim: site.site + "有实际生产或运营原文",
        quote: site.quote, sourceUrl: site.sourceUrl, eventDate: site.date, disclosed: false }
    : activity;
}

export function qualifiedContactFindings(d: Dossier) {
  return (d.fieldAudit ?? []).flatMap(item => {
    if (item.status !== "已查未找到" || item.field === "地址") return [];
    const review = [item.second, item.first].find(round =>
      round?.outcome === "已查未找到" && round.detail.trim() && round.attempts.length > 0);
    return review ? [{ field: item.field, detail: review.detail, attempts: review.attempts }] : [];
  });
}
