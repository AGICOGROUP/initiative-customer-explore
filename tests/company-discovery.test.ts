import assert from "node:assert/strict";
import { test } from "node:test";
import type { agent } from "../src/agent";
import { discoveryIntent } from "../src/company-discovery";
import { openDB, migrate } from "../src/db";
import { companyDiscoveryAgentSchema, inputSchema, type Dossier } from "../src/domain";
import { researchProgress } from "../src/research-progress";
import { Store } from "../src/store";
import { Worker } from "../src/worker";

test("purchase gate, optional annotations and contact depth are independent", () => {
  const resolve = (notes: string) => discoveryIntent(inputSchema.parse({ country: "挪威", product: "冷库控制", notes }));
  assert.deepEqual(resolve("只做盘点不要求联系人"), { mode: "companies", purchase: "ignore", noContacts: true });
  assert.equal(resolve("采购不设门槛但另行标注采购线索").purchase, "optional");
  assert.equal(resolve("采购需求不作为入围条件，另在结果中标注已披露的热泵采购或改造线索。").purchase, "optional");
  assert.equal(resolve("Prioritize active tenders for dry-room dehumidifiers. Keep real manufacturers without public procurement evidence.").purchase, "prioritize");
  assert.equal(resolve("优先核实公开采购").purchase, "prioritize");
  assert.equal(resolve("仅限有明确设备采购需求的企业").purchase, "required");
  assert.equal(resolve("逐家两轮背调，采购不设门槛但另行标注采购线索").mode, "deep");
});

test("a shared negative applies to coordinated requests until an affirmative clause", () => {
  const resolve = (notes: string) => discoveryIntent(inputSchema.parse({ country: "指定地区", product: "指定产品", notes }));
  for (const notes of [
    "不要求采购或逐家深挖",
    "无需采购和逐家背调",
    "无需采购、深挖和核实联系人",
    "不要求采购，或者逐家深挖，只列有公共出处的企业",
    "采购或逐家深挖均不要求",
  ]) {
    const intent = resolve(notes);
    assert.equal(intent.mode, "companies", notes);
    assert.equal(intent.purchase, "ignore", notes);
  }
  assert.equal(resolve("无需采购和逐家背调，但是要逐家深挖已找到的企业").mode, "deep");
  assert.equal(resolve("不要求采购或逐家深挖，但仍需核实公开采购线索").purchase, "prioritize");
  assert.equal(resolve("不要求采购或逐家深挖，但是仅限有采购项目的企业").purchase, "required");
  assert.deepEqual(resolve("无需采购和核实联系人，不过请查找联系人"), {
    mode: "deep", purchase: "ignore", noContacts: false,
  });
});

test("same-id recovery corrects a persisted deep route and preserves existing company work", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const { id } = await store.create("negated-discovery-recover", {
      country: "指定地区", product: "清洗设备", target: 2,
      notes: "不要求采购或逐家深挖，只找有来源的企业",
    });
    const initial = { name: "Existing Operator", website: "", reason: "已有原任务档案" };
    await store.checkpoint(id, { companyDiscoveryMode: "deep", done: [initial.name],
      discovery: { candidates: [initial], queries: ["previous query"], coverage: "previous source",
        nextSteps: ["新区｜运营服务｜行业名录"] },
      discoveryProgress: { batchesDone: 1, failedBatches: 0, complete: true, stopReason: "coverage" } });
    await store.save(id, { name: initial.name, candidateName: initial.name, aliases: [], country: "指定地区",
      city: "", website: "", identityEvidence: "旧身份记录", business: "旧业务记录", fit: "", match: "matched",
      depth: "complete", addresses: [], contacts: [], size: "", activity: "", lastActivityDate: "",
      procurementRole: "", opportunity: "", score: null, grade: "待评估", reasons: [], tags: [],
      suggestion: "", facts: [], gaps: [] });
    const prior = (await store.cards(id))[0];
    let calls = 0;
    const runAgent: typeof agent = async (prompt, schema) => {
      assert.equal(schema, companyDiscoveryAgentSchema);
      assert.match(prompt, /用户未要求采购研判/u);
      assert.ok(prompt.includes(initial.name));
      calls++;
      return schema.parse({ candidates: [{ name: "New Operator", location: "", website: "", lead: null,
        reason: "同一公开资料列出符合范围的运营主体",
        discoveryRecord: { legalName: "New Operator", registry: "", registrationId: "",
          evidence: [{ sourceUrl: "https://directory.example/original", quote: "New Operator supplies the requested cleaning service", basis: "original", supports: "both" }] } }],
      queries: ["independent source"], coverage: "new source", nextSteps: [], sourceReports: [] });
    };
    await new Worker(store, null, undefined, undefined, 1, runAgent).tick(id);
    const run = await store.run(id);
    assert.equal(run.id, id);
    assert.equal(run.checkpoint.companyDiscoveryMode, "companies");
    assert.equal(run.checkpoint.discoveryProgress.batchesDone, 2);
    assert.equal(calls, 1);
    const cards = await store.cards(id);
    assert.equal(cards.length, 2);
    assert.deepEqual(cards.find(card => card.id === prior.id)?.dossier, prior.dossier);
    assert.ok((await store.events(id)).some(event => event.kind === "discovery_mode_corrected"));
  } finally {
    await db.close();
  }
});

test("general discovery delivers evidence-led lists across unrelated markets without commissioning deep research", async t => {
  const fixtures = [
    { market: "芬兰", product: "木材干燥设备", activity: "木材窑干服务", language: "fi",
      region: ["Pirkanmaa", "Satakunta"], names: ["Kajo Oy", "Sade Oy"], registry: "Fixture Business Register" },
    { market: "摩洛哥", product: "温控物流软件", activity: "冷链运输", language: "fr",
      region: ["Tanger", "Agadir"], names: ["Nacre SARL", "Dune SARL"], registry: "Fixture Registry" },
  ];
  for (const sample of fixtures) await t.test(sample.market, async () => {
    const db = await openDB(":memory:");
    try {
      await migrate(db);
      const store = new Store(db);
      const optional = sample.language === "fr";
      const {id} = await store.create("cross-market-fixture", {country: sample.market, product: sample.product,
        type: sample.activity, notes: "只做盘点不要求联系人" +
          (optional ? "；采购不设门槛但另行标注采购线索。" : ""), target: 2});
      const url = "https://industry.example/roster";
      const agency = "https://registry.example/establishments#page=3";
      const route = `${sample.region[1]}｜${sample.activity}｜运营名录`;
      const candidate = (name: string, sourceUrl: string, basis: "original" | "lead", companyId: string, registered = name) => ({
        name, location: sample.region[0], reason: sample.activity, website: "", lead: null,
        discoveryRecord: { legalName: registered, registry: sample.registry, registrationId: companyId,
          evidence: [{ sourceUrl, quote: `${name} — ${registered} — ${companyId} — ${sample.activity}`, basis, supports: "both" }] },
      });
      let calls = 0;
      const useFixture: typeof agent = async (prompt, schema) => {
        assert.equal(schema, companyDiscoveryAgentSchema, "company list must not dispatch deep-research agents");
        assert.match(prompt, new RegExp(sample.product, "u"));
        assert.equal(prompt.includes("采购只作可选备注"), optional);
        assert.doesNotMatch(prompt.split("只完成").at(-1)!, /巴西|水泥厂|SNIC/u);
        const pass = ++calls;
        if (pass === 3) {
          assert.ok(prompt.includes(agency), "zero-yield source appears in audit context");
          assert.match(prompt, /本批仅调查该独立方向/u);
        }
        const observedUrl = pass === 1 ? url : pass === 2 ? agency : "https://license.example/operators";
        return schema.parse({
          candidates: pass === 1 ? [
            { ...candidate(sample.names[0], url, "original", "X-A1001"),
              lead: { kind: "investment", sourceUrl: url, action: "公开规划升级温控系统",
                quote: `${sample.names[0]} annonce une modernisation`, location: sample.region[0] } },
            candidate("Associated Label", url, "original", "X-A1001", sample.names[0]),
            candidate(sample.names[1], url, "lead", "X-B1002"),
          ] : pass === 2 ? [] : [candidate(sample.names[1], observedUrl, "original", "X-B1002")],
          queries: [`fixture query ${pass}`], coverage: sample.region.join(" / "),
          nextSteps: pass === 1 ? [route] : pass === 2 ? [route, `${sample.region[0]}｜${sample.activity}｜许可台账`] : [],
          sourceReports: [{ sourceUrl: observedUrl, region: sample.region[pass === 2 ? 1 : 0],
            activity: sample.activity, language: sample.language, sourceType: "经营资料", outcome: "read" }],
        });
      };
      await new Worker(store, null, undefined, undefined, 2, useFixture).tick(id);
      const run = await store.run(id);
      assert.equal(calls, 3);
      assert.equal(run.status, "completed");
      const cards = await store.cards(id) as { dossier: Dossier }[];
      assert.deepEqual(cards.map(c => c.dossier.name).sort(), [...sample.names].sort());
      assert.ok(cards.every(c => c.dossier.discoveryResult?.status === "source-supported" && !c.dossier.contacts.length));
      assert.ok(cards.some(c => c.dossier.discoveryResult?.evidence.some(e => e.basis === "lead")));
      const lead = cards.find(c => c.dossier.name === sample.names[0])!.dossier.unverifiedProjectSignals?.[0];
      assert.equal(lead?.sourceUrl, optional ? url : undefined);
      assert.ok(cards.every(c => !c.dossier.projectSignals?.length));
      assert.equal(run.checkpoint.discoveryProgress.sourceYields.find((s: { sourceUrl: string }) => s.sourceUrl === agency).newCompanies, 0);
      const progress = researchProgress(await store.events(id) as Parameters<typeof researchProgress>[0], cards);
      assert.equal(progress.eligible, 2);
      assert.equal(progress.firstSubmitted, null);
    } finally { await db.close(); }
  });
});
test("采购不作为入选条件仍做逐家背调，并保留明确的采购备注和优先级", () => {
  const resolve = (notes: string) => discoveryIntent(inputSchema.parse({
    country: "指定地区", product: "窑炉", mode: "discover_contacts", notes,
  }));
  const inventory = resolve("逐家完成经营背景和公开商务渠道的两轮调查。不把采购意向作为入选条件。");
  assert.equal(inventory.mode, "deep");
  assert.equal(inventory.purchase, "ignore");
  assert.equal(inventory.selectionNegated, true);
  assert.equal(resolve("不将采购意向当作筛选门槛，如有采购线索另行标注").purchase, "optional");
  assert.equal(resolve("不把采购意向作为入选条件，但仍要优先查公开采购").purchase, "prioritize");
  assert.equal(resolve("只找有采购需求的企业").purchase, "required");
});
