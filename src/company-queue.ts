import type { z } from "zod";
import type { discoverySchema } from "./domain";

export type Candidate = z.infer<typeof discoverySchema>["candidates"][number];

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
      for (const candidate of candidates) {
        if (seen.has(candidate.name)) continue;
        seen.add(candidate.name);
        pending.push(candidate);
      }
      start();
    },
    async drain() {
      while (lanes.size) await Promise.all(lanes);
      if (failure) throw failure.error;
      signal.throwIfAborted();
    },
  };
}
