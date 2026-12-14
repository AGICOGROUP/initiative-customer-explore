import type { Draft } from "../merge"

export function takeNew(seen: Set<string>, drafts: Draft[], keyOf: (draft: Draft) => string): Draft[] {
  const fresh: Draft[] = []
  for (const draft of drafts) {
    const key = keyOf(draft)
    if (!key || seen.has(key)) continue
    seen.add(key)
    fresh.push(draft)
  }
  return fresh
}

export async function runDiscoveryRounds(options: {
  limit: number
  maxSweeps: number
  first: () => Promise<Draft[]>
  next: (sweep: number) => Promise<Draft[]>
  keyOf: (draft: Draft) => string
}): Promise<{ drafts: Draft[]; sweeps: number; reason: "limit" | "dry" | "paused" }> {
  const seen = new Set<string>()
  const drafts = takeNew(seen, await options.first(), options.keyOf)
  if (drafts.length >= options.limit) return { drafts, sweeps: 1, reason: "limit" }
  let sweeps = 1
  for (let sweep = 1; sweep <= options.maxSweeps && drafts.length < options.limit; sweep += 1) {
    sweeps = sweep + 1
    const fresh = takeNew(seen, await options.next(sweep), options.keyOf)
    if (fresh.length === 0) return { drafts, sweeps, reason: "dry" }
    drafts.push(...fresh)
    if (drafts.length >= options.limit) return { drafts, sweeps, reason: "limit" }
  }
  return { drafts, sweeps, reason: "paused" }
}
