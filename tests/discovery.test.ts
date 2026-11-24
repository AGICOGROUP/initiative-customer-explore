import assert from "node:assert/strict";
import { test } from "node:test";
import { SearchLimitError } from "../src/agent";
import { discoverInBatches, type DiscoveryState } from "../src/discovery";

test("discovery preserves progress when a large job reaches the per-stage search limit", async () => {
  const saved: DiscoveryState[] = [];
  const requests: { batch: number; retry: boolean; limit: number }[] = [];
  const result = await discoverInBatches({
    limit: 67,
    signal: new AbortController().signal,
    search: async ({ batch, retry, limit }) => {
      requests.push({ batch, retry, limit });
      if ((batch === 2 && !retry) || batch === 3)
        throw new SearchLimitError(40);
      return {
        candidates: Array.from({ length: limit }, (_, i) => ({
          name: i === 0 ? "Shared lead" : `Company ${batch}-${i}`,
          website: "",
          reason: "Recorded candidate",
        })),
        queries: [`query ${batch}`],
        coverage: `market segment ${batch}`,
        nextSteps: [],
      };
    },
    save: async (state) => {
      saved.push(state);
    },
  });
  assert.deepEqual(
    requests.map((r) => [r.batch, r.retry]),
    [
      [1, false],
      [2, false],
      [2, true],
      [3, false],
      [3, true],
      [4, false],
      [5, false],
      [6, false],
    ],
  );
  assert.ok(requests[2].limit < requests[1].limit);
  assert.equal(saved[0].discovery.candidates.length, 12);
  assert.equal(
    saved[2].discovery.candidates.length,
    saved[1].discovery.candidates.length,
  );
  assert.equal(result.failedBatches, 1);
  assert.equal(result.batchesDone, 6);
  assert.ok(result.discovery.candidates.length > 40);
  assert.equal(
    result.discovery.candidates.filter((c) => c.name === "Shared lead").length,
    1,
  );

  let firstNewBatch: number | undefined;
  const resumed = await discoverInBatches({
    limit: 67,
    signal: new AbortController().signal,
    previous: saved[1],
    search: async ({ batch }) => {
      firstNewBatch ??= batch;
      return {
        candidates: [],
        queries: ["new search"],
        coverage: "",
        nextSteps: [],
      };
    },
    save: async () => {},
  });
  assert.equal(firstNewBatch, 3);
  assert.deepEqual(resumed.discovery.candidates, saved[1].discovery.candidates);
});
