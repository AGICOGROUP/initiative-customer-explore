import { validateDossier } from "./domain";
import { reconcileVerifiedSummary } from "./evidence";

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
    const d = reconcileVerifiedSummary(validateDossier(row.dossier));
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
      `- 开发价值 ${d.score === null ? "待评估" : `${d.score}/9 · ${d.grade}`}`,
      `- 评分理由 ${d.reasons.map(plain).join("；") || "待补足依据"}`,
      `- 采购线索 ${plain(d.procurementRole)} / ${plain(d.opportunity)}`,
      `- 开发建议（研判） ${plain(d.suggestion)}`,
      `- 公开联系渠道 ${d.contacts.map((c) => `${plain(c.name || c.role)} ${plain(c.channel)}`).join(" / ") || "未核实"}`,
      `- 主要来源 ${[...new Set(d.facts.filter((fact) => fact.kind === "fact").map((fact) => plain(fact.sourceUrl)))].join(" / ") || "未核实"}`,
      `- 评分证据 ${[...new Set(d.assessmentEvidence?.map((item) => plain(item.sourceUrl)))].join(" / ") || "见结构化档案"}`,
      `- 调查缺口 ${d.gaps.map((gap) => `${gap.category}，${plain(gap.detail)}`).join("；") || "暂无"}`,
    );
  }
  return lines.join("\n") + "\n";
}
