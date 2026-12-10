import type { ResearchInput } from "./domain";
import type { inventoryDiscoveryAgentSchema } from "./domain";
import type { z } from "zod";
import { legalName } from "./company-identity";

type InventoryReply = z.infer<typeof inventoryDiscoveryAgentSchema>;
type Subject = InventoryReply["reviewedSubjects"][number];
export type InventoryCoverage = { subjects: Subject[]; sources: { url: string; noNew: boolean }[] };

function publicSource(raw: string) {
  try {
    const url = new URL(raw.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        /^\d|\.(?:local|localhost|internal|lan)$/iu.test(url.hostname) || !url.hostname.includes(".")) return "";
    return url.href;
  } catch { return ""; }
}

function sourceIdentity(raw: string) {
  const value = publicSource(raw);
  if (!value) return "";
  const url = new URL(value);
  url.hostname = url.hostname.replace(/^www\./u, "");
  if (!/^#page=\d+$/iu.test(url.hash)) url.hash = "";
  for (const key of [...url.searchParams.keys()])
    if (/^(?:utm_.+|fbclid|gclid)$/iu.test(key)) url.searchParams.delete(key);
  url.searchParams.sort();
  return url.host + url.pathname + url.search + url.hash;
}

export function inventoryHandoff(reply: InventoryReply) {
  const subjects = reply.reviewedSubjects.filter(s => s.name.trim() && publicSource(s.sourceUrl) &&
    s.evidence.trim());
  const excluded = new Set(subjects.filter(s => s.finding !== "unresolved").map(s => legalName(s.name)));
  return {
    ...reply,
    candidates: reply.candidates.filter(c => c.name.trim() && !excluded.has(legalName(c.name)) &&
      publicSource(c.producerSourceUrl) && c.producerEvidence.trim()).map(c => ({
      name: c.name, location: c.location, website: c.website, lead: null,
      reason: [c.reason, c.sizeStatus === "unverified" ? "规模待核" : "规模有初步依据",
        c.producerEvidence, publicSource(c.producerSourceUrl)].filter(Boolean).join(" · "),
    })),
    inventoryCoverage: {
      subjects,
      sources: [...new Set(reply.openedSources.map(publicSource).filter(Boolean))],
    },
  };
}

export function mergeInventoryCoverage(prior: InventoryCoverage | undefined,
  receipt: { subjects: Subject[]; sources: string[] }, noNew: boolean): InventoryCoverage {
  const subjectKey = (s: Subject) => legalName(s.name) + "|" + s.sourceUrl + "|" + s.finding;
  const subjects = new Map((prior?.subjects ?? []).map(s => [subjectKey(s), s]));
  for (const subject of receipt.subjects) {
    const key = subjectKey(subject);
    const previous = subjects.get(key);
    subjects.delete(key);
    subjects.set(key, { ...subject, aliases: [...new Set([...(previous?.aliases ?? []), ...subject.aliases])].slice(0, 8) });
  }
  const sources = new Map((prior?.sources ?? []).map(s => [sourceIdentity(s.url), s]));
  for (const url of receipt.sources) {
    const key = sourceIdentity(url);
    sources.delete(key);
    sources.set(key, { url, noNew });
  }
  return { subjects: [...subjects.values()].slice(-80), sources: [...sources.values()].slice(-80) };
}

export function isRepeatedSourceDirection(direction: string, coverage?: InventoryCoverage) {
  // Only suppress an exact, single-source recheck. Keep directions with a new
  // edition, URL/page, authority or other potentially new evidence.
  const parts = direction.split("｜");
  if (parts.length !== 2 || !/^(?:重查|复查|reopen)$/iu.test(parts[0].trim())) return false;
  const key = sourceIdentity(parts[1]);
  return Boolean(key && coverage?.sources.some(source => source.noNew && sourceIdentity(source.url) === key));
}

const sources = [
  { label: "目标行业生产商与厂站名录", pattern: /名录|行业协会|associacao|diretorio|directory|snic|lista de (?:fabricas|produtores)/iu },
  { label: "工业制造业分类与企业登记", pattern: /企业登记|工业登记|制造业分类|cnae|cadastro|registro (?:industrial|empresarial)|manufacturw* registr/iu },
  { label: "生产与运营许可证", pattern: /许可证|许可公示|licenc|permit|cetesb/iu },
  { label: "实际厂站与运营法人映射", pattern: /厂站.{0,12}(?:法人|映射)|运营法人|operador|operating (?:entity|company)|factory.{0,12}operator/iu },
];
const brazil = /^(?:巴西|brasil|brazil)$/iu;
const brazilRegions = [
  ["东南", "sudeste", "southeast"], ["东北", "nordeste", "northeast"],
  ["南部", "sul", "south"], ["中西", "centro oeste", "central west", "midwest"],
  ["北部", "norte", "north"],
];
const brazilStates = [
  ["sao paulo", "圣保罗"], ["minas gerais", "米纳斯吉拉斯"], ["rio de janeiro", "里约热内卢"],
  ["espirito santo", "圣埃斯皮里图"], ["bahia", "巴伊亚"], ["ceara", "塞阿拉"], ["pernambuco", "伯南布哥"],
  ["para", "帕拉州"], ["maranhao", "马拉尼昂"], ["parana", "巴拉那"], ["santa catarina", "圣卡塔琳娜"],
  ["rio grande do sul", "南里奥格兰德"], ["goias", "戈亚斯"], ["mato grosso do sul", "南马托格罗索"],
  ["mato grosso", "马托格罗索"], ["tocantins", "托坎廷斯"], ["amazonas", "亚马孙"],
  ["piaui", "皮奥伊"], ["rio grande do norte", "北里奥格兰德"], ["paraiba", "帕拉伊巴"],
  ["alagoas", "阿拉戈斯"], ["sergipe", "塞尔希培"], ["acre", "阿克里"], ["amapa", "阿马帕"],
  ["rondonia", "朗多尼亚"], ["roraima", "罗赖马"], ["distrito federal", "联邦区"],
];
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").toLowerCase().trim();
const hasLocation = (text: string, name: string) => /\p{Script=Han}/u.test(name)
  ? text.includes(name) : (" " + text + " ").includes(" " + name + " ");

export function isInventoryDiscovery(input: Pick<ResearchInput, "notes" | "type">) {
  const text = (input.notes + " " + input.type).normalize("NFKC");
  const remaining = text.replace(/(?:不要求|不强制要求|无需|无须|不必)\s*(?:(?:候选)?企业|工厂)?\s*(?:一定|必须)?\s*(?:已有|有|具备|提供|存在)?\s*(?:明确(?:的)?|实际|现有)?\s*(?:设备|生产线|产线)?\s*(?:采购(?:需求|意向|计划|线索)?|招采|招标)|(?:设备|生产线|产线)?\s*采购(?:需求|意向|计划|线索)\s*(?:不是|不作为|不设为)\s*(?:筛选条件|入围条件|门槛)/gu, "");
  if (/(?:但仍|仍需(?:要)?|仍要|还需(?:要)?|还要|必须|同时(?:也)?(?:要|需(?:要)?))\s*(?:跟踪|查找|筛选|筛查|核实|判断|调查|挖掘|梳理)?\s*(?:潜在|明确的|公开(?:的)?|现有|实际|有)?\s*(?:设备|产线|生产线)?\s*(?:采购|招采|招标|设备需求)/u.test(remaining)) return false;
  if (remaining !== text) return true;
  return /(?:只做|仅做|只需|仅需|只|仅)\s*(?:生产(?:企业|厂商)|企业|工厂|厂商)(?:信息)?(?:盘点|名录|清单)|(?:只|仅)\s*盘点.{0,10}(?:生产企业|厂商|工厂)|(?:采购|招采|招标|我方产品|设备需求|生产线需求|生产线的需求)[^，。；,.\n]{0,9}(?:不考虑|不查|无需|忽略|不看|不用查)|(?:不考虑|无需|忽略|不看|不查|不用查)\s*(?:是否有)?\s*(?:采购|招采|招标|(?:产品|设备|产线|生产线)(?:的)?采购(?:需求|意向|计划|线索)?|设备需求|我方产品|生产线需求)/u.test(text);
}

export function inventoryPlan(input: Pick<ResearchInput, "country" | "notes">) {
  const isBrazil = brazil.test(input.country.trim());
  const direction = (source: number, region: string) => `${sources[source].label}｜${region}`;
  const planned = sources.map((_, source) => direction(source, "用户指定市场"));
  const locations = [...brazilStates, ...brazilRegions];
  const note = fold(input.notes);
  // A market narrowed in the notes gets only in-scope source categories.
  // Additional exact places may be proposed by the model from the allowed area.
  if (isBrazil && !/仅限|只查|限定|不含|排除|指定地区|指定州|优先/u.test(input.notes) &&
      !locations.some(names => names.some(name => hasLocation(note, name)))) {
    for (const names of brazilRegions) {
      const region = "巴西" + names[0];
      planned.push(direction(2, region), direction(1, region));
    }
  }
  return {
    planned,
    directionKey(raw: string) {
      const text = fold(raw);
      const [label, place] = raw.split("｜");
      if (place && /^(?:重查|复查|reopen)$/iu.test(label.trim())) {
        const key = sourceIdentity(place);
        if (key) return "source:" + key;
      }
      const source = sources.findIndex(s => s.pattern.test(fold(label)));
      if (source < 0) return text;
      const regionText = fold(place || raw);
      if (isBrazil) {
        // A named state is more precise than a macroregion. Match longer names
        // first so Mato Grosso do Sul and Mato Grosso remain distinct.
        const state = brazilStates.find(names => names.some(name => hasLocation(regionText, name)));
        if (state) return `${source}:state:${state[0]}`;
        const region = brazilRegions.find(names => names.some(name => hasLocation(regionText, name)));
        if (region) return `${source}:region:${region[0]}`;
      }
      if (/用户指定市场|全国|\bnational\b|\bnacional\b/u.test(regionText)) return `${source}:market`;
      return place ? `${source}:place:${regionText}` : text;
    },
  };
}

export function inventoryDiscoveryPrompt(input: ResearchInput, options: {
  direction?: string; independent: boolean; limit: number; budget: number;
  names: string[]; attempted: readonly string[]; queries: string[];
  coverage?: InventoryCoverage; previousCoverage?: string;
  directoryLeads?: {label: string; sourceUrl: string; sites: string[]}[];
}) {
  const { direction, independent, limit, budget } = options;
  return `只做生产企业盘点。任务条件：${JSON.stringify(input)}。产品字段仅用于归档，不作为检索或候选资格；按用户备注保留地区、规模和行业范围。
${direction ? "本批唯一调查方向：" + JSON.stringify(direction) + "。只查该方向与用户范围的交集。" : "选择仍未覆盖的一个地区与来源类别组合。不要只改写同一方向的检索词。"}
先从原行业生产商或厂站名单一次提取多个可识别的运营法人，再用当地制造业登记、生产和运营许可交叉核对；登记可定位到具体法人及目标制造活动时也可直接作初筛依据。一个可追溯的生产/厂站依据加可识别的运营企业即可提交，规模未明填 unverified 交给逐家背调。缺官网填空、缺人数或产能照样提交，不要求在发现阶段把官网、规模、厂站和法人一次性查全。明确大型或明确非生产商，附归属与证据写入 reviewedSubjects，不占候选；有争议写 unresolved。不同厂站、品牌或分支归同一运营法人，不分拆凑数。
${!independent && options.directoryLeads?.length ? "SNIC 原页的厂站线索：" + JSON.stringify(options.directoryLeads) + "。只调查与本批方向、用户范围相符的线索。执行器已读名录，沿当地登记及运营许可核对实际运营法人，避免重复打开名录。标签可能是品牌或集团，厂站数不能用来判断企业规模。符合条件的候选照常交两轮深查。" : ""}
${independent ? "" : "本轮已知企业：" + JSON.stringify(options.names) + "。已查主体、别名与出处：" +
  JSON.stringify(options.coverage?.subjects.slice(-24).map(s => [s.name, s.aliases, s.finding, s.sourceUrl]) ?? []) + "。已读来源及是否零新增：" +
  JSON.stringify(options.coverage?.sources.slice(-24) ?? []) + "。上一段覆盖记录：" + JSON.stringify(options.previousCoverage?.slice(-1250) ?? "") +
  "。无新证据时跳过上述已判主体、别名及零新增原件，换未覆盖的地区、行业名录或来源类别；有明确的新文件、页码或仍未覆盖的部分可以再访。" +
  "已尝试方向：" + JSON.stringify(options.attempted.slice(-16)) + "。近期查询：" + JSON.stringify(options.queries.slice(-20)) + "。"}
最多返回 ${limit} 家，约 ${budget} 次网页操作。本批只做发现，详细背景与联系方式留给两轮背调。每个候选填原文运营企业名、producerSourceUrl 和 producerEvidence、sizeStatus（within_scope 或 unverified）；官网未知留空，lead 填 null。location 必须是字符串，仅用于区分有证据的同名法人，其他填空字符串。reviewedSubjects 按实际证据记录已核别名，openedSources 填实际打开的原文 URL，空数组可用。nextSteps 按「来源类别｜具体地区」提出未覆盖方向；需要重开单一原文时用「重查｜URL」，附新增证据时使用新的页码或出处。`;
}
