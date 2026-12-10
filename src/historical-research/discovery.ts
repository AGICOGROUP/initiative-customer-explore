import { SearchLimitError } from "../agent";
import type { discoverySchema } from "../domain";
import type { z } from "zod";
import { candidatePriority, candidateReceiptKey } from "../company-queue";
import { setTimeout as wait } from "node:timers/promises";
import { AgentPolicyError } from "../agent-policy";
import { AgentProcessExit } from "../agent-exit";
import { transientAgentConnectionError } from "../agent-network";
import { DiscoveryReceiptError } from "../discovery-receipt";
import type { discoverInBatches, DiscoveryState } from "../discovery";
import { companyDiscoveryEvidence, discoveryIdentity, discoverySourceKey } from "../company-discovery";
import { facilityEvidence } from "../operating-sites";
import { prioritizeDirections } from "../customer-explore-plus";
import { normalized } from "../company-identity";
import { addDirectorySources, attachDirectoryRelationships, directoryCoverage, prepareDirectory, reviewDirectoryRows,
  bindDirectoryCandidate, directoryFingerprints, publicationGroup, type DirectoryReader, type DirectoryRow } from "../directory-discovery";

type Discovery = z.infer<typeof discoverySchema>;
type DiscoveryOptions = Parameters<typeof discoverInBatches>[0];
export type BatchDemand = { count: number; reserveSignal?: AbortSignal };
type SearchRequest = Parameters<DiscoveryOptions["search"]>[0] & {
  sourceYields?: DiscoveryState["sourceYields"];
  directoryRows?: DirectoryRow[];
  reserveBatch: boolean;
  directoryCoverage?: ReturnType<typeof directoryCoverage>;
};
const candidatesPerBatch = 12;

const transientDiscoveryError = (error: unknown) =>
  !(error instanceof AgentPolicyError || error instanceof SearchLimitError) &&
  (error instanceof AgentProcessExit || transientAgentConnectionError(error, true));

function independentRows(state: DiscoveryState) {
  if (!state.directoryFence) return state.directory?.rows ?? [];
  const { groups, fingerprints } = state.directoryFence;
  const excluded = new Set(fingerprints);
  return (state.directory?.rows ?? []).filter(row => groups.includes(publicationGroup(row.sourceUrl)) &&
    !directoryFingerprints(row).some(item => excluded.has(item)));
}

function quarantineBatch(state: DiscoveryState, flight: NonNullable<DiscoveryState["directoryFlight"]>): DiscoveryState {
  return { ...state, directoryFlight: undefined,
    directoryFence: {
      groups: flight.alternatives.filter(group => group !== flight.group),
      fingerprints: [...new Set([...(state.directoryFence?.fingerprints ?? []), ...flight.fingerprints])],
      quarantined: [...new Set([...(state.directoryFence?.quarantined ?? []), flight.group])],
    },
  };
}

export async function discoverHistoricalBatches({
  limit,
  signal,
  previous,
  search,
  save,
  retryDelays = [1500, 4500],
  onRetry,
  inventory,
  onSkip,
  reconnectDelays = [5000, 15000],
  nextBatch,
  readDirectory,
  operatingSiteScope,
  bookmark,
  onTaskPolicy,
  recoveredPolicy,
  discoveryBudget,
  qualifies,
}: {
  limit: number;
  signal: AbortSignal;
  previous?: DiscoveryState;
  search: (request: SearchRequest, signal: AbortSignal) => ReturnType<DiscoveryOptions["search"]>;
  save: (state: DiscoveryState) => Promise<void>;
  retryDelays?: readonly number[];
  nextBatch: (canSearch: boolean) => Promise<BatchDemand>;
  onRetry?: DiscoveryOptions["onRetry"];
  inventory?: DiscoveryOptions["inventory"];
  onSkip?: (batch: number, direction: string | undefined, continuing: boolean) => Promise<void>;
  reconnectDelays?: readonly number[];
  readDirectory?: DirectoryReader;
  operatingSiteScope?: boolean;
  bookmark?: (state: DiscoveryState) => Promise<void>;
  onTaskPolicy?: (error: AgentPolicyError) => void | Promise<void>;
  recoveredPolicy?: { batch: number; scope: "request" | "task" };
  discoveryBudget?: AbortSignal;
  qualifies?: (candidate: Discovery["candidates"][number]) => boolean;
}): Promise<DiscoveryState> {
  let state = previous ?? {
    discovery: { candidates: [], queries: [], coverage: "", nextSteps: [] },
    batchesDone: 0,
    failedBatches: 0,
  };
  const plannedBatches = Math.ceil(limit / candidatesPerBatch);
  if (state.stopReason === "target") state = { ...state, stopReason: undefined };
  if (recoveredPolicy && recoveredPolicy.batch > state.batchesDone) {
    const { batch, scope } = recoveredPolicy;
    const flight = state.directoryFlight;
    if (scope === "request" && flight?.batch === batch) state = quarantineBatch(state, flight);
    const available = scope === "request" && flight?.batch === batch && independentRows(state).length > 0;
    state = { ...state, batchesDone: batch, directoryFlight: undefined,
      failedBatches: state.failedBatches + 1, policyBatches: [...(state.policyBatches ?? []), batch],
      uncoveredBatches: [...(state.uncoveredBatches ?? []), batch], stopReason: available ? undefined : "policy",
      policyStopDetail: available ? undefined : scope === "task" ? "task_scope"
        : flight?.batch === batch ? "no_independent_direction" : "unbound" };
    if (scope === "task") await onTaskPolicy?.(new AgentPolicyError("task"));
    await save(state);
  }
  if (!state.stopReason && state.directoryFlight) {
    const flight = state.directoryFlight;
    state = { ...quarantineBatch(state, flight), batchesDone: flight.batch, failedBatches: state.failedBatches + 1,
      uncertainDirectoryBatches: [...(state.uncertainDirectoryBatches ?? []), flight.batch],
      uncoveredBatches: [...(state.uncoveredBatches ?? []), flight.batch] };
    if (!independentRows(state).length) state.stopReason = "error";
    await save(state);
  }
  while (!state.stopReason) {
    signal.throwIfAborted();
    if (discoveryBudget?.aborted) return { ...state, stopReason: "budget" };
    const started = Date.now();
    const batch = state.batchesDone + 1;
    // Give lost batches replacement slots without extending the plan endlessly.
    const batchCount = plannedBatches + Math.min(state.failedBatches, reconnectDelays.length + 1);
    const count = state.discovery.candidates.length;
    const attempted = state.attemptedDirections ?? [];
    const key = inventory?.directionKey ?? ((value: string) => value.normalize("NFKC")
      .split("|").map(normalized).join("|"));
    const tried = new Set(attempted.map(key));
    const available = new Map<string, string>();
    for (const direction of [...(inventory?.planned ?? []), ...(state.remainingDirections ?? state.discovery.nextSteps)]) {
      const id = key(direction);
      if (id && !tried.has(id) && !available.has(id)) available.set(id, direction);
    }
    const direction = qualifies
      ? prioritizeDirections([...available.values()], state.batchYields ?? [], batch)[0]
      : available.values().next().value;
    const listingReady = Boolean(readDirectory && (state.directory?.rows.length || state.directory?.pending.length));
    const canSearch = state.directoryFence ? independentRows(state).length > 0 : batch <= batchCount || Boolean(direction) || listingReady;
    const demand = await nextBatch(canSearch);
    signal.throwIfAborted();
    if (!demand.count) return { ...state, stopReason: "target" };
    if (!canSearch)
      return state.directoryFence && state.policyBatches?.length
        ? { ...state, stopReason: "policy", policyStopDetail: "no_independent_direction" }
        : { ...state, stopReason: "coverage" };
    if (discoveryBudget?.aborted) return { ...state, stopReason: "budget" };
    const budgetSignals = [demand.reserveSignal, discoveryBudget].filter(s => s !== undefined);
    const batchSignal = budgetSignals.length ? AbortSignal.any([signal, ...budgetSignals]) : signal;
    if (readDirectory && state.directory && !state.directoryFence) {
      try {
        state = { ...state, directory: await prepareDirectory(state.directory, readDirectory, batchSignal) };
      } catch (error) {
        if (discoveryBudget?.aborted && !signal.aborted) return { ...state, stopReason: "budget" };
        if (demand.reserveSignal?.aborted && !signal.aborted) return { ...state, stopReason: "target" };
        throw error;
      }
    }
    const rotate = (state.noNewBatches ?? 0) >= 3;
    const prompt = {
      batch,
      batchCount,
      limit: Math.min(demand.count, candidatesPerBatch),
      previous: { ...state.discovery, nextSteps: [...available.values()] },
      supplemental: batch > batchCount,
      uncoveredBatches: state.uncoveredBatches ?? [],
      independent: false,
      rotate,
      attemptedDirections: attempted,
      direction,
      reserveBatch: Boolean(demand.reserveSignal),
      sourceYields: state.sourceYields,
      directoryCoverage: state.directory && directoryCoverage(state.directory),
    };
    let found: Discovery | undefined;
    let failure: unknown;
    let retry = false;
    let attempt = 0;
    let batchLimit = prompt.limit;
    let directoryRows: DirectoryRow[] = [];
    const preparedRows = readDirectory ? independentRows(state) : [];
    const preparedGroups = new Set(preparedRows.map(row => publicationGroup(row.sourceUrl)));
    const exploreNewSource = Boolean(!state.directoryFence && direction && preparedGroups.size === 1 &&
      batch % 4 === 0 && !demand.reserveSignal);
    const readyRows = exploreNewSource ? [] : preparedRows;
    const group = readyRows[0] ? publicationGroup(readyRows[0].sourceUrl) : "";
    const packet = readyRows.filter(row => publicationGroup(row.sourceUrl) === group)
      .slice(0, demand.reserveSignal ? prompt.limit : candidatesPerBatch);
    if (packet.length) prompt.limit = packet.length;
    if (packet.length) {
      state = { ...state, directoryFlight: { batch, group,
        alternatives: [...new Set(readyRows.map(row => publicationGroup(row.sourceUrl)))].filter(item => item !== group),
        fingerprints: packet.flatMap(directoryFingerprints),
      } };
      await bookmark?.(state);
    }
    while (!found) {
      signal.throwIfAborted();
      try {
        batchLimit = retry ? Math.ceil(prompt.limit / 2) : prompt.limit;
        directoryRows = packet.slice(0, batchLimit);
        found = await search({ ...prompt, limit: batchLimit, retry, directoryRows,
          independent: Boolean(state.directoryFence) }, batchSignal);
        signal.throwIfAborted();
      } catch (error) {
        failure = error;
        if (error instanceof AgentPolicyError) break;
        signal.throwIfAborted();
        if (demand.reserveSignal || discoveryBudget?.aborted) break;
        if (error instanceof SearchLimitError && !retry) {
          retry = true;
          continue;
        }
        if (!transientDiscoveryError(error) || attempt >= retryDelays.length) break;
        const delay = retryDelays[attempt++];
        await onRetry?.(batch, attempt, "connection");
        await wait(delay, undefined, { signal: batchSignal }).catch(error => {
          if (!discoveryBudget?.aborted || signal.aborted) throw error;
        });
        if (discoveryBudget?.aborted) break;
      }
    }
    if (!found && discoveryBudget?.aborted && !(failure instanceof AgentPolicyError))
      return { ...state, directoryFlight: undefined, stopReason: "budget" };
    if (!found && demand.reserveSignal?.aborted && !(failure instanceof AgentPolicyError))
      return { ...state, directoryFlight: undefined, stopReason: "target" };
    const connection = !found && transientDiscoveryError(failure);
    const attemptedDirections = direction && !directoryRows.length ? [...attempted, direction] : attempted;
    if (!found) {
      const consecutiveFailures = (state.consecutiveFailures ?? 0) + 1;
      const optionalFailure = demand.reserveSignal &&
        (failure instanceof SearchLimitError || failure instanceof DiscoveryReceiptError || connection);
      if (optionalFailure) {
        // A speculative attempt must not spend the required batch's retry budget.
        state = { ...state, attemptedDirections, directoryFlight: undefined };
        continue;
      }
      state = {
        ...state,
        batchesDone: batch,
        failedBatches: state.failedBatches + 1,
        uncoveredBatches: [...(state.uncoveredBatches ?? []), batch],
        consecutiveFailures,
        attemptedDirections,
        stopReason: failure instanceof AgentPolicyError ? "policy"
          : connection ? (consecutiveFailures > reconnectDelays.length ? "connection" : undefined)
          : failure instanceof SearchLimitError ? undefined
          : "error",
      };
      if (failure instanceof AgentPolicyError) {
        state.policyBatches = [...(state.policyBatches ?? []), batch];
        if (failure.scope === "task") state.policyStopDetail = "task_scope";
        else if (state.directoryFlight) {
          state = quarantineBatch(state, state.directoryFlight);
          const more = independentRows(state).length > 0;
          state.stopReason = more ? undefined : "policy";
          state.policyStopDetail = more ? undefined : "no_independent_direction";
        } else state.policyStopDetail = "unbound";
      }
      state.directoryFlight = undefined;
      if (failure instanceof AgentPolicyError && failure.scope === "task") await onTaskPolicy?.(failure);
      await save(state);
      if (connection) {
        await onSkip?.(batch, direction, !state.stopReason);
        if (!state.stopReason) await wait(reconnectDelays[consecutiveFailures - 1], undefined, { signal });
      }
      continue;
    }
    const before = new Map(state.discovery.candidates.map(candidate => [candidateReceiptKey(candidate), candidate]));
    const merged = new Map(before);
    const newSources = new Map<string, Set<string>>();
    for (const received of found.candidates) {
      const bound = directoryRows.length ? bindDirectoryCandidate(received, directoryRows) : received;
      const candidate = attachDirectoryRelationships(bound, directoryRows);
      if (operatingSiteScope && candidate.discoveryRecord) {
        const sites = facilityEvidence(candidate).map(({ site, sourceUrl }) => ({ kind: "site" as const, name: site, sourceUrl }));
        candidate.discoveryRecord.relationships = [...(candidate.discoveryRecord.relationships ?? []), ...sites];
      }
      const direct = candidateReceiptKey(candidate);
      if (!candidate.name.trim() || received.discoveryRecord?.evidence.length && !candidate.discoveryRecord?.evidence.length) continue;
      const identity = discoveryIdentity(candidate);
      const sameKey = [...merged].find(([, prior]) => {
        const other = discoveryIdentity(prior);
        if (identity.registration && other.registration) return identity.registration === other.registration;
        if (normalized(candidate.name) === normalized(prior.name) &&
            normalized(candidate.location ?? "") === normalized(prior.location ?? "")) return true;
        return identity.legal && identity.legal === other.legal &&
          candidate.location && candidate.location === prior.location;
      })?.[0];
      const candidateKey = sameKey ?? (identity.registration ? direct + " #" + identity.registration : direct);
      const prior = merged.get(candidateKey);
      if (prior) {
        const record = !discoveryIdentity(prior).registration && identity.registration
          ? candidate.discoveryRecord : prior.discoveryRecord ?? candidate.discoveryRecord;
        if (record) {
          const evidence = [...new Map([...companyDiscoveryEvidence(prior), ...companyDiscoveryEvidence(candidate)]
            .map(item => [JSON.stringify(item), item])).values()];
          const relationships = [...new Map([...(prior.discoveryRecord?.relationships ?? []),
            ...(candidate.discoveryRecord?.relationships ?? [])].map(item => [JSON.stringify(item), item])).values()];
          merged.set(candidateKey, { ...prior, discoveryKey: candidateKey, discoveryRecord: { ...record, evidence, relationships },
            lead: candidatePriority(candidate) > candidatePriority(prior) ? candidate.lead : prior.lead,
            website: prior.website || candidate.website });
        } else if (candidatePriority(candidate) > candidatePriority(prior)) {
          merged.set(candidateKey, { ...prior, lead: candidate.lead, website: prior.website || candidate.website });
        }
        continue;
      }
      if (merged.size >= count + batchLimit) continue;
      merged.set(candidateKey, candidateKey === direct ? candidate : { ...candidate, discoveryKey: candidateKey });
      for (const item of qualifies && !qualifies(candidate) ? [] : companyDiscoveryEvidence(candidate)) {
        const source = discoverySourceKey(item.sourceUrl);
        const companies = newSources.get(source) ?? new Set<string>();
        companies.add(candidateKey);
        newSources.set(source, companies);
      }
    }
    const sourceYields = new Map((state.sourceYields ?? []).map(s => [discoverySourceKey(s.sourceUrl), s]));
    const seen = new Set<string>();
    for (const report of directoryRows.length ? [] : found.sourceReports ?? []) {
      const id = discoverySourceKey(report.sourceUrl);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const prior = sourceYields.get(id);
      sourceYields.set(id, { ...report, scans: (prior?.scans ?? 0) + 1,
        reads: (prior?.reads ?? 0) + Number(report.outcome === "read"),
        newCompanies: (prior?.newCompanies ?? 0) + (newSources.get(id)?.size ?? 0), lastBatch: batch });
    }
    for (const id of new Set(directoryRows.map(row => discoverySourceKey(row.sourceUrl)))) {
      const count = newSources.get(id)?.size ?? 0;
      const prior = sourceYields.get(id);
      if (prior && !seen.has(id) && count)
        sourceYields.set(id, { ...prior, newCompanies: prior.newCompanies + count, lastBatch: batch });
    }
    const measuredDirection = directoryRows.length
      ? state.sourceYields?.find(item => publicationGroup(item.sourceUrl) === group)
      : undefined;
    const measuredKey = measuredDirection
      ? [measuredDirection.region, measuredDirection.activity, measuredDirection.sourceType].join("｜")
      : direction ?? (found.sourceReports?.length === 1
        ? [found.sourceReports[0].region, found.sourceReports[0].activity, found.sourceReports[0].sourceType].join("｜") : "");
    const batchYields = qualifies ? [...state.batchYields ?? [], { batch, direction: measuredKey,
      elapsedMs: Math.max(1, Date.now() - started),
      newCompanies: [...merged].filter(([key, value]) => {
        const prior = before.get(key);
        return prior !== value && qualifies(value) && (!prior || !qualifies(prior));
      }).length }] : undefined;
    state = {
      ...state,
      ...(batchYields ? { batchYields } : {}),
      directory: readDirectory ? addDirectorySources(state.directory && reviewDirectoryRows(state.directory, directoryRows, newSources),
        directoryRows.length ? [] : found.sourceReports ?? [], operatingSiteScope) : state.directory,
      directoryFlight: undefined,
      batchesDone: batch,
      consecutiveFailures: 0,
      attemptedDirections,
      sourceYields: [...sourceYields.values()],
      noNewBatches: merged.size > state.discovery.candidates.length ? 0 : (state.noNewBatches ?? 0) + 1,
      remainingDirections: [...new Set([
        ...[...available.values()].filter(step => (directoryRows.length || step !== direction) && !inventory?.planned.includes(step)),
        ...(directoryRows.length ? [] : found.nextSteps).map(step => step.trim())
          .filter(step => step && !attemptedDirections.some(item => key(item) === key(step))),
      ])],
      discovery: {
        candidates: [...merged.values()],
        queries: [...new Set([...state.discovery.queries, ...(directoryRows.length ? [] : found.queries)])],
        coverage: [state.discovery.coverage, found.coverage]
          .filter(Boolean)
          .join("；"),
        nextSteps: [
          ...new Set([...state.discovery.nextSteps, ...(directoryRows.length ? [] : found.nextSteps)]),
        ],
      },
    };
    await save(state);
  }
  return state;
}
