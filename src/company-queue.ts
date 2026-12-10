import type { z } from "zod";
import type { discoverySchema } from "./domain";

export type Candidate = z.infer<typeof discoverySchema>["candidates"][number];
export const candidateReceiptKey = (candidate: Candidate) =>
  candidate.discoveryKey ?? (candidate.location ? `${candidate.name} @ ${candidate.location}` : candidate.name);

export function candidatePriority(candidate: Candidate) {
  const lead = candidate.lead;
  if (!lead || ![lead.location, lead.action, lead.quote].every((field) => field.trim()))
    return 0;
  const source = URL.canParse(lead.sourceUrl) ? new URL(lead.sourceUrl) : undefined;
  if (!source || !["http:", "https:"].includes(source.protocol) || source.username ||
      source.password || !source.hostname.includes("."))
    return 0;
  return { open: 3, investment: 2, permit: 1 }[lead.kind] ?? 0;
}

// Discovery publishes cumulative, already deduplicated batches. Each company
// gets one slot until its research, evidence checks and writeback are finished.
export function companyQueue(
  completed: string[],
  research: (candidate: Candidate) => Promise<void>,
  signal: AbortSignal,
  concurrency = 10,
) {
  const seen = new Set(completed);
  const pending: Candidate[] = [];
  const lanes = new Set<Promise<void>>();
  let failure: { error: unknown } | undefined;
  async function work() {
    while (pending.length && !failure && !signal.aborted) {
      try {
        await research(pending.shift()!);
      } catch (error) {
        failure = { error };
      }
    }
  }
  function start() {
    while (
      pending.length &&
      lanes.size < concurrency &&
      !failure &&
      !signal.aborted
    ) {
      const lane = work();
      lanes.add(lane);
      void lane.then(() => {
        lanes.delete(lane);
        start();
      });
    }
  }
  return {
    submit(candidates: Candidate[]) {
      const waiting = new Map(pending.map((candidate, i) => [candidateReceiptKey(candidate), i]));
      for (const candidate of candidates) {
        const key = candidateReceiptKey(candidate);
        if (seen.has(key)) {
          const existing = waiting.get(key);
          if (existing !== undefined && candidatePriority(candidate) > candidatePriority(pending[existing]))
            pending[existing] = candidate;
          continue;
        }
        seen.add(key);
        waiting.set(key, pending.length);
        pending.push(candidate);
      }
      pending.sort((a, b) => candidatePriority(b) - candidatePriority(a));
      start();
    },
    async drain() {
      while (lanes.size) await Promise.all(lanes);
      if (failure) throw failure.error;
      signal.throwIfAborted();
    },
  };
}
