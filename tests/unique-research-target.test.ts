import test from "node:test";
import assert from "node:assert/strict";
import { migrate, openDB } from "../src/db";
import { prepareDossier } from "../src/domain";
import { Store } from "../src/store";
import { companyQueue, type Candidate } from "../src/company-queue";
import { discoverInBatches } from "../src/discovery";
import { DiscoveryReceiptError } from "../src/discovery-receipt";

const empty = (name: string, city = "Recife", website = "") => prepareDossier({
  name, aliases: [], country: "巴西", city, website, identityEvidence: "隔离测试",
  business: "", fit: "", match: "pending", depth: "incomplete", addresses: [], contacts: [],
  size: "", activity: "", lastActivityDate: "", procurementRole: "", opportunity: "", score: null,
  grade: "待评估", reasons: [], tags: [], suggestion: "", facts: [], gaps: [],
});

test("after three invalid opening batches and another bad receipt, discovery still reaches 50 unique companies", async () => {
  const db = await openDB(":memory:");
  try {
    await migrate(db);
    const store = new Store(db);
    const { id } = await store.create("fifty-unique-companies", { country: "巴西", product: "水泥厂", target: 50 });
    const cancel = new AbortController();
    const root = "https://issuer.example";
    const a = "Mar Azul Cimentos S.A.";
    const b = "Mar Azul Cimentos S.A. – Em Recuperação Judicial";
    const candidates: Candidate[] = [...Array.from({ length: 47 }, (_, i) => ({
      name: "Fábrica de cimento " + i, website: "", reason: "",
    })),
      { name: a, website: root, reason: "", location: "Recife" },
      { name: "Confirmed exclusion", website: "", reason: "" },
      { name: "Alias with new registration evidence", website: "", reason: "", location: "Porto" },
      { name: "Supplement North", website: "", reason: "" },
      { name: "Supplement South", website: "", reason: "" },
    ];
    const recorded: string[] = [];
    const registrationFact = (name: string, tax: string) => ({
      kind: "fact" as const, category: "主体与地点" as const, claim: "法人登记", eventDate: "",
      sourceUrl: root + "/registration", quote: `${name} CNPJ: ${tax}`,
    });
    const queue = companyQueue([], async candidate => {
      if (candidate.name === "Confirmed exclusion") return;
      const other = candidate.name === "Alias with new registration evidence";
      const d = empty(other ? b : candidate.name, candidate.location, candidate.website);
      if ([a,b].includes(d.name)) {
        d.facts.push(registrationFact(d.name, other ? "01.234.567/0002-00" : "01.234.567/0001-00"));
        const address = other ? "Filial de Porto, Industrial 200" : "Sede comercial Recife 100";
        d.addresses.push({ type: "营业地址", address, sourceUrl: root + "/locations" });
        d.contacts.push({ name: other ? "Ana Rosa" : "Bia Melo", role: "Sales", kind: "person",
          sourceUrl: root + "/contact", channel: other ? "ana@issuer.example" : "bia@issuer.example", status: "已核实" });
        if (!other) d.websiteEvidence = { sourceUrl: root + "/about", quote: a };
      }
      await store.save(id, d);
      recorded.push(candidate.name);
    }, cancel.signal);
    let offset = 0;
    const checkpoints: number[] = [];
    const reviews: number[] = [];
    const calls: { batch: number; direction?: string }[] = [];
    const retries: [number, string][] = [];
    const gaps: [number, string][] = [];
    const pauses: [number, number][] = [];
    const result = await discoverInBatches({
      limit: 67, target: 50, signal: cancel.signal,
      retryDelays: [0],
      receiptBackoffDelays: [10, 20],
      onBackoff: async (batch, delay) => { pauses.push([batch, delay]); },
      onRetry: async (batch, _attempt, reason) => { retries.push([batch, reason]); },
      onFailure: async ({ batch, reason }) => { gaps.push([batch, reason]); },
      remainingTarget: async () => {
        await queue.drain();
        const n = (await store.cards(id)).length;
        reviews.push(n);
        return 50 - n;
      },
      search: async ({ limit, batch, direction }) => {
        calls.push({batch, direction});
        if (batch === 1) throw new DiscoveryReceiptError("invalid_json");
        if (batch === 2) throw new DiscoveryReceiptError("missing");
        if (batch === 3 || batch === 6) return { candidates: [], queries: ["  "], coverage: "", nextSteps: [] };
        const group = candidates.slice(offset, offset += limit);
        return { candidates: group, queries: [`区域 ${batch}`], coverage: "", nextSteps: [`独立区域 ${batch+1}`] };
      },
      save: async state => {
        checkpoints.push(state.discovery.candidates.length);
        const { discovery, ...progress } = state;
        await store.checkpoint(id, { discovery, discoveryProgress: progress });
        queue.submit(state.discovery.candidates);
      },
    });
    assert.deepEqual(retries, [[1, "invalid_json"], [2, "missing"], [3, "no_queries"], [6, "no_queries"]]);
    assert.deepEqual(gaps, retries);
    assert.deepEqual(pauses, [[3,10]]);
    assert.deepEqual(result.uncoveredBatches, [1,2,3,6]);
    assert.ok(calls.find(c => c.batch === 2)?.direction);
    assert.notEqual(calls.find(c => c.batch === 3)?.direction, calls.find(c => c.batch === 4)?.direction);
    assert.deepEqual(reviews, [48,50]);
    assert.equal(result.discovery.candidates.length, 52);
    assert.equal(result.stopReason, "target");
    assert.ok(checkpoints.includes(50));
    assert.equal(recorded.length, 51);
    const snapshot = await store.cards(id) as { dossier: ReturnType<typeof empty> }[];
    const merged = snapshot.find(c => c.dossier.name === a)!.dossier;
    assert.equal(merged.website, root);
    assert.equal(merged.contacts.length, 2);
    assert.equal(merged.addresses.length, 2);
    assert.equal(merged.facts.length, 2);
    cancel.abort();
    await assert.rejects(discoverInBatches({ limit: 67, target: 50, signal: cancel.signal, previous: result,
      search: async () => assert.fail("expired checkpoint started another batch"), save: async () => {},
      remainingTarget: async () => assert.fail("expired checkpoint reviewed again"),
    }));
    assert.equal((await store.cards(id)).length, 50);

    const homonyms = await store.create("same-name-separate", { country: "巴西", product: "水泥厂" });
    await Promise.all([
      store.save(homonyms.id, empty("Same Name Ltda", "Recife", root)),
      store.save(homonyms.id, empty("Same Name Ltda", "Salvador", root)),
      store.save(homonyms.id, empty("Another Group Company Ltda", "Recife", root)),
    ]);
    assert.equal((await store.cards(homonyms.id)).length, 3);
  } finally { await db.close(); }
});
