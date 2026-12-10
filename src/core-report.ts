import { validateDossier } from "./domain";
import { reconcileVerifiedSummary } from "./evidence";
import { disclosedDossier, disclosureLabel, profileDisclosureLabels } from "./disclosures";

const plain = (value: string) =>
  value
    .replace(/[\r\n]+/g, " ")
    .replace(/[\\`*_\[\]<>]/g, "\\$&")
    .trim() || "未核实";

export function renderResearchCards(
  runId: string,
  country: string,
  summary: string,
  rows: { dossier?: unknown; relation?: unknown }[],
) {
  const lines = [
    `# ${plain(country)}客户研究清单`,
    "",
    `任务编号 \`${runId}\``,
    "",
    plain(summary),
  ];
  for (const row of rows) {
    const dossier = validateDossier(row.dossier);
    const sourceFacts = (dossier.sourceFacts ?? []).map(fact =>
      `- 来源披露 · ${plain(fact.category)} ${plain(fact.claim)} · ${plain(fact.sourceUrl)}`);
    const background = (dossier.disclosures ?? []).flatMap(item => {
      const label = item.field === "project" ? "项目进展" : item.field === "activity" ? "经营活动" :
        profileDisclosureLabels[item.field as keyof typeof profileDisclosureLabels];
      return label ? [`- ${label} ${plain(item.value)} · ${plain(disclosureLabel(item))} · ${plain(item.sourceUrl)}`] : [];
    });
    if (dossier.discoveryResult) {
      const discovery = dossier.discoveryResult;
      lines.push("", `## ${plain(dossier.name)}`, "",
        `- ${dossier.fieldAudit?.length ? "发现阶段出处" :
          discovery.status === "source-supported" ? "公开原文支持 · 未逐家复核" : "待核线索"} · ${plain(dossier.city || dossier.country)}`,
        `- 匹配依据 ${plain(dossier.fit)}`);
      for (const source of discovery.evidence)
        lines.push(`- ${source.basis === "original" ? "原文" : "线索"} ${plain(source.quote)} · ${plain(source.sourceUrl)}`);
      if (dossier.fieldAudit?.length) {
        const shown = disclosedDossier(dossier);
        lines.push(`- 官网 ${plain(shown.website)}`,
          `- 地址 ${shown.addresses.map(a => plain(a.address)).join(" / ") || "未核实"}`,
          `- 公开联系渠道 ${shown.contacts.map(c => `${plain(c.name || c.role)} ${plain(c.channel)}`).join(" / ") || "未核实"}`, ...background, ...sourceFacts);
      }
      continue;
    }
    const d = disclosedDossier(reconcileVerifiedSummary(dossier));
    lines.push(
      "",
      `## ${plain(d.name)}`,
      "",
      `- 匹配状态 ${d.match === "matched" ? "已确认" : "待核实"} · ${d.depth === "complete" ? "深查完成" : "有调查缺口"} · ${plain(String(row.relation || ""))}`,
      `- ${d.match === "matched" ? "地区" : "调查地区（归属待核实）"} ${plain(d.country)} · ${plain(d.city)}`,
      `- 官网 ${plain(d.website)}`,
      `- 地址 ${d.addresses.map((a) => `${plain(a.type)} ${plain(a.address)}`).join(" / ") || "未核实"}`,
      `- 业务与设备适配 ${plain(d.business)} / ${plain(d.fit)}`,
      `- 体量与活跃 ${plain(d.size)} / ${plain(d.activity)}`,
      ...background,
      ...sourceFacts,
      `- 开发价值 ${d.score === null ? "待评估" : `${d.score}/9 · ${d.grade}`}`,
      `- 评分理由 ${d.reasons.map(plain).join("；") || "待补足依据"}`,
      `- 采购线索 ${plain(d.procurementRole)} / ${plain(d.opportunity)}`,
      `- 开发建议（研判） ${plain(d.suggestion)}`,
      `- 公开联系渠道 ${d.contacts.map((c) => `${plain(c.name || c.role)} ${plain(c.channel)}`).join(" / ") || "未核实"}`,
      `- 主要来源 ${[...new Set(d.facts.filter((fact) => fact.kind === "fact").map((fact) => plain(fact.sourceUrl)))].join(" / ") || "未核实"}`,
      `- 评分证据 ${[...new Set(d.assessmentEvidence?.map((item) => plain(item.sourceUrl)))].join(" / ") || "见结构化档案"}`,
      `- 调查缺口 ${d.gaps.map((gap) => `${gap.category}，${plain(gap.detail)}`).join("；") || "暂无"}`,
    );
    if (d.publicReport) {
      lines.push("", "### 首轮公开研究原稿", "",
        "原稿用于追溯与复核。正式核验状态见上方档案和同任务 Excel。", "",
        ...d.publicReport.report.split(/\r?\n\s*\r?\n/u).flatMap(paragraph => [plain(paragraph), ""]));
      for (const finding of d.publicReport.findings) {
        lines.push(`- ${plain(finding.claim)} · ${plain(finding.subject)} · ${plain(finding.scope)}${finding.period ? " · " + plain(finding.period) : ""}`,
          `  - 原文 ${plain(finding.quote)} · ${plain(finding.sourceUrl)}`);
      }
    }
  }
  return lines.join("\n") + "\n";
}
