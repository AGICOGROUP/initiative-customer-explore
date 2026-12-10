import assert from "node:assert/strict";
import { test } from "node:test";
import { SearchLimitError } from "../src/agent";
import { discoverInBatches, type DiscoveryState } from "../src/discovery";
import { AgentPolicyError, policyRejection } from "../src/agent-policy";
import { DiscoveryReceiptError } from "../src/discovery-receipt";
import { AgentProcessExit } from "../src/agent-exit";
import { discoverHistoricalBatches } from "../src/historical-research/discovery";
import { transientAgentConnectionError } from "../src/agent-network";

const transient = new Error("workspace routing discovery failed: MCP startup failed, handshaking with MCP server failed");
const interruptedStream = new Error("Reconnecting... 2/5 (stream disconnected before completion: IO error: peer closed connection without sending TLS close_notify: https://docs.rs/rustls/latest/rustls/manual/_03_howto/index.html#unexpected-eof)");
const batchResult = (batch: number, size: number, more = true) => ({
  candidates: Array.from({ length: size }, (_, i) => ({
    name: `Fresh plant ${batch}-${i}`, website: "", reason: "Isolated candidate",
  })),
  queries: [`specific query ${batch}`],
  coverage: `region ${batch}`,
  nextSteps: more ? [`uncovered region ${batch + 1}`] : [],
});

test("historical discovery retries the production TLS EOF, then switches direction after the failed batch", async () => {
  assert.equal(transientAgentConnectionError(interruptedStream), true);
  assert.equal(transientAgentConnectionError(Error("HTTP 401 " + interruptedStream.message)), false);
  const calls: [number, string | undefined][] = [];
  const retries: number[] = [];
  const skips: number[] = [];
  let delivered = false;
  const initial: DiscoveryState = {
    discovery: { ...batchResult(8, 1), nextSteps: ["primary authority", "independent authority"] },
    batchesDone: 8, failedBatches: 0,
  };
  const result = await discoverHistoricalBatches({
    limit: 96, signal: new AbortController().signal, previous: initial,
    retryDelays: [0, 0], reconnectDelays: [0, 0],
    nextBatch: async () => ({ count: delivered ? 0 : 1 }),
    onRetry: async (_batch, attempt) => { retries.push(attempt); },
    onSkip: async batch => { skips.push(batch); },
    save: async state => { delivered = state.discovery.candidates.length === 2; },
    search: async ({ batch, direction }) => {
      calls.push([batch, direction]);
      if (batch === 9) throw interruptedStream;
      return batchResult(batch, 1, false);
    },
  });
  assert.deepEqual(calls, [[9, "primary authority"], [9, "primary authority"], [9, "primary authority"], [10, "independent authority"]]);
  assert.deepEqual(retries, [1, 2]);
  assert.deepEqual(skips, [9]);
  assert.deepEqual(result.uncoveredBatches, [9]);
  assert.equal(result.stopReason, "target");
});

test("CLI exits after starting batch 16, records the incomplete batch and advances to the next direction", async () => {
  const previous: DiscoveryState = {
    discovery: { ...batchResult(15, 1), nextSteps: ["broken route", "independent next"] },
    batchesDone: 15, failedBatches: 0,
  };
  const calls: string[] = [];
  const writes: DiscoveryState[] = [];
  const result = await discoverInBatches({
    limit: 2, signal: new AbortController().signal, previous, retryDelays: [0],
    search: async ({ direction, batch }) => {
      calls.push(direction!);
      if (batch === 16) throw new AgentProcessExit(1, null, "started");
      return batchResult(batch,1,false);
    },
    save: async state => { writes.push(state); },
  });
  assert.deepEqual(calls,["broken route","broken route","independent next"]);
  assert.deepEqual(writes[0].batchFailures,[{batch:16,direction:"broken route",reason:"process_exit"}]);
  assert.equal(result.stopReason,"target");
});

test("discovery preserves progress when a large job reaches the per-stage search limit", async () => {
  const saved: DiscoveryState[] = [];
  const requests: { batch: number; retry: boolean; limit: number }[] = [];
  const result = await discoverInBatches({
    limit: 67,
    target: 50,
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
    target: saved[1].discovery.candidates.length + 1,
    signal: new AbortController().signal,
    previous: saved[1],
    search: async ({ batch }) => {
      firstNewBatch ??= batch;
      return {
        candidates: [{ name: "New after recovery", website: "", reason: "" }],
        queries: ["new search"],
        coverage: "",
        nextSteps: [],
      };
    },
    save: async () => {},
  });
  assert.equal(firstNewBatch, 3);
  assert.deepEqual(resumed.discovery.candidates.slice(0, -1), saved[1].discovery.candidates);
});

test("recovers the fifth routing failure and continues low-yield coverage beyond all twelve planned batches", async () => {
  const calls: number[] = [];
  const saved: DiscoveryState[] = [];
  const result = await discoverInBatches({
    limit: 134, target: 100, signal: new AbortController().signal, retryDelays: [0, 0],
    search: async ({ batch, supplemental }) => {
      assert.equal(supplemental, batch > 12);
      calls.push(batch);
      if (batch === 5 && calls.filter(b => b === 5).length === 1) throw transient;
      return batchResult(batch, 5);
    },
    save: async (state) => { saved.push(state); },
  });
  assert.deepEqual(calls.slice(3, 7), [4, 5, 5, 6]);
  assert.equal(saved[3].discovery.candidates.length, 20);
  assert.equal(result.batchesDone, 20);
  assert.equal(result.discovery.candidates.length, 100);
  assert.equal(result.failedBatches, 0);
  assert.equal(result.stopReason, "target");
});

test("a remaining connection fault leaves an explicit hole and later successful batches still run", async () => {
  const result = await discoverInBatches({
    limit: 48, target: 6, signal: new AbortController().signal, retryDelays: [0, 0],
    search: async ({ batch }) => {
      if (batch === 2) throw transient;
      return batchResult(batch, 2, false);
    }, save: async () => {},
  });
  assert.deepEqual(result.uncoveredBatches, [2]);
  assert.equal(result.batchesDone, 4);
  assert.deepEqual(result.discovery.queries, ["specific query 1", "specific query 3", "specific query 4"]);
});

test("persistent connection failure is bounded", async () => {
  let calls = 0;
  const params = { limit: 134, signal: new AbortController().signal, retryDelays: [0, 0], save: async () => {} };
  const outage = await discoverInBatches({
    ...params, search: async () => { calls++; throw transient; },
  });
  assert.equal(calls, 6);
  assert.deepEqual(outage.uncoveredBatches, [1, 2]);
  assert.equal(outage.stopReason, "connection");
  calls = 0;
  const rejected = await discoverInBatches({
    ...params, search: async () => { calls++; throw new Error("workspace routing discovery failed: HTTP 403 Forbidden"); },
  });
  assert.equal(calls, 1);
  assert.equal(rejected.stopReason, "error");
});

test("cancelled retry does not advance the checkpoint; the same batch restarts with saved results", async () => {
  let saved: DiscoveryState | undefined;
  const cancel = new AbortController();
  await assert.rejects(discoverInBatches({
    limit: 48, signal: cancel.signal, retryDelays: [60_000, 60_000],
    search: async ({ batch }) => { if (batch === 2) throw transient; return batchResult(batch, 2); },
    onRetry: async () => { cancel.abort(); },
    save: async (state) => { saved = state; },
  }), { name: "AbortError" });
  assert.equal(saved?.batchesDone, 1);
  const calls: number[] = [];
  const resumed = await discoverInBatches({
    limit: 48, target: 8, signal: new AbortController().signal, previous: saved,
    search: async ({ batch }) => { calls.push(batch); return batchResult(batch, 2, false); },
    save: async () => {},
  });
  assert.deepEqual(calls, [2, 3, 4]);
  assert.equal(resumed.discovery.candidates.length, 8);
  await discoverInBatches({
    limit: 48, signal: new AbortController().signal, previous: resumed,
    search: async () => assert.fail("finished checkpoint queried again"), save: async () => {},
  });
  await assert.rejects(discoverInBatches({
    limit: 48, signal: AbortSignal.abort(new DOMException("expired", "TimeoutError")), previous: saved,
    search: async () => assert.fail("expired run contacted the model"), save: async () => {},
  }), { name: "TimeoutError" });
});

test("Brazil trend 7,7,8,8,9,9,9,9 rotates at batch 9 and continues to the actual target", async () => {
  const calls: number[] = [];
  const result = await discoverInBatches({
    limit: 134, target: 100, signal: new AbortController().signal,
    search: async ({ batch, rotate, direction, attemptedDirections }) => {
      calls.push(batch);
      if (batch === 9) {
        assert.equal(rotate, true);
        assert.ok(direction, "low yield must still bind a queued independent route");
        assert.ok(attemptedDirections.length);
      }
      const firstEight = [7, 0, 1, 0, 1, 0, 0, 0];
      return batchResult(batch, firstEight[batch - 1] ?? 7);
    }, save: async () => {},
  });
  assert.ok(calls.includes(9));
  assert.ok(calls.includes(13));
  assert.ok(result.discovery.candidates.length >= 100);
  assert.equal(result.stopReason, "target");
});

test("rotation binds the next planned direction and refusal cannot replay it or invent alternatives", async () => {
  const previous: DiscoveryState = {
    discovery: { candidates: [], queries: ["previous"], coverage: "known", nextSteps: ["South", "North"] },
    batchesDone: 47, failedBatches: 0, noNewBatches: 3,
  };
  const entered: (string | undefined)[] = [];
  const reasons: (DiscoveryState["policyStopDetail"])[] = [];
  const result = await discoverInBatches({
    limit: 4, signal: new AbortController().signal, previous,
    search: async ({ direction, rotate, independent }) => {
      entered.push(direction);
      assert.equal(rotate, entered.length === 1);
      assert.equal(independent, entered.length === 2);
      throw new AgentPolicyError();
    },
    save: async () => {},
    onPolicy: async (_batch, detail) => { reasons.push(detail); },
  });
  assert.deepEqual(entered, ["South", "North"]);
  assert.deepEqual(reasons, [undefined, "consecutive"]);
  assert.deepEqual(result.policyBatches, [48, 49]);
  const unbound = await discoverInBatches({
    limit: 4, signal: new AbortController().signal,
    search: async ({ direction }) => { assert.equal(direction, undefined); throw new AgentPolicyError(); },
    save: async () => {},
  });
  assert.equal(unbound.policyStopDetail, "unbound");
  assert.deepEqual(unbound.remainingDirections, []);
});

test("repeated directions aren't dispatched twice, successful empty batches remain time bounded", async () => {
  const controller = new AbortController();
  const directions: (string | undefined)[] = [];
  let saved: DiscoveryState | undefined;
  await assert.rejects(discoverInBatches({
    limit: 48, signal: controller.signal,
    search: async ({ batch, direction }) => {
      directions.push(direction);
      if (batch === 6) controller.abort(new DOMException("deadline", "TimeoutError"));
      return { ...batchResult(batch, 0), nextSteps: [" western coverage  ", "Western Coverage"] };
    }, save: async (state) => { saved = state; },
  }), { name: "TimeoutError" });
  assert.equal(directions.filter(Boolean).length, 1);
  assert.equal(saved?.batchesDone, 5);
  assert.equal(saved?.failedBatches, 0);
});

test("three consecutive per-batch tool limits advance to a fourth independent batch", async () => {
  const calls: number[] = [];
  const result = await discoverInBatches({
    limit: 12, target: 1, signal: new AbortController().signal,
    search: async ({ batch }) => {
      calls.push(batch);
      if (batch < 4) throw new SearchLimitError(40);
      return batchResult(batch, 1);
    }, save: async () => {},
  });
  assert.deepEqual(calls, [1, 1, 2, 2, 3, 3, 4]);
  assert.deepEqual(result.uncoveredBatches, [1, 2, 3]);
  assert.equal(result.stopReason, "target");
});

test("a policy-rejected tenth batch is never retried and later batches use previously planned independent directions", async () => {
  const log: Array<{batch: number; direction?: string; independent: boolean}> = [];
  const rejected: number[] = [];
  const result = await discoverInBatches({
    limit: 140, target: 100, signal: new AbortController().signal,
    previous: { discovery: batchResult(9, 9), batchesDone: 9, failedBatches: 0,
      remainingDirections: ["Western official permits", "Northern factories", "Eastern contractor notices"] },
    onRetry: async () => assert.fail("policy rejection must not retry"),
    onPolicy: async (batch) => { rejected.push(batch); },
    search: async ({ batch, direction, independent }) => {
      log.push({ batch, direction, independent });
      if (batch === 10) throw new AgentPolicyError();
      return batchResult(batch, 1, false);
    }, save: async () => {},
  });
  assert.deepEqual(rejected, [10]);
  assert.deepEqual(log.map(x => [x.batch, x.direction, x.independent]), [
    [10, "Western official permits", false], [11, "Northern factories", true], [12, "Eastern contractor notices", true],
  ]);
  assert.deepEqual(result.policyBatches, [10]);
  assert.equal(result.discovery.candidates.length, 11);
  assert.equal(result.stopReason, "coverage");
});

test("structured policy rejection is specific, finite and still respects cancellation", async () => {
  assert.ok(policyRejection({ codex_error_info: "invalid_prompt", message: "Invalid prompt: request rejected by OpenAI policy." }));
  assert.equal(policyRejection({ codex_error_info: "invalid_prompt", message: "Invalid prompt: malformed input" }), undefined);
  assert.equal(policyRejection({ code: "connection_error", message: "Invalid prompt: policy" }), undefined);
  assert.equal(policyRejection("Search result mentioned Invalid prompt: policy"), undefined);
  const previous = { discovery: batchResult(9, 3), batchesDone: 9, failedBatches: 0,
    remainingDirections: ["West", "North", "East"] };
  const base = { limit: 140, previous, search: async () => { throw new AgentPolicyError(); }, save: async () => {} };
  const stopped = await discoverInBatches({ ...base, signal: new AbortController().signal });
  assert.deepEqual(stopped.policyBatches, [10, 11]);
  assert.equal(stopped.stopReason, "policy");
  const cancel = new AbortController();
  await assert.rejects(discoverInBatches({ ...base, signal: cancel.signal,
    onPolicy: async () => { cancel.abort(); } }), { name: "AbortError" });
});

test("persistent bad receipts back off with a capped delay until deadline; fatal requests are never retried", async () => {
  let calls = 0;
  const base = { limit: 140, signal: new AbortController().signal, retryDelays: [0, 0], save: async () => {} };
  const deadline = new AbortController();
  const paused: [number, number][] = [];
  const retryTimes: number[] = [];
  const dispatchTimes: number[] = [];
  let saved: DiscoveryState | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await assert.rejects(discoverInBatches({ ...base, signal: deadline.signal, receiptBackoffDelays: [30, 60],
      search: async ({batch}) => {
        calls++;
        dispatchTimes[batch] ??= Date.now();
        throw new DiscoveryReceiptError("missing");
      },
      save: async state => { saved = state; },
      onBackoff: async (batch, delay) => {
        paused.push([batch, delay]);
        retryTimes[batch] = saved?.receiptRetryAt ?? 0;
        if (batch === 5) deadlineTimer = setTimeout(() =>
          deadline.abort(new DOMException("deadline", "TimeoutError")), 5);
      },
    }), {name: "TimeoutError"});
  } finally { clearTimeout(deadlineTimer); }
  assert.equal(calls, 10);
  assert.deepEqual(paused, [[3,30], [4,60], [5,60]]);
  assert.ok(dispatchTimes[4] >= retryTimes[3] - 2);
  assert.ok(dispatchTimes[5] >= retryTimes[4] - 2);
  assert.equal(saved?.stopReason, undefined);
  assert.equal(saved?.batchesDone, 5);
  assert.equal(saved?.batchFailures?.length, 5);
  assert.ok(saved?.receiptRetryAt);
  for (const message of ["invalid_json_schema at text.format.schema", "HTTP 401 unauthorized",
    "HTTP 429 insufficient_quota", "执行端试图使用未授权工具", "unexpected application error"]) {
    calls = 0;
    const terminal = await discoverInBatches({ ...base, search: async () => { calls++; throw Error(message); } });
    assert.equal(calls, 1);
    assert.equal(terminal.stopReason, "error");
  }
});

test("reopening a persisted receipt backoff cannot dispatch before its pending wait or after cancellation", async () => {
  const cancel = new AbortController();
  const first = batchResult(3, 2);
  const timeout = setTimeout(() => cancel.abort(), 10);
  try {
    await assert.rejects(discoverInBatches({
      limit: 140, signal: cancel.signal,
      previous: { discovery: first, batchesDone: 3, failedBatches: 3, consecutiveReceiptFailures: 3,
        receiptRetryAt: Date.now() + 1000 },
      search: async () => assert.fail("persisted backoff was bypassed"),
      save: async () => assert.fail("checkpoint was advanced before cancellation"),
    }), {name: "AbortError"});
  } finally { clearTimeout(timeout); }
});

test("abort during bad-receipt retry leaves the last committed batch reusable", async () => {
  const cancel = new AbortController();
  const saved: DiscoveryState[] = [];
  await assert.rejects(discoverInBatches({
    limit: 140, signal: cancel.signal, retryDelays: [0],
    search: async ({batch}) => {
      if (batch === 1) return batchResult(batch, 2);
      throw new DiscoveryReceiptError("no_search");
    }, onRetry: async () => cancel.abort(), save: async state => { saved.push(state); },
  }), {name: "AbortError"});
  assert.deepEqual(saved.map(s => s.batchesDone), [1]);
  assert.equal(saved[0].discovery.candidates.length, 2);
});
