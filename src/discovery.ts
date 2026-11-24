import { SearchLimitError } from "./agent";
import type { discoverySchema } from "./domain";
import type { z } from "zod";

type Discovery = z.infer<typeof discoverySchema>;
export type DiscoveryState = {
  discovery: Discovery;
  batchesDone: number;
  failedBatches: number;
};
type DiscoveryRequest = {
  batch: number;
  batchCount: number;
  limit: number;
  retry: boolean;
  previous: Discovery;
};
const candidatesPerBatch = 12;

export async function discoverInBatches({
  limit,
  signal,
  previous,
  search,
  save,
}: {
  limit: number;
  signal: AbortSignal;
  previous?: DiscoveryState;
  search: (request: DiscoveryRequest) => Promise<Discovery>;
  save: (state: DiscoveryState) => Promise<void>;
}) {
  let state = previous ?? {
    discovery: { candidates: [], queries: [], coverage: "", nextSteps: [] },
    batchesDone: 0,
    failedBatches: 0,
  };
  const batchCount = Math.ceil(limit / candidatesPerBatch);
  let lastError: unknown;
  for (let batch = state.batchesDone + 1; batch <= batchCount; batch++) {
    const room = limit - state.discovery.candidates.length;
    if (room <= 0) break;
    signal.throwIfAborted();
    const prompt = {
      batch,
      batchCount,
      limit: Math.min(room, candidatesPerBatch),
      previous: state.discovery,
    };
    let found: Discovery;
    try {
      try {
        found = await search({ ...prompt, retry: false });
      } catch (error) {
        if (!(error instanceof SearchLimitError)) throw error;
        signal.throwIfAborted();
        found = await search({
          ...prompt,
          limit: Math.ceil(prompt.limit / 2),
          retry: true,
        });
      }
    } catch (error) {
      signal.throwIfAborted();
      lastError = error;
      state = {
        ...state,
        batchesDone: batch,
        failedBatches: state.failedBatches + 1,
      };
      await save(state);
      if (error instanceof SearchLimitError) continue;
      break;
    }
    const merged = new Map<string, Discovery["candidates"][number]>();
    for (const candidate of [
      ...state.discovery.candidates,
      ...found.candidates,
    ]) {
      const key = candidate.name
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, "");
      if (key && !merged.has(key)) merged.set(key, candidate);
    }
    state = {
      batchesDone: batch,
      failedBatches: state.failedBatches,
      discovery: {
        candidates: [...merged.values()].slice(0, limit),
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
  if (lastError && !state.discovery.queries.some((query) => query.trim()))
    throw lastError;
  return state;
}
