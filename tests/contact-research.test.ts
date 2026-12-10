import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { agent } from "../src/agent";
import { discoveryDossier, discoveryIntent } from "../src/company-discovery";
import { buildContactCandidates, contactSubjectStatus } from "../src/contact-research";
import { renderResearchCards } from "../src/core-report";
import { migrate, openDB } from "../src/db";
import { disclosedDossier } from "../src/disclosures";
import { dossierPeople } from "../src/dossier-presentation";
import { companyDiscoveryAgentSchema, contactFollowupSchema, inputSchema, keyContactFollowupSchema, researchDossierSchema, type Dossier } from "../src/domain";
import { researchProgress } from "../src/research-progress";
import { Store } from "../src/store";
import { Worker } from "../src/worker";

for (const mode of ["contacts", "discover_contacts"] as const)
test(`${mode} uses the same task for both contact rounds and delivers separated business channels`, async () => {
  const db = await openDB(":memory:");
  const dir = await mkdtemp(join(tmpdir(), "agico-contact-research-"));
  try {
    await migrate(db);
    const store = new Store(db);
    const baseInput = { country: "隔离市场", product: "工业泵", minutes: 20, target: 2 };
    const site = "https://alpine-plant.example/";
    const url = site + "contact";
    const permit = "https://public-license.example/plant-164";
    const alpha = "Alpine Plant Ltd";
    const other = "Orchard Services Ltd";
    const person = "Ana Testadora";
    const role = "Gerente comercial";
    const direct = "ana@alpine-plant.example";
    const directPhone = "+1 202 555 0117";
    const desk = "sales@alpine-plant.example";
    const switchboard = "+1 202 555 0114";
    const address = "41 Equipment Avenue, Northport";
    const quote = `${alpha} – official website ${site} – plant address ${address}. Sales office ${desk}, telephone ${switchboard}.`;
    const card = (name: string, city: string) => discoveryDossier(inputSchema.parse(baseInput), {
      name, website: "", location: city, reason: "Archived company activity",
      discoveryRecord: { legalName: name, registry: "Trade register", registrationId: "",
        evidence: [{ sourceUrl: permit, quote: name + " industrial operations", basis: "original", supports: "both" }] },
    }, name, false);
    const origin = mode === "contacts" ? await store.create("contact-origin-fixture", baseInput) : undefined;
    if (origin) {
      await store.save(origin.id, card(alpha, "Northport"));
      await store.save(origin.id, card(other, ""));
      await store.finish(origin.id, "completed", "fixture discovery");
    }
    const before = origin ? await store.cards(origin.id) : [];
    const input = { ...baseInput, mode, ...(origin ? { sourceRunId: origin.id } : {}) };
    const run = await store.create("contact-research-fixture", input);
    assert.equal((await store.create("contact-research-fixture", input)).id, run.id);
    const manual = { ...baseInput, mode: "contacts",
      contactCompanies: [{ name: alpha, location: "Northport", website: site }] };
    if (origin) {
      const queued = await store.create("manual-contact-idempotent", manual);
      assert.equal((await store.create("manual-contact-idempotent", manual)).id, queued.id);
    }
    const phases: string[] = [];
    const submit: typeof agent = async (prompt, schema, _signal, _event, options) => {
      if (Object.is(schema, companyDiscoveryAgentSchema)) {
        assert.equal(mode, "discover_contacts");
        phases.push("discover");
        return schema.parse({
          candidates: [alpha, alpha, other].map((name, index) => ({
            name, website: "", location: index === 0 ? "Northport" : index === 1 ? "Bayton" : "", reason: "Archived company activity",
            lead: null, discoveryRecord: { legalName: name, registry: "Fixture trade register",
              registrationId: name === alpha ? "R-44118" : "R-44119",
              evidence: [{ sourceUrl: permit, quote: name + (name === alpha ? " R-44118" : " R-44119") + " industrial operations",
                basis: "original", supports: "both" }] },
          })), coverage: "isolated operator register", queries: ["operator register"], nextSteps: [], sourceReports: [],
        });
      }
      assert.equal(options?.delegateCompany, true);
      if (Object.is(schema, keyContactFollowupSchema)) {
        phases.push(`${other}:specialist`);
        const subject = origin ? other : "Unrelated Carrier Ltd";
        return schema.parse({ subject, people: [], contacts: [], addresses: [], facts: [], website: "",
          websiteEvidence: { sourceUrl: "", quote: "" }, reviews: [], reassessment: null });
      }
      const first = Object.is(schema, researchDossierSchema);
      assert.match(prompt, /商务联系信息/u);
      assert.match(prompt, /个人工作邮箱/u);
      const target = prompt.includes(alpha) ? alpha : other;
      phases.push(`${target}:${first ? "first" : "second"}`);
      const item = (field: string, value: string, sourceUrl: string, excerpt: string, name = "") => ({
        field, value, subject: alpha, name, purpose: "Contato comercial público", date: "", sourceUrl,
        quote: excerpt, originalRead: true,
      });
      if (first) return schema.parse({
        name: target === alpha || origin ? target : "Unrelated Carrier Ltd",
        country: baseInput.country, city: target === alpha ? "Northport" : "",
        aliases: [], website: "", websiteEvidence: { sourceUrl: "", quote: "" }, match: "pending", depth: "incomplete",
        identityEvidence: "", business: "", fit: "", addresses: [], contacts: [], people: [], facts: [], gaps: [],
        size: "", activity: "", lastActivityDate: "", procurementRole: "", opportunity: "", opportunityBasis: null,
        score: null, grade: "待评估", assessmentQuotes: [], reasons: [], tags: [], suggestion: "",
        disclosures: target === alpha ? [item("website", site, url, quote), item("address", address, url, quote),
          item("office", desk, url, quote), item("office", switchboard, url, quote)] : [],
      });
      assert.equal(schema, contactFollowupSchema);
      assert.match(prompt, /发布方许可、公告或采购附件/u);
      const directQuote = `${alpha} | Contato comercial: ${person} | ${role} | E-mail comercial: ${direct} | Telefone comercial direto: ${directPhone}`;
      return schema.parse({
        website: "", websiteEvidence: { sourceUrl: "", quote: "" }, people: [], contacts: [], addresses: [], facts: [],
        reviews: [], reassessment: null, disclosures: target === alpha ? [
          item("person", person, permit, directQuote, person), item("role", role, permit, directQuote, person),
          item("workEmail", direct, permit, directQuote, person),
          item("workPhone", directPhone, permit, directQuote, person),
          item("workPhone", switchboard, url, `${quote} Contato comercial: ${person}`, person),
        ] : [],
      });
    };
    const worker = new Worker(store, null, undefined, undefined, 1, submit);
    await worker.tick(run.id);
    const events = await store.events(run.id) as Parameters<typeof researchProgress>[0];
    assert.deepEqual(phases.sort(), [`${alpha}:first`, `${alpha}:second`, `${other}:first`, `${other}:second`,
      `${other}:specialist`, ...(origin ? [] : ["discover"])].sort(),
      JSON.stringify(events.filter(e => e.kind === "customer_error" || e.kind === "source_review_error")));
    const cards = await store.cards(run.id) as { id: string; dossier: Dossier }[];
    const after = await store.run(run.id);
    // Both dossiers are delivered. In discovery mode only the source-bound
    // identity counts toward the target when the other receipt names a third party.
    assert.equal(after.status, origin ? "completed" : "partial",
      after.summary + JSON.stringify(events.filter(e => e.kind === "customer_error" || e.kind === "source_review_error")));
    if (!origin) assert.match(after.summary,/去重计入目标 1\/2 家/u);
    assert.equal(cards.length, 2);
    if (origin) {
      assert.equal(cards.find(c => c.dossier.name === alpha)?.id,
        before.find(c => (c.dossier as Dossier).name === alpha)?.id);
      assert.deepEqual(await store.cards(origin.id), before);
    } else {
      assert.deepEqual((await store.listRuns()).map(row => row.id), [run.id]);
      assert.ok(cards.every(c => c.dossier.discoveryResult?.evidence[0]?.sourceUrl === permit));
      assert.ok(cards.find(c => c.dossier.name === other)?.dossier.tags.includes("商务联系归属待确认"));
      assert.ok(events.some(event => event.kind === "contact_subject_unresolved"));
    }
    const display = disclosedDossier(cards.find(c => c.dossier.name === alpha)!.dossier);
    assert.equal(display.keyContacts?.status, "found");
    assert.equal(display.keyContacts?.specialist, "not_needed");
    assert.equal(display.website, site);
    assert.equal(display.addresses[0]?.address, address);
    const keyContact = dossierPeople(display).find(record => record.name === person);
    assert.equal(keyContact?.role, role);
    assert.deepEqual(keyContact?.channels.map(channel => channel.channel).sort(), [direct, directPhone].sort());
    assert.ok(display.contacts.some(item => item.kind !== "person" && item.channel === desk));
    const progress = researchProgress(events, cards);
    assert.deepEqual([progress.discovered, progress.firstSubmitted, progress.secondCompleted], [2, 2, 2]);
    assert.equal(progress.evidence.noDirectContact, 1);
    await worker.tick(run.id);
    assert.equal(phases.length, origin ? 5 : 6);
    assert.ok(renderResearchCards(run.id, input.country, after.summary, cards).includes(direct));

    const json = join(dir, "contact-review.json");
    await writeFile(json, JSON.stringify({ run: after, cards, events }));
    execFileSync(process.env.PYTHON || "python", ["scripts/research-workbook.py", json]);
    execFileSync(process.env.PYTHON || "python", ["-c", `
from openpyxl import load_workbook
import sys
w = load_workbook(sys.argv[1])
assert len(w.sheetnames) == 2
sheet = w.worksheets[0]
rows = list(sheet.iter_rows(min_row=5, values_only=True))
assert len(rows) == 2
row = next(r for r in rows if r[1] == "${alpha}")
assert "${site}" in row[11] and "${address}" in row[12]
assert "${person}" in row[13] and "${role}" in row[14]
assert row[15] == "${direct}" and row[16] == "${directPhone}"
assert row[21] == "${desk}" and "${switchboard}" in row[22]
`, json.replace(/\.json$/u, ".xlsx")]);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("manually supplied identities deduplicate identical entries and retain same-name distinct locations", () => {
  assert.equal(buildContactCandidates([
    { name: "Nome Igual Ltd" }, { name: "Nome Igual Ltd", location: "Northport" },
    { name: "NOME IGUAL LTD", location: "Northport" }, { name: "Nome Igual Ltd", location: "Bayton" },
  ]).length, 2);
  assert.equal(inputSchema.safeParse({ country: "市场", product: "水泵", mode: "contacts" }).success, false);
});

test("default combined mode respects an explicit list-only request", () => {
  const input = (notes: string) => inputSchema.parse({ country: "市场", product: "水泵", mode: "discover_contacts", notes });
  assert.equal(discoveryIntent(input("只要企业名单，不要求采购或逐家深挖")).mode, "companies");
  assert.equal(discoveryIntent(input("只找适用公司，不需要设备采购")).mode, "deep");
  assert.equal(discoveryIntent(input("只要企业清单，但请核实联系人")).mode, "deep");
});

test("contact identity resolves sourced aliases and depot localities without accepting shared regions or another registrant", () => {
  const input = inputSchema.parse({ country: "隔离市场", product: "水泵" });
  const candidate = { name: "Arden Pumps", website: "", reason: "", location: "Northfield, Ohio (Plant A); Westport, Ohio (Depot)" };
  const base = discoveryDossier(input, candidate, "candidate", false);
  assert.equal(contactSubjectStatus(candidate, { ...base, city: "Westport, Ohio" }), "matched");
  assert.equal(contactSubjectStatus(candidate, { ...base, city: "Bayfield, Ohio" }), "pending");
  const registered = { ...base, name: "Arden Industrial Supply Ltd", aliases: [candidate.name], city: "Westport, Ohio" };
  assert.equal(contactSubjectStatus(candidate, registered), "pending");
  const direct = "https://fixture-registry.example/company";
  const fact = (quote: string) => ({ kind: "fact" as const, category: "主体与地点" as const, claim: "registered company",
    sourceUrl: direct, quote, eventDate: "" });
  const formal = fact("Legal name Arden Industrial Supply Ltd; trading as Arden Pumps in Westport, Ohio.");
  assert.equal(contactSubjectStatus(candidate, { ...registered, facts: [formal] }), "matched");
  const sameBrandDifferentEntity = { ...candidate, name: "Arden Pumps (CNPJ 12.345.678)" };
  const otherRegistration = fact("Arden Industrial Supply Ltd, CNPJ 12.345.679/0001-22");
  assert.equal(contactSubjectStatus(sameBrandDifferentEntity, { ...registered, facts: [otherRegistration] }), "conflict");
});

test("Portuguese discovery registration binds the brand, legal name and plant without exact display text", () => {
  const input = inputSchema.parse({ country: "葡萄牙", product: "陶瓷砖" });
  for (const sample of [
    { name: "RECER", legalName: "Recer – Indústria de Revestimentos Cerâmicos, S.A.", id: "500707472",
      discoveredLocation: "Oliveira do Bairro, Aveiro", city: "Oliveira do Bairro",
      link: "https://firmum.eu/empresa/500707472/acto/15142158",
      quote: "RECER-INDUSTRIA DE REVESTIMENTOS CERAMICOS S.A. · 500707472 · Livro de actos" },
    { name: "Revigrés", legalName: "Revigrés - Indústria de Revestimentos de Grés, Lda.", id: "500674035",
      discoveredLocation: "Vale do Grou, Águeda, Aveiro", city: "Águeda",
      link: "https://apambiente.pt/sites/default/files/_Clima/CELE/Listagem_Instalacoes/Tabela_NET_instala%C3%A7oes_abrangidas_CELE_2021_2030_2024_01_29.pdf#page=3",
      quote: "200 | Revigrés - Indústria de Revestimentos de Grés, Lda. | Revigrés - Indústria de Revestimentos de Grés, Lda. (Porcelanato) | 500674035" },
  ]) {
    const candidate = { name: sample.name, reason: "", location: sample.discoveredLocation, website: "",
      discoveryRecord: { legalName: sample.legalName, registry: "NIPC", registrationId: sample.id,
        evidence: [{ sourceUrl: "https://diretorio.fiz.co/setor/23312-fabricacao-de-ladrilhos",
          quote: sample.legalName + " NIPC: " + sample.id, basis: "original" as const, supports: "both" as const }] } };
    const base = discoveryDossier(input, candidate, sample.id, false);
    const fresh = { ...base, name: sample.legalName, aliases: [sample.name], city: sample.city };
    const proof = { kind: "fact" as const, category: "主体与地点" as const,
      claim: "登记法人", sourceUrl: sample.link, quote: sample.quote, eventDate: "" };
    assert.equal(contactSubjectStatus(candidate, { ...fresh, facts: [proof] }), "matched");
  }
});

test("the same sourced short brand and legal suffix bind at a short French locality, not another affiliate", () => {
  const input = inputSchema.parse({ country: "隔离地区", product: "工厂设备" });
  const candidate = { name: "Lumen Ciment", location: "Tah, Tarfaya", reason: "", website: "" };
  const base = discoveryDossier(input, candidate, "fixture", false);
  const d = { ...base, name: "LUMEN-CIMENT SA", city: "Tah, Tarfaya（厂站）；另一城市（总部）", aliases: ["Lumen Ciment"] };
  const source = { kind: "fact" as const, category: "主体与地点" as const, eventDate: "", sourceUrl: "https://issuer.example/legal",
    claim: "公开厂站原文", quote: "La société Lumen Ciment est basée au niveau de la commune de Tah." };
  assert.equal(contactSubjectStatus(candidate, d), "pending");
  assert.equal(contactSubjectStatus(candidate, { ...d, facts: [source] }), "matched");
  assert.equal(contactSubjectStatus({ ...candidate, name: "Lumen Ciment SARL" },
    { ...d, aliases: ["Lumen Ciment SARL"], facts: [source] }), "pending");
});

test("an expired combined task preserves admitted and queued discoveries with their source evidence", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const { id } = await store.create("combined-time-limit-fixture", {
      country: "隔离市场", product: "高压水泵", mode: "discover_contacts", target: 2,
    });
    const names = ["Agate Facilities Ltd", "Beryl Industries Ltd"];
    const url = "https://fixture-registry.example/operators";
    const submit: typeof agent = async (_prompt, schema, signal) => {
      if (Object.is(schema, companyDiscoveryAgentSchema)) return schema.parse({
        candidates: names.map(name => ({
          name, location: "", website: "", reason: "plant operator", lead: null,
          discoveryRecord: { legalName: name, registry: "", registrationId: "",
            evidence: [{ sourceUrl: url, quote: name + " pump operator", basis: "original", supports: "both" }] },
        })),
        queries: ["plant operators"], coverage: "fixture", sourceReports: [], nextSteps: [],
      });
      return await new Promise<never>((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    };
    await new Worker(store, null, undefined, Date.now() + 2000, 1, submit).tick(id);
    const run = await store.run(id);
    assert.equal(run.status, "partial", run.summary);
    assert.match(run.summary, /达到设定时限/u);
    const cards = await store.cards(id) as { dossier: Dossier }[];
    assert.deepEqual(cards.map(c => c.dossier.name).sort(), names.sort());
    assert.ok(cards.every(c => c.dossier.discoveryResult?.evidence[0]?.sourceUrl === url && !c.dossier.fieldAudit));
  } finally { await db.close(); }
});
