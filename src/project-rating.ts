import type { Dossier } from "./domain";
import { recentOperatingFact } from "./dossier-presentation";

const textKey = (s = "") => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const host = (url: string) => URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, "") : "";

export function projectRating(d: Dossier | undefined, today = new Date()): NonNullable<Dossier["projectRating"]> {
  const rating: NonNullable<Dossier["projectRating"]> = {
    version: 1, grade: "未评级", value: null, confidence: null,
    valueReason: "没有当前可评的项目级设备线索", confidenceReason: "未按项目评级",
  };
  if (!d) return rating;
  const assessment = d.purchaseAssessment;
  const project = assessment?.focus;
  if (!assessment || !project || !["project", "open"].includes(assessment.category) || d.match === "excluded") return rating;
  rating.grade = "C1";
  if (d.gaps.some((gap) => gap.status === "信息冲突" && ["主体与地点", "业务与设备场景", "项目与采购角色"].includes(gap.category))) {
    rating.valueReason = rating.confidenceReason = "主体或项目证据冲突，待核";
    return rating;
  }
  const fact = d.facts.filter((f) => f.kind === "fact" && f.quote && f.sourceUrl);
  const day = today.toISOString().slice(0, 10);
  const recent = new Date(+today - 366 * 86_400_000).toISOString().slice(0, 10);
  const concrete = project.scope !== "other" && ["investment", "open"].includes(project.stage);
  const timely = concrete && !!project.eventDate && project.eventDate >= recent && project.eventDate <= day;
  const open = assessment.category === "open" && Boolean(project.responseRoute);
  const substantial = fact.some(f => f.category === "体量与设施" &&
    /\b(?:[2-9]|[1-9]\d+)\s+(?:batching |rmc |concrete )?(?:plants|sites|stations|usinas|centrais)\b/iu.test(f.quote));
  const publisher = (source: string) => {
    const domain = host(source);
    if (!domain) return "";
    if (domain === host(d.website) || ["kap.org.tr", "nsearchives.nseindia.com", "bseindia.com"].includes(domain))
      return "issuer";
    if (domain === "ecmpcb.in" || /(?:^|\.)gov(?:\.[a-z]{2})?$/u.test(domain)) return "authority";
    return "";
  };
  const sameProject = (d.projectSignals ?? []).filter((s) => project.projectId &&
    [s.projectId, s.location, s.scope, s.equipment, s.stage].map(textKey).join("|") ===
    [project.projectId, project.location, project.scope, project.equipment, project.stage].map(textKey).join("|"));
  const issuer = sameProject.filter(s => publisher(s.sourceUrl) === "issuer" &&
    /\b(?:we|our|nossa|nosso|sirketimiz)\b|我司|本公司/iu.test(textKey(s.quote)));
  const regulatory = sameProject.filter(s => publisher(s.sourceUrl) === "authority" &&
    /\b(?:approved|grant(?:ed|s)?|concedeu|autorizou|karar)\b|批准/iu.test(textKey(s.quote)));
  const corroborated = issuer.some(i => regulatory.some(r => {
    const a = textKey(i.quote), b = textKey(r.quote);
    return a.length > 25 && b.length > 25 && !a.includes(b) && !b.includes(a);
  }));
  const primary = Boolean(publisher(project.sourceUrl));
  const projectQuote = textKey(project.quote);
  const buyer = textKey(project.buyer);
  const attributedBuyer = Boolean(buyer && [d.name, ...d.aliases].some(name => textKey(name) === buyer));
  const dated = Boolean(project.eventDate && project.eventDate >= recent && project.eventDate <= day);
  const funding = concrete && dated && primary && attributedBuyer &&
    /\b(?:approved (?:the )?(?:equipment budget|equipment purchase)|equipment budget (?:was )?approved|aprovou (?:a )?(?:compra|aquisicao|orcamento de equipamentos)|orcamento de equipamentos aprovado|recursos alocados)\b|已批准设备预算/u.test(projectQuote);
  const operating = Boolean(recentOperatingFact(d, today));
  const valueParts: [string, number][] = [
    [concrete ? "明确目标设备" : "设备适用，范围未定", concrete ? 35 : 17.5],
    [timely || open ? "近期明确设备动作" : "具名项目，时效或新购待核", timely || open ? 30 : 15],
    [open ? "开放响应渠道" : "有具名买方的设备包", open ? 20 : concrete && attributedBuyer ? 10 : 0],
    [substantial ? "多厂站规模有证据" : "单厂址或项目地", substantial ? 15 : 7.5],
  ];
  const confidenceParts: [string, number][] = [
    [primary ? "原件对应法人及项目" : "主体有可回查线索", primary ? 30 : 15],
    ["近期经营有证据", operating ? 25 : 0],
    [funding ? "同项目有明确设备资金" : "同项目有公开计划或许可", funding ? 30 : 15],
    [corroborated ? "独立发行人和监管原件" : "有关键原件，交叉证据有限", corroborated ? 15 : primary ? 7.5 : 0],
  ];
  const sum = (parts: [string, number][]) => Math.round(parts.reduce((total, [, points]) => total + points, 0));
  const explain = (parts: [string, number][]) => parts.filter(([, points]) => points)
    .map(([label, points]) => label + " " + points).join("、");
  const value = sum(valueParts), confidence = sum(confidenceParts);
  const grade = value >= 85 && confidence >= 80 ? "AA" : value >= 70 && confidence >= 65 ? "A" :
    value >= 50 && confidence >= 40 ? "B" : value < 50 && confidence >= 60 ? "C" : "C1";
  return { version: 1, grade, value, confidence, valueReason: explain(valueParts), confidenceReason: explain(confidenceParts) };
}
