import { z } from "zod";
import { disclosureSourceKey } from "./disclosures";
import type { FirstCompanyReport, ReviewedReportEntry } from "./domain";
import type { Candidate } from "./company-queue";
import { contactUse, equivalentCompany, namesCompany, numberSupport } from "./profile-report-first";

export const independentReportReviewSchema = z.object({
  sources: z.array(z.object({
    url: z.string(), status: z.enum(["read", "restricted", "not_read"]),
  })),
  decisions: z.array(z.object({
    finding: z.number().int().min(1),
    outcome: z.enum(["supported", "unsupported", "not_read"]),
    sourceUrl: z.string(),
    subject: z.string(),
    relation: z.enum(["legal_entity", "parent_or_group", "facility", "project", "unresolved"]),
    recordScope: z.enum(["single_entity_record", "same_row", "same_section", "unresolved"]),
    entityAnchor: z.string(),
    quote: z.string(),
    context: z.string(),
    value: z.string(),
    purpose: z.string(),
    reasoning: z.string(),
  })),
});
export type IndependentReportReview = z.infer<typeof independentReportReviewSchema>;
export type LoggedReportReview = { review: IndependentReportReview; observedUrls: string[] };

export function independentReportReviewPrompt(report: FirstCompanyReport, candidate: Candidate) {
  const findings = report.findings.map((f, index) => ({
    finding: index + 1, claim:f.claim, sourceUrl:f.sourceUrl, subject:f.subject, scope:f.scope,
    quote:f.quote, period:f.period, field:f.disclosure?.field, value:f.disclosure?.value,
  }));
  return `你是独立公开原文审阅员。目标企业：${candidate.name}，地点：${candidate.location ?? ""}。下面是另一位研究员本轮写的报告及候选主张。必须实际打开公开原件，不能仅复述报告或依据检索摘要，也不外联。逐条核对合法主体、集团、分支或具体厂站及数值口径。
单主体工商卡可用记录抬头或登记号绑定下方字段，无需每个字段重复公司名。多主体表必须证明同一行；分节文件必须定位同一页同一标题小节。重新记录实际看见的短原文、含单位／期间的局部上下文、同页实际抬头（entityAnchor）及原件网址页码。不同页不能拼。原文只支持报价或规划时不认定采购、验收或投产。关联方金额不得归为目标法人。企业电话或邮箱仅在身份与用途明确时支持，标刊载渠道，不能冒充本人直联。支持项填原文 value，若无法定位值把该项标未支持；不能复读原件标 not_read。没有证据不要补写来源。
原文开到哪条网址，就在 sources 如实标 read / restricted / not_read。引用报告的同一原件页。分别记录支持、不支持、不曾读到。
同一 URL 和页码集中读一次，利用该页核对多条；只有确实未取得局部原文才切换页或检索。优先核高错误风险的主体行、不同财务单位、母公司与目标企业电话的归属。第12次网页操作前开始收束，优先交已有原文的独立审阅，剩余明确标未审。不需要为交全而重读所有主张。
报告：${report.report}
按原页分组的候选主张：${JSON.stringify(Object.groupBy(findings, item => disclosureSourceKey(item.sourceUrl)))}`;
}

export function admitIndependentReportReview(report: FirstCompanyReport, candidate: Candidate,
  review: IndependentReportReview, observedUrls: readonly string[]): ReviewedReportEntry[] {
  if (!equivalentCompany(report.name, candidate.name)) return [];
  const snippet = /search snippet|摘要|snippet|trecho do resultado/iu;
  const first = new Set(report.reviews.filter(x=>x.outcome==="read"&&!snippet.test(x.detail))
    .map(x=>disclosureSourceKey(x.url)).filter(Boolean));
  const second = new Set(review.sources.filter(x=>x.status==="read").map(x=>disclosureSourceKey(x.url)).filter(Boolean));
  const opened = new Set(observedUrls.map(disclosureSourceKey).filter(Boolean));
  const seen=new Set<number>();
  const accepted: ReviewedReportEntry[] = review.decisions.flatMap(d => {
    const entry=report.findings[d.finding-1];
    const url=disclosureSourceKey(d.sourceUrl);
    if (!entry || seen.has(d.finding) || d.outcome!=="supported" || !url ||
        url!==disclosureSourceKey(entry.sourceUrl) || !first.has(url) || !second.has(url) || !opened.has(url) ||
        d.recordScope==="unresolved" || d.relation==="unresolved" || !d.quote.trim() ||
        !d.entityAnchor.trim() || !d.reasoning.trim()) return [];
    const entity = equivalentCompany(d.subject, report.name);
    const context=[d.quote,d.context].filter(Boolean).join(" ");
    const targetAnchor = [d.entityAnchor,d.quote].some(part =>
      namesCompany(part,report.name) || namesCompany(part,candidate.name) ||
      entity && namesCompany(part,d.subject));
    if (!targetAnchor) return [];
    if (d.recordScope==="same_row" && (!d.context.trim() ||
        !d.context.split(/\r?\n/u).some(line => namesCompany(line,d.subject) &&
          (line.includes(d.quote) || !!d.value.trim() && line.includes(d.value.trim()))))) return [];
    if (d.recordScope==="same_section" && !d.context.trim()) return [];
    if (/\\b(?:private address|home address|passport|domicile priv[eé])\\b|私人住址|私人证件/iu.test(context)) return [];
    if (!entity && d.relation!=="parent_or_group") return [];
    const scope = d.relation==="parent_or_group" ? "group" : d.relation;
    if (entry.scope==="group" && scope!=="group") return [];
    if (entry.category==="项目与采购角色" &&
        /\\b(?:devis estimatif|quotation|pro forma invoice|offre commerciale)\\b|报价单/iu.test(context) &&
        !/commissioned|purchase order issued|mis en service|march[eé] attribu[eé]|已投产|已下单/iu.test(context)) return [];
    const field=entry.disclosure?.field;
    if (field==="workPhone"||field==="workEmail") return [];
    if (field==="relatedOffice" && (d.relation!=="parent_or_group" || entity ||
        !namesCompany(d.quote,d.subject))) return [];
    const value=d.value.trim() && context.includes(d.value.trim()) ? d.value.trim() : "";
    if (field==="office" && (scope!=="legal_entity" || !entity || !value ||
        !/telephone|t[eé]l|phone|switchboard|contact|courriel|e-?mail|总机|电话|邮箱|هاتف/iu.test(context) ||
        !/^(?:[^\\s@]+@[^\\s@]+\\.[^\\s@]+|\\+?[\\d ().–-]{7,})$/u.test(value))) return [];
    seen.add(d.finding);
    const {disclosure:_raw,...base}=entry;
    const purpose=[field==="office" ? contactUse(context,value,d.purpose) : "",d.purpose].filter(Boolean).join(" · ");
    return [{ ...base, finding:d.finding, reviewBasis:"independent-native" as const,
      subject:d.subject, scope, quote:d.quote, entityQuote:d.entityAnchor, contextQuote:d.context, field, value, purpose,
      claim: "来源原文 " + d.quote,
      period:entry.period && numberSupport(entry.period,context) ? entry.period : "",
      eventDate:entry.eventDate && numberSupport(entry.eventDate,context) ? entry.eventDate : "" }];
  });
  return accepted.filter(item => item.field!=="relatedOffice" || accepted.some(relation =>
    relation.field==="ownership" && equivalentCompany(relation.subject,report.name) &&
    namesCompany(relation.quote,item.subject)));
}
