import type { Dossier } from "./domain";
import { recentOperatingFact } from "./dossier-presentation";

type Rating = NonNullable<Dossier["enterpriseRating"]>;
const normalize = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const related = /concret|\b(?:rmc|batching|precast|hormigon|beton|cimentos?|cement(?:s|os?)?|readymix|prefabricad[oa]s?|prefabricat\w*)\b|\bcp\s+(?:i{1,3}|iv|v)(?:[-\s]\w{1,4}){0,2}\s+(?:25|32|40)\b|混凝土|搅拌站|预制构件|水泥|骨料/u;
const unavailable = /\b(?:ceased|closed all|inactive|in liquidation|encerrado|desativad\w*|inativ[oa]|em liquidacao)\b|已停业|已注销/u;
const operating = /\b(?:opera\w*|produ[cz]\w*|fabricacao|fabricamos|fabrica de|fornec\w*|manufac\w*|suppl\w*|process\w*|atuamos|atua|atendemos|entreg\w*|possui|maintain\w*)\b|在营|运营|生产|供货|设有/u;
const ownProducts = /\b(?:nossos? cimentos?|nosso concreto|our cements?|our (?:ready.mix|concrete)|fabricamos|produzimos|we manufacture|we produce)\b|本公司生产|我们生产/u;
const small = /\b(?:single (?:plant|facility|site)|uma unica (?:unidade|central|fabrica)|(?:unica|apenas uma) (?:unidade|central|fabrica)|pequeno porte|small business|microempresa)\b|单厂经营|仅有一[座个家处]|小微企业/u;

export function enterpriseRating(d: Dossier): Rating {
  const reason = (grade: Rating["grade"], message: string, sources: string[] = []): Rating =>
    ({ grade, reason: message, sources: [...new Set(sources)] });
  if (d.match === "excluded") return reason("C1", "本轮排除的主体，没有适用的企业初评依据");
  const facts = d.facts.filter(f => f.kind === "fact" && f.sourceUrl && f.quote);
  const disclosed = d.disclosures ?? [];
  const samples = (category: Dossier["facts"][number]["category"], field: "business" | "size") => [
    ...facts.filter(f => f.category === category),
    ...disclosed.filter(f => f.field === field),
  ].map(f => ({ source: f.sourceUrl, quote: normalize(f.quote),
    brand: "scope" in f && f.scope === "brand",
    date: "eventDate" in f ? f.eventDate : f.date,
    description: (("claim" in f ? f.claim : f.value)).trim().slice(0, 140) }));
  const scope = samples("体量与设施", "size");
  const business = [...samples("业务与设备场景", "business"),
    ...scope.filter(f => operating.test(f.quote)),
    ...disclosed.filter(f => (f.field === "website" || f.field === "brandWebsite") && ownProducts.test(normalize(f.quote)))
      .map(f => ({ source: f.sourceUrl, quote: normalize(f.quote) })),
    ...(d.discoveryResult?.evidence ?? []).filter(f => f.basis === "original" && f.supports !== "identity" &&
      normalize(f.quote).includes(normalize(d.name)) && operating.test(normalize(f.quote)))
      .map(f => ({ source: f.sourceUrl, quote: normalize(f.quote) })),
  ].filter(f => related.test(f.quote));
  const recent = recentOperatingFact(d);
  const registered = /\b(?:cnae (?:principal|primario)|primary (?:business |economic )?activity|actividad economica principal)\b/u;
  const active = (recent && related.test(normalize(recent.quote)) ? recent.sourceUrl : "") ||
    business.find(f => operating.test(f.quote) && !registered.test(f.quote) && !unavailable.test(f.quote))?.source;
  const relevant = business[0]?.source ?? (recent && related.test(normalize(recent.quote)) ? recent.sourceUrl : "");
  if (!relevant) return reason("C1", "缺少能证明企业经营相关业务的公开原文");
  const measurements = scope.map(s => {
    const number = (pattern: RegExp) => Math.max(0, ...[...s.quote.matchAll(pattern)].map(match =>
      Number(match[1].replace(/[,\.\s]/g, "")) || 0));
    const staff = Math.max(
      number(/\b(\d{1,3}(?:[.,]\d{3})+|\d{1,6})\s+(?:(?:full[- ]time|diretos)\s+)?(?:employees|staff|colaborador\w*|funcionari\w*|empregad\w*|empleados|trabajadores)\b/gu),
      number(/\b(?:numero de (?:empregados|funcionarios|colaboradores)|quant(?:\.|idade)\s+de\s+trabalhadores\s+ativos)(?:\s+em\s+\d{1,2}\/\d{1,2}\/\d{4}\s*:|\s*[:=]\s*|\s+(?=\d))\s*(\d{1,3}(?:[.,]\d{3})+|\d{1,6})(?![\d.,/\-])/gu),
      number(/(?:人员规模|规模|员工|雇员|职工|在岗)\s*[:：]?\s*(\d{1,6})\s*(?:名|位|人)/gu));
    const sites = Math.max(
      number(/\b(\d{1,3})\s+(?:(?:concrete|batching|rmc|de concreto|productive)\s+)?(?:plants?|usinas?|centr(?:al|ais)|fabricas?|unidades? (?:produtivas?|industria(?:l|is))|plantas?|facilit(?:y|ies))\b/gu),
      number(/(\d{1,3})\s*(?:座|家|处|个)\s*(?:生产基地|生产厂|厂站|工厂|搅拌站)/gu));
    const regions = number(/\b(\d{1,2})\s+(?:estados|states|regioes|regions|countries|paises)\b/gu);
    const national = /\b(?:atua(?:mos|cao)? em todo o (?:brasil|pais)|presenca nacional|cobertura nacional|nationwide operations|operates nationwide|across the country|alcance nacional)\b|全国布局|覆盖全国/u.test(s.quote);
    const leader = /\b(?:market leader|leading (?:producer|supplier)|lider (?:nacional|de mercado)|maior produtor)\b|行业龙头|市场领先/u.test(s.quote);
    const grade = sites >= 15 || (national && (leader || sites >= 5 || staff >= 500)) || (staff >= 2000 && (regions >= 3 || sites >= 3)) ? "AA" :
      sites >= 5 || staff >= 500 || regions >= 3 || national ||
      /\b(?:grande porte|large enterprise|gran empresa)\b|大型企业/u.test(s.quote) ? "A" :
      sites >= 2 || staff >= 50 || regions >= 2 ||
      /\b(?:medio porte|porte\s*[:–-]?\s*media empresa|medium sized|regional operator|atuacao regional|presenca operacional nas cidades)\b|中型企业|区域运营/u.test(s.quote) ? "B" :
      (staff > 0 || (sites === 1 && operating.test(s.quote)) || small.test(s.quote)) ? "C" : "";
    return { ...s, grade, signals: [staff ? `${staff} 名员工` : "", sites ? `${sites} 座厂站` : "",
      regions ? `覆盖 ${regions} 个地区` : "", national ? "全国经营" : "", leader ? "行业领先" : ""].filter(Boolean).join("、") };
  });
  if (facts.some(f => f.category === "相关业务活跃" && unavailable.test(normalize(f.quote))))
    return reason("C1", "相关业务存在停业或退出证据，需人工核定现有经营范围",
      [relevant, ...facts.filter(f => f.category === "相关业务活跃" && unavailable.test(normalize(f.quote))).map(f => f.sourceUrl)]);
  const rank = ["AA", "A", "B", "C"];
  const conflict = d.gaps.filter(gap => gap.category === "体量与设施" && gap.status === "信息冲突");
  if (conflict.length)
    return reason("C1", "公开规模证据存在冲突，需按统计日期及主体范围复评", [relevant, ...scope.map(s => s.source)]);
  const strongest = measurements.filter(s => s.grade).sort((a, b) => rank.indexOf(a.grade) - rank.indexOf(b.grade))[0];
  if (!strongest) return reason("C1", "已找到相关业务，暂缺可用的企业规模证据", [relevant]);
  const grade = (active || !["AA", "A"].includes(strongest.grade) ? strongest.grade : "B") as Rating["grade"];
  return reason(grade, [
    business.every(f => registered.test(f.quote)) && !recent ? "公开登记列有相关主营业务" : "相关业务有公开出处",
    strongest.signals || strongest.description,
    strongest.date ? `规模资料日期 ${strongest.date}` : "",
    strongest.brand ? "规模以披露品牌为范围，具体法人关系待确认" : "",
    active ? "有相关经营依据" : "当前经营仍待人工复评",
  ].filter(Boolean).join("；"), [relevant, strongest.source, ...(active ? [active] : [])]);
}
