import { SearchLimitError } from "../agent";
import type { discoverySchema } from "../domain";
import type { z } from "zod";
import { candidatePriority, candidateReceiptKey } from "../company-queue";
import { setTimeout as wait } from "node:timers/promises";
import { AgentPolicyError } from "../agent-policy";
import { AgentProcessExit } from "../agent-exit";
import { transientAgentConnectionError } from "../agent-network";
import type { discoverInBatches, DiscoveryState } from "../discovery";

type Discovery = z.infer<typeof discoverySchema>;
type DiscoveryOptions = Parameters<typeof discoverInBatches>[0];
const candidatesPerBatch = 12;

const transientDiscoveryError = (error: unknown) =>
  !(error instanceof AgentPolicyError || error instanceof SearchLimitError) &&
  (error instanceof AgentProcessExit || transientAgentConnectionError(error, true));

export async function discoverHistoricalBatches({
  limit,
  target = limit,
  signal,
  previous,
  search,
  save,
  retryDelays = [1500, 4500],
  onRetry,
  remainingTarget,
}: {
  limit: number;
  target?: number;
  signal: AbortSignal;
  previous?: DiscoveryState;
  search: DiscoveryOptions["search"];
  save: (state: DiscoveryState) => Promise<void>;
  retryDelays?: readonly number[];
  remainingTarget: (candidates: readonly Discovery["candidates"][number][]) => Promise<number>;
  onRetry?: DiscoveryOptions["onRetry"];
}): Promise<DiscoveryState> {
  let state = previous ?? {
    discovery: { candidates: [], queries: [], coverage: "", nextSteps: [] },
    batchesDone: 0,
    failedBatches: 0,
  };
  const batchCount = Math.ceil(limit / candidatesPerBatch);
  let nextReview = target;
  if (state.stopReason === "target") state = { ...state, stopReason: undefined };
  while (!state.stopReason) {
    signal.throwIfAborted();
    const batch = state.batchesDone + 1;
    const count = state.discovery.candidates.length;
    if (count >= nextReview) {
      const missing = await remainingTarget(state.discovery.candidates);
      if (!missing) return { ...state, stopReason: "target" };
      nextReview = count + missing;
    }
    const room = nextReview - count;
    if (room <= 0) return { ...state, stopReason: "coverage" };
    if (batch > batchCount && !(state.remainingDirections ?? state.discovery.nextSteps).length)
      return { ...state, stopReason: "coverage" };
    const rotate = (state.noNewBatches ?? 0) >= 3;
    const prompt = {
      batch,
      batchCount,
      limit: Math.min(room, candidatesPerBatch),
      previous: { ...state.discovery, nextSteps: state.remainingDirections ?? state.discovery.nextSteps },
      supplemental: batch > batchCount,
      uncoveredBatches: state.uncoveredBatches ?? [],
      independent: false,
      rotate,
      attemptedDirections: [],
    };
    let found: Discovery | undefined;
    let failure: unknown;
    let retry = false;
    let attempt = 0;
    let batchLimit = prompt.limit;
    while (!found) {
      signal.throwIfAborted();
      try {
        batchLimit = retry ? Math.ceil(prompt.limit / 2) : prompt.limit;
        found = await search({ ...prompt, limit: batchLimit, retry });
        signal.throwIfAborted();
      } catch (error) {
        signal.throwIfAborted();
        failure = error;
        if (error instanceof SearchLimitError && !retry) {
          retry = true;
          continue;
        }
        if (!transientDiscoveryError(error) || attempt >= retryDelays.length) break;
        const delay = retryDelays[attempt++];
        await onRetry?.(batch, attempt, "connection");
        await wait(delay, undefined, { signal });
      }
    }
    if (!found) {
      const connection = transientDiscoveryError(failure);
      const consecutiveFailures = (state.consecutiveFailures ?? 0) + 1;
      state = {
        ...state,
        batchesDone: batch,
        failedBatches: state.failedBatches + 1,
        uncoveredBatches: [...(state.uncoveredBatches ?? []), batch],
        consecutiveFailures,
        // A different route can still succeed after one exhausted batch.
        stopReason: failure instanceof AgentPolicyError ? "policy"
          : connection ? (consecutiveFailures >= 2 ? "connection" : undefined)
          : failure instanceof SearchLimitError ? undefined
          : "error",
      };
      if (failure instanceof AgentPolicyError) {
        state.policyBatches = [...(state.policyBatches ?? []), batch];
        state.policyStopDetail = "unbound";
      }
      await save(state);
      continue;
    }
    const merged = new Map<string, Discovery["candidates"][number]>();
    for (const candidate of [
      ...state.discovery.candidates,
      ...found.candidates,
    ]) {
      const key = candidateReceiptKey(candidate);
      const prior = merged.get(key);
      if (!key) continue;
      if (!prior) merged.set(key, candidate);
      else if (candidatePriority(candidate) > candidatePriority(prior))
        merged.set(key, { ...prior, lead: candidate.lead, website: prior.website || candidate.website });
    }
    state = {
      ...state,
      batchesDone: batch,
      consecutiveFailures: 0,
      noNewBatches: merged.size > state.discovery.candidates.length ? 0 : (state.noNewBatches ?? 0) + 1,
      remainingDirections: [...new Set(found.nextSteps.map((step) => step.trim()).filter(Boolean))],
      discovery: {
        candidates: [...merged.values()].slice(0, count + batchLimit),
        queries: [...new Set([...state.discovery.queries, ...found.queries])],
        coverage: [state.discovery.coverage, found.coverage]
          .filter(Boolean)
          .join("；"),
        nextSteps: [
          ...new Set([...state.discovery.nextSteps, ...found.nextSteps]),
        ],
      },
    };
    await save(state);
  }
  return state;
}
