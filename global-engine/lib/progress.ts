export type DiscoveryStage = "directory" | "regional" | "review" | "identity";

export function estimateRemaining(samples: number[], attempt: number, remaining: number, now: number) {
  const from = Math.max(attempt, now - 300_000);
  const recent = samples.filter(at => at >= from && at <= now);
  const elapsed = now - from;
  return remaining > 0 && attempt > 0 && recent.length >= 3 && elapsed >= 15_000
    ? Math.max(1, Math.ceil(remaining * elapsed / recent.length / 60_000))
    : null;
}
