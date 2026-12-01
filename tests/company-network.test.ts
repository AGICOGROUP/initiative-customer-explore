import assert from "node:assert/strict";
import { test } from "node:test";
import { SearchLimitError, type agent } from "../src/agent";
import { AgentPolicyError } from "../src/agent-policy";
import { AgentProcessExit } from "../src/agent-exit";
import { retryUnsubmitted, transientAgentConnectionError } from "../src/agent-network";
import { migrate, openDB } from "../src/db";
import { contactFollowupSchema, discoveryAgentSchema, researchDossierSchema, type Dossier } from "../src/domain";
import { historicalResearchRun } from "../src/historical-research/version";
import { disclosedDossier } from "../src/disclosures";
import { dossierPeople } from "../src/dossier-presentation";
import { researchProgress } from "../src/research-progress";
import { Store } from "../src/store";
import { Worker } from "../src/worker";

const routing = new Error("Reconnecting... 5/5 (workspace routing discovery failed)");
const network = new Error("Reconnecting... waiting for network (Connection failed: error sending request)");
const receipt = (name: string) => researchDossierSchema.parse({
  name, aliases: [], country: "巴西", city: "", website: "", identityEvidence: "候选档案",
  business: "", fit: "", match: "pending", depth: "incomplete", addresses: [], contacts: [], people: [],
  websiteEvidence: {sourceUrl: "", quote: ""}, size: "", activity: "", lastActivityDate: "", procurementRole: "",
  opportunity: "", score: null, grade: "待评估", reasons: [], tags: [], suggestion: "", gaps: [], facts: [],
  opportunityBasis: null, assessmentQuotes: [],
});

test("both intents use the historical worker and preserve a partial second-round checkpoint", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const notes = "本轮主要测试企业背调资料的完整度。寻找巴西中小型水泥生产企业，包括有实际生产业务的粉磨厂，不要求有设备采购需求。发现阶段，有公开来源能识别运营企业并证明其从事水泥生产，即可先收为候选；规模暂不清楚的标记待核。逐家背调时，重点查官网、企业邮箱、电话、厂址、规模、近两年经营动态，以及关键联系人的姓名、职位和公开工作邮箱或直线电话。查到的信息填写到档案和 Excel 对应字段。只查到总机或通用邮箱时，填入企业联系方式栏。";
    for (const inventory of [true, false]) {
      const name = inventory ? "Isolada Fabricação S.A." : "Isolada Projetos S.A.";
      const person = "Ana Testadora";
      const sourceUrl = "https://agico-test.example/contact";
      const value = "ana@agico-test.example";
      const { id } = await store.create(name, {country: "巴西", product: "水泥生产线", type: "中小型水泥厂",
        target: 1, minutes: 120, notes: inventory ? notes : "查水泥生产线采购项目、实际买方和公开询价"});
      const phases: string[] = [];
      const receive: typeof agent = async (prompt, schema, _signal, _event, options) => {
        assert.equal(prompt.includes("本次提交明确限定企业盘点"), inventory);
        if (Object.is(schema, discoveryAgentSchema)) {
          phases.push("discovery");
          assert.match(prompt, /只完成第 1\/1 批候选发现|只完成第 1\/2 批候选发现/);
          assert.match(prompt, /首批先找能反查合同或投资披露的设备选型/);
          return schema.parse({ candidates: [{ name, website: "", reason: "生产企业", location: "", lead: null,
            producerSourceUrl: sourceUrl, producerEvidence: "Fabricação de cimento", sizeStatus: "unverified" }],
            queries: ["isolado"], coverage: "来源已覆盖", nextSteps: [], reviewedSubjects: [], openedSources: [] });
        }
        const first = Object.is(schema, researchDossierSchema);
        phases.push(first ? "first" : "second");
        assert.match(prompt, /巴西阿拉戈斯公报的申请条目/);
        assert.match(prompt, /个人工作邮箱、个人工作电话/);
        if (first) return schema.parse(receipt(name));
        assert.equal(options?.retainCompanyCheckpoint, true);
        assert.match(prompt, /依首轮原文与新增关键词检索，不重复已扎实的路径/);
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
      assert.deepEqual(phases, ["discovery", "first", "second"]);
      assert.deepEqual((await store.events(id)).find(e => e.kind === "research_version")?.payload,
        { referenceRunId: historicalResearchRun });
      const cards = await store.cards(id);
      assert.equal(cards.length, 1);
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
