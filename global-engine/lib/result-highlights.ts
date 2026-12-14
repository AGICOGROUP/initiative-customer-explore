export const foldResultText = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

export function matchRanges(text: string, terms: readonly string[]): [number, number][] {
  if (!terms.length || !text) return [];
  const folded = foldResultText(text);
  const ranges: [number, number][] = [];
  for (const term of terms) {
    if (!term) continue;
    for (let i = folded.indexOf(term); i >= 0; i = folded.indexOf(term, i + 1)) ranges.push([i, i + term.length]);
  }
  if (!ranges.length) return [];
  // A displayed character can fold into several characters, or include combining marks.
  const starts: number[] = [], ends: number[] = [];
  for (const match of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    const length = foldResultText(match[0]).length;
    for (let i = 0; i < length; i++) {
      starts.push(match.index);
      ends.push(match.index + match[0].length);
    }
  }
  const merged: [number, number][] = [];
  for (const [from, to] of ranges.sort((a,b) => a[0] - b[0])) {
    const start = starts[from], end = ends[to-1], previous = merged.at(-1);
    if (previous && start <= previous[1]) previous[1] = Math.max(previous[1], end);
    else merged.push([start, end]);
  }
  return merged;
}
