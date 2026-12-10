import assert from "node:assert/strict";
import { test } from "node:test";
import { discoveryDossier } from "../src/company-discovery";
import { preserveContactBaseline, retainPendingContactEvidence } from "../src/contact-research";
import { disclosedDossier } from "../src/disclosures";
import { displayedOperatingFact } from "../src/dossier-presentation";
import { inputSchema, researchDossierSchema, validateDossier, type Disclosure } from "../src/domain";
import { migrate, openDB } from "../src/db";
import { Store } from "../src/store";

const name = "North Valley Equipment";
const site = "https://north-valley.example/";
const address = "43 Industrial Road, North Harbor";
const email = "sales@north-valley.example";
const switchboard = "+1 415 555 0123";
const anchor = `Raison sociale: ${name}. Industrial equipment plant.`;
const contact = `Plant address: ${address}. Contact: ${email}. Office telephone: ${switchboard}.`;
const input = inputSchema.parse({ country: "隔离市场", product: "工业设备", minutes: 20, target: 10 });
const candidate = { name, website: site, location: "North Harbor", reason: "待核厂站" };
const baseline = discoveryDossier(input, candidate, name, false);
const page = new Map([[site, { text: anchor + "\n" + contact, title: name }]]);
const disclosure = (field: Disclosure["field"], value: string, quote: string, subject = name): Disclosure =>
  ({ field, value, quote, subject, sourceUrl: site, name: "", purpose: "", date: "", originalRead: true });
const fresh = { ...baseline, city: "South Bay", name: name + " S.A.R.L.",
  website: site, websiteEvidence: { quote: anchor, sourceUrl: site } };
const submission = researchDossierSchema.parse({
  ...fresh, people: [], assessmentQuotes: [], opportunityBasis: null,
  addresses: [{ type: "生产厂址", address, sourceUrl: site }],
  contacts: [{ kind: "general", name, role: "企业公开邮箱", status: "原文披露", channel: email, sourceUrl: site }],
  facts: [{ kind: "fact", category: "联系渠道", claim: "官方联系栏", eventDate: "", quote: contact, sourceUrl: site }],
  disclosures: [disclosure("website", site, anchor), disclosure("office", switchboard, contact),
    disclosure("office", "sales@unrelated.example", contact, "Unrelated Parent Company"),
    disclosure("workPhone", switchboard, contact)],
});

test("site-pending business fields survive DB save and re-read without changing the target status", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const run = await store.create("pending-fields", input);
    const seen: string[] = [];
    const enriched = retainPendingContactEvidence(baseline, fresh, submission, candidate, page, x => seen.push(x.reason));
    await store.save(run.id, preserveContactBaseline(enriched, baseline));
    const [card] = await store.cards(run.id);
    const shown = disclosedDossier(validateDossier(card.dossier));
    assert.equal(shown.match, "pending");
    assert.equal(shown.discoveryResult?.status, "pending");
    assert.equal(shown.website, site);
    assert.equal(shown.websiteEvidence?.sourceUrl, site);
    assert.ok(shown.addresses.some(a => a.address === address && a.type.includes("来源已披露") && a.sourceUrl === site));
    assert.deepEqual(shown.contacts.map(c => c.channel).sort(), [email, switchboard].sort());
    assert.ok(shown.contacts.every(c => c.kind === "department" && c.sourceUrl === site));
    assert.ok(seen.some(reason => reason.includes("归属不足")));
    const missing = retainPendingContactEvidence(enriched, fresh, { ...submission, disclosures: [], facts: [] }, candidate, new Map());
    assert.deepEqual(missing.disclosures, enriched.disclosures);
  } finally {
    await db.close();
  }
});

test("same name at an unconnected site and conflicting legal information cannot supply fields", () => {
  assert.equal(retainPendingContactEvidence(baseline, fresh, submission,
    { ...candidate, website: "", location: "East Port" }, page), baseline);
  const conflicting = { ...fresh, gaps: [{ category: "主体与地点", status: "信息冲突", detail: "登记号冲突",
    attempts: [site] }] } as typeof fresh;
  assert.equal(retainPendingContactEvidence(baseline, conflicting, submission, candidate, page).disclosures?.length ?? 0, 0);
});

test("a short name with a disclosed legal website works and an unanchored short name stays pending", () => {
  const name = "青松";
  const quote = `Raison sociale: ${name}. Plant operations, listed website ${site}.`;
  const target = { ...candidate, name };
  const record = { ...baseline, name };
  const known = new Map([[site, { text: quote }]]);
  const raw = { ...submission, name, facts: [], addresses: [], contacts: [],
    disclosures: [disclosure("website", site, quote, name)] };
  assert.equal(disclosedDossier(retainPendingContactEvidence(record, { ...fresh, name }, raw, target, known)).website, site);
  const reasons: string[] = [];
  assert.equal(retainPendingContactEvidence(record, { ...fresh, name }, raw,
    { ...target, website: "" }, known, x => reasons.push(x.reason)), record);
  assert.ok(reasons.some(reason => reason.includes("不能回连")));
});

test("dated actual production is operating while a plan or certification is not", () => {
  const today = new Date("2026-12-07");
  const fact = { kind: "fact", category: "相关业务活跃", claim: "产线经营", sourceUrl: site,
    eventDate: "2025-10", quote: `${name} is now producing its own clinker at the identified plant.` } as const;
  assert.equal(displayedOperatingFact({ ...baseline, facts: [fact] }, today)?.eventDate, "2025-10");
  for (const quote of [`${name} plans to produce clinker after commissioning.`, `${name}: Cement product certification.`])
    assert.equal(displayedOperatingFact({ ...baseline, facts: [{ ...fact, quote }] }, today), undefined);
});
