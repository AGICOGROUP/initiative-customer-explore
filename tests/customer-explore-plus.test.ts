import assert from "node:assert/strict";
import { test } from "node:test";
import { plusTiming, prioritizeDirections } from "../src/customer-explore-plus";
import { discoverySupported } from "../src/company-discovery";
import { discoverHistoricalBatches } from "../src/historical-research/discovery";

test("plus gives priority to productive directions while reserving exploration batches", () => {
  const untouched = "西区｜锅炉维护｜协会";
  const productive = "东区｜锅炉维护｜许可";
  const drained = "北区｜区域供热｜地图";
  const yields = [
    { batch: 1, direction: "南区｜锅炉维护｜许可", elapsedMs: 3000, newCompanies: 2 },
    { batch: 2, direction: "北区｜供热服务｜地图", elapsedMs: 1000, newCompanies: 0 },
    { batch: 3, direction: "北区｜供热项目｜地图", elapsedMs: 1000, newCompanies: 0 },
  ];
  assert.deepEqual(prioritizeDirections([untouched, drained, productive], yields, 5), [productive, untouched, drained]);
  assert.deepEqual(prioritizeDirections([productive, drained, untouched], yields, 4), [untouched, productive, drained]);
  assert.deepEqual(plusTiming(120_000), { discoveryMs: 72_000, researchMs: 108_000 });
});

test("discovery budget stops the active fetch, keeps completed work and does not cancel company research", async () => {
  const task = new AbortController();
  const budget = new AbortController();
  const completed: number[] = [];
  const candidate = { name: "Óral Fuels Ltd", website: "", reason: "Operates regional fuel terminals" };
  const state = await discoverHistoricalBatches({
    limit: 5, signal: task.signal, discoveryBudget: budget.signal,
    qualifies: item => item.name === candidate.name,
    nextBatch: async () => ({ count: 5 }),
    search: async ({ batch }, signal) => {
      if (batch === 1) return {
        candidates: [candidate], queries: ["terminal register"],
        coverage: "first region", nextSteps: ["东区｜码头运营｜许可"],
      };
      budget.abort();
      signal.throwIfAborted();
      throw new Error("discovery should have stopped");
    },
    save: async state => { completed.push(state.batchesDone); },
  });
  assert.deepEqual(completed, [1]);
  assert.equal(state.stopReason, "budget");
  assert.equal(state.failedBatches, 0);
  assert.deepEqual(state.discovery.candidates, [candidate]);
  assert.deepEqual(state.remainingDirections, ["东区｜码头运营｜许可"]);
  assert.equal(state.batchYields?.[0].newCompanies, 1);
  assert.equal(task.signal.aborted, false);
});

test("an on-domain short name supports fit once full legal identity is established on that host", () => {
  const name = "Northland District Heating Network Company";
  const original = { basis: "original" as const, supports: "identity" as const,
    sourceUrl: "https://ndh.example/public-imprint", quote: name + " · Northland City" };
  const fit = { basis: "original" as const, supports: "fit" as const,
    sourceUrl: "https://ndh.example/technical-sheet", quote: "NDH operates the municipal district heating network." };
  const candidate = { name, website: "https://ndh.example", reason: "network operator",
    discoveryRecord: { legalName: name, registry: "", registrationId: "", evidence: [original, fit] } };
  assert.equal(discoverySupported(candidate), false);
  assert.equal(discoverySupported(candidate, true), true);
  assert.equal(discoverySupported({ ...candidate, discoveryRecord: { ...candidate.discoveryRecord,
    evidence: [original, { ...fit, sourceUrl: "https://unrelated.example/technical-sheet" }] } }, true), false);
  assert.equal(discoverySupported({ ...candidate, discoveryRecord: { ...candidate.discoveryRecord,
    evidence: [{ ...original, basis: "lead" }, fit] } }, true), false);
});
