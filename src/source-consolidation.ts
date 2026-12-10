import { z } from "zod";
import type { Disclosure, Dossier, ResearchSubmission } from "./domain";
import { admitDisclosures, disclosureSourceKey, matchesExcerpt, matchingPublicPage, type DisclosureCheck } from "./disclosures";
import type { PublicPage } from "./historical-research/evidence";
import { protectResearchText } from "./research-privacy";
import { receiptProofKey } from "./profile-receipts";

const fields = ["registration", "ownership", "finance", "relatedOffice", "business", "size", "activity", "project",
  "address", "office", "profileFact"] as const;
const MAX_SOURCES = 8;
const MAX_ITEMS_PER_SOURCE = 5;
const MAX_TEXT_PER_SOURCE = 3400;
const MAX_ITEMS = 24;
const originalRead = /search snippet|摘要|snippet|trecho do resultado/iu;
const privateContext = /私人|证件|住宅|住址|隐私|cpf|passport|social security|résidence privée|domic[ií]lio particular/iu;

export const consolidationSchema = z.object({
  rows: z.array(z.object({
    sourceRef: z.string(),
    field: z.enum(fields),
    value: z.string(),
    subject: z.string(),
    name: z.string(),
    claim: z.string(),
    quote: z.string(),
    entityQuote: z.string(),
    contextQuote: z.string(),
    recordKey: z.string(),
    date: z.string(),
    eventDate: z.string(),
  })).max(MAX_ITEMS),
});
export type ConsolidationResult = z.infer<typeof consolidationSchema>;
const key = (url: string, quote: string) =>
  disclosureSourceKey(url) + "|" + quote.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

type EvidenceItem = { category: string; claim: string; quote: string; date: string;
  entityQuote?: string; contextQuote?: string; recordKey?: string };
export type ConsolidationSource = { ref: string; url: string; title: string; pageText: string; items: EvidenceItem[] };

export function planSourceConsolidation(d: Dossier, receipt: ResearchSubmission, pages: ReadonlyMap<string, PublicPage>) {
  const observedReads = new Set((receipt.sourceReads ?? []).filter(item => item.outcome === "read" &&
    !originalRead.test(item.detail)).map(item => disclosureSourceKey(item.url)));
  const visible = new Set([...d.facts.filter(f => f.kind === "fact"), ...(d.sourceFacts ?? []), ...(d.disclosures ?? [])]
    .map(item => key(item.sourceUrl, item.quote)));
  const considered = new Set<string>();
  const grouped = new Map<string, { url: string; title: string; pageText: string; items: EvidenceItem[]; gaps: number }>();
  const inputs = [
    ...receipt.facts.filter(item => item.kind === "fact" && item.category !== "联系渠道")
      .map(item => ({ url: item.sourceUrl, category: item.category, claim: item.claim, quote: item.quote, date: item.eventDate,
        entityQuote: item.entityQuote, contextQuote: item.contextQuote, recordKey: item.recordKey })),
    ...(receipt.disclosures ?? []).filter(item => fields.includes(item.field as typeof fields[number]))
      .map(item => ({ url: item.sourceUrl, category: item.field, claim: item.purpose, quote: item.quote, date: item.eventDate || item.date,
        entityQuote: item.entityQuote, contextQuote: item.contextQuote, recordKey: item.recordKey })),
  ];
  let eligible = 0, missing = 0;
  for (const input of inputs) {
    const url = disclosureSourceKey(input.url);
    const page = matchingPublicPage(pages, input.url);
    if (!url || !input.quote.trim() || (!observedReads.has(url) && (!page || !matchesExcerpt(page, input.quote)))) continue;
    const combined = [input.claim, input.quote, input.entityQuote, input.contextQuote, input.recordKey].filter(Boolean).join("\n");
    if (privateContext.test(combined) || protectResearchText(combined) !== combined) continue;
    const index = key(url, input.quote);
    if (considered.has(index)) continue;
    considered.add(index);
    eligible++;
    if (visible.has(index)) continue;
    missing++;
    const group = grouped.get(url) ?? { url, title: protectResearchText(page?.title ?? ""), pageText: "", items: [], gaps: 0 };
    group.gaps++;
    if (group.items.length < MAX_ITEMS_PER_SOURCE) {
      group.items.push({ category: input.category, claim: input.claim.slice(0, 480), quote: input.quote.slice(0, 950), date: input.date,
        entityQuote: input.entityQuote?.slice(0, 850), contextQuote: input.contextQuote?.slice(0, 1250),
        recordKey: input.recordKey?.slice(0, 40) });
      if (page && group.pageText.length < MAX_TEXT_PER_SOURCE) {
        const at = page.text.indexOf(input.quote.trim().slice(0, 75));
        const evidence = at < 0 ? page.text.slice(0, 900) : page.text.slice(Math.max(0, at - 480), at + 850);
        // Keep each observed quotation separate. Do not present stitched excerpts as original continuous prose.
        const sanitized = protectResearchText(evidence);
        if (!privateContext.test(sanitized) && !group.pageText.includes(sanitized)) {
          group.pageText += (group.pageText ? "\n[独立摘录边界]\n" : "") + sanitized;
          group.pageText = group.pageText.slice(0, MAX_TEXT_PER_SOURCE);
        }
      }
    }
    grouped.set(url, group);
  }
  const visibleFields = new Set((d.disclosures ?? []).map(record => record.field));
  const hasRelevantGap = [...grouped.values()].some(group => group.items.some(item =>
    ["registration", "ownership", "finance", "size", "project"].includes(item.category) &&
    !visibleFields.has(item.category as Disclosure["field"])));
  if (eligible < 8 || missing < 3 || missing / eligible < .25 && !hasRelevantGap) return;
  const sources: ConsolidationSource[] = [...grouped.values()].sort((a, b) => b.gaps - a.gaps)
    .slice(0, MAX_SOURCES).map(({ url, title, items, pageText }, i) => {
      const identity = d.facts.filter(fact => fact.kind === "fact" && fact.category === "主体与地点" &&
        disclosureSourceKey(fact.sourceUrl) === url && !privateContext.test(fact.quote) &&
        protectResearchText(fact.quote) === fact.quote && !items.some(item => item.quote === fact.quote))
        .slice(0, 2).map(fact => ({ category: "已核身份原文", claim: "", quote: fact.quote.slice(0, 850), date: fact.eventDate }));
      return { ref: String(i + 1), url, title, items: [...identity, ...items], pageText };
    });
  return { eligible, missing, sources };
}

export function sourceConsolidationPrompt(d: Dossier, plan: NonNullable<ReturnType<typeof planSourceConsolidation>>) {
  return `仅整理本次研究取得的公开原文。不得重新检索或访问任何工具，不得使用常识补值。只返回已能绑定目标主体与局部原文的字段。
目标主体范围：${JSON.stringify({ name: d.name, aliases: d.aliases, country: d.country, city: d.city })}。
从 sourceRef 对应的同一次回执和页面证据提取。claim 为可读中文，保留主体/集团/厂址、时期、单位和用途；value 与 quote 必须为原文字值。entityQuote 和 contextQuote 可分别给同一原始页面和局部记录的主体与指标表头，recordKey 只用原件的真实相同记录号。不同摘录之间的边界不能当作连续原文。空值留空。不得把法人关联、历史或企业转接填成个人直联。只提交不在正式档案中的高价值事实。
${JSON.stringify(plan.sources)}`;
}

export function consolidateSources(d: Dossier, result: ConsolidationResult, sources: ConsolidationSource[],
  pages: ReadonlyMap<string, PublicPage>, audit?: (check: DisclosureCheck) => void) {
  const entries = new Map(sources.map(item => [item.ref, item]));
  const proposed: Disclosure[] = [];
  const confirmedReceipts = new Set<string>();
  for (const row of result.rows) {
    const source = entries.get(row.sourceRef);
    if (!source || !row.claim.trim() || privateContext.test(row.claim + " " + row.quote)) {
      audit?.({ field: row.field, url: source?.url ?? "", reason: "输出不属于本次原件，或内容不适合按公开字段归档" });
      continue;
    }
    const page = matchingPublicPage(pages, source.url);
    if (!row.quote.trim()) continue;
    if (!page) {
      const evidence = [row.quote, row.entityQuote, row.contextQuote].filter(value => value.trim());
      if (!evidence.every(value => source.items.some(item =>
        [item.quote, item.entityQuote, item.contextQuote].some(fragment => fragment?.includes(value.trim()))))) {
        audit?.({ field: row.field, url: source.url, reason: "核查返回的段落在本次原回执未找到" }); continue;
      }
      const singleOriginal = source.items.some(item => evidence.every(value => item.quote.includes(value.trim())));
      if (!singleOriginal && !row.recordKey.trim()) {
        audit?.({ field: row.field, url: source.url, reason: "执行器未能复读且原回执未给同一段落或记录号" }); continue;
      }
      confirmedReceipts.add(receiptProofKey(source.url, row.quote));
    }
    proposed.push({ ...row, purpose: row.claim, sourceUrl: source.url, originalRead: true });
  }
  const fresh = admitDisclosures({ ...d }, [...(d.disclosures ?? []), ...proposed], pages, audit, "", confirmedReceipts).disclosures ?? [];
  const existing = new Set((d.disclosures ?? []).map(item => key(item.sourceUrl, item.quote) + "|" + item.field + "|" + item.value));
  const additions = fresh.filter(item => !existing.has(key(item.sourceUrl, item.quote) + "|" + item.field + "|" + item.value));
  return additions.length ? { ...d, disclosures: [...(d.disclosures ?? []), ...additions] } : d;
}
