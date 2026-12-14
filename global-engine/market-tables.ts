import { createPublicDirectoryReader } from "../src/evidence";
import {
  extractDirectoryPage,
  type DirectoryRow,
} from "../src/directory-discovery";
import {
  discoveryTrace,
  interpretMarketTable,
  type MarketSources,
} from "./research-executor";

export function listingSources(sources: MarketSources["sources"]) {
  return sources.filter(
    (s) => s.kind !== "geography" && s.kind !== "classification",
  );
}

// Spend the page budget on distinct documents before following their pagination.
export async function readMarketTables(
  country: string,
  industry: string,
  sources: MarketSources["sources"],
  signal: AbortSignal,
) {
  const read = createPublicDirectoryReader();
  const list = [
    ...new Map(listingSources(sources).map((s) => [s.url, s])).values(),
  ];
  const queue = list.map((s) => ({ source: s, url: s.url })),
    visited = new Set<string>();
  const confirmed: Array<{
    name: string;
    brandName: string;
    plant: string;
    place: string;
    url: string;
    quote: string;
  }> = [];
  const leads: Array<{ name: string; place: string; url: string }> = [];
  const pages: { url: string; status: string; rows: number }[] = [];
  let cursor = 0;
  while (cursor < queue.length && visited.size < Math.max(12, list.length)) {
    signal.throwIfAborted();
    const { source, url } = queue[cursor++];
    if (visited.has(url)) continue;
    visited.add(url);
    try {
      const document = await read(url, signal);
      const { rows, next } = extractDirectoryPage(document, url, true);
      pages.push({
        url: document.url,
        status: rows.length ? "已读表行" : "无结构化表行，由联网渠道继续读取",
        rows: rows.length,
      });
      for (const link of next)
        if (!visited.has(link)) queue.push({ source, url: link });
      const groups: DirectoryRow[][] = [];
      for (let i = 0; i < rows.length; i += 60)
        groups.push(rows.slice(i, i + 60));
      let index = 0;
      async function consume() {
        while (index < groups.length) {
          const entries = await interpretMarketTable(
            country,
            industry,
            source,
            groups[index++],
            signal,
          );
          for (const e of entries) {
            if (e.operation) confirmed.push(e);
            else leads.push({ name: e.name, place: e.place, url: e.url });
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(3, groups.length) }, consume),
      );
    } catch (e) {
      signal.throwIfAborted();
      pages.push({
        url,
        status: "读取或解释未完成 · " + String(e).slice(0, 150),
        rows: 0,
      });
    }
  }
  const pending = [...new Set(queue.slice(cursor).map((p) => p.url))].filter(
    (u) => !visited.has(u),
  );
  discoveryTrace("本轮名录原件读取", {
    pages,
    pending,
    confirmed: confirmed.length,
    leads: leads.length,
  });
  return { confirmed, leads, pages, pending };
}
