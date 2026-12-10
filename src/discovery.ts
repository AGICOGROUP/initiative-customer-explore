import { SearchLimitError } from "./agent";
import type { discoverySchema } from "./domain";
import type { z } from "zod";
import { candidatePriority } from "./company-queue";
import { hasLegalStatus, legalName, normalized } from "./company-identity";
import { setTimeout as wait } from "node:timers/promises";
import { AgentPolicyError } from "./agent-policy";
import { AgentProcessExit } from "./agent-exit";
import { transientAgentConnectionError } from "./agent-network";
import { DiscoveryReceiptError, discoveryReceiptMessages, type DiscoveryReceiptReason } from "./discovery-receipt";
import { isRepeatedSourceDirection, mergeInventoryCoverage, type InventoryCoverage, type inventoryHandoff } from "./inventory-discovery";
import type { discoverySourceReport } from "./domain";
import type { DirectoryState } from "./directory-discovery";

type Discovery = z.infer<typeof discoverySchema>;
export type DiscoveryState = {
  discovery: Discovery;
  directory?: DirectoryState;
  directoryFlight?: { batch: number; group: string; alternatives: string[]; fingerprints: string[] };
  directoryFence?: { groups: string[]; fingerprints: string[]; quarantined: string[] };
  uncertainDirectoryBatches?: number[];
  inventoryCoverage?: InventoryCoverage;
  batchesDone: number;
  failedBatches: number;
  uncoveredBatches?: number[];
  consecutiveFailures?: number;
  consecutiveReceiptFailures?: number;
  receiptRetryAt?: number;
  batchFailures?: { batch: number; reason: BatchFailureReason; direction?: string }[];
  noNewBatches?: number;
  remainingDirections?: string[];
  attemptedDirections?: string[];
  sourceYields?: (z.infer<typeof discoverySourceReport> & { scans: number; reads?: number; newCompanies: number; lastBatch: number })[];
  policyBatches?: number[];
  rejectedDirections?: string[];
  consecutivePolicy?: number;
  policyStopDetail?: "consecutive" | "unbound" | "no_independent_direction" | "task_scope";
  batchYields?: { batch: number; direction: string; elapsedMs: number; newCompanies: number }[];
  stopReason?: "budget" | "target" | "coverage" | "no_progress" | "connection" | "receipt" | "error" | "policy";
};
type BatchFailureReason = DiscoveryReceiptReason | "connection" | "search_limit" | "error";
export function discoveryFailureLabel(reason: BatchFailureReason) {
  switch (reason) {
    case "connection": return "连接异常";
    case "search_limit": return "本批网页调用额度用尽";
    case "error": return "不可重试的执行错误";
    default: return discoveryReceiptMessages[reason];
  }
}
type DiscoveryRequest = {
  batch: number;
  batchCount: number;
  limit: number;
  retry: boolean;
  supplemental: boolean;
  uncoveredBatches: readonly number[];
  direction?: string;
  independent: boolean;
  rotate: boolean;
  attemptedDirections: readonly string[];
  previous: Discovery;
  inventoryCoverage?: InventoryCoverage;
};
type DiscoveryReply = Discovery & { inventoryCoverage?: ReturnType<typeof inventoryHandoff>["inventoryCoverage"] };
const candidatesPerBatch = 12;
const alternateReceiptRoutes = [
  "转查任务范围内主管部门的许可、公开采购或项目原始公告，从具名企业开始",
  "转查任务范围内行业协会或企业的厂站、公报及年报，从经营主体开始",
  "转查任务范围内建设业主、地区机构或项目公开材料，从买方与厂址开始",
];

function transientDiscoveryError(error: unknown) {
  return transientAgentConnectionError(error, true);
}

export async function discoverInBatches({
  limit,
  target = limit,
  signal,
  previous,
  search,
  save,
  retryDelays = [1500, 4500],
  receiptBackoffDelays = [15_000, 30_000, 60_000],
  onRetry,
  onPolicy,
  onFailure,
  onBackoff,
  inventory,
  remainingTarget,
}: {
  limit: number;
  target?: number;
  signal: AbortSignal;
  previous?: DiscoveryState;
  search: (request: DiscoveryRequest) => Promise<DiscoveryReply>;
  save: (state: DiscoveryState) => Promise<void>;
  retryDelays?: readonly number[];
  receiptBackoffDelays?: readonly number[];
  onRetry?: (batch: number, attempt: number, reason: BatchFailureReason) => Promise<void>;
  onPolicy?: (batch: number, detail: DiscoveryState["policyStopDetail"], remaining: number) => Promise<void>;
  onFailure?: (failure: NonNullable<DiscoveryState["batchFailures"]>[number], stop?: DiscoveryState["stopReason"]) => Promise<void>;
  onBackoff?: (batch: number, delay: number) => Promise<void>;
  inventory?: { planned: readonly string[]; directionKey: (direction: string) => string };
  remainingTarget?: (candidates: readonly Discovery["candidates"][number][]) => Promise<number>;
}): Promise<DiscoveryState> {
  let state: DiscoveryState = previous ?? {
    discovery: { candidates: [], queries: [], coverage: "", nextSteps: [] },
    batchesDone: 0,
    failedBatches: 0,
  };
  // Old checkpoints may contain the retired early-stop reason.
  if (state.stopReason === "no_progress" || (state.stopReason === "coverage" && !state.policyBatches?.length))
    state = { ...state, stopReason: undefined };
  if (remainingTarget && state.stopReason === "target") state = { ...state, stopReason: undefined };
  const receiptBackoff = (failures: number) =>
    receiptBackoffDelays[Math.min(Math.max(0, failures - 3), receiptBackoffDelays.length - 1)] ?? 60_000;
  if (state.stopReason === "receipt") {
    state = { ...state, stopReason: undefined,
      receiptRetryAt: state.receiptRetryAt ?? Date.now() + receiptBackoff(state.consecutiveReceiptFailures ?? 3) };
    await save(state);
  }
  const batchCount = Math.ceil(limit / candidatesPerBatch);
  let nextReview = target;
  while (!state.stopReason) {
    signal.throwIfAborted();
    const backoffRemaining = (state.receiptRetryAt ?? 0) - Date.now();
    if (backoffRemaining > 0) {
      try { await wait(backoffRemaining, undefined, { signal }); }
      catch (error) { signal.throwIfAborted(); throw error; }
    }
    const batch = state.batchesDone + 1;
    const foundCount = state.discovery.candidates.length;
    if (foundCount >= nextReview) {
      const missing = remainingTarget ? await remainingTarget(state.discovery.candidates) : 0;
      if (missing <= 0) return { ...state, stopReason: "target" };
      nextReview = foundCount + missing;
    }
    const ceiling = remainingTarget ? nextReview : limit;
    const room = ceiling - foundCount;
    if (room <= 0) return { ...state, stopReason: "target" };
    const queryKey = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
    const directionKey = inventory?.directionKey ?? queryKey;
    const rejected = new Set((state.rejectedDirections ?? []).map(directionKey));
    const attempted = state.attemptedDirections ?? [];
    const used = new Set([...rejected, ...attempted.map(directionKey)]);
    const independent = Boolean(state.policyBatches?.length);
    const candidates = state.remainingDirections ?? state.discovery.nextSteps;
    const directions = new Map<string, string>();
    for (const route of (!independent && inventory ? [...inventory.planned, ...candidates] : candidates)) {
      const key = directionKey(route);
      if (key && !used.has(key) && !directions.has(key) &&
          (independent || !inventory || !isRepeatedSourceDirection(route, state.inventoryCoverage))) directions.set(key, route);
    }
    const next = [...directions.values()];
    if (independent && !next.length)
      return { ...state, stopReason: state.consecutivePolicy ? "policy" : "coverage" };
    const noNew = state.noNewBatches ?? 0;
    const receiptFailures = state.consecutiveReceiptFailures ?? 0;
    const alternate = receiptFailures && !independent && !next.length
      ? alternateReceiptRoutes.find(route => !used.has(directionKey(route))) : undefined;
    const direction = next[0] ?? alternate;
    const rotate = !independent && (!direction || Boolean(alternate) || (noNew > 0 && noNew % 3 === 0));
    const nextAttempted = direction ? [...attempted, direction] : attempted;
    const remaining = next[0] === direction ? next.slice(1) : next;
    const prompt = {
      batch,
      batchCount,
      limit: Math.min(room, candidatesPerBatch),
      previous: { ...state.discovery, nextSteps: next },
      inventoryCoverage: independent ? undefined : state.inventoryCoverage,
      direction,
      independent,
      rotate,
      attemptedDirections: attempted,
      supplemental: batch > batchCount,
      uncoveredBatches: state.uncoveredBatches ?? [],
    };
    let found: DiscoveryReply | undefined;
    let failure: unknown;
    let retry = false;
    let attempt = 0;
    let receiptRetried = false;
    let retries = 0;
    while (!found) {
      signal.throwIfAborted();
      try {
        const result = await search({ ...prompt, limit: retry ? Math.ceil(prompt.limit / 2) : prompt.limit, retry });
        signal.throwIfAborted();
        if (!result.queries.some(query => query.trim())) throw new DiscoveryReceiptError("no_queries");
        found = result;
      } catch (error) {
        signal.throwIfAborted();
        failure = error;
        if (error instanceof AgentPolicyError) break;
        if (error instanceof SearchLimitError && !retry) {
          retry = true;
          continue;
        }
        if (error instanceof DiscoveryReceiptError || error instanceof AgentProcessExit) {
          if (receiptRetried) break;
          receiptRetried = true;
          await onRetry?.(batch, ++retries, error instanceof AgentProcessExit ? "process_exit" : error.reason);
          await wait(retryDelays[0] ?? 0, undefined, { signal });
          continue;
        }
        if (!transientDiscoveryError(error) || attempt >= retryDelays.length) break;
        const delay = retryDelays[attempt++];
        await onRetry?.(batch, ++retries, "connection");
        await wait(delay, undefined, { signal });
      }
    }
    if (!found) {
      if (failure instanceof AgentPolicyError) {
        const consecutivePolicy = (state.consecutivePolicy ?? 0) + 1;
        const detail = consecutivePolicy >= 2 ? "consecutive" : !direction ? "unbound"
          : !remaining.length ? "no_independent_direction" : undefined;
        state = {
          ...state, batchesDone: batch, failedBatches: state.failedBatches + 1,
          uncoveredBatches: [...(state.uncoveredBatches ?? []), batch],
          policyBatches: [...(state.policyBatches ?? []), batch],
          rejectedDirections: [...(state.rejectedDirections ?? []), ...(direction ? [direction] : [])],
          // With no bound prior direction, the rejected request could have chosen
          // any route. Only continue when we can identify independent alternatives.
          remainingDirections: direction ? remaining : [], consecutivePolicy, consecutiveFailures: 0,
          consecutiveReceiptFailures: 0, receiptRetryAt: undefined,
          policyStopDetail: detail,
          stopReason: detail ? "policy" : undefined,
        };
        await save(state);
        await onPolicy?.(batch, detail, direction ? remaining.length : 0);
        continue;
      }
      const connection = transientDiscoveryError(failure);
      const consecutiveFailures = connection ? (state.consecutiveFailures ?? 0) + 1 : 0;
      const receipt = failure instanceof AgentProcessExit ? "process_exit"
        : failure instanceof DiscoveryReceiptError ? failure.reason : undefined;
      const consecutiveReceiptFailures = receipt ? receiptFailures + 1 : 0;
      // A previous policy refusal still limits dispatch to its established,
      // untried directions. Backoff grants no additional search permission.
      const backoff = consecutiveReceiptFailures >= 3 && (!independent || remaining.length)
        ? receiptBackoff(consecutiveReceiptFailures) : 0;
      const record = { batch, reason: receipt ?? (connection ? "connection" : failure instanceof SearchLimitError ? "search_limit" : "error") } as const;
      const batchFailure = { ...record, direction };
      state = {
        ...state,
        batchesDone: batch,
        failedBatches: state.failedBatches + 1,
        uncoveredBatches: [...(state.uncoveredBatches ?? []), batch],
        consecutiveFailures,
        consecutiveReceiptFailures,
        receiptRetryAt: backoff ? Date.now() + backoff : undefined,
        batchFailures: [...(state.batchFailures ?? []), batchFailure],
        attemptedDirections: nextAttempted,
        remainingDirections: remaining,
        // A different route can still succeed after one exhausted batch.
        stopReason: connection ? (consecutiveFailures >= 2 ? "connection" : undefined)
          : receipt ? undefined
          : failure instanceof SearchLimitError ? undefined
          : "error",
      };
      await save(state);
      await onFailure?.(batchFailure, state.stopReason);
      if (backoff) await onBackoff?.(batch, backoff);
      if (failure instanceof SearchLimitError) await wait(500, undefined, { signal });
      continue;
    }
    const merged = new Map<string, Discovery["candidates"][number]>();
    for (const candidate of [
      ...state.discovery.candidates,
      ...found.candidates,
    ]) {
      const name = legalName(candidate.name);
      const location = normalized(candidate.location ?? "");
      const possible = [...merged].filter(([, other]) => legalName(other.name) === name);
      const exact = possible.find(([, other]) => normalized(other.location ?? "") === location);
      const equivalent = exact ?? (possible.length === 1 &&
        (hasLegalStatus(candidate.name) || hasLegalStatus(possible[0][1].name)) ? possible[0] : undefined);
      const key = equivalent?.[0] ?? (location ? name + "|" + location : name);
      const prior = equivalent?.[1];
      if (!name) continue;
      if (!prior) merged.set(key, candidate);
      else if (candidatePriority(candidate) > candidatePriority(prior))
        merged.set(key, { ...prior, lead: candidate.lead, website: prior.website || candidate.website });
    }
    const priorQueries = new Set(state.discovery.queries.map(queryKey));
    const repeated = found.queries.every((query) => priorQueries.has(queryKey(query))) &&
      merged.size === state.discovery.candidates.length;
    const inventoryCoverage = inventory && found.inventoryCoverage
      ? mergeInventoryCoverage(state.inventoryCoverage, found.inventoryCoverage, merged.size === foundCount)
      : state.inventoryCoverage;
    state = {
      ...state,
      inventoryCoverage,
      batchesDone: batch,
      consecutiveFailures: 0,
      consecutiveReceiptFailures: 0,
      receiptRetryAt: undefined,
      consecutivePolicy: 0,
      attemptedDirections: nextAttempted,
      noNewBatches: merged.size > state.discovery.candidates.length ? 0 : (state.noNewBatches ?? 0) + 1,
      remainingDirections: [...new Set([
        ...remaining,
        ...found.nextSteps,
      ].map((step) => step.trim()).filter((step) =>
        step && directionKey(step) !== directionKey(prompt.direction ?? "") &&
        !used.has(directionKey(step))))],
      discovery: {
        candidates: [...merged.values()].slice(0, ceiling),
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
    if (repeated) await wait(500, undefined, { signal });
  }
  return state;
}
