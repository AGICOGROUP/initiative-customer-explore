import { candidateReceiptKey } from "../company-queue";
import type { z } from "zod";
import type { discoverySchema } from "../domain";

export type Candidate = z.infer<typeof discoverySchema>["candidates"][number];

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
  compare = (a: Candidate, b: Candidate) => candidatePriority(b) - candidatePriority(a),
) {
  const seen = new Set(completed);
  const pending: Candidate[] = [];
  const lanes = new Set<Promise<void>>();
  let background: Promise<void> | undefined;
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
      lanes.size + Number(Boolean(background)) < concurrency &&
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
    tryBackground(task: () => Promise<void>) {
      // A supplemental job never queues ahead of known baseline work. Keep
      // another slot available for the next discovery batch.
      if (background || pending.length || lanes.size + 1 >= concurrency || failure || signal.aborted) return false;
      background = Promise.resolve().then(task).catch(error => {
        failure = { error };
      }).finally(() => {
        background = undefined;
        start();
      });
      return true;
    },
    submit(candidates: Candidate[]) {
      const waiting = new Map(pending.map((candidate, i) => [candidateReceiptKey(candidate), i]));
      for (const candidate of candidates) {
        if (seen.has(candidateReceiptKey(candidate)) || seen.has(candidate.name)) {
          const existing = waiting.get(candidateReceiptKey(candidate));
          if (existing !== undefined && candidatePriority(candidate) > candidatePriority(pending[existing]))
            pending[existing] = candidate;
          continue;
        }
        seen.add(candidateReceiptKey(candidate));
        waiting.set(candidateReceiptKey(candidate), pending.length);
        pending.push(candidate);
      }
      pending.sort(compare);
      start();
    },
    async drain() {
      while (lanes.size || background) await Promise.all([...lanes, ...(background ? [background] : [])]);
      if (failure) throw failure.error;
      signal.throwIfAborted();
    },
  };
}
