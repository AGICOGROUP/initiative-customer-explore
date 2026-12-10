import type { Candidate } from "./company-queue";
import { hostname, normalized } from "./company-identity";
import { prepareDossier, type Dossier, type ResearchInput } from "./domain";
import { isInventoryDiscovery } from "./inventory-discovery";
import { facilityEvidence, requiresOperatingSites } from "./operating-sites";

function directiveScopes(input: ResearchInput) {
  const clauses = input.notes.normalize("NFKC").split(
    /[。;！？!?\n]|[,，](?!\s*(?:或者?|和|与|以及|及|也不|亦不|并且))|(?=但(?:是)?|不过|然而|而是|仍(?:然)?(?:需|要)|另请|并请|同时(?:也)?(?:需|要|请))/u,
  );
  const negative = /(?:不强制要求|不要求|不需要|无须|无需|不必|暂不考虑|不考虑|不查|不找|不做|不用|略过|也不|亦不)/u;
  const affirmative = [input.type];
  const declined: string[] = [];
  for (const clause of clauses) {
    if (/(?:均|都)(?:不要求|不需要|无需|不查|不做)\s*$/u.test(clause)) {
      declined.push(clause);
      continue;
    }
    const index = clause.search(negative);
    if (index === -1) affirmative.push(clause);
    else {
      affirmative.push(clause.slice(0, index));
      declined.push(clause.slice(index));
    }
  }
  return { scope: affirmative.join("；"), declined: declined.join("；") };
}

export function discoveryIntent(input: ResearchInput) {
  const { scope, declined } = directiveScopes(input);
  const selectionNegated = /(?:不把|不将|不拿)[^，。；,;\n]{0,8}(?:采购|招标|询价)[^，。；,;\n]{0,20}(?:作为|当作|当成|列为)[^，。；,;\n]{0,10}(?:条件|标准|门槛|依据)/u.test(scope);
  const noPurchaseGate = /采购[^，。；,;\n]{0,14}(?:不是|不设|不作|不构成)|(?:不要求|不以)[^，。；,;\n]{0,18}采购|\bwithout (?:public )?(?:procurement evidence|tenders?|RFQs?)\b|\b(?:procurement evidence|tenders?|RFQs?) (?:is |are )?not required\b/iu.test(scope);
  const optional = /(?:另行|另在|单独|单列|顺便|如有|若有|有则|已有)[^，。；,;\n]{0,18}(?:标注|标记|注明|记录|展示|补充|采购)|采购[^，。；,;\n]{0,14}(?:有则|单列|另行标注|可选)|\b(?:separately (?:note|flag|list|record)|(?:note|flag|list|record) separately|if available)[^.;\n]{0,48}\b(?:procurement|tenders?|RFQs?)\b/iu.test(scope);
  const prioritize = /(?:优先|重点|同时(?:也)?(?:请|需要|核实|查找)?|仍(?:然)?(?:需|要)|另(?:查|核))[\s\p{Script=Han}]{0,12}(?:采购|招标|询价|设备选型)|\b(?:prioriti[sz]e|focus on|give priority to|prefer)[^.;\n]{0,45}\b(?:tenders?|procurement|RFQs?|requests for quotations?)\b/iu.test(scope);
  const required = !noPurchaseGate && /(?:只找|仅找|仅限|只要|必须有|要求有|要求具备)[^，。；,;\n]{0,18}(?:采购需求|采购意向|采购项目|招标|询价)|\b(?:only|must have|required to have)[^.;\n]{0,45}\b(?:active tenders?|procurement evidence|RFQs?)\b/iu.test(scope);
  const purchaseMention = /买方|采购方|潜在采购|(?:设备|生产线|产线)(?:的)?采购|采购(?:需求|意向|机会|线索|项目|公告|包件|计划|预算|或改造)|招投标|招标|询价|设备选型|\b(?:tenders?|procurement|RFQs?|requests for quotations?)\b/iu.test(scope);
  const purchase = required ? "required" : prioritize ? "prioritize" : optional && purchaseMention ? "optional"
    : purchaseMention && !selectionNegated && !noPurchaseGate && !isInventoryDiscovery({ type: "", notes: scope }) ? "prioritize" : "ignore";
  const contactRequest = /(?:查找|寻找|核实|提供|调查|需要|提交)[^，。；,;\n]{0,8}(?:联系人|联系邮箱|联系电话|联系方式|个人直联)/u.test(scope);
  const noContacts = !contactRequest && /联系人|联系邮箱|联系电话|联系方式|个人直联/u.test(declined);
  const depth = /深查|深挖|背调|背景调查|逐家.{0,12}(?:查|调查|核实)|两轮|详(?:细|尽).{0,12}(?:背景|调查|背调)/u;
  const listRequested = depth.test(declined) ||
    /(?:只|仅)(?:要|需|需要|列|做|提供|交付)(?:一份)?(?:企业|公司|客户)?(?:名单|清单|盘点)|\b(?:list only|only (?:an? )?(?:list|roster))\b/iu.test(scope);
  const mode = ["refresh", "contacts"].includes(input.mode) || contactRequest || depth.test(scope) ||
    input.mode === "discover_contacts" && !listRequested ? "deep" : "companies";
  return { mode, purchase, noContacts, ...(selectionNegated ? { selectionNegated } : {}) };
}

export function researchProfileDefaults(input: ResearchInput): ResearchInput {
  if (!input.profileStrategy && !input.workflow && (
    input.mode === "contacts" && !input.sourceRunId ||
    input.mode === "discover_contacts" && discoveryIntent(input).mode === "deep"
  )) return { ...input, profileStrategy: "report_first_review" };
  return input;
}

export function discoveryUrl(raw: string) {
  try {
    const url = new URL(raw.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        !/[a-z].*\./iu.test(url.hostname) || /\.(?:local|internal|lan)$/iu.test(url.hostname)) return "";
    return url.href;
  } catch { return ""; }
}

export function discoverySourceKey(raw: string) {
  const value = discoveryUrl(raw);
  if (!value) return "";
  const url = new URL(value);
  url.hostname = url.hostname.replace(/^www\./u, "");
  if (!/^#page=\d+$/iu.test(url.hash)) url.hash = "";
  for (const key of [...url.searchParams.keys()])
    if (/^(?:utm_.+|fbclid|gclid)$/iu.test(key)) url.searchParams.delete(key);
  url.searchParams.sort();
  return url.hostname + url.pathname.replace(/\/$/u, "") + url.search + url.hash;
}

export function companyDiscoveryEvidence(candidate: Candidate) {
  return (candidate.discoveryRecord?.evidence ?? []).flatMap(item => {
    const sourceUrl = discoveryUrl(item.sourceUrl);
    return sourceUrl && item.quote.trim() ? [{ ...item, sourceUrl }] : [];
  });
}

export function discoveryIdentity(candidate: Candidate) {
  const record = candidate.discoveryRecord;
  if (!record) return {};
  const legal = normalized(record.legalName);
  const name = normalized(candidate.name);
  const id = normalized(record.registrationId);
  const registry = normalized(record.registry);
  const supportsName = companyDiscoveryEvidence(candidate).filter(e => {
    const quote = normalized(e.quote);
    return e.basis === "original" && e.supports !== "fit" &&
      legal.length > 2 && quote.includes(legal) && (name === legal || quote.includes(name));
  });
  if (!supportsName.length) return {};
  const exactNumber = supportsName.some(e => normalized(e.quote).includes(id));
  const registration = id.length >= 4 && registry && exactNumber ? registry + ":" + id : undefined;
  // A complete CNPJ identifies an establishment. The first eight digits
  // identify the company, and only an expressly identified CNPJ uses this rule.
  const cnpj = /(?:^cnpj|cnpj$)/u.test(registry) && /^\d{14}$/u.test(id) && exactNumber;
  return { legal, registration: cnpj ? "cnpj:" + id.slice(0, 8) : registration };
}

export function discoverySupported(candidate: Candidate, allowOfficialAbbreviation = false) {
  const name = normalized(candidate.name);
  const legal = discoveryIdentity(candidate).legal;
  const originals = companyDiscoveryEvidence(candidate).filter(e => e.basis === "original");
  const namesCompany = (quote: string) => name.length > 2 &&
    (normalized(quote).includes(name) || Boolean(legal && normalized(quote).includes(legal)));
  const identity = originals.filter(e => e.supports !== "fit" && namesCompany(e.quote));
  if (!identity.length) return false;
  if (originals.some(e => e.supports !== "identity" && namesCompany(e.quote))) return true;
  if (!allowOfficialAbbreviation) return false;
  // Accept a short name on the company's own domain only when an identity
  // excerpt has already bound that exact host to the full legal name.
  const host = hostname(discoveryUrl(candidate.website));
  const [abbreviation, suffix, extra] = host.split(".");
  if (!legal || !suffix || extra || !/^[a-z]{3,8}$/u.test(abbreviation) ||
      !identity.some(e => hostname(e.sourceUrl) === host)) return false;
  const acronym = new RegExp(`(?<![\\p{L}\\p{N}])${abbreviation.toUpperCase()}(?![\\p{L}\\p{N}])`, "u");
  return originals.some(e => e.supports !== "identity" &&
    hostname(e.sourceUrl) === host && acronym.test(e.quote));
}

export function discoveryDossier(input: ResearchInput, candidate: Candidate, key: string, requiresPurchase: boolean): Dossier {
  const evidence = companyDiscoveryEvidence(candidate);
  const lead = candidate.lead;
  const sourceUrl = lead ? discoveryUrl(lead.sourceUrl) : "";
  const purchase = lead && sourceUrl && lead.action.trim() && lead.quote.trim()
    ? { stage: lead.kind, sourceUrl, quote: lead.quote, location: lead.location,
        project: "", scope: "other", equipment: "", buyer: "", eventDate: "", deadline: "",
        nextQuestion: "核对采购责任方、设备范围和当前状态",
        verificationNote: "发现阶段采购线索，待独立复核。" + lead.action }
    : undefined;
  const purchaseSupported = purchase && evidence.some(item =>
    item.basis === "original" && item.supports !== "identity" &&
    discoverySourceKey(item.sourceUrl) === discoverySourceKey(purchase.sourceUrl) &&
    normalized(item.quote).includes(normalized(purchase.quote)));
  const facilities = requiresOperatingSites(input) ? facilityEvidence(candidate) : undefined;
  const productionEvidence = facilities?.filter(item => item.status === "operating");
  const supported = discoverySupported(candidate, input.workflow === "customer-explore-plus") &&
    (productionEvidence === undefined || productionEvidence.length > 0) && (!requiresPurchase || Boolean(purchaseSupported));
  const website = discoveryUrl(candidate.website);
  const relationships = candidate.discoveryRecord?.relationships ?? [];
  const footprint = (["group", "brand", "site"] as const).flatMap(kind => {
    const names = [...new Set(relationships.filter(item => item.kind === kind).map(item => item.name))];
    return names.length ? [({ group: "所属集团", brand: "品牌", site: "厂站" }[kind]) + "：" + names.join("、")] : [];
  });
  return prepareDossier({
    name: candidate.name, aliases: [], country: input.country, city: candidate.location ?? "",
    website: "", identityEvidence: supported ? "公开原文支持企业身份与筛选条件，尚未逐家复核" : "有可回查出处，主体或筛选条件待确认",
    business: [candidate.reason, ...footprint].filter(Boolean).join("；"),
    fit: candidate.reason, match: supported ? "matched" : "pending", depth: "incomplete",
    addresses: [], contacts: [], size: "", activity: "", lastActivityDate: "", procurementRole: "",
    opportunity: "", score: null, grade: "待评估", reasons: [], tags: [supported ? "发现原文支持" : "发现线索待核"],
    suggestion: "", facts: [], gaps: [], candidateName: key,
    discoveryResult: { status: supported ? "source-supported" : "pending", evidence,
      registrationKey: discoveryIdentity(candidate).registration, relationships,
      operatingStatus: productionEvidence === undefined ? undefined : productionEvidence.length ? "operating" : "pending", facilities },
    unverifiedProjectSignals: purchase ? [purchase] : undefined,
    unverifiedWebsite: website ? { url: website, sourceUrl: evidence[0]?.sourceUrl ?? website, reason: "发现阶段未复核官网归属" } : undefined,
  });
}

export function companyDiscoveryInstructions(purchase: ReturnType<typeof discoveryIntent>["purchase"]) {
  return "目标是按本次输入尽可能多地发现真实且符合条件的企业。先读地区、产品、行业、客群、经营条件及用户明示的限制，推导当地语言、商业角色和细分活动。按地区 × 细分活动 × 来源类型规划互补方向；地区小则切换细分活动或来源类型。优先检查能直接列多家企业并可回查原文的公开来源，按实际可用性选择企业登记、主管机构名录、行业组织、运营许可、项目文书或企业原文。先批量提取企业及其公开出处，再核对同一法人及关于匹配条件的关键事实。合并同法人多厂站与证据明确的品牌或曾用名；集团或同域的不同法人仍分开。缺官网、规模或联系人可记待核，联系方式和背调不是列入名单的门槛。发现阶段不逐家做两轮背调。每家填可回查的 discoveryRecord.evidence（直接原文摘录填 original，只见摘要或无法验证正文填 lead；按 identity、fit 或 both 标明支持什么）。城市填可区分主体的地点，legalName、registry 和 registrationId 仅据原文，未知填空。身份或条件不能核实的留待核，明确不符合的不要提交。sourceReports 逐来源写本批实际地区、细分活动、检索语言、来源类型、URL 和读取结果。nextSteps 只给尚未覆盖且能发现新企业的方向，每项格式为地区｜细分活动｜来源类型。目录分页按实际区分；已证低产的同一原文和已覆盖方向勿以改写查询词反复访问。" +
    ({
      required: " 用户将采购证据列为入选条件。沿原文核对设备、地点和实际买方；缺该条件时只能标记待核。",
      prioritize: " 优先核实公开采购线索，沿原文记录设备、地点及买方。没有信号的符合条件企业照常保留，除非用户明示采购是入选条件。",
      optional: " 采购只作可选备注，遇实际原文时单列 lead；没有采购证据仍可入选，发现阶段以扩大符合条件的企业覆盖为主。",
      ignore: " 用户未要求采购研判，按企业与条件的匹配度发现，lead 填 null。",
    }[purchase]);
}
