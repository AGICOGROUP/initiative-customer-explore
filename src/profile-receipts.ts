import type { ContactFollowup, ResearchSubmission } from "./domain";

const agreed = new WeakMap<ResearchSubmission, ReadonlySet<string>>();
const empty: ReadonlySet<string> = new Set();
const summary = /snippet|摘要|trecho do resultado/iu;

const urlKey = (value: string) => {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return "";
    if (!/^#page=\d+$/iu.test(url.hash)) url.hash = "";
    return url.href;
  } catch {
    return "";
  }
};
export const receiptProofKey = (url: string, quote: string) =>
  urlKey(url) + "|" + quote.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

export function receiptProof(receipt: ResearchSubmission) {
  return agreed.get(receipt) ?? empty;
}

export function rememberIndependentReading(merged: ResearchSubmission, first: ResearchSubmission, extra: ContactFollowup) {
  const read = (items: NonNullable<ResearchSubmission["sourceReads"]>) =>
    new Set(items.filter(review => review.outcome === "read" && !summary.test(review.detail)).map(review => urlKey(review.url)));
  const firstRead = read(first.sourceReads ?? []);
  const secondRead = read(extra.reviews);
  const quotes = (round: ResearchSubmission | ContactFollowup) =>
    [...round.facts.filter(f => f.kind === "fact"), ...(round.disclosures ?? [])]
      .filter(item => {
        const url = urlKey(item.sourceUrl);
        return url && firstRead.has(url) && secondRead.has(url) && item.quote.trim().length >= 16;
      }).map(item => receiptProofKey(item.sourceUrl, item.quote));
  const before = new Set(quotes(first));
  agreed.set(merged, new Set(quotes(extra).filter(key => before.has(key))));
}
