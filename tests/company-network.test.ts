import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { SearchLimitError, type agent } from "../src/agent";
import { AgentPolicyError } from "../src/agent-policy";
import { AgentProcessExit } from "../src/agent-exit";
import { retryUnsubmitted, transientAgentConnectionError } from "../src/agent-network";
import { migrate, openDB } from "../src/db";
import { companyDiscoveryAgentSchema, contactFollowupSchema, keyContactFollowupSchema, discoveryAgentSchema, researchDossierSchema, type Dossier } from "../src/domain";
import { historicalResearchRun } from "../src/historical-research/version";
import { disclosedDossier } from "../src/disclosures";
import { dossierPeople } from "../src/dossier-presentation";
import { researchProgress } from "../src/research-progress";
import { Store } from "../src/store";
import { Worker } from "../src/worker";

const routing = new Error("Reconnecting... 5/5 (workspace routing discovery failed)");
const network = new Error("Reconnecting... waiting for network (Connection failed: error sending request)");
const receipt = (name: string, country = "巴西") => researchDossierSchema.parse({
  name, aliases: [], country, city: "", website: "", identityEvidence: "候选档案",
  business: "", fit: "", match: "pending", depth: "incomplete", addresses: [], contacts: [], people: [],
  websiteEvidence: {sourceUrl: "", quote: ""}, size: "", activity: "", lastActivityDate: "", procurementRole: "",
  opportunity: "", score: null, grade: "待评估", reasons: [], tags: [], suggestion: "", gaps: [], facts: [],
  opportunityBasis: null, assessmentQuotes: [],
});

// These scheduler tests start where an independently verified dossier reaches storage.
// Empty simulated model receipts cannot themselves satisfy the confirmed target.
function simulateVerifiedAdmissions(store: Store, classify: (dossier: Dossier) => Dossier = dossier=>dossier) {
  const save = store.save.bind(store);
  store.save = (runId, value, enrichment) => {
    const dossier = value as Dossier;
    return save(runId, dossier.researchStatus === "两轮完成" ? classify({...dossier,match:"matched"}) : dossier, enrichment);
  };
}

test("both intents use the historical worker and preserve a partial second-round checkpoint", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const notes = "本轮主要测试企业背调资料的完整度。寻找有实际运营的中小型商业洗衣服务企业，不要求有设备采购需求。规模暂不清楚的标记待核。逐家背调时重点查官网、企业邮箱、实际地址、规模、近期经营动态及公开工作联系方式。";
    for (const inventory of [true, false]) {
      const name = inventory ? "Laundry Fixture Pte. Ltd." : "Cold Storage Fixture SARL";
      const country = inventory ? "新加坡" : "摩洛哥";
      const person = "Ana Testadora";
      const sourceUrl = "https://agico-test.example/contact";
      const value = "ana@agico-test.example";
      const { id } = await store.create(name, {country, product: inventory ? "商业洗衣设备" : "冷库控制设备",
        type: inventory ? "商业洗衣服务" : "冷链仓储运营方",
        mode: inventory ? "discover" : "refresh",
        target: 1, minutes: 120, notes: inventory ? notes : "逐家两轮背调，查冷库控制设备采购项目、实际买方和公开询价"});
      const phases: string[] = [];
      const receive: typeof agent = async (prompt, schema, _signal, _event, options) => {
        assert.doesNotMatch(prompt, /MPCB|NSE|SNIC|阿拉戈斯|巴西|印度|土耳其|区域商混|预制厂/u);
        if (Object.is(schema, companyDiscoveryAgentSchema)) {
          phases.push("discovery");
          assert.match(prompt, /只完成第 1\/1 批候选发现|只完成第 1\/2 批候选发现/);
          assert.match(prompt, inventory ? /按企业与条件的匹配度发现/ : /优先核实公开采购线索/);
          return schema.parse({ candidates: [{ name, website: "", reason: "生产企业", location: "", lead: null,
            discoveryRecord: { legalName: name, registry: "", registrationId: "",
              evidence: [{sourceUrl, quote: name, basis: "original", supports: "both"}] } }],
            queries: ["isolado"], coverage: "来源已覆盖", nextSteps: [], sourceReports: [] });
        }
        assert.equal(prompt.includes("本次提交明确限定企业盘点"), inventory);
        if (Object.is(schema, keyContactFollowupSchema)) {
          phases.push("specialist");
          return schema.parse({ subject: name, website: "", websiteEvidence: { sourceUrl: "", quote: "" },
            addresses: [], contacts: [], facts: [], people: [], reviews: [], reassessment: null });
        }
        const first = Object.is(schema, researchDossierSchema);
        phases.push(first ? "first" : "second");
        assert.equal(prompt.includes("依据当地文件用语区分申请、设立或建设许可、运营许可、续期和正式批准"), !inventory);
        assert.match(prompt, /个人工作邮箱、个人工作电话/);
        if (first) return schema.parse(receipt(name, country));
        assert.equal(options?.retainCompanyCheckpoint, true);
        assert.match(prompt, inventory ? /实际生产、规模、经营、官网和公开工作渠道/ : /依首轮原文与新增关键词检索，不重复已扎实的路径/);
        const quote = `${name} — Contato comercial Ana Testadora — E-mail comercial ${value}.`;
        const evidence = (field: string, v: string, who = "") => ({
          field, value: v, subject: name, name: who, purpose: "Contato comercial público", date: "",
          sourceUrl, quote, originalRead: true,
        });
        const partial = schema.parse({website: "", websiteEvidence: {sourceUrl: "", quote: ""}, addresses: [],
          contacts: [], facts: [], people: [], reviews: [], reassessment: null,
          disclosures: [evidence("person", person), evidence("workEmail", value, person)] });
        if (inventory) throw new SearchLimitError(40, partial);
        return partial;
      };
      await new Worker(store, null, undefined, undefined, 1, receive).tick(id);
      assert.deepEqual(phases, ["discovery", "first", "second", "specialist"]);
      const events = await store.events(id);
      const skillDirectory = new URL("../.agents/skills/initiative-customer-explore/", import.meta.url);
      const skillHash = createHash("sha256")
        .update(await readFile(new URL("SKILL.md", skillDirectory)))
        .update(await readFile(new URL("references/research-rules.md", skillDirectory))).digest("hex");
      assert.deepEqual(events.find(e => e.kind === "skill")?.payload, { sha256: skillHash });
      assert.deepEqual(events.find(e => e.kind === "research_version")?.payload,
        { mode: "deep", referenceRunId: historicalResearchRun });
      const cards = await store.cards(id);
      assert.equal(cards.length, 1);
      assert.equal((cards[0].dossier as Dossier).keyContacts?.specialist, "unverified_sources");
      assert.equal(dossierPeople(disclosedDossier(cards[0].dossier as Dossier))[0]?.channels[0]?.channel, value);
      const progress = researchProgress(await store.events(id) as Parameters<typeof researchProgress>[0],
        cards.map(card => ({ dossier: card.dossier as Dossier })));
      assert.equal(progress.firstSubmitted, 1);
      assert.equal(progress.secondCompleted, inventory ? 0 : 1);
      assert.equal(progress.secondInterrupted.length, inventory ? 1 : 0);
      assert.equal(!!await store.contactFollowup(id, name), !inventory);
    }
  } finally { await db.close(); }
});

test("one terminal exclusion opens one replacement while another company is still in flight", async () => {
  const db = await openDB(":memory:");
  const blocked = Promise.withResolvers<void>();
  try {
    await migrate(db);
    const store = new Store(db);
    simulateVerifiedAdmissions(store);
    const { id } = await store.create("terminal-slot", { country: "巴西", product: "水泥厂", target: 3 });
    const names = ["Fora do Escopo", "Em andamento Ltda", "Terceira Fábrica", "Reposição Ltda"];
    const candidate = (name: string) => ({ name, location: "", reason: "", website: "", lead: null });
    await store.event(id, "excluded", "首轮已排除", {candidateKey: names[0], candidateName: names[0]});
    await store.checkpoint(id, {done: [names[0]], discovery: {
      candidates: names.slice(0, 2).map(candidate), coverage: "", queries: ["batch 1"], nextSteps: ["região 2"],
    }, discoveryProgress: {batchesDone: 1, failedBatches: 0, complete: false}});
    const opening = [[names[2]], [names[3], "Extra não necessário"]];
    const firstSeen = new Set<string>();
    const requested: number[] = [];
    let holding = false;
    const receiver: typeof agent = async (prompt, schema) => {
      if (Object.is(schema, discoveryAgentSchema)) {
        const batch = requested.length;
        if (batch === 1) {
          assert.ok(holding, "replacement starts before the existing lane completes");
          assert.match(prompt, /最多返回 1 家/);
          blocked.resolve();
        }
        requested.push(batch);
        return schema.parse({ candidates: opening[batch].map(candidate),
          queries: [`batch ${batch + 2}`], coverage: "", nextSteps: [`região ${batch + 3}`] });
      }
      if (Object.is(schema, contactFollowupSchema))
        return schema.parse({ website: "", websiteEvidence: {sourceUrl: "", quote: ""}, addresses: [], contacts: [],
          facts: [], people: [], reviews: [], reassessment: null });
      const name = names.find(n => prompt.includes(n))!;
      assert.ok(name && !firstSeen.has(name));
      firstSeen.add(name);
      if (name === names[1]) {
        holding = true;
        await blocked.promise;
        holding = false;
      }
      return schema.parse(receipt(name));
    };
    const timeout = setTimeout(() => blocked.resolve(), 2000);
    try { await new Worker(store, null, undefined, undefined, 2, receiver).tick(id); }
    finally { clearTimeout(timeout); }
    assert.deepEqual(requested, [0, 1]);
    assert.deepEqual(new Set(names.slice(1)), firstSeen);
    assert.equal((await store.cards(id)).length, 3);
    assert.equal((await store.run(id)).checkpoint.discoveryProgress.stopReason, "target");
  } finally { await db.close(); }
});

test("one bounded reserve overlaps the ten-company tail and is admitted only for a confirmed shortfall", async t => {
  for (const scenario of ["all fit", "one excluded", "one duplicate", "target cancels reserve"] as const) {
    await t.test(scenario, async () => {
      const db = await openDB(":memory:");
      const reserveStarted = Promise.withResolvers<void>();
      const releasePrimaries = Promise.withResolvers<void>();
      const replacementStarted = Promise.withResolvers<void>();
      const reserveCancelled = Promise.withResolvers<void>();
      const constrain = scenario === "one excluded" || scenario === "one duplicate";
      const primary = Array.from({ length: 10 }, (_, i) => `Fábrica isolada ${i + 100}`);
      const reserve = "Reserva de teste";
      const deep = new Set<string>();
      let searches = 0;
      let finish: Promise<void> | undefined;
      const timeout = setTimeout(() => releasePrimaries.resolve(), 8_000);
      try {
        await migrate(db);
        const store = new Store(db);
        simulateVerifiedAdmissions(store,dossier=>{
          if (scenario === "one excluded" && dossier.candidateName === primary[0]) return {...dossier,match:"excluded"};
          if (scenario === "one duplicate" && dossier.candidateName === primary[1]) return {...dossier,name:primary[0]};
          return dossier;
        });
        const { id } = await store.create("tail-" + scenario.replaceAll(" ", "-"), { country: "巴西", product: "水泥厂", target: 10 });
        await store.checkpoint(id, { companyDiscoveryMode: "legacy" });
        const candidate = (name: string) => ({ name, website: "", reason: "", location: "", lead: null });
        const model: typeof agent = async (prompt, schema, signal) => {
          if (Object.is(schema, discoveryAgentSchema)) {
            const first = searches++ === 0;
            if (!first) {
              assert.match(prompt, /最多返回 1 家/u);
              reserveStarted.resolve();
              if (scenario === "target cancels reserve") {
                if (!signal.aborted)
                  await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
                reserveCancelled.resolve();
                signal.throwIfAborted();
              }
            }
            return schema.parse({ candidates: (first ? primary : [reserve]).map(candidate),
              coverage: "", queries: [`batch ${searches}`], nextSteps: ["independent region"] });
          }
          if (Object.is(schema, contactFollowupSchema))
            return schema.parse({ website: "", websiteEvidence: { sourceUrl: "", quote: "" },
              addresses: [], contacts: [], facts: [], people: [], reviews: [], reassessment: null });
          const name = [...primary, reserve].find(company => prompt.includes(company))!;
          assert.ok(name && !deep.has(name));
          deep.add(name);
          if (name === reserve) {
            replacementStarted.resolve();
          } else if (constrain && [primary[0], primary[1]].includes(name)) {
            await reserveStarted.promise;
          } else {
            await releasePrimaries.promise;
          }
          return schema.parse(receipt(name));
        };
        finish = new Worker(store, null, undefined, Date.now() + 9_000, 10, model).tick(id);
        await Promise.race([reserveStarted.promise, finish]);
        assert.equal(searches, 2);
        if (constrain) {
          await Promise.race([replacementStarted.promise, finish]);
          assert.ok(deep.has(reserve));
          assert.ok((await store.cards(id)).length < 9, "replacement starts while most originals are held");
        }
        releasePrimaries.resolve();
        await finish;
        if (scenario === "target cancels reserve") await reserveCancelled.promise;
        assert.equal(deep.has(reserve), constrain);
        assert.equal(deep.size, constrain ? 11 : 10);
        const cards = await store.cards(id) as { dossier: Dossier }[];
        assert.equal(cards.filter(card => card.dossier.match !== "excluded").length, 10);
        const checkpoint = (await store.run(id)).checkpoint;
        assert.equal(checkpoint.reserveAttempted, true);
        assert.equal(checkpoint.admittedCandidates.includes(reserve), constrain);
        assert.equal(checkpoint.discoveryProgress.stopReason, "target");
        assert.equal(checkpoint.discoveryProgress.failedBatches, 0);
      } finally {
        clearTimeout(timeout);
        releasePrimaries.resolve();
        reserveStarted.resolve();
        await finish?.catch(() => {});
        await db.close();
      }
    });
  }
});

test("a recovered checkpoint uses its parked reserve only when prior admissions left a hole", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    simulateVerifiedAdmissions(store);
    const names = ["Arquivada Ltda", "Excluída Ltda", "Reserva preservada Ltda"];
    for (const hole of [true, false]) {
      const { id } = await store.create(`tail-recovery-${hole}`, { country: "巴西", product: "水泥厂", target: 2 });
      for (const name of names.slice(0, hole ? 1 : 2))
        await store.save(id, { ...receipt(name), candidateName: name, researchStatus:"两轮完成" });
      await store.checkpoint(id, {
        done: names.slice(0, 2), admittedCandidates: names.slice(0, 2), reserveAttempted: true,
        discovery: { candidates: names.map(name => ({ name, website: "", reason: "", lead: null })),
          queries: ["resume"], coverage: "", nextSteps: [] },
        discoveryProgress: { batchesDone: 2, failedBatches: 0, complete: true, stopReason: "target" },
      });
      const phases: string[] = [];
      const model: typeof agent = async (prompt, schema) => {
        if (Object.is(schema, researchDossierSchema)) {
          assert.match(prompt, /Reserva preservada Ltda/u);
          phases.push("first");
          return schema.parse(receipt(names[2]));
        }
        assert.equal(schema, contactFollowupSchema);
        phases.push("second");
        return schema.parse({ website: "", websiteEvidence: { sourceUrl: "", quote: "" },
          addresses: [], contacts: [], facts: [], people: [], reviews: [], reassessment: null });
      };
      await new Worker(store, null, undefined, Date.now() + 4_000, 10, model).tick(id);
      assert.deepEqual(phases, hole ? ["first", "second"] : []);
      assert.equal((await store.cards(id)).length, 2);
    }
  } finally {
    await db.close();
  }
});

test("company queue retries temporary first-round failures and archives only the successful receipt once", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const names = ["Empresa Recupera", "Empresa Instavel", "Empresa Recusada", "Empresa Limitada", "Empresa Reinicia", "Empresa Não Autorizada"];
    const { id } = await store.create("company-network", { country: "巴西", product: "水泥厂", target: names.length });
    const candidates = names.map(name => ({name, website:"",reason:""}));
    await store.checkpoint(id, { done: [], discovery: { candidates, queries: ["isolado"], coverage: "", nextSteps: [] },
      discoveryProgress: { batchesDone: 1, failedBatches: 0, complete: true, stopReason: "coverage" } });
    const attempts = new Map<string, number>();
    let followup = 0;
    const receiver: typeof agent = async (prompt, schema) => {
      if (Object.is(schema, contactFollowupSchema)) {
        followup++;
        return schema.parse({ website: "", websiteEvidence: {sourceUrl: "", quote: ""}, addresses: [], contacts: [],
          facts: [], people: [], reviews: [], reassessment: null });
      }
      assert.equal(schema, researchDossierSchema);
      const name = names.find(n => prompt.includes(n))!;
      const count = (attempts.get(name) ?? 0) + 1;
      attempts.set(name, count);
      if (name === names[0] && count === 1) throw routing;
      if (name === names[1]) throw network;
      if (name === names[2]) throw new AgentPolicyError();
      if (name === names[3]) throw new SearchLimitError(40);
      if (name === names[4] && count === 1) throw new AgentProcessExit(7, null, "isolated-first-round");
      if (name === names[5]) throw Error("401 unauthorized");
      return schema.parse(receipt(name));
    };
    await new Worker(store, null, undefined, undefined, 4, receiver).tick(id);
    assert.deepEqual(names.map(n => attempts.get(n)), [2,3,1,1,2,1]);
    assert.equal(followup, 2);
    assert.equal((await store.cards(id)).length, names.length);
    assert.equal(await store.submission(id, names[1]), undefined);
    assert.equal((await store.run(id)).checkpoint.policySkipped[0], names[2]);
    await store.archiveSubmission(id, names[0], receipt(names[0]), names[0]);
    const events = await store.events(id);
    assert.equal(events.filter(e => e.kind === "first_round_submitted").length, 2);
    assert.equal(events.filter(e => e.kind === "company_network_retry").length, 4);
    assert.equal(events.filter(e => e.kind === "customer_error").length, 4);
  } finally { await db.close(); }
});

test("connection retry observes archive and cancellation fences and excludes access and quota failures", async () => {
  for (const text of ["HTTP 401 unauthorized", "workspace routing discovery failed: HTTP 403",
    "insufficient_quota HTTP 429", "network error: HTTP 429 Too Many Requests"]) {
    assert.equal(transientAgentConnectionError(Error(text)), false);
  }
  const cancel = new AbortController();
  const deadline = AbortSignal.timeout(30);
  for (const signal of [cancel.signal, deadline]) {
    let calls = 0;
    await assert.rejects(retryUnsubmitted({
      read: async () => undefined,
      submit: async () => { calls++; throw routing; },
      onRetry: async () => { if (signal === cancel.signal) cancel.abort(); },
      retryable: transientAgentConnectionError, signal, delays: [1000],
    }), { name: "AbortError" });
    assert.equal(calls, 1);
  }
  let saved: string | undefined;
  assert.deepEqual(await retryUnsubmitted({
    read: async () => saved,
    submit: async () => { throw network; },
    onRetry: async () => { saved = "already archived"; },
    retryable: transientAgentConnectionError, signal: new AbortController().signal, delays: [0],
  }), { value: "already archived", fresh: false });
});
