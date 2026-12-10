import type { DiscoveryState } from "./discovery";

export function plusTiming(totalMs: number) {
  return {
    discoveryMs: Math.floor(totalMs * 0.6),
    researchMs: Math.floor(totalMs * 0.9),
  };
}

function parts(direction: string) {
  return direction.normalize("NFKC").toLocaleLowerCase().split("|").map(part => part.trim());
}

export function prioritizeDirections(
  directions: string[],
  yields: NonNullable<DiscoveryState["batchYields"]>,
  batch: number,
) {
  const recent = yields.slice(-16).filter(item => item.direction);
  if (recent.length < 3) return directions;
  const ranked = directions.map(direction => {
    const labels = parts(direction);
    const comparable = recent.filter(item => {
      const previous = parts(item.direction);
      return labels.length >= 3 && previous[2] === labels[2] &&
        (previous[0] === labels[0] || previous[1] === labels[1]);
    });
    const total = comparable.reduce((out, item) => ({
      companies: out.companies + item.newCompanies, ms: out.ms + item.elapsedMs,
    }), { companies: 0, ms: 0 });
    const rate = total.ms ? total.companies * 60_000 / total.ms : 0;
    const depleted = comparable.slice(-2).length === 2 && comparable.slice(-2).every(item => item.newCompanies === 0);
    return { direction, rate, explored: comparable.length > 0, depleted };
  });
  return ranked.sort((a, b) => Number(a.depleted) - Number(b.depleted) ||
    (batch % 4 === 0 ? Number(a.explored) - Number(b.explored) : b.rate - a.rate))
    .map(item => item.direction);
}
