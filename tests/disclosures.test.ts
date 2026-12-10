import { test } from "node:test";
import assert from "node:assert/strict";
import { admitDisclosures, disclosedDossier, receiptDisclosures } from "../src/disclosures";
import { mergeContactFollowup as historicalFollowup, auditContactFields as historicalAudit } from "../src/historical-research/contact-followup";
import { auditContactFields, mergeContactFollowup } from "../src/contact-followup";
import { customerGrade } from "../src/customer-grade";
import { contactPriority, displayedOperatingFact, dossierPeople, recentOperatingFact } from "../src/dossier-presentation";
import { enterpriseRating } from "../src/enterprise-rating";
import { retainResearchLeads } from "../src/worker";
import { researchProgress } from "../src/research-progress";
import { contactFollowupSchema, prepareDossier, researchDossierSchema, type Disclosure, type Dossier } from "../src/domain";

const source = "https://caldera.example/contact";
const subject = "Caldera Concreto Ltda";
const fixture = () => prepareDossier({
  name: subject, aliases: ["Caldera Concreto"], country: "巴西", city: "", website: "", identityEvidence: "公开资料",
  business: "", fit: "", match: "pending", depth: "incomplete", addresses: [], contacts: [], size: "", activity: "",
  lastActivityDate: "", procurementRole: "", opportunity: "", score: null, grade: "待评估", reasons: [], tags: [],
  suggestion: "", facts: [], gaps: [],
});
const proposal = (field: Disclosure["field"], value: string, quote: string, extra: Partial<Disclosure> = {}): Disclosure =>
  ({ field, value, quote, subject, name: "", purpose: "", date: "", sourceUrl: source, originalRead: true, ...extra });

test("separates dated operations, project developments and recruitment in source-backed report receipts", () => {
  const fact = (quote: string, date: string) => ({
    kind: "fact", claim: quote, quote, category: "相关业务活跃", eventDate: date, sourceUrl: source,
  });
  const hiring = `Usine ${subject} · Envoyez votre CV à : jobs@caldera.example`;
  const first = researchDossierSchema.parse({
    ...fixture(), people: [], websiteEvidence: { sourceUrl: "", quote: "" }, opportunityBasis: null,
    assessmentQuotes: [], sourceReads: [{ url: source, outcome: "read", detail: "发行人报告正文" }],
    disclosures: [proposal("office", "jobs@caldera.example", hiring)],
    facts: [
      fact(`During October 2025, ${subject} produced its first clinker at the factory.`, "2025-10"),
      fact(`${subject} began work on a second grinding plant with foundation works completed.`, "2026-06-03"),
      fact(`Sales of cement from ${subject} are expected to reach 90,000 tonnes.`, "2026-06-01"),
      fact("Unrelated Cement produced its first clinker in July.", "2026-07"),
    ],
  });
  const d = fixture();
  const disclosures = receiptDisclosures(d, first, new Map());
  admitDisclosures(d, [...(first.disclosures ?? []), ...disclosures], new Map());
  assert.deepEqual(disclosures.map(item => [item.field, item.date, item.eventDate]),
    [["activity", "", "2025-10"], ["project", "", "2026-06-03"], ["profileFact", "", "2026-06-01"]]);
  assert.match(disclosures[2].quote, /expected to reach/u);
  assert.ok(!disclosures.some(item=>item.quote.includes("Unrelated Cement")));
  const now = new Date("2026-12-04");
  assert.equal(recentOperatingFact(d, now), undefined);
  assert.deepEqual([displayedOperatingFact(d, now)?.eventDate, displayedOperatingFact(d, now)?.disclosed], ["2025-10", true]);
  assert.equal(contactPriority(disclosedDossier(d).contacts[0]), 3);
  assert.deepEqual(dossierPeople(disclosedDossier(d)), []);
  assert.deepEqual(receiptDisclosures(fixture(), { ...first, sourceReads: [] }, new Map()), []);
});

test("keeps a registered office from an independently read, company-bound register field", () => {
  const address="Pinnacle House, Caldera Quarry, Derby, England, DE73 8AP";
  const label="Registered office address";
  const proposed=proposal("address",address,address,{purpose:"注册地址",entityQuote:subject,contextQuote:label});
  const page={url:source,title:subject,text:[subject,label,address].join("\n"),links:[]};
  assert.equal(admitDisclosures(fixture(),[proposed],new Map([[source,page]])).disclosures?.[0]?.value,address);
  assert.deepEqual(admitDisclosures(fixture(),[{...proposed,purpose:"实际厂址"}],new Map([[source,page]])).disclosures,[]);
  assert.deepEqual(admitDisclosures(fixture(),[proposed],new Map()).disclosures,[]);
  assert.deepEqual(admitDisclosures(fixture(),[proposed],new Map([[source,{...page,text:page.text.replace(label,"Delivery point")}]])).disclosures,[]);
});

test("source-disclosed values survive a failed independent read and round-two omission, with no shared or private contact", () => {
  const addr = proposal("address", "Avenida das Oficinas 42", subject + " · Sede: Avenida das Oficinas 42");
  const brand = proposal("brandWebsite", "https://caldera.example/", "Caldera Concreto | Concreto Usinado", { subject: "Caldera Concreto" });
  const work = proposal("workPhone", "(47) 3346-1001", subject + " · Joana Vale · Compras · Telefone comercial: (47) 3346-1001",
    { name: "Joana Vale", purpose: "采购业务联系", date: "2026-04-01" });
  const office = proposal("office", "(47) 3346-1000", subject + " · Contato geral: (47) 3346-1000");
  const shared = { ...work, value: office.value, quote: work.quote.replace(work.value, office.value) };
  const privateChannel = { ...work, quote: work.quote.replace("Telefone comercial", "Telefone pessoal") };
  const badSubject = { ...work, value: "joana@caldera.example", field: "workEmail" as const,
    quote: "Different Corp · Joana Vale · Sales · joana@caldera.example" };
  const guessed = { ...proposal("workEmail", "joana@caldera.example", subject + " · Joana Vale · Compras",
    { name: "Joana Vale" }) };
  const first = researchDossierSchema.parse({ ...fixture(), people: [], websiteEvidence: { sourceUrl: "", quote: "" },
    opportunityBasis: null, assessmentQuotes: [], disclosures: [addr, work, privateChannel, brand, office, shared, badSubject, guessed] });
  const merged = mergeContactFollowup(first, fixture(), contactFollowupSchema.parse({
    addresses: [], contacts: [], facts: [], people: [], website: "", websiteEvidence: { sourceUrl: "", quote: "" },
    reviews: [{ url: source, outcome: "blocked", detail: "读取超时" }], reassessment: null,
  }));
  const d = admitDisclosures(fixture(), merged.disclosures ?? [], new Map());
  assert.deepEqual(d.disclosures?.map(f => f.field), ["brandWebsite", "address", "workPhone", "office"]);
  assert.equal(d.website, "");
  assert.equal(d.contacts.length, 0);
  assert.equal(disclosedDossier(d).website, brand.value);
  assert.equal(disclosedDossier(d).addresses[0].address, addr.value);
  assert.deepEqual(dossierPeople(disclosedDossier(d)).map(p => [p.name, p.role, p.channels[0].channel]),
    [["Joana Vale", "", work.value]]);
  assert.equal(auditContactFields(d).find(f => f.field === "个人工作电话")?.status, "来源已披露");
  assert.notEqual(auditContactFields(d).find(f => f.field === "现任职位")?.status, "来源已披露");
  const contradicted = admitDisclosures(fixture(), [work], new Map([[source, { text: "Page does not publish this field." }]]));
  assert.equal(contradicted.disclosures?.length, 0);
  const conflict = fixture();
  conflict.gaps.push({ category: "主体与地点", status: "信息冲突", detail: "未能明确实际法人", attempts: [] });
  assert.deepEqual(admitDisclosures(conflict, [addr, brand], new Map()).disclosures?.map(f => f.field), ["brandWebsite"]);
});

test("company grade follows sourced scale and related business independently of project data", () => {
  const facts = (quote: string, category: Dossier["facts"][number]["category"] = "体量与设施") =>
    ({ kind: "fact" as const, category, quote, claim: quote, sourceUrl: source, eventDate: "" });
  const business = facts("Caldera Concreto Ltda produz concreto usinado", "业务与设备场景");
  const ranks = [
    ["opera 19 usinas", "AA"], ["opera 5 usinas", "A"], ["opera 3 centrais", "B"],
    ["opera 1 usina industrial", "C"], ["conta com 140 empregados", "B"], ["conta com 12 empregados", "C"],
  ];
  for (const [scale, grade] of ranks) {
    const d = { ...fixture(), facts: [business, facts(scale)] };
    d.enterpriseRating = enterpriseRating(d);
    assert.equal(customerGrade(d), grade, scale);
    assert.deepEqual(d.enterpriseRating.sources, [source]);
    assert.equal(d.purchaseAssessment, undefined);
  }
  assert.equal(enterpriseRating({ ...fixture(), facts: [facts("规模 40 人，生产混凝土")] }).grade, "C");
  const icibra = facts("Porte MÉDIA EMPRESA\nNúmero de empregados 53");
  const uau = { ...facts("Empregador: 05.353.326/0001-16 / Quant. de Trabalhadores Ativos em 30/06/2025: 105"),
    eventDate: "2025-06-30" };
  for (const [fact, count] of [[icibra, 53], [uau, 105]] as const) {
    const d = { ...fixture(), facts: [business, fact] };
    d.enterpriseRating = enterpriseRating(d);
    assert.equal(customerGrade(d), "B");
    assert.match(d.enterpriseRating.reason, new RegExp(`${count} 名员工`));
    if (fact.eventDate) assert.ok(d.enterpriseRating.reason.includes(fact.eventDate));
  }
  for (const quote of ["Quant. de Trabalhadores Ativos em 30/06/2025", "Número de empregados: 05.353.326/0001-16", "Número de empregados 30/06/2025"])
    assert.equal(enterpriseRating({ ...fixture(), facts: [business, facts(quote)] }).grade, "C1", quote);
  const conflict = { ...fixture(), facts: [business, uau] };
  conflict.gaps.push({ category: "体量与设施", status: "信息冲突", detail: "统计范围不一致", attempts: [] });
  assert.equal(enterpriseRating(conflict).grade, "C1");
  assert.equal(enterpriseRating({ ...fixture(), facts: [business] }).grade, "C1");
  assert.equal(enterpriseRating(fixture()).grade, "C1");
});

test("production follow-up keeps original read receipts for factual business, size and an office email", () => {
  const d = fixture();
  const earlier = "https://caldera.example/about";
  const first = researchDossierSchema.parse({ ...d, people: [], assessmentQuotes: [], opportunityBasis: null,
    website: "https://caldera.example/", websiteEvidence: { sourceUrl: earlier, quote: `${subject} · CNPJ 01.234.567/0001-00` },
    sourceReads: [{ url: earlier, outcome: "read", detail: "原文" }] });
  const evidence = (category: Dossier["facts"][number]["category"], quote: string) =>
    ({ category, quote, kind: "fact", claim: quote, sourceUrl: source, eventDate: "" });
  const addressed = "vendas@caldera.example";
  const followup = contactFollowupSchema.parse({ addresses: [], people: [], website: "", websiteEvidence: { sourceUrl: "", quote: "" },
    contacts: [{ kind: "general", name: "", role: "Vendas", channel: addressed, sourceUrl: source, status: "公开商务" }],
    facts: [evidence("联系渠道", `${subject} · Vendas: ${addressed}`),
      evidence("业务与设备场景", `${subject} fabrica cimento`),
      evidence("体量与设施", `${subject} opera 2 unidades industriais`)],
    reviews: [{ url: source, outcome: "read", detail: "原文" }], reassessment: null });
  const combined = historicalFollowup(first, d, followup);
  assert.deepEqual(combined.sourceReads?.map(r => r.url), [earlier, source]);
  assert.equal(combined.websiteReceipts?.[0]?.sourceUrl, earlier);
  admitDisclosures(d, receiptDisclosures(d, combined, new Map()), new Map());
  d.enterpriseRating = enterpriseRating(d);
  assert.equal(customerGrade({ ...d, discoveryResult: { status: "source-supported", evidence: [] } }), "B");
  assert.equal(historicalAudit(d).find(f => f.field === "企业邮箱")?.status, "来源已披露");
  assert.equal(disclosedDossier(d).contacts[0]?.channel, addressed);
});

test("a conflicting street number leaves source-supported French corporate website and commercial desk available", () => {
  const d = fixture();
  const root = "https://caldera.example/";
  const town = proposal("address", "Route Commune de Tah", subject + " / Siège social : Route Commune de Tah");
  const site = proposal("website", root, subject + " · RC 233893");
  const sales = proposal("office", "+212 528 98 04 37", subject + " · Téléphone du service commercial : +212 528 98 04 37",
    { purpose: "Service commercial" });
  d.gaps.push({ category: "主体与地点", status: "信息冲突", detail: "厂站和城镇一致，具体道路编号待核。", attempts: [] });
  admitDisclosures(d, [town, site, sales], new Map());
  const display = disclosedDossier(d);
  assert.equal(display.website, root);
  assert.equal(display.addresses.length, 0);
  assert.equal(display.contacts[0].role, "Service commercial");
  assert.equal(display.contacts[0].kind, "department");
});

test("first and second receipts normalize source-only brand, role and distinct channels while shared office stays separate", () => {
  const d = fixture();
  const home = "https://caldera.example/";
  const alternate = "https://another.example/";
  const name = "Joana Vale";
  const role = "Gerente de Compras";
  const workEmail = "joana@caldera.example";
  const workPhone = "(47) 3346-1001";
  const sharedPhone = "(47) 3346-1000";
  const brandQuote = "Caldera Concreto | Concreto Usinado";
  const company = { name: d.name, website: home, reason: "" };
  const personQuote = `${subject}\n${name} — ${role}`;
  const quote = `${personQuote}\nTelefone comercial: ${workPhone}; E-mail comercial: ${workEmail}`;
  const first = researchDossierSchema.parse({
    ...d, website: home, websiteEvidence: { sourceUrl: home, quote: brandQuote },
    sourceReads: [{ url: home, outcome: "read", detail: "原站标题已读" }],
    people: [{ name, role, sourceUrl: source, quote: personQuote }],
    contacts: [{ name, role, channel: workPhone, kind: "person", sourceUrl: source, status: "现任待核" }],
    facts: [{ kind: "fact", category: "联系渠道", claim: "岗位与渠道", sourceUrl: source, quote, eventDate: "" }],
    opportunityBasis: null, assessmentQuotes: [],
  });
  const followup = contactFollowupSchema.parse({
    website: alternate, websiteEvidence: { sourceUrl: alternate, quote: "Unaffiliated operator" },
    addresses: [], people: [], contacts: [
      { name, role, channel: sharedPhone, kind: "person", status: "公开", sourceUrl: source },
      { name: "", role: "商务总机", channel: sharedPhone, kind: "general", status: "公开", sourceUrl: source },
    ], facts: [{ kind: "fact", category: "联系渠道", claim: "接线", sourceUrl: source,
      quote: `${subject} · ${name} · ${role} · Telefone geral: ${sharedPhone}`, eventDate: "" }],
    reviews: [{ url: source, outcome: "read", detail: "实际读到联系人和公共电话" }], reassessment: null,
  });
  const issues: string[] = [];
  retainResearchLeads(d, mergeContactFollowup(first, d, followup), company,
    new Map([[home, { url: home, title: "Caldera Concreto - Concreto Usinado", text: "", links: [] }]]),
    issue => issues.push(issue.reason));
  const publicView = disclosedDossier(d);
  assert.equal(publicView.website, home);
  assert.deepEqual(dossierPeople(publicView).map(p => [p.name, p.role, p.channels.map(c => c.channel).sort()]),
    [[name, role, [workPhone, workEmail].sort()]]);
  assert.ok(publicView.contacts.some(c => c.channel === sharedPhone && c.kind !== "person"));
  assert.ok(issues.length);
  const audit = auditContactFields(d);
  assert.equal(audit.find(f => f.field === "现任职位")?.status, "来源已披露");
  assert.deepEqual(researchProgress([], [{ dossier: d }]).evidence, {
    dossiersWithGaps: 1, pendingMatch: 1, websiteMissing: 0, websiteIndependentlyVerified: 0,
    noDirectContact: 0, noVerifiedDirectContact: 1,
  });
  const oldRole = proposal("role", role, quote, { name, date: "2019-09-01" });
  assert.equal(admitDisclosures(fixture(), [oldRole], new Map()).disclosures?.length, 0);
});
